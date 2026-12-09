import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync("d:/Study/Vue-/pulse-monitor/data/memos.db");
const others = db.prepare("SELECT category, name FROM memo_entities WHERE category != '作品与IP'").all();
console.log("Non-IP entities:", others.length);
for (const o of others) {
  console.log(`[${o.category}] ${o.name}`);
}
