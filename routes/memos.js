import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import {
  getMemos,
  getMemoById,
  getMemosDB,
  createMemo,
  updateMemo,
  deleteMemo,
  togglePinMemo,
  getTaxonomy,
  saveTaxonomy,
  aiTagMemo,
  getEntities,
  upsertEntity,
  rebuildAllEntities,
  getMemoInsights
} from '../services/memoEngine.js';
import { runLocalOCR } from '../daemons/screenshotIngestDaemon.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UPLOADS_DIR = path.join(__dirname, '..', 'data', 'memos', 'uploads');

if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const router = express.Router();

// Static serve for uploaded memo assets
router.use('/uploads', express.static(UPLOADS_DIR, {
  maxAge: '7d',
  etag: true
}));

/**
 * GET /api/memos - List memos with filters
 */
router.get('/', (req, res) => {
  try {
    const { tag, category, search, entity, perspective = 'all', provenance = '', limit = 100, offset = 0 } = req.query;
    const memos = getMemos({ tag, category, search, entity, perspective, provenance, limit, offset });
    const db = getMemosDB();
    const allCount = db.prepare('SELECT count(*) as c FROM memos').get().c;
    const capturesCount = db.prepare("SELECT count(*) as c FROM memos WHERE provenance = 'capture'").get().c;
    const thoughtsAiCount = db.prepare("SELECT count(*) as c FROM memos WHERE provenance = 'ai'").get().c;
    const thoughtsHumanCount = db.prepare("SELECT count(*) as c FROM memos WHERE provenance = 'human'").get().c;
    const thoughtsCount = thoughtsHumanCount + thoughtsAiCount;

    res.json({
      success: true,
      count: memos.length,
      counts: {
        all: allCount,
        thoughts: thoughtsCount,
        thoughtsHuman: thoughtsHumanCount,
        thoughtsAi: thoughtsAiCount,
        captures: capturesCount
      },
      memos
    });
  } catch (err) {
    console.error('[API /memos GET Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/memos - Create a new memo
 */
router.post('/', async (req, res) => {
  try {
    const { content, category, tags, images, sourceRef, autoTag, provenance } = req.body;
    if (!content || !content.trim()) {
      return res.status(400).json({ success: false, error: '内容不能为空' });
    }
    const memo = await createMemo({
      content: content.trim(),
      category,
      tags: tags || [],
      images: images || [],
      sourceRef,
      autoTag: Boolean(autoTag),
      provenance
    });
    res.json({ success: true, memo });
  } catch (err) {
    console.error('[API /memos POST Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/memos/insights - Global cognitive insights and epistemic projection
 */
router.get('/insights', (req, res) => {
  try {
    const insights = getMemoInsights();
    res.json({ success: true, insights });
  } catch (err) {
    console.error('[API /memos/insights GET Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/memos/taxonomy - Get taxonomy schema & tree
 */
router.get('/taxonomy', (req, res) => {
  try {
    const taxonomy = getTaxonomy();
    res.json({ success: true, taxonomy });
  } catch (err) {
    console.error('[API /memos/taxonomy GET Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * PUT /api/memos/taxonomy - Save updated markdown taxonomy
 */
router.put('/taxonomy', (req, res) => {
  try {
    const { markdownDef } = req.body;
    if (!markdownDef || typeof markdownDef !== 'string') {
      return res.status(400).json({ success: false, error: 'Markdown 内容不能为空' });
    }
    const saved = saveTaxonomy(markdownDef);
    res.json({ success: true, taxonomy: saved });
  } catch (err) {
    console.error('[API /memos/taxonomy PUT Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/memos/entities - Get AI autonomous entity ledger grouped by category
 */
router.get('/entities', (req, res) => {
  try {
    const entities = getEntities();
    res.json({ success: true, entities });
  } catch (err) {
    console.error('[API /memos/entities GET Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/memos/entities/rebuild - Rebuild entities from existing memos using AI
 */
router.post('/entities/rebuild', async (req, res) => {
  try {
    const entities = await rebuildAllEntities();
    res.json({ success: true, entities });
  } catch (err) {
    console.error('[API /memos/entities/rebuild Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/memos/ai-tag - Real-time AI classification & auto-tagging
 */
router.post('/ai-tag', async (req, res) => {
  try {
    const { content, existingTags, images } = req.body;
    if ((!content || !content.trim()) && (!images || images.length === 0)) {
      return res.status(400).json({ success: false, error: '请提供待打标的内容或图片' });
    }
    const result = await aiTagMemo({ content: content || '', existingTags, images });
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('[API /memos/ai-tag Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/memos/upload - Upload an image (base64)
 */
router.post('/upload', (req, res) => {
  try {
    const { dataUrl, filename = 'image.png' } = req.body;
    if (!dataUrl || !dataUrl.includes('base64,')) {
      return res.status(400).json({ success: false, error: '无效的 Base64 图片数据' });
    }

    const matches = dataUrl.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
    if (!matches || matches.length !== 3) {
      return res.status(400).json({ success: false, error: '图片格式解析失败' });
    }

    const mime = matches[1];
    const buffer = Buffer.from(matches[2], 'base64');
    const ext = mime.split('/')[1] || 'png';
    const hash = crypto.createHash('md5').update(buffer).digest('hex').slice(0, 10);
    const saveName = `memo_${Date.now()}_${hash}.${ext}`;
    const filePath = path.join(UPLOADS_DIR, saveName);

    fs.writeFileSync(filePath, buffer);
    const publicUrl = `/api/memos/uploads/${saveName}`;

    res.json({ success: true, url: publicUrl, filename: saveName });
  } catch (err) {
    console.error('[API /memos/upload Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/memos/ocr - Run local RapidOCR on an uploaded memo image
 */
router.post('/ocr', async (req, res) => {
  try {
    const { filename, url } = req.body;
    const targetFile = filename || (url ? path.basename(url) : '');
    if (!targetFile) {
      return res.status(400).json({ success: false, error: '缺少图片文件名或路径' });
    }
    const safeName = path.basename(targetFile);
    const filePath = path.join(UPLOADS_DIR, safeName);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ success: false, error: '图片文件不存在' });
    }

    const ocrResult = await runLocalOCR(filePath);
    res.json({
      success: ocrResult.success,
      fullText: (ocrResult.fullText || '').trim(),
      lineCount: ocrResult.lineCount || 0,
      elapseSec: ocrResult.elapseSec || 0,
      error: ocrResult.error || null
    });
  } catch (err) {
    console.error('[API /memos/ocr Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/memos/ingest-stats - Get screenshot ingestion ledger statistics
 */
router.get('/ingest-stats', async (req, res) => {
  try {
    const { getIngestLedgerStats } = await import('../daemons/screenshotIngestDaemon.js');
    const stats = getIngestLedgerStats();
    res.json({ success: true, stats });
  } catch (err) {
    console.error('[API /memos/ingest-stats Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/memos/ingest-scan - Scan captures or trigger single capture ingestion
 */
router.post('/ingest-scan', async (req, res) => {
  try {
    const { scanIncomingCaptures, processSingleCapture } = await import('../daemons/screenshotIngestDaemon.js');
    const { file, limit = 5 } = req.body || {};
    if (file) {
      const result = await processSingleCapture(file, { force: true });
      return res.json({ success: true, result });
    }
    const candidates = scanIncomingCaptures({ limit: Number(limit) });
    res.json({ success: true, count: candidates.length, candidates });
  } catch (err) {
    console.error('[API /memos/ingest-scan Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/memos/:id - Get single memo by ID
 */
router.get('/:id', (req, res) => {
  try {
    const memo = getMemoById(req.params.id);
    if (!memo) {
      return res.status(404).json({ success: false, error: '未找到指定闪念' });
    }
    res.json({ success: true, memo });
  } catch (err) {
    console.error('[API /memos/:id GET Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * PUT /api/memos/:id - Update existing memo
 */
router.put('/:id', (req, res) => {
  try {
    const { content, category, tags, images, pinned, provenance } = req.body;
    const updated = updateMemo(req.params.id, { content, category, tags, images, pinned, provenance });
    if (!updated) {
      return res.status(404).json({ success: false, error: '未找到指定闪念' });
    }
    res.json({ success: true, memo: updated });
  } catch (err) {
    console.error('[API /memos/:id PUT Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * DELETE /api/memos/:id - Delete memo
 */
router.delete('/:id', (req, res) => {
  try {
    deleteMemo(req.params.id);
    res.json({ success: true });
  } catch (err) {
    console.error('[API /memos/:id DELETE Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/memos/:id/pin - Toggle pinned status
 */
router.post('/:id/pin', (req, res) => {
  try {
    const result = togglePinMemo(req.params.id);
    if (!result) {
      return res.status(404).json({ success: false, error: '未找到指定闪念' });
    }
    res.json({ success: true, id: result.id, pinned: result.pinned, memo: result.memo });
  } catch (err) {
    console.error('[API /memos/:id/pin Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
