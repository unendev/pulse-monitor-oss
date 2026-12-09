import express from 'express';
import { getProfile, updateProfile, resetProfile } from '../services/profileEngine.js';

const router = express.Router();

// GET /api/profile - 获取当前个人主页档案
router.get('/', (_req, res) => {
  try {
    const data = getProfile();
    res.json({ success: true, data });
  } catch (err) {
    console.error('[API /api/profile] Get profile failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/profile - 更新个人主页字段 (支持局部更新 name, motto, bio, avatar, content_md)
router.put('/', (req, res) => {
  try {
    const updated = updateProfile(req.body || {});
    res.json({ success: true, data: updated });
  } catch (err) {
    console.error('[API /api/profile] Update profile failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/profile - 兼容 POST 方法保存
router.post('/', (req, res) => {
  try {
    const updated = updateProfile(req.body || {});
    res.json({ success: true, data: updated });
  } catch (err) {
    console.error('[API /api/profile] Update profile failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/profile/reset - 重置为默认宣言模版
router.post('/reset', (_req, res) => {
  try {
    const reset = resetProfile();
    res.json({ success: true, data: reset });
  } catch (err) {
    console.error('[API /api/profile/reset] Reset profile failed:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
