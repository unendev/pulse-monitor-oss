import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { EventEmitter } from 'events';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, '..', 'data');

class StateManager extends EventEmitter {
  constructor() {
    super();
    this.activityLogs = [];
    this.state = {
      steam: [],
      airport: null,
      geminiProxy: null,
      aistudio: null,
      chatgpt2api: null,
      chromeBridge: null,
      ruanyifeng: null,
      linuxdo: null,
      youtube: null,
      gamedev: null,
      gcores: null,
      twitter: null,
      telegram: null,
      aiDigest: null,
      chatPulse: null,
      hostSentinel: null,
      lastUpdated: null,
      nextRefreshTime: null,
      refreshCount: 0,
      isRefreshing: false,
      heartbeat: {
        steam: { status: 'pending', latencyMs: 0, lastSuccess: null },
        airport: { status: 'pending', source: 'none', lastSuccess: null },
        geminiProxy: { status: 'pending', lastSuccess: null },
        aistudio: { status: 'pending', lastSuccess: null },
        chatgpt2api: { status: 'pending', lastSuccess: null },
        chromeBridge: { status: 'pending', lastSuccess: null },
        hostSentinel: { status: 'pending', lastSuccess: null },
        ruanyifeng: { status: 'pending', lastSuccess: null },
        linuxdo: { status: 'pending', lastSuccess: null },
        youtube: { status: 'pending', lastSuccess: null },
        gamedev: { status: 'pending', lastSuccess: null },
        gcores: { status: 'pending', lastSuccess: null },
        twitter: { status: 'pending', lastSuccess: null },
        telegram: { status: 'pending', lastSuccess: null },
        aiDigest: { status: 'pending', lastSuccess: null },
        chatPulse: { status: 'pending', lastSuccess: null },
        upwork: { status: 'pending', lastSuccess: null }
      },
      error: null
    };

    this.cacheFileMap = {
      steam: 'steam-cache.json',
      airport: 'airport-cache.json',
      ruanyifeng: 'ruanyifeng-cache.json',
      linuxdo: 'linuxdo-cache.json',
      youtube: 'youtube-cache.json',
      gamedev: 'gamedev-cache.json',
      gcores: 'gcores-cache.json',
      twitter: 'twitter-cache.json',
      telegram: 'telegram-cache.json',
      aiDigest: 'ai-digest-cache.json',
      chatPulse: 'chat_intel.json',
      upwork: 'upwork-cache.json'
    };

    // Pre-seed in-memory state from disk caches on startup
    this.initFromDisk();

    // Start watching data directory for external changes
    this.watchDiskCaches();
  }

  initFromDisk() {
    for (const [key, filename] of Object.entries(this.cacheFileMap)) {
      try {
        const filePath = path.join(DATA_DIR, filename);
        if (fs.existsSync(filePath)) {
          const raw = fs.readFileSync(filePath, 'utf-8');
          this.state[key] = JSON.parse(raw);
        }
      } catch (err) {
        console.warn(`[StateManager] Failed to pre-seed ${key} from disk:`, err.message);
      }
    }
  }

  watchDiskCaches() {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }

      // Debounced watcher for cache files
      let debounceTimer = null;
      this.watcher = fs.watch(DATA_DIR, (eventType, filename) => {
        if (!filename || !filename.endsWith('-cache.json')) return;

        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          this.syncFileChange(filename);
        }, 150);
        if (debounceTimer?.unref) debounceTimer.unref();
      });
      if (this.watcher?.unref) {
        this.watcher.unref();
      }
    } catch (err) {
      console.warn('[StateManager] File watcher initialization warning:', err.message);
    }
  }

  syncFileChange(filename) {
    for (const [key, mappedName] of Object.entries(this.cacheFileMap)) {
      if (mappedName.toLowerCase() === filename.toLowerCase()) {
        const filePath = path.join(DATA_DIR, filename);
        try {
          if (fs.existsSync(filePath)) {
            const raw = fs.readFileSync(filePath, 'utf-8');
            const parsed = JSON.parse(raw);
            this.state[key] = parsed;
            this.emit('diskUpdated', { service: key, data: parsed });
            console.log(`[StateManager] 🔄 感知到外部磁盘变更，已自动热同步内存态: ${key}`);
          }
        } catch (e) {
          // File may be partially written, ignore transient read error
        }
      }
    }
  }

  getState() {
    return this.state;
  }

  get(key) {
    return this.state[key];
  }

  set(key, value) {
    this.state[key] = value;
    this.emit('change', { key, value });
  }

  updateHeartbeat(service, patch) {
    if (!this.state.heartbeat[service]) {
      this.state.heartbeat[service] = {};
    }
    this.state.heartbeat[service] = {
      ...this.state.heartbeat[service],
      ...patch
    };
  }

  loadCache(service) {
    const filename = this.cacheFileMap[service];
    if (!filename) return null;
    try {
      const filePath = path.join(DATA_DIR, filename);
      if (fs.existsSync(filePath)) {
        return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      }
    } catch (err) {
      console.warn(`[StateManager] Read ${service} cache failed:`, err.message);
    }
    return null;
  }

  saveCache(service, data) {
    const filename = this.cacheFileMap[service];
    if (!filename) return false;
    try {
      const filePath = path.join(DATA_DIR, filename);
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
      this.state[service] = data;
      this.emit('change', { key: service, value: data });
      return true;
    } catch (err) {
      console.error(`[StateManager] Save ${service} cache failed:`, err.message);
      return false;
    }
  }

  addLog(type, message) {
    const time = new Date().toLocaleTimeString();
    this.activityLogs.unshift({ time, type, message });
    if (this.activityLogs.length > 30) this.activityLogs.pop();
    console.log(`[PulseMonitor ${time}] [${type.toUpperCase()}] ${message}`);
  }

  getLogs(limit = 15) {
    return this.activityLogs.slice(0, limit);
  }
}

export const stateManager = new StateManager();
