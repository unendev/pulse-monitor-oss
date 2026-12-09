
function cleanHttpUrl(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let u = raw.trim();
  const mdMatch = u.match(/\((https?:\/\/[^\s)]+)\)/);
  if (mdMatch) return mdMatch[1];
  const directMatch = u.match(/(https?:\/\/[^\s)\]'"]+)/);
  if (directMatch) return directMatch[1];
  return u;
}


/**
 * Dual-Track Intelligence Retrieval for Interactive Chat
 * 1. Prioritizes TODAY'S active radar pulses & verified evidences (what the user is looking at right now)
 * 2. Resolves platform intent (e.g. user asks "any reddit posts?") to avoid noisy cross-platform pollution
 * 3. Supplements with filtered long-term memory (FTS5 / BM25)
 */
function retrieveChatIntelligence(userQuery, state) {
  if (!userQuery || typeof userQuery !== 'string') return [];
  const qLower = userQuery.toLowerCase();
  const results = [];
  const seenUrls = new Set();

  const wantsReddit = qLower.includes('reddit');
  const wantsTwitter = qLower.includes('twitter') || qLower.includes('𝕏') || qLower.includes('推特');
  const wantsLinuxDo = qLower.includes('linuxdo') || qLower.includes('linux do');
  const wantsXiaoheihe = qLower.includes('小黑盒') || qLower.includes('黑盒');
  const wantsIndienova = qLower.includes('indienova') || qLower.includes('独立之光');

  // Extract non-conversational core terms (length >= 2)
  const coreTerms = (userQuery.match(/[a-zA-Z0-9_一-龥]{2,}/g) || [])
    .filter(w => !['为什么', '为啥', '怎么', '怎样', '查看', '帖子', '全是', '有这个', '这个', '那个', '等等', '请问', '关于'].includes(w));

  // 1. TODAY'S Active Verified Evidence List (Highest authority)
  const todayEvidences = state.aiDigest?.evidenceList || [];
  for (const ev of todayEvidences) {
    const text = `${ev.title || ''} ${ev.headline || ''} ${ev.takeaway || ''} ${ev.domain || ''}`.toLowerCase();
    const evSrc = (ev.sourceType || ev.sourceName || '').toLowerCase();
    
    // Enforce channel filter if user specified platform
    if (wantsReddit && !evSrc.includes('reddit')) continue;
    if (wantsTwitter && !evSrc.includes('twitter') && !evSrc.includes('𝕏')) continue;
    if (wantsLinuxDo && !evSrc.includes('linuxdo') && !evSrc.includes('linux do')) continue;
    if (wantsXiaoheihe && !evSrc.includes('小黑盒')) continue;
    if (wantsIndienova && !evSrc.includes('indienova')) continue;

    const matchesCore = coreTerms.some(term => text.includes(term.toLowerCase())) ||
      text.includes('寒冬') || text.includes('裁员') || text.includes('layoff') || text.includes('行业');

    if (matchesCore && ev.url && !seenUrls.has(ev.url)) {
      seenUrls.add(ev.url);
      results.push({
        source: ev.sourceName || (evSrc.includes('reddit') ? 'Reddit' : '今日实证'),
        title: ev.headline || ev.title,
        snippet: ev.takeaway || ev.title,
        url: cleanHttpUrl(ev.url),
        publishedAt: '今日大盘实证'
      });
      if (results.length >= 3) break;
    }
  }

  // 2. TODAY'S Raw GameDev / Reddit Streams (If Reddit explicitly queried)
  const gamedevArticles = state.gamedevArticles || state.gamedev?.articles || [];
  if (wantsReddit && results.length < 3) {
    for (const art of gamedevArticles) {
      if ((art.source || '').toLowerCase().includes('reddit')) {
        const artText = `${art.title} ${art.fullText || ''}`.toLowerCase();
        const matches = coreTerms.some(t => artText.includes(t.toLowerCase())) ||
          artText.includes('layoff') || artText.includes('winter') || artText.includes('寒冬') || artText.includes('裁员') || results.length === 0;
        if (matches && art.url && !seenUrls.has(art.url)) {
          seenUrls.add(art.url);
          results.push({
            source: art.source || 'Reddit',
            title: art.title,
            snippet: (art.fullText || art.title).slice(0, 240),
            url: cleanHttpUrl(art.url),
            publishedAt: '今日 Reddit 前沿'
          });
          if (results.length >= 3) break;
        }
      }
    }
  }

  // 3. Personal blog archive (independent from memos and external intelligence)
  if (!wantsReddit && !wantsTwitter && !wantsLinuxDo && !wantsXiaoheihe && !wantsIndienova && results.length < 4) {
    const blogHits = searchBlogPosts(userQuery, { limit: 2 });
    for (const hit of blogHits) {
      if (hit.url && !seenUrls.has(hit.url)) {
        seenUrls.add(hit.url);
        results.push(hit);
        if (results.length >= 4) break;
      }
    }
  }

  // 4. Filtered Long-Term Memory (FTS5) - Strict platform gatekeeping to eliminate unrelated noise
  const mems = queryMemory(userQuery, { limit: 8 });
  for (const m of mems) {
    const mSrc = (m.source || '').toLowerCase();
    if (wantsReddit && !mSrc.includes('reddit')) continue;
    if (wantsTwitter && !mSrc.includes('twitter') && !mSrc.includes('𝕏')) continue;
    if (wantsLinuxDo && !mSrc.includes('linuxdo') && !mSrc.includes('linux do')) continue;
    if (wantsXiaoheihe && !mSrc.includes('小黑盒')) continue;
    if (wantsIndienova && !mSrc.includes('indienova')) continue;

    if (m.url && !seenUrls.has(m.url)) {
      seenUrls.add(m.url);
      results.push(m);
      if (results.length >= 4) break;
    }
  }

  return results.slice(0, 4);
}

import express from 'express';
import { ProxyAgent, fetch as undiciFetch } from 'undici';
import { stateManager } from '../services/stateManager.js';
import { loadConfig } from '../services/scheduler.js';
import { healChatGPT2APIService, fetchChatGPT2APIMetrics } from '../providers/chatgpt2api.js';
import { synthesizeIntelligence } from '../services/synthesizer.js';
import { restartAIStudio, restartGeminiProxy } from '../daemons/aiStudioDaemon.js';
import { restartChromeBridge, getChromeBridgeStatus } from '../daemons/chromeBridgeDaemon.js';
import { queryMemory, getMemoryStats, syncAllDataToMemory } from '../services/memoryEngine.js';
import { getBlogIndexStats, getBlogPostById, searchBlogPosts, syncBlogIndex } from '../services/blogIndex.js';
import { getRecentStories } from '../services/intelStore.js';
import { saveYouTubeCache, fetchYouTubeMetrics } from '../providers/youtube.js';
import { fetchHostMetrics, reapOrphanDaemons, pruneAntigravityLogs, resetDwmCompositor, resetVoiceStack, trimIdleDevWorkingset, runSequentialMaintenancePipeline } from '../providers/hostSentinel.js';
import { saveSpecializedItem, getSpecializedItems, computeWeightedScore } from '../services/intelStore.js';
import { transcribeVideoItem } from '../services/idleTranscriber.js';
import { fetchSpecializedMetrics } from '../providers/specialized.js';
import { getGeminiMonitorReport, checkGeminiAndSynthesisHealth } from '../services/geminiTimerMonitor.js';
import { getDailyFullBriefing, searchHistoricalIntelligence } from '../services/briefingEngine.js';
import { saveSocialDailyStatus } from '../services/socialDailyStatus.js';
import { pruneExpiredData } from '../services/dataRetentionEngine.js';
import { resolveLlmTarget } from '../services/llmResolver.js';
import { runIncrementalEnrichment, getEnrichmentStatus } from '../services/itemEnricher.js';

const router = express.Router();

const FALLBACK_IMAGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180" fill="none">
  <rect width="320" height="180" fill="#18181b" rx="6"/>
  <path d="M110 120l30-35 30 25 25-30 35 40H90l20-25z" fill="#3f3f46"/>
  <circle cx="125" cy="70" r="12" fill="#3f3f46"/>
</svg>`;

router.get('/image-proxy', async (req, res) => {
  const imageUrl = req.query.url;
  if (!imageUrl) return res.status(400).send('Missing url parameter');

  const sendFallback = () => {
    res.setHeader('Content-Type', 'image/svg+xml');
    res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
    return res.status(200).send(FALLBACK_IMAGE_SVG);
  };

  try {
    const config = loadConfig();
    const proxy = config.proxy || 'http://127.0.0.1:7897';

    const upstreamHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
    };
    delete upstreamHeaders['referer'];
    delete upstreamHeaders['Referer'];
    delete upstreamHeaders['origin'];
    delete upstreamHeaders['Origin'];
    delete upstreamHeaders['sec-fetch-site'];

    let upstreamRes = null;
    if (proxy) {
      try {
        const agent = new ProxyAgent(proxy);
        upstreamRes = await undiciFetch(imageUrl, {
          dispatcher: agent,
          headers: upstreamHeaders,
          signal: AbortSignal.timeout(10000)
        });
      } catch (_) {
        upstreamRes = null;
      }
    }

    if (!upstreamRes) {
      upstreamRes = await undiciFetch(imageUrl, {
        headers: upstreamHeaders,
        signal: AbortSignal.timeout(10000)
      });
    }

    if (!upstreamRes || !upstreamRes.ok) {
      return sendFallback();
    }

    const contentType = upstreamRes.headers.get('content-type') || 'image/jpeg';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
    const buffer = Buffer.from(await upstreamRes.arrayBuffer());
    return res.send(buffer);
  } catch (err) {
    return sendFallback();
  }
});

router.post('/chatgpt2api/restart', async (req, res) => {
  try {
    const config = loadConfig();
    stateManager.addLog('chatgpt2api', '⚡ 手动触发 ChatGPT2API 自愈重启流水线...');
    const result = await healChatGPT2APIService(config.chatgpt2api || {});
    setTimeout(async () => {
      if (config.chatgpt2api?.enabled) {
        const metrics = await fetchChatGPT2APIMetrics(config.chatgpt2api);
        stateManager.set('chatgpt2api', metrics);
        stateManager.addLog('chatgpt2api', `✅ 自愈重启完成，状态: ${metrics.isOnline ? '正常在线' : '重启中'}`);
      }
    }, 4000);
    res.json({ success: true, result });
  } catch (err) {
    stateManager.addLog('chatgpt2api_err', `❌ 自愈重启失败: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/gemini-proxy/restart', async (req, res) => {
  try {
    const config = loadConfig();
    const svcName = config.geminiProxy?.name || 'Gemini 逆向反代服务';
    const baseUrl = config.geminiProxy?.url || 'http://127.0.0.1:8300';
    stateManager.addLog('gemini_proxy', `🔄 接收到指令：正在热重启 ${svcName} (8300)...`);
    await restartGeminiProxy();
    // Probe readiness
    let ready = false;
    for (let i = 0; i < 8; i++) {
      await new Promise(r => setTimeout(r, 800));
      try {
        const ping = await fetch(`${baseUrl.replace(/\/+$/, '')}/health`, { signal: AbortSignal.timeout(1000) });
        if (ping.ok || ping.status < 500) {
          ready = true;
          break;
        }
      } catch (_) {}
    }
    stateManager.updateHeartbeat('geminiProxy', {
      status: ready ? 'ok' : 'warning',
      lastSuccess: new Date().toLocaleTimeString()
    });
    stateManager.addLog('gemini_proxy', ready ? `✅ ${svcName} 热重启成功且已就绪` : `⚠️ ${svcName} 已拉起，正在预热`);
    res.json({ success: true, ready });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/chrome-bridge/restart', async (req, res) => {
  try {
    stateManager.addLog('chrome_bridge', '接收到指令：正在重启 Chrome DevTools 网关守护...');
    const status = await restartChromeBridge();
    stateManager.updateHeartbeat('chromeBridge', {
      status: status.isOnline ? 'ok' : 'offline',
      latencyMs: status.latencyMs,
      chromeRunning: status.chromeRunning,
      lastSuccess: new Date().toLocaleTimeString()
    });
    res.json({ success: true, status });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/chrome-bridge/status', async (req, res) => {
  try {
    const status = await getChromeBridgeStatus();
    res.json({ success: true, status });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/aistudio/restart', async (req, res) => {
  try {
    const config = loadConfig();
    const svcName = config.aistudio?.name || 'Google AI Studio 原生服务';
    const baseUrl = config.aistudio?.url || 'http://127.0.0.1:7860';
    stateManager.addLog('aistudio', `🔄 接收到指令：正在热重启 ${svcName} (7860)...`);
    await restartAIStudio();
    // Probe readiness
    let ready = false;
    for (let i = 0; i < 8; i++) {
      await new Promise(r => setTimeout(r, 800));
      try {
        const ping = await fetch(`${baseUrl.replace(/\/+$/, '')}/health`, { signal: AbortSignal.timeout(1000) });
        if (ping.ok || ping.status < 500) {
          ready = true;
          break;
        }
      } catch (_) {}
    }
    stateManager.updateHeartbeat('aistudio', {
      status: ready ? 'ok' : 'warning',
      lastSuccess: new Date().toLocaleTimeString()
    });
    stateManager.addLog('aistudio', ready ? `✅ ${svcName} 热重启成功且已就绪` : `⚠️ ${svcName} 已拉起，正在预热`);
    res.json({ success: true, ready });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

async function resolveLLMConfig(config) {
  const target = await resolveLlmTarget(config);
  const rawKey = target.apiKey || 'sk-geminixxxxx';
  return {
    url: target.url,
    model: target.model,
    apiKey: rawKey.startsWith('Bearer ') ? rawKey : `Bearer ${rawKey}`,
    fallback: null // Strictly forbidden to route to 7860
  };
}

router.post('/ai-digest/refresh', async (req, res) => {
  try {
    const config = loadConfig();
    const state = stateManager.getState();
    const llmConf = await resolveLLMConfig(config);
    const result = await synthesizeIntelligence(
      {
        gamedevArticles: [
          ...(state.gamedev?.articles || []),
          ...(state.gcores?.news || []).slice(0, 10),
          ...(state.gcores?.articles || []).slice(0, 4),
          ...((state.gcores?.weeklyRadios || []).slice(0, 1).map(w => ({
            title: w.title,
            url: w.url,
            source: '机核文章',
            publishedAt: w.publishedAt,
            snippet: w.desc || w.title,
            fullText: w.timelineSummary || w.desc || w.title
          })))
        ],
        linuxdoTopics: state.linuxdo?.topics || [],
        twitter: state.twitter,
        telegram: state.telegram,
        ruanyifeng: state.ruanyifeng,
        youtube: state.youtube,
        airport: state.airport,
        steam: state.steam
      },
      {
        llmUrl: llmConf.url,
        llmModel: llmConf.model,
        llmApiKey: llmConf.apiKey,
        force: true
      }
    );
    stateManager.set('aiDigest', result);
    stateManager.updateHeartbeat('aiDigest', {
      status: result.status === 'ok' ? 'ok' : 'warning',
      aiStatus: result.aiStatus,
      lastSuccess: new Date().toLocaleTimeString()
    });
    stateManager.addLog('ai_digest', `手动重新提炼 AI 情报完成 (${result.aiStatus})`);
    res.json({ success: true, aiDigest: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/intel/synthesize', async (req, res) => {
  try {
    const config = loadConfig();
    const state = stateManager.getState();
    const llmConf = await resolveLLMConfig(config);
    const result = await synthesizeIntelligence(
      {
        gamedevArticles: [
          ...(state.gamedev?.articles || []),
          ...(state.gcores?.news || []).slice(0, 10),
          ...(state.gcores?.articles || []).slice(0, 4),
          ...((state.gcores?.weeklyRadios || []).slice(0, 1).map(w => ({
            title: w.title,
            url: w.url,
            source: '机核文章',
            publishedAt: w.publishedAt,
            snippet: w.desc || w.title,
            fullText: w.timelineSummary || w.desc || w.title
          })))
        ],
        linuxdoTopics: state.linuxdo?.topics || [],
        twitter: state.twitter,
        telegram: state.telegram,
        ruanyifeng: state.ruanyifeng,
        youtube: state.youtube,
        airport: state.airport,
        steam: state.steam
      },
      {
        llmUrl: llmConf.url,
        llmModel: llmConf.model,
        llmApiKey: llmConf.apiKey,
        force: true
      }
    );
    stateManager.set('aiDigest', result);
    stateManager.updateHeartbeat('aiDigest', {
      status: result.status === 'ok' ? 'ok' : 'warning',
      aiStatus: result.aiStatus,
      lastSuccess: new Date().toLocaleTimeString()
    });
    stateManager.addLog('ai_digest', `触发全域宏观研判合成完成 (${result.aiStatus})`);
    res.json({ success: true, aiDigest: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/youtube/sync', async (req, res) => {
  try {
    const payload = req.body;
    if (payload && (payload.currentSubscribers !== undefined || payload.views28d !== undefined || payload.views28Days !== undefined)) {
      saveYouTubeCache({
        ...payload,
        updatedAt: new Date().toISOString()
      });
      const config = loadConfig();
      const metrics = await fetchYouTubeMetrics(config.youtube || {});
      stateManager.set('youtube', metrics);
      stateManager.updateHeartbeat('youtube', {
        status: metrics.status,
        subscribers: metrics.currentSubscribers,
        watchHours: metrics.watchHours28d,
        lastSuccess: new Date().toLocaleTimeString(),
        isStale: metrics.isStale
      });
      stateManager.addLog('youtube', `✅ YouTube 频道数据由客户端同步更新 (${metrics.currentSubscribers} 位订阅者, ${metrics.views28d} 次播放)`);
      return res.json({ success: true, data: metrics });
    }
    res.status(400).json({ success: false, error: '缺少有效的 YouTube 创作者指标数据' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/chat', async (req, res) => {
  try {
    const { messages = [], contextItem = null, stream = true } = req.body || {};
    const config = loadConfig();
    const state = stateManager.getState();

    // As requested: Use 7860 (Google AI Studio) for interactive Q&A streaming, fallback to 8300
    const aistudio = config.aistudio || {};
    const geminiProxy = config.geminiProxy || {};
    const resolved8300 = await resolveLlmTarget(config);

    let primaryUrl, primaryModel, primaryKey;
    if (aistudio.enabled !== false && (aistudio.url || true)) {
      primaryUrl = aistudio.url ? `${aistudio.url.replace(/\/+$/, '')}/v1/chat/completions` : 'http://127.0.0.1:7860/v1/chat/completions';
      primaryModel = aistudio.model || 'gemini-flash-latest';
      const rawKey = aistudio.apiKey || '123456';
      primaryKey = rawKey.startsWith('Bearer ') ? rawKey : `Bearer ${rawKey}`;
    } else {
      primaryUrl = resolved8300.url;
      primaryModel = resolved8300.model;
      const rawKey = resolved8300.apiKey || 'sk-geminixxxxx';
      primaryKey = rawKey.startsWith('Bearer ') ? rawKey : `Bearer ${rawKey}`;
    }

    let fallbackUrl = null, fallbackModel = null, fallbackKey = null;
    if (primaryUrl.includes('7860') && geminiProxy.url) {
      fallbackUrl = resolved8300.url;
      fallbackModel = resolved8300.model;
      const rawKey = resolved8300.apiKey || 'sk-geminixxxxx';
      fallbackKey = rawKey.startsWith('Bearer ') ? rawKey : `Bearer ${rawKey}`;
    }

    const latestUserMessage = [...messages].reverse().find(m => m.role === 'user')?.content || '';
    const memorySnippets = latestUserMessage ? retrieveChatIntelligence(latestUserMessage, state) : [];

    let systemContext = `你是一个内置于个人核心脉冲监控仪表盘(Pulse Monitor)的顶级 AI 智库研讨专家。
你的角色是为用户提供具有白宫情报简报(PDB)深度、极其专业、直击技术本质的研判与解答。

【当前监控大盘全局情报认知】：
- AI 脉冲宏观研判：${state.aiDigest?.globalVerdict || '暂无'}
- 今日提炼情报数：${state.aiDigest?.sections?.reduce((a, s) => a + (s.insights?.length || 0), 0) || 0} 项
- 当前关注核心板块：游戏研发底层机制(Godot/Unity/UE/IndieNova/Reddit)、小黑盒玩家生态、LINUX DO 极客技术前沿、Telegram科技圈。
`;

    if (contextItem) {
      systemContext += `\n【用户当前正聚焦深入探讨的单条情报上下文】：
- 标题/主题：${contextItem.headline || contextItem.title || '未知'}
- 核心提炼：${contextItem.takeaway || '无'}
- 来源渠道：${contextItem.source?.name || contextItem.source || '社区'} (${contextItem.source?.url || ''})
- 原始论述/正文：${contextItem.source?.fullText || contextItem.fullText || contextItem.takeaway || '（无更长正文）'}
`;
    }

    if (memorySnippets.length > 0) {
      systemContext += `\n【通过本地长期情报记忆库 (FTS5 / BM25 检索) 召回的历史相关情报】：\n` +
        memorySnippets.map((m, i) => {
          const reading = m.source === '个人博客'
            ? `\n   - 系列: ${m.series || '未分系列'}\n   - 标签/作品: ${(m.tags || []).join('、') || '无'}\n   - 本系列相关文章: ${(m.related || []).slice(0, 5).map(article => `${article.title} (${article.url})`).join('；') || '无'}\n   - 延展阅读与资料: ${(m.references || []).slice(0, 5).map(ref => `${ref.title} (${ref.url})`).join('；') || '见原文'}`
            : '';
          return `${i + 1}. [${m.source}] ${m.title}\n   - 发布/归档时间: ${m.publishedAt || '未知'}\n   - 核心内容: ${m.snippet}\n   - 链接: ${m.url || '无'}${reading}`;
        }).join('\n\n') +
        `\n（如果用户的提问涉及上述历史情报或博客文章，请结合相关细节、资料链接与原文继续阅读链接作答；检索摘要不能代替核对原文。）\n`;
    }

    systemContext += `\n【回答指导原则】：
1. 态度客观犀利、直击要害，拒绝无意义的客套废话和机械复读；
2. 如果涉及游戏研发、引擎、大模型或技术架构，请给出硬核的技术推导、架构取舍或具体避坑建议；
3. 支持 Markdown 格式化排版，适当使用加粗和列表提升可读性。
4. 语言精炼流畅，输出格式完全适配流式打印。`;

    const chatMessages = [
      { role: 'system', content: systemContext },
      ...messages.slice(-12)
    ];

    const retrievedMemories = memorySnippets.map(m => ({ source: m.source, title: m.title, url: cleanHttpUrl(m.url) }));

    // Streaming mode (SSE)
    if (stream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      // Emit metadata first
      res.write(`data: ${JSON.stringify({ type: 'metadata', retrievedMemories })}\n\n`);

      const clientAbortController = new AbortController();
      let activeReader = null;

      const onClientClose = () => {
        clientAbortController.abort();
        if (activeReader) {
          try { activeReader.cancel(); } catch (_) {}
        }
      };
      req.on('close', onClientClose);

      try {
        let upstreamRes = null;
        // Step 1: Attempt Primary (7860) with fast 8-second timeout
        try {
          upstreamRes = await fetch(primaryUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': primaryKey
            },
            body: JSON.stringify({
              model: primaryModel,
              temperature: 0.3,
              stream: true,
              messages: chatMessages
            }),
            signal: AbortSignal.any([AbortSignal.timeout(35000), clientAbortController.signal])
          });
        } catch (primaryErr) {
          if (clientAbortController.signal.aborted) {
            console.log('[Chat Stream] 客户端提前关闭连接，中止请求');
            return;
          }
          console.warn(`[Chat Stream] Primary ${primaryUrl} 无响应或超时 (${primaryErr.message})，立即切往本地备用池`);
        }

        // Step 2: Seamless fallback to 8300 if primary failed or returned error status
        if ((!upstreamRes || !upstreamRes.ok) && fallbackUrl && !clientAbortController.signal.aborted) {
          try {
            console.log(`[Chat Stream] 正在通过备用模型池 ${fallbackUrl} (${fallbackModel}) 恢复会话...`);
            upstreamRes = await fetch(fallbackUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': fallbackKey
              },
              body: JSON.stringify({
                model: fallbackModel,
                temperature: 0.3,
                stream: true,
                messages: chatMessages
              }),
              signal: AbortSignal.any([AbortSignal.timeout(35000), clientAbortController.signal])
            });
          } catch (fbErr) {
            if (clientAbortController.signal.aborted) {
              console.log('[Chat Stream] 客户端提前关闭连接，中止备用请求');
              return;
            }
            console.warn(`[Chat Stream] Fallback ${fallbackUrl} 亦发生异常: ${fbErr.message}`);
          }
        }

        if (clientAbortController.signal.aborted) return;

        // Step 3: Graceful Fail-Safe message instead of raw scary English errors
        if (!upstreamRes || !upstreamRes.ok) {
          const hint = `⚡ **[上游通道提示]** 当前本地外部网络或 AI Studio 通道正在平滑自愈重连。\n\n建议稍后重试，或直接在宿主研发窗口中展开全量底册推演。`;
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify({ type: 'delta', content: hint })}\n\n`);
            res.write(`data: [DONE]\n\n`);
            res.end();
          }
          return;
        }

        activeReader = upstreamRes.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        while (!clientAbortController.signal.aborted) {
          const { done, value } = await activeReader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop(); // keep unfinished remainder

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            if (trimmed === 'data: [DONE]') {
              if (!res.writableEnded) res.write(`data: [DONE]\n\n`);
              continue;
            }
            if (trimmed.startsWith('data: ')) {
              try {
                const data = JSON.parse(trimmed.slice(6));
                const delta = data.choices?.[0]?.delta?.content;
                if (delta && !res.writableEnded) {
                  res.write(`data: ${JSON.stringify({ type: 'delta', content: delta })}\n\n`);
                }
              } catch (_) {}
            }
          }
        }

        if (!res.writableEnded && !clientAbortController.signal.aborted) {
          res.write(`data: [DONE]\n\n`);
          res.end();
        }
      } catch (streamErr) {
        if (!clientAbortController.signal.aborted) {
          throw streamErr;
        }
      } finally {
        req.off('close', onClientClose);
        if (activeReader) {
          try { await activeReader.cancel(); } catch (_) {}
          activeReader = null;
        }
      }
      return;
    }

    // Non-streaming fallback
    const llmRes = await fetch(primaryUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': primaryKey
      },
      body: JSON.stringify({
        model: primaryModel,
        temperature: 0.3,
        messages: chatMessages
      }),
      signal: AbortSignal.timeout(30000)
    });

    if (!llmRes.ok) {
      throw new Error(`LLM 响应异常 (HTTP ${llmRes.status})`);
    }

    const data = await llmRes.json();
    const reply = data.choices?.[0]?.message?.content || '抱歉，未能获取有效回复';
    res.json({
      success: true,
      reply,
      retrievedMemoriesCount: memorySnippets.length,
      retrievedMemories
    });
  } catch (err) {
    console.error('[Chat API Error]:', err.message);
    const friendlyMsg = '⚠️ 上游大模型网络通道正在自愈恢复中，暂时未能接收到完整回复。建议稍后重试，或直接在宿主研发窗口中展开深度探讨。';
    if (!res.headersSent) {
      res.status(500).json({ success: false, error: friendlyMsg });
    } else {
      res.write(`data: ${JSON.stringify({ type: 'delta', content: friendlyMsg })}\n\n`);
      res.write(`data: [DONE]\n\n`);
      res.end();
    }
  }
});

router.get('/memory/stats', (req, res) => {
  try {
    const stats = getMemoryStats();
    res.json({ success: true, stats });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/memory/search', (req, res) => {
  try {
    const q = req.query.q || '';
    const limit = parseInt(req.query.limit, 10) || 6;
    const results = queryMemory(q, { limit });
    res.json({ success: true, query: q, count: results.length, results });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/blog/search', (req, res) => {
  try {
    const q = String(req.query.q || '');
    const limit = parseInt(req.query.limit, 10) || 5;
    const results = searchBlogPosts(q, { limit });
    res.json({ success: true, query: q, count: results.length, results });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/blog/article', (req, res) => {
  try {
    const id = String(req.query.id || '');
    if (!id) return res.status(400).json({ success: false, error: '缺少文章 ID' });
    const article = getBlogPostById(id);
    if (!article) return res.status(404).json({ success: false, error: '未找到博客文章' });
    res.json({ success: true, article });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/blog/stats', (req, res) => {
  try {
    res.json({ success: true, stats: getBlogIndexStats() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/blog/sync', (req, res) => {
  try {
    const result = syncBlogIndex({ force: true });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/memory/sync', (req, res) => {
  try {
    const total = syncAllDataToMemory();
    const blog = syncBlogIndex({ force: true });
    res.json({ success: true, totalIndexed: total, blog });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/intel/stories', (req, res) => {
  try {
    const days = parseInt(req.query.days, 10) || 7;
    const entity = (req.query.entity || '').trim();
    const limit = parseInt(req.query.limit, 10) || 40;
    const stories = getRecentStories({ days, entity, limit });
    res.json({ success: true, count: stories.length, stories });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/airport/auth-sync', async (req, res) => {
  try {
    const { id = 'ssid', apiAuth } = req.body || {};
    if (!apiAuth || typeof apiAuth !== 'string' || apiAuth.length < 20) {
      return res.status(400).json({ success: false, error: 'Invalid apiAuth token' });
    }
    const fs = await import('fs');
    const path = await import('path');
    const { fetchAirportMetrics } = await import('../providers/airport.js');
    const configPath = path.join(process.cwd(), 'config.json');
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    if (Array.isArray(cfg.airport?.items)) {
      const target = cfg.airport.items.find(it => it.id === id || (it.name && it.name.includes('SS-ID')));
      if (target && target.apiAuth !== apiAuth) {
        target.apiAuth = apiAuth;
        fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), 'utf-8');
        stateManager.addLog('airport', '🔑 已自动同步更新 SS-ID 最新鉴权凭证');
      }
    }
    const metrics = await fetchAirportMetrics(cfg.airport, cfg.proxy);
    if (metrics) {
      stateManager.set('airport', metrics);
    }
    res.json({ success: true, updated: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/system/host-metrics', async (req, res) => {
  try {
    const force = req.query.force === 'true';
    const metrics = await fetchHostMetrics(force);
    res.json({ success: true, metrics });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/system/reap-orphans', async (req, res) => {
  try {
    stateManager.addLog('host_sentinel', '🧹 手动触发：正在执行系统深度清理 (全局互斥顺序管线: 孤儿进程 + 闲置工作集压缩 + 任务日志)...');
    const pipelineRes = await runSequentialMaintenancePipeline({
      trimWorkingset: true,
      pruneLogs: true,
      daysToKeep: 3
    });

    if (pipelineRes.skipped) {
      return res.json({ success: false, message: pipelineRes.reason });
    }

    const metrics = pipelineRes.metrics;
    stateManager.set('hostSentinel', metrics);
    const summaryMsg = `孤儿: ${pipelineRes.reap?.output || '无'} | 日志: 清理 ${pipelineRes.prune?.count || 0} 个 (${pipelineRes.prune?.freedMB || 0}MB) | 工作集: ${pipelineRes.trim?.success ? '已安全压缩' : '跳过'}`;
    stateManager.addLog('host_sentinel', `✅ 系统清理完成: ${summaryMsg}`);
    res.json({ success: true, result: pipelineRes, metrics });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/system/prune-antigravity', async (req, res) => {
  try {
    stateManager.addLog('host_sentinel', '🧹 手动触发：正在执行 Antigravity 任务日志自净...');
    const result = await pruneAntigravityLogs(req.body?.daysToKeep || 3);
    const metrics = await fetchHostMetrics(true);
    stateManager.set('hostSentinel', metrics);
    stateManager.addLog('host_sentinel', `✅ Antigravity 自净完成: ${result.output}`);
    res.json({ success: result.success, result, metrics });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/system/prune-data', async (req, res) => {
  try {
    const clientIp = req.ip || req.connection?.remoteAddress || '';
    const isLocal = clientIp.includes('127.0.0.1') || clientIp.includes('::1') || clientIp.includes('::ffff:127.0.0.1') || clientIp === '';
    const config = loadConfig();
    const systemKey = config.systemApiKey || config.adminKey || null;

    if (systemKey && !isLocal) {
      const authHeader = req.headers.authorization || '';
      if (!authHeader.endsWith(systemKey)) {
        return res.status(403).json({ success: false, error: 'Unauthorized: local network or valid token required' });
      }
    }

    stateManager.addLog('data_retention', '手动触发: 正在执行数据生命周期滚动淘汰与存储控温...');
    const options = {
      storyItemsDays: req.body?.storyItemsDays ? parseInt(req.body.storyItemsDays, 10) : 14,
      storiesDays: req.body?.storiesDays ? parseInt(req.body.storiesDays, 10) : 14,
      curatedInboxDays: req.body?.curatedInboxDays ? parseInt(req.body.curatedInboxDays, 10) : 30,
      chatSnapshotsDays: req.body?.chatSnapshotsDays ? parseInt(req.body.chatSnapshotsDays, 10) : 7,
      intelDocsDays: req.body?.intelDocsDays ? parseInt(req.body.intelDocsDays, 10) : 90,
      runCheckpoint: req.body?.runCheckpoint !== false
    };

    const result = await pruneExpiredData(options);
    const state = stateManager.getState();
    state.lastDataPruneTime = Date.now();
    state.lastDataPruneResult = result;

    stateManager.addLog('data_retention', `数据自净完成: 清理 ${result.grandTotalDeleted} 条历史数据 (流水 ${result.memosDb.deletedStoryItems} / 快照 ${result.memosDb.deletedChatSnapshots} / 记忆 ${result.intelligenceMemoryDb.deletedDocs})，耗时 ${result.durationMs}ms`);
    res.json({ success: true, result });
  } catch (err) {
    stateManager.addLog('data_retention_err', `数据自净执行失败: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/system/reset-dwm', async (req, res) => {
  try {
    stateManager.addLog('host_sentinel', '⚡ 手动触发：正在重置 DWM 桌面合成器 (恢复 144Hz 丝滑拖拽)...');
    const result = await resetDwmCompositor();
    const metrics = await fetchHostMetrics(true);
    stateManager.set('hostSentinel', metrics);
    stateManager.addLog('host_sentinel', `✅ DWM 重置完成 (方式: ${result.method || '成功'})`);
    res.json({ success: result.success, result, metrics });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/system/reset-voice-stack', async (req, res) => {
  try {
    stateManager.addLog('host_sentinel', '🎙️ 手动触发：正在重置 Windows 语音输入栈 (TextInputHost)...');
    const result = await resetVoiceStack();
    const metrics = await fetchHostMetrics(true);
    stateManager.set('hostSentinel', metrics);
    const vm = metrics?.voiceStack?.textInputMemMB ? `${metrics.voiceStack.textInputMemMB}MB` : '已释放';
    stateManager.addLog('host_sentinel', `✅ 语音输入栈重置完成 (当前状态: ${vm})，音频通道占用已解除`);
    res.json({ success: result.success, result, metrics });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/intel/specialized', (req, res) => {
  try {
    const stream_type = req.query.stream_type || null;
    const platform = req.query.platform || null;
    const limit = parseInt(req.query.limit, 10) || 40;
    const page = getSpecializedItems({ stream_type, platform, limit, offset: req.query.offset, withPagination: true });
    res.json({ success: true, count: page.items.length, ...page });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/intel/specialized/refresh', async (req, res) => {
  try {
    const config = loadConfig();
    stateManager.addLog('intel', '🔄 手动触发专项与社媒三层情报流全量同步...');
    const result = await fetchSpecializedMetrics(config.specialized || {}, config.proxy, { force: true });
    stateManager.addLog('intel', `✅ 专项与社媒情报流同步完成 (专项 ${result.specializedCount} 条 · 推荐流 ${result.generalCount} 条)`);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/intel/ingest-social', async (req, res) => {
  try {
    const payload = req.body || {};
    if (!payload.url || !payload.title) {
      return res.status(400).json({ success: false, error: 'url and title are required' });
    }

    let score = payload.score;
    let axes = payload.axes;
    const textCombined = (payload.title || '') + ' ' + (payload.summary || '');
    const isActionable = /教程|实战|SOP|源码|出海|变现|独立开发|工作流|复盘|拆解|架构|开源|商业化|引流|获客/i.test(textCombined);

    if (!score || score <= 0) {
      const act = isActionable ? 8.5 : 6.5;
      axes = { sig: 7.5, nov: 7.2, cred: 8.0, reson: 7.5, act };
      const weighted = computeWeightedScore(isActionable ? 'tutorial_explainer' : 'product_launch', axes);
      score = weighted.score;
      axes = weighted.axes;
    }

    let resolvedStreamType = payload.stream_type;
    if (!resolvedStreamType) {
      if (payload.is_transcribed === 1 || payload.sop_markdown) {
        resolvedStreamType = 'curated';
      } else if (payload.source_name?.includes('出海') || payload.platform === 'chuhaiqu' || (isActionable && score >= 74)) {
        resolvedStreamType = 'specialized';
      } else {
        resolvedStreamType = 'general';
      }
    }

    const id = saveSpecializedItem({
      ...payload,
      score,
      axes,
      stream_type: resolvedStreamType
    });

    if (!id) {
      return res.status(400).json({ success: false, error: 'Blocked mock or invalid item' });
    }

    const pKey = String(payload.platform || '').toLowerCase();
    if (['bilibili', 'xiaohongshu', 'douyin'].includes(pKey)) {
      try {
        saveSocialDailyStatus({
          [pKey]: {
            status: 'ok',
            mode: 'extension_ingest',
            lastAttempt: new Date().toISOString(),
            lastSuccess: new Date().toISOString()
          }
        });
      } catch (_) {}
    }

    stateManager.addLog('intel', `📥 收到外部内容同步: [${payload.platform || 'web'}] ${payload.title.slice(0, 25)}... (分层: ${resolvedStreamType}, 评分: ${score})`);
    res.json({ success: true, id, score, stream_type: resolvedStreamType });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/intel/social-status', (req, res) => {
  try {
    const payload = req.body?.platforms;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return res.status(400).json({ success: false, error: 'platforms must be an object' });
    }
    const data = saveSocialDailyStatus(payload);
    res.json({ success: true, updatedAt: data.updatedAt });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/intel/transcribe-sop', async (req, res) => {
  try {
    const { id, url, title, author, platform } = req.body || {};
    if (!url) return res.status(400).json({ success: false, error: 'Missing url' });

    stateManager.addLog('miner', `⚡ 触发深度采掘视频 SOP: ${title || url}`);
    const result = await transcribeVideoItem({
      id: id || `item_${Date.now()}`,
      url,
      title: title || '未知视频',
      author: author || '未知作者',
      platform: platform || 'bilibili'
    });

    if (result.success) {
      res.json({ success: true, result });
    } else {
      res.status(500).json({ success: false, error: result.error });
    }
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/gemini-monitor', (req, res) => {
  try {
    const report = getGeminiMonitorReport();
    res.json({ success: true, data: report });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/gemini-monitor/check', async (req, res) => {
  try {
    const report = await checkGeminiAndSynthesisHealth(true);
    res.json({ success: true, data: report });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/intel/briefing', (req, res) => {
  try {
    const full = req.query.full === '1' || req.query.full === 'true';
    const briefing = getDailyFullBriefing({ full });
    if (req.query.format === 'markdown' || req.query.format === 'md') {
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      return res.send(briefing.fullMarkdownReport);
    }
    res.json({ success: true, ...briefing });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/intel/search', (req, res) => {
  try {
    const query = req.query.q || req.query.query || '';
    const limit = parseInt(req.query.limit, 10) || 30;
    const platform = req.query.platform || null;
    const result = searchHistoricalIntelligence(query, { limit, platform });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/intel/search', (req, res) => {
  try {
    const { query, q, limit, platform, tables } = req.body || {};
    const searchQuery = query || q || '';
    const result = searchHistoricalIntelligence(searchQuery, {
      limit: parseInt(limit, 10) || 30,
      platform: platform || null,
      tables: Array.isArray(tables) ? tables : undefined
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/intel/enrich/status', (req, res) => {
  try {
    res.json({ success: true, ...getEnrichmentStatus() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/intel/enrich', (req, res) => {
  try {
    const limitPerPlatform = parseInt(req.body?.limitPerPlatform, 10) || 30;
    const status = getEnrichmentStatus();
    if (!status.running) {
      runIncrementalEnrichment({ limitPerPlatform }).catch(err => {
        console.warn('[API /intel/enrich] Background enrichment warning:', err.message);
      });
    }
    res.status(202).json({
      success: true,
      started: !status.running,
      alreadyRunning: status.running,
      limitPerPlatform
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
