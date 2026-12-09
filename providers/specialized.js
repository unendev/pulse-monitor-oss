import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ProxyAgent, fetch as undiciFetch } from 'undici';
import {
  purgeMockSpecializedItems,
  saveSpecializedItem,
  getSpecializedItems,
  computeWeightedScore
} from '../services/intelStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, '..', 'data');
const MINER_DIR = 'D:\\Study\\Vue-\\video-subtitle-miner';

let isFetchingSpecialized = false;
let lastSpecializedFetchTime = 0;

function cleanHtmlText(str = '') {
  return String(str || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchWithOptionalProxy(url, proxyUrl, options = {}) {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    ...(options.headers || {})
  };
  const timeoutMs = options.timeoutMs || 12000;

  if (proxyUrl) {
    try {
      const agent = new ProxyAgent(proxyUrl);
      const res = await undiciFetch(url, {
        ...options,
        dispatcher: agent,
        headers,
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (res.ok) return res;
    } catch (_) {
      // Fallback to direct fetch below
    }
  }

  return undiciFetch(url, {
    ...options,
    headers,
    signal: AbortSignal.timeout(timeoutMs)
  });
}

/**
 * 1. (Decommissioned) Formerly Chuhaiqu playbooks scraper - completely removed
 */
async function syncChuhaiquPlaybooks() {
  return 0;
}

/**
 * 2. Sync locally mined real transcripts & SOP reports from video-subtitle-miner
 */
function syncLocalMinedTranscripts() {
  let savedCount = 0;
  try {
    if (!fs.existsSync(MINER_DIR)) return 0;
    const dirsToScan = [MINER_DIR, path.join(MINER_DIR, 'past')];
    const fileEntries = [];
    for (const dir of dirsToScan) {
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir)) {
        if (f.endsWith('_transcription.txt')) {
          fileEntries.push({ file: f, fullPath: path.join(dir, f) });
        }
      }
    }

    for (const { file, fullPath } of fileEntries) {
      if (file.startsWith('obs_')) continue; // Skip local OBS recordings without public URLs
      if (/(卧底|老挝|聊骚)/.test(file)) continue; // Skip non-technical social clickbait

      const raw = fs.readFileSync(fullPath, 'utf-8');
      const head = raw.slice(0, 1200);

      // Extract real URL from header
      const urlMatch = head.match(/https?:\/\/(?:www\.)?(?:bilibili\.com\/video\/BV[0-9a-zA-Z]{10}|xiaohongshu\.com\/(?:explore|discovery\/item)\/[0-9a-zA-Z]+|douyin\.com\/video\/\d+)/i);
      if (!urlMatch) continue;
      const url = urlMatch[0].replace(/\/+$/, '');

      // Unconditionally reject forbidden mock/blacklisted URLs
      if (url.includes('BV1qeaJ6YEHr') || url.includes('sample_xhs_note') || url.includes('1780000000000000001')) {
        continue;
      }

      const baseTitle = file
        .replace(/_transcription\.txt$/, '')
        .replace(/\s+p01\s+.*$/, '')
        .trim();

      let platform = 'bilibili';
      if (url.includes('xiaohongshu.com')) platform = 'xiaohongshu';
      else if (url.includes('douyin.com')) platform = 'douyin';

      const authorMatch = head.match(/(?:\*\*作者\*\*|\*\*UP\s*主\*\*|UP主)\s*[:：]\s*([^\n(（]+)/);
      const author = authorMatch
        ? authorMatch[1].replace(/\*\*/g, '').trim()
        : (platform === 'xiaohongshu' ? '小红书实战博主' : (platform === 'douyin' ? '抖音技术博主' : 'B站技术UP主'));

      // Extract structured SOP or summary section if present
      let sopContent = '';
      let summary = '';

      const sopIdx = raw.search(/##\s*(?:🛠️|二、|🔍|【视频核心演示内容分段还原】)/);
      if (sopIdx !== -1) {
        sopContent = raw.slice(sopIdx, sopIdx + 2800).trim();
      }

      const cleanLines = raw
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(l => l.length > 20 && !l.startsWith('#') && !l.startsWith('Source:') && !l.startsWith('Language:') && !l.startsWith('Duration:') && !l.startsWith('- **'));

      summary = (cleanLines[0] || baseTitle).replace(/^\[[\d:,.\->\s]+\]\s*/, '').slice(0, 180);

      const isHighValueSop = Boolean(sopContent) || /(AI|建模|渲染|引擎|开源|副业|拉新|小县城|赚钱|创业|Codex|Agent|Qwen|獨遊|独游)/i.test(baseTitle);
      const axes = isHighValueSop
        ? { sig: 9, nov: 8, cred: 9, reson: 9, act: 9 }
        : { sig: 7, nov: 7, cred: 8, reson: 8, act: 7 };
      const { score } = computeWeightedScore(isHighValueSop ? 'tutorial_explainer' : 'opinion_analysis', axes, baseTitle);

      // Check for manifest file to read Level 1 comments & Level 2 keyframes
      let topComments = [];
      let keyframes = [];
      const itemDir = path.dirname(fullPath);
      const manifestPath = path.join(itemDir, `${baseTitle}_manifest.json`);
      if (fs.existsSync(manifestPath)) {
        try {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
          if (Array.isArray(manifest.comments) && manifest.comments.length > 0) {
            topComments = manifest.comments;
          }
          if (Array.isArray(manifest.keyframes) && manifest.keyframes.length > 0) {
            keyframes = manifest.keyframes;
          }
        } catch (_) {}
      }

      saveSpecializedItem({
        stream_type: isHighValueSop ? (sopContent ? 'curated' : 'specialized') : 'general',
        platform,
        source_name: `${platform === 'xiaohongshu' ? '小红书' : (platform === 'douyin' ? '抖音' : 'B站')} · ${author}`,
        author,
        title: baseTitle,
        summary,
        content: raw.slice(0, 2000),
        url,
        score: isHighValueSop ? Math.max(score, 88) : score,
        axes,
        sop_content: sopContent,
        top_comments: topComments,
        keyframes: keyframes,
        is_transcribed: 1,
        transcription_text: raw.slice(0, 8000)
      });
      savedCount++;
    }
  } catch (err) {
    console.warn('[SpecializedProvider] syncLocalMinedTranscripts warning:', err.message);
  }
  return savedCount;
}

/**
 * 3. Fetch real Bilibili videos via public search HTML + official view API & popular API
 */
async function syncBilibiliStreams(proxyUrl) {
  let savedCount = 0;
  try {
    const searchKeywords = [
      '独立开发 出海 SaaS',
      'Godot 独立游戏 教程',
      'AI 工作流 实战 SOP'
    ];
    const discoveredBvids = new Set();

    for (const kw of searchKeywords) {
      try {
        const searchUrl = `https://search.bilibili.com/all?keyword=${encodeURIComponent(kw)}`;
        const res = await undiciFetch(searchUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36',
            'Referer': 'https://www.bilibili.com/'
          },
          signal: AbortSignal.timeout(10000)
        });
        if (res.ok) {
          const html = await res.text();
          const bvs = html.match(/BV[0-9a-zA-Z]{10}/g) || [];
          bvs.slice(0, 3).forEach(bv => discoveredBvids.add(bv));
        }
      } catch (_) {}
    }

    // Fetch video details from official Bilibili view API
    const bvidList = Array.from(discoveredBvids).slice(0, 7);
    const detailResults = await Promise.allSettled(
      bvidList.map(async (bvid) => {
        const apiRes = await undiciFetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            'Referer': 'https://www.bilibili.com/'
          },
          signal: AbortSignal.timeout(8000)
        });
        const json = await apiRes.json();
        if (json.code === 0 && json.data) return json.data;
        return null;
      })
    );

    for (const r of detailResults) {
      if (r.status !== 'fulfilled' || !r.value) continue;
      const v = r.value;
      const title = String(v.title || '').trim();
      if (!title) continue;
      const author = v.owner?.name || 'B站UP主';
      const desc = String(v.desc || '').replace(/\s+/g, ' ').trim();
      const views = v.stat?.view || 0;
      const likes = v.stat?.like || 0;
      const summary = desc && desc !== '-'
        ? `${desc.slice(0, 150)} (播放 ${views.toLocaleString()} · 点赞 ${likes.toLocaleString()})`
        : `UP主 ${author} 分享的实战技术视频 · 播放 ${views.toLocaleString()} · 点赞 ${likes.toLocaleString()}`;

      const isSpecialized = /(出海|独立开发|SaaS|教程|实战|工作流|Godot|Unity|UE|架构|开源|赚钱|变现|SOP|Shader)/i.test(title + ' ' + desc);
      const axes = isSpecialized
        ? { sig: 8, nov: 8, cred: 8, reson: 8, act: 9 }
        : { sig: 7, nov: 7, cred: 7, reson: 8, act: 7 };
      const { score } = computeWeightedScore(isSpecialized ? 'tutorial_explainer' : 'creator_daily', axes, title + ' ' + summary);

      // Level 1: 拉取官方高赞评论与作者置顶回复 (零计算秒级落盘)
      let topComments = [];
      if (v.aid) {
        try {
          const repRes = await undiciFetch(`https://api.bilibili.com/x/v2/reply?type=1&oid=${v.aid}&sort=2&pn=1&ps=10`, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
              'Referer': 'https://www.bilibili.com/'
            },
            signal: AbortSignal.timeout(5000)
          });
          const repJson = await repRes.json();
          const replies = (repJson.data?.replies || []);
          const topUpper = (repJson.data?.top?.upper);
          if (topUpper) {
            topComments.push({
              author: topUpper.member?.uname || 'UP主',
              content: topUpper.content?.message || '',
              like: topUpper.like || 0,
              is_pinned: true,
              sub_comments: []
            });
          }
          for (const rep of replies.slice(0, 8)) {
            topComments.push({
              author: rep.member?.uname || '网友',
              content: rep.content?.message || '',
              like: rep.like || 0,
              is_pinned: false,
              sub_comments: (rep.replies || []).slice(0, 2).map(s => ({
                author: s.member?.uname || '网友',
                content: s.content?.message || '',
                like: s.like || 0
              }))
            });
          }
        } catch (_) {}
      }

      saveSpecializedItem({
        stream_type: isSpecialized ? 'specialized' : 'general',
        platform: 'bilibili',
        source_name: `B站 · ${author}`,
        author,
        title,
        summary,
        content: desc,
        url: `https://www.bilibili.com/video/${v.bvid}`,
        cover_url: v.pic || '',
        top_comments: topComments,
        score: isSpecialized ? Math.max(score, 84) : score,
        axes
      });
      savedCount++;
    }

    // Also pull general Bilibili popular tech/general feed items for the 3-tier general stream
    try {
      const popRes = await undiciFetch('https://api.bilibili.com/x/web-interface/popular?ps=12&pn=1', {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Referer': 'https://www.bilibili.com/'
        },
        signal: AbortSignal.timeout(8000)
      });
      const popJson = await popRes.json();
      const popList = popJson?.data?.list || [];
      for (const v of popList.slice(0, 6)) {
        if (!v.bvid || !v.title) continue;
        const author = v.owner?.name || 'B站UP主';
        const summary = (v.rcmd_reason?.content ? `[${v.rcmd_reason.content}] ` : '') +
          (v.desc && v.desc !== '-' ? v.desc.replace(/\s+/g, ' ').slice(0, 120) : `播放 ${(v.stat?.view || 0).toLocaleString()} · 点赞 ${(v.stat?.like || 0).toLocaleString()}`);
        saveSpecializedItem({
          stream_type: 'general',
          platform: 'bilibili',
          source_name: `B站热门 · ${author}`,
          author,
          title: v.title,
          summary,
          url: `https://www.bilibili.com/video/${v.bvid}`,
          cover_url: v.pic || '',
          score: 75,
          axes: { sig: 7, nov: 7, cred: 7, reson: 9, act: 6 }
        });
        savedCount++;
      }
    } catch (_) {}
  } catch (err) {
    console.warn('[SpecializedProvider] syncBilibiliStreams warning:', err.message);
  }
  return savedCount;
}

/**
 * 4. Douyin sync stub: Public hot search topics deprecated to prevent fake search entries.
 * Real creator videos are continuously ingested via Chrome Companion / CDP into /api/intel/ingest-social.
 */
async function syncDouyinStreams() {
  return 0;
}

/**
 * 5. Cross-filter high-actionability playbooks from local live caches (X, LinuxDo, Gamedev, Telegram)
 */
function syncHighValueFromLiveCaches() {
  let savedCount = 0;
  const highValueRegex = /(出海|独立开发|商业化|变现|Stripe|SaaS|工作流|Godot|Shader|教程|实战|SOP|开源|流水|退款|独立游戏|Agent|MCP|密码库|自托管)/i;

  // 5a. Twitter Cache
  try {
    const twPath = path.join(DATA_DIR, 'twitter-cache.json');
    if (fs.existsSync(twPath)) {
      const twData = JSON.parse(fs.readFileSync(twPath, 'utf-8'));
      for (const t of (twData.tweets || [])) {
        if (!t.url || !t.content || !t.url.startsWith('http')) continue;
        if (highValueRegex.test(t.content) && t.username?.toLowerCase() !== 'chuhaiqu') {
          const cleanTitle = t.content.replace(/\s+/g, ' ').slice(0, 68);
          saveSpecializedItem({
            stream_type: 'specialized',
            platform: 'twitter',
            source_name: `𝕏 · ${t.authorName || t.username}`,
            author: `@${t.username}`,
            title: cleanTitle,
            summary: t.content.slice(0, 220),
            url: t.url,
            cover_url: t.images?.[0] || '',
            score: 85,
            axes: { sig: 8, nov: 8, cred: 8, reson: 8, act: 8 }
          });
          savedCount++;
        }
      }
    }
  } catch (_) {}

  // 5b. Gamedev Cache (IndieNova / Reddit high-value postmortems & revenue breakdowns)
  try {
    const gdPath = path.join(DATA_DIR, 'gamedev-cache.json');
    if (fs.existsSync(gdPath)) {
      const gdData = JSON.parse(fs.readFileSync(gdPath, 'utf-8'));
      const articles = (gdData.articles || []).filter(a => a.url && a.url.startsWith('http') && highValueRegex.test(`${a.title} ${a.summary || ''}`));
      for (const a of articles.slice(0, 4)) {
        const isReddit = (a.source || '').toLowerCase().includes('reddit');
        saveSpecializedItem({
          stream_type: 'specialized',
          platform: isReddit ? 'reddit' : 'indienova',
          source_name: a.source || 'IndieNova',
          author: a.author || a.source || '独立开发者',
          title: a.title,
          summary: (a.summary || a.title).slice(0, 220),
          url: a.url,
          score: 87,
          axes: { sig: 9, nov: 8, cred: 9, reson: 8, act: 9 }
        });
        savedCount++;
      }
    }
  } catch (_) {}

  // 5c. Telegram Cache (Practical self-hosted tools & overseas compliance)
  try {
    const tgPath = path.join(DATA_DIR, 'telegram-cache.json');
    if (fs.existsSync(tgPath)) {
      const tgData = JSON.parse(fs.readFileSync(tgPath, 'utf-8'));
      const msgs = (tgData.messages || []).filter(m => m.url && m.url.startsWith('http') && highValueRegex.test(m.text || ''));
      for (const m of msgs.slice(0, 4)) {
        const firstLine = (m.text || '').split('\n')[0].slice(0, 64);
        saveSpecializedItem({
          stream_type: 'specialized',
          platform: 'telegram',
          source_name: `TG · ${m.channelTitle || m.channelUsername}`,
          author: m.channelTitle || m.channelUsername,
          title: firstLine || 'Telegram 极客实操分享',
          summary: (m.text || '').slice(0, 220),
          url: m.url,
          score: 84,
          axes: { sig: 8, nov: 8, cred: 8, reson: 8, act: 8 }
        });
        savedCount++;
      }
    }
  } catch (_) {}

  // 5d. LinuxDo Cache (High-value open-source deployment, AI reverse-engineering & workflows)
  try {
    const ldPath = path.join(DATA_DIR, 'linuxdo-cache.json');
    if (fs.existsSync(ldPath)) {
      const ldData = JSON.parse(fs.readFileSync(ldPath, 'utf-8'));
      const topics = (ldData.topics || []).filter(
        t => t.url && t.url.startsWith('http') && highValueRegex.test(`${t.title || ''} ${t.fullText || ''}`)
      );
      for (const t of topics.slice(0, 4)) {
        saveSpecializedItem({
          stream_type: 'specialized',
          platform: 'linuxdo',
          source_name: `LINUX DO · ${t.category || '技术'}`,
          author: t.author || '社区佬友',
          title: t.title,
          summary: (t.fullText || t.title || '').replace(/\s+/g, ' ').slice(0, 220),
          url: t.url,
          score: 84,
          axes: { sig: 8, nov: 8, cred: 8, reson: 8, act: 8 }
        });
        savedCount++;
      }
    }
  } catch (_) {}

  return savedCount;
}

/**
 * Main entrypoint for fetching and refreshing specialized & social stream intelligence
 */
export async function fetchSpecializedMetrics(config = {}, proxyUrl = null, { force = false } = {}) {
  purgeMockSpecializedItems();

  const now = Date.now();
  const existingSpec = getSpecializedItems({ stream_type: 'specialized', limit: 40 });
  const existingGen = getSpecializedItems({ stream_type: 'general', limit: 40 });

  if (!force && !isFetchingSpecialized && existingSpec.length >= 6 && existingGen.length >= 4 && (now - lastSpecializedFetchTime < 10 * 60 * 1000)) {
    return {
      status: 'ok',
      specializedCount: existingSpec.length,
      generalCount: existingGen.length,
      items: existingSpec,
      generalItems: existingGen
    };
  }

  if (isFetchingSpecialized) {
    return {
      status: 'ok',
      specializedCount: existingSpec.length,
      generalCount: existingGen.length,
      items: existingSpec,
      generalItems: existingGen
    };
  }

  isFetchingSpecialized = true;
  try {
    // 1. Always sync local mined real transcripts & live cache high-value items immediately
    syncLocalMinedTranscripts();
    syncHighValueFromLiveCaches();

    // 2. Fetch live Bilibili videos and Douyin hot/topic videos
    await syncBilibiliStreams(proxyUrl);
    await syncDouyinStreams();

    lastSpecializedFetchTime = Date.now();
  } catch (err) {
    console.warn('[SpecializedProvider] fetchSpecializedMetrics error:', err.message);
  } finally {
    isFetchingSpecialized = false;
  }

  const specializedItems = getSpecializedItems({ stream_type: 'specialized', limit: 40 });
  const generalItems = getSpecializedItems({ stream_type: 'general', limit: 40 });
  const curatedItems = getSpecializedItems({ stream_type: 'curated', limit: 40 });

  return {
    status: 'ok',
    specializedCount: specializedItems.length,
    generalCount: generalItems.length,
    curatedCount: curatedItems.length,
    items: specializedItems,
    generalItems,
    updatedAt: new Date().toISOString()
  };
}
