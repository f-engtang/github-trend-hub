'use strict';

const CACHE_NAME = 'github-trend-hub-v5';
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './remote-data.js',
  './update-center.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
];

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
  if (url.origin !== self.location.origin) return;

  // 接口与安装包下载不缓存，保证数据新鲜、更新包始终拉最新
  if (url.pathname.includes('/api/') || url.pathname.includes('/downloads/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(new URL('./index.html', self.location).href, copy));
          return response;
        })
        .catch(() => caches.match(new URL('./index.html', self.location).href))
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
