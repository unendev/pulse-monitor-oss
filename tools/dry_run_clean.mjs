import { DatabaseSync } from "node:sqlite";

export function isInvalidWorkOrChapterTitle(name = "") {
  if (!name) return true;
  const s = name.trim().replace(/^#+/, "").replace(/^※\s*/, "");
  if (!s || s.length < 2) return true;
  if (s.length > 20) return true;
  if (/^(第\s*\d+\s*[章回节卷集话篇部幕]|第\s*[一二三四五六七八九十百千万\d]+\s*[章回节卷集话篇部幕])/i.test(s)) return true;
  if (/[（\(][上中下续完终0-9]+[）\)]$/.test(s)) return true;
  if (/[…\.!！\?？,，;；:："“'”‘\s]/.test(s)) return true;
  if (["起点", "起点读书", "mihon", "微信", "知乎", "b站", "bilibili"].includes(s.toLowerCase())) return true;
  return false;
}

const db = new DatabaseSync("d:/Study/Vue-/pulse-monitor/data/memos.db");
const memos = db.prepare("SELECT id, category, tags_json FROM memos").all();

let cleanedCatsCount = 0;
const newCatMap = new Map();
const newTagMap = new Map();

const VERIFIED_WORKS = new Set([
  '新齐书', '北府幢主', '玄鉴仙族', '水浒传', '世说新语', '三国演义', 
  '诡秘之主', '老人与海', '1984', '晋书', '旧齐书', '覆汉', '道诡异仙',
  '药屋少女的呢喃', 'FX战士久留美', '乱世千金倪亚'
]);

for (const m of memos) {
  let cat = m.category || "知识 / 生活";
  // 1. Clean Category
  if (cat.includes(" · ")) {
    cat = cat.split(" · ")[0].trim();
    cleanedCatsCount++;
  }
  const parts = cat.split(" / ").map(s => s.trim()).filter(Boolean);
  if (parts.length >= 3) {
    if (parts[0] === '根源' && (parts[1] === '网文' || parts[1] === '漫画' || parts[1] === '动画')) {
      if (!VERIFIED_WORKS.has(parts[2])) {
        cat = `${parts[0]} / ${parts[1]}`;
        cleanedCatsCount++;
      }
    } else if (parts[0] === '知识' && parts[1] === '剖析') {
      cat = '知识 / 剖析 / 语言';
    } else if (isInvalidWorkOrChapterTitle(parts[2])) {
      cat = `${parts[0]} / ${parts[1]}`;
      cleanedCatsCount++;
    }
  }
  newCatMap.set(cat, (newCatMap.get(cat) || 0) + 1);


  // 2. Clean Tags
  let tags = [];
  try { tags = JSON.parse(m.tags_json || "[]"); } catch(e) {}
  const cleanTags = [];
  for (const t of tags) {
    if (!t) continue;
    const cleanT = t.trim();
    // Filter out pseudo entity for platforms
    if (cleanT === "※ 起点读书" || cleanT === "※ Mihon") continue;
    // Filter out entity if invalid chapter
    if (cleanT.startsWith("※") && isInvalidWorkOrChapterTitle(cleanT)) continue;
    // Filter out tag if chapter pattern
    if (cleanT.startsWith("#") && isInvalidWorkOrChapterTitle(cleanT) && !cleanT.includes("创作灵感")) continue;
    cleanTags.push(cleanT);
  }
  cleanTags.forEach(t => newTagMap.set(t, (newTagMap.get(t) || 0) + 1));
}

const inspMemos = db.prepare("SELECT id, category, substr(content, 1, 80) as preview, tags_json FROM memos WHERE category LIKE '%创作灵感%'").all();
console.log("Inspiration memos:", inspMemos);




