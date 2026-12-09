import net from 'net';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const DEFAULT_EXEC_OPTIONS = {
  timeout: 5000,
  maxBuffer: 4 * 1024 * 1024,
  windowsHide: true
};

/**
 * Execute an external binary directly without invoking cmd.exe and always hide console windows.
 */
export function execHiddenFile(file, args = [], options = {}) {
  return execFileAsync(file, args, {
    ...DEFAULT_EXEC_OPTIONS,
    ...options,
    windowsHide: true
  });
}

/**
 * Test TCP connection and measure latency in milliseconds.
 */
export function testTcpLatency(port, host = '127.0.0.1', timeout = 500) {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = new net.Socket();
    socket.setTimeout(timeout);
    socket.once('connect', () => {
      const latencyMs = Date.now() - start;
      socket.end();
      resolve({ isOnline: true, latencyMs });
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve({ isOnline: false, latencyMs: null, error: 'TIMEOUT' });
    });
    socket.once('error', (err) => {
      socket.destroy();
      resolve({ isOnline: false, latencyMs: null, error: err.code || err.message });
    });
    socket.connect(port, host);
  });
}

/**
 * Non-blocking native TCP port readiness probe.
 */
export async function isPortListeningAsync(port, host = '127.0.0.1', timeout = 400) {
  const res = await testTcpLatency(port, host, timeout);
  return res.isOnline;
}

/**
 * Resolve unique PIDs bound to a local TCP port without spawning cmd.exe.
 */
export async function getListeningPidsByPort(port, { listeningOnly = true, timeout = 3000 } = {}) {
  const numPort = Number(port);
  if (!Number.isInteger(numPort) || numPort <= 0) return [];

  try {
    const { stdout } = await execHiddenFile('netstat', ['-ano', '-p', 'TCP'], { timeout });
    const pids = new Set();
    const portSuffix = `:${numPort}`;
    for (const rawLine of (stdout || '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line.startsWith('TCP')) continue;
      const parts = line.split(/\s+/);
      if (parts.length < 5) continue;
      const localAddr = parts[1] || '';
      const state = parts[3] || '';
      const pid = parseInt(parts[4], 10);
      if (!localAddr.endsWith(portSuffix)) continue;
      if (listeningOnly && state !== 'LISTENING') continue;
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
        pids.add(pid);
      }
    }
    return [...pids];
  } catch (_) {
    return [];
  }
}

/**
 * Terminate a process (and optionally its child tree) without spawning cmd.exe.
 */
export async function killPidTree(pid, { force = true, tree = true, timeout = 3000 } = {}) {
  const numPid = Number(pid);
  if (!Number.isInteger(numPid) || numPid <= 0 || numPid === process.pid) return false;
  const args = [];
  if (force) args.push('/F');
  if (tree) args.push('/T');
  args.push('/PID', String(numPid));
  try {
    await execHiddenFile('taskkill', args, { timeout });
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Terminate all processes listening on a local TCP port.
 */
export async function killPortListeners(port, options = {}) {
  const pids = await getListeningPidsByPort(port, { listeningOnly: true });
  for (const pid of pids) {
    await killPidTree(pid, options);
  }
  return pids.length;
}

/**
 * Terminate processes matching a Windows image name without spawning cmd.exe.
 */
export async function killProcessByImageName(imageName, { force = true, tree = false, timeout = 3000 } = {}) {
  if (!imageName) return false;
  const args = [];
  if (force) args.push('/F');
  if (tree) args.push('/T');
  args.push('/IM', imageName);
  try {
    await execHiddenFile('taskkill', args, { timeout });
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Find running PIDs by Windows image name using hidden tasklist CSV output.
 */
export async function findPidsByImageName(imageName, { timeout = 2000 } = {}) {
  if (!imageName) return [];
  try {
    const { stdout } = await execHiddenFile(
      'tasklist',
      ['/FI', `IMAGENAME eq ${imageName}`, '/FO', 'CSV', '/NH'],
      { timeout }
    );
    const pids = [];
    for (const rawLine of (stdout || '').trim().split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.includes('信息:') || line.includes('INFO:')) continue;
      const match = line.match(/"([^"]+)",\s*"(\d+)"/);
      if (match && match[2]) {
        const pid = parseInt(match[2], 10);
        if (Number.isInteger(pid) && pid > 0) pids.push(pid);
      }
    }
    return pids;
  } catch (_) {
    return [];
  }
}
