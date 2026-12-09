import express from 'express';
import { Readable } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const router = express.Router();

const BILIBILI_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const THEATER_SOURCES = [
  {
    bvid: 'BV1WxkxBSE5S',
    category: 'anecdote',
    categoryLabel: '人物轶事',
    seriesTitle: '重返未来1999 人物轶事 放映篇'
  },
  {
    bvid: 'BV17HqzBwEbg',
    category: 'event',
    categoryLabel: '活动剧情',
    seriesTitle: '重返未来1999活动剧情'
  }
];

const CACHE_FILE_PATH = path.resolve(__dirname, '..', 'data', 'theater_cache.json');
const SESSION_FILE_PATH = path.resolve(__dirname, '..', 'data', 'bilibili_session.json');
const CATALOG_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour memory TTL
const PLAYURL_CACHE_TTL_MS = 30 * 60 * 1000; // 30 mins playurl TTL
const DASH_CACHE_TTL_MS = 30 * 60 * 1000;    // 30 mins DASH playurl TTL

let catalogMemoryCache = null;
let catalogLastFetchTime = 0;
const streamUrlCache = new Map(); // key -> { url, expireAt }
const dashCache = new Map();      // key -> { data, expireAt }
const mpdCache = new Map();       // key -> { xml, expireAt }
const inflightDashPromises = new Map(); // key -> Promise

function formatDuration(sec) {
  if (!sec || isNaN(sec)) return '00:00';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(rest).padStart(2, '0');
  if (h > 0) {
    const hh = String(h).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

/**
 * Load saved Bilibili session from disk
 */
function loadSession() {
  try {
    if (fs.existsSync(SESSION_FILE_PATH)) {
      const raw = fs.readFileSync(SESSION_FILE_PATH, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && (parsed.cookie || parsed.SESSDATA)) {
        if (!parsed.cookie && parsed.SESSDATA) {
          const parts = [`SESSDATA=${parsed.SESSDATA}`];
          if (parsed.bili_jct) parts.push(`bili_jct=${parsed.bili_jct}`);
          if (parsed.DedeUserID) parts.push(`DedeUserID=${parsed.DedeUserID}`);
          if (parsed.DedeUserID__ckMd5) parts.push(`DedeUserID__ckMd5=${parsed.DedeUserID__ckMd5}`);
          parsed.cookie = parts.join('; ');
        }
        return parsed;
      }
    }
  } catch (err) {
    console.warn('[Theater Auth] 读取会话凭证异常:', err.message);
  }
  return null;
}

/**
 * Save Bilibili session to disk
 */
function saveSession(sessionData) {
  try {
    const dataDir = path.dirname(SESSION_FILE_PATH);
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    fs.writeFileSync(SESSION_FILE_PATH, JSON.stringify(sessionData, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Theater Auth] 保存会话凭证异常:', err.message);
  }
}

/**
 * Remove saved Bilibili session from disk
 */
function clearSession() {
  try {
    if (fs.existsSync(SESSION_FILE_PATH)) {
      fs.unlinkSync(SESSION_FILE_PATH);
    }
  } catch (err) {
    console.warn('[Theater Auth] 清理会话凭证异常:', err.message);
  }
}

/**
 * Verify session validity via Bilibili nav API
 */
async function verifyBilibiliSession(cookie) {
  if (!cookie) return { valid: false, message: '凭证为空' };
  try {
    const res = await fetch('https://api.bilibili.com/x/web-interface/nav', {
      headers: {
        'User-Agent': BILIBILI_UA,
        'Referer': 'https://www.bilibili.com/',
        'Cookie': cookie
      }
    });
    const json = await res.json();
    if (json.code === 0 && json.data && json.data.isLogin) {
      const isVip = Boolean(json.data.vipStatus === 1 || json.data.vip?.status === 1);
      return {
        valid: true,
        uname: json.data.uname || '',
        face: json.data.face || '',
        mid: json.data.mid || '',
        isVip,
        vipLabel: json.data.vip?.label?.text || (isVip ? '大会员' : ''),
        maxQuality: isVip ? '1080P60' : '1080P',
        targetQn: isVip ? 116 : 80
      };
    }
    return {
      valid: false,
      code: json.code,
      message: json.message || '未登录或凭证已失效'
    };
  } catch (err) {
    return {
      valid: false,
      networkError: true,
      message: err.message
    };
  }
}

/**
 * Parse cookies from poll response headers and redirect URL
 */
function parseCookiesFromPoll(pollUrl, setCookies) {
  const map = {};

  if (Array.isArray(setCookies)) {
    for (const raw of setCookies) {
      const item = raw.split(';')[0].trim();
      const eqIdx = item.indexOf('=');
      if (eqIdx > 0) {
        const k = item.slice(0, eqIdx).trim();
        const v = item.slice(eqIdx + 1).trim();
        if (k && v) map[k] = v;
      }
    }
  }

  if (pollUrl) {
    try {
      const u = new URL(pollUrl);
      for (const [k, v] of u.searchParams.entries()) {
        if (['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid'].includes(k)) {
          if (!map[k]) map[k] = v;
        }
      }
    } catch (_) {}
  }

  const parts = [];
  for (const [k, v] of Object.entries(map)) {
    parts.push(`${k}=${v}`);
  }

  return {
    map,
    cookieString: parts.join('; ')
  };
}

/**
 * Load offline disk fallback if available
 */
function loadDiskCache() {
  try {
    if (fs.existsSync(CACHE_FILE_PATH)) {
      const raw = fs.readFileSync(CACHE_FILE_PATH, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch (err) {
    console.warn('[Theater] 磁盘回退缓存读取失败:', err.message);
  }
  return null;
}

/**
 * Save catalog items to disk
 */
function saveDiskCache(items) {
  try {
    const dataDir = path.dirname(CACHE_FILE_PATH);
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    fs.writeFileSync(CACHE_FILE_PATH, JSON.stringify(items, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Theater] 磁盘缓存写入警告:', err.message);
  }
}

/**
 * Pull and merge catalog for both BV collections
 */
async function fetchCatalog(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && catalogMemoryCache && (now - catalogLastFetchTime < CATALOG_CACHE_TTL_MS)) {
    return catalogMemoryCache;
  }

  try {
    const sourcePromises = THEATER_SOURCES.map(async (src) => {
      const apiUrl = `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(src.bvid)}`;
      const res = await fetch(apiUrl, {
        headers: {
          'User-Agent': BILIBILI_UA,
          'Referer': `https://www.bilibili.com/video/${src.bvid}`
        }
      });
      const json = await res.json();
      if (json.code !== 0 || !json.data || !Array.isArray(json.data.pages)) {
        throw new Error(`Bilibili API 错误 (${src.bvid}): ${json.message || '无法获取分P列表'}`);
      }

      return json.data.pages.map((p, idx) => ({
        id: `${src.bvid}_${p.page}`,
        bvid: src.bvid,
        cid: p.cid,
        page: p.page,
        indexInSeries: idx + 1,
        title: p.part || `第${p.page}折`,
        duration: p.duration || 0,
        durationFormatted: formatDuration(p.duration || 0),
        category: src.category,
        categoryLabel: src.categoryLabel,
        seriesTitle: src.seriesTitle,
        firstFrame: p.first_frame || '',
        dimension: p.dimension || { width: 1920, height: 1080 }
      }));
    });

    const nested = await Promise.all(sourcePromises);
    const combined = nested.flat().map((item, idx) => ({
      ...item,
      order: idx + 1
    }));

    if (combined.length > 0) {
      catalogMemoryCache = combined;
      catalogLastFetchTime = now;
      saveDiskCache(combined);
      return combined;
    }
  } catch (err) {
    console.error('[Theater] 拉取 B 站剧集目录异常:', err.message);
  }

  if (catalogMemoryCache && catalogMemoryCache.length > 0) {
    return catalogMemoryCache;
  }

  const diskData = loadDiskCache();
  if (diskData && diskData.length > 0) {
    catalogMemoryCache = diskData;
    catalogLastFetchTime = now;
    return diskData;
  }

  return [];
}

/**
 * Retrieve playable progressive MP4 stream URL from Bilibili playurl API (Fallback)
 */
async function getPlayUrl(bvid, cid, qn = 64) {
  const session = loadSession();
  let requestedQn = parseInt(qn, 10) || 64;
  let effectiveQn = requestedQn;
  const hasValidAuth = Boolean(session && session.cookie);

  if (hasValidAuth) {
    if (requestedQn <= 64) {
      effectiveQn = session.isVip ? 116 : 80;
    }
  }

  const authTag = hasValidAuth ? (session.isVip ? 'vip' : 'auth') : 'guest';
  const cacheKey = `${bvid}_${cid}_${effectiveQn}_${authTag}`;
  const now = Date.now();
  if (streamUrlCache.has(cacheKey)) {
    const item = streamUrlCache.get(cacheKey);
    if (item.expireAt > now) {
      return item.url;
    }
    streamUrlCache.delete(cacheKey);
  }

  const playUrlApi = `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}&qn=${effectiveQn}&fnval=0&fnver=0&fourk=1`;
  const headers = {
    'User-Agent': BILIBILI_UA,
    'Referer': `https://www.bilibili.com/video/${bvid}`
  };
  if (hasValidAuth && session.cookie) {
    headers['Cookie'] = session.cookie;
  }

  const res = await fetch(playUrlApi, { headers });
  const json = await res.json();
  if (json.code !== 0 || !json.data || !json.data.durl || !json.data.durl[0]?.url) {
    throw new Error(json.message || `未能解析视频直链 (code=${json.code})`);
  }

  const videoUrl = json.data.durl[0].url;
  streamUrlCache.set(cacheKey, {
    url: videoUrl,
    expireAt: now + PLAYURL_CACHE_TTL_MS
  });
  return videoUrl;
}

/**
 * Fetch and cache DASH playurl data from Bilibili (fnval=16)
 */
async function getDashData(bvid, cid, qn = 64, forceRefresh = false) {
  const session = loadSession();
  let requestedQn = parseInt(qn, 10) || 64;
  let effectiveQn = requestedQn;
  const hasValidAuth = Boolean(session && session.cookie);

  if (hasValidAuth) {
    if (requestedQn <= 64) {
      effectiveQn = session.isVip ? 116 : 80;
    }
  }

  const authTag = hasValidAuth ? (session.isVip ? 'vip' : 'auth') : 'guest';
  const cacheKey = `${bvid}_${cid}_${effectiveQn}_${authTag}`;
  const now = Date.now();

  if (!forceRefresh && dashCache.has(cacheKey)) {
    const item = dashCache.get(cacheKey);
    if (item.expireAt > now) {
      return item.data;
    }
    dashCache.delete(cacheKey);
  }

  // 并发请求去重 (防止多切片同时触发 403 时瞬时打垮 B 站 playurl 接口)
  const inflightKey = `${cacheKey}_${forceRefresh}`;
  if (inflightDashPromises.has(inflightKey)) {
    return inflightDashPromises.get(inflightKey);
  }

  const fetchPromise = (async () => {
    const playUrlApi = `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}&qn=${effectiveQn}&fnval=16&fnver=0&fourk=1`;
    const headers = {
      'User-Agent': BILIBILI_UA,
      'Referer': `https://www.bilibili.com/video/${bvid}`
    };
    if (hasValidAuth && session.cookie) {
      headers['Cookie'] = session.cookie;
    }

    const res = await fetch(playUrlApi, { headers });
    const json = await res.json();
    if (json.code !== 0 || !json.data || !json.data.dash) {
      throw new Error(json.message || `未能解析 DASH 流媒体分流 (code=${json.code})`);
    }

    const dash = json.data.dash;
    dashCache.set(cacheKey, {
      data: dash,
      expireAt: Date.now() + DASH_CACHE_TTL_MS
    });

    if (forceRefresh) {
      mpdCache.delete(cacheKey);
    }

    return dash;
  })().finally(() => {
    inflightDashPromises.delete(inflightKey);
  });

  inflightDashPromises.set(inflightKey, fetchPromise);
  return fetchPromise;
}

/**
 * Generate standard ISO/IEC 23009-1 DASH on-demand MPD XML
 */
function buildMpdXml(dash, bvid, cid) {
  const duration = (dash.duration && !isNaN(dash.duration)) ? dash.duration : 0;
  const minBuffer = (dash.minBufferTime && !isNaN(dash.minBufferTime)) ? dash.minBufferTime : 1.5;

  // 严格过滤出有效切片索引的视频轨道
  const validVideos = (dash.video || [])
    .filter(v => v.SegmentBase && v.SegmentBase.Initialization && v.SegmentBase.indexRange);

  // 按画质/带宽降序排列
  const descVideos = validVideos.slice().sort((a, b) => (b.bandwidth || b.id || 0) - (a.bandwidth || a.id || 0));
  const maxQnId = descVideos.length > 0 ? (descVideos[0].id || 0) : 0;

  // 刚性质量门禁：当存在 1080P/720P 时，彻底斩断 360P/480P，杜绝 dash.js 播放器自适应回退到低清马赛克
  let finalVideos = descVideos;
  if (maxQnId >= 80) {
    // 锁定 1080P 及以上轨道
    finalVideos = descVideos.filter(v => (v.id || 0) >= 80);
  } else if (maxQnId >= 64) {
    // 锁定 720P 轨道
    finalVideos = descVideos.filter(v => (v.id || 0) >= 64);
  }
  if (finalVideos.length === 0) {
    finalVideos = descVideos.slice(0, 1);
  }

  const videoReps = finalVideos
    .map(v => {
      const rawUrl = v.baseUrl || v.base_url || (v.backupUrl && v.backupUrl[0]) || '';
      const segUrl = `/api/theater/segment?bvid=${encodeURIComponent(bvid)}&amp;cid=${encodeURIComponent(cid)}&amp;type=video&amp;id=${encodeURIComponent(v.id)}&amp;url=${encodeURIComponent(rawUrl)}`;
      const frameRate = v.frameRate ? ` frameRate="${v.frameRate}"` : '';
      const width = v.width ? ` width="${v.width}"` : '';
      const height = v.height ? ` height="${v.height}"` : '';
      const codecs = v.codecs || 'avc1.640032';

      return `      <Representation id="${v.id}" bandwidth="${v.bandwidth || 2000000}"${width}${height}${frameRate} codecs="${codecs}">
        <BaseURL>${segUrl}</BaseURL>
        <SegmentBase indexRange="${v.SegmentBase.indexRange}">
          <Initialization range="${v.SegmentBase.Initialization}"/>
        </SegmentBase>
      </Representation>`;
    }).join('\n');

  // 音频仅保留最高品质声轨 (192k 原声)
  const validAudios = (dash.audio || [])
    .filter(a => a.SegmentBase && a.SegmentBase.Initialization && a.SegmentBase.indexRange);
  const maxAudioBandwidth = Math.max(...validAudios.map(a => a.bandwidth || 0), 0);
  const topAudios = validAudios.filter(a => (a.bandwidth || 0) >= maxAudioBandwidth);
  const finalAudios = topAudios.length > 0 ? topAudios : validAudios.slice(0, 1);

  const audioReps = finalAudios
    .map(a => {
      const rawUrl = a.baseUrl || a.base_url || (a.backupUrl && a.backupUrl[0]) || '';
      const segUrl = `/api/theater/segment?bvid=${encodeURIComponent(bvid)}&amp;cid=${encodeURIComponent(cid)}&amp;type=audio&amp;id=${encodeURIComponent(a.id)}&amp;url=${encodeURIComponent(rawUrl)}`;
      const codecs = a.codecs || 'mp4a.40.2';

      return `      <Representation id="${a.id}" bandwidth="${a.bandwidth || 192000}" codecs="${codecs}">
        <BaseURL>${segUrl}</BaseURL>
        <SegmentBase indexRange="${a.SegmentBase.indexRange}">
          <Initialization range="${a.SegmentBase.Initialization}"/>
        </SegmentBase>
      </Representation>`;
    }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"
     profiles="urn:mpeg:dash:profile:isoff-on-demand:2011"
     type="static"
     mediaPresentationDuration="PT${duration}S"
     minBufferTime="PT${minBuffer}S">
  <Period id="0" duration="PT${duration}S">
    <AdaptationSet id="0" contentType="video" mimeType="video/mp4" subsegmentAlignment="true" subsegmentStartsWithSAP="1">
${videoReps}
    </AdaptationSet>
    <AdaptationSet id="1" contentType="audio" mimeType="audio/mp4" subsegmentAlignment="true" subsegmentStartsWithSAP="1">
${audioReps}
    </AdaptationSet>
  </Period>
</MPD>`;
}

/**
 * GET /api/theater/catalog
 * 获取 1999 白噪音放映厅完整 68 集元数据清单
 */
router.get('/catalog', async (req, res) => {
  try {
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const category = req.query.category; // 'all' | 'anecdote' | 'event'

    const fullCatalog = await fetchCatalog(forceRefresh);

    const anecdoteCount = fullCatalog.filter(i => i.category === 'anecdote').length;
    const eventCount = fullCatalog.filter(i => i.category === 'event').length;

    let filtered = fullCatalog;
    if (category && category !== 'all') {
      filtered = fullCatalog.filter(i => i.category === category);
    }

    res.json({
      code: 0,
      message: 'success',
      total: filtered.length,
      counts: {
        all: fullCatalog.length,
        anecdote: anecdoteCount,
        event: eventCount
      },
      data: filtered
    });
  } catch (err) {
    console.error('[Theater] 获取目录失败:', err.message);
    res.status(500).json({
      code: -1,
      error: '获取放映厅剧集清单失败',
      details: err.message
    });
  }
});

/**
 * GET /api/theater/auth/qrcode
 * 获取 B 站官方原生登录二维码与 qrcode_key
 */
router.get('/auth/qrcode', async (req, res) => {
  try {
    const apiUrl = 'https://passport.bilibili.com/x/passport-login/web/qrcode/generate';
    const response = await fetch(apiUrl, {
      headers: {
        'User-Agent': BILIBILI_UA,
        'Referer': 'https://www.bilibili.com/'
      }
    });
    const json = await response.json();
    if (json.code !== 0 || !json.data || !json.data.url) {
      throw new Error(json.message || '获取二维码失败');
    }

    const qrUrl = json.data.url;
    const qrcodeKey = json.data.qrcode_key;

    // 生成纯净高对比 Base64 DataURL 二维码
    const qrcodeImage = await QRCode.toDataURL(qrUrl, {
      margin: 2,
      width: 240,
      color: {
        dark: '#000000',
        light: '#ffffff'
      }
    });

    res.json({
      code: 0,
      message: 'success',
      data: {
        url: qrUrl,
        qrcode_key: qrcodeKey,
        qrcode_image: qrcodeImage
      }
    });
  } catch (err) {
    console.error('[Theater Auth] 生成登录二维码失败:', err.message);
    res.status(502).json({
      code: -1,
      error: '获取 B 站登录二维码失败',
      details: err.message
    });
  }
});

/**
 * GET /api/theater/auth/poll
 * 轮询二维码扫码状态，成功时持久化 SESSDATA 等凭证至 data/bilibili_session.json
 */
router.get('/auth/poll', async (req, res) => {
  const { qrcode_key } = req.query;
  if (!qrcode_key) {
    return res.status(400).json({ code: -1, error: '缺少 qrcode_key 参数' });
  }

  try {
    const pollApi = `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(qrcode_key)}`;
    const response = await fetch(pollApi, {
      headers: {
        'User-Agent': BILIBILI_UA,
        'Referer': 'https://www.bilibili.com/'
      }
    });

    let setCookies = [];
    if (typeof response.headers.getSetCookie === 'function') {
      setCookies = response.headers.getSetCookie();
    } else {
      const single = response.headers.get('set-cookie');
      if (single) setCookies = [single];
    }

    const json = await response.json();
    if (json.code !== 0 || !json.data) {
      return res.json({
        code: json.code || -1,
        message: json.message || '查询失败',
        data: json.data || null
      });
    }

    const pollCode = json.data.code;

    // 0: 扫码登录成功
    if (pollCode === 0) {
      const { map, cookieString } = parseCookiesFromPoll(json.data.url, setCookies);

      const navInfo = await verifyBilibiliSession(cookieString);

      const sessionRecord = {
        SESSDATA: map['SESSDATA'] || '',
        bili_jct: map['bili_jct'] || '',
        DedeUserID: map['DedeUserID'] || '',
        DedeUserID__ckMd5: map['DedeUserID__ckMd5'] || '',
        cookie: cookieString,
        uname: navInfo.uname || 'B站用户',
        face: navInfo.face || '',
        mid: navInfo.mid || map['DedeUserID'] || '',
        isVip: navInfo.isVip || false,
        vipLabel: navInfo.vipLabel || '',
        maxQuality: navInfo.maxQuality || '1080P',
        targetQn: navInfo.targetQn || 80,
        savedAt: Date.now(),
        refresh_token: json.data.refresh_token || ''
      };

      saveSession(sessionRecord);

      // 清空流媒体与清单缓存，确保下次请求立即获得高画质
      streamUrlCache.clear();
      dashCache.clear();
      mpdCache.clear();

      return res.json({
        code: 0,
        message: '扫码登录成功',
        data: {
          pollCode: 0,
          uname: sessionRecord.uname,
          face: sessionRecord.face,
          isVip: sessionRecord.isVip,
          vipLabel: sessionRecord.vipLabel,
          maxQuality: sessionRecord.maxQuality,
          targetQn: sessionRecord.targetQn
        }
      });
    }

    // 未扫码(86101), 扫码未确认(86090), 失效(86038)
    res.json({
      code: pollCode,
      message: json.data.message || '等待扫码',
      data: {
        pollCode,
        status: pollCode === 86101 ? 'not_scanned' : pollCode === 86090 ? 'scanned_unconfirmed' : pollCode === 86038 ? 'expired' : 'waiting'
      }
    });
  } catch (err) {
    console.error('[Theater Auth] 轮询扫码状态失败:', err.message);
    res.status(502).json({
      code: -1,
      error: '轮询扫码状态失败',
      details: err.message
    });
  }
});

/**
 * GET /api/theater/auth/status
 * 校验本地凭证有效性并返回用户名、头像、是否大会员、最高可用画质
 */
router.get('/auth/status', async (req, res) => {
  try {
    const session = loadSession();
    if (!session || !session.cookie) {
      return res.json({
        code: 0,
        message: '未登录',
        data: {
          isLogin: false,
          uname: '',
          face: '',
          isVip: false,
          vipLabel: '',
          maxQuality: '720P',
          targetQn: 64
        }
      });
    }

    const navInfo = await verifyBilibiliSession(session.cookie);
    if (navInfo.valid) {
      if (session.uname !== navInfo.uname || session.isVip !== navInfo.isVip || session.maxQuality !== navInfo.maxQuality) {
        session.uname = navInfo.uname;
        session.face = navInfo.face;
        session.isVip = navInfo.isVip;
        session.vipLabel = navInfo.vipLabel;
        session.maxQuality = navInfo.maxQuality;
        session.targetQn = navInfo.targetQn;
        saveSession(session);
      }

      return res.json({
        code: 0,
        message: '已登录',
        data: {
          isLogin: true,
          uname: navInfo.uname,
          face: navInfo.face,
          isVip: navInfo.isVip,
          vipLabel: navInfo.vipLabel,
          maxQuality: navInfo.maxQuality,
          targetQn: navInfo.targetQn
        }
      });
    }

    if (navInfo.networkError) {
      return res.json({
        code: 0,
        message: '网络抖动，使用本地缓存凭证',
        data: {
          isLogin: true,
          uname: session.uname || 'B站用户',
          face: session.face || '',
          isVip: Boolean(session.isVip),
          vipLabel: session.vipLabel || '',
          maxQuality: session.maxQuality || '1080P',
          targetQn: session.targetQn || 80,
          cached: true
        }
      });
    }

    res.json({
      code: 0,
      message: '登录凭证已失效',
      data: {
        isLogin: false,
        expired: true,
        uname: session.uname || '',
        face: session.face || '',
        isVip: false,
        vipLabel: '',
        maxQuality: '720P',
        targetQn: 64
      }
    });
  } catch (err) {
    console.error('[Theater Auth] 获取鉴权状态失败:', err.message);
    res.status(500).json({
      code: -1,
      error: '获取鉴权状态失败',
      details: err.message
    });
  }
});

/**
 * POST /api/theater/auth/logout
 * 退出登录并清除本地会话与流媒体缓存
 */
router.post('/auth/logout', (req, res) => {
  try {
    clearSession();
    streamUrlCache.clear();
    dashCache.clear();
    mpdCache.clear();
    res.json({
      code: 0,
      message: '已成功退出登录并清除会话凭证'
    });
  } catch (err) {
    res.status(500).json({
      code: -1,
      error: '退出登录失败',
      details: err.message
    });
  }
});

/**
 * GET /api/theater/mpd
 * 动态生成标准 DASH MPD XML 清单 (将切片索引定向至 /api/theater/segment)
 */
router.get('/mpd', async (req, res) => {
  const { bvid, cid, qn, refresh } = req.query;
  if (!bvid || !cid) {
    return res.status(400).json({ code: -1, error: '缺少必需的 bvid 或 cid 参数' });
  }

  const session = loadSession();
  let requestedQn = parseInt(qn, 10);
  let effectiveQn = requestedQn || 64;
  const hasValidAuth = Boolean(session && session.cookie);
  if (hasValidAuth) {
    if (!requestedQn || requestedQn <= 64) {
      effectiveQn = session.isVip ? 116 : 80;
    }
  }

  const authTag = hasValidAuth ? (session.isVip ? 'vip' : 'auth') : 'guest';
  const cacheKey = `${bvid}_${cid}_${effectiveQn}_${authTag}`;
  const forceRefresh = refresh === '1' || refresh === 'true';
  const now = Date.now();

  if (!forceRefresh && mpdCache.has(cacheKey)) {
    const cached = mpdCache.get(cacheKey);
    if (cached.expireAt > now) {
      res.setHeader('Content-Type', 'application/dash+xml; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, ETag');
      return res.send(cached.xml);
    }
    mpdCache.delete(cacheKey);
  }

  try {
    const dash = await getDashData(bvid, cid, effectiveQn, forceRefresh);
    const xml = buildMpdXml(dash, bvid, cid);

    mpdCache.set(cacheKey, {
      xml,
      expireAt: now + DASH_CACHE_TTL_MS
    });

    res.setHeader('Content-Type', 'application/dash+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, ETag');
    res.send(xml);
  } catch (err) {
    console.error('[Theater MPD] 生成 MPD 失败:', err.message);
    res.status(502).json({
      code: -1,
      error: '生成 DASH MPD 失败',
      details: err.message
    });
  }
});

/**
 * 校验切片目标 URL 是否属于合法的 B 站及 CDN 域名
 */
function isValidSegmentUrl(targetUrl) {
  try {
    const parsedUrl = new URL(targetUrl);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      return false;
    }
    const hostname = parsedUrl.hostname.toLowerCase();
    return hostname.endsWith('bilivideo.com') ||
           hostname.endsWith('bilivideo.cn') ||
           hostname.endsWith('bilibili.com') ||
           hostname.endsWith('hdslb.com') ||
           hostname.endsWith('akamaized.net');
  } catch (_) {
    return false;
  }
}

/**
 * GET / HEAD /api/theater/segment
 * 流式透传 DASH audio/video range 请求，透传 Referer 与 Range 头，支持高并发与长效 Token 过期自动自愈保活
 */
async function handleSegmentProxy(req, res) {
  const { url, bvid, cid, type, id } = req.query;
  if (!url) {
    return res.status(400).json({ code: -1, error: '缺少必需的 url 参数' });
  }

  if (!isValidSegmentUrl(url)) {
    return res.status(403).json({ code: -1, error: '非法的流媒体源域名' });
  }

  const isHead = req.method === 'HEAD';
  const forwardHeaders = {
    'User-Agent': BILIBILI_UA,
    'Referer': 'https://www.bilibili.com/',
    'Origin': 'https://www.bilibili.com'
  };
  if (req.headers.range) {
    forwardHeaders['Range'] = req.headers.range;
  }
  if (req.headers['if-range']) {
    forwardHeaders['If-Range'] = req.headers['if-range'];
  }

  const controller = new AbortController();
  req.on('close', () => {
    controller.abort();
  });

  let currentUrl = url;
  let cdnRes = null;
  let lastErr = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      cdnRes = await fetch(currentUrl, {
        method: isHead ? 'HEAD' : 'GET',
        headers: forwardHeaders,
        signal: controller.signal
      });

      if (cdnRes.status === 200 || cdnRes.status === 206 || cdnRes.status === 304) {
        break;
      }

      // 上游 CDN 403 Forbidden 或 410 Gone（签名 Token 失效过期，触发无感长效保活）
      if (cdnRes.status === 403 || cdnRes.status === 410) {
        if (bvid && cid && type && id && attempt === 0) {
          console.warn(`[Theater Segment] 上游切片签名已失效 (${cdnRes.status})，启动透明保活重签: bvid=${bvid}, cid=${cid}, type=${type}, id=${id}`);
          try {
            const refreshedDash = await getDashData(bvid, cid, undefined, true);
            const streamList = type === 'video' ? (refreshedDash.video || []) : (refreshedDash.audio || []);
            const matched = streamList.find(item => String(item.id) === String(id)) || streamList[0];
            const newRawUrl = matched?.baseUrl || matched?.base_url || (matched?.backupUrl && matched?.backupUrl[0]);

            if (newRawUrl && isValidSegmentUrl(newRawUrl)) {
              currentUrl = newRawUrl;
              console.log(`[Theater Segment] 切片直链保活刷新成功，重新发起切片传输: type=${type}, id=${id}`);
              continue; // 立即用最新直链重试请求，彻底吞没 403 异常
            }
          } catch (refreshErr) {
            console.error('[Theater Segment] 切片直链保活刷新异常:', refreshErr.message);
          }
        }
      }

      if (attempt === 0 && (cdnRes.status === 502 || cdnRes.status === 503 || cdnRes.status === 504)) {
        await new Promise(r => setTimeout(r, 60));
        continue;
      }
      break;
    } catch (err) {
      lastErr = err;
      if (controller.signal.aborted) return;
      if (attempt === 0) {
        await new Promise(r => setTimeout(r, 60));
        continue;
      }
    }
  }

  if (!cdnRes) {
    if (!res.headersSent && !controller.signal.aborted) {
      return res.status(502).json({ code: -1, error: '切片代理拉取失败', details: lastErr?.message });
    }
    return;
  }

  res.status(cdnRes.status);

  const contentType = cdnRes.headers.get('content-type') || 'video/mp4';
  const contentLength = cdnRes.headers.get('content-length');
  const contentRange = cdnRes.headers.get('content-range');
  const acceptRanges = cdnRes.headers.get('accept-ranges') || 'bytes';
  const etag = cdnRes.headers.get('etag');
  const lastModified = cdnRes.headers.get('last-modified');

  res.setHeader('Content-Type', contentType);
  res.setHeader('Accept-Ranges', acceptRanges);
  if (contentLength) res.setHeader('Content-Length', contentLength);
  if (contentRange) res.setHeader('Content-Range', contentRange);
  if (etag) res.setHeader('ETag', etag);
  if (lastModified) res.setHeader('Last-Modified', lastModified);

  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, ETag, Last-Modified');

  if (isHead) {
    return res.end();
  }

  try {
    const stream = Readable.fromWeb(cdnRes.body);
    stream.on('error', (err) => {
      if (!controller.signal.aborted) {
        console.warn('[Theater Segment] 切片传输管道异常:', err.message);
      }
    });
    res.on('error', () => {});
    stream.pipe(res);
  } catch (err) {
    if (!res.headersSent && !controller.signal.aborted) {
      res.status(502).json({ code: -1, error: '切片数据管道连接失败', details: err.message });
    }
  }
}

router.get('/segment', handleSegmentProxy);
router.head('/segment', handleSegmentProxy);

/**
 * GET / HEAD /api/theater/stream (MP4 Progressive Fallback)
 * 流媒体透传代理：支持 HTTP Range 请求与 206 Partial Content 作为容灾回退
 */
async function handleStreamProxy(req, res) {
  const { bvid, cid, qn = 64 } = req.query;
  if (!bvid || !cid) {
    return res.status(400).json({ code: -1, error: '缺少必需的 bvid 或 cid 参数' });
  }

  const isHead = req.method === 'HEAD';

  try {
    let streamUrl = await getPlayUrl(bvid, cid, qn);

    const forwardHeaders = {
      'User-Agent': BILIBILI_UA,
      'Referer': 'https://www.bilibili.com/',
      'Origin': 'https://www.bilibili.com'
    };
    if (req.headers.range) {
      forwardHeaders['Range'] = req.headers.range;
    }

    const controller = new AbortController();
    req.on('close', () => {
      controller.abort();
    });

    let cdnRes = await fetch(streamUrl, {
      method: isHead ? 'HEAD' : 'GET',
      headers: forwardHeaders,
      signal: controller.signal
    });

    if (cdnRes.status === 403 || cdnRes.status === 410) {
      streamUrlCache.clear();
      streamUrl = await getPlayUrl(bvid, cid, qn);
      cdnRes = await fetch(streamUrl, {
        method: isHead ? 'HEAD' : 'GET',
        headers: forwardHeaders,
        signal: controller.signal
      });
    }

    res.status(cdnRes.status);

    const contentType = cdnRes.headers.get('content-type') || 'video/mp4';
    const contentLength = cdnRes.headers.get('content-length');
    const contentRange = cdnRes.headers.get('content-range');
    const acceptRanges = cdnRes.headers.get('accept-ranges') || 'bytes';

    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', acceptRanges);
    if (contentLength) res.setHeader('Content-Length', contentLength);
    if (contentRange) res.setHeader('Content-Range', contentRange);
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Access-Control-Allow-Origin', '*');

    if (isHead) {
      return res.end();
    }

    const stream = Readable.fromWeb(cdnRes.body);
    stream.on('error', (err) => {
      if (!controller.signal.aborted) {
        console.error('[Theater Stream] 媒体流管道异常:', err.message);
      }
    });
    res.on('error', () => {});

    stream.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).json({
        code: -1,
        error: '流媒体代理传输受阻',
        details: err.message
      });
    }
  }
}

router.get('/stream', handleStreamProxy);
router.head('/stream', handleStreamProxy);

export default router;
