import express from 'express';
import { listLifeItems, createLifeItem, updateLifeItem, deleteLifeItem } from '../services/lifeEngine.js';

const router = express.Router();
const respondError = (res, error) => res.status(400).json({ success: false, error: error.message });

router.get('/', (_req, res) => {
  try { res.json({ success: true, items: listLifeItems() }); }
  catch (error) { respondError(res, error); }
});

router.post('/', (req, res) => {
  try { res.status(201).json({ success: true, item: createLifeItem(req.body || {}) }); }
  catch (error) { respondError(res, error); }
});

router.patch('/:id', (req, res) => {
  try {
    const item = updateLifeItem(req.params.id, req.body || {});
    if (!item) return res.status(404).json({ success: false, error: '生活条目不存在' });
    res.json({ success: true, item });
  } catch (error) { respondError(res, error); }
});

router.delete('/:id', (req, res) => {
  try {
    if (!deleteLifeItem(req.params.id)) return res.status(404).json({ success: false, error: '生活条目不存在' });
    res.json({ success: true });
  } catch (error) { respondError(res, error); }
});

export default router;
