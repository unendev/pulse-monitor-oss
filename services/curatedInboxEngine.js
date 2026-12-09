import crypto from 'crypto';
import { canonicalSourceUrl } from './sourceIdentity.js';
import { getMemosDB } from './memoEngine.js';
import { createTodo } from './todoEngine.js';
import { createMemo } from './memoEngine.js';
import { linkItemToDirection } from './directionEngine.js';

let isSchemaInitialized = false;

/**
 * Initialize SQLite table for the Curated Intelligence Inbox (Append-Only)
 */
export function initCuratedInboxSchema() {
  const db = getMemosDB();
  if (isSchemaInitialized) return db;

  try {
    db.exec('PRAGMA busy_timeout = 5000;');
  } catch (_) {}

  db.exec(`
    CREATE TABLE IF NOT EXISTS curated_inbox (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      source_display TEXT NOT NULL,
      source_type TEXT DEFAULT 'community',
      title TEXT NOT NULL,
      ai_summary TEXT NOT NULL,
      content_raw TEXT DEFAULT '',
      url TEXT DEFAULT '',
      cover_url TEXT DEFAULT '',
      score INTEGER DEFAULT 0,
      status TEXT DEFAULT 'unread',
      metadata_json TEXT DEFAULT '{}',
      fingerprint TEXT UNIQUE NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_curated_inbox_status ON curated_inbox(status);
    CREATE INDEX IF NOT EXISTS idx_curated_inbox_created ON curated_inbox(created_at);
    CREATE INDEX IF NOT EXISTS idx_curated_inbox_source ON curated_inbox(source);
    CREATE INDEX IF NOT EXISTS idx_curated_inbox_fingerprint ON curated_inbox(fingerprint);
  `);

  isSchemaInitialized = true;
  return db;
}

/**
 * Map source/platform to standard 3-tier category: chat | video | community
 */
export function resolveSourceType(source = '') {
  const s = String(source).toLowerCase();
  if (['wechat', 'qq', 'telegram'].includes(s)) return 'chat';
  if (['bilibili', 'douyin', 'youtube', 'video'].includes(s)) return 'video';
  return 'community';
}

/**
 * Standardize human-friendly source display labels across all ingested platforms
 */
export function resolvePlatformDisplay(platform = '', sourceName = '', author = '') {
  const p = String(platform).toLowerCase();
  if (p === 'douyin') {
    if (sourceName && !sourceName.includes('B站') && !sourceName.includes('精选')) return sourceName;
    return author && !author.includes('B站') ? `抖音 · @${author}` : '抖音精选';
  }
  if (p === 'xiaohongshu') {
    return sourceName || (author ? `小红书 · @${author}` : '小红书精选');
  }
  if (p === 'bilibili') {
    return sourceName || (author ? `B站 · ${author}` : 'B站精选');
  }
  if (p === 'linuxdo') return 'LINUX DO 社区';
  if (p === 'twitter') return sourceName || '𝕏 (Twitter)';
  if (p === 'telegram') return sourceName || 'Telegram 频道';
  if (p === 'indienova') return 'IndieNova 独立游戏';
  if (p === 'reddit') return sourceName || 'Reddit 社区';
  if (p === 'wechat') return sourceName || '微信';
  if (p === 'qq') return sourceName || 'QQ';
  return sourceName || platform || '全网精选';
}

/**
 * Generate deterministic unique fingerprint for deduplication
 */
function computeFingerprint(source = '', title = '', url = '') {
  const cleanUrl = canonicalSourceUrl(String(url || '').trim()).replace(/\/+$/, '');
  const base = cleanUrl ? cleanUrl.toLowerCase() : `${String(source).trim().toLowerCase()}:${String(title).trim().toLowerCase()}`;
  return crypto.createHash('md5').update(base).digest('hex');
}

function normalizeTitleTokens(title = '') {
  const clean = String(title || '')
    .replace(/^【[^】]+】/, '')
    .toLowerCase()
    .replace(/[\s\-_—:：,，.。!！?？/\\()（）\[\]【】"'`]+/g, '');
  const bigrams = new Set();
  for (let i = 0; i < clean.length - 1; i++) {
    bigrams.add(clean.slice(i, i + 2));
  }
  return { clean, bigrams };
}

export function titleSimilarity(a = '', b = '') {
  const ta = normalizeTitleTokens(a);
  const tb = normalizeTitleTokens(b);
  if (!ta.clean || !tb.clean) return 0;
  if (ta.clean === tb.clean) return 1;
  if (ta.clean.length >= 8 && tb.clean.includes(ta.clean)) return 0.85;
  if (tb.clean.length >= 8 && ta.clean.includes(tb.clean)) return 0.85;
  if (ta.bigrams.size === 0 || tb.bigrams.size === 0) return 0;
  let inter = 0;
  for (const bg of ta.bigrams) {
    if (tb.bigrams.has(bg)) inter++;
  }
  return (2 * inter) / (ta.bigrams.size + tb.bigrams.size);
}

/**
 * Insert item into Curated Inbox (Strict Append-Only with Idempotency)
 * If an item with the same fingerprint already exists, it is IGNORED (preserving any human read/todo status).
 */
export function insertInboxItem(item = {}) {
  initCuratedInboxSchema();
  const db = getMemosDB();

  const title = String(item.title || '').trim();
  if (!title) return { inserted: false, error: 'Title cannot be empty' };

  const source = String(item.source || 'community').trim().toLowerCase();
  const source_display = String(item.source_display || item.source_name || resolvePlatformDisplay(source, '', item.metadata?.author)).trim();
  const source_type = item.source_type && ['video', 'community', 'chat'].includes(item.source_type)
    ? item.source_type
    : resolveSourceType(source);
  const ai_summary = String(item.ai_summary || item.summary || item.sop_content || '').trim();
  const content_raw = String(item.content_raw || item.content || '').trim();
  const url = String(item.url || '').trim();
  const cover_url = String(item.cover_url || '').trim();
  const score = Math.max(0, Math.min(100, Math.round(Number(item.score || 85))));
  const metadata_json = typeof item.metadata === 'object' ? JSON.stringify(item.metadata) : (item.metadata_json || '{}');

  const fingerprint = computeFingerprint(source, title, url);
  const canonicalUrl = canonicalSourceUrl(url);
  if (canonicalUrl.includes('www.xiaohongshu.com/explore/')) {
    const noteId = canonicalUrl.split('/').pop();
    const existing = db.prepare(`SELECT id, fingerprint FROM curated_inbox
      WHERE fingerprint = ? OR url = ? OR url LIKE ? OR url LIKE ?
      ORDER BY created_at, id LIMIT 1`).get(fingerprint, canonicalUrl, canonicalUrl + '?%', `https://www.xiaohongshu.com/discovery/item/${noteId}?%`);
    if (existing) {
      db.prepare('UPDATE curated_inbox SET url = ? WHERE id = ?').run(url, existing.id);
      return { inserted: false, id: existing.id, fingerprint: existing.fingerprint };
    }
  }
  const id = `inbox_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();

  // Sliding-window semantic dedup for chat/URL-less rolling summaries (prevents 5-min re-synthesis bloat)
  if (source_type === 'chat' || !canonicalUrl) {
    const windowCutoff = new Date(Date.now() - 48 * 3600000).toISOString();
    const candidates = db.prepare(`
      SELECT id, title, score, status, ai_summary
      FROM curated_inbox
      WHERE source = ? AND source_display = ? AND created_at >= ?
      ORDER BY created_at DESC
      LIMIT 80
    `).all(source, source_display, windowCutoff);

    const matched = candidates.find(c => titleSimilarity(c.title, title) >= 0.45);
    if (matched) {
      if (matched.status === 'unread' && ai_summary.length >= (matched.ai_summary || '').length) {
        db.prepare(`
          UPDATE curated_inbox
          SET title = ?, ai_summary = ?, content_raw = ?, score = MAX(score, ?), metadata_json = ?, updated_at = ?
          WHERE id = ?
        `).run(title, ai_summary, content_raw, score, metadata_json, now, matched.id);
      }
      return { inserted: false, merged: true, id: matched.id, reason: 'near_duplicate_merged' };
    }
  }

  try {
    const stmt = db.prepare(`
      INSERT OR IGNORE INTO curated_inbox (
        id, source, source_display, source_type, title, ai_summary, content_raw, url, cover_url, score, status, metadata_json, fingerprint, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unread', ?, ?, ?, ?)
    `);

    const result = stmt.run(
      id,
      source,
      source_display,
      source_type,
      title,
      ai_summary,
      content_raw,
      url,
      cover_url,
      score,
      metadata_json,
      fingerprint,
      now,
      now
    );

    if (result.changes > 0) {
      return { inserted: true, id, fingerprint };
    }
    return { inserted: false, reason: 'duplicate_fingerprint' };
  } catch (err) {
    console.error('[CuratedInboxEngine] insertInboxItem error:', err.message);
    return { inserted: false, error: err.message };
  }
}

/**
 * Format raw row into typed inbox item
 */
function formatInboxRow(row) {
  if (!row) return null;
  let metadata = {};
  try {
    metadata = JSON.parse(row.metadata_json || '{}');
  } catch (_) {
    metadata = {};
  }
  return {
    ...row,
    metadata
  };
}

/**
 * List inbox items with multi-dimensional filtering & sorting
 * Incorporates Source-Diversity Fair-Share ranking via window functions
 */
export function listInboxItems({ status = 'unread', source = 'all', search = '', limit = 50, offset = 0, since = null, withPagination = false } = {}) {
  initCuratedInboxSchema();
  const db = getMemosDB();

  let whereClauses = ['1=1'];
  const params = [];

  if (status === 'unread') {
    whereClauses.push(`status = 'unread'`);
  } else if (status === 'history') {
    whereClauses.push(`status IN ('read', 'todo', 'memo')`);
  } else if (status && status !== 'all') {
    whereClauses.push(`status = ?`);
    params.push(status);
  } else {
    // 'all' excludes dismissed noise by default unless explicitly asked
    whereClauses.push(`status != 'dismissed'`);
  }

  if (source && source !== 'all') {
    whereClauses.push(`(source = ? OR source_type = ?)`);
    params.push(source, source);
  }

  if (search && search.trim()) {
    const q = `%${search.trim()}%`;
    whereClauses.push(`(title LIKE ? OR ai_summary LIKE ? OR source_display LIKE ?)`);
    params.push(q, q, q);
  }

  if (since && Number.isFinite(Date.parse(since))) {
    whereClauses.push('datetime(created_at) >= datetime(?)');
    params.push(new Date(since).toISOString());
  }
  const whereSql = whereClauses.join(' AND ');
  const total = Number(db.prepare(`SELECT COUNT(*) AS n FROM curated_inbox WHERE ${whereSql}`).get(...params).n);
  const pageLimit = Math.min(200, Math.max(1, Math.floor(Number(limit) || 50)));
  const pageOffset = Number.isFinite(Number(offset)) ? Math.max(0, Math.floor(Number(offset))) : 0;
  const order = status === 'history' ? 'datetime(updated_at) DESC, id DESC' : 'datetime(created_at) DESC, id DESC';
  const rows = db.prepare(`SELECT * FROM curated_inbox WHERE ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...params, pageLimit, pageOffset);
  const items = rows.map(formatInboxRow);
  return withPagination ? { items, total, offset: pageOffset, limit: pageLimit, hasMore: pageOffset + items.length < total } : items;
}

/**
 * Update inbox item status ('read', 'unread', 'dismissed', etc.)
 */
export function updateInboxItemStatus(id, newStatus) {
  initCuratedInboxSchema();
  const db = getMemosDB();

  const validStatuses = ['unread', 'read', 'todo', 'memo', 'dismissed'];
  if (!validStatuses.includes(newStatus)) {
    throw new Error(`Invalid status: ${newStatus}`);
  }

  const now = new Date().toISOString();
  const result = db.prepare(`
    UPDATE curated_inbox SET status = ?, updated_at = ? WHERE id = ?
  `).run(newStatus, now, id);

  if (result.changes === 0) {
    throw new Error(`Item not found: ${id}`);
  }

  const updated = db.prepare(`SELECT * FROM curated_inbox WHERE id = ?`).get(id);
  return formatInboxRow(updated);
}

/**
 * Mark all unread items as read in batch
 */
export function markAllAsRead(source = 'all') {
  initCuratedInboxSchema();
  const db = getMemosDB();
  const now = new Date().toISOString();

  let sql = `UPDATE curated_inbox SET status = 'read', updated_at = ? WHERE status = 'unread'`;
  const params = [now];
  if (source && source !== 'all') {
    sql += ` AND (source = ? OR source_type = ?)`;
    params.push(source, source);
  }

  const res = db.prepare(sql).run(...params);
  return { updatedCount: res.changes };
}

/**
 * Convert an inbox item to an Action Todo (linked to a direction optionally)
 */
export async function convertInboxItemToTodo(id, { directionId = null, priority = 'p1', domain = 'work' } = {}) {
  initCuratedInboxSchema();
  const db = getMemosDB();

  const item = db.prepare(`SELECT * FROM curated_inbox WHERE id = ?`).get(id);
  if (!item) throw new Error(`Inbox item not found: ${id}`);

  const todoTitle = item.title;
  const todoContent = `> 来源: **${item.source_display}**${item.url ? ` · [查看原件](${item.url})` : ''}\n\n${item.ai_summary || item.content_raw || ''}`;
  const todoDomain = domain === 'life' ? 'life' : 'work';
  const todoPriority = ['p0', 'p1', 'p2', 'p3'].includes(priority) ? priority : 'p1';

  // Create Todo in todoEngine
  const todo = createTodo({
    title: todoTitle,
    content_md: todoContent,
    priority: todoPriority,
    category: item.source_display || 'AI精选',
    domain: todoDomain,
    tags: [item.source, 'AI精选']
  });

  // Link to Direction if specified
  if (directionId) {
    try {
      linkItemToDirection(directionId, { type: 'todo', itemId: todo.id });
    } catch (linkErr) {
      console.warn('[CuratedInboxEngine] Link to direction warning:', linkErr.message);
    }
  }

  // Update inbox item status to 'todo'
  const now = new Date().toISOString();
  db.prepare(`UPDATE curated_inbox SET status = 'todo', updated_at = ? WHERE id = ?`).run(now, id);

  return {
    success: true,
    todo,
    inboxItem: formatInboxRow(db.prepare(`SELECT * FROM curated_inbox WHERE id = ?`).get(id))
  };
}

/**
 * Convert an inbox item to a permanent Memo in the Memos library
 */
export async function convertInboxItemToMemo(id, { category = '深思 / AI(解法)', tags = [] } = {}) {
  initCuratedInboxSchema();
  const db = getMemosDB();

  const item = db.prepare(`SELECT * FROM curated_inbox WHERE id = ?`).get(id);
  if (!item) throw new Error(`Inbox item not found: ${id}`);

  const memoContent = `### 🌟 [${item.source_display}] ${item.title}\n\n${item.url ? `* 原文链接: ${item.url}\n\n` : ''}${item.ai_summary || item.content_raw || ''}`;
  const memoTags = Array.from(new Set(['#AI精选', `#${item.source}`, ...(Array.isArray(tags) ? tags : [])]));

  const memo = await createMemo({
    content: memoContent,
    category: category || '深思 / AI(解法)',
    tags: memoTags,
    sourceRef: item.url || ''
  });

  // Update inbox item status to 'memo'
  const now = new Date().toISOString();
  db.prepare(`UPDATE curated_inbox SET status = 'memo', updated_at = ? WHERE id = ?`).run(now, id);

  return {
    success: true,
    memo,
    inboxItem: formatInboxRow(db.prepare(`SELECT * FROM curated_inbox WHERE id = ?`).get(id))
  };
}

/**
 * Get comprehensive statistics for Curated Inbox
 */
export function getInboxStats() {
  initCuratedInboxSchema();
  const db = getMemosDB();

  const totalUnreadRow = db.prepare(`SELECT count(*) as count FROM curated_inbox WHERE status = 'unread'`).get();
  const totalReadRow = db.prepare(`SELECT count(*) as count FROM curated_inbox WHERE status = 'read'`).get();
  const totalTodoRow = db.prepare(`SELECT count(*) as count FROM curated_inbox WHERE status = 'todo'`).get();
  const totalMemoRow = db.prepare(`SELECT count(*) as count FROM curated_inbox WHERE status = 'memo'`).get();
  const totalDismissedRow = db.prepare(`SELECT count(*) as count FROM curated_inbox WHERE status = 'dismissed'`).get();

  const bySourceRows = db.prepare(`
    SELECT source, count(*) as count FROM curated_inbox WHERE status = 'unread' GROUP BY source
  `).all();

  const bySource = {};
  for (const r of bySourceRows) {
    bySource[r.source] = r.count;
  }

  return {
    totalUnread: totalUnreadRow?.count || 0,
    totalRead: totalReadRow?.count || 0,
    totalConverted: (totalTodoRow?.count || 0) + (totalMemoRow?.count || 0),
    totalDismissed: totalDismissedRow?.count || 0,
    bySource
  };
}

/**
 * Seed historical high-value items from intel_specialized_items into Curated Inbox (Cold Start)
 * Systematically seeds per platform to ensure diverse representation across video, community, and chat
 */
export function syncHistoricalItemsToInbox() {
  initCuratedInboxSchema();
  const db = getMemosDB();
  let seeded = 0;

  try {
    const hasSpecialized = db.prepare(`
      SELECT count(*) as count FROM sqlite_master WHERE type='table' AND name='intel_specialized_items'
    `).get()?.count > 0;

    if (hasSpecialized) {
      const platforms = ['douyin', 'xiaohongshu', 'indienova', 'reddit', 'telegram', 'twitter', 'linuxdo', 'bilibili'];
      for (const p of platforms) {
        const rows = db.prepare(`
          SELECT * FROM intel_specialized_items
          WHERE platform = ? AND (score >= 75 OR sop_content != '' OR stream_type IN ('specialized', 'curated'))
          ORDER BY score DESC, created_at DESC
          LIMIT 40
        `).all(p);

        for (const r of rows) {
          const res = insertInboxItem({
            source: r.platform || 'community',
            source_display: resolvePlatformDisplay(r.platform, r.source_name, r.author),
            source_type: resolveSourceType(r.platform),
            title: r.title,
            ai_summary: r.sop_content || r.summary || r.content,
            content_raw: r.content || r.summary,
            url: r.url,
            cover_url: r.cover_url || '',
            score: r.score || 85,
            metadata: { author: r.author, is_transcribed: r.is_transcribed }
          });
          if (res.inserted) seeded++;
        }
      }
    }
  } catch (err) {
    console.warn('[CuratedInboxEngine] syncHistoricalItemsToInbox warning:', err.message);
  }

  return seeded;
}
