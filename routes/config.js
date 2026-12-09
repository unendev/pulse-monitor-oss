import express from 'express';
import { loadConfig, saveConfig, refreshAll } from '../services/scheduler.js';

const router = express.Router();

router.get('/config', (req, res) => {
  res.json(loadConfig());
});

router.post('/config/toggle-item', (req, res) => {
  const { id, active } = req.body;
  const config = loadConfig();
  const item = config.steam?.items?.find(i => i.id === id);
  if (item) {
    item.active = active;
    saveConfig(config);
    refreshAll('config_change').catch(() => {});
    return res.json({ success: true, items: config.steam.items });
  }
  res.status(404).json({ success: false, message: 'Item not found' });
});

router.post('/config/add-item', (req, res) => {
  const { id, alias, game } = req.body;
  if (!id) return res.status(400).json({ error: 'Item id is required' });
  const config = loadConfig();
  if (!config.steam.items) config.steam.items = [];
  if (config.steam.items.some(i => i.id === id)) {
    return res.status(400).json({ error: 'Item ID already exists' });
  }
  config.steam.items.push({ id, alias: alias || `Mod ${id}`, game: game || 'Steam', active: true });
  saveConfig(config);
  refreshAll('add_item').catch(() => {});
  res.json({ success: true, items: config.steam.items });
});

export default router;
