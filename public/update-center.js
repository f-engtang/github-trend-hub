'use strict';

/**
 * 在线更新中心：应用版本检查、应用内一键安装 + 榜单数据更新历史。
 * 独立挂到 window.GTHUpdateCenter，由 app.js 在初始化时调用。
 */
(function (global) {
  const APP_VERSION = '1.2.1';
  const SEEN_KEY = 'gth:seen-update';
  const LAST_VERSION_KEY = 'gth:last-version';

  let state = {
    updateInfo: null,
    updates: [],
    firstLoad: true,
    versionNotified: false,
    install: null,
  };

  let removeDesktopProgress = null;

  function shareCode() {
    try {
      return new URLSearchParams(location.search).get('sharecode')
        || localStorage.getItem('gth:sharecode') || '';
    } catch (_) { return ''; }
  }

  function withCode(url) {
    const code = shareCode();
    return code ? `${url}${url.includes('?') ? '&' : '?'}sharecode=${encodeURIComponent(code)}` : url;
  }

  async function fetchJSON(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(withCode(url), { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  function compareVersions(left, right) {
    const parse = (value) => String(value || '0').split(/[.-]/).map((part) => Number(part) || 0);
    const a = parse(left);
    const b = parse(right);
    for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
      const diff = (a[i] || 0) - (b[i] || 0);
      if (diff) return diff > 0 ? 1 : -1;
    }
    return 0;
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function absoluteUrl(url) {
    if (!url) return url;
    if (/^https?:\/\//i.test(url)) return url;
    if (url.startsWith('/')) return `${location.origin}${url}`;
    return url;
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

  function shortName(fullName) {
    return String(fullName || '').split('/').pop() || fullName;
  }

  function platformKey() {
    const ua = navigator.userAgent || '';
    if (/Android/i.test(ua)) return 'android';
    return 'windows';
  }

  function isDesktopApp() {
    return Boolean(global.gthDesktop?.isDesktop);
  }

  function canInstallInApp() {
    const key = platformKey();
    if (key === 'windows') return isDesktopApp();
    if (key === 'android') return Boolean(global.GTHInstaller);
    return false;
  }

  function currentDownload() {
    const info = state.updateInfo;
    if (!info) return null;
    const key = platformKey();
    return info.downloads?.[key] || null;
  }

  function isNativeShell() {
    try {
      return Boolean(global.Capacitor?.isNativePlatform?.());
    } catch (_) {
      return false;
    }
  }

  // 检查应用版本：同时读取本地后端与公开清单，取版本更高者（保证旧版客户端也能发现新版本）
  async function checkVersion() {
    const localTask = isNativeShell()
      ? Promise.resolve(null)
      : fetchJSON('/api/version').catch(() => null);
    const remoteTask = global.GTHRemoteData?.fetchVersion
      ? global.GTHRemoteData.fetchVersion().catch(() => null)
      : Promise.resolve(null);
    const [local, remote] = await Promise.all([localTask, remoteTask]);
    let data = null;
    if (local?.manifest && remote?.manifest) {
      data = compareVersions(remote.manifest.version, local.manifest.version) > 0 ? remote : local;
      if (!Object.keys(data.manifest.downloads || {}).length) {
        const richer = Object.keys(local.manifest.downloads || {}).length ? local : remote;
        data.manifest.downloads = richer.manifest.downloads || {};
      }
    } else {
      data = local?.manifest ? local : remote;
    }
    if (!data?.manifest) return null;
    const latest = data.manifest.version;
    const hasUpdate = compareVersions(latest, APP_VERSION) > 0;
    state.updateInfo = {
      current: APP_VERSION,
      latest,
      hasUpdate,
      notes: data.manifest.notes || [],
      publishedAt: data.manifest.publishedAt,
      downloads: data.manifest.downloads || {},
    };
    if (!hasUpdate) {
      try { localStorage.setItem(LAST_VERSION_KEY, latest); } catch (_) {}
    }
    return state.updateInfo;
  }

  // 拉取数据更新历史
  async function fetchUpdates() {
    let data = null;
    if (!isNativeShell()) {
      try {
        data = await fetchJSON('/api/updates?limit=30');
      } catch (_) { /* 移动端无后端 */ }
    }
    if (!Array.isArray(data?.updates)) {
      if (global.GTHRemoteData?.fetchUpdates) {
        try { data = await global.GTHRemoteData.fetchUpdates(); } catch (_) {}
      }
    }
    state.updates = Array.isArray(data?.updates) ? data.updates : [];
    return state.updates;
  }

  // 判断是否有新的数据更新，返回最新一条用于横幅提示
  function detectNewData() {
    const latest = state.updates[0];
    if (!latest) return null;
    let seen = null;
    try { seen = localStorage.getItem(SEEN_KEY); } catch (_) {}
    if (state.firstLoad) {
      state.firstLoad = false;
      if (!seen) {
        try { localStorage.setItem(SEEN_KEY, latest.id); } catch (_) {}
      }
      return null;
    }
    if (seen === latest.id) return null;
    try { localStorage.setItem(SEEN_KEY, latest.id); } catch (_) {}
    return latest;
  }

  function describeUpdate(entry) {
    if (!entry) return '';
    if (entry.status === 'failed') return `${entry.label}更新失败，已保留旧数据`;
    const changes = entry.changes || {};
    const parts = [`${entry.label}已更新`];
    if (changes.addedCount) parts.push(`新上榜 ${changes.addedCount} 个`);
    if (changes.removedCount) parts.push(`移出 ${changes.removedCount} 个`);
    if (!changes.addedCount && !changes.removedCount) parts.push('排名有变动');
    return parts.join(' · ');
  }

  function banner(html, kind, action) {
    const stack = document.getElementById('bannerStack');
    if (!stack) return;
    const node = document.createElement('div');
    node.className = `update-banner ${kind || ''}`;
    node.innerHTML = html;
    if (action) {
      const button = document.createElement('button');
      button.className = 'banner-btn';
      button.textContent = action.label;
      button.addEventListener('click', action.onClick);
      node.appendChild(button);
    }
    const close = document.createElement('button');
    close.className = 'banner-close';
    close.setAttribute('aria-label', '关闭提示');
    close.textContent = '×';
    close.addEventListener('click', () => node.remove());
    node.appendChild(close);
    stack.prepend(node);
    setTimeout(() => node.remove(), 16000);
  }

  function notifyDataUpdate(entry) {
    if (!entry) return;
    banner(`<span class="banner-dot"></span><span>${escapeHtml(describeUpdate(entry))}</span>`, 'data', {
      label: '查看',
      onClick: () => global.GTHUpdateCenter.openModal(),
    });
  }

  function notifyVersionUpdate() {
    const info = state.updateInfo;
    if (!info?.hasUpdate || state.versionNotified) return;
    state.versionNotified = true;
    const download = currentDownload();
    let action;
    if (download && canInstallInApp()) {
      action = {
        label: '立即更新',
        onClick: () => { openModal(); startInstall(); },
      };
    } else if (download) {
      action = {
        label: '下载更新',
        onClick: () => global.open(absoluteUrl(download.url), '_blank', 'noopener'),
      };
    } else {
      action = { label: '查看详情', onClick: () => global.GTHUpdateCenter.openModal() };
    }
    banner(
      `<span class="banner-dot update"></span><span><strong>发现新版本 v${escapeHtml(info.latest)}</strong> · 当前 v${escapeHtml(info.current)}</span>`,
      'version',
      action
    );
  }

  /* ===== 应用内一键安装 ===== */

  const PHASE_TEXT = {
    connecting: '正在连接更新服务…',
    downloading: '正在下载更新包…',
    verifying: '正在校验安装包…',
    installing: '正在启动安装程序…',
    launching: '即将退出并完成安装…',
    permission: '需要授权安装未知应用',
    done: '下载完成，正在调起安装…',
  };

  function formatMB(bytes) {
    if (!bytes) return '0 MB';
    return `${(bytes / 1048576).toFixed(1)} MB`;
  }

  function renderInstallBox() {
    const install = state.install;
    if (!install) return '';
    if (install.phase === 'error' || install.error) {
      return `<div class="install-box error" id="installSlot">
        <div class="install-head"><strong>更新失败</strong><span>${escapeHtml(install.error || '请稍后重试')}</span></div>
        <div class="install-foot">可以重试，或使用下方链接手动下载安装包。</div>
        <div class="version-actions"><button type="button" class="btn" data-action="install">重新尝试</button></div>
      </div>`;
    }
    const active = Boolean(install.active);
    const percent = typeof install.percent === 'number' && install.percent >= 0 ? Math.min(100, Math.round(install.percent)) : null;
    const phaseText = PHASE_TEXT[install.phase] || '正在更新…';
    const detail = install.total && install.received
      ? `${formatMB(install.received)} / ${formatMB(install.total)}`
      : (install.message || '');
    return `<div class="install-box" id="installSlot">
      <div class="install-head">
        <strong>${escapeHtml(install.message && install.phase === 'permission' ? install.message : phaseText)}</strong>
        <span>${percent != null ? `${percent}% · ${escapeHtml(detail || formatMB(install.total))}` : escapeHtml(detail)}</span>
      </div>
      <div class="progress-track">
        <div class="progress-bar ${percent != null ? '' : 'indeterminate'}" style="width:${percent != null ? percent : 36}%"></div>
      </div>
      <div class="install-foot">${active ? '下载完成后会自动静默安装并重启应用，期间请勿关闭窗口。' : '安装程序已启动。'}</div>
    </div>`;
  }

  function updateInstallUI() {
    const slot = document.getElementById('installSlot');
    if (slot) {
      const wrap = document.createElement('div');
      wrap.innerHTML = renderInstallBox();
      const next = wrap.firstElementChild;
      if (next) slot.replaceWith(next);
    }
    document.querySelectorAll('[data-action="install"]').forEach((button) => {
      if (state.install?.active) {
        button.disabled = true;
        button.textContent = '正在更新…';
      } else {
        button.disabled = false;
        button.textContent = '一键更新并安装';
      }
    });
  }

  function setInstall(patch) {
    state.install = { ...(state.install || {}), ...patch };
    updateInstallUI();
  }

  async function startInstall() {
    const info = state.updateInfo;
    if (!info?.hasUpdate) return;
    if (state.install?.active) return;
    const download = currentDownload();
    if (!download?.url) {
      global.GTHUpdateCenter.openModal();
      return;
    }
    const url = absoluteUrl(download.url);

    if (document.getElementById('updatesModal')?.hidden) openModal();
    state.install = {
      active: true, phase: 'connecting', percent: 0,
      received: 0, total: download.size || 0, message: '', error: null,
    };
    updateInstallUI();

    // 桌面端：Electron 主进程下载并静默安装
    if (platformKey() === 'windows' && isDesktopApp()) {
      if (removeDesktopProgress) removeDesktopProgress();
      removeDesktopProgress = global.gthDesktop.onInstallProgress((payload) => {
        if (!payload) return;
        if (payload.phase === 'error') {
          state.install = { ...state.install, ...payload, active: false, error: payload.message || '安装失败' };
        } else {
          state.install = { ...state.install, ...payload, active: payload.phase !== 'done' };
        }
        updateInstallUI();
      });
      try {
        const result = await global.gthDesktop.installUpdate({ url, filename: download.filename || '' });
        if (!result?.ok) {
          state.install = { ...state.install, active: false, phase: 'error', error: result?.error || '安装失败' };
          updateInstallUI();
        }
      } catch (error) {
        state.install = { ...state.install, active: false, phase: 'error', error: error.message || '安装失败' };
        updateInstallUI();
      }
      return;
    }

    // 安卓端：原生下载桥 + 系统安装器
    if (platformKey() === 'android' && global.GTHInstaller) {
      global.GTHInstallProgress = (payload) => {
        let data = payload;
        if (typeof payload === 'string') {
          try { data = JSON.parse(payload); } catch (_) { data = { phase: 'downloading', message: payload }; }
        }
        if (!data) return;
        if (data.phase === 'error') {
          state.install = { ...state.install, ...data, active: false, error: data.message || '安装失败' };
        } else if (data.phase === 'done' || data.phase === 'permission' || data.phase === 'installing') {
          state.install = { ...state.install, ...data, active: false };
        } else {
          state.install = { ...state.install, ...data, active: true };
        }
        updateInstallUI();
      };
      try {
        global.GTHInstaller.downloadAndInstall(url, String(info.latest || APP_VERSION));
      } catch (error) {
        state.install = { ...state.install, active: false, phase: 'error', error: error.message || '无法调起下载' };
        updateInstallUI();
      }
      return;
    }

    global.open(url, '_blank', 'noopener');
  }

  /* ===== 弹窗渲染 ===== */

  function renderVersionCard() {
    const info = state.updateInfo;
    if (!info) {
      return '<div class="method-card"><strong>版本检查暂不可用</strong><p>网络受限或版本接口未连接，稍后可重试。</p></div>';
    }
    const latest = info.latest || info.current;
    const status = info.hasUpdate ? 'new' : 'current';
    const key = platformKey();
    const notes = info.notes.map((note) => `<li>${escapeHtml(note)}</li>`).join('');
    const installable = info.hasUpdate && currentDownload() && canInstallInApp();
    const links = Object.entries(info.downloads || {}).map(([platform, item]) => {
      const label = platform === 'android' ? 'Android APK' : platform === 'windows' ? 'Windows 安装包' : platform;
      const current = platform === key && !installable ? ' recommended' : '';
      return `<a class="btn${current}" href="${escapeHtml(absoluteUrl(item.url))}" target="_blank" rel="noopener">${label}${item.size ? ` · ${(item.size / 1048576).toFixed(0)} MB` : ''}</a>`;
    }).join('');
    const installBtn = installable
      ? `<button type="button" class="btn primary" data-action="install" ${state.install?.active ? 'disabled' : ''}>${state.install?.active ? '正在更新…' : '一键更新并安装'}</button>`
      : '';
    const installHint = installable
      ? `<div class="install-foot" style="margin-top:8px">软件内直接下载并安装新版本${key === 'windows' ? '，完成后自动重启' : '，无需跳转浏览器'}。</div>`
      : '';
    return `<div class="version-card ${status}">
      <div class="version-row">
        <div><span class="version-label">当前版本</span><strong>v${escapeHtml(info.current)}</strong></div>
        <div><span class="version-label">最新版本</span><strong>v${escapeHtml(latest)}</strong></div>
        <span class="version-status">${info.hasUpdate ? '可更新' : '已是最新'}</span>
      </div>
      ${info.publishedAt ? `<div class="version-time">发布于 ${relativeTime(info.publishedAt)}</div>` : ''}
      ${notes ? `<ul class="version-notes">${notes}</ul>` : ''}
      ${installHint}
      ${(installBtn || links) ? `<div class="version-actions">${installBtn}${links}</div>` : ''}
      ${renderInstallBox()}
    </div>`;
  }

  function renderHistory() {
    if (!state.updates.length) {
      return '<div class="method-card"><strong>暂无更新记录</strong><p>服务端每次拉取榜单后会记录在这里。</p></div>';
    }
    return state.updates.map((entry, index) => {
      const changes = entry.changes || {};
      let detail = `收录 ${entry.count || 0} 项`;
      if (entry.status === 'failed') detail = `更新失败 · ${escapeHtml(entry.error || '')}`;
      else if (changes.addedCount || changes.removedCount) {
        const added = (changes.added || []).slice(0, 3).map(shortName).map(escapeHtml).join('、');
        const removed = (changes.removed || []).slice(0, 3).map(shortName).map(escapeHtml).join('、');
        detail = `收录 ${entry.count || 0} 项${added ? ` · 新上榜：${added}` : ''}${removed ? ` · 移出：${removed}` : ''}`;
      }
      const trigger = entry.trigger === 'manual' ? '手动' : entry.trigger === 'startup' ? '启动' : '自动';
      return `<div class="history-item ${entry.status === 'failed' ? 'failed' : ''}" style="--i:${Math.min(index, 12)}">
        <div class="history-head"><strong>${escapeHtml(entry.label || entry.period)}</strong><span>${relativeTime(entry.at)}</span></div>
        <div class="history-detail">${detail}</div>
        <div class="history-foot">${trigger}更新 · ${escapeHtml(entry.sourceName || '未知来源')}</div>
      </div>`;
    }).join('');
  }

  function openModal() {
    const body = document.getElementById('updatesBody');
    if (!body) return;
    body.innerHTML = `
      <p>应用版本与榜单数据的更新状态会显示在这里。${canInstallInApp() ? '检测到新版本后可在软件内一键下载并安装。' : '桌面端和安卓端支持软件内一键更新。'}</p>
      ${renderVersionCard()}
      <h4 class="section-title">数据更新记录</h4>
      <div class="history-list">${renderHistory()}</div>
    `;
    document.getElementById('updatesModal').hidden = false;
  }

  function closeModal() {
    const modal = document.getElementById('updatesModal');
    if (modal) modal.hidden = true;
  }

  async function refresh(silent) {
    const [versionResult, updatesResult] = await Promise.allSettled([checkVersion(), fetchUpdates()]);
    const freshUpdate = detectNewData();
    if (!silent) {
      if (freshUpdate) notifyDataUpdate(freshUpdate);
      if (versionResult.status === 'fulfilled' && versionResult.value?.hasUpdate) notifyVersionUpdate();
    }
    return { version: versionResult.status === 'fulfilled' ? versionResult.value : null, freshUpdate };
  }

  function handleBodyClick(event) {
    const button = event.target.closest('[data-action="install"]');
    if (button) startInstall();
  }

  function bind() {
    document.getElementById('updatesBtn')?.addEventListener('click', openModal);
    document.getElementById('closeUpdates')?.addEventListener('click', closeModal);
    document.getElementById('updatesBody')?.addEventListener('click', handleBodyClick);
    const modal = document.getElementById('updatesModal');
    modal?.addEventListener('click', (event) => { if (event.target === modal) closeModal(); });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeModal(); });

    // 桌面端原生提示框点击「立即更新」时，转交给页面内的安装流程
    global.gthDesktop?.onAutoInstall?.((manifest) => {
      if (!manifest?.version) return;
      const latest = manifest.version;
      state.updateInfo = {
        current: APP_VERSION,
        latest,
        hasUpdate: compareVersions(latest, APP_VERSION) > 0,
        notes: manifest.notes || [],
        publishedAt: manifest.publishedAt || null,
        downloads: manifest.downloads || {},
      };
      openModal();
      startInstall();
    });
  }

  global.GTHUpdateCenter = {
    APP_VERSION, bind, refresh, checkVersion, fetchUpdates,
    openModal, closeModal, notifyDataUpdate, notifyVersionUpdate,
    startInstall,
    getVersion: () => state.updateInfo,
    getUpdates: () => state.updates,
  };
})(window);
