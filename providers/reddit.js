import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { fetch, ProxyAgent } from 'undici';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CACHE_FILE = path.join(__dirname, '..', 'data', 'reddit-cache.json');

function loadCache() {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
    }
  } catch (err) {
    console.warn('[RedditProvider] Read cache failed:', err.message);
  }
  return null;
}

export function saveRedditCache(data) {
  try {
    const dir = path.dirname(CACHE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[RedditProvider] Save cache failed:', err.message);
  }
}

let cachedAccessToken = null;
let tokenExpiresAt = 0;

/**
 * Obtain Reddit OAuth2 Access Token
 */
async function getRedditToken(config, dispatcher) {
  if (cachedAccessToken && Date.now() < tokenExpiresAt - 60000) {
    return cachedAccessToken;
  }

  const { clientId, clientSecret, username, password } = config;
  if (!clientId || !clientSecret) {
    return null;
  }

  const authHeader = 'Basic ' + Buffer.from(`${clientId.trim()}:${clientSecret.trim()}`).toString('base64');
  let bodyParams = 'grant_type=client_credentials';

  if (username && password) {
    bodyParams = `grant_type=password&username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
  }

  const res = await fetch('https://www.reddit.com/api/v1/access_token', {
    method: 'POST',
    headers: {
      'Authorization': authHeader,
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': config.userAgent || 'PulseMonitor/1.0 (by developer)'
    },
    body: bodyParams,
    dispatcher: dispatcher || undefined,
    signal: AbortSignal.timeout(10000)
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Auth failed (${res.status}): ${errText}`);
  }

  const tokenData = await res.json();
  cachedAccessToken = tokenData.access_token;
  tokenExpiresAt = Date.now() + (tokenData.expires_in || 3600) * 1000;
  return cachedAccessToken;
}

/**
 * Fetch top comments for a Reddit post
 */
export async function fetchRedditPostComments(permalink, config = {}, proxyUrl = null) {
  const cached = loadCache();
  if (cached && cached.comments && cached.comments[permalink]) {
    return cached.comments[permalink];
  }

  const dispatcher = proxyUrl ? new ProxyAgent(proxyUrl) : undefined;
  try {
    const token = await getRedditToken(config, dispatcher);
    const cleanPath = permalink.startsWith('/') ? permalink : `/${permalink}`;
    const url = token 
      ? `https://oauth.reddit.com${cleanPath}.json?limit=8&depth=2`
      : `https://www.reddit.com${cleanPath}.json?limit=8&depth=2`;

    const headers = {
      'User-Agent': config.userAgent || 'PulseMonitor/1.0 (by developer)'
    };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(url, {
      headers,
      dispatcher,
      signal: AbortSignal.timeout(10000)
    });

    if (!res.ok) return [];
    const data = await res.json();
    const commentListing = data[1]?.data?.children || [];
    const comments = commentListing
      .filter(c => c.kind === 't1' && c.data.body)
      .map(c => ({
        author: `u/${c.data.author}`,
        score: c.data.score || 0,
        date: `👍 ${c.data.score || 0} 赞`,
        content: c.data.body
      }))
      .slice(0, 6);

    return comments;
  } catch (err) {
    console.warn(`[RedditProvider] Fetch comments error (${permalink}):`, err.message);
    return [];
  }
}

/**
 * Fetch GameDev Subreddit Intelligence
 */
export async function fetchRedditMetrics(config = {}, proxyUrl = null) {
  const startTime = Date.now();
  const dispatcher = proxyUrl ? new ProxyAgent(proxyUrl) : undefined;
  const subreddits = config.subreddits || ['gamedev', 'godot', 'Unity3D', 'unrealengine'];

  try {
    const token = await getRedditToken(config, dispatcher);
    if (!token) {
      const cached = loadCache();
      if (cached) {
        return {
          ...cached,
          status: 'warning',
          fromCache: true,
          needApiKeys: true,
          error: '未配置 Reddit API 凭据 (Client ID & Secret)，已加载缓存快照',
          latencyMs: Date.now() - startTime
        };
      }
      return {
        status: 'warning',
        name: 'Reddit 游戏开发社区',
        articles: [],
        needApiKeys: true,
        error: '未配置 Reddit API 凭据，请在 config.json 提供 clientId 与 clientSecret',
        latencyMs: Date.now() - startTime,
        fetchedAt: new Date().toISOString()
      };
    }

    const allPosts = [];
    for (const sub of subreddits) {
      try {
        const url = `https://oauth.reddit.com/r/${sub}/hot?limit=4`;
        const res = await fetch(url, {
          headers: {
            'Authorization': `Bearer ${token}`,
            'User-Agent': config.userAgent || 'PulseMonitor/1.0 (by developer)'
          },
          dispatcher,
          signal: AbortSignal.timeout(8000)
        });

        if (res.ok) {
          const json = await res.json();
          const posts = (json.data?.children || [])
            .filter(c => !c.data.stickied)
            .map(c => {
              let category = '👾 r/' + sub;
              if (sub.toLowerCase() === 'godot') category = '🤖 Godot';
              else if (sub.toLowerCase() === 'unity3d') category = '🎮 Unity';
              else if (sub.toLowerCase() === 'unrealengine') category = '⚡ 虚幻UE';
              else if (sub.toLowerCase() === 'gamedev') category = '🌐 游戏研发';

              const fullBody = (c.data.selftext || '').trim();
              return {
                title: c.data.title,
                url: `https://www.reddit.com${c.data.permalink}`,
                permalink: c.data.permalink,
                category,
                source: `Reddit (r/${sub})`,
                author: `u/${c.data.author}`,
                score: c.data.score,
                commentsCount: c.data.num_comments,
                snippet: fullBody ? (fullBody.length > 200 ? fullBody.slice(0, 200) + '...' : fullBody) : '',
                fullText: fullBody.length > 2500 ? fullBody.slice(0, 2500) + '... (truncated)' : fullBody
              };
            });
          allPosts.push(...posts);
        }
      } catch (subErr) {
        console.warn(`[RedditProvider] Error fetching r/${sub}:`, subErr.message);
      }
    }

    const result = {
      status: 'ok',
      name: 'Reddit 游戏开发社区',
      sourceUrl: 'https://www.reddit.com/r/gamedev/',
      articles: allPosts,
      latencyMs: Date.now() - startTime,
      fetchedAt: new Date().toISOString()
    };

    saveRedditCache(result);
    return result;
  } catch (err) {
    console.error('[RedditProvider Error]:', err.message);
    const cached = loadCache();
    if (cached) {
      return {
        ...cached,
        status: 'warning',
        fromCache: true,
        error: `Reddit 实时抓取失败 (${err.message})，已加载缓存快照`
      };
    }
    return {
      status: 'error',
      name: 'Reddit 游戏开发社区',
      articles: [],
      error: err.message,
      fetchedAt: new Date().toISOString()
    };
  }
}
