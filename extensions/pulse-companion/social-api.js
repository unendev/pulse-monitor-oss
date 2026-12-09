/* Homepage recommendation adapters. Credentials remain in Chrome; signed requests are memory-only. */
(() => {
  const TTL = 5 * 60 * 1000;
  const cache = new Map(), pending = new Map();
  const endpoints = {
    bilibili: ['api.bilibili.com', '/x/web-interface/wbi/index/top/feed/rcmd'],
    xiaohongshu: ['edith.xiaohongshu.com', '/api/sns/web/v1/homefeed'],
    douyin: ['www.douyin.com', '/aweme/v1/web/tab/feed/']
  };
  let initialized = false;
  const text = (value, max = 300) => typeof value === 'string' ? value.trim().slice(0, max) : '';
  // Keep the existing content collector's deterministic stream classification.
  const classifyStreamType = (title, summary) => /教程|实战|SOP|源码|出海|变现|独立开发|工作流|复盘|拆解|架构|开源|商业化|引流|获客|Godot|ComfyUI|Blender|Unity|UE5|AI|Claude|Codex|Agent|模型|提示词|自动化|做游戏|程序|算法|副业|赚钱|自媒体|复刻|脚本|三维|建模/i.test(`${title} ${summary}`) ? 'specialized' : 'general';
  const image = value => { try { const u = new URL(value); return /^https?:$/.test(u.protocol) ? u.href : ''; } catch { return ''; } };
  function platformOf(raw) {
    try { const u = new URL(raw); if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
      return Object.keys(endpoints).find(p => endpoints[p][0] === u.hostname && endpoints[p][1] === u.pathname) || null;
    } catch { return null; }
  }
  function eligible(d) {
    const platform = platformOf(d.url);
    if (!platform || d.tabId < 0 || d.url.length > 12000) return null;
    try { const origin = new URL(d.initiator || d.originUrl); if (origin.protocol !== 'https:' || !(origin.hostname === `${platform}.com` || origin.hostname.endsWith(`.${platform}.com`))) return null; } catch { return null; }
    if (d.method !== (platform === 'xiaohongshu' ? 'POST' : 'GET')) return null;
    return platform;
  }
  function captureBody(d) {
    const platform = eligible(d); if (!platform) return;
    const now = Date.now();
    for (const [id, value] of pending) if (now - value.at > TTL) pending.delete(id);
    while (pending.size >= 20) pending.delete(pending.keys().next().value);
    let body;
    if (platform === 'xiaohongshu') {
      try {
        const raw = d.requestBody?.raw;
        if (!raw || raw.length !== 1 || !raw[0].bytes || raw[0].bytes.byteLength > 32768) return;
        body = new TextDecoder().decode(raw[0].bytes);
        const parsed = JSON.parse(body);
        const allowed = new Set(['cursor_score', 'num', 'refresh_type', 'note_index', 'unread_begin_note_id', 'unread_end_note_id', 'unread_note_count', 'category', 'search_key', 'need_num', 'image_formats', 'need_filter_image']);
        if (!parsed || Array.isArray(parsed) || Object.keys(parsed).some(k => !allowed.has(k))) return;
      } catch { return; }
    }
    pending.set(d.requestId, { platform, url: d.url, method: d.method, body, at: now });
  }
  function captureHeaders(d) {
    const entry = pending.get(d.requestId); pending.delete(d.requestId);
    if (!entry || eligible(d) !== entry.platform || Date.now() - entry.at > TTL) return;
    const allowed = new Set(['content-type', 'x-s', 'x-t', 'x-s-common']);
    const headers = {};
    for (const h of d.requestHeaders || []) if (allowed.has(h.name.toLowerCase()) && typeof h.value === 'string' && h.value.length < 16000) headers[h.name.toLowerCase()] = h.value;
    cache.set(entry.platform, { ...entry, headers });
  }
  function init() {
    if (initialized) return; initialized = true;
    const urls = Object.values(endpoints).map(([host, path]) => `https://${host}${path}*`);
    chrome.webRequest?.onBeforeRequest.addListener(captureBody, { urls }, ['requestBody']);
    chrome.webRequest?.onBeforeSendHeaders.addListener(captureHeaders, { urls }, ['requestHeaders']);
  }
  function parse(platform, data, limit = 40) {
    const items = [], seen = new Set();
    const rows = platform === 'bilibili' ? (data?.code === 0 ? data.data?.item : null)
      : platform === 'xiaohongshu' ? (data?.success === true && data?.code === 0 ? data.data?.items : null)
      : data?.status_code === 0 ? data.aweme_list : null;
    if (!Array.isArray(rows)) return items;
    for (const row of rows) {
      let id, title, author, url, cover, summary = '';
      if (platform === 'bilibili') {
        id = text(row.bvid); if (!/^BV[0-9A-Za-z]{10}$/.test(id) || (row.goto && row.goto !== 'av')) continue;
        title = text(row.title); author = text(row.owner?.name, 100); url = `https://www.bilibili.com/video/${id}`; cover = image(row.pic);
      } else if (platform === 'xiaohongshu') {
        id = text(row.id); const note = row.note_card; if (!/^[0-9a-f]{24}$/i.test(id) || !note) continue;
        title = text(note.display_title || note.title); author = text(note.user?.nickname, 100);
        url = `https://www.xiaohongshu.com/explore/${id}`;
        const token = text(row.xsec_token, 2048); if (token) url += `?xsec_token=${encodeURIComponent(token)}&xsec_source=pc_feed`;
        cover = image(note.cover?.url_default || note.cover?.url_pre);
      } else {
        id = text(row.aweme_id); if (!/^\d{15,22}$/.test(id) || row.is_ads || row.aweme_type === 101) continue;
        title = text(row.desc); summary = title; author = text(row.author?.nickname, 100);
        url = `https://www.douyin.com/video/${id}`; cover = image(row.video?.cover?.url_list?.[0]);
      }
      if (!title || seen.has(id)) continue;
      seen.add(id);
      items.push({ platform, source_name: `${({ bilibili: 'B站推荐', xiaohongshu: '小红书推荐', douyin: '抖音推荐' })[platform]} · ${author || '创作者'}`, author, title, summary, url, cover_url: cover, stream_type: classifyStreamType(title, summary) });
      if (items.length >= Math.min(40, Math.max(1, limit))) break;
    }
    return items;
  }
  async function request(platform, entry, limit) {
    const response = await fetch(entry.url, { method: entry.method, body: entry.body, headers: entry.headers, credentials: 'include', signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const items = parse(platform, data, limit);
    if (!items.length) throw new Error('No valid recommendation items');
    return { items, mode: 'api', needsPage: false };
  }
  async function fetchPlatform(platform, { limit = 40 } = {}) {
    if (!endpoints[platform]) return { items: [], mode: 'api', needsPage: false, error: 'Unsupported platform' };
    if (platform === 'bilibili') {
      try {
        const response = await fetch('https://api.bilibili.com/x/web-interface/nav', { credentials: 'include', signal: AbortSignal.timeout(12000) });
        if (!response.ok) throw new Error('Login check failed');
        const nav = await response.json();
        if (nav?.data?.isLogin === false || nav?.code === -101) return { items: [], mode: 'api', needsPage: false, error: 'login_required' };
        if (nav?.code !== 0 || nav?.data?.isLogin !== true) throw new Error('Login check unverified');
      } catch { return { items: [], mode: 'api', needsPage: true, error: 'Login status unavailable' }; }
    }
    const entry = cache.get(platform);
    if (entry && Date.now() - entry.at <= TTL) {
      try { return await request(platform, entry, limit); } catch { cache.delete(platform); }
    } else cache.delete(platform);
    if (platform === 'bilibili') {
      // This endpoint is validated by its business response, never by HTTP 200 alone.
      try { return await request(platform, { url: 'https://api.bilibili.com/x/web-interface/wbi/index/top/feed/rcmd?ps=20&fresh_type=3&feed_version=V8', method: 'GET' }, limit); } catch { /* A page can supply the current valid request. */ }
    }
    return { items: [], mode: 'api', needsPage: true, error: 'Fresh recommendation request unavailable' };
  }
  globalThis.SocialAPI = Object.freeze({ init, fetchPlatform, parse });
})();
