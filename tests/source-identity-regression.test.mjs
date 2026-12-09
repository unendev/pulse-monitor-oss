import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { canonicalSourceUrl } from '../services/sourceIdentity.js';

// Compile actual functions with explicit dependencies; never import DB startup.
function load(path, name, deps) {
  const text = fs.readFileSync(new URL(path, import.meta.url), 'utf8');
  const start = text.indexOf(`function ${name}(`);
  const end = text.indexOf('\n/**', start);
  return new Function(...Object.keys(deps), text.slice(start, end) + `; return ${name};`)(...Object.values(deps));
}
const base = 'https://www.xiaohongshu.com/explore/abcdef0123456789abcdef01';
const signed = token => `${base}?xsec_token=${token}&xsec_source=pc_feed`;
function store(db) {
  db.exec(`CREATE TABLE intel_specialized_items (
    id TEXT PRIMARY KEY, stream_type TEXT, platform TEXT, source_name TEXT, author TEXT,
    title TEXT, summary TEXT, content TEXT, url TEXT UNIQUE, cover_url TEXT,
    top_comments_json TEXT, keyframes_json TEXT, score INTEGER, axes_json TEXT, sop_content TEXT,
    is_transcribed INTEGER, transcription_text TEXT, created_at TEXT, updated_at TEXT)`);
  return load('../services/intelStore.js', 'saveSpecializedItem', {
    ensureIntelTables: () => db, canonicalSourceUrl, crypto, insertInboxItem: () => {},
    resolvePlatformDisplay: () => 'XHS', resolveSourceType: () => 'community'
  });
}

test('XHS token rotation reuses stored identity and keeps latest signed navigation URL', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const save = store(db);
    const id = save({ platform: 'xiaohongshu', url: signed('old'), title: 'original' });
    assert.equal(save({ platform: 'xiaohongshu', url: signed('new'), title: 'updated' }), id);
    const rows = db.prepare('SELECT * FROM intel_specialized_items').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].url, signed('new'));
  } finally { db.close(); }
});

test('coexisting legacy signed records do not cause UNIQUE URL conflict or deletion', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const save = store(db);
    const insert = db.prepare('INSERT INTO intel_specialized_items (id, url, title, created_at) VALUES (?, ?, ?, ?)');
    insert.run('old-a', signed('a'), 'A', '2026-01-01');
    insert.run('old-b', signed('b'), 'B', '2026-02-01');
    assert.equal(save({ id: 'old-a', platform: 'xiaohongshu', url: signed('b'), title: 'fresh' }), 'old-b');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM intel_specialized_items').get().n, 2);
    assert.equal(db.prepare('SELECT title FROM intel_specialized_items WHERE id = ?').get('old-a').title, 'A');
  } finally { db.close(); }
});

test('inbox keeps legacy read status and does not append on signed URL rotation', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE curated_inbox (id TEXT PRIMARY KEY, source TEXT, source_display TEXT,
      source_type TEXT, title TEXT, ai_summary TEXT, content_raw TEXT, url TEXT, cover_url TEXT,
      score INTEGER, status TEXT, metadata_json TEXT, fingerprint TEXT UNIQUE, created_at TEXT, updated_at TEXT)`);
    const deps = { canonicalSourceUrl, crypto };
    const computeFingerprint = load('../services/curatedInboxEngine.js', 'computeFingerprint', deps);
    const insert = load('../services/curatedInboxEngine.js', 'insertInboxItem', {
      ...deps, computeFingerprint, initCuratedInboxSchema: () => {}, getMemosDB: () => db,
      resolvePlatformDisplay: () => 'XHS', resolveSourceType: () => 'community'
    });
    db.prepare('INSERT INTO curated_inbox (id, title, url, status, fingerprint, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('legacy', 'original', signed('old'), 'read', crypto.createHash('md5').update(signed('old')).digest('hex'), '2026-01-01', '2026-01-01');
    const result = insert({ source: 'xiaohongshu', title: 'updated', url: signed('new') });
    assert.equal(result.inserted, false);
    assert.equal(result.id, 'legacy');
    const rows = db.prepare('SELECT * FROM curated_inbox').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'read');
    assert.equal(rows[0].updated_at, '2026-01-01');
    assert.equal(rows[0].url, signed('new'));
    assert.equal(computeFingerprint('xiaohongshu', 'a', signed('old')), computeFingerprint('xiaohongshu', 'b', signed('new')));
  } finally { db.close(); }
});
