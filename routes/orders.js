import express from 'express';
import { getRecentOrders, getOrderStats } from '../providers/orders.js';

const router = express.Router();

router.get('/orders', async (req, res) => {
  try {
    const days = parseInt(req.query.days) || 7;
    const limit = parseInt(req.query.limit) || 50;
    const orders = await getRecentOrders(days, limit);
    const stats = await getOrderStats();
    res.json({ success: true, orders, stats });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
