/**
 * Pulse Companion - Social Stream Ingestion Script
 * Runs quietly on Bilibili, Xiaohongshu, and Douyin to sync tech, indie-dev & creative feed
 */
(() => {
  const PULSE_INGEST_URL = 'http://127.0.0.1:3600/api/intel/ingest-social';
  const host = window.location.hostname;
  let managedCapture = false;
  let managedLimit = 40;
  const successfulKeys = new Set();
  let managedReportSent = false;
  let managedGateError = null;
  let lastSyncTime = 0;

  function classifyStreamType(title = '', summary = '') {
    const text = `${title} ${summary}`;
    return /教程|实战|SOP|源码|出海|变现|独立开发|工作流|复盘|拆解|架构|开源|商业化|引流|获客|Godot|ComfyUI|Blender|Unity|UE5|AI|Claude|Codex|Agent|模型|提示词|自动化|做游戏|程序|算法|副业|赚钱|自媒体|复刻|脚本|三维|建模/i.test(text)
      ? 'specialized'
      : 'general';
  }

  const delivered = new Map();
  const pending = new Map();
  let extractFeed = null;

  function deliveryKey(payload) {
    const noteId = payload.platform === 'xiaohongshu'
      ? String(payload.url).match(/\/(?:explore|discovery\/item)\/([0-9a-f]{24})/i)?.[1] : null;
    return `${payload.platform}:${noteId || payload.url}`;
  }

  const contentFingerprint = payload => JSON.stringify([payload.title, payload.summary, payload.cover_url]);

  function sendBatch(items) {
    const candidates = new Map();
    for (const item of items) {
      const key = deliveryKey(item);
      if (!pending.has(key) && delivered.get(key) !== contentFingerprint(item)) candidates.set(key, item);
    }
    // Limit new deliveries, rather than the first cards in a retained SPA feed.
    return Promise.all([...candidates.values()].slice(0, managedCapture ? Math.max(0, Math.min(25, managedLimit - successfulKeys.size - pending.size)) : 25).map(item => safeFetch(PULSE_INGEST_URL, item)));
  }

  async function safeFetch(url, payload) {
    const key = deliveryKey(payload);
    const fingerprint = contentFingerprint(payload);
    if (managedCapture && (managedGateError || managedReportSent || successfulKeys.size >= managedLimit)) return false;
    if (delivered.get(key) === fingerprint) return true;
    if (pending.has(key)) return pending.get(key);
    const task = (async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const response = await fetch(url, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload), signal: AbortSignal.timeout(10000)
          });
          const result = response.ok ? await response.json() : null;
          if (result?.success) {
            delivered.set(key, fingerprint);
            if (managedCapture) successfulKeys.add(key);
            if (delivered.size > 1000) delivered.delete(delivered.keys().next().value);
            return true;
          }
        } catch (_) {}
        if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
      }
      return false;
    })();
    pending.set(key, task);
    try { return await task; } finally { pending.delete(key); }
  }

  function sendRuntime(message, callback = () => {}) {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage(message, response => { void chrome.runtime.lastError; callback(response); });
      } else callback(null);
    } catch (_) { callback(null); }
  }

  function visibleGate(element) {
    const rect = element?.getBoundingClientRect?.();
    return !!(rect && rect.width > 0 && rect.height > 0);
  }

  function managedGate() {
    if (!managedCapture) return null;
    if (/(^|\/)(?:login|passport)(?:\/|$)/i.test(window.location.pathname) || /(^|\.)passport\./i.test(host)) return 'login_required';
    const verify = document.querySelector('iframe[src*="captcha"], [role="dialog"] [class*="captcha"], [data-e2e="verify-dialog"]');
    if (visibleGate(verify)) return 'verification_required';
    const loginFrame = document.querySelector('iframe[src*="passport"], iframe[src*="/login"]');
    if (visibleGate(loginFrame)) return 'login_required';
    // Only an explicit visible dialog title qualifies; persistent navigation login buttons do not.
    for (const dialog of document.querySelectorAll('[role="dialog"], dialog[open]')) {
      if (!visibleGate(dialog)) continue;
      const heading = dialog.querySelector?.('h1, h2, [role="heading"]');
      const label = dialog.getAttribute?.('aria-label') || heading?.textContent || '';
      if (/^(?:请先登录|登录后(?:查看|继续)|登录(?:账号|帐号)?$|扫码登录|登录小红书|登录抖音|登录哔哩哔哩)/.test(label.trim())) return 'login_required';
    }
    return null;
  }

  async function reportManagedCapture() {
    if (!managedCapture || managedReportSent) return;
    managedGateError ||= managedGate();
    managedReportSent = true;
    await Promise.allSettled([...pending.values()]);
    sendRuntime({ action: 'social_capture_result', count: successfulKeys.size,
      scanComplete: true, challenge: managedGateError === 'verification_required', error: managedGateError || undefined });
  }

  // 1. Bilibili Handler
  if (host.includes('bilibili.com')) {
    function extractBiliItems() {
      const now = Date.now();
      if (now - lastSyncTime < 25000) return;
      lastSyncTime = now;

      // Single video page
      if (window.location.pathname.startsWith('/video/BV')) {
        const titleEl = document.querySelector('.video-title, h1.video-info-title');
        const upEl = document.querySelector('.up-name, .username');
        const descEl = document.querySelector('.basic-desc-info, .desc-info-text');
        const bvid = (window.location.pathname.match(/(BV[0-9a-zA-Z]{10})/) || [])[1];

        if (titleEl && bvid) {
          const title = titleEl.textContent.trim();
          const author = upEl ? upEl.textContent.trim() : 'B站UP主';
          const summary = descEl ? descEl.textContent.trim().slice(0, 300) : '';

          safeFetch(PULSE_INGEST_URL, {
            platform: 'bilibili',
            source_name: `B站 · ${author}`,
            author,
            title,
            summary,
            url: `https://www.bilibili.com/video/${bvid}`,
            stream_type: classifyStreamType(title, summary)
          });
        }
      }

      // Feed / dynamic / recommendations cards
      const cards = document.querySelectorAll('.bili-video-card, .feed-card');
      const items = [];
      cards.forEach((card, idx) => {
        const linkEl = card.querySelector('a[href*="/video/BV"]');
        const titleEl = card.querySelector('.bili-video-card__info--tit, .title');
        const authorEl = card.querySelector('.bili-video-card__info--author, .up-name');
        const imgEl = card.querySelector('picture img, img');
        if (linkEl && titleEl) {
          const rawHref = linkEl.getAttribute('href') || '';
          const bvid = (rawHref.match(/(BV[0-9a-zA-Z]{10})/) || [])[1];
          if (bvid) {
            const title = titleEl.textContent.trim();
            const author = authorEl ? authorEl.textContent.trim() : 'B站UP主';
            items.push({
              platform: 'bilibili',
              source_name: `B站 · ${author}`,
              author,
              title,
              cover_url: imgEl?.src || '',
              url: `https://www.bilibili.com/video/${bvid}`,
              stream_type: classifyStreamType(title, '')
            });
          }
        }
      });

      sendBatch(items);
    }

    extractFeed = extractBiliItems;
  }

  // 2. Xiaohongshu Handler (Detail & Explore Feed Cards)
  if (host.includes('xiaohongshu.com')) {
    function extractXhsItems() {
      const now = Date.now();
      if (now - lastSyncTime < 25000) return;
      lastSyncTime = now;

      const items = [];

      // 2a. Initial State (Detail or Feed Map)
      try {
        const state = window.__INITIAL_STATE__;
        if (state?.note?.noteDetailMap) {
          for (const noteId of Object.keys(state.note.noteDetailMap)) {
            const note = state.note.noteDetailMap[noteId]?.note;
            if (note && (note.title || note.desc) && /^[0-9a-f]{24}$/i.test(noteId)) {
              const title = (note.title || note.desc.slice(0, 42)).trim();
              const summary = note.desc ? note.desc.slice(0, 300) : '';
              items.push({
                platform: 'xiaohongshu',
                source_name: `小红书 · ${note.user?.nickname || '博主'}`,
                author: note.user?.nickname || '小红书博主',
                title,
                summary,
                url: (() => {
                  const anchor = [...document.querySelectorAll('a[href]')].find(a => a.href.includes(noteId) && a.href.includes('xsec_token='));
                  if (anchor) return anchor.href;
                  if (window.location.pathname.includes(noteId)) return window.location.href;
                  const url = new URL(`/explore/${noteId}`, window.location.origin);
                  if (note.xsecToken) url.searchParams.set('xsec_token', note.xsecToken);
                  return url.href;
                })(),
                cover_url: note.imageList?.[0]?.urlDefault || '',
                stream_type: classifyStreamType(title, summary)
              });
            }
          }
        }
      } catch (_) {}

      // 2b. Explore / Feed Cards (section.note-item)
      try {
        const noteCards = document.querySelectorAll('section.note-item');
        noteCards.forEach((card, idx) => {
          const linkEl = card.querySelector('a.cover[href*="/explore/"], a[href*="/explore/"], a[href*="/discovery/item/"]');
          const titleEl = card.querySelector('.footer .title span, .title');
          const authorEl = card.querySelector('.author-wrapper .name, .name');
          const imgEl = card.querySelector('a.cover img, img');
          if (!linkEl || !titleEl) return;

          const href = linkEl.getAttribute('href') || '';
          const idMatch = href.match(/\/(?:explore|discovery\/item)\/([0-9a-f]{24})/i);
          if (!idMatch) return;

          const noteId = idMatch[1];
          const title = titleEl.textContent.trim();
          if (!title || title.length < 3) return;
          const author = authorEl ? authorEl.textContent.trim() : '小红书博主';
          const fullUrl = new URL(href, window.location.origin).href;

          items.push({
            platform: 'xiaohongshu',
            source_name: `小红书 · ${author}`,
            author,
            title,
            summary: '',
            url: fullUrl,
            cover_url: imgEl?.src || '',
            stream_type: classifyStreamType(title, '')
          });
        });
      } catch (_) {}

      sendBatch(items);
    }

    extractFeed = extractXhsItems;
  }

  // 3. Douyin Handler (douyin.com Video Detail, Recommend Feed & Discover Cards)
  if (host.includes('douyin.com')) {
    function extractDouyinItems() {
      const now = Date.now();
      if (now - lastSyncTime < 20000) return;
      lastSyncTime = now;

      const items = [];
      const seenUrls = new Set();
      const feedLabel = window.location.pathname.startsWith('/jingxuan') ? '抖音精选'
        : new URLSearchParams(window.location.search).get('recommend') === '1' ? '抖音推荐' : '抖音';

      // 3a. Single video page or active modal/player (/video/\d+ or modal_id=\d+)
      const pathMatch = window.location.pathname.match(/\/video\/(\d{15,22})/);
      const modalIdMatch = window.location.search.match(/modal_id=(\d{15,22})/);
      const activeVideoId = (pathMatch && pathMatch[1]) || (modalIdMatch && modalIdMatch[1]);

      if (activeVideoId) {
        const descEl = document.querySelector('[data-e2e="video-desc"], [data-e2e="detail-video-info"] h1, .video-info-detail, [class*="video-desc"], .title');
        const authorEl = document.querySelector('[data-e2e="video-author-name"], [data-e2e="user-info"] .arnSiSbK, .author-card-user-name, [class*="author-name"], [class*="nickname"]');
        const title = descEl ? descEl.textContent.trim().replace(/\s+/g, ' ').slice(0, 100) : document.title.replace(/\s*-\s*抖音.*$/, '').trim();
        const author = authorEl ? authorEl.textContent.trim().replace(/^@/, '') : '抖音创作者';
        const url = `https://www.douyin.com/video/${activeVideoId}`;

        if (title && title.length >= 4) {
          seenUrls.add(url);
          items.push({
            platform: 'douyin',
            source_name: `${feedLabel} · ${author}`,
            author,
            title,
            summary: descEl ? descEl.textContent.trim().slice(0, 280) : '',
            url,
            stream_type: classifyStreamType(title, '')
          });
        }
      }

      // 3b. Feed & Recommend slide items / cards
      // Matches both feed cards in recommend stream and search/discover grids
      const cardSelectors = [
        '[data-e2e="feed-item"]',
        '[data-e2e="feed-active-video"]',
        '[data-e2e="scroll-list-item"]',
        '[data-e2e="feed-video"]',
        '.slider-video',
        '.slide-item',
        '.discover-video-card-item',
        'div[class*="videoCard"]',
        'div[class*="VideoCard"]',
        'li[class*="item"]'
      ];
      const foundCards = document.querySelectorAll(cardSelectors.join(', '));
      foundCards.forEach(card => {

        // Try extracting video link or ID from card
        const linkEl = card.querySelector('a[href*="/video/"], a[href*="modal_id="]');
        let href = linkEl?.getAttribute('href') || '';
        let vidMatch = href.match(/\/(?:video|note)\/(\d{15,22})/) || href.match(/modal_id=(\d{15,22})/);

        if (!vidMatch) {
          // Check card data attributes or outer HTML for ID
          const idEl = card.querySelector('[data-e2e-vid]');
          const rawAttr = card.getAttribute('data-id') || card.getAttribute('data-e2e-vid') || idEl?.getAttribute('data-e2e-vid') || '';
          const attrMatch = rawAttr.match(/^(\d{15,22})$/);
          if (attrMatch) vidMatch = attrMatch;
        }

        if (!vidMatch) return;
        const videoId = vidMatch[1];
        const url = `https://www.douyin.com/video/${videoId}`;
        if (seenUrls.has(url)) return;

        const titleEl = card.querySelector('[data-e2e="video-desc"], .title, [class*="desc"], [class*="title"], h3, h2, h1');
        const authorEl = card.querySelector('[data-e2e="feed-video-nickname"], [data-e2e="video-author-name"], .author-name, .author-card-user-name, [class*="author"], [class*="nickname"]');
        const imgEl = card.querySelector('img, video[poster]');

        const rawText = (titleEl?.textContent || card.textContent || '').trim().replace(/\s+/g, ' ');
        if (!rawText || rawText.length < 4) return;

        const author = authorEl ? authorEl.textContent.trim().replace(/^@/, '') : '抖音创作者';
        const title = (titleEl ? titleEl.textContent : rawText).trim().slice(0, 90);
        const coverUrl = imgEl?.src || imgEl?.getAttribute('poster') || '';

        seenUrls.add(url);
        items.push({
          platform: 'douyin',
          source_name: `${feedLabel} · ${author}`,
          author,
          title,
          summary: rawText.slice(0, 240),
          url,
          cover_url: coverUrl,
          stream_type: classifyStreamType(title, rawText)
        });
      });

      // 3c. Fallback for raw anchor links with /video/ in any other layout
      if (items.length < 8) {
        const videoLinks = document.querySelectorAll('a[href*="/video/"]');
        videoLinks.forEach(linkEl => {
          const href = linkEl.getAttribute('href') || '';
          const vidMatch = href.match(/\/video\/(\d{15,22})/);
          if (!vidMatch) return;

          const videoId = vidMatch[1];
          const url = `https://www.douyin.com/video/${videoId}`;
          if (seenUrls.has(url)) return;

          const card = linkEl.closest('li, [data-e2e="scroll-list-item"], div') || linkEl;
          const rawText = (card.textContent || linkEl.textContent || '').trim().replace(/\s+/g, ' ');
          if (!rawText || rawText.length < 6) return;

          const authorEl = card.querySelector('[data-e2e="video-author-name"], .author-name, span[class*="author"]');
          const author = authorEl ? authorEl.textContent.trim().replace(/^@/, '') : '抖音创作者';
          const imgEl = card.querySelector('img');
          const title = rawText.slice(0, 90);

          seenUrls.add(url);
          items.push({
            platform: 'douyin',
            source_name: `${feedLabel} · ${author}`,
            author,
            title,
            summary: rawText.slice(0, 240),
            url,
            cover_url: imgEl?.src || '',
            stream_type: classifyStreamType(title, rawText)
          });
        });
      }

      sendBatch(items);
    }

    extractFeed = extractDouyinItems;
  }

  if (extractFeed) {
    let scanTimer = null;
    let lastScan = 0;
    const scheduleScan = () => {
      if ((managedCapture && (managedReportSent || managedGateError)) || scanTimer || (document.visibilityState === 'hidden' && !managedCapture)) return;
      scanTimer = setTimeout(() => {
        scanTimer = null;
        if ((document.visibilityState === 'hidden' && !managedCapture)) return;
        if (managedCapture) {
          managedGateError ||= managedGate();
          if (managedGateError) { reportManagedCapture(); return; }
        }
        lastScan = Date.now();
        extractFeed();
      }, Math.max(1500, 30000 - (Date.now() - lastScan)));
    };
    const start = () => {
      scheduleScan();
      new MutationObserver(scheduleScan).observe(document.documentElement, { childList: true, subtree: true });
      document.addEventListener('visibilitychange', scheduleScan);
      window.addEventListener('popstate', scheduleScan);
      setInterval(scheduleScan, 45000);
    };
    let started = false;
    let managedStarted = false;
    const begin = () => {
      if (!started) { started = true; start(); }
      if (managedCapture && !managedStarted) {
        managedStarted = true;
        scheduleScan();
        // Two small scrolls allow lazy recommendation requests without playing or engaging.
        for (const delay of [8000, 18000]) setTimeout(() => {
          if (!managedReportSent && !managedGateError) window.scrollBy?.(0, 700);
        }, delay);
        setTimeout(reportManagedCapture, 40000);
      }
    };
    const ready = () => {
      // The background owns the tab lease; query by sender.tab.id, not URL params.
      sendRuntime({ action: 'get_social_capture_context' }, context => {
        managedCapture = context?.managed === true;
        managedLimit = Math.max(1, Math.min(40, Number(context?.limit) || 40));
        begin();
      });
      setTimeout(begin, 2000);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true });
    else ready();
  }
})();

