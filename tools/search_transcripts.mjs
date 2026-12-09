import fs from "fs";
import path from "path";

const brainDir = "C:\\Users\\a1634\\.gemini\\antigravity\\brain";
const convDirs = fs.readdirSync(brainDir);

for (const cid of convDirs) {
  const logFile = path.join(brainDir, cid, ".system_generated", "logs", "transcript.jsonl");
  if (fs.existsSync(logFile)) {
    try {
      const text = fs.readFileSync(logFile, "utf8");
      if (text.includes("记笔记") || text.includes("记下") || text.includes("备忘") || text.includes("沉淀到memo")) {
        const lines = text.split("\n");
        for (const l of lines) {
          if (!l.trim()) continue;
          try {
            const obj = JSON.parse(l);
            if (obj.type === "USER_INPUT" && (obj.content.includes("记") || obj.content.includes("笔记") || obj.content.includes("memo"))) {
              console.log(`[${cid}] USER: ${obj.content}`);
            }
          } catch (_) {}
        }
      }
    } catch (_) {}
  }
}
