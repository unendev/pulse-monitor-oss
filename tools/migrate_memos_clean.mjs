import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_TAXONOMY_MD, parseTaxonomyMarkdown, isInvalidWorkOrChapterTitle } from "../services/memoEngine.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DB_PATH = path.join(__dirname, "..", "data", "memos.db");

console.log(`[Migration] Connecting to SQLite DB: ${DB_PATH}`);
const db = new DatabaseSync(DB_PATH);

// Helper for FTS search tokens
function buildSearchTokens(text) {
  if (!text || typeof text !== "string") return "";
  const clean = text.replace(/[\r\n\t]/g, " ");
  const tokens = [];
  const words = clean.match(/[a-zA-Z0-9_\-\.]{2,}/g) || [];
  tokens.push(...words);
  for (let i = 0; i < clean.length - 1; i++) {
    const pair = clean.slice(i, i + 2);
    if (/[\u4e00-\u9fa5]/.test(pair)) {
      tokens.push(pair);
    }
  }
  return tokens.join(" ");
}

const VERIFIED_WORKS = new Set([
  "新齐书", "北府幢主", "玄鉴仙族", "水浒传", "世说新语", "三国演义", 
  "诡秘之主", "老人与海", "1984", "晋书", "旧齐书", "覆汉", "道诡异仙",
  "药屋少女的呢喃", "FX战士久留美", "乱世千金倪亚"
]);

// 1. Clean Memos Table
console.log("[Migration] Step 1: Cleaning categories and tags across all memos...");
const allMemos = db.prepare("SELECT id, content, category, tags_json FROM memos").all();
console.log(`[Migration] Total memos to inspect: ${allMemos.length}`);

let updatedCount = 0;
const updateMemoStmt = db.prepare("UPDATE memos SET category = ?, tags_json = ?, updated_at = ? WHERE id = ?");
const deleteFtsStmt = db.prepare("DELETE FROM memos_fts WHERE memo_id = ?");
const insertFtsStmt = db.prepare("INSERT INTO memos_fts (memo_id, content, category, tags, search_tokens) VALUES (?, ?, ?, ?, ?)");

db.exec("BEGIN TRANSACTION;");

for (const m of allMemos) {
  let cat = m.category || "随想 / 杂记";
  let tags = [];
  try {
    tags = JSON.parse(m.tags_json || "[]");
  } catch (_) {
    tags = [];
  }

  // --- Clean Category ---
  // Strip ' · ' concatenation: take primary
  if (cat.includes(" · ")) {
    cat = cat.split(" · ")[0].trim();
  }
  const parts = cat.split(" / ").map(s => s.trim()).filter(Boolean);

  if (parts[0] === "创作灵感") {
    // Preserve as tag
    tags.push("#创作灵感");
    if (parts[1]) tags.push(`#创作灵感/${parts[1]}`);
    if (m.content.includes("游戏") || m.content.includes("shader") || m.content.includes("机甲") || m.content.includes("流体")) {
      cat = "知识 / 工作";
    } else {
      cat = "随想 / 杂记";
    }
  } else if (parts[0] === "特别标记" || ["美少女", "名言", "重要"].includes(parts[0])) {
    const leaf = parts[1] || parts[0];
    tags.push(`#${leaf}`);
    cat = "随想 / 杂记";
  } else if (parts.length >= 3) {
    if (parts[0] === "根源" && (parts[1] === "网文" || parts[1] === "漫画" || parts[1] === "动画")) {
      if (!VERIFIED_WORKS.has(parts[2])) {
        // If it's a valid non-chapter title, preserve as tag
        if (!isInvalidWorkOrChapterTitle(parts[2])) {
          tags.push(`#${parts[2]}`);
        }
        cat = `${parts[0]} / ${parts[1]}`;
      }
    } else if (parts[0] === "知识" && parts[1] === "剖析") {
      cat = "知识 / 剖析 / 语言";
    } else if (isInvalidWorkOrChapterTitle(parts[2])) {
      cat = `${parts[0]} / ${parts[1]}`;
    }
  }

  // Ensure category is not empty
  if (!cat || cat.trim() === "") {
    cat = "随想 / 杂记";
  }

  // --- Clean Tags ---
  const cleanTagsSet = new Set();
  for (const t of tags) {
    if (!t || typeof t !== "string") continue;
    const cleanT = t.trim();
    if (!cleanT) continue;

    // Filter out platform tags
    if (["#起点读书", "#起点", "#Mihon", "#mihon", "※ 起点读书", "※ Mihon"].includes(cleanT)) continue;

    if (cleanT.startsWith("※")) {
      const entName = cleanT.replace(/^※\s*/, "").trim();
      if (!isInvalidWorkOrChapterTitle(entName)) {
        cleanTagsSet.add(`※ ${entName}`);
      }
    } else {
      const tagBody = cleanT.replace(/^#+/, "").trim();
      if (cleanT.startsWith("#创作灵感") || !isInvalidWorkOrChapterTitle(tagBody)) {
        cleanTagsSet.add(cleanT.startsWith("#") ? cleanT : `#${cleanT}`);
      }
    }
  }

  const finalTags = Array.from(cleanTagsSet);
  const finalTagsJson = JSON.stringify(finalTags);

  if (cat !== m.category || finalTagsJson !== m.tags_json) {
    const now = new Date().toISOString();
    updateMemoStmt.run(cat, finalTagsJson, now, m.id);
    
    // Refresh FTS
    deleteFtsStmt.run(m.id);
    const tokens = buildSearchTokens(`${m.content} ${cat} ${finalTags.join(" ")}`);
    insertFtsStmt.run(m.id, m.content, cat, finalTags.join(" "), tokens);

    updatedCount++;
  }
}

db.exec("COMMIT;");
console.log(`[Migration] Step 1 Complete: Updated ${updatedCount} memos.`);

// 2. Update Taxonomy definition in DB
console.log("[Migration] Step 2: Updating memos_taxonomy to 4-pillar clean tree...");
const defaultTree = parseTaxonomyMarkdown(DEFAULT_TAXONOMY_MD);
const now = new Date().toISOString();
db.prepare(`
  INSERT OR REPLACE INTO memos_taxonomy (id, markdown_def, tree_json, updated_at)
  VALUES ('main', ?, ?, ?)
`).run(DEFAULT_TAXONOMY_MD, JSON.stringify(defaultTree), now);
console.log("[Migration] Step 2 Complete: Taxonomy definition synchronized.");

// 3. Purge false entities and orphan entity links
console.log("[Migration] Step 3: Purging chapter noise and platform names from memo_entities...");
const allEntities = db.prepare("SELECT id, name FROM memo_entities").all();
let deletedEntitiesCount = 0;
const deleteEntStmt = db.prepare("DELETE FROM memo_entities WHERE id = ?");
const deleteLinksForEntStmt = db.prepare("DELETE FROM memo_entity_links WHERE entity_id = ?");

db.exec("BEGIN TRANSACTION;");

for (const ent of allEntities) {
  if (isInvalidWorkOrChapterTitle(ent.name)) {
    deleteLinksForEntStmt.run(ent.id);
    deleteEntStmt.run(ent.id);
    deletedEntitiesCount++;
  }
}

// Delete orphaned links where memo no longer exists
db.exec("DELETE FROM memo_entity_links WHERE memo_id NOT IN (SELECT id FROM memos);");

// Delete orphaned entities with zero links
db.exec("DELETE FROM memo_entities WHERE id NOT IN (SELECT entity_id FROM memo_entity_links);");

db.exec("COMMIT;");
console.log(`[Migration] Step 3 Complete: Deleted ${deletedEntitiesCount} invalid/chapter entities.`);

// 4. Audit & Summary Statistics
console.log("\n=== POST-MIGRATION AUDIT ===");
const distinctCats = db.prepare("SELECT category, count(*) as count FROM memos GROUP BY category ORDER BY count DESC").all();
console.log(`Total distinct categories: ${distinctCats.length}`);
console.table(distinctCats);

const remainingEntities = db.prepare("SELECT count(*) as count FROM memo_entities").get().count;
const remainingLinks = db.prepare("SELECT count(*) as count FROM memo_entity_links").get().count;
console.log(`Remaining pristine entities: ${remainingEntities}`);
console.log(`Remaining active entity links: ${remainingLinks}`);

const topEntities = db.prepare(`
  SELECT e.name, e.category, count(l.memo_id) as link_count 
  FROM memo_entities e 
  JOIN memo_entity_links l ON e.id = l.entity_id 
  GROUP BY e.id 
  ORDER BY link_count DESC 
  LIMIT 20
`).all();
console.log("\nTop 20 Entities:");
console.table(topEntities);

console.log("\n[Migration] 🎉 All operations finished successfully!");
