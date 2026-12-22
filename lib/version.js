'use strict';

const fs = require('node:fs');
const path = require('node:path');

const pkg = require('../package.json');
const MANIFEST_FILE = path.join(__dirname, '..', 'releases.json');

function readManifest() {
  try {
    return JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'));
  } catch (error) {
    console.error('[version] 读取版本清单失败:', error.message);
    return {};
  }
}

/**
 * 版本清单结构（v1.2.5 起）：
 * {
 *   release: "1.2.5",                    // 本次 GitHub Release 的标签版本
 *   publishedAt, notes,
 *   platforms: {
 *     windows: { version, publishedAt, file, size, notes },
 *     android: { version, publishedAt, file, size, notes }
 *   }
 * }
 * 桌面端与安卓端各自维护 version，互不影响；发布时两端安装包仍会同时上传到同一个 Release。
 */
function getManifest() {
  const parsed = readManifest();
  const platforms = parsed.platforms && typeof parsed.platforms === 'object' ? parsed.platforms : {};
  return {
    release: parsed.release || parsed.version || pkg.version,
    publishedAt: parsed.publishedAt || null,
    notes: Array.isArray(parsed.notes) ? parsed.notes : [],
    platforms,
  };
}

function compareVersions(left, right) {
  const parse = (value) => String(value || '0').split(/[.-]/).map((part) => Number(part) || 0);
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const diff = (a[index] || 0) - (b[index] || 0);
    if (diff) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function prefixBase(url, baseUrl) {
  if (!url || !baseUrl) return url || '';
  return url.startsWith('/') ? `${baseUrl}${url}` : url;
}

/**
 * 从 version.json / /api/version 的返回中取出指定平台自己的版本信息。
 * 优先读取 platforms[platform]；若清单只有旧结构（manifest.version + manifest.downloads），
 * 则退回到旧字段，保证升级过渡期与旧格式兼容。
 */
function resolvePlatform(data, platform, baseUrl) {
  if (!data) return null;
  const legacy = data.manifest && typeof data.manifest === 'object' ? data.manifest : {};
  const legacyDownloads = legacy.downloads && typeof legacy.downloads === 'object' ? legacy.downloads : {};
  const info = data.platforms && typeof data.platforms === 'object' ? data.platforms[platform] : null;

  if (info && info.version) {
    const legacyDownload = legacyDownloads[platform] || {};
    const url = prefixBase(info.url || legacyDownload.url || '', baseUrl);
    const mirror = prefixBase(info.mirror || legacyDownload.mirror || '', baseUrl);
    return {
      platform,
      version: String(info.version),
      publishedAt: info.publishedAt || data.publishedAt || legacy.publishedAt || null,
      notes: Array.isArray(info.notes) ? info.notes : (legacy.notes || []),
      download: url || mirror
        ? {
          url: url || mirror,
          mirror: mirror || '',
          size: info.size || legacyDownload.size || 0,
          filename: info.file || legacyDownload.filename || '',
        }
        : null,
    };
  }

  if (legacy.version) {
    const legacyDownload = legacyDownloads[platform];
    const download = legacyDownload
      ? {
        url: prefixBase(legacyDownload.url, baseUrl),
        mirror: prefixBase(legacyDownload.mirror, baseUrl),
        size: legacyDownload.size || 0,
        filename: legacyDownload.filename || '',
      }
      : null;
    return {
      platform,
      version: String(legacy.version),
      publishedAt: legacy.publishedAt || null,
      notes: Array.isArray(legacy.notes) ? legacy.notes : [],
      download,
    };
  }

  return null;
}

function getVersionPayload() {
  const manifest = getManifest();
  const downloadDir = path.join(__dirname, '..', 'public', 'downloads');
  const platforms = {};
  const legacyDownloads = {};

  for (const [platform, info] of Object.entries(manifest.platforms)) {
    if (!info?.file) continue;
    const entry = {
      version: info.version || manifest.release,
      publishedAt: info.publishedAt || manifest.publishedAt,
      notes: Array.isArray(info.notes) ? info.notes : manifest.notes,
      file: info.file,
      size: info.size || 0,
    };
    // 只暴露实际放置在下载目录中的安装包（本地构建通常为空，正式下载走线上 version.json）
    if (fs.existsSync(path.join(downloadDir, info.file))) {
      entry.url = `/downloads/${encodeURIComponent(info.file)}`;
      entry.mirror = '';
      legacyDownloads[platform] = { url: entry.url, size: entry.size };
    }
    platforms[platform] = entry;
  }

  return {
    currentVersion: manifest.release,
    release: manifest.release,
    publishedAt: manifest.publishedAt,
    platforms,
    // 兼容 v1.2.4 及更早客户端：继续提供单一 manifest 结构
    manifest: {
      version: manifest.release,
      publishedAt: manifest.publishedAt,
      notes: manifest.notes,
      downloads: legacyDownloads,
    },
    checkedAt: new Date().toISOString(),
  };
}

module.exports = {
  getManifest, compareVersions, resolvePlatform, getVersionPayload,
  APP_VERSION: pkg.version,
};
