'use strict';

/**
 * 无本地后端时使用（Android / Capacitor 包内 WebView、或纯静态部署）
 * 策略：优先走云端聚合接口（国内访问快、服务端已缓存并翻译），失败再退回浏览器直连公开数据源。
 */
(function (global) {
  const GITSTOCK = 'https://gitstock.org/api/v1/github/trending';
  const GITHUB_SEARCH = 'https://api.github.com/search/repositories';
  const GITHUB_SEARCH_MIRROR = 'https://gh-proxy.com/' + GITHUB_SEARCH;
  const ONLINE_BASE = 'https://github-trend-radar-89629.app.workbuddy.host';
  const ONLINE_CODE = '7UHZWIG4LG';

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

  async function fetchTrending(period) {
    const data = await fetchJSON(`${GITSTOCK}?period=${period}&description_lang=zh`);
    if (!Array.isArray(data.items) || !data.items.length) throw new Error('空榜单');
    const word = period === 'daily' ? '今日' : '本周';
    const items = data.items.map((item, index) => makeItem(index, {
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
    return makeBoard(period, items, { capturedAt: data.date ? `${data.date} UTC 快照` : null });
  }

  async function fetchSearch(period, options = {}) {
    const translate = options.translate !== false;
    const days = period === 'quarterly' ? 90 : period === 'yearly' ? 365 : null;
    const minStars = period === 'quarterly' ? 100 : period === 'yearly' ? 300 : 1000;
    const query = `${days ? `created:>=${new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)} ` : ''}stars:>=${minStars}`;
    const queryString = `q=${encodeURIComponent(query)}&sort=stars&order=desc&per_page=30`;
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
    const items = data.items.map((repo, index) => makeItem(index, {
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
    if (translate) await translateItems(items);
    return makeBoard(period, items, { capturedAt: '实时' });
  }

  // 云端聚合接口：服务端已缓存榜单并完成翻译，国内访问速度最快
  async function fetchCloudBoards() {
    const data = await fetchJSON(`${ONLINE_BASE}/api/boards?sharecode=${ONLINE_CODE}`, {}, 8000);
    const boards = data?.boards || {};
    if (!Object.values(boards).some((board) => board?.items?.length)) throw new Error('云端榜单为空');
    return data;
  }

  async function fetchDirectBoards(options = {}) {
    const translate = options.translate !== false;
    const tasks = [
      ['daily', () => fetchTrending('daily')],
      ['weekly', () => fetchTrending('weekly')],
      ['quarterly', () => fetchSearch('quarterly', { translate })],
      ['yearly', () => fetchSearch('yearly', { translate })],
      ['all', () => fetchSearch('all', { translate })],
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
    // 优先云端聚合接口，失败后回退到浏览器直连
    try {
      const cloud = await fetchCloudBoards();
      return cloud;
    } catch (error) {
      console.warn('[remote] 云端接口不可用，回退直连:', error.message);
    }
    return fetchDirectBoards(options);
  }

  async function fetchVersion() {
    const data = await fetchJSON(`${ONLINE_BASE}/api/version?sharecode=${ONLINE_CODE}`, {}, 10000);
    const downloads = data?.manifest?.downloads || {};
    for (const item of Object.values(downloads)) {
      if (item?.url?.startsWith('/')) item.url = `${ONLINE_BASE}${item.url}`;
    }
    return data;
  }

  async function fetchUpdates() {
    const data = await fetchJSON(`${ONLINE_BASE}/api/updates?limit=30&sharecode=${ONLINE_CODE}`, {}, 10000);
    return data;
  }

  global.GTHRemoteData = {
    fetchBoards, fetchVersion, fetchUpdates, translateItems,
    ONLINE_BASE, ONLINE_CODE, translate: translateItems,
  };
})(window);
