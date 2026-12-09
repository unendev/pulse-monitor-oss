import { fetch as undiciFetch } from 'undici';
import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';

let lastHealTime = 0;
let activeHealPromise = null;
const HEAL_COOLDOWN_MS = 45000; // 45s cooldown between auto-heals
const SCRIPT_TIMEOUT_MS = 15000;

function runPowerShellScript(scriptPath, cwd) {
  return new Promise((resolve, reject) => {
    const proc = spawn('powershell.exe', ['-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
      cwd,
      windowsHide: true,
      stdio: 'ignore'
    });

    const timer = setTimeout(() => {
      try { proc.kill(); } catch (_) {}
      reject(new Error(`Script timed out after ${SCRIPT_TIMEOUT_MS}ms: ${path.basename(scriptPath)}`));
    }, SCRIPT_TIMEOUT_MS);

    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 || code === null) {
        resolve();
      } else {
        reject(new Error(`Script exited with code ${code}: ${path.basename(scriptPath)}`));
      }
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function summarizeAccounts(payload) {
  const items = Array.isArray(payload?.items) ? payload.items : [];
  const isFree = (acc) => String(acc?.plan || '').toLowerCase() === 'free';
  return {
    total: Number.isFinite(payload?.all_total) ? payload.all_total : items.length,
    enabled: items.filter((a) => Boolean(a?.enabled)).length,
    available: items.filter((a) => Boolean(a?.available)).length,
    freeEnabled: items.filter((a) => Boolean(a?.enabled) && isFree(a)).length,
    freeTotal: items.filter((a) => isFree(a)).length,
    plusEnabled: items.filter((a) => Boolean(a?.enabled) && !isFree(a)).length,
    plusTotal: items.filter((a) => !isFree(a)).length
  };
}

/**
 * Execute silent service restart for self-healing (single-flight + cooldown guarded)
 */
export async function healChatGPT2APIService(config = {}) {
  const serviceDir = config.serviceDir || 'd:\\Study\\Vue-\\chatgpt2api';
  const stopScript = path.join(serviceDir, 'scripts', 'stop_service.ps1');
  const startScript = path.join(serviceDir, 'scripts', 'start_service.ps1');

  if (!fs.existsSync(serviceDir)) {
    throw new Error(`Service directory not found: ${serviceDir}`);
  }

  if (activeHealPromise) {
    return activeHealPromise;
  }

  const now = Date.now();
  if (now - lastHealTime < HEAL_COOLDOWN_MS) {
    const waitSecs = Math.ceil((HEAL_COOLDOWN_MS - (now - lastHealTime)) / 1000);
    return {
      success: false,
      skipped: true,
      reason: `自愈保护冷却中 (请等待 ${waitSecs} 秒)`,
      timestamp: new Date().toISOString()
    };
  }

  lastHealTime = now;
  activeHealPromise = (async () => {
    try {
      await runPowerShellScript(stopScript, serviceDir);
      await new Promise((r) => setTimeout(r, 1500));
      await runPowerShellScript(startScript, serviceDir);
      lastHealTime = Date.now();
      return {
        success: true,
        message: '已触发 ChatGPT2API 静默重启自愈流水线',
        timestamp: new Date().toISOString()
      };
    } catch (err) {
      return {
        success: false,
        error: `重启自愈失败: ${err.message}`,
        timestamp: new Date().toISOString()
      };
    } finally {
      activeHealPromise = null;
    }
  })();

  return activeHealPromise;
}

/**
 * Fetch health & runtime metrics for ChatGPT2API
 */
export async function fetchChatGPT2APIMetrics(config = {}) {
  const baseUrl = config.url || 'http://127.0.0.1:3000';
  const cleanUrl = baseUrl.replace(/\/+$/, '');
  const versionUrl = `${cleanUrl}/version`;
  const modelsUrl = `${cleanUrl}/v1/models`;
  const accountsUrl = `${cleanUrl}/api/accounts`;
  const authKey = config.authKey || 'chatgpt2api-admin-key-2026';
  const authHeaders = {
    'Authorization': `Bearer ${authKey}`,
    'Accept': 'application/json'
  };
  const startTime = Date.now();

  try {
    // 1. Check local listener version
    const vRes = await undiciFetch(versionUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(3000)
    });

    if (!vRes.ok) {
      throw new Error(`Local port responded HTTP ${vRes.status}`);
    }

    const vData = await vRes.json();
    const version = vData.version || '3.2.3';

    // 2. Probe models, real account pool, and Sentinel Solver in parallel
    const [modelsResult, accountsResult, sentinelResult] = await Promise.allSettled([
      undiciFetch(modelsUrl, {
        method: 'GET',
        headers: authHeaders,
        signal: AbortSignal.timeout(6000)
      }),
      undiciFetch(accountsUrl, {
        method: 'GET',
        headers: authHeaders,
        signal: AbortSignal.timeout(4000)
      }),
      undiciFetch('http://127.0.0.1:35780/health', {
        method: 'GET',
        signal: AbortSignal.timeout(2000)
      })
    ]);

    let modelsCount = 0;
    let upstreamOk = false;
    let upstreamError = null;

    if (modelsResult.status === 'fulfilled') {
      const mRes = modelsResult.value;
      if (mRes.ok) {
        const mData = await mRes.json();
        const models = Array.isArray(mData.data) ? mData.data : (mData.models || []);
        modelsCount = models.length;
        upstreamOk = true;
      } else {
        upstreamError = `Upstream HTTP ${mRes.status}`;
      }
    } else {
      upstreamError = modelsResult.reason?.message || 'Models probe failed';
    }

    let accountStats = null;
    if (accountsResult.status === 'fulfilled' && accountsResult.value.ok) {
      try {
        const aData = await accountsResult.value.json();
        accountStats = summarizeAccounts(aData);
      } catch (_) {}
    }

    let sentinel = { isOnline: false, ready: false };
    if (sentinelResult.status === 'fulfilled' && sentinelResult.value.ok) {
      try {
        const sData = await sentinelResult.value.json();
        sentinel = {
          isOnline: true,
          ready: Boolean(sData.ready),
          pageAgeSeconds: sData.page_age_seconds,
          lastError: sData.last_error
        };
      } catch (_) {}
    }

    const latencyMs = Date.now() - startTime;
    const isHealthy = upstreamOk && sentinel.isOnline && sentinel.ready;

    // Trigger self-healing only when port/upstream/sentinel actually degrades
    if (!isHealthy && config.autoHeal) {
      healChatGPT2APIService(config).catch(() => {});
    }

    return {
      name: config.name || 'ChatGPT2API 服务',
      url: baseUrl,
      version,
      status: isHealthy ? 'online' : 'upstream_degraded',
      isOnline: true,
      upstreamOk,
      upstreamError,
      sentinel,
      port: 3000,
      latencyMs,
      modelsCount,
      accountStats,
      autoHealEnabled: Boolean(config.autoHeal),
      fetchedAt: new Date().toISOString()
    };
  } catch (err) {
    // Port 3000 is completely down
    if (config.autoHeal) {
      healChatGPT2APIService(config).catch(() => {});
    }

    return {
      name: config.name || 'ChatGPT2API 服务',
      url: baseUrl,
      version: null,
      status: 'offline',
      isOnline: false,
      upstreamOk: false,
      accountStats: null,
      port: 3000,
      latencyMs: null,
      error: err.message,
      autoHealEnabled: Boolean(config.autoHeal),
      fetchedAt: new Date().toISOString()
    };
  }
}
