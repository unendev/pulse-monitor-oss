import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  getMouseGuardStatus,
  restartMouseGuard,
  generateWarrantyClaimText
} from '../daemons/mouseGuardDaemon.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOG_FILE = path.join(__dirname, '..', 'data', 'logs', 'mouse_guard_audit.log');

const router = express.Router();

/**
 * GET /api/mouse-guard/status
 * 获取鼠标防抖盾实时运行状态与近况
 */
router.get('/status', (req, res) => {
  try {
    const status = getMouseGuardStatus();
    res.json({ success: true, data: status });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/mouse-guard/restart
 * 一键热重启底层防抖钩子进程
 */
router.post('/restart', (req, res) => {
  try {
    restartMouseGuard();
    res.json({ success: true, message: '硬件输入防抖盾重启指令已下发' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/mouse-guard/claim-text
 * 获取一键维权申请函与实锤证据链话术
 */
router.get('/claim-text', (req, res) => {
  try {
    const text = generateWarrantyClaimText();
    res.json({ success: true, text });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/mouse-guard/log
 * 读取原始审计日志（支持纯文本或下载）
 */
router.get('/log', (req, res) => {
  try {
    if (!fs.existsSync(LOG_FILE)) {
      return res.type('text/plain; charset=utf-8').send('暂无审计日志记录');
    }
    const content = fs.readFileSync(LOG_FILE, 'utf-8');
    res.type('text/plain; charset=utf-8').send(content);
  } catch (err) {
    res.status(500).send('读取日志失败: ' + err.message);
  }
});

export default router;
