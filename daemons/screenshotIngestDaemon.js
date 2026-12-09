import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { fetch } from 'undici';
import { getMemosDB, createMemo, updateMemo } from '../services/memoEngine.js';
import { loadConfig } from '../services/scheduler.js';
import { stateManager } from '../services/stateManager.js';
import { getSystemLoadStatus } from '../services/idleTranscriber.js';
import { resolveLlmTarget } from '../services/llmResolver.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'memos', 'uploads');
const DEFAULT_CAPTURES_DIR = path.join(DATA_DIR, 'incoming_captures');

// Ensure uploads dir exists
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// Global daemon state
let watcherInstance = null;
let pollTimerInstance = null;
let isIngestRunning = false;
let isProcessingQueue = false;
const pendingQueue = [];

// Daily quota tracking for screenshot LLM refine tasks
let dailyQuotaDate = new Date().toISOString().split('T')[0];
let dailyLlmUsedCount = 0;

/**
 * Check if screenshot refine can consume LLM quota today
 */
export function canConsumeLlmQuota(maxQuota = 20) {
  const today = new Date().toISOString().split('T')[0];
  if (today !== dailyQuotaDate) {
    dailyQuotaDate = today;
    dailyLlmUsedCount = 0;
  }
  return dailyLlmUsedCount < maxQuota;
}

export function recordLlmQuotaUsage() {
  const today = new Date().toISOString().split('T')[0];
  if (today !== dailyQuotaDate) {
    dailyQuotaDate = today;
    dailyLlmUsedCount = 0;
  }
  dailyLlmUsedCount++;
}

export function getLlmQuotaStatus(maxQuota = 20) {
  const today = new Date().toISOString().split('T')[0];
  if (today !== dailyQuotaDate) {
    dailyQuotaDate = today;
    dailyLlmUsedCount = 0;
  }
  return {
    date: today,
    used: dailyLlmUsedCount,
    limit: maxQuota,
    remaining: Math.max(0, maxQuota - dailyLlmUsedCount)
  };
}

const OCR_WORKER_SCRIPT = path.join(ROOT_DIR, 'tools', 'ocr', 'ocr_worker.py');

/**
 * 统一规范化路径（Windows 盘符强制小写，消除 d: 与 D: 大小写分裂）
 */
function canonicalizePath(filePath) {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32'
    ? resolved.replace(/^[A-Za-z]:/, (m) => m.toLowerCase())
    : resolved;
}

/**
 * 大小写不敏感查询台账记录（兼容历史大写盘符记录）
 */
function findLedgerEntry(db, filePath) {
  const canonical = canonicalizePath(filePath);
  return db.prepare(`SELECT * FROM screenshot_ingest_ledger WHERE file_path = ? COLLATE NOCASE LIMIT 1`).get(canonical);
}

/**
 * 一次性去重并归一化历史盘符大小写分裂记录
 */
function deduplicateLedgerPaths(db) {
  try {
    const hasUpperDrive = db.prepare(`SELECT 1 FROM screenshot_ingest_ledger WHERE file_path GLOB '[A-Z]:*' LIMIT 1`).get();
    if (!hasUpperDrive) return;

    const rows = db.prepare(`SELECT id, file_path, status, processed_at FROM screenshot_ingest_ledger`).all();
    const statusRank = { processed: 5, ocr_ready: 4, skipped: 3, fallback: 2, failed: 1 };
    const bestByCanonical = new Map();

    for (const r of rows) {
      const canonical = canonicalizePath(r.file_path);
      const prev = bestByCanonical.get(canonical);
      if (!prev) {
        bestByCanonical.set(canonical, { ...r, canonical });
        continue;
      }
      const rankNew = statusRank[r.status] || 0;
      const rankPrev = statusRank[prev.status] || 0;
      if (rankNew > rankPrev || (rankNew === rankPrev && String(r.processed_at) > String(prev.processed_at))) {
        bestByCanonical.set(canonical, { ...r, canonical });
      }
    }

    const keepIds = new Set(Array.from(bestByCanonical.values()).map((v) => v.id));
    const delStmt = db.prepare(`DELETE FROM screenshot_ingest_ledger WHERE id = ?`);
    const updStmt = db.prepare(`UPDATE screenshot_ingest_ledger SET file_path = ? WHERE id = ?`);

    db.exec('BEGIN IMMEDIATE');
    try {
      for (const r of rows) {
        if (!keepIds.has(r.id)) {
          delStmt.run(r.id);
        }
      }
      for (const best of bestByCanonical.values()) {
        if (best.file_path !== best.canonical) {
          updStmt.run(best.canonical, best.id);
        }
      }
      db.exec('COMMIT');
    } catch (txErr) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      throw txErr;
    }
    const removedCount = rows.length - keepIds.size;
    if (removedCount > 0) {
      console.log(`[ScreenshotIngest] 已归一化盘符路径并清理 ${removedCount} 条重复台账记录`);
    }
  } catch (err) {
    console.warn('[ScreenshotIngest] 台账路径归一化清理警告:', err.message);
  }
}

/**
 * Initialize SQLite tracking ledger in memos.db
 */
export function initScreenshotIngestLedger(db) {
  const database = db || getMemosDB();
  database.exec(`
    CREATE TABLE IF NOT EXISTS screenshot_ingest_ledger (
      id TEXT PRIMARY KEY,
      file_path TEXT UNIQUE NOT NULL,
      file_name TEXT NOT NULL,
      app_type TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      mtime_ms INTEGER NOT NULL,
      memo_id TEXT,
      status TEXT NOT NULL,
      error_message TEXT,
      processed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ingest_ledger_filename ON screenshot_ingest_ledger(file_name);
    CREATE INDEX IF NOT EXISTS idx_ingest_ledger_status ON screenshot_ingest_ledger(status);
  `);

  // Migrate: ensure ocr_text column exists
  try {
    const tableInfo = database.prepare(`PRAGMA table_info(screenshot_ingest_ledger)`).all();
    const hasOcrText = tableInfo.some(col => col.name === 'ocr_text');
    if (!hasOcrText) {
      database.exec(`ALTER TABLE screenshot_ingest_ledger ADD COLUMN ocr_text TEXT DEFAULT ''`);
    }
  } catch (err) {
    console.error('[ScreenshotIngest] ocr_text column migration check error:', err.message);
  }

  deduplicateLedgerPaths(database);

  return database;
}

/**
 * Run RapidOCR locally via uv without consuming any LLM token quota
 */
export async function runLocalOCR(imageFilePath) {
  if (!fs.existsSync(imageFilePath)) {
    return { success: false, error: '文件不存在', fullText: '', lines: [] };
  }

  const venvPython = path.join(ROOT_DIR, '.venv', 'Scripts', 'python.exe');
  const pythonBin = fs.existsSync(venvPython) ? venvPython : 'python';
  const args = fs.existsSync(venvPython) 
    ? [OCR_WORKER_SCRIPT, imageFilePath]
    : ['run', '--with', 'rapidocr_onnxruntime', 'python', OCR_WORKER_SCRIPT, imageFilePath];
  const spawnCmd = fs.existsSync(venvPython) ? pythonBin : 'uv';

  return new Promise((resolve) => {
    try {
      const child = spawn(spawnCmd, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      if (child.pid) {
        try {
          os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
        } catch (_) {}
      }

      let stdout = '';
      let stderr = '';

      child.stdout.on('data', chunk => { stdout += chunk.toString('utf-8'); });
      child.stderr.on('data', chunk => { stderr += chunk.toString('utf-8'); });

      const timer = setTimeout(() => {
        try { child.kill(); } catch (_) {}
        resolve({ success: false, error: 'OCR 超时 (90s)', fullText: '', lines: [] });
      }, 90000);

      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0 && stdout.trim()) {
          try {
            const data = JSON.parse(stdout.trim());
            resolve(data);
          } catch (jsonErr) {
            resolve({ success: false, error: 'JSON解析失败: ' + stdout.slice(0, 100), fullText: '', lines: [] });
          }
        } else {
          resolve({ success: false, error: stderr.slice(0, 150) || `退出码: ${code}`, fullText: '', lines: [] });
        }
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ success: false, error: err.message, fullText: '', lines: [] });
      });
    } catch (err) {
      resolve({ success: false, error: err.message, fullText: '', lines: [] });
    }
  });
}

/**
 * Format raw OCR text into readable structured Markdown card
 */
export function buildOcrCardContent(fileName, appType, stats, ocrResult) {
  const sizeKb = stats ? Math.round(stats.size / 1024) : '未知';
  const mtimeStr = stats ? new Date(stats.mtimeMs).toLocaleString('zh-CN') : '未知';
  const rawText = (ocrResult?.fullText || '').trim();

  if (appType === 'mihon') {
    return `### 📖 文本与台词提取 (本地离线 OCR)
${rawText ? rawText.split('\n').filter(l => l.trim()).map(l => `> ${l.trim()}`).join('\n>\n') : '*（未在当前分镜中检测到清晰字符，原画已完整归档）*'}

### 🎨 画面与分镜状态
* **文件规格**：${sizeKb} KB，捕获时间：${mtimeStr}。
* **处理引擎**：RapidOCR (本地离线高精度)，待闲时 Quota 自动精修分镜赏析。`;
  } else {
    // 起点读书
    return `### 📖 书籍与章节信息 (本地离线 OCR)
* 截图来源：起点读书（${fileName}）

### 📌 重点书摘与文段
${rawText ? rawText.split('\n').filter(l => l.trim()).map(l => `> ${l.trim()}`).join('\n>\n') : '*（未在当前页面中检测到清晰文字，原画已完整归档）*'}

### 💡 语境解析状态
* **文件规格**：${sizeKb} KB，捕获时间：${mtimeStr}。
* **处理引擎**：RapidOCR (本地离线高精度)，待闲时 Quota 自动精修书摘脉络。`;
  }
}

/**
 * Zero-token app type classifier based on filename
 * Returns: 'mihon' | 'qidian' | 'skipped' | null
 */
export function detectAppType(fileName) {
  if (!fileName || typeof fileName !== 'string') return null;
  const lower = fileName.toLowerCase();

  // Extension check
  if (!/\.(jpe?g|png|webp)$/i.test(lower)) {
    return null;
  }

  if (lower.includes('app.mihon')) {
    return 'mihon';
  }
  if (lower.includes('com.qidian.qdreader')) {
    return 'qidian';
  }

  // Known other apps (e.g. com.tencent.mm, com.taobao.taobao, etc.)
  return 'skipped';
}

/**
 * Filter temporary/syncing files from Syncthing
 */
export function isIgnoredFile(fileName) {
  if (!fileName || typeof fileName !== 'string') return true;
  if (fileName.startsWith('.')) return true;
  if (fileName.endsWith('.tmp') || fileName.endsWith('.part')) return true;
  if (fileName.includes('.sync-conflict') || fileName.includes('.~syncthing')) return true;
  return false;
}

/**
 * System prompts for Manga and Novel extraction
 */
const SYSTEM_PROMPTS = {
  mihon: `你是一个专业的漫画与二次元视觉笔记架构师。
请针对用户提供的 Mihon 漫画截图，提取画面台词与深度分镜解析，并以清晰优美的 Markdown 格式输出：

### 📖 文本与台词提取
* 逐一提取画面中的角色对话气泡台词、内心独白与旁白。对话请使用 Markdown 引用语法（> ）。
* 若能识别角色名称或作品名，请明确标明。

### 🎨 画面与分镜分析
* 角色造型与神态（外貌、表情、服饰细节）。
* 分镜构图与视觉张力（Webtoon条漫构图、视角、戏剧反差槽点等）。

### 🎭 情绪基调
* 提炼该分镜的核心情绪（如：幽默吐槽、无奈、热血、感动、悬疑等）与情境氛围。

请直接输出上述 Markdown 内容，严禁输出任何标签(#tag)列表、正文底部总结或前言结语。`,

  qidian: `你是一个专业的网文深度阅读与书摘卡片整理专家。
请针对用户提供的起点读书（QDReader）截图，提取重点书摘与语境信息，并以清晰优美的 Markdown 格式输出：

### 📖 书籍与章节信息
* 识别界面顶部或底部的书名、作者、章节名（如果存在）。

### 📌 重点书摘与文段
* 提取截图中高亮划线金句、核心哲理段落或关键角色剧情对白。使用 Markdown 引用语法（> ）展示，确保文字与原文高度一致。

### 💡 语境解析与情节脉络
* 剖析该文段所处的情节背景、人物心境与戏剧冲突。
* 提炼其中的处世之道、修行感悟或语言张力。

请直接输出上述 Markdown 内容，严禁输出任何标签(#tag)列表、正文底部总结或前言结语。`
};

/**
 * Clean LLM response: strip code interpreter artifacts (e.g. from PIL import Image...) and markdown fences
 */
export function cleanLLMResponse(text) {
  if (!text || typeof text !== 'string') return '';
  let cleaned = text.trim();
  // Strip code interpreter prefixes
  cleaned = cleaned.replace(/^from\s+PIL\s+import\s+Image[\s\S]*?img\.size\s*/i, '');
  // Strip outer markdown code blocks if the whole response is wrapped in ```markdown
  if (cleaned.startsWith('```markdown') && cleaned.endsWith('```')) {
    cleaned = cleaned.slice(11, -3).trim();
  } else if (cleaned.startsWith('```') && cleaned.endsWith('```')) {
    cleaned = cleaned.slice(3, -3).trim();
  }
  return cleaned.trim();
}

/**
 * Detect if LLM response is a standard AI refusal / capability disclaimer
 */
export function isRefusalResponse(text) {
  if (!text || typeof text !== 'string') return true;
  const trimmed = text.trim();
  if (trimmed.length < 25) return true;
  const refusalPatterns = [
    /我只是(一个)?语言模型/i,
    /身为(一个)?语言模型/i,
    /我无法提供这方面的帮助/i,
    /请恕我爱莫能助/i,
    /超出了我的设计用途/i,
    /理解不了这个问题/i,
    /不能理解或回复/i,
    /无法协助处理/i,
    /I cannot fulfill this request/i,
    /I am a language model/i,
    /I'm sorry, but I can't/i
  ];
  return refusalPatterns.some(pat => pat.test(trimmed));
}

/**
 * Call multimodal LLM exclusively via Gemini Web Reverse Proxy (Port 8300):
 * - 10-account pool automatic rotation & zero headless browser overhead
 * - Completely avoids consuming Google AI Studio (7860) quota
 * - Strictly forbids calling ChatGPT2API (Port 3000) or any GPT models
 */
async function callMultimodalLLM({ imageBase64, mimeType, appType, filename }) {
  const config = loadConfig();
  const resolvedTarget = await resolveLlmTarget(config);
  const proxyUrl = resolvedTarget.url;
  const apiKey = resolvedTarget.apiKey;
  const model = resolvedTarget.model;

  const systemPrompt = SYSTEM_PROMPTS[appType] || SYSTEM_PROMPTS.mihon;
  const userTextPrompt = appType === 'mihon'
    ? `请分析这张 Mihon 漫画截图（文件名: ${filename}），提取台词、分镜画面、情绪基调与标签。`
    : `请分析这张起点读书截图（文件名: ${filename}），提取重点书摘、章节语境与标签。`;

  const dataUrl = `data:${mimeType};base64,${imageBase64}`;

  try {
    const res = await fetch(proxyUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: [
              { type: 'text', text: userTextPrompt },
              { type: 'image_url', image_url: { url: dataUrl } }
            ]
          }
        ]
      }),
      signal: AbortSignal.timeout(60000)
    });

    if (!res.ok) {
      const errorText = await res.text().catch(() => '');
      throw new Error(`GeminiProxy (8300) HTTP ${res.status}: ${errorText.slice(0, 150)}`);
    }

    const json = await res.json();
    if (json.error) {
      const errStr = typeof json.error === 'string' ? json.error : JSON.stringify(json.error);
      throw new Error(errStr);
    }

    const rawContent = json.choices?.[0]?.message?.content;
    if (rawContent && rawContent.trim()) {
      const cleanContent = cleanLLMResponse(rawContent);
      if (isRefusalResponse(cleanContent)) {
        console.warn(`[ScreenshotIngest] ⚠️ GeminiProxy 触发安全策略/拒答: "${cleanContent.slice(0, 60)}"`);
        throw new Error(`Model refusal: ${cleanContent.slice(0, 60)}`);
      }
      return { content: cleanContent, provider: `gemini-proxy (${model})` };
    }

    throw new Error('GeminiProxy (8300) 返回空回复');
  } catch (err) {
    console.warn(`[ScreenshotIngest] ⚠️ 8300 多模态精修异常: ${err.message}`);
    throw err;
  }
}

/**
 * Honest, non-cheating fallback card generator when all AI services are offline
 */
export function generateFallbackAnalysis(fileName, appType, stats = null) {
  const sizeKb = stats ? Math.round(stats.size / 1024) : '未知';
  const mtimeStr = stats ? new Date(stats.mtimeMs).toLocaleString('zh-CN') : '未知';

  if (appType === 'mihon') {
    return `### 📖 文本与台词提取
* 自动排队摄取自 Mihon 漫画截图（${fileName}）。
* 本地多模态 AI 引擎暂未返回结果，原画已完整存盘归档。

### 🎨 画面与分镜分析
* **文件规格**：${sizeKb} KB，捕获时间：${mtimeStr}。
* **画面状态**：条漫原画附件已归档至脉冲媒体库。

### 🎭 情绪基调
* 动漫视觉剧情定格（待模型补偿解析）。`;
  } else {
    return `### 📖 书籍与章节信息
* 自动排队摄取自起点读书（${fileName}）。
* 本地多模态 AI 引擎暂未返回结果，原画已完整存盘归档。

### 📌 重点书摘与文段
* **文件规格**：${sizeKb} KB，捕获时间：${mtimeStr}。
* **正文状态**：移动端阅读界面截图已归档至脉冲媒体库。

### 💡 语境解析与情节脉络
* 网文重点段落纪要（待模型补偿解析）。`;
  }
}

/**
 * Validate whether a name is an invalid work/book title (e.g. chapter title, sentence, or platform name)
 */
export function isInvalidWorkOrChapterTitle(name = '') {
  if (!name || typeof name !== 'string') return true;
  const s = name.trim().replace(/^#+/, '').replace(/^※\s*/, '').trim();
  if (!s || s.length < 2 || s.length > 25) return true;
  // Chapter markers e.g. 第x章, 第x话, 卷x, 节x, 回x, （上/中/下）
  if (/^(第\s*\d+\s*[章回节卷集话篇部幕]|第\s*[一二三四五六七八九十百千万\d]+\s*[章回节卷集话篇部幕])/i.test(s)) return true;
  if (/[（\(][上中下续完终0-9]+[）\)]$/.test(s)) return true;
  // Punctuation indicating a full sentence or dialogue rather than a title
  if (/[…\.!！\?？,，;；:："“'”‘\s]/.test(s)) return true;
  // Platform names should never be titles/entities
  const lower = s.toLowerCase();
  if (['起点', '起点读书', 'mihon', '微信', '知乎', 'b站', 'bilibili'].includes(lower)) return true;
  return false;
}

/**
 * Extract initial tags and category from LLM Markdown analysis
 * Enforces:
 * 1. Default to 2-level clean categories (根源 / 网文, 根源 / 漫画)
 * 2. Purge platform names from tags (#起点读书, #Mihon eliminated - kept in source_ref only)
 * 3. Gate work titles with isInvalidWorkOrChapterTitle to prevent chapters leaking into taxonomy
 */
function extractTagsAndCategory(analysisText, appType) {
  const tags = appType === 'mihon' ? ['#漫画摘录'] : ['#书摘'];
  let category = appType === 'mihon' ? '根源 / 漫画' : '根源 / 网文';

  // Extract work title from book/work info section if detected
  if (appType === 'qidian') {
    const bookMatch = analysisText.match(/(?:书名|作品)[：:]\s*([《<]?)([^》>\n\r*]+)([》>]?)/i) ||
                      analysisText.match(/《([^》\n\r]{2,30})》/);
    if (bookMatch && (bookMatch[2] || bookMatch[1])) {
      const rawTitle = (bookMatch[2] || bookMatch[1]).trim().replace(/[《》]/g, '');
      if (rawTitle && rawTitle !== '未知' && !isInvalidWorkOrChapterTitle(rawTitle)) {
        category = `根源 / 网文 / ${rawTitle}`;
      }
    }
  } else if (appType === 'mihon') {
    const mangaMatch = analysisText.match(/(?:漫画|作品|番剧)[：:]\s*([《<]?)([^》>\n\r*]+)([》>]?)/i) ||
                       analysisText.match(/《([^》\n\r]{2,30})》/);
    if (mangaMatch && (mangaMatch[2] || mangaMatch[1])) {
      const rawTitle = (mangaMatch[2] || mangaMatch[1]).trim().replace(/[《》]/g, '');
      if (rawTitle && rawTitle !== '未知' && !isInvalidWorkOrChapterTitle(rawTitle)) {
        category = `根源 / 漫画 / ${rawTitle}`;
      }
    }
  }

  return {
    tags: Array.from(new Set(tags)),
    category
  };
}

/**
 * Process a single capture file end-to-end
 */
export async function processSingleCapture(filePath, options = {}) {
  const db = initScreenshotIngestLedger();
  const normalizedPath = canonicalizePath(filePath);
  const fileName = path.basename(filePath);

  if (!fs.existsSync(normalizedPath)) {
    return { success: false, error: `文件不存在: ${filePath}` };
  }

  const stats = fs.statSync(normalizedPath);
  if (stats.size === 0) {
    return { success: false, skipped: true, reason: 'empty_file' };
  }

  // 1. Zero-token app classifier
  const appType = detectAppType(fileName);
  if (!appType) {
    return { success: false, skipped: true, reason: 'unsupported_extension' };
  }

  if (appType === 'skipped') {
    // Record skipped non-target app screenshot in ledger to avoid redundant re-scanning
    const ledgerId = 'ingest_skip_' + crypto.createHash('md5').update(normalizedPath).digest('hex').slice(0, 10);
    try {
      db.prepare(`
        INSERT OR IGNORE INTO screenshot_ingest_ledger
        (id, file_path, file_name, app_type, file_size, mtime_ms, memo_id, status, error_message, processed_at)
        VALUES (?, ?, ?, 'skipped', ?, ?, null, 'skipped', 'Non-target app screenshot', ?)
      `).run(ledgerId, normalizedPath, fileName, stats.size, Math.floor(stats.mtimeMs), new Date().toISOString());
    } catch (_) {}
    return { success: true, skipped: true, reason: 'non_target_app' };
  }

  // 2. Check if already processed in ledger (case-insensitive on Windows path, skip if already processed or ocr_ready)
  const existing = findLedgerEntry(db, normalizedPath);
  if (existing && (existing.status === 'processed' || existing.status === 'ocr_ready') && !options.force) {
    return { success: true, skipped: true, reason: 'already_processed', memoId: existing.memo_id, status: existing.status };
  }

  console.log(`[ScreenshotIngest] 📥 开始处理截图 [${appType.toUpperCase()}]: ${fileName} (${Math.round(stats.size / 1024)} KB)`);

  try {
    // 3. Copy image to memo attachments directory (avoiding redundant overwrites)
    const uploadFileName = `capture_${fileName}`;
    const uploadFilePath = path.join(UPLOADS_DIR, uploadFileName);
    if (!fs.existsSync(uploadFilePath) || fs.statSync(uploadFilePath).size !== stats.size) {
      fs.copyFileSync(normalizedPath, uploadFilePath);
    }
    const publicUrl = `/api/memos/uploads/${uploadFileName}`;

    // 4. Run Local Offline OCR (RapidOCR) - Zero Token Cost, Zero HTTP Request
    const ocrResult = await runLocalOCR(uploadFilePath);
    const ocrText = (ocrResult?.fullText || '').trim();
    if (ocrResult.success) {
      console.log(`[ScreenshotIngest] ⚡ 本地 OCR 提取完成: ${fileName} (${ocrResult.lineCount} 行, 耗时 ${ocrResult.elapseSec}s)`);
    } else {
      console.warn(`[ScreenshotIngest] ⚠️ 本地 OCR 警告 (${fileName}): ${ocrResult.error}`);
    }

    // 5. Build structured Markdown card using local OCR text
    const analysisMarkdown = buildOcrCardContent(fileName, appType, stats, ocrResult);
    const providerUsed = 'rapidocr';

    // 6. Extract structured tags & category
    const { tags, category } = extractTagsAndCategory(analysisMarkdown, appType);

    // 7. Final clean card content
    const finalContent = analysisMarkdown.trim();

    // 8. Insert into memos.db
    const sourceRef = {
      source: appType,
      originalFile: fileName,
      provider: providerUsed,
      ingestedAt: new Date().toISOString()
    };

    const memo = await createMemo({
      content: finalContent,
      category,
      tags,
      images: [publicUrl],
      sourceRef,
      autoTag: false
    });

    // 9. Update tracking ledger (status: ocr_ready means ingested via OCR, awaiting gentle idle refinement)
    const ledgerId = 'ingest_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex');
    const finalStatus = 'ocr_ready';
    db.prepare(`
      INSERT OR REPLACE INTO screenshot_ingest_ledger
      (id, file_path, file_name, app_type, file_size, mtime_ms, memo_id, status, error_message, processed_at, ocr_text)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, null, ?, ?)
    `).run(
      ledgerId,
      normalizedPath,
      fileName,
      appType,
      stats.size,
      Math.floor(stats.mtimeMs),
      memo.id,
      finalStatus,
      new Date().toISOString(),
      ocrText
    );

    const logMsg = `📸 自动入库新[${appType === 'mihon' ? '漫画' : '书摘'}]闪念: ${memo.id} (${fileName}) [${providerUsed}]`;
    console.log(`[ScreenshotIngest] ✅ ${logMsg}`);
    try {
      stateManager.addLog('success', logMsg);
    } catch (_) {}

    return {
      success: true,
      memo,
      ledgerId,
      appType,
      provider: providerUsed,
      publicUrl
    };
  } catch (err) {
    console.error(`[ScreenshotIngest] ❌ 处理截图失败 (${fileName}):`, err.message);

    // Record failure in ledger
    const ledgerId = 'ingest_err_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex');
    try {
      db.prepare(`
        INSERT OR REPLACE INTO screenshot_ingest_ledger
        (id, file_path, file_name, app_type, file_size, mtime_ms, memo_id, status, error_message, processed_at)
        VALUES (?, ?, ?, ?, ?, ?, null, 'failed', ?, ?)
      `).run(
        ledgerId,
        normalizedPath,
        fileName,
        appType,
        stats.size,
        Math.floor(stats.mtimeMs),
        err.message,
        new Date().toISOString()
      );
    } catch (_) {}

    return {
      success: false,
      error: err.message
    };
  }
}

/**
 * Sequential queue runner to avoid overwhelming local LLM proxy
 */
async function processQueue() {
  if (isProcessingQueue) return;
  isProcessingQueue = true;

  try {
    while (pendingQueue.length > 0) {
      const item = pendingQueue.shift();
      if (!item) continue;

      // Small debounce delay before reading file (ensure Syncthing finished writing)
      await new Promise(r => setTimeout(r, 1000));

      try {
        await processSingleCapture(item.filePath, item.options);
      } catch (err) {
        console.error('[ScreenshotIngest] 队列处理单项错误:', err.message);
      }

      // Gentle breather between sequential LLM calls
      if (pendingQueue.length > 0) {
        await new Promise(r => setTimeout(r, 1200));
      }
    }
  } finally {
    isProcessingQueue = false;
  }
}

/**
 * Enqueue a file for ingestion
 */
export function enqueueCapture(filePath, options = {}) {
  const normalized = path.resolve(filePath);
  if (pendingQueue.some(item => item.filePath === normalized)) {
    return;
  }
  pendingQueue.push({ filePath: normalized, options });
  processQueue().catch(err => console.error('[ScreenshotIngest] Queue loop err:', err));
}

/**
 * Scan incoming captures directory
 */
export function scanIncomingCaptures(options = {}) {
  const config = loadConfig();
  const capturesRoot = config.screenshotIngest?.capturesDir
    ? path.resolve(ROOT_DIR, config.screenshotIngest.capturesDir)
    : DEFAULT_CAPTURES_DIR;

  if (!fs.existsSync(capturesRoot)) {
    console.warn(`[ScreenshotIngest] 目录不存在: ${capturesRoot}`);
    return [];
  }

  const subdirs = config.screenshotIngest?.watchSubdirs || ['e', 'q'];
  const targetDirs = [capturesRoot];
  for (const sub of subdirs) {
    const fullSub = path.join(capturesRoot, sub);
    if (fs.existsSync(fullSub)) {
      targetDirs.push(fullSub);
    }
  }

  const candidates = [];
  const db = initScreenshotIngestLedger();

  for (const dir of targetDirs) {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        const fname = ent.name;
        if (isIgnoredFile(fname)) continue;

        const appType = detectAppType(fname);
        if (!appType || appType === 'skipped') continue;

        const fullPath = canonicalizePath(path.join(dir, fname));
        const stats = fs.statSync(fullPath);
        if (stats.size === 0) continue;

        // Check ledger (case-insensitive path)
        const row = findLedgerEntry(db, fullPath);
        if (!row || (options.includeFailed && (row.status === 'failed' || row.status === 'fallback'))) {
          candidates.push({
            filePath: fullPath,
            fileName: fname,
            appType,
            mtimeMs: stats.mtimeMs,
            size: stats.size
          });
        }
      }
    } catch (err) {
      console.warn(`[ScreenshotIngest] 读取目录失败 (${dir}):`, err.message);
    }
  }

  // Sort by newest first
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  if (options.limit && options.limit > 0) {
    return candidates.slice(0, options.limit);
  }

  return candidates;
}

/**
 * Get current ledger statistics
 */
export function getIngestLedgerStats() {
  const db = initScreenshotIngestLedger();
  const config = loadConfig();
  const maxQuota = config.screenshotIngest?.dailyLlmQuota || 20;
  const quota = getLlmQuotaStatus(maxQuota);

  const total = db.prepare(`SELECT count(*) as count FROM screenshot_ingest_ledger`).get()?.count || 0;
  const processed = db.prepare(`SELECT count(*) as count FROM screenshot_ingest_ledger WHERE status = 'processed'`).get()?.count || 0;
  const ocrReady = db.prepare(`SELECT count(*) as count FROM screenshot_ingest_ledger WHERE status = 'ocr_ready'`).get()?.count || 0;
  const fallback = db.prepare(`SELECT count(*) as count FROM screenshot_ingest_ledger WHERE status = 'fallback'`).get()?.count || 0;
  const skipped = db.prepare(`SELECT count(*) as count FROM screenshot_ingest_ledger WHERE status = 'skipped'`).get()?.count || 0;
  const failed = db.prepare(`SELECT count(*) as count FROM screenshot_ingest_ledger WHERE status = 'failed'`).get()?.count || 0;
  const recent = db.prepare(`
    SELECT * FROM screenshot_ingest_ledger 
    WHERE status IN ('processed', 'ocr_ready', 'fallback')
    ORDER BY processed_at DESC 
    LIMIT 10
  `).all();

  return {
    total,
    processed,
    ocrReady,
    fallback,
    skipped,
    failed,
    queueLength: pendingQueue.length,
    isProcessing: isProcessingQueue,
    quota,
    recent
  };
}

/**
 * Gently refine existing OCR-ingested cards in background using spare daily LLM quota
 * Updates the existing memo inplace without creating redundant duplicate cards!
 */
export async function autoRefinePendingCaptures(limit = 2) {
  const config = loadConfig();
  if (config.screenshotIngest?.enableAutoRefine === false) {
    return 0;
  }

  // 1. System load gating: only proceed when CPU & RAM are idle and no heavy 3D apps running
  try {
    const sysLoad = await getSystemLoadStatus();
    if (!sysLoad.isAvailable) {
      // Quietly skip without spamming console
      return 0;
    }
  } catch (_) {}

  const maxDailyQuota = config.screenshotIngest?.dailyLlmQuota || 20;
  if (!canConsumeLlmQuota(maxDailyQuota)) {
    return 0; // Exceeded today's gentle quota
  }

  const db = initScreenshotIngestLedger();
  // Find cards in 'ocr_ready' or legacy 'fallback' status that have not yet undergone multimodal refinement
  const pendingRows = db.prepare(`
    SELECT * FROM screenshot_ingest_ledger
    WHERE status IN ('ocr_ready', 'fallback') AND memo_id IS NOT NULL
    ORDER BY mtime_ms DESC
    LIMIT ?
  `).all(limit);

  if (pendingRows.length === 0) return 0;

  let refinedCount = 0;
  for (const row of pendingRows) {
    if (!canConsumeLlmQuota(maxDailyQuota)) break;

    const uploadFilePath = path.join(UPLOADS_DIR, `capture_${row.file_name}`);
    const filePath = fs.existsSync(uploadFilePath) ? uploadFilePath : row.file_path;
    if (!fs.existsSync(filePath)) continue;

    try {
      const ext = path.extname(row.file_name).toLowerCase().replace('.', '') || 'jpg';
      const mimeType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      const imageBase64 = fs.readFileSync(filePath).toString('base64');

      console.log(`[ScreenshotIngest] 🎨 正在利用闲时配额精修卡片 [${row.memo_id}] (${row.file_name})...`);
      const llmResult = await callMultimodalLLM({
        imageBase64,
        mimeType,
        appType: row.app_type,
        filename: row.file_name
      });

      if (llmResult?.content && !isRefusalResponse(llmResult.content)) {
        recordLlmQuotaUsage();
        const { tags, category } = extractTagsAndCategory(llmResult.content, row.app_type);
        
        // Merge OCR raw text preservation if needed, or upgrade cleanly
        updateMemo(row.memo_id, {
          content: llmResult.content.trim(),
          category,
          tags
        });

        db.prepare(`
          UPDATE screenshot_ingest_ledger
          SET status = 'processed', error_message = null, processed_at = ?
          WHERE id = ?
        `).run(new Date().toISOString(), row.id);

        console.log(`[ScreenshotIngest] ✨ 闲时精修成功: 卡片 [${row.memo_id}] 已升级为 [${llmResult.provider}] 深度赏析 (今日配额已用: ${getLlmQuotaStatus(maxDailyQuota).used}/${maxDailyQuota})`);
        refinedCount++;
      } else {
        console.warn(`[ScreenshotIngest] ⚠️ 卡片 [${row.memo_id}] 触发模型拒答或无效内容，保留原卡片不覆盖`);
        db.prepare(`
          UPDATE screenshot_ingest_ledger
          SET status = 'refused_keep_ocr', error_message = 'Upstream LLM refusal; preserved original text', processed_at = ?
          WHERE id = ?
        `).run(new Date().toISOString(), row.id);
      }
    } catch (err) {
      console.warn(`[ScreenshotIngest] 闲时精修跳过 (${row.file_name}): ${err.message}`);
      break; // Pause if upstream LLM is busy or rate-limited
    }
  }

  return refinedCount;
}

// Keep backwards-compatible alias
export const reprocessFallbackCaptures = autoRefinePendingCaptures;

/**
 * Start the automated screenshot ingestion daemon
 */
export function startScreenshotIngest() {
  if (isIngestRunning) return;
  isIngestRunning = true;

  initScreenshotIngestLedger();
  const config = loadConfig();
  const capturesRoot = config.screenshotIngest?.capturesDir
    ? path.resolve(ROOT_DIR, config.screenshotIngest.capturesDir)
    : DEFAULT_CAPTURES_DIR;

  console.log(`[ScreenshotIngest] 🚀 手机截图全自动摄取与AI分析引擎已就绪`);
  console.log(`[ScreenshotIngest] 📂 监听目录: ${capturesRoot}`);

  if (!fs.existsSync(capturesRoot)) {
    try {
      fs.mkdirSync(capturesRoot, { recursive: true });
    } catch (_) {}
  }

  // 1. Setup filesystem watcher (real-time arrival detection)
  try {
    watcherInstance = fs.watch(capturesRoot, { recursive: true }, (eventType, filename) => {
      if (!filename) return;
      const baseName = path.basename(filename);
      if (isIgnoredFile(baseName)) return;

      const appType = detectAppType(baseName);
      if (appType !== 'mihon' && appType !== 'qidian') return;

      const fullPath = path.resolve(capturesRoot, filename);
      if (fs.existsSync(fullPath)) {
        try {
          const stats = fs.statSync(fullPath);
          if (stats.size > 0) {
            const db = initScreenshotIngestLedger();
            const existing = db.prepare(`SELECT status FROM screenshot_ingest_ledger WHERE file_path = ?`).get(fullPath);
            if (!existing || (existing.status !== 'processed' && existing.status !== 'ocr_ready')) {
              enqueueCapture(fullPath);
            }
          }
        } catch (_) {}
      }
    });

    watcherInstance.on('error', (err) => {
      console.warn('[ScreenshotIngest] Watcher warning:', err.message);
    });
  } catch (watchErr) {
    console.warn('[ScreenshotIngest] fs.watch recursive 启动失败，依赖定时轮询:', watchErr.message);
  }

  // 2. Periodic poll ticker (process incoming un-ingested files & gently auto-refine pending OCR cards)
  const pollIntervalMs = (config.screenshotIngest?.pollIntervalSeconds || 30) * 1000;
  pollTimerInstance = setInterval(async () => {
    try {
      const uningested = scanIncomingCaptures({ limit: 5 });
      for (const item of uningested) {
        enqueueCapture(item.filePath);
      }
      // If queue is idle and not busy, run gentle background refinement using daily quota
      if (pendingQueue.length === 0 && !isProcessingQueue) {
        await autoRefinePendingCaptures(1);
      }
    } catch (err) {
      console.warn('[ScreenshotIngest] 定时扫描错误:', err.message);
    }
  }, pollIntervalMs);

  // Immediate sweep for captures synced while system was offline/asleep
  setTimeout(() => {
    try {
      const backlog = scanIncomingCaptures({ limit: 10 });
      if (backlog.length > 0) {
        console.log(`[ScreenshotIngest] 启动巡检发现 ${backlog.length} 张待入库截屏，加入队列...`);
        for (const item of backlog) {
          enqueueCapture(item.filePath);
        }
      }
    } catch (err) {
      console.warn('[ScreenshotIngest] 初始扫描异常:', err.message);
    }
  }, 2500);

  try {
    stateManager.addLog('success', '📸 手机截图智能入库守护引擎已随脉冲服务成功绑定启动');
  } catch (_) {}
}

/**
 * Stop the screenshot ingestion daemon
 */
export function stopScreenshotIngest() {
  isIngestRunning = false;
  if (watcherInstance) {
    try {
      watcherInstance.close();
    } catch (_) {}
    watcherInstance = null;
  }
  if (pollTimerInstance) {
    clearInterval(pollTimerInstance);
    pollTimerInstance = null;
  }
  console.log('[ScreenshotIngest] 手机截图智能入库守护进程已安全释放');
}

// Standalone CLI runner if executed directly
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  const args = process.argv.slice(2);
  const fileArgIdx = args.indexOf('--file');

  if (fileArgIdx !== -1 && args[fileArgIdx + 1]) {
    const targetFile = args[fileArgIdx + 1];
    console.log(`[CLI] 单文件处理模式: ${targetFile}`);
    processSingleCapture(targetFile, { force: true })
      .then(res => {
        console.log('[CLI] 处理结果:', JSON.stringify(res, null, 2));
        setTimeout(() => process.exit(res.success ? 0 : 1), 2000);
      })
      .catch(err => {
        console.error('[CLI] 处理失败:', err);
        setTimeout(() => process.exit(1), 1000);
      });
  } else if (args.includes('--scan')) {
    console.log('[CLI] 扫描新捕获文件...');
    const list = scanIncomingCaptures({ limit: 10 });
    console.log(`[CLI] 发现待入库候选: ${list.length} 个`);
    console.log(list);
    process.exit(0);
  } else if (args.includes('--stats')) {
    console.log('[CLI] 当前入库台账状态:');
    console.log(JSON.stringify(getIngestLedgerStats(), null, 2));
    process.exit(0);
  } else {
    console.log('[CLI] 启动常驻截图摄取守护进程...');
    startScreenshotIngest();
    process.on('SIGINT', () => {
      stopScreenshotIngest();
      process.exit(0);
    });
  }
}
