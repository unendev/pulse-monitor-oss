import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { fetch } from 'undici';
import { getMemosDB } from './memoEngine.js';
import { resolveLlmTarget } from './llmResolver.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, '..', 'data');

const ALLOWED_CATEGORIES = ['技术工程', '游戏研发', '商业出海', '轻松娱乐与生活'];
const ALLOWED_CATEGORY_SET = new Set(ALLOWED_CATEGORIES);
const BATCH_SIZE = 15;
const LLM_TIMEOUT_MS = 60000;

let schemaReady = false;
let isEnrichmentRunning = false;

export function normalizeTitle(title = '') {
  return String(title || '').trim().replace(/[【】\[\]\s_\-—:：]/g, '').toLowerCase();
}

export function computeItemKey(platform = '', item = {}) {
  if (!item || typeof item !== 'object') return '';
  const url = String(item.url || '').trim();
  if (url) return url;
  const p = String(platform || item.platform || item.source || 'unknown').trim().toLowerCase();
  const idPart = item.id ? String(item.id).trim() : normalizeTitle(item.title || item.content || item.summary || '');
  if (!idPart) return '';
  return `${p}:${idPart}`;
}

function ensureEnrichmentTable() {
  const db = getMemosDB();
  if (schemaReady) return db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS intel_item_enrichments (
      item_key TEXT PRIMARY KEY,
      platform TEXT,
      raw_title TEXT,
      ai_title TEXT,
      ai_summary TEXT,
      ai_category TEXT,
      ai_score INTEGER DEFAULT NULL,
      is_noise INTEGER DEFAULT 0,
      model_used TEXT,
      created_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_intel_enrich_platform ON intel_item_enrichments(platform);
  `);
  const cols = db.prepare(`PRAGMA table_info(intel_item_enrichments)`).all().map(c => c.name);
  if (!cols.includes('ai_score')) {
    db.exec(`ALTER TABLE intel_item_enrichments ADD COLUMN ai_score INTEGER DEFAULT NULL;`);
  }
  schemaReady = true;
  return db;
}

function extractItemRawTitle(item = {}) {
  return String(item.title || item.content || item.text || item.summary || '').replace(/\s+/g, ' ').trim().slice(0, 160);
}

function extractItemBody(item = {}) {
  const parts = [
    item.title,
    item.content,
    item.text,
    item.fullText,
    item.summary,
    item.snippet,
    item.content_raw
  ]
    .map(v => String(v || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const unique = [];
  for (const p of parts) {
    if (!unique.some(u => u.includes(p) || p.includes(u))) {
      unique.push(p);
    }
  }
  return unique.join(' | ').slice(0, 800);
}

function sanitizeCategory(rawCat, platform) {
  const c = String(rawCat || '').trim();
  if (ALLOWED_CATEGORY_SET.has(c)) return c;
  if (c.includes('游戏') || c.includes('引擎')) return '游戏研发';
  if (c.includes('出海') || c.includes('商业') || c.includes('创业')) return '商业出海';
  if (c.includes('娱乐') || c.includes('生活') || c.includes('日常')) return '轻松娱乐与生活';
  if (platform === 'gamedev') return '游戏研发';
  return '技术工程';
}

function parseJsonResponse(text = '') {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch (_) {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch (__) {
        return null;
      }
    }
    return null;
  }
}

async function callEnrichmentLLM(target, platform, batchItems) {
  const systemPrompt = `你是资深技术与资讯编辑。请对下面这批来自 ${platform} 的条目逐条提炼，严格输出 JSON 对象，格式为：
{"items":[{"idx":0,"ai_title":"...","ai_summary":"...","ai_category":"...","ai_score":8,"is_noise":false}]}

字段规范：
1. ai_title：清晰自然的中文标题（若原文为英文则准确意译为中文）。禁止标题党，严禁使用"赋能、重构、三重共振、降维、抓手、生态闭环"等空洞词汇。
2. ai_summary：1-2句大白话中文摘要，讲清核心内容、笑点/洞察或实际价值。
3. ai_category：必须严格从以下4个枚举中选1个："技术工程"、"游戏研发"、"商业出海"、"轻松娱乐与生活"。
4. ai_score：整数 1~10 或 null。仅当 ai_category 为"技术工程"、"游戏研发"、"商业出海"时打分（10=极高干货/可复现方案/关键行业信号，1=水贴）；若 ai_category 为"轻松娱乐与生活"，ai_score 必须设为 null（严禁给娱乐/生活内容打分）。
5. is_noise：布尔值。仅当条目是纯广告引流、黑灰产推广、无意义空转发或空白水帖时为 true；正常的 X(Twitter) 日常分享、幽默段子、生活随笔与行业观点一律为 false。`;

  const payloadList = batchItems.map((entry, idx) => ({
    idx,
    author: String(entry.item.authorName || entry.item.author || entry.item.username || entry.item.channelTitle || entry.item.source || '').slice(0, 40),
    text: extractItemBody(entry.item)
  }));

  const userPrompt = `请处理以下 ${payloadList.length} 条 ${platform} 条目，保持 idx 一一对应并返回纯 JSON：\n${JSON.stringify(payloadList)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);
  try {
    const authHeader = String(target.apiKey || '').startsWith('Bearer ')
      ? target.apiKey
      : `Bearer ${target.apiKey || 'sk-geminixxxxx'}`;

    const res = await fetch(target.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': authHeader
      },
      body: JSON.stringify({
        model: target.model,
        response_format: { type: 'json_object' },
        temperature: 0.1,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ]
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`LLM HTTP ${res.status}: ${errBody.slice(0, 150)}`);
    }

    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content || '';
    const parsed = parseJsonResponse(content);
    const list = Array.isArray(parsed?.items) ? parsed.items : (Array.isArray(parsed) ? parsed : []);
    return list;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Incrementally enriches new items for a given platform and persists into SQLite `intel_item_enrichments`.
 * Skips items already present in the table.
 */
function hasVisualMedia(item) {
  return (Array.isArray(item?.images) && item.images.length > 0) || Boolean(item?.cover_url || item?.photoUrl);
}

function isEmptyMentionOnly(body, item) {
  if (hasVisualMedia(item)) return false;
  const cleaned = String(body || '')
    .replace(/(?:回复|Replying\s+to)\s*/gi, '')
    .replace(/@[A-Za-z0-9_.-]+/g, '')
    .trim();
  return cleaned.length === 0;
}

export function getEnrichmentStatus() {
  const db = ensureEnrichmentTable();
  const rows = db.prepare(`SELECT platform, COUNT(*) as count FROM intel_item_enrichments GROUP BY platform`).all();
  const byPlatform = {};
  let total = 0;
  for (const r of rows) {
    byPlatform[r.platform] = Number(r.count || 0);
    total += Number(r.count || 0);
  }
  return { running: isEnrichmentRunning, total, byPlatform };
}

export async function enrichItemsBatch(platform, items = [], { maxNew = 40 } = {}) {
  const db = ensureEnrichmentTable();
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) {
    return { platform, totalInput: 0, skippedExisting: 0, attempted: 0, enriched: 0, failed: 0, modelUsed: null };
  }

  const keyed = [];
  const seenInBatch = new Set();
  for (const item of list) {
    const key = computeItemKey(platform, item);
    if (!key || seenInBatch.has(key)) continue;
    const body = extractItemBody(item);
    if (!body || isEmptyMentionOnly(body, item)) continue;
    seenInBatch.add(key);
    keyed.push({ key, item });
  }

  if (keyed.length === 0) {
    return { platform, totalInput: list.length, skippedExisting: 0, attempted: 0, enriched: 0, failed: 0, modelUsed: null };
  }

  const existingKeys = new Set();
  for (let i = 0; i < keyed.length; i += 400) {
    const chunk = keyed.slice(i, i + 400);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = db.prepare(
      `SELECT item_key FROM intel_item_enrichments WHERE item_key IN (${placeholders})`
    ).all(...chunk.map(k => k.key));
    for (const r of rows) existingKeys.add(r.item_key);
  }

  const pending = keyed.filter(k => !existingKeys.has(k.key)).slice(0, Math.max(0, maxNew));
  const skippedExisting = keyed.length - keyed.filter(k => !existingKeys.has(k.key)).length;

  if (pending.length === 0) {
    return { platform, totalInput: list.length, skippedExisting, attempted: 0, enriched: 0, failed: 0, modelUsed: null };
  }

  const target = await resolveLlmTarget();
  const insertStmt = db.prepare(`
    INSERT OR REPLACE INTO intel_item_enrichments
    (item_key, platform, raw_title, ai_title, ai_summary, ai_category, ai_score, is_noise, model_used, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let enriched = 0;
  let failed = 0;

  for (let i = 0; i < pending.length; i += BATCH_SIZE) {
    const batch = pending.slice(i, i + BATCH_SIZE);
    try {
      const results = await callEnrichmentLLM(target, platform, batch);
      const byIdx = new Map();
      for (const r of results) {
        if (r && typeof r.idx === 'number') byIdx.set(r.idx, r);
      }

      const nowIso = new Date().toISOString();
      for (let idx = 0; idx < batch.length; idx++) {
        const entry = batch[idx];
        const resItem = byIdx.get(idx) || results[idx];
        if (!resItem || (!resItem.ai_title && !resItem.ai_summary)) {
          failed++;
          continue;
        }
        const rawTitle = extractItemRawTitle(entry.item);
        const aiTitle = String(resItem.ai_title || rawTitle).trim().slice(0, 140);
        const aiSummary = String(resItem.ai_summary || '').trim().slice(0, 400);
        const aiCategory = sanitizeCategory(resItem.ai_category, platform);
        const rawScore = Number(resItem.ai_score);
        const aiScore = aiCategory === '轻松娱乐与生活'
          ? null
          : (Number.isFinite(rawScore) && rawScore >= 1 && rawScore <= 10 ? Math.round(rawScore) : null);
        const isNoise = resItem.is_noise === true || resItem.is_noise === 1 ? 1 : 0;

        insertStmt.run(
          entry.key,
          platform,
          rawTitle,
          aiTitle,
          aiSummary,
          aiCategory,
          aiScore,
          isNoise,
          target.model,
          nowIso
        );
        enriched++;
      }
    } catch (err) {
      console.warn(`[ItemEnricher] Batch failed for ${platform} (${batch.length} items):`, err.message);
      failed += batch.length;
    }
  }

  return {
    platform,
    totalInput: list.length,
    skippedExisting,
    attempted: pending.length,
    enriched,
    failed,
    modelUsed: target.model
  };
}

/**
 * Synchronously merges persisted enrichments into an array of items,
 * preserving all original fields (title, content, images, cover_url, url, etc.).
 */
export function attachEnrichments(platform, items = []) {
  if (!Array.isArray(items) || items.length === 0) return Array.isArray(items) ? items : [];
  let db;
  try {
    db = ensureEnrichmentTable();
  } catch (_) {
    return items;
  }

  const keys = [];
  const itemKeyMap = new Array(items.length);
  for (let i = 0; i < items.length; i++) {
    const k = computeItemKey(platform, items[i]);
    itemKeyMap[i] = k;
    if (k) keys.push(k);
  }

  if (keys.length === 0) return items;

  const uniqueKeys = [...new Set(keys)];
  const enrichmentByKey = new Map();
  for (let i = 0; i < uniqueKeys.length; i += 400) {
    const chunk = uniqueKeys.slice(i, i + 400);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = db.prepare(
      `SELECT item_key, ai_title, ai_summary, ai_category, ai_score, is_noise FROM intel_item_enrichments WHERE item_key IN (${placeholders})`
    ).all(...chunk);
    for (const row of rows) {
      enrichmentByKey.set(row.item_key, row);
    }
  }

  if (enrichmentByKey.size === 0) return items;

  return items.map((item, idx) => {
    const k = itemKeyMap[idx];
    const row = k ? enrichmentByKey.get(k) : null;
    if (!row) return item;
    return {
      ...item,
      ai_title: row.ai_title,
      ai_summary: row.ai_summary,
      ai_category: row.ai_category,
      ai_score: row.ai_score !== null && row.ai_score !== undefined ? Number(row.ai_score) : null,
      is_noise: Boolean(row.is_noise)
    };
  });
}

function safeReadCache(filename) {
  try {
    const p = path.join(DATA_DIR, filename);
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf-8'));
  } catch (_) {
    return null;
  }
}

/**
 * Runs incremental enrichment across twitter, telegram, linuxdo, gamedev caches
 * and unread curated_inbox items.
 */
export async function runIncrementalEnrichment({ limitPerPlatform = 30 } = {}) {
  if (isEnrichmentRunning) {
    return { skipped: true, reason: 'already_running' };
  }
  isEnrichmentRunning = true;
  try {
    const results = {};
    const cacheTasks = [
      ['twitter', safeReadCache('twitter-cache.json')?.tweets || []],
      ['telegram', safeReadCache('telegram-cache.json')?.messages || []],
      ['linuxdo', safeReadCache('linuxdo-cache.json')?.topics || []],
      ['gamedev', safeReadCache('gamedev-cache.json')?.articles || []],
      ['upwork', safeReadCache('upwork-cache.json')?.featuredTargets || []]
    ];
    for (const [plat, items] of cacheTasks) {
      try {
        results[plat] = await enrichItemsBatch(plat, items, { maxNew: limitPerPlatform });
      } catch (err) {
        results[plat] = { platform: plat, error: err.message };
      }
    }

    try {
      const db = ensureEnrichmentTable();
      const hasInbox = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='curated_inbox'`).get();
      if (hasInbox) {
        const unreadRows = db.prepare(
          `SELECT id, source, title, content_raw, url FROM curated_inbox WHERE status = 'unread' ORDER BY created_at DESC LIMIT ?`
        ).all(Math.max(1, limitPerPlatform * 2));
        const bySource = new Map();
        for (const r of unreadRows) {
          const src = String(r.source || 'community').toLowerCase();
          if (!bySource.has(src)) bySource.set(src, []);
          bySource.get(src).push(r);
        }
        results.curated_inbox = {};
        for (const [src, rows] of bySource.entries()) {
          results.curated_inbox[src] = await enrichItemsBatch(src, rows, { maxNew: limitPerPlatform });
        }
      }
    } catch (inboxErr) {
      console.warn('[ItemEnricher] curated_inbox enrichment warning:', inboxErr.message);
    }

    return { skipped: false, results };
  } finally {
    isEnrichmentRunning = false;
  }
}
