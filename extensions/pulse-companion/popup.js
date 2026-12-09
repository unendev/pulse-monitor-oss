// Pulse Companion - Popup Controller (Silent Background + Timezone Guard + Book Dark Mode)

document.addEventListener('DOMContentLoaded', async () => {
  // ==========================================
  // 1. Navigation Tabs
  // ==========================================
  const tabBtns = document.querySelectorAll('.tab-btn');
  const tabPanels = document.querySelectorAll('.tab-panel');

  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.tab;
      tabBtns.forEach(b => b.classList.remove('active'));
      tabPanels.forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(targetId)?.classList.add('active');
    });
  });

  // ==========================================
  // 2. Tab 1: Pulse Monitor / YouTube Studio
  // ==========================================
  const statusPill = document.getElementById('service-status-pill');
  const statusText = document.getElementById('service-status-text');
  const tabTag = document.getElementById('studio-tab-tag');
  const btnManualSync = document.getElementById('btn-manual-sync');

  const elHours = document.getElementById('m-hours');
  const elSubs = document.getElementById('m-subs');
  const elViews = document.getElementById('m-views');
  const elYpp = document.getElementById('m-ypp');
  const elSyncTime = document.getElementById('sync-time');
  const elSyncMode = document.getElementById('sync-mode-tag');

  function renderDailySocial(state = {}) {
    const container = document.getElementById('daily-social-status');
    if (!container) return;
    container.replaceChildren();
    const labels = { success: '已更新', ok: '已更新', empty: '未获取到内容', error: '采集失败', running: '采集中', pending: '等待采集', skipped: '暂未采集' };
    for (const [platform, name] of [['bilibili', 'B站'], ['xiaohongshu', '小红书'], ['douyin', '抖音']]) {
      const entry = state[platform] || {};
      const row = document.createElement('div');
      row.className = 'daily-social-row';
      const title = document.createElement('span');
      title.textContent = name;
      const detail = document.createElement('span');
      const count = Number.isFinite(entry.count) ? entry.count : 0;
      const date = entry.lastSuccess ? new Date(entry.lastSuccess) : null;
      const time = date && Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
      const mode = entry.mode === 'api' ? '接口' : entry.mode ? '临时页面' : '';
      detail.textContent = `${labels[entry.status] || '尚未采集'}${['success', 'ok'].includes(entry.status) ? ` · ${count}条` : ''}${mode ? ` · ${mode}` : ''}${time ? ` · 最近成功 ${time}` : ''}`;
      if (entry.error) detail.title = String(entry.error);
      row.append(title, detail); container.append(row);
    }
  }
  const retrySocialButton = document.getElementById('daily-social-retry');
  const retrySocialResult = document.getElementById('daily-social-retry-result');
  retrySocialButton?.addEventListener('click', () => {
    retrySocialButton.disabled = true;
    retrySocialResult.textContent = '正在重试失败源，可稍后查看采集结果';
    try {
      chrome.runtime.sendMessage({ action: 'trigger_social_daily', retryFailed: true }, response => {
        retrySocialButton.disabled = false;
        if (chrome.runtime.lastError) {
          retrySocialResult.textContent = '连接中断，请稍后查看采集状态';
        } else if (response?.error === 'busy') {
          retrySocialResult.textContent = '采集正在进行，请稍后再试';
        } else if (!response?.success) {
          retrySocialResult.textContent = '未能启动重试，请稍后再试';
        } else if (!response.attempted) {
          retrySocialResult.textContent = '暂未到重试时间，或没有可重试来源';
        } else {
          retrySocialResult.textContent = `已重试 ${response.attempted} 个失败源，请查看上方结果`;
        }
      });
    } catch (_) {
      retrySocialButton.disabled = false;
      retrySocialResult.textContent = '未能启动重试，请稍后再试';
    }
  });
  chrome.storage.local.get('socialDailyState', data => renderDailySocial(data.socialDailyState));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.socialDailyState) renderDailySocial(changes.socialDailyState.newValue);
  });

  let hasServerRendered = false;

  function renderMetrics(data, timestamp) {
    if (!data) return;
    if (data.watchHours28d != null && data.watchHours28d > 0) {
      elHours.textContent = `${data.watchHours28d} h`;
    }
    if (data.currentSubscribers != null && data.currentSubscribers > 0) {
      elSubs.textContent = `${data.currentSubscribers} 人`;
    }
    if (data.views28d != null && data.views28d > 0) {
      elViews.textContent = Number(data.views28d).toLocaleString();
    }
    if (data.yppProgressPct != null && data.yppProgressPct > 0) {
      elYpp.textContent = `${data.yppProgressPct}%`;
    }

    if (timestamp) {
      const d = new Date(timestamp);
      elSyncTime.textContent = isNaN(d.getTime()) ? String(timestamp) : d.toLocaleTimeString();
    }
  }

  // Storage Cache for YouTube Studio
  chrome.storage?.local?.get(['lastSyncData', 'lastSyncTime', 'lastSyncMode'], (res) => {
    if (!hasServerRendered && res.lastSyncData) {
      const d = res.lastSyncData;
      if (d.watchHours28d > 0 || d.currentSubscribers > 0) {
        renderMetrics(d, res.lastSyncTime);
      }
      if (res.lastSyncMode && elSyncMode) {
        elSyncMode.textContent = res.lastSyncMode === 'pure_background' ? '后台静默API' : '页面嗅探';
      }
    }
  });

  // Query Local Server
  async function checkServer() {
    try {
      const res = await fetch('http://127.0.0.1:3600/api/status', { signal: AbortSignal.timeout(2000) });
      if (res.ok) {
        statusPill.className = 'status-pill online';
        statusText.textContent = '3600在线';
        const statusData = await res.json();
        if (statusData.youtube && statusData.youtube.currentSubscribers !== undefined) {
          hasServerRendered = true;
          const yt = statusData.youtube;
          renderMetrics(yt, yt.updatedAt || yt.fetchedAt);
          if (elSyncMode) elSyncMode.textContent = '服务缓存';
          if (!(yt.updatedAt || yt.fetchedAt)) elSyncTime.textContent = '时间未验证';
        }
      } else {
        throw new Error();
      }
    } catch (e) {
      if (!hasServerRendered) {
        statusPill.className = 'status-pill offline';
        statusText.textContent = '服务离线';
      }
    }
  }

  // Check Google Session
  try {
    const cookies = await chrome.cookies.getAll({ domain: 'youtube.com' });
    const hasGoogleAuth = cookies.some(c => c.name === 'SAPISID' || c.name === '__Secure-3PAPISID');
    if (hasGoogleAuth) {
      tabTag.className = 'tab-tag active';
      tabTag.textContent = '🟢 Google会话就绪';
    } else {
      tabTag.className = 'tab-tag not-active';
      tabTag.textContent = '⚠️ 需在浏览器登录Google';
    }
  } catch (e) {
    tabTag.className = 'tab-tag active';
    tabTag.textContent = '🟢 后台守护中';
  }

  checkServer();

  // Handle Background Silent Sync Button
  btnManualSync.addEventListener('click', async () => {
    btnManualSync.disabled = true;
    btnManualSync.innerHTML = '<span>正在请求 Studio 同步…</span>';

    try {
      chrome.runtime.sendMessage({ action: 'trigger_silent_sync' }, (res) => {
        if (chrome.runtime.lastError) {
          btnManualSync.innerHTML = `<span>❌ 通信错误: ${chrome.runtime.lastError.message}</span>`;
        } else if (res && res.success) {
          btnManualSync.innerHTML = '<span>已启动同步，请以上次同步时间为准</span>';
          checkServer();
        } else {
          btnManualSync.innerHTML = `<span>⚠️ 同步失败 (${res?.error || '无凭证'})</span>`;
        }

        setTimeout(() => {
          btnManualSync.disabled = false;
          btnManualSync.innerHTML = '<span>同步 Studio</span>';
        }, 2000);
      });
    } catch (err) {
      btnManualSync.disabled = false;
      btnManualSync.innerHTML = '<span>同步 Studio</span>';
    }
  });

  // ==========================================
  // 3. Tab 2: Timezone Guard (ChatGPT 对齐)
  // ==========================================
  const tzGuardToggle = document.getElementById('tz-guard-toggle');
  const tzActiveBadge = document.getElementById('tz-active-badge');
  const tzEffectiveVal = document.getElementById('tz-effective-val');
  const tzLocationVal = document.getElementById('tz-location-val');
  const tzOffsetVal = document.getElementById('tz-offset-val');
  const modeAuto = document.getElementById('mode-auto');
  const modeCustom = document.getElementById('mode-custom');
  const customTzSelect = document.getElementById('custom-tz-select');
  const btnDetectTz = document.getElementById('btn-detect-tz');

  function updateTzUI(tzGuard) {
    if (!tzGuard) return;
    tzGuardToggle.checked = !!tzGuard.enabled;
    if (tzGuard.enabled) {
      tzActiveBadge.textContent = '生效中';
      tzActiveBadge.className = 'tag-status';
    } else {
      tzActiveBadge.textContent = '已暂停';
      tzActiveBadge.className = 'tag-status disabled';
    }

    if (tzGuard.mode === 'custom') {
      modeCustom.checked = true;
      if (tzGuard.customTimezone) customTzSelect.value = tzGuard.customTimezone;
      tzEffectiveVal.textContent = tzGuard.customTimezone || 'America/Los_Angeles';
    } else {
      modeAuto.checked = true;
      tzEffectiveVal.textContent = tzGuard.detectedTimezone || 'America/Los_Angeles';
    }

    tzLocationVal.textContent = tzGuard.detectedLocation || '检测中 / 本地直连';

    try {
      const now = new Date();
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: tzEffectiveVal.textContent,
        timeZoneName: 'short'
      }).formatToParts(now);
      const namePart = parts.find(p => p.type === 'timeZoneName');
      tzOffsetVal.textContent = namePart ? namePart.value : 'UTC-7 (PDT)';
    } catch (_) {
      tzOffsetVal.textContent = 'UTC-7 (PDT)';
    }
  }

  // Load Timezone Guard config
  chrome.storage?.local?.get(['timezoneGuard'], (items) => {
    updateTzUI(items.timezoneGuard);
  });

  tzGuardToggle.addEventListener('change', () => {
    chrome.storage.local.get(['timezoneGuard'], (items) => {
      const tzGuard = { ...(items.timezoneGuard || {}), enabled: tzGuardToggle.checked };
      chrome.storage.local.set({ timezoneGuard: tzGuard }, () => updateTzUI(tzGuard));
    });
  });

  [modeAuto, modeCustom].forEach(radio => {
    radio.addEventListener('change', () => {
      const mode = modeAuto.checked ? 'auto' : 'custom';
      chrome.storage.local.get(['timezoneGuard'], (items) => {
        const tzGuard = {
          ...(items.timezoneGuard || {}),
          mode,
          customTimezone: customTzSelect.value
        };
        chrome.storage.local.set({ timezoneGuard: tzGuard }, () => updateTzUI(tzGuard));
      });
    });
  });

  customTzSelect.addEventListener('change', () => {
    if (modeCustom.checked) {
      chrome.storage.local.get(['timezoneGuard'], (items) => {
        const tzGuard = {
          ...(items.timezoneGuard || {}),
          mode: 'custom',
          customTimezone: customTzSelect.value
        };
        chrome.storage.local.set({ timezoneGuard: tzGuard }, () => updateTzUI(tzGuard));
      });
    }
  });

  btnDetectTz.addEventListener('click', () => {
    btnDetectTz.disabled = true;
    document.getElementById('btn-detect-text').textContent = '正在探测节点出口时区...';

    chrome.runtime.sendMessage({ type: 'DETECT_TIMEZONE' }, (res) => {
      btnDetectTz.disabled = false;
      document.getElementById('btn-detect-text').textContent = '立即探测当前节点 IP 时区';
      if (res && res.success && res.timezoneGuard) {
        updateTzUI(res.timezoneGuard);
      } else {
        alert('探测失败：' + (res?.error || '网络超时'));
      }
    });
  });

  // ==========================================
  // 4. Tab 3: Book Dark Mode Theme (书卷暗黄护眼)
  // ==========================================
  const currentHostnameEl = document.getElementById('current-hostname');
  const siteToggle = document.getElementById('site-toggle');
  const presetCards = document.querySelectorAll('.preset-card');
  const btnReset = document.getElementById('btn-reset');

  let currentHostname = 'chatgpt.com';

  // Get active tab hostname
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.url && !tab.url.startsWith('chrome://')) {
      const url = new URL(tab.url);
      currentHostname = url.hostname;
    }
  } catch (_) {}

  currentHostnameEl.textContent = currentHostname;

  function loadThemeConfig() {
    chrome.storage.local.get(null, (items) => {
      const siteRules = items.siteRules || { 'gemini.google.com': true, 'chatgpt.com': true, 'chat.openai.com': true };
      let isEnabled = !!items.globalEnabled;

      if (typeof siteRules[currentHostname] === 'boolean') {
        isEnabled = siteRules[currentHostname];
      } else {
        for (const ruleDomain of Object.keys(siteRules)) {
          if (currentHostname.endsWith('.' + ruleDomain) && typeof siteRules[ruleDomain] === 'boolean') {
            isEnabled = siteRules[ruleDomain];
            break;
          }
        }
      }

      siteToggle.checked = isEnabled;

      // Active Preset
      const activePreset = (!items.activePreset || items.activePreset === 'parchment' || items.activePreset === 'obsidian')
        ? 'dracula'
        : items.activePreset;
      presetCards.forEach(c => {
        c.classList.toggle('active', c.dataset.preset === activePreset);
      });
    });
  }

  loadThemeConfig();

  siteToggle.addEventListener('change', () => {
    chrome.storage.local.get(null, (items) => {
      const siteRules = { ...(items.siteRules || {}) };
      siteRules[currentHostname] = siteToggle.checked;
      chrome.storage.local.set({ siteRules }, () => {
        // Broadcast to active tab
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          if (tabs[0]?.id) {
            chrome.tabs.sendMessage(tabs[0].id, {
              type: 'BOOK_DARK_MODE_CONFIG_UPDATE',
              config: { ...items, siteRules }
            }).catch(() => {});
          }
        });
      });
    });
  });

  presetCards.forEach(card => {
    card.addEventListener('click', () => {
      const preset = card.dataset.preset;
      presetCards.forEach(c => c.classList.remove('active'));
      card.classList.add('active');

      chrome.storage.local.set({ activePreset: preset }, () => {
        chrome.storage.local.get(null, (all) => {
          chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (tabs[0]?.id) {
              chrome.tabs.sendMessage(tabs[0].id, {
                type: 'BOOK_DARK_MODE_CONFIG_UPDATE',
                config: all
              }).catch(() => {});
            }
          });
        });
      });
    });
  });

  btnReset.addEventListener('click', () => {
    if (confirm('是否恢复暗色护眼模式默认设置？')) {
      chrome.storage.local.set({
        globalEnabled: false,
        siteRules: { 'gemini.google.com': true, 'chatgpt.com': true, 'chat.openai.com': true },
        activePreset: 'dracula'
      }, () => {
        loadThemeConfig();
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          if (tabs[0]?.id) {
            chrome.tabs.sendMessage(tabs[0].id, { type: 'BOOK_DARK_MODE_CONFIG_UPDATE' }).catch(() => {});
          }
        });
      });
    }
  });
});
