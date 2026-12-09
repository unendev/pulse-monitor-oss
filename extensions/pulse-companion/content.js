// Pulse Monitor Companion - YouTube Studio Content Script
(function () {
  console.log('[Pulse Companion] 🚀 YouTube Studio 创作者嗅探器已就绪');

  const SYNC_ENDPOINT = 'http://127.0.0.1:3600/api/youtube/sync';
  let lastSyncTime = 0;
  const MIN_SYNC_INTERVAL_MS = 60 * 1000; // 1 minute debounce
  let hasSyncedCurrentSession = false;
  let isSyncing = false;

  function extractStudioMetrics() {
    try {
      const factsEl = document.querySelector('YTCD-CHANNEL-FACTS-ITEM') || document.querySelector('[class*="channel-facts"]');
      const snapshotEl = document.querySelector('ytcd-entity-snapshot-item') || document.querySelector('[class*="entity-snapshot"]');
      const fullText = document.body?.innerText || '';

      const factsText = factsEl?.innerText || '';
      const snapshotText = snapshotEl?.innerText || '';

      // 1. Current Subscribers
      let subs = null;
      const subsEl = document.querySelector('#metric-subscribers, .metric-subscribers, #subscriber-count');
      if (subsEl) {
        const m = subsEl.innerText.match(/\d+/);
        if (m) subs = parseInt(m[0], 10);
      }
      if (subs === null && factsText) {
        const m = factsText.match(/当前订阅人数\s*[\n\r]?\s*(\d+)/) || factsText.match(/(\d+)\s*位订阅者/);
        if (m) subs = parseInt(m[1], 10);
      }
      if (subs === null) {
        const m = fullText.match(/当前订阅人数\s*[\n\r]?\s*(\d+)/) || fullText.match(/(\d+)\s*位订阅者/);
        if (m) subs = parseInt(m[1], 10);
      }

      // 2. 28 Days Views & Watch Hours (Target factsText first to prevent contamination from latest video)
      let views28d = null;
      let watchHours28d = null;

      const fViews = factsText.match(/观看次数\s*[\t\n\r]\s*(\d+)/);
      if (fViews) views28d = parseInt(fViews[1], 10);

      const fHours = factsText.match(/观看时长（小时）\s*[\t\n\r]\s*([\d\.]+)/) || factsText.match(/观看时长.*?([\d\.]+)/);
      if (fHours) watchHours28d = parseFloat(fHours[1]);

      // Fallback to fullText scoped under 过去 28 天
      if (views28d === null || watchHours28d === null) {
        const section28d = fullText.match(/过去\s*28\s*天[\s\S]*?(?:热门内容|最新视频表现|$)/);
        const scopedText = section28d ? section28d[0] : fullText;
        if (views28d === null) {
          const m = scopedText.match(/观看次数\s*[\t\n\r]\s*(\d+)/);
          if (m) views28d = parseInt(m[1], 10);
        }
        if (watchHours28d === null) {
          const m = scopedText.match(/观看时长（小时）\s*[\t\n\r]\s*([\d\.]+)/) || scopedText.match(/观看时长.*?([\d\.]+)/);
          if (m) watchHours28d = parseFloat(m[1]);
        }
      }

      // 3. 28 Days Net Subscribers
      let subscribersGained28d = 0;
      const subsGainedMatch = (factsText || fullText).match(/过去\s*28\s*天[\s\S]*?订阅人数\s*[\t\n\r]\s*([\+\-]?\d+)/);
      if (subsGainedMatch) {
        subscribersGained28d = parseInt(subsGainedMatch[1], 10);
      }

      // 4. Latest Video Performance (Target snapshotEl first)
      let latestVideo = null;
      const targetSnapshotText = snapshotText || fullText;
      if (targetSnapshotText.includes('最新视频表现')) {
        const lines = targetSnapshotText.split(/[\r\n]+/).map(l => l.trim()).filter(Boolean);
        const titleIdx = lines.findIndex(l => l.includes('最新视频表现'));
        const lvTitle = (titleIdx !== -1 && lines[titleIdx + 1]) ? lines[titleIdx + 1] : '';

        const timeMatch = targetSnapshotText.match(/前\s*\d+\s*天\s*\d+\s*小时/) || targetSnapshotText.match(/前\s*\d+\s*小时/);
        const publishTimeDesc = timeMatch ? timeMatch[0] : '近期';

        const lvViewsMatch = targetSnapshotText.match(/观看次数\s*[\t\n\r]\s*(\d+)/);
        const lvViews = lvViewsMatch ? parseInt(lvViewsMatch[1], 10) : 0;

        const ctrMatch = targetSnapshotText.match(/缩略图点击率\s*[\t\n\r]\s*([\d\.]+%?)/);
        const ctr = ctrMatch ? ctrMatch[1] : '--';

        const avgDurationMatch = targetSnapshotText.match(/平均观看时长\s*[\t\n\r]\s*([\d:]+)/);
        const avgPercentageViewed = avgDurationMatch ? avgDurationMatch[1] : '--';

        if (lvTitle) {
          latestVideo = {
            title: lvTitle,
            type: 'Video',
            views: lvViews,
            ctr: ctr,
            avgPercentageViewed: avgPercentageViewed,
            publishTimeDesc: publishTimeDesc
          };
        }
      }

      // 5. Top Content 48h
      const topContent48h = [];
      const topSectionMatch = (factsText || fullText).match(/过去\s*48\s*小时\s*·\s*观看次数([\s\S]*?)(?:前往频道数据分析|创建你的第一条帖子|$)/);
      if (topSectionMatch) {
        const lines = topSectionMatch[1].split(/[\r\n]+/).map(l => l.trim()).filter(Boolean);
        for (let i = 0; i < lines.length; i++) {
          if (/^\d+$/.test(lines[i]) && i > 0) {
            topContent48h.push({
              title: lines[i - 1],
              views: parseInt(lines[i], 10)
            });
          }
        }
      }

      // Return valid payload if we got subscribers or watchHours or views
      if (subs !== null || watchHours28d !== null || views28d !== null) {
        const targetWatchHours = 4000;
        const yppPct = watchHours28d != null ? Number(((watchHours28d / targetWatchHours) * 100).toFixed(2)) : 0;

        return {
          status: 'ok',
          channelName: 'Unen Eich',
          channelId: 'UCvSn-hZ5qNGLRc5G0DJyyZg',
          channelUrl: 'https://www.youtube.com/channel/UCvSn-hZ5qNGLRc5G0DJyyZg',
          studioUrl: window.location.href.split('?')[0],
          currentSubscribers: subs ?? 0,
          subscribers: subs ?? 0,
          views28d: views28d ?? 0,
          views28Days: views28d ?? 0,
          watchHours28d: watchHours28d ?? 0,
          watchHours: watchHours28d ?? 0,
          targetWatchHours: targetWatchHours,
          yppProgressPct: yppPct,
          subscribersGained28d: subscribersGained28d,
          latestVideo: latestVideo,
          topContent48h: topContent48h.slice(0, 5),
          updatedAt: new Date().toISOString(),
          fetchedAt: new Date().toISOString(),
          syncSource: window.location.search.includes('pulse_auto=1') ? 'background_auto_tab' : 'page_active_sniff'
        };
      }
    } catch (err) {
      console.warn('[Pulse Companion] 提取指标异常:', err.message);
    }
    return null;
  }

  function showToast(message, isSuccess = true) {
    let toast = document.getElementById('pulse-companion-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'pulse-companion-toast';
      toast.style.cssText = `
        position: fixed;
        bottom: 24px;
        right: 24px;
        z-index: 999999;
        padding: 10px 16px;
        border-radius: 8px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 13px;
        font-weight: 600;
        display: flex;
        align-items: center;
        gap: 8px;
        box-shadow: 0 8px 24px rgba(0,0,0,0.4);
        transition: all 0.3s cubic-bezier(0.16, 1, 0.3, 1);
        transform: translateY(100px);
        opacity: 0;
        pointer-events: none;
      `;
      document.body?.appendChild(toast);
    }

    toast.style.background = isSuccess ? 'rgba(15, 23, 42, 0.95)' : 'rgba(69, 10, 10, 0.95)';
    toast.style.color = isSuccess ? '#38bdf8' : '#fca5a5';
    toast.style.border = isSuccess ? '1px solid rgba(56, 189, 248, 0.4)' : '1px solid rgba(239, 68, 68, 0.4)';
    toast.innerHTML = isSuccess ? `⚡ <strong>Pulse Monitor</strong> · ${message}` : `⚠️ <strong>Pulse Monitor</strong> · ${message}`;

    requestAnimationFrame(() => {
      toast.style.transform = 'translateY(0)';
      toast.style.opacity = '1';
    });

    setTimeout(() => {
      toast.style.transform = 'translateY(100px)';
      toast.style.opacity = '0';
    }, 4000);
  }

  async function syncToPulse(isManual = false) {
    const now = Date.now();
    if (isSyncing) return { skipped: true, reason: 'in_flight' };
    if (!isManual && (now - lastSyncTime < MIN_SYNC_INTERVAL_MS)) {
      return { skipped: true, reason: 'throttled' };
    }

    const payload = extractStudioMetrics();
    if (!payload) {
      if (isManual) showToast('未能从当前页面捕获到有效指标', false);
      return { success: false, error: 'no_metrics' };
    }

    isSyncing = true;
    try {
      let resData = null;

      // 优先通过 Background Service Worker 中继转发，彻底杜绝 HTTPS 页面 Mixed Content 与 Private Network Access 阻断
      if (chrome?.runtime?.sendMessage) {
        try {
          const relayResp = await new Promise((resolve) => {
            chrome.runtime.sendMessage({ action: 'relay_sync_to_pulse', payload }, (response) => {
              if (chrome.runtime.lastError) {
                resolve(null);
              } else {
                resolve(response);
              }
            });
          });
          if (relayResp && typeof relayResp === 'object') {
            resData = relayResp;
          }
        } catch (_) {}
      }

      // 若中继通道未就绪，降级直连本地服务
      if (!resData) {
        const res = await fetch(SYNC_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        resData = await res.json();
      }

      if (resData.success) {
        lastSyncTime = now;
        hasSyncedCurrentSession = true;
        if (chrome?.storage?.local) {
          chrome.storage.local.set({
            lastSyncData: payload,
            lastSyncTime: now,
            lastSyncSuccess: true,
            lastSyncMode: payload.syncSource
          });
        }
        showToast(`已成功同步最新创作者数据 (${payload.watchHours28d}h · ${payload.views28d}播放 · ${payload.currentSubscribers}订阅)`);
        console.log('[Pulse Companion] ✅ 同步成功:', payload);

        // Auto close if opened silently by background alarm
        if (window.location.search.includes('pulse_auto=1')) {
          setTimeout(() => {
            chrome.runtime?.sendMessage?.({ action: 'close_self' });
          }, 1200);
        }

        return { success: true, data: payload };
      } else {
        throw new Error(resData.error || 'Server rejected');
      }
    } catch (err) {
      // 本地监控服务未启动属于离线常态，使用 debug 级别避免在 chrome://extensions 产生警告堆叠
      console.debug('[Pulse Companion] 本地 Pulse 服务未响应 (离线常态):', err.message);
      if (isManual) showToast(`本地服务未响应 (${err.message})`, false);
      return { success: false, error: err.message };
    } finally {
      isSyncing = false;
    }
  }

  // Listen for manual sync requests from Popup or background worker
  chrome.runtime?.onMessage?.addListener((req, sender, sendResponse) => {
    if (req.action === 'manual_sync') {
      syncToPulse(true).then(sendResponse);
      return true; // Keep channel open
    } else if (req.action === 'get_current_metrics') {
      const m = extractStudioMetrics();
      sendResponse({ data: m });
    }
  });

  // Progressive Polling for SPA initialization
  let attemptCount = 0;
  const maxAttempts = 15;
  function attemptProgressiveSync() {
    if (hasSyncedCurrentSession || isSyncing) return;
    const payload = extractStudioMetrics();
    if (payload && (payload.watchHours28d > 0 || payload.views28d > 0 || payload.currentSubscribers > 0)) {
      syncToPulse(false);
      return;
    }
    attemptCount++;
    if (attemptCount < maxAttempts) {
      setTimeout(attemptProgressiveSync, 1200);
    }
  }

  setTimeout(attemptProgressiveSync, 1000);

  // MutationObserver for late DOM rendering
  const observer = new MutationObserver(() => {
    if (hasSyncedCurrentSession || isSyncing) return;
    if (document.querySelector('YTCD-CHANNEL-FACTS-ITEM, ytcd-entity-snapshot-item')) {
      attemptProgressiveSync();
    }
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }

  // Re-check periodically when user keeps Studio page open
  setInterval(() => {
    syncToPulse(false);
  }, 5 * 60 * 1000);
})();
