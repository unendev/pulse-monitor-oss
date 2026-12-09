import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../extensions/pulse-companion/social-content.js', import.meta.url), 'utf8');
function fixture(fetch, options = {}) {
  const timers = [], listeners = [];
  let observers = 0;
  const context = vm.createContext({
    window: { location: { hostname: 'bilibili.com', search: '', pathname: '/', origin: 'https://www.bilibili.com', ...options.location }, addEventListener: type => listeners.push(type) },
    document: { readyState: 'complete', visibilityState: 'visible', documentElement: {}, addEventListener: type => listeners.push(type), querySelector: () => null, querySelectorAll: () => [], ...options.document },
    MutationObserver: class { observe() { observers++; } },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    setInterval: (fn, ms) => { timers.push({ fn, ms, interval: true }); },
    fetch, AbortSignal, URL, URLSearchParams, console, chrome: options.chrome
  });
  const end = source.lastIndexOf('})();');
  vm.runInContext(source.slice(0, end) + 'globalThis.deliverForTest = safeFetch; globalThis.batchForTest = sendBatch; globalThis.scanForTest = extractFeed; globalThis.reportForTest = reportManagedCapture; globalThis.gateForTest = managedGate; globalThis.keysForTest = successfulKeys; })();', context);
  return { context, timers, listeners, get observers() { return observers; } };
}

test('late content injection starts scanning without waiting for an already fired load event', () => {
  const f = fixture(async () => ({ ok: true, json: async () => ({ success: true }) }));
  assert.equal(f.observers, 1);
  assert.ok(f.timers.some(x => !x.interval && x.ms === 1500));
  assert.ok(f.timers.some(x => x.interval && x.ms === 45000));
  assert.ok(!f.listeners.includes('load'));
});

test('successful ingestion deduplicates, failures remain eligible for bounded retries', async () => {
  let calls = 0;
  const f = fixture(async () => { calls++; return { ok: true, json: async () => ({ success: true }) }; });
  const payload = { platform: 'bilibili', url: 'https://www.bilibili.com/video/BV123', title: 'title', summary: '' };
  assert.equal(await f.context.deliverForTest('/ingest', payload), true);
  assert.equal(await f.context.deliverForTest('/ingest', payload), true);
  assert.equal(calls, 1);
  await f.context.deliverForTest('/ingest', { ...payload, summary: 'new content' });
  assert.equal(calls, 2);
  let failCalls = 0;
  const g = fixture(async () => { failCalls++; throw new Error('offline'); });
  const attempt = g.context.deliverForTest('/ingest', payload);
  for (let i = 0; i < 8; i++) { await Promise.resolve(); g.timers.filter(x => x.ms === 1000 || x.ms === 2000).splice(0).forEach(x => x.fn()); }
  assert.equal(await attempt, false);
  assert.equal(failCalls, 3);
});


test('retained SPA feed delivers the 26th new card after the first 25 succeeded', async () => {
  const urls = [];
  const f = fixture(async (_, options) => {
    urls.push(JSON.parse(options.body).url);
    return { ok: true, json: async () => ({ success: true }) };
  });
  const items = Array.from({ length: 26 }, (_, i) => ({ platform: 'bilibili', url: `https://www.bilibili.com/video/BV${i}`, title: `card ${i}`, summary: '' }));
  await f.context.batchForTest(items.slice(0, 25));
  assert.equal(urls.length, 25);
  await f.context.batchForTest(items);
  assert.equal(urls.length, 26);
  assert.equal(urls.at(-1), items[25].url);
  await f.context.batchForTest(items);
  assert.equal(urls.length, 26);
});


function douyinCard(id, text, author) {
  return {
    textContent: text,
    getAttribute: () => null,
    querySelector: selector => {
      if (selector === '[data-e2e-vid]') return id ? { getAttribute: () => id } : null;
      if (selector.includes('a[href')) return null;
      if (selector.includes('video-desc')) return { textContent: text };
      if (selector.includes('feed-video-nickname')) return { textContent: author };
      if (selector === 'img, video[poster]') return { src: '', getAttribute: () => 'https://example.com/cover.jpg' };
      return null;
    }
  };
}

test('Douyin recommend feed reads descendant video IDs without anchors, skips live cards and deduplicates nested matches', async () => {
  const calls = [];
  const first = douyinCard('7706429413458419322', '真实推荐视频描述', '@真实作者');
  const second = douyinCard('7706429413458419323', '第二条推荐视频', '@另一作者');
  const live = douyinCard(null, '直播没有视频ID不可绑定前一张视频', '@主播');
  const f = fixture(async (_, options) => {
    calls.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ success: true }) };
  }, {
    location: { hostname: 'www.douyin.com', pathname: '/', search: '?recommend=1&from_nav=1' },
    document: { querySelectorAll: selector => selector.includes('feed-item') ? [first, first, live, second] : [] }
  });
  f.context.scanForTest();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://www.douyin.com/video/7706429413458419322');
  assert.equal(calls[0].author, '真实作者');
  assert.equal(calls[0].summary, '真实推荐视频描述');
  assert.equal(calls[0].source_name, '抖音推荐 · 真实作者');
  assert.equal(calls[0].cover_url, 'https://example.com/cover.jpg');
  assert.equal(calls[1].url, 'https://www.douyin.com/video/7706429413458419323');
});

test('Douyin jingxuan with no supported video IDs does not invent feed records from page state', async () => {
  let calls = 0;
  const f = fixture(async () => { calls++; return { ok: true, json: async () => ({ success: true }) }; }, {
    location: { hostname: 'www.douyin.com', pathname: '/jingxuan', search: '' },
    document: { querySelectorAll: () => [] }
  });
  f.context.scanForTest();
  await Promise.resolve();
  assert.equal(calls, 0);
});


test('managed hidden capture counts unique successes, caps at40 and never closes itself', async () => {
  const messages = [];
  const f = fixture(async () => ({ ok: true, json: async () => ({ success: true }) }), {
    document: { visibilityState: 'hidden' },
    chrome: { runtime: { sendMessage(message, callback) {
      messages.push(message);
      callback?.(message.action === 'get_social_capture_context' ? { managed: true, limit: 40 } : {});
    } } }
  });
  assert.ok(f.timers.some(t => t.ms === 1500));
  const items = Array.from({ length: 50 }, (_, i) => ({ platform: 'bilibili', url: `https://www.bilibili.com/video/BV${i}`, title: `video ${i}` }));
  await f.context.batchForTest(items); await f.context.batchForTest(items);
  await f.context.reportForTest(); await f.context.reportForTest();
  const reports = messages.filter(m => m.action === 'social_capture_result');
  assert.equal(reports.length, 1); assert.equal(reports[0].count, 40); assert.equal(reports[0].scanComplete, true);
  assert.ok(!messages.some(m => m.action === 'close_self'));
});

test('ordinary hidden page pauses; empty batch cannot close or report success', async () => {
  const messages = [];
  const f = fixture(async () => ({ ok: false }), {
    document: { visibilityState: 'hidden' },
    chrome: { runtime: { sendMessage(message, callback) { messages.push(message); callback?.({ managed: false }); } } }
  });
  assert.ok(!f.timers.some(t => t.ms === 1500));
  await f.context.batchForTest([]); await f.context.reportForTest();
  assert.equal(messages.filter(m => m.action === 'social_capture_result' || m.action === 'close_self').length, 0);
});


test('managed empty page reports zero after observation, without claiming success', async () => {
  const messages = [];
  const f = fixture(async () => ({ ok: false }), {
    document: { visibilityState: 'hidden' },
    chrome: { runtime: { sendMessage(message, callback) { messages.push(message); callback?.({ managed: true }); } } }
  });
  assert.ok(f.timers.some(t => t.ms === 40000));
  await f.context.batchForTest([]);
  assert.equal(messages.filter(m => m.action === 'social_capture_result').length, 0);
  await f.context.reportForTest();
  const result = messages.find(m => m.action === 'social_capture_result');
  assert.equal(result.count, 0); assert.equal(result.success, undefined);
});

test('late managed handshake resumes a page previously started hidden', () => {
  let reply;
  const f = fixture(async () => ({ ok: true }), {
    document: { visibilityState: 'hidden' },
    chrome: { runtime: { sendMessage(message, callback) { if (message.action === 'get_social_capture_context') reply = callback; } } }
  });
  f.timers.find(t => t.ms === 2000).fn();
  assert.ok(!f.timers.some(t => t.ms === 1500));
  reply({ managed: true });
  assert.ok(f.timers.some(t => t.ms === 1500));
  assert.ok(f.timers.some(t => t.ms === 40000));
});


test('managed visible login dialog blocks scanning and reports login_required', async () => {
  const messages = []; let fetches = 0;
  const dialog = { getBoundingClientRect: () => ({ width: 300, height: 200 }), getAttribute: () => '请先登录', querySelector: () => null };
  const f = fixture(async () => { fetches++; return { ok: true }; }, {
    document: { visibilityState: 'hidden', querySelectorAll: selector => selector.includes('[role="dialog"]') ? [dialog] : [] },
    chrome: { runtime: { sendMessage(m, cb) { messages.push(m); cb?.({ managed: true }); } } }
  });
  f.timers.find(t => t.ms === 1500).fn();
  await Promise.resolve(); await Promise.resolve();
  assert.equal(fetches, 0);
  assert.equal(messages.find(m => m.action === 'social_capture_result').error, 'login_required');
  await f.context.deliverForTest('/ingest', { platform: 'bilibili', url: 'x', title: 'x' });
  assert.equal(fetches, 0);
});

test('hidden login dialog and ordinary navigation login button do not block managed page', () => {
  const hidden = { getBoundingClientRect: () => ({ width: 0, height: 0 }), getAttribute: () => '请先登录' };
  const f = fixture(async () => ({}), {
    document: { querySelectorAll: selector => selector.includes('[role="dialog"]') ? [hidden] : [] },
    chrome: { runtime: { sendMessage(m, cb) { cb?.({ managed: true }); } } }
  });
  assert.equal(f.context.gateForTest(), null);
});

test('passive delivery does not retain unmanaged success identities forever', async () => {
  const f = fixture(async () => ({ ok: true, json: async () => ({ success: true }) }));
  await f.context.deliverForTest('/ingest', { platform: 'bilibili', url: 'x', title: 'x' });
  assert.equal(f.context.keysForTest.size, 0);
});
