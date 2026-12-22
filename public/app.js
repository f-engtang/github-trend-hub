'use strict';

const PERIODS = [
  { key: 'daily', label: '每日', icon: '☀' },
  { key: 'weekly', label: '每周', icon: '◷' },
  { key: 'quarterly', label: '每季度', icon: '▦' },
  { key: 'yearly', label: '每年', icon: '◈' },
  { key: 'all', label: '总榜', icon: '★' },
];

const BOARDS_CACHE_KEY = 'gth:lastBoards';

function readSettingTranslate() {
  try {
    const direct = localStorage.getItem('gth:translate');
    if (direct !== null) return direct !== '0';
    // 兼容旧版本「原文」偏好
    return localStorage.getItem('gth:original') !== '1';
  } catch (_) {
    return true;
  }
}

const settings = {
  theme: (() => { try { return localStorage.getItem('gth:theme') || 'dark'; } catch (_) { return 'dark'; } })(),
  motion: (() => { try { return localStorage.getItem('gth:motion') !== '0'; } catch (_) { return true; } })(),
  translate: readSettingTranslate(),
};

const state = {
  period: 'daily',
  boards: {},
  status: [],
  search: '',
  language: '全部',
  sort: 'rank',
  view: (() => { try { return localStorage.getItem('gth:view') || 'card'; } catch (_) { return 'card'; } })(),
  loading: false,
};

const $ = (selector) => document.querySelector(selector);
const elements = {
  tabs: $('#periodTabs'),
  title: $('#boardTitle'),
  desc: $('#boardDesc'),
  sourceTag: $('#sourceTag'),
  capturedTag: $('#capturedTag'),
  windowTag: $('#windowTag'),
  stats: $('#heroStats'),
  chips: $('#languageChips'),
  list: $('#listContainer'),
  empty: $('#emptyState'),
  search: $('#searchInput'),
  sort: $('#sortSelect'),
  langToggle: $('#langToggle'),
  sync: $('#syncStatus'),
  syncText: $('#syncText'),
  refreshBtn: $('#refreshBtn'),
  themeBtn: $('#themeBtn'),
  settingsBtn: $('#settingsBtn'),
  settingsModal: $('#settingsModal'),
  settingsVersion: $('#settingsVersion'),
  aboutBtn: $('#aboutBtn'),
  aboutModal: $('#aboutModal'),
  aboutBody: $('#aboutBody'),
  toast: $('#toast'),
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatNumber(value) {
  const number = Number(value) || 0;
  if (number >= 1000000) return `${(number / 1000000).toFixed(1)}M`;
  if (number >= 1000) return `${(number / 1000).toFixed(1)}k`;
  return number.toLocaleString('zh-CN');
}

function relativeTime(iso) {
  if (!iso) return '—';
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff)) return '—';
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
  return `${Math.floor(diff / 86400000)} 天前`;
}

async function api(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) throw new Error(`请求失败 (${response.status})`);
  return response.json();
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => elements.toast.classList.remove('show'), 2600);
}

function setSyncStatus(kind, text) {
  elements.sync.className = `sync-status ${kind}`;
  elements.syncText.textContent = text;
}

/* ===== 主题 / 动效 / 翻译 设置 ===== */

const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
const lightQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;

function resolveTheme(pref) {
  if (pref === 'light') return 'light';
  if (pref === 'auto') return (lightQuery?.matches) ? 'light' : 'dark';
  return 'dark';
}

function applyTheme(pref, persist) {
  if (persist) {
    settings.theme = pref;
    try { localStorage.setItem('gth:theme', pref); } catch (_) {}
  }
  const resolved = resolveTheme(settings.theme);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themePref = settings.theme;
  const chromeColor = resolved === 'light' ? '#f3f6fb' : '#0a0e14';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', chromeColor);
  // 同步原生外壳：桌面端标题栏/窗口底色，安卓端状态栏与导航栏底色
  try { globalThis.gthDesktop?.setTheme?.(resolved); } catch (_) {}
  try { globalThis.GTHInstaller?.setChromeColor?.(chromeColor); } catch (_) {}
  document.querySelectorAll('#themeSegment button').forEach((button) => {
    button.classList.toggle('active', button.dataset.themePref === settings.theme);
  });
}

function applyMotion() {
  document.documentElement.dataset.motion = settings.motion ? 'on' : 'off';
  const toggle = $('#motionSwitch');
  if (toggle) toggle.setAttribute('aria-checked', String(settings.motion));
}

function applyTranslateSetting() {
  const toggle = $('#translateSwitch');
  if (toggle) toggle.setAttribute('aria-checked', String(settings.translate));
  updateLangToggle();
}

function motionEnabled() {
  if (!settings.motion) return false;
  return !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function pulse(element) {
  if (!element || !motionEnabled()) return;
  element.classList.remove('swapping');
  void element.offsetWidth;
  element.classList.add('swapping');
}

function pulsePanels() {
  pulse($('#heroPanel'));
  pulse($('#toolbar'));
}

function saveSetting(key, value) {
  try { localStorage.setItem(`gth:${key}`, String(value)); } catch (_) {}
}

const REPO_URL = 'https://github.com/f-engtang/github-trend-hub';
const REPO_LABEL = 'github.com/f-engtang/github-trend-hub';

// 当前端自己的版本号（桌面端 / 安卓端各自独立）
function currentAppVersion() {
  try {
    return globalThis.GTHUpdateCenter?.getCurrentVersion?.()
      || globalThis.GTHUpdateCenter?.APP_VERSION
      || '1.2.5';
  } catch (_) {
    return '1.2.5';
  }
}

// 外部链接统一交给原生壳打开：安卓走系统浏览器，桌面端走 shell.openExternal，网页端新窗口打开
function openExternal(url) {
  if (!/^https?:\/\//i.test(url || '')) return;
  try {
    if (globalThis.GTHInstaller?.openExternal) {
      globalThis.GTHInstaller.openExternal(url);
      return;
    }
  } catch (_) { /* 原生桥不可用时继续尝试其他方式 */ }
  try {
    if (globalThis.gthDesktop?.openExternal) {
      globalThis.gthDesktop.openExternal(url);
      return;
    }
  } catch (_) { /* 继续回退 */ }
  window.open(url, '_blank', 'noopener');
}

function syncSettingsUI() {
  applyTheme(settings.theme, false);
  applyMotion();
  applyTranslateSetting();
  if (elements.settingsVersion) {
    elements.settingsVersion.textContent = `GitHub 热榜雷达 · 当前版本 v${currentAppVersion()}`;
  }
}

function openSettings() {
  syncSettingsUI();
  elements.settingsModal.hidden = false;
}

function closeSettings() {
  elements.settingsModal.hidden = true;
}

function resetSettings() {
  applyTheme('dark', true);
  settings.motion = true;
  settings.translate = true;
  saveSetting('motion', 'on');
  saveSetting('translate', 'on');
  applyMotion();
  applyTranslateSetting();
  syncSettingsUI();
  renderList();
  showToast('已恢复默认设置');
}

/* ===== 榜单渲染 ===== */

function renderTabs() {
  elements.tabs.innerHTML = PERIODS.map((period) => {
    const count = state.boards[period.key]?.items?.length || 0;
    return `<button class="period-tab ${period.key === state.period ? 'active' : ''}" data-period="${period.key}">
      <span>${period.icon}</span>
      <span class="tab-full">${period.label}</span>
      <span class="tab-short">${period.label === '每季度' ? '季' : period.label === '每年' ? '年' : period.label === '总榜' ? '总' : period.label === '每日' ? '日' : '周'}</span>
      ${count ? `<span class="tab-count">${count}</span>` : ''}
    </button>`;
  }).join('');
}

function renderMeta(board) {
  const meta = board?.meta || {};
  const summary = board?.summary || { count: 0, totalStars: 0, totalGained: 0, topLanguage: '—' };
  elements.title.textContent = `${meta.label || PERIODS.find((p) => p.key === state.period)?.label || ''}热榜`;
  elements.desc.textContent = meta.methodology || '正在加载榜单说明…';
  elements.sourceTag.textContent = `数据源：${meta.sourceName || '—'}`;
  elements.capturedTag.textContent = `快照：${meta.capturedAt || relativeTime(meta.fetchedAt)}`;
  elements.windowTag.textContent = `区间：${meta.window || '—'}`;

  const isAll = state.period === 'all';
  const highlight = isAll
    ? { label: '最高单仓 Star', value: formatNumber(board?.items?.[0]?.stars || 0), className: 'blue' }
    : { label: '区间新增 Star', value: formatNumber(summary.totalGained), className: 'heat' };

  elements.stats.innerHTML = `
    <div class="stat" style="--i:0"><div class="stat-label">上榜项目</div><div class="stat-value">${summary.count || 0}</div></div>
    <div class="stat" style="--i:1"><div class="stat-label">Star 总量</div><div class="stat-value blue">${formatNumber(summary.totalStars)}</div></div>
    <div class="stat" style="--i:2"><div class="stat-label">${highlight.label}</div><div class="stat-value ${highlight.className}">${highlight.value}</div></div>
    <div class="stat" style="--i:3"><div class="stat-label">主流语言</div><div class="stat-value" title="${escapeHtml(summary.topLanguage)}">${escapeHtml(summary.topLanguage)}</div></div>
  `;
}

function renderLanguageChips(items) {
  const counts = {};
  items.forEach((item) => {
    const language = item.language || '未标注';
    counts[language] = (counts[language] || 0) + 1;
  });
  const languages = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 9).map(([name]) => name);
  if (!languages.includes(state.language)) state.language = '全部';
  const options = ['全部', ...languages];
  elements.chips.innerHTML = options.map((language) =>
    `<button class="lang-chip ${language === state.language ? 'active' : ''}" data-language="${escapeHtml(language)}">${escapeHtml(language)}</button>`
  ).join('');
}

function displayDescription(item) {
  if (!settings.translate) return item.description || '暂无项目描述';
  return item.descriptionZh || item.description || '暂无项目描述';
}

const ICONS = {
  star: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1L12 2Z"/></svg>',
  fork: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="5" r="2.5"/><circle cx="18" cy="5" r="2.5"/><circle cx="12" cy="19" r="2.5"/><path d="M6 7.5V12a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7.5"/></svg>',
};

function itemGainedLabel(item, meta) {
  if (item.gainedLabel) return item.gainedLabel;
  if (item.starsGained != null) {
    const periodWord = state.period === 'daily' ? '今日' : state.period === 'weekly' ? '本周' : state.period === 'quarterly' ? '近90天' : state.period === 'yearly' ? '近365天' : '';
    return `${periodWord} +${formatNumber(item.starsGained)} Star`;
  }
  return `★ ${formatNumber(item.stars)}`;
}

function renderCard(item, meta, index) {
  const topics = item.topics?.length
    ? `<div class="topics">${item.topics.map((topic) => `<span class="topic">${escapeHtml(topic)}</span>`).join('')}</div>`
    : '';
  return `<a class="repo-card" style="--i:${Math.min(index, 14)}" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">
    <div class="card-top">
      <div class="rank-badge ${item.rank <= 3 ? 'top' : ''}">${item.rank}</div>
      <div class="card-title-wrap">
        <div class="repo-name"><span class="repo-owner">${escapeHtml(item.owner)}/</span>${escapeHtml(item.name)}</div>
      </div>
      <span class="gained-pill">${escapeHtml(itemGainedLabel(item, meta))}</span>
    </div>
    <p class="repo-desc">${escapeHtml(displayDescription(item))}</p>
    <div class="card-meta">
      <span class="meta-item"><span class="lang-dot" style="background:${escapeHtml(item.languageColor || '#8b949e')}"></span>${escapeHtml(item.language)}</span>
      <span class="meta-item">${ICONS.star} ${formatNumber(item.stars)}</span>
      <span class="meta-item">${ICONS.fork} ${formatNumber(item.forks)}</span>
    </div>
    ${topics}
  </a>`;
}

function renderRow(item, meta, index) {
  return `<a class="table-row" style="--i:${Math.min(index, 14)}" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">
    <div class="rank-badge ${item.rank <= 3 ? 'top' : ''}">${item.rank}</div>
    <div class="repo-name"><span class="repo-owner">${escapeHtml(item.owner)}/</span>${escapeHtml(item.name)}</div>
    <div class="table-lang"><span class="lang-dot" style="background:${escapeHtml(item.languageColor || '#8b949e')}"></span><span>${escapeHtml(item.language)}</span></div>
    <div class="table-num">★ ${formatNumber(item.stars)}</div>
    <div class="table-num">⑂ ${formatNumber(item.forks)}</div>
    <span class="gained-pill">${escapeHtml(itemGainedLabel(item, meta))}</span>
  </a>`;
}

function getVisibleItems(board) {
  let items = [...(board?.items || [])];
  const keyword = state.search.trim().toLowerCase();
  if (keyword) {
    items = items.filter((item) =>
      [item.fullName, item.description, item.descriptionZh, item.language, ...(item.topics || [])]
        .join(' ')
        .toLowerCase()
        .includes(keyword)
    );
  }
  if (state.language !== '全部') {
    items = items.filter((item) => (item.language || '未标注') === state.language);
  }
  const sortKey = state.sort;
  if (sortKey !== 'rank') {
    items.sort((a, b) => {
      if (sortKey === 'gained') return (b.starsGained || 0) - (a.starsGained || 0);
      return (b[sortKey] || 0) - (a[sortKey] || 0);
    });
  }
  return items;
}

function renderList(options = {}) {
  const animate = options.animate !== false;
  const board = state.boards[state.period];
  const meta = board?.meta || {};
  const items = getVisibleItems(board);
  renderMeta(board);
  renderLanguageChips(board?.items || []);

  if (!items.length) {
    elements.list.innerHTML = '';
    elements.empty.hidden = false;
    return;
  }
  elements.empty.hidden = true;
  elements.list.className = `repo-list ${state.view === 'table' ? 'table-view' : ''}${animate ? '' : ' no-anim'}`;
  const tableHead = state.view === 'table'
    ? `<div class="table-head"><span>#</span><span>仓库</span><span>语言</span><span style="text-align:right">Star</span><span style="text-align:right">Fork</span><span>热度</span></div>`
    : '';
  elements.list.innerHTML = tableHead + items
    .map((item, index) => (state.view === 'table' ? renderRow(item, meta, index) : renderCard(item, meta, index)))
    .join('');
}

function renderAbout() {
  const cards = PERIODS.map((period) => {
    const board = state.boards[period.key];
    const meta = board?.meta || {};
    return `<div class="method-card">
      <strong>${period.label}榜 · ${meta.window || '—'}</strong>
      <p>${escapeHtml(meta.methodology || '暂无说明')}</p>
      <p style="color:var(--accent)">当前来源：${escapeHtml(meta.sourceName || '—')}</p>
    </div>`;
  }).join('');
  elements.aboutBody.innerHTML = `
    <p>GitHub 官方只提供 daily / weekly / monthly 三种 Trending 榜单，没有季度、年度和总榜。本应用因此采用混合口径，并在每个榜单上标明实际使用的数据来源与统计区间。</p>
    ${cards}
    <p style="color:var(--muted-dim);font-size:11px">数据由服务端定时自动拉取，缓存有效期按榜单从 2 小时到 24 小时不等；也可点击右上角刷新按钮立即更新。</p>
    <p style="font-size:12px">项目仓库：<a class="inline-link" href="${REPO_URL}" target="_blank" rel="noopener" data-external>${REPO_LABEL}</a></p>
  `;
}

/* ===== 数据加载与缓存 ===== */

function readBoardsCache() {
  try {
    const raw = localStorage.getItem(BOARDS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.boards) return null;
    if (Date.now() - new Date(parsed.savedAt || 0).getTime() > 24 * 3600 * 1000) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

function writeBoardsCache(data) {
  try {
    localStorage.setItem(BOARDS_CACHE_KEY, JSON.stringify({
      savedAt: new Date().toISOString(),
      boards: state.boards,
      status: state.status,
    }));
  } catch (_) { /* 存储已满时忽略 */ }
}

function isNativeShell() {
  try {
    return Boolean(globalThis.Capacitor?.isNativePlatform?.());
  } catch (_) {
    return false;
  }
}

async function loadBoards() {
  let data = null;
  let viaRemote = false;

  if (!isNativeShell()) {
    try {
      data = await api('api/boards');
    } catch (error) {
      console.warn('本地接口不可用，尝试云端/公开数据源:', error.message);
    }
  }

  const hasLocalData = data && Object.values(data.boards || {}).some((board) => board.items?.length);
  if (!hasLocalData && window.GTHRemoteData) {
    try {
      data = await window.GTHRemoteData.fetchBoards({ translate: settings.translate });
      viaRemote = true;
    } catch (error) {
      console.error('云端/公开数据源也不可用:', error);
    }
  }

  if (!data) {
    const hasCache = Object.values(state.boards || {}).some((board) => board.items?.length);
    setSyncStatus('stale', hasCache ? '离线缓存' : '连接失败');
    return false;
  }

  state.boards = data.boards || {};
  state.status = data.status || [];
  renderTabs();
  renderList();
  // 静态/原生直连模式：先渲染榜单，再在后台按需翻译当前榜单的描述
  if (viaRemote && settings.translate) setTimeout(() => ensureTranslations(), 30);

  const hasData = Object.values(state.boards).some((board) => board.items?.length);
  if (hasData) {
    writeBoardsCache(data);
    const stale = state.status.some((item) => item.stale);
    setSyncStatus(viaRemote ? 'live' : stale ? 'stale' : 'live',
      viaRemote ? '云端已同步' : stale ? '部分数据待更新' : '数据已同步');
    return true;
  }
  setSyncStatus('loading', '首次拉取中…');
  return false;
}

async function refreshAll() {
  if (state.loading) return;
  state.loading = true;
  elements.refreshBtn.disabled = true;
  elements.refreshBtn.classList.add('spinning');
  setSyncStatus('loading', '正在拉取…');
  try {
    // 有本地服务时强制刷新；APK 内没有后端，loadBoards 会先走云端接口再降级直连
    if (!isNativeShell()) await api('api/refresh', { method: 'POST' }).catch(() => null);
    const ok = await loadBoards();
    showToast(ok ? '五个榜单已更新' : '暂时无法更新，请稍后重试');
  } catch (error) {
    setSyncStatus('stale', '刷新失败');
    showToast(`刷新失败：${error.message}`);
  } finally {
    state.loading = false;
    elements.refreshBtn.disabled = false;
    elements.refreshBtn.classList.remove('spinning');
  }
}

/* ===== 翻译开关 ===== */

function updateLangToggle() {
  if (!elements.langToggle) return;
  elements.langToggle.textContent = `中文翻译 · ${settings.translate ? '开' : '关'}`;
  elements.langToggle.classList.toggle('active', settings.translate);
  elements.langToggle.setAttribute('aria-pressed', String(settings.translate));
}

function setTranslate(enabled) {
  settings.translate = Boolean(enabled);
  saveSetting('translate', settings.translate ? 'on' : 'off');
  // 同步旧键，避免版本回退时行为不一致
  try { localStorage.setItem('gth:original', settings.translate ? '0' : '1'); } catch (_) {}
  applyTranslateSetting();
  renderList();
  if (settings.translate) ensureTranslations();
}

async function ensureTranslations() {
  const board = state.boards[state.period];
  if (!board?.items?.length || board.__translating || !window.GTHRemoteData?.translateItems) return;
  const pending = board.items.some((item) =>
    !item.descriptionZh && /[A-Za-z]{3}/.test(item.description || '') && !/[\u4e00-\u9fff]/.test(item.description || '')
  );
  if (!pending) return;
  board.__translating = true;
  try {
    await window.GTHRemoteData.translateItems(board.items);
    if (state.boards[state.period] === board) renderList();
  } catch (_) {
    // 翻译失败保留原文
  } finally {
    delete board.__translating;
    writeBoardsCache();
  }
}

/* ===== 事件绑定 ===== */

function bindSettingsEvents() {
  $('#themeSegment')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-theme-pref]');
    if (!button) return;
    applyTheme(button.dataset.themePref, true);
    pulsePanels();
  });

  $('#motionSwitch')?.addEventListener('click', () => {
    settings.motion = !settings.motion;
    saveSetting('motion', settings.motion ? 'on' : 'off');
    applyMotion();
    if (settings.motion) pulsePanels();
    showToast(settings.motion ? '已开启全局动效' : '已关闭全局动效');
  });

  $('#translateSwitch')?.addEventListener('click', () => {
    setTranslate(!settings.translate);
    showToast(settings.translate ? '已开启中文翻译' : '已关闭中文翻译，显示原文');
  });

  elements.themeBtn?.addEventListener('click', () => {
    const current = resolveTheme(settings.theme);
    applyTheme(current === 'dark' ? 'light' : 'dark', true);
    pulsePanels();
  });

  $('#resetSettings')?.addEventListener('click', resetSettings);
  $('#closeSettings')?.addEventListener('click', closeSettings);
  elements.settingsModal?.addEventListener('click', (event) => {
    if (event.target === elements.settingsModal) closeSettings();
  });
  $('#openAboutFromSettings')?.addEventListener('click', () => {
    closeSettings();
    renderAbout();
    elements.aboutModal.hidden = false;
  });
  $('#openUpdatesFromSettings')?.addEventListener('click', () => {
    closeSettings();
    globalThis.GTHUpdateCenter?.openModal();
  });

  if (lightQuery?.addEventListener) {
    lightQuery.addEventListener('change', () => {
      if (settings.theme === 'auto') applyTheme('auto', false);
    });
  }
}

function bindEvents() {
  bindSettingsEvents();
  applyTheme(settings.theme, false);
  applyMotion();
  applyTranslateSetting();
  if (elements.settingsVersion) {
    elements.settingsVersion.textContent = `GitHub 热榜雷达 · 当前版本 v${currentAppVersion()}`;
  }

  elements.langToggle.addEventListener('click', () => {
    setTranslate(!settings.translate);
    showToast(settings.translate ? '已开启中文翻译' : '已关闭中文翻译，显示原文');
  });
  elements.settingsBtn.addEventListener('click', openSettings);

  elements.tabs.addEventListener('click', (event) => {
    const button = event.target.closest('[data-period]');
    if (!button || button.dataset.period === state.period) return;
    state.period = button.dataset.period;
    state.language = '全部';
    renderTabs();
    renderList();
    pulsePanels();
    if (settings.translate) ensureTranslations();
  });

  elements.chips.addEventListener('click', (event) => {
    const button = event.target.closest('[data-language]');
    if (!button) return;
    state.language = button.dataset.language;
    renderList();
    renderLanguageChips(state.boards[state.period]?.items || []);
  });

  elements.search.addEventListener('input', (event) => {
    state.search = event.target.value;
    renderList({ animate: false });
  });

  elements.sort.addEventListener('change', (event) => {
    state.sort = event.target.value;
    renderList();
  });

  document.querySelectorAll('.view-toggle button').forEach((button) => {
    button.classList.toggle('active', button.dataset.view === state.view);
    button.addEventListener('click', () => {
      if (state.view === button.dataset.view) return;
      state.view = button.dataset.view;
      localStorage.setItem('gth:view', state.view);
      document.querySelectorAll('.view-toggle button').forEach((item) =>
        item.classList.toggle('active', item === button)
      );
      renderList();
    });
  });

  elements.refreshBtn.addEventListener('click', refreshAll);
  elements.aboutBtn.addEventListener('click', () => {
    renderAbout();
    elements.aboutModal.hidden = false;
  });
  $('#closeAbout').addEventListener('click', () => { elements.aboutModal.hidden = true; });
  elements.aboutModal.addEventListener('click', (event) => {
    if (event.target === elements.aboutModal) elements.aboutModal.hidden = true;
  });
  $('#clearFilters').addEventListener('click', () => {
    state.search = '';
    state.language = '全部';
    elements.search.value = '';
    renderList();
  });
  // 页脚 / 设置 / 榜单说明中的外部链接（项目仓库等）交给原生壳或浏览器打开
  document.addEventListener('click', (event) => {
    const link = event.target.closest('a[data-external]');
    if (!link) return;
    event.preventDefault();
    openExternal(link.getAttribute('href'));
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    elements.aboutModal.hidden = true;
    elements.settingsModal.hidden = true;
  });

  // 下拉刷新（移动端）
  let touchStartY = 0;
  document.addEventListener('touchstart', (event) => { touchStartY = event.touches[0].clientY; }, { passive: true });
  document.addEventListener('touchend', async (event) => {
    if (window.scrollY < 10 && event.changedTouches[0].clientY - touchStartY > 90) {
      await refreshAll();
    }
  }, { passive: true });
}

async function init() {
  bindEvents();

  // 先用本地缓存秒开，再后台同步最新数据（弱网/国内环境首屏更快）
  const cached = readBoardsCache();
  if (cached) {
    state.boards = cached.boards || {};
    state.status = cached.status || [];
    renderTabs();
    renderList();
    setSyncStatus('loading', '已加载缓存 · 同步中…');
  } else {
    renderTabs();
    renderList();
  }

  // 更新中心：版本检查 + 数据更新历史，不阻塞首屏
  globalThis.GTHUpdateCenter?.bind();
  setTimeout(() => globalThis.GTHUpdateCenter?.refresh(false), 800);

  let attempts = 0;
  const ok = await loadBoards();
  if (!ok) {
    const timer = setInterval(async () => {
      attempts += 1;
      const success = await loadBoards();
      if (success || attempts >= 12) clearInterval(timer);
    }, 3000);
  }

  // 每 60 秒同步服务端状态，榜单过期时服务端会自动重新拉取
  setInterval(async () => {
    await loadBoards();
    await globalThis.GTHUpdateCenter?.refresh(false);
  }, 60000);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

init();
