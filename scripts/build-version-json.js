'use strict';

/**
 * 根据 releases.json 生成 GitHub Pages 使用的 docs/version.json。
 * 新客户端按 platforms.windows / platforms.android 各自比较版本；
 * 同时保留顶层 manifest 旧结构，保证 v1.2.4 及更早客户端也能发现新版本。
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const REPO = 'https://github.com/f-engtang/github-trend-hub';
const RELEASE_BASE = `${REPO}/releases/download`;
const MIRROR_PREFIX = 'https://gh-proxy.com/';
const OUTPUT = path.join(ROOT, 'docs', 'version.json');

function buildVersionJson(releases) {
  const release = releases.release || releases.version;
  if (!release) throw new Error('releases.json 缺少 release 字段');
  const tag = `v${release}`;
  const platforms = {};
  const legacyDownloads = {};

  for (const [platform, info] of Object.entries(releases.platforms || {})) {
    if (!info?.file) continue;
    const version = info.version || release;
    const directUrl = `${RELEASE_BASE}/${tag}/${encodeURIComponent(info.file)}`;
    // 安卓端优先走国内镜像；桌面端主源为 GitHub，镜像作为备用
    const primary = platform === 'android' ? `${MIRROR_PREFIX}${directUrl}` : directUrl;
    const mirror = platform === 'android' ? directUrl : `${MIRROR_PREFIX}${directUrl}`;
    platforms[platform] = {
      version,
      publishedAt: info.publishedAt || releases.publishedAt || null,
      notes: Array.isArray(info.notes) ? info.notes : (releases.notes || []),
      file: info.file,
      size: info.size || 0,
      url: primary,
      mirror,
    };
    legacyDownloads[platform] = { url: primary, mirror, size: info.size || 0 };
  }

  return {
    currentVersion: release,
    release,
    publishedAt: releases.publishedAt || null,
    platforms,
    manifest: {
      version: release,
      publishedAt: releases.publishedAt || null,
      notes: releases.notes || [],
      downloads: legacyDownloads,
    },
    checkedAt: new Date().toISOString(),
  };
}

if (require.main === module) {
  const releases = JSON.parse(fs.readFileSync(path.join(ROOT, 'releases.json'), 'utf8'));
  const payload = buildVersionJson(releases);
  fs.writeFileSync(OUTPUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  const summary = Object.entries(payload.platforms)
    .map(([platform, info]) => `${platform} v${info.version} (${info.file})`)
    .join(' / ');
  console.log(`[version] 已生成 docs/version.json：release v${payload.release}，${summary}`);
}

module.exports = { buildVersionJson };
