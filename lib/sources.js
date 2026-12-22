'use strict';

/**
 * 数据源层（多源级联）
 * - 日/周：GitStock → Lessx → GitHub Trending 官方页 → GitHub Search API
 * - 季/年：GitHub Search API → OSS Radar 近似数据
 * - 总榜：GitHub Search API → 精选仓库 Core API 实时数据
 *
 * 任何单一数据源失败都会自动降级，保证榜单不空白。
 */

const TRENDING_URL = 'https://github.com/trending';
const API_URL = process.env.GITHUB_API_URL || 'https://api.github.com';
// 国内可直连的 GitHub API 镜像（GitHub Releases / raw 加速服务同样代理 api.github.com）
const GH_PROXY_API = 'https://gh-proxy.com/https://api.github.com';
const GITSTOCK_URL = 'https://gitstock.org/api/v1/github';
const LESSX_URL = 'https://githubtrending.lessx.xyz';
const OSSRADAR_URL = 'https://ossradar.net/api/v1';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 GitHubTrendHub/1.0';

const TOP_SEED_REPOS = [
  'freeCodeCamp/freeCodeCamp', 'facebook/react', 'microsoft/vscode', 'vuejs/vue',
  'tensorflow/tensorflow', 'torvalds/linux', 'nodejs/node', 'electron/electron',
  'kubernetes/kubernetes', 'rust-lang/rust', 'golang/go', 'python/cpython',
  'moby/moby', 'vercel/next.js', 'vitejs/vite', 'tailwindlabs/tailwindcss',
  'public-apis/public-apis', 'microsoft/TypeScript', 'ansible/ansible', 'django/django',
  'laravel/laravel', 'denoland/deno', 'pytorch/pytorch', 'apache/spark',
  'elastic/elasticsearch', 'home-assistant/core', 'OHF-Team/oh-my-opencode',
  'langchain-ai/langchain', 'ollama/ollama', 'n8n-io/n8n',
];

function decodeEntities(text) {
  if (!text) return '';
  return String(text)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function stripTags(html) {
  return decodeEntities(
    String(html || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
  ).trim();
}

function parseCount(text) {
  const raw = stripTags(text).replace(/,/g, '');
  const match = raw.match(/(\d+(?:\.\d+)?)\s*([kKmM])?/);
  if (!match) return 0;
  const value = Number(match[1]);
  const unit = (match[2] || '').toLowerCase();
  if (unit === 'k') return Math.round(value * 1000);
  if (unit === 'm') return Math.round(value * 1000000);
  return Math.round(value);
}

function formatCompact(value) {
  if (value >= 1000000) return `${(value / 1000000).toFixed(1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'User-Agent': UA,
        'Accept-Language': 'en-US,en;q=0.9',
        ...(options.headers || {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJSON(url, options = {}, timeoutMs = 20000) {
  const response = await fetchWithTimeout(url, options, timeoutMs);
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`HTTP ${response.status} ${body.slice(0, 120)}`);
  }
  return response.json();
}

function normalizeRepo(input, overrides = {}) {
  const owner = input.owner || input.fullName?.split('/')[0] || '';
  const name = input.name || input.repo || input.fullName?.split('/')[1] || '';
  return {
    rank: input.rank || 0,
    owner,
    name,
    fullName: input.fullName || `${owner}/${name}`,
    url: input.url || input.github_url || input.repository || `https://github.com/${owner}/${name}`,
    description: input.description || '',
    descriptionZh: input.descriptionZh || null,
    language: input.language || '未标注',
    languageColor: input.language_color || input.languageColor || '#8b949e',
    stars: Number(input.stars) || 0,
    forks: Number(input.forks) || 0,
    starsGained: input.starsGained ?? input.stars_gained ?? null,
    gainedLabel: input.gainedLabel || '',
    avatar: input.avatar || `https://github.com/${owner}.png?size=80`,
    topics: input.topics || [],
    createdAt: input.created_at || input.createdAt || null,
    pushedAt: input.pushed_at || input.pushedAt || null,
    ...overrides,
  };
}

/** GitHub 官方 Trending 页面（部分网络环境不可直连） */
async function scrapeTrending(since) {
  const url = `${TRENDING_URL}?since=${since}`;
  const response = await fetchWithTimeout(url, {
    headers: { Accept: 'text/html,application/xhtml+xml' },
  });
  if (!response.ok) throw new Error(`GitHub Trending 返回 HTTP ${response.status}`);
  const html = await response.text();
  if (!html.includes('Box-row')) throw new Error('Trending 页面结构变化，未找到榜单');

  const blocks = html.split(/<article[^>]*class="[^"]*Box-row[^"]*"[^>]*>/i).slice(1);
  const items = [];
  for (const block of blocks) {
    const h2 = block.match(/<h2[\s\S]*?<\/h2>/i)?.[0] || '';
    const repoMatch = h2.match(/href="\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)"/);
    if (!repoMatch) continue;
    const gainedText = stripTags(block.match(/float-sm-right[^>]*>([\s\S]*?)<\/span>/i)?.[1]);
    const avatar = h2.match(/<img[^>]*src="([^"]*avatars[^"]*)"/i)?.[1];
    items.push(
      normalizeRepo({
        owner: repoMatch[1],
        name: repoMatch[2],
        description: stripTags(block.match(/<p[^>]*class="[^"]*col-9[^"]*"[^>]*>([\s\S]*?)<\/p>/i)?.[1]),
        language: stripTags(block.match(/itemprop="programmingLanguage"[^>]*>([\s\S]*?)</i)?.[1]),
        languageColor: block.match(/repo-language-color[^>]*style="[^"]*background-color:\s*([^;"]+)/i)?.[1]?.trim(),
        stars: parseCount(block.match(/href="\/[^"]+\/stargazers"[^>]*>([\s\S]*?)<\/a>/i)?.[1]),
        forks: parseCount(block.match(/href="\/[^"]+\/forks"[^>]*>([\s\S]*?)<\/a>/i)?.[1]),
        starsGained: parseCount(gainedText),
        gainedLabel: gainedText || (since === 'daily' ? '今日新增' : '本周新增'),
        avatar,
      })
    );
  }
  if (!items.length) throw new Error('Trending 页面可访问但未解析出仓库');
  return items;
}

/** GitStock：GitHub 官方 Trending 的存档快照 API */
async function fromGitStock(period) {
  // description_lang=zh 直接使用 GitStock 已翻译好的简体中文描述，省去逐条翻译开销
  const data = await fetchJSON(`${GITSTOCK_URL}/trending?period=${period}&description_lang=zh`);
  if (!Array.isArray(data.items) || !data.items.length) throw new Error('GitStock 返回空榜单');
  const periodLabel = period === 'daily' ? '今日' : period === 'weekly' ? '本周' : '本月';
  return {
    items: data.items.map((item) =>
      normalizeRepo({
        ...item,
        descriptionZh: item.description || null,
        gainedLabel: `${periodLabel} +${formatCompact(item.stars_gained || 0)} Star`,
      })
    ),
    sourceName: 'GitStock · GitHub Trending 存档',
    sourceUrl: 'https://gitstock.org/api',
    capturedAt: data.date ? `${data.date} UTC 快照` : null,
  };
}

/** Lessx：实时 GitHub Trending JSON API */
async function fromLessx(period) {
  const data = await fetchJSON(`${LESSX_URL}/trending?since=${period}`);
  if (!Array.isArray(data) || !data.length) throw new Error('Lessx 返回空榜单');
  const periodLabel = period === 'daily' ? 'today' : period === 'weekly' ? 'this week' : 'this month';
  return {
    items: data.map((item) => {
      const [owner, name] = (item.name || '').split('/');
      return normalizeRepo({
        owner,
        name,
        fullName: item.name,
        url: item.repository,
        description: item.description,
        language: item.language,
        stars: parseCount(item.stars),
        forks: parseCount(item.forks),
        starsGained: parseCount(item.increased),
        gainedLabel: `${periodLabel} +${formatCompact(parseCount(item.increased))} Star`,
        avatar: item.builders?.[0]?.avatar?.replace(/&amp;/g, '&'),
      });
    }),
    sourceName: 'Lessx · GitHub Trending 实时 API',
    sourceUrl: 'https://github.com/larryteal/githubtrending',
    capturedAt: '实时',
  };
}

/** OSS Radar：24 小时涨星榜 */
async function fromOssRadar() {
  const data = await fetchJSON(`${OSSRADAR_URL}/trending`);
  if (!Array.isArray(data.repos) || !data.repos.length) throw new Error('OSS Radar 返回空榜单');
  return {
    items: data.repos.map((repo) =>
      normalizeRepo({
        ...repo,
        starsGained: repo.starsGained24h,
        gainedLabel: `24 小时 +${formatCompact(repo.starsGained24h || 0)} Star`,
        languageColor: undefined,
      })
    ),
    sourceName: 'OSS Radar · 24h 涨星榜',
    sourceUrl: 'https://ossradar.net/developers',
    capturedAt: data.generatedAt,
  };
}

/** OSS Radar：年度涨星榜（可能只覆盖部分年份） */
async function fromOssRadarYearly() {
  const year = new Date().getUTCFullYear();
  const data = await fetchJSON(`${OSSRADAR_URL}/yearly/${year}`);
  if (!Array.isArray(data.repos) || !data.repos.length) throw new Error('OSS Radar 年度榜为空');
  return {
    items: data.repos.slice(0, 100).map((repo, index) =>
      normalizeRepo({
        rank: index + 1,
        ...repo,
        gainedLabel: `${data.complete === false ? '年内已统计区间' : '全年'} +${formatCompact(repo.starsGained || 0)} Star`,
      })
    ),
    sourceName: 'OSS Radar · 年度涨星榜' + (data.complete === false ? '（部分年份）' : ''),
    sourceUrl: data.pageUrl || 'https://ossradar.net',
    capturedAt: data.coverage || data.dataThrough,
  };
}

/** OSS Radar：近 30 天新建项目榜，作为季度榜降级数据 */
async function fromOssRadarNew() {
  const data = await fetchJSON(`${OSSRADAR_URL}/new`);
  if (!Array.isArray(data.repos) || !data.repos.length) throw new Error('OSS Radar 新项目榜为空');
  return {
    items: data.repos.slice(0, 100).map((repo, index) =>
      normalizeRepo({
        rank: index + 1,
        ...repo,
        gainedLabel: `近 7 天 +${formatCompact(repo.starsGained7d || 0)} Star`,
      })
    ),
    sourceName: 'OSS Radar · 近 30 天新建项目榜（季度近似）',
    sourceUrl: 'https://ossradar.net/developers',
    capturedAt: data.generatedAt,
  };
}

/** GitHub Search API */
async function searchRepos(options = {}) {
  const { days, minStars = 100, language, limit = 100, baseUrl = API_URL } = options;
  const parts = [];
  if (days) parts.push(`created:>=${new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)}`);
  parts.push(`stars:>=${minStars}`);
  if (language) parts.push(`language:${language}`);

  const query = parts.join(' ');
  const url =
    `${baseUrl}/search/repositories?q=${encodeURIComponent(query)}` +
    `&sort=stars&order=desc&per_page=${limit}`;
  const headers = { Accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

  const data = await fetchJSON(url, { headers }, 25000);
  if (!Array.isArray(data.items)) throw new Error('Search API 响应缺少 items');

  return data.items.map((repo, index) =>
    normalizeRepo({
      rank: index + 1,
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
    })
  );
}

/** 总榜降级：精选高星仓库，通过 Core API 取实时数据 */
async function fromSeedCore() {
  const headers = { Accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const results = [];
  for (const fullName of TOP_SEED_REPOS) {
    try {
      const repo = await fetchJSON(`${API_URL}/repos/${fullName}`, { headers }, 12000);
      results.push(
        normalizeRepo({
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
          gainedLabel: '历史累计 Star',
        })
      );
    } catch (_) {
      // 单个仓库失败不影响整体
    }
  }
  if (!results.length) throw new Error('Core API 未能获取任何仓库');
  results.sort((a, b) => b.stars - a.stars);
  return {
    items: results.map((item, index) => ({ ...item, rank: index + 1 })),
    sourceName: 'GitHub Core API · 精选高星仓库',
    sourceUrl: 'https://docs.github.com/en/rest/repos',
    capturedAt: '实时',
  };
}

/** 依次尝试多个数据源，返回第一个成功的结果 */
async function trySources(sources) {
  const errors = [];
  for (const source of sources) {
    try {
      const result = await source.fn();
      if (result?.items?.length) return result;
      errors.push(`${source.name}: 空数据`);
    } catch (error) {
      errors.push(`${source.name}: ${error.message}`);
      console.warn(`[sources] ${source.name} 失败: ${error.message}`);
    }
  }
  throw new Error(errors.join(' | '));
}

/** 合并主榜与补充榜（按 fullName 去重，补齐到 100 条并重排 rank） */
function mergeBoardItems(primary, extra, limit = 100) {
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

/** 日榜 / 周榜 */
function fetchTrendingBoard(period) {
  const label = period === 'daily' ? '今日' : '本周';
  return trySources([
    { name: 'GitStock', fn: () => fromGitStock(period) },
    { name: 'Lessx', fn: () => fromLessx(period) },
    { name: 'GitHub 官方页', fn: async () => ({
        items: await scrapeTrending(period),
        sourceName: 'GitHub 官方 Trending',
        sourceUrl: `${TRENDING_URL}?since=${period}`,
        capturedAt: '实时',
      }) },
    { name: 'GitHub Search', fn: async () => ({
        items: await searchRepos({ days: period === 'daily' ? 1 : 7, minStars: period === 'daily' ? 10 : 30 }),
        sourceName: 'GitHub Search API（新建项目近似）',
        sourceUrl: 'https://docs.github.com/en/rest/search',
        capturedAt: '实时',
      }) },
    { name: 'GitHub 镜像', fn: async () => ({
        items: await searchRepos({
          days: period === 'daily' ? 1 : 7,
          minStars: period === 'daily' ? 10 : 30,
          baseUrl: GH_PROXY_API,
        }),
        sourceName: 'GitHub Search API（国内镜像）',
        sourceUrl: GH_PROXY_API,
        capturedAt: '实时',
      }) },
    { name: 'OSS Radar', fn: fromOssRadar },
  ]).then(async (result) => {
    let items = result.items || [];
    // 日/周榜原始数据源通常只给 13~25 条，补充到最多 100 条：
    // 日榜补充 OSS Radar 的 24h 涨星项目，周榜补充近 7 天新建、按累计 Star 排序的项目。
    if (items.length < 100) {
      try {
        if (period === 'daily') {
          const extra = await fromOssRadar();
          items = mergeBoardItems(items, extra.items, 100);
        } else {
          const extra = await searchRepos({ days: 7, minStars: 30, limit: 100 });
          items = mergeBoardItems(items, extra, 100);
        }
      } catch (error) {
        console.warn('[sources] 补充榜单条目失败:', error.message);
      }
    }
    const supplementNote = period === 'daily'
      ? '不足时补充 OSS Radar 24 小时涨星项目。'
      : '不足时补充近 7 天新建、按累计 Star 排序的项目（卡片会标明口径）。';
    return {
      ...result,
      items,
      methodology: `${label}涨星榜：优先使用 ${result.sourceName} 公布的涨星数；${supplementNote}`,
    };
  });
}

/** 季榜 */
function fetchQuarterlyBoard() {
  return trySources([
    { name: 'GitHub Search', fn: async () => ({
        items: await searchRepos({ days: 90, minStars: 100 }),
        sourceName: 'GitHub Search API',
        sourceUrl: 'https://docs.github.com/en/rest/search',
        capturedAt: '实时',
      }) },
    { name: 'GitHub 镜像', fn: async () => ({
        items: await searchRepos({ days: 90, minStars: 100, baseUrl: GH_PROXY_API }),
        sourceName: 'GitHub Search API（国内镜像）',
        sourceUrl: GH_PROXY_API,
        capturedAt: '实时',
      }) },
    { name: 'OSS Radar', fn: fromOssRadarNew },
  ]).then((result) => ({
    ...result,
    methodology:
      'GitHub 官方 Trending 无季度榜：取近 90 天新建、按累计 Star 排序的项目；新建项目的累计 Star 近似区间增量。',
  }));
}

/** 年榜 */
function fetchYearlyBoard() {
  return trySources([
    { name: 'GitHub Search', fn: async () => ({
        items: await searchRepos({ days: 365, minStars: 300 }),
        sourceName: 'GitHub Search API',
        sourceUrl: 'https://docs.github.com/en/rest/search',
        capturedAt: '实时',
      }) },
    { name: 'GitHub 镜像', fn: async () => ({
        items: await searchRepos({ days: 365, minStars: 300, baseUrl: GH_PROXY_API }),
        sourceName: 'GitHub Search API（国内镜像）',
        sourceUrl: GH_PROXY_API,
        capturedAt: '实时',
      }) },
    { name: 'OSS Radar', fn: fromOssRadarYearly },
  ]).then((result) => ({
    ...result,
    methodology:
      'GitHub 官方 Trending 无年榜：优先取近 365 天新建项目按累计 Star 排序；若降级到 OSS Radar，则为年内涨星榜（可能仅覆盖部分年份）。',
  }));
}

/** 总榜 */
function fetchAllBoard() {
  return trySources([
    { name: 'GitHub Search', fn: async () => ({
        items: await searchRepos({ minStars: 1000 }),
        sourceName: 'GitHub Search API',
        sourceUrl: 'https://docs.github.com/en/rest/search',
        capturedAt: '实时',
      }) },
    { name: 'GitHub 镜像', fn: async () => ({
        items: await searchRepos({ minStars: 1000, baseUrl: GH_PROXY_API }),
        sourceName: 'GitHub Search API（国内镜像）',
        sourceUrl: GH_PROXY_API,
        capturedAt: '实时',
      }) },
    { name: 'Core API', fn: fromSeedCore },
  ]).then((result) => ({
    ...result,
    methodology: 'GitHub 全站历史累计 Star 排名（经典「最多星标仓库」口径），不代表近期涨速。',
  }));
}

module.exports = {
  fetchTrendingBoard,
  fetchQuarterlyBoard,
  fetchYearlyBoard,
  fetchAllBoard,
  scrapeTrending,
  searchRepos,
  fetchJSON,
  formatCompact,
  trySources,
};
