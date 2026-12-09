import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

// Exercise actual query functions with in-memory SQLite, without importing the
// application entry points (which start schedulers and open user databases).
function loadFunction(path, name, deps) {
  const source = fs.readFileSync(new URL(path, import.meta.url), 'utf8');
  const start = source.indexOf(`export function ${name}(`);
  const end = source.indexOf('\n/**', start);
  return new Function(...Object.keys(deps), source.slice(start, end).replace('export ', '') + `; return ${name};`)(...Object.values(deps));
}

test('general pages fill available capacity and preserve total beyond last page', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE intel_specialized_items (id TEXT, platform TEXT, stream_type TEXT, created_at TEXT, score INTEGER, updated_at TEXT, is_transcribed INTEGER, sop_content TEXT, top_comments_json TEXT, keyframes_json TEXT, axes_json TEXT)`);
  const insert = db.prepare('INSERT INTO intel_specialized_items VALUES (?, ?, ?, ?, 75, ?, 0, ?, ?, ?, ?)');
  for (let i = 0; i < 50; i++) insert.run(String(i).padStart(3, '0'), 'bilibili', 'general', new Date().toISOString(), '', '', '[]', '[]', '{}');
  insert.run('old-same-day', 'bilibili', 'general', new Date(Date.now() - 74 * 3600000).toISOString(), '', '', '[]', '[]', '{}');
  const list = loadFunction('../services/intelStore.js', 'getSpecializedItems', { ensureIntelTables: () => db, purgeMockSpecializedItems: () => {}, safeJsonParse: JSON.parse });
  const first = list({ stream_type: 'general', limit: 40, withPagination: true });
  assert.equal(first.items.length, 40); assert.equal(first.total, 50); assert.equal(first.hasMore, true);
  const second = list({ stream_type: 'general', limit: 40, offset: 40, withPagination: true });
  assert.equal(second.items.length, 10); assert.equal(second.hasMore, false);
  assert.equal(new Set([...first.items, ...second.items].map(x => x.id)).size, 50);
  assert.equal(list({ stream_type: 'general', offset: 100, withPagination: true }).total, 50);
  db.close();
});

test('inbox new arrivals precede old high scores; date and source filters paginate', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE curated_inbox (id TEXT, source TEXT, source_type TEXT, source_display TEXT, status TEXT, title TEXT, ai_summary TEXT, score INTEGER, created_at TEXT, updated_at TEXT)');
  const insert = db.prepare('INSERT INTO curated_inbox VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  insert.run('old', 'qq', 'chat', 'QQ', 'unread', 'old', '', 99, '2026-10-01T12:00:00Z', '2026-10-01T12:00:00Z');
  for (let i = 0; i < 3; i++) insert.run('new' + i, 'bilibili', 'video', 'B站', 'unread', 'new', '', 50, '2026-11-18T12:00:00Z', '2026-11-18T12:00:00Z');
  const list = loadFunction('../services/curatedInboxEngine.js', 'listInboxItems', { initCuratedInboxSchema: () => {}, getMemosDB: () => db, formatInboxRow: x => x });
  assert.equal(list({ limit: 1 })[0].id, 'new2');
  const page = list({ source: 'video', since: '2026-11-18T00:00:00Z', limit: 2, withPagination: true });
  assert.equal(page.total, 3); assert.equal(page.hasMore, true);
  assert.equal(list({ source: 'video', since: '2026-11-18T00:00:00Z', limit: 2, offset: 2, withPagination: true }).items.length, 1);
  assert.equal(list({ search: 'missing', withPagination: true }).total, 0);
  db.close();
});
