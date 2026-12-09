import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync("d:/Study/Vue-/pulse-monitor/data/memos.db");

const GENUINE_WORKS = new Set([
  // 经典古籍/历史典籍/诗文名篇
  "旧唐书", "世说新语", "水浒传", "三国演义", "三国志", "周易", "周易·系辞", "资治通鉴", 
  "诗经", "诗经·魏风", "晋书", "旧齐书", "宋书", "宋书·范晔传", "后汉书·范晔传", "齐书",
  "出师表", "兰亭集序", "典论·论文", "搜神记", "搜神后记", "短歌行", "红楼梦", "西游记", 
  "桃花源记", "岳阳楼记", "赤壁赋", "左传", "逍遥游", "永乐大典", "素女经", "钦定胜朝殉节诸臣录",

  // 世界经典名著/现代文学
  "悲惨世界", "1984", "老人与海", "百年孤独", "月亮和六便士", "我的叔叔于勒", "变色龙",
  "克苏鲁神话", "福尔摩斯", "亚森·罗宾", "血字的研究", "藤野先生", "废都",

  // 动画 / 音乐 / 漫画
  "世界第一的公主殿下", "药屋少女的呢喃", "FX战士", "FX战士久留美", "机动战士高达00",
  "鬼灭之刃", "死亡笔记", "幼女战记Ⅱ", "二十世纪电气目录", "转生重骑士", "东方Project",
  "Fate", "乱世千金倪亚", "乱世干金倪亚", "最强男仆培育计划", "炒翻天",

  // 游戏
  "绝地潜兵2", "欧陆风云", "群星", "十字军之王", "刺客信条", "战锤40K", "生化危机", 
  "寂静岭", "龙与地下城", "霍格沃茨之遗", "杀戮原型",

  // 知名网络小说 / 核心作品
  "北府幢主", "北府僮主", "新齐书", "玄鉴仙族", "绍宋", "覆汉", "道诡异仙", "诡秘之主", "宿命之回环",
  "蛊真人", "十日终焉", "我在俄国当文豪", "雏鹰的荣耀", "张居正密码", "大明真史", "大明朝记-威震天大战赵匡胤",
  "穿越大宋准备科举做宰相", "在游戏中求生的野蛮人", "李自成真乃我大明郭子仪也",

  // 电影 / 戏剧 / 音乐曲目
  "教父", "肖申克的救赎", "新三国", "集结号", "西游降魔篇", "女驸马", "兰陵王入阵曲", "秦王破阵乐",
  "向天再借五百年", "滚滚长江东逝水", "关羽之歌"
]);

console.log("[Purge] Finding junk 作品与IP entities...");
const allWorks = db.prepare("SELECT id, name FROM memo_entities WHERE category = '作品与IP'").all();
const junkEntities = [];

for (const w of allWorks) {
  if (!GENUINE_WORKS.has(w.name)) {
    junkEntities.push(w);
  }
}

console.log(`Found ${junkEntities.length} junk entities to purge (e.g. ${junkEntities.slice(0, 8).map(j => j.name).join(", ")}...)`);

const junkNamesSet = new Set(junkEntities.map(j => j.name));
const junkIdsSet = new Set(junkEntities.map(j => j.id));

db.exec("BEGIN TRANSACTION;");

// 1. Delete links for junk entities
let deletedLinks = 0;
const deleteLinkStmt = db.prepare("DELETE FROM memo_entity_links WHERE entity_id = ?");
for (const id of junkIdsSet) {
  deleteLinkStmt.run(id);
  deletedLinks++;
}
console.log(`[Purge] Deleted links for ${deletedLinks} entities.`);

// 2. Delete junk entities from memo_entities
const deleteEntStmt = db.prepare("DELETE FROM memo_entities WHERE id = ?");
for (const id of junkIdsSet) {
  deleteEntStmt.run(id);
}
console.log(`[Purge] Deleted ${junkEntities.length} junk entities from memo_entities.`);

// 3. Clean tags_json in memos table
const memos = db.prepare("SELECT id, tags_json, content, category FROM memos").all();
let memosCleaned = 0;
const updateMemoStmt = db.prepare("UPDATE memos SET tags_json = ? WHERE id = ?");

for (const m of memos) {
  let tags = [];
  try { tags = JSON.parse(m.tags_json || "[]"); } catch(_) { tags = []; }
  
  let changed = false;
  const newTags = [];
  for (const t of tags) {
    if (t.startsWith("※")) {
      const name = t.replace(/^※\s*/, "").trim();
      if (junkNamesSet.has(name)) {
        changed = true;
        continue;
      }
    }
    newTags.push(t);
  }

  if (changed) {
    updateMemoStmt.run(JSON.stringify(newTags), m.id);
    memosCleaned++;
  }
}

db.exec("COMMIT;");
console.log(`[Purge] Cleaned entity tags in ${memosCleaned} memos.`);

// Audit remaining
const remainingWorks = db.prepare("SELECT count(*) as c FROM memo_entities WHERE category = '作品与IP'").get().c;
const totalEntities = db.prepare("SELECT count(*) as c FROM memo_entities").get().c;
const totalLinks = db.prepare("SELECT count(*) as c FROM memo_entity_links").get().c;

console.log("\n=== POST-PURGE AUDIT ===");
console.log(`Remaining 作品与IP entities: ${remainingWorks}`);
console.log(`Total remaining clean entities: ${totalEntities}`);
console.log(`Total remaining clean entity links: ${totalLinks}`);

const topEnts = db.prepare(`
  SELECT e.name, e.category, count(l.memo_id) as link_count 
  FROM memo_entities e 
  JOIN memo_entity_links l ON e.id = l.entity_id 
  GROUP BY e.id 
  ORDER BY link_count DESC 
  LIMIT 20
`).all();
console.table(topEnts);
