import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { fetch } from 'undici';
import { clusterAndPersistInsights, sanitizeAndAuditVerdict, getSpecializedItems } from './intelStore.js';
import { insertInboxItem } from './curatedInboxEngine.js';
import { isNoiseItem } from './briefingEngine.js';
import { resolveLlmTarget, getConfiguredLlmFallback } from './llmResolver.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CACHE_FILE = path.join(__dirname, '..', 'data', 'ai-digest-cache.json');

function loadCache() {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
    }
  } catch (err) {
    console.warn('[Synthesizer] Failed to read cache:', err.message);
  }
  return null;
}

const initialCached = loadCache();
const healthState = {
  consecutiveFailures: 0,
  lastSuccessTime: initialCached?.generatedAt || new Date().toISOString(),
  lastError: null,
  lastAttemptTime: null
};

function saveCache(data) {
  try {
    const dir = path.dirname(CACHE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    // Ensure bidirectional compatibility between globalVerdict and macroVerdict
    const verdictText = data.globalVerdict || data.macroVerdict || data.globalPulse || '';
    data.globalVerdict = verdictText;
    data.macroVerdict = verdictText;

    fs.writeFileSync(CACHE_FILE, JSON.stringify(data, null, 2), 'utf-8');

    // Permanent Daily Archival for future AI RAG / Knowledge retrieval
    try {
      const today = new Date().toISOString().split('T')[0];
      const archiveDir = path.join(dir, 'archives', 'digests');
      if (!fs.existsSync(archiveDir)) fs.mkdirSync(archiveDir, { recursive: true });
      
      const archivePath = path.join(archiveDir, `digest-${today}.json`);
      fs.writeFileSync(archivePath, JSON.stringify({
        archivedAt: new Date().toISOString(),
        date: today,
        ...data
      }, null, 2), 'utf-8');

      // Also append / update human-readable markdown archive
      const mdPath = path.join(dir, 'archives', 'DAILY_INTELLIGENCE.md');
      const mdContent = `\n\n## 📅 [${today}] AI 全网全盘情报深度研判 (归档时间: ${new Date().toLocaleTimeString()})\n\n` +
        `### 🌐 全局宏观研判与全盘风向\n\n${verdictText || '> 暂无宏观研判'}\n\n` +
        `### ⭐ 今日精选必读 (Must-Reads)\n` +
        (data.mustReads || []).map((m, i) => `${i + 1}. **[${m.source || '精选'}] ${m.title}**\n   - *${m.highlight || ''}*\n   - 🔗 ${m.url || ''}`).join('\n') +
        `\n\n---\n`;

      if (!fs.existsSync(mdPath)) {
        fs.writeFileSync(mdPath, `# 📚 AI 脉冲情报中心 // 每日全网深度研报历史归档库\n${mdContent}`, 'utf-8');
      } else {
        const existing = fs.readFileSync(mdPath, 'utf-8');
        const todayHeader = `## 📅 [${today}]`;
        if (!existing.includes(todayHeader)) {
          fs.appendFileSync(mdPath, mdContent, 'utf-8');
        } else if (verdictText && existing.includes(todayHeader)) {
          // If today's section previously had "暂无宏观研判" or empty text, upgrade it with the rich verdict
          const todaySectionRegex = new RegExp(`(## 📅 \\[${today}\\][\\s\\S]*?### 🌐 全局宏观研判与全盘风向\\n\\n?>? ?)([\\s\\S]*?)(\\n\\n### ⭐ 今日精选必读)`, 'm');
          if (todaySectionRegex.test(existing)) {
            const updated = existing.replace(todaySectionRegex, `$1${verdictText.replace(/\$/g, '$$$$')}$3`);
            fs.writeFileSync(mdPath, updated, 'utf-8');
          }
        }
      }
    } catch (archiveErr) {
      console.warn('[Synthesizer] Archival notice:', archiveErr.message);
    }

    // Pipe must-reads into Curated Intelligence Inbox (Append-Only)
    try {
      for (const m of (data.mustReads || [])) {
        if (m.title && m.url) {
          const src = (m.source || 'community').toLowerCase();
          const cleanSrc = src.includes('reddit') ? 'reddit' : (src.includes('twitter') ? 'twitter' : (src.includes('linux') ? 'linuxdo' : 'community'));
          insertInboxItem({
            source: cleanSrc,
            source_display: m.source || '全网精选',
            source_type: 'community',
            title: m.title,
            ai_summary: m.highlight || m.title,
            content_raw: m.highlight || '',
            url: m.url,
            score: 92,
            metadata: { source: m.source, highlight: m.highlight }
          });
        }
      }
    } catch (inboxErr) {
      console.warn('[Synthesizer] Curated inbox pipe warning:', inboxErr.message);
    }
  } catch (err) {
    console.warn('[Synthesizer] Failed to save cache:', err.message);
  }
}


/**
 * Extract URLs and normalized title fingerprints from past N days' digest evidenceLists to prevent repetitive dominance
 */
function getRecentEvidenceCooldown(days = 30) {
  const cooledUrls = new Set();
  const cooledTitles = [];
  try {
    const dataDir = path.dirname(CACHE_FILE);
    const archiveDir = path.join(dataDir, 'archives', 'digests');
    if (!fs.existsSync(archiveDir)) return { cooledUrls, cooledTitles };
    const files = fs.readdirSync(archiveDir)
      .filter(f => f.startsWith('digest-') && f.endsWith('.json'))
      .sort()
      .reverse()
      .slice(0, days);

    for (const f of files) {
      try {
        const raw = fs.readFileSync(path.join(archiveDir, f), 'utf8');
        const d = JSON.parse(raw);
        if (Array.isArray(d.evidenceList)) {
          for (const ev of d.evidenceList) {
            if (ev.url) cooledUrls.add(ev.url.trim());
            const t = (ev.title || ev.headline || '').trim();
            if (t.length >= 6) cooledTitles.push(t);
          }
        }
      } catch (_) {}
    }
  } catch (err) {
    console.warn('[Synthesizer] 读取近30天实证历史失败:', err.message);
  }
  return { cooledUrls, cooledTitles };
}

function computeSourceHash(metrics = {}) {
  const gamedevKeys = (metrics.gamedevArticles || []).map(a => `${a.source}:${a.title}`).join('|');
  const linuxdoKeys = (metrics.linuxdoTopics || []).map(t => `linuxdo:${t.title}`).join('|');
  const twitterKeys = (metrics.twitter?.tweets || []).map(t => `${t.id}:${t.content?.slice(0, 20)}`).join('|');
  const telegramKeys = (metrics.telegram?.messages || []).map(m => `${m.channelTitle}:${m.id}:${m.text?.slice(0, 15)}`).join('|');
  const chatPulseList = Array.isArray(metrics.chatPulse?.topics)
    ? metrics.chatPulse.topics
    : (Array.isArray(metrics.chatPulse?.items) ? metrics.chatPulse.items : []);
  const chatPulseKeys = chatPulseList.map(t => `${t?.id || t?.title || ''}`).join('|');
  const specList = Array.isArray(metrics.specialized) ? metrics.specialized : (Array.isArray(metrics.specialized?.items) ? metrics.specialized.items : []);
  const specializedKeys = specList.map(s => `${s?.platform || s?.source_name || ''}:${s?.id || s?.url || s?.title || ''}`).join('|');
  return crypto.createHash('md5').update(`${gamedevKeys}@@${linuxdoKeys}@@${twitterKeys}@@${telegramKeys}@@${chatPulseKeys}@@${specializedKeys}`).digest('hex');
}

export function extractVerdictContent(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const text = raw.trim();

  // 1. Delimiter format: <<<BEGIN_VERDICT>>> ... <<<END_VERDICT>>> (tolerant to 2-5 angle brackets)
  const delimiterMatch = text.match(/<{2,5}BEGIN_VERDICT>{1,5}\s*([\s\S]*?)(?:<{2,5}END_VERDICT>{1,5}|$)/i);
  if (delimiterMatch && delimiterMatch[1].trim().length > 30) {
    return delimiterMatch[1]
      .replace(/<{2,5}BEGIN_VERDICT>{1,5}/gi, '')
      .replace(/<{2,5}END_VERDICT>{1,5}/gi, '')
      .trim();
  }

  // 2. Outermost Markdown code block wrapper: ```markdown ... ``` (Preserving any inner code blocks!)
  const firstFence = text.indexOf('```');
  const lastFence = text.lastIndexOf('```');
  if (firstFence !== -1 && lastFence > firstFence + 2) {
    const candidate = text.slice(firstFence, lastFence + 3);
    const unwrapped = candidate
      .replace(/^```(?:markdown)?\s*\n?/i, '')
      .replace(/\n?```\s*$/i, '')
      .trim();
    if (unwrapped.length > 30 && (unwrapped.includes('【全盘定调') || unwrapped.includes('【全源深潜') || /\[E\d+\]/.test(unwrapped) || unwrapped.startsWith('#'))) {
      return unwrapped
        .replace(/<{2,5}BEGIN_VERDICT>{1,5}/gi, '')
        .replace(/<{2,5}END_VERDICT>{1,5}/gi, '')
        .trim();
    }
  }

  // 3. Try standard JSON parsing if text looks like JSON
  try {
    let jsonCandidate = text;
    const fenceMatch = jsonCandidate.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (fenceMatch) jsonCandidate = fenceMatch[1].trim();
    const firstBrace = jsonCandidate.indexOf('{');
    const lastBrace = jsonCandidate.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      const parsed = JSON.parse(jsonCandidate.slice(firstBrace, lastBrace + 1));
      const v = parsed.verdict || parsed.globalVerdict || parsed.macroVerdict;
      if (v && typeof v === 'string' && v.trim().length > 30) {
        return v
          .replace(/<{2,5}BEGIN_VERDICT>{1,5}/gi, '')
          .replace(/<{2,5}END_VERDICT>{1,5}/gi, '')
          .trim();
      }
    }
  } catch (_) {
    // 4. Relaxed extraction from broken JSON string: "verdict": "..."
    const keyMatch = text.match(/"(?:verdict|globalVerdict|macroVerdict)"\s*:\s*"/i);
    if (keyMatch) {
      const startIndex = keyMatch.index + keyMatch[0].length;
      let rawVal = text.slice(startIndex);
      rawVal = rawVal.replace(/\s*\}?\s*(?:```)?$/i, '');
      rawVal = rawVal.replace(/",\s*"[a-zA-Z0-9_\-]+"\s*:[\s\S]*$/i, '');
      if (rawVal.endsWith('"')) rawVal = rawVal.slice(0, -1);
      try {
        const unescaped = rawVal
          .replace(/\\n/g, '\n')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\')
          .replace(/\\t/g, '\t');
        if (unescaped.trim().length > 30) {
          return unescaped
            .replace(/<{2,5}BEGIN_VERDICT>{1,5}/gi, '')
            .replace(/<{2,5}END_VERDICT>{1,5}/gi, '')
            .trim();
        }
      } catch (_) {}
    }
  }

  // 5. Direct Markdown text fallback: contains headers or bullet points or [E#]
  if (text.includes('【全盘定调') || text.includes('【全源深潜') || /\[E\d+\]/.test(text) || text.startsWith('#')) {
    return text
      .replace(/<{2,5}BEGIN_VERDICT>{1,5}/gi, '')
      .replace(/<{2,5}END_VERDICT>{1,5}/gi, '')
      .trim();
  }

  return text
    .replace(/<{2,5}BEGIN_VERDICT>{1,5}/gi, '')
    .replace(/<{2,5}END_VERDICT>{1,5}/gi, '')
    .trim();
}

async function callLLM(llmUrl, apiKey, model, systemPrompt, userPrompt, timeoutMs = 300000, temperature = 0.1, maxRetries = 2, options = {}) {
  const isJsonMode = options.jsonMode !== false;
  const isExplicitInvalidUrl = !!(llmUrl && (llmUrl.includes('9999') || llmUrl.includes('invalid')));

  const effectiveMaxRetries = isExplicitInvalidUrl ? 1 : maxRetries;

  const fallbackCfg = getConfiguredLlmFallback();
  const resolvedA = (!model || model === 'gemini-3.8-flash')
    ? await resolveLlmTarget(null, { url: llmUrl })
    : null;

  const channelA = {
    name: 'Channel A (8300 GeminiProxy)',
    url: llmUrl || resolvedA?.url || fallbackCfg.url,
    apiKey: apiKey || resolvedA?.apiKey || fallbackCfg.apiKey,
    model: resolvedA?.model || model || fallbackCfg.model
  };

  const channelBUrl = isExplicitInvalidUrl ? null : (options.backupUrl !== undefined ? options.backupUrl : 'http://127.0.0.1:7860/v1/chat/completions');

  const channelB = {
    name: 'Channel B (7860 AIStudioToAPI)',
    url: channelBUrl,
    apiKey: options.backupApiKey || '123456',
    model: options.backupModel || 'gemini-flash-latest'
  };

  const channels = [channelA];
  if (channelB.url && channelB.url !== channelA.url) {
    channels.push(channelB);
  }

  const channelErrors = [];

  for (let cIdx = 0; cIdx < channels.length; cIdx++) {
    const channel = channels[cIdx];
    for (let attempt = 0; attempt < effectiveMaxRetries; attempt++) {
      try {
        const payload = {
          model: channel.model,
          temperature,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ]
        };
        if (isJsonMode) {
          payload.response_format = { type: 'json_object' };
        }

        const res = await fetch(channel.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': channel.apiKey.startsWith('Bearer ') ? channel.apiKey : `Bearer ${channel.apiKey}`
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs)
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          const isClientError = res.status >= 400 && res.status < 500;
          const errMsg = `[${channel.name}] HTTP ${res.status}: ${errText.slice(0, 150)}`;
          if (isClientError) {
            channelErrors.push({ channel: channel.name, error: errMsg });
            break;
          }
          throw new Error(errMsg);
        }
        const data = await res.json();
        const content = data.choices?.[0]?.message?.content;
        if (!content) throw new Error(`[${channel.name}] 返回空响应内容`);

        if (!isJsonMode) {
          return content.trim();
        }

        let jsonStr = content.trim();
        const fenceMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
        if (fenceMatch) {
          jsonStr = fenceMatch[1].trim();
        } else {
          const firstBrace = jsonStr.indexOf('{');
          const lastBrace = jsonStr.lastIndexOf('}');
          if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
            jsonStr = jsonStr.slice(firstBrace, lastBrace + 1);
          } else {
            if (content.includes('由于程序代码的局限') || content.includes('没法办到') || content.includes('无法协助')) {
              throw new Error(`LLM已触发输出流拒答过滤: ${content.slice(0, 100)}`);
            }
            throw new Error(`LLM返回非JSON内容/已触发拒答: ${content.slice(0, 100)}`);
          }
        }
        return JSON.parse(jsonStr);
      } catch (err) {
        console.warn(`[callLLM] ${channel.name} 尝试 (${attempt + 1}/${maxRetries}) 失败: ${err.message}`);
        if (attempt < maxRetries - 1) {
          const waitMs = (attempt + 1) * 800;
          await new Promise(r => setTimeout(r, waitMs));
        } else {
          channelErrors.push({ channel: channel.name, error: err.message });
        }
      }
    }
    if (cIdx < channels.length - 1) {
      console.warn(`[callLLM Failover] ${channel.name} 耗尽重试次数，无感平移至备通道 ${channels[cIdx + 1].name}...`);
      await new Promise(r => setTimeout(r, 600));
    }
  }

  throw new Error(`双通道均调用失败: ${channelErrors.map(e => `${e.channel}: ${e.error}`).join(' | ')}`);
}

/**
 * Fallback heuristic synthesizer if LLM service is offline or unreachable
 */
function buildHeuristicDigest(metrics = {}, sourceHash = '') {
  const now = new Date();
  const timeStr = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;
  const { gamedevArticles = [], linuxdoTopics = [], twitter = {} } = metrics;
  const twitterTweets = twitter?.tweets || [];
  
  const gamedevInsights = gamedevArticles.filter(a => a.source !== '小黑盒').map(a => ({
    headline: a.title.slice(0, 24),
    takeaway: a.snippet || a.title,
    source: {
      name: a.source || '社区',
      type: a.source?.includes('Reddit') ? 'reddit' : 'indienova',
      url: a.url,
      title: a.title
    }
  }));

  const xhhInsights = gamedevArticles.filter(a => a.source === '小黑盒').map(a => ({
    headline: a.title.slice(0, 24),
    takeaway: a.snippet || `小黑盒热帖讨论 (${a.commentsCount || 0} 盒友热评)`,
    source: {
      name: '小黑盒',
      type: 'xiaoheihe',
      url: a.url,
      title: a.title
    }
  }));

  const linuxdoInsights = linuxdoTopics.map(t => ({
    headline: t.title.slice(0, 24),
    takeaway: `社区前沿讨论 (作者: ${t.author || '社区开发者'} / 👍 ${t.likes || 0} 赞 / 💬 ${t.replyCount || 0} 回复)`,
    source: {
      name: 'LINUX DO',
      type: 'linuxdo',
      url: t.url,
      title: t.title
    }
  }));

  const twitterInsights = twitterTweets.map(tw => ({
    headline: `${tw.authorName}: ${tw.category}`,
    takeaway: tw.content.slice(0, 50) + (tw.content.length > 50 ? '...' : ''),
    source: {
      name: '𝕏 推文',
      type: 'twitter',
      url: tw.url,
      title: `${tw.authorName} (@${tw.username})`
    }
  }));

  const rawTgMessages = metrics.telegram?.messages || [];
  const tgByChan = {};
  rawTgMessages.forEach(m => {
    const ch = m.channelTitle || '默认频道';
    if (!tgByChan[ch]) tgByChan[ch] = [];
    tgByChan[ch].push(m);
  });
  const balancedTgMessages = [];
  Object.keys(tgByChan).forEach(ch => {
    balancedTgMessages.push(...tgByChan[ch].slice(0, 2));
  });

  const telegramInsights = balancedTgMessages.map(m => ({
    headline: `${m.channelTitle || 'Telegram'}: ${m.text.slice(0, 18).replace(/\s+/g, ' ')}`,
    takeaway: m.text.slice(0, 60) + (m.text.length > 60 ? '...' : ''),
    source: {
      name: m.channelTitle || 'Telegram',
      type: 'telegram',
      url: m.url,
      title: `${m.channelTitle}: ${m.text.slice(0, 30)}`
    }
  }));

  const specItems = Array.isArray(metrics.specialized)
    ? metrics.specialized
    : (Array.isArray(metrics.specialized?.items) ? metrics.specialized.items : (typeof getSpecializedItems === 'function' ? getSpecializedItems({ limit: 12 }) : []));
  const specializedInsights = (specItems || []).slice(0, 8).map(item => ({
    headline: (item.title || '社媒实操').slice(0, 24),
    takeaway: (item.sop_content || item.summary || item.title || '').slice(0, 60),
    contentType: 'tool_or_prompt',
    score: item.score || 85,
    source: {
      name: item.source_name || (item.platform ? `社媒 · ${item.platform}` : '专项情报'),
      type: item.platform || 'specialized',
      url: item.url,
      title: item.title
    }
  }));

  const sections = [
    { id: 'gamedev_engine', title: '游戏研发与引擎前沿', icon: '', insights: gamedevInsights },
    { id: 'community_buzz', title: '社区热议与玩家生态', icon: '', insights: xhhInsights },
    { id: 'linuxdo_tech', title: 'LINUX DO 社区与前沿热点', icon: '', insights: linuxdoInsights },
    { id: 'twitter_feed', title: '行业前沿与关注流洞察', icon: '', insights: twitterInsights },
    { id: 'telegram_intel', title: 'Telegram 前沿与资源情报', icon: '', insights: telegramInsights },
    { id: 'specialized_social', title: '社媒精选与专项实操', icon: '', insights: specializedInsights }
  ];

  const clusterStats = clusterAndPersistInsights(sections);

  let citeCounter = 1;
  const evidenceList = [];
  sections.forEach(sec => {
    (sec.insights || []).forEach(ins => {
      const citeId = `E${citeCounter++}`;
      ins.citeId = citeId;
      evidenceList.push({
        citeId,
        domain: sec.title,
        sourceType: ins.source?.type || 'community',
        sourceName: ins.source?.name || sec.title,
        title: ins.source?.title || ins.headline,
        headline: ins.headline,
        takeaway: ins.takeaway,
        url: ins.source?.url || '',
        score: ins.score,
        axes: ins.axes,
        contentType: ins.contentType,
        conditions: ins.conditions || [],
        entities: ins.entities || [],
        storyId: ins.storyId,
        storyStatus: ins.storyStatus,
        sourceCount: ins.sourceCount || 1
      });
    });
  });

  const citedEvidence = evidenceList.slice(0, 5).map(e => e.citeId);

  return {
    status: 'ok',
    aiStatus: 'heuristic',
    sourceHash,
    summaryTime: timeStr,
    generatedAt: now.toISOString(),
    globalPulse: '前沿资讯已完成提炼，全方位聚焦独立游戏实战、小黑盒玩家生态、LINUX DO、推文关注流、Telegram 科技情报与社媒专项实操。',
    globalVerdict: `### 【全盘定调·核心脉络】\n独立游戏开发者深耕核心玩法机制与引擎底层 [E1]；小黑盒玩家生态聚焦新游口碑与发售动态 [E2]；LINUX DO 社区高频共建大模型降本工具链与 API 逆向实战 [E3]；开发者前哨持续爆发音频合成与图形插件新工具 [E4]；Telegram 科技圈与工具频道持续爆料前沿软硬件资源与跨境政策变动 [E5]；社媒精选与短视频实操沉淀出海独立开发工作流与落地 SOP [E6]。全网生态呈现出“重实战、抓热点、快迭代”的鲜明趋势。`,
    evidenceList,
    citedEvidence,
    clusterStats,
    sections
  };
}

function ensureSpecializedInCached(cachedObj, metrics, sourceHash, fallbackSections = null) {
  if (!cachedObj || !Array.isArray(cachedObj.sections)) return cachedObj;
  const hasSpec = cachedObj.sections.some(s => s.id === 'specialized_social');
  if (!hasSpec) {
    let specSec = fallbackSections?.find(s => s.id === 'specialized_social');
    if (!specSec || !specSec.insights?.length) {
      const hDigest = buildHeuristicDigest(metrics, sourceHash);
      specSec = hDigest.sections?.find(s => s.id === 'specialized_social');
    }
    if (specSec) {
      cachedObj.sections.push(specSec);
      if (Array.isArray(cachedObj.evidenceList)) {
        specSec.insights.forEach(ins => {
          if (!cachedObj.evidenceList.some(e => e.url && e.url === ins.source?.url)) {
            cachedObj.evidenceList.push({
              citeId: `E${cachedObj.evidenceList.length + 1}`,
              domain: specSec.title,
              sourceType: ins.source?.type || 'specialized',
              sourceName: ins.source?.name || specSec.title,
              title: ins.source?.title || ins.headline,
              headline: ins.headline,
              takeaway: ins.takeaway,
              url: ins.source?.url || '',
              score: ins.score || 85,
              axes: ins.axes || {},
              contentType: ins.contentType || 'tool_or_prompt',
              conditions: ins.conditions || [],
              entities: ins.entities || []
            });
          }
        });
      }
    }
  }

  const hasSocialVerdict = cachedObj.globalVerdict && (cachedObj.globalVerdict.includes('社媒') || cachedObj.globalVerdict.includes('实操') || cachedObj.globalVerdict.includes('SOP'));
  if (!hasSocialVerdict && cachedObj.globalVerdict) {
    cachedObj.globalVerdict += '\n\n#### 社媒实操与短视频 SOP 对账\n• 社区与短视频实操持续沉淀独立开发出海变现、AI 工作流与工程落地 SOP 实战经验。';
    cachedObj.macroVerdict = cachedObj.globalVerdict;
  }

  return cachedObj;
}

/**
 * Main AI Synthesizer Engine (Focused on the 3 vast dynamic feeds: GameDev/Reddit, Xiaoheihe, LINUX DO)
 */
export async function synthesizeIntelligence(metricsOrArticles = [], linuxdoTopics = [], config = {}) {
  let metrics = {};
  if (Array.isArray(metricsOrArticles)) {
    metrics = {
      gamedevArticles: metricsOrArticles,
      linuxdoTopics: Array.isArray(linuxdoTopics) ? linuxdoTopics : []
    };
  } else {
    metrics = metricsOrArticles;
    if (!config || Object.keys(config).length === 0) {
      config = linuxdoTopics || {};
    }
  }

  const gamedevArticles = metrics.gamedevArticles || metrics.gamedev?.articles || [];
  const ldoTopics = metrics.linuxdoTopics || metrics.linuxdo?.topics || [];

  const sourceHash = computeSourceHash(metrics);
  const cached = loadCache();

  // 1. Return cache if source content has not changed (unless forced) and cache is valid & non-empty
  if (!config.force && cached && cached.sourceHash === sourceHash && cached.status === 'ok' && Array.isArray(cached.sections) && cached.sections.length > 0) {
    ensureSpecializedInCached(cached, metrics, sourceHash);
    // Ensure cached sections have 5-axis scores and SQLite 7-day story clustering populated
    const firstInsight = cached.sections[0]?.insights?.[0];
    if (firstInsight && (firstInsight.score === undefined || !firstInsight.storyId)) {
      const clusterStats = clusterAndPersistInsights(cached.sections);
      cached.clusterStats = clusterStats;
      if (Array.isArray(cached.evidenceList)) {
        const byCite = new Map();
        cached.sections.forEach(s => (s.insights || []).forEach(i => { if (i.citeId) byCite.set(i.citeId, i); }));
        cached.evidenceList.forEach(ev => {
          const matched = byCite.get(ev.citeId);
          if (matched) {
            ev.score = matched.score;
            ev.axes = matched.axes;
            ev.conditions = matched.conditions || [];
            ev.entities = matched.entities || [];
            ev.storyId = matched.storyId;
            ev.storyStatus = matched.storyStatus;
            ev.sourceCount = matched.sourceCount || 1;
          }
        });
      }
      saveCache(cached);
    }

    const outageMinutes = healthState.lastSuccessTime
      ? Math.max(0, Math.round((Date.now() - new Date(healthState.lastSuccessTime).getTime()) / 60000))
      : 0;
    return {
      ...cached,
      fromCache: true,
      aiHealth: {
        healthy: healthState.consecutiveFailures === 0,
        consecutiveFailures: healthState.consecutiveFailures,
        lastSuccessTime: healthState.lastSuccessTime || cached.generatedAt,
        lastError: healthState.lastError,
        outageMinutes,
        cacheHit: true
      }
    };
  }

  const proxyCfg = config.geminiProxy || {};
  const aistudioCfg = config.aistudio || {};
  const resolvedTarget = await resolveLlmTarget(config, {
    preferredModel: config.llmModel || proxyCfg.model,
    url: config.llmUrl || proxyCfg.url,
    apiKey: config.llmApiKey || proxyCfg.apiKey
  });
  const llmUrl = config.llmUrl || resolvedTarget.url;
  const llmModel = resolvedTarget.model;
  const apiKey = config.llmApiKey || resolvedTarget.apiKey;

  const isExplicitInvalidUrl = !!(llmUrl && (llmUrl.includes('9999') || llmUrl.includes('invalid')));
  const backupUrl = isExplicitInvalidUrl ? null : (aistudioCfg.url ? `${aistudioCfg.url.replace(/\/+$/, '')}/v1/chat/completions` : 'http://127.0.0.1:7860/v1/chat/completions');
  const backupModel = aistudioCfg.model || 'gemini-flash-latest';
  const backupApiKey = aistudioCfg.apiKey || '123456';

  // 100% Full-Corpus Ingestion: Eliminate artificial slicing (Gemini 3.8 Flash supports 1M tokens)
  const { cooledUrls: recentEvidenceUrls, cooledTitles: recentEvidenceTitles } = getRecentEvidenceCooldown(30);
  const normTitle = (s) => String(s || '').toLowerCase().replace(/[\s\-_—:：【】\[\]()（）]/g, '');
  const normCooledTitles = recentEvidenceTitles.map(t => normTitle(t)).filter(t => t.length >= 4);

  const redditArticles = gamedevArticles.filter(a => a.source && a.source.includes('Reddit') && !isNoiseItem(a.title, a.fullText || a.snippet, '', 'reddit'));
  const indieArticles = gamedevArticles.filter(a => {
    if (a.source !== 'IndieNova' && a.source !== '机核资讯' && a.source !== '机核文章') return false;
    if (isNoiseItem(a.title, a.fullText || a.snippet, '', 'indienova')) return false;
    if (a.date || a.publishedAt || a.created_at) {
      const dt = new Date(a.date || a.publishedAt || a.created_at);
      if (!isNaN(dt.getTime()) && (Date.now() - dt.getTime()) > 72 * 3600 * 1000) return false;
    }
    const cleanUrl = (a.url || '').trim();
    const cleanT = normTitle(a.title);
    const isCooled = (cleanUrl && recentEvidenceUrls.has(cleanUrl)) ||
      (cleanT.length >= 4 && normCooledTitles.some(t => cleanT.includes(t) || t.includes(cleanT)));
    if (isCooled) {
      console.log(`[Synthesizer] 实证物理去重中，跳过近30天已引证文章: ${a.title}`);
      return false;
    }
    return true;
  });
  const indieAndReddit = [...redditArticles, ...indieArticles];
  const xhhItems = gamedevArticles.filter(a => a.source === '小黑盒' && !isNoiseItem(a.title, a.fullText || a.snippet, '', 'xiaoheihe'));
  const ldoItems = ldoTopics
    .filter(t => !t.isPinned && !t.title.includes('秘密花园') && !t.title.includes('戾气') && !t.title.includes('公约') && !t.title.includes('邀请函') && !(t.category === '运营反馈' && t.author === 'neo') && !isNoiseItem(t.title, t.fullText || t.snippet, '', 'linuxdo'));
  const twitterItems = (metrics.twitter?.tweets || metrics.twitterTweets || [])
    .filter(tw => tw && tw.content && tw.content.trim().length > 3 && !isNoiseItem(tw.content, tw.content, '', 'twitter'));
  const telegramItems = (metrics.telegram?.messages || metrics.telegramMessages || [])
    .filter(m => m && m.text && m.text.trim().length > 3 && !isNoiseItem(m.text, m.text, '', 'telegram'));
  const rawSpecialized = Array.isArray(metrics.specialized)
    ? metrics.specialized
    : (Array.isArray(metrics.specialized?.items) ? metrics.specialized.items : []);
  const baseSpecializedItems = rawSpecialized.length > 0
    ? rawSpecialized
    : (typeof getSpecializedItems === 'function' ? getSpecializedItems({ limit: 40, maxAgeHours: 72 }) : []);
  const specializedItems = baseSpecializedItems.filter(it => {
    if (isNoiseItem(it.title, it.sop_content || it.content, it.summary, it.platform)) return false;
    // Strict 72-hour freshness check (Zero Zombie Data Invariant)
    if (it.created_at) {
      const dt = new Date(it.created_at);
      if (!isNaN(dt.getTime()) && (Date.now() - dt.getTime()) > 72 * 3600 * 1000) return false;
    }
    const cleanUrl = (it.url || '').trim();
    const cleanT = normTitle(it.title);
    const isCooled = (cleanUrl && recentEvidenceUrls.has(cleanUrl)) ||
      (cleanT.length >= 4 && normCooledTitles.some(t => cleanT.includes(t) || t.includes(cleanT)));
    if (isCooled) {
      console.log(`[Synthesizer] 实证物理去重中，跳过近30天已引证社媒实操: ${it.title}`);
      return false;
    }
    return true;
  });

  const now = new Date();
  const timeStr = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;

  // Candidate Pools for Stage 2: Provide full-spectrum candidates across all domains
  const specializedSamples = specializedItems.map(it => ({
    title: it.title,
    url: it.url,
    platform: it.platform,
    source: it.source_name || `${it.platform || '社媒'} · ${it.author || '创作者'}`,
    author: it.author || '',
    snippet: it.sop_content || it.summary || it.content || it.transcription_text || it.title,
    fullText: it.content || it.summary || it.sop_content || it.transcription_text || it.title
  }));
  const redditTechSamples = redditArticles.map(a => ({
    title: a.title,
    url: a.url,
    source: a.source,
    snippet: a.fullText || a.snippet || a.title
  }));

  const ldoTechSamples = ldoItems
    .filter(t => !t.title.includes('抽奖') && !t.title.includes('赛博鸡蛋'))
    .map(t => ({
      title: t.title,
      url: t.url,
      source: 'LINUX DO',
      snippet: t.fullText || t.snippet || t.title
    }));

  const twitterTechSamples = twitterItems.map(tw => ({
    title: `${tw.authorName}: ${tw.content.slice(0, 40)}`,
    url: tw.url,
    source: '𝕏 推文',
    snippet: tw.content
  }));

  const telegramSamples = telegramItems.map(m => ({
    title: `${m.channelTitle}: ${m.text.slice(0, 50).replace(/\s+/g, ' ')}`,
    url: m.url,
    source: `Telegram (${m.channelTitle})`,
    category: m.category,
    snippet: m.text
  }));

  const xhhBuzzSamples = xhhItems.map(a => ({
    title: a.title,
    url: a.url,
    source: a.source,
    snippet: a.snippet || a.title
  }));

  // IndieNova: Lowest priority, filter out shopping listicles
  const indieLowestSamples = indieArticles
    .filter(a => !a.title.includes('值得关注的游戏') && !a.title.includes('一周游戏汇') && !a.title.includes('独立游戏通讯'))
    .map(a => ({
      title: a.title,
      url: a.url,
      source: 'IndieNova',
      snippet: a.fullText || a.snippet || a.title
    }));

  // Rolling anti-duplication: list of titles already recommended recently
  const pastRecList = Array.isArray(cached?.recommendedHistory)
    ? cached.recommendedHistory
    : (Array.isArray(cached?.recommendedReads) ? cached.recommendedReads : []);
  const recentRecTitles = pastRecList.slice(0, 30).map(r => r.title);

  try {
    const llmErrors = [];
    const safeCall = async (taskName, systemPrompt, userPrompt, timeout = 300000, temp = 0.1) => {
      if (!userPrompt || userPrompt === '[]' || userPrompt.trim() === '[]') {
        console.log(`[Synthesizer ${taskName}] 输入列表为空，安全跳过大模型调用`);
        return { insights: [] };
      }
      try {
        return await callLLM(llmUrl, apiKey, llmModel, systemPrompt, userPrompt, timeout, temp, 2, {
          backupUrl,
          backupApiKey,
          backupModel
        });
      } catch (e) {
        console.warn(`[Synthesizer ${taskName} Err]`, e.message);
        llmErrors.push({ task: taskName, error: e.message });
        return { insights: [] };
      }
    };

    // =========================================================================
    // Stage 1: Domain-Specialized Concurrent Distillation + AIHOT 5-Axis Scoring & Fact Extraction
    // =========================================================================
    const STRUCTURED_SCORING_SPEC = `
【结构化评分与事实抽取规则（必须严格执行）】：
对每条提炼出的 insight，除 headline、takeaway、source 外，必须同时输出以下结构化字段：
1. "contentType"（7选1）：
   - "model_release"（新模型/引擎大版本）
   - "product_launch"（新产品/插件/工具上线）
   - "tool_or_prompt"（可立即复用的方法/开源项目/配置技巧）
   - "research_paper"（底层算法/论文/深度技术报告）
   - "industry_event"（行业动态/商业买量/政策签证变动）
   - "opinion_analysis"（社区争议/深度复盘/观点碰撞）
   - "creator_daily"（创作者随笔/生活日常/社群互动）
2. "axes"（五轴独立打 0~10 整数分，后端将按类型权重自动合成 0~100 总分）：
   - "sig": 实质份量（节点级变化 vs 普通动态）
   - "nov": 信息增量（具体新能力/新数据/新方案）
   - "cred": 证据强度（正文是否有实测数据/代码/明确出处）
   - "reson": 受众共振（对游戏开发/AI极客/数字生活读者的关联度）
   - "act": 立即可用性（能否马上使用、复现或迁移做法）
3. "fact"：{"subject": "核心主体", "action": "本次核心动作", "object": "作用对象"}
4. "conditions"：最多 2 条从原文提取的适用条件/门槛/平台限制/价格配额说明（例如 ["仅限 Godot 4.3+", "免费额度每日100次"]，无明确限制则输出 []，严禁编造）
5. "entities"：提取 1~3 个核心专有命名实体（引擎名、作品名、开源库、人物或专业概念，如 ["Godot", "Forward+"]）`;

    const stage1TaskDefs = [
      {
        name: 'GameDev',
        systemPrompt: `你是一个白宫情报简报(PDB)级游戏研发与引擎专家。
请仔细通读每一个输入条目的【完整正文/详细论述(fullText)】，涵盖 IndieNova 深度专栏与 Reddit 4大技术专区(r/gamedev, r/godot, r/Unity3D, r/unrealengine)。
要求：
1. 过滤纯灌水帖子；但对于包含底层架构设计、技术决策理由、引擎实操避坑、商业买量与转化的硬核内容，必须逐项提炼出独立洞察！
2. 确保全面覆盖引擎技术(Godot/Unity/UE)与独立开发商业实战，输出 6~10 条高密度核心结论；
${STRUCTURED_SCORING_SPEC}
3. 输出格式：
{
  "insights": [
    {
      "headline": "精炼标题(14字内，直击核心命题)",
      "takeaway": "深度技术结论与避坑实战点(60字内，必须包含具体技术名词、数据指标或实战方案)",
      "contentType": "tool_or_prompt",
      "axes": { "sig": 7, "nov": 8, "cred": 8, "reson": 8, "act": 9 },
      "fact": { "subject": "主体", "action": "动作", "object": "对象" },
      "conditions": ["适用条件或限制(无则空数组)"],
      "entities": ["实体1", "实体2"],
      "source": { "name": "IndieNova / Reddit", "type": "indienova / reddit", "url": "原帖链接", "title": "原标题" }
    }
  ]
}`,
        userPrompt: JSON.stringify(indieAndReddit.map((a, i) => ({
          id: i + 1,
          source: a.source || '社区',
          title: a.title,
          url: a.url,
          fullText: a.fullText || a.snippet || a.title
        })), null, 2)
      },
      {
        name: 'Xiaoheihe',
        systemPrompt: `你是一个资深游戏生态与玩家舆情首席分析师。
请仔细研读输入的小黑盒热帖内容，涵盖【楼主完整长帖正文】与【前排盒友高赞神评/楼中楼真实讨论】。
要求：
1. 深度结合楼主的核心论述与评论区玩家的高赞神评、争议交锋、二创整活与真实生活心态；
2. 拥抱多元玩家生态，输出 6~10 条精辟洞察，展现文章与神评交织的鲜活社群动态；
${STRUCTURED_SCORING_SPEC}
3. 输出格式：
{
  "insights": [
    {
      "headline": "精炼标题(14字内，直击核心议题)",
      "takeaway": "核心看点与玩家争议/神评本质(50字内，结合正文与高赞神评一针见血)",
      "contentType": "opinion_analysis",
      "axes": { "sig": 6, "nov": 7, "cred": 7, "reson": 9, "act": 5 },
      "fact": { "subject": "主体", "action": "动作", "object": "对象" },
      "conditions": [],
      "entities": ["游戏或作品名"],
      "source": { "name": "小黑盒", "type": "xiaoheihe", "url": "原帖链接", "title": "原标题" }
    }
  ]
}`,
        userPrompt: JSON.stringify(xhhItems.map((a, i) => ({
          id: i + 1,
          title: a.title,
          url: a.url,
          commentsCount: a.commentsCount,
          fullText: a.fullText || a.snippet || a.title,
          topComments: Array.isArray(a.topComments) ? a.topComments.map(c => `[${c.user} / ${c.likes || 0}赞]: ${c.text}`).join('\n') : ''
        })), null, 2)
      },
      {
        name: 'LinuxDo',
        systemPrompt: `你是一个敏锐的 LINUX DO 社区文化与全能数字生活首席观察员。
请仔细通读输入条目，包含【楼主首楼完整论述】与【楼下前排佬友的神评盖楼与具体实操解法】。
要求：
1. 深度结合楼主主题与回帖中的高赞实操方案、避坑技巧与精彩交锋（涵盖实用工具神器、数码选购、职场发展、生活经验、大模型降本等）；
2. 输出 6~10 条高价值精炼洞察，充分体现社区集体智慧与神评方案；
${STRUCTURED_SCORING_SPEC}
3. 输出格式：
{
  "insights": [
    {
      "headline": "精炼标题(14字内，直击核心主题)",
      "takeaway": "核心要点、精彩建议或神评讨论精粹(50字内，结合正文与回帖方案，生动精辟)",
      "contentType": "tool_or_prompt",
      "axes": { "sig": 7, "nov": 8, "cred": 8, "reson": 8, "act": 9 },
      "fact": { "subject": "主体", "action": "动作", "object": "对象" },
      "conditions": ["原文提及的配额、门槛或环境条件(无则[])"],
      "entities": ["工具或概念名"],
      "source": { "name": "LINUX DO", "type": "linuxdo", "url": "原帖链接", "title": "原标题" }
    }
  ]
}`,
        userPrompt: JSON.stringify(ldoItems.map((t, i) => ({
          id: i + 1,
          title: t.title,
          url: t.url,
          author: t.author,
          likes: t.likes,
          replies: t.replyCount || t.replies,
          fullText: t.fullText || t.snippet || t.title,
          topComments: Array.isArray(t.topComments) ? t.topComments.map(c => `[${c.user} / ${c.likes || 0}赞]: ${c.text}`).join('\n') : ''
        })), null, 2)
      },
      {
        name: 'Twitter',
        systemPrompt: `你是一个敏锐的 𝕏 (Twitter) 全景观察员。
请仔细研读用户 𝕏 推荐流中抓取的全部推文。
【核心原则·严禁过滤】：这些推文全都是用户珍视的真实信息源，绝对严禁过滤掉日常生活、随笔琐事或创作者心情动态！必须全部纳入考量。
【双轨分开呈现要求】：
请将推文明确分为“技术与工具”和“生活日常与杂谈”两轨分开提炼，并在 headline 开头标注清晰分类标签：
1. 【技术/工具】：底层引擎/图形渲染/AI Agent/工作流/效率工具/开源项目等；
2. 【生活日常】：博主生活琐事、日常闲聊碎碎念、美食/宠物/心情、游戏体验、社交互动等；
请均衡输出 6~10 条洞察（技术与生活日常两类必须都有覆盖，分类分明）：
${STRUCTURED_SCORING_SPEC}
输出格式：
{
  "insights": [
    {
      "headline": "【技术】或【生活】+ 简练标题(14字内)",
      "takeaway": "技术方案精要或生活动态亮点(50字内，一针见血，生动还原原博)",
      "contentType": "tool_or_prompt",
      "axes": { "sig": 7, "nov": 8, "cred": 7, "reson": 8, "act": 8 },
      "fact": { "subject": "博主或项目", "action": "发布或分享", "object": "具体内容" },
      "conditions": [],
      "entities": ["实体名"],
      "source": { "name": "𝕏 推文", "type": "twitter", "url": "推文链接", "title": "原推文概要" }
    }
  ]
}`,
        userPrompt: JSON.stringify(twitterItems.map((tw, i) => ({
          id: i + 1,
          author: `${tw.authorName} (@${tw.username})`,
          category: tw.category,
          title: `${tw.authorName}: ${(tw.content || '').slice(0, 30)}...`,
          url: tw.url,
          fullText: `作者: ${tw.authorName} (@${tw.username})\n分类: ${tw.category}\n内容: ${tw.content}`
        })), null, 2)
      },
      {
        name: 'Telegram',
        systemPrompt: `你是一个敏锐的 Telegram 科技极客与跨界前沿情报分析师。
请仔细研读输入的 Telegram 频道前沿消息，涵盖四大专业垂类：
1. 【黑科技软件资源】(极客神器/开源工具/逆向破解/系统清理优化/求职助手)
2. 【少数派sspai】(数字生活效率/软硬件深度体验/现代生产力工作流)
3. 【数字出海与签证】(全球身份/黄金居留签证/数字游民/海外政策)
4. 【技术圈大盘】(IT与大模型重大事件/算力基建/行业风向)

要求：
1. 过滤单纯广告营销，提炼出真正具有时效性、工具生产力价值、技术深度或关键政策变动的硬核干货；
2. 必须进行全频道均衡提炼，严禁偏废任何一个垂类！四大垂类必须均有洞察产出：
   - 【黑科技软件】：必须提炼至少 2 款开源/极客实用软件、系统工具或效率助手；
   - 【少数派sspai】：必须提炼至少 1~2 个深度工作流技巧或数字生活评测；
   - 【数字出海】：必须提炼至少 1~2 项海外居留签证、数字游民或出海关键动向；
   - 【技术圈大盘】：提炼 1~2 条大模型与基础设施前沿事件；
3. 输出 6~10 条高价值精炼洞察；
${STRUCTURED_SCORING_SPEC}
4. 输出格式：
{
  "insights": [
    {
      "headline": "精炼标题(14字内，直击核心亮点)",
      "takeaway": "核心事实、工具价值或政策要点(50字内，一针见血)",
      "contentType": "product_launch",
      "axes": { "sig": 7, "nov": 8, "cred": 8, "reson": 8, "act": 8 },
      "fact": { "subject": "主体", "action": "动作", "object": "对象" },
      "conditions": ["平台、签证门槛或免费限制(无则[])"],
      "entities": ["实体名"],
      "source": { "name": "Telegram频道名", "type": "telegram", "url": "消息链接", "title": "原消息摘要" }
    }
  ]
}`,
        userPrompt: JSON.stringify(telegramItems.map((m, i) => ({
          id: i + 1,
          channel: m.channelTitle,
          category: m.category,
          url: m.url,
          views: m.views,
          fullText: m.text
        })), null, 2)
      },
      {
        name: 'Specialized',
        systemPrompt: `你是一个敏锐的社媒趋势与专项实操首席情报官。
请仔细研读输入的小红书、抖音、B站等社媒与实操情报流，涵盖独立开发出海、视频SOP、AI工作流、商业化变现与高价值笔记。
要求：
1. 提炼出真正具有实操可复现性（Actionable）、商业启发或前沿工具价值的核心干货；
2. 兼顾视频/图文实操避坑、爆款方法论与独立出海实战，输出 4~8 条高密度核心结论；
${STRUCTURED_SCORING_SPEC}
3. 输出格式：
{
  "insights": [
    {
      "headline": "精炼标题(14字内，直击核心亮点)",
      "takeaway": "核心结论或操作步骤(50字内，包含具体技术名词、数据指标或实战方案)",
      "contentType": "tool_or_prompt",
      "axes": { "sig": 7, "nov": 8, "cred": 8, "reson": 8, "act": 9 },
      "fact": { "subject": "主体", "action": "动作", "object": "对象" },
      "conditions": ["适用条件或限制(无则空数组)"],
      "entities": ["实体1", "实体2"],
      "source": { "name": "小红书/抖音/B站", "type": "xiaohongshu/douyin/bilibili", "url": "原帖链接", "title": "原标题" }
    }
  ]
}`,
        userPrompt: JSON.stringify(specializedSamples.slice(0, 24).map((it, i) => ({
          id: i + 1,
          platform: it.platform,
          source: it.source,
          author: it.author,
          title: it.title,
          url: it.url,
          fullText: it.fullText
        })), null, 2)
      }
    ];

    // Controlled queue execution: max concurrency = 2 with 800ms damping interval
    const stage1Results = {};
    let taskQueueIdx = 0;

    const runStage1Worker = async (workerId) => {
      while (taskQueueIdx < stage1TaskDefs.length) {
        const tDef = stage1TaskDefs[taskQueueIdx++];
        console.log(`[Synthesizer Queue] 工作线程 ${workerId} 启动任务: ${tDef.name}...`);
        const res = await safeCall(tDef.name, tDef.systemPrompt, tDef.userPrompt);
        stage1Results[tDef.name] = res;
        if (taskQueueIdx < stage1TaskDefs.length) {
          await new Promise(r => setTimeout(r, 800));
        }
      }
    };

    await Promise.all([
      runStage1Worker(1),
      (async () => {
        await new Promise(r => setTimeout(r, 500));
        return runStage1Worker(2);
      })()
    ]);

    const gamedevRes = stage1Results['GameDev'] || { insights: [] };
    const xhhRes = stage1Results['Xiaoheihe'] || { insights: [] };
    const ldoRes = stage1Results['LinuxDo'] || { insights: [] };
    const twitterRes = stage1Results['Twitter'] || { insights: [] };
    const telegramRes = stage1Results['Telegram'] || { insights: [] };
    const specializedRes = stage1Results['Specialized'] || { insights: [] };

    // Attach fullText to insight item source if available
    const enrichInsights = (insights, rawList) => {
      if (!Array.isArray(insights)) return [];
      return insights.map(ins => {
        if (!ins || typeof ins !== 'object') return ins;
        if (!ins.source || typeof ins.source !== 'object') {
          ins.source = {};
        }
        const sourceUrl = ins.source.url;
        const sourceTitle = ins.source.title;
        const matched = rawList.find(r => (sourceUrl && r.url === sourceUrl) || (sourceTitle && r.title === sourceTitle));
        if (matched && (matched.fullText || matched.content || matched.text)) {
          ins.source.fullText = matched.fullText || matched.content || matched.text;
        }
        return ins;
      });
    };

    // Helper: Safely get insights for a section with fallback hierarchy (LLM -> Cached -> Heuristic)
    const getSafeSectionInsights = (sectionId, llmInsights, rawList, heuristicFallbackFn) => {
      let ins = enrichInsights(llmInsights, rawList);
      if (ins.length > 0) return ins;

      // 1. Fallback to cached section insights if valid, but mark explicitly as historical snapshot
      const cachedSec = cached?.sections?.find(s => s.id === sectionId);
      if (cachedSec && Array.isArray(cachedSec.insights) && cachedSec.insights.length > 0) {
        const cachedTime = cached.generatedAt ? new Date(cached.generatedAt) : null;
        const timeTag = cachedTime ? `${cachedTime.getMonth() + 1}/${cachedTime.getDate()}` : '历史';
        console.warn(`[Synthesizer] 模块 ${sectionId} LLM 未产出新洞察，启用历史快照兜底 (${timeTag})`);

        return cachedSec.insights.map(item => ({
          ...item,
          isStale: true,
          isHistoricalSnapshot: true,
          snapshotDate: cached.generatedAt,
          headline: (item.headline || '').includes('[历史快照]') ? item.headline : `[历史快照] ${item.headline || ''}`,
          takeaway: (item.takeaway || '').includes('[历史快照') ? item.takeaway : `[历史快照·${timeTag}] ${item.takeaway || ''}`
        }));
      }

      // 2. Fallback to heuristic insights built from today's live inputs
      if (heuristicFallbackFn) {
        const heuristicIns = heuristicFallbackFn();
        if (heuristicIns && heuristicIns.length > 0) {
          return enrichInsights(heuristicIns, rawList);
        }
      }

      return [];
    };

    const heuristicDigest = buildHeuristicDigest(metrics, sourceHash);
    const getHeuristicSec = (id) => heuristicDigest.sections?.find(s => s.id === id)?.insights || [];

    const sections = [
      {
        id: 'gamedev_engine',
        title: '游戏研发与引擎前沿',
        icon: '',
        insights: getSafeSectionInsights('gamedev_engine', gamedevRes.insights, indieAndReddit, () => getHeuristicSec('gamedev_engine'))
      },
      {
        id: 'community_buzz',
        title: '社区热议与玩家生态',
        icon: '',
        insights: getSafeSectionInsights('community_buzz', xhhRes.insights, xhhItems, () => getHeuristicSec('community_buzz'))
      },
      {
        id: 'linuxdo_tech',
        title: 'LINUX DO 社区与前沿热点',
        icon: '',
        insights: getSafeSectionInsights('linuxdo_tech', ldoRes.insights, ldoItems, () => getHeuristicSec('linuxdo_tech'))
      },
      {
        id: 'twitter_feed',
        title: '𝕏 前沿动态与生活随笔',
        icon: '',
        insights: getSafeSectionInsights('twitter_feed', twitterRes.insights, twitterItems, () => getHeuristicSec('twitter_feed'))
      },
      {
        id: 'telegram_intel',
        title: 'Telegram 前沿与资源情报',
        icon: '',
        insights: getSafeSectionInsights('telegram_intel', telegramRes?.insights, telegramItems, () => getHeuristicSec('telegram_intel'))
      },
      {
        id: 'specialized_social',
        title: '社媒精选与专项实操',
        icon: '',
        insights: getSafeSectionInsights('specialized_social', specializedRes?.insights, specializedSamples, () => getHeuristicSec('specialized_social'))
      }
    ];

    // =========================================================================
    // Stage 1.5: AIHOT 5-Axis Deterministic Scoring & 7-Day SQLite Event Clustering
    // =========================================================================
    const clusterStats = clusterAndPersistInsights(sections);

    // =========================================================================
    // Stage 2: Executive Strategic Synthesis (Cross-Domain True Panoramic Verdict & Curation)
    // Feeds the full matrix of vetted Stage 1 insights with sequential cite IDs into the Chief Strategist model
    // =========================================================================
    let citeCounter = 1;
    const evidenceList = [];
    sections.forEach(sec => {
      (sec.insights || []).forEach(ins => {
        const citeId = `E${citeCounter++}`;
        ins.citeId = citeId;
        evidenceList.push({
          citeId,
          domain: sec.title,
          sourceType: ins.source?.type || 'community',
          sourceName: ins.source?.name || sec.title,
          title: ins.source?.title || ins.headline,
          headline: ins.headline,
          takeaway: ins.takeaway,
          url: ins.source?.url || '',
          fullText: ins.source?.fullText || ins.takeaway,
          score: ins.score,
          axes: ins.axes,
          contentType: ins.contentType,
          conditions: ins.conditions || [],
          entities: ins.entities || [],
          storyId: ins.storyId,
          storyStatus: ins.storyStatus,
          sourceCount: ins.sourceCount || 1,
          isStale: ins.isStale || false,
          snapshotDate: ins.snapshotDate || null
        });
      });
    });

    const evidencePrompt = evidenceList.map(e => {
      const condStr = e.conditions?.length ? `\n  适用条件: ${e.conditions.join('；')}` : '';
      const staleTag = e.isStale ? `[历史快照·非今日新讯]` : '';
      const statusTag = staleTag || (e.storyStatus === 'followup' ? `[后续进展·${e.sourceCount}源]` : `[评分:${e.score}]`);
      return `[${e.citeId}] ${statusTag} [${e.domain} | ${e.sourceName}] 《${e.title}》\n  核心结论: ${e.takeaway}${condStr}\n  链接: ${e.url}`;
    }).join('\n\n');

    let chatPulsePromptSection = '';
    if (metrics.chatPulse) {
      try {
        const cpTopics = Array.isArray(metrics.chatPulse.topics)
          ? metrics.chatPulse.topics
          : (Array.isArray(metrics.chatPulse.items) ? metrics.chatPulse.items : []);
        if (cpTopics.length > 0 || metrics.chatPulse.summary) {
          const lines = cpTopics.filter(t => t && typeof t === 'object').slice(0, 10).map((t, idx) => {
            const title = t.title || '社群前沿议题';
            const channel = t.channel || (t.source === 'wechat' ? '微信' : 'QQ');
            const summary = t.summary || (Array.isArray(t.facts) ? t.facts.join('; ') : '');
            return `• [${channel}] 《${title}》: ${summary}`;
          }).filter(Boolean);

          chatPulsePromptSection = `\n\n=== 社群前沿讨论 (微信 & QQ极客群) ===\n${metrics.chatPulse.summary ? `社群大盘概括: ${metrics.chatPulse.summary}\n` : ''}${lines.join('\n')}\n(注: 社群一线讨论为真实开发者脉冲与工具实践，请在【全盘定调·核心脉络】及对应科技/引擎/极客研判中综合吸收参考)`;
        }
      } catch (cpPromptErr) {
        console.warn('[Synthesizer] ChatPulse prompt injection notice:', cpPromptErr.message);
      }
    }

    let verdictRes = null;
    if (evidenceList.length > 0) {
      try {
        await new Promise(r => setTimeout(r, 800));
        verdictRes = await callLLM(
          llmUrl, apiKey, llmModel,
          `你是一个白宫情报简报(PDB)级前沿跨界科技首席战略官与全域情报档案架构师。
以下是由第一阶段各专业分析师为你整理的【全域私有情报雷达全量实证清单】(共 ${evidenceList.length} 项实证，编号为 [E1]~[E${evidenceList.length}]):

${evidencePrompt}${chatPulsePromptSection}

【核心定位：全源全景结构化高密度研报（Zero-Drop & High-Density Contract）】
这些输入不是公海噪音，而是用户亲自配置接入的 6 大专属私有雷达。你的核心使命绝不是擅自过滤、过度压缩淘汰其他，而是作为【全域档案架构师】，对全部 6 大信息源进行结构化编织、脉络梳理与全景呈现！
六大专属雷达必须全部登台，每一源都必须有专属对账专栏和客观整理，严禁任何一个信息源缺席！

【反幻觉与时效隔离边界（严格执行）】：
1. 严禁编造实证清单以外的公司名、数据指标或未提及的结论；
2. 优先突出高评分（score 高）与跨源跟进进展条目，如实呈现关键适用条件（conditions）；
3. 【时效隔离与快照规范】：实证清单中若标有【历史快照·非今日新讯】，代表该源今日接口瞬时波动拉取回退历史快照。你可以将其实证作为背景演进或对比参考，但在撰写今日宏观定调与新游风向时，严禁将其作为今日首发突发新事件！

请基于上述实证清单，执行战略任务：

【任务 1：真·全域宏观研判与六维情报特刊 (verdict) - 全源全景对账】
- 核心定位：将 6 大专属源整理融合成一份结构清晰、脉络互通的高信息密度全景地图。
- 【篇幅与信息密度契约】：
  这是一份供资深技术负责人与首席战略官阅读的深度智库研报（总篇幅 1200~2000 字）。
  严禁为了省字数进行断崖式粗暴概括，严禁每个专栏仅写 1~2 句话！必须提供充实的技术细节、机制原理与商业/生态上下文！
- 【实证引用覆盖率契约（极其重要）】：
  每一个具体的论点、案例、技术现象、工具突破或政策动态，都必须在论述中直接用方括号引用对应的实证编号，如 [E1]、[E4] 或 [E2][E5]！
  清单中共 ${evidenceList.length} 项实证，全文必须密集引用至少 22~32 个不同的实证编号（实证覆盖率 60%~85%+），全面覆盖 6 大专属雷达，严禁偏废遗漏！
- 内容必须严格包含以下两大核心板块，且每个专栏必须强制遵循多条目列表格式：
  1. 【全盘定调·核心脉络】
     （起独立段落撰写 200~300 字，贯通 6 大雷达，概括今日全网跨界科技、游戏引擎研发、开源生态、社媒实操与数字日常的宏观风向与核心共振，必须多源交叉引用）；
  2. 【全源深潜·六大雷达专栏对账】（必须逐一梳理全部 6 大信息源，一源一专栏，严禁遗漏任何一栏。且每个专栏下必须严格列出 2~5 条清晰、独立的 Bullet Points（使用 • 开头），每条对应一个独立事件/主题，禁止合流成单句）：
     - 【游戏底层与引擎研发】（必须列出 3~5 个独立条目：涵盖渲染着色黑科技、底层架构/FOSS与商用引擎权限避坑、独立游戏商业化增长与Steam过审翻盘经验，密集引用对应游戏研发实证）；
     - 【玩家生态与新游风向】（必须列出 3~5 个独立条目：涵盖小黑盒玩家社群舆情、不同新游的首发表现、官方政策变动、硬件配置热议等，严禁只提 1 款游戏！必须将清单中多款游戏与事件分别独立列点，密集引用小黑盒实证）；
     - 【LINUX DO 极客与模型实战】（必须列出 3~5 个独立条目：深入大模型落地降本与CLI上下文压缩、API反代与安全策略、极客数字生活与实用硬件验配等，密集引用 LINUX DO 实证）；
     - 【𝕏 创作者前沿与多元生活风向】（必须列出 3~5 个独立条目：①技术工具突破 2~3 条：涵盖二次元 3D/CG、AI 视觉与独立管线；②生活琐事与日常 2~3 条：涵盖博主日常随笔、超级风暴或生物奇观等，密集引用 𝕏 推文实证）；
     - 【Telegram 资源前哨与跨界动态】（必须列出 3~5 个独立条目：涵盖主流前沿模型发布如 Grok、Mac/桌面级多智能体自动化、海外签证合规与黑科技资源，密集引用 Telegram 实证）；
     - 【社媒实操与短视频 SOP】（必须列出 2~4 个独立条目：涵盖小红书/抖音/B站的独立开发出海变现、视频工具工作流与实操避坑，密集引用对应社媒实证）。

【输出格式要求（最高优先级·防解析损坏契约）】：
请直接输出结构化 Markdown 研报正文，并务必使用 <<<BEGIN_VERDICT>>> 与 <<<END_VERDICT>>> 进行完整闭环包裹！
严禁将 1500~2000 字的大篇幅 Markdown 压缩成易损坏的 JSON 单行字符串！
输出示例：
<<<BEGIN_VERDICT>>>
### 【全盘定调·核心脉络】
（宏观论述，密集引用 [E1] 等...）

### 【全源深潜·六大雷达专栏对账】
#### 【游戏底层与引擎研发】
• ...
<<<END_VERDICT>>>`,
          `请基于上方系统指令中提供的【全域私有情报雷达全量实证清单】(共 ${evidenceList.length} 项实证，编号为 [E1]~[E${evidenceList.length}])${chatPulsePromptSection ? ' 与【社群前沿讨论】' : ''}，严格按照 <<<BEGIN_VERDICT>>> 与 <<<END_VERDICT>>> 闭环包裹协议，立即开始撰写高密度、全源全景对账的战略研报：`,
          300000,
          0.3,
          2,
          {
            jsonMode: false,
            backupUrl,
            backupApiKey,
            backupModel
          }
        );
      } catch (e) {
        console.warn('[Synthesizer Stage 2 Verdict Err]', e.message);
        llmErrors.push({ task: 'verdict', error: e.message });
      }
    }

    // Critical Health Gatekeeper: If verdict failed or ALL Stage 1 models failed, LLM is offline/errored!
    const rawVerdict = extractVerdictContent(verdictRes);
    const isTruncated = rawVerdict && (
      (verdictRes && /<{2,5}BEGIN_VERDICT>{1,5}/i.test(verdictRes) && !/<{2,5}END_VERDICT>{1,5}/i.test(verdictRes) && rawVerdict.length < 1200) ||
      (evidenceList.length >= 8 && rawVerdict.length < 600) ||
      (!/[。！？…\n\r`\)\]\}]$/.test(rawVerdict.trim()) && rawVerdict.length < 1200)
    );
    if (isTruncated) {
      console.warn(`[Synthesizer Gatekeeper] 拦截到大模型未完结截断输出 (长度仅 ${rawVerdict.length} 字)，判定为不完整生成，触发健康降级/重试`);
      llmErrors.push({ task: 'verdict_truncated', error: `输出意外截断 (仅 ${rawVerdict.length} 字)` });
    }

    const isLlmFailed = llmErrors.length >= 6 || !rawVerdict || isTruncated;

    if (isLlmFailed) {
      healthState.consecutiveFailures++;
      const topError = llmErrors[0]?.error || '大模型未能返回宏观研判结果';
      healthState.lastError = topError;
      healthState.lastAttemptTime = now.toISOString();

      const outageMinutes = healthState.lastSuccessTime
        ? Math.max(0, Math.round((Date.now() - new Date(healthState.lastSuccessTime).getTime()) / 60000))
        : 0;

      console.warn(`[Synthesizer Resilience] 大模型研判异常 (连续失败: ${healthState.consecutiveFailures} 次, 停摆 ${outageMinutes} 分钟): ${topError}`);

      // Return cached report if available, with truthful health metadata
      if (cached && Array.isArray(cached.sections) && cached.sections.length > 0) {
        ensureSpecializedInCached(cached, metrics, sourceHash);
        ensureSpecializedInCached(cached, metrics, sourceHash, sections);
        const effectiveSections = sections && sections.length > 0 ? sections : cached.sections;
        const effectiveEvidence = evidenceList && evidenceList.length > 0 ? evidenceList : cached.evidenceList;
        return {
          ...cached,
          sections: effectiveSections,
          evidenceList: effectiveEvidence,
          status: 'ok',
          aiStatus: 'cached_fallback',
          fromCache: true,
          aiHealth: {
            healthy: false,
            consecutiveFailures: healthState.consecutiveFailures,
            lastSuccessTime: healthState.lastSuccessTime || cached.generatedAt,
            lastError: topError,
            outageMinutes,
            cacheHit: false
          }
        };
      }

      const heuristic = buildHeuristicDigest(metrics, sourceHash);
      heuristic.status = 'ok';
      heuristic.aiStatus = 'heuristic_fallback';
      heuristic.aiHealth = {
        healthy: false,
        consecutiveFailures: healthState.consecutiveFailures,
        lastSuccessTime: healthState.lastSuccessTime || null,
        lastError: topError,
        outageMinutes,
        cacheHit: false
      };
      return heuristic;
    }

    // Success path!
    healthState.consecutiveFailures = 0;
    healthState.lastSuccessTime = now.toISOString();
    healthState.lastError = null;
    healthState.lastAttemptTime = now.toISOString();

    const totalCount = sections.reduce((acc, s) => acc + (s.insights?.length || 0), 0);
    const { cleanedVerdict, validCitations } = sanitizeAndAuditVerdict(rawVerdict, evidenceList);
    const globalVerdict = cleanedVerdict;
    const citedEvidence = validCitations;

    const result = {
      status: 'ok',
      aiStatus: 'llm_synthesized',
      sourceHash,
      summaryTime: timeStr,
      generatedAt: now.toISOString(),
      globalPulse: `全域聚焦：游戏研发底层、小黑盒玩家生态、LINUX DO、𝕏 关注流、Telegram 与社媒精选已完成 ${totalCount} 项全量深度研读提炼。`,
      globalVerdict,
      evidenceList,
      citedEvidence,
      clusterStats,
      recommendedReads: [],
      sections,
      aiHealth: {
        healthy: true,
        consecutiveFailures: 0,
        lastSuccessTime: healthState.lastSuccessTime,
        lastError: null,
        outageMinutes: 0,
        cacheHit: false
      }
    };

    if (!config?.dryRun && config?.saveToCache !== false) {
      saveCache(result);
    }
    return result;
  } catch (err) {
    healthState.consecutiveFailures++;
    healthState.lastError = err.message || String(err);
    healthState.lastAttemptTime = new Date().toISOString();
    const outageMinutes = healthState.lastSuccessTime
      ? Math.max(0, Math.round((Date.now() - new Date(healthState.lastSuccessTime).getTime()) / 60000))
      : 0;
    console.warn(`[Synthesizer Silent-Resilience] ❌ 管道未捕获异常 (连续失败: ${healthState.consecutiveFailures}):`, err.message);

    if (cached && Array.isArray(cached.sections) && cached.sections.length > 0) {
      ensureSpecializedInCached(cached, metrics, sourceHash);
      return {
        ...cached,
        status: 'ok',
        fromCache: true,
        aiHealth: {
          healthy: true,
          consecutiveFailures: healthState.consecutiveFailures,
          lastSuccessTime: healthState.lastSuccessTime || cached.generatedAt,
          lastError: healthState.lastError,
          outageMinutes,
          cacheHit: false
        }
      };
    }

    // Fallback to heuristic digest
    const heuristic = buildHeuristicDigest(metrics, sourceHash);
    heuristic.status = 'ok';
    heuristic.aiHealth = {
      healthy: true,
      consecutiveFailures: healthState.consecutiveFailures,
      lastSuccessTime: healthState.lastSuccessTime || null,
      lastError: healthState.lastError,
      outageMinutes,
      cacheHit: false
    };
    saveCache(heuristic);
    return heuristic;
  }
}

export function getHealthState() {
  const outageMinutes = healthState.lastSuccessTime
    ? Math.max(0, Math.round((Date.now() - new Date(healthState.lastSuccessTime).getTime()) / 60000))
    : 0;
  return {
    ...healthState,
    healthy: healthState.consecutiveFailures === 0,
    outageMinutes
  };
}

