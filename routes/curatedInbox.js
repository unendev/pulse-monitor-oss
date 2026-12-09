import express from 'express';
import {
  listInboxItems,
  updateInboxItemStatus,
  markAllAsRead,
  convertInboxItemToTodo,
  convertInboxItemToMemo,
  getInboxStats,
  syncHistoricalItemsToInbox
} from '../services/curatedInboxEngine.js';
import {
  syncLinuxDoEmailDigest,
  getLinuxDoDigestState
} from '../services/linuxdoEmailDigestService.js';

const router = express.Router();

const respondError = (res, error, status = 400) => {
  console.error('[CuratedInbox API Error]:', error);
  res.status(status).json({ success: false, error: error.message });
};

/**
 * GET /api/curated-inbox - List items with stats
 */
router.get('/', (req, res) => {
  try {
    const { status = 'unread', source = 'all', search = '', limit = 50, offset = 0, since = null } = req.query;
    const page = listInboxItems({
      status,
      source,
      search, since, withPagination: true,
      limit: parseInt(limit, 10) || 50,
      offset: parseInt(offset, 10) || 0
    });
    const stats = getInboxStats();

    res.json({
      success: true,
      count: page.items.length,
      ...page,
      stats
    });
  } catch (error) {
    respondError(res, error, 500);
  }
});

/**
 * GET /api/curated-inbox/stats - Get stats only
 */
router.get('/stats', (_req, res) => {
  try {
    const stats = getInboxStats();
    res.json({ success: true, stats });
  } catch (error) {
    respondError(res, error, 500);
  }
});

/**
 * PATCH /api/curated-inbox/:id/status - Update item status ('read', 'unread', 'dismissed')
 */
router.patch('/:id/status', (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body || {};
    if (!status) return res.status(400).json({ success: false, error: 'Status is required' });

    const item = updateInboxItemStatus(id, status);
    const stats = getInboxStats();
    res.json({ success: true, item, stats });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * POST /api/curated-inbox/mark-all-read - Batch mark as read
 */
router.post('/mark-all-read', (req, res) => {
  try {
    const { source = 'all' } = req.body || {};
    const result = markAllAsRead(source);
    const stats = getInboxStats();
    res.json({ success: true, updatedCount: result.updatedCount, stats });
  } catch (error) {
    respondError(res, error, 500);
  }
});

/**
 * POST /api/curated-inbox/:id/to-todo - Convert inbox item to Action Todo
 */
router.post('/:id/to-todo', async (req, res) => {
  try {
    const { id } = req.params;
    const { directionId, priority, domain } = req.body || {};
    const result = await convertInboxItemToTodo(id, { directionId, priority, domain });
    const stats = getInboxStats();
    res.json({ success: true, todo: result.todo, item: result.inboxItem, stats });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * POST /api/curated-inbox/:id/to-memo - Convert inbox item to Memo
 */
router.post('/:id/to-memo', async (req, res) => {
  try {
    const { id } = req.params;
    const { category, tags } = req.body || {};
    const result = await convertInboxItemToMemo(id, { category, tags });
    const stats = getInboxStats();
    res.json({ success: true, memo: result.memo, item: result.inboxItem, stats });
  } catch (error) {
    respondError(res, error, 400);
  }
});

/**
 * POST /api/curated-inbox/sync - Cold start / manual re-sync
 */
router.post('/sync', (_req, res) => {
  try {
    const seeded = syncHistoricalItemsToInbox();
    const stats = getInboxStats();
    res.json({ success: true, seeded, stats });
  } catch (error) {
    respondError(res, error, 500);
  }
});

/**
 * POST /api/curated-inbox/sync-linuxdo-digest - Trigger LINUX DO weekly email digest sync
 */
router.post('/sync-linuxdo-digest', async (req, res) => {
  try {
    const { force = false } = req.body || {};
    const result = await syncLinuxDoEmailDigest({ force });
    const stats = getInboxStats();
    res.json({ success: result.success, result, stats });
  } catch (error) {
    respondError(res, error, 500);
  }
});

/**
 * GET /api/curated-inbox/linuxdo-digest-state - Get current LINUX DO email digest sync state
 */
router.get('/linuxdo-digest-state', (_req, res) => {
  try {
    const state = getLinuxDoDigestState();
    res.json({ success: true, state });
  } catch (error) {
    respondError(res, error, 500);
  }
});

export default router;
