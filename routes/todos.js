import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import {
  getTodos,
  getTodoStats,
  getAllDomainsStats,
  getTodoById,
  createTodo,
  updateTodo,
  toggleTodo,
  updateTodoStatus,
  deleteTodo,
  getCategories,
  reorderTodo
} from '../services/todoEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UPLOADS_DIR = path.join(__dirname, '..', 'data', 'todos', 'uploads');

if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const router = express.Router();

// Static serve for uploaded todo assets (images, documents)
router.use('/uploads', express.static(UPLOADS_DIR, {
  maxAge: '7d',
  etag: true
}));

/**
 * POST /api/todos/upload - Upload an image or document (base64)
 */
router.post('/upload', (req, res) => {
  try {
    const { dataUrl, filename = 'attachment' } = req.body;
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
    const saveName = `todo_${Date.now()}_${hash}_${cleanBase}.${ext}`;
    const filePath = path.join(UPLOADS_DIR, saveName);

    fs.writeFileSync(filePath, buffer);
    const publicUrl = `/api/todos/uploads/${saveName}`;

    res.json({
      success: true,
      url: publicUrl,
      filename: filename || saveName,
      isImage,
      size: buffer.length
    });
  } catch (err) {
    console.error('[API /api/todos/upload Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/todos/stats/all-domains - Get summary statistics for all domains (work & life)
 */
router.get('/stats/all-domains', (_req, res) => {
  try {
    const stats = getAllDomainsStats();
    res.json({ success: true, stats });
  } catch (err) {
    console.error('[API /api/todos/stats/all-domains Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/todos - List todos with optional filters & stats strictly by domain or direction_id
 */
router.get('/', (req, res) => {
  try {
    const { status, priority, category, domain, direction_id, search, limit, offset } = req.query;
    const targetDomain = direction_id ? undefined : (domain || 'work');
    const todos = getTodos({ status, priority, category, domain: targetDomain, direction_id, search, limit, offset });
    const stats = getTodoStats({ domain: targetDomain, direction_id });
    res.json({
      success: true,
      domain: targetDomain || 'all',
      direction_id: direction_id || null,
      count: todos.length,
      stats,
      todos
    });
  } catch (err) {
    console.error('[API /api/todos GET Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/todos/stats - Get summary statistics for a domain
 */
router.get('/stats', (req, res) => {
  try {
    const domain = req.query.domain || 'work';
    const stats = getTodoStats({ domain });
    res.json({ success: true, domain, stats });
  } catch (err) {
    console.error('[API /api/todos/stats Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/todos/categories - Get category breakdown strictly by domain
 */
router.get('/categories', (req, res) => {
  try {
    const domain = req.query.domain || 'work';
    const categories = getCategories({ domain });
    res.json({ success: true, domain, categories });
  } catch (err) {
    console.error('[API /api/todos/categories Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/todos - Create new todo
 */
router.post('/', (req, res) => {
  try {
    const { title, content_md, status, priority, category, domain = 'work', direction_id, tags, due_date, pinned } = req.body;
    if (!title || !title.trim()) {
      return res.status(400).json({ success: false, error: '标题不能为空' });
    }
    const todo = createTodo({
      title,
      content_md,
      status,
      priority,
      category,
      domain,
      direction_id,
      tags,
      due_date,
      pinned
    });
    const stats = getTodoStats({ domain: todo.domain, direction_id: todo.direction_id });
    res.json({ success: true, todo, stats });
  } catch (err) {
    console.error('[API /api/todos POST Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/todos/:id - Get single todo
 */
router.get('/:id', (req, res) => {
  try {
    const todo = getTodoById(req.params.id);
    if (!todo) {
      return res.status(404).json({ success: false, error: '待办不存在' });
    }
    res.json({ success: true, todo });
  } catch (err) {
    console.error('[API /api/todos/:id GET Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * PUT /api/todos/:id - Update todo details (supports domain transfer)
 */
router.put('/:id', (req, res) => {
  try {
    const todo = updateTodo(req.params.id, req.body);
    const stats = getTodoStats({ domain: todo.domain });
    res.json({ success: true, todo, stats });
  } catch (err) {
    console.error('[API /api/todos/:id PUT Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * PUT /api/todos/:id/reorder - Reorder todo with fractional indexing & optional status update
 */
router.put('/:id/reorder', (req, res) => {
  try {
    const { id } = req.params;
    const { targetId, position, newRank, newStatus } = req.body;
    const todo = reorderTodo({ id, targetId, position, newRank, newStatus });
    const stats = getTodoStats({ domain: todo.domain });
    res.json({ success: true, todo, stats });
  } catch (err) {
    console.error('[API /api/todos/:id/reorder Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * PATCH /api/todos/:id/toggle - Quick toggle complete state
 */
router.patch('/:id/toggle', (req, res) => {
  try {
    const todo = toggleTodo(req.params.id);
    const stats = getTodoStats({ domain: todo.domain });
    res.json({ success: true, todo, stats });
  } catch (err) {
    console.error('[API /api/todos/:id/toggle Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * PATCH /api/todos/:id/status - Quick switch status
 */
router.patch('/:id/status', (req, res) => {
  try {
    const { status } = req.body;
    if (!status) {
      return res.status(400).json({ success: false, error: '状态参数不能为空' });
    }
    const todo = updateTodoStatus(req.params.id, status);
    const stats = getTodoStats({ domain: todo.domain });
    res.json({ success: true, todo, stats });
  } catch (err) {
    console.error('[API /api/todos/:id/status Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * DELETE /api/todos/:id - Delete todo
 */
router.delete('/:id', (req, res) => {
  try {
    const existing = getTodoById(req.params.id);
    const domain = existing ? existing.domain : (req.query.domain || 'work');
    const deleted = deleteTodo(req.params.id);
    const stats = getTodoStats({ domain });
    res.json({ success: true, deleted, stats });
  } catch (err) {
    console.error('[API /api/todos/:id DELETE Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
