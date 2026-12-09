import { assessSourceHealth } from './intelHealth.js';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { insertInboxItem } from './curatedInboxEngine.js';
import { saveChatSnapshot, getLatestChatSnapshot } from './chatPulseStore.js';
import { resolveLlmTarget } from './llmResolver.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, '..', 'data');
const CACHE_FILE = path.join(DATA_DIR, 'chat_intel.json');
const CONFIG_FILE = path.join(__dirname, '..', 'config.json');

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
      return JSON.parse(raw);
    }
  } catch (e) {
    console.error('[ChatPulse] Failed to read config.json:', e.message);
  }
  return {};
}

// In-memory cache
let cachedIntel = null;
let lastCacheMtime = 0;

/**
 * Validate if a given timestamp falls within maxAgeHours (default 72h)
 * CP-M2: Rigid time window gatekeeper. Rejects ancient messages > 72h or invalid timestamps.
 */
export function isMessageWithinTimeWindow(msgTime, maxAgeHours = 72) {
  if (!msgTime) return false;
  let timeMs = 0;
  if (typeof msgTime === 'number') {
    timeMs = msgTime > 10000000000 ? msgTime : msgTime * 1000;
  } else if (typeof msgTime === 'string') {
    timeMs = new Date(msgTime).getTime();
  } else if (msgTime instanceof Date) {
    timeMs = msgTime.getTime();
  }
  if (!timeMs || isNaN(timeMs)) return false;

  const now = Date.now();
  const ageMs = now - timeMs;
  // Discard ancient messages older than maxAgeHours
  if (ageMs > maxAgeHours * 3600 * 1000) return false;
  // Discard future messages with unreasonable clock skew (> 2 hours)
  if (ageMs < -2 * 3600 * 1000) return false;
  return true;
}

/**
 * Clean WeChat XML or multimedia messages into compact readable text
 */
function cleanWeChatMessage(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let str = raw.trim();

  // Skip system templates, friend warnings, join/leave, red packets
  if (
    str.includes('<sysmsg') ||
    str.includes('都不是朋友关系') ||
    str.includes('加入了群聊') ||
    str.includes('移出了群聊') ||
    str.includes('拍了拍') ||
    str.includes('收到红包')
  ) {
    return '';
  }

  // Handle appmsg / file / link XML
  if (str.includes('<appmsg') || str.includes('<msg>')) {
    const titleMatch = str.match(/<title>(.*?)<\/title>/);
    const desMatch = str.match(/<des>(.*?)<\/des>/);
    const urlMatch = str.match(/<url>(.*?)<\/url>/);
    const title = titleMatch ? titleMatch[1].trim() : '';
    const des = desMatch ? desMatch[1].trim() : '';
    const rawUrl = urlMatch ? urlMatch[1].replace(/&amp;/g, '&').trim() : '';

    if (title && des && rawUrl) return `[分享/文章] 《${title}》: ${des} 链接: ${rawUrl}`;
    if (title && des) return `[分享/文件] ${title} (${des})`;
    if (title && rawUrl) return `[分享/链接] 《${title}》 链接: ${rawUrl}`;
    if (title) return `[分享/文件] ${title}`;
    return '[微信卡片/小程序/文件]';
  }

  // VoIP call
  if (str.includes('<voipmsg')) {
    return '[微信音视频通话]';
  }

  // Emoji / stickers
  if (str.includes('<emoji')) {
    return '[动画表情]';
  }

  // Remove common sender prefix like "wxid_xxx:\n"
  str = str.replace(/^[a-zA-Z0-9_-]+:\n/, '');

  return str;
}

/**
 * Clean QQ message elements / CQ codes
 */
function cleanQQMessage(msgObj) {
  if (!msgObj) return '';
  if (typeof msgObj === 'string') {
    return msgObj
      .replace(/\[CQ:image,[^\]]+\]/g, '[图片]')
      .replace(/\[CQ:face,[^\]]+\]/g, '[表情]')
      .replace(/\[CQ:at,qq=([^\]]+)\]/g, '@$1')
      .trim();
  }

  if (Array.isArray(msgObj)) {
    return msgObj.map(seg => {
      if (seg.type === 'text') return seg.data?.text || '';
      if (seg.type === 'image') return '[图片]';
      if (seg.type === 'face') return '[表情]';
      if (seg.type === 'at') return `@${seg.data?.qq || '某人'}`;
      if (seg.type === 'share' || seg.type === 'json') return `[分享链接: ${seg.data?.title || '卡片'}]`;
      return '';
    }).join('').trim();
  }

  return String(msgObj);
}

/**
 * QQ Pull Adapter
 * Pulls group message history from NapCat OneBot 11 HTTP Server
 */
export async function fetchQQMessages(options = {}) {
  const config = loadConfig();
  const qqConf = config.chatPulse?.qq || {};
  const defaultPort = qqConf.port || 36099;
  const count = options.count || qqConf.count || 60;
  const timeoutMs = options.timeoutMs || qqConf.timeoutMs || 15000;
  const maxAgeHours = options.maxAgeHours || config.chatPulse?.maxAgeHours || qqConf.maxAgeHours || 72;
  const whitelist = Array.isArray(qqConf.whitelist) ? qqConf.whitelist : [];

  try {
    // 1. Discover whitelisted groups from local bridge
    const wlQuery = whitelist.length > 0 ? `?whitelist=${encodeURIComponent(whitelist.join(','))}` : '';
    const groupsRes = await fetch(`http://127.0.0.1:${defaultPort}/get_whitelisted_groups${wlQuery}`, {
      headers: { 'Accept': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs)
    });

    let targetGroups = [];
    if (groupsRes.ok) {
      const gData = await groupsRes.json();
      targetGroups = gData.data?.groups || [];
    }

    if (targetGroups.length === 0) {
      targetGroups = [{ group_id: options.groupId || qqConf.groupId || '828709611', group_name: 'Meowa监工群' }];
    }

    const allMessages = [];

    // 2. Concurrently pull messages in small batches of 4 to guarantee zero socket drops
    const batchSize = 4;
    for (let i = 0; i < targetGroups.length; i += batchSize) {
      const batch = targetGroups.slice(i, i + batchSize);
      await Promise.all(batch.map(async (grp) => {
        try {
          const url = `http://127.0.0.1:${defaultPort}/get_group_msg_history?group_id=${encodeURIComponent(grp.group_id)}&count=${count}`;
          const res = await fetch(url, {
            headers: { 'Accept': 'application/json' },
            signal: AbortSignal.timeout(timeoutMs)
          });
          if (!res.ok) return;

          const data = await res.json();
          if (data && (data.status === 'ok' || data.retcode === 0)) {
            const rawList = data.data?.messages || [];
            for (const m of rawList) {
              // 刚性时间窗口门禁 (默认 72h)：坚决丢弃远古消息
              if (!isMessageWithinTimeWindow(m.time, maxAgeHours)) {
                continue;
              }

              const senderName = m.sender?.card || m.sender?.nickname || String(m.user_id || '成员');
              const cleanText = cleanQQMessage(m.raw_message || m.message);
              if (!cleanText || cleanText === '[表情]' || cleanText === '[图片]' || cleanText === '[图片/多媒体]') continue;
              const msgTimeMs = m.time ? (m.time > 10000000000 ? m.time : m.time * 1000) : Date.now();
              allMessages.push({
                source: 'qq',
                channel: grp.group_name || `QQ群(${grp.group_id})`,
                groupId: grp.group_id,
                sender: senderName,
                time: new Date(msgTimeMs).toISOString(),
                content: cleanText
              });
            }
          }
        } catch (_) {}
      }));
    }

    // Sort all messages chronologically
    allMessages.sort((a, b) => new Date(a.time) - new Date(b.time));

    return {
      status: 'online',
      port: defaultPort,
      count: allMessages.length,
      groupsScanned: targetGroups.length,
      monitoredChannels: targetGroups.map(g => g.group_name),
      messages: allMessages,
      error: null
    };
  } catch (err) {
    return {
      status: 'offline',
      port: defaultPort,
      count: 0,
      messages: [],
      error: `QQ NT 数据库桥接端口 ${defaultPort} 未响应`
    };
  }
}

/**
 * WeChat Pull Adapter
 * Pulls recent sessions and messages from WeFlow local gateway
 */
export async function fetchWechatMessages(options = {}) {
  const config = loadConfig();
  const wxConf = config.chatPulse?.wechat || {};
  const baseUrl = options.url || wxConf.url || 'http://127.0.0.1:5031';
  const token = options.token || wxConf.token || 'f30972d2c47dc5230f7ded01db8544f4';
  const sessionLimit = options.sessionLimit || wxConf.sessionLimit || 30;
  const msgLimit = options.msgLimitPerSession || wxConf.msgLimitPerSession || 20;
  const timeoutMs = options.timeoutMs || wxConf.timeoutMs || 15000;
  const maxAgeHours = options.maxAgeHours || config.chatPulse?.maxAgeHours || wxConf.maxAgeHours || 72;
  const whitelist = Array.isArray(wxConf.whitelist) ? wxConf.whitelist : [];
  const blacklist = Array.isArray(wxConf.blacklist) ? wxConf.blacklist : ['拼好饭', '红包', '闪购', '特惠'];

  const authHeaders = {
    'Authorization': `Bearer ${token}`,
    'Accept': 'application/json'
  };

  try {
    // 1. Fetch recent sessions directly (doubles as health check, avoids hanging /health endpoint)
    const sessionsRes = await fetch(`${baseUrl}/api/v1/sessions?limit=${sessionLimit}`, {
      headers: authHeaders,
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!sessionsRes.ok) {
      return { status: 'offline', count: 0, messages: [], error: `WeFlow 返回 HTTP ${sessionsRes.status}` };
    }

    const sessionsData = await sessionsRes.json();
    const rawSessions = sessionsData.sessions || [];

    // Strictly focus on REAL social communication: group chats (@chatroom) and personal chats
    // 100% filter out system helper accounts (filehelper), official media accounts (gh_*) and openim bot accounts (@openim)
    const validSessions = rawSessions.filter(s => {
      if (!s.username) return false;
      // Exclude system accounts
      if (s.username === 'filehelper' || s.username === 'fmessage' || s.username === 'medianote' || s.username === 'floatbottle') return false;
      // Completely exclude official media accounts and service accounts
      if (s.username.startsWith('gh_')) return false;
      if (s.username.endsWith('@openim')) return false;

      const name = (s.displayName || s.username || '').trim();
      const lowerName = name.toLowerCase();

      // 1. Blacklist check (filter noise groups)
      if (blacklist.some(kw => lowerName.includes(kw.toLowerCase()))) {
        return false;
      }

      // 2. Whitelist check (if whitelist configured, MUST match whitelist keyword or username)
      if (whitelist.length > 0) {
        return whitelist.some(kw => {
          const lkw = kw.toLowerCase();
          return lowerName.includes(lkw) || s.username.toLowerCase() === lkw;
        });
      }

      return true;
    }).slice(0, 15);

    const allMessages = [];

    // 3. Concurrently pull messages for top sessions
    await Promise.all(validSessions.map(async (sess) => {
      try {
        const talker = sess.username;
        let list = [];

        // 1. Prioritize /api/v1/messages?talker=... which returns DESCENDING (latest/today) messages!
        // CP-M2: Never fallback to /sessions/:talker/messages as it returns ASCENDING (oldest history) messages from 2025.
        // If /api/v1/messages?talker= returns empty, list remains empty.
        try {
          const resLatest = await fetch(`${baseUrl}/api/v1/messages?talker=${encodeURIComponent(talker)}&limit=${msgLimit}`, {
            headers: authHeaders,
            signal: AbortSignal.timeout(timeoutMs)
          });
          if (resLatest.ok) {
            const dataLatest = await resLatest.json();
            if (Array.isArray(dataLatest.messages) && dataLatest.messages.length > 0) {
              list = dataLatest.messages;
            }
          }
        } catch (_) {}

        // Sort chronologically (oldest to newest within the window) so conversations flow naturally for LLM context
        list.sort((a, b) => ((a.timestamp || a.createTime || 0) - (b.timestamp || b.createTime || 0)));

        for (const item of list) {
          const rawTime = item.timestamp ? item.timestamp * 1000 : (item.createTime ? item.createTime * 1000 : 0);

          // 刚性时间窗口门禁 (默认 72h)：坚决丢弃远古消息
          if (!isMessageWithinTimeWindow(rawTime, maxAgeHours)) {
            continue;
          }

          const rawContent = item.content || item.rawContent || '';
          const cleaned = cleanWeChatMessage(rawContent);
          if (!cleaned) continue;

          const senderName = item.accountName || (item.isSend === 1 || item.sender === '我' ? '我' : (item.senderUsername || sess.displayName || '成员'));
          const msgTime = new Date(rawTime || Date.now()).toISOString();

          allMessages.push({
            source: 'wechat',
            channel: sess.displayName || sess.username,
            sessionType: sess.sessionType || (sess.username.endsWith('@chatroom') ? 'group' : 'private'),
            sender: senderName,
            time: msgTime,
            content: cleaned
          });
        }
      } catch (_) {
        // Individual session failure won't break overall flow
      }
    }));

    // Ensure deterministic chronological sorting across all concurrent sessions to prevent fingerprint hash jitter
    allMessages.sort((a, b) => new Date(a.time) - new Date(b.time));

    return {
      status: 'online',
      count: allMessages.length,
      sessionsScanned: validSessions.length,
      monitoredChannels: validSessions.map(s => s.displayName || s.username),
      messages: allMessages,
      error: null
    };
  } catch (err) {
    return {
      status: 'offline',
      count: 0,
      messages: [],
      error: `WeFlow 离线: ${err.message}`
    };
  }
}

/**
 * Probe live status of both channels (fast ping)
 */
export async function probeChannels() {
  const config = loadConfig();
  const wxConf = config.chatPulse?.wechat || {};
  const qqConf = config.chatPulse?.qq || {};
  const wxWhitelist = Array.isArray(wxConf.whitelist) ? wxConf.whitelist : [];
  const qqWhitelist = Array.isArray(qqConf.whitelist) ? qqConf.whitelist : [];

  const defaultPort = qqConf.port || 36099;
  const [qq, wechat] = await Promise.all([
    (async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${defaultPort}/health`, { signal: AbortSignal.timeout(1500) });
        if (res.ok) {
          const data = await res.json();
          return {
            status: 'online',
            port: defaultPort,
            dbReady: data.db_ready,
            isSyncing: data.is_syncing,
            lastSync: data.last_sync_iso,
            groupId: qqConf.groupId || '828709611'
          };
        }
        return { status: 'offline', port: defaultPort };
      } catch (_) {
        return { status: 'offline', port: defaultPort };
      }
    })(),
    (async () => {
      const baseUrl = wxConf.url || 'http://127.0.0.1:5031';
      const token = wxConf.token || 'f30972d2c47dc5230f7ded01db8544f4';
      try {
        const res = await fetch(`${baseUrl}/api/v1/health`, {
          headers: { 'Authorization': `Bearer ${token}` },
          signal: AbortSignal.timeout(1500)
        });
        return { status: res.ok ? 'online' : 'offline', port: 5031 };
      } catch (_) {
        return { status: 'offline', port: 5031 };
      }
    })()
  ]);

  return {
    wechat: {
      status: wechat.status,
      port: 5031,
      whitelist: wxWhitelist,
      whitelistCount: wxWhitelist.length,
      message: wechat.status === 'online' ? 'WeFlow 网关在线' : 'WeFlow 离线'
    },
    qq: {
      status: qq.status,
      port: qq.port || 36099,
      groupId: qq.groupId || '828709611',
      whitelist: qqWhitelist,
      whitelistCount: qqWhitelist.length,
      dbReady: qq.dbReady ?? false,
      isSyncing: qq.isSyncing ?? false,
      lastSync: qq.lastSync ?? null,
      connectionStatus: qq.status,
      syncStatus: assessSourceHealth({ status: qq.status, count: qq.dbReady ? 1 : 0, lastSuccessAt: qq.lastSync, maxAgeHours: qqConf.maxSyncAgeHours || 24 }).status,
      message: qq.status === 'online' ? `QQ NT 数据库桥接 (${qq.port}) 在线` : `QQ NT 数据库桥接 (${qq.port || 36099}) 离线`
    }
  };
}

function extractJsonFromText(str) {
  if (!str || typeof str !== 'string') return null;
  try {
    return JSON.parse(str.trim());
  } catch (_) {}

  const mdMatch = str.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (mdMatch) {
    try {
      return JSON.parse(mdMatch[1].trim());
    } catch (_) {}
  }

  const firstBrace = str.indexOf('{');
  const lastBrace = str.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      return JSON.parse(str.slice(firstBrace, lastBrace + 1).trim());
    } catch (_) {}
  }

  return null;
}

/**
 * Normalize raw intelligence from any source or legacy schema into the unified contract:
 * {
 *   summary: string,
 *   items: [
 *     { id, source, channel, type, title, facts, quote, links_or_tools, action_meta, raw_context, time }
 *   ],
 *   channels: { wechat, qq },
 *   meta: { wechatCount, qqCount, lastSynthesizedAt }
 * }
 */
export function normalizeChatIntel(raw = {}, options = {}) {
  if (!raw || typeof raw !== 'object') raw = {};

  // 1. Resolve channels
  const channels = raw.channels || options.channels || {
    wechat: { status: 'offline', port: 5031 },
    qq: { status: 'offline', port: 36099 }
  };

  // 2. Resolve summary
  let summary = '';
  if (typeof raw.summary === 'string' && raw.summary.trim()) {
    summary = raw.summary.trim();
  } else if (typeof raw.intel?.summary === 'string' && raw.intel.summary.trim()) {
    summary = raw.intel.summary.trim();
  } else {
    summary = '社群通信态势正常，双通道暂无新增研判事项。';
  }

  // 3. Resolve metadata
  const lastSynthesizedAt = raw.meta?.lastSynthesizedAt ||
    raw.last_synthesized_at ||
    options.lastSynthesizedAt ||
    new Date().toISOString();

  const wechatCount = raw.meta?.wechatCount ??
    raw.intel?.stats?.wechat_msg_count ??
    raw.raw_messages?.wechat?.length ??
    options.wechatCount ??
    0;

  const qqCount = raw.meta?.qqCount ??
    raw.intel?.stats?.qq_msg_count ??
    raw.raw_messages?.qq?.length ??
    options.qqCount ??
    0;

  const meta = {
    wechatCount,
    qqCount,
    lastSynthesizedAt
  };

  // 4. Resolve candidate topics/items
  const rawList = Array.isArray(raw.topics) ? raw.topics
    : (Array.isArray(raw.intel?.topics) ? raw.intel.topics
    : (Array.isArray(raw.items) ? raw.items
    : (Array.isArray(raw.intel?.items) ? raw.intel.items : null)));

  let topics = [];

  const catLabels = {
    dev: '🛠️ 研发与引擎',
    ai: '🤖 AI 与创作',
    ops: '💼 运维与业务',
    action: '🎯 待办跟进',
    tool: '🔗 开源与工具'
  };

  if (Array.isArray(rawList) && rawList.length > 0) {
    topics = rawList
      .filter(it => it && typeof it === 'object')
      .map((it, idx) => {
        const id = it.id || `cp_topic_${Date.now()}_${idx}`;
        const source = (it.source === 'wechat' || it.source === 'qq')
          ? it.source
          : (String(it.channel || '').toLowerCase().includes('wechat') || String(it.channel || '').includes('微信') ? 'wechat' : 'qq');
        const channel = it.channel || (source === 'wechat' ? '微信精选' : 'QQ极客群');

        // Resolve Category & Type
        const validCats = ['dev', 'ai', 'ops', 'action', 'tool'];
        let category = validCats.includes(it.category) ? it.category : null;
        if (!category) {
          if (it.type === 'action') category = 'action';
          else if (it.type === 'tool') category = 'tool';
          else if (it.type === 'troubleshooting') category = 'dev';
          else {
            const text = `${it.title || ''} ${it.channel || ''} ${Array.isArray(it.facts) ? it.facts.join(' ') : ''}`.toLowerCase();
            if (/ai|llm|gpt|claude|gemini|comfyui|sd|提示词|大模型|模型|智谱|绘图/.test(text)) {
              category = 'ai';
            } else if (/watchalert|监控|告警|运维|部署|docker|k8s|服务器|网关|端口/.test(text)) {
              category = 'ops';
            } else {
              category = 'dev';
            }
          }
        }
        const category_label = it.category_label || catLabels[category] || '🛠️ 研发与引擎';

        const validTypes = ['action', 'tool', 'troubleshooting', 'discussion', 'notice'];
        const type = validTypes.includes(it.type)
          ? it.type
          : (category === 'action' ? 'action' : (category === 'tool' ? 'tool' : 'discussion'));

        const title = String(it.title ?? '').trim() || (category === 'action' ? '待办跟进事项' : '社群议题研判');
        const facts = Array.isArray(it.facts)
          ? it.facts.filter(Boolean).map(f => String(f).trim()).filter(Boolean)
          : (it.fact != null && String(it.fact).trim() ? [String(it.fact).trim()] : []);
        const summary = String(it.summary ?? '').trim() || (facts[0] || title);
        const quote = it.quote ? String(it.quote).trim() : '';
        const links_or_tools = Array.isArray(it.links_or_tools)
          ? it.links_or_tools.filter(Boolean)
          : (Array.isArray(it.tools) ? it.tools.filter(Boolean) : []);

        const msg_count = typeof it.msg_count === 'number' && it.msg_count > 0
          ? it.msg_count
          : (Array.isArray(it.raw_context) && it.raw_context.length > 0 ? it.raw_context.length : (it.quote ? 2 : 1));

        let action_meta = null;
        if (it.action_meta && typeof it.action_meta === 'object') {
          const p = String(it.action_meta.priority || 'p1').toLowerCase();
          const normP = ['high', 'medium', 'low', 'p0', 'p1', 'p2'].includes(p) ? p : 'medium';
          action_meta = {
            assignee: it.action_meta.assignee || '',
            deadline: it.action_meta.deadline || '',
            priority: normP
          };
        } else if (category === 'action' || type === 'action') {
          const p = String(it.priority || 'p1').toLowerCase();
          const normP = ['high', 'medium', 'low', 'p0', 'p1', 'p2'].includes(p) ? p : 'medium';
          action_meta = {
            assignee: it.sender || '',
            deadline: it.deadline || '近期',
            priority: normP
          };
        }

        const raw_context = Array.isArray(it.raw_context)
          ? it.raw_context.filter(Boolean).map(String).filter(Boolean)
          : (it.raw_text ? [String(it.raw_text)] : (quote ? [quote] : []));
        const time = it.time ? String(it.time) : '';

        return {
          id,
          source,
          channel,
          category,
          category_label,
          type,
          title,
          summary,
          facts,
          quote,
          links_or_tools,
          msg_count,
          action_meta,
          raw_context,
          time
        };
      });
  } else {
    // Legacy schema fallback
    const intelObj = raw.intel || raw;
    const legacyTopics = [];

    // 1) wechat_pulse.action_items
    const actionList = intelObj.wechat_pulse?.action_items || [];
    actionList.forEach((it, idx) => {
      const p = String(it.priority || 'p1').toLowerCase();
      const normP = ['high', 'medium', 'low', 'p0', 'p1', 'p2'].includes(p) ? p : 'medium';
      legacyTopics.push({
        id: it.id || `cp_legacy_act_${idx}`,
        source: 'wechat',
        channel: it.session || '微信高权通信',
        category: 'action',
        category_label: '🎯 待办跟进',
        type: 'action',
        title: it.title || '微信待办承诺',
        summary: it.title || '微信待办事项跟进',
        facts: [it.raw_text || it.title].filter(Boolean),
        quote: it.raw_text || '',
        links_or_tools: [],
        msg_count: 2,
        action_meta: {
          assignee: it.sender || '',
          deadline: it.deadline || '近期',
          priority: normP
        },
        raw_context: it.raw_text ? [it.raw_text] : [],
        time: it.time || ''
      });
    });

    // 2) wechat_pulse.key_notices
    const noticeList = intelObj.wechat_pulse?.key_notices || [];
    noticeList.forEach((it, idx) => {
      legacyTopics.push({
        id: it.id || `cp_legacy_notice_${idx}`,
        source: 'wechat',
        channel: it.source || '微信通知',
        category: 'ops',
        category_label: '💼 运维与业务',
        type: 'notice',
        title: it.title || '重要通告',
        summary: it.title || '群内重要通知',
        facts: [it.detail || it.title].filter(Boolean),
        quote: '',
        links_or_tools: [],
        msg_count: 1,
        action_meta: null,
        raw_context: it.detail ? [it.detail] : [],
        time: it.time || ''
      });
    });

    // 3) wechat_pulse.highlights
    const highlightList = intelObj.wechat_pulse?.highlights || [];
    highlightList.forEach((it, idx) => {
      const topicStr = it.topic || '';
      const text = `${topicStr} ${it.summary || ''}`.toLowerCase();
      const cat = /ai|llm|gpt|模型/.test(text) ? 'ai' : (/监控|运维|告警|服务/.test(text) ? 'ops' : 'dev');
      legacyTopics.push({
        id: it.id || `cp_legacy_high_${idx}`,
        source: 'wechat',
        channel: it.session || '微信要闻',
        category: cat,
        category_label: catLabels[cat],
        type: 'discussion',
        title: it.topic ? `【${it.session || '微信'}】${it.topic}` : '技术讨论要闻',
        summary: it.summary || it.topic || '社群技术要闻',
        facts: [it.summary].filter(Boolean),
        quote: '',
        links_or_tools: [],
        msg_count: 3,
        action_meta: null,
        raw_context: [],
        time: ''
      });
    });

    // 4) qq_clusters
    const clusterList = intelObj.qq_clusters || [];
    clusterList.forEach((it, idx) => {
      const facts = [it.summary, it.consensus ? `社区共识: ${it.consensus}` : null].filter(Boolean);
      const text = `${it.topic || ''} ${it.group || ''} ${facts.join(' ')}`.toLowerCase();
      const cat = /ai|llm|gpt|模型/.test(text) ? 'ai' : (/监控|运维|告警|服务/.test(text) ? 'ops' : 'dev');
      legacyTopics.push({
        id: it.id || `cp_legacy_cluster_${idx}`,
        source: 'qq',
        channel: it.group || it.group_name || 'QQ极客开发群',
        category: cat,
        category_label: catLabels[cat],
        type: 'discussion',
        title: it.topic || 'QQ技术议题研判',
        summary: it.summary || it.topic || '极客群组讨论',
        facts,
        quote: it.key_quote || '',
        links_or_tools: Array.isArray(it.tools_or_links) ? it.tools_or_links : [],
        msg_count: 5,
        action_meta: null,
        raw_context: it.key_quote ? [it.key_quote] : [],
        time: ''
      });
    });

    // 5) qq_qa
    const qaList = intelObj.qq_qa || [];
    qaList.forEach((it, idx) => {
      legacyTopics.push({
        id: it.id || `cp_legacy_qa_${idx}`,
        source: 'qq',
        channel: it.group || 'QQ极客群',
        category: 'dev',
        category_label: '🛠️ 研发与引擎',
        type: 'troubleshooting',
        title: it.question ? `排查: ${it.question}` : '极客答疑与排查',
        summary: it.question || '问题排查与技术解决方案',
        facts: [it.solution ? `解决方案: ${it.solution}` : null].filter(Boolean),
        quote: '',
        links_or_tools: Array.isArray(it.tags) ? it.tags : [],
        msg_count: 3,
        action_meta: null,
        raw_context: it.solution ? [it.solution] : [],
        time: ''
      });
    });

    // 6) qq_tools_radar
    const toolList = intelObj.qq_tools_radar || [];
    toolList.forEach((it, idx) => {
      legacyTopics.push({
        id: it.id || `cp_legacy_tool_${idx}`,
        source: 'qq',
        channel: it.group || 'QQ极客群',
        category: 'tool',
        category_label: '🔗 开源与工具',
        type: 'tool',
        title: it.name ? `工具: ${it.name}` : '开源工具推荐',
        summary: it.description || it.name || '开源技术工具沉淀',
        facts: [it.description, it.category ? `分类: ${it.category}` : null].filter(Boolean),
        quote: '',
        links_or_tools: it.name ? [it.name] : [],
        msg_count: 2,
        action_meta: null,
        raw_context: it.description ? [it.description] : [],
        time: ''
      });
    });

    topics = legacyTopics;
  }

  // Final structured object complying with SPEC-2026-CP-TOPICS
  const normalized = {
    summary,
    topics,
    items: topics, // Downward compatibility contract
    channels,
    meta,
    last_synthesized_at: lastSynthesizedAt,
    intel: {
      summary,
      topics,
      items: topics,
      stats: {
        wechat_msg_count: meta.wechatCount,
        qq_msg_count: meta.qqCount,
        action_items_count: topics.filter(it => it.category === 'action' || it.type === 'action').length
      }
    }
  };

  return normalized;
}

/**
 * Differential AI Synthesis using dynamic 8300 model adapter
 */
export async function synthesizeChatIntel(force = false) {
  const startTime = Date.now();
  const config = loadConfig();
  const llmConf = config.chatPulse?.llm || {};
  const resolvedTarget = await resolveLlmTarget(config, {
    preferredModel: llmConf.model,
    url: llmConf.url
  });
  const llmUrl = resolvedTarget.url;
  const llmModel = resolvedTarget.model;

  // 1. Fetch both channels concurrently
  const [qqResult, wechatResult] = await Promise.all([
    fetchQQMessages(),
    fetchWechatMessages()
  ]);

  const channelStatuses = {
    wechat: {
      status: wechatResult.status,
      port: 5031,
      count: wechatResult.count,
      lastFetchAt: wechatResult.status === 'online' ? new Date().toISOString() : undefined,
      monitoredChannels: wechatResult.monitoredChannels || [],
      message: wechatResult.status === 'online' ? 'WeFlow 网关已连通' : (wechatResult.error || '离线')
    },
    qq: {
      status: qqResult.status,
      port: qqResult.port,
      groupId: qqResult.groupId,
      count: qqResult.count,
      message: qqResult.status === 'online' ? `NapCat OneBot 活跃 (${qqResult.port})` : (qqResult.error || '离线')
    }
  };

  const totalMsgs = (wechatResult.messages?.length || 0) + (qqResult.messages?.length || 0);

  // If no messages at all and channels are offline
  if (totalMsgs === 0) {
    const emptyResult = {
      summary: '双通道通信离线或无新增活跃消息。微信（WeFlow 5031）与 QQ（NapCat 36099）待命中。',
      topics: [],
      items: [],
      wechat_pulse: {
        action_items: [],
        key_notices: []
      },
      qq_clusters: [],
      stats: {
        wechat_msg_count: 0,
        qq_msg_count: 0,
        action_items_count: 0
      }
    };

    const finalOutput = {
      last_synthesized_at: new Date().toISOString(),
      latency_ms: Date.now() - startTime,
      channels: channelStatuses,
      intel: emptyResult,
      raw_messages: {
        wechat: [],
        qq: []
      }
    };

    try {
      saveChatSnapshot(finalOutput);
    } catch (dbErr) {
      console.warn('[ChatPulse] SQLite save empty snapshot warning:', dbErr.message);
    }

    cachedIntel = finalOutput;
    try {
      fs.writeFileSync(CACHE_FILE, JSON.stringify(finalOutput, null, 2), 'utf8');
    } catch (_) {}

    return finalOutput;
  }

  // 2. Prepare message feeds for LLM
  const wechatFeed = (wechatResult.messages || []).map(m =>
    `[微信·${m.channel}] ${m.sender} (${m.time ? m.time.slice(11, 16) : ''}): ${m.content}`
  ).join('\n');

  // Select the most recent 35 high-signal messages per QQ group to optimize throughput and LLM focus
  const qqByChannel = {};
  for (const m of (qqResult.messages || [])) {
    qqByChannel[m.channel] = qqByChannel[m.channel] || [];
    qqByChannel[m.channel].push(m);
  }
  const qqSelected = [];
  for (const list of Object.values(qqByChannel)) {
    qqSelected.push(...list.slice(-35));
  }

  const qqFeed = qqSelected.map(m =>
    `[QQ群·${m.channel}] ${m.sender} (${m.time ? m.time.slice(11, 16) : ''}): ${m.content}`
  ).join('\n');

  const prompt = `你是一个资深技术情报分析专家与极客开发社区议题态势研判助手 (Chat Pulse)。
现在为你提供精选技术交流社区与核心开发群组（涵盖WatchAlert监控运维、NoteGen开发、UE/PuerTS、Unity、Godot独游制作、AI辅助创作、微信高权技术群等多个极客社群）的最新交流记录。
请从技术探讨、工具沉淀、项目进展、踩坑答疑与待跟进事项中提取客观事实，拉网式采掘出高信噪比话题热榜，忽略无意义的日常闲聊。

【地毯式话题采掘原则 (Carpet Topic Extraction)】：
1. 【拉网式覆盖，8~16个话题刚性输出】：地毯式扫描输入中的所有活跃群组。凡有实质技术交流或成果沉淀的群组，拉网式提取 1~3 个独立明确的 Topic 议题，单次必须提炼 8~16 个独立议题（例如微信 NoteGen 提炼 1~2 个、WatchAlert 提炼 1~2 个、星月写作提炼 2 个、QQ 各极客群提炼 4~8 个），确保 topics 列表充盈饱满；
2. 【坚决杜绝空洞套话】：严禁“群友进行了探讨”、“大家交流了心得”等废话，必须提取具体的“技术问题/报错原因/解决方案/开源工具/明确交付结论”；
3. 【微信与QQ融通，按领域正交归类】：所有议题打上领域分类 category（dev: 🛠️ 研发与引擎, ai: 🤖 AI 与创作, ops: 💼 运维与业务, action: 🎯 待办跟进, tool: 🔗 开源与工具）；
4. 【客观事实与证据锚定】：必须提取代表性群友原声（quote）、工具与开源链接（links_or_tools）及客观事实清单（facts）；
5. 【纯净输出】：输出纯 JSON 字符串，严禁包含任何前导或后置 markdown 解释。

【输入数据】
=== 微信精选技术社群交流记录 (共 ${wechatResult.messages?.length || 0} 条) ===
${wechatFeed || '(暂无新消息)'}

=== QQ技术极客群交流记录 (精选 ${qqSelected.length} 条) ===
${qqFeed || '(QQ技术群暂无新消息或未连通)'}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
【输出要求】
必须且只能输出严格符合以下 JSON 格式的纯 JSON 字符串：
{
  "summary": "1~2句全局态势客观速览（陈述发生的核心技术事实与议题热度）",
  "topics": [
    {
      "id": "topic_1",
      "source": "wechat" 或 "qq",
      "channel": "会话或群聊名称",
      "category": "dev" | "ai" | "ops" | "action" | "tool",
      "category_label": "🛠️ 研发与引擎" | "🤖 AI 与创作" | "💼 运维与业务" | "🎯 待办跟进" | "🔗 开源与工具",
      "title": "高信噪比议题强标题（直截了当陈述技术议题、故障或成果）",
      "summary": "1~2句极精炼干货事实摘要（用于卡片默认快速扫视）",
      "facts": [
        "客观事实要点1：具体的报错现象/排查原理/实施细节",
        "客观事实要点2：验证有效的解决方案或关键结论"
      ],
      "quote": "代表性原文或群友原声（真实依据，杜绝杜撰，若无则留空）",
      "links_or_tools": ["提到的工具名/开源库/链接"],
      "msg_count": 12,
      "action_meta": {
        "assignee": "责任人/提出方",
        "deadline": "截止时间",
        "priority": "p0" | "p1" | "p2"
      },
      "raw_context": ["原文消息片段1", "原文消息片段2"],
      "time": "时间或时段"
    }
  ]
}
分类说明：
- dev (🛠️ 研发与引擎): 编程语言、引擎源码、报错排查、踩坑解法、算法与架构；
- ai (🤖 AI 与创作): LLM/模型调优、AI生图、视频生成、Prompt、智能体工作流；
- ops (💼 运维与业务): 监控系统、告警系统(WatchAlert等)、Docker/K8s、服务器与部署业务；
- action (🎯 待办跟进): 明确承诺交付、排期跟踪、任务指派（必须提取 action_meta）；
- tool (🔗 开源与工具): 推荐或沉淀的新开源项目、实用CLI/插件、开发神器。
- 若非待办事项，action_meta 可为 null。
`;

  let intel = null;

  // 1. Primary Channel: 8300 (Gemini 3.8 Flash, 45s timeout)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180000);

    const llmRes = await fetch(llmUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: llmModel,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'You are a precise technical intelligence extractor. You must output ONLY a valid JSON object matching the requested schema. Do NOT prepend or append any greetings, apologies, or explanations outside the JSON.' },
          { role: 'user', content: prompt }
        ],
        temperature: 0.1
      }),
      signal: controller.signal
    });
    clearTimeout(timer);

    if (llmRes.ok) {
      const llmData = await llmRes.json();
      const content = llmData.choices?.[0]?.message?.content || '';
      intel = extractJsonFromText(content);
      if (intel) {
        console.log('[ChatPulse] 8300 Primary LLM successfully parsed JSON');
      } else {
        console.warn('[ChatPulse] 8300 returned non-JSON text:', content.slice(0, 100));
      }
    } else {
      console.warn('[ChatPulse] 8300 primary LLM returned status:', llmRes.status);
    }
  } catch (err) {
    console.warn('[ChatPulse] 8300 primary LLM error:', err.message);
  }

  // 2. Fallback Channel: 3000 (ChatGPT2API gpt-5-6, 30s timeout)
  if (!intel || (!intel.summary && !Array.isArray(intel.topics) && !Array.isArray(intel.items))) {
    try {
      console.log('[ChatPulse] Trying fallback 3000 (ChatGPT2API gpt-5-6)...');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);

      const fbRes = await fetch('http://127.0.0.1:3000/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'gpt-5-6',
          messages: [
            { role: 'system', content: 'You are a precise technical intelligence extractor. You must output ONLY a valid JSON object matching the requested schema. Do NOT prepend or append any greetings, apologies, or explanations outside the JSON.' },
            { role: 'user', content: prompt }
          ],
          temperature: 0.1
        }),
        signal: controller.signal
      });
      clearTimeout(timer);

      if (fbRes.ok) {
        const fbData = await fbRes.json();
        const content = fbData.choices?.[0]?.message?.content || '';
        intel = extractJsonFromText(content);
        if (intel) {
          console.log('[ChatPulse] Fallback 3000 succeeded!');
        }
      }
    } catch (fbErr) {
      console.error('[ChatPulse] Fallback 3000 error:', fbErr.message);
    }
  }

  // Fallback if LLM parsing failed
  if (!intel || !intel.summary) {
    intel = {
      summary: `已抓取微信 ${wechatResult.messages?.length || 0} 条消息，QQ技术群 ${qqResult.messages?.length || 0} 条消息。LLM 暂未返回研判，可点击立即研判重试。`,
      items: []
    };
  }

  // Normalize via SSOT Contract
  const normalized = normalizeChatIntel(intel, {
    channels: channelStatuses,
    lastSynthesizedAt: new Date().toISOString(),
    wechatCount: wechatResult.messages?.length || 0,
    qqCount: qqResult.messages?.length || 0
  });

  const finalOutput = {
    ...normalized,
    latency_ms: Date.now() - startTime,
    raw_messages: {
      wechat: wechatResult.messages || [],
      qq: (qqResult.messages || []).slice(-300)
    }
  };

  // Seamlessly pipe high-value insights into Curated Intelligence Inbox (Append-Only)
  try {
    for (const item of (normalized.items || [])) {
      if (!item.title) continue;
      let score = 88;
      if (item.type === 'action') {
        score = (item.action_meta?.priority === 'high' || item.action_meta?.priority === 'p0') ? 95 : 88;
      } else if (item.type === 'tool') {
        score = 90;
      } else if (item.type === 'troubleshooting') {
        score = 89;
      }

      const factLines = Array.isArray(item.facts) ? item.facts.join('\n') : '';
      const summaryText = factLines + (item.quote ? `\n\n💬 原声依据: ${item.quote}` : '');
      const typeLabel = item.type === 'action' ? '社群待办' :
        (item.type === 'tool' ? '工具发现' :
        (item.type === 'troubleshooting' ? '踩坑解法' :
        (item.type === 'notice' ? '重要通知' : '技术研判')));

      insertInboxItem({
        source: item.source || 'chat',
        source_display: `${item.source === 'wechat' ? '微信' : 'QQ'} · ${item.channel || '社群情报'}`,
        source_type: 'chat',
        title: `【${typeLabel}】${item.title}`,
        ai_summary: summaryText || item.title,
        content_raw: factLines || item.title,
        url: (item.links_or_tools || []).find(l => typeof l === 'string' && l.startsWith('http')) || '',
        score,
        metadata: {
          channel: item.channel,
          type: item.type,
          action_meta: item.action_meta,
          links_or_tools: item.links_or_tools
        }
      });
    }
  } catch (inboxErr) {
    console.warn('[ChatPulse] Curated inbox pipe warning:', inboxErr.message);
  }

  // Persist into SQLite first (SSOT)
  try {
    saveChatSnapshot(finalOutput);
  } catch (dbErr) {
    console.error('[ChatPulse] Failed to save snapshot into SQLite:', dbErr.message);
  }

  cachedIntel = finalOutput;
  try {
    fs.writeFileSync(CACHE_FILE, JSON.stringify(finalOutput, null, 2), 'utf8');
    lastCacheMtime = fs.statSync(CACHE_FILE).mtimeMs;
  } catch (e) {
    console.error('[ChatPulse] Failed to write cache file:', e.message);
  }

  return finalOutput;
}

/**
 * Get latest cached chat intel or trigger synthesis if cold start
 * CP-M4: Prioritizes SQLite database over loose chat_intel.json file.
 */
export async function getLatestChatIntel() {
  // 1. Prioritize SQLite SSOT
  try {
    const dbSnapshot = getLatestChatSnapshot();
    if (dbSnapshot && dbSnapshot.intel && (dbSnapshot.intel.summary || Array.isArray(dbSnapshot.intel.items))) {
      return normalizeChatIntel(dbSnapshot);
    }
  } catch (err) {
    console.warn('[ChatPulse] Failed to read snapshot from SQLite, falling back to disk cache:', err.message);
  }

  // 2. Fallback to cache file if SQLite is empty
  if (fs.existsSync(CACHE_FILE)) {
    try {
      const stat = fs.statSync(CACHE_FILE);
      if (!cachedIntel || stat.mtimeMs > lastCacheMtime) {
        const raw = fs.readFileSync(CACHE_FILE, 'utf8');
        cachedIntel = JSON.parse(raw);
        lastCacheMtime = stat.mtimeMs;
        // Backfill into SQLite
        try {
          saveChatSnapshot(cachedIntel);
        } catch (_) {}
      }
      return normalizeChatIntel(cachedIntel);
    } catch (e) {
      console.warn('[ChatPulse] Cache file corrupt, will re-synthesize:', e.message);
    }
  }

  if (cachedIntel) {
    return normalizeChatIntel(cachedIntel);
  }

  // 3. Cold start synthesis
  const newSynthesized = await synthesizeChatIntel();
  return normalizeChatIntel(newSynthesized);
}

/**
 * Get the message with the latest timestamp in an array (order-invariant)
 */
function getChronologicallyLatestMessage(msgs) {
  if (!Array.isArray(msgs) || msgs.length === 0) return null;
  return msgs.reduce((latest, m) => {
    if (!latest) return m;
    const tM = new Date(m.time).getTime() || 0;
    const tL = new Date(latest.time).getTime() || 0;
    return tM >= tL ? m : latest;
  }, null);
}

/**
 * Compute a deterministic hash fingerprint representing current chat state.
 * Guaranteed to be order-invariant and jitter-free.
 */
export function computeChatFingerprint(wechatMsgs = [], qqMsgs = []) {
  const wechatCount = Array.isArray(wechatMsgs) ? wechatMsgs.length : 0;
  const qqCount = Array.isArray(qqMsgs) ? qqMsgs.length : 0;
  const lastWechat = getChronologicallyLatestMessage(wechatMsgs);
  const lastQq = getChronologicallyLatestMessage(qqMsgs);

  const rawKey = [
    `wx:${wechatCount}`,
    `qq:${qqCount}`,
    `lwx:${lastWechat?.time || ''}:${(lastWechat?.content || '').slice(0, 40)}`,
    `lqq:${lastQq?.time || ''}:${(lastQq?.content || '').slice(0, 40)}`
  ].join('|');

  const hash = crypto.createHash('md5').update(rawKey).digest('hex');

  return {
    hash,
    rawKey,
    wechatCount,
    qqCount,
    summary: `wx:${wechatCount}, qq:${qqCount}, hash:${hash.slice(0, 8)}`
  };
}

/**
 * Incremental change sniffing and orchestration (CP-M3)
 * Sniffs raw messages without LLM. If fingerprints match existing snapshot, returns 0-Token reuse.
 */
export async function syncChatPulseIncremental(options = {}) {
  const currentRaw = await getRawChatMessages();
  const currentWechat = currentRaw.wechat || [];
  const currentQq = currentRaw.qq || [];
  const currentFp = computeChatFingerprint(currentWechat, currentQq);

  const latestSnapshot = getLatestChatSnapshot();

  // If no snapshot exists or existing snapshot has empty summary, trigger full synthesis
  if (!latestSnapshot || !latestSnapshot.intel || (!latestSnapshot.intel.summary && !Array.isArray(latestSnapshot.intel.items))) {
    const newSnapshot = await synthesizeChatIntel(true);
    const normalizedInit = normalizeChatIntel(newSnapshot);
    return {
      status: 'ok',
      isNewSynthesis: true,
      lastSynthesizedAt: newSnapshot.last_synthesized_at,
      wechatCount: currentWechat.length,
      qqCount: currentQq.length,
      channels: newSnapshot.channels,
      data: normalizedInit,
      ...normalizedInit
    };
  }

  // Compare fingerprints with previous snapshot
  const prevWechat = latestSnapshot.raw_messages?.wechat || [];
  const prevQq = latestSnapshot.raw_messages?.qq || [];
  const prevFp = computeChatFingerprint(prevWechat, prevQq);

  if (currentFp.hash === prevFp.hash && !options.force) {
    // 0-Token zero-overhead reuse!
    const normalizedReuse = normalizeChatIntel(latestSnapshot, { channels: currentRaw.channels });
    return {
      status: 'ok',
      isNewSynthesis: false,
      lastSynthesizedAt: latestSnapshot.last_synthesized_at,
      wechatCount: currentWechat.length,
      qqCount: currentQq.length,
      channels: currentRaw.channels,
      data: normalizedReuse,
      ...normalizedReuse
    };
  }

  // Substantial new technical dialogue detected, trigger differential synthesis
  const newSnapshot = await synthesizeChatIntel(true);
  const normalizedNew = normalizeChatIntel(newSnapshot);
  return {
    status: 'ok',
    isNewSynthesis: true,
    lastSynthesizedAt: newSnapshot.last_synthesized_at,
    wechatCount: currentWechat.length,
    qqCount: currentQq.length,
    channels: newSnapshot.channels,
    data: normalizedNew,
    ...normalizedNew
  };
}

/**
 * Fast pull of raw messages for both WeChat & QQ without triggering LLM
 */
export async function getRawChatMessages() {
  const [qqResult, wechatResult] = await Promise.all([
    fetchQQMessages(),
    fetchWechatMessages()
  ]);
  return {
    wechat: wechatResult.messages || [],
    qq: qqResult.messages || [],
    channels: {
      wechat: {
        status: wechatResult.status,
        count: wechatResult.count,
        monitoredChannels: wechatResult.monitoredChannels || []
      },
      qq: {
        status: qqResult.status,
        count: qqResult.count,
        monitoredChannels: qqResult.monitoredChannels || []
      }
    }
  };
}

/**
 * Explicit on-demand QQ NT database decryption sync
 */
export async function triggerQQSync(force = false) {
  const config = loadConfig();
  const qqConf = config.chatPulse?.qq || {};
  const defaultPort = qqConf.port || 36099;
  try {
    const res = await fetch(`http://127.0.0.1:${defaultPort}/sync?force=${force ? '1' : '0'}`, {
      method: 'POST',
      headers: { 'Accept': 'application/json' },
      signal: AbortSignal.timeout(10000)
    });
    return await res.json();
  } catch (err) {
    return { success: false, status: 'error', error: err.message };
  }
}
