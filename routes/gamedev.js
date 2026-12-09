import express from 'express';
import { fetchArticleComments } from '../providers/gamedev.js';

const router = express.Router();

router.get('/gamedev/comments', async (req, res) => {
  try {
    const url = req.query.url;
    if (!url) return res.status(400).json({ success: false, error: 'url is required' });
    const comments = await fetchArticleComments(url);
    res.json({ success: true, comments });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
