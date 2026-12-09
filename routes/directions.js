import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import {
  listDirections,
  getDirection,
  createDirection,
  updateDirection,
  deleteDirection,
  reorderDirection,
  getDirectionContext,
  getDocumentsByDirection,
  getDocument,
  createDocument,
  updateDocument,
  deleteDocument,
  reorderDocument,
  createTodoForDirection,
  linkItemToDirection,
  unlinkItemFromDirection,
  searchItemsForLinking
} from '../services/directionEngine.js';
import {
  getNotesByDirection,
  createDirectionNote,
  updateDirectionNote,
  deleteDirectionNote,
  promoteNoteToMemo
} from '../services/directionNotesEngine.js';
import { getTodos } from '../services/todoEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UPLOADS_DIR = path.join(__dirname, '..', 'data', 'directions', 'uploads');

if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const router = express.Router();
const respondError = (res, error, status = 400) => {
  console.error('[Directions API Error]:', error);
  res.status(status).json({ success: false, error: error.message });
};

// Static serve for uploaded direction assets (images, screenshots)
router.use('/uploads', express.static(UPLOADS_DIR, {
  maxAge: '7d',
  etag: true
}));

/**
 * POST /api/directions/upload - Upload an image or attachment (base64)
 */
router.post('/upload', (req, res) => {
  try {
    const { dataUrl, filename = 'direction_image.png' } = req.body;
    if (!dataUrl || !dataUrl.includes('base64,')) {
      return res.status(400).json({ success: false, error: '无效的 Base64 文件数据' });
    }

    const matches = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!matches || matches.length !== 3) {
      return res.status(400).json({ success: false, error: '文件格式解析失败' });
    }

    const mime = matches[1];
    const buffer = Buffer.from(matches[2], 'base64');
    const isImage = mime.startsWith('image/');

    let ext = path.extname(filename).replace('.', '').toLowerCase();
    if (!ext) {
      ext = mime.split('/')[1] || (isImage ? 'png' : 'bin');
    }
    const rawBase = path.basename(filename, path.extname(filename)).replace(/[^a-zA-Z0-9_\u4e00-\u9fa5\-]/g, '_');
    const cleanBase = rawBase ? rawBase.slice(0, 30) : (isImage ? 'image' : 'file');

    const hash = crypto.createHash('md5').update(buffer).digest('hex').slice(0, 8);
    const saveName = `direction_${Date.now()}_${hash}_${cleanBase}.${ext}`;
    const filePath = path.join(UPLOADS_DIR, saveName);

    fs.writeFileSync(filePath, buffer);
    const publicUrl = `/api/directions/uploads/${saveName}`;

    res.json({
      success: true,
      url: publicUrl,
      filename: filename || saveName,
      isImage,
      size: buffer.length
    });
  } catch (err) {
    console.error('[API /api/directions/upload Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/directions/documents/:docId - Get single document
 */
router.get('/documents/:docId', (req, res) => {
  try {
    const { docId } = req.params;
    const document = getDocument(docId);
    if (!document) {
      return res.status(404).json({ success: false, error: '文档不存在' });
    }
    res.json({ success: true, document });
  } catch (error) {
    respondError(res, error, 500);
  }
});

/**
 * PATCH /api/directions/documents/:docId - Update document
 */
router.patch('/documents/:docId', (req, res) => {
  try {
    const { docId } = req.params;
    const document = updateDocument(docId, req.body || {});
    res.json({ success: true, document });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * DELETE /api/directions/documents/:docId - Delete document
 */
router.delete('/documents/:docId', (req, res) => {
  try {
    const { docId } = req.params;
    const deleted = deleteDocument(docId);
    res.json({ success: true, id: docId });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * GET /api/directions - List all directions
 */
router.get('/', (_req, res) => {
  try {
    const directions = listDirections();
    res.json({ success: true, count: directions.length, directions });
  } catch (error) {
    respondError(res, error, 500);
  }
});

/**
 * GET /api/directions/:id - Get direction details and companion context (related todos & memos & notes)
 */
router.get('/:id', (req, res) => {
  try {
    const { id } = req.params;
    const { document_id } = req.query;
    const context = getDirectionContext(id, document_id);
    if (!context || !context.direction) {
      return res.status(404).json({ success: false, error: '战略方向不存在' });
    }
    res.json({
      success: true,
      direction: context.direction,
      documents: context.documents || [],
      activeDocId: context.activeDocId,
      relatedTodos: context.relatedTodos,
      relatedNotes: context.relatedNotes || [],
      relatedMemos: context.relatedMemos,
      todoStats: context.todoStats
    });
  } catch (error) {
    respondError(res, error, 500);
  }
});

/**
 * GET /api/directions/:id/documents - Get all documents for a direction
 */
router.get('/:id/documents', (req, res) => {
  try {
    const { id } = req.params;
    const documents = getDocumentsByDirection(id);
    res.json({ success: true, count: documents.length, documents });
  } catch (error) {
    respondError(res, error, 500);
  }
});

/**
 * PUT /api/directions/:id/reorder - Reorder direction using fractional indexing
 */
router.put('/:id/reorder', (req, res) => {
  try {
    const { id } = req.params;
    const { targetId, position, newRank } = req.body || {};
    const direction = reorderDirection({ id, targetId, position, newRank });
    res.json({ success: true, direction });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * PUT /api/directions/documents/:docId/reorder - Reorder document using fractional indexing
 */
router.put('/documents/:docId/reorder', (req, res) => {
  try {
    const { docId } = req.params;
    const { targetDocId, position, newRank } = req.body || {};
    const document = reorderDocument({ docId, targetDocId, position, newRank });
    res.json({ success: true, document });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * POST /api/directions/:id/documents - Create a new document under a direction
 */
router.post('/:id/documents', (req, res) => {
  try {
    const { id } = req.params;
    const { title, content_md, icon, order_rank } = req.body || {};
    const document = createDocument({ directionId: id, title, content_md, icon, order_rank });
    res.status(201).json({ success: true, document });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * GET /api/directions/:id/todos - Get all todos bound to this direction & optional document
 */
router.get('/:id/todos', (req, res) => {
  try {
    const { id } = req.params;
    const { document_id } = req.query;
    const todos = getTodos({ direction_id: id, document_id });
    res.json({ success: true, count: todos.length, todos });
  } catch (error) {
    respondError(res, error, 500);
  }
});

/**
 * GET /api/directions/:id/notes - Get all lightweight notes bound to this direction & optional document
 */
router.get('/:id/notes', (req, res) => {
  try {
    const { id } = req.params;
    const { document_id } = req.query;
    const notes = getNotesByDirection(id, document_id);
    res.json({ success: true, count: notes.length, notes });
  } catch (error) {
    respondError(res, error, 500);
  }
});

/**
 * POST /api/directions/:id/notes - Create a lightweight note bound to this direction & document
 */
router.post('/:id/notes', (req, res) => {
  try {
    const { id } = req.params;
    const { content, pinned, document_id } = req.body || {};
    const note = createDirectionNote({ directionId: id, documentId: document_id, content, pinned });
    res.status(201).json({ success: true, note });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * PUT /api/directions/notes/:noteId - Update a direction note
 */
router.put('/notes/:noteId', (req, res) => {
  try {
    const { noteId } = req.params;
    const { content, pinned, document_id } = req.body || {};
    const note = updateDirectionNote(noteId, { content, pinned, documentId: document_id });
    res.json({ success: true, note });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * DELETE /api/directions/notes/:noteId - Delete a direction note
 */
router.delete('/notes/:noteId', (req, res) => {
  try {
    const { noteId } = req.params;
    const deleted = deleteDirectionNote(noteId);
    if (!deleted) {
      return res.status(404).json({ success: false, error: '小记不存在' });
    }
    res.json({ success: true, id: noteId });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * POST /api/directions/notes/:noteId/promote-memo - Promote a direction note to global memo
 */
router.post('/notes/:noteId/promote-memo', async (req, res) => {
  try {
    const { noteId } = req.params;
    const result = await promoteNoteToMemo(noteId);
    res.json({ success: true, ...result });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * POST /api/directions - Create a new direction
 */
router.post('/', (req, res) => {
  try {
    const direction = createDirection(req.body || {});
    res.status(201).json({ success: true, direction });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * PATCH /api/directions/:id - Update an existing direction
 */
router.patch('/:id', (req, res) => {
  try {
    const { id } = req.params;
    const direction = updateDirection(id, req.body || {});
    res.json({ success: true, direction });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * DELETE /api/directions/:id - Delete a direction
 */
router.delete('/:id', (req, res) => {
  try {
    const { id } = req.params;
    const deleted = deleteDirection(id);
    if (!deleted) {
      return res.status(404).json({ success: false, error: '战略方向不存在' });
    }
    res.json({ success: true, id });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * POST /api/directions/:id/todos - Quick add a todo under this direction
 */
router.post('/:id/todos', (req, res) => {
  try {
    const { id } = req.params;
    const todo = createTodoForDirection(id, req.body || {});
    res.status(201).json({ success: true, todo });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * POST /api/directions/:id/link - Explicitly link a Todo or Memo to this direction
 */
router.post('/:id/link', (req, res) => {
  try {
    const { id } = req.params;
    const { type, itemId } = req.body || {};
    const context = linkItemToDirection(id, { type, itemId });
    res.json({
      success: true,
      direction: context.direction,
      relatedTodos: context.relatedTodos,
      relatedMemos: context.relatedMemos
    });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * POST /api/directions/:id/unlink - Explicitly unlink a Todo or Memo from this direction
 */
router.post('/:id/unlink', (req, res) => {
  try {
    const { id } = req.params;
    const { type, itemId } = req.body || {};
    const context = unlinkItemFromDirection(id, { type, itemId });
    res.json({
      success: true,
      direction: context.direction,
      relatedTodos: context.relatedTodos,
      relatedMemos: context.relatedMemos
    });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * GET /api/directions/:id/search-items - Search candidates (Todos or Memos) to link
 */
router.get('/:id/search-items', (req, res) => {
  try {
    const { id } = req.params;
    const type = req.query.type || 'todo';
    const query = req.query.q || '';
    const limit = parseInt(req.query.limit, 10) || 30;
    const items = searchItemsForLinking(id, { type, query, limit });
    res.json({ success: true, count: items.length, items });
  } catch (error) {
    respondError(res, error, 400);
  }
});

export default router;
