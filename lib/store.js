'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  fetchTrendingBoard,
  fetchQuarterlyBoard,
  fetchYearlyBoard,
  fetchAllBoard,
} = require('./sources');
const { translateItems } = require('./translate');
const { record: recordHistory, diffItems } = require('./history');

const DATA_DIR = process.env.GTH_DATA_DIR || path.join(__dirname, '..', 'data');
const CACHE_FILE = path.join(DATA_DIR, 'cache.json');
// 缓存结构版本：抓取策略或条目上限变化时递增，旧版本写入的缓存会被判定为过期并自动重拉
const CACHE_SCHEMA = 2;
const HOUR = 60 * 60 * 1000;

const PERIODS = {
  daily: {
    key: 'daily', label: '每日', shortLabel: '日榜', window: '今天',
    sourceName: 'GitHub Trending',
    sourceUrl: 'https://github.com/trending?since=daily',
    methodology: '采用当日涨星数排名，数据源多源级联，界面显示实际命中的来源。',
    ttl: 2 * HOUR,
    fetch: () => fetchTrendingBoard('daily'),
  },
  weekly: {
    key: 'weekly', label: '每周', shortLabel: '周榜', window: '本周',
    sourceName: 'GitHub Trending',
    sourceUrl: 'https://github.com/trending?since=weekly',
    methodology: '采用本周涨星数排名，数据源多源级联，界面显示实际命中的来源。',
    ttl: 4 * HOUR,
    fetch: () => fetchTrendingBoard('weekly'),
  },
  quarterly: {
    key: 'quarterly', label: '每季度', shortLabel: '季榜', window: '近 90 天',
    sourceName: 'GitHub Search API',
    sourceUrl: 'https://docs.github.com/en/rest/search',
    methodology: '官方 Trending 无季度榜：近 90 天新建项目按累计 Star 排序，近似区间增量。',
    ttl: 12 * HOUR,
    fetch: fetchQuarterlyBoard,
  },
  yearly: {
    key: 'yearly', label: '每年', shortLabel: '年榜', window: '近 365 天',
    sourceName: 'GitHub Search API',
    sourceUrl: 'https://docs.github.com/en/rest/search',
    methodology: '官方 Trending 无年榜：近 365 天新建项目按累计 Star 排序，反映年度新项目热度。',
    ttl: 24 * HOUR,
    fetch: fetchYearlyBoard,
  },
  all: {
    key: 'all', label: '总榜', shortLabel: '总榜', window: '全部时间',
    sourceName: 'GitHub Search API',
    sourceUrl: 'https://docs.github.com/en/rest/search',
    methodology: 'GitHub 全站历史累计 Star 排名，不代表近期涨速。',
    ttl: 24 * HOUR,
    fetch: fetchAllBoard,
  },
};

const ORDER = ['daily', 'weekly', 'quarterly', 'yearly', 'all'];

let cache = {};
let refreshing = {};
let initialized = false;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ensureCacheFile() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(CACHE_FILE)) fs.writeFileSync(CACHE_FILE, '{}', 'utf8');
}

function loadCache() {
  ensureCacheFile();
  try {
    const raw = fs.readFileSync(CACHE_FILE, 'utf8');
    cache = raw.trim() ? JSON.parse(raw) : {};
  } catch (error) {
    console.error('[store] 读取缓存失败，以空缓存启动:', error.message);
    cache = {};
  }
  initialized = true;
}

function persistCache() {
  ensureCacheFile();
  const temp = `${CACHE_FILE}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(cache), 'utf8');
  fs.renameSync(temp, CACHE_FILE);
}

function buildSummary(items) {
  if (!items.length) {
    return { count: 0, totalStars: 0, totalGained: 0, topLanguage: '—', avgStars: 0 };
  }
  const languageCount = {};
  let totalStars = 0;
  let totalGained = 0;
  for (const item of items) {
    totalStars += item.stars || 0;
    totalGained += item.starsGained || 0;
    if (item.language) languageCount[item.language] = (languageCount[item.language] || 0) + 1;
  }
  const topLanguage = Object.entries(languageCount).sort((a, b) => b[1] - a[1])[0]?.[0] || '—';
  return {
    count: items.length,
    totalStars,
    totalGained,
    topLanguage,
    avgStars: Math.round(totalStars / items.length),
  };
}

function buildMeta(config, result, options = {}) {
  return {
    period: config.key,
    label: config.label,
    window: config.window,
    sourceName: result?.sourceName || config.sourceName,
    sourceUrl: result?.sourceUrl || config.sourceUrl,
    methodology: result?.methodology || config.methodology,
    capturedAt: result?.capturedAt || null,
    fetchedAt: options.fetchedAt || new Date().toISOString(),
    stale: Boolean(options.stale),
    error: options.error || null,
    schema: CACHE_SCHEMA,
  };
}

function getBoard(period) {
  if (!initialized) loadCache();
  const config = PERIODS[period];
  if (!config) return null;
  const cached = cache[period];

  if (cached?.items?.length) {
    const age = Date.now() - new Date(cached.meta?.fetchedAt || 0).getTime();
    const schemaStale = cached.meta?.schema !== CACHE_SCHEMA;
    return { ...cached, meta: { ...cached.meta, stale: schemaStale || age > config.ttl } };
  }
  return {
    meta: buildMeta(config, null, { stale: true, error: '尚未拉取数据，正在后台获取…' }),
    items: [],
    summary: buildSummary([]),
  };
}

async function refreshPeriod(period, force = false, trigger = null) {
  if (!initialized) loadCache();
  const config = PERIODS[period];
  if (!config) throw new Error(`未知榜单: ${period}`);
  if (refreshing[period] && !force) return refreshing[period];

  const task = (async () => {
    const fetchedAt = new Date().toISOString();
    const previousItems = cache[period]?.items || [];
    let result;
    let error = null;

    try {
      result = await config.fetch();
      if (!result?.items?.length) throw new Error('所有数据源均未返回有效榜单');
      // 翻译失败不影响榜单本身，translateItems 内部已逐条降级
      if (process.env.GTH_TRANSLATE !== '0') {
        await translateItems(result.items);
      }
    } catch (fetchError) {
      error = fetchError.message;
      console.error(`[store] ${period} 全部数据源失败: ${error}`);
      const previous = cache[period];
      if (previous?.items?.length) {
        recordHistory({
          period, label: config.label, at: fetchedAt, status: 'failed',
          trigger: trigger || (force ? 'manual' : 'auto'),
          sourceName: previous.meta?.sourceName || config.sourceName,
          count: previous.items.length, error, changes: null,
        });
        return {
          ...previous,
          meta: { ...previous.meta, stale: true, error },
        };
      }
      return {
        meta: buildMeta(config, null, { stale: true, error }),
        items: [],
        summary: buildSummary([]),
      };
    }

    const board = {
      meta: buildMeta(config, result, { fetchedAt, error }),
      items: result.items.map((item, index) => ({ ...item, rank: index + 1 })),
      summary: buildSummary(result.items),
    };
    cache[period] = board;
    persistCache();
    recordHistory({
      period, label: config.label, at: fetchedAt, status: 'success',
      trigger: trigger || (force ? 'manual' : 'auto'),
      sourceName: result.sourceName || config.sourceName,
      count: board.items.length, error: null,
      changes: previousItems.length ? diffItems(previousItems, board.items) : null,
    });
    console.log(
      `[store] ${period} 已刷新：${result.items.length} 项 · 来源=${result.sourceName}` +
      (error ? ` · 警告=${error}` : '')
    );
    return board;
  })();

  refreshing[period] = task;
  try {
    return await task;
  } finally {
    delete refreshing[period];
  }
}

function needsRefresh(period) {
  if (!initialized) loadCache();
  const config = PERIODS[period];
  if (!config) return false;
  const cached = cache[period];
  if (!cached?.items?.length) return true;
  if (cached.meta?.schema !== CACHE_SCHEMA) return true;
  return Date.now() - new Date(cached.meta?.fetchedAt || 0).getTime() > config.ttl;
}

async function refreshDue() {
  const due = ORDER.filter((period) => needsRefresh(period));
  for (let index = 0; index < due.length; index += 1) {
    if (index > 0) await sleep(2000); // 降低 GitHub 限流概率
    try {
      await refreshPeriod(due[index]);
    } catch (error) {
      console.error(`[store] ${due[index]} 定时刷新异常:`, error.message);
    }
  }
  return due;
}

function getAllBoards() {
  const boards = {};
  for (const period of ORDER) boards[period] = getBoard(period);
  return boards;
}

function getStatus() {
  if (!initialized) loadCache();
  return ORDER.map((period) => {
    const board = getBoard(period);
    const config = PERIODS[period];
    const fetchedAt = board.meta?.fetchedAt || null;
    return {
      period,
      label: config.label,
      sourceName: board.meta?.sourceName || config.sourceName,
      capturedAt: board.meta?.capturedAt || null,
      fetchedAt,
      stale: Boolean(board.meta?.stale),
      error: board.meta?.error || null,
      nextRefreshAt: fetchedAt
        ? new Date(new Date(fetchedAt).getTime() + config.ttl).toISOString()
        : null,
      count: board.items.length,
    };
  });
}

module.exports = {
  PERIODS,
  ORDER,
  getBoard,
  getAllBoards,
  getStatus,
  refreshPeriod,
  refreshDue,
  loadCache,
  needsRefresh,
};
