import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';


const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CACHE_FILE = path.join(__dirname, '..', 'data', 'linuxdo-cache.json');

function loadCache() {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
    }
  } catch {
    // ignore
  }
  return null;
}

function saveCache(data) {
  try {
    const dir = path.dirname(CACHE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[LinuxDoProvider] Failed to save cache:', err.message);
  }
}

import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
const PYTHON_PATH = path.join(__dirname, '..', '.venv', 'Scripts', 'python.exe');
const FETCH_SCRIPT = path.join(__dirname, '..', 'scripts', 'fetch_linuxdo.py');
import { fetchLiveLinuxdo } from '../scripts/fetch_linuxdo_playwright.js';

/**
 * LINUX DO Topics Provider (Full-text & Top Comments Deep Probe)
 */
export async function fetchLinuxdoMetrics(config = {}, proxyUrl = null) {
  const cached = loadCache();
  const startTime = Date.now();
  const proxyArg = proxyUrl || config.proxy || 'http://127.0.0.1:7897';

  // 1. Primary: Deep Playwright Chrome Headless Probe (Full text + Top comments)
  try {
    const liveData = await fetchLiveLinuxdo(proxyArg);
    if (liveData && Array.isArray(liveData.topics) && liveData.topics.length > 0) {
      return {
        ...liveData,
        latencyMs: Date.now() - startTime
      };
    }
  } catch (liveErr) {
    console.warn('[LinuxDoProvider] Deep live fetch warning:', liveErr.message);
  }

  // 2. Fallback: Python curl_cffi script or cached snapshot
  try {
    const { stdout } = await execFileAsync(PYTHON_PATH, [FETCH_SCRIPT, proxyArg], {
      windowsHide: true,
      encoding: 'utf-8',
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      timeout: 15000
    });

    const res = JSON.parse(stdout.trim() || '{}');
    if (res.status === 'ok' && Array.isArray(res.topics) && res.topics.length > 0) {
      const result = {
        status: 'ok',
        fromCache: false,
        isBlocked: false,
        name: config.name || 'LINUX DO 社区与前沿热点',
        categoryFilter: '最新前沿流 (实时)',
        topics: res.topics,
        latencyMs: Date.now() - startTime,
        fetchedAt: new Date().toISOString()
      };
      saveCache(result);
      return result;
    }
  } catch (_) {}

  if (cached) {
    return {
      ...cached,
      status: 'stale',
      warning: '实时拉取失败，展示历史快照',
      fromCache: true,
      latencyMs: Date.now() - startTime
    };
  }

    return {
      status: 'error',
      error: '实时拉取失败，暂无可用快照',
      fromCache: false,
      topics: [],
      latencyMs: Date.now() - startTime
    };
  }

