import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ProxyAgent, fetch } from 'undici';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CACHE_FILE = path.join(__dirname, '..', 'data', 'telegram-cache.json');

function loadCache() {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
    }
  } catch (err) {
    console.warn('[TelegramProvider] Failed to read cache:', err.message);
  }
  return null;
}

export function saveTelegramCache(data) {
  try {
    const dir = path.dirname(CACHE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[TelegramProvider] Failed to save cache:', err.message);
  }
}

export function cleanHtml(html) {
  if (!html) return '';
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<a\s+[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, url, label) => /^https?:\/\//i.test(url) ? `${label} (${url})` : label)
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchSingleChannel(ch, agent) {
  const username = typeof ch === 'string' ? ch : ch.username;
  const customTitle = typeof ch === 'object' ? ch.title : null;
  const category = typeof ch === 'object' ? ch.category : '综合前沿';

  const url = `https://t.me/s/${username}`;
  const res = await fetch(url, {
    dispatcher: agent,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
    },
    signal: AbortSignal.timeout(15000)
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${username}`);
  }

  const html = await res.text();

  // Extract channel title
  const titleMatch = html.match(/<div class="tgme_channel_info_header_title"[^>]*><span[^>]*>(.*?)<\/span>/s)
    || html.match(/<meta property="og:title" content="(.*?)"/);
  const channelTitle = customTitle || (titleMatch ? cleanHtml(titleMatch[1]) : username);

  // Extract message blocks
  const msgBlocks = html.split('<div class="tgme_widget_message_wrap');
  const messages = [];

  for (let i = 1; i < msgBlocks.length; i++) {
    const block = msgBlocks[i];

    const linkMatch = block.match(/data-post="([^"]+)"/);
    const postLink = linkMatch ? `https://t.me/${linkMatch[1]}` : null;
    const postId = linkMatch ? linkMatch[1] : null;

    const timeMatch = block.match(/<time datetime="([^"]+)"[^>]*>([^<]+)<\/time>/);
    const datetime = timeMatch ? timeMatch[1] : null;

    const textMatch = block.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    const text = cleanHtml(textMatch ? textMatch[1] : '');

    const viewsMatch = block.match(/<span class="tgme_widget_message_views"[^>]*>([^<]+)<\/span>/);
    const views = viewsMatch ? viewsMatch[1].trim() : null;

    const photoMatch = block.match(/tgme_widget_message_photo_wrap[^"]*"[^>]*background-image:url\('([^']+)'\)/)
      || block.match(/link_preview_image[^"]*"[^>]*background-image:url\('([^']+)'\)/)
      || block.match(/tgme_widget_message_video_thumb[^"]*"[^>]*background-image:url\('([^']+)'\)/);
    const photoUrl = photoMatch ? photoMatch[1] : null;

    if (text || photoUrl) {
      messages.push({
        id: postId,
        url: postLink,
        datetime,
        text,
        views,
        photoUrl,
        channelUsername: username,
        channelTitle,
        category
      });
    }
  }

  return {
    username,
    title: channelTitle,
    category,
    messages
  };
}

let pendingFetch = null;

export function assembleTelegramResult(channels, results, cached = null, now = new Date().toISOString()) {
  const channelList = [];
  const messages = [];
  let failures = 0;
  results.forEach((result, index) => {
    const ch = channels[index];
    const username = typeof ch === 'string' ? ch : ch.username;
    if (result.status === 'fulfilled' && result.value.messages.length) {
      const value = result.value;
      channelList.push({ username, title: value.title, category: value.category, status: 'ok', lastSuccess: now, messageCount: value.messages.length });
      messages.push(...value.messages);
    } else {
      failures++;
      const previous = (cached?.channels || []).find(c => c.username === username);
      const kept = (cached?.messages || []).filter(m => m.channelUsername === username);
      channelList.push({ ...previous, username, status: kept.length ? 'stale' : 'error', messageCount: kept.length,
        error: result.status === 'rejected' ? String(result.reason?.message || result.reason) : '频道未返回可解析消息' });
      messages.push(...kept);
    }
  });
  messages.sort((a,b) => Date.parse(b.datetime || 0) - Date.parse(a.datetime || 0));
  return { status: failures ? (messages.length ? 'warning' : 'error') : channels.length ? 'ok' : 'idle',
    updatedAt: failures === channels.length ? cached?.updatedAt || null : now,
    lastAttemptAt: now, fromCache: failures > 0, channels: channelList, messages,
    error: failures ? `${failures}/${channels.length} 个频道未获取到新内容` : null };
}

export async function fetchTelegramMetrics(config = {}, proxyUrl = null, runtime = {}) {
  const cached = (runtime.loadCache || loadCache)();
  const channels = config.channels || [];
  const sameChannels = channels.length === cached?.channels?.length && channels.every(ch => cached.channels.some(c => c.username === (typeof ch === 'string' ? ch : ch.username)));
  if (sameChannels && cached.status === 'ok' && cached.messages?.length && Date.now() - Date.parse(cached.updatedAt) < 5 * 60 * 1000) return { ...cached, fromCache: true };
  if (!pendingFetch) pendingFetch = (async () => {
    const agent = runtime.fetchChannel ? null : new ProxyAgent(proxyUrl || config.proxy || 'http://127.0.0.1:7897');
    try {
      const results = await Promise.allSettled(channels.map(ch => (runtime.fetchChannel || fetchSingleChannel)(ch, agent)));
      const payload = { ...assembleTelegramResult(channels, results, cached), name: config.name || 'Telegram 前沿情报' };
      (runtime.saveCache || saveTelegramCache)(payload);
      return payload;
    } finally { await agent?.close(); }
  })().finally(() => { pendingFetch = null; });
  return pendingFetch;
}
