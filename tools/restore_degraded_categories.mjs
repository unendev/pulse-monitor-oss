import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DB_PATH = path.join(__dirname, "..", "data", "memos.db");
const BAK_DB_PATH = path.join(__dirname, "..", "data", "memos.db.bak_20261015");

const isApply = process.argv.includes("--apply");

console.log(`[Category Restoration] Connecting to SQLite DB: ${DB_PATH}`);
console.log(`[Category Restoration] Mode: ${isApply ? "APPLY (Writing changes)" : "DRY RUN (Preview only, use --apply to commit)"}`);

const db = new DatabaseSync(DB_PATH);
const bakDb = new DatabaseSync(BAK_DB_PATH);

// Dictionary of verified works (with typo corrections)
const WORK_MAPPINGS = new Map([
  ["乱世干金倪亚", "乱世千金倪亚"],
  ["乱世千金倪亚", "乱世千金倪亚"],
  ["我在俄国当文豪", "我在俄国当文豪"],
  ["文豪1879：独行法兰西", "文豪1879：独行法兰西"],
  ["三塔游戏", "三塔游戏"],
  ["蛊真人", "蛊真人"],
  ["张居正密码", "张居正密码"],
  ["宫崎英高的回家路", "宫崎英高的回家路"],
  ["在游戏中求生的野蛮人", "在游戏中求生的野蛮人"],
  ["绍宋", "绍宋"],
  ["红楼梦", "红楼梦"],
  ["百年孤独", "百年孤独"],
  ["资治通鉴", "资治通鉴"],
  ["周易", "周易"],
  ["左传", "左传"],
  ["宋书", "宋书"],
  ["搜神记", "搜神记"],
  ["Fate / Grand Order", "Fate / Grand Order"],
  ["机动战士高达00", "机动战士高达00"],
  ["绝地潜兵2", "绝地潜兵2"],
  ["欧陆风云", "欧陆风云"],
  ["新三国", "新三国"],
  ["大明真史", "大明真史"],
  ["兰亭集序", "兰亭集序"],
  ["北府僮主", "北府幢主"],
  ["北府幢主", "北府幢主"],
  ["新齐书", "新齐书"],
  ["旧齐书", "旧齐书"],
  ["玄鉴仙族", "玄鉴仙族"],
  ["水浒传", "水浒传"],
  ["世说新语", "世说新语"],
  ["三国演义", "三国演义"],
  ["诡秘之主", "诡秘之主"],
  ["老人与海", "老人与海"],
  ["1984", "1984"],
  ["晋书", "晋书"],
  ["覆汉", "覆汉"],
  ["道诡异仙", "道诡异仙"],
  ["药屋少女的呢喃", "药屋少女的呢喃"],
  ["FX战士久留美", "FX战士久留美"]
]);

const bakMemos = bakDb.prepare("SELECT id, category, tags_json, content FROM memos").all();
const curMemosMap = new Map(db.prepare("SELECT id, category, tags_json, content FROM memos").all().map(m => [m.id, m]));

const toRestore = [];

for (const b of bakMemos) {
  const c = curMemosMap.get(b.id);
  if (!c) continue;

  const bCat = (b.category || "").split(" · ")[0].trim();
  const bParts = bCat.split(" / ").map(s => s.trim());

  if (bParts.length >= 3) {
    const rawLeaf = bParts.slice(2).join(" / ");
    if (WORK_MAPPINGS.has(rawLeaf)) {
      const cleanWork = WORK_MAPPINGS.get(rawLeaf);
      const parentCat = bParts.slice(0, 2).join(" / ");
      const targetCat = `${parentCat} / ${cleanWork}`;

      let curTags = [];
      try {
        curTags = JSON.parse(c.tags_json || "[]");
      } catch (_) {}

      // Remove redundant degraded tags like `#乱世干金倪亚`, `#乱世千金倪亚`, `※ 乱世干金倪亚`
      const dirtyTags = new Set([
        `#${rawLeaf}`,
        `#${cleanWork}`,
        `※ ${rawLeaf}`,
        `※ ${cleanWork}`
      ]);
      const cleanTags = curTags.filter(t => !dirtyTags.has(t));

      if (c.category !== targetCat || cleanTags.length !== curTags.length) {
        toRestore.push({
          id: b.id,
          oldCategory: c.category,
          newCategory: targetCat,
          oldTags: curTags,
          newTags: cleanTags,
          content: c.content.slice(0, 35)
        });
      }
    }
  }
}

console.log(`\nFound ${toRestore.length} memos matching verified works to restore to Category Level 3:`);
console.table(toRestore.map(r => ({
  id: r.id,
  from: r.oldCategory,
  to: r.newCategory,
  tagsRemoved: r.oldTags.filter(t => !r.newTags.includes(t)).join(", ") || "(none)",
  snippet: r.content.replace(/[\r\n]/g, " ")
})));

if (isApply && toRestore.length > 0) {
  console.log("\n[Applying Changes to Database]...");
  db.exec("BEGIN TRANSACTION;");
  const updateStmt = db.prepare("UPDATE memos SET category = ?, tags_json = ?, updated_at = ? WHERE id = ?");
  const now = new Date().toISOString();

  for (const r of toRestore) {
    updateStmt.run(r.newCategory, JSON.stringify(r.newTags), now, r.id);
  }

  // Also clean up memo_entities if dirty entity like '乱世干金倪亚' exists
  const dirtyEnts = db.prepare("SELECT id, name FROM memo_entities WHERE name IN ('乱世干金倪亚', '北府僮主')").all();
  for (const de of dirtyEnts) {
    db.prepare("DELETE FROM memo_entity_links WHERE entity_id = ?").run(de.id);
    db.prepare("DELETE FROM memo_entities WHERE id = ?").run(de.id);
    console.log(`[Entities Cleanup] Removed degraded typo entity: ${de.name} (${de.id})`);
  }

  // Refresh FTS search index
  console.log("[FTS Sync] Rebuilding search tokens for updated memos...");
  const deleteFtsStmt = db.prepare("DELETE FROM memos_fts WHERE memo_id = ?");
  const insertFtsStmt = db.prepare("INSERT INTO memos_fts (memo_id, content, category, tags, search_tokens) VALUES (?, ?, ?, ?, ?)");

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

  for (const r of toRestore) {
    deleteFtsStmt.run(r.id);
    const tagsStr = r.newTags.join(" ");
    const tokens = buildSearchTokens(`${r.content} ${r.newCategory} ${tagsStr}`);
    insertFtsStmt.run(r.id, r.content, r.newCategory, tagsStr, tokens);
  }

  db.exec("COMMIT;");
  console.log(`[Success] Restored ${toRestore.length} memos to their clean Level-3 Categories and synchronized FTS!`);
} else if (!isApply) {
  console.log("\nRun with `node tools/restore_degraded_categories.mjs --apply` to commit these restorations.");
}
