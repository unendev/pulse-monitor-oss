import { fetchAIStudioMetrics } from '../providers/aistudio.js';
import { getHealthState } from './synthesizer.js';
import { stateManager } from './stateManager.js';
import { loadConfig } from './scheduler.js';
import { startGeminiProxy, restartGeminiProxy } from '../daemons/aiStudioDaemon.js';

let monitorInterval = null;
let isChecking = false;

const monitorState = {
  isRunning: false,
  intervalSeconds: 60,
  lastCheckTime: null,
  lastSuccessfulPing: null,
  consecutiveServiceDown: 0,
  lastLogHeartbeatTime: 0,
  service: {
    isOnline: false,
    latencyMs: null,
    uptimeFormatted: null,
    port: 8300,
    error: null
  },
  accountPool: {
    total: 0,
    healthy: 0,
    cooldown: 0,
    expired: 0,
    currentIndex: 0,
    accounts: []
  },
  synthesis: {
    healthy: true,
    consecutiveFailures: 0,
    lastSuccessTime: null,
    lastError: null,
    outageMinutes: 0
  },
  alerts: []
};

function recordAlert(level, message) {
  const alertItem = {
    time: new Date().toISOString(),
    level,
    message
  };
  monitorState.alerts.unshift(alertItem);
  if (monitorState.alerts.length > 30) {
    monitorState.alerts.pop();
  }
}

/**
 * Perform a single comprehensive health check across 8300 service, account pool, and synthesis engine
 */
export async function checkGeminiAndSynthesisHealth(manualTrigger = false) {
  if (isChecking) return monitorState;
  isChecking = true;

  try {
    const config = loadConfig();
    const aistudioCfg = config.geminiProxy || {};
    const now = Date.now();
    monitorState.lastCheckTime = new Date().toISOString();

    // 1. Check Gemini Reverse Proxy (8300) & Account Pool
    let aistudioMetrics = null;
    try {
      aistudioMetrics = await fetchAIStudioMetrics(aistudioCfg);
    } catch (err) {
      aistudioMetrics = {
        isOnline: false,
        status: 'offline',
        error: err.message,
        latencyMs: null,
        port: 8300
      };
    }

    monitorState.service.isOnline = aistudioMetrics.isOnline;
    monitorState.service.latencyMs = aistudioMetrics.latencyMs;
    monitorState.service.uptimeFormatted = aistudioMetrics.uptimeFormatted || null;
    monitorState.service.port = aistudioMetrics.port || 8300;
    monitorState.service.error = aistudioMetrics.error || null;

    if (aistudioMetrics.isOnline) {
      monitorState.lastSuccessfulPing = monitorState.lastCheckTime;
      const prevDown = monitorState.consecutiveServiceDown;
      monitorState.consecutiveServiceDown = 0;
      if (prevDown >= 2) {
        stateManager.addLog('success', `🟢 [TimerMonitor] Gemini 8300 逆向反代服务已恢复在线 (${aistudioMetrics.latencyMs}ms)`);
        recordAlert('info', `Gemini 8300 服务恢复在线`);
      }

      // Update Account Pool metrics
      if (aistudioMetrics.accountPool) {
        const pool = aistudioMetrics.accountPool;
        monitorState.accountPool = {
          total: pool.total || 0,
          healthy: pool.healthy || 0,
          cooldown: pool.cooldown || 0,
          expired: pool.expired || 0,
          currentIndex: pool.currentIndex || 0,
          accounts: pool.accounts || []
        };

        // Alert if available accounts are critically low
        if (pool.total > 2 && pool.healthy <= 2) {
          const warnMsg = `⚠️ [TimerMonitor] Gemini 账号池可用账号不足: 仅剩 ${pool.healthy}/${pool.total} 可用 (冷却中: ${pool.cooldown}, 已失效: ${pool.expired})`;
          stateManager.addLog('warning', warnMsg);
          recordAlert('warning', warnMsg);
        }
      }
    } else {
      monitorState.consecutiveServiceDown++;
      const downCount = monitorState.consecutiveServiceDown;
      const errMsg = `Gemini 8300 服务离线 (${aistudioMetrics.error || '未响应'})`;
      recordAlert('error', errMsg);

      if (downCount === 1) {
        stateManager.addLog('warning', `⚠️ [TimerMonitor] Gemini 8300 逆向反代服务未响应，检测重试中...`);
      } else if (downCount >= 2) {
        stateManager.addLog('aistudio_offline', `🔴 [TimerMonitor Alert] Gemini 8300 连续 ${downCount} 次未响应，正在自动拉起守护进程自愈...`);
        try {
          startGeminiProxy();
        } catch (healErr) {
          console.warn('[TimerMonitor] Auto-start GeminiProxy failed:', healErr.message);
        }
      }
    }

    // 2. Check AI Digest Synthesis Engine Health
    try {
      const synHealth = getHealthState();
      monitorState.synthesis = synHealth;

      if (!synHealth.healthy) {
        const failCount = synHealth.consecutiveFailures;
        if (failCount >= 2) {
          const synErrMsg = `🔴 [TimerMonitor Alert] AI 研判连续 ${failCount} 次失败 (已停摆 ${synHealth.outageMinutes} 分钟): ${synHealth.lastError || '未知错误'}`;
          stateManager.addLog('ai_digest_err', synErrMsg);
          recordAlert('error', synErrMsg);

          // Only trigger restart if 8300 itself is offline or unresponsive, and throttle restarts to at most once per 15 mins
          const lastRestart = monitorState.lastAutoRestartTime || 0;
          if (!aistudioMetrics.isOnline && failCount >= 4 && (now - lastRestart > 900000)) {
            monitorState.lastAutoRestartTime = now;
            stateManager.addLog('warning', `⚡ [TimerMonitor AutoHeal] Gemini 8300 服务离线且研判失败，触发热重启以重置连接池...`);
            restartGeminiProxy().catch(err => console.warn('[TimerMonitor] Auto restart failed:', err.message));
          }
        }
      }
    } catch (synErr) {
      console.warn('[TimerMonitor] Failed to probe synthesis health:', synErr.message);
    }

    // 3. Periodic Heartbeat Summary (every 5 minutes or when triggered manually)
    if (manualTrigger || (now - monitorState.lastLogHeartbeatTime > 300000)) {
      monitorState.lastLogHeartbeatTime = now;
      if (monitorState.service.isOnline) {
        const p = monitorState.accountPool;
        const syn = monitorState.synthesis;
        const poolDesc = p.total > 0 ? `账号池: ${p.healthy}/${p.total} 健康 (当前首选: #${p.currentIndex})` : '账号池托管中';
        const synDesc = syn.healthy ? '研判: 正常' : `研判: 波动 (失败 ${syn.consecutiveFailures} 次)`;
        stateManager.addLog('aistudio', `🧠 [TimerMonitor] 8300 在线 (${monitorState.service.latencyMs}ms) | ${poolDesc} | ${synDesc}`);
      }
    }

    return monitorState;
  } finally {
    isChecking = false;
  }
}

/**
 * Start the periodic timer monitor
 */
export function startGeminiTimerMonitor(intervalSeconds = 60) {
  if (monitorInterval) {
    clearInterval(monitorInterval);
    monitorInterval = null;
  }

  monitorState.isRunning = true;
  monitorState.intervalSeconds = intervalSeconds;
  const intervalMs = Math.max(15, intervalSeconds) * 1000;

  console.log(`[TimerMonitor] 🚀 Gemini 8300 与账号池/研判定时监控已启动 (周期: ${intervalSeconds}秒)`);
  stateManager.addLog('info', `⏱️ Gemini 8300 与账号池定时监控已激活 (检测周期: 每 ${intervalSeconds} 秒)`);

  // Initial check after 2 seconds
  const initTimer = setTimeout(() => {
    checkGeminiAndSynthesisHealth().catch(err => console.warn('[TimerMonitor Init Err]:', err.message));
  }, 2000);
  if (initTimer?.unref) initTimer.unref();

  monitorInterval = setInterval(() => {
    checkGeminiAndSynthesisHealth().catch(err => console.warn('[TimerMonitor Ticker Err]:', err.message));
  }, intervalMs);
  if (monitorInterval?.unref) monitorInterval.unref();
}

/**
 * Stop the periodic timer monitor
 */
export function stopGeminiTimerMonitor() {
  if (monitorInterval) {
    clearInterval(monitorInterval);
    monitorInterval = null;
  }
  monitorState.isRunning = false;
  console.log('[TimerMonitor] ⏹️ Gemini 定时监控已停止');
}

/**
 * Get the current real-time monitoring report
 */
export function getGeminiMonitorReport() {
  return {
    ...monitorState,
    currentTime: new Date().toISOString()
  };
}
