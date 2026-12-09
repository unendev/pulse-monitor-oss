/* Daily recommendation collection; credentials and signed requests never enter storage. */
(() => {
  const DAY = 86400000, TTL = 90000, STATE = 'socialDailyState', LEASE = 'socialDailyLease';
  const CLEANUP = 'pulse_social_cleanup';
  const SOURCES = { bilibili: 'https://www.bilibili.com/', xiaohongshu: 'https://www.xiaohongshu.com/explore', douyin: 'https://www.douyin.com/?recommend=1&from_nav=1' };
  let running = false, active = null, inAttempt = false;
  const due = (state, now) => !state?.lastAttempt || now - Date.parse(state.lastAttempt) >= DAY;
  const matches = (url, platform) => { try { const host = new URL(url).hostname; return host === platform + '.com' || host.endsWith('.' + platform + '.com'); } catch { return false; } };
  async function closeOwned(lease) {
    if (!lease?.tabId) return;
    try { const owned = (await chrome.storage.session.get(LEASE))[LEASE]; if (owned?.nonce !== lease.nonce) return; const tab = await chrome.tabs.get(lease.tabId); if (matches(tab.url || tab.pendingUrl, lease.platform)) await chrome.tabs.remove(lease.tabId); } catch {}
  }
  async function recover() {
    const lease = (await chrome.storage.local.get(LEASE))[LEASE];
    if (lease?.expires > Date.now() || inAttempt) return;
    const state = (await chrome.storage.local.get(STATE))[STATE] || {};
    let changed = false;
    for (const platform of Object.keys(SOURCES)) {
      if (state[platform]?.status === 'running') {
        state[platform] = {...state[platform],status:'error',count:0,error:'capture_interrupted'};
        changed = true;
      }
    }
    if(changed) await chrome.storage.local.set({[STATE]:state});
    if(lease) {
      await closeOwned(lease); await chrome.storage.local.remove(LEASE); await chrome.storage.session.remove(LEASE);
    }
  }

  async function ingest(items) {
    let count = 0, next = 0;
    const bounded = items.slice(0,40);
    await Promise.all(Array.from({length:Math.min(4,bounded.length)},async()=>{
      while(next < bounded.length) {
        const item = bounded[next++];
        try { const response = await fetch('http://127.0.0.1:3600/api/intel/ingest-social', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(item), signal: AbortSignal.timeout(5000) }); if (response.ok && (await response.json()).success) count++; } catch {}
      }
    }));
    return count;
  }
  async function reportStatus(state) {
    try {
      await fetch('http://127.0.0.1:3600/api/intel/social-status', {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({platforms:state}), signal: AbortSignal.timeout(3000)
      });
    } catch {}
  }
  async function pageCapture(platform) {
    const tab = await chrome.tabs.create({ url: 'about:blank', active: false });
    const lease = { tabId: tab.id, platform, expires: Date.now() + TTL, nonce: crypto.randomUUID() };
    await chrome.storage.session.set({[LEASE]:lease});
    let timer, settle, scrollTimer;
    const result = new Promise(resolve => { settle = resolve; timer = setTimeout(() => resolve({count:0,error:'capture_timeout'}), TTL); });
    active = { ...lease, settle, count: 0 };
    try {
      await chrome.storage.local.set({ [LEASE]: lease });
      await chrome.alarms.create(CLEANUP, { when: lease.expires });
      await chrome.tabs.update(tab.id, { muted: true, url: SOURCES[platform] });
      scrollTimer = setTimeout(async () => {
        if (active?.tabId !== tab.id) return;
        try { const current = await chrome.tabs.get(tab.id); if (matches(current.url,platform)) await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>window.scrollBy(0,1800)}); } catch {}
      },10000);
      return await result;
    } finally {
      clearTimeout(timer); clearTimeout(scrollTimer); active = null;
      await closeOwned(lease); await chrome.storage.local.remove(LEASE); await chrome.storage.session.remove(LEASE); await chrome.alarms.clear(CLEANUP);
    }
  }
  async function run({retryFailed = false} = {}) {
    if (running) return {success:false,error:'busy'};
    running = true;
    try {
      await recover();
      const existing = (await chrome.storage.local.get(LEASE))[LEASE];
      if (existing?.expires > Date.now()) return {success:false,error:'capture_in_progress'};
      const state = (await chrome.storage.local.get(STATE))[STATE] || {};
      await reportStatus(state);
      // Offline Pulse should not create platform tabs or consume the daily attempt.
      try { const ping = await fetch('http://127.0.0.1:3600/api/status',{signal:AbortSignal.timeout(3000)}); if(!ping.ok) return {success:false,error:'pulse_offline'}; } catch { return {success:false,error:'pulse_offline'}; }
      let attempted = 0;
      for (const platform of Object.keys(SOURCES)) {
        const now = Date.now();
        const previous = state[platform];
        const retry = retryFailed && previous?.status === 'error' && now - Date.parse(previous.lastAttempt || 0) >= 300000 && (!previous.lastRetry || now - Date.parse(previous.lastRetry) >= DAY);
        if (retryFailed ? !retry : !due(previous,now)) continue;
        attempted++;
        state[platform] = { ...state[platform], lastAttempt:new Date().toISOString(), ...(retry ? {lastRetry:new Date().toISOString()} : {}), status:'running', count:0, error:null };
        await chrome.storage.local.set({[STATE]:state});
        await reportStatus(state);
        inAttempt = true;
        try {
          let direct; try { direct = await globalThis.SocialAPI.fetchPlatform(platform,{limit:40}); } catch { direct = {items:[],needsPage:true}; }
          const items = direct.items || [];
          let count = await ingest(items), mode = 'api', error = items.length ? (count < Math.min(40,items.length) ? 'ingest_failed' : null) : direct.error;
          if (!items.length && direct.needsPage !== false) {
            mode = 'page';
            const result = await pageCapture(platform); count = result.count || 0; error = result.error || (result.challenge ? 'login_or_verification' : null);
          }
          state[platform] = { ...state[platform], status:count > 0 ? 'ok' : 'error', count, mode, error:error || (count > 0 ? null : 'no_items'), ...(count > 0 ? {lastSuccess:new Date().toISOString()} : {}) };
        } catch (error) { state[platform] = {...state[platform], status:'error', count:0,error: 'collection_failed'}; }
        inAttempt = false;
        await chrome.storage.local.set({[STATE]:state});
        await reportStatus(state);
      }
      return {success:true,attempted,state};
    } finally { running = false; inAttempt = false; }
  }
  function context(tabId) { return active?.tabId === tabId ? {managed:true,platform:active.platform,limit:40} : {managed:false}; }
  function report(tabId,result) {
    if (!active || active.tabId !== tabId) return false;
    active.count = Math.max(active.count, Math.min(40, Math.max(0, Number(result.count) || 0)));
    if (result.scanComplete || result.challenge || result.error) active.settle({count:active.count,challenge:!!result.challenge,error:result.error});
    return true;
  }
  chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === CLEANUP) { if(active) active.settle({count:active.count,error:'capture_timeout'}); else recover().catch(()=>{}); } });
  globalThis.PulseSocialDaily = {run,context,report,recover,due,matches,reportStatus};
})();
