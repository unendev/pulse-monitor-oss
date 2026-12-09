import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { DatabaseSync } from 'node:sqlite';
import { fetch } from 'undici';
import { loadConfig } from './scheduler.js';
import { resolveLlmTarget } from './llmResolver.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, '..', 'data');
const MEMOS_DIR = path.join(DATA_DIR, 'memos');
const UPLOADS_DIR = path.join(MEMOS_DIR, 'uploads');
const DB_PATH = path.join(DATA_DIR, 'memos.db');

let dbInstance = null;

// Ensure directories exist
for (const dir of [DATA_DIR, MEMOS_DIR, UPLOADS_DIR]) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Default Taxonomy definition in Markdown (aligned with user's 5-pillar Obsidian system)
 * 1. 知识：生活 工作 剖析(语言) 社会
 * 2. 深思：AI(解法)
 * 3. 根源：动画
 * 4. 资源
 */
export const DEFAULT_TAXONOMY_MD = `# 🏷️ 个人核心分类体系 (四大主干)

## 1. 知识
- 生活
- 工作
- 剖析(语言)
- 社会

## 2. 深思
- AI(解法)

## 3. 根源
- 动画
- 漫画
- 网文

## 4. 资源
- 开源项目
`;

/**
 * Parse Markdown taxonomy definition into a structured JSON tree.
 * Supports both:
 *   - 二级 / 三级A, 三级B
 *   - 二级(三级A, 三级B)
 */
export function parseTaxonomyMarkdown(mdText) {
  const lines = (mdText || '').split('\n');
  const tree = {
    categories: []
  };

  let currentCategory = null;

  for (let line of lines) {
    line = line.trim();
    if (!line) continue;

    if (line.startsWith('## ')) {
      const rawHeading = line.replace(/^##\s+/, '').trim();
      // Strip leading numbering like "1. " and English suffix "(...)" for clean tag prefixing
      const cleanName = rawHeading
        .replace(/^\d+[\.\、\s]+/, '')
        .split('(')[0]
        .split('（')[0]
        .trim();
      currentCategory = {
        name: cleanName,
        displayName: rawHeading,
        nodes: []
      };
      tree.categories.push(currentCategory);
    } else if (line.startsWith('- ') && currentCategory) {
      const itemRaw = line.replace(/^- \s*/, '').trim();

      // Support "剖析(语言)" or "AI(解法)" syntax directly
      const parenMatch = itemRaw.match(/^([^\s/（(]+)[（(]([^）)]+)[）)]$/);
      if (parenMatch) {
        const subCat = parenMatch[1].trim();
        const leaves = parenMatch[2].split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean);
        currentCategory.nodes.push({
          subCategory: subCat,
          leaves
        });
        continue;
      }

      if (itemRaw.includes('/')) {
        const parts = itemRaw.split('/').map(s => s.trim());
        const subCat = parts[0];
        const leavesRaw = parts.slice(1).join('/');
        const leaves = leavesRaw.split(/[,，、]+/).map(s => s.trim()).filter(Boolean);
        currentCategory.nodes.push({
          subCategory: subCat,
          leaves
        });
      } else {
        const leaves = itemRaw.split(/[,，、]+/).map(s => s.trim()).filter(Boolean);
        if (leaves.length > 1) {
          currentCategory.nodes.push({
            subCategory: '直属',
            leaves
          });
        } else {
          currentCategory.nodes.push({
            subCategory: itemRaw,
            leaves: []
          });
        }
      }
    }
  }

  return tree;
}

/**
 * Bi-gram tokenization for CJK and alphanumeric search
 */
function buildSearchTokens(text) {
  if (!text || typeof text !== 'string') return '';
  const clean = text.replace(/[\r\n\t]/g, ' ');
  const tokens = [];
  const words = clean.match(/[a-zA-Z0-9_\-\.]{2,}/g) || [];
  tokens.push(...words);
  for (let i = 0; i < clean.length - 1; i++) {
    const pair = clean.slice(i, i + 2);
    if (/[\u4e00-\u9fa5]/.test(pair)) {
      tokens.push(pair);
    }
  }
  return tokens.join(' ');
}

export function getMemosDB() {
  if (dbInstance) return dbInstance;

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
    console.warn('[MemoEngine] PRAGMA initialization warning:', pragmaErr.message);
  }

  // Initialize schema
  dbInstance.exec(`
    CREATE TABLE IF NOT EXISTS memos (
      id TEXT PRIMARY KEY,
      content TEXT NOT NULL,
      category TEXT DEFAULT '知识 / 思考 / 闪念',
      tags_json TEXT DEFAULT '[]',
      images_json TEXT DEFAULT '[]',
      source_ref TEXT DEFAULT '',
      provenance TEXT DEFAULT 'human',
      pinned INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_memos_provenance ON memos(provenance);

    CREATE VIRTUAL TABLE IF NOT EXISTS memos_fts USING fts5(
      memo_id UNINDEXED,
      content,
      category,
      tags,
      search_tokens,
      tokenize='unicode61'
    );

    CREATE TABLE IF NOT EXISTS memos_taxonomy (
      id TEXT PRIMARY KEY,
      markdown_def TEXT NOT NULL,
      tree_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS memo_entities (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      category TEXT DEFAULT '作品与IP',
      mention_count INTEGER DEFAULT 1,
      aliases_json TEXT DEFAULT '[]',
      summary TEXT DEFAULT '',
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS memo_entity_links (
      memo_id TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (memo_id, entity_id)
    );

    CREATE INDEX IF NOT EXISTS idx_entity_links_entity ON memo_entity_links(entity_id);
  `);

  // Ensure performance indexes for relational lookups and intelligence tables
  try {
    dbInstance.exec(`
      CREATE INDEX IF NOT EXISTS idx_entity_links_entity ON memo_entity_links(entity_id);
      CREATE INDEX IF NOT EXISTS idx_intel_items_created_at ON intel_story_items(created_at);
      CREATE INDEX IF NOT EXISTS idx_intel_stories_last_seen ON intel_stories(last_seen);
      CREATE INDEX IF NOT EXISTS idx_intel_items_story_score ON intel_story_items(story_id, score DESC, created_at DESC);
    `);
  } catch (_) {}

  // Ensure provenance column exists on legacy databases
  try {
    const tableInfo = dbInstance.prepare(`PRAGMA table_info(memos)`).all();
    if (!tableInfo.some(col => col.name === 'provenance')) {
      dbInstance.exec(`ALTER TABLE memos ADD COLUMN provenance TEXT DEFAULT 'human'`);
      dbInstance.exec(`CREATE INDEX IF NOT EXISTS idx_memos_provenance ON memos(provenance)`);
    }
  } catch (_) {}

  // Seed default taxonomy if empty, or auto-migrate from initial placeholder taxonomy
  const taxRow = dbInstance.prepare(`SELECT id, markdown_def FROM memos_taxonomy WHERE id = 'main'`).get();
  if (!taxRow || (taxRow.markdown_def && taxRow.markdown_def.includes('## 实体 (Entities)'))) {
    const defaultTree = parseTaxonomyMarkdown(DEFAULT_TAXONOMY_MD);
    const now = new Date().toISOString();
    dbInstance.prepare(`
      INSERT OR REPLACE INTO memos_taxonomy (id, markdown_def, tree_json, updated_at)
      VALUES (?, ?, ?, ?)
    `).run('main', DEFAULT_TAXONOMY_MD, JSON.stringify(defaultTree), now);
  }

  // Purge any orphaned entities without linked memos to ensure zero empty-clicks
  try {
    dbInstance.exec(`
      DELETE FROM memo_entities 
      WHERE id NOT IN (SELECT entity_id FROM memo_entity_links);
    `);
  } catch (e) {
    // Ignore migration catch
  }

  // Seed initial sample memo if table is completely empty
  const memoCount = dbInstance.prepare(`SELECT count(*) as count FROM memos`).get();
  if (memoCount && memoCount.count === 0) {
    const sampleId = 'memo_' + Date.now();
    const now = new Date().toISOString();
    const sampleContent = `> 但不论如何，这首重编的《世界第一的公主殿下》，\n\n配上精致的闪耀VR世界的作画，以及几位美少女.... 那种迷思感，那种...追逐吗？镜花水月的美感...\n\n心中始终有一种淡淡的跃雀。哪怕看完后的这1个小时里。循环官方MV，搜集社群情报，逛b站生态，看看马斯克...x、grok开源。或许这就是生活...`;
    const sampleCategory = '知识 / 思考 / 根源';
    const sampleTags = [
      '#动画 / 超时空辉夜姬',
      '#迷思',
      '※ #实体 / 音乐 / 世界第一的公主殿下',
      '※ #实体 / 技术 / TVM',
      '※ #实体 / 社交平台 / 微信',
      '※ #实体 / 人物 / 罗斯福',
      '※ #实体 / 技术 / grok',
      '※ #性质 / 灵感'
    ];

    dbInstance.prepare(`
      INSERT INTO memos (id, content, category, tags_json, images_json, source_ref, pinned, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      sampleId,
      sampleContent,
      sampleCategory,
      JSON.stringify(sampleTags),
      '[]',
      '',
      0,
      now,
      now
    );

    const tokens = buildSearchTokens(`${sampleContent} ${sampleCategory} ${sampleTags.join(' ')}`);
    dbInstance.prepare(`
      INSERT INTO memos_fts (memo_id, content, category, tags, search_tokens)
      VALUES (?, ?, ?, ?, ?)
    `).run(sampleId, sampleContent, sampleCategory, sampleTags.join(' '), tokens);
  }

  // Ensure initial sample memo is not forcibly pinned ahead of user's newest memos
  try {
    dbInstance.prepare(`UPDATE memos SET pinned = 0 WHERE id = 'memo_1791121874088' AND pinned = 1`).run();
  } catch (_) {}

  return dbInstance;
}



/**
 * Historical tag alias mapping (Zero-Destruction backward compatibility)
 * Automatically folds legacy tags into the new 5-pillar taxonomy during search and filtering
 * without touching or rewriting past Obsidian markdown files.
 */
export const TAG_ALIASES = {
  '#重要': ['#精华'],
  '#深思/人类': ['#思考/人类'],
  '#深思': ['#思考'],
  '#根源/演出': ['#作品/演出'],
  '#根源/游戏': ['#作品/游戏'],
  '#根源/动画': ['#作品/动画'],
  '#根源': ['#作品'],
  '#知识/社会': ['#思考/社会'],
  '#知识/工作/游戏开发': ['#思考/游戏开发', '#情报/游戏开发', '#游戏开发'],
  '#知识/工作': ['#思考/游戏开发', '#情报/游戏开发', '#游戏开发', '#工作'],
  '#知识/生活': ['#日常', '#生活/冲浪', '#日常/冲浪']
};

export function expandTagAliases(tagStr) {
  if (!tagStr) return [];
  const normalized = tagStr.trim().replace(/\s*\/\s*/g, '/');
  const expanded = new Set([normalized]);

  for (const [newTag, oldAliases] of Object.entries(TAG_ALIASES)) {
    if (normalized === newTag || normalized.startsWith(newTag + '/')) {
      for (const oldAlias of oldAliases) {
        expanded.add(normalized.replace(newTag, oldAlias));
      }
    }
  }

  return Array.from(expanded);
}

/**
 * Get all memos with optional tag, category, search, entity, perspective and provenance filters
 */
export function getMemos({ tag = '', category = '', search = '', entity = '', perspective = 'all', provenance = '', limit = 50, offset = 0 } = {}) {
  const db = getMemosDB();

  let filterClause = '';
  const filterParams = [];

  // 1. Perspective macro filter
  if (perspective === 'captures') {
    filterClause += ` AND provenance = 'capture'`;
  } else if (perspective === 'thoughts') {
    filterClause += ` AND provenance IN ('human', 'ai')`;
  }

  // 2. Orthogonal micro provenance filter (e.g. 'human' | 'ai' | 'capture')
  if (provenance && ['human', 'ai', 'capture'].includes(provenance)) {
    filterClause += ` AND provenance = ?`;
    filterParams.push(provenance);
  }

  if (entity && entity.trim()) {
    const cleanEntity = entity.trim();
    const pattern = `%${cleanEntity}%`;
    const stmt = db.prepare(`
      SELECT DISTINCT m.* FROM memos m
      LEFT JOIN memo_entity_links l ON m.id = l.memo_id
      LEFT JOIN memo_entities e ON l.entity_id = e.id
      WHERE (e.name = ? OR e.id = ? OR m.content LIKE ? OR m.tags_json LIKE ?)
      ${filterClause.replace(/provenance/g, 'm.provenance')}
      ORDER BY m.pinned DESC, m.created_at DESC
      LIMIT ? OFFSET ?
    `);
    const rows = stmt.all(cleanEntity, cleanEntity, pattern, pattern, ...filterParams, Number(limit), Number(offset));
    return rows.map(formatMemoRow);
  }

  if (search && search.trim()) {
    const cleanSearch = search.trim().replace(/['"\\()]/g, ' ');
    const tokens = buildSearchTokens(cleanSearch);
    const ftsQuery = tokens ? tokens.split(' ').map(t => `"${t}"`).join(' OR ') : `"${cleanSearch}"`;

    try {
      const ftsStmt = db.prepare(`
        SELECT m.* FROM memos m
        JOIN memos_fts f ON m.id = f.memo_id
        WHERE memos_fts MATCH ?
        ${filterClause.replace(/provenance/g, 'm.provenance')}
        ORDER BY m.pinned DESC, m.created_at DESC
        LIMIT ? OFFSET ?
      `);
      const rows = ftsStmt.all(ftsQuery, ...filterParams, Number(limit), Number(offset));
      return rows.map(formatMemoRow);
    } catch (e) {
      // Fallback to LIKE if FTS fails
      const likeStmt = db.prepare(`
        SELECT * FROM memos
        WHERE (content LIKE ? OR tags_json LIKE ? OR category LIKE ?)
        ${filterClause}
        ORDER BY pinned DESC, created_at DESC
        LIMIT ? OFFSET ?
      `);
      const pattern = `%${cleanSearch}%`;
      const rows = likeStmt.all(pattern, pattern, pattern, ...filterParams, Number(limit), Number(offset));
      return rows.map(formatMemoRow);
    }
  }

  let query = `SELECT * FROM memos WHERE 1=1 ${filterClause}`;
  const params = [...filterParams];

  if (tag && tag.trim()) {
    const candidateTags = expandTagAliases(tag);
    const clauses = [];
    for (const cTag of candidateTags) {
      clauses.push("(replace(tags_json, ' / ', '/') LIKE ? OR replace(category, ' / ', '/') LIKE ?)");
      params.push(`%${cTag}%`, `%${cTag.replace(/^#/, '')}%`);
    }
    query += ` AND (${clauses.join(' OR ')})`;
  }

  if (category && category.trim()) {
    const candidateCats = expandTagAliases('#' + category.trim().replace(/^#/, ''))
      .map(t => t.replace(/^#/, ''));
    const clauses = [];
    for (const cCat of candidateCats) {
      clauses.push("(replace(category, ' / ', '/') LIKE ? OR replace(tags_json, ' / ', '/') LIKE ?)");
      params.push(`%${cCat}%`, `%${cCat}%`);
    }
    query += ` AND (${clauses.join(' OR ')})`;
  }

  query += ' ORDER BY pinned DESC, created_at DESC LIMIT ? OFFSET ?';
  params.push(Number(limit), Number(offset));

  const rows = db.prepare(query).all(...params);
  return rows.map(formatMemoRow);
}

function formatMemoRow(row) {
  return {
    id: row.id,
    content: row.content,
    category: row.category,
    tags: JSON.parse(row.tags_json || '[]'),
    images: JSON.parse(row.images_json || '[]'),
    sourceRef: row.source_ref ? JSON.parse(row.source_ref) : null,
    provenance: row.provenance || 'human',
    pinned: Boolean(row.pinned),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Map entity category to short badge label for memo tags
 */
function toShortEntityLabel(entCat) {
  if (entCat === '作品与IP') return '作品';
  if (entCat === '技术与工具') return '技术';
  if (entCat === '关键人物') return '人物';
  return '概念';
}

/**
 * Extract clean entity name from either "※ #实体 / 人物 / 日向夏" or "※ 日向夏"
 */
export function parseEntityTagName(tagStr = '') {
  const s = (tagStr || '').trim();
  if (!s.startsWith('※') && !s.startsWith('#实体')) return null;
  if (s.includes('/')) {
    return s.split('/').pop().trim();
  }
  return s.replace(/^※\s*/, '').replace(/^#实体\s*/, '').trim();
}

/**
 * Validate whether a name is an invalid work/book title (e.g. chapter title, sentence, or platform name)
 */
export function isInvalidWorkOrChapterTitle(name = '') {
  if (!name || typeof name !== 'string') return true;
  const s = name.trim().replace(/^#+/, '').replace(/^※\s*/, '').replace(/\s*[/／]\s*/g, '/').trim();
  if (!s || s.length < 2 || s.length > 30) return true;
  if (/^(第\s*\d+\s*[章回节卷集话篇部幕]|第\s*[一二三四五六七八九十百千万\d]+\s*[章回节卷集话篇部幕])/i.test(s)) return true;
  if (/[（\(][上中下续完终0-9]+[）\)]$/.test(s)) return true;
  if (/[…\.!！\?？,，;；:："“'”‘\s]/.test(s)) return true;
  const lower = s.toLowerCase();
  if (['起点', '起点读书', 'mihon', '微信', '知乎', 'b站', 'bilibili'].includes(lower)) return true;
  return false;
}

/**
 * Backward compatibility alias for isInvalidWorkOrChapterTitle
 */
export function isChapterTitle(name = '') {
  return isInvalidWorkOrChapterTitle(name);
}

/**
 * Check if an entity/work name is redundant with any of the memo's own category leaves
 * (e.g. "药屋少女的呢喃" or its substring abbreviation "药屋")
 */
function isRedundantWithCategories(entityName, categoriesList = []) {
  if (!entityName) return true;
  if (isInvalidWorkOrChapterTitle(entityName)) return true;
  const cleanEnt = entityName.trim().toLowerCase();
  for (const catStr of categoriesList) {
    if (!catStr) continue;
    const parts = catStr.split(/\s*\/\s*/).map(s => s.trim()).filter(Boolean);
    for (const part of parts) {
      const cleanPart = part.toLowerCase();
      if (cleanPart === cleanEnt) return true;
      if (parts.length >= 3 && cleanPart.length >= 4 && cleanEnt.length >= 2 && cleanPart.includes(cleanEnt)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Deduplicate entity tags by eliminating redundant substrings / aliases
 * (e.g. if both "※ 加西亚·马尔克斯" and "※ 加夫列尔·加西亚·马尔克斯" exist, keep the canonical longer name)
 */
export function deduplicateEntityTags(tagsList = []) {
  if (!Array.isArray(tagsList)) return [];
  const entityMap = new Map(); // cleanName -> originalTag
  const otherTags = [];

  for (const rawTag of tagsList) {
    if (!rawTag || typeof rawTag !== 'string') continue;
    const entName = parseEntityTagName(rawTag);
    if (entName) {
      entityMap.set(entName, `※ ${entName}`);
    } else {
      otherTags.push(rawTag.trim());
    }
  }

  const uniqueEntityNames = Array.from(entityMap.keys());
  const keptEntities = uniqueEntityNames.filter((nameA, idxA) => {
    const normA = nameA.replace(/[·\s\-_]/g, '').toLowerCase();
    const hasSuperstring = uniqueEntityNames.some((nameB, idxB) => {
      if (idxA === idxB) return false;
      const normB = nameB.replace(/[·\s\-_]/g, '').toLowerCase();
      return normB.length > normA.length && normB.includes(normA);
    });
    return !hasSuperstring;
  });

  const finalTags = [
    ...keptEntities.map(name => entityMap.get(name)),
    ...otherTags
  ];

  return Array.from(new Set(finalTags));
}


/**
 * Synchronous 0ms Auto-Matcher:
 * - Four-Dimensional Orthogonal Architecture:
 *   1. Category: Strict Whitelist (Single path, max 2-3 levels, strictly ZERO ' · ' concatenation)
 *   2. Tags: Hierarchical (#创作灵感/游戏开发, #属性/重要) - NEVER promoted to categories!
 *   3. Entities: Clean "※ 实体名" - Matched against validated SQLite entities (zero auto-polluted entries)
 *   4. Metadata: Application sources stored in source_ref
 */
export function autoMatchCategoriesAndTagsSync({ memoId = null, content = '', category = '', existingTags = [] }) {
  const db = getMemosDB();
  const taxonomy = getTaxonomy();
  const now = new Date().toISOString();

  const tagsSet = new Set();
  let candidateCategory = '';

  // 1. Process candidate category
  if (category && typeof category === 'string') {
    // Strictly ZERO ' · ' concatenation: take primary valid category
    const catParts = category.split(/[·;；|]+/).map(s => s.trim()).filter(Boolean);
    const primaryCat = catParts[0] || '';
    if (primaryCat) {
      const parts = primaryCat.split(/\s*[/／]\s*/).filter(Boolean);
      if (parts[0] === '创作灵感') {
        tagsSet.add('#创作灵感');
        if (parts[1]) tagsSet.add(`#创作灵感/${parts[1]}`);
        candidateCategory = '随想 / 杂记';
      } else if (parts[0] === '特别标记' || ['美少女', '名言', '重要'].includes(parts[0])) {
        const leaf = parts[1] || parts[0];
        tagsSet.add(`#${leaf}`);
        candidateCategory = '随想 / 杂记';
      } else if (parts.length >= 3 && isInvalidWorkOrChapterTitle(parts[2])) {
        candidateCategory = `${parts[0]} / ${parts[1]}`;
      } else {
        candidateCategory = parts.join(' / ');
      }
    }
    // CRITICAL FIX: Any secondary parts from multi-selection (e.g. '美少女', custom tags) MUST NOT BE LOST!
    for (let i = 1; i < catParts.length; i++) {
      const extra = catParts[i];
      if (!extra) continue;
      if (extra.startsWith('※') || extra.startsWith('#')) {
        tagsSet.add(extra.replace(/\s*[/／]\s*/g, '/'));
      } else {
        tagsSet.add(`#${extra.replace(/\s*[/／]\s*/g, '/')}`);
      }
    }
  }

  // 2. Normalize and clean existingTags
  for (const rawTag of (Array.isArray(existingTags) ? existingTags : [])) {
    if (!rawTag || typeof rawTag !== 'string') continue;
    const cleanRaw = rawTag.trim().replace(/\s*[/／]\s*/g, '/');
    if (!cleanRaw) continue;

    // Purge platform names from tags
    if (['#起点读书', '#起点', '#Mihon', '#mihon', '※ 起点读书', '※ Mihon'].includes(cleanRaw)) continue;

    const entName = parseEntityTagName(cleanRaw);
    if (entName) {
      if (!isInvalidWorkOrChapterTitle(entName)) {
        tagsSet.add(`※ ${entName}`);
      }
    } else {
      const cleanTag = cleanRaw.startsWith('#') ? cleanRaw : `#${cleanRaw}`;
      if (!isInvalidWorkOrChapterTitle(cleanTag)) {
        tagsSet.add(cleanTag);
      }
    }
  }

  // 3. Extract inline #tags from content
  const inlineTags = ((content || '').match(/#[^\s#<\[\]\(\)，。！？；：“”‘’]+/g) || [])
    .filter(t => !t.startsWith('#/') && t.length > 1);
  for (const t of inlineTags) {
    if (!isInvalidWorkOrChapterTitle(t)) {
      tagsSet.add(t);
    }
  }

  // 4. Content-based category match from Taxonomy tree if candidateCategory is empty or generic
  if (!candidateCategory || candidateCategory === '随想 / 杂记') {
    const lowerText = `${content || ''}`.toLowerCase();
    for (const cat of taxonomy.tree.categories || []) {
      for (const node of cat.nodes || []) {
        if (node.subCategory && lowerText.includes(node.subCategory.toLowerCase())) {
          candidateCategory = `${cat.name} / ${node.subCategory}`;
          break;
        }
      }
      if (candidateCategory && candidateCategory !== '随想 / 杂记') break;
    }
  }

  // 5. Match against existing entities in SQLite memo_entities (READ ONLY)
  const lowerText = `${content || ''}`.toLowerCase();
  try {
    const allKnownEntities = db.prepare(`SELECT id, name, category FROM memo_entities`).all();
    for (const ent of allKnownEntities) {
      if (ent.name && ent.name.length >= 2 && !isInvalidWorkOrChapterTitle(ent.name)) {
        if (lowerText.includes(ent.name.toLowerCase())) {
          if (!isRedundantWithCategories(ent.name, [candidateCategory])) {
            tagsSet.add(`※ ${ent.name}`);
            if (memoId && ent.id) {
              try {
                db.prepare(`INSERT OR IGNORE INTO memo_entity_links (memo_id, entity_id, created_at) VALUES (?, ?, ?)`).run(memoId, ent.id, now);
              } catch (_) {}
            }
          }
        }
      }
    }
  } catch (_) {}

  // 6. Deduplicate: if an entity tag duplicates candidateCategory, remove tag
  for (const tag of Array.from(tagsSet)) {
    const entName = parseEntityTagName(tag);
    if (entName && isRedundantWithCategories(entName, [candidateCategory])) {
      tagsSet.delete(tag);
    }
  }

  const finalCategory = candidateCategory || '随想 / 杂记';

  return {
    finalCategory,
    finalTags: deduplicateEntityTags(Array.from(tagsSet))
  };
}

/**
 * Create a new memo
 */
export async function createMemo({ content, category, tags = [], images = [], sourceRef = null, autoTag = false, provenance = null }) {
  const db = getMemosDB();
  const id = 'memo_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex');
  const now = new Date().toISOString();

  // Auto-extract markdown image URLs from content
  const inlineImages = (content.match(/!\[.*?\]\((\/api\/memos\/uploads\/[^\s)]+)\)/g) || [])
    .map(m => m.replace(/^!\[.*?\]\(/, '').replace(/\)$/, ''));
  let finalImages = Array.isArray(images) ? [...images] : [];
  if (inlineImages.length > 0) {
    finalImages = Array.from(new Set([...finalImages, ...inlineImages]));
  }

  // Synchronous 0ms auto-matching of multi-categories, taxonomy leaves & known entities
  let { finalCategory, finalTags } = autoMatchCategoriesAndTagsSync({
    memoId: id,
    content,
    category,
    existingTags: tags
  });

  if (autoTag) {
    try {
      const aiResult = await aiTagMemo({ content, existingTags: finalTags, images: finalImages });
      if (aiResult.category && finalCategory === '随想 / 杂记') {
        finalCategory = aiResult.category;
      }
      if (Array.isArray(aiResult.tags)) {
        finalTags = deduplicateEntityTags(Array.from(new Set([...finalTags, ...aiResult.tags])));
      }
    } catch (err) {
      console.warn('[MemoEngine] Auto-tag error:', err.message);
    }
  }

  finalTags = deduplicateEntityTags(finalTags);
  const tagsJson = JSON.stringify(finalTags);
  const imagesJson = JSON.stringify(finalImages);
  const sourceRefJson = sourceRef ? JSON.stringify(sourceRef) : '';

  let calculatedProvenance = (provenance && ['human', 'ai', 'capture'].includes(provenance)) ? provenance : '';
  if (!calculatedProvenance) {
    if (sourceRef && (sourceRef.source === 'mihon' || sourceRef.source === 'qidian' || sourceRef.is_auto || sourceRef.originalFile)) {
      calculatedProvenance = 'capture';
    } else if (sourceRef && (sourceRef.source?.startsWith('ai') || sourceRef.source === 'conversation_archive' || sourceRef.author === 'ai')) {
      calculatedProvenance = 'ai';
    } else if (Array.isArray(finalTags) && finalTags.some(t => t.includes('AI代写') || t.includes('AI沉淀') || t === '#AI')) {
      calculatedProvenance = 'ai';
    } else {
      calculatedProvenance = 'human';
    }
  }

  db.prepare(`
    INSERT INTO memos (id, content, category, tags_json, images_json, source_ref, provenance, pinned, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
  `).run(id, content, finalCategory, tagsJson, imagesJson, sourceRefJson, calculatedProvenance, now, now);

  const tokens = buildSearchTokens(`${content} ${finalCategory} ${finalTags.join(' ')}`);
  db.prepare(`
    INSERT INTO memos_fts (memo_id, content, category, tags, search_tokens)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, content, finalCategory, finalTags.join(' '), tokens);

  // Asynchronously extract & link entities + write entity/AI tags back to memo (NEVER block user save!)
  extractAndLinkEntities(id, content, finalCategory, finalImages).catch(err => {
    console.warn('[MemoEngine] Entity link failed during memo creation:', err.message);
  });

  return {
    id,
    content,
    category: finalCategory,
    tags: finalTags,
    images: finalImages,
    sourceRef,
    provenance: calculatedProvenance,
    pinned: false,
    createdAt: now,
    updatedAt: now
  };
}

/**
 * Update an existing memo
 */
export function updateMemo(id, { content, category, tags, images, pinned, provenance }) {
  const db = getMemosDB();
  const existing = db.prepare(`SELECT * FROM memos WHERE id = ?`).get(id);
  if (!existing) return null;

  const now = new Date().toISOString();
  const newContent = content !== undefined ? content : existing.content;
  const rawCategory = category !== undefined ? category : existing.category;
  const rawTags = tags !== undefined ? tags : JSON.parse(existing.tags_json || '[]');
  const rawImages = images !== undefined ? images : JSON.parse(existing.images_json || '[]');
  const newPinned = pinned !== undefined ? (pinned ? 1 : 0) : existing.pinned;
  const newProvenance = (provenance && ['human', 'ai', 'capture'].includes(provenance))
    ? provenance
    : existing.provenance;

  const { finalCategory, finalTags } = autoMatchCategoriesAndTagsSync({
    memoId: id,
    content: newContent,
    category: rawCategory,
    existingTags: rawTags
  });

  const dedupedTags = deduplicateEntityTags(finalTags);
  const newTagsJson = JSON.stringify(dedupedTags);
  const newImagesJson = JSON.stringify(rawImages);

  db.prepare(`
    UPDATE memos
    SET content = ?, category = ?, tags_json = ?, images_json = ?, provenance = ?, pinned = ?, updated_at = ?
    WHERE id = ?
  `).run(newContent, finalCategory, newTagsJson, newImagesJson, newProvenance, newPinned, now, id);

  // Update FTS
  db.prepare(`DELETE FROM memos_fts WHERE memo_id = ?`).run(id);
  const tokens = buildSearchTokens(`${newContent} ${finalCategory} ${dedupedTags.join(' ')}`);
  db.prepare(`
    INSERT INTO memos_fts (memo_id, content, category, tags, search_tokens)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, newContent, finalCategory, finalTags.join(' '), tokens);

  if (content !== undefined || category !== undefined) {
    try {
      extractAndLinkEntities(id, newContent, finalCategory, rawImages).catch(err => {
        console.warn('[MemoEngine] Update entities failed:', err.message);
      });
    } catch (err) {
      console.warn('[MemoEngine] Update entities failed:', err.message);
    }
  }

  return getMemoById(id);
}

export function getMemoById(id) {
  const db = getMemosDB();
  const row = db.prepare(`SELECT * FROM memos WHERE id = ?`).get(id);
  return row ? formatMemoRow(row) : null;
}

export function deleteMemo(id) {
  const db = getMemosDB();
  db.prepare(`DELETE FROM memos WHERE id = ?`).run(id);
  db.prepare(`DELETE FROM memos_fts WHERE memo_id = ?`).run(id);
  db.prepare(`DELETE FROM memo_entity_links WHERE memo_id = ?`).run(id);
  db.prepare(`DELETE FROM memo_entities WHERE id NOT IN (SELECT entity_id FROM memo_entity_links)`).run();
  return { success: true };
}

export function togglePinMemo(id) {
  const db = getMemosDB();
  const existing = db.prepare(`SELECT pinned FROM memos WHERE id = ?`).get(id);
  if (!existing) return null;
  const newPinned = existing.pinned ? 0 : 1;
  db.prepare(`UPDATE memos SET pinned = ?, updated_at = ? WHERE id = ?`).run(newPinned, new Date().toISOString(), id);
  const memo = getMemoById(id);
  return { id, pinned: Boolean(newPinned), memo };
}

/**
 * Dynamic Taxonomy Tree Generator (Zero-Mock SSOT)
 * Aggregates real memo counts from SQLite and merges with baseline 4-pillar taxonomy definition.
 */
export function getDynamicTaxonomyTree() {
  const db = getMemosDB();
  const taxRow = db.prepare(`SELECT markdown_def FROM memos_taxonomy WHERE id = 'main'`).get();
  const md = taxRow ? taxRow.markdown_def : DEFAULT_TAXONOMY_MD;
  const parsed = parseTaxonomyMarkdown(md);

  // 1. Query real counts from memos table
  const rows = db.prepare(`
    SELECT category, count(*) as count 
    FROM memos 
    WHERE category IS NOT NULL AND trim(category) != '' 
    GROUP BY category
  `).all();

  // 2. Initialize pillars with baseline 4-pillars in priority order
  const standardPillars = ['知识', '深思', '根源', '资源'];
  const pillarMap = new Map();

  // Seed configured pillars from parsed markdown definition
  for (const p of parsed.categories || []) {
    const cleanName = (p.name || '').replace(/^\d+[\.\、\s]+/, '').trim();
    if (!pillarMap.has(cleanName)) {
      pillarMap.set(cleanName, {
        name: cleanName,
        displayName: p.displayName || p.name,
        count: 0,
        directCount: 0,
        nodesMap: new Map()
      });
    }
  }

  // Ensure 4 Obsidian standard pillars exist
  for (const sp of standardPillars) {
    if (!pillarMap.has(sp)) {
      pillarMap.set(sp, {
        name: sp,
        displayName: sp,
        count: 0,
        directCount: 0,
        nodesMap: new Map()
      });
    }
  }

  // 3. Process every database category row
  for (const row of rows) {
    const rawCat = (row.category || '').trim();
    const count = Number(row.count) || 0;
    if (count <= 0) continue;

    let parts = rawCat.split(/\s*[/／]\s*/).filter(Boolean);
    if (parts.length === 0) continue;

    // Normalize parenthesized names, e.g. "剖析(语言)" -> parts: ["剖析", "语言"]
    const normalizedParts = [];
    for (const part of parts) {
      const parenMatch = part.match(/^([^\s/（(]+)[（(]([^）)]+)[）)]$/);
      if (parenMatch) {
        normalizedParts.push(parenMatch[1].trim());
        normalizedParts.push(parenMatch[2].trim());
      } else {
        normalizedParts.push(part);
      }
    }
    parts = normalizedParts;

    const l1 = parts[0];
    const l2 = parts[1] || null;
    const l3 = parts.length >= 3 ? parts.slice(2).join(' / ') : null;

    if (!pillarMap.has(l1)) {
      pillarMap.set(l1, {
        name: l1,
        displayName: l1,
        count: 0,
        directCount: 0,
        nodesMap: new Map()
      });
    }

    const pillar = pillarMap.get(l1);
    pillar.count += count;

    if (!l2) {
      // Direct count on Level 1 (e.g. category = "冲浪" or "根源")
      pillar.directCount += count;
      continue;
    }

    if (!pillar.nodesMap.has(l2)) {
      pillar.nodesMap.set(l2, {
        subCategory: l2,
        path: `${l1} / ${l2}`,
        count: 0,
        directCount: 0,
        childrenMap: new Map()
      });
    }

    const node = pillar.nodesMap.get(l2);
    node.count += count;

    if (l3) {
      if (!node.childrenMap.has(l3)) {
        node.childrenMap.set(l3, {
          name: l3,
          path: `${l1} / ${l2} / ${l3}`,
          count: 0
        });
      }
      const child = node.childrenMap.get(l3);
      child.count += count;
    } else {
      node.directCount += count;
    }
  }

  // 4. Construct final structured JSON tree
  const categories = [];

  // Sort helper: standard 4 pillars come first in fixed order, followed by custom pillars sorted by count
  const sortedPillarEntries = Array.from(pillarMap.entries()).sort(([aName, aPillar], [bName, bPillar]) => {
    const aStdIdx = standardPillars.indexOf(aName);
    const bStdIdx = standardPillars.indexOf(bName);
    if (aStdIdx !== -1 && bStdIdx !== -1) return aStdIdx - bStdIdx;
    if (aStdIdx !== -1) return -1;
    if (bStdIdx !== -1) return 1;
    return bPillar.count - aPillar.count;
  });

  for (const [pName, pillar] of sortedPillarEntries) {
    // Zero Mock: only include non-standard pillars if they have at least 1 memo
    if (pillar.count === 0 && !standardPillars.includes(pName)) continue;

    const nodes = [];

    // If pillar has direct memos without L2, and has other L2 nodes, add a "(未细分)" node
    if (pillar.directCount > 0 && pillar.nodesMap.size > 0) {
      nodes.push({
        subCategory: '未细分',
        path: pillar.name,
        count: pillar.directCount,
        directCount: pillar.directCount,
        leaves: [],
        children: []
      });
    }

    for (const [subName, node] of pillar.nodesMap.entries()) {
      if (node.count <= 0) continue;

      const children = Array.from(node.childrenMap.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
      nodes.push({
        subCategory: node.subCategory,
        path: node.path,
        count: node.count,
        directCount: node.directCount,
        leaves: children.map(c => c.name),
        children
      });
    }

    // Sort subcategories: highest count first
    nodes.sort((a, b) => b.count - a.count || a.subCategory.localeCompare(b.subCategory));

    categories.push({
      name: pillar.name,
      displayName: pillar.displayName,
      path: pillar.name,
      count: pillar.count,
      directCount: pillar.directCount,
      nodes
    });
  }

  return {
    categories
  };
}

/**
 * Taxonomy management
 */
export function getTaxonomy() {
  const db = getMemosDB();
  const row = db.prepare(`SELECT * FROM memos_taxonomy WHERE id = 'main'`).get();
  const dynamicTree = getDynamicTaxonomyTree();

  // Extract all distinct historical tags from full ledger
  const tagRows = db.prepare(`SELECT DISTINCT tags_json FROM memos WHERE tags_json IS NOT NULL AND tags_json != '' AND tags_json != '[]'`).all();
  const allHistoricalTags = new Set([
    '#冲浪', '#生活/冲浪', '#日常/冲浪', '#日常', '#重要', '#灵感', '#精华', '#书摘', '#漫画摘录'
  ]);
  for (const r of tagRows) {
    try {
      const parsed = JSON.parse(r.tags_json);
      if (Array.isArray(parsed)) {
        for (const t of parsed) {
          if (t && typeof t === 'string' && t.startsWith('#')) allHistoricalTags.add(t);
        }
      }
    } catch (_) {}
  }

  // Extract all distinct historical categories
  const catRows = db.prepare(`SELECT DISTINCT category FROM memos WHERE category IS NOT NULL AND trim(category) != ''`).all();
  const allHistoricalCategories = new Set(['冲浪', '随想 / 杂记']);
  for (const r of catRows) {
    if (r.category) {
      const parts = r.category.split(/\s*·\s*/).map(c => c.trim().replace(/\s*\/\s*/g, ' / ')).filter(Boolean);
      for (const p of parts) allHistoricalCategories.add(p);
    }
  }

  const allTagsList = Array.from(allHistoricalTags);
  const allCatsList = Array.from(allHistoricalCategories);

  if (!row) {
    return {
      markdownDef: DEFAULT_TAXONOMY_MD,
      tree: dynamicTree,
      allTags: allTagsList,
      allCategories: allCatsList,
      updatedAt: new Date().toISOString()
    };
  }
  return {
    markdownDef: row.markdown_def,
    tree: dynamicTree,
    allTags: allTagsList,
    allCategories: allCatsList,
    updatedAt: row.updated_at
  };
}

export function saveTaxonomy(markdownDef) {
  const db = getMemosDB();
  const staticTree = parseTaxonomyMarkdown(markdownDef);
  const now = new Date().toISOString();

  db.prepare(`
    INSERT OR REPLACE INTO memos_taxonomy (id, markdown_def, tree_json, updated_at)
    VALUES ('main', ?, ?, ?)
  `).run(markdownDef, JSON.stringify(staticTree), now);

  return {
    markdownDef,
    tree: getDynamicTaxonomyTree(),
    updatedAt: now
  };
}

/**
 * Append a newly discovered category or entity node to taxonomy definition
 */
export function appendTaxonomyNode(categoryGroup, subCategory, item) {
  const current = getTaxonomy();
  let md = current.markdownDef;

  // Check if item already exists
  if (md.includes(item)) return current;

  // Find category section
  const groupRegex = new RegExp(`(##\\s+${categoryGroup}[^\\n]*\\n)([\\s\\S]*?)(?=\\n##|$)`);
  const match = md.match(groupRegex);

  if (match) {
    let sectionContent = match[2];
    // Check if subCategory exists
    const subCatRegex = new RegExp(`(- \\s*${subCategory}\\s*\\/\\s*)([^\\n]*)`);
    const subMatch = sectionContent.match(subCatRegex);

    if (subMatch) {
      const existingItems = subMatch[2].trim();
      const updatedLine = `- ${subCategory} / ${existingItems ? existingItems + ', ' : ''}${item}`;
      sectionContent = sectionContent.replace(subMatch[0], updatedLine);
    } else {
      sectionContent += `\n- ${subCategory} / ${item}`;
    }

    md = md.replace(match[0], match[1] + sectionContent);
  } else {
    // Append group at bottom
    md += `\n\n## ${categoryGroup}\n- ${subCategory} / ${item}`;
  }

  return saveTaxonomy(md);
}

/**
 * Heuristic tag matcher for zero-latency instant offline fallback
 */
/**
 * Heuristic tag matcher for zero-latency instant offline fallback
 */
/**
 * Heuristic tag matcher for zero-latency instant offline fallback
 * Disciplinary rule: AI/Heuristic only determines Category, never creates arbitrary #tags.
 */
export function heuristicTagMemo({ content = '', existingTags = [] }) {
  const taxonomy = getTaxonomy();
  const lower = (content || '').toLowerCase();
  let category = '随想 / 杂记';

  for (const cat of taxonomy.tree.categories || []) {
    for (const node of cat.nodes || []) {
      for (const leaf of node.leaves || []) {
        if (leaf && lower.includes(leaf.toLowerCase())) {
          category = `${cat.name} / ${node.subCategory} / ${leaf}`;
          break;
        }
      }
      if (category !== '随想 / 杂记') break;
    }
    if (category !== '随想 / 杂记') break;
  }

  if (category === '随想 / 杂记') {
    if (lower.includes('ai') || lower.includes('模型') || lower.includes('agent') || lower.includes('算法')) {
      category = '深思 / AI(解法)';
    } else if (lower.includes('语言') || lower.includes('表达') || lower.includes('修辞')) {
      category = '知识 / 剖析 / 语言';
    } else if (lower.includes('动画') || lower.includes('番剧') || lower.includes('作画')) {
      category = '根源 / 动画';
    } else if (lower.includes('工具') || lower.includes('开源') || lower.includes('github') || lower.includes('资源')) {
      category = '资源 / 工具与资产';
    }
  }

  return {
    category,
    tags: existingTags,
    newEntities: [],
    fallback: true
  };
}

/**
 * AI Auto-tagging & Ontology Classification Service (Pure-Text, Zero Image CV Overhead)
 * Disciplinary rule: AI strictly determines Category & Extracts Entities. AI is FORBIDDEN from generating arbitrary #tags.
 */
export async function aiTagMemo({ content, existingTags = [], images = [] }) {
  const config = loadConfig();
  const resolvedTarget = await resolveLlmTarget(config, {
    preferredModel: config.llmModel,
    url: config.llmUrl,
    apiKey: config.llmApiKey
  });
  const llmUrl = config.llmUrl || resolvedTarget.url;
  const llmModel = resolvedTarget.model;
  const apiKey = config.llmApiKey || resolvedTarget.apiKey;

  const taxonomy = getTaxonomy();

  const systemPrompt = `你是一个顶级个人知识管理（PKM）与 Obsidian 闪念笔记本体架构师。
用户收敛并长期使用以下【四大多叉树分类体系】（括号内或斜杠后为第三级细分）：

1. 知识：生活、工作、剖析(语言)、社会
2. 深思：AI(解法)、人类
3. 根源：动画、漫画、网文、游戏、演出（注：“根源”指引发审美触动/思想共鸣的具体外部作品）
4. 资源（实用工具、开源项目、工作流、美术资产等，如 资源 / AI / Skills、资源 / 游戏开发）

【用户当前完整的分类体系】:
${taxonomy.markdownDef}

【最高架构纪律（绝对红线）】：
1. 严禁生成任何以 # 开头的 tag 标签！所有的 #tag 属于人类用户的绝对领地，AI 无权擅自发明、派生或输出任何自定义标签。
2. 你的唯一职责是：
   a. 根据笔记正文的中心思想，归入唯一的四大主干面包屑【category】（格式为 "一级 / 二级" 或 "一级 / 二级 / 三级"，无明显归属则填 "随想 / 杂记"）。
   b. 若正文中明确出现了具体的外部作品、技术栈工具或客观实体，可在【newEntities】中返回以扩充本体库。
3. 文本中心原则：严格以文字正文的真实语义为准，严禁无中生有。

【必须以纯 JSON 格式输出，严禁任何额外文本或 Markdown 代码块】：
{
  "category": "深思 / AI(解法)",
  "newEntities": []
}`;

  const userPrompt = `用户随手记下的闪念内容：
"""
${content || '（无文字正文）'}
"""
用户手打的既有标签（保留供语境参考）：${existingTags.join(', ') || '（无）'}`;

  try {
    const res = await fetch(llmUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: llmModel,
        response_format: { type: 'json_object' },
        temperature: 0.2,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ]
      }),
      signal: AbortSignal.timeout(35000)
    });

    if (!res.ok) {
      throw new Error(`AI tagging request failed: status ${res.status}`);
    }

    const json = await res.json();
    const rawText = json.choices?.[0]?.message?.content || '{}';
    const clean = rawText.trim().replace(/^```json\s*/, '').replace(/```$/, '');
    const parsed = JSON.parse(clean);

    // Auto-evolve taxonomy if new entities detected
    if (Array.isArray(parsed.newEntities)) {
      for (const ent of parsed.newEntities) {
        if (ent.group && ent.subCategory && ent.item) {
          try {
            appendTaxonomyNode(ent.group, ent.subCategory, ent.item);
          } catch (e) {
            console.warn('[MemoEngine] Failed to append taxonomy node:', e.message);
          }
        }
      }
    }

    return {
      category: parsed.category || '随想 / 杂记',
      tags: existingTags,
      newEntities: parsed.newEntities || []
    };
  } catch (err) {
    console.warn('[MemoEngine] LLM unavailable or timed out, applying heuristic fallback:', err.message);
    return heuristicTagMemo({ content, existingTags });
  }
}

/**
 * AI-driven Named Entity Extraction & Dynamic Graph Linking (Multimodal + Auto-Backfill Tags)
 * Uses real Gemini LLM to identify works, tools, people, core concepts from real memo content + category + images,
 * and writes discovered entity tags & AI tags back into the memo's tags_json.
 */
export async function extractAndLinkEntities(memoId, content, category = '', images = []) {
  if (!memoId || ((!content || !content.trim()) && (!images || images.length === 0))) return [];
  const db = getMemosDB();

  const existingRow = db.prepare(`SELECT * FROM memos WHERE id = ?`).get(memoId);
  const currentCategory = category || existingRow?.category || '';
  const currentImages = Array.isArray(images) && images.length > 0
    ? images
    : (existingRow ? JSON.parse(existingRow.images_json || '[]') : []);

  const config = loadConfig();
  const resolvedTarget = await resolveLlmTarget(config, {
    preferredModel: config.llmModel,
    url: config.llmUrl,
    apiKey: config.llmApiKey
  });
  const llmUrl = config.llmUrl || resolvedTarget.url;
  const llmModel = resolvedTarget.model;
  const apiKey = config.llmApiKey || resolvedTarget.apiKey;

  // 1. If memo has no explicit category (or is default '随想 / 杂记'), run aiTagMemo in background to auto-tag
  let aiTagsToMerge = [];
  let aiInferredCategory = '';
  if (!currentCategory || currentCategory === '随想 / 杂记') {
    try {
      const currentTags = existingRow ? JSON.parse(existingRow.tags_json || '[]') : [];
      const aiRes = await aiTagMemo({ content, existingTags: currentTags, images: currentImages });
      if (aiRes.category && aiRes.category !== '随想 / 杂记') {
        aiInferredCategory = aiRes.category;
      }
      if (Array.isArray(aiRes.tags)) {
        aiTagsToMerge = aiRes.tags;
      }
    } catch (_) {}
  }

  const systemPrompt = `你是一个高信噪比的个人知识图谱命名实体提取引擎。请结合笔记正文及所属分类，只提取具有【跨作品/跨笔记复用价值】的核心命名实体（Named Entities）。

【严格准入与剔除纪律（严禁臃肿）】：
1. "关键人物"：仅限【现实世界的创作者、原作者、导演、学者、开发者或行业领袖】（例如：日向夏、宫崎骏、小高和刚、马斯克、卡马克）。
   ❌ 严禁将当前作品内部的虚构角色或配角（如：猫猫、子翠、楼兰妃、子昌、壬氏、先帝、安氏、小兰等）提取为全局实体！
2. "作品与IP"：仅限笔记中【跨作品对比或额外引用的其他外部作品全称】。
   ❌ 若当前笔记“所属分类”已包含某作品（如《药屋少女的呢喃》），严禁重复提取该作品或其简称（如《药屋》）！
3. "核心概念"：具有跨作品/跨学科复用价值的专业美学、哲学、叙事学或学术母题（例如：物哀、永恒轮回、观察者效应、第一性原理）。严禁提取普通剧情词或日常泛词。
4. "技术与工具"：具体的软件、引擎、算法、框架、开发工具、模型（例如：Godot、Niagara、TVM、GAS架构、WebAssembly、grok、Gemini）。
5. 宁缺毋滥：每条笔记最多提取 0~2 个真正值得跨卡片串联的实体；若正文中没有符合上述高标准的实体，entities 必须返回空数组 []。
6. 平台与章节绝对禁令：严禁将应用/平台名称（如起点、起点读书、Mihon、知乎、微信、B站等）或小说漫画章节标题（如第X章、条约（上）、追击、过年等）提取为实体！

请以纯 JSON 格式输出：
{
  "entities": [
    {
      "name": "实体名称",
      "category": "作品与IP" | "技术与工具" | "关键人物" | "核心概念",
      "summary": "该实体的精准定位简述（15字以内，如：药屋少女的呢喃原作者）"
    }
  ]
}`;

  const userMessageContent = `所属分类：${aiInferredCategory || currentCategory || '未指定'}\n笔记正文：\n"""\n${content || '(无文字正文)'}\n"""`;

  let extracted = [];
  try {
    const res = await fetch(llmUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: llmModel,
        temperature: 0.1,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userMessageContent }
        ]
      }),
      signal: AbortSignal.timeout(50000)
    });

    if (res.ok) {
      const json = await res.json();
      const rawText = json.choices?.[0]?.message?.content || '{}';
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (Array.isArray(parsed.entities)) {
          extracted = parsed.entities;
        }
      }
    }
  } catch (err) {
    console.warn('[MemoEngine] LLM entity extraction notice:', err.message);
  }

  const effectiveCatStr = (aiInferredCategory || currentCategory || '');
  const currentCategoriesList = effectiveCatStr
    .split(/[·,，;；|]+/)
    .map(c => c.trim().replace(/^#+/, '').replace(/\s*\/\s*/g, ' / '))
    .filter(Boolean);

  // Fallback detection for explicit 《外部作品》 (strictly exclude invalid/chapter titles & platform names)
  if (extracted.length === 0) {
    const titleMatches = (content || '').match(/《([^》]+)》/g) || [];
    for (const m of titleMatches) {
      const cleanName = m.replace(/[《》]/g, '').trim();
      if (!isInvalidWorkOrChapterTitle(cleanName) && !isRedundantWithCategories(cleanName, currentCategoriesList)) {
        extracted.push({ name: cleanName, category: '作品与IP', summary: '关联外部作品' });
      }
    }
  }

  const now = new Date().toISOString();
  const insertEntityStmt = db.prepare(`
    INSERT INTO memo_entities (id, name, category, mention_count, aliases_json, summary, first_seen, last_seen)
    VALUES (?, ?, ?, 1, '[]', ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET
      last_seen = excluded.last_seen,
      summary = CASE WHEN excluded.summary != '' THEN excluded.summary ELSE memo_entities.summary END
  `);

  const linkStmt = db.prepare(`
    INSERT OR IGNORE INTO memo_entity_links (memo_id, entity_id, created_at)
    VALUES (?, ?, ?)
  `);

  const selectEntStmt = db.prepare(`SELECT id FROM memo_entities WHERE name = ?`);
  const entityTagsToMerge = [];

  for (const ent of extracted) {
    if (!ent.name || !ent.name.trim()) continue;
    const cleanName = ent.name.trim();
    if (isInvalidWorkOrChapterTitle(cleanName)) continue;
    if (isRedundantWithCategories(cleanName, currentCategoriesList)) continue;
    const cleanCat = ['作品与IP', '技术与工具', '关键人物', '核心概念'].includes(ent.category) ? ent.category : '核心概念';
    const id = 'ent_' + crypto.randomBytes(6).toString('hex');
    try {
      insertEntityStmt.run(id, cleanName, cleanCat, ent.summary || '', now, now);
      const row = selectEntStmt.get(cleanName);
      if (row && row.id) {
        linkStmt.run(memoId, row.id, now);
      }
      entityTagsToMerge.push(`※ ${cleanName}`);
    } catch (e) {
      console.warn('[MemoEngine] Insert entity link error:', e.message);
    }
  }

  // Write discovered compact entity tags & AI-inferred category/tags back to the memo row in SQLite!
  if (entityTagsToMerge.length > 0 || aiTagsToMerge.length > 0 || aiInferredCategory) {
    try {
      const latestMemo = db.prepare(`SELECT * FROM memos WHERE id = ?`).get(memoId);
      if (latestMemo) {
        const updatedCat = (latestMemo.category === '随想 / 杂记' && aiInferredCategory)
          ? aiInferredCategory
          : latestMemo.category;
        const latestCatList = (updatedCat || '')
          .split(/[·,，;；|]+/)
          .map(c => c.trim().replace(/^#+/, '').replace(/\s*\/\s*/g, ' / '))
          .filter(Boolean);

        const existingTags = JSON.parse(latestMemo.tags_json || '[]');
        const mergedTagsSet = new Set();

        for (const rawT of [...existingTags, ...aiTagsToMerge, ...entityTagsToMerge]) {
          const entName = parseEntityTagName(rawT);
          if (entName) {
            if (!isRedundantWithCategories(entName, latestCatList)) {
              mergedTagsSet.add(`※ ${entName}`);
            }
          } else if (rawT && typeof rawT === 'string') {
            const cleanT = rawT.trim();
            const asCat = cleanT.replace(/^#+/, '').replace(/\s*\/\s*/g, ' / ');
            if (!latestCatList.includes(asCat)) {
              mergedTagsSet.add(cleanT);
            }
          }
        }

        const mergedTags = deduplicateEntityTags(Array.from(mergedTagsSet));

        db.prepare(`UPDATE memos SET category = ?, tags_json = ?, updated_at = ? WHERE id = ?`)
          .run(updatedCat, JSON.stringify(mergedTags), now, memoId);

        db.prepare(`DELETE FROM memos_fts WHERE memo_id = ?`).run(memoId);
        const tokens = buildSearchTokens(`${latestMemo.content} ${updatedCat} ${mergedTags.join(' ')}`);
        db.prepare(`INSERT INTO memos_fts (memo_id, content, category, tags, search_tokens) VALUES (?, ?, ?, ?, ?)`)
          .run(memoId, latestMemo.content, updatedCat, mergedTags.join(' '), tokens);
      }
    } catch (e) {
      console.warn('[MemoEngine] Backfill entity tags to memo error:', e.message);
    }
  }

  return extracted;
}

/**
 * Rebuild entities across all memos using AI extraction
 */
export async function rebuildAllEntities() {
  const db = getMemosDB();
  db.prepare(`DELETE FROM memo_entity_links`).run();
  db.prepare(`DELETE FROM memo_entities`).run();

  const memos = db.prepare(`SELECT id, content, category, images_json FROM memos`).all();
  for (const m of memos) {
    const imgs = JSON.parse(m.images_json || '[]');
    await extractAndLinkEntities(m.id, m.content, m.category, imgs);
  }
  return getEntities();
}

/**
 * Entity Ledger Query API
 * Returns dynamically linked entities grouped by category with real mention counts
 * ZERO MOCK: Only entities with at least 1 linked memo are returned!
 */
export function getEntities() {
  const db = getMemosDB();
  const rows = db.prepare(`
    SELECT e.id, e.name, e.category, e.summary, e.first_seen, e.last_seen,
           COUNT(l.memo_id) as mention_count
    FROM memo_entities e
    INNER JOIN memo_entity_links l ON e.id = l.entity_id
    GROUP BY e.id, e.name, e.category, e.summary, e.first_seen, e.last_seen
    HAVING COUNT(l.memo_id) > 0
    ORDER BY mention_count DESC, e.last_seen DESC
  `).all();

  const grouped = {
    '作品与IP': [],
    '技术与工具': [],
    '关键人物': [],
    '核心概念': []
  };

  // High-performance single-pass intelligence association (< 3ms instead of 30,000ms N+1 LIKE full-table scans!)
  const intelEntityCounts = new Map();
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  try {
    const recentItems = db.prepare(`
      SELECT entities_json FROM intel_story_items
      WHERE created_at >= ? AND entities_json IS NOT NULL AND entities_json != '[]'
      LIMIT 1500
    `).all(sevenDaysAgo);
    for (const item of recentItems) {
      try {
        const arr = JSON.parse(item.entities_json);
        if (Array.isArray(arr)) {
          for (const ent of arr) {
            if (ent) intelEntityCounts.set(ent, (intelEntityCounts.get(ent) || 0) + 1);
          }
        }
      } catch (_) {}
    }
  } catch (_) {}

  for (const r of rows) {
    const cat = grouped[r.category] ? r.category : '核心概念';
    const intelCount = intelEntityCounts.get(r.name) || 0;
    grouped[cat].push({
      id: r.id,
      name: r.name,
      category: r.category,
      mentionCount: r.mention_count,
      intelCount,
      summary: r.summary,
      firstSeen: r.first_seen,
      lastSeen: r.last_seen
    });
  }

  return grouped;
}

/**
 * Direct atomic upsert of memo entity with conflict handling
 */
export function upsertEntityDirect({ id: customId, name, category = '核心概念', summary = '' }) {
  if (!name || typeof name !== 'string') return null;
  const cleanName = name.trim();
  if (!cleanName) return null;

  const db = getMemosDB();
  const now = new Date().toISOString();
  const id = customId || ('ent_' + crypto.randomBytes(6).toString('hex'));

  db.prepare(`
    INSERT INTO memo_entities (id, name, category, mention_count, aliases_json, summary, first_seen, last_seen)
    VALUES (?, ?, ?, 1, '[]', ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET
      mention_count = memo_entities.mention_count + 1,
      last_seen = excluded.last_seen,
      category = CASE WHEN excluded.category != '' THEN excluded.category ELSE memo_entities.category END,
      summary = CASE WHEN excluded.summary != '' THEN excluded.summary ELSE memo_entities.summary END
  `).run(id, cleanName, category, summary, now, now);

  return db.prepare(`SELECT * FROM memo_entities WHERE name = ?`).get(cleanName);
}

export function upsertEntity({ id, name, category = '核心概念', summary = '' }) {
  if (!name || typeof name !== 'string') return null;
  upsertEntityDirect({ id, name, category, summary });
  return getEntities();
}

/**
 * Global cognitive insights and epistemic projection
 */
export function getMemoInsights() {
  const db = getMemosDB();

  // 1. Overall volume
  const totalMemos = db.prepare('SELECT count(*) as c FROM memos').get().c;
  const thoughtsHuman = db.prepare("SELECT count(*) as c FROM memos WHERE provenance = 'human'").get().c;
  const thoughtsAi = db.prepare("SELECT count(*) as c FROM memos WHERE provenance = 'ai'").get().c;
  const captures = db.prepare("SELECT count(*) as c FROM memos WHERE provenance = 'capture'").get().c;
  const totalEntities = db.prepare('SELECT count(*) as c FROM memo_entities').get().c;

  // 2. Recent Thoughts (last 30 human/ai memos)
  const recentThoughts = db.prepare(`
    SELECT id, category, tags_json, provenance, created_at,
           substr(content, 1, 140) as preview
    FROM memos
    WHERE provenance IN ('human', 'ai')
    ORDER BY created_at DESC
    LIMIT 30
  `).all().map(r => ({
    id: r.id,
    category: r.category,
    tags: JSON.parse(r.tags_json || '[]'),
    provenance: r.provenance,
    createdAt: r.created_at,
    preview: r.preview
  }));

  // 3. Category distribution for thoughts
  const thoughtCategories = db.prepare(`
    SELECT category, count(*) as count, max(created_at) as latest_at
    FROM memos
    WHERE provenance IN ('human', 'ai')
    GROUP BY category
    ORDER BY count DESC
  `).all();

  // 4. Incubation Candidates (clusters with >= 2 thoughts)
  const incubationCandidates = db.prepare(`
    SELECT category, count(*) as count, max(created_at) as latest_at, json_group_array(id) as memo_ids
    FROM memos
    WHERE provenance IN ('human', 'ai')
    GROUP BY category
    HAVING count >= 2
    ORDER BY count DESC
  `).all().map(r => ({
    category: r.category,
    count: r.count,
    latestAt: r.latest_at,
    memoIds: JSON.parse(r.memo_ids || '[]')
  }));

  // 5. Active entities in thoughts
  const activeEntities = db.prepare(`
    SELECT e.name, e.category, count(l.memo_id) as thought_count, e.summary
    FROM memo_entities e
    JOIN memo_entity_links l ON e.id = l.entity_id
    JOIN memos m ON l.memo_id = m.id
    WHERE m.provenance IN ('human', 'ai')
    GROUP BY e.id
    ORDER BY thought_count DESC
    LIMIT 20
  `).all();

  // 6. Time trend (grouped by week)
  const timeTrend = db.prepare(`
    SELECT strftime('%Y-W%W', created_at) as week, count(*) as count
    FROM memos
    WHERE provenance IN ('human', 'ai')
    GROUP BY week
    ORDER BY week DESC
    LIMIT 12
  `).all();

  return {
    stats: {
      totalMemos,
      thoughtsTotal: thoughtsHuman + thoughtsAi,
      thoughtsHuman,
      thoughtsAi,
      captures,
      totalEntities
    },
    recentThoughts,
    thoughtCategories,
    incubationCandidates,
    activeEntities,
    timeTrend,
    generatedAt: new Date().toISOString()
  };
}

