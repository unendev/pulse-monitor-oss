import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { stateManager } from '../services/stateManager.js';
import { loadConfig, refreshAll, scheduleNextRefresh } from '../services/scheduler.js';
import { enrichWithTrends, loadHistory } from '../store.js';
import { clusterAndPersistInsights } from '../services/intelStore.js';
import { getMouseGuardStatus } from '../daemons/mouseGuardDaemon.js';
import { getChromeBridgeStatus } from '../daemons/chromeBridgeDaemon.js';
import { getNetworkMetrics } from '../daemons/networkSentinel.js';
import { getAudioMetrics } from '../daemons/audioSentinel.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const router = express.Router();

router.get('/status', async (req, res) => {
  const config = loadConfig();
  const state = stateManager.getState();

  // Auto-backfill 5-axis scores & 7-day SQLite story clustering on existing aiDigest cache if needed
  if (state.aiDigest && Array.isArray(state.aiDigest.sections) && state.aiDigest.sections.length > 0) {
    const firstIns = state.aiDigest.sections[0]?.insights?.[0];
    if (firstIns && (firstIns.score === undefined || !firstIns.storyId)) {
      try {
        const clusterStats = clusterAndPersistInsights(state.aiDigest.sections);
        state.aiDigest.clusterStats = clusterStats;
        if (Array.isArray(state.aiDigest.evidenceList)) {
          const byCite = new Map();
          state.aiDigest.sections.forEach(s => (s.insights || []).forEach(i => { if (i.citeId) byCite.set(i.citeId, i); }));
          state.aiDigest.evidenceList.forEach(ev => {
            const matched = byCite.get(ev.citeId);
            if (matched) {
              ev.score = matched.score;
              ev.axes = matched.axes;
              ev.conditions = matched.conditions || [];
              ev.entities = matched.entities || [];
              ev.storyId = matched.storyId;
              ev.storyStatus = matched.storyStatus;
              ev.sourceCount = matched.sourceCount || 1;
            }
          });
        }
        const cachePath = path.join(__dirname, '..', 'data', 'ai-digest-cache.json');
        fs.writeFileSync(cachePath, JSON.stringify(state.aiDigest, null, 2), 'utf-8');
      } catch (e) {
        console.warn('[Status Route] Auto-cluster backfill notice:', e.message);
      }
    }
  }

  // Sleep & wake-up auto catch-up: if data is older than configured interval, refresh automatically
  const intervalMs = (config.refreshIntervalMinutes || 30) * 60 * 1000;
  const ageMs = state.lastUpdated ? (Date.now() - new Date(state.lastUpdated).getTime()) : Infinity;
  if (ageMs > intervalMs && !state.isRefreshing) {
    refreshAll('wake_catchup').then(() => {
      scheduleNextRefresh(config.refreshIntervalMinutes || 30);
    }).catch(() => {});
  }

  const enriched = enrichWithTrends(state.steam, state.airport);
  res.json({
    steam: enriched.steam,
    airport: enriched.airport,
    geminiProxy: state.geminiProxy,
    aistudio: state.aistudio,
    syncthing: state.syncthing,
    chatgpt2api: state.chatgpt2api,
    chromeBridge: state.chromeBridge || await getChromeBridgeStatus(),
    ruanyifeng: state.ruanyifeng,
    linuxdo: state.linuxdo,
    youtube: state.youtube,
    gamedev: state.gamedev,
    gcores: state.gcores,
    twitter: state.twitter,
    telegram: state.telegram,
    upwork: state.upwork,
    aiDigest: state.aiDigest,
    hostSentinel: state.hostSentinel,
    mouseGuard: getMouseGuardStatus(),
    lastUpdated: state.lastUpdated,
    nextRefreshTime: state.nextRefreshTime,
    refreshCount: state.refreshCount,
    heartbeat: state.heartbeat,
    logs: stateManager.getLogs(15),
    isRefreshing: state.isRefreshing,
    refreshIntervalMinutes: config.refreshIntervalMinutes || 30,
    proxyConfigured: !!config.proxy,
    error: state.error
  });
});

router.post('/refresh', async (req, res) => {
  try {
    await refreshAll('manual');
    const config = loadConfig();
    scheduleNextRefresh(config.refreshIntervalMinutes || 30);
    const state = stateManager.getState();
    const enriched = enrichWithTrends(state.steam, state.airport);
    res.json({
      success: true,
      data: {
        ...enriched,
        geminiProxy: state.geminiProxy,
        aistudio: state.aistudio,
        chatgpt2api: state.chatgpt2api,
        chromeBridge: state.chromeBridge || await getChromeBridgeStatus(),
        hostSentinel: state.hostSentinel,
        mouseGuard: getMouseGuardStatus(),
        networkSentinel: getNetworkMetrics(),
        audioSentinel: getAudioMetrics(),
        ruanyifeng: state.ruanyifeng,
        linuxdo: state.linuxdo,
        youtube: state.youtube,
        gamedev: state.gamedev,
        gcores: state.gcores,
        twitter: state.twitter,
        telegram: state.telegram
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/history', (req, res) => {
  const history = loadHistory();
  res.json(history);
});

router.get('/network', (req, res) => {
  res.json({ success: true, data: getNetworkMetrics() });
});

router.get('/audio', (req, res) => {
  res.json({ success: true, data: getAudioMetrics() });
});

export default router;
