'use strict';

/**
 * 项目描述翻译
 * - GitStock 数据源自带中文描述，无需再翻译
 * - 其余数据源走 MyMemory 免费接口，结果落盘缓存，避免重复请求
 * - 翻译失败时保留英文原文，不影响榜单主体
 */

const fs = require('node:fs');
const path = require('node:path');
const { fetchJSON } = require('./sources');

const DATA_DIR = process.env.GTH_DATA_DIR || path.join(__dirname, '..', 'data');
const CACHE_FILE = path.join(DATA_DIR, 'translations.json');
const MYMEMORY_URL = 'https://api.mymemory.translated.net/get';

let cache = {};
let loaded = false;
let dirty = false;

function loadCache() {
  if (loaded) return;
  loaded = true;
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(CACHE_FILE)) {
      cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) || {};
    }
  } catch (error) {
    console.warn('[translate] 读取翻译缓存失败:', error.message);
    cache = {};
  }
}

function persistCache() {
  if (!dirty) return;
  try {
    const temp = `${CACHE_FILE}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(cache), 'utf8');
    fs.renameSync(temp, CACHE_FILE);
    dirty = false;
  } catch (error) {
    console.warn('[translate] 写入翻译缓存失败:', error.message);
  }
}

function looksLikeEnglish(text) {
  if (!text || typeof text !== 'string') return false;
  if (/[\u4e00-\u9fff]/.test(text)) return false;
  return /[A-Za-z]{3}/.test(text);
}

async function translateText(text) {
  loadCache();
  const source = String(text).trim().slice(0, 450);
  if (!source) return null;
  if (cache[source]) return cache[source];

  const url = `${MYMEMORY_URL}?q=${encodeURIComponent(source)}&langpair=en%7Czh-CN`;
  const data = await fetchJSON(url, {}, 12000);
  const translated = data?.responseData?.translatedText;
  if (!translated || typeof translated !== 'string') throw new Error('翻译接口未返回译文');
  if (translated.toUpperCase() === 'MYMEMORY WARNING') throw new Error('翻译接口额度提示');

  cache[source] = translated;
  dirty = true;
  return translated;
}

async function translateItems(items) {
  loadCache();
  const pending = items.filter(
    (item) => !item.descriptionZh && looksLikeEnglish(item.description)
  );
  if (!pending.length) {
    persistCache();
    return items;
  }

  const CONCURRENCY = 4;
  let cursor = 0;
  async function worker() {
    while (cursor < pending.length) {
      const item = pending[cursor++];
      try {
        item.descriptionZh = await translateText(item.description);
      } catch (error) {
        console.warn(`[translate] 跳过 ${item.fullName}: ${error.message}`);
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, pending.length) }, () => worker())
  );
  persistCache();
  const translatedCount = pending.filter((item) => item.descriptionZh).length;
  console.log(`[translate] 已翻译 ${translatedCount}/${pending.length} 条描述`);
  return items;
}

function clearCache() {
  cache = {};
  dirty = true;
  persistCache();
}

module.exports = { translateItems, translateText, clearCache, looksLikeEnglish };
