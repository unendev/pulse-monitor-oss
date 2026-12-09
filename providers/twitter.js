import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { resolveTwitterFeed, filterTwitterFeed } from '../services/twitterFeed.js';
import { fetchLiveTwitter } from '../scripts/fetch_twitter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CACHE_FILE = path.join(__dirname, '..', 'data', 'twitter-cache.json');

function loadCache() {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
    }
  } catch (err) {
    console.warn('[TwitterProvider] Failed to read cache:', err.message);
  }
  return null;
}

export function saveTwitterCache(data) {
  try {
    const dir = path.dirname(CACHE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[TwitterProvider] Failed to save cache:', err.message);
  }
}

const pendingFetches = new Map();

export async function fetchTwitterMetrics(config = {}, proxyUrl = null, runtime = {}) {
  const startTime = Date.now();
  const feed = resolveTwitterFeed(config);
  const loaded = (runtime.loadCache || loadCache)();
  const cached = loaded?.feedKey === feed.feedKey ? loaded : null;
  const cacheAge = cached?.updatedAt ? Date.now() - Date.parse(cached.updatedAt) : Infinity;
  const fresh = cached?.tweets?.length > 0 && cacheAge <= 5 * 60 * 1000;
  const decorate = data => ({ ...data, mode: feed.mode, feedKey: feed.feedKey, name: config.name || (feed.mode === 'accounts' ? 'X 指定账号动态' : 'X 个性化推荐流'), latencyMs: Date.now() - startTime });
  if (fresh) return decorate({ ...cached, fromCache: true });
  if (!pendingFetches.has(feed.feedKey)) pendingFetches.set(feed.feedKey, Promise.resolve()
    .then(() => (runtime.fetchLive || fetchLiveTwitter)(proxyUrl || config.proxy || 'http://127.0.0.1:7897', config))
    .finally(() => pendingFetches.delete(feed.feedKey)));
  let live;
  try { live = await pendingFetches.get(feed.feedKey); } catch (err) { live = { status: 'error', error: err.message }; }
  if (live?.tweets) live = { ...live, tweets: filterTwitterFeed(live.tweets, feed), mode: feed.mode, feedKey: feed.feedKey };
  if (live?.status === 'ok' && live.tweets?.length) {
    (runtime.saveCache || saveTwitterCache)(live);
    return decorate({ ...live, fromCache: false });
  }
  return decorate({
    ...(cached || {}), status: live?.status === 'session_expired' ? 'session_expired' : cached?.tweets?.length ? 'stale' : 'error',
    fromCache: !!cached?.tweets?.length, tweets: cached?.tweets || [],
    error: live?.error || '未取得新的推荐内容', lastAttemptAt: new Date().toISOString()
  });
}
