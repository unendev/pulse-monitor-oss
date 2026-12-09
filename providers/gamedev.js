import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { request } from 'undici';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CACHE_FILE = path.join(__dirname, '..', 'data', 'gamedev-cache.json');

function loadCache() {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
    }
  } catch (err) {
    console.warn('[GamedevProvider] Read cache failed:', err.message);
  }
  return null;
}

function saveCache(data) {
  try {
    const dir = path.dirname(CACHE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[GamedevProvider] Save cache failed:', err.message);
  }
}

function cleanText(html = '') {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

import { fetchRedditMetrics, fetchRedditPostComments } from './reddit.js';
import { fetchLiveXiaoheihe } from '../scripts/fetch_xiaoheihe.js';

const XHH_CACHE_FILE = path.join(__dirname, '..', 'data', 'xiaoheihe-cache.json');

function loadXhhCache() {
  try {
    if (fs.existsSync(XHH_CACHE_FILE)) {
      return JSON.parse(fs.readFileSync(XHH_CACHE_FILE, 'utf-8'));
    }
  } catch (err) {
    console.warn('[GamedevProvider] Read Xiaoheihe cache failed:', err.message);
  }
  return null;
}

/**
 * Fetch top comments for an IndieNova, Xiaoheihe, or Reddit article
 */
export async function fetchArticleComments(articleUrl) {
  // Check Reddit
  if (articleUrl.includes('reddit.com')) {
    try {
      const match = articleUrl.match(/reddit\.com(\/r\/[^?#]+)/);
      const permalink = match ? match[1] : articleUrl;
      const redditComments = await fetchRedditPostComments(permalink, {}, 'http://127.0.0.1:7897');
      if (redditComments && redditComments.length > 0) return redditComments;
    } catch (_) {}
  }

  // Check Xiaoheihe cache
  const xhh = loadXhhCache();
  if (xhh && xhh.comments && xhh.comments[articleUrl]) {
    return xhh.comments[articleUrl];
  }

  // Otherwise fetch from IndieNova
  try {
    const { statusCode, body } = await request(articleUrl, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      },
      headersTimeout: 10000,
      bodyTimeout: 10000
    });

    if (statusCode !== 200) return [];
    const html = await body.text();
    const pattern = /<div class="comment-author">\s*<a[^>]*>([^<]+)<\/a>[\s\S]*?<span>([^<]+)<\/span>[\s\S]*?<p id="comment-html-\d+">([\s\S]*?)<\/p>/g;
    const comments = [];
    let match;
    while ((match = pattern.exec(html)) !== null) {
      const author = cleanText(match[1]);
      const date = cleanText(match[2]);
      const content = cleanText(match[3]);
      if (author && content) {
        comments.push({ author, date, content });
      }
      if (comments.length >= 6) break;
    }
    return comments;
  } catch (err) {
    console.warn(`[GamedevProvider] Failed to fetch comments for ${articleUrl}:`, err.message);
    return [];
  }
}

/**
 * Fetch Indie Game Development & Engine Intelligence from IndieNova & Xiaoheihe
 */
export async function fetchGamedevMetrics(config = {}, proxyUrl = null) {
  const startTime = Date.now();
  let articles = [];

  // 1. IndieNova articles
  try {
    const targetUrl = 'https://indienova.com/';
    const { statusCode, body } = await request(targetUrl, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      },
      headersTimeout: 12000,
      bodyTimeout: 12000
    });

    if (statusCode === 200) {
      const html = await body.text();
      const pattern = /<a href="(\/indie-game-[^"]+|\/u\/[^"]+\/blogread\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
      const seen = new Set();
      let m;

      while ((m = pattern.exec(html)) !== null) {
        const link = `https://indienova.com${m[1]}`;
        const rawTitle = cleanText(m[2]);

        if (rawTitle.length >= 7 && !seen.has(link)) {
          seen.add(link);

          let category = '开发探索';
          if (rawTitle.includes('Godot')) category = '🤖 Godot';
          else if (rawTitle.includes('Unity')) category = '🎮 Unity';
          else if (rawTitle.includes('UE') || rawTitle.includes('虚幻')) category = '⚡ 虚幻UE';
          else if (rawTitle.includes('Steam') || rawTitle.includes('愿望单')) category = '📈 商业与宣发';
          else if (rawTitle.includes('像素') || rawTitle.includes('美术') || rawTitle.includes('UI')) category = '🎨 美术与UI';
          else if (rawTitle.includes('音乐') || rawTitle.includes('音效')) category = '🎵 音频音效';
          else if (rawTitle.includes('叙事') || rawTitle.includes('剧本') || rawTitle.includes('TRPG')) category = '📖 叙事设计';
          else if (rawTitle.includes('地形') || rawTitle.includes('生成') || rawTitle.includes('算法')) category = '⚙️ 程序算法';

          articles.push({
            title: rawTitle,
            url: link,
            category,
            source: 'IndieNova'
          });

          if (articles.length >= 10) break;
        }
      }

      // Fetch real full text concurrently for all IndieNova articles
      await Promise.all(articles.map(async (art) => {
        try {
          const { statusCode: aCode, body: aBody } = await request(art.url, {
            method: 'GET',
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
            headersTimeout: 8000,
            bodyTimeout: 8000
          });
          if (aCode === 200) {
            const aHtml = await aBody.text();
            
            // Extract complete article body between main container and comments/related footer
            const startMarkers = [
              'class="single-post indienova-single-post fr-view"',
              'class="postcontent clearfix indienova-post-content"',
              'class="article-content"',
              'class="post-content"'
            ];
            let startIdx = -1;
            for (const sm of startMarkers) {
              const pos = aHtml.indexOf(sm);
              if (pos !== -1) {
                startIdx = aHtml.indexOf('>', pos) + 1;
                break;
              }
            }

            const endMarkers = [
              'class="postcontent clearfix indienova-related"',
              'class="postcontent clearfix indienova-comments"',
              'id="comments"',
              'class="article-action"'
            ];
            let endIdx = -1;
            if (startIdx !== -1) {
              for (const em of endMarkers) {
                const pos = aHtml.indexOf(em, startIdx);
                if (pos !== -1 && (endIdx === -1 || pos < endIdx)) {
                  endIdx = pos;
                }
              }
            }

            let contentHtml = '';
            if (startIdx !== -1 && endIdx !== -1) {
              contentHtml = aHtml.slice(startIdx, endIdx);
            } else if (startIdx !== -1) {
              contentHtml = aHtml.slice(startIdx, startIdx + 12000);
            } else {
              const fallbackMatch = aHtml.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
              contentHtml = fallbackMatch ? fallbackMatch[1] : aHtml;
            }

            const text = cleanText(contentHtml
              .replace(/<script[\s\S]*?<\/script>/gi, '')
              .replace(/<style[\s\S]*?<\/style>/gi, '')
            );

            if (text && text.length > 30) {
              art.fullText = text.length > 3000 ? text.slice(0, 3000) + '... (truncated)' : text;
              art.snippet = text.length > 200 ? text.slice(0, 200) + '...' : text;
            }
          }
        } catch (_) {}
      }));
    }
  } catch (err) {
    console.warn('[GamedevProvider] IndieNova fetch error:', err.message);
  }

  // 2. Xiaoheihe articles from cache or live fetch
  let xhh = loadXhhCache();
  const cacheAge = xhh?.updatedAt ? (Date.now() - new Date(xhh.updatedAt).getTime()) : Infinity;
  // If cache is older than 20 minutes, perform live background fetch or await if empty
  if (!xhh || !xhh.articles || xhh.articles.length === 0 || cacheAge > 20 * 60 * 1000) {
    try {
      const freshXhh = await fetchLiveXiaoheihe();
      if (freshXhh && freshXhh.articles) {
        xhh = freshXhh;
      }
    } catch (xhhErr) {
      console.warn('[GamedevProvider] Auto-fetching live Xiaoheihe error:', xhhErr.message);
    }
  }
  if (xhh && Array.isArray(xhh.articles)) {
    articles = [...articles, ...xhh.articles];
  }

  // 3. Reddit articles
  try {
    const redditData = await fetchRedditMetrics(config.reddit || {}, proxyUrl);
    if (redditData && Array.isArray(redditData.articles)) {
      articles = [...articles, ...redditData.articles];
    }
  } catch (redditErr) {
    console.warn('[GamedevProvider] Reddit fetch error:', redditErr.message);
  }

  if (articles.length > 0) {
    const result = {
      status: 'ok',
      name: '独立游戏与引擎前沿',
      sourceUrl: 'https://indienova.com',
      articles,
      latencyMs: Date.now() - startTime,
      fetchedAt: new Date().toISOString()
    };
    saveCache(result);
    return result;
  }

  // Fallback to cache if both failed
  const cached = loadCache();
  if (cached) {
    return {
      ...cached,
      status: 'warning',
      fromCache: true,
      error: '实时拉取失败，已加载本地快照'
    };
  }

  return {
    status: 'error',
    name: '独立游戏与引擎前沿',
    articles: [],
    error: '暂无游戏开发情报',
    fetchedAt: new Date().toISOString()
  };
}
