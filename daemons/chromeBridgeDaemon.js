import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { stateManager } from '../services/stateManager.js';
import {
  isPortListeningAsync,
  testTcpLatency,
  getListeningPidsByPort,
  killPidTree,
  killPortListeners
} from '../services/winProcessUtils.js';

export { isPortListeningAsync, testTcpLatency };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BRIDGE_PORT = 13579;
const BRIDGE_HOST = '127.0.0.1';
const WORKER_SCRIPT = path.join(__dirname, 'chromeBridgeWorker.mjs');

let bridgeProcess = null;
let startedAt = null;
let lastKnownPid = null;

/**
 * Format uptime seconds into human-readable string
 */
function formatUptime(seconds) {
  if (!seconds || seconds <= 0) return '刚启动';
  const d = Math.floor(seconds / (3600 * 24));
  const h = Math.floor((seconds % (3600 * 24)) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const parts = [];
  if (d > 0) parts.push(`${d}天`);
  if (h > 0) parts.push(`${h}小时`);
  parts.push(`${m}分`);
  return parts.join(' ') || '1分内';
}

/**
 * Retrieve PID currently bound to the bridge port (without spawning cmd.exe)
 */
export async function getBoundPid(port = BRIDGE_PORT) {
  const pids = await getListeningPidsByPort(port);
  return pids[0] ?? null;
}

/**
 * Safely kill the process bound to the specified port
 */
export async function killBridgePort(port = BRIDGE_PORT) {
  await killPortListeners(port, { tree: true });
}

/**
 * Check Chrome's native DevTools status from user profile directory
 */
export function getChromeProfileDevToolsInfo() {
  try {
    const devToolsPath = path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'User Data', 'DevToolsActivePort');
    if (fs.existsSync(devToolsPath)) {
      const content = fs.readFileSync(devToolsPath, 'utf8').trim().split('\n');
      const port = parseInt(content[0]?.trim(), 10);
      const wsPath = (content[1] || '').trim();
      return {
        port: port || 9222,
        browserWsPath: wsPath,
        running: true
      };
    }
  } catch (_) {}
  return { port: null, browserWsPath: null, running: false };
}

/**
 * Start the persistent Chrome DevTools Bridge daemon
 */
export async function startChromeBridge() {
  const isListening = await isPortListeningAsync(BRIDGE_PORT);
  if (isListening) {
    lastKnownPid = await getBoundPid(BRIDGE_PORT);
    if (!startedAt) startedAt = Date.now();
    console.log(`[ChromeBridge] 端口 ${BRIDGE_PORT} 已处于监听状态 (PID: ${lastKnownPid})`);
    return true;
  }

  if (!fs.existsSync(WORKER_SCRIPT)) {
    console.error(`[ChromeBridge ERR] 未找到 worker 脚本: ${WORKER_SCRIPT}`);
    stateManager.addLog('error', '未找到 chromeBridgeWorker.mjs，跳过网关启动');
    return false;
  }

  try {
    console.log(`[ChromeBridge] 正在拉起 Chrome DevTools 网关守护进程 (${BRIDGE_PORT})...`);
    bridgeProcess = spawn(process.execPath, [WORKER_SCRIPT], {
      cwd: __dirname,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    lastKnownPid = bridgeProcess.pid;
    startedAt = Date.now();

    bridgeProcess.stdout?.on('data', (data) => {
      const msg = data.toString().trim();
      if (msg) console.log(`[ChromeBridgeWorker] ${msg}`);
    });

    bridgeProcess.stderr?.on('data', (data) => {
      const msg = data.toString().trim();
      if (msg) console.error(`[ChromeBridgeWorker ERR] ${msg}`);
    });

    bridgeProcess.on('exit', (code, signal) => {
      console.log(`[ChromeBridgeWorker] 进程退出 (code: ${code}, signal: ${signal})`);
      bridgeProcess = null;
    });

    bridgeProcess.unref();

    // Wait up to 3 seconds for port to become active
    const startWait = Date.now();
    while (Date.now() - startWait < 3000) {
      if (await isPortListeningAsync(BRIDGE_PORT)) {
        stateManager.addLog('success', `✅ Chrome DevTools 网关守护已成功就绪 (端口 ${BRIDGE_PORT}, PID: ${lastKnownPid})`);
        return true;
      }
      await new Promise(r => setTimeout(r, 200));
    }

    stateManager.addLog('warning', `⚠️ Chrome DevTools 网关启动后探测超时 (端口 ${BRIDGE_PORT})`);
    return false;
  } catch (err) {
    console.error('[ChromeBridge ERR]', err);
    stateManager.addLog('error', `启动 Chrome DevTools 网关失败: ${err.message}`);
    return false;
  }
}

/**
 * Stop the persistent bridge daemon
 */
export async function stopChromeBridge() {
  console.log('[ChromeBridge] 正在停止网关守护进程...');
  if (bridgeProcess) {
    try { bridgeProcess.kill(); } catch (_) {}
  }
  if (lastKnownPid) {
    await killPidTree(lastKnownPid, { tree: true });
  }
  await killBridgePort(BRIDGE_PORT);
  bridgeProcess = null;
  startedAt = null;
  lastKnownPid = null;
  return true;
}

/**
 * Restart the persistent bridge daemon
 */
export async function restartChromeBridge() {
  console.log('[ChromeBridge] 正在重启 Chrome DevTools 网关...');
  await stopChromeBridge();
  await new Promise(r => setTimeout(r, 600));
  const success = await startChromeBridge();
  return getChromeBridgeStatus();
}

/**
 * Gather full health metrics and operational status for Pulse Monitor
 */
export async function getChromeBridgeStatus() {
  const probe = await testTcpLatency(BRIDGE_PORT, BRIDGE_HOST);
  const chromeInfo = getChromeProfileDevToolsInfo();
  const pid = probe.isOnline ? (lastKnownPid || await getBoundPid(BRIDGE_PORT)) : null;

  const uptimeSeconds = (probe.isOnline && startedAt) ? Math.floor((Date.now() - startedAt) / 1000) : 0;

  return {
    name: 'Chrome DevTools 网关守护',
    port: BRIDGE_PORT,
    host: BRIDGE_HOST,
    isOnline: probe.isOnline,
    latencyMs: probe.latencyMs,
    pid,
    uptimeSeconds,
    uptimeFormatted: probe.isOnline ? formatUptime(uptimeSeconds) : '未运行',
    chromeRunning: chromeInfo.running,
    chromePort: chromeInfo.port,
    channelMode: probe.isOnline ? 'WebSocket 常驻 (零弹窗)' : '离线',
    autoConnect: true,
    lastCheckedAt: new Date().toISOString()
  };
}

/**
 * Initialization hook for server startup
 */
export async function initChromeBridgeDaemon() {
  await startChromeBridge();
}
