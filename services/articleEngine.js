import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { getMemosDB as defaultGetDB } from "./memoEngine.js";
import { parseDocument, stringify } from "yaml";
import { createArticleBlogSync } from "./articleBlogSync.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function getBlogPostsDir() {
  const astroDir = path.resolve(
    __dirname,
    "..",
    "..",
    "Maybe",
    "helpfulcraft.github.io",
    "src",
    "content",
    "blog",
  );
  const legacyDir = path.resolve(
    __dirname,
    "..",
    "..",
    "Maybe",
    "helpfulcraft.github.io",
    "_posts",
  );
  if (fs.existsSync(astroDir)) return astroDir;
  if (fs.existsSync(legacyDir)) return legacyDir;
  return astroDir;
}

export const DEFAULT_BLOG_POSTS_DIR = getBlogPostsDir();
export const SLUG_REGEX = /^[a-zA-Z0-9_\u4e00-\u9fa5-]+$/;

export const PILLARS = {
  engineering: {
    id: "engineering",
    name: "技术与系统",
    icon: "🛠️",
    description: "工程 · AI · 工具 · 硬件",
  },
  narrative: {
    id: "narrative",
    name: "作品与文化",
    icon: "🎭",
    description: "游戏 · 音乐 · 文学 · 审美",
  },
  world: {
    id: "world",
    name: "世界与生活",
    icon: "🌍",
    description: "历史 · 科学 · 社会 · 金融 · 日常",
  },
};

export const VALID_PILLARS = Object.keys(PILLARS);

export function createArticleEngine({ getDB = defaultGetDB } = {}) {
  const getMemosDB = getDB;
  let initialized = false;

  /**
   * Initialize Article & Cite schema in the shared SQLite database
   */
  function initArticleSchema() {
    if (initialized) return;
    const db = getMemosDB();

    // Enable foreign keys
    try {
      db.exec(`PRAGMA foreign_keys = ON;`);
      db.exec(`PRAGMA busy_timeout = 5000;`);
    } catch (err) {
      console.warn("[ArticleEngine] PRAGMA foreign_keys warning:", err.message);
    }

    const validPillarsSql = VALID_PILLARS.map((p) => `'${p}'`).join(", ");

    db.exec(`
    CREATE TABLE IF NOT EXISTS articles (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      category_pillar TEXT NOT NULL CHECK (category_pillar IN (${validPillarsSql})),
      tags_json TEXT NOT NULL DEFAULT '[]',
      summary TEXT NOT NULL DEFAULT '',
      content_md TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      published_at TEXT,
      git_synced_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_articles_pillar ON articles(category_pillar);
    CREATE INDEX IF NOT EXISTS idx_articles_status ON articles(status);
    CREATE INDEX IF NOT EXISTS idx_articles_updated ON articles(updated_at);

    CREATE TABLE IF NOT EXISTS article_memo_cites (
      article_id TEXT NOT NULL,
      memo_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (article_id, memo_id),
      FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE,
      FOREIGN KEY (memo_id) REFERENCES memos(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_cites_article ON article_memo_cites(article_id);
    CREATE INDEX IF NOT EXISTS idx_cites_memo ON article_memo_cites(memo_id);
  `);

    if (
      !db
        .prepare("PRAGMA table_info(articles)")
        .all()
        .some((c) => c.name === "frontmatter_json")
    ) {
      db.exec(
        "ALTER TABLE articles ADD COLUMN frontmatter_json TEXT NOT NULL DEFAULT '{}'",
      );
    }

    // Safely migrate legacy CHECK constraint (4-pillar or 5-pillar) to 3 canonical entries while preserving foreign keys
    const tableRow = db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='articles'",
      )
      .get();
    if (
      tableRow &&
      tableRow.sql &&
      tableRow.sql.includes("CHECK") &&
      (!tableRow.sql.includes("'world'") || tableRow.sql.includes("'games'"))
    ) {
      db.exec("PRAGMA foreign_keys = OFF;");
      try {
        db.exec(`
          BEGIN IMMEDIATE;
          CREATE TABLE articles_migrated (
            id TEXT PRIMARY KEY,
            slug TEXT UNIQUE NOT NULL,
            title TEXT NOT NULL,
            category_pillar TEXT NOT NULL CHECK (category_pillar IN (${validPillarsSql})),
            tags_json TEXT NOT NULL DEFAULT '[]',
            summary TEXT NOT NULL DEFAULT '',
            content_md TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            published_at TEXT,
            git_synced_at TEXT,
            frontmatter_json TEXT NOT NULL DEFAULT '{}'
          );
          INSERT INTO articles_migrated (
            id, slug, title, category_pillar, tags_json, summary, content_md, status, created_at, updated_at, published_at, git_synced_at, frontmatter_json
          )
          SELECT
            id,
            slug,
            title,
            CASE category_pillar
              WHEN 'games' THEN 'narrative'
              WHEN 'ai_universe' THEN 'world'
              WHEN 'tools' THEN 'engineering'
              ELSE category_pillar
            END,
            tags_json,
            summary,
            content_md,
            status,
            created_at,
            updated_at,
            published_at,
            git_synced_at,
            COALESCE(frontmatter_json, '{}')
          FROM articles;
          DROP TABLE articles;
          ALTER TABLE articles_migrated RENAME TO articles;
          CREATE INDEX IF NOT EXISTS idx_articles_pillar ON articles(category_pillar);
          CREATE INDEX IF NOT EXISTS idx_articles_status ON articles(status);
          CREATE INDEX IF NOT EXISTS idx_articles_updated ON articles(updated_at);
          COMMIT;
        `);
      } catch (err) {
        try {
          db.exec("ROLLBACK;");
        } catch (_) {}
        throw err;
      } finally {
        try {
          db.exec("PRAGMA foreign_keys = ON;");
        } catch (_) {}
      }
    }
    initialized = true;
  }

  /**
   * Infer category pillar from tags, title, and body
   */
  function inferPillar({ title = "", tags = [], content = "" } = {}) {
    const combined = `${title} ${tags.join(" ")}`.toLowerCase();
    const fullText = `${combined} ${content.slice(0, 800)}`.toLowerCase();

    // Cultural works & narrative (games, music, literature, aesthetics)
    const narrativeRegex =
      /永恒轮回|饥荒|明日方舟|1999|重返未来|叙事|文学|小说|剧情|故事|审美|声学|韵律|童话|阿戈尔|酸橙公路|暴雨|配装|吸血|暴击|防穿|实况|雾雨谜宫/i;
    // World & life (history, science, finance, society, consumer rights, everyday notes)
    const worldRegex =
      /历史|东晋|婉儿|金融|亏损|地缘|物理|快子|连体|双胞胎|代际|极权|仲裁|维权|黑产|招聘|深时间|无主图书馆|黑水|符水|时间感|提问的复利/i;
    // Technology & systems (engineering, AI systems, tools, hardware, dev)
    const engRegex =
      /python|windows|git|底层|架构|编码|模组|dst|协议|网络|系统|node|vue|docker|linux|性能|顿挫|句柄|内存|bug|重构|api|obsidian|quartz|discord|n8n|图床|眼镜|桌宠|莉莉丝|token|ai/i;

    let score = {
      narrative: 0,
      world: 0,
      engineering: 0,
    };

    // Higher weights for title & tags
    if (narrativeRegex.test(combined)) score.narrative += 5;
    if (worldRegex.test(combined)) score.world += 5;
    if (engRegex.test(combined)) score.engineering += 5;

    // Secondary weights for content
    if (narrativeRegex.test(fullText)) score.narrative += 2;
    if (worldRegex.test(fullText)) score.world += 2;
    if (engRegex.test(fullText)) score.engineering += 2;

    const sorted = Object.entries(score).sort((a, b) => b[1] - a[1]);
    if (sorted[0][1] > 0) {
      return sorted[0][0];
    }

    // Fallback defaults to engineering
    return "engineering";
  }

  /**
   * Parse Jekyll-style Markdown frontmatter
   */
  function parseFrontMatter(raw = "") {
    const match = raw.match(
      /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/,
    );
    if (!match) {
      if (/^---\s*(?:\r?\n|$)/.test(raw))
        throw new Error("Invalid frontmatter: unterminated header");
      return { fields: {}, body: raw };
    }
    const doc = parseDocument(match[1], { uniqueKeys: true });
    if (doc.errors.length)
      throw new Error("Invalid frontmatter: " + doc.errors[0].message);
    const fields = doc.toJS({ maxAliasCount: 50 });
    if (!fields || typeof fields !== "object" || Array.isArray(fields))
      throw new Error("Invalid frontmatter mapping");
    return { fields, body: raw.slice(match[0].length) };
  }

  function metadata(updates = {}, current = {}) {
    if (
      updates.frontmatter !== undefined &&
      (!updates.frontmatter ||
        typeof updates.frontmatter !== "object" ||
        Array.isArray(updates.frontmatter))
    )
      throw new Error("Invalid frontmatter object");
    const value = { ...current, ...(updates.frontmatter || {}) };
    for (const key of [
      "format",
      "entities",
      "topics",
      "series",
      "author",
      "aiCompanion",
      "comments",
    ]) {
      if (updates[key] !== undefined) value[key] = updates[key];
    }
    if (value.layout === "post")
      throw new Error("Invalid layout: post is unsupported by Astro");
    if (value.format !== undefined && !["note", "essay", "observation"].includes(value.format))
      throw new Error("Invalid format");
    if (value.series !== undefined) {
      if (
        !value.series ||
        typeof value.series !== "object" ||
        Array.isArray(value.series) ||
        typeof value.series.name !== "string" ||
        !value.series.name.trim()
      )
        throw new Error("Invalid series");
      if (
        value.series.order !== undefined &&
        (typeof value.series.order !== "number" || !Number.isFinite(value.series.order))
      )
        throw new Error("Invalid series order");
      if (value.series.label !== undefined && typeof value.series.label !== "string")
        throw new Error("Invalid series label");
    }
    for (const key of ["entities", "topics"])
      if (
        value[key] !== undefined &&
        (!Array.isArray(value[key]) ||
          value[key].some((x) => typeof x !== "string"))
      )
        throw new Error("Invalid " + key);
    for (const key of ["author", "aiCompanion"])
      if (value[key] !== undefined && typeof value[key] !== "string")
        throw new Error("Invalid " + key);
    if (value.comments !== undefined && typeof value.comments !== "boolean")
      throw new Error("Invalid comments");
    return value;
  }

  function validateCore(updates) {
    for (const key of ["title", "slug", "content_md", "summary"]) {
      if (updates[key] !== undefined && typeof updates[key] !== "string")
        throw new Error("Invalid " + key);
    }
    if (updates.title !== undefined && !updates.title.trim())
      throw new Error("Title is required");
    if (
      updates.tags !== undefined &&
      (!Array.isArray(updates.tags) ||
        updates.tags.some((x) => typeof x !== "string"))
    )
      throw new Error("Invalid tags");
    if (
      updates.status !== undefined &&
      !["draft", "published", "archived"].includes(updates.status)
    )
      throw new Error("Invalid status");
  }

  function metadataAliases(value) {
    return Object.fromEntries(
      ["format", "entities", "topics", "author", "aiCompanion", "comments"]
        .filter((k) => value[k] !== undefined)
        .map((k) => [k, value[k]]),
    );
  }

  function generateFrontMatterMarkdown({ content = "", ...fields } = {}) {
    delete fields.summary;
    const value = {
      format: "essay",
      entities: [],
      topics: [],
      author: "渥奇",
      comments: true,
      ...fields,
    };
    metadata({ frontmatter: value });
    return "---\n" + stringify(value) + "---\n\n" + content;
  }

  /**
   * Extract clean text summary from markdown
   */
  function extractSummary(contentMd = "", maxLength = 200) {
    if (!contentMd) return "";

    // 1. Check for Jekyll <!-- more -->
    const moreParts = contentMd.split(/<!--\s*more\s*-->/i);
    let rawExcerpt =
      moreParts.length > 1 ? moreParts[0] : contentMd.slice(0, maxLength * 2);

    // Clean images, links, markdown headers, and symbols
    const clean = rawExcerpt
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/^#+\s+/gm, "")
      .replace(/```[\s\S]*?```/g, "")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/>\s?/g, "")
      .replace(/\r?\n+/g, " ")
      .trim();

    return clean.slice(0, maxLength);
  }

  /**
   * Query articles with filtering and citing counts
   */
  function getArticles({
    pillar = "all",
    status = "all",
    search = "",
    limit = 50,
    offset = 0,
  } = {}) {
    initArticleSchema();
    const db = getMemosDB();

    let sql = `
    SELECT 
      a.id,
      a.slug,
      a.title,
      a.category_pillar,
      a.tags_json,
      a.summary,
      LENGTH(a.content_md) as char_length,
      a.status,
      a.created_at,
      a.updated_at,
      a.published_at,
      a.git_synced_at,
      a.frontmatter_json,
      COUNT(c.memo_id) as cited_memo_count
    FROM articles a
    LEFT JOIN article_memo_cites c ON a.id = c.article_id
    WHERE 1=1
  `;

    const params = [];

    if (pillar && pillar !== "all") {
      sql += ` AND a.category_pillar = ?`;
      params.push(pillar);
    }

    if (status && status !== "all") {
      sql += ` AND a.status = ?`;
      params.push(status);
    }

    if (search && search.trim()) {
      const q = `%${search.trim()}%`;
      sql += ` AND (a.title LIKE ? OR a.summary LIKE ? OR a.content_md LIKE ? OR a.tags_json LIKE ?)`;
      params.push(q, q, q, q);
    }

    sql += `
    GROUP BY a.id
    ORDER BY a.updated_at DESC
    LIMIT ? OFFSET ?
  `;
    params.push(Number(limit), Number(offset));

    const stmt = db.prepare(sql);
    const rows = stmt.all(...params);

    return rows.map((r) => ({
      ...r,
      frontmatter: JSON.parse(r.frontmatter_json || "{}"),
      ...metadataAliases(JSON.parse(r.frontmatter_json || "{}")),
      tags: JSON.parse(r.tags_json || "[]"),
      pillar_info: PILLARS[r.category_pillar] || null,
      word_count: Math.round(r.char_length / 2), // Approximate CJK / Word count
    }));
  }

  /**
   * Get article detail by ID, including cited memos
   */
  function getArticleById(id) {
    initArticleSchema();
    const db = getMemosDB();

    const article = db.prepare(`SELECT * FROM articles WHERE id = ?`).get(id);
    if (!article) return null;

    // Retrieve cited memos
    const citedRows = db
      .prepare(
        `
    SELECT m.id, m.content, m.category, m.tags_json, m.images_json, m.created_at, m.provenance
    FROM article_memo_cites c
    JOIN memos m ON c.memo_id = m.id
    WHERE c.article_id = ?
    ORDER BY c.created_at DESC
  `,
      )
      .all(id);

    const citedMemos = citedRows.map((m) => ({
      ...m,
      tags: JSON.parse(m.tags_json || "[]"),
      images: JSON.parse(m.images_json || "[]"),
    }));

    return {
      ...article,
      frontmatter: JSON.parse(article.frontmatter_json || "{}"),
      ...metadataAliases(JSON.parse(article.frontmatter_json || "{}")),
      tags: JSON.parse(article.tags_json || "[]"),
      pillar_info: PILLARS[article.category_pillar] || null,
      cited_memos: citedMemos,
    };
  }

  /**
   * Create a new article
   */
  function createArticle({
    title,
    slug,
    category_pillar = "engineering",
    tags = [],
    summary = "",
    content_md = "",
    status = "draft",
    ...extra
  }) {
    initArticleSchema();
    const db = getMemosDB();

    validateCore({ title, slug, tags, content_md, summary, status });
    if (!title || !title.trim()) {
      throw new Error("Title is required");
    }

    const finalPillar = VALID_PILLARS.includes(category_pillar)
      ? category_pillar
      : inferPillar({ title, tags, content: content_md });

    let finalSlug = (slug || "").trim();
    if (slug !== undefined && slug !== null && slug !== "") {
      if (!SLUG_REGEX.test(finalSlug)) {
        throw new Error(
          `Invalid slug '${finalSlug}': must match /^[a-zA-Z0-9_\\u4e00-\\u9fa5-]+$/ and contain no path separators`,
        );
      }
    } else {
      // Generate slug from title or timestamp
      finalSlug =
        title
          .toLowerCase()
          .replace(/[^\w\u4e00-\u9fa5-]+/g, "-")
          .replace(/^-+|-+$/g, "") || `post-${Date.now()}`;
    }

    if (!SLUG_REGEX.test(finalSlug)) {
      throw new Error(
        `Invalid generated slug '${finalSlug}': must match /^[a-zA-Z0-9_\\u4e00-\\u9fa5-]+$/`,
      );
    }

    // Ensure unique slug
    let uniqueSlug = finalSlug;
    let counter = 1;
    while (true) {
      const existing = db
        .prepare(`SELECT id FROM articles WHERE slug = ?`)
        .get(uniqueSlug);
      if (!existing) break;
      uniqueSlug = `${finalSlug}-${counter++}`;
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const autoSummary = summary || extractSummary(content_md);
    const tagsJson = JSON.stringify(Array.isArray(tags) ? tags : []);
    const frontmatter = metadata(extra);

    const stmt = db.prepare(`
    INSERT INTO articles (
      id, slug, title, category_pillar, tags_json, summary, content_md, status, created_at, updated_at, frontmatter_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

    stmt.run(
      id,
      uniqueSlug,
      title.trim(),
      finalPillar,
      tagsJson,
      autoSummary,
      content_md,
      status,
      now,
      now,
      JSON.stringify(frontmatter),
    );

    return { id, slug: uniqueSlug };
  }

  /**
   * Update an existing article
   */
  function updateArticle(id, updates = {}) {
    initArticleSchema();
    const db = getMemosDB();

    const current = db.prepare(`SELECT * FROM articles WHERE id = ?`).get(id);
    if (!current) {
      throw new Error(`Article not found: ${id}`);
    }

    validateCore(updates);
    const frontmatter = metadata(
      updates,
      JSON.parse(current.frontmatter_json || "{}"),
    );
    const now = new Date().toISOString();
    const title =
      updates.title !== undefined ? updates.title.trim() : current.title;
    let slug = current.slug;
    if (updates.slug !== undefined) {
      slug = (updates.slug || "").trim();
      if (!slug || !SLUG_REGEX.test(slug)) {
        throw new Error(
          `Invalid slug '${slug}': must match /^[a-zA-Z0-9_\\u4e00-\\u9fa5-]+$/ and cannot be empty`,
        );
      }
    }
    let category_pillar = updates.category_pillar || current.category_pillar;

    if (category_pillar && !VALID_PILLARS.includes(category_pillar)) {
      category_pillar = current.category_pillar;
    }

    // Check slug conflict if slug modified
    if (slug !== current.slug) {
      const conflict = db
        .prepare(`SELECT id FROM articles WHERE slug = ? AND id != ?`)
        .get(slug, id);
      if (conflict) {
        throw new Error(`Slug '${slug}' is already in use by another article`);
      }
    }

    const tagsJson =
      updates.tags !== undefined
        ? JSON.stringify(updates.tags)
        : current.tags_json;
    const content_md =
      updates.content_md !== undefined
        ? updates.content_md
        : current.content_md;
    const summary =
      updates.summary !== undefined
        ? updates.summary
        : current.summary || extractSummary(content_md);
    const status =
      updates.status !== undefined ? updates.status : current.status;
    const published_at =
      updates.published_at !== undefined
        ? updates.published_at
        : current.published_at;
    const git_synced_at =
      updates.git_synced_at !== undefined
        ? updates.git_synced_at
        : current.git_synced_at;

    const stmt = db.prepare(`
    UPDATE articles SET
      slug = ?,
      title = ?,
      category_pillar = ?,
      tags_json = ?,
      summary = ?,
      content_md = ?,
      status = ?,
      updated_at = ?,
      published_at = ?,
      git_synced_at = ?,
      frontmatter_json = ?
    WHERE id = ?
  `);

    stmt.run(
      slug,
      title,
      category_pillar,
      tagsJson,
      summary,
      content_md,
      status,
      now,
      published_at,
      git_synced_at,
      JSON.stringify(frontmatter),
      id,
    );

    return { id, slug };
  }

  /**
   * Delete an article (Cascades citation links)
   */
  function deleteArticle(id) {
    initArticleSchema();
    const db = getMemosDB();

    const stmt = db.prepare(`DELETE FROM articles WHERE id = ?`);
    const res = stmt.run(id);
    return res.changes > 0;
  }

  /**
   * Bind or unbind a memo citation
   */
  function citeMemo(articleId, memoId, action = "add") {
    initArticleSchema();
    const db = getMemosDB();

    // Validate article exists
    const article = db
      .prepare(`SELECT id FROM articles WHERE id = ?`)
      .get(articleId);
    if (!article) throw new Error(`Article not found: ${articleId}`);

    // Validate memo exists
    const memo = db.prepare(`SELECT id FROM memos WHERE id = ?`).get(memoId);
    if (!memo) throw new Error(`Memo not found: ${memoId}`);

    if (action === "add") {
      const stmt = db.prepare(`
      INSERT OR IGNORE INTO article_memo_cites (article_id, memo_id, created_at)
      VALUES (?, ?, ?)
    `);
      stmt.run(articleId, memoId, new Date().toISOString());
      return { success: true, action: "added" };
    } else if (action === "remove") {
      const stmt = db.prepare(`
      DELETE FROM article_memo_cites WHERE article_id = ? AND memo_id = ?
    `);
      stmt.run(articleId, memoId);
      return { success: true, action: "removed" };
    } else {
      throw new Error(`Invalid cite action: ${action}`);
    }
  }

  const sync = createArticleBlogSync({
    getDB,
    initArticleSchema,
    getArticleById,
    createArticle,
    updateArticle,
    parseFrontMatter,
    generateFrontMatterMarkdown,
    DEFAULT_BLOG_POSTS_DIR,
    SLUG_REGEX,
  });
  return {
    initArticleSchema,
    inferPillar,
    parseFrontMatter,
    generateFrontMatterMarkdown,
    extractSummary,
    getArticles,
    getArticleById,
    createArticle,
    updateArticle,
    deleteArticle,
    citeMemo,
    ...sync,
  };
}

export const {
  initArticleSchema,
  inferPillar,
  parseFrontMatter,
  generateFrontMatterMarkdown,
  extractSummary,
  getArticles,
  getArticleById,
  createArticle,
  updateArticle,
  deleteArticle,
  citeMemo,
  importLocalPosts,
  exportArticleToLocal,
  publishArticleToGit,
} = createArticleEngine();
