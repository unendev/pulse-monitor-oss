import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFtsQuery, buildSearchTokens, getMemoryDB } from './memoryEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_BLOG_ROOT = path.resolve(__dirname, '..', '..', 'Maybe', 'helpfulcraft.github.io');
const BLOG_ROOT = process.env.PULSE_BLOG_ROOT || DEFAULT_BLOG_ROOT;
const ASTRO_POSTS_DIR = path.join(BLOG_ROOT, 'src', 'content', 'blog');
const LEGACY_POSTS_DIR = path.join(BLOG_ROOT, '_posts');
const POSTS_DIR = fs.existsSync(ASTRO_POSTS_DIR) ? ASTRO_POSTS_DIR : LEGACY_POSTS_DIR;
const SEARCH_INDEX_PATH = path.join(BLOG_ROOT, '_site', 'search.json');
const SITE_URL = 'https://unendev.github.io';

let lastSyncAt = 0;
let lastSyncResult = { indexed: 0, removed: 0, skipped: 0 };

function ensureSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS blog_documents (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      source_path TEXT NOT NULL UNIQUE,
      url TEXT NOT NULL,
      content TEXT NOT NULL,
      published_at TEXT,
      tags_json TEXT NOT NULL DEFAULT '[]',
      series TEXT NOT NULL DEFAULT '',
      entities_json TEXT NOT NULL DEFAULT '[]',
      aliases_json TEXT NOT NULL DEFAULT '[]',
      references_json TEXT NOT NULL DEFAULT '[]',
      related_ids_json TEXT NOT NULL DEFAULT '[]',
      content_hash TEXT NOT NULL,
      indexed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_blog_documents_series ON blog_documents(series);
    CREATE INDEX IF NOT EXISTS idx_blog_documents_published_at ON blog_documents(published_at);
    CREATE VIRTUAL TABLE IF NOT EXISTS blog_fts USING fts5(
      doc_id UNINDEXED,
      title,
      content,
      tags,
      series,
      entities,
      aliases,
      search_tokens,
      tokenize='unicode61'
    );
  `);
}

function parseFrontMatter(raw) {
  const match = raw.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/);
  if (!match) return { fields: {}, body: raw };
  const fields = {};
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const keyMatch = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!keyMatch) continue;
    const key = keyMatch[1];
    let value = keyMatch[2].trim();
    if (!value && i + 1 < lines.length && /^\s+-\s+/.test(lines[i + 1])) {
      const values = [];
      while (i + 1 < lines.length && /^\s+-\s+/.test(lines[i + 1])) {
        values.push(unquote(lines[++i].replace(/^\s+-\s+/, '').trim()));
      }
      fields[key] = values;
      continue;
    }
    if (value.startsWith('[') && value.endsWith(']')) {
      try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) {
          fields[key] = parsed.map(v => String(v).trim()).filter(Boolean);
          continue;
        }
      } catch {}
      fields[key] = value.slice(1, -1).split(',').map(v => unquote(v.trim())).filter(Boolean);
    } else {
      fields[key] = unquote(value);
    }
  }
  return { fields, body: raw.slice(match[0].length) };
}

function unquote(value) {
  if (value.length >= 2 && ((value[0] === '"' && value.at(-1) === '"') || (value[0] === "'" && value.at(-1) === "'"))) {
    return value.slice(1, -1).replace(value[0] + value[0], value[0]);
  }
  return value;
}

function normalizeArray(value) {
  if (Array.isArray(value)) return value.map(String).map(v => v.trim()).filter(Boolean);
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}

function markdownToSearchText(markdown) {
  return markdown
    .replace(/<!--\s*more\s*-->/gi, ' ')
    .replace(/```[\s\S]*?```/g, block => block.replace(/```[^\n]*\n?/g, ' ').replace(/```/g, ' '))
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 $2')
    .replace(/\{%\s*post_url\s+([^\s%]+)\s*%\}/g, '$1')
    .replace(/\{%[\s\S]*?%\}/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}#{1,6}\s*/gm, ' ')
    .replace(/[>*_~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function readGeneratedUrlMap() {
  try {
    const rows = JSON.parse(fs.readFileSync(SEARCH_INDEX_PATH, 'utf8'));
    return new Map(rows.map(row => [row.title, row.url]));
  } catch {
    return new Map();
  }
}

function extractSeries(title, explicitSeries) {
  if (explicitSeries) return String(explicitSeries);
  const match = title.match(/[【\[]([^】\]]+)[】\]]/);
  return match ? match[1].trim() : '';
}

function extractLinks(body, knownPosts) {
  const references = [];
  const relatedIds = new Set();
  for (const match of body.matchAll(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g)) {
    references.push({ title: match[1].trim(), url: match[2].trim() });
  }
  for (const match of body.matchAll(/\{%\s*post_url\s+([^\s%]+)\s*%\}/g)) {
    const basename = path.basename(match[1].replace(/\.md$/i, ''));
    const relatedId = knownPosts.get(basename);
    if (relatedId) relatedIds.add(relatedId);
  }
  return { references, relatedIds: [...relatedIds] };
}

function collectPosts() {
  if (!fs.existsSync(POSTS_DIR)) throw new Error(`博客文章目录不存在：${POSTS_DIR}`);
  const files = fs.readdirSync(POSTS_DIR).filter(name => name.endsWith('.md')).sort();
  const knownPosts = new Map(files.map(name => [name.replace(/\.md$/i, ''), `blog:${name.replace(/\.md$/i, '')}`]));
  const urlMap = readGeneratedUrlMap();
  const posts = [];
  let skipped = 0;

  for (const name of files) {
    const fullPath = path.join(POSTS_DIR, name);
    const raw = fs.readFileSync(fullPath, 'utf8');
    const { fields, body } = parseFrontMatter(raw);
    if (!fields.title || fields.draft === true || fields.draft === 'true' || fields.redirect_to) {
      skipped++;
      continue;
    }
    const title = String(fields.title);
    let urlPath = urlMap.get(title);
    if (!urlPath) {
      if (fields.legacySlug) {
        urlPath = `/${fields.legacySlug}/`;
      } else {
        urlPath = `/${encodeURIComponent(name.replace(/\.md$/i, ''))}/`;
      }
    }

    const id = `blog:${name.replace(/\.md$/i, '')}`;
    const tags = normalizeArray(fields.tags);
    const entities = normalizeArray(fields.entities);
    const aliases = [...new Set([...normalizeArray(fields.aliases), ...entities, ...tags, title])];
    const series = extractSeries(title, fields.series);
    const content = markdownToSearchText(body);
    const { references, relatedIds } = extractLinks(body, knownPosts);
    const normalizedPath = fullPath.replaceAll('\\', '/');
    const contentHash = crypto.createHash('sha256').update(raw).digest('hex');
    const dateValue = String(fields.pubDate || fields.date || name.slice(0, 10)).slice(0, 10);
    posts.push({
      id,
      title,
      sourcePath: normalizedPath,
      url: new URL(urlPath.startsWith('/') ? urlPath : '/' + urlPath, SITE_URL).toString(),
      content,
      publishedAt: dateValue,
      tags,
      series,
      entities,
      aliases,
      references,
      relatedIds,
      contentHash
    });
  }
  return { posts, skipped };
}

export function syncBlogIndex({ force = true } = {}) {
  const now = Date.now();
  if (!force && now - lastSyncAt < 30_000) return { ...lastSyncResult, fresh: true };

  const db = getMemoryDB();
  ensureSchema(db);
  const { posts, skipped } = collectPosts();
  const currentIds = new Set(posts.map(post => post.id));
  const getExisting = db.prepare('SELECT content_hash FROM blog_documents WHERE id = ?');
  const upsert = db.prepare(`
    INSERT INTO blog_documents
      (id, title, source_path, url, content, published_at, tags_json, series, entities_json, aliases_json,
       references_json, related_ids_json, content_hash, indexed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title=excluded.title, source_path=excluded.source_path, url=excluded.url, content=excluded.content,
      published_at=excluded.published_at, tags_json=excluded.tags_json, series=excluded.series,
      entities_json=excluded.entities_json, aliases_json=excluded.aliases_json,
      references_json=excluded.references_json, related_ids_json=excluded.related_ids_json,
      content_hash=excluded.content_hash, indexed_at=excluded.indexed_at
  `);
  const removeFts = db.prepare('DELETE FROM blog_fts WHERE doc_id = ?');
  const insertFts = db.prepare(`
    INSERT INTO blog_fts (doc_id, title, content, tags, series, entities, aliases, search_tokens)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const deleteDocument = db.prepare('DELETE FROM blog_documents WHERE id = ?');
  let indexed = 0;
  let removed = 0;
  const indexedAt = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const post of posts) {
      const existing = getExisting.get(post.id);
      if (existing?.content_hash === post.contentHash) continue;
      if (existing) removeFts.run(post.id);
      const searchMaterial = `${post.title} ${post.content} ${post.tags.join(' ')} ${post.series} ${post.entities.join(' ')} ${post.aliases.join(' ')}`;
      upsert.run(
        post.id, post.title, post.sourcePath, post.url, post.content, post.publishedAt,
        JSON.stringify(post.tags), post.series, JSON.stringify(post.entities), JSON.stringify(post.aliases),
        JSON.stringify(post.references), JSON.stringify(post.relatedIds), post.contentHash, indexedAt
      );
      insertFts.run(
        post.id, post.title, post.content, post.tags.join(' '), post.series,
        post.entities.join(' '), post.aliases.join(' '), buildSearchTokens(searchMaterial)
      );
      indexed++;
    }

    const existingIds = db.prepare('SELECT id FROM blog_documents').all().map(row => row.id);
    for (const id of existingIds) {
      if (currentIds.has(id)) continue;
      removeFts.run(id);
      deleteDocument.run(id);
      removed++;
    }
    db.exec('COMMIT;');
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch {}
    throw err;
  }

  lastSyncAt = now;
  lastSyncResult = { indexed, removed, skipped, total: posts.length };
  return { ...lastSyncResult, fresh: false };
}

export function searchBlogPosts(query, { limit = 3 } = {}) {
  if (!query || typeof query !== 'string') return [];
  syncBlogIndex({ force: false });
  const ftsQuery = buildFtsQuery(query);
  if (!ftsQuery) return [];
  const db = getMemoryDB();
  ensureSchema(db);
  try {
    const rows = db.prepare(`
      SELECT d.id, d.title, d.url, d.published_at, d.tags_json, d.series,
             d.entities_json, d.aliases_json, d.references_json, d.related_ids_json,
             snippet(blog_fts, 2, '⟦', '⟧', '…', 26) AS excerpt,
             bm25(blog_fts, 8.0, 1.0, 3.0, 2.0, 2.0, 2.0, 3.0, 1.0) AS rank
      FROM blog_fts
      JOIN blog_documents d ON blog_fts.doc_id = d.id
      WHERE blog_fts MATCH ?
      ORDER BY rank ASC, d.published_at DESC
      LIMIT ?
    `).all(ftsQuery, Math.max(1, Math.min(Number(limit) || 3, 10)));
    const findRelated = db.prepare('SELECT id, title, url FROM blog_documents WHERE id = ?');
    return rows.map(row => {
      const relatedIds = JSON.parse(row.related_ids_json || '[]');
      return {
        id: row.id,
        source: '个人博客',
        title: row.title,
        snippet: (row.excerpt || '').replace(/\s+/g, ' ').trim(),
        url: row.url,
        publishedAt: row.published_at,
        tags: JSON.parse(row.tags_json || '[]'),
        series: row.series,
        entities: JSON.parse(row.entities_json || '[]'),
        aliases: JSON.parse(row.aliases_json || '[]'),
        references: JSON.parse(row.references_json || '[]'),
        relatedIds,
        related: relatedIds.map(id => findRelated.get(id)).filter(Boolean),
        bm25Rank: row.rank
      };
    });
  } catch (err) {
    console.warn('[BlogIndex] Search error:', err.message);
    return [];
  }
}

export function getBlogIndexStats() {
  syncBlogIndex({ force: false });
  const db = getMemoryDB();
  ensureSchema(db);
  const total = db.prepare('SELECT COUNT(*) AS count FROM blog_documents').get().count;
  const series = db.prepare(`
    SELECT series, COUNT(*) AS count FROM blog_documents
    WHERE series <> '' GROUP BY series ORDER BY count DESC, series
  `).all();
  return { total, series, lastSyncAt: lastSyncAt ? new Date(lastSyncAt).toISOString() : null, lastSyncResult };
}

export function getBlogPostById(id) {
  syncBlogIndex({ force: false });
  const db = getMemoryDB();
  ensureSchema(db);
  const row = db.prepare('SELECT * FROM blog_documents WHERE id = ?').get(id.startsWith('blog:') ? id : `blog:${id}`);
  if (!row) return null;
  return {
    ...row,
    tags: JSON.parse(row.tags_json || '[]'),
    entities: JSON.parse(row.entities_json || '[]'),
    aliases: JSON.parse(row.aliases_json || '[]'),
    references: JSON.parse(row.references_json || '[]'),
    relatedIds: JSON.parse(row.related_ids_json || '[]')
  };
}
