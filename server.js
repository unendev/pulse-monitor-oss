import express from 'express';
import path from 'path';
import fs from 'node:fs';
import { fileURLToPath } from 'url';
import { stateManager } from './services/stateManager.js';
import { loadConfig, refreshAll, scheduleNextRefresh } from './services/scheduler.js';
import { startOrderSniffer, stopOrderSniffer } from './daemons/orderSnifferDaemon.js';
import { startQQBridge, stopQQBridge } from './daemons/qqBridgeDaemon.js';
import { startAIStudio, stopAIStudio, startGeminiProxy, stopGeminiProxy, startAIStudioWatchdog } from './daemons/aiStudioDaemon.js';
import { startScreenshotIngest, stopScreenshotIngest } from './daemons/screenshotIngestDaemon.js';
import { startSyncthing, stopSyncthing } from './daemons/syncthingDaemon.js';
import { initMouseGuardDaemon, stopMouseGuardDaemon } from './daemons/mouseGuardDaemon.js';
import { startDisplayProbe, stopDisplayProbe } from './daemons/displayProbeDaemon.js';
import { fetchChatGPT2APIMetrics } from './providers/chatgpt2api.js';
import { startGeminiTimerMonitor, stopGeminiTimerMonitor } from './services/geminiTimerMonitor.js';
import { startVoiceStackSentinel, stopVoiceStackSentinel } from './daemons/voiceStackSentinel.js';
import { startAgentHygieneDaemon, stopAgentHygieneDaemon } from './daemons/agentHygieneDaemon.js';
import { initChromeBridgeDaemon } from './daemons/chromeBridgeDaemon.js';
import { startNetworkSentinel, stopNetworkSentinel } from './daemons/networkSentinel.js';
import { startAudioSentinel, stopAudioSentinel } from './daemons/audioSentinel.js';

import statusRouter from './routes/status.js';
import configRouter from './routes/config.js';
import servicesRouter from './routes/services.js';
import ordersRouter from './routes/orders.js';
import gamedevRouter from './routes/gamedev.js';
import gcoresRouter from './routes/gcores.js';
import memosRouter from './routes/memos.js';
import todosRouter from './routes/todos.js';
import lifeRouter from './routes/life.js';
import directionsRouter from './routes/directions.js';
import backupRouter from './routes/backup.js';
import mouseGuardRouter from './routes/mouseGuard.js';
import displayProbeRouter from './routes/displayProbe.js';
import chatPulseRouter from './routes/chatPulse.js';
import curatedInboxRouter from './routes/curatedInbox.js';
import youtubeOfflineRouter from './routes/youtubeOffline.js';
import articlesRouter from './routes/articles.js';
import profileRouter from './routes/profile.js';
import studyRouter from './routes/study.js';
import theaterRouter from './routes/theater.js';
import { attachEnrichments } from './services/itemEnricher.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Global process exception shields (Never crash on scraping/socket errors)
process.on('uncaughtException', (err) => {
  console.error('[PulseMonitor Process Guard] Uncaught Exception:', err.message, err.stack);
});
process.on('unhandledRejection', (reason) => {
  console.error('[PulseMonitor Process Guard] Unhandled Rejection:', reason);
});

const app = express();
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public'), {
  etag: false,
  maxAge: 0,
  setHeaders: (res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Access-Control-Allow-Origin', '*');
  }
}));

// Serve local blog images for internalized articles (Astro public/images prioritized, falling back to legacy images/)
const blogPublicImagesDir = path.resolve(__dirname, '..', 'Maybe', 'helpfulcraft.github.io', 'public', 'images');
if (fs.existsSync(blogPublicImagesDir)) {
  app.use('/images', express.static(blogPublicImagesDir));
}
const blogImagesDir = path.resolve(__dirname, '..', 'Maybe', 'helpfulcraft.github.io', 'images');
if (fs.existsSync(blogImagesDir)) {
  app.use('/images', express.static(blogImagesDir));
}

// Serve Astro compiled static blog distribution for zero-duplication local reading
const blogDistDir = path.resolve(__dirname, '..', 'Maybe', 'helpfulcraft.github.io', 'dist');
if (fs.existsSync(blogDistDir)) {
  app.use('/_astro', express.static(path.join(blogDistDir, '_astro')));
  app.use('/blog-preview', express.static(blogDistDir));
}

// CORS & Private Network Access (PNA) support for browser extensions & local dashboards
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, Access-Control-Request-Private-Network');
  res.header('Access-Control-Allow-Private-Network', 'true');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

// Merge persisted per-item AI enrichments into /api/status, /api/refresh, and /api/curated-inbox responses
app.use(['/api/status', '/api/refresh', '/api/curated-inbox'], (req, res, next) => {
  const origJson = res.json.bind(res);
  res.json = (body) => {
    try {
      if (body && typeof body === 'object') {
        const statusPayload = (body.data && typeof body.data === 'object') ? body.data : body;
        if (Array.isArray(statusPayload.twitter?.tweets)) {
          statusPayload.twitter = { ...statusPayload.twitter, tweets: attachEnrichments('twitter', statusPayload.twitter.tweets) };
        }
        if (Array.isArray(statusPayload.telegram?.messages)) {
          statusPayload.telegram = { ...statusPayload.telegram, messages: attachEnrichments('telegram', statusPayload.telegram.messages) };
        }
        if (Array.isArray(statusPayload.linuxdo?.topics)) {
          statusPayload.linuxdo = { ...statusPayload.linuxdo, topics: attachEnrichments('linuxdo', statusPayload.linuxdo.topics) };
        }
        if (Array.isArray(statusPayload.gamedev?.articles)) {
          statusPayload.gamedev = { ...statusPayload.gamedev, articles: attachEnrichments('gamedev', statusPayload.gamedev.articles) };
        }
        if (Array.isArray(statusPayload.upwork?.featuredTargets)) {
          statusPayload.upwork = { ...statusPayload.upwork, featuredTargets: attachEnrichments('upwork', statusPayload.upwork.featuredTargets) };
        }
        if (Array.isArray(body.items) && req.baseUrl === '/api/curated-inbox') {
          const byPlatform = new Map();
          body.items.forEach((it, idx) => {
            const p = String(it?.source || '').toLowerCase();
            if (!byPlatform.has(p)) byPlatform.set(p, []);
            byPlatform.get(p).push({ idx, it });
          });
          const merged = [...body.items];
          for (const [p, entries] of byPlatform.entries()) {
            const enriched = attachEnrichments(p, entries.map(e => e.it));
            entries.forEach((e, i) => { merged[e.idx] = enriched[i]; });
          }
          body.items = merged;
        }
      }
    } catch (_) {}
    return origJson(body);
  };
  next();
});

// Mount modular API routes
app.use('/api', statusRouter);
app.use('/api', configRouter);
app.use('/api', servicesRouter);
app.use('/api', ordersRouter);
app.use('/api', gamedevRouter);
app.use('/api/gcores', gcoresRouter);
app.use('/api/memos', memosRouter);
app.use('/api/todos', todosRouter);
app.use('/api/life', lifeRouter);
app.use('/api/directions', directionsRouter);
app.use('/api/backup', backupRouter);
app.use('/api/mouse-guard', mouseGuardRouter);
app.use('/api/display-probe', displayProbeRouter);
app.use('/api/chat-pulse', chatPulseRouter);
app.use('/api/curated-inbox', curatedInboxRouter);
app.use('/api/youtube', youtubeOfflineRouter);
app.use('/api/articles', articlesRouter);
app.use('/api/profile', profileRouter);
app.use('/api/study', studyRouter);
app.use('/api/theater', theaterRouter);

// Child process termination guard
let displayProbeTimer = null;
let isCleaningUp = false;

async function cleanupChildProcesses() {
  if (isCleaningUp) return;
  isCleaningUp = true;
  console.log('[Pulse Monitor] 正在安全释放守护子进程...');
  if (displayProbeTimer) {
    clearInterval(displayProbeTimer);
    displayProbeTimer = null;
  }
  stopVoiceStackSentinel();
  stopAgentHygieneDaemon();
  stopNetworkSentinel();
  stopAudioSentinel();
  stopGeminiTimerMonitor();
  stopOrderSniffer();
  try { await stopGeminiProxy(); } catch (_) {}
  try { await stopAIStudio(); } catch (_) {}
  stopScreenshotIngest();
  stopSyncthing();
  stopMouseGuardDaemon();
  stopQQBridge();
  // Keep 13579 ChromeBridgeWorker alive across server.js restarts to avoid dropping active MCP sessions
  stopDisplayProbe();
}

process.on('SIGINT', async () => {
  await cleanupChildProcesses();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await cleanupChildProcesses();
  process.exit(0);
});

process.on('exit', () => {
  cleanupChildProcesses();
});

const config = loadConfig();
const PORT = config.port || 3600;
const HOST = config.host || '0.0.0.0';

app.listen(PORT, HOST, () => {
  console.log(`\n======================================================`);
  console.log(`🚀 [Pulse Monitor v2.5] Modularized Architecture Online!`);
  console.log(`🌐 Local WebUI: http://localhost:${PORT}`);
  console.log(`📡 Metrics update interval: every ${config.refreshIntervalMinutes} minutes`);
  console.log(`🛡️  Proxy: ${config.proxy || 'None'}`);
  console.log(`======================================================\n`);

  // Start bound daemons: Syncthing, Order Sniffer, GeminiProxy (8300), AIStudioToAPI (7860), Screenshot Ingest, and Gemini Timer Monitor
  startSyncthing();
  startOrderSniffer();
  startQQBridge();
  startGeminiProxy();
  startAIStudio();
  startAIStudioWatchdog(40000);
  startScreenshotIngest();
  initMouseGuardDaemon();
  initChromeBridgeDaemon();
  startDisplayProbe();
  displayProbeTimer = setInterval(startDisplayProbe, 60000);
  startGeminiTimerMonitor(config.geminiProxy?.monitorIntervalSeconds || 60);
  startVoiceStackSentinel(60);
  startAgentHygieneDaemon(180);
  startNetworkSentinel(15000);
  startAudioSentinel();

  // Initial fetch and start automated schedule (wait 1.5s for daemons to initialize)
  setTimeout(() => {
    refreshAll('boot').then(() => {
      scheduleNextRefresh(config.refreshIntervalMinutes || 30);
    }).catch(e => console.error('[Init Error]:', e));
  }, 1500);

  // Fast 30-second heartbeat ticker to guard against sleep timer freezes & dead connections
  setInterval(async () => {
    const currentConfig = loadConfig();
    const state = stateManager.getState();

    // Auto-heal stuck refreshing lock if it exceeds 3 minutes
    if (state.isRefreshing && state.refreshStartedAt && (Date.now() - state.refreshStartedAt > 180000)) {
      console.warn('[PulseTicker] ⚠️ 检测到同步锁卡死超过 3 分钟，强制自愈解锁并重置');
      state.isRefreshing = false;
      state.refreshStartedAt = null;
    }

    if (state.nextRefreshTime && Date.now() >= state.nextRefreshTime && !state.isRefreshing) {
      console.log('[PulseTicker] 触发自动唤醒补偿同步...');
      refreshAll('ticker_catchup').then(() => {
        scheduleNextRefresh(currentConfig.refreshIntervalMinutes || 30);
      }).catch(err => console.error('[Ticker Catchup Err]:', err));
    }

    if (currentConfig.chatgpt2api?.enabled) {
      try {
        const metrics = await fetchChatGPT2APIMetrics(currentConfig.chatgpt2api);
        stateManager.set('chatgpt2api', metrics);
      } catch (_) {}
    }
  }, 30000);
});


