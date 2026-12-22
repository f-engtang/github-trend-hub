'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = process.env.GTH_DATA_DIR || path.join(__dirname, '..', 'data');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const MAX_ENTRIES = 80;

function ensureFile() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(HISTORY_FILE)) fs.writeFileSync(HISTORY_FILE, '[]', 'utf8');
}

function loadHistory() {
  ensureFile();
  try {
    const raw = fs.readFileSync(HISTORY_FILE, 'utf8');
    const parsed = raw.trim() ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.error('[history] 读取更新历史失败:', error.message);
    return [];
  }
}

function persist(history) {
  ensureFile();
  const temp = `${HISTORY_FILE}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(history.slice(0, MAX_ENTRIES)), 'utf8');
  fs.renameSync(temp, HISTORY_FILE);
}

function record(entry) {
  const history = loadHistory();
  history.unshift({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, ...entry });
  persist(history);
  return history[0];
}

function diffItems(previous = [], current = []) {
  const oldNames = new Set(previous.map((item) => item.fullName));
  const newNames = new Set(current.map((item) => item.fullName));
  const added = current.filter((item) => !oldNames.has(item.fullName)).map((item) => item.fullName);
  const removed = previous.filter((item) => !newNames.has(item.fullName)).map((item) => item.fullName);
  const oldRanks = new Map(previous.map((item, index) => [item.fullName, item.rank || index + 1]));
  const risers = current
    .map((item, index) => ({
      fullName: item.fullName,
      from: oldRanks.get(item.fullName),
      to: item.rank || index + 1,
    }))
    .filter((item) => item.from && item.to < item.from - 1)
    .sort((a, b) => (a.from - a.to) - (b.from - b.to))
    .slice(0, 5);
  return {
    added: added.slice(0, 8),
    addedCount: added.length,
    removed: removed.slice(0, 8),
    removedCount: removed.length,
    risers,
  };
}

function getHistory(limit = 30) {
  return loadHistory().slice(0, Math.max(1, Math.min(Number(limit) || 30, MAX_ENTRIES)));
}

module.exports = { loadHistory, getHistory, record, diffItems, HISTORY_FILE };
