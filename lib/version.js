'use strict';

const fs = require('node:fs');
const path = require('node:path');

const pkg = require('../package.json');
const MANIFEST_FILE = path.join(__dirname, '..', 'releases.json');

function getManifest() {
  try {
    const parsed = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'));
    return {
      version: parsed.version || pkg.version,
      publishedAt: parsed.publishedAt || null,
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      platforms: parsed.platforms || {},
    };
  } catch (error) {
    console.error('[version] 读取版本清单失败:', error.message);
    return { version: pkg.version, publishedAt: null, notes: [], platforms: {} };
  }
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

function getVersionPayload(request, query) {
  const manifest = getManifest();
  const downloads = {};
  const downloadDir = path.join(__dirname, '..', 'public', 'downloads');
  for (const [platform, info] of Object.entries(manifest.platforms)) {
    if (!info?.file) continue;
    // 只暴露实际放置在下载目录中的安装包
    if (!fs.existsSync(path.join(downloadDir, info.file))) continue;
    downloads[platform] = {
      url: `/downloads/${encodeURIComponent(info.file)}`,
      size: info.size || 0,
    };
  }
  return {
    currentVersion: pkg.version,
    manifest: {
      version: manifest.version,
      publishedAt: manifest.publishedAt,
      notes: manifest.notes,
      downloads,
    },
    checkedAt: new Date().toISOString(),
  };
}

module.exports = { getManifest, compareVersions, getVersionPayload, APP_VERSION: pkg.version };
