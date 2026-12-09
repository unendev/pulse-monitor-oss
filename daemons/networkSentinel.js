import net from 'net';
import dns from 'dns';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { stateManager } from '../services/stateManager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_FILE = path.join(__dirname, '..', 'data', 'network_outages.json');

const CONFIG = {
  checkIntervalMs: 15000,
  routerHost: '192.168.50.1',
  routerPort: 80,
  wanHost: '223.5.5.5',
  wanPort: 53,
  dnsTarget: 'www.baidu.com',
  timeoutMs: 2000
};

let probeTimer = null;
let currentOutage = null;

let currentMetrics = {
  status: 'healthy',
  lanMs: 0,
  wanMs: 0,
  dnsMs: 0,
  lastCheckedAt: null,
  recentOutages: []
};

function testTcp(host, port, timeout = 2000) {
  return new Promise((resolve) => {
    const s = new net.Socket();
    const t0 = Date.now();
    s.setTimeout(timeout);
    s.on('connect', () => {
      const ms = Date.now() - t0;
      s.destroy();
      resolve({ ok: true, ms });
    });
    s.on('timeout', () => {
      s.destroy();
      resolve({ ok: false, err: 'timeout' });
    });
    s.on('error', (err) => {
      s.destroy();
      resolve({ ok: false, err: err.message });
    });
    s.connect(port, host);
  });
}

function testDns(hostname, timeout = 2500) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve({ ok: false, err: 'timeout' });
      }
    }, timeout);

    dns.resolve4(hostname, (err, addresses) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) {
        resolve({ ok: false, err: err.message });
      } else {
        resolve({ ok: true, ms: Date.now() - t0, addresses });
      }
    });
  });
}

function loadOutages() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'));
      return Array.isArray(data) ? data : [];
    }
  } catch (e) {
    console.error('[NetworkSentinel] Failed to read outages file:', e.message);
  }
  return [];
}

function saveOutageRecord(outage) {
  try {
    const list = loadOutages();
    list.unshift(outage);
    if (list.length > 200) list.length = 200;
    fs.writeFileSync(DATA_FILE, JSON.stringify(list, null, 2), 'utf-8');
    currentMetrics.recentOutages = list.slice(0, 10);
  } catch (e) {
    console.error('[NetworkSentinel] Failed to write outage record:', e.message);
  }
}

async function probeNetwork() {
  const lanResult = await testTcp(CONFIG.routerHost, CONFIG.routerPort, CONFIG.timeoutMs);
  const wanResult = await testTcp(CONFIG.wanHost, CONFIG.wanPort, CONFIG.timeoutMs);
  const dnsResult = await testDns(CONFIG.dnsTarget, CONFIG.timeoutMs);

  const now = new Date();
  currentMetrics.lastCheckedAt = now.toISOString();
  currentMetrics.lanMs = lanResult.ms || 0;
  currentMetrics.wanMs = wanResult.ms || 0;
  currentMetrics.dnsMs = dnsResult.ms || 0;

  let newStatus = 'healthy';
  let failReason = '';

  if (!lanResult.ok) {
    newStatus = 'lan_down';
    failReason = `路由器网关不可达 (${CONFIG.routerHost}:80 连接失败: ${lanResult.err})`;
  } else if (!wanResult.ok) {
    newStatus = 'wan_down';
    failReason = `外网宽带中断，地球灯变红 (公网IP ${CONFIG.wanHost}:53 超时，网关正常)`;
  } else if (!dnsResult.ok) {
    newStatus = 'dns_degraded';
    failReason = `公网IP正常，但DNS解析失败 (${CONFIG.dnsTarget}: ${dnsResult.err})`;
  }

  currentMetrics.status = newStatus;

  if (newStatus !== 'healthy') {
    if (!currentOutage) {
      currentOutage = {
        id: `outage_${Date.now()}`,
        status: newStatus,
        reason: failReason,
        startedAt: now.toISOString(),
        endedAt: null,
        durationSeconds: 0
      };
      stateManager.addLog('network_sentinel', `⚠️ 网络异常触发: ${failReason}`);
      console.warn(`[NetworkSentinel] ${newStatus.toUpperCase()}: ${failReason}`);
    }
  } else {
    if (currentOutage) {
      currentOutage.endedAt = now.toISOString();
      currentOutage.durationSeconds = Math.max(1, Math.round((now.getTime() - new Date(currentOutage.startedAt).getTime()) / 1000));
      saveOutageRecord(currentOutage);
      const msg = `网络恢复正常，本次故障持续 ${currentOutage.durationSeconds} 秒 (${currentOutage.reason})`;
      stateManager.addLog('network_sentinel', msg);
      console.log(`[NetworkSentinel] RECOVERED: ${msg}`);
      currentOutage = null;
    }
  }
}

export function startNetworkSentinel(intervalMs = CONFIG.checkIntervalMs) {
  if (probeTimer) return;
  currentMetrics.recentOutages = loadOutages().slice(0, 10);
  console.log(`[NetworkSentinel] Started (probing every ${intervalMs / 1000}s)`);
  probeNetwork().catch(() => {});
  probeTimer = setInterval(probeNetwork, intervalMs);
}

export function stopNetworkSentinel() {
  if (probeTimer) {
    clearInterval(probeTimer);
    probeTimer = null;
    console.log('[NetworkSentinel] Stopped');
  }
}

export function getNetworkMetrics() {
  return currentMetrics;
}
