import { assessSourceHealth } from './intelHealth.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getMemoryDB, buildFtsQuery } from './memoryEngine.js';
import { getMemosDB } from './memoEngine.js';
import { getLatestChatSnapshot } from './chatPulseStore.js';
import { getSpecializedItems } from './intelStore.js';
import { getSocialDailyStatus } from './socialDailyStatus.js';
import { attachEnrichments } from './itemEnricher.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, '..', 'data');

/**
 * Standardized title normalization for anti-cloning deduplication
 */
export function normalizeTitle(title = '') {
  return (title || '').trim().replace(/[【】\[\]\s_\-—:：]/g, '').toLowerCase();
}

/**
 * Rigid business-level negative & positive anti-noise gate (Poka-Yoke)
 * Filters out:
 * - Esports / LOL / LPL / Match recaps / Post-match interviews (BLG, T1, GEN.G, Bin, TES, etc.)
 * - Entertainment / Abstract parody / Comedy / Spoof skits (农村大席, 灭霸, 婚庆, Cosplay Vlog, etc.)
 * - Telegram black market / Marketing accounts / Intermediary ads (番号, JavRanking, 药徒, 代购, 中转机场, 翻墙, 免费VPN, 圣基茨, 瓦努阿图, 购房移民, etc.)
 * Positive Telegram filter:
 * - Must relate to AI, tech architecture, open-source tools, game engines, or digital business/overseas.
 */
export function isNoiseItem(title = '', content = '', summary = '', channel = '') {
  const t = (title || '').trim();
  const c = (content || '').trim();
  const s = (summary || '').trim();
  const ch = (channel || '').trim().toLowerCase();
  const fullText = `${t} ${s} ${c}`.toLowerCase();

  if (!t && !s && !c) return true;

  // 1. Esports / League of Legends / LPL / Tournaments
  const esportsPattern = /(?:英雄联盟|lpl|lck|s赛|s\d+|msi|esports|电竞|王者荣耀|和平精英|无畏契约|瓦罗兰特|csgo|dota2|bin|blg|t1|geng|tes|jdg|wbg|faker|chovy|ruler|369|knight|jackeylove|meiko|scout|rookie|theshy|uzi|ning|baolan|赛后采访|赛后复盘|战队战报|电竞战报|lpl季后赛|战队|选手|转会期|季后赛|八强|四强|总决赛|比赛回放|赛事复盘|解说)/i;
  if (esportsPattern.test(fullText)) {
    return true;
  }
  // Secondary check for esports team names in sports/gaming context
  if (/(?:blg|t1|geng|tes|jdg|wbg)\s*(?:战胜|击败|淘汰|横扫|惨败|夺冠|进军|对决|选手|战队|俱乐部|首发)/i.test(fullText)) {
    return true;
  }

  // 2. Entertainment / Abstract parody / Comedy / Spoof skits / Daily gossip / Non-tech lifestyle (preserve Twitter lifestyle/creative tweets)
  const entertainmentPattern = /(?:农村大席|灭霸|婚庆|婚礼|伴娘|新娘|新郎|cosplay|青城山|跑操|清明上河图|蒸馒头|面点|大席|suv|最好的suv|单曲|张靓颖|本up|特朗普|马斯克这下惨了|选举|动漫|声优|番剧|综艺|演唱会|明星|八卦|吃瓜|美食|探店|探房|旅游攻略|景点|穿搭|美妆|健身打卡|抽象整活|搞笑短剧|恶搞|搞笑视频|二仙桥|刀哥|虎哥|老八|整蛊|相亲|短剧|抓马|大席师傅|吃席|女实验体|奶龙|恋爱日常|情侣日常|段子|鬼畜|剧场版|整活|买菜日常|相声|小品)/i;
  if (ch !== 'twitter' && entertainmentPattern.test(fullText)) {
    return true;
  }

  // 3. Black market / Intermediary ads / Gray industry
  const blackMarketPattern = /(?:javranking|番号|药徒|代购|中转机场|免费vpn|翻墙|科学上网|节点购买|圣基茨|瓦努阿图|购房移民|买房移民|海外护照|小卡片|兼职日结|色情|成人视频|看片|博彩|下注|开户优惠|外围|黑产|偷拍|吃瓜群)/i;
  if (blackMarketPattern.test(fullText)) {
    return true;
  }

  // 4. Telegram strict positive business filter
  if (ch.includes('telegram') || ch === 'tg') {
    if (s.length < 8 && c.length < 12 && t.length < 8) {
      return true;
    }
    const positiveTechPattern = /(?:ai|agent|llm|claude|gemini|gpt|deepseek|model|模型|开源|github|代码|架构|算法|引擎|godot|unity|unreal|ue5|blender|3d|着色器|shader|steam|出海|独立开发|saas|api|工具|生产力|linux|python|rust|微服务|docker|数据库|全栈|mac|自动化|逆向|开发者|算力|gpu|cuda)/i;
    if (!positiveTechPattern.test(fullText)) {
      return true;
    }
  }

  return false;
}

function safeReadJson(filePath, fallback = null) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    }
  } catch (_) {}
  return fallback;
}

/**
 * Image proxy wrapper ensuring reliable rendering via local proxy
 */
export function wrapProxyImageUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('http://localhost:3600/api/image-proxy')) return trimmed;
  return `http://localhost:3600/api/image-proxy?url=${encodeURIComponent(trimmed)}`;
}

/**
 * Shared 72-hour sliding window query across one or more specialized platforms.
 */
function querySpecializedWindow72h(platformKeys, limit = 100) {
  const keys = Array.isArray(platformKeys) ? platformKeys : [platformKeys];
  if (keys.length === 0) return { totalCount: 0, items: [] };
  const placeholders = keys.map(() => '?').join(', ');
  try {
    const memosDb = getMemosDB();
    const countRow = memosDb.prepare(
      `SELECT count(*) as cnt FROM intel_specialized_items WHERE platform IN (${placeholders}) AND created_at >= datetime('now', '-3 days')`
    ).get(...keys);
    const totalCount = Number(countRow?.cnt || 0);

    const windowSql = `
      SELECT id, platform, source_name, author, title, summary, content, url, cover_url, score, sop_content, created_at, updated_at,
      (score - (CAST((julianday('now') - julianday(created_at)) AS REAL) * 2.0)) as decayed_score
      FROM intel_specialized_items
      WHERE platform IN (${placeholders}) AND created_at >= datetime('now', '-3 days')
      ORDER BY (CASE WHEN length(cover_url) > 0 THEN 0 ELSE 1 END), decayed_score DESC, updated_at DESC
      LIMIT ?
    `;
    const items = memosDb.prepare(windowSql).all(...keys, Math.max(1, Number(limit) || 100));

    return { totalCount, items };
  } catch (err) {
    console.warn(`[briefingEngine] Error querying items for ${keys.join(',')}:`, err.message);
    return { totalCount: 0, items: [] };
  }
}

function queryPlatformItems72h(platformKey, limit = 100) {
  return querySpecializedWindow72h([platformKey], limit);
}

function queryGamedevSpecializedItems72h(limit = 100) {
  return querySpecializedWindow72h(['gamedev', 'indienova', 'reddit'], limit);
}

/**
 * Extract today's full intelligence deterministically across 11 core platforms
 * Platforms (100% coverage):
 * 1. Steam (创意工坊)
 * 2. Airport (机场流量)
 * 3. Gamedev (Indie / Reddit / 小黑盒)
 * 4. LinuxDo (LINUX DO 前沿)
 * 5. Twitter (𝕏 关注流)
 * 6. Telegram (TG 极客频道)
 * 7. Xiaohongshu (小红书精选实操)
 * 8. Douyin (抖音短视频实操)
 * 9. Bilibili (B站技术视频与教程)
 * 10. WeChat (微信社群通信脉冲)
 * 11. QQ (QQ 极客技术群)
 */
export function getDailyFullBriefing({ socialDailyStatus = getSocialDailyStatus(), qqSyncState = null, full = false } = {}) {
  const itemLimit = full ? 500 : 100;
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const timeStr = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;

  const platforms = {};

  // 1. Steam Workshop
  const steamCache = safeReadJson(path.join(DATA_DIR, 'steam-cache.json'), []);
  const steamItems = Array.isArray(steamCache) ? steamCache : [];
  const steamCount = steamItems.length;
  const steamTopTitles = steamItems.slice(0, 3).map(it => it.title || it.name).filter(Boolean);
  platforms.steam = {
    key: 'steam',
    name: 'Steam 创意工坊',
    channelType: '本地创意工坊探针',
    icon: '',
    status: steamCount > 0 ? 'ok' : 'idle',
    count: steamCount,
    summary: steamCount > 0
      ? `收录 ${steamCount} 款工坊模组 (${steamTopTitles.join(' · ') || '正常追踪'})`
      : '未配置工坊跟踪项或处于静止状态',
    lastSync: '今日已对账',
    items: steamItems.slice(0, 15).map(it => ({
      title: it.title || it.name,
      subscribers: it.subscribers,
      url: it.url || (it.id ? `https://steamcommunity.com/sharedfiles/filedetails/?id=${it.id}` : '')
    }))
  };

  // 2. Airport Traffic
  const airportCache = safeReadJson(path.join(DATA_DIR, 'airport-cache.json'), {});
  const airportItems = Array.isArray(airportCache?.items) ? airportCache.items : [];
  const airportRemaining = airportCache?.remainingFormatted || '已对账';
  const airportExpire = airportCache?.expireDate || airportCache?.resetDayText || '自动续费';
  const hasAirportData = Boolean(airportCache && (airportCache.totalFormatted || airportRemaining !== '已对账' || airportItems.length > 0));
  platforms.airport = {
    key: 'airport',
    name: '机场订阅与节点流量',
    channelType: '官网 Clash 订阅探针',
    icon: '',
    status: hasAirportData ? 'ok' : 'warning',
    count: Math.max(airportItems.length, hasAirportData ? 1 : 0),
    summary: hasAirportData
      ? `余量 ${airportRemaining} · 到期/重置: ${airportExpire} (${airportCache.sourceDescription || '官网直连'})`
      : '官网 Token 待刷新或订阅处于静默状态',
    lastSync: '今日已对账',
    items: airportItems.slice(0, 5).map(it => ({
      name: it.name,
      remaining: it.remainingFormatted,
      total: it.totalFormatted
    }))
  };

  // 3. GameDev & Indie & Xiaoheihe (72h sliding window + multi-source RSS/blackbox)
  const gamedevCache = safeReadJson(path.join(DATA_DIR, 'gamedev-cache.json'), {});
  const xhhCache = safeReadJson(path.join(DATA_DIR, 'xiaoheihe-cache.json'), {});
  const redditCache = safeReadJson(path.join(DATA_DIR, 'reddit-cache.json'), {});
  const gdArticles = Array.isArray(gamedevCache?.articles) ? gamedevCache.articles : [];
  const xhhArticles = Array.isArray(xhhCache?.articles) ? xhhCache.articles : [];
  const redditArticles = Array.isArray(redditCache?.articles) ? redditCache.articles : [];
  const allGamedev = [...gdArticles, ...xhhArticles, ...redditArticles];
  const gdSpec = queryGamedevSpecializedItems72h(itemLimit);
  const globalSeenTitles = new Set();
  const filterAndDedupe = (items, platformKey) => {
    const out = [];
    for (const it of items) {
      if (!it || !it.title) continue;
      if (isNoiseItem(it.title, it.content || it.sop_content, it.summary, platformKey)) continue;
      const norm = normalizeTitle(it.title);
      if (!norm || globalSeenTitles.has(norm)) continue;
      globalSeenTitles.add(norm);
      out.push(it);
    }
    return out;
  };

  const rawGamedevItems = [
    ...gdSpec.items.map(it => ({
      title: it.title,
      url: it.url,
      source: it.source_name || it.platform,
      author: it.author || '游戏开发者',
      score: it.score || 85,
      cover_url: wrapProxyImageUrl(it.cover_url),
      summary: it.summary,
      sop_content: it.sop_content,
      platform: 'gamedev'
    })),
    ...allGamedev.map(a => ({
      title: a.title,
      url: a.url,
      source: a.source,
      author: a.source || '研发社区',
      score: 85,
      cover_url: '',
      summary: a.title,
      platform: 'gamedev'
    }))
  ];
  const gamedevItems = attachEnrichments('gamedev', filterAndDedupe(rawGamedevItems, 'gamedev'));
  const gamedevCount = Math.max(allGamedev.length, gdSpec.totalCount, gamedevItems.length);
  const gamedevTopTitle = gamedevItems[0]?.title || '引擎底层研发与独立实战';

  platforms.gamedev = {
    key: 'gamedev',
    name: '游戏研发与社区 (Indie/Reddit/黑盒)',
    channelType: '多源 RSS 与黑盒舆情嗅探',
    icon: '',
    status: gamedevCount > 0 ? 'ok' : 'idle',
    count: gamedevCount,
    summary: gamedevCount > 0
      ? `提炼 ${gamedevCount} 篇前沿实操 (焦点: 《${gamedevTopTitle.slice(0, 24)}》)`
      : '暂无新文章拉取',
    lastSync: '今日已对账',
    items: gamedevItems
  };

  // 4. LinuxDo Topics (72h sliding window + Discourse hot API)
  const linuxdoCache = safeReadJson(path.join(DATA_DIR, 'linuxdo-cache.json'), {});
  const ldoTopics = Array.isArray(linuxdoCache?.topics) ? linuxdoCache.topics : [];
  const ldoSpec = queryPlatformItems72h('linuxdo', 10);
  const rawLdoItems = [
    ...ldoSpec.items.map(it => ({
      title: it.title,
      url: it.url,
      author: it.author || '论坛极客',
      score: it.score || 85,
      cover_url: wrapProxyImageUrl(it.cover_url),
      summary: it.summary,
      sop_content: it.sop_content,
      platform: 'linuxdo'
    })),
    ...ldoTopics.map(t => ({
      title: t.title,
      url: t.url,
      author: t.author || '论坛极客',
      likes: t.likes,
      score: 85,
      cover_url: '',
      summary: t.title,
      platform: 'linuxdo'
    }))
  ];
  const ldoItems = attachEnrichments('linuxdo', filterAndDedupe(rawLdoItems, 'linuxdo'));
  const ldoCount = Math.max(ldoTopics.length, ldoSpec.totalCount, ldoItems.length);
  const ldoTopTitle = ldoItems[0]?.title || '开源工具链与技术架构';

  platforms.linuxdo = {
    key: 'linuxdo',
    name: 'LINUX DO 极客论坛',
    channelType: 'Discourse 热榜 API 管道',
    icon: '',
    status: ldoCount > 0 ? 'ok' : 'idle',
    count: ldoCount,
    summary: ldoCount > 0
      ? `汇聚 ${ldoCount} 条高赞技术热帖 (首选: 《${ldoTopTitle.slice(0, 24)}》)`
      : '论坛热榜已静默复用',
    lastSync: '今日已对账',
    items: ldoItems
  };

  // 5. X / Twitter (72h sliding window + companion stream)
  const twitterCache = safeReadJson(path.join(DATA_DIR, 'twitter-cache.json'), {});
  const tweets = Array.isArray(twitterCache?.tweets) ? twitterCache.tweets : [];
  const twSpec = queryPlatformItems72h('twitter', itemLimit);
  const rawTwitterItems = [
    ...twSpec.items.map(it => ({
      title: it.title,
      url: it.url,
      author: it.author || '推友',
      score: it.score || 85,
      cover_url: wrapProxyImageUrl(it.cover_url),
      summary: it.summary,
      sop_content: it.sop_content,
      platform: 'twitter'
    })),
    ...tweets.map(t => ({
      title: `@${t.username} (${t.authorName}): ${(t.content || '').slice(0, 80)}`,
      url: t.url,
      cover_url: wrapProxyImageUrl(t.images?.[0] || ''),
      author: t.authorName || t.username,
      score: 85,
      platform: 'twitter'
    }))
  ];
  const twitterItems = attachEnrichments('twitter', filterAndDedupe(rawTwitterItems, 'twitter'));
  const twitterCount = Math.max(tweets.length, twSpec.totalCount, twitterItems.length);
  const twitterTop = tweets.slice(0, 3).map(tw => `${tw.authorName}: ${(tw.content || '').slice(0, 20)}`).filter(Boolean);

  const categorizedTweets = {
    tech: [],
    game: [],
    news: [],
    lifestyle: []
  };
  const techKws = /agent|worktree|freevideo|omniget|kucoin|bitkub|mcp|api|bug|代码|开源|显存|模型|架构|github|deeptutor|astryx|grok/i;
  const gameKws = /rog|phantom blade|tesla|musk|hardware|asus|外设|影之刃|fsd|unity|stocking|biohazard|godot|unreal|steam/i;
  const newsKws = /governor|somalia|russell brand|court|president|death row|guilty|crisis|parliament|investigation|spy|collide|killed|fraud|taxes|trump/i;

  for (const t of tweets) {
    const text = `${t.authorName || ''} ${t.username || ''} ${t.content || ''}`;
    if (isNoiseItem(t.content || '', t.content || '', '', 'twitter')) continue;
    const twItem = {
      author: t.authorName || t.username || '推友',
      username: t.username || '',
      content: (t.content || '').replace(/\s+/g, ' ').trim(),
      url: t.url || '',
      cover_url: wrapProxyImageUrl(t.images?.[0] || ''),
      likes: t.likes || 0
    };
    if (techKws.test(text)) categorizedTweets.tech.push(twItem);
    else if (gameKws.test(text)) categorizedTweets.game.push(twItem);
    else if (newsKws.test(text)) categorizedTweets.news.push(twItem);
    else categorizedTweets.lifestyle.push(twItem);
  }

  categorizedTweets.tech = attachEnrichments('twitter', categorizedTweets.tech);
  categorizedTweets.game = attachEnrichments('twitter', categorizedTweets.game);
  categorizedTweets.news = attachEnrichments('twitter', categorizedTweets.news);
  categorizedTweets.lifestyle = attachEnrichments('twitter', categorizedTweets.lifestyle);

  platforms.twitter = {
    key: 'twitter',
    name: '𝕏 (Twitter) 前沿关注流',
    channelType: '伴侣插件后台推文流',
    icon: '',
    status: twitterCount > 0 ? 'ok' : 'idle',
    count: twitterCount,
    summary: twitterCount > 0
      ? `嗅探 ${twitterCount} 条高价值推文 (${twitterTop[0] || '独立管线与随笔'})`
      : '推文流保持静默复用',
    lastSync: '今日已对账',
    categories: categorizedTweets,
    items: twitterItems
  };

  // 6. Telegram Channels (72h sliding window + TG message cache)
  const tgCache = safeReadJson(path.join(DATA_DIR, 'telegram-cache.json'), {});
  const tgMsgs = Array.isArray(tgCache?.messages) ? tgCache.messages : [];
  const tgSpec = queryPlatformItems72h('telegram', 10);
  const rawTelegramItems = [
    ...tgSpec.items.map(it => ({
      title: it.title,
      url: it.url,
      author: it.author || 'TG极客',
      score: it.score || 85,
      cover_url: wrapProxyImageUrl(it.cover_url),
      summary: it.summary,
      sop_content: it.sop_content,
      platform: 'telegram'
    })),
    ...tgMsgs.map(m => ({
      title: `${m.channelTitle}: ${(m.text || '').slice(0, 40)}`,
      url: m.url,
      author: m.channelTitle,
      score: 85,
      cover_url: '',
      summary: m.text || '',
      platform: 'telegram'
    }))
  ];
  const telegramItems = attachEnrichments('telegram', filterAndDedupe(rawTelegramItems, 'telegram'));
  const tgCount = Math.max(tgMsgs.length, tgSpec.totalCount, telegramItems.length);
  const tgTopTitle = telegramItems[0]?.title || '黑科技工具与技术线报';

  platforms.telegram = {
    key: 'telegram',
    name: 'Telegram 极客频道',
    channelType: 'TG 频道消息池',
    icon: '',
    status: tgCount > 0 ? 'ok' : 'idle',
    count: tgCount,
    summary: tgCount > 0
      ? `监控 ${tgCount} 条极客资源与前沿线报 (${tgTopTitle.slice(0, 24)})`
      : '电报频道保持静默复用',
    lastSync: '今日已对账',
    items: telegramItems
  };

  // 7-9. Social & Video Platforms (小红书 / 抖音 / 哔哩哔哩 - 72h动态滑窗)
  const buildSocialPlatformEntry = ({ key, name, fallbackTitle, countVerb, noun, emptySummary }) => {
    const spec = queryPlatformItems72h(key, itemLimit);
    const rawItems = spec.items.map(it => ({
      title: it.title,
      url: it.url,
      author: it.author,
      score: it.score,
      cover_url: wrapProxyImageUrl(it.cover_url),
      summary: it.summary,
      sop_content: it.sop_content,
      platform: key
    }));
    const items = filterAndDedupe(rawItems, key);
    const count = Math.max(spec.totalCount, items.length);
    const topTitle = items[0]?.title || fallbackTitle;
    return {
      key,
      name,
      channelType: '伴侣插件后台静默嗅探',
      icon: '',
      status: count > 0 ? 'ok' : 'idle',
      count,
      summary: count > 0
        ? `${countVerb} ${count} ${noun} (精选: 《${topTitle.slice(0, 22)}》)`
        : emptySummary,
      lastSync: '今日已对账',
      items
    };
  };

  const socialSpecs = [
    {
      key: 'xiaohongshu',
      name: '小红书精选实操',
      fallbackTitle: '独立出海实战与图文SOP',
      countVerb: '本地图文库储备',
      noun: '篇实操笔记',
      emptySummary: '伴侣插件静默后台嗅探就绪'
    },
    {
      key: 'douyin',
      name: '抖音短视频实操',
      fallbackTitle: 'AI工作流与短视频实操',
      countVerb: '视频情报库收录',
      noun: '条短视频',
      emptySummary: '伴侣插件主站推荐流嗅探就绪'
    },
    {
      key: 'bilibili',
      name: '哔哩哔哩 (B站前沿技术视频)',
      fallbackTitle: '前沿实操与技术视频教程',
      countVerb: '视频库储备',
      noun: '条技术视频',
      emptySummary: '伴侣插件视频推荐流嗅探就绪'
    }
  ];
  for (const spec of socialSpecs) {
    platforms[spec.key] = buildSocialPlatformEntry(spec);
  }

  // 10. WeChat (微信关键社群通信脉冲)
  // 11. QQ (QQ 极客技术群)
  let latestSnapshot = null;
  try {
    latestSnapshot = getLatestChatSnapshot();
  } catch (_) {}

  // Extract granular per-group stats from latest snapshot
  const qqRawList = latestSnapshot?.raw_messages?.qq || [];
  const wechatRawList = latestSnapshot?.raw_messages?.wechat || [];

  const qqGroups = {};
  for (const m of qqRawList) {
    const ch = m.channel || m.group_name || 'QQ群';
    if (!qqGroups[ch]) qqGroups[ch] = { count: 0, senders: new Set(), highlights: [] };
    qqGroups[ch].count++;
    if (m.sender) qqGroups[ch].senders.add(m.sender);
    const cnt = (m.content || '').replace(/\s+/g, ' ').trim();
    if (cnt.length > 15 && !cnt.startsWith('[文件:') && qqGroups[ch].highlights.length < 3) {
      qqGroups[ch].highlights.push(cnt.slice(0, 120));
    }
  }
  for (const k in qqGroups) {
    qqGroups[k].senderCount = qqGroups[k].senders.size;
    delete qqGroups[k].senders;
  }

  const wechatGroups = {};
  for (const m of wechatRawList) {
    const ch = m.channel || m.group_name || '微信群';
    if (!wechatGroups[ch]) wechatGroups[ch] = { count: 0, senders: new Set(), highlights: [] };
    wechatGroups[ch].count++;
    if (m.sender) wechatGroups[ch].senders.add(m.sender);
    const cnt = (m.content || '').replace(/\s+/g, ' ').trim();
    if (cnt.length > 15 && wechatGroups[ch].highlights.length < 3) {
      wechatGroups[ch].highlights.push(cnt.slice(0, 120));
    }
  }
  for (const k in wechatGroups) {
    wechatGroups[k].senderCount = wechatGroups[k].senders.size;
    delete wechatGroups[k].senders;
  }

  const chatFile = safeReadJson(path.join(DATA_DIR, 'chat_intel.json'), {});
  const wechatMsgCount = latestSnapshot?.wechat_msg_count ?? chatFile?.meta?.wechatCount ?? chatFile?.intel?.stats?.wechat_msg_count ?? 0;
  const qqMsgCount = latestSnapshot?.qq_msg_count ?? chatFile?.meta?.qqCount ?? chatFile?.intel?.stats?.qq_msg_count ?? 0;

  const allChatTopics = Array.isArray(chatFile?.topics) ? chatFile.topics : [];
  const wechatTopics = allChatTopics.filter(t => t.source === 'wechat');
  const qqTopics = allChatTopics.filter(t => t.source === 'qq');

  const wechatActionItems = (latestSnapshot?.intel?.wechat_pulse?.action_items || chatFile?.intel?.wechat_pulse?.action_items || []).slice(0, 3);
  const wechatSummary = wechatTopics.length > 0
    ? `热议: [${wechatTopics[0].channel}] ${wechatTopics[0].title}`
    : (latestSnapshot?.intel?.wechat_pulse?.summary || chatFile?.intel?.wechat_pulse?.summary || (wechatActionItems[0] ? `待办/焦点: ${wechatActionItems[0]}` : '白名单群会话通信平稳'));

  platforms.wechat = {
    key: 'wechat',
    name: '微信社群通信脉冲',
    channelType: '微信通信差分探针',
    icon: '',
    status: wechatMsgCount > 0 || wechatTopics.length > 0 ? 'ok' : 'idle',
    count: wechatMsgCount,
    summary: wechatMsgCount > 0
      ? `捕捉 ${wechatMsgCount} 条群内真实讨论 (${wechatSummary.slice(0, 36)})`
      : (wechatTopics.length > 0 ? wechatSummary : '白名单群保持静默监测'),
    lastSync: '今日已对账',
    groups: wechatGroups,
    items: wechatTopics.length > 0
      ? wechatTopics.slice(0, 8).map(t => ({ title: `[${t.channel}] ${t.title}`, summary: t.summary, quote: t.quote }))
      : wechatActionItems.map(a => ({ title: typeof a === 'string' ? a : (a.text || a.title || '群消息重点') }))
  };

  const qqClusters = (latestSnapshot?.intel?.qq_clusters || chatFile?.intel?.qq_clusters || []).slice(0, 3);
  const qqSummary = qqTopics.length > 0
    ? `热议: [${qqTopics[0].channel}] ${qqTopics[0].title}`
    : (qqClusters[0]?.topic || (qqClusters.length > 0 ? `${qqClusters.length} 个技术研讨主题` : '极客与逆向群通信平稳'));

  platforms.qq = {
    key: 'qq',
    name: 'QQ 极客与技术群',
    channelType: 'QQ 桥接消息日志',
    icon: '',
    status: qqMsgCount > 0 || qqTopics.length > 0 || qqClusters.length > 0 ? 'ok' : 'idle',
    count: qqMsgCount,
    summary: qqMsgCount > 0
      ? `接收 ${qqMsgCount} 条消息 (聚焦: ${qqSummary.slice(0, 36)})`
      : (qqTopics.length > 0 ? qqSummary : (qqClusters.length > 0 ? `沉淀 ${qqClusters.length} 个逆向与开发集群话题` : 'QQ 桥接通道就绪')),
    lastSync: '今日已对账',
    groups: qqGroups,
    items: qqTopics.length > 0
      ? qqTopics.slice(0, 10).map(t => ({ title: `[${t.channel}] ${t.title}`, summary: t.summary, quote: t.quote }))
      : qqClusters.map(c => ({ title: c.topic || '技术研讨', description: c.summary || '' }))
  };

  // 12. Upwork 商业出海与公海冷暖
  // 12. Upwork
  const upworkCache = safeReadJson(path.join(DATA_DIR, 'upwork-cache.json'), null);
  const upTargets = upworkCache?.featuredTargets || [];
  platforms.upwork = {
    key: 'upwork',
    name: 'Upwork 商业公海冷暖',
    channelType: '实盘巡检与世俗浮世绘感知流',
    icon: '',
    status: upworkCache ? 'ok' : 'idle',
    count: upTargets.length,
    summary: upworkCache
      ? `机动资本 ${upworkCache.account?.connects ?? 70} Connects · 捕获 ${upTargets.length} 篇世俗标的 · 决策: ${upworkCache.marketTemperature?.tacticalDecision || '守锁'}`
      : '公海商机保持静默复用',
    lastSync: upworkCache?.updatedAt ? upworkCache.updatedAt.slice(0, 16).replace('T', ' ') : '今日已对账',
    items: upTargets.slice(0, 5).map(t => ({
      title: t.title,
      url: t.url,
      client: t.client,
      budget: t.budget,
      vetoStatus: t.vetoStatus
    }))
  };

  // 13. GCORES (机核网资讯、核周报与长文)
  const gcoresCache = safeReadJson(path.join(DATA_DIR, 'gcores-cache.json'), null);
  const gcoresNews = Array.isArray(gcoresCache?.news) ? gcoresCache.news : [];
  const gcoresWeekly = Array.isArray(gcoresCache?.weeklyRadios) ? gcoresCache.weeklyRadios : [];
  const gcoresArticles = Array.isArray(gcoresCache?.articles) ? gcoresCache.articles : [];
  const gcoresCombined = [
    ...gcoresWeekly.slice(0, 3).map(w => ({ title: `[核周报] ${w.title}`, url: w.url, source: '机核 · 核周报', summary: w.desc || w.timelineSummary?.slice(0, 140) || w.title, publishedAt: w.publishedAt, platform: 'gcores' })),
    ...gcoresNews.slice(0, 15).map(n => ({ title: n.title, url: n.url, source: `机核 · ${n.category || '资讯'}`, summary: n.snippet || n.desc || n.title, publishedAt: n.publishedAt, platform: 'gcores' })),
    ...gcoresArticles.slice(0, 6).map(a => ({ title: `[长文] ${a.title}`, url: a.url, source: `机核 · ${a.category || '文章'}`, summary: a.snippet || a.desc || a.title, publishedAt: a.publishedAt, platform: 'gcores' }))
  ];
  platforms.gcores = {
    key: 'gcores',
    name: '机核 GCORES',
    channelType: '游戏资讯 · 核周报 · 深度文章与电台',
    icon: '',
    status: gcoresCache?.status || (gcoresCombined.length > 0 ? 'ok' : 'idle'),
    count: gcoresNews.length + gcoresWeekly.length + gcoresArticles.length,
    summary: gcoresCombined.length > 0
      ? `资讯 ${gcoresNews.length} 条 · 核周报 ${gcoresWeekly.length} 期 · 长文 ${gcoresArticles.length} 篇 (${gcoresWeekly[0]?.title || gcoresNews[0]?.title || ''})`
      : '暂未同步机核数据',
    lastSync: gcoresCache?.updatedAt ? gcoresCache.updatedAt.slice(0, 16).replace('T', ' ') : '待同步',
    items: gcoresCombined
  };

  // Compile 100% Platform Coverage Matrix across all 13 platforms
  const platformKeys = [
    'steam',
    'airport',
    'gamedev',
    'gcores',
    'linuxdo',
    'twitter',
    'telegram',
    'xiaohongshu',
    'douyin',
    'bilibili',
    'wechat',
    'qq',
    'upwork'
  ];
  const totalPlatforms = platformKeys.length;
  const socialCaptureStatus = socialDailyStatus?.platforms || {};
  const qqSync = qqSyncState || safeReadJson(path.join(DATA_DIR, 'qq-daily-sync-state.json'), {});
  const qqChatStatus = chatFile?.channels?.qq?.status;
  const qqStatus = ['unknown', 'idle', 'pending', undefined, null].includes(qqChatStatus)
    ? (qqSync.lastSuccess ? 'ok' : qqChatStatus)
    : qqChatStatus;
  const getLatestSpecAt = (plat) => {
    try {
      const row = getMemosDB().prepare('SELECT MAX(created_at) as lastAt FROM intel_specialized_items WHERE platform = ?').get(plat);
      return row?.lastAt || undefined;
    } catch (_) {
      return undefined;
    }
  };
  const observedSources = {
    steam: { lastSuccessAt: steamItems[0]?.fetchedAt },
    airport: { ...safeReadJson(path.join(DATA_DIR, 'airport-cache.json'), {} ) },
    gamedev: gamedevCache, linuxdo: linuxdoCache,
    twitter: safeReadJson(path.join(DATA_DIR, 'twitter-cache.json'), {}),
    telegram: safeReadJson(path.join(DATA_DIR, 'telegram-cache.json'), {}),
    bilibili: socialCaptureStatus.bilibili
      ? { ...socialCaptureStatus.bilibili, lastSuccessAt: socialCaptureStatus.bilibili.lastSuccess || getLatestSpecAt('bilibili') }
      : { status: (platforms.bilibili?.count || 0) > 0 ? 'ok' : 'idle', lastSuccessAt: getLatestSpecAt('bilibili') },
    xiaohongshu: socialCaptureStatus.xiaohongshu
      ? { ...socialCaptureStatus.xiaohongshu, lastSuccessAt: socialCaptureStatus.xiaohongshu.lastSuccess || getLatestSpecAt('xiaohongshu') }
      : { status: (platforms.xiaohongshu?.count || 0) > 0 ? 'ok' : 'idle', lastSuccessAt: getLatestSpecAt('xiaohongshu') },
    douyin: socialCaptureStatus.douyin
      ? { ...socialCaptureStatus.douyin, lastSuccessAt: socialCaptureStatus.douyin.lastSuccess || getLatestSpecAt('douyin') }
      : { status: (platforms.douyin?.count || 0) > 0 ? 'ok' : 'idle', lastSuccessAt: getLatestSpecAt('douyin') },
    upwork: upworkCache || {},
    gcores: gcoresCache ? { ...gcoresCache, lastSuccessAt: gcoresCache.updatedAt, count: gcoresNews.length + gcoresWeekly.length + gcoresArticles.length } : {},
    wechat: { status: chatFile?.channels?.wechat?.status, lastSuccessAt: chatFile?.channels?.wechat?.lastFetchAt },
    qq: { status: qqStatus, lastSuccessAt: qqSync.lastSuccess || chatFile?.channels?.qq?.lastSync }
  };
  for (const key of platformKeys) {
    const platform = platforms[key];
    const source = observedSources[key];
    if (['bilibili', 'xiaohongshu', 'douyin'].includes(key) && source) {
      platform.dailyCapture = {
        status: source.status,
        count: source.count,
        mode: source.mode || null,
        lastAttempt: source.lastAttempt || null,
        lastSuccess: source.lastSuccess || null,
        error: source.error || null
      };
      if (source.status === 'ok' && source.lastSuccess) {
        platform.summary += `；最近同步 ${source.count} 条（${source.lastSuccess}，同步条数不等于新增数）`;
      } else if (source.status === 'error') {
        platform.summary += `；最近一次采集失败${source.error ? `（${source.error}）` : ''}`;
      }
    }
    const health = assessSourceHealth({
      status: source?.status || platform.status,
      count: platform.count,
      lastSuccessAt: source?.lastSuccessAt || source?.updatedAt || source?.fetchedAt,
      maxAgeHours: 24
    }, now.getTime());
    platform.status = health.status;
    platform.covered = health.covered;
    platform.lastSync = health.lastSuccessAt || '未验证最近成功时间';
    platform.countMeaning = '当前快照或窗口内库存，非今日新增';
  }
  const coveredPlatforms = platformKeys.filter(k => platforms[k]?.covered).length;
  const coveragePercent = Math.round((coveredPlatforms / totalPlatforms) * 100);
  const totalItemsCount = platformKeys.reduce((acc, k) => acc + (platforms[k]?.count || 0), 0);

  // Assemble Specialized Delivery across specialized platforms with strict title deduplication
  const allCandidateSpecialized = [
    ...(platforms.xiaohongshu?.items || []),
    ...(platforms.bilibili?.items || []),
    ...(platforms.douyin?.items || []),
    ...(platforms.linuxdo?.items || []),
    ...(platforms.telegram?.items || []),
    ...(platforms.gamedev?.items || []),
    ...(platforms.twitter?.items || [])
  ];

  const dedupedSpecializedMap = new Map();
  for (const it of allCandidateSpecialized) {
    if (!it || !it.title) continue;
    if (isNoiseItem(it.title, it.sop_content || it.content, it.summary, it.platform)) continue;
    const norm = normalizeTitle(it.title);
    if (!norm) continue;
    if (!dedupedSpecializedMap.has(norm)) {
      dedupedSpecializedMap.set(norm, it);
    }
  }
  const allUniqueSpecialized = Array.from(dedupedSpecializedMap.values());

  allUniqueSpecialized.sort((a, b) => {
    const aHasSop = (a.sop_content && a.sop_content.trim().length > 20) ? 1 : 0;
    const bHasSop = (b.sop_content && b.sop_content.trim().length > 20) ? 1 : 0;
    if (aHasSop !== bHasSop) return bHasSop - aHasSop;
    return (b.decayed_score || b.score || 0) - (a.decayed_score || a.score || 0);
  });

  // Two-Tier Delivery:
  const tier1Limit = full ? Math.min(80, allUniqueSpecialized.length) : Math.min(30, allUniqueSpecialized.length);
  const tier1Items = allUniqueSpecialized.slice(0, tier1Limit);
  const tier2Items = full
    ? allUniqueSpecialized.slice(tier1Items.length)
    : allUniqueSpecialized.slice(tier1Items.length, tier1Items.length + 120);

  // Markdown Table Matrix (12 platforms overview)
  const tableRows = platformKeys.map((k, idx) => {
    const p = platforms[k];
    const statusTag = p.status === 'ok' ? '[正常]' : p.status === 'unknown' ? '[采集时间未验证]' : p.status === 'stale' ? '[已过期]' : p.status === 'empty' ? '[无数据]' : p.status === 'running' ? '[采集中]' : p.status === 'error' ? '[采集失败]' : '[异常]';
    return `| ${idx + 1} | **${p.name}** | ${statusTag} | ${p.count} 条/项 | ${p.summary.replace(/\|/g, '·')} | ${p.channelType} |`;
  });

  const markdownTable = [
    `| 序号 | 监控平台 / 信息渠道 | 运行状态 | 今日抓取/储备条数 | 核心摘要 / 关键焦点 | 数据源类型 |`,
    `|:---:|:---|:---:|:---:|:---|:---:|`,
    ...tableRows
  ].join('\n');

  // Read AI Global Verdict & Cited Evidence from data/ai-digest-cache.json
  const aiCache = safeReadJson(path.join(DATA_DIR, 'ai-digest-cache.json'), {});
  const aiGlobalVerdict = aiCache?.globalVerdict || '';
  const citedEvidence = Array.isArray(aiCache?.evidenceList) ? aiCache.evidenceList : [];

  const platformNameMap = {
    xiaohongshu: '小红书',
    bilibili: '哔哩哔哩',
    douyin: '抖音',
    linuxdo: 'LINUX DO',
    telegram: 'Telegram',
    gamedev: '游戏研发',
    indienova: 'Indienova',
    reddit: 'Reddit',
    twitter: 'Twitter/X',
    steam: 'Steam',
    airport: '机场订阅',
    wechat: '微信',
    qq: 'QQ',
    upwork: 'Upwork'
  };

  // Section 2: Platform Selected Tech Anchors (generous slice by default; un-truncated when full=true)
  const platformAnchorBlocks = platformKeys.map(k => {
    const p = platforms[k];
    const items = full ? (p.items || []) : (p.items || []).slice(0, 15);
    let extraContent = '';

    if (k === 'twitter' && p.categories) {
      const catMap = {
        tech: '技术与 AI 架构',
        game: '游戏与引擎',
        news: '行业动态与要闻',
        lifestyle: '数字生活与社区随笔'
      };
      const catBlocks = Object.entries(p.categories).map(([cKey, list]) => {
        if (!list || list.length === 0) return '';
        const subLines = list.slice(0, 3).map(it => {
          const imgPart = it.cover_url ? `\n     <img src="${wrapProxyImageUrl(it.cover_url)}" referrerpolicy="no-referrer" loading="lazy" style="max-width: 100%; border-radius: 8px; border: 1px solid rgba(255,255,255,0.08); background: rgba(255,255,255,0.02); min-height: 48px; display: block; margin-top: 4px;" />` : '';
          return `  - **@${it.username}** (${it.author}): ${it.content}${imgPart} [直达](${it.url})`;
        }).join('\n');
        return `\n##### ${catMap[cKey] || cKey} (${list.length}条)\n${subLines}`;
      }).filter(Boolean).join('\n');
      if (catBlocks) extraContent += `\n- **推文分类精读**：\n${catBlocks}`;
    } else if ((k === 'wechat' || k === 'qq') && p.groups) {
      const groupEntries = Object.entries(p.groups);
      if (groupEntries.length > 0) {
        const groupLines = groupEntries.slice(0, 5).map(([gName, gStat]) => {
          const hls = (gStat.highlights || []).slice(0, 2).map(h => `"${h}"`).join(' / ');
          return `  - **${gName}**：${gStat.count}条消息 (${gStat.senderCount || 1}人发言)${hls ? ` · 焦点: ${hls}` : ''}`;
        }).join('\n');
        extraContent += `\n- **社群讨论脉冲**：\n${groupLines}`;
      }
    }

    let itemsList = '';
    if (items.length > 0) {
      itemsList = items.map((it, i) => {
        const titleStr = it.title || it.name || '未命名条目';
        const authorStr = it.author ? ` (作者: ${it.author})` : '';
        const scoreStr = it.score ? ` [评分: ${it.score}]` : '';
        const urlStr = it.url ? ` - [直达原文](${it.url})` : '';
        const takeawayStr = it.summary && it.summary !== titleStr ? `\n     - *核心要点*: ${it.summary.slice(0, 150)}` : '';
        const proxiedCover = it.cover_url ? wrapProxyImageUrl(it.cover_url) : '';
        const imgPart = proxiedCover
          ? `\n     <img src="${proxiedCover}" referrerpolicy="no-referrer" loading="lazy" style="max-width: 100%; border-radius: 8px; border: 1px solid rgba(255,255,255,0.08); background: rgba(255,255,255,0.02); min-height: 48px; display: block; margin-top: 4px;" />`
          : '';
        return `  ${i + 1}. **${titleStr}**${authorStr}${scoreStr}${urlStr}${takeawayStr}${imgPart}`;
      }).join('\n');
    }

    return `#### ${p.name} (${p.count}条)\n- **定位**：${p.channelType}\n- **状态**：${p.status === 'ok' ? '正常在线' : '待机/就绪'}\n- **核心焦点**：${p.summary}\n${itemsList ? `- **精选技术与业务锚点**：\n${itemsList}` : ''}${extraContent}`;
  }).join('\n\n');

  // Curated Technical SOPs (Strictly filtered for real engineering / indie dev / AI workflows)
  const techSopCandidates = allUniqueSpecialized.filter(it => {
    if (!it || !it.title) return false;
    if (isNoiseItem(it.title, it.sop_content || it.content, it.summary, it.platform)) return false;
    if (!it.sop_content || it.sop_content.trim().length < 25) return false;
    const techTitlePattern = /(?:开源|架构|开发|引擎|godot|unity|unreal|shader|comfyui|blender|agent|llm|出海|独立开发|自动化|逆向|模型|部署|docker|api|sdk|workflow|教程|实战|工作流|变现|获客)/i;
    if (!techTitlePattern.test(it.title)) return false;
    const combined = `${it.title} ${it.sop_content} ${it.summary || ''}`.toLowerCase();
    const techPattern = /(?:开源|架构|开发|引擎|godot|unity|unreal|shader|comfyui|blender|ai\s*agent|llm|出海|独立开发|自动化|逆向|模型|部署|docker|api|sdk|workflow)/i;
    return techPattern.test(combined);
  }).slice(0, 3);

  let curatedSopMarkdown = '';
  if (techSopCandidates.length > 0) {
    const sopLines = techSopCandidates.map((it, idx) => {
      const pName = platformNameMap[it.platform] || it.platform || '全网实操';
      const proxiedCover = wrapProxyImageUrl(it.cover_url);
      const imgHtml = proxiedCover
        ? `\n<img src="${proxiedCover}" alt="${(it.title || '').replace(/"/g, '')}" referrerpolicy="no-referrer" loading="lazy" style="max-width: 100%; border-radius: 8px; border: 1px solid rgba(255,255,255,0.08); background: rgba(255,255,255,0.02); min-height: 48px; display: block; margin-top: 6px;" />`
        : '';
      const sopText = it.sop_content && it.sop_content.trim()
        ? `\n- **实战 SOP 步骤**：\n${it.sop_content.trim()}`
        : '';
      return `##### ${idx + 1}. [${pName}] ${it.title}\n- **作者**：${it.author || '未知'} | **评分**：${it.score || 85}分 | [直达原文](${it.url})\n- **核心要点**：${it.summary || it.content?.slice(0, 180) || '无摘要'}${sopText}${imgHtml}`;
    }).join('\n\n');

    curatedSopMarkdown = [
      `---`,
      `### 精选工程实操与工作流 SOP (Curated Tech Workflows)`,
      `> 经过业务准入门禁严格筛选，仅收录与独立开发、AI 基础设施、引擎研发强相关的实操 SOP。`,
      ``,
      sopLines
    ].join('\n');
  }

  // Section 4: Cited Evidence Chain
  let citedEvidenceMarkdown = '';
  if (citedEvidence.length > 0) {
    citedEvidenceMarkdown = [
      `---`,
      `### 核心引用证据链 (Cited Evidence Chain)`,
      citedEvidence.slice(0, 36).map((e, idx) => `> **[${e.citeId || 'E' + (idx + 1)}]** 【${e.domain || '全域'}】${e.headline || e.title} (来源: ${e.sourceName || e.sourceType || '网络'}) - [直达原文](${e.url || '#'})`).join('\n\n')
    ].join('\n');
  }

  const fullMarkdownReport = [
    `# AI 脉冲全景对账矩阵 (Daily Full Briefing Ledger)`,
    `> **对账时间**：${today} ${timeStr}  `,
    `> **平台覆盖率**：**${coveragePercent}%** (${coveredPlatforms}/${totalPlatforms} 个平台有近期成功采集证据)  `,
    `> **当前快照库存**：**${totalItemsCount}** 条/项（非今日新增，含业务监控项目）`,
    ``,
    `### 十三路监控平台确定性全景对账矩阵`,
    ``,
    markdownTable,
    ``,
    `---`,
    `### 平台精选技术与业务锚点 (Top Tech Anchors)`,
    ``,
    platformAnchorBlocks,
    ``,
    curatedSopMarkdown,
    ``,
    `---`,
    `### AI 全局宏观研判与六大雷达专栏对账 (AI Global Verdict)`,
    ``,
    aiGlobalVerdict || '> 暂无全局研判数据',
    ``,
    citedEvidenceMarkdown
  ].filter(Boolean).join('\n');

  return {
    date: today,
    timestamp: now.toISOString(),
    summary: {
      totalPlatforms,
      coveredPlatforms,
      coveragePercent,
      totalItemsCount
    },
    platforms,
    tier1: tier1Items,
    tier2: tier2Items,
    tier1Count: tier1Items.length,
    tier2Count: tier2Items.length,
    aiGlobalVerdict,
    citedEvidence,
    markdownTable,
    fullMarkdownReport
  };
}

/**
 * Cross-table historical intelligence search engine
 * Searches across:
 * 1. `intelligence_docs` (in intelligence_memory.db)
 * 2. `intel_specialized_items` (in memos.db)
 * 3. `chat_intel_snapshots` (in memos.db)
 */
export function searchHistoricalIntelligence(userQuery, options = {}) {
  const {
    limit = 30,
    platform = null,
    tables = ['intelligence_docs', 'intel_specialized_items', 'chat_intel_snapshots']
  } = options;

  if (!userQuery || typeof userQuery !== 'string' || !userQuery.trim()) {
    return {
      query: '',
      totalCount: 0,
      tableCounts: { intelligence_docs: 0, intel_specialized_items: 0, chat_intel_snapshots: 0 },
      results: []
    };
  }

  const cleanQuery = userQuery.trim();
  const pattern = `%${cleanQuery}%`;
  const perTableLimit = Math.max(5, Math.ceil(Number(limit)));
  const results = [];
  const tableCounts = {
    intelligence_docs: 0,
    intel_specialized_items: 0,
    chat_intel_snapshots: 0
  };

  // 1. Search intelligence_docs
  if (tables.includes('intelligence_docs')) {
    try {
      const memDb = getMemoryDB();
      let rows = [];
      const ftsQuery = buildFtsQuery(cleanQuery);

      if (ftsQuery) {
        try {
          if (platform) {
            rows = memDb.prepare(`
              SELECT d.id, d.source, d.title, d.content, d.url, d.author, d.category, d.published_at
              FROM (
                SELECT doc_id FROM intel_fts
                WHERE intel_fts MATCH ?
                ORDER BY rank
                LIMIT ?
              ) f
              JOIN intelligence_docs d ON d.id = f.doc_id
              WHERE (d.source LIKE ? OR d.category LIKE ?)
              ORDER BY d.published_at DESC
              LIMIT ?
            `).all(ftsQuery, perTableLimit * 4, `%${platform}%`, `%${platform}%`, perTableLimit);
          } else {
            rows = memDb.prepare(`
              SELECT d.id, d.source, d.title, d.content, d.url, d.author, d.category, d.published_at
              FROM (
                SELECT doc_id FROM intel_fts
                WHERE intel_fts MATCH ?
                ORDER BY rank
                LIMIT ?
              ) f
              JOIN intelligence_docs d ON d.id = f.doc_id
              ORDER BY d.published_at DESC
              LIMIT ?
            `).all(ftsQuery, perTableLimit, perTableLimit);
          }
        } catch (ftsErr) {
          console.warn('[searchHistoricalIntelligence] FTS query warning, fallback to LIKE:', ftsErr.message);
        }
      }

      // Safe fallback if FTS returned 0 rows or query was not suitable for FTS
      if (!rows || rows.length === 0) {
        let querySql = `
          SELECT id, source, title, content, url, author, category, published_at
          FROM intelligence_docs
          WHERE (title LIKE ? OR content LIKE ? OR author LIKE ?)
        `;
        const params = [pattern, pattern, pattern];
        if (platform) {
          querySql += ' AND (source LIKE ? OR category LIKE ?)';
          params.push(`%${platform}%`, `%${platform}%`);
        }
        querySql += ' ORDER BY published_at DESC LIMIT ?';
        params.push(perTableLimit);

        rows = memDb.prepare(querySql).all(...params);
      }

      tableCounts.intelligence_docs = rows.length;
      for (const r of rows) {
        results.push({
          id: r.id,
          sourceTable: 'intelligence_docs',
          platform: r.source || 'memory',
          source: r.source || '长期记忆',
          title: r.title || '无标题文档',
          snippet: (r.content || '').slice(0, 220).replace(/\s+/g, ' '),
          url: r.url || '',
          author: r.author || '',
          date: r.published_at || '',
          score: 80
        });
      }
    } catch (err) {
      console.warn('[searchHistoricalIntelligence] intelligence_docs search notice:', err.message);
    }
  }

  // 2. Search intel_specialized_items
  if (tables.includes('intel_specialized_items')) {
    try {
      const memosDb = getMemosDB();
      let querySql = `
        SELECT id, stream_type, platform, source_name, author, title, summary, content, url, score, sop_content, created_at
        FROM intel_specialized_items
        WHERE (title LIKE ? OR summary LIKE ? OR content LIKE ? OR sop_content LIKE ? OR author LIKE ?)
      `;
      const params = [pattern, pattern, pattern, pattern, pattern];
      if (platform) {
        querySql += ' AND platform = ?';
        params.push(platform);
      }
      querySql += ' ORDER BY score DESC, created_at DESC LIMIT ?';
      params.push(perTableLimit);

      const rows = memosDb.prepare(querySql).all(...params);
      tableCounts.intel_specialized_items = rows.length;
      for (const r of rows) {
        results.push({
          id: r.id,
          sourceTable: 'intel_specialized_items',
          platform: r.platform || 'specialized',
          source: r.source_name || r.platform,
          title: r.title || '无标题社媒条目',
          snippet: (r.sop_content || r.summary || r.content || '').slice(0, 220).replace(/\s+/g, ' '),
          url: r.url || '',
          author: r.author || '',
          date: r.created_at || '',
          score: r.score || 85
        });
      }
    } catch (err) {
      console.warn('[searchHistoricalIntelligence] intel_specialized_items search notice:', err.message);
    }
  }

  // 3. Search chat_intel_snapshots
  if (tables.includes('chat_intel_snapshots') && (!platform || ['wechat', 'qq', 'chat'].includes(platform.toLowerCase()))) {
    try {
      const memosDb = getMemosDB();
      const snapshotCutoff = new Date(Date.now() - 14 * 24 * 3600 * 1000).toISOString();
      const rows = memosDb.prepare(`
        SELECT id, created_at, wechat_msg_count, qq_msg_count, intel_json, raw_messages_json
        FROM chat_intel_snapshots
        WHERE created_at >= ? AND (intel_json LIKE ? OR raw_messages_json LIKE ?)
        ORDER BY created_at DESC
        LIMIT ?
      `).all(snapshotCutoff, pattern, pattern, 6);

      tableCounts.chat_intel_snapshots = rows.length;
      for (const r of rows) {
        let intelObj = {};
        try { intelObj = JSON.parse(r.intel_json || '{}'); } catch (_) {}

        // Extract matched topics or action items
        const topics = Array.isArray(intelObj.topics) ? intelObj.topics : [];
        const matchedTopic = topics.find(t =>
          (t.title && t.title.toLowerCase().includes(cleanQuery.toLowerCase())) ||
          (t.summary && t.summary.toLowerCase().includes(cleanQuery.toLowerCase()))
        );

        const actions = Array.isArray(intelObj.wechat_pulse?.action_items) ? intelObj.wechat_pulse.action_items : [];
        const matchedAction = actions.find(a => String(a).toLowerCase().includes(cleanQuery.toLowerCase()));

        const title = matchedTopic?.title || (matchedAction ? `微信待办: ${matchedAction}` : `社群通信快照 (${r.created_at?.slice(0, 10)})`);
        const snippet = matchedTopic?.summary || matchedAction || (intelObj.wechat_pulse?.summary || '社群情报包含匹配关键词').slice(0, 220);

        results.push({
          id: r.id,
          sourceTable: 'chat_intel_snapshots',
          platform: matchedTopic?.channel || (matchedAction ? 'wechat' : 'chat_pulse'),
          source: '社群通信脉冲',
          title,
          snippet,
          url: '',
          author: '社群一线极客',
          date: r.created_at || '',
          score: 82
        });
      }
    } catch (err) {
      console.warn('[searchHistoricalIntelligence] chat_intel_snapshots search notice:', err.message);
    }
  }

  // Sort overall results: match relevance + score descending
  results.sort((a, b) => {
    const aTitleMatch = a.title?.toLowerCase().includes(cleanQuery.toLowerCase()) ? 1 : 0;
    const bTitleMatch = b.title?.toLowerCase().includes(cleanQuery.toLowerCase()) ? 1 : 0;
    if (aTitleMatch !== bTitleMatch) return bTitleMatch - aTitleMatch;
    return (b.score || 0) - (a.score || 0);
  });

  return {
    query: cleanQuery,
    totalCount: results.length,
    tableCounts,
    results: results.slice(0, Number(limit))
  };
}
