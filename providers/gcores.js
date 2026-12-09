import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { request } from 'undici';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.join(__dirname, '..', 'data');
const CACHE_FILE = path.join(DATA_DIR, 'gcores-cache.json');
const TIMELINES_DIR = path.join(DATA_DIR, 'gcores-timelines');
const TRANSCRIPTS_DIR = path.join(DATA_DIR, 'gcores-transcripts');
const AUDIO_DIR = path.join(DATA_DIR, 'gcores-audio');

const MINER_DIR = 'D:\\Study\\Vue-\\video-subtitle-miner';
const MINER_PYTHON = path.join(MINER_DIR, '.venv', 'Scripts', 'python.exe');

const GCORES_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  'Accept': 'application/vnd.api+json, application/json',
  'Referer': 'https://www.gcores.com/'
};

const activeTranscribeJobs = new Map();

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function loadCache() {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
    }
  } catch (err) {
    console.warn('[GcoresProvider] Read cache failed:', err.message);
  }
  return null;
}

function saveCache(data) {
  try {
    ensureDir(DATA_DIR);
    fs.writeFileSync(CACHE_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[GcoresProvider] Save cache failed:', err.message);
  }
}

/**
 * Extract plain readable text from GCORES Draft.js JSON content
 */
export function extractDraftJsText(rawContent, maxLen = 0) {
  if (!rawContent) return '';
  let text = '';
  try {
    const parsed = typeof rawContent === 'string' ? JSON.parse(rawContent) : rawContent;
    if (parsed && Array.isArray(parsed.blocks)) {
      text = parsed.blocks
        .map(b => (b.text || '').trim())
        .filter(Boolean)
        .join('\n\n');
    }
  } catch (_) {
    text = String(rawContent).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  if (maxLen > 0 && text.length > maxLen) {
    return text.slice(0, maxLen) + '...';
  }
  return text;
}

function formatDuration(seconds) {
  const sec = Number(seconds) || 0;
  if (sec <= 0) return '';
  const mins = Math.round(sec / 60);
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `${h}h${m}m` : `${h}h`;
  }
  return `${mins}分钟`;
}

function formatAtSeconds(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function resolveAudioUrl(mediaAttr = {}) {
  const mediaType = mediaAttr['media-type'] || 'audio';
  const audio = mediaAttr.audio || '';
  if (mediaType === 'protected_audio' || !audio) {
    return { audioUrl: null, isProtected: mediaType === 'protected_audio', mediaType };
  }
  if (audio.startsWith('http://') || audio.startsWith('https://')) {
    return { audioUrl: audio, isProtected: false, mediaType };
  }
  return {
    audioUrl: `https://alioss.gcores.com/uploads/audio/${audio}`,
    isProtected: false,
    mediaType
  };
}

async function fetchJson(url, timeoutMs = 12000) {
  const { statusCode, body } = await request(url, {
    method: 'GET',
    headers: GCORES_HEADERS,
    headersTimeout: timeoutMs,
    bodyTimeout: timeoutMs
  });
  if (statusCode < 200 || statusCode >= 300) {
    throw new Error(`HTTP ${statusCode} for ${url}`);
  }
  return JSON.parse(await body.text());
}

function resolveGcoresCover(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return `https://image.gcores.com/${s.replace(/^\/+/, '')}`;
}

function mapArticle(item, categoriesMap, isNews) {
  const attr = item.attributes || {};
  const catId = item.relationships?.category?.data?.id;
  const category = (catId && categoriesMap[catId]) || (isNews ? '新闻' : '文章');
  const fullText = extractDraftJsText(attr.content, 6000);
  const snippet = (attr.desc || attr.summary || '').trim() || extractDraftJsText(attr.content, 160);
  const cover = resolveGcoresCover(attr.thumb || attr.cover || attr['app-cover']);
  return {
    id: String(item.id),
    title: attr.title || '无标题',
    desc: (attr.desc || '').trim(),
    snippet,
    fullText,
    cover,
    category,
    isNews: Boolean(attr['is-news'] ?? isNews),
    publishedAt: attr['published-at'] || attr['created-at'] || null,
    url: `https://www.gcores.com/articles/${item.id}`,
    source: isNews ? '机核资讯' : '机核文章'
  };
}

function mapRadio(item, categoriesMap, mediasMap) {
  const attr = item.attributes || {};
  const catId = item.relationships?.category?.data?.id;
  const mediaId = item.relationships?.media?.data?.id;
  const category = (catId && categoriesMap[catId]) || 'Gadio';
  const mediaAttr = (mediaId && mediasMap[mediaId]) || {};
  const { audioUrl, isProtected, mediaType } = resolveAudioUrl(mediaAttr);
  const transcriptPath = path.join(TRANSCRIPTS_DIR, `${item.id}.json`);
  const cover = resolveGcoresCover(attr.thumb || attr.cover || attr['app-cover'] || mediaAttr.thumb);
  return {
    id: String(item.id),
    mediaId: mediaId ? String(mediaId) : null,
    title: attr.title || '无标题电台',
    desc: (attr.desc || attr.summary || '').trim(),
    cover,
    category,
    duration: Number(attr.duration || mediaAttr.duration || 0),
    durationLabel: formatDuration(attr.duration || mediaAttr.duration || 0),
    publishedAt: attr['published-at'] || attr['created-at'] || null,
    url: `https://www.gcores.com/radios/${item.id}`,
    audioUrl,
    isProtected,
    mediaType,
    hasTranscript: fs.existsSync(transcriptPath),
    source: '机核电台'
  };
}

/**
 * Fetch GCORES News, Articles, and Radios
 */
export async function fetchGcoresMetrics(config = {}) {
  const startTime = Date.now();
  const newsLimit = config.newsLimit || 20;
  const articlesLimit = config.articlesLimit || 12;
  const radiosLimit = config.radiosLimit || 12;

  const [newsRes, articlesRes, radiosRes, weeklyRes] = await Promise.allSettled([
    fetchJson(`https://www.gcores.com/gapi/v1/articles?page[limit]=${newsLimit}&sort=-published-at&filter[is-news]=1&include=category`),
    fetchJson(`https://www.gcores.com/gapi/v1/articles?page[limit]=${articlesLimit}&sort=-published-at&filter[is-news]=0&include=category`),
    fetchJson(`https://www.gcores.com/gapi/v1/radios?page[limit]=${radiosLimit}&sort=-published-at&include=media,category`),
    fetchJson(`https://www.gcores.com/gapi/v1/categories/45/radios?page[limit]=${config.weeklyLimit || 6}&sort=-published-at&include=media,category`)
  ]);

  const prevCache = loadCache();
  const anyOk = [newsRes, articlesRes, radiosRes, weeklyRes].some(r => r.status === 'fulfilled');

  if (!anyOk) {
    const errMsg = newsRes.reason?.message || radiosRes.reason?.message || '机核接口请求失败';
    if (prevCache) {
      return {
        ...prevCache,
        status: 'stale',
        fromCache: true,
        error: errMsg,
        latencyMs: Date.now() - startTime
      };
    }
    return {
      status: 'error',
      error: errMsg,
      news: [],
      articles: [],
      radios: [],
      weeklyRadios: [],
      latencyMs: Date.now() - startTime
    };
  }

  const buildMap = (included = [], type) => {
    const map = {};
    for (const inc of included) {
      if (inc.type === type) {
        map[inc.id] = type === 'categories' ? (inc.attributes?.name || '') : (inc.attributes || {});
      }
    }
    return map;
  };

  let news = prevCache?.news || [];
  if (newsRes.status === 'fulfilled') {
    const cats = buildMap(newsRes.value.included, 'categories');
    news = (newsRes.value.data || []).map(item => mapArticle(item, cats, true));
  }

  let articles = prevCache?.articles || [];
  if (articlesRes.status === 'fulfilled') {
    const cats = buildMap(articlesRes.value.included, 'categories');
    articles = (articlesRes.value.data || []).map(item => mapArticle(item, cats, false));
  }

  let radios = prevCache?.radios || [];
  if (radiosRes.status === 'fulfilled') {
    const cats = buildMap(radiosRes.value.included, 'categories');
    const medias = buildMap(radiosRes.value.included, 'medias');
    radios = (radiosRes.value.data || []).map(item => mapRadio(item, cats, medias));
  }

  let weeklyRadios = prevCache?.weeklyRadios || [];
  if (weeklyRes.status === 'fulfilled') {
    const cats = buildMap(weeklyRes.value.included, 'categories');
    const medias = buildMap(weeklyRes.value.included, 'medias');
    weeklyRadios = (weeklyRes.value.data || []).map(item => mapRadio(item, cats, medias));
  }

  // Pre-fetch timelines for the latest 核周报 episode (cached on disk, 0 compute) for AI Digest & instant expand
  if (weeklyRadios.length > 0 && weeklyRadios[0].mediaId) {
    try {
      const tlData = await fetchGcoresRadioTimelines(weeklyRadios[0].mediaId);
      const newsChapters = (tlData.timelines || [])
        .filter(t => t.title && !['开场BGM', '欢迎收听', '结尾BGM'].includes(t.title))
        .slice(0, 25)
        .map(t => `[${t.timeLabel}] ${t.title}${t.content ? `: ${t.content.slice(0, 80)}` : ''}`);
      weeklyRadios[0].timelineSummary = newsChapters.join('\n');
      weeklyRadios[0].timelineCount = tlData.count || 0;
    } catch (_) {}
  }

  const allOk = [newsRes, articlesRes, radiosRes, weeklyRes].every(r => r.status === 'fulfilled');
  const result = {
    status: allOk ? 'ok' : 'partial',
    fromCache: false,
    news,
    articles,
    radios,
    weeklyRadios,
    updatedAt: new Date().toISOString(),
    latencyMs: Date.now() - startTime
  };

  saveCache(result);
  return result;
}

/**
 * Fetch full article body (Draft.js extracted text) by article ID
 */
export async function fetchGcoresArticleDetail(articleId) {
  const payload = await fetchJson(`https://www.gcores.com/gapi/v1/articles/${encodeURIComponent(articleId)}?include=category`);
  const item = payload.data;
  const cats = {};
  for (const inc of payload.included || []) {
    if (inc.type === 'categories') cats[inc.id] = inc.attributes?.name || '';
  }
  const attr = item.attributes || {};
  const fullText = extractDraftJsText(attr.content, 0);
  return {
    id: String(item.id),
    title: attr.title || '无标题',
    desc: (attr.desc || '').trim(),
    category: cats[item.relationships?.category?.data?.id] || (attr['is-news'] ? '新闻' : '文章'),
    publishedAt: attr['published-at'] || null,
    url: `https://www.gcores.com/articles/${item.id}`,
    fullText: fullText || attr.desc || ''
  };
}

/**
 * Fetch official GCORES radio timelines JSON (0-compute instant chapter outline)
 */
export async function fetchGcoresRadioTimelines(mediaId) {
  ensureDir(TIMELINES_DIR);
  const cacheFile = path.join(TIMELINES_DIR, `${String(mediaId).replace(/[^a-zA-Z0-9_-]/g, '')}.json`);
  if (fs.existsSync(cacheFile)) {
    try {
      const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf-8'));
      if (Array.isArray(cached.timelines)) return cached;
    } catch (_) {}
  }

  const payload = await fetchJson(`https://www.gcores.com/gapi/v1/medias/${encodeURIComponent(mediaId)}?include=timelines`);
  const timelines = (payload.included || [])
    .filter(x => x.type === 'timelines')
    .map(x => {
      const a = x.attributes || {};
      const at = Number(a.at || 0);
      return {
        id: String(x.id),
        at,
        timeLabel: formatAtSeconds(at),
        title: (a.title || '').trim(),
        content: (a.content || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      };
    })
    .sort((a, b) => a.at - b.at);

  const data = {
    mediaId: String(mediaId),
    count: timelines.length,
    timelines,
    fetchedAt: new Date().toISOString()
  };

  try {
    fs.writeFileSync(cacheFile, JSON.stringify(data, null, 2), 'utf-8');
  } catch (_) {}
  return data;
}

export function getGcoresTranscript(radioId) {
  const safeId = String(radioId).replace(/[^a-zA-Z0-9_-]/g, '');
  const p = path.join(TRANSCRIPTS_DIR, `${safeId}.json`);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf-8'));
  } catch (_) {
    return null;
  }
}

export function getGcoresTranscribeJobStatus(radioId) {
  const safeId = String(radioId);
  const active = activeTranscribeJobs.get(safeId);
  if (active) return active;
  const saved = getGcoresTranscript(safeId);
  if (saved) return { status: 'done', radioId: safeId, data: saved };
  return { status: 'idle', radioId: safeId };
}

async function downloadAudioFile(audioUrl, destPath) {
  const res = await fetch(audioUrl, {
    headers: {
      'User-Agent': GCORES_HEADERS['User-Agent'],
      'Referer': 'https://www.gcores.com/'
    },
    signal: AbortSignal.timeout(300000)
  });
  if (!res.ok) {
    throw new Error(`音频下载失败 (HTTP ${res.status})`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buf);
  return buf.length;
}

async function summarizeTranscriptWithLLM(title, transcriptText, llmConfig = {}) {
  const trimmed = (transcriptText || '').trim();
  if (!trimmed || trimmed.length < 100) return '';
  const url = llmConfig.url || 'http://127.0.0.1:8300/v1/chat/completions';
  const model = llmConfig.model || 'gemini-flash-latest';
  const rawKey = llmConfig.apiKey || 'sk-geminixxxxx';
  const apiKey = rawKey.startsWith('Bearer ') ? rawKey : `Bearer ${rawKey}`;

  const excerpt = trimmed.slice(0, 28000);
  const prompt = `以下是机核电台节目《${title}》的语音转录逐字稿（可能存在少量同音字识别误差）。请提炼一份高信息密度的结构化内容摘要：\n1. 核心议题与结论（3-5条要点）\n2. 值得留意的冷知识、数据或行业观点\n3. 适合继续深挖的关键词\n\n逐字稿：\n${excerpt}`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': apiKey },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.3
      }),
      signal: AbortSignal.timeout(60000)
    });
    if (!res.ok) return '';
    const json = await res.json();
    return json.choices?.[0]?.message?.content?.trim() || '';
  } catch (_) {
    return '';
  }
}

/**
 * Download public GCORES radio audio on-demand and transcribe via local video-subtitle-miner (faster-whisper)
 */
export function startGcoresRadioTranscription(radioId, llmConfig = {}, force = false) {
  const safeId = String(radioId).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!force) {
    const existing = getGcoresTranscript(safeId);
    if (existing) {
      return { status: 'done', radioId: safeId, data: existing };
    }
    const active = activeTranscribeJobs.get(safeId);
    if (active && (active.status === 'downloading' || active.status === 'transcribing' || active.status === 'summarizing')) {
      return active;
    }
  }

  const job = { status: 'downloading', radioId: safeId, stage: '正在获取电台音频地址...', startedAt: new Date().toISOString() };
  activeTranscribeJobs.set(safeId, job);

  (async () => {
    let tempAudioPath = null;
    try {
      const payload = await fetchJson(`https://www.gcores.com/gapi/v1/radios/${encodeURIComponent(safeId)}?include=media,category`);
      const item = payload.data;
      const cats = {};
      const medias = {};
      for (const inc of payload.included || []) {
        if (inc.type === 'categories') cats[inc.id] = inc.attributes?.name || '';
        if (inc.type === 'medias') medias[inc.id] = inc.attributes || {};
      }
      const radio = mapRadio(item, cats, medias);
      if (radio.isProtected || !radio.audioUrl) {
        throw new Error('该期电台为会员专享或非直链音频，无法直接下载（可先查看官方时间轴）');
      }
      if (!fs.existsSync(MINER_PYTHON)) {
        throw new Error(`未找到本地转录环境: ${MINER_PYTHON}`);
      }

      ensureDir(AUDIO_DIR);
      ensureDir(TRANSCRIPTS_DIR);
      const ext = radio.audioUrl.toLowerCase().includes('.m4a') ? '.m4a' : '.mp3';
      tempAudioPath = path.join(AUDIO_DIR, `${safeId}${ext}`);
      const outJsonPath = path.join(TRANSCRIPTS_DIR, `${safeId}.json`);

      job.stage = `正在下载音频 (${radio.durationLabel || 'MP3'})...`;
      await downloadAudioFile(radio.audioUrl, tempAudioPath);

      job.status = 'transcribing';
      job.stage = '正在本地 Faster-Whisper 转录逐字稿...';
      const pyScript = [
        'import sys, json',
        `sys.path.insert(0, ${JSON.stringify(MINER_DIR)})`,
        'import universal_miner',
        `srt, txt = universal_miner.transcribe_audio(${JSON.stringify(tempAudioPath)}, model_name="small", beam_size=1)`,
        `open(${JSON.stringify(outJsonPath + '.tmp')}, "w", encoding="utf-8").write(json.dumps({"srt": srt, "transcript": txt}, ensure_ascii=False))`
      ].join('\n');

      await execFileAsync(MINER_PYTHON, ['-c', pyScript], {
        cwd: MINER_DIR,
        timeout: 1800000,
        windowsHide: true
      });

      const rawResult = JSON.parse(fs.readFileSync(outJsonPath + '.tmp', 'utf-8'));
      try { fs.unlinkSync(outJsonPath + '.tmp'); } catch (_) {}

      job.status = 'summarizing';
      job.stage = '正在提炼节目内容要点...';
      const summary = await summarizeTranscriptWithLLM(radio.title, rawResult.transcript, llmConfig);

      const savedData = {
        radioId: safeId,
        mediaId: radio.mediaId,
        title: radio.title,
        category: radio.category,
        durationLabel: radio.durationLabel,
        url: radio.url,
        transcribedAt: new Date().toISOString(),
        summary,
        transcript: rawResult.transcript || '',
        srt: rawResult.srt || ''
      };
      fs.writeFileSync(outJsonPath, JSON.stringify(savedData, null, 2), 'utf-8');

      // Update cache flag so UI badge reflects transcribed state
      const cache = loadCache();
      if (cache) {
        for (const list of [cache.radios, cache.weeklyRadios]) {
          if (Array.isArray(list)) {
            const hit = list.find(r => r.id === safeId);
            if (hit) hit.hasTranscript = true;
          }
        }
        saveCache(cache);
      }

      activeTranscribeJobs.set(safeId, { status: 'done', radioId: safeId, data: savedData });
    } catch (err) {
      activeTranscribeJobs.set(safeId, { status: 'error', radioId: safeId, error: err.message });
    } finally {
      if (tempAudioPath && fs.existsSync(tempAudioPath)) {
        try { fs.unlinkSync(tempAudioPath); } catch (_) {}
      }
    }
  })();

  return job;
}
