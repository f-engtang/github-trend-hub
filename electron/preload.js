'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gthDesktop', {
  isDesktop: true,
  platform: process.platform,
  version: ipcRenderer.sendSync('gth:get-version'),
  openExternal: (url) => ipcRenderer.send('gth:open-external', url),
  setTheme: (theme) => ipcRenderer.send('gth:set-theme', theme === 'light' ? 'light' : 'dark'),
  installUpdate: (payload) => ipcRenderer.invoke('gth:install-update', payload || {}),
  onInstallProgress: (callback) => {
    const handler = (_event, data) => {
      try { callback(data); } catch (_) { /* 忽略回调异常 */ }
    };
    ipcRenderer.on('gth:update-progress', handler);
    return () => ipcRenderer.removeListener('gth:update-progress', handler);
  },
  onAutoInstall: (callback) => {
    const handler = (_event, manifest) => {
      try { callback(manifest); } catch (_) { /* 忽略回调异常 */ }
    };
    ipcRenderer.on('gth:auto-install', handler);
  },
});
