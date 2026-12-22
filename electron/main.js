'use strict';

const path = require('node:path');
const { app, BrowserWindow, Menu, shell, dialog, ipcMain, nativeTheme } = require('electron');
const updater = require('./updater');

let mainWindow = null;
let port = null;
let serverModule = null;

// 渲染进程读取桌面端自身版本号（用于更新中心显示与比较）
ipcMain.on('gth:get-version', (event) => {
  event.returnValue = app.getVersion();
});

// 页面内的外部链接（如项目仓库地址）统一交给系统浏览器打开
ipcMain.on('gth:open-external', (_event, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) shell.openExternal(url);
});

async function createWindow() {
  // 深色标题栏：避免 Windows 浅色系统主题下窗口顶部出现白色标题栏
  nativeTheme.themeSource = 'dark';
  // 打包后 asar 为只读，缓存必须落到用户数据目录
  process.env.GTH_DATA_DIR = path.join(app.getPath('userData'), 'cache');
  serverModule = require('../server');

  try {
    const server = await serverModule.startServer({ port: 0, host: '127.0.0.1' });
    port = server.address().port;
  } catch (error) {
    dialog.showErrorBox('启动失败', `本地数据服务启动失败：${error.message}`);
    app.quit();
    return;
  }

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 360,
    minHeight: 520,
    title: 'GitHub 热榜雷达',
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    backgroundColor: '#0a0e14',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      spellcheck: false,
    },
  });

  Menu.setApplicationMenu(null);
  mainWindow.loadURL(`http://127.0.0.1:${port}/`);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  updater.setMainWindow(mainWindow);

  // 页面切换深浅主题时同步原生标题栏与窗口底色，消除白边并保持视觉一致
  ipcMain.on('gth:set-theme', (_event, theme) => {
    const light = theme === 'light';
    try { nativeTheme.themeSource = light ? 'light' : 'dark'; } catch (_) { /* 忽略 */ }
    if (mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.setBackgroundColor(light ? '#f3f6fb' : '#0a0e14'); } catch (_) { /* 忽略 */ }
    }
  });

  // 应用内一键更新：主进程负责下载与静默安装，进度实时回传渲染进程
  // 下载地址支持主源 + 镜像两个候选，主源失败自动切换镜像重试
  ipcMain.handle('gth:install-update', async (_event, payload) => {
    const candidates = [payload?.url, payload?.mirror].filter(Boolean);
    let lastError = null;
    for (const url of candidates) {
      try {
        const result = await updater.downloadAndInstall(url, {
          filename: payload?.filename,
          onProgress: (progress) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('gth:update-progress', progress);
            }
          },
        });
        return { ok: true, ...result };
      } catch (error) {
        lastError = error;
      }
    }
    const message = lastError?.message || '更新失败';
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('gth:update-progress', { phase: 'error', message });
    }
    return { ok: false, error: message };
  });

  // 启动时后台检查新版本，之后每 6 小时检查一次
  updater.startAutoCheck();

  mainWindow.on('closed', () => { mainWindow = null; });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(createWindow);

  app.on('window-all-closed', () => {
    if (serverModule) serverModule.stopServer();
    app.quit();
  });

  app.on('before-quit', () => {
    if (serverModule) serverModule.stopServer();
  });
}
