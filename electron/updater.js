'use strict';

const { app, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { compareVersions } = require('../lib/version');
const { downloadFile } = require('./download');

const PUBLIC_BASE = 'https://f-engtang.github.io/github-trend-hub';
const CHECK_URL = process.env.GTH_UPDATE_URL || `${PUBLIC_BASE}/version.json`;
const INTERVAL = 6 * 60 * 60 * 1000;
const SETTINGS_FILE = () => path.join(app.getPath('userData'), 'update-settings.json');

let mainWindow = null;

function setMainWindow(window) {
  mainWindow = window;
}

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS_FILE(), 'utf8'));
  } catch (_) {
    return {};
  }
}

function writeSettings(settings) {
  try {
    fs.mkdirSync(path.dirname(SETTINGS_FILE()), { recursive: true });
    fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(settings), 'utf8');
  } catch (_) { /* 忽略写入失败 */ }
}

async function fetchManifest() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(CHECK_URL, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!data?.manifest?.version) throw new Error('版本清单格式无效');
    const manifest = data.manifest;
    for (const info of Object.values(manifest.downloads || {})) {
      if (info?.url?.startsWith('/')) info.url = `${PUBLIC_BASE}${info.url}`;
    }
    return manifest;
  } finally {
    clearTimeout(timer);
  }
}

function formatSize(bytes) {
  return bytes ? `${(bytes / 1048576).toFixed(0)} MB` : '';
}

function updateDir() {
  return path.join(app.getPath('temp') || os.tmpdir(), 'github-trend-radar-update');
}

/**
 * 在应用退出后再拉起安装程序：避免安装器启动瞬间检测到本程序仍在运行而弹出「无法关闭」提示。
 * 用 PowerShell -EncodedCommand 传递延迟与路径，规避中文/空格路径在 cmd 中的编码问题。
 */
function launchInstallerAfterExit(filePath, delayMs = 1500) {
  if (process.platform === 'win32') {
    const escaped = String(filePath).replace(/'/g, "''");
    const script = `Start-Sleep -Milliseconds ${Math.round(delayMs)}; Start-Process -FilePath '${escaped}' -ArgumentList '/S'`;
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const child = spawn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    return child;
  }
  const child = spawn(filePath, [], { detached: true, stdio: 'ignore' });
  child.unref();
  return child;
}

/**
 * 下载安装包并静默安装（NSIS /S）：先安排好延迟启动的安装器，再立刻退出应用，
 * 安装程序在应用完全退出后才开始运行，不会再出现「请关闭程序后重试」。
 */
async function downloadAndInstall(url, options = {}) {
  const onProgress = options.onProgress || (() => {});
  if (!url) throw new Error('缺少安装包下载地址');

  const { filePath, size } = await downloadFile(url, updateDir(), {
    onProgress,
    filename: options.filename,
  });

  onProgress({ phase: 'installing', percent: 100, received: size, total: size });
  try {
    launchInstallerAfterExit(filePath);
  } catch (error) {
    throw new Error(`无法启动安装程序：${error.message}`);
  }

  onProgress({ phase: 'launching', percent: 100, received: size, total: size });
  showInstallingNotice();
  setTimeout(() => {
    try { app.quit(); } catch (_) { /* 忽略 */ }
    // 兜底：若优雅退出被挂起，2 秒后强制结束进程
    setTimeout(() => { try { app.exit(0); } catch (_) { /* 忽略 */ } }, 2000);
  }, 300);
  return { ok: true, filePath, size };
}

/** 退出前给一点可见反馈，让用户知道安装器会在几秒后自动出现 */
function showInstallingNotice() {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('gth:update-progress', {
        phase: 'launching', percent: 100, message: '即将退出并开始安装，请不要手动关闭窗口',
      });
    }
  } catch (_) { /* 忽略 */ }
}

async function checkForUpdates(options = {}) {
  if (options.silent) {
    const settings = readSettings();
    if (settings.snoozedUntil && Date.now() < settings.snoozedUntil) return null;
    // 主窗口在前台时由页面内更新横幅负责提示，避免重复弹窗
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) return null;
  }

  let manifest;
  try {
    manifest = await fetchManifest();
  } catch (error) {
    if (!options.silent) {
      dialog.showMessageBox({
        type: 'warning', title: '检查更新失败',
        message: '暂时无法连接更新服务，请稍后重试。', detail: error.message,
      });
    }
    return null;
  }

  const current = app.getVersion();
  const latest = manifest.version;
  if (compareVersions(latest, current) <= 0) {
    if (!options.silent) {
      dialog.showMessageBox({ type: 'info', title: '已是最新版本', message: `当前版本 v${current} 已是最新版本。` });
    }
    return null;
  }

  const settings = readSettings();
  if (settings.skippedVersion === latest) return null;

  const notes = (manifest.notes || []).map((note) => `• ${note}`).join('\n');
  const download = manifest.downloads?.windows;
  const buttons = download ? ['立即更新', '稍后提醒', '跳过此版本'] : ['前往查看', '稍后提醒', '跳过此版本'];
  const result = await dialog.showMessageBox({
    type: 'info', title: '发现新版本',
    message: `新版本 v${latest} 已发布（当前 v${current}）`,
    detail: `${notes}\n\n${download ? `安装包大小约 ${formatSize(download.size)}，点击「立即更新」后将在软件内自动下载并安装。` : '请到应用内更新中心查看下载方式。'}`,
    buttons, defaultId: 0, cancelId: 1,
  });

  if (result.response === 0) {
    if (download && mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      mainWindow.webContents.send('gth:auto-install', manifest);
    } else if (download) {
      shell.openExternal(download.url);
    } else if (manifest.downloads?.android) {
      shell.openExternal(manifest.downloads.android.url);
    }
  } else if (result.response === 1) {
    writeSettings({ ...settings, snoozedUntil: Date.now() + 24 * 60 * 60 * 1000 });
  } else if (result.response === 2) {
    writeSettings({ ...settings, skippedVersion: latest });
  }
  return manifest;
}

/**
 * 清理历史版本安装包：应用每次启动时调用。
 * 安装程序被拉起后当前进程会立即退出，安装包文件在安装期间被占用无法删除，
 * 因此统一放到下一次启动（安装已完成、文件句柄已释放）时清理，避免每个版本在临时目录里累积 100MB+。
 */
function cleanupOldInstallers() {
  const dir = updateDir();
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return 0;
  }
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!/\.(exe|blockmap)$/i.test(entry.name)) continue;
    try {
      fs.unlinkSync(path.join(dir, entry.name));
      removed += 1;
    } catch (_) { /* 仍被占用则留到下次启动再清 */ }
  }
  return removed;
}

function startAutoCheck() {
  try { cleanupOldInstallers(); } catch (_) { /* 清理失败不影响启动 */ }
  setTimeout(() => checkForUpdates({ silent: true }).catch(() => {}), 8000);
  const timer = setInterval(() => checkForUpdates({ silent: true }).catch(() => {}), INTERVAL);
  timer.unref?.();
  return timer;
}

module.exports = { checkForUpdates, startAutoCheck, downloadAndInstall, cleanupOldInstallers, setMainWindow, CHECK_URL };
