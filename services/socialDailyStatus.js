import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATUS_PATH = path.join(__dirname, '..', 'data', 'social-daily-status.json');
const PLATFORMS = new Set(['bilibili', 'xiaohongshu', 'douyin']);
const STATUS_VALUES = new Set(['running', 'ok', 'error']);
const MODES = new Set(['api', 'page']);

function validDate(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return undefined;
  return new Date(value).toISOString();
}

export function normalizeSocialDailyStatus(input) {
  const source = input && typeof input === 'object' ? input : {};
  const platforms = {};
  for (const name of PLATFORMS) {
    const item = source[name];
    if (!item || typeof item !== 'object' || !STATUS_VALUES.has(item.status)) continue;
    const lastAttempt = validDate(item.lastAttempt);
    const lastSuccess = validDate(item.lastSuccess);
    const lastRetry = validDate(item.lastRetry);
    const count = Number(item.count);
    platforms[name] = {
      status: item.status,
      count: Number.isInteger(count) ? Math.max(0, Math.min(40, count)) : 0,
      ...(MODES.has(item.mode) ? { mode: item.mode } : {}),
      ...(lastAttempt ? { lastAttempt } : {}),
      ...(lastSuccess ? { lastSuccess } : {}),
      ...(lastRetry ? { lastRetry } : {}),
      ...(typeof item.error === 'string' ? { error: item.error.slice(0, 80) } : {})
    };
  }
  return { updatedAt: new Date().toISOString(), platforms };
}

export function getSocialDailyStatus(filePath = STATUS_PATH) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return { updatedAt: null, platforms: {} };
  }
}

export function saveSocialDailyStatus(input, filePath = STATUS_PATH) {
  const normalized = normalizeSocialDailyStatus(input);
  const previous = getSocialDailyStatus(filePath);
  normalized.platforms = { ...(previous.platforms || {}), ...normalized.platforms };
  const tempPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(normalized, null, 2), 'utf8');
  fs.renameSync(tempPath, filePath);
  return normalized;
}
