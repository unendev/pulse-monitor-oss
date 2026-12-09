import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { fetchSteamWorkshopMetrics } from '../providers/steam.js';
import { fetchAirportMetrics } from '../providers/airport.js';
import { fetchAIStudioMetrics } from '../providers/aistudio.js';
import { fetchChatGPT2APIMetrics } from '../providers/chatgpt2api.js';
import { getChromeBridgeStatus, startChromeBridge } from '../daemons/chromeBridgeDaemon.js';
import { fetchRuanyifengMetrics } from '../providers/ruanyifeng.js';
import { fetchLinuxdoMetrics } from '../providers/linuxdo.js';
import { fetchYouTubeMetrics } from '../providers/youtube.js';
import { fetchGamedevMetrics } from '../providers/gamedev.js';
import { fetchGcoresMetrics } from '../providers/gcores.js';
import { fetchTwitterMetrics } from '../providers/twitter.js';
import { fetchTelegramMetrics } from '../providers/telegram.js';
import { fetchSpecializedMetrics } from '../providers/specialized.js';
import { getSpecializedItems } from './intelStore.js';
import { synthesizeIntelligence } from './synthesizer.js';
import { syncAllDataToMemory } from './memoryEngine.js';
import { recordSnapshot } from '../store.js';
import { stateManager } from './stateManager.js';
import { syncChatPulseIncremental } from './chat_pulse.js';
import { getLatestChatSnapshot } from './chatPulseStore.js';
import { fetchHostMetrics, reapOrphanDaemons, pruneAntigravityLogs, resetVoiceStack, trimIdleDevWorkingset, runSequentialMaintenancePipeline } from '../providers/hostSentinel.js';
import { checkAndRunIdleTranscription, getSystemLoadStatus, isVideoTranscribing } from './idleTranscriber.js';
import { checkDailyQQSync } from './qqSyncPolicy.js';
import { checkAutoBackup } from './backupEngine.js';
import { pruneExpiredData, getLastPruneState } from './dataRetentionEngine.js';
import { checkLinuxDoWeeklyDigest } from './linuxdoEmailDigestService.js';
import { resolveLlmTarget } from './llmResolver.js';
import { runIncrementalEnrichment, attachEnrichments } from './itemEnricher.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG_PATH = path.join(__dirname, '..', 'config.json');

let cachedGoodConfig = null;

export function loadConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    cachedGoodConfig = parsed;
    return parsed;
  } catch (err) {
    if (cachedGoodConfig) {
      console.warn('[Scheduler loadConfig] Read/parse warning, using last cached good config:', err.message);
      return cachedGoodConfig;
    }
    throw err;
  }
}

export function saveConfig(cfg) {
  cachedGoodConfig = cfg;
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf-8');
}

let refreshTimer = null;
let idleTimer = null;
let backupTimer = null;
let dataRetentionTimer = null;
let linuxdoDigestTimer = null;

export async function checkAndRunDataRetention(trigger = 'scheduled') {
  const state = stateManager.getState();
  const now = Date.now();
  const lastPrune = state.lastDataPruneTime || getLastPruneState()?.lastPruneTime || 0;
  const is24hElapsed = (now - lastPrune) >= 24 * 60 * 60 * 1000;
  const currentHour = new Date().getHours();
  const isNightlyWindow = (currentHour === 3 || currentHour === 4) && (now - lastPrune) >= 18 * 60 * 60 * 1000;

  if (trigger === 'manual' || trigger === 'startup' || is24hElapsed || isNightlyWindow) {
    if (trigger === 'startup' && (now - lastPrune) < 24 * 60 * 60 * 1000) {
      return null;
    }

    try {
      const result = await pruneExpiredData();
      state.lastDataPruneTime = now;
      state.lastDataPruneResult = result;

      if (result.grandTotalDeleted > 0) {
        stateManager.addLog('data_retention', `数据生命周期自净完成: 清理 ${result.grandTotalDeleted} 条历史过期数据 (流水 ${result.memosDb.deletedStoryItems} / 快照 ${result.memosDb.deletedChatSnapshots} / 记忆 ${result.intelligenceMemoryDb.deletedDocs})，耗时 ${result.durationMs}ms`);
      }
      return result;
    } catch (err) {
      console.warn('[Scheduler] Data retention warning:', err.message);
      stateManager.addLog('data_retention_err', `数据生命周期自净异常: ${err.message}`);
      return null;
    }
  }
  return null;
}

// Start opportunistic idle background monitor
if (!idleTimer) {
  idleTimer = setInterval(() => {
    checkAndRunIdleTranscription().catch(() => {});
  }, 60000);
  if (idleTimer?.unref) idleTimer.unref();
}

// Daily QQ refresh uses the bridge's existing low-priority, single-task worker.
const qqDailyTimer = setInterval(() => {
  checkDailyQQSync({ config: loadConfig(), getLoad: getSystemLoadStatus, isVideoBusy: isVideoTranscribing })
    .catch(error => stateManager.addLog('qq_sync', `QQ 定时同步检查失败：${error.message}`));
}, 15 * 60 * 1000);
qqDailyTimer.unref?.();

// Periodic auto-backup check (every 15 minutes)
if (!backupTimer) {
  const initTimer = setTimeout(() => checkAutoBackup(), 15000);
  if (initTimer?.unref) initTimer.unref();
  backupTimer = setInterval(() => {
    checkAutoBackup();
  }, 15 * 60 * 1000);
  if (backupTimer?.unref) backupTimer.unref();
}

// Periodic data retention & pruning check (every 1 hour, triggers once daily or at 03:30)
if (!dataRetentionTimer) {
  const initTimer = setTimeout(() => {
    checkAndRunDataRetention('startup').catch(() => {});
  }, 45000);
  if (initTimer?.unref) initTimer.unref();

  dataRetentionTimer = setInterval(() => {
    checkAndRunDataRetention('scheduled').catch(() => {});
  }, 60 * 60 * 1000);
  if (dataRetentionTimer?.unref) dataRetentionTimer.unref();
}

// Periodic LINUX DO Weekly Digest check (runs every 6 hours, triggers if Monday or >= 6 days)
if (!linuxdoDigestTimer) {
  const initTimer = setTimeout(() => {
    checkLinuxDoWeeklyDigest('scheduled').catch(() => {});
  }, 30000);
  if (initTimer?.unref) initTimer.unref();

  linuxdoDigestTimer = setInterval(() => {
    checkLinuxDoWeeklyDigest('scheduled').catch(() => {});
  }, 6 * 60 * 60 * 1000);
  if (linuxdoDigestTimer?.unref) linuxdoDigestTimer.unref();
}

export function scheduleNextRefresh(intervalMinutes) {
  const ms = (intervalMinutes || 30) * 60 * 1000;
  const state = stateManager.getState();
  state.nextRefreshTime = Date.now() + ms;
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    await refreshAll('scheduled');
    scheduleNextRefresh(loadConfig().refreshIntervalMinutes || 30);
  }, ms);
}

export async function refreshAll(triggerSource = 'manual') {
  const state = stateManager.getState();
  if (state.isRefreshing) return;
  state.isRefreshing = true;
  state.refreshStartedAt = Date.now();
  state.error = null;

  try {
    const config = loadConfig();
    const startTime = Date.now();
    stateManager.addLog('info', `触发同步 (${triggerSource === 'scheduled' ? '定时自动轮询' : '手动立即同步'})...`);

  let steamResults = state.steam;
  let airportResult = state.airport;
  let geminiProxyResult = state.geminiProxy;
  let aistudioResult = state.aistudio;
  let chatgpt2apiResult = state.chatgpt2api;
  let chromeBridgeResult = state.chromeBridge;
  let ruanyifengResult = state.ruanyifeng;
  let linuxdoResult = state.linuxdo;
  let chatPulseResult = state.chatPulse;

  // 1. Steam Workshop Fetch
  if (config.steam?.enabled) {
    const steamStart = Date.now();
    try {
      steamResults = await fetchSteamWorkshopMetrics(config.steam.items, config.proxy);
      const latency = Date.now() - steamStart;
      stateManager.updateHeartbeat('steam', {
        status: 'ok',
        latencyMs: latency,
        lastSuccess: new Date().toLocaleTimeString(),
        itemCount: steamResults.length
      });
      if (Array.isArray(steamResults) && steamResults.length > 0) {
        try {
          fs.writeFileSync(path.join(__dirname, '..', 'data', 'steam-cache.json'), JSON.stringify(steamResults, null, 2), 'utf-8');
        } catch (_) {}
      }
      stateManager.addLog('steam', `✅ Steam 创意工坊 ${steamResults.length} 项更新成功 (${latency}ms)`);
    } catch (err) {
      stateManager.updateHeartbeat('steam', { status: 'error' });
      stateManager.addLog('steam_error', `❌ Steam 更新异常: ${err.message}`);
    }
  }

  // 2. Airport Traffic Fetch (Live Only)
  if (config.airport?.enabled) {
    try {
      airportResult = await fetchAirportMetrics(config.airport, config.proxy);
      if (airportResult) {
        try {
          fs.writeFileSync(path.join(__dirname, '..', 'data', 'airport-cache.json'), JSON.stringify(airportResult, null, 2), 'utf-8');
        } catch (_) {}
        stateManager.updateHeartbeat('airport', {
          status: 'ok',
          source: airportResult.sourceDescription,
          lastSuccess: new Date().toLocaleTimeString()
        });
        const summaryStr = Array.isArray(airportResult.items)
          ? airportResult.items.map(it => `${it.name.split(' ')[0]}: 剩 ${it.remainingFormatted}`).join(' · ')
          : `来源: ${airportResult.sourceDescription}`;
        stateManager.addLog('airport', `✅ 机场流量数据同步成功 [${summaryStr}]`);
      } else {
        stateManager.updateHeartbeat('airport', {
          status: 'warning',
          source: '官网鉴权过期或订阅关闭 (已拦截脏数据)',
          lastSuccess: state.heartbeat.airport?.lastSuccess || '从未'
        });
        stateManager.addLog('airport_warn', `⚠️ 机场流量获取失败: 官网 Token 过期或订阅开关已关闭`);
      }
    } catch (err) {
      stateManager.updateHeartbeat('airport', { status: 'warning' });
      stateManager.addLog('airport_warn', `⚠️ 机场流量获取提示: ${err.message}`);
    }
  }

  // 3. Gemini 逆向反代服务 (8300)
  if (config.geminiProxy?.enabled !== false) {
    try {
      const geminiConfig = config.geminiProxy || { name: 'Gemini 逆向反代服务', url: 'http://127.0.0.1:8300' };
      geminiProxyResult = await fetchAIStudioMetrics(geminiConfig);
      stateManager.set('geminiProxy', geminiProxyResult);
      stateManager.updateHeartbeat('geminiProxy', {
        status: geminiProxyResult.isOnline ? 'ok' : 'offline',
        latencyMs: geminiProxyResult.latencyMs,
        uptime: geminiProxyResult.uptimeFormatted,
        lastSuccess: new Date().toLocaleTimeString()
      });
      const svcName = geminiProxyResult.name || 'Gemini 逆向反代服务';
      const svcPort = geminiProxyResult.port || 8300;
      if (geminiProxyResult.isOnline) {
        stateManager.addLog('gemini_proxy', `✅ ${svcName} 正常在线 (${svcPort}端口, ${geminiProxyResult.latencyMs}ms, 运行 ${geminiProxyResult.uptimeFormatted})`);
      } else {
        stateManager.addLog('gemini_offline', `⚠️ ${svcName} 未启动或未监听 ${svcPort} 端口`);
      }
    } catch (err) {
      stateManager.updateHeartbeat('geminiProxy', { status: 'offline' });
      stateManager.addLog('gemini_err', `Gemini 代理检查错误: ${err.message}`);
    }
  }

  // 3.1 Google AI Studio 原生服务 (7860)
  if (config.aistudio?.enabled) {
    try {
      aistudioResult = await fetchAIStudioMetrics(config.aistudio);
      stateManager.set('aistudio', aistudioResult);
      stateManager.updateHeartbeat('aistudio', {
        status: aistudioResult.isOnline ? 'ok' : 'offline',
        latencyMs: aistudioResult.latencyMs,
        uptime: aistudioResult.uptimeFormatted,
        lastSuccess: new Date().toLocaleTimeString()
      });
      const svcName = aistudioResult.name || 'Google AI Studio 原生服务';
      const svcPort = aistudioResult.port || 7860;
      if (aistudioResult.isOnline) {
        stateManager.addLog('aistudio', `✅ ${svcName} 正常在线 (${svcPort}端口, ${aistudioResult.latencyMs}ms, 运行 ${aistudioResult.uptimeFormatted})`);
      } else {
        stateManager.addLog('aistudio_offline', `⚠️ ${svcName} 未启动或未监听 ${svcPort} 端口`);
      }
    } catch (err) {
      stateManager.updateHeartbeat('aistudio', { status: 'offline' });
      stateManager.addLog('aistudio_err', `AIStudio 检查错误: ${err.message}`);
    }
  }

  // 3.5 ChatGPT2API Service Check
  if (config.chatgpt2api?.enabled) {
    try {
      chatgpt2apiResult = await fetchChatGPT2APIMetrics(config.chatgpt2api);
      stateManager.updateHeartbeat('chatgpt2api', {
        status: chatgpt2apiResult.isOnline ? (chatgpt2apiResult.upstreamOk ? 'ok' : 'warning') : 'offline',
        latencyMs: chatgpt2apiResult.latencyMs,
        version: chatgpt2apiResult.version,
        modelsCount: chatgpt2apiResult.modelsCount,
        lastSuccess: new Date().toLocaleTimeString()
      });
      if (chatgpt2apiResult.isOnline && chatgpt2apiResult.upstreamOk) {
        stateManager.addLog('chatgpt2api', `✅ ChatGPT2API 守护正常 (3000端口, v${chatgpt2apiResult.version}, 延迟 ${chatgpt2apiResult.latencyMs}ms)`);
      } else if (chatgpt2apiResult.isOnline) {
        stateManager.addLog('chatgpt2api_warn', `⚠️ ChatGPT2API 本地端口在线但上游异常: ${chatgpt2apiResult.upstreamError || '自动故障恢复中'}`);
      } else {
        stateManager.addLog('chatgpt2api_offline', `⚠️ ChatGPT2API 服务离线 (3000端口未监听)`);
      }
    } catch (err) {
      stateManager.updateHeartbeat('chatgpt2api', { status: 'offline' });
      stateManager.addLog('chatgpt2api_err', `ChatGPT2API 检查错误: ${err.message}`);
    }
  }

  // 3.55 Chrome DevTools 网关守护 (13579)
  if (config.chromeBridge?.enabled !== false) {
    try {
      chromeBridgeResult = await getChromeBridgeStatus();
      if (!chromeBridgeResult.isOnline) {
        stateManager.addLog('chrome_bridge_offline', 'Chrome DevTools 网关守护离线 (13579端口未监听)，正在尝试自动拉起...');
        const recovered = await startChromeBridge();
        if (recovered) {
          chromeBridgeResult = await getChromeBridgeStatus();
        }
      }
      stateManager.updateHeartbeat('chromeBridge', {
        status: chromeBridgeResult.isOnline ? 'ok' : 'offline',
        latencyMs: chromeBridgeResult.latencyMs,
        chromeRunning: chromeBridgeResult.chromeRunning,
        lastSuccess: new Date().toLocaleTimeString()
      });
      if (chromeBridgeResult.isOnline) {
        stateManager.addLog('chrome_bridge', `Chrome DevTools 网关守护正常在线 (13579端口, 延迟 ${chromeBridgeResult.latencyMs}ms, 宿主 WebSocket 常驻)`);
      } else {
        stateManager.addLog('chrome_bridge_offline', 'Chrome DevTools 网关守护离线 (13579端口自动拉起未就绪)');
      }
    } catch (err) {
      stateManager.updateHeartbeat('chromeBridge', { status: 'offline' });
      stateManager.addLog('chrome_bridge_err', `ChromeBridge 检查错误: ${err.message}`);
    }
  }

  // 3.6 Host System & Daemon Sentinel (宿主机运行态与孤儿进程自动守护)
  let hostSentinelResult = state.hostSentinel;
  if (config.hostSentinel?.enabled !== false) {
    try {
      hostSentinelResult = await fetchHostMetrics();
      
      // Dual-track protection: Track A (Routine >= 88%, 30min cooldown), Track B (Emergency >= 95%, 60s cooldown)
      const warningThreshold = config.hostSentinel?.commitWarningPercent ?? 88;
      const emergencyThreshold = config.hostSentinel?.commitEmergencyPercent ?? 95;
      const now = Date.now();
      const lastSuccessTime = state.lastAutoReapSuccessTime || 0;
      const lastEmergencyTime = state.lastAutoEmergencyTime || 0;

      const isEmergency = hostSentinelResult.commitPercent >= emergencyThreshold && (now - lastEmergencyTime > 60000);
      const isRoutine = hostSentinelResult.commitPercent >= warningThreshold && (now - lastSuccessTime > 1800000);

      if (config.hostSentinel?.autoReap && (isEmergency || isRoutine)) {
        state.lastAutoReapAttemptTime = now;
        if (isEmergency) state.lastAutoEmergencyTime = now;

        const modeStr = isEmergency ? `🚨 紧急危机防护 (${hostSentinelResult.commitPercent}% >= ${emergencyThreshold}%)` : `⚠️ 预警维护 (${hostSentinelResult.commitPercent}% >= ${warningThreshold}%)`;
        stateManager.addLog('host_sentinel', `${modeStr}：触发全局互斥顺序自愈管线 (孤儿收割 + 闲置工作集安全压缩)...`);

        const pipelineRes = await runSequentialMaintenancePipeline({
          trimWorkingset: config.hostSentinel?.autoTrimIdleDev !== false,
          pruneLogs: false // Pruning logs runs on its own 12h schedule below
        });

        if (pipelineRes.success && pipelineRes.metrics) {
          state.lastAutoReapSuccessTime = Date.now();
          hostSentinelResult = pipelineRes.metrics;
          const reapRaw = pipelineRes.reap?.metrics?.lastReap?.raw || pipelineRes.reap?.output || '已执行';
          stateManager.addLog('host_sentinel', `🧹 顺序维护完成: 耗时 ${pipelineRes.durationMs}ms | 孤儿=${reapRaw}${pipelineRes.trim?.success ? ' | 闲置工作集已安全压缩' : ''}`);
        } else if (pipelineRes.skipped) {
          stateManager.addLog('host_sentinel', `ℹ️ 维护管线提示: ${pipelineRes.reason}`);
        }
      }

      // Windows 语音输入栈 (TextInputHost) 维养防干扰铁律：
      // 严禁仅因 400MB 正常模型内存就在工作期间盲目强杀。
      // 仅在显式开启 autoResetVoiceStack、且句柄严重失控 (audiodgHandles > 4500) 或内存异常飙升 (>1000MB) 时在非工作期介入
      const autoVoice = config.hostSentinel?.autoResetVoiceStack === true;
      const adHandles = hostSentinelResult.voiceStack?.audiodgHandles || 0;
      const tiMem = hostSentinelResult.voiceStack?.textInputMemMB || 0;
      const isSevereLeak = adHandles > 4500 || tiMem > 1000;
      const lastVoiceReset = state.lastAutoVoiceResetTime || 0;
      if (autoVoice && isSevereLeak && (now - lastVoiceReset > 86400000)) { // 严重泄漏且至少间隔 24 小时
        state.lastAutoVoiceResetTime = now;
        stateManager.addLog('host_sentinel', `⚠️ 检测到音频栈严重句柄泄漏 (audiodg Handles=${adHandles}, Memory=${tiMem}MB)，执行安全平滑重置...`);
        resetVoiceStack().catch(() => {});
      }

      // Antigravity tasks auto-prune check: run every 12 hours
      const lastPruneTime = state.lastAntigravityPruneTime || 0;
      if (now - lastPruneTime > 43200000) { // 12 hours
        state.lastAntigravityPruneTime = now;
        pruneAntigravityLogs(3).then(res => {
          if (res.success) {
            stateManager.addLog('host_sentinel', `🧹 Antigravity 历史任务日志自净: ${res.output}`);
          }
        }).catch(() => {});
      }

      stateManager.updateHeartbeat('hostSentinel', {
        status: hostSentinelResult.commitPercent >= warningThreshold ? 'warning' : 'ok',
        uptime: hostSentinelResult.uptimeFormatted,
        commitPercent: hostSentinelResult.commitPercent,
        lastSuccess: new Date().toLocaleTimeString()
      });
      stateManager.set('hostSentinel', hostSentinelResult);
    } catch (err) {
      stateManager.updateHeartbeat('hostSentinel', { status: 'offline' });
      stateManager.addLog('host_sentinel_err', `宿主机守护检查异常: ${err.message}`);
    }
  }

  // 4. Ruanyifeng Weekly Fetch
  if (config.ruanyifeng?.enabled) {
    try {
      ruanyifengResult = await fetchRuanyifengMetrics(config.ruanyifeng, config.proxy);
      stateManager.updateHeartbeat('ruanyifeng', {
        status: ruanyifengResult.status === 'ok' ? 'ok' : 'warning',
        issue: ruanyifengResult.issueNumber ? `第${ruanyifengResult.issueNumber}期` : '获取中',
        lastSuccess: new Date().toLocaleTimeString()
      });
      stateManager.addLog('ruanyifeng', `✅ 阮一峰周刊更新成功 (最新第 ${ruanyifengResult.issueNumber || 0} 期: ${ruanyifengResult.leadTitle || '暂无'})`);
    } catch (err) {
      stateManager.updateHeartbeat('ruanyifeng', { status: 'error' });
      stateManager.addLog('ruanyifeng_err', `阮一峰周刊抓取异常: ${err.message}`);
    }
  }

  // 5. LINUX DO Topics Fetch
  if (config.linuxdo?.enabled) {
    try {
      linuxdoResult = await fetchLinuxdoMetrics(config.linuxdo, config.proxy);
      stateManager.updateHeartbeat('linuxdo', {
        status: linuxdoResult.status === 'ok' ? 'ok' : 'warning',
        count: linuxdoResult.topics?.length || 0,
        lastSuccess: new Date().toLocaleTimeString()
      });
      stateManager.addLog('linuxdo', `✅ LINUX DO 社区热点更新成功 (${linuxdoResult.topics?.length || 0} 条高赞前沿讨论)`);
    } catch (err) {
      stateManager.updateHeartbeat('linuxdo', { status: 'error' });
      stateManager.addLog('linuxdo_err', `LINUX DO 抓取异常: ${err.message}`);
    }
  }

  // 5.1 LINUX DO Weekly Email Digest (Discourse Digest from QQMail)
  try {
    await checkLinuxDoWeeklyDigest('scheduled');
  } catch (emailDigestErr) {
    console.warn('[Scheduler] LINUX DO email digest check warning:', emailDigestErr.message);
  }

  // 6. YouTube Channel Fetch
  let youtubeResult = state.youtube;
  if (config.youtube?.enabled) {
    try {
      youtubeResult = await fetchYouTubeMetrics(config.youtube, config.proxy);
      stateManager.updateHeartbeat('youtube', {
        status: youtubeResult.status,
        subscribers: youtubeResult.currentSubscribers,
        watchHours: youtubeResult.watchHours28d,
        lastSuccess: youtubeResult.status === 'ok' ? new Date().toLocaleTimeString() : (state.heartbeat.youtube?.lastSuccess || '从未'),
        isStale: youtubeResult.isStale
      });
      if (youtubeResult.status === 'ok') {
        stateManager.addLog('youtube', `✅ YouTube 频道数据就绪 (${youtubeResult.channelName}, ${youtubeResult.currentSubscribers}位订阅, 28天观看${youtubeResult.watchHours28d}h)`);
      } else if (youtubeResult.status === 'warning') {
        stateManager.addLog('youtube_warn', `🟡 YouTube 频道数据已滞后 (${youtubeResult.lastUpdatedDesc}更新, 建议在浏览器访问 Studio 同步)`);
      } else {
        stateManager.addLog('youtube_err', `❌ YouTube 频道数据不可用: ${youtubeResult.error || '未初始化'}`);
      }
    } catch (err) {
      stateManager.updateHeartbeat('youtube', { status: 'error' });
      stateManager.addLog('youtube_err', `YouTube 频道抓取异常: ${err.message}`);
    }
  }

  // 7. Gamedev & Engine Intelligence Fetch
  let gamedevResult = state.gamedev;
  if (config.gamedev?.enabled) {
    try {
      gamedevResult = await fetchGamedevMetrics({ ...config.gamedev, reddit: config.reddit }, config.proxy);
      stateManager.updateHeartbeat('gamedev', {
        status: gamedevResult.status === 'ok' ? 'ok' : 'warning',
        count: gamedevResult.articles?.length || 0,
        lastSuccess: new Date().toLocaleTimeString()
      });
      stateManager.addLog('gamedev', `✅ 独立游戏与引擎前沿更新成功 (${gamedevResult.articles?.length || 0} 篇前沿实战文章)`);
    } catch (err) {
      stateManager.updateHeartbeat('gamedev', { status: 'error' });
      stateManager.addLog('gamedev_err', `独立游戏资讯抓取异常: ${err.message}`);
    }
  }

  // 7.2 GCORES (机核网游戏资讯、深度文章与 Gadio 电台)
  let gcoresResult = state.gcores;
  if (config.gcores?.enabled !== false) {
    try {
      gcoresResult = await fetchGcoresMetrics(config.gcores || {});
      stateManager.set('gcores', gcoresResult);
      stateManager.updateHeartbeat('gcores', {
        status: gcoresResult.status === 'ok' ? 'ok' : (gcoresResult.status === 'error' ? 'error' : 'warning'),
        newsCount: gcoresResult.news?.length || 0,
        articlesCount: gcoresResult.articles?.length || 0,
        radiosCount: gcoresResult.radios?.length || 0,
        lastSuccess: new Date().toLocaleTimeString()
      });
      stateManager.addLog('gcores', `✅ 机核 GCORES 更新成功 (${gcoresResult.news?.length || 0} 篇资讯 / ${gcoresResult.radios?.length || 0} 期电台)`);
    } catch (err) {
      stateManager.updateHeartbeat('gcores', { status: 'error' });
      stateManager.addLog('gcores_err', `机核 GCORES 抓取异常: ${err.message}`);
    }
  }

  // 7.5 X (Twitter) Metrics Fetch
  let twitterResult = state.twitter;
  if (config.twitter?.enabled) {
    try {
      twitterResult = await fetchTwitterMetrics(config.twitter, config.proxy);
      stateManager.updateHeartbeat('twitter', {
        status: twitterResult.status === 'ok' ? 'ok' : (twitterResult.status === 'session_expired' ? 'warning' : 'error'),
        count: twitterResult.tweets?.length || 0,
        sessionStatus: twitterResult.status,
        lastSuccess: new Date().toLocaleTimeString()
      });
      if (twitterResult.status === 'session_expired') {
        stateManager.addLog('twitter_warn', `🟡 X (Twitter) 会话凭据已过期: 请更新 sessions.json 中的 auth_token`);
      } else if (twitterResult.status === 'stale' || twitterResult.status === 'error') {
        stateManager.addLog('twitter_warn', `🟡 X (Twitter) 抓取降级 (${twitterResult.error || twitterResult.status})，沿用旧缓存`);
      } else {
        stateManager.addLog('twitter', `✅ X (Twitter) 前沿推文同步成功 (${twitterResult.tweets?.length || 0} 条博主前沿动向)`);
      }
    } catch (err) {
      stateManager.updateHeartbeat('twitter', { status: 'error' });
      stateManager.addLog('twitter_err', `X (Twitter) 同步异常: ${err.message}`);
    }
  }

  // 7.6 Telegram Metrics Fetch
  let telegramResult = state.telegram;
  if (config.telegram?.enabled) {
    try {
      telegramResult = await fetchTelegramMetrics(config.telegram, config.proxy);
      stateManager.set('telegram', telegramResult);
      stateManager.updateHeartbeat('telegram', {
        status: telegramResult.status === 'ok' ? 'ok' : 'error',
        count: telegramResult.messages?.length || 0,
        channelCount: telegramResult.channels?.length || 0,
        lastSuccess: new Date().toLocaleTimeString()
      });
      stateManager.addLog('telegram', `✅ Telegram 资讯同步成功 (${telegramResult.messages?.length || 0} 条前沿消息)`);
    } catch (err) {
      stateManager.updateHeartbeat('telegram', { status: 'error' });
      stateManager.addLog('telegram_err', `Telegram 同步异常: ${err.message}`);
    }
  }

  // 7.7 Specialized & Social Stream Intelligence Fetch (Chuhaiqu / Douyin / Xiaohongshu / Bilibili / Curated SOP)
  let specResult = null;
  try {
    specResult = await fetchSpecializedMetrics(config.specialized || {}, config.proxy);
    stateManager.updateHeartbeat('specialized', {
      status: specResult.status === 'ok' ? 'ok' : 'warning',
      specializedCount: specResult.specializedCount || 0,
      generalCount: specResult.generalCount || 0,
      lastSuccess: new Date().toLocaleTimeString()
    });
    stateManager.addLog('intel', `✅ 专项与社媒三层情报流同步成功 (专项干货 ${specResult.specializedCount || 0} 条 · 社媒推荐流 ${specResult.generalCount || 0} 条)`);
  } catch (specErr) {
    stateManager.addLog('intel_err', `专项情报流同步异常: ${specErr.message}`);
  }

  // 7.8 社群与通信情报 (Chat Pulse) 增量嗅探与研判 (CP-M3)
  try {
    const cpRes = await syncChatPulseIncremental();
    chatPulseResult = cpRes.data;
    const hbStatus = (cpRes.channels?.wechat?.status === 'offline' && cpRes.channels?.qq?.status === 'offline') ? 'warning' : 'ok';
    stateManager.updateHeartbeat('chatPulse', {
      status: hbStatus,
      isNewSynthesis: cpRes.isNewSynthesis,
      wechatCount: cpRes.wechatCount || 0,
      qqCount: cpRes.qqCount || 0,
      lastSuccess: cpRes.lastSynthesizedAt ? new Date(cpRes.lastSynthesizedAt).toLocaleTimeString() : (state.heartbeat.chatPulse?.lastSuccess || '从未')
    });
    if (cpRes.isNewSynthesis) {
      stateManager.addLog('chat_pulse', `💬 社群通信情报已触发差分研判 (微信: ${cpRes.wechatCount} 条, QQ: ${cpRes.qqCount} 条)`);
    } else {
      stateManager.addLog('chat_pulse', `💬 社群通信情报保持静默复用 (无新消息，0-Token 消耗)`);
    }
  } catch (cpErr) {
    stateManager.updateHeartbeat('chatPulse', { status: 'error' });
    stateManager.addLog('chat_pulse_err', `社群通信情报同步异常: ${cpErr.message}`);
  }

  // 8. AI Intelligence Synthesis
  let aiDigestResult = state.aiDigest;
  try {
    const latestChatIntel = chatPulseResult || (await getLatestChatSnapshot())?.intel || null;
    const specializedItems = specResult?.items?.length
      ? specResult.items
      : getSpecializedItems({ limit: 40 });
    const resolvedLlm = await resolveLlmTarget(config);
    aiDigestResult = await synthesizeIntelligence(
      {
        gamedevArticles: [
          ...(gamedevResult?.articles || []),
          ...(gcoresResult?.news || []).slice(0, 10),
          ...(gcoresResult?.articles || []).slice(0, 4),
          ...((gcoresResult?.weeklyRadios || []).slice(0, 1).map(w => ({
            title: w.title,
            url: w.url,
            source: '机核文章',
            publishedAt: w.publishedAt,
            snippet: w.desc || w.title,
            fullText: w.timelineSummary || w.desc || w.title
          })))
        ],
        linuxdoTopics: linuxdoResult?.topics || [],
        ruanyifeng: ruanyifengResult,
        youtube: youtubeResult,
        twitter: twitterResult,
        telegram: telegramResult,
        airport: airportResult,
        steam: steamResults,
        chatPulse: latestChatIntel,
        specialized: specializedItems
      },
      {
        llmUrl: resolvedLlm.url,
        llmModel: resolvedLlm.model,
        llmApiKey: resolvedLlm.apiKey
      }
    );
    const aiHealth = aiDigestResult?.aiHealth || { healthy: true, consecutiveFailures: 0 };
    stateManager.updateHeartbeat('aiDigest', {
      status: 'ok',
      aiStatus: aiDigestResult?.aiStatus,
      consecutiveFailures: aiHealth.consecutiveFailures || 0,
      lastError: aiHealth.lastError || null,
      lastSuccess: aiHealth.lastSuccessTime ? new Date(aiHealth.lastSuccessTime).toLocaleTimeString() : (state.heartbeat.aiDigest?.lastSuccess || '从未')
    });

    if (aiHealth.healthy && aiDigestResult?.aiStatus === 'llm_synthesized' && !aiDigestResult.fromCache) {
      stateManager.addLog('ai_digest', `✨ AI 全息情报提炼完成: ${aiDigestResult.globalPulse.slice(0, 30)}...`);
    } else if (aiDigestResult?.fromCache) {
      stateManager.addLog('ai_digest', `ℹ️ AI 研报已自动复用热快照 (后台静默自愈就绪)`);
    }
  } catch (aiErr) {
    stateManager.updateHeartbeat('aiDigest', { status: 'ok', lastError: aiErr.message });
    stateManager.addLog('ai_digest', `ℹ️ AI 情报静默自愈 (已保留热快照): ${aiErr.message}`);
  }

  // 9. Record Snapshot
  try {
    recordSnapshot(steamResults, airportResult);
  } catch (err) {
    stateManager.addLog('store_error', `快照写入失败: ${err.message}`);
  }

  // 9.5 Sync Long-Term Intelligence Memory (FTS5 / Knowledge Base)
  try {
    const memoryCount = syncAllDataToMemory();
    stateManager.addLog('memory', `🧠 长期情报记忆库已自动增量同步索引 (${memoryCount} 篇多源情报)`);
  } catch (memErr) {
    console.warn('[Scheduler] Memory sync warning:', memErr.message);
  }

  // 9.6 Opportunistic Data Retention Check
  try {
    await checkAndRunDataRetention('scheduled');
  } catch (_) {}

  // 9.7 Non-blocking Per-Item Incremental Enrichment (8300 / gemini-4-hydrogen)
  runIncrementalEnrichment({ limitPerPlatform: 30 }).catch(err => {
    console.warn('[Scheduler] Incremental enrichment warning:', err.message);
  });

  // 10. Update State (attach existing SQLite enrichments)
  if (linuxdoResult?.topics) linuxdoResult.topics = attachEnrichments('linuxdo', linuxdoResult.topics);
  if (gamedevResult?.articles) gamedevResult.articles = attachEnrichments('gamedev', gamedevResult.articles);
  if (twitterResult?.tweets) twitterResult.tweets = attachEnrichments('twitter', twitterResult.tweets);
  if (telegramResult?.messages) telegramResult.messages = attachEnrichments('telegram', telegramResult.messages);

  state.steam = steamResults;
  state.airport = airportResult;
  state.geminiProxy = geminiProxyResult;
  state.aistudio = aistudioResult;
  state.chatgpt2api = chatgpt2apiResult;
  state.chromeBridge = chromeBridgeResult;
  state.hostSentinel = hostSentinelResult;
  state.ruanyifeng = ruanyifengResult;
  state.linuxdo = linuxdoResult;
  state.youtube = youtubeResult;
  state.gamedev = gamedevResult;
  state.twitter = twitterResult;
  state.telegram = telegramResult;
  state.aiDigest = aiDigestResult;
  state.chatPulse = chatPulseResult;
  state.lastUpdated = new Date().toISOString();
  state.refreshCount++;

  const totalTime = Date.now() - startTime;
  stateManager.addLog('success', `本轮同步全部完成 (总耗时 ${totalTime}ms)`);
  } catch (err) {
    stateManager.addLog('error', `本轮同步发生非预期错误: ${err.message}`);
  } finally {
    state.isRefreshing = false;
    state.refreshStartedAt = null;
  }
}

export { checkLinuxDoWeeklyDigest };
