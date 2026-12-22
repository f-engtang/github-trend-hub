'use strict';

/**
 * 安装包下载器（纯 Node 实现，便于脱离 Electron 单独验证）
 * 支持重定向、进度回调、长度校验，下载完成后返回本地文件路径。
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { URL } = require('node:url');

function requestWithRedirects(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(url);
    } catch (_) {
      reject(new Error('下载地址无效'));
      return;
    }
    if (!/^https?:$/.test(target.protocol)) {
      reject(new Error('仅支持 http/https 下载地址'));
      return;
    }
    const lib = target.protocol === 'http:' ? http : https;
    const req = lib.get(target, {
      headers: { 'User-Agent': 'GitHub-Trend-Radar-Updater', Accept: '*/*' },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects <= 0) {
          reject(new Error('重定向次数过多'));
          return;
        }
        const next = new URL(res.headers.location, target).toString();
        requestWithRedirects(next, redirects - 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`下载失败 (HTTP ${res.statusCode})`));
        return;
      }
      resolve(res);
    });
    req.setTimeout(30000, () => req.destroy(new Error('连接超时，请检查网络')));
    req.on('error', reject);
  });
}

function safeFileName(url, filename) {
  const fromUrl = (() => {
    try { return decodeURIComponent(new URL(url).pathname.split('/').pop() || ''); } catch (_) { return ''; }
  })();
  const raw = filename || fromUrl || 'GitHub-Trend-Radar-Setup.exe';
  return raw.replace(/[^\w.\-+]/g, '_');
}

async function downloadFile(url, destDir, options = {}) {
  const { onProgress, filename, minSize = 512 * 1024 } = options;
  fs.mkdirSync(destDir, { recursive: true });
  const filePath = path.join(destDir, safeFileName(url, filename));
  try { fs.unlinkSync(filePath); } catch (_) { /* 忽略 */ }

  const res = await requestWithRedirects(url);
  const total = Number(res.headers['content-length']) || 0;
  let received = 0;
  let lastEmit = 0;
  onProgress?.({ phase: 'downloading', percent: total ? 0 : -1, received: 0, total });

  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(filePath);
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      out.destroy();
      try { fs.unlinkSync(filePath); } catch (_) {}
      reject(error);
    };
    res.on('data', (chunk) => {
      received += chunk.length;
      const now = Date.now();
      if (now - lastEmit > 120) {
        lastEmit = now;
        onProgress?.({
          phase: 'downloading',
          percent: total ? Math.min(99, (received / total) * 100) : -1,
          received,
          total,
        });
      }
    });
    res.on('error', fail);
    res.on('aborted', () => fail(new Error('下载被中断，请重试')));
    out.on('error', fail);
    out.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve();
    });
    res.pipe(out);
  });

  if (received < minSize) {
    try { fs.unlinkSync(filePath); } catch (_) {}
    throw new Error('安装包不完整或下载地址无效');
  }
  if (total && received !== total) {
    try { fs.unlinkSync(filePath); } catch (_) {}
    throw new Error('下载未完成，请重试');
  }
  onProgress?.({ phase: 'verifying', percent: 100, received, total: total || received });
  return { filePath, size: received };
}

module.exports = { downloadFile, requestWithRedirects, safeFileName };
