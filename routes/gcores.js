import express from 'express';
import {
  fetchGcoresArticleDetail,
  fetchGcoresRadioTimelines,
  getGcoresTranscribeJobStatus,
  startGcoresRadioTranscription
} from '../providers/gcores.js';
import { loadConfig } from '../services/scheduler.js';

const router = express.Router();

router.get('/article/:id', async (req, res) => {
  try {
    const data = await fetchGcoresArticleDetail(req.params.id);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/radio/:mediaId/timelines', async (req, res) => {
  try {
    const data = await fetchGcoresRadioTimelines(req.params.mediaId);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/radio/:id/transcript', (req, res) => {
  const status = getGcoresTranscribeJobStatus(req.params.id);
  res.json({ success: true, ...status });
});

router.post('/radio/:id/transcribe', (req, res) => {
  try {
    const config = loadConfig();
    const aistudio = config.aistudio || {};
    const gemini = config.geminiProxy || {};
    const llmConfig = gemini.enabled !== false && gemini.url
      ? { url: `${gemini.url.replace(/\/+$/, '')}/v1/chat/completions`, model: gemini.model || 'gemini-flash-latest', apiKey: gemini.apiKey }
      : { url: `${(aistudio.url || 'http://127.0.0.1:7860').replace(/\/+$/, '')}/v1/chat/completions`, model: aistudio.model || 'gemini-flash-latest', apiKey: aistudio.apiKey };

    const job = startGcoresRadioTranscription(req.params.id, llmConfig, Boolean(req.body?.force));
    res.json({ success: true, ...job });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
