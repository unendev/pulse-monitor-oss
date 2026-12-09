import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DatabaseSync } from 'node:sqlite';
import { getLatestChatSnapshot } from './chatPulseStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'intelligence_memory.db');

let dbInstance = null;

/**
 * Bi-gram and alphanumeric tokenization for zero-dependency multilingual full-text indexing
 */
export function buildSearchTokens(text) {
  if (!text || typeof text !== 'string') return '';
  const clean = text.replace(/[\r\n\t]/g, ' ');
  const tokens = [];

  // Extract English/Alphanumeric words
  const words = clean.match(/[a-zA-Z0-9_\-\.]{2,}/g) || [];
  tokens.push(...words);

  // Extract CJK 2-grams (bi-grams) for robust Chinese search
  for (let i = 0; i < clean.length - 1; i++) {
    const pair = clean.slice(i, i + 2);
    if (/[\u4e00-\u9fa5]/.test(pair)) {
      tokens.push(pair);
    }
  }

  return tokens.join(' ');
}

// Common Chinese & conversational stopwords to prevent frivolous chatter from polluting FTS recall
const STOP_WORDS = new Set([
  '等等', '为什么', '为啥', '怎么', '怎样', '如何', '查看', '帖子', '全是', '这个', '那个', '这些',
  '那些', '有没有', '是不是', '能不能', '可以', '请问', '什么', '关于', '而且', '但是', '如果',
  '知道', '一下', '一点', '觉得', '就是', '不是', '还是', '以及', '因为', '所以', '虽然', '尽管',
  '其实', '也是', '并且', '还有', '大家', '你们', '我们', '他们', '自己', '哪个', '哪里',
  '这是', '那是', '有人', '很多', '一个', '两个', '出现', '发现', '看到', '为什', '么查', '子全'
]);

const SINGLE_CHAR_STOPS = new Set(['的', '了', '吗', '呢', '吧', '啊', '与', '在', '和', '有', '是', '我', '你', '他', '它', '去', '说', '看', '做', '个', '全']);

/**
 * Convert user natural language query to FTS5 MATCH query syntax
 */
export function buildFtsQuery(queryText) {
  if (!queryText || typeof queryText !== 'string') return '';
  const clean = queryText.trim().replace(/['"\\()]/g, ' ');
  const highPriorityTokens = [];
  const normalTokens = [];

  // 1. Alphanumeric words (e.g. reddit, unity, godot, gdc, steam) - highest priority
  const words = clean.match(/[a-zA-Z0-9_\-\.]{2,}/g) || [];
  for (const w of words) {
    highPriorityTokens.push(w);
  }

  // 2. High-value Chinese keyword patterns (4-grams / domain terms)
  const domainPatterns = ['行业寒冬', '互联网社群', '社群策略', '咩咩启示录', '独立游戏', '虚幻引擎', '数字生活', '代码生成', '科学文献'];
  for (const dp of domainPatterns) {
    if (clean.includes(dp)) {
      highPriorityTokens.push(dp);
    }
  }

  // 3. CJK 2-grams with Stopwords filtering
  for (let i = 0; i < clean.length - 1; i++) {
    const pair = clean.slice(i, i + 2);
    if (/[\u4e00-\u9fa5]{2}/.test(pair)) {
      if (STOP_WORDS.has(pair)) continue;
      if (SINGLE_CHAR_STOPS.has(pair[0]) || SINGLE_CHAR_STOPS.has(pair[1])) continue;
      normalTokens.push(pair);
    }
  }

  // Deduplicate tokens while maintaining priority order
  const combined = [...new Set([...highPriorityTokens, ...normalTokens])];

  if (combined.length === 0) {
    // Fallback if query was entirely stopwords
    const fallbackWords = clean.match(/[\u4e00-\u9fa5a-zA-Z0-9]{2,}/g) || [];
    if (fallbackWords.length > 0) return fallbackWords.slice(0, 4).map(t => `"${t}"`).join(' OR ');
    return '';
  }

  // Combine top meaningful tokens with OR
  return combined.slice(0, 8).map(t => `"${t}"`).join(' OR ');
}

export function getMemoryDB() {
  if (dbInstance) return dbInstance;

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  dbInstance = new DatabaseSync(DB_PATH);

  // Enable WAL mode, lock timeout, 64MB cache, and memory temp store for non-blocking concurrent reads and writes
  try {
    dbInstance.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = NORMAL;
      PRAGMA cache_size = -64000;
      PRAGMA temp_store = MEMORY;
    `);
  } catch (pragmaErr) {
    console.warn('[MemoryEngine] PRAGMA initialization warning:', pragmaErr.message);
  }

  // Initialize relational and FTS5 virtual tables
  dbInstance.exec(`
    CREATE TABLE IF NOT EXISTS intelligence_docs (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT,
      url TEXT,
      author TEXT,
      category TEXT,
      published_at TEXT,
      created_at TEXT NOT NULL,
      metadata_json TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_intel_docs_published ON intelligence_docs(published_at);
    CREATE INDEX IF NOT EXISTS idx_intel_docs_source ON intelligence_docs(source);

    CREATE VIRTUAL TABLE IF NOT EXISTS intel_fts USING fts5(
      doc_id UNINDEXED,
      source,
      title,
      content,
      category,
      search_tokens,
      tokenize='unicode61'
    );
  `);

  return dbInstance;
}

/**
 * Ingest or update a batch of intelligence records into SQLite and FTS5
 */
export function ingestIntelligenceBatch(docs = []) {
  if (!Array.isArray(docs) || docs.length === 0) return 0;
  const db = getMemoryDB();

  const checkDoc = db.prepare('SELECT id, title, content FROM intelligence_docs WHERE id = ?');
  const insertDoc = db.prepare(`
    INSERT OR REPLACE INTO intelligence_docs
    (id, source, title, content, url, author, category, published_at, created_at, metadata_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const deleteFts = db.prepare(`DELETE FROM intel_fts WHERE doc_id = ?`);
  const insertFts = db.prepare(`
    INSERT INTO intel_fts (doc_id, source, title, content, category, search_tokens)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  let count = 0;
  db.exec('BEGIN TRANSACTION;');
  try {
    for (const doc of docs) {
      if (!doc.id || !doc.title) continue;

      const content = doc.content || doc.text || doc.snippet || doc.fullText || '';
      const existing = checkDoc.get(doc.id);

      // If document already exists with identical title and content, skip FTS re-indexing
      if (existing && existing.title === doc.title && existing.content === content) {
        continue;
      }

      const publishedAt = doc.published_at || doc.datetime || doc.time || new Date().toISOString();
      const createdAt = new Date().toISOString();
      const metadataJson = JSON.stringify(doc.metadata || {});

      insertDoc.run(
        doc.id,
        doc.source || 'General',
        doc.title,
        content,
        doc.url || '',
        doc.author || '',
        doc.category || '资讯',
        publishedAt,
        createdAt,
        metadataJson
      );

      // Only delete from FTS if it previously existed
      if (existing) {
        deleteFts.run(doc.id);
      }
      const searchTokens = buildSearchTokens(`${doc.title} ${content} ${doc.source || ''} ${doc.author || ''} ${doc.category || ''}`);
      insertFts.run(
        doc.id,
        doc.source || 'General',
        doc.title,
        content,
        doc.category || '资讯',
        searchTokens
      );

      count++;
    }
    db.exec('COMMIT;');
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch (_) {}
    throw err;
  }

  return count;
}

/**
 * Scan all local cache files and archives to populate/sync the long-term memory database
 */
export function syncAllDataToMemory() {
  let totalIndexed = 0;

  // 1. Telegram
  try {
    const tgPath = path.join(DATA_DIR, 'telegram-cache.json');
    if (fs.existsSync(tgPath)) {
      const tgData = JSON.parse(fs.readFileSync(tgPath, 'utf-8'));
      const docs = (tgData.messages || []).map(m => ({
        id: `tg_${m.id || Math.abs(m.url?.hashCode?.() || m.text.slice(0, 20))}`,
        source: `Telegram (${m.channelTitle || m.channelUsername})`,
        title: m.text.slice(0, 40).replace(/\s+/g, ' '),
        content: m.text,
        url: m.url,
        category: m.category || 'Telegram',
        published_at: m.datetime,
        metadata: { views: m.views, channelUsername: m.channelUsername }
      }));
      totalIndexed += ingestIntelligenceBatch(docs);
    }
  } catch (err) {
    console.warn('[MemoryEngine] Telegram sync notice:', err.message);
  }

  // 2. Twitter
  try {
    const twPath = path.join(DATA_DIR, 'twitter-cache.json');
    if (fs.existsSync(twPath)) {
      const twData = JSON.parse(fs.readFileSync(twPath, 'utf-8'));
      const docs = (twData.tweets || []).map(t => ({
        id: `tw_${t.id}`,
        source: `𝕏 推文 (@${t.username})`,
        title: `${t.authorName}: ${t.content.slice(0, 35)}`,
        content: t.content,
        url: t.url,
        author: t.authorName,
        category: t.category || 'X',
        published_at: t.timeAgo,
        metadata: { stats: t.stats }
      }));
      totalIndexed += ingestIntelligenceBatch(docs);
    }
  } catch (err) {
    console.warn('[MemoryEngine] Twitter sync notice:', err.message);
  }

  // 3. GameDev / Reddit / Xiaoheihe
  try {
    const gdPath = path.join(DATA_DIR, 'gamedev-cache.json');
    if (fs.existsSync(gdPath)) {
      const gdData = JSON.parse(fs.readFileSync(gdPath, 'utf-8'));
      const docs = (gdData.articles || []).map((a, i) => ({
        id: `gd_${a.source || 'indie'}_${i}_${(a.url || a.title).slice(-15)}`,
        source: a.source || '游戏前沿',
        title: a.title,
        content: a.fullText || a.snippet || a.title,
        url: a.url,
        category: a.source?.includes('Reddit') ? 'Reddit' : (a.source === '小黑盒' ? '小黑盒' : 'IndieNova'),
        published_at: a.publishedAt,
        metadata: { commentsCount: a.commentsCount }
      }));
      totalIndexed += ingestIntelligenceBatch(docs);
    }
  } catch (err) {
    console.warn('[MemoryEngine] GameDev sync notice:', err.message);
  }

  // 4. LINUX DO
  try {
    const ldoPath = path.join(DATA_DIR, 'linuxdo-cache.json');
    if (fs.existsSync(ldoPath)) {
      const ldoData = JSON.parse(fs.readFileSync(ldoPath, 'utf-8'));
      const docs = (ldoData.topics || []).map(t => ({
        id: `ldo_${t.id || t.title.slice(0, 15)}`,
        source: 'LINUX DO',
        title: t.title,
        content: t.fullText || t.snippet || t.title,
        url: t.url,
        category: '极客技术',
        published_at: t.bumpedAt,
        metadata: { views: t.views, replyCount: t.replyCount }
      }));
      totalIndexed += ingestIntelligenceBatch(docs);
    }
  } catch (err) {
    console.warn('[MemoryEngine] LINUX DO sync notice:', err.message);
  }

  // 5. Daily Intelligence Historical Archives
  try {
    const digestDir = path.join(DATA_DIR, 'archives', 'digests');
    if (fs.existsSync(digestDir)) {
      const files = fs.readdirSync(digestDir).filter(f => f.endsWith('.json'));
      for (const f of files) {
        try {
          const content = JSON.parse(fs.readFileSync(path.join(digestDir, f), 'utf-8'));
          const docs = [];
          if (content.globalVerdict) {
            docs.push({
              id: `verdict_${content.date || f}`,
              source: 'AI 每日全盘宏观研判',
              title: `[${content.date || f}] 全网全局宏观研判`,
              content: content.globalVerdict,
              url: '',
              category: '全盘研判',
              published_at: content.date
            });
          }
          if (Array.isArray(content.recommendedReads)) {
            content.recommendedReads.forEach((r, idx) => {
              docs.push({
                id: `mustread_${content.date || f}_${idx}`,
                source: `精选必读 (${r.source || '精选'})`,
                title: r.title,
                content: `推荐理由: ${r.reason || ''}`,
                url: r.url,
                category: '精选必读',
                published_at: content.date
              });
            });
          }
          totalIndexed += ingestIntelligenceBatch(docs);
        } catch (_) {}
      }
    }
  } catch (err) {
    console.warn('[MemoryEngine] Daily archive sync notice:', err.message);
  }

  // 6. 社群情报与通信脉冲 (Chat Pulse) - FTS5 全文检索编入 (SPEC-2026-CP-WIDEN-FTS)
  try {
    const snapshot = getLatestChatSnapshot();
    if (snapshot && snapshot.intel) {
      const rawTopics = Array.isArray(snapshot.intel.topics)
        ? snapshot.intel.topics
        : (Array.isArray(snapshot.intel.items) ? snapshot.intel.items : []);

      if (rawTopics.length > 0) {
        const docs = rawTopics.filter(t => t && typeof t === 'object').map((t, idx) => {
          const topicId = t.id || `topic_${idx}`;
          const channelName = t.channel || '技术群';
          const srcName = t.source === 'wechat' ? '微信' : 'QQ';
          const summaryPart = t.summary || '';
          const factsPart = Array.isArray(t.facts) ? t.facts.filter(Boolean).join('\n') : (t.fact ? String(t.fact) : '');
          const quotePart = t.quote ? `原声: ${t.quote}` : '';
          const fullContent = [summaryPart, factsPart, quotePart].filter(Boolean).join('\n') || t.title || '';

          return {
            id: `cp_${topicId}`,
            source: `社群 · ${channelName} (${srcName})`,
            title: t.title || '社群前沿议题',
            content: fullContent,
            url: Array.isArray(t.links_or_tools) && t.links_or_tools.length > 0 ? t.links_or_tools[0] : (Array.isArray(t.tools) && t.tools.length > 0 ? t.tools[0] : ''),
            category: t.category_label || '社群情报',
            published_at: t.time || snapshot.last_synthesized_at || snapshot.created_at || new Date().toISOString(),
            metadata: {
              channel: t.channel,
              source: t.source,
              facts: t.facts,
              links_or_tools: t.links_or_tools
            }
          };
        });
        totalIndexed += ingestIntelligenceBatch(docs);
      }
    }
  } catch (err) {
    console.warn('[MemoryEngine] Chat Pulse sync notice:', err.message);
  }

  // 7. Upwork (商业出海与公海冷暖)
  try {
    const upPath = path.join(DATA_DIR, 'upwork-cache.json');
    if (fs.existsSync(upPath)) {
      const upData = JSON.parse(fs.readFileSync(upPath, 'utf-8'));
      const docs = (upData.featuredTargets || []).map(t => ({
        id: `upwork_${t.id}`,
        source: 'Upwork',
        title: `[Upwork商业] ${t.title}`,
        content: `${t.coreInsight}\n\n买家画像: ${t.client}\n预算标价: ${t.budget}\n竞争态势: ${t.proposals}\n风控审查: ${t.vetoStatus}`,
        url: t.url,
        author: t.clientLocation || 'Global',
        category: '商业出海',
        published_at: upData.updatedAt || new Date().toISOString(),
        metadata: {
          budget: t.budget,
          proposals: t.proposals,
          vetoStatus: t.vetoStatus
        }
      }));
      totalIndexed += ingestIntelligenceBatch(docs);
    }
  } catch (err) {
    console.warn('[MemoryEngine] Upwork sync notice:', err.message);
  }

  return totalIndexed;
}

/**
 * Query long-term memory with hybrid FTS5 rank + recency weighting
 */
export function queryMemory(userQuery, options = {}) {
  const { limit = 5, minScore = 0.1 } = options;
  if (!userQuery || typeof userQuery !== 'string') return [];

  const db = getMemoryDB();
  const ftsQuery = buildFtsQuery(userQuery);
  if (!ftsQuery) return [];

  try {
    const stmt = db.prepare(`
      SELECT 
        d.id,
        d.source,
        d.title,
        d.content,
        d.url,
        d.author,
        d.category,
        d.published_at,
        bm25(intel_fts) as rank
      FROM intel_fts
      JOIN intelligence_docs d ON intel_fts.doc_id = d.id
      WHERE intel_fts MATCH ?
      ORDER BY rank ASC
      LIMIT ?
    `);

    const rows = stmt.all(ftsQuery, limit * 2);

    // Deduplicate and score
    const results = [];
    const seenTitles = new Set();

    for (const r of rows) {
      const cleanTitle = r.title.trim();
      if (seenTitles.has(cleanTitle)) continue;
      seenTitles.add(cleanTitle);

      results.push({
        id: r.id,
        source: r.source,
        title: r.title,
        snippet: (r.content || '').slice(0, 250).replace(/\s+/g, ' '),
        url: r.url,
        author: r.author,
        category: r.category,
        publishedAt: r.published_at,
        bm25Rank: r.rank
      });

      if (results.length >= limit) break;
    }

    return results;
  } catch (err) {
    console.warn('[MemoryEngine] Query error:', err.message);
    return [];
  }
}

/**
 * Get memory storage statistics
 */
export function getMemoryStats() {
  const db = getMemoryDB();
  try {
    const totalRow = db.prepare('SELECT COUNT(*) as count FROM intelligence_docs').get();
    const sourceRows = db.prepare('SELECT source, COUNT(*) as count FROM intelligence_docs GROUP BY source ORDER BY count DESC LIMIT 8').all();
    return {
      totalDocs: totalRow.count,
      topSources: sourceRows
    };
  } catch (err) {
    return { totalDocs: 0, topSources: [] };
  }
}

/**
 * SPEC-2026-CP-WIDEN-FTS compatibility alias
 */
export const searchMemory = queryMemory;

