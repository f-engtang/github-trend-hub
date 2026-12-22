'use strict';

const CACHE_NAME = 'github-trend-hub-v4';
const SHARE_CODE = new URL(self.location.href).searchParams.get('sharecode') || '';
const withCode = (url) => (SHARE_CODE ? `${url}${url.includes('?') ? '&' : '?'}sharecode=${encodeURIComponent(SHARE_CODE)}` : url);
const SHELL = ['/', '/index.html', '/styles.css', '/app.js', '/remote-data.js', '/update-center.js', '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png'].map(withCode);

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // API 数据始终走网络，保证榜单新鲜；安装包下载不缓存
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/downloads/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(withCode('/index.html'), copy));
          return response;
        })
        .catch(() => caches.match(withCode('/index.html')))
    );
    return;
  }

  // 静态资源走网络优先：保证版本更新后立刻拿到新脚本，离线时再回退缓存
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});
