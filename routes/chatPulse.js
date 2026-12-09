import express from 'express';
import {
  getLatestChatIntel,
  synthesizeChatIntel,
  probeChannels,
  getRawChatMessages,
  syncChatPulseIncremental,
  triggerQQSync
} from '../services/chat_pulse.js';
import { getChatSnapshots } from '../services/chatPulseStore.js';

const router = express.Router();

/**
 * GET /api/chat-pulse/latest
 * Return the latest cached intelligence summary and current channel activity
 */
router.get('/latest', async (req, res) => {
  try {
    const data = await getLatestChatIntel();
    res.json({
      success: true,
      ...data
    });
  } catch (err) {
    console.error('[API /api/chat-pulse/latest Error]:', err);
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/**
 * POST /api/chat-pulse/synthesize
 * Trigger immediate pull and LLM differential synthesis
 */
router.post('/synthesize', async (req, res) => {
  try {
    const data = await synthesizeChatIntel(true);
    res.json({
      success: true,
      ...data
    });
  } catch (err) {
    console.error('[API /api/chat-pulse/synthesize Error]:', err);
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/**
 * GET /api/chat-pulse/status
 * Fast probe of WeChat & QQ channel connection status
 */
router.get('/status', async (req, res) => {
  try {
    const channels = await probeChannels();
    res.json({
      success: true,
      channels
    });
  } catch (err) {
    console.error('[API /api/chat-pulse/status Error]:', err);
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/**
 * GET /api/chat-pulse/raw-messages
 * Fast pull of current raw messages for both WeChat & QQ without LLM overhead
 */
router.get('/raw-messages', async (req, res) => {
  try {
    const data = await getRawChatMessages();
    res.json({
      success: true,
      ...data
    });
  } catch (err) {
    console.error('[API /api/chat-pulse/raw-messages Error]:', err);
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/**
 * POST /api/chat-pulse/incremental
 * Trigger incremental change sniffing and synthesis (0-Token if no new messages)
 */
router.post('/incremental', async (req, res) => {
  try {
    const data = await syncChatPulseIncremental(req.body || {});
    res.json({
      success: true,
      ...data
    });
  } catch (err) {
    console.error('[API /api/chat-pulse/incremental Error]:', err);
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/**
 * GET /api/chat-pulse/snapshots
 * Query recent snapshots from SQLite for timeline review
 */
router.get('/snapshots', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit, 10) || 10;
    const snapshots = getChatSnapshots(limit);
    res.json({
      success: true,
      snapshots
    });
  } catch (err) {
    console.error('[API /api/chat-pulse/snapshots Error]:', err);
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/**
 * POST /api/chat-pulse/qq/sync
 * Trigger explicit on-demand NTQQ database decryption sync
 */
router.post('/qq/sync', async (req, res) => {
  try {
    const force = req.query.force === '1' || req.body?.force === true;
    const result = await triggerQQSync(force);
    res.json({
      success: true,
      result
    });
  } catch (err) {
    console.error('[API /api/chat-pulse/qq/sync Error]:', err);
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

export default router;
