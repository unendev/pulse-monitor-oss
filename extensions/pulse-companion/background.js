importScripts('social-api.js', 'social-daily.js');
SocialAPI.init();

// Pulse Monitor Companion - Background Service Worker (Dynamic Live Sniffing & Auto Background Sync)
// 包含:
// 1. YouTube Studio / 社媒后台静默同步
// 2. 书卷暗黄护眼主题配置与全局快捷键 (Alt+Shift+B)
// 3. ChatGPT 节点出口时区动态守护 (防 Model not found 404)

const SYNC_ENDPOINT = 'http://127.0.0.1:3600/api/youtube/sync';
const SPECIALIZED_REFRESH_ENDPOINT = 'http://127.0.0.1:3600/api/intel/specialized/refresh';
const DEFAULT_CHANNEL_ID = 'UCvSn-hZ5qNGLRc5G0DJyyZg';
const ALARM_NAME = 'pulse_youtube_sync_alarm';
const SOCIAL_ALARM_NAME = 'pulse_social_sync_alarm';
const SYNC_INTERVAL_MINUTES = 60; // Auto-sync every 60 minutes in background

const DEFAULT_BOOK_CONFIG = {
  globalEnabled: false, // 默认全局关闭，不挤兑 Dark Reader
  siteRules: {
    "gemini.google.com": true, // Gemini 默认开启
    "chatgpt.com": true,      // ChatGPT 默认开启
    "chat.openai.com": true   // ChatGPT 旧域名兼容
  },
  activePreset: "dracula",
  customSettings: {
    bg: "#282a36",
    text: "#f8f8f2",
    accent: "#bd93f9"
  },
  timezoneGuard: {
    enabled: true,                          // 默认开启时区守护
    mode: "auto",                           // "auto" (自动按出口IP对齐) | "custom" (固定时区)
    customTimezone: "America/Los_Angeles",  // 常用美西
    detectedTimezone: "America/Los_Angeles",// 缓存的探测时区
    detectedLocation: "美国 圣何塞",
    lastDetectedAt: null
  }
};

/**
 * 探测当前网络节点出口时区
 */
async function detectIpTimezone() {
  try {
    const res = await fetch("https://ipwho.is/", { signal: AbortSignal.timeout(4000) });
    if (res.ok) {
      const data = await res.json();
      if (data && data.timezone && data.timezone.id) {
        return {
          timezone: data.timezone.id,
          country: data.country || "",
          city: data.city || "",
          ip: data.ip || ""
        };
      }
    }
  } catch (e) {
    try {
      const res = await fetch("https://freeipapi.com/api/json", { signal: AbortSignal.timeout(4000) });
      if (res.ok) {
        const data = await res.json();
        if (data && data.timeZone) {
          return {
            timezone: data.timeZone,
            country: data.countryName || "",
            city: data.cityName || "",
            ip: data.ipAddress || ""
          };
        }
      }
    } catch (_) {}
  }
  return null;
}

// Global concurrency lock & debounce
let isStudioSyncing = false;
let lastStudioSyncTime = 0;
let isSocialSyncing = false;
let lastSocialSyncTime = 0;

// Initialize alarm & config on install or startup
chrome.runtime.onInstalled.addListener(() => {
  console.log('[Pulse Companion] 伴侣插件已安装/更新，配置定时任务与基础配置...');
  setupAlarm(true);
  chrome.action.setBadgeText({ text: 'ON' });
  chrome.action.setBadgeBackgroundColor({ color: '#38bdf8' });

  // 零侵入刚性铁律：安装/更新时绝不调用 chrome.tabs.create 主动弹开任何网页标签！

  // 初始化书卷护眼与时区配置
  chrome.storage.local.get(null, async (items) => {
    let siteRules = { ...DEFAULT_BOOK_CONFIG.siteRules, ...(items.siteRules || {}) };
    let timezoneGuard = { ...DEFAULT_BOOK_CONFIG.timezoneGuard, ...(items.timezoneGuard || {}) };

    if (timezoneGuard.enabled && timezoneGuard.mode === "auto") {
      const detected = await detectIpTimezone();
      if (detected) {
        timezoneGuard.detectedTimezone = detected.timezone;
        timezoneGuard.detectedLocation = `${detected.country} ${detected.city}`.trim();
        timezoneGuard.lastDetectedAt = Date.now();
      }
    }

    chrome.storage.local.set({
      ...DEFAULT_BOOK_CONFIG,
      ...items,
      siteRules,
      timezoneGuard
    });
  });
});

chrome.runtime.onStartup.addListener(() => {
  console.log('[Pulse Companion] 浏览器启动，恢复定时检查（每日采集按冷却与受控后台页面运行）...');
  setupAlarm(true);
  // 零侵入刚性铁律：开机冷启动与浏览器打开时，严禁无故弹开任何社媒或 Studio 标签！
});

async function setupAlarm(catchUp = false) {
  if(catchUp) await chrome.alarms.create('pulse_social_startup',{delayInMinutes:5});
  if (!await chrome.alarms.get(ALARM_NAME)) await chrome.alarms.create(ALARM_NAME, { periodInMinutes: SYNC_INTERVAL_MINUTES });
  if (!await chrome.alarms.get(SOCIAL_ALARM_NAME)) await chrome.alarms.create(SOCIAL_ALARM_NAME, { delayInMinutes: 5, periodInMinutes: 45 });
  await PulseSocialDaily.recover();
  const socialState = (await chrome.storage.local.get('socialDailyState')).socialDailyState || {};
  await PulseSocialDaily.reportStatus(socialState);
}
setupAlarm().catch(() => {});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    console.log('[Pulse Companion] ⏰ 定时闹钟触发，检查现有 YouTube Studio 标签数据...');
    performSilentSync(false);
  } else if (alarm.name === SOCIAL_ALARM_NAME || alarm.name === 'pulse_social_startup') {
    console.log('[Pulse Companion] 🌐 定时闹钟触发，执行社媒与专项情报服务端对账...');
    PulseSocialDaily.run().catch(() => {});
    performSocialSync(false);
  }
});

/**
 * 社媒（小红书/抖音/B站）同步
 * 优雅架构原则：
 * 1. 自然浏览优先：用户日常访问小红书、抖音、B站时，由 social-content.js 原生静默捕获，零弹窗、零侵入、零多余标签。
 * 2. 定时轮询仅触发后端本地对账 (SPECIALIZED_REFRESH_ENDPOINT)，绝不通过 chrome.tabs.create 强开页面骚扰用户。
 */
async function performSocialSync(isUserInitiated = false) {
  const now = Date.now();
  if (isSocialSyncing) {
    console.debug('[Pulse Companion] 社媒对账正在进行中，跳过重入');
    return { success: false, error: 'busy' };
  }
  if (!isUserInitiated && now - lastSocialSyncTime < 10 * 60 * 1000) {
    console.debug('[Pulse Companion] 距离上次社媒对账不足 10 分钟，跳过');
    return { success: false, error: 'throttled' };
  }

  isSocialSyncing = true;
  lastSocialSyncTime = now;

  try {
    console.log('[Pulse Companion] 🌐 正在执行社媒与专项情报对账 (零弹窗后端直连)...');
    // 唤醒后端本地对账引擎（拉取公开源与处理已回传内容）
    await fetch(SPECIALIZED_REFRESH_ENDPOINT, { method: 'POST', signal: AbortSignal.timeout(10000) });
    return { success: true, mode: 'backend_refresh' };
  } catch (err) {
    console.debug('[Pulse Companion] 社媒对账跳过:', err.message);
    return { success: false, error: err.message };
  } finally {
    isSocialSyncing = false;
  }
}

// Helper: Check Google login session
async function getGoogleSessionCookie() {
  const targetUrls = [
    'https://studio.youtube.com',
    'https://youtube.com',
    'https://www.youtube.com',
    'https://google.com'
  ];
  for (const url of targetUrls) {
    try {
      const c = await chrome.cookies.get({ url, name: 'SAPISID' });
      if (c && c.value) return c.value;
      const c2 = await chrome.cookies.get({ url, name: '__Secure-3PAPISID' });
      if (c2 && c2.value) return c2.value;
    } catch (_) {}
  }
  return null;
}

/**
 * YouTube Studio 数据同步
 * 优雅架构原则：
 * 1. 优先直连嗅探：若当前浏览器已打开了 Studio 标签，直接通过 content.js 毫秒级通信提取。
 * 2. 零干扰自律：若没有已打开的 Studio 标签，且当前不是用户主动在 Popup 触发（isUserInitiated=false），直接静默跳过，严禁无故弹开标签！
 * 3. 显式主动同步：只有当用户在插件 Popup 界面显式点击【⚡ 立即后台静默同步】时，才建立带防抖与超时自毁的临时标签。
 */
async function performSilentSync(isUserInitiated = false) {
  const now = Date.now();
  if (isStudioSyncing) {
    console.debug('[Pulse Companion] YouTube Studio 同步中，跳过重入');
    return { success: false, error: 'busy' };
  }
  if (!isUserInitiated && now - lastStudioSyncTime < 5 * 60 * 1000) {
    console.debug('[Pulse Companion] 距离上次 Studio 同步不足 5 分钟，跳过');
    return { success: false, error: 'throttled' };
  }

  isStudioSyncing = true;

  try {
    console.log(`[Pulse Companion] 🚀 正在执行 YouTube Studio 数据同步 (用户主动发起: ${isUserInitiated})...`);

    // Step 1: 检查是否已有活跃的 Studio 标签
    try {
      const tabs = await chrome.tabs.query({ url: '*://studio.youtube.com/*' });
      if (tabs.length > 0) {
        console.log(`[Pulse Companion] 发现 ${tabs.length} 个现有 Studio 标签，优先直连嗅探...`);
        for (const tab of tabs) {
          try {
            const resp = await chrome.tabs.sendMessage(tab.id, { action: 'manual_sync' });
            if (resp && resp.success) {
              console.log('[Pulse Companion] ✅ 通过现有标签快速同步成功:', resp.data);
              lastStudioSyncTime = Date.now();
              chrome.action.setBadgeText({ text: 'OK' });
              chrome.action.setBadgeBackgroundColor({ color: '#22c55e' });
              return resp;
            }
          } catch (_) {}
        }
      }
    } catch (_) {}

    // Step 2: 没有打开的 Studio 标签时的处理
    if (!isUserInitiated) {
      console.log('[Pulse Companion] ℹ️ 未发现活跃的 YouTube Studio 标签，静默跳过（零干扰原则：不开标签）');
      return { success: false, skipped: true, reason: 'no_active_tab' };
    }

    // 用户在 Popup 显式发起，且当前未开 Studio 标签时，才进入受控单次临时抓取
    const session = await getGoogleSessionCookie();
    if (!session) {
      console.debug('[Pulse Companion] 未在当前浏览器找到 Google 登录凭证，跳过本次手动同步');
      return { success: false, error: 'no_session' };
    }

    const studioUrl = `https://studio.youtube.com/channel/${DEFAULT_CHANNEL_ID}?pulse_auto=1`;
    const newTab = await chrome.tabs.create({ url: studioUrl, active: false });
    console.log(`[Pulse Companion] 🌐 用户显式发起：已创建后台临时标签 (ID: ${newTab.id})，等待页面就绪同步...`);

    // 15s 超时安全清理
    setTimeout(async () => {
      try {
        const tabCheck = await chrome.tabs.get(newTab.id);
        if (tabCheck) {
          await chrome.tabs.remove(newTab.id);
          console.log(`[Pulse Companion] 🧹 超时保护生效，已清理后台临时标签 (ID: ${newTab.id})`);
        }
      } catch (_) {}
    }, 15000);

    lastStudioSyncTime = Date.now();
    chrome.action.setBadgeText({ text: '...' });
    chrome.action.setBadgeBackgroundColor({ color: '#38bdf8' });
    return { success: true, mode: 'silent_background_tab', tabId: newTab.id };
  } catch (err) {
    console.debug('[Pulse Companion] 同步启动跳过:', err.message);
    return { success: false, error: err.message };
  } finally {
    isStudioSyncing = false;
  }
}

// 快捷键切换当前网站书卷暗黄护眼 (Alt+Shift+B)
chrome.commands.onCommand.addListener(async (command) => {
  if (command === "toggle-theme") {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url || tab.url.startsWith("chrome://") || tab.url.startsWith("edge://")) {
      return;
    }

    try {
      const url = new URL(tab.url);
      const hostname = url.hostname;

      chrome.storage.local.get(DEFAULT_BOOK_CONFIG, (rawConfig) => {
        const config = {
          ...DEFAULT_BOOK_CONFIG,
          ...rawConfig,
          siteRules: { ...DEFAULT_BOOK_CONFIG.siteRules, ...(rawConfig.siteRules || {}) },
          timezoneGuard: { ...DEFAULT_BOOK_CONFIG.timezoneGuard, ...(rawConfig.timezoneGuard || {}) }
        };
        const siteRules = config.siteRules;
        let currentState = !!config.globalEnabled;

        if (typeof siteRules[hostname] === "boolean") {
          currentState = siteRules[hostname];
        } else {
          for (const ruleDomain of Object.keys(siteRules)) {
            if (hostname.endsWith("." + ruleDomain) && typeof siteRules[ruleDomain] === "boolean") {
              currentState = siteRules[ruleDomain];
              break;
            }
          }
        }

        siteRules[hostname] = !currentState;

        chrome.storage.local.set({ siteRules }, () => {
          chrome.tabs.sendMessage(tab.id, {
            type: "BOOK_DARK_MODE_CONFIG_UPDATE",
            config: { ...config, siteRules }
          }).catch(() => {});
        });
      });
    } catch (e) {
      console.error("[Pulse Companion] Shortcut toggle error:", e);
    }
  }
});

// Message Listener for tabs and Popup
chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
  if (!req) return;

  if (req.action === 'get_social_capture_context') {
    sendResponse(PulseSocialDaily.context(sender.tab?.id)); return;
  }
  if (req.action === 'social_capture_result') {
    sendResponse({accepted:PulseSocialDaily.report(sender.tab?.id, req)}); return;
  }
  if (req.action === 'trigger_social_daily' && sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL('popup.html')) {
    PulseSocialDaily.run({retryFailed:req.retryFailed === true}).then(sendResponse).catch(() => sendResponse({success:false,error:'collection_failed'})); return true;
  }
  // 1. YouTube & Pulse Monitor 同步相关消息
  if (req.action === 'close_self' && sender.tab?.id) {
    if (PulseSocialDaily.context(sender.tab.id).managed) { sendResponse({closed:false}); return; }
    console.log(`[Pulse Companion] 🧹 收到标签自我关闭请求 (ID: ${sender.tab.id})`);
    chrome.tabs.remove(sender.tab.id).catch(() => {});
    chrome.action.setBadgeText({ text: 'OK' });
    chrome.action.setBadgeBackgroundColor({ color: '#22c55e' });
    sendResponse({ closed: true });
    return true;
  } else if (req.action === 'trigger_silent_sync') {
    performSilentSync(true).then(sendResponse);
    return true;
  } else if (req.action === 'ping_local') {
    fetch('http://127.0.0.1:3600/api/status', { signal: AbortSignal.timeout(2000) })
      .then(r => r.json())
      .then(d => sendResponse({ online: true, data: d }))
      .catch(e => sendResponse({ online: false, error: e.message }));
    return true;
  } else if (req.action === 'relay_sync_to_pulse') {
    fetch(SYNC_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.payload),
      signal: AbortSignal.timeout(5000)
    })
      .then(r => r.json())
      .then(d => sendResponse(d))
      .catch(e => sendResponse({ success: false, error: e.message }));
    return true;
  }

  // 2. 时区守护 (Timezone Guard) 相关消息
  if (req.type === "DETECT_TIMEZONE") {
    detectIpTimezone().then((detected) => {
      if (detected) {
        chrome.storage.local.get(DEFAULT_BOOK_CONFIG, (stored) => {
          const tzGuard = {
            ...DEFAULT_BOOK_CONFIG.timezoneGuard,
            ...(stored.timezoneGuard || {}),
            detectedTimezone: detected.timezone,
            detectedLocation: `${detected.country} ${detected.city}`.trim(),
            lastDetectedAt: Date.now()
          };
          chrome.storage.local.set({ timezoneGuard: tzGuard }, () => {
            sendResponse({ success: true, detected, timezoneGuard: tzGuard });
          });
        });
      } else {
        sendResponse({ success: false, error: "网络探测超时或不可用" });
      }
    });
    return true;
  }

  // 3. Pulse 服务健康度检测
  if (req.type === "CHECK_PULSE_STATUS") {
    fetch("http://127.0.0.1:3600/api/health", { signal: AbortSignal.timeout(1500) })
      .then((res) => res.json())
      .then((data) => sendResponse({ online: true, data }))
      .catch(() => sendResponse({ online: false }));
    return true;
  }
});
