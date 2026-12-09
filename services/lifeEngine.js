import crypto from 'crypto';
import { getMemosDB } from './memoEngine.js';

const STATUSES = new Set(['wish', 'doing', 'done']);
const KINDS = new Set(['play', 'watch', 'learn', 'other']);
let initialized = false;

export function initLifeSchema() {
  if (initialized) return;
  const db = getMemosDB();
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'life_items'").get();
  db.exec(`
    CREATE TABLE IF NOT EXISTS life_items (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'other',
      status TEXT NOT NULL DEFAULT 'wish',
      reflection TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_life_items_status ON life_items(status);
  `);
  initialized = true;
}

export function listLifeItems() {
  initLifeSchema();
  return getMemosDB().prepare(`SELECT * FROM life_items
    ORDER BY CASE status WHEN 'doing' THEN 0 WHEN 'wish' THEN 1 ELSE 2 END,
      CASE WHEN status = 'done' THEN completed_at ELSE created_at END DESC`).all();
}

export function createLifeItem({ id: customId, title, kind = 'other' }) {
  initLifeSchema();
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  if (!cleanTitle || cleanTitle.length > 160) throw new Error('内容需为 1–160 个字符');
  if (!KINDS.has(kind)) throw new Error('生活类别无效');
  const now = new Date().toISOString();
  const id = customId || crypto.randomUUID();
  const db = getMemosDB();

  let attempts = 0;
  while (attempts < 3) {
    try {
      db.prepare(`INSERT OR REPLACE INTO life_items
        (id, title, kind, status, reflection, created_at, updated_at, completed_at)
        VALUES (?, ?, ?, 'wish', '', ?, ?, '')`).run(id, cleanTitle, kind, now, now);
      break;
    } catch (err) {
      attempts++;
      if (attempts >= 3) {
        console.error('[LifeEngine] createLifeItem retry exhausted:', err.message);
        throw err;
      }
    }
  }

  return db.prepare('SELECT * FROM life_items WHERE id = ?').get(id);
}

export function updateLifeItem(id, changes) {
  initLifeSchema();
  const db = getMemosDB();
  const existing = db.prepare('SELECT * FROM life_items WHERE id = ?').get(id);
  if (!existing) return null;
  const title = changes.title === undefined ? existing.title : changes.title;
  const kind = changes.kind === undefined ? existing.kind : changes.kind;
  const status = changes.status === undefined ? existing.status : changes.status;
  const reflection = changes.reflection === undefined ? existing.reflection : changes.reflection;
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 160) throw new Error('内容需为 1–160 个字符');
  if (!KINDS.has(kind)) throw new Error('生活类别无效');
  if (!STATUSES.has(status)) throw new Error('生活状态无效');
  if (typeof reflection !== 'string' || reflection.length > 2000) throw new Error('感受不能超过 2000 个字符');
  const now = new Date().toISOString();
  const completedAt = status === 'done' ? (existing.completed_at || now) : '';
  db.prepare(`UPDATE life_items SET title = ?, kind = ?, status = ?, reflection = ?, updated_at = ?, completed_at = ? WHERE id = ?`)
    .run(title.trim(), kind, status, reflection.trim(), now, completedAt, id);
  return db.prepare('SELECT * FROM life_items WHERE id = ?').get(id);
}

export function deleteLifeItem(id) {
  initLifeSchema();
  return getMemosDB().prepare('DELETE FROM life_items WHERE id = ?').run(id).changes > 0;
}
