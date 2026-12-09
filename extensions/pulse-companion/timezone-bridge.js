// Pulse Monitor Companion - ChatGPT Timezone Bridge (Runs in ISOLATED world)
// 作用：在 ISOLATED 上下文中利用 chrome.runtime 特权与 background.js 通信，
// 避开 ChatGPT 网页自身的 connect-src CSP 限制，将最新节点时区转交给 MAIN 上下文的 timezone-spoof.js。
(function () {
  'use strict';

  function requestAndRelay() {
    try {
      if (!chrome.runtime?.id) return;
      chrome.runtime.sendMessage({ type: "DETECT_TIMEZONE" }, (response) => {
        if (chrome.runtime.lastError) return;
        const tz = response?.detected?.timezone || response?.timezoneGuard?.detectedTimezone;
        if (tz) {
          window.postMessage({ type: '__PULSE_SET_TIMEZONE__', timezone: tz }, '*');
        }
      });
    } catch (_) {}
  }

  // 1. 页面启动时先从 chrome.storage 缓存中快速取出并推给页面
  try {
    if (chrome.storage?.local) {
      chrome.storage.local.get(['timezoneGuard'], (items) => {
        const cachedTz = items?.timezoneGuard?.detectedTimezone;
        if (cachedTz) {
          window.postMessage({ type: '__PULSE_SET_TIMEZONE__', timezone: cachedTz }, '*');
        }
        // 2. 后台静默发起实时探测校准（无 CSP 阻断）
        requestAndRelay();
      });
    } else {
      requestAndRelay();
    }
  } catch (_) {
    requestAndRelay();
  }

  // 3. 响应来自 MAIN 页面脚本的显式刷新请求
  window.addEventListener('message', (ev) => {
    if (ev.source === window && ev.data && ev.data.type === '__PULSE_REQUEST_TIMEZONE__') {
      requestAndRelay();
    }
  });
})();
