import express from 'express';
import { runBackup, getBackupStatus } from '../services/backupEngine.js';
import { loadConfig, saveConfig } from '../services/scheduler.js';

const router = express.Router();

// GET /api/backup/status - 获取云备份运行状态与上次统计
router.get('/status', (req, res) => {
  try {
    const status = getBackupStatus();
    res.json({ success: true, data: status });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/backup/trigger - 手动触发一次增量云备份
router.post('/trigger', async (req, res) => {
  try {
    // 异步执行，立即返回当前任务已发起
    const promise = runBackup('manual_ui');
    // 不阻塞 response，返回任务启动信号
    res.json({
      success: true,
      message: '增量云备份任务已成功触发并在后台运行',
      data: getBackupStatus()
    });
    // 后台静默执行
    promise.catch(err => {
      console.error('[API /backup/trigger] Background execution failed:', err.message);
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// POST /api/backup/config - 更新备份配置
router.post('/config', (req, res) => {
  try {
    const { enabled, autoBackupHours, includeCaptures } = req.body;
    const config = loadConfig();
    if (!config.backup) config.backup = {};

    if (typeof enabled === 'boolean') config.backup.enabled = enabled;
    if (typeof autoBackupHours === 'number') config.backup.autoBackupHours = autoBackupHours;
    if (typeof includeCaptures === 'boolean') config.backup.includeCaptures = includeCaptures;

    saveConfig(config);
    res.json({ success: true, message: '备份配置已更新', data: config.backup });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
