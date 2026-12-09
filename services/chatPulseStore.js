import crypto from 'crypto';
import { getMemosDB } from './memoEngine.js';

let isSchemaInitialized = false;

/**
 * Initialize SQLite table and index for Chat Pulse intelligence snapshots
 */
export function initChatPulseSchema() {
  const db = getMemosDB();
  if (isSchemaInitialized) return db;

  try {
    db.exec('PRAGMA busy_timeout = 5000;');
  } catch (_) {}

  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_intel_snapshots (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      latency_ms INTEGER DEFAULT 0,
      wechat_msg_count INTEGER DEFAULT 0,
      qq_msg_count INTEGER DEFAULT 0,
      intel_json TEXT NOT NULL,
      raw_messages_json TEXT,
      channels_json TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_chat_intel_created_at ON chat_intel_snapshots(created_at DESC);
  `);

  isSchemaInitialized = true;
  return db;
}

/**
 * Save synthesized chat intelligence snapshot into SQLite
 */
export function saveChatSnapshot(snapshot = {}) {
  const db = initChatPulseSchema();

  const id = snapshot.id || `cps_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const createdAt = snapshot.last_synthesized_at || new Date().toISOString();
  const latencyMs = typeof snapshot.latency_ms === 'number' ? snapshot.latency_ms : 0;

  const wechatMsgCount = typeof snapshot.intel?.stats?.wechat_msg_count === 'number'
    ? snapshot.intel.stats.wechat_msg_count
    : (Array.isArray(snapshot.raw_messages?.wechat) ? snapshot.raw_messages.wechat.length : 0);

  const qqMsgCount = typeof snapshot.intel?.stats?.qq_msg_count === 'number'
    ? snapshot.intel.stats.qq_msg_count
    : (Array.isArray(snapshot.raw_messages?.qq) ? snapshot.raw_messages.qq.length : 0);

  const intelJson = JSON.stringify(snapshot.intel || {});
  const rawMessagesJson = JSON.stringify(snapshot.raw_messages || { wechat: [], qq: [] });
  const channelsJson = JSON.stringify(snapshot.channels || {});

  const stmt = db.prepare(`
    INSERT OR REPLACE INTO chat_intel_snapshots (
      id, created_at, latency_ms, wechat_msg_count, qq_msg_count,
      intel_json, raw_messages_json, channels_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  stmt.run(
    id,
    createdAt,
    latencyMs,
    wechatMsgCount,
    qqMsgCount,
    intelJson,
    rawMessagesJson,
    channelsJson
  );

  return id;
}

/**
 * Query the latest chat intelligence snapshot from SQLite
 */
export function getLatestChatSnapshot() {
  const db = initChatPulseSchema();

  const stmt = db.prepare(`
    SELECT * FROM chat_intel_snapshots
    ORDER BY created_at DESC
    LIMIT 1
  `);

  const row = stmt.get();
  if (!row) return null;

  try {
    return {
      id: row.id,
      last_synthesized_at: row.created_at,
      latency_ms: row.latency_ms,
      channels: JSON.parse(row.channels_json || '{}'),
      intel: JSON.parse(row.intel_json || '{}'),
      raw_messages: JSON.parse(row.raw_messages_json || '{"wechat":[],"qq":[]}')
    };
  } catch (err) {
    console.error('[ChatPulseStore] Failed to parse snapshot JSON from SQLite:', err.message);
    return null;
  }
}

/**
 * Query recent snapshots for historical comparison or timeline inspection
 */
export function getChatSnapshots(limit = 10) {
  const db = initChatPulseSchema();
  const safeLimit = Math.max(1, Math.min(50, limit));

  const stmt = db.prepare(`
    SELECT id, created_at, latency_ms, wechat_msg_count, qq_msg_count, channels_json
    FROM chat_intel_snapshots
    ORDER BY created_at DESC
    LIMIT ?
  `);

  const rows = stmt.all(safeLimit);
  return rows.map(r => ({
    id: r.id,
    created_at: r.created_at,
    latency_ms: r.latency_ms,
    wechat_msg_count: r.wechat_msg_count,
    qq_msg_count: r.qq_msg_count,
    channels: JSON.parse(r.channels_json || '{}')
  }));
}

/**
 * Idempotent alias for saving chat intelligence snapshot
 */
export const saveChatIntelSnapshot = saveChatSnapshot;
