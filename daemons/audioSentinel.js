import path from 'path';
import fs from 'fs';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { killPidTree } from '../services/winProcessUtils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT_DIR = path.resolve(__dirname, '..');
const SENTINEL_EXE = path.join(ROOT_DIR, 'tools', 'audio-sentinel', 'AudioVolumeSentinel.exe');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const LOGS_DIR = path.join(DATA_DIR, 'logs');
const STATUS_FILE = path.join(LOGS_DIR, 'audio_sentinel_status.json');
const EVENTS_FILE = path.join(DATA_DIR, 'audio_volume_events.json');

let watchdogTimer = null;
let cachedPid = null;
let isStopping = false;

function isProcessRunning(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function readJsonSafe(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    }
  } catch (_) {}
  return fallback;
}

export function startAudioSentinel() {
  isStopping = false;
  if (!fs.existsSync(SENTINEL_EXE)) {
    console.warn('[AudioSentinel] Executable not found:', SENTINEL_EXE);
    return false;
  }

  const status = readJsonSafe(STATUS_FILE, null);
  if (status && status.pid && isProcessRunning(status.pid)) {
    cachedPid = status.pid;
    return true;
  }

  try {
    const child = spawn(SENTINEL_EXE, [], {
      cwd: path.dirname(SENTINEL_EXE),
      detached: true,
      windowsHide: true,
      stdio: 'ignore'
    });
    child.unref();
    if (child.pid) {
      cachedPid = child.pid;
    }
    console.log(`[AudioSentinel] Started CoreAudio volume sentinel (PID: ${child.pid})`);
  } catch (err) {
    console.error('[AudioSentinel] Failed to start:', err.message);
    return false;
  }

  if (!watchdogTimer) {
    watchdogTimer = setInterval(() => {
      if (isStopping) return;
      const st = readJsonSafe(STATUS_FILE, null);
      const pid = (st && st.pid) || cachedPid;
      if (!isProcessRunning(pid)) {
        startAudioSentinel();
      }
    }, 30000);
  }
  return true;
}

export function stopAudioSentinel() {
  isStopping = true;
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
  const st = readJsonSafe(STATUS_FILE, null);
  const pid = (st && st.pid) || cachedPid;
  cachedPid = null;
  if (pid && isProcessRunning(pid)) {
    killPidTree(pid, { tree: false }).catch(() => {});
  }
}

export function getAudioMetrics() {
  const status = readJsonSafe(STATUS_FILE, {});
  const pid = status.pid || cachedPid || null;
  const isRunning = isProcessRunning(pid);
  const recentEvents = readJsonSafe(EVENTS_FILE, []);
  return {
    isRunning,
    pid: isRunning ? pid : null,
    state: isRunning ? (status.state || 'running') : 'stopped',
    endpointName: status.endpointName || null,
    volume: typeof status.volume === 'number' ? status.volume : null,
    muted: Boolean(status.muted),
    updatedAt: status.updatedAt || null,
    recentEvents: Array.isArray(recentEvents) ? recentEvents.slice(0, 20) : []
  };
}
