import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CACHE_FILE = path.join(__dirname, '..', 'data', 'youtube-cache.json');

function loadCache() {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
    }
  } catch (err) {
    console.warn('[YouTubeProvider] Failed to read cache:', err.message);
  }
  return null;
}

export function saveYouTubeCache(data) {
  try {
    const dir = path.dirname(CACHE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    const existing = loadCache() || {};
    const merged = {
      ...existing,
      ...data,
      // Never overwrite non-zero historical data with 0 or null
      currentSubscribers: (data.currentSubscribers !== undefined && data.currentSubscribers > 0) ? data.currentSubscribers : (existing.currentSubscribers ?? data.currentSubscribers ?? 0),
      views28d: (data.views28d !== undefined && data.views28d > 0) ? data.views28d : (existing.views28d ?? data.views28d ?? 0),
      views28Days: (data.views28d !== undefined && data.views28d > 0) ? data.views28d : (existing.views28Days ?? data.views28d ?? 0),
      watchHours28d: (data.watchHours28d !== undefined && data.watchHours28d > 0) ? data.watchHours28d : (existing.watchHours28d ?? data.watchHours28d ?? 0),
      watchHours: (data.watchHours28d !== undefined && data.watchHours28d > 0) ? data.watchHours28d : (existing.watchHours ?? data.watchHours28d ?? 0),
      latestVideo: data.latestVideo || existing.latestVideo || null,
      topContent48h: (data.topContent48h && data.topContent48h.length > 0) ? data.topContent48h : (existing.topContent48h || []),
      subscribersGained28d: (data.subscribersGained28d !== undefined) ? data.subscribersGained28d : (existing.subscribersGained28d ?? 0),
      updatedAt: data.updatedAt || new Date().toISOString()
    };

    if (merged.watchHours28d > 0) {
      merged.yppProgressPct = Number(((merged.watchHours28d / 4000) * 100).toFixed(2));
    }

    fs.writeFileSync(CACHE_FILE, JSON.stringify(merged, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[YouTubeProvider] Failed to save cache:', err.message);
  }
}

function formatRelativeTime(date) {
  const diffMs = Date.now() - date.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);

  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin}分钟前`;
  if (diffHour < 24) return `${diffHour}小时前`;
  if (diffDay === 1) return '昨天';
  return `${diffDay}天前`;
}

/**
 * YouTube Studio Channel Provider
 * Strictly reports data freshness and flags stale credentials/cache
 */
export async function fetchYouTubeMetrics(config = {}, proxyUrl = null) {
  const cached = loadCache();
  const startTime = Date.now();

  if (cached) {
    const updateDate = new Date(cached.updatedAt || cached.fetchedAt || 0);
    const ageHours = (Date.now() - updateDate.getTime()) / (1000 * 60 * 60);
    const isStale = ageHours > 48;
    const lastUpdatedDesc = isNaN(updateDate.getTime()) ? '未知时间' : formatRelativeTime(updateDate);

    const currentSubscribers = cached.currentSubscribers ?? cached.subscribers ?? 0;
    const watchHours28d = cached.watchHours28d ?? cached.watchHours ?? 0;
    const views28d = cached.views28d ?? cached.views28Days ?? 0;
    const targetWatchHours = cached.targetWatchHours || 4000;
    const yppProgressPct = cached.yppProgressPct ?? Number(((watchHours28d / targetWatchHours) * 100).toFixed(2));

    return {
      ...cached,
      channelName: cached.channelName || config.name || 'Unen Eich',
      channelId: cached.channelId || 'UCvSn-hZ5qNGLRc5G0DJyyZg',
      studioUrl: cached.studioUrl || 'https://studio.youtube.com/channel/UCvSn-hZ5qNGLRc5G0DJyyZg',
      currentSubscribers,
      watchHours28d,
      views28d,
      targetWatchHours,
      yppProgressPct,
      subscribersGained28d: cached.subscribersGained28d ?? 0,
      latestVideo: cached.latestVideo || null,
      topContent48h: cached.topContent48h || [],
      status: isStale ? 'warning' : 'ok',
      isStale,
      lastUpdatedDesc,
      staleReason: isStale ? `数据已超 48 小时未刷新 (最后更新于 ${lastUpdatedDesc})` : null,
      latencyMs: Date.now() - startTime
    };
  }

  return {
    status: 'error',
    channelName: config.name || '我的 YouTube 频道',
    error: '暂无 YouTube 频道数据，请在浏览器中打开 YouTube Studio 完成数据同步',
    fetchedAt: new Date().toISOString()
  };
}
