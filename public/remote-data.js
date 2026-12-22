'use strict';

/**
 * 无本地后端时使用（Android / Capacitor 包内 WebView、或纯静态部署）
 * 策略：浏览器直接请求公开数据源（GitStock / GitHub Search，失败走 gh-proxy 镜像），并在本机缓存译文。
 */
(function (global) {
  const GITSTOCK = 'https://gitstock.org/api/v1/github/trending';
  const GITHUB_SEARCH = 'https://api.github.com/search/repositories';
  const GITHUB_SEARCH_MIRROR = 'https://gh-proxy.com/' + GITHUB_SEARCH;
  const ONLINE_BASE = 'https://f-engtang.github.io/github-trend-hub';

  const CONFIG = {
    daily: {
      label: '每日', window: '今天', sourceName: 'GitStock · GitHub Trending 存档',
      sourceUrl: 'https://gitstock.org/api',
      methodology: '采用 GitHub 当日涨星数排名，数据来自 GitStock 对官方 Trending 页面的存档快照。',
    },
    weekly: {
      label: '每周', window: '本周', sourceName: 'GitStock · GitHub Trending 存档',
      sourceUrl: 'https://gitstock.org/api',
      methodology: '采用 GitHub 本周涨星数排名，数据来自 GitStock 对官方 Trending 页面的存档快照。',
    },
    quarterly: {
      label: '每季度', window: '近 90 天', sourceName: 'GitHub Search API',
      sourceUrl: 'https://docs.github.com/en/rest/search',
      methodology: '官方 Trending 无季度榜：取近 90 天新建、按累计 Star 排序的项目，近似区间增量。',
    },
    yearly: {
      label: '每年', window: '近 365 天', sourceName: 'GitHub Search API',
      sourceUrl: 'https://docs.github.com/en/rest/search',
      methodology: '官方 Trending 无年榜：取近 365 天新建、按累计 Star 排序的项目，反映年度新项目热度。',
    },
    all: {
      label: '总榜', window: '全部时间', sourceName: 'GitHub Search API',
      sourceUrl: 'https://docs.github.com/en/rest/search',
      methodology: 'GitHub 全站历史累计 Star 排名，不代表近期涨速。',
    },
  };

  function formatCompact(value) {
    const n = Number(value) || 0;
    if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return String(n);
  }

  async function fetchJSON(url, options = {}, timeout = 15000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
        ...options,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  function makeItem(index, raw) {
    return {
      rank: index + 1,
      owner: raw.owner,
      name: raw.name,
      fullName: raw.fullName,
      url: raw.url,
      description: raw.description || '',
      descriptionZh: raw.descriptionZh || null,
      language: raw.language || '未标注',
      languageColor: raw.languageColor || '#8b949e',
      stars: Number(raw.stars) || 0,
      forks: Number(raw.forks) || 0,
      starsGained: raw.starsGained ?? null,
      gainedLabel: raw.gainedLabel || '',
      avatar: raw.avatar || `https://github.com/${raw.owner}.png?size=80`,
      topics: raw.topics || [],
      createdAt: raw.createdAt || null,
      pushedAt: raw.pushedAt || null,
    };
  }

  function makeBoard(period, items, options = {}) {
    const config = CONFIG[period];
    const languages = {};
    let totalStars = 0;
    let totalGained = 0;
    items.forEach((item) => {
      totalStars += item.stars;
      totalGained += item.starsGained || 0;
      languages[item.language] = (languages[item.language] || 0) + 1;
    });
    const topLanguage = Object.entries(languages).sort((a, b) => b[1] - a[1])[0]?.[0] || '—';
    const fetchedAt = new Date().toISOString();
    return {
      meta: {
        period, label: config.label, window: config.window,
        sourceName: options.sourceName || config.sourceName,
        sourceUrl: options.sourceUrl || config.sourceUrl,
        methodology: config.methodology,
        capturedAt: options.capturedAt || null,
        fetchedAt, stale: false, error: null,
      },
      items,
      summary: { count: items.length, totalStars, totalGained, topLanguage, avgStars: Math.round(totalStars / (items.length || 1)) },
    };
  }

  // 移动端直连翻译：MyMemory 免费接口 + localStorage 缓存
  async function translateItems(items) {
    const CACHE_KEY = 'gth:translations';
    let cache = {};
    try { cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch (_) {}
    const pending = items.filter((item) =>
      !item.descriptionZh &&
      /[A-Za-z]{3}/.test(item.description || '') &&
      !/[\u4e00-\u9fff]/.test(item.description || '')
    );
    if (!pending.length) return items;

    let cursor = 0;
    async function worker() {
      while (cursor < pending.length) {
        const item = pending[cursor++];
        const text = String(item.description).slice(0, 450);
        if (cache[text]) { item.descriptionZh = cache[text]; continue; }
        try {
          const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=en%7Czh-CN`;
          const data = await fetchJSON(url, {}, 12000);
          const translated = data?.responseData?.translatedText;
          if (translated && typeof translated === 'string' && !/MYMEMORY/i.test(translated)) {
            item.descriptionZh = translated;
            cache[text] = translated;
          }
        } catch (_) { /* 翻译失败保留原文 */ }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, pending.length) }, () => worker()));
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch (_) {}
    return items;
  }

  function mergeRemoteItems(primary, extra, limit = 100) {
    const seen = new Set();
    const merged = [];
    for (const item of [...(primary || []), ...(extra || [])]) {
      if (merged.length >= limit) break;
      const key = String(item?.fullName || '').toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
    return merged.map((item, index) => ({ ...item, rank: index + 1 }));
  }

  async function fetchOssRadarItems() {
    const data = await fetchJSON('https://ossradar.net/api/v1/trending', {}, 15000);
    if (!Array.isArray(data?.repos) || !data.repos.length) throw new Error('OSS Radar 空榜单');
    return data.repos.slice(0, 100).map((repo, index) => {
      const [owner, name] = String(repo.fullName || '').split('/');
      return makeItem(index, {
        owner,
        name,
        fullName: repo.fullName,
        url: repo.url,
        description: repo.description,
        language: repo.language,
        stars: repo.stars,
        forks: repo.forks,
        starsGained: repo.starsGained24h,
        gainedLabel: `24 小时 +${formatCompact(repo.starsGained24h || 0)} Star`,
        topics: (repo.topics || []).slice(0, 4),
        createdAt: repo.createdAt,
        pushedAt: repo.pushedAt,
      });
    });
  }

  async function fetchSearchRaw(days, minStars) {
    const query = `${days ? `created:>=${new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)} ` : ''}stars:>=${minStars}`;
    const queryString = `q=${encodeURIComponent(query)}&sort=stars&order=desc&per_page=100`;
    let data = null;
    let lastError = null;
    for (const base of [GITHUB_SEARCH, GITHUB_SEARCH_MIRROR]) {
      try {
        data = await fetchJSON(`${base}?${queryString}`, {}, 15000);
        if (Array.isArray(data?.items) && data.items.length) break;
        throw new Error('空榜单');
      } catch (error) {
        lastError = error;
        data = null;
      }
    }
    if (!data?.items?.length) throw lastError || new Error('空榜单');
    return data.items;
  }

  function mapSearchItems(rawItems, period) {
    const days = period === 'quarterly' ? 90 : period === 'yearly' ? 365 : period === 'weekly' ? 7 : null;
    return rawItems.map((repo, index) => makeItem(index, {
      owner: repo.owner?.login,
      name: repo.name,
      fullName: repo.full_name,
      url: repo.html_url,
      description: repo.description,
      language: repo.language,
      stars: repo.stargazers_count,
      forks: repo.forks_count,
      avatar: repo.owner?.avatar_url,
      topics: (repo.topics || []).slice(0, 4),
      createdAt: repo.created_at,
      pushedAt: repo.pushed_at,
      starsGained: days ? repo.stargazers_count : null,
      gainedLabel: days
        ? `近 ${days} 天新建 · 累计 ${formatCompact(repo.stargazers_count || 0)} Star`
        : '历史累计 Star',
    }));
  }

  async function fetchTrending(period) {
    const data = await fetchJSON(`${GITSTOCK}?period=${period}&description_lang=zh`);
    if (!Array.isArray(data.items) || !data.items.length) throw new Error('空榜单');
    const word = period === 'daily' ? '今日' : '本周';
    let items = data.items.map((item, index) => makeItem(index, {
      owner: item.owner,
      name: item.repo,
      fullName: `${item.owner}/${item.repo}`,
      url: item.github_url,
      description: item.description,
      descriptionZh: item.description || null,
      language: item.language,
      languageColor: item.language_color,
      stars: item.stars,
      forks: item.forks,
      starsGained: item.stars_gained,
      gainedLabel: `${word} +${formatCompact(item.stars_gained || 0)} Star`,
    }));
    // 原始日/周榜通常只有 13~25 条，补充到最多 100 条
    if (items.length < 100) {
      try {
        if (period === 'daily') {
          items = mergeRemoteItems(items, await fetchOssRadarItems(), 100);
        } else {
          const extra = mapSearchItems(await fetchSearchRaw(7, 30), 'weekly');
          items = mergeRemoteItems(items, extra, 100);
        }
      } catch (error) {
        console.warn('[remote] 补充榜单条目失败', error.message);
      }
    }
    return makeBoard(period, items, { capturedAt: data.date ? `${data.date} UTC 快照` : null });
  }

  async function fetchSearch(period) {
    const days = period === 'quarterly' ? 90 : period === 'yearly' ? 365 : null;
    const minStars = period === 'quarterly' ? 100 : period === 'yearly' ? 300 : 1000;
    const rawItems = await fetchSearchRaw(days, minStars);
    const items = mapSearchItems(rawItems, period);
    return makeBoard(period, items, { capturedAt: '实时' });
  }

  async function fetchDirectBoards(options = {}) {
    const tasks = [
      ['daily', () => fetchTrending('daily')],
      ['weekly', () => fetchTrending('weekly')],
      ['quarterly', () => fetchSearch('quarterly')],
      ['yearly', () => fetchSearch('yearly')],
      ['all', () => fetchSearch('all')],
    ];
    const results = await Promise.all(tasks.map(async ([period, fn]) => {
      try {
        return [period, await fn()];
      } catch (error) {
        console.warn('[remote] 获取失败', period, error.message);
        return [period, null];
      }
    }));
    const boards = {};
    const status = [];
    for (const [period, board] of results) {
      boards[period] = board || makeBoard(period, [], {});
      if (!board) boards[period].meta.error = '公开数据源暂时不可用';
      status.push({
        period, label: CONFIG[period].label, sourceName: boards[period].meta.sourceName,
        fetchedAt: boards[period].meta.fetchedAt, stale: !board,
        error: boards[period].meta.error, count: boards[period].items.length,
      });
    }
    return { updatedAt: new Date().toISOString(), boards, status };
  }

  async function fetchBoards(options = {}) {
    return fetchDirectBoards(options);
  }

  // 版本清单：静态部署时为一台可访问的 version.json
  async function fetchVersion() {
    const data = await fetchJSON(`${ONLINE_BASE}/version.json`, {}, 10000);
    const downloads = data?.manifest?.downloads || {};
    for (const item of Object.values(downloads)) {
      if (item?.url?.startsWith('/')) item.url = `${ONLINE_BASE}${item.url}`;
    }
    return data;
  }

  // 静态部署没有服务端拉取历史，返回空列表由界面降级展示
  async function fetchUpdates() {
    return { updates: [] };
  }

  global.GTHRemoteData = {
    fetchBoards, fetchVersion, fetchUpdates, translateItems,
    ONLINE_BASE, translate: translateItems,
  };
})(window);
