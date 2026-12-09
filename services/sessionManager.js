import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SESSIONS_FILE = path.join(__dirname, '..', 'data', 'sessions.json');

/**
 * Standardized Session Vault for User-Authenticated Data Sources
 * (Twitter, Xiaoheihe, YouTube Studio, etc.)
 */
class SessionManager {
  constructor() {
    this.requiredKeys = {
      twitter: ['auth_token', 'ct0'],
      xiaoheihe: ['tokenid'],
      youtube: ['sapisid']
    };
  }

  loadSessions() {
    try {
      if (fs.existsSync(SESSIONS_FILE)) {
        return JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf-8'));
      }
    } catch (err) {
      console.warn('[SessionManager] Failed to read sessions.json:', err.message);
    }
    return {};
  }

  saveSessions(sessions) {
    try {
      const dir = path.dirname(SESSIONS_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(SESSIONS_FILE, JSON.stringify(sessions, null, 2), 'utf-8');
      return true;
    } catch (err) {
      console.error('[SessionManager] Failed to save sessions.json:', err.message);
      return false;
    }
  }

  getSession(serviceName) {
    const all = this.loadSessions();
    return all[serviceName] || null;
  }

  isSessionValid(serviceName) {
    const session = this.getSession(serviceName);
    if (!session) return false;
    if (session.status === 'expired') return false;

    const reqKeys = this.requiredKeys[serviceName] || [];
    return reqKeys.every(k => !!session[k]);
  }

  updateSession(serviceName, credentials = {}) {
    const all = this.loadSessions();
    all[serviceName] = {
      ...(all[serviceName] || {}),
      ...credentials,
      status: 'valid',
      lastError: null,
      updatedAt: new Date().toISOString()
    };
    this.saveSessions(all);
    console.log(`[SessionManager] ✅ ${serviceName} 会话凭据已更新持久化 (时间: ${all[serviceName].updatedAt})`);
    return all[serviceName];
  }

  markSessionExpired(serviceName, reason = '会话已失效或被远程吊销') {
    const all = this.loadSessions();
    if (!all[serviceName]) all[serviceName] = {};
    all[serviceName].status = 'expired';
    all[serviceName].lastError = reason;
    all[serviceName].expiredAt = new Date().toISOString();
    this.saveSessions(all);
    console.warn(`[SessionManager] ⚠️ ${serviceName} 标记为会话已过期: ${reason}`);
    return all[serviceName];
  }
}

export const sessionManager = new SessionManager();
