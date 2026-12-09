import { fetch as undiciFetch } from 'undici';

function formatUptime(seconds) {
  if (!seconds || seconds <= 0) return '刚启动';
  const d = Math.floor(seconds / (3600 * 24));
  const h = Math.floor((seconds % (3600 * 24)) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const parts = [];
  if (d > 0) parts.push(`${d}天`);
  if (h > 0) parts.push(`${h}小时`);
  parts.push(`${m}分`);
  return parts.join(' ');
}

/**
 * AIStudioToAPI Service Health & Status Provider
 */
export async function fetchAIStudioMetrics(config = {}) {
  const baseUrl = config.url || 'http://127.0.0.1:8300';
  const healthUrl = `${baseUrl.replace(/\/+$/, '')}/health`;
  const startTime = Date.now();

  try {
    const res = await undiciFetch(healthUrl, {
      method: 'GET',
      headers: { 'Accept': 'application/json' },
      signal: AbortSignal.timeout(3000)
    });

    const latencyMs = Date.now() - startTime;

    const parsedPort = parseInt(new URL(baseUrl).port || '80', 10);

    if (res.ok) {
      const data = await res.json();
      const isConnected = data.browserConnected !== undefined ? !!data.browserConnected : (data.status === 'ok');
      return {
        name: config.name || 'Gemini 逆向反代服务',
        url: baseUrl,
        status: 'online',
        isOnline: true,
        port: parsedPort,
        latencyMs,
        browserConnected: isConnected,
        uptimeSeconds: Math.floor(data.uptime || 0),
        uptimeFormatted: data.uptime ? formatUptime(data.uptime) : '稳定运行',
        timestamp: data.timestamp || Date.now(),
        accountPool: data.accountPool || null,
        fetchedAt: new Date().toISOString()
      };
    } else {
      return {
        name: config.name || 'Gemini 逆向反代服务',
        url: baseUrl,
        status: 'error',
        isOnline: false,
        port: parsedPort,
        latencyMs,
        error: `HTTP ${res.status}`,
        fetchedAt: new Date().toISOString()
      };
    }
  } catch (err) {
    const parsedPort = parseInt(new URL(baseUrl).port || '80', 10);
    return {
      name: config.name || 'Gemini 逆向反代服务',
      url: baseUrl,
      status: 'offline',
      isOnline: false,
      port: parsedPort,
      latencyMs: null,
      error: err.message,
      fetchedAt: new Date().toISOString()
    };
  }
}
