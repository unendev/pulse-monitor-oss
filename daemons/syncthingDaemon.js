import path from 'path';
import fs from 'fs';
import { spawn } from 'child_process';
import { fetch } from 'undici';
import { stateManager } from '../services/stateManager.js';
import { loadConfig } from '../services/scheduler.js';

let syncthingProcess = null;
let isStopping = false;
let isSpawnedByPulse = false;
let statusPollTimer = null;

const DEFAULT_API_URL = 'http://127.0.0.1:8384';
let cachedApiKey = null;

/**
 * Retrieve Syncthing API key from config.xml or fallback
 */
export function getSyncthingApiKey() {
  if (cachedApiKey) return cachedApiKey;
  try {
    const configPath = path.join(
      process.env.LOCALAPPDATA || 'C:\\Users\\a1634\\AppData\\Local',
      'Syncthing',
      'config.xml'
    );
    if (fs.existsSync(configPath)) {
      const content = fs.readFileSync(configPath, 'utf-8');
      const match = content.match(/<apikey>([^<]+)<\/apikey>/);
      if (match && match[1]) {
        cachedApiKey = match[1].trim();
        return cachedApiKey;
      }
    }
  } catch (_) {}
  return 'Jh6JzYniYGTPRTzpurXAcbFiTGjoGJJS';
}

/**
 * Check if Syncthing GUI/API is already responding
 */
export async function isSyncthingAlive() {
  try {
    const res = await fetch(`${DEFAULT_API_URL}/rest/noauth/health`, {
      signal: AbortSignal.timeout(2000)
    });
    return res.ok;
  } catch (_) {
    return false;
  }
}

/**
 * Find syncthing executable path
 */
export function findSyncthingExe() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft\\WinGet\\Links\\syncthing.exe'),
    'C:\\Users\\a1634\\AppData\\Local\\Microsoft\\WinGet\\Links\\syncthing.exe',
    'syncthing.exe',
    'syncthing'
  ];

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'syncthing';
}

/**
 * Query live device and folder metrics from Syncthing API
 */
export async function fetchSyncthingMetrics() {
  const apiKey = getSyncthingApiKey();
  const headers = { 'X-API-Key': apiKey };

  try {
    const isAlive = await isSyncthingAlive();
    if (!isAlive) {
      return {
        isOnline: false,
        phoneConnected: false,
        phoneLastSeen: null,
        phoneAddress: null,
        inBytes: 0,
        outBytes: 0,
        folders: []
      };
    }

    const [connRes, sysRes] = await Promise.all([
      fetch(`${DEFAULT_API_URL}/rest/system/connections`, { headers, signal: AbortSignal.timeout(3000) }).then(r => r.json()).catch(() => ({})),
      fetch(`${DEFAULT_API_URL}/rest/system/status`, { headers, signal: AbortSignal.timeout(3000) }).then(r => r.json()).catch(() => ({}))
    ]);

    const connections = connRes?.connections || {};
    // Find phone device (starts with 544LYLD)
    let phoneConn = null;
    for (const [devId, conn] of Object.entries(connections)) {
      if (devId.startsWith('544LYLD')) {
        phoneConn = conn;
        break;
      }
    }

    const phoneConnected = Boolean(phoneConn?.connected);
    const inBytes = phoneConn?.inBytesTotal || 0;
    const outBytes = phoneConn?.outBytesTotal || 0;

    return {
      isOnline: true,
      myDeviceId: sysRes?.myID || null,
      phoneConnected,
      phoneAddress: phoneConn?.address || null,
      phoneType: phoneConn?.type || null,
      phoneCrypto: phoneConn?.crypto || null,
      inBytes,
      outBytes,
      uptimeSeconds: sysRes?.uptime || 0
    };
  } catch (err) {
    return {
      isOnline: false,
      error: err.message,
      phoneConnected: false
    };
  }
}

/**
 * Start Syncthing daemon
 */
export async function startSyncthing() {
  const config = loadConfig();
  if (config.syncthing && config.syncthing.enabled === false) {
    console.log('[Syncthing] 已在配置中禁用，跳过启动');
    return;
  }

  isStopping = false;

  // 1. Check if Syncthing is already running in OS
  const alreadyRunning = await isSyncthingAlive();
  if (alreadyRunning) {
    isSpawnedByPulse = false;
    console.log('[Syncthing] 📡 检测到 Syncthing 正在运行，已自动关联托管');
    try {
      stateManager.addLog('info', '📡 Syncthing 同步引擎已就绪（系统已常驻），Pulse 已自动关联');
    } catch (_) {}
    startStatusPolling();
    return;
  }

  // 2. Spawn Syncthing as child daemon
  const syncthingExe = findSyncthingExe();
  try {
    syncthingProcess = spawn(syncthingExe, ['serve', '--no-browser'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    isSpawnedByPulse = true;

    syncthingProcess.stdout.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg && (msg.includes('INF') || msg.includes('Device') || msg.includes('Connected'))) {
        // Log critical peer connections
        if (msg.includes('544LYLD') || msg.includes('Connected') || msg.includes('Established')) {
          console.log(`[Syncthing] ${msg}`);
        }
      }
    });

    syncthingProcess.stderr.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg && !msg.includes('level=debug')) {
        console.warn(`[Syncthing WARN] ${msg}`);
      }
    });

    syncthingProcess.on('exit', (code, signal) => {
      console.log(`[Syncthing] 子进程退出 (code: ${code}, signal: ${signal})`);
      syncthingProcess = null;
      if (!isStopping && !process.exitCode) {
        setTimeout(async () => {
          if (!syncthingProcess && !isStopping && !process.exitCode) {
            const alive = await isSyncthingAlive();
            if (!alive) {
              console.log('[Syncthing] 正在重新拉起 Syncthing 同步守护进程...');
              startSyncthing();
            }
          }
        }, 5000);
      }
    });

    try {
      stateManager.addLog('success', '🚀 Syncthing 手机同步守护引擎已随脉冲服务成功绑定启动');
    } catch (_) {}
    startStatusPolling();
  } catch (err) {
    console.error('[Syncthing] 启动失败:', err.message);
    try {
      stateManager.addLog('error', `启动 Syncthing 失败: ${err.message}`);
    } catch (_) {}
  }
}

/**
 * Periodic status poll and stateManager update
 */
function startStatusPolling() {
  if (statusPollTimer) clearInterval(statusPollTimer);
  statusPollTimer = setInterval(async () => {
    try {
      const metrics = await fetchSyncthingMetrics();
      try {
        stateManager.set('syncthing', metrics);
      } catch (_) {}
    } catch (_) {}
  }, 15000);
}

/**
 * Stop Syncthing daemon
 */
export function stopSyncthing() {
  isStopping = true;
  if (statusPollTimer) {
    clearInterval(statusPollTimer);
    statusPollTimer = null;
  }
  if (syncthingProcess && isSpawnedByPulse) {
    try {
      syncthingProcess.kill('SIGTERM');
    } catch (_) {}
    syncthingProcess = null;
  }
}
