import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DatabaseSync } from 'node:sqlite';
import { runLocalOCR, buildOcrCardContent } from '../daemons/screenshotIngestDaemon.js';
import { updateMemo } from '../services/memoEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.join(__dirname, '..');
const DB_PATH = path.join(ROOT_DIR, 'data', 'memos.db');
const UPLOADS_DIR = path.join(ROOT_DIR, 'data', 'memos', 'uploads');

const db = new DatabaseSync(DB_PATH);

console.log('🩺 [Healer] 开始检索因模型拒答而被污染的卡片...');

const rows = db.prepare(`
  SELECT id, content, source_ref, images_json
  FROM memos
  WHERE content LIKE '%语言模型%' OR content LIKE '%我只是%' OR content LIKE '%超出了我的设计用途%'
`).all();

console.log(`🩺 [Healer] 找到 ${rows.length} 条待自愈卡片`);

let healedCount = 0;

for (const row of rows) {
  let src = {};
  try {
    src = JSON.parse(row.source_ref || '{}');
  } catch (_) {}

  const fileName = src.originalFile;
  if (!fileName) {
    console.warn(`[Healer] 卡片 ${row.id} 无 originalFile，跳过`);
    continue;
  }

  const uploadFilePath = path.join(UPLOADS_DIR, `capture_${fileName}`);
  if (!fs.existsSync(uploadFilePath)) {
    console.warn(`[Healer] 附件不存在: ${uploadFilePath}，跳过`);
    continue;
  }

  const stats = fs.statSync(uploadFilePath);
  const appType = src.source || (fileName.includes('mihon') ? 'mihon' : 'qidian');

  console.log(`[Healer] 正在为 [${row.id}] (${fileName}) 重新执行本地 RapidOCR 提取...`);
  const ocrResult = await runLocalOCR(uploadFilePath);

  if (!ocrResult.success) {
    console.warn(`[Healer] 卡片 ${row.id} OCR 提取失败: ${ocrResult.error}`);
    continue;
  }

  // Format into clean card content
  const newCardContent = buildOcrCardContent(fileName, appType, stats, ocrResult);

  // Update memo via engine (updates FTS and tags as well)
  updateMemo(row.id, {
    content: newCardContent.trim()
  });

  // Update ledger record status
  db.prepare(`
    UPDATE screenshot_ingest_ledger
    SET status = 'refused_keep_ocr',
        error_message = 'LLM refusal cleaned; restored pure RapidOCR content',
        ocr_text = ?,
        processed_at = ?
    WHERE memo_id = ?
  `).run(ocrResult.fullText || '', new Date().toISOString(), row.id);

  console.log(`[Healer] ✅ 卡片 [${row.id}] 已自愈还原！OCR 字符行数: ${ocrResult.lineCount}`);
  healedCount++;
}

console.log(`\n🎉 [Healer] 自愈完成！成功修复 ${healedCount} / ${rows.length} 条卡片。`);
