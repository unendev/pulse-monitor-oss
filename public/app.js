// State management
let monitorData = null;
let isRefreshing = false;
let nextRefreshTimestamp = null;
let countdownTimer = null;
let currentActiveView = 'home';
try {
  const saved = localStorage.getItem('pulse_active_view');
  if (saved && ['home', 'monitor', 'orders', 'system', 'memos', 'todos', 'directions'].includes(saved)) {
    currentActiveView = saved;
  }
} catch (e) {}
window.currentActiveView = currentActiveView;

// DOM Elements
const lastUpdatedEl = document.getElementById('last-updated');
const countdownPill = document.getElementById('countdown-pill');
const steamHeartbeat = document.getElementById('steam-heartbeat');
const airportHeartbeat = document.getElementById('airport-heartbeat');
const refreshBtn = document.getElementById('refresh-btn');
const errorBanner = document.getElementById('error-banner');
const steamCardsContainer = document.getElementById('steam-cards-container');
const activityLogStream = document.getElementById('activity-log-stream');
const refreshCountBadge = document.getElementById('refresh-count-badge');

// Airport Elements
const airportNameEl = document.getElementById('airport-name');
const airportStatusBadge = document.getElementById('airport-status-badge');
const airportSourceBadge = document.getElementById('airport-source-badge');
const airportSourceSubtext = document.getElementById('airport-source-subtext');
const trafficRemainingEl = document.getElementById('traffic-remaining');
const trafficTotalEl = document.getElementById('traffic-total');
const trafficProgressBar = document.getElementById('traffic-progress-bar');
const trafficUsedPercentEl = document.getElementById('traffic-used-percent');
const trafficRemainingPercentEl = document.getElementById('traffic-remaining-percent');
const trafficUsedFormattedEl = document.getElementById('traffic-used-formatted');
const trafficUploadEl = document.getElementById('traffic-upload');
const trafficDownloadEl = document.getElementById('traffic-download');
const trafficExpireEl = document.getElementById('traffic-expire');
const trafficResetDayEl = document.getElementById('traffic-reset-day');
const trafficBurnRateEl = document.getElementById('traffic-burn-rate');
const navAirportPill = document.getElementById('nav-airport-pill');
const navAirportText = document.getElementById('nav-airport-text');
const navAirportDot = document.getElementById('nav-airport-dot');
const airportLinkBtn = document.getElementById('airport-link-btn');

// AIStudio Elements
const aistudioHeartbeat = document.getElementById('aistudio-heartbeat');
const aistudioStatusBadge = document.getElementById('aistudio-status-badge');
const aistudioStatusDot = document.getElementById('aistudio-status-dot');
const aistudioStatusTitle = document.getElementById('aistudio-status-title');
const aistudioPortLatency = document.getElementById('aistudio-port-latency');
const aistudioBrowser = document.getElementById('aistudio-browser');
const aistudioUptime = document.getElementById('aistudio-uptime');

// Intelligence & Creator Elements
const ruanyifengHeartbeat = document.getElementById('ruanyifeng-heartbeat');
const linuxdoHeartbeat = document.getElementById('linuxdo-heartbeat');
const ruanyifengIssueBadge = document.getElementById('ruanyifeng-issue-badge');
const ruanyifengLinkBtn = document.getElementById('ruanyifeng-link-btn');
const ruanyifengContent = document.getElementById('ruanyifeng-content');
const linuxdoBadge = document.getElementById('linuxdo-badge') || document.getElementById('linuxdo-count-badge');
const linuxdoContent = document.getElementById('linuxdo-content');
const upworkBadge = document.getElementById('upwork-count-badge');
const upworkConnectsBadge = document.getElementById('upwork-connects-badge');
const upworkContent = document.getElementById('upwork-content');
const youtubeChannelName = document.getElementById('youtube-channel-name');
const youtubeSubsBadge = document.getElementById('youtube-subs-badge');
const youtubeStudioBtn = document.getElementById('youtube-studio-btn');
const youtubeContent = document.getElementById('youtube-content');
const gamedevBadge = document.getElementById('gamedev-badge') || document.getElementById('gamedev-count-badge');
const gamedevContent = document.getElementById('gamedev-content');
let gamedevActiveCategory = 'all';
let cachedGamedevArticles = [];
const gcoresBadge = document.getElementById('gcores-count-badge');
const gcoresContent = document.getElementById('gcores-content');
let gcoresActiveTab = 'all';
let cachedGcoresData = null;
const gcoresTimelineCache = {};

// Modal Elements
const addModal = document.getElementById('add-modal');
const addItemModalBtn = document.getElementById('add-item-modal-btn');
const modalCloseBtn = document.getElementById('modal-close-btn');
const modalCancelBtn = document.getElementById('modal-cancel-btn');
const modalSubmitBtn = document.getElementById('modal-submit-btn');
const newItemId = document.getElementById('new-item-id');
const newItemAlias = document.getElementById('new-item-alias');
const newItemGame = document.getElementById('new-item-game');

/**
 * Update real-time countdown timer every second
 */
function startCountdown() {
  if (countdownTimer) clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    if (document.visibilityState === 'hidden') return;
    if (!nextRefreshTimestamp) {
      countdownPill.textContent = '⏱️ 下次同步: 待定';
      return;
    }
    const diffMs = nextRefreshTimestamp - Date.now();
    if (diffMs <= 0) {
      countdownPill.textContent = '⏱️ 正在自动轮询...';
      return;
    }
    const totalSecs = Math.floor(diffMs / 1000);
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    const str = `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    countdownPill.textContent = `⏱️ 下次自动同步: ${str}`;
  }, 1000);
}

/**
 * Fetch status from backend
 */
let statusFailCount = 0;
let statusRetryTimer = null;
async function fetchStatus(force = false) {
  if (statusRetryTimer) {
    clearTimeout(statusRetryTimer);
    statusRetryTimer = null;
  }
  if (!force && document.visibilityState === 'hidden') return;
  try {
    const res = await fetch('/api/status');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    statusFailCount = 0;
    monitorData = data;
    nextRefreshTimestamp = data.nextRefreshTime;
    renderDashboard(data);
    hideError();
    if (typeof updateNavTodoBadges === 'function') updateNavTodoBadges();
  } catch (err) {
    statusFailCount++;
    console.warn('FetchStatus Warning (retry ' + statusFailCount + '):', err.message);
    if (statusFailCount >= 3) {
      showError('主服务连接中断 (3600端口)，正在自动重连... (' + err.message + ')');
    }
    if (!monitorData && document.visibilityState !== 'hidden') {
      statusRetryTimer = setTimeout(() => fetchStatus(true), 2000);
    }
  }
}

/**
 * Trigger manual refresh
 */
async function triggerRefresh() {
  if (isRefreshing) return;
  isRefreshing = true;
  refreshBtn.classList.add('refreshing');
  const textEl = refreshBtn.querySelector('span');
  if (textEl) textEl.textContent = '同步中';

  try {
    const res = await fetch('/api/refresh', { method: 'POST' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await fetchStatus();
  } catch (err) {
    showError('立即刷新失败: ' + err.message);
  } finally {
    isRefreshing = false;
    refreshBtn.classList.remove('refreshing');
    if (textEl) textEl.textContent = '同步';
  }
}

/**
 * Render all cards
 */
function renderDashboard(data) {
  if (data.error) {
    showError(data.error);
  } else {
    hideError();
  }

  // Update header timestamp & badges
  if (data.lastUpdated && lastUpdatedEl) {
    const time = new Date(data.lastUpdated).toLocaleTimeString();
    lastUpdatedEl.textContent = `上次同步: ${time}`;
  }

  if (data.refreshCount !== undefined && refreshCountBadge) {
    refreshCountBadge.textContent = `已自动调度: ${data.refreshCount} 次`;
  }

  // Heartbeat badges
  if (steamHeartbeat && data.heartbeat?.steam) {
    const s = data.heartbeat.steam;
    if (s.status === 'ok') {
      steamHeartbeat.className = 'badge badge-success';
      steamHeartbeat.textContent = `Steam: 🟢 正常 (${s.latencyMs}ms)`;
    } else {
      steamHeartbeat.className = 'badge badge-danger';
      steamHeartbeat.textContent = `Steam: 🔴 异常`;
    }
  }

  if (airportHeartbeat && data.heartbeat?.airport) {
    airportHeartbeat.className = 'badge badge-info';
    airportHeartbeat.textContent = '机场: 🟢 实时直连';
  }

  if (ruanyifengHeartbeat && data.heartbeat?.ruanyifeng) {
    const r = data.heartbeat.ruanyifeng;
    ruanyifengHeartbeat.className = r.status === 'ok' ? 'badge badge-success' : 'badge badge-warning';
    ruanyifengHeartbeat.textContent = `周刊: 🟢 ${r.issue || '已同步'}`;
  }

  if (linuxdoHeartbeat && data.heartbeat?.linuxdo) {
    const l = data.heartbeat.linuxdo;
    linuxdoHeartbeat.className = l.status === 'ok' ? 'badge badge-info' : 'badge badge-warning';
    linuxdoHeartbeat.textContent = `LINUX DO: 🟢 ${l.count || 0}条前沿`;
  }

  // Top nav airport pills (always visible in navbar header)
  if (data.airport && typeof renderTopNavAirportPills === 'function') {
    const items = Array.isArray(data.airport) ? data.airport : [data.airport];
    renderTopNavAirportPills(items, data.isRefreshing);
  }

  // View-aware optimization:
  // If user is currently browsing another domain (memos, articles, todos, directions, home),
  // skip heavy innerHTML destruction and DOM reconstruction on invisible monitoring cards.
  if (currentActiveView !== 'monitor' && currentActiveView !== 'system') {
    return;
  }

  // Render Airport
  renderAirport(data.airport, data.isRefreshing);

  // Render Local AI Services & Host Sentinel
  renderChatGPT2API(data.chatgpt2api);
  renderGeminiProxy(data.geminiProxy);
  renderAIStudio(data.aistudio);
  renderChromeBridge(data.chromeBridge);
  renderHostSentinel(data.hostSentinel);
  renderMouseGuard(data.mouseGuard);

  // Render Tech Intelligence & Creator Monitoring
  renderLinuxdo(data.linuxdo);
  renderUpwork(data.upwork);
  renderYouTube(data.youtube);
  renderGamedev(data.gamedev);
  renderGcores(data.gcores);
  renderTwitter(data.twitter);
  renderTelegram(data.telegram);
  renderSocialStream();

  // Render Steam items
  renderSteam(data.steam);

  // Render Activity Logs
  renderLogs(data.logs);
}

// AI Digest Elements
const aiDigestPanel = document.getElementById('ai-digest-panel');
const aiDigestBadge = document.getElementById('ai-digest-badge');
const aiDigestTime = document.getElementById('ai-digest-time');
const aiGlobalPulse = document.getElementById('ai-global-pulse');
const aiDigestContent = document.getElementById('ai-digest-content');
const aiDigestRefreshBtn = document.getElementById('ai-digest-refresh-btn');

window.refreshAiDigest = async function(btn) {
  const targetBtn = btn || document.getElementById('ai-digest-refresh-btn');
  if (targetBtn) {
    targetBtn.disabled = true;
    targetBtn.style.opacity = '0.5';
    targetBtn.textContent = '🔄 提炼中...';
  }
  try {
    const res = await fetch('/api/ai-digest/refresh', { method: 'POST' });
    const data = await res.json();
    if (data.success && data.aiDigest) {
      renderAiDigest(data.aiDigest);
    }
  } catch (err) {
    console.error('重新提炼失败:', err);
  } finally {
    if (targetBtn) {
      targetBtn.disabled = false;
      targetBtn.style.opacity = '1';
      targetBtn.textContent = '🔄 重新提炼';
    }
  }
};

window.restartAiEngine = async function(btn) {
  const targetBtn = btn || document.getElementById('ai-engine-restart-btn');
  const originalLabel = targetBtn ? targetBtn.textContent : '⚡ 重启引擎';
  if (targetBtn) {
    targetBtn.disabled = true;
    targetBtn.style.opacity = '0.6';
    targetBtn.textContent = '⚡ 重启中...';
  }
  try {
    const res = await fetch('/api/aistudio/restart', { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      if (targetBtn) targetBtn.textContent = '✅ 已重启';
      await new Promise(r => setTimeout(r, 2000));
      await fetchStatus();
    } else {
      showError('AI 引擎重启失败: ' + (data.error || '未知错误'));
    }
  } catch (err) {
    showError('AI 引擎重启请求异常: ' + err.message);
  } finally {
    if (targetBtn) {
      targetBtn.disabled = false;
      targetBtn.style.opacity = '1';
      targetBtn.textContent = originalLabel;
    }
  }
};

if (aiDigestRefreshBtn) {
  aiDigestRefreshBtn.addEventListener('click', () => window.refreshAiDigest(aiDigestRefreshBtn));
}

/**
 * Helpers for AI Intelligence Digest & Citations
 */
function getPillClass(type) {
  if (type === 'xiaoheihe') return 'xhh';
  if (type === 'reddit') return 'reddit';
  if (type === 'indienova') return 'indienova';
  if (type === 'linuxdo') return 'linuxdo';
  if (type === 'twitter') return 'twitter';
  if (type === 'telegram') return 'telegram';
  if (type === 'ruanyifeng') return 'ruanyifeng';
  if (type === 'youtube') return 'youtube';
  if (type === 'airport') return 'airport';
  return 'indienova';
}

function getSourceIcon(type) {
  if (type === 'reddit') return '👾';
  if (type === 'indienova') return '🎮';
  if (type === 'xiaoheihe') return '⬛';
  if (type === 'linuxdo') return '🐧';
  if (type === 'twitter') return '𝕏';
  if (type === 'telegram') return '✈️';
  if (type === 'ruanyifeng') return '📖';
  if (type === 'youtube') return '▶️';
  return '📌';
}

function getPillLabel(src) {
  let name = (src?.name || '来源').trim();
  if (src?.type === 'twitter') return `𝕏 ↗`;
  if (src?.type === 'reddit') return `Reddit ↗`;
  if (name.length > 10) {
    name = name.replace(/\s*\([^)]*$/, '').slice(0, 9) + '…';
  }
  return `${name} ↗`;
}

function formatVerdictMarkdown(text = '', evidenceMap = new Map()) {
  if (!text || typeof text !== 'string') return '';
  const rawText = text.trim();

  // Helper for inline markdown & streamlined citation pills
  const renderInline = (str = '') => {
    let s = escapeHtml(str);
    s = s.replace(/`([^`]+)`/g, '<code class="chat-inline-code">$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener" class="verdict-inline-link">$1 ↗</a>');

    // Replace [E1], [E2] with streamlined high-end citation pills (retaining essential post titles)
    s = s.replace(/\[(E\d+)\]/g, (match, citeId) => {
      const cite = evidenceMap.get(citeId);
      if (!cite) return '';
      const pillClass = getPillClass(cite.sourceType);
      const icon = getSourceIcon(cite.sourceType);
      let shortSrc = cite.sourceName || '';
      if (shortSrc.includes('科技圈')) shortSrc = '在花科技';
      else if (shortSrc.includes('移民线报')) shortSrc = '移民线报';
      else if (shortSrc.includes('小黑盒')) shortSrc = '小黑盒';
      else if (shortSrc.includes('LINUX DO')) shortSrc = 'LINUX DO';
      else if (shortSrc.toLowerCase().includes('indienova') || cite.sourceType === 'indienova') shortSrc = 'IndieNova';
      else if (shortSrc.includes('𝕏') || cite.sourceType === 'twitter') shortSrc = '𝕏';
      else if (shortSrc.includes('Reddit')) shortSrc = 'Reddit';
      else if (shortSrc.includes('周刊')) shortSrc = '科技周刊';
      if (shortSrc !== 'IndieNova' && shortSrc.length > 8) shortSrc = shortSrc.slice(0, 8);

      // Avoid duplicate "𝕏 𝕏" when icon already shows 𝕏
      if (cite.sourceType === 'twitter' || shortSrc === '𝕏') {
        shortSrc = '';
      }

      const title = cite.headline || cite.title || '';
      const displayTitle = title.replace(/^【[^】]+】\s*/, '').trim() || title;
      const takeaway = cite.takeaway || '';
      const scoreLine = cite.score ? `\n📊 五轴评分: ${cite.score}分` : '';
      const condLine = Array.isArray(cite.conditions) && cite.conditions.length > 0
        ? `\n⚠️ 适用条件: ${cite.conditions.join('；')}`
        : '';
      const entLine = Array.isArray(cite.entities) && cite.entities.length > 0
        ? `\n🏷️ 关联实体: ${cite.entities.join('、')}`
        : '';
      const tooltip = `${title}\n\n🔍 核心要点: ${takeaway}${scoreLine}${condLine}${entLine}\n\n(点击直达原帖，悬停右侧可点击 🎯 定位卡片 / 💬 AI 探讨 / 💡 转存闪念)`;

      return `<span class="verdict-cite-pill ${pillClass}" data-cite-id="${citeId}">` +
        `<a href="${escapeHtml(cite.url || '#')}" target="_blank" rel="noopener" class="cite-pill-link" title="${escapeHtml(tooltip)}">` +
          `<span class="cite-pill-icon" onclick="event.preventDefault(); event.stopPropagation(); window.scrollToInsightCard('${citeId}')" title="🎯 点击直达定位下方详细卡片">${icon}</span>` +
          (shortSrc ? `<span class="cite-pill-name">${escapeHtml(shortSrc)}</span>` : '') +
          (displayTitle ? `<span class="cite-pill-sep">·</span><span class="cite-pill-title">${escapeHtml(displayTitle)}</span>` : '') +
          (cite.score ? `<span class="cite-pill-score">${cite.score}</span>` : '') +
          `<span class="cite-pill-arrow">↗</span>` +
        `</a>` +
        `<span class="cite-pill-actions-popover">` +
          `<button type="button" class="cite-pill-discuss cite-pill-locate" onclick="event.preventDefault(); event.stopPropagation(); window.scrollToInsightCard('${citeId}')" title="🎯 平滑定位至下方详细情报卡片">🎯</button>` +
          `<button type="button" class="cite-pill-discuss" onclick="event.preventDefault(); event.stopPropagation(); window.openChatWithEvidence('${citeId}')" title="与 AI 就此实证深入探讨">💬</button>` +
          `<button type="button" class="cite-pill-discuss cite-pill-memo" onclick="event.preventDefault(); event.stopPropagation(); window.saveEvidenceAsMemo('${citeId}')" title="一键转存为闪念微记">💡</button>` +
        `</span>` +
      `</span>`;
    });
    return s;
  };

  // Render channel body by splitting markdown bullets (* / - / •) or multi-citation long blocks into distinct breathing rows
  const renderChannelBody = (rawBody = '', isLead = false) => {
    let normalized = rawBody
      .replace(/\r\n/g, '\n')
      // Split inline bullets even when preceded by [E1], punctuation, or space
      .replace(/([^\n])\s*[-*•]\s+(?=\*\*|【|[①②③④⑤])/g, '$1\n* ')
      .trim();

    let lines = normalized
      .split(/\n+/)
      .map(l => l.trim())
      .filter(l => l && !/^(?:#{1,6}\s+.*(?:全域情报|全盘定调|全源深潜|五大雷达))/.test(l))
      .map(l => l.replace(/^#{1,6}\s+/, '').trim())
      .filter(Boolean);

    // If LLM returned a single dense wall of text with multiple [E#] citations, split after [E#] + sentence-ending punctuation
    if (!isLead && lines.length === 1 && normalized.length > 100 && !/^[-*•]\s+/.test(lines[0])) {
      const autoSplit = normalized
        .replace(/(\[E\d+\][。；！？])\s*(?=[^\s])/g, '$1\n')
        .split(/\n+/)
        .map(l => l.replace(/^#{1,6}\s+/, '').trim())
        .filter(Boolean);
      if (autoSplit.length > 1) {
        lines = autoSplit;
      }
    }

    if (lines.length <= 1 && !/^[-*•]\s+/.test(lines[0] || '')) {
      return `<div class="channel-para">${renderInline(lines[0] || normalized)}</div>`;
    }

    return lines.map(line => {
      const cleanLine = line.replace(/^[-*•]\s+/, '').replace(/^#{1,6}\s+/, '').trim();
      return `<div class="channel-bullet-item">${renderInline(cleanLine)}</div>`;
    }).join('');
  };

  // Robust structured section detection and extraction
  const hasSections = rawText.includes('全盘定调') || rawText.includes('全源深潜') || rawText.includes('五大雷达');

  if (hasSections) {
    let leadText = '';
    let radarText = '';

    // Extract Section 1 (全盘定调) and Section 2 (全源深潜)
    const radarIdx = rawText.search(/(?:^|\n)(?:#{1,4}\s+|[0-9]\.\s*|\*\*)?[^\n]*?(?:全源深潜|五大雷达)/);
    if (radarIdx !== -1) {
      leadText = rawText.slice(0, radarIdx).trim();
      radarText = rawText.slice(radarIdx).trim();
    } else {
      leadText = rawText.trim();
    }

    // Clean leadText: strip leading heading lines and prefix labels without swallowing body text
    leadText = leadText
      .replace(/^[\s\S]*?全盘定调.*?(?:[：:]|\n)\s*/, '')
      .replace(/^(?:#{1,6}\s+[^\n]*\n*)+/, '')
      .replace(/\n+---+\s*$/, '')
      .trim();

    // Clean radarText: strip section header
    radarText = radarText.replace(/^(?:#{1,6}\s+|[0-9]\.\s*|\*\*)?[^\n]*?(?:全源深潜|五大雷达)[^\n]*\n*/, '').trim();

    // Split ONLY by genuine channel header lines (either starting with ###/#### or a leading channel emoji)
    const channelPattern = /(?:^|\n)(?=(?:#{3,5}\s+|(?:[-*•]\s+)?(?:🎮|🔥|🐧|𝕏|✈️|👾)))/u;
    const channelBlocks = radarText.split(channelPattern).filter(b => b.trim().length > 10);

    const channels = channelBlocks.map(block => {
      const trimmed = block.trim();
      const firstLineEnd = trimmed.indexOf('\n');
      let title = firstLineEnd === -1 ? trimmed : trimmed.slice(0, firstLineEnd);
      let body = firstLineEnd === -1 ? '' : trimmed.slice(firstLineEnd + 1).trim();

      // Clean title and deduplicate repeated leading icons like "𝕏 𝕏"
      title = title
        .replace(/^[-*•#\s]+/, '')
        .replace(/\*\*/g, '')
        .replace(/^(𝕏)\s+\1\s*/u, '$1 ')
        .trim();

      const colonIdx = title.indexOf('：') !== -1 ? title.indexOf('：') : title.indexOf(':');
      if (colonIdx !== -1 && colonIdx < 28) {
        const extra = title.slice(colonIdx + 1).trim();
        title = title.slice(0, colonIdx).trim();
        if (extra) {
          body = extra + (body ? '\n' + body : '');
        }
      }

      return { title, content: body };
    }).filter(ch => ch.content && ch.content.trim().length > 0);

    let channelsHtml = '';
    if (leadText) {
      channelsHtml += `
        <article class="editorial-channel-item editorial-lead-cell">
          <div class="channel-item-header">
            <span class="channel-item-title">🌐 全盘定调·核心脉络</span>
            <span class="lead-cell-tag">全景总纲</span>
          </div>
          <div class="channel-item-body">${renderChannelBody(leadText, true)}</div>
        </article>
      `;
    }

    for (const channel of channels) {
      if (!channel.content) continue;
      channelsHtml += `
        <article class="editorial-channel-item">
          <div class="channel-item-header">
            <span class="channel-item-title">${escapeHtml(channel.title)}</span>
          </div>
          <div class="channel-item-body">${renderChannelBody(channel.content)}</div>
        </article>
      `;
    }

    return `<div class="verdict-editorial-container"><div class="editorial-channels-grid">${channelsHtml || renderInline(radarText)}</div></div>`;
  }

  // Graceful fallback for arbitrary markdown text
  let html = renderInline(rawText);
  html = html.replace(/```(?:[a-zA-Z0-9_\-]+)?\s*([\s\S]*?)```/g, '<pre class="chat-code-block"><code>$1</code></pre>');
  html = html.replace(/(?:^|\n)####\s+([^\n]+)/g, '<h5 class="chat-h5" style="font-size:0.92rem;font-weight:700;margin:12px 0 6px 0;color:var(--text-primary);">$1</h5>');
  html = html.replace(/(?:^|\n)###\s+([^\n]+)/g, '<h4 class="chat-h4">$1</h4>');
  html = html.replace(/(?:^|\n)##\s+([^\n]+)/g, '<h3 class="chat-h3">$1</h3>');
  html = html.replace(/(?:^|\n)(\d+)\.\s+([^\n]+)/g, '<div class="chat-oli"><span class="chat-ol-num">$1.</span> $2</div>');
  html = html.replace(/(?:^|\n)\s*[-•*]\s+([^\n]+)/g, '<li class="chat-li">$1</li>');
  html = html.replace(/(<li class="chat-li">[\s\S]*?<\/li>)+/g, '<ul class="chat-ul">$&</ul>');
  html = html.replace(/\n+(?=<(?:h3|h4|ul|li|div|pre))/g, '');
  html = html.replace(/(<\/(?:h3|h4|ul|li|div|pre)>)\n+/g, '$1');
  html = html.replace(/\n{2,}/g, '<br>').replace(/\n/g, '<br>');
  return html;
}

window.openChatWithEvidence = function(citeId) {
  const item = window._currentEvidenceMap?.get(citeId);
  if (!item) return;

  const titleStr = item.headline || item.title || '';
  activeChatContext = {
    headline: titleStr,
    takeaway: item.takeaway,
    source: {
      name: item.sourceName,
      type: item.sourceType,
      url: item.url,
      title: item.title
    },
    fullText: item.fullText || item.takeaway
  };

  const drawer = document.getElementById('ai-chat-drawer');
  const contextText = document.getElementById('chat-context-text');
  const contextBar = document.getElementById('chat-context-bar');

  if (drawer) drawer.classList.remove('hidden');
  if (contextText) {
    contextText.innerHTML = `聚焦研讨: <strong>${escapeHtml(titleStr)}</strong> <span class="context-src-tag">${escapeHtml(item.sourceName || '')}</span>`;
  }
  if (contextBar) contextBar.classList.add('has-context');

  const input = document.getElementById('chat-input-text');
  if (input) {
    input.placeholder = `针对《${titleStr.slice(0, 22)}》探讨底层实现、机制或避坑...`;
    input.focus();
  }
};

window.saveEvidenceAsMemo = function(citeId) {
  const item = window._currentEvidenceMap?.get(citeId);
  if (!item) return;
  if (window.MemosHub?.openWithIntelligence) {
    window.MemosHub.openWithIntelligence({
      title: item.title || item.headline,
      url: item.url,
      source: item.sourceName || item.sourceType,
      takeaway: item.takeaway || item.fullText
    });
  }
};

window.scrollToInsightCard = function(citeId) {
  if (!citeId) return;

  // 1. Expand the raw sections grid if it is collapsed
  const rawGrid = document.getElementById('ai-raw-sections-grid');
  const toggleBtn = document.getElementById('ai-sections-toggle-btn');
  if (rawGrid && rawGrid.classList.contains('collapsed')) {
    rawGrid.classList.remove('collapsed');
    window._aiSectionsExpanded = true;
    try {
      localStorage.setItem('pulse_ai_sections_expanded', 'true');
    } catch (_) {}
    if (toggleBtn) {
      toggleBtn.classList.add('active');
      const total = (window._latestAiDigest?.sections || window._currentDigestSections || []).reduce((a, s) => a + (s.insights?.length || 0), 0) || '';
      toggleBtn.innerText = `🔼 收起原始卡片 ${total ? `(${total}条)` : ''}`;
    }
  }

  // 2. Locate target card by data-cite-id or id
  const targetCard = document.querySelector(`.ai-insight-item[data-cite-id="${citeId}"]`) ||
                     document.getElementById(`insight-item-${citeId}`);
  if (!targetCard) {
    console.warn(`[ScrollToCard] Insight card for ${citeId} not found in DOM`);
    return;
  }

  // Use requestAnimationFrame to ensure uncollapsed layout has been computed
  requestAnimationFrame(() => {
    // 3. Smoothly scroll container and page into viewport center
    const sectionBox = targetCard.closest('.ai-section-box');
    if (sectionBox) {
      sectionBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });

    // 4. Trigger pulsing glow visual highlight
    targetCard.classList.remove('card-highlight-pulse');
    void targetCard.offsetWidth; // Force CSS reflow
    targetCard.classList.add('card-highlight-pulse');
    setTimeout(() => {
      targetCard.classList.remove('card-highlight-pulse');
    }, 2800);
  });
};

window.scrollToVerdictPill = function(citeId) {
  if (!citeId) return;
  const pills = document.querySelectorAll(`.verdict-cite-pill[data-cite-id="${citeId}"]`);
  if (!pills || pills.length === 0) {
    console.warn(`[ScrollToVerdict] Verdict pill for ${citeId} not found in DOM`);
    return;
  }

  pills[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
  pills.forEach(pill => {
    pill.classList.remove('pill-highlight-pulse');
    void pill.offsetWidth;
    pill.classList.add('pill-highlight-pulse');
    setTimeout(() => {
      pill.classList.remove('pill-highlight-pulse');
    }, 2500);
  });
};

/**
 * Render AI Intelligence Digest
 */
function renderAiDigest(digest) {
  if (!aiDigestPanel || !aiDigestContent) return;
  if (!digest || digest.status !== 'ok') {
    aiDigestContent.innerHTML = `<div class="empty-placeholder" style="padding: 15px; text-align: center; color: var(--text-muted);">暂无 AI 情报提炼</div>`;
    return;
  }

  window._latestAiDigest = digest;
  const sections = Array.isArray(digest.sections) ? digest.sections : [];
  if (sections.length === 0) {
    aiDigestContent.innerHTML = `<div class="empty-placeholder">暂无结构化洞察</div>`;
    return;
  }

  // Sanitize title to avoid repeating emoji or icon prefix
  function formatSectionTitle(icon, rawTitle) {
    let cleanTitle = (rawTitle || '').trim();
    if (icon && cleanTitle.startsWith(icon)) {
      cleanTitle = cleanTitle.slice(icon.length).trim();
    }
    cleanTitle = cleanTitle.replace(/^[\p{Emoji_Presentation}\p{Extended_Pictographic}\u200d\uFE0F\s]+/u, '').trim();
    return `<span>${icon || '📌'}</span> <span>${escapeHtml(cleanTitle || rawTitle)}</span>`;
  }

  // Keep global reference for chat context lookup
  window._currentDigestSections = sections;

  // Build evidence registry and map
  window._currentEvidenceList = Array.isArray(digest.evidenceList) ? [...digest.evidenceList] : [];
  window._currentEvidenceMap = new Map(window._currentEvidenceList.map(e => [e.citeId, e]));

  // Fallback if evidenceList not yet constructed in old cache: dynamically generate from sections
  if (window._currentEvidenceMap.size === 0) {
    let counter = 1;
    sections.forEach(sec => {
      (sec.insights || []).forEach(ins => {
        const citeId = ins.citeId || `E${counter++}`;
        ins.citeId = citeId;
        const item = {
          citeId,
          domain: sec.title,
          sourceType: ins.source?.type || 'community',
          sourceName: ins.source?.name || sec.title,
          title: ins.source?.title || ins.headline,
          headline: ins.headline,
          takeaway: ins.takeaway,
          url: ins.source?.url || '',
          fullText: ins.source?.fullText || ins.takeaway
        };
        window._currentEvidenceList.push(item);
        window._currentEvidenceMap.set(citeId, item);
      });
    });
  }

  const aiHealth = digest.aiHealth || { healthy: true, consecutiveFailures: 0 };
  const hasJitter = !aiHealth.healthy || (aiHealth.consecutiveFailures > 0 && aiHealth.lastError);

  // Extract calm ambient time display (e.g. 14:39)
  let timeStr = digest.summaryTime || '';
  if (!timeStr && (aiHealth.lastSuccessTime || digest.generatedAt)) {
    try {
      timeStr = new Date(aiHealth.lastSuccessTime || digest.generatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    } catch (_) {}
  }
  const cleanTime = timeStr || '已持久化';

  let healthBadgeHtml = '';
  if (hasJitter) {
    const hint = escapeHtml(aiHealth.lastError || '后台自动巡检中');
    healthBadgeHtml = `<span class="badge badge-success ai-health-pill" title="后台自动巡检自愈中 · 偶发提示: ${hint}">🟢 快照 · ${escapeHtml(cleanTime)} (后台自动巡检中)</span>`;
  } else {
    healthBadgeHtml = `<span class="badge badge-success ai-health-pill" title="全域数据已就绪，当前为最新全盘研判快照">🟢 快照 · ${escapeHtml(cleanTime)}</span>`;
  }

  const totalInsights = sections.reduce((sum, s) => sum + (s.insights?.length || 0), 0);
  if (window._aiSectionsExpanded === undefined) {
    try {
      window._aiSectionsExpanded = localStorage.getItem('pulse_ai_sections_expanded') === 'true';
    } catch (_) {}
  }
  const isSectionsExpanded = Boolean(window._aiSectionsExpanded);
  const isStoriesExpanded = Boolean(window._aiStoriesExpanded);

  window.filterByEntityFromIntel = function(entityName) {
    if (!entityName) return;
    if (window.MemosHub?.filterByEntity) {
      window.MemosHub.filterByEntity(entityName);
    }
  };

  window.toggleAiSections = function(btn) {
    const grid = document.getElementById('ai-raw-sections-grid');
    if (!grid) return;
    window._aiSectionsExpanded = grid.classList.contains('collapsed');
    grid.classList.toggle('collapsed', !window._aiSectionsExpanded);
    try {
      localStorage.setItem('pulse_ai_sections_expanded', String(window._aiSectionsExpanded));
    } catch (_) {}
    if (btn) {
      btn.classList.toggle('active', window._aiSectionsExpanded);
      btn.innerHTML = window._aiSectionsExpanded ? `🔼 收起原始卡片 (${totalInsights}条)` : `📂 原始卡片 (${totalInsights}条)`;
    }
  };

  window.toggleAiStories = async function(btn) {
    const panel = document.getElementById('ai-stories-cluster-panel');
    if (!panel) return;
    window._aiStoriesExpanded = panel.classList.contains('collapsed');
    panel.classList.toggle('collapsed', !window._aiStoriesExpanded);
    if (btn) {
      btn.classList.toggle('active', window._aiStoriesExpanded);
      btn.innerHTML = window._aiStoriesExpanded ? `🔼 收起事件归组` : `📊 7日事件归组`;
    }
    if (window._aiStoriesExpanded) {
      const body = document.getElementById('ai-stories-cluster-body');
      if (body) body.innerHTML = `<div class="loading-placeholder" style="padding: 12px;">正在读取近7日事件归组数据...</div>`;
      try {
        const res = await fetch('/api/intel/stories?days=7&limit=30');
        const data = await res.json();
        if (data.success && Array.isArray(data.stories) && body) {
          body.innerHTML = data.stories.map(st => {
            const scoreTier = st.maxScore >= 78 ? 'high' : (st.maxScore >= 65 ? 'mid' : 'normal');
            const statusText = st.sourceCount > 1 ? `${st.sourceCount} 源聚合` : (st.status === 'followup' ? '后续进展' : '新收录');
            const firstItem = st.items?.[0] || {};
            return `
              <div class="intel-story-card" ${firstItem.url ? `data-nav-url="${escapeHtml(firstItem.url)}"` : ''}>
                <div class="intel-story-head">
                  <div class="intel-story-title-wrap">
                    <span class="ai-score-badge score-${scoreTier}">${st.maxScore || 70}分</span>
                    <span class="ai-cluster-badge ${st.status === 'followup' ? 'is-followup' : ''}">${escapeHtml(statusText)}</span>
                    <a href="${escapeHtml(firstItem.url || '#')}" target="_blank" rel="noopener" class="intel-story-title">${escapeHtml(st.title)} ↗</a>
                  </div>
                  <span class="intel-story-domain">${escapeHtml(st.domain || '')}</span>
                </div>
                ${firstItem.takeaway ? `<div class="intel-story-takeaway">${escapeHtml(firstItem.takeaway)}</div>` : ''}
                ${(st.conditions && st.conditions.length > 0) ? `
                  <div class="ai-insight-conditions">
                    ${st.conditions.map(c => `<span class="ai-condition-pill">适用条件: ${escapeHtml(c)}</span>`).join('')}
                  </div>
                ` : ''}
                ${(st.entities && st.entities.length > 0) ? `
                  <div class="ai-insight-entities">
                    ${st.entities.map(ent => `<button type="button" class="ai-entity-link-chip" onclick="window.filterByEntityFromIntel('${escapeHtml(ent)}')" title="查看「${escapeHtml(ent)}」关联笔记与近期情报">🏷️ ${escapeHtml(ent)}</button>`).join('')}
                  </div>
                ` : ''}
              </div>
            `;
          }).join('') || `<div class="empty-placeholder">暂无事件归组记录</div>`;
        }
      } catch (err) {
        if (body) body.innerHTML = `<div class="empty-placeholder">加载事件归组失败: ${escapeHtml(err.message)}</div>`;
      }
    }
  };

  function renderAxesTooltip(ins) {
    if (!ins.axes) return `综合评分: ${ins.score || 70}分`;
    const a = ins.axes;
    return `五轴加权总分: ${ins.score}分 (${ins.contentType || 'opinion_analysis'})\n` +
      `· 实质份量 (sig): ${a.sig}/10\n` +
      `· 信息增量 (nov): ${a.nov}/10\n` +
      `· 证据强度 (cred): ${a.cred}/10\n` +
      `· 受众共振 (reson): ${a.reson}/10\n` +
      `· 立即可用 (act): ${a.act}/10`;
  }

  aiDigestContent.innerHTML = `

    ${(digest.globalVerdict || digest.globalPulse) ? `
      <div class="ai-verdict-banner">
        <div class="ai-verdict-header">
          <div class="ai-verdict-tag">
            <span class="ai-verdict-icon">🧠</span>
            <span class="ai-verdict-title">AI 全局宏观研判</span>
          </div>
          <div class="ai-header-actions">
            ${healthBadgeHtml}
            <button id="ai-stories-toggle-btn" class="btn-icon-subtle ${isStoriesExpanded ? 'active' : ''}" onclick="window.toggleAiStories(this)" title="查看按事件五元组去重归组的近7日滚动情报库">${isStoriesExpanded ? `🔼 收起事件归组` : `📊 7日事件归组`}</button>
            <button id="ai-sections-toggle-btn" class="btn-icon-subtle ${isSectionsExpanded ? 'active' : ''}" onclick="window.toggleAiSections(this)" title="展开/收起 5 大分类结构化评分卡片">${isSectionsExpanded ? `🔼 收起原始卡片 (${totalInsights}条)` : `📂 原始卡片 (${totalInsights}条)`}</button>
            <button id="ai-engine-restart-btn" class="btn-icon-subtle" onclick="window.restartAiEngine(this)" title="一键重启本地 AI 反代引擎">⚡ 重启引擎</button>
            <button id="ai-digest-refresh-btn" class="btn-icon-subtle" onclick="window.refreshAiDigest(this)" title="强制重新聚合大模型总结">🔄 立即提炼</button>
          </div>
        </div>
        <div class="ai-verdict-body">${formatVerdictMarkdown(digest.globalVerdict || digest.globalPulse, window._currentEvidenceMap)}</div>
      </div>
    ` : ''}

    <div id="ai-stories-cluster-panel" class="ai-stories-cluster-panel ${isStoriesExpanded ? '' : 'collapsed'}">
      <div class="ai-stories-panel-header">
        <span>📊 近7日事件归组库 (按主体·动作·对象五元组跨周期聚合去重)</span>
      </div>
      <div id="ai-stories-cluster-body" class="ai-stories-grid"></div>
    </div>

    ${(digest.showRecommendedReads && Array.isArray(digest.recommendedReads) && digest.recommendedReads.length > 0) ? `
      <div class="ai-recommended-reads-box">
        <div class="ai-rec-header">
          <span class="ai-rec-tag">🌟 今日必读 (Must-Reads)</span>
        </div>
        <div class="ai-rec-grid">
          ${digest.recommendedReads.map((r, rIdx) => `
            <div class="ai-rec-card" data-nav-url="${escapeHtml(r.url || '')}">
              <div class="ai-rec-top">
                <span class="ai-rec-source-tag">${escapeHtml(r.source || '精选')}</span>
                <a href="${escapeHtml(r.url || '#')}" target="_blank" rel="noopener" class="ai-rec-link" title="${escapeHtml(r.title || '')}">
                  <strong>${escapeHtml(r.title || '')}</strong> ↗
                </a>
                <button class="ai-discuss-btn" onclick="openChatWithRecRead(${rIdx})" title="针对此精选必读发起 AI 深度研讨">💬 探讨</button>
              </div>
              <p class="ai-rec-reason">${escapeHtml(r.reason || '')}</p>
            </div>
          `).join('')}
        </div>
      </div>
    ` : ''}

    <div id="ai-raw-sections-grid" class="ai-sections-grid ${isSectionsExpanded ? '' : 'collapsed'}">
      ${sections.map((sec, secIdx) => `
        <div class="ai-section-box">
          <div class="ai-section-title">
            <div class="ai-title-left">
              ${formatSectionTitle(sec.icon, sec.title)}
            </div>
            <span class="ai-sec-count-badge">${(sec.insights || []).length}</span>
          </div>
          <div class="ai-insight-list">
            ${(sec.insights || []).map((ins, insIdx) => {
              const scoreVal = ins.score || 70;
              const scoreTier = scoreVal >= 78 ? 'high' : (scoreVal >= 65 ? 'mid' : 'normal');
              const clusterLabel = (ins.sourceCount && ins.sourceCount > 1)
                ? `${ins.sourceCount}源聚合`
                : (ins.storyStatus === 'followup' ? '后续进展' : '');
              return `
              <div class="ai-insight-item" ${ins.citeId ? `id="insight-item-${ins.citeId}" data-cite-id="${ins.citeId}"` : ''} ${ins.source && ins.source.url ? `data-nav-url="${escapeHtml(ins.source.url)}"` : ''}>
                <div class="ai-insight-head">
                  <div class="ai-insight-title-group">
                    ${ins.citeId ? `<span class="ai-cite-badge" onclick="event.stopPropagation(); window.scrollToVerdictPill('${ins.citeId}')" title="实证编号 [${ins.citeId}]，点击平滑回跳至宏观研判对应引用位置">[${ins.citeId}]</span>` : ''}
                    ${ins.isStale ? `<span class="ai-stale-badge" title="此项为上一周期缓存快照">[历史快照]</span>` : ''}
                    <span class="ai-score-badge score-${scoreTier}" title="${escapeHtml(renderAxesTooltip(ins))}">${scoreVal}分</span>
                    ${clusterLabel ? `<span class="ai-cluster-badge ${ins.storyStatus === 'followup' ? 'is-followup' : ''}" title="已关联近7日事件归组库">${escapeHtml(clusterLabel)}</span>` : ''}
                    ${ins.source && ins.source.url ? `
                      <a href="${escapeHtml(ins.source.url)}" target="_blank" rel="noopener" class="ai-insight-title-link">${escapeHtml(ins.headline)}</a>
                    ` : `
                      <span class="ai-insight-title">${escapeHtml(ins.headline)}</span>
                    `}
                  </div>
                  <div class="ai-insight-actions">
                    ${ins.source && ins.source.url ? `
                      <a href="${escapeHtml(ins.source.url)}" 
                         target="_blank" 
                         rel="noopener" 
                         class="ai-source-pill ${getPillClass(ins.source.type)}" 
                         title="直接在新标签页打开原帖: ${escapeHtml(ins.source.title || '')}">
                        ${getPillLabel(ins.source)}
                      </a>
                    ` : ''}
                    <button class="ai-discuss-btn" onclick="openChatWithInsight(${secIdx}, ${insIdx})" title="针对此项发起 AI 深度研讨">💬</button>
                  </div>
                </div>
                <div class="ai-insight-takeaway">${escapeHtml(ins.takeaway)}</div>
                ${(Array.isArray(ins.conditions) && ins.conditions.length > 0) ? `
                  <div class="ai-insight-conditions">
                    ${ins.conditions.map(c => `<span class="ai-condition-pill">适用条件: ${escapeHtml(c)}</span>`).join('')}
                  </div>
                ` : ''}
                ${(Array.isArray(ins.entities) && ins.entities.length > 0) ? `
                  <div class="ai-insight-entities">
                    ${ins.entities.map(ent => `<button type="button" class="ai-entity-link-chip" onclick="window.filterByEntityFromIntel('${escapeHtml(ent)}')" title="点击在闪念微记中查看「${escapeHtml(ent)}」关联笔记与近期情报">🏷️ ${escapeHtml(ent)}</button>`).join('')}
                  </div>
                ` : ''}
              </div>
            `;
            }).join('')}
          </div>
        </div>
      `).join('')}
    </div>
  `;

  // Update telegram card AI banner if telegram messages already rendered
  if (cachedTelegramMessages && cachedTelegramMessages.length > 0) {
    renderFilteredTelegramMessages();
  }
}

const savedAirportIdx = parseInt(localStorage.getItem('pulse_active_airport_idx') || '0', 10);
window._currentAirportIndex = isNaN(savedAirportIdx) ? 0 : savedAirportIdx;
window._airportList = [];

window.switchAirport = function(idx, shouldScroll = false) {
  window._currentAirportIndex = idx;
  try {
    localStorage.setItem('pulse_active_airport_idx', String(idx));
  } catch (e) {}
  
  if (shouldScroll) {
    if (typeof switchView === 'function') switchView('system');
    const targetId = window._airportList?.[idx]?.id ? `airport-panel-${window._airportList[idx].id}` : `airport-panel-${idx}`;
    const targetPanel = document.getElementById(targetId) || document.querySelector('.airport-card');
    if (targetPanel) {
      targetPanel.scrollIntoView({ behavior: 'smooth', block: 'center' });
      targetPanel.classList.remove('highlight-pulse');
      void targetPanel.offsetWidth;
      targetPanel.classList.add('highlight-pulse');
    }
  }
};

function formatCompactQuota(bytes, fallbackFormatted) {
  if (typeof bytes === 'number' && bytes > 0) {
    const gb = bytes / (1024 ** 3);
    if (gb >= 10) return `${Math.round(gb)}G`;
    if (gb >= 1) return `${gb.toFixed(1)}G`;
    const mb = bytes / (1024 ** 2);
    return `${Math.round(mb)}M`;
  }
  return (fallbackFormatted || '--').replace(/\s*GB/i, 'G').replace(/\s*MB/i, 'M').replace(/\s+/g, '');
}

function renderTopNavAirportPills(items, isRefreshing) {
  const container = document.getElementById('nav-airport-pills-wrap');
  if (!container) return;

  if (!items || items.length === 0) {
    container.innerHTML = '';
    return;
  }

  container.innerHTML = items.map((it, idx) => {
    const shortName = (it.name || '').includes('SS-ID') ? 'SS-ID' : ((it.name || '').includes('YYSSR') ? 'YYSSR' : (it.name || '').split(' ')[0]);
    const compactQuota = formatCompactQuota(it.remainingBytes, it.remainingFormatted);
    let dotClass = 'pill-dot-success';
    if (it.authExpired || it.remainingPercent < 15 || it.daysRemaining <= 3) {
      dotClass = 'pill-dot-danger';
    } else if (it.remainingPercent < 30 || it.daysRemaining <= 7) {
      dotClass = 'pill-dot-warning';
    }

    const titleStr = `${it.name} · 剩余 ${it.remainingFormatted} (${it.remainingPercent}%) · 点击直达节点卡片`;
    return `
      <button type="button" onclick="window.switchAirport(${idx}, true)" class="status-pill airport-nav-pill" title="${escapeHtml(titleStr)}" style="display: inline-flex; cursor: pointer; border: 1px solid rgba(255, 255, 255, 0.08); background: rgba(0, 0, 0, 0.35);">
        <span class="pill-dot ${dotClass}"></span>
        <span class="pill-text">${escapeHtml(shortName)} ${escapeHtml(compactQuota)}</span>
      </button>
    `;
  }).join('');
}

function renderDualAirportCards(items) {
  const container = document.getElementById('airport-dual-container');
  if (!container) return;

  if (!items || items.length === 0) {
    container.innerHTML = '<div class="loading-placeholder">暂无机场节点数据</div>';
    return;
  }

  container.innerHTML = items.map((it, idx) => {
    const isSsid = (it.name || '').includes('SS-ID') || it.id === 'ssid';
    const isYyssr = (it.name || '').includes('YYSSR') || (it.name || '').includes('瑶瑶') || it.id === 'yyssr';

    const icon = isSsid ? '🚀' : (isYyssr ? '⚡' : '✈️');
    const accentGradient = isSsid
      ? 'linear-gradient(135deg, #38bdf8, #818cf8)'
      : 'linear-gradient(135deg, #a855f7, #6366f1)';
    const barGradient = isSsid
      ? 'linear-gradient(90deg, #06b6d4, #6366f1)'
      : 'linear-gradient(90deg, #8b5cf6, #3b82f6)';

    // Status Badge
    let badgeClass = 'badge badge-success';
    let badgeText = '🟢 配额充裕';
    if (it.authExpired) {
      badgeClass = 'badge badge-warning';
      badgeText = '🟡 凭证待刷新';
    } else if (it.remainingPercent < 15 || it.daysRemaining <= 3) {
      badgeClass = 'badge badge-danger';
      badgeText = it.remainingPercent < 15 ? '🔴 流量告急' : '🔴 即将到期';
    } else if (it.remainingPercent < 30 || it.daysRemaining <= 7) {
      badgeClass = 'badge badge-warning';
      badgeText = it.remainingPercent < 30 ? '🟡 消耗较高' : '🟡 到期预警';
    }

    // Expire Pill Style
    const expireClass = it.daysRemaining <= 3 ? 'style="color: #ef4444;"' : (it.daysRemaining <= 7 ? 'style="color: #f59e0b;"' : '');

    // Reset or Device Text
    const extraMetaLabel = it.deviceLimit ? '限制设备' : '套餐协议';
    const extraMetaVal = it.deviceLimit
      ? `${it.aliveDevices || 1}/${it.deviceLimit} 台`
      : (it.planName || '标准流量包');

    return `
      <div id="airport-panel-${escapeHtml(it.id || String(idx))}" class="airport-node-card">
        <div class="node-card-header">
          <div class="node-title-group">
            <span class="node-icon-tag">${icon}</span>
            <div class="node-name-wrap">
              <span class="node-name-text">${escapeHtml(it.name || '机场节点')}</span>
              <span class="node-source-sub">${escapeHtml(it.sourceDescription || '实时直连')}</span>
            </div>
          </div>
          <div class="node-header-actions">
            <span class="${badgeClass}">${badgeText}</span>
            ${it.website ? `<a href="${escapeHtml(it.website)}" target="_blank" rel="noopener" class="node-link-btn">用户中心 ↗</a>` : ''}
          </div>
        </div>

        <div class="node-quota-highlight">
          <div class="node-quota-meta-row">
            <span>剩余配额 (总计 <strong>${escapeHtml(it.totalFormatted || '--')}</strong>)</span>
            <span style="color: #f59e0b; font-weight: 600;">已用 ${escapeHtml(it.usedPercent != null ? it.usedPercent + '%' : '--')}</span>
          </div>
          <div class="node-val-wrap">
            <span class="node-huge-val" style="background: ${accentGradient}; -webkit-background-clip: text; -webkit-text-fill-color: transparent;">${escapeHtml(it.remainingFormatted || '--')}</span>
            <span class="node-pct-text">(剩余 ${escapeHtml(it.remainingPercent != null ? it.remainingPercent + '%' : '--')})</span>
          </div>
          <div class="node-progress-bg">
            <div class="node-progress-fill" style="width: ${Math.min(100, it.usedPercent || 0)}%; background: ${barGradient};"></div>
          </div>
        </div>

        <div class="node-stats-grid">
          <div class="node-stat-pill">
            <span class="node-stat-label">到期时间</span>
            <span class="node-stat-val" ${expireClass}>${escapeHtml(it.expireDate || '--')} (剩 ${escapeHtml(String(it.daysRemaining || '--'))} 天)</span>
          </div>
          <div class="node-stat-pill">
            <span class="node-stat-label">已用总量</span>
            <span class="node-stat-val">${escapeHtml(it.usedFormatted || '--')}</span>
          </div>
          <div class="node-stat-pill">
            <span class="node-stat-label">上行 / 下行</span>
            <span class="node-stat-val">${escapeHtml(it.uploadFormatted || '0 B')} / ${escapeHtml(it.downloadFormatted || '0 B')}</span>
          </div>
          <div class="node-stat-pill">
            <span class="node-stat-label">${extraMetaLabel}</span>
            <span class="node-stat-val">${escapeHtml(extraMetaVal)}</span>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

function renderAirport(airport, isRefreshing = false) {
  if (!airport) {
    const wrap = document.getElementById('nav-airport-pills-wrap');
    if (wrap) wrap.innerHTML = '';
    const container = document.getElementById('airport-dual-container');
    if (container) container.innerHTML = '<div class="loading-placeholder">暂无机场节点数据</div>';
    return;
  }

  const items = Array.isArray(airport.items) && airport.items.length > 0
    ? airport.items
    : (Array.isArray(airport) ? airport : [airport]);

  window._airportList = items;

  // 1. Render Top Nav Pills
  renderTopNavAirportPills(items, isRefreshing);

  // 2. Calculate Total Remaining and Header Badges
  let totalRemainingBytes = 0;
  let hasAnyWarning = false;
  let hasAnyExpired = false;

  for (const it of items) {
    if (typeof it.remainingBytes === 'number') totalRemainingBytes += it.remainingBytes;
    if (it.authExpired) hasAnyExpired = true;
    if (it.remainingPercent < 30 || it.daysRemaining <= 7) hasAnyWarning = true;
  }

  const totalRemainingGb = totalRemainingBytes > 0 ? (totalRemainingBytes / (1024 ** 3)).toFixed(1) : null;
  const totalRemainingBadge = document.getElementById('airport-total-remaining-badge');
  if (totalRemainingBadge) {
    totalRemainingBadge.textContent = totalRemainingGb ? `共 ${totalRemainingGb} GB` : '配额正常';
  }

  const globalBadge = document.getElementById('airport-global-badge');
  if (globalBadge) {
    if (hasAnyExpired) {
      globalBadge.className = 'badge badge-warning';
      globalBadge.textContent = '🟡 存在待刷新凭证';
    } else if (hasAnyWarning) {
      globalBadge.className = 'badge badge-warning';
      globalBadge.textContent = '🟡 节点低余量提醒';
    } else {
      globalBadge.className = 'badge badge-success';
      globalBadge.textContent = `🟢 ${items.length} 个节点均在线`;
    }
  }

  // 3. Render Dual / Multi Airport Cards simultaneously!
  renderDualAirportCards(items);
}


/**
 * Render ChatGPT2API Card & Self-Healing Status
 */
function renderChatGPT2API(service) {
  const statusBadge = document.getElementById('chatgpt2api-status-badge');
  const versionEl = document.getElementById('chatgpt2api-version');
  const latencyEl = document.getElementById('chatgpt2api-latency');
  const accountsEl = document.getElementById('chatgpt2api-accounts-count');
  const plusStatusEl = document.getElementById('chatgpt2api-plus-status');
  const healBtn = document.getElementById('chatgpt2api-heal-btn');

  if (!service) {
    if (statusBadge) {
      statusBadge.className = 'badge badge-warning';
      statusBadge.textContent = '🟡 状态检测中';
    }
    return;
  }

  if (versionEl) versionEl.textContent = service.version ? `v${service.version}` : '离线';
  if (latencyEl) latencyEl.textContent = service.latencyMs !== null ? `${service.latencyMs} ms` : '--';
  if (accountsEl) {
    const stats = service.accountStats;
    accountsEl.textContent = stats ? `${stats.available} / ${stats.total} 可用` : '--';
  }
  if (plusStatusEl) {
    const stats = service.accountStats;
    if (!stats) {
      plusStatusEl.textContent = '--';
    } else if (stats.plusEnabled > 0) {
      plusStatusEl.textContent = `Plus ${stats.plusEnabled} 启用`;
    } else {
      plusStatusEl.textContent = stats.plusTotal > 0 ? '已停用保护' : '无 Plus';
    }
  }

  if (statusBadge) {
    if (service.isOnline && service.upstreamOk) {
      statusBadge.className = 'badge badge-success';
      statusBadge.textContent = '🟢 运行正常';
    } else if (service.isOnline) {
      statusBadge.className = 'badge badge-warning';
      statusBadge.textContent = '🟡 上游重试中';
    } else {
      statusBadge.className = 'badge badge-danger';
      statusBadge.textContent = '🔴 服务离线';
    }
  }

  if (healBtn && !healBtn._hasHealListener) {
    healBtn._hasHealListener = true;
    healBtn.addEventListener('click', async () => {
      healBtn.disabled = true;
      healBtn.textContent = '🔄 自愈中...';
      if (statusBadge) {
        statusBadge.className = 'badge badge-warning';
        statusBadge.textContent = '⚡ 重启自愈中...';
      }
      try {
        const res = await fetch('/api/chatgpt2api/restart', { method: 'POST' });
        const data = await res.json();
        if (data.success) {
          setTimeout(async () => {
            await fetchStatus();
            healBtn.disabled = false;
            healBtn.textContent = '⚡ 立即自愈';
          }, 3500);
        } else {
          showError('自愈触发失败: ' + (data.error || data.result?.reason || '未知错误'));
          healBtn.disabled = false;
          healBtn.textContent = '⚡ 立即自愈';
        }
      } catch (err) {
        showError('自愈请求异常: ' + err.message);
        healBtn.disabled = false;
        healBtn.textContent = '⚡ 立即自愈';
      }
    });
  }
}

/**
 * Render Gemini Proxy Card (8300)
 */
function renderGeminiProxy(service) {
  service = service || { isOnline: false, latencyMs: null, uptimeFormatted: '未运行' };

  const badge = document.getElementById('gemini-proxy-status-badge');
  const statusVal = document.getElementById('gemini-proxy-status-val');
  const latencyVal = document.getElementById('gemini-proxy-latency-val');
  const uptimeVal = document.getElementById('gemini-proxy-uptime-val');
  const poolVal = document.getElementById('gemini-proxy-pool-val');
  const titleEl = document.getElementById('gemini-proxy-card-title');
  const subtextEl = document.getElementById('gemini-proxy-card-subtext');
  const panelLinkEl = document.getElementById('gemini-proxy-panel-link');
  const port = service.port || 8300;

  if (titleEl && service.name) titleEl.textContent = service.name;
  if (subtextEl) subtextEl.textContent = `本地端口 ${port} // 网页端无感逆向 · 10账号轮询 · 零限额`;
  if (panelLinkEl) panelLinkEl.href = service.url || `http://127.0.0.1:${port}`;

  if (badge) {
    badge.className = service.isOnline ? 'badge badge-info' : 'badge badge-danger';
    badge.textContent = service.isOnline ? '🟢 监听中' : '🔴 离线';
  }
  if (statusVal) statusVal.textContent = service.isOnline ? '在线' : '离线';
  if (latencyVal) latencyVal.textContent = service.latencyMs !== null ? `${service.latencyMs} ms` : '--';
  if (uptimeVal) uptimeVal.textContent = service.uptimeFormatted || (service.isOnline ? '刚启动' : '未运行');

  if (poolVal) {
    if (service.accountPool) {
      poolVal.textContent = `${service.accountPool.healthy}/${service.accountPool.total} 健康 (首选 #${service.accountPool.currentIndex})`;
      poolVal.style.color = service.accountPool.healthy > 2 ? '#34d399' : '#f87171';
    } else {
      poolVal.textContent = service.isOnline ? '10/10 托管中' : '--';
    }
  }

  if (aistudioHeartbeat) {
    aistudioHeartbeat.className = service.isOnline ? 'badge badge-success' : 'badge badge-danger';
    aistudioHeartbeat.textContent = service.isOnline ? `Gemini(8300): 🟢 ${service.latencyMs}ms` : 'Gemini(8300): 🔴 离线';
  }

  const restartBtn = document.getElementById('gemini-proxy-restart-btn');
  const aiEngineRestartBtn = document.getElementById('ai-engine-restart-btn');

  function bindGeminiRestart(btn) {
    if (!btn || btn._hasGeminiRestartListener) return;
    btn._hasGeminiRestartListener = true;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = '⚡ 重启中...';
      if (badge) {
        badge.className = 'badge badge-warning';
        badge.textContent = '⚡ 重启中...';
      }
      try {
        await fetch('/api/gemini-proxy/restart', { method: 'POST' });
        setTimeout(async () => {
          await fetchStatus();
          btn.disabled = false;
          btn.textContent = '⚡ 立即重启';
        }, 1500);
      } catch (err) {
        showError('Gemini 反代重启异常: ' + err.message);
        btn.disabled = false;
        btn.textContent = '⚡ 立即重启';
      }
    });
  }
  bindGeminiRestart(restartBtn);
  bindGeminiRestart(aiEngineRestartBtn);
}

/**
 * Render Google AI Studio Card (7860)
 */
function renderAIStudio(service) {
  service = service || { isOnline: false, latencyMs: null, uptimeFormatted: '未运行' };

  const badge = document.getElementById('aistudio-status-badge');
  const statusVal = document.getElementById('aistudio-status-val');
  const latencyVal = document.getElementById('aistudio-latency-val');
  const uptimeVal = document.getElementById('aistudio-uptime-val');
  const browserVal = document.getElementById('aistudio-browser-val');
  const titleEl = document.getElementById('aistudio-card-title');
  const subtextEl = document.getElementById('aistudio-card-subtext');
  const panelLinkEl = document.getElementById('aistudio-panel-link');
  const port = service.port || 7860;

  if (titleEl && service.name) titleEl.textContent = service.name;
  if (subtextEl) subtextEl.textContent = `本地端口 ${port} // Camoufox 浏览器引擎 · 原生 API 代理`;
  if (panelLinkEl) panelLinkEl.href = service.url || `http://127.0.0.1:${port}`;

  if (badge) {
    badge.className = service.isOnline ? 'badge badge-info' : 'badge badge-danger';
    badge.textContent = service.isOnline ? '🟢 监听中' : '🔴 离线';
  }
  if (statusVal) statusVal.textContent = service.isOnline ? '在线' : '离线';
  if (latencyVal) latencyVal.textContent = service.latencyMs !== null ? `${service.latencyMs} ms` : '--';
  if (uptimeVal) uptimeVal.textContent = service.uptimeFormatted || (service.isOnline ? '刚启动' : '未运行');
  if (browserVal) {
    browserVal.textContent = service.browserConnected ? '🟢 鉴权鲜活' : (service.isOnline ? '🟡 准备中' : '🔴 离线');
    browserVal.style.color = service.browserConnected ? '#34d399' : (service.isOnline ? '#fbbf24' : '#f87171');
  }

  const restartBtn = document.getElementById('aistudio-restart-btn');
  if (restartBtn && !restartBtn._hasAIStudioRestartListener) {
    restartBtn._hasAIStudioRestartListener = true;
    restartBtn.addEventListener('click', async () => {
      restartBtn.disabled = true;
      restartBtn.textContent = '⚡ 重启中...';
      if (badge) {
        badge.className = 'badge badge-warning';
        badge.textContent = '⚡ 重启中...';
      }
      try {
        await fetch('/api/aistudio/restart', { method: 'POST' });
        setTimeout(async () => {
          await fetchStatus();
          restartBtn.disabled = false;
          restartBtn.textContent = '⚡ 立即重启';
        }, 1500);
      } catch (err) {
        showError('AI Studio 重启异常: ' + err.message);
        restartBtn.disabled = false;
        restartBtn.textContent = '⚡ 立即重启';
      }
    });
  }
}

/**
 * Render Chrome DevTools Bridge Gateway Card (13579)
 */
function renderChromeBridge(bridge) {
  bridge = bridge || { isOnline: false, latencyMs: null, uptimeFormatted: '未运行', chromeRunning: false };

  const badge = document.getElementById('chrome-bridge-status-badge');
  const statusVal = document.getElementById('chrome-bridge-status-val');
  const latencyVal = document.getElementById('chrome-bridge-latency-val');
  const uptimeVal = document.getElementById('chrome-bridge-uptime-val');
  const chromeVal = document.getElementById('chrome-bridge-chrome-val');
  const modeVal = document.getElementById('chrome-bridge-mode-val');
  const restartBtn = document.getElementById('chrome-bridge-restart-btn');

  if (badge) {
    badge.className = bridge.isOnline ? 'badge badge-success' : 'badge badge-danger';
    badge.textContent = bridge.isOnline ? '监听中 (13579)' : '离线';
  }

  if (statusVal) {
    statusVal.textContent = bridge.isOnline ? '在线' : '离线';
    statusVal.style.color = bridge.isOnline ? '#34d399' : '#f87171';
  }

  if (latencyVal) {
    latencyVal.textContent = bridge.latencyMs !== null ? `${bridge.latencyMs} ms` : '--';
  }

  if (uptimeVal) {
    uptimeVal.textContent = bridge.uptimeFormatted || (bridge.isOnline ? '刚启动' : '未运行');
  }

  if (chromeVal) {
    if (bridge.chromeRunning) {
      chromeVal.textContent = `活跃 (${bridge.chromePort || 9222})`;
      chromeVal.style.color = '#38bdf8';
    } else {
      chromeVal.textContent = '未运行';
      chromeVal.style.color = '#94a3b8';
    }
  }

  if (modeVal) {
    modeVal.textContent = bridge.isOnline ? 'WebSocket 常驻' : '未建立连接';
  }

  if (restartBtn && !restartBtn.dataset.bound) {
    restartBtn.dataset.bound = 'true';
    restartBtn.addEventListener('click', async () => {
      restartBtn.disabled = true;
      restartBtn.textContent = '重启中...';
      if (badge) {
        badge.className = 'badge badge-warning';
        badge.textContent = '重启握手中...';
      }
      try {
        const res = await fetch('/api/chrome-bridge/restart', { method: 'POST' });
        const data = await res.json();
        if (data.success && data.status) {
          renderChromeBridge(data.status);
          if (window.PulseUtils?.showToast) {
            window.PulseUtils.showToast('Chrome DevTools 网关已重启');
          }
        }
      } catch (err) {
        if (window.PulseUtils?.showToast) {
          window.PulseUtils.showToast('重启异常: ' + err.message, 'error');
        }
      } finally {
        restartBtn.disabled = false;
        restartBtn.textContent = '重启服务';
      }
    });
  }
}

/**
 * Render Host System & Daemon Sentinel Card
 */
function renderHostSentinel(host) {
  if (!host) {
    fetch('/api/system/host-metrics')
      .then(r => r.json())
      .then(d => { if (d.success && d.metrics) renderHostSentinel(d.metrics); })
      .catch(() => {});
    return;
  }
  const statusBadge = document.getElementById('host-sentinel-badge');
  const uptimeVal = document.getElementById('host-uptime-val');
  const commitVal = document.getElementById('host-commit-val');
  const freeRamVal = document.getElementById('host-freeram-val');
  const voiceStackVal = document.getElementById('host-voicestack-val');
  const diskVal = document.getElementById('host-disk-val');
  const reapLogVal = document.getElementById('host-reap-log-val');
  const reapBtn = document.getElementById('host-reap-btn');
  const resetDwmBtn = document.getElementById('host-reset-dwm-btn');
  const resetVoiceBtn = document.getElementById('host-reset-voice-btn');

  if (statusBadge) {
    if (host.isLowDisk) {
      statusBadge.className = 'badge badge-danger';
      statusBadge.textContent = '🔴 C盘空间告急';
    } else if (host.isHighCommit) {
      statusBadge.className = 'badge badge-warning';
      statusBadge.textContent = '🟡 提交水位偏高';
    } else {
      statusBadge.className = 'badge badge-success';
      statusBadge.textContent = '🟢 运行良好';
    }
  }

  if (uptimeVal) {
    uptimeVal.textContent = host.uptimeFormatted || '--';
  }

  if (commitVal) {
    commitVal.textContent = `${host.commitUsedGB} / ${host.commitTotalGB} GB (${host.commitPercent}%)`;
    commitVal.style.color = host.commitPercent >= 85 ? '#f59e0b' : '';
  }

  if (freeRamVal) {
    freeRamVal.textContent = `${host.freeRamGB} GB (总 ${host.totalRamGB}G)`;
  }

  if (voiceStackVal) {
    const vs = host.voiceStack;
    if (vs && (vs.textInputMemMB > 0 || vs.audiodgMemMB > 0)) {
      voiceStackVal.textContent = `${vs.textInputMemMB} MB (${vs.textInputHandles || 0} 句柄)`;
      voiceStackVal.title = `TextInputHost: ${vs.textInputMemMB}MB (${vs.textInputHandles}句柄) | audiodg: ${vs.audiodgMemMB}MB (${vs.audiodgHandles}句柄)`;
      voiceStackVal.style.color = vs.isBloated ? '#f59e0b' : '#34d399';
    } else {
      voiceStackVal.textContent = '待机 / 已释放';
      voiceStackVal.style.color = '#94a3b8';
    }
  }

  if (diskVal && host.diskC) {
    diskVal.textContent = `${host.diskC.freeGB} GB (${host.diskC.freePercent}%)`;
    diskVal.title = `C盘可用 ${host.diskC.freeGB} GB / 总计 ${host.diskC.totalGB} GB`;
    diskVal.style.color = host.isLowDisk ? '#ef4444' : (host.diskC.freeGB < 25 ? '#f59e0b' : '#10b981');
  }

  if (reapLogVal) {
    if (host.lastReap && host.lastReap.timestamp !== '未记录') {
      const detailStr = host.lastReap.trimmed
        ? `收割 ${host.lastReap.killed} · 脱水 ${host.lastReap.trimmed}进程`
        : `收割 ${host.lastReap.killed} 个`;
      reapLogVal.textContent = `${host.lastReap.timestamp} (${detailStr})`;
      reapLogVal.title = host.lastReap.raw || '';
    } else {
      reapLogVal.textContent = '暂无清理记录';
    }
  }

  if (reapBtn && !reapBtn._hasReapListener) {
    reapBtn._hasReapListener = true;
    reapBtn.addEventListener('click', async () => {
      const origText = reapBtn.textContent;
      reapBtn.disabled = true;
      reapBtn.textContent = '⏳ 清理中...';
      try {
        const res = await fetch('/api/system/reap-orphans', { method: 'POST' });
        const data = await res.json();
        if (data.success && data.result?.metrics) {
          renderHostSentinel(data.result.metrics);
          const lr = data.result.metrics.lastReap;
          const freed = lr?.freedGB || lr?.ramFreedGB || 0;
          const trimmed = lr?.trimmed || 0;
          reapBtn.textContent = `✅ 释放 ${freed}G (脱水${trimmed}进程)`;
          setTimeout(() => { reapBtn.textContent = origText; }, 2500);
        } else {
          reapBtn.textContent = '✅ 系统已处于最佳状态';
          setTimeout(() => { reapBtn.textContent = origText; }, 2500);
        }
      } catch (err) {
        showError('清理异常: ' + err.message);
        reapBtn.textContent = origText;
      } finally {
        setTimeout(() => {
          reapBtn.disabled = false;
        }, 1500);
      }
    });
  }

  if (resetDwmBtn && !resetDwmBtn._hasResetDwmListener) {
    resetDwmBtn._hasResetDwmListener = true;
    resetDwmBtn.addEventListener('click', async () => {
      const origText = resetDwmBtn.textContent;
      resetDwmBtn.disabled = true;
      resetDwmBtn.textContent = '⏳ 重置 DWM...';
      try {
        const res = await fetch('/api/system/reset-dwm', { method: 'POST' });
        const data = await res.json();
        if (data.metrics) renderHostSentinel(data.metrics);
        resetDwmBtn.textContent = data.success ? '✅ DWM 已重置' : '⚠️ 重置失败';
        setTimeout(() => { resetDwmBtn.textContent = origText; }, 2500);
      } catch (err) {
        showError('DWM 重置异常: ' + err.message);
        resetDwmBtn.textContent = origText;
      } finally {
        setTimeout(() => { resetDwmBtn.disabled = false; }, 1500);
      }
    });
  }

  if (resetVoiceBtn && !resetVoiceBtn._hasResetVoiceListener) {
    resetVoiceBtn._hasResetVoiceListener = true;
    resetVoiceBtn.addEventListener('click', async () => {
      const origText = resetVoiceBtn.textContent;
      resetVoiceBtn.disabled = true;
      resetVoiceBtn.textContent = '⏳ 重置语音栈...';
      try {
        const res = await fetch('/api/system/reset-voice-stack', { method: 'POST' });
        const data = await res.json();
        if (data.metrics) renderHostSentinel(data.metrics);
        resetVoiceBtn.textContent = data.success ? '✅ 语音栈已重置' : '⚠️ 重置失败';
        setTimeout(() => { resetVoiceBtn.textContent = origText; }, 2500);
      } catch (err) {
        showError('语音输入栈重置异常: ' + err.message);
        resetVoiceBtn.textContent = origText;
      } finally {
        setTimeout(() => { resetVoiceBtn.disabled = false; }, 1500);
      }
    });
  }
}

/**
 * Render Mouse Wheel Hardware Guard & Anomaly Audit Card
 */
function renderMouseGuard(guard) {
  if (!guard) {
    fetch('/api/mouse-guard/status')
      .then(r => r.json())
      .then(d => { if (d.success && d.data) renderMouseGuard(d.data); })
      .catch(() => {});
    return;
  }

  const badge = document.getElementById('mouse-guard-badge');
  const countVal = document.getElementById('mouse-guard-count-val');
  const peakVal = document.getElementById('mouse-guard-peak-val');
  const lastVal = document.getElementById('mouse-guard-last-val');
  const deviceVal = document.getElementById('mouse-guard-device-val');
  const restartBtn = document.getElementById('mouse-guard-restart-btn');
  const claimBtn = document.getElementById('mouse-guard-claim-btn');

  if (badge) {
    if (guard.isRunning) {
      badge.className = 'badge badge-success';
      badge.textContent = `🟢 守护中 (HookID: ${guard.hookId || '激活'})`;
    } else {
      badge.className = 'badge badge-warning';
      badge.textContent = '🟡 未激活';
    }
  }

  if (countVal) {
    countVal.textContent = `${guard.interceptCount || 0} 次`;
  }

  if (peakVal) {
    peakVal.textContent = guard.maxDelta ? `+${guard.maxDelta} Delta (超标81倍)` : '--';
  }

  if (lastVal) {
    if (guard.lastIntercept) {
      const app = (guard.lastIntercept.app || '').replace(/\.exe$/i, '');
      const d = guard.lastIntercept.delta;
      lastVal.textContent = `${guard.lastIntercept.time ? guard.lastIntercept.time.slice(11, 19) : ''} [${app}] ${d > 0 ? '+' : ''}${d}`;
    } else {
      lastVal.textContent = '今日暂无异常冲量';
    }
  }

  if (deviceVal && guard.hardwareModel) {
    deviceVal.textContent = `${guard.hardwareModel} (返修未除障)`;
  }

  // 绑定一键维权工单弹窗与复制
  if (claimBtn && !claimBtn._hasClaimListener) {
    claimBtn._hasClaimListener = true;
    claimBtn.addEventListener('click', async () => {
      const modal = document.getElementById('mouse-claim-modal');
      const textarea = document.getElementById('mouse-claim-text');
      if (!modal || !textarea) return;

      textarea.value = '正在提取全息硬件拦截铁证并生成三包维权函...';
      modal.classList.remove('hidden');

      try {
        const res = await fetch('/api/mouse-guard/claim-text');
        const data = await res.json();
        if (data.success && data.text) {
          textarea.value = data.text;
        } else {
          textarea.value = '生成维权文案失败，请查看原始日志。';
        }
      } catch (e) {
        textarea.value = '请求失败: ' + e.message;
      }
    });
  }

  // 绑定重启校准按钮
  if (restartBtn && !restartBtn._hasRestartListener) {
    restartBtn._hasRestartListener = true;
    restartBtn.addEventListener('click', async () => {
      const orig = restartBtn.textContent;
      restartBtn.disabled = true;
      restartBtn.textContent = '⚡ 重启中...';
      try {
        await fetch('/api/mouse-guard/restart', { method: 'POST' });
        setTimeout(async () => {
          const res = await fetch('/api/mouse-guard/status');
          const data = await res.json();
          if (data.success) renderMouseGuard(data.data);
          restartBtn.textContent = '✅ 已重新校准';
          setTimeout(() => { restartBtn.textContent = orig; restartBtn.disabled = false; }, 2000);
        }, 1500);
      } catch (err) {
        showError('重启失败: ' + err.message);
        restartBtn.textContent = orig;
        restartBtn.disabled = false;
      }
    });
  }
}

// 绑定鼠标维权弹窗关闭与一键复制按钮
document.getElementById('mouse-claim-close-btn')?.addEventListener('click', () => {
  document.getElementById('mouse-claim-modal')?.classList.add('hidden');
});
document.getElementById('mouse-claim-done-btn')?.addEventListener('click', () => {
  document.getElementById('mouse-claim-modal')?.classList.add('hidden');
});
document.getElementById('mouse-claim-copy-btn')?.addEventListener('click', () => {
  const ta = document.getElementById('mouse-claim-text');
  if (ta && ta.value) {
    navigator.clipboard.writeText(ta.value).then(() => {
      const btn = document.getElementById('mouse-claim-copy-btn');
      if (btn) {
        const orig = btn.textContent;
        btn.textContent = '✅ 已复制到剪贴板！';
        setTimeout(() => { btn.textContent = orig; }, 2000);
      }
    }).catch(() => {
      ta.select();
      document.execCommand('copy');
    });
  }
});

let cachedRuanyifengData = null;
let selectedRuanyifengIndex = 0;

let cachedSpecializedItems = [];
let currentSpecFilter = 'all';
let cachedSocialStreamItems = [];
let currentSocialPlatformFilter = 'all';
let socialStreamPlatformCache = {};
let socialStreamCacheTimes = {};
let socialStreamMoreByPlatform = {};

function getSpecPlatformMeta(it) {
  const p = (it.platform || '').toLowerCase();
  const url = (it.url || '').toLowerCase();
  const src = (it.source_name || '');
  if (p === 'douyin' || url.includes('douyin.com')) {
    return { cls: 'douyin', label: '🎵 抖音' };
  }
  if (p === 'xiaohongshu' || url.includes('xiaohongshu.com')) {
    return { cls: 'xiaohongshu', label: '📕 小红书' };
  }
  if (p === 'bilibili' || url.includes('bilibili.com')) {
    return { cls: 'bilibili', label: '📺 B站' };
  }
  if (p === 'twitter' || url.includes('x.com') || url.includes('twitter.com')) {
    return { cls: 'twitter', label: '𝕏 推文' };
  }
  if (p === 'indienova' || url.includes('indienova.com')) {
    return { cls: 'indienova', label: '🎮 独游' };
  }
  if (p === 'reddit' || url.includes('reddit.com')) {
    return { cls: 'reddit', label: '👾 Reddit' };
  }
  if (p === 'telegram' || url.includes('t.me')) {
    return { cls: 'telegram', label: '✈️ TG' };
  }
  if (p === 'linuxdo' || url.includes('linux.do')) {
    return { cls: 'linuxdo', label: '🐧 L站' };
  }
  return { cls: 'web', label: '🌐 实战' };
}

async function renderSpecializedIntel() {
  const container = document.getElementById('specialized-content');
  const countBadge = document.getElementById('specialized-count-badge');
  const refreshSpecBtn = document.getElementById('specialized-refresh-btn');
  if (!container) return;

  try {
    const res = await fetch('/api/intel/specialized?stream_type=specialized&limit=40');
    const data = await res.json();
    if (data.success && Array.isArray(data.items)) {
      cachedSpecializedItems = data.items;
      if (countBadge) {
        countBadge.textContent = `${data.items.length} 篇实战干货`;
      }
      renderSpecializedGrid();
    }
  } catch (err) {
    console.warn('[SpecializedIntel] Failed to fetch:', err.message);
  }

  // Bind manual specialized refresh button once
  if (refreshSpecBtn && !refreshSpecBtn._bound) {
    refreshSpecBtn._bound = true;
    refreshSpecBtn.addEventListener('click', async () => {
      const origText = refreshSpecBtn.textContent;
      refreshSpecBtn.disabled = true;
      refreshSpecBtn.textContent = '⏳ 同步中...';
      try {
        await fetch('/api/intel/specialized/refresh', { method: 'POST' });
        await renderSpecializedIntel();
        await renderSocialStream();
        refreshSpecBtn.textContent = '✅ 已同步';
      } catch (_) {
        refreshSpecBtn.textContent = '❌ 失败';
      } finally {
        setTimeout(() => {
          refreshSpecBtn.disabled = false;
          refreshSpecBtn.textContent = origText;
        }, 1800);
      }
    });
  }

  // Bind tabs once
  const tabs = document.querySelectorAll('.spec-tab');
  tabs.forEach(tab => {
    if (!tab._bound) {
      tab._bound = true;
      tab.addEventListener('click', () => {
        tabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        currentSpecFilter = tab.dataset.filter || 'all';
        renderSpecializedGrid();
      });
    }
  });
}

function resolveKeyframeSrc(kf, itemId = '') {
  const raw = String(kf || '').trim();
  if (!raw) return '';
  if (/^(https?:|data:|\/)/i.test(raw)) return raw;
  return itemId ? `/uploads/keyframes/${encodeURIComponent(itemId)}/${encodeURIComponent(raw)}` : '';
}

function renderKeyframesHtml(keyframes = [], itemId = '') {
  if (!keyframes || keyframes.length === 0) return '';
  const resolved = keyframes.map(kf => resolveKeyframeSrc(kf, itemId)).filter(Boolean);
  if (resolved.length === 0) return '';
  return `
    <div class="keyframes-strip">
      <div class="keyframes-label">关键帧抽帧 (${resolved.length})</div>
      <div class="keyframes-scroll">
        ${resolved.map((src, idx) => `
          <a href="${escapeHtml(src)}" target="_blank" rel="noopener" class="keyframe-thumb-link" data-lightbox-src="${escapeHtml(src)}" title="点击放大查看 (帧 ${idx + 1})">
            <img src="${escapeHtml(src)}" class="keyframe-thumb" alt="帧 ${idx + 1}" loading="lazy" />
          </a>
        `).join('')}
      </div>
    </div>
  `;
}

function renderCommentsHtml(id, comments = []) {
  if (!comments || comments.length === 0) return '';
  return `
    <div id="comments-box-${id}" class="comments-box hidden">
      <div class="comments-box-header">💡 高赞热评与避坑讨论 (${comments.length})</div>
      <div class="comments-list">
        ${comments.map(c => `
          <div class="comment-item ${c.is_pinned ? 'comment-pinned' : ''}">
            <div class="comment-author-row">
              <span class="comment-author">${escapeHtml(c.author || '网友')}</span>
              ${c.is_pinned ? '<span class="comment-pinned-badge">📌 置顶</span>' : ''}
              ${c.like ? `<span class="comment-likes">👍 ${Number(c.like).toLocaleString()}</span>` : ''}
            </div>
            <div class="comment-content">${escapeHtml(c.content || c.message || '')}</div>
            ${c.sub_comments && c.sub_comments.length > 0 ? `
              <div class="comment-sub-list">
                ${c.sub_comments.map(sub => `
                  <div class="comment-sub-item">
                    <span class="comment-author">${escapeHtml(sub.author || '网友')}:</span>
                    <span>${escapeHtml(sub.content || sub.message || '')}</span>
                    ${sub.like ? `<span class="comment-likes">👍 ${Number(sub.like).toLocaleString()}</span>` : ''}
                  </div>
                `).join('')}
              </div>
            ` : ''}
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

window.toggleCommentsBox = function(id) {
  const box = document.getElementById(`comments-box-${id}`);
  if (box) {
    box.classList.toggle('hidden');
  }
};

function renderSpecializedGrid() {
  const container = document.getElementById('specialized-content');
  if (!container) return;

  let items = cachedSpecializedItems;
  if (currentSpecFilter === 'chuhaiqu') {
    items = items.filter(it => it.platform === 'chuhaiqu' || (it.source_name + it.title).includes('出海') || (it.url || '').includes('chuhaiqu'));
  } else if (currentSpecFilter === 'douyin') {
    items = items.filter(it => it.platform === 'douyin' || (it.url || '').includes('douyin.com'));
  } else if (currentSpecFilter === 'xiaohongshu') {
    items = items.filter(it => it.platform === 'xiaohongshu' || (it.url || '').includes('xiaohongshu.com'));
  } else if (currentSpecFilter === 'bilibili') {
    items = items.filter(it => it.platform === 'bilibili' || (it.url || '').includes('bilibili.com'));
  } else if (currentSpecFilter === 'curated') {
    items = items.filter(it => it.stream_type === 'curated' || it.is_transcribed === 1 || !!it.sop_content || (it.score || 0) >= 88);
  }

  if (items.length === 0) {
    container.innerHTML = `<div class="empty-placeholder" style="padding: 20px; text-align: center; color: var(--text-muted); grid-column: 1 / -1;">暂无该分类的专门干货，可点击右上角「🔄 同步干货」实时抓取。</div>`;
    return;
  }

  container.innerHTML = items.map(it => {
    const isVideo = it.platform === 'bilibili' || it.platform === 'douyin' || (it.url || '').includes('bilibili.com') || (it.url || '').includes('douyin.com');
    const hasSop = !!it.sop_content;
    const pMeta = getSpecPlatformMeta(it);

    return `
      <div class="spec-card" id="spec-card-${it.id}" data-nav-url="${escapeHtml(it.url)}">
        <div class="spec-card-header">
          <div class="spec-card-meta">
            <span class="spec-platform-badge ${pMeta.cls}">${pMeta.label}</span>
            <span class="spec-author-name" title="${escapeHtml(it.author || it.source_name || '')}">${escapeHtml(it.author || it.source_name || '')}</span>
          </div>
          <span class="spec-score-pill">${it.score || 85}分${hasSop ? ' · SOP' : ''}</span>
        </div>

        <a href="${escapeHtml(it.url)}" target="_blank" rel="noopener" class="spec-card-title">${escapeHtml(it.title)}</a>
        <div class="spec-card-summary">${escapeHtml(it.summary || it.content || '点击直达查看完整内容')}</div>

        ${renderKeyframesHtml(it.keyframes, it.id)}

        <div class="telegram-footer-row spec-footer-row">
          <a href="${escapeHtml(it.url)}" target="_blank" rel="noopener" class="telegram-post-link">↗ 查看原帖</a>
          <div class="telegram-actions-group">
            ${it.top_comments && it.top_comments.length > 0 ? `
              <button class="telegram-discuss-btn btn-discuss-telegram btn-comment-toggle" onclick="window.toggleCommentsBox('${it.id}')" title="展开/收起高赞热评">💬 ${it.top_comments.length}条热评</button>
            ` : ''}
            ${hasSop ? `
              <button class="telegram-discuss-btn btn-discuss-telegram btn-sop-toggle" onclick="window.toggleSopBox('${it.id}')" title="展开/收起结构化实操 SOP">📖 查看 SOP</button>
            ` : (isVideo && !it.is_transcribed && it.is_transcribed !== -1 ? `
              <button class="telegram-discuss-btn btn-discuss-telegram" onclick="window.triggerTranscribeSop(this, '${it.id}', '${encodeURIComponent(it.url)}', '${encodeURIComponent(it.title)}', '${it.platform}')" title="立即提取关键帧、评论并提炼实操 SOP">⚡ 采掘</button>
            ` : '')}
            <button class="telegram-discuss-btn btn-discuss-telegram" onclick="window.openChatWithSpecItem('${it.id}')" title="针对此条实战干货开启 AI 智库研讨">💬 探讨</button>
          </div>
        </div>

        ${renderCommentsHtml(it.id, it.top_comments)}

        ${hasSop ? `
          <div id="sop-box-${it.id}" class="sop-box markdown-body hidden">
            ${formatChatMarkdown(it.sop_content)}
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

async function renderSocialStream(targetPlatform = currentSocialPlatformFilter) {
  const container = document.getElementById('social-stream-content');
  const refreshBtn = document.getElementById('social-stream-refresh-btn');
  if (!container) return;

  // Bind refresh button once
  if (refreshBtn && !refreshBtn._bound) {
    refreshBtn._bound = true;
    refreshBtn.addEventListener('click', async () => {
      const origText = refreshBtn.textContent;
      refreshBtn.disabled = true;
      refreshBtn.textContent = '⏳ 同步中...';
      try {
        await fetch('/api/intel/specialized/refresh', { method: 'POST' });
        socialStreamPlatformCache = {}; // invalidate cache to get fresh live items
        await loadSocialPlatformStream(currentSocialPlatformFilter, true);
        refreshBtn.textContent = '✅ 已同步';
      } catch (_) {
        refreshBtn.textContent = '❌ 失败';
      } finally {
        setTimeout(() => {
          refreshBtn.disabled = false;
          refreshBtn.textContent = origText;
        }, 1800);
      }
    });
  }

  // Bind tabs once
  const tabs = document.querySelectorAll('.social-stream-card .social-tab');
  tabs.forEach(tab => {
    if (!tab._bound) {
      tab._bound = true;
      tab.addEventListener('click', () => {
        tabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        currentSocialPlatformFilter = tab.dataset.platform || 'all';
        loadSocialPlatformStream(currentSocialPlatformFilter);
      });
    }
  });

  await loadSocialPlatformStream(targetPlatform);
}

async function loadSocialPlatformStream(platform = 'all', force = false, append = false) {
  const container = document.getElementById('social-stream-content');
  const badge = document.getElementById('social-stream-badge');
  if (!container) return;
  const offset = append ? (socialStreamPlatformCache[platform]?.length || 0) : 0;
  if (!append && !socialStreamPlatformCache[platform]) {
    container.innerHTML = `<div class="loading-placeholder">正在载入已采集内容...</div>`;
  }
  try {
    let items;
    if (!force && !append && socialStreamPlatformCache[platform] && Date.now() - (socialStreamCacheTimes[platform] || 0) < 30000) {
      items = socialStreamPlatformCache[platform];
    } else {
      let rawFetched = [];
      if (platform === 'all' && !append) {
        const [dyRes, xhsRes, biliRes] = await Promise.all([
          fetch('/api/intel/specialized?platform=douyin&limit=10&offset=0').then(r => r.ok ? r.json() : { items: [] }).catch(() => ({ items: [] })),
          fetch('/api/intel/specialized?platform=xiaohongshu&limit=20&offset=0').then(r => r.ok ? r.json() : { items: [] }).catch(() => ({ items: [] })),
          fetch('/api/intel/specialized?platform=bilibili&limit=20&offset=0').then(r => r.ok ? r.json() : { items: [] }).catch(() => ({ items: [] }))
        ]);
        rawFetched = [...(dyRes.items || []), ...(xhsRes.items || []), ...(biliRes.items || [])];
        items = rawFetched;
        socialStreamMoreByPlatform[platform] = false;
      } else {
        const params = new URLSearchParams({ limit: '40', offset: String(offset) });
        if (platform !== 'all') params.set('platform', platform);
        const res = await fetch(`/api/intel/specialized?${params}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!data.success || !Array.isArray(data.items)) throw new Error('Invalid response');
        const socialAllowed = new Set(['bilibili', 'xiaohongshu', 'douyin']);
        rawFetched = platform === 'all' ? data.items.filter(it => socialAllowed.has(it.platform)) : data.items;
        items = append ? [...(socialStreamPlatformCache[platform] || []), ...rawFetched] : rawFetched;
        socialStreamMoreByPlatform[platform] = data.hasMore ?? data.items.length === 40;
      }
      items = [...new Map(items.map(item => [item.id, item])).values()];
      socialStreamPlatformCache[platform] = items;
      socialStreamCacheTimes[platform] = Date.now();
    }
    if (currentSocialPlatformFilter !== platform) return;
    cachedSocialStreamItems = items;
    if (badge) {
      badge.className = `badge ${items.length ? 'badge-success' : 'badge-warning'}`;
      badge.textContent = `${items.length} 条已采集内容`;
    }
    renderSocialStreamGrid(items);
    if (socialStreamMoreByPlatform[platform]) {
      const more = document.createElement('button');
      more.id = 'social-stream-load-more';
      more.className = 'btn btn-secondary btn-sm';
      more.style.marginTop = '8px';
      more.textContent = '加载更多';
      more.onclick = async () => { more.disabled = true; await loadSocialPlatformStream(platform, true, true); };
      container.appendChild(more);
    }
  } catch (err) {
    if (currentSocialPlatformFilter !== platform) return;
    if (badge) { badge.className = 'badge badge-warning'; badge.textContent = '读取失败'; }
    if (!append) container.innerHTML = '<div class="empty-placeholder">读取失败，请重试。</div>';
  }
}

function renderSocialStreamGrid(items = cachedSocialStreamItems) {
  const container = document.getElementById('social-stream-content');
  if (!container) return;

  if (!items || items.length === 0) {
    container.innerHTML = `<div class="empty-placeholder" style="padding: 16px; text-align: center; color: var(--text-muted);">暂无已采集内容。个性化推荐由浏览器伴侣在你浏览对应平台时回传；公开热门与搜索内容不代表你的推荐流。</div>`;
    return;
  }

  // Interleave platforms in "all" mode so Xiaohongshu doesn't crowd out Bilibili/Douyin
  let orderedItems = items;
  if (currentSocialPlatformFilter === 'all') {
    const buckets = new Map();
    for (const it of items) {
      const pk = it.platform || 'other';
      if (!buckets.has(pk)) buckets.set(pk, []);
      buckets.get(pk).push(it);
    }
    const mixed = [];
    let added = true;
    while (added) {
      added = false;
      for (const arr of buckets.values()) {
        if (arr.length > 0) {
          mixed.push(arr.shift());
          added = true;
        }
      }
    }
    orderedItems = mixed;
  }

  container.innerHTML = `
    <div class="telegram-messages-list social-stream-list">
      ${orderedItems.map(it => {
        const pMeta = getSpecPlatformMeta(it);
        const isVideo = it.platform === 'bilibili' || it.platform === 'douyin' || (it.url || '').includes('bilibili.com') || (it.url || '').includes('douyin.com');
        const hasSop = !!it.sop_content;
        const cleanTitle = (it.title || '').trim();
        const cleanSummary = (it.summary || '').trim();
        const showSummary = cleanSummary && cleanSummary !== cleanTitle && !cleanTitle.includes(cleanSummary);
        const kfsHtml = renderKeyframesHtml(it.keyframes, it.id);
        const proxiedCover = (!kfsHtml && it.cover_url)
          ? (it.cover_url.startsWith('/api/image-proxy') || it.cover_url.startsWith('/')
            ? it.cover_url
            : `/api/image-proxy?url=${encodeURIComponent(it.cover_url)}`)
          : '';
        const coverHtml = proxiedCover
          ? `<div class="intel-media-strip"><a href="${escapeHtml(it.url)}" target="_blank" rel="noopener" class="tweet-img-link" data-lightbox-src="${escapeHtml(proxiedCover)}"><img src="${escapeHtml(proxiedCover)}" class="intel-strip-img" loading="lazy" alt="封面" onerror="this.parentElement.style.display='none'" /></a></div>`
          : '';
        return `
          <div class="telegram-item social-stream-item" id="spec-card-${it.id}" data-nav-url="${escapeHtml(it.url)}">
            <div class="telegram-top-group">
              <div class="telegram-header-row">
                <span class="spec-platform-badge ${pMeta.cls}">${pMeta.label}</span>
                <span class="telegram-meta-right telegram-time">${escapeHtml(it.author || it.source_name || '')}</span>
              </div>
              <a href="${escapeHtml(it.url)}" target="_blank" rel="noopener" class="spec-card-title" style="margin-bottom: 2px;">${escapeHtml(cleanTitle)}</a>
              ${showSummary ? `<div class="telegram-text-content telegram-text">${escapeHtml(cleanSummary)}</div>` : ''}
              ${coverHtml}
              ${kfsHtml}
            </div>
            <div class="telegram-footer-row">
              <a href="${escapeHtml(it.url)}" target="_blank" rel="noopener" class="telegram-post-link">↗ 查看原帖</a>
              <div class="telegram-actions-group">
                ${it.top_comments && it.top_comments.length > 0 ? `
                  <button class="telegram-discuss-btn btn-discuss-telegram btn-comment-toggle" onclick="window.toggleCommentsBox('${it.id}')" title="展开/收起高赞热评">💬 ${it.top_comments.length}条热评</button>
                ` : ''}
                ${hasSop ? `
                  <button class="telegram-discuss-btn btn-discuss-telegram btn-sop-toggle" onclick="window.toggleSopBox('${it.id}')" title="展开/收起结构化实操 SOP">📖 查看 SOP</button>
                ` : (isVideo && !it.is_transcribed && it.is_transcribed !== -1 ? `
                  <button class="telegram-discuss-btn btn-discuss-telegram" onclick="window.triggerTranscribeSop(this, '${it.id}', '${encodeURIComponent(it.url)}', '${encodeURIComponent(it.title)}', '${it.platform}')" title="立即提取关键帧、评论并提炼实操 SOP">⚡ 采掘</button>
                ` : '')}
                <button class="telegram-discuss-btn btn-discuss-telegram" onclick="window.openChatWithSpecItem('${it.id}')" title="针对此条动态开启 AI 研讨">💬 探讨</button>
              </div>
            </div>
            ${renderCommentsHtml(it.id, it.top_comments)}
            ${hasSop ? `
              <div id="sop-box-${it.id}" class="sop-box markdown-body hidden">
                ${formatChatMarkdown(it.sop_content)}
              </div>
            ` : ''}
          </div>
        `;
      }).join('')}
    </div>
  `;
}

window.openChatWithSpecItem = function(id) {
  const allCached = [
    ...cachedSocialStreamItems,
    ...cachedSpecializedItems,
    ...Object.values(socialStreamPlatformCache).flat()
  ];
  const item = allCached.find(it => String(it.id) === String(id));
  if (!item) return;

  activeChatContext = {
    headline: item.title,
    takeaway: item.summary || item.sop_content || item.title,
    source: {
      name: item.source_name || item.platform || '专项情报',
      url: item.url,
      title: item.title
    },
    fullText: `${item.summary || ''}\n\n${item.sop_content || ''}\n\n${item.content || ''}`.trim()
  };

  const drawer = document.getElementById('ai-chat-drawer');
  const contextText = document.getElementById('chat-context-text');
  const contextBar = document.getElementById('chat-context-bar');

  if (drawer) drawer.classList.remove('hidden');
  if (contextText) {
    contextText.innerHTML = `聚焦干货: <strong>${escapeHtml(item.title.slice(0, 26))}</strong> <span class="context-src-tag">${escapeHtml(item.source_name || item.platform || '')}</span>`;
  }
  if (contextBar) contextBar.classList.add('has-context');

  const input = document.getElementById('chat-input-text');
  if (input) {
    input.placeholder = `针对《${item.title.slice(0, 20)}》探讨落地执行步骤或变现路径...`;
    input.focus();
  }
};

window.toggleSopBox = function(id) {
  const box = document.getElementById(`sop-box-${id}`);
  const card = document.getElementById(`spec-card-${id}`);
  if (box) {
    const isNowHidden = box.classList.toggle('hidden');
    if (card) {
      card.classList.toggle('sop-expanded', !isNowHidden);
    }
  }
};

window.triggerTranscribeSop = async function(btn, id, encodedUrl, encodedTitle, platform = 'bilibili') {
  const url = decodeURIComponent(encodedUrl);
  const title = decodeURIComponent(encodedTitle);
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ 采掘中...';

  try {
    const res = await fetch('/api/intel/transcribe-sop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, url, title, platform })
    });
    const data = await res.json();
    if (data.success) {
      btn.textContent = '✅ 已生成';
      setTimeout(() => {
        renderSocialStream();
      }, 1200);
    } else {
      btn.textContent = '❌ 失败';
      setTimeout(() => { btn.disabled = false; btn.textContent = origText; }, 3000);
    }
  } catch (err) {
    btn.textContent = '❌ 异常';
    setTimeout(() => { btn.disabled = false; btn.textContent = origText; }, 3000);
  }
};

window.selectRuanyifengIssue = function(idx) {
  selectedRuanyifengIndex = idx;
  if (cachedRuanyifengData) {
    renderRuanyifeng(cachedRuanyifengData);
  }
};

/**
 * Render Ruanyifeng Weekly Card
 */
function renderRuanyifeng(data) {
  if (!ruanyifengContent) return;
  if (!data || data.status === 'error') {
    ruanyifengContent.innerHTML = `<div class="empty-placeholder" style="padding: 20px; text-align: center; color: var(--text-muted);">⚠️ ${escapeHtml(data?.error || '暂未同步周刊数据')}</div>`;
    return;
  }
  cachedRuanyifengData = data;

  const issuesList = (Array.isArray(data.issues) && data.issues.length > 0) ? data.issues : [data];
  if (selectedRuanyifengIndex >= issuesList.length) selectedRuanyifengIndex = 0;
  const currentIssue = issuesList[selectedRuanyifengIndex] || data;

  if (currentIssue.issueNumber && ruanyifengIssueBadge) {
    ruanyifengIssueBadge.textContent = `第 ${currentIssue.issueNumber} 期`;
  }
  if (currentIssue.sourceUrl && ruanyifengLinkBtn) {
    ruanyifengLinkBtn.href = currentIssue.sourceUrl;
  }

  // Multi-issue Switcher Tabs
  const issuesNavHtml = issuesList.length > 1 ? `
    <div class="weekly-issues-bar">
      ${issuesList.map((iss, idx) => `
        <button class="weekly-issue-btn ${idx === selectedRuanyifengIndex ? 'active' : ''}" onclick="selectRuanyifengIssue(${idx})">
          第 ${iss.issueNumber} 期 ${idx === 0 ? '<span class="latest-dot">NEW</span>' : ''}
        </button>
      `).join('')}
    </div>
  ` : '';

  const leadHtml = currentIssue.leadTitle ? `
    <div class="intel-lead-box" data-nav-url="${escapeHtml(currentIssue.sourceUrl || 'https://github.com/ruanyf/weekly')}">
      <h4>💡 ${escapeHtml(currentIssue.leadTitle)}</h4>
      <p>${escapeHtml(currentIssue.leadSummary || '点击可查看完整论述。')}</p>
    </div>
  ` : '';

  const toolsHtml = (currentIssue.tools && currentIssue.tools.length > 0) ? `
    <div class="intel-section-title">🛠️ 本期精选开源工具与资源 (${currentIssue.tools.length} 项)</div>
    <div class="tools-mini-list">
      ${currentIssue.tools.map(t => `
        <div class="tool-mini-item" data-nav-url="${escapeHtml(t.url)}">
          <div class="tool-mini-header">
            <a href="${escapeHtml(t.url)}" target="_blank" rel="noopener" class="tool-mini-name">
              📦 ${escapeHtml(t.name)} ↗
            </a>
          </div>
          <div class="tool-mini-desc">${escapeHtml(t.desc)}</div>
        </div>
      `).join('')}
    </div>
  ` : '';

  ruanyifengContent.innerHTML = issuesNavHtml + leadHtml + toolsHtml;
}

/**
 * Shared Dual-Mode Intel Card Helpers (AI Chinese + Original Toggle + Noise Collapse)
 */
function isNoiseIntelItem(item) {
  return Boolean(item && (item.is_noise === true || item.is_noise === 1 || item.is_noise === '1'));
}

function splitNoiseIntelItems(items) {
  const normal = [];
  const noise = [];
  (Array.isArray(items) ? items : []).forEach((item) => {
    if (isNoiseIntelItem(item)) noise.push(item);
    else normal.push(item);
  });
  return { normal, noise };
}

function renderNoiseCollapse(noiseItems, listClass, renderItemFn) {
  if (!Array.isArray(noiseItems) || noiseItems.length === 0) return '';
  return `
    <details class="intel-noise-collapse">
      <summary>已折叠 ${noiseItems.length} 条广告/水帖</summary>
      <div class="${escapeHtml(listClass)} intel-noise-list">
        ${noiseItems.map(renderItemFn).join('')}
      </div>
    </details>
  `;
}

window.toggleIntelRaw = function(event, btn) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }
  const wrap = btn ? btn.closest('.intel-dual-block') : null;
  const rawBox = wrap ? wrap.querySelector('.intel-raw-box') : null;
  if (!rawBox) return;
  const isHidden = rawBox.classList.toggle('hidden');
  btn.textContent = isHidden ? '原文' : '收起';
  btn.setAttribute('aria-expanded', isHidden ? 'false' : 'true');
};

function renderDualModeIntelContent(item, options = {}) {
  const aiTitle = (item?.ai_title || '').trim();
  const aiSummary = (item?.ai_summary || '').trim();
  const aiCategory = (item?.ai_category || '').trim();
  const aiScore = (item?.ai_score !== null && item?.ai_score !== undefined && aiCategory !== '轻松娱乐与生活')
    ? Number(item.ai_score)
    : null;
  const scoreCls = aiCategory === '游戏研发'
    ? 'intel-score-game'
    : (aiCategory === '商业出海' ? 'intel-score-biz' : 'intel-score-tech');
  const catCls = aiCategory === '轻松娱乐与生活' ? 'intel-ai-cat-pill intel-cat-lifestyle' : 'intel-ai-cat-pill';
  const rawTitle = (options.rawTitle !== undefined ? options.rawTitle : (item?.title || '')).trim();
  const rawBody = (options.rawBody !== undefined ? options.rawBody : (item?.content || item?.text || item?.summary || '')).trim();
  const hasRaw = Boolean(rawTitle || rawBody);
  const rawTooltipSrc = [rawTitle, rawBody].filter(Boolean).join('\n');
  const rawTooltip = rawTooltipSrc.length > 240 ? rawTooltipSrc.slice(0, 240) + '...' : rawTooltipSrc;

  const headlineClass = options.headlineClass || 'intel-ai-title';
  const headlineSuffix = options.headlineSuffix || '';
  const summaryClass = options.summaryClass || 'intel-ai-summary';
  const headlineUrl = options.headlineUrl || '';

  const headlineHtml = headlineUrl
    ? `<a href="${escapeHtml(headlineUrl)}" target="_blank" rel="noopener" class="${escapeHtml(headlineClass)}">${escapeHtml(aiTitle)}${escapeHtml(headlineSuffix)}</a>`
    : `<div class="${escapeHtml(headlineClass)}">${escapeHtml(aiTitle)}${escapeHtml(headlineSuffix)}</div>`;

  const rawBodyHtml = rawBody
    ? `<div class="intel-raw-body">${options.linkifyRaw ? linkifyText(rawBody) : escapeHtml(rawBody)}</div>`
    : '';

  return `
    <div class="intel-dual-block">
      <div class="intel-dual-head">
        ${headlineHtml}
        <div class="intel-dual-badges">
          ${aiScore !== null && Number.isFinite(aiScore) ? `<span class="intel-score-pill ${scoreCls}">${aiScore}分</span>` : ''}
          ${aiCategory ? `<span class="${catCls}">${escapeHtml(aiCategory)}</span>` : ''}
          ${hasRaw ? `<button type="button" class="intel-raw-toggle" aria-expanded="false" title="${escapeHtml(rawTooltip)}" onclick="window.toggleIntelRaw(event, this)">原文</button>` : ''}
        </div>
      </div>
      ${aiSummary ? `<div class="${escapeHtml(summaryClass)}">${escapeHtml(aiSummary)}</div>` : ''}
      ${hasRaw ? `
        <div class="intel-raw-box hidden">
          ${rawTitle && rawTitle !== aiTitle ? `<div class="intel-raw-title">${escapeHtml(rawTitle)}</div>` : ''}
          ${rawBodyHtml}
        </div>
      ` : ''}
    </div>
  `;
}

window.PulseIntelUI = {
  isNoiseIntelItem,
  splitNoiseIntelItems,
  renderNoiseCollapse,
  renderDualModeIntelContent,
  toggleIntelRaw: window.toggleIntelRaw
};

/**
 * Render LINUX DO Community Card
 */
function renderLinuxdo(data) {
  if (!linuxdoContent) return;
  if (!data || data.status === 'error') {
    if (linuxdoBadge) {
      linuxdoBadge.className = 'badge badge-danger';
      linuxdoBadge.textContent = '连接受阻';
    }
    linuxdoContent.innerHTML = `<div class="empty-placeholder" style="padding: 20px; text-align: center; color: var(--text-muted);">⚠️ ${escapeHtml(data?.error || '暂未同步社区数据')}</div>`;
    return;
  }

  const topicCount = Array.isArray(data.topics) ? data.topics.length : 0;
  if (linuxdoBadge) {
    if (data.fromCache || data.isBlocked) {
      linuxdoBadge.className = 'badge badge-warning';
      linuxdoBadge.textContent = `🛡️ 快照 · ${topicCount} 篇热帖`;
      linuxdoBadge.title = data.warning || 'Cloudflare 盾拦截，展示本地快照。可在 config.json 配置 Cookie 恢复实时拉取';
    } else {
      linuxdoBadge.className = 'badge badge-success';
      linuxdoBadge.textContent = `🟢 ${topicCount} 篇热帖`;
      linuxdoBadge.title = '数据已实时同步';
    }
  }

  if (!data.topics || data.topics.length === 0) {
    linuxdoContent.innerHTML = `<div class="empty-placeholder" style="padding: 20px; text-align: center; color: var(--text-muted);">暂无社区热帖</div>`;
    return;
  }

  function getTagClass(cat) {
    if (!cat) return 'topic-tag-default';
    if (cat.includes('AI') || cat.includes('人工智能')) return 'topic-tag-ai';
    if (cat.includes('开发') || cat.includes('调优') || cat.includes('国产')) return 'topic-tag-dev';
    if (cat.includes('福利') || cat.includes('羊毛')) return 'topic-tag-welfare';
    return 'topic-tag-default';
  }

  const { normal: normalTopics, noise: noiseTopics } = splitNoiseIntelItems(data.topics);
  const renderLinuxdoItem = (t) => {
    if (t.ai_title) {
      return `
        <div class="linuxdo-topic-item" data-nav-url="${escapeHtml(t.url)}">
          <div class="topic-title-row">
            <span class="topic-tag ${getTagClass(t.category)}">${escapeHtml(t.category)}</span>
            <div style="flex: 1; min-width: 0;">
              ${renderDualModeIntelContent(t, {
                headlineUrl: t.url,
                headlineClass: 'topic-title-text',
                rawTitle: t.title || '',
                rawBody: t.content || t.summary || ''
              })}
            </div>
          </div>
          <div class="topic-meta-row">
            <span>👤 ${escapeHtml(t.author || '社区佬友')}</span>
            <div class="topic-meta-stats">
              <span>👁️ ${escapeHtml(t.views || '0')}</span>
              <span>💬 ${t.replies || 0} 回复</span>
            </div>
          </div>
        </div>
      `;
    }
    return `
        <a href="${escapeHtml(t.url)}" target="_blank" rel="noopener" class="linuxdo-topic-item" data-nav-url="${escapeHtml(t.url)}">
          <div class="topic-title-row">
            <span class="topic-tag ${getTagClass(t.category)}">${escapeHtml(t.category)}</span>
            <span class="topic-title-text">${escapeHtml(t.title)}</span>
          </div>
          <div class="topic-meta-row">
            <span>👤 ${escapeHtml(t.author || '社区佬友')}</span>
            <div class="topic-meta-stats">
              <span>👁️ ${escapeHtml(t.views || '0')}</span>
              <span>💬 ${t.replies || 0} 回复</span>
            </div>
          </div>
        </a>
      `;
  };

  linuxdoContent.innerHTML = `
    <div class="linuxdo-topics-list">
      ${normalTopics.map(renderLinuxdoItem).join('')}
    </div>
    ${renderNoiseCollapse(noiseTopics, 'linuxdo-topics-list', renderLinuxdoItem)}
  `;
}

/**
 * Render Upwork Market & Secular Ukiyo-e Card
 */
function renderUpwork(data) {
  if (!upworkContent) return;

  if (!data || data.status === 'error') {
    if (upworkBadge) {
      upworkBadge.className = 'badge badge-danger';
      upworkBadge.textContent = '连接受阻';
    }
    upworkContent.innerHTML = `<div class="empty-placeholder" style="padding: 20px; text-align: center; color: var(--text-muted);">${escapeHtml(data?.error || '暂未同步公海数据')}</div>`;
    return;
  }

  const account = data.account || {};
  const connects = account.connects !== undefined ? account.connects : 70;
  if (upworkConnectsBadge) {
    upworkConnectsBadge.textContent = `${connects} Connects 满仓`;
    upworkConnectsBadge.className = 'badge badge-success';
    upworkConnectsBadge.title = `Badge: ${account.availabilityBadge || 'Off'} · Boost: ${account.boostProfile || 'Off'} · 货架: ${account.catalogsApproved || 2} Approved`;
  }

  const targets = Array.isArray(data.featuredTargets) ? data.featuredTargets : [];
  if (upworkBadge) {
    upworkBadge.textContent = `${targets.length} 篇标的`;
    upworkBadge.className = 'badge badge-success';
    const temp = data.marketTemperature || {};
    upworkBadge.title = `公海决策: ${temp.tacticalDecision || '坚守资本'} · 竞争态势: ${temp.competitiveTension || '未统计'}`;
  }

  if (targets.length === 0) {
    upworkContent.innerHTML = `<div class="empty-placeholder" style="padding: 20px; text-align: center; color: var(--text-muted);">等待今日巡检唤醒 (早11:00 / 晚21:00)</div>`;
    return;
  }

  upworkContent.innerHTML = `
    <div class="upwork-jobs-list">
      ${targets.map(job => {
        const titleHtml = job.ai_title
          ? renderDualModeIntelContent(job, {
              headlineUrl: job.url,
              headlineClass: 'upwork-title-text',
              rawTitle: job.title || '',
              rawBody: ''
            })
          : `<span class="upwork-title-text">${escapeHtml(job.title)}</span>`;
        return `
        <div class="upwork-job-item" data-nav-url="${escapeHtml(job.url)}">
          <div class="upwork-title-row">
            ${titleHtml}
            <span class="upwork-budget-badge">${escapeHtml(job.budget || 'Open')}</span>
          </div>
          <div class="upwork-insight-text">${escapeHtml(job.coreInsight || '')}</div>
          <div class="upwork-meta-row">
            <span>客户: ${escapeHtml(job.client || '未知')} · ${escapeHtml(job.clientLocation || 'Global')} · 竞标: ${escapeHtml(job.proposals || '< 5')}</span>
            ${job.vetoStatus ? `<span class="upwork-veto-tag">${escapeHtml(job.vetoStatus)}</span>` : ''}
          </div>
        </div>
      `;
      }).join('')}
    </div>
  `;
}

/**
 * Render YouTube Creator Growth Card
 */
function renderYouTube(data) {
  if (!youtubeContent) return;

  if (!data || data.status === 'error') {
    if (youtubeSubsBadge) {
      youtubeSubsBadge.className = 'badge badge-danger';
      youtubeSubsBadge.textContent = '未连接后台';
    }
    youtubeContent.innerHTML = `<div class="empty-placeholder" style="padding: 20px; text-align: center; color: var(--text-muted);">⚠️ ${escapeHtml(data?.error || '暂未同步 YouTube 创作者数据')}</div>`;
    return;
  }

  if (youtubeChannelName && data.channelName) {
    const freshnessText = data.lastUpdatedDesc ? ` · ${data.lastUpdatedDesc}同步` : '';
    youtubeChannelName.textContent = `${data.channelName} // 创作者核心时长与完播看板${freshnessText}`;
  }

  if (youtubeSubsBadge) {
    if (data.isStale) {
      youtubeSubsBadge.className = 'badge badge-warning';
      youtubeSubsBadge.textContent = `${data.currentSubscribers || 0} 位订阅 (待同步)`;
      youtubeSubsBadge.title = data.staleReason || '数据缓存超 48 小时，建议在浏览器访问 Studio 刷新';
    } else {
      youtubeSubsBadge.className = 'badge badge-danger';
      youtubeSubsBadge.textContent = `${data.currentSubscribers || 0} 位订阅者`;
      youtubeSubsBadge.title = `数据状态正常 (${data.lastUpdatedDesc || '刚刚'}同步)`;
    }
  }

  if (youtubeStudioBtn && data.studioUrl) {
    youtubeStudioBtn.href = data.studioUrl;
  }

  const watchHours = data.watchHours28d != null ? data.watchHours28d : '--';
  const targetHours = data.targetWatchHours || 4000;
  const yppPct = data.yppProgressPct != null ? data.yppProgressPct : 0;
  const views = data.views28d != null ? Number(data.views28d).toLocaleString() : '--';
  const subsGained = data.subscribersGained28d != null
    ? (data.subscribersGained28d > 0 ? `+${data.subscribersGained28d}` : String(data.subscribersGained28d))
    : '--';

  let latestVideoHtml = '';
  if (data.latestVideo && data.latestVideo.title) {
    const lv = data.latestVideo;
    latestVideoHtml = `
      <div class="yt-spotlight-box" data-nav-url="${escapeHtml(data.studioUrl || data.channelUrl || 'https://studio.youtube.com')}">
        <div class="yt-spotlight-badge">🔥 最新 Shorts / 视频动态 (${escapeHtml(lv.publishTimeDesc || lv.daysAgo || '最近')})</div>
        <div class="yt-spotlight-title" title="${escapeHtml(lv.title)}">${escapeHtml(lv.title)}</div>
        <div class="yt-spotlight-metrics">
          <div class="yt-spotlight-chip">
            <span class="chip-label">👁️ 播放</span>
            <span class="chip-val">${Number(lv.views || 0).toLocaleString()}</span>
          </div>
          <div class="yt-spotlight-chip">
            <span class="chip-label">⏱️ 完播/留存</span>
            <span class="chip-val highlight-cyan">${escapeHtml(lv.retentionPct || lv.avgPercentageViewed || '--')}</span>
          </div>
          <div class="yt-spotlight-chip">
            <span class="chip-label">${lv.ctr ? '🎯 点击率' : '👍 获赞'}</span>
            <span class="chip-val">${lv.ctr ? escapeHtml(lv.ctr) : Number(lv.likes || 0).toLocaleString()}</span>
          </div>
        </div>
      </div>
    `;
  }

  youtubeContent.innerHTML = `
    <div class="yt-body-wrap">
      <div class="yt-metric-grid">
        <div class="yt-metric-box highlight-purple">
          <div class="yt-metric-label">⏱️ 28天观看时长</div>
          <div class="yt-metric-val">
            <span class="val-num">${watchHours}</span>
            <span class="val-unit">小时</span>
          </div>
          <div class="yt-metric-sub">近 28 天观众沉浸时长</div>
        </div>

        <div class="yt-metric-box">
          <div class="yt-metric-label">🎯 YPP 4000h 获利进度</div>
          <div class="yt-metric-val">
            <span class="val-num">${yppPct}%</span>
          </div>
          <div class="yt-ypp-bar-bg">
            <div class="yt-ypp-bar-fill" style="width: ${Math.max(2, Math.min(100, yppPct))}%"></div>
          </div>
          <div class="yt-metric-sub">目标 4,000 小时有效播放</div>
        </div>

        <div class="yt-metric-box">
          <div class="yt-metric-label">👁️ 28天总播放量</div>
          <div class="yt-metric-val">
            <span class="val-num">${views}</span>
            <span class="val-unit">次</span>
          </div>
          <div class="yt-metric-sub">自然分发与推送曝光</div>
        </div>

        <div class="yt-metric-box">
          <div class="yt-metric-label">👥 28天净增订阅</div>
          <div class="yt-metric-val">
            <span class="val-num highlight-green">${subsGained}</span>
            <span class="val-unit">人</span>
          </div>
          <div class="yt-metric-sub">累计订阅: ${data.currentSubscribers || 0} 人</div>
        </div>
      </div>

      ${latestVideoHtml}
    </div>
  `;
}

/**
 * Render Game Development & Engine Intelligence Card
 */
function renderGamedev(data) {
  if (!gamedevContent) return;

  if (!data || data.status === 'error') {
    if (gamedevBadge) {
      gamedevBadge.className = 'badge badge-danger';
      gamedevBadge.textContent = '未同步';
    }
    gamedevContent.innerHTML = `<div class="empty-placeholder" style="padding: 20px; text-align: center; color: var(--text-muted);">⚠️ ${escapeHtml(data?.error || '暂未同步游戏开发前沿')}</div>`;
    return;
  }

  cachedGamedevArticles = data.articles || [];
  if (gamedevBadge) {
    gamedevBadge.className = data.fromCache ? 'badge badge-warning' : 'badge badge-success';
    gamedevBadge.textContent = data.fromCache ? `🛡️ 快照 · ${cachedGamedevArticles.length} 篇前沿` : `🟢 ${cachedGamedevArticles.length} 篇前沿`;
  }

  renderFilteredGamedevArticles();

  // 绑定分类切换标签点击事件
  const gdTabs = document.querySelectorAll('.gamedev-card .gamedev-tab');
  gdTabs.forEach(tab => {
    tab.onclick = () => {
      gdTabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      gamedevActiveCategory = tab.getAttribute('data-cat') || 'all';
      renderFilteredGamedevArticles();
    };
  });
}

function renderFilteredGamedevArticles() {
  if (!gamedevContent) return;

  let filtered = cachedGamedevArticles;
  if (gamedevActiveCategory === 'indienova') {
    filtered = cachedGamedevArticles.filter(a => a.source === 'IndieNova' || (!a.source?.includes('Reddit') && a.source !== '小黑盒'));
  } else if (gamedevActiveCategory === 'godot') {
    filtered = cachedGamedevArticles.filter(a => a.category.includes('Godot') || a.title.includes('Godot') || (a.source && a.source.toLowerCase().includes('godot')));
  } else if (gamedevActiveCategory === 'unity') {
    filtered = cachedGamedevArticles.filter(a => a.category.includes('Unity') || a.title.includes('Unity') || (a.source && a.source.toLowerCase().includes('unity')));
  } else if (gamedevActiveCategory === 'ue') {
    filtered = cachedGamedevArticles.filter(a => a.category.includes('虚幻') || a.title.includes('UE') || (a.source && a.source.toLowerCase().includes('unreal')));
  } else if (gamedevActiveCategory === 'market') {
    filtered = cachedGamedevArticles.filter(a => a.category.includes('商业') || a.title.includes('Steam') || a.title.includes('愿望单'));
  } else if (gamedevActiveCategory === 'xiaoheihe') {
    filtered = cachedGamedevArticles.filter(a => a.source === '小黑盒' || a.category.includes('小黑盒'));
  } else if (gamedevActiveCategory === 'reddit') {
    filtered = cachedGamedevArticles.filter(a => (a.source && a.source.includes('Reddit')) || (a.category && a.category.includes('Reddit')));
  }

  if (filtered.length === 0) {
    gamedevContent.innerHTML = `<div class="empty-placeholder" style="padding: 20px; text-align: center; color: var(--text-muted);">暂无该引擎/分类的前沿内容</div>`;
    return;
  }

  function getCatTagClass(art) {
    if (art.source === '小黑盒') return 'xhh-tag';
    if (art.source && art.source.includes('Reddit')) return 'reddit-tag';
    return '';
  }

  function getBtnLabel(art) {
    if (art.source === '小黑盒') return '💬 查看盒友热评';
    if (art.source && art.source.includes('Reddit')) return '💬 查看海外热评';
    return '💬 查看开发者热评';
  }

  const { normal: normalArticlesRaw, noise: noiseArticles } = splitNoiseIntelItems(filtered);
  const normalArticles = [...normalArticlesRaw].sort((a, b) => {
    const aReddit = (a.source && a.source.includes('Reddit')) ? 1 : 0;
    const bReddit = (b.source && b.source.includes('Reddit')) ? 1 : 0;
    if (gamedevActiveCategory === 'all' && aReddit !== bReddit) return bReddit - aReddit;
    return (Number(b.ai_score) || 0) - (Number(a.ai_score) || 0);
  });
  const renderGamedevItem = (art) => {
    const rawImages = Array.isArray(art.images) ? art.images : (art.cover_url ? [art.cover_url] : []);
    const mediaHtml = rawImages.length > 0 ? `
      <div class="intel-media-strip">
        ${rawImages.slice(0, 2).map(imgUrl => `
          <a href="${escapeHtml(art.url)}" target="_blank" rel="noopener" class="tweet-img-link" data-lightbox-src="${escapeHtml(imgUrl)}" title="点击放大查看图片">
            <img src="${escapeHtml(imgUrl)}" class="intel-strip-img" loading="lazy" alt="文章配图" onerror="this.parentElement.style.display='none'" />
          </a>
        `).join('')}
      </div>
    ` : '';

    const topHtml = art.ai_title
      ? `
        <div class="gamedev-article-top">
          <div style="flex: 1; min-width: 0;">
            ${renderDualModeIntelContent(art, {
              headlineUrl: art.url,
              headlineClass: 'gamedev-article-title',
              headlineSuffix: ' ↗',
              rawTitle: art.title || '',
              rawBody: art.content || art.summary || ''
            })}
          </div>
          <span class="gamedev-cat-tag ${getCatTagClass(art)}">${escapeHtml(art.category)}</span>
        </div>
      `
      : `
        <div class="gamedev-article-top">
          <a href="${escapeHtml(art.url)}" target="_blank" rel="noopener" class="gamedev-article-title">
            ${escapeHtml(art.title)} ↗
          </a>
          <span class="gamedev-cat-tag ${getCatTagClass(art)}">${escapeHtml(art.category)}</span>
        </div>
      `;

    return `
        <div class="gamedev-article-item" data-nav-url="${escapeHtml(art.url)}">
          ${topHtml}
          ${mediaHtml}
          <div class="gamedev-article-bottom">
            <span>来源: ${escapeHtml(art.source || 'IndieNova')}${art.author ? ` · ${escapeHtml(art.author)}` : ''}${art.score != null ? ` · 👍 ${art.score}` : ''}</span>
            <button class="btn-gamedev-comments" onclick="openGamedevComments('${encodeURIComponent(art.url)}', '${escapeHtml(art.title).replace(/'/g, "\\'")}', '${escapeHtml(art.source || 'IndieNova')}')">
              ${getBtnLabel(art)}
            </button>
          </div>
        </div>
      `;
  };

  gamedevContent.innerHTML = `
    <div class="gamedev-articles-list">
      ${normalArticles.map(renderGamedevItem).join('')}
    </div>
    ${renderNoiseCollapse(noiseArticles, 'gamedev-articles-list', renderGamedevItem)}
  `;
}

/**
 * 弹窗异步查看文章精彩评论区
 */
async function openGamedevComments(encodedUrl, title, source = 'IndieNova') {
  const url = decodeURIComponent(encodedUrl);
  let modal = document.getElementById('comments-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'comments-modal';
    modal.className = 'modal-overlay';
    document.body.appendChild(modal);
  }

  let modalHeaderTitle = '💬 开发者精彩热评';
  let headerColor = '#34d399';
  if (source === '小黑盒') {
    modalHeaderTitle = '💬 小黑盒盒友精彩热评';
    headerColor = '#fb7185';
  } else if (source && source.includes('Reddit')) {
    modalHeaderTitle = '💬 Reddit 海外同行深度热评';
    headerColor = '#f97316';
  }

  modal.innerHTML = `
    <div class="modal-box" style="max-width: 620px;">
      <div class="modal-header">
        <div>
          <h3 style="font-size: 1.1rem; color: ${headerColor};">${modalHeaderTitle}</h3>
          <p style="font-size: 0.78rem; color: var(--text-muted); margin-top: 4px;">${escapeHtml(title)}</p>
        </div>
        <button class="btn-close" onclick="document.getElementById('comments-modal').classList.add('hidden')">&times;</button>
      </div>
      <div class="modal-body" id="comments-modal-body">
        <div class="loading-placeholder">正在提取现场互动与热评...</div>
      </div>
      <div class="modal-footer">
        <a href="${escapeHtml(url)}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">前往原帖参与讨论 ↗</a>
        <button class="btn btn-primary btn-sm" onclick="document.getElementById('comments-modal').classList.add('hidden')">关闭</button>
      </div>
    </div>
  `;
  modal.classList.remove('hidden');

  try {
    const res = await fetch(`/api/gamedev/comments?url=${encodeURIComponent(url)}`);
    const data = await res.json();
    const bodyEl = document.getElementById('comments-modal-body');
    if (!bodyEl) return;

    if (!data.success || !data.comments || data.comments.length === 0) {
      bodyEl.innerHTML = `
        <div style="text-align: center; padding: 30px; color: var(--text-muted); font-size: 0.85rem;">
          该文章暂无公开评论，前往原帖成为第一个交流的同行！
        </div>
      `;
      return;
    }

    bodyEl.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 12px;">
        ${data.comments.map(c => `
          <div style="background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.05); border-radius: 10px; padding: 12px 14px;">
            <div style="display: flex; justify-content: space-between; font-size: 0.76rem; color: var(--accent-cyan); margin-bottom: 6px;">
              <span>👤 ${escapeHtml(c.author)}</span>
              <span style="color: var(--text-muted);">${escapeHtml(c.date)}</span>
            </div>
            <div style="font-size: 0.82rem; color: var(--text-primary); line-height: 1.5;">
              ${escapeHtml(c.content)}
            </div>
          </div>
        `).join('')}
      </div>
    `;
  } catch (err) {
    const bodyEl = document.getElementById('comments-modal-body');
    if (bodyEl) {
      bodyEl.innerHTML = `<div style="color: #ef4444; padding: 20px;">获取评论失败: ${escapeHtml(err.message)}</div>`;
    }
  }
}

/**
 * Render GCORES (机核网游戏资讯、深度文章与 Gadio 电台)
 */
function renderGcores(data) {
  if (!gcoresContent) return;

  if (!data || data.status === 'error') {
    if (gcoresBadge) {
      gcoresBadge.className = 'badge badge-danger';
      gcoresBadge.textContent = '未同步';
    }
    gcoresContent.innerHTML = `<div class="empty-placeholder" style="padding: 20px; text-align: center; color: var(--text-muted);">${escapeHtml(data?.error || '暂未同步机核数据')}</div>`;
    return;
  }

  cachedGcoresData = data;
  updateGcoresBadge();
  renderGcoresTabContent();

  const tabs = document.querySelectorAll('.gcores-category-bar .gamedev-tab');
  tabs.forEach(tab => {
    tab.onclick = () => {
      tabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      gcoresActiveTab = tab.getAttribute('data-gcores-tab') || 'news';
      updateGcoresBadge();
      renderGcoresTabContent();
    };
  });
}

function getGcoresListForTab(data, tabKey) {
  if (!data) return [];
  if (tabKey === 'all') {
    const merged = [
      ...(data.news || []).map(x => ({ ...x, _kind: 'article' })),
      ...(data.weeklyRadios || []).map(x => ({ ...x, _kind: 'radio' })),
      ...(data.articles || []).map(x => ({ ...x, _kind: 'article' })),
      ...(data.radios || []).map(x => ({ ...x, _kind: 'radio' }))
    ];
    const seen = new Set();
    return merged.filter(it => {
      const k = it.url || it.id;
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    }).sort((a, b) => new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0));
  }
  return data[tabKey] || [];
}

function updateGcoresBadge() {
  if (!gcoresBadge || !cachedGcoresData) return;
  const list = getGcoresListForTab(cachedGcoresData, gcoresActiveTab);
  const labelMap = { all: '条综合内容', news: '条资讯', weeklyRadios: '期核周报', articles: '篇长文', radios: '期电台' };
  const prefix = cachedGcoresData.fromCache ? '缓存 · ' : '';
  gcoresBadge.className = cachedGcoresData.fromCache ? 'badge badge-warning' : 'badge badge-success';
  gcoresBadge.textContent = `${prefix}${list.length} ${labelMap[gcoresActiveTab] || '条'}`;
}

function formatGcoresTime(iso) {
  if (!iso) return '';
  if (window.PulseUtils?.formatRelativeTime) return window.PulseUtils.formatRelativeTime(iso);
  return String(iso).slice(0, 10);
}

function renderGcoresTabContent() {
  if (!gcoresContent || !cachedGcoresData) return;
  const items = getGcoresListForTab(cachedGcoresData, gcoresActiveTab);
  if (items.length === 0) {
    gcoresContent.innerHTML = `<div class="empty-placeholder" style="padding: 20px; text-align: center; color: var(--text-muted);">暂无该栏目的机核内容</div>`;
    return;
  }

  const renderGcoresCoverHtml = (it) => {
    if (!it.cover) return '';
    const src = it.cover.startsWith('/api/image-proxy') || it.cover.startsWith('/')
      ? it.cover
      : `/api/image-proxy?url=${encodeURIComponent(it.cover)}`;
    return `<div class="intel-media-strip"><a href="${escapeHtml(it.url)}" target="_blank" rel="noopener" class="tweet-img-link" data-lightbox-src="${escapeHtml(src)}"><img src="${escapeHtml(src)}" class="intel-strip-img" loading="lazy" alt="机核配图" onerror="this.parentElement.style.display='none'" /></a></div>`;
  };

  if (gcoresActiveTab === 'radios' || gcoresActiveTab === 'weeklyRadios') {
    gcoresContent.innerHTML = `
      <div class="gamedev-articles-list">
        ${items.map(r => {
          const safeId = escapeHtml(r.id);
          const safeMediaId = escapeHtml(r.mediaId || '');
          const transcribeLabel = r.hasTranscript
            ? '查看转录'
            : (r.isProtected ? '会员音频受限' : '下载转录');
          const transcribeDisabled = !r.hasTranscript && r.isProtected ? 'disabled style="opacity:0.5;cursor:not-allowed;" title="机核会员专享音频，受鉴权保护无法直接下载"' : '';
          return `
            <div class="gamedev-article-item" data-nav-url="${escapeHtml(r.url)}">
              <div class="gamedev-article-top">
                <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener" class="gamedev-article-title">
                  ${escapeHtml(r.title)} ↗
                </a>
                <span class="gamedev-cat-tag">${escapeHtml(r.category || 'Gadio')}</span>
              </div>
              ${r.desc ? `<div class="tool-mini-desc" style="margin:2px 0 4px;">${escapeHtml(r.desc.slice(0, 110))}${r.desc.length > 110 ? '...' : ''}</div>` : ''}
              ${renderGcoresCoverHtml(r)}
              <div class="gamedev-article-bottom">
                <span>${escapeHtml(r.durationLabel || '音频')}${r.publishedAt ? ` · ${escapeHtml(formatGcoresTime(r.publishedAt))}` : ''}</span>
                <div class="gcores-radio-actions">
                  ${r.mediaId ? `<button class="btn-gamedev-comments" onclick="window.toggleGcoresTimeline('${safeId}', '${safeMediaId}', this)">时间轴</button>` : ''}
                  <button class="btn-gamedev-comments" ${transcribeDisabled} onclick="window.handleGcoresRadioTranscribe('${safeId}', this)">${transcribeLabel}</button>
                </div>
              </div>
              <div id="gcores-tl-${safeId}" class="gcores-timeline-drawer hidden"></div>
            </div>
          `;
        }).join('')}
      </div>
    `;
    return;
  }

  gcoresContent.innerHTML = `
    <div class="gamedev-articles-list">
      ${items.map(art => {
        if (art._kind === 'radio' || art.mediaId || (art.url || '').includes('/radios/')) {
          const safeId = escapeHtml(art.id);
          const safeMediaId = escapeHtml(art.mediaId || '');
          return `
            <div class="gamedev-article-item" data-nav-url="${escapeHtml(art.url)}">
              <div class="gamedev-article-top">
                <a href="${escapeHtml(art.url)}" target="_blank" rel="noopener" class="gamedev-article-title">
                  ${escapeHtml(art.title)} ↗
                </a>
                <span class="gamedev-cat-tag">${escapeHtml(art.category || 'Gadio')}</span>
              </div>
              ${art.desc ? `<div class="tool-mini-desc" style="margin:2px 0 4px;">${escapeHtml(art.desc.slice(0, 110))}${art.desc.length > 110 ? '...' : ''}</div>` : ''}
              ${renderGcoresCoverHtml(art)}
              <div class="gamedev-article-bottom">
                <span>${escapeHtml(art.durationLabel || '音频')}${art.publishedAt ? ` · ${escapeHtml(formatGcoresTime(art.publishedAt))}` : ''}</span>
                <div class="gcores-radio-actions">
                  ${art.mediaId ? `<button class="btn-gamedev-comments" onclick="window.toggleGcoresTimeline('${safeId}', '${safeMediaId}', this)">时间轴</button>` : ''}
                </div>
              </div>
              <div id="gcores-tl-${safeId}" class="gcores-timeline-drawer hidden"></div>
            </div>
          `;
        }
        return `
        <div class="gamedev-article-item" data-nav-url="${escapeHtml(art.url)}">
          <div class="gamedev-article-top">
            <a href="${escapeHtml(art.url)}" target="_blank" rel="noopener" class="gamedev-article-title">
              ${escapeHtml(art.title)} ↗
            </a>
            <span class="gamedev-cat-tag">${escapeHtml(art.category || '资讯')}</span>
          </div>
          ${art.snippet ? `<div class="tool-mini-desc" style="margin:2px 0 4px;">${escapeHtml(art.snippet.slice(0, 120))}${art.snippet.length > 120 ? '...' : ''}</div>` : ''}
          ${renderGcoresCoverHtml(art)}
          <div class="gamedev-article-bottom">
            <span>${escapeHtml(art.source || '机核')}${art.publishedAt ? ` · ${escapeHtml(formatGcoresTime(art.publishedAt))}` : ''}</span>
            <button class="btn-gamedev-comments" onclick="window.openGcoresArticleReader('${escapeHtml(art.id)}', '${escapeHtml(art.title).replace(/'/g, "\\'")}')">正文</button>
          </div>
        </div>
      `;
      }).join('')}
    </div>
  `;
}

function getOrCreateGcoresModal(headerTitle, subTitle, headerColor = '#f87171') {
  let modal = document.getElementById('comments-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'comments-modal';
    modal.className = 'modal-overlay';
    document.body.appendChild(modal);
  }
  modal.innerHTML = `
    <div class="modal-box" style="max-width: 700px;">
      <div class="modal-header">
        <div>
          <h3 style="font-size: 1.05rem; color: ${headerColor};">${escapeHtml(headerTitle)}</h3>
          <p style="font-size: 0.78rem; color: var(--text-muted); margin-top: 4px;">${escapeHtml(subTitle)}</p>
        </div>
        <button class="btn-close" onclick="document.getElementById('comments-modal').classList.add('hidden')">&times;</button>
      </div>
      <div class="modal-body" id="comments-modal-body" style="max-height: 70vh; overflow-y: auto;">
        <div class="loading-placeholder">正在加载...</div>
      </div>
    </div>
  `;
  modal.classList.remove('hidden');
  modal.onclick = (e) => {
    if (e.target === modal) modal.classList.add('hidden');
  };
  return document.getElementById('comments-modal-body');
}

window.openGcoresArticleReader = async function(articleId, title) {
  const bodyEl = getOrCreateGcoresModal('机核正文速览', title, '#f87171');
  try {
    const res = await fetch(`/api/gcores/article/${encodeURIComponent(articleId)}`);
    const json = await res.json();
    if (!json.success || !json.data) throw new Error(json.error || '读取正文失败');
    const text = json.data.fullText || json.data.desc || '暂无正文内容';
    bodyEl.innerHTML = `
      <div style="white-space: pre-wrap; font-size: 0.85rem; line-height: 1.65; color: var(--text-primary);">${escapeHtml(text)}</div>
      <div style="margin-top: 14px; text-align: right;">
        <a href="${escapeHtml(json.data.url)}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">前往机核原文 ↗</a>
      </div>
    `;
  } catch (err) {
    bodyEl.innerHTML = `<div style="color: #ef4444; padding: 16px;">读取失败: ${escapeHtml(err.message)}</div>`;
  }
};

window.toggleGcoresTimeline = async function(radioId, mediaId, btn) {
  const drawer = document.getElementById(`gcores-tl-${radioId}`);
  if (!drawer) return;
  if (!drawer.classList.contains('hidden')) {
    drawer.classList.add('hidden');
    if (btn) btn.textContent = '时间轴';
    return;
  }

  drawer.classList.remove('hidden');
  if (gcoresTimelineCache[mediaId]) {
    renderGcoresTimelineDrawer(drawer, gcoresTimelineCache[mediaId]);
    if (btn) btn.textContent = '收起轴';
    return;
  }

  drawer.innerHTML = `<div style="font-size: 0.74rem; color: var(--text-muted);">正在拉取官方时间轴 JSON...</div>`;
  try {
    const res = await fetch(`/api/gcores/radio/${encodeURIComponent(mediaId)}/timelines`);
    const json = await res.json();
    if (!json.success || !json.data) throw new Error(json.error || '拉取失败');
    gcoresTimelineCache[mediaId] = json.data.timelines || [];
    renderGcoresTimelineDrawer(drawer, gcoresTimelineCache[mediaId]);
    if (btn) btn.textContent = '收起轴';
  } catch (err) {
    drawer.innerHTML = `<div style="font-size: 0.74rem; color: #ef4444;">时间轴读取失败: ${escapeHtml(err.message)}</div>`;
  }
};

function renderGcoresTimelineDrawer(drawer, timelines) {
  if (!timelines || timelines.length === 0) {
    drawer.innerHTML = `<div style="font-size: 0.74rem; color: var(--text-muted);">该期节目暂无官方时间轴数据</div>`;
    return;
  }
  drawer.innerHTML = timelines.map(tl => `
    <div class="gcores-tl-row">
      <span class="gcores-tl-at">${escapeHtml(tl.timeLabel)}</span>
      <div>
        <div class="gcores-tl-title">${escapeHtml(tl.title || '章节')}</div>
        ${tl.content ? `<div class="gcores-tl-desc">${escapeHtml(tl.content)}</div>` : ''}
      </div>
    </div>
  `).join('');
}

function renderGcoresTranscriptModalBody(bodyEl, data) {
  const summaryHtml = data.summary
    ? `<div style="margin-bottom: 14px; padding: 12px; background: rgba(56, 189, 248, 0.08); border: 1px solid rgba(56, 189, 248, 0.25); border-radius: 8px; font-size: 0.83rem; line-height: 1.6; white-space: pre-wrap;"><strong>AI 要点提炼</strong>\n\n${escapeHtml(data.summary)}</div>`
    : '';
  bodyEl.innerHTML = `
    ${summaryHtml}
    <div style="font-size: 0.76rem; color: var(--text-muted); margin-bottom: 6px;">完整逐字稿 (${(data.transcript || '').length} 字) · 转录于 ${escapeHtml(formatGcoresTime(data.transcribedAt))}</div>
    <div style="white-space: pre-wrap; font-size: 0.82rem; line-height: 1.65; color: var(--text-primary); background: rgba(0,0,0,0.25); padding: 12px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.06);">${escapeHtml(data.transcript || '无转录文本')}</div>
  `;
}

window.handleGcoresRadioTranscribe = async function(radioId, btn) {
  const radio = [
    ...(cachedGcoresData?.radios || []),
    ...(cachedGcoresData?.weeklyRadios || [])
  ].find(r => r.id === radioId);
  const title = radio?.title || `电台 ${radioId}`;

  try {
    const checkRes = await fetch(`/api/gcores/radio/${encodeURIComponent(radioId)}/transcript`);
    const checkJson = await checkRes.json();
    if (checkJson.status === 'done' && checkJson.data) {
      const bodyEl = getOrCreateGcoresModal('Gadio 电台逐字稿与摘要', title, '#38bdf8');
      renderGcoresTranscriptModalBody(bodyEl, checkJson.data);
      return;
    }

    if (btn) {
      btn.disabled = true;
      btn.textContent = '转录中...';
    }
    const startRes = await fetch(`/api/gcores/radio/${encodeURIComponent(radioId)}/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    const startJson = await startRes.json();
    if (!startJson.success) throw new Error(startJson.error || '启动转录失败');

    const bodyEl = getOrCreateGcoresModal('Gadio 电台离线转录流水线', title, '#38bdf8');
    bodyEl.innerHTML = `<div class="loading-placeholder">${escapeHtml(startJson.stage || '正在下载 MP3 并调用本地 Faster-Whisper 转录，长音频约需 1-3 分钟...')}</div>`;

    const poll = setInterval(async () => {
      try {
        const res = await fetch(`/api/gcores/radio/${encodeURIComponent(radioId)}/transcript`);
        const st = await res.json();
        if (st.status === 'done' && st.data) {
          clearInterval(poll);
          if (btn) {
            btn.disabled = false;
            btn.textContent = '查看转录';
          }
          if (radio) radio.hasTranscript = true;
          renderGcoresTranscriptModalBody(bodyEl, st.data);
        } else if (st.status === 'error') {
          clearInterval(poll);
          if (btn) {
            btn.disabled = false;
            btn.textContent = '下载转录';
          }
          bodyEl.innerHTML = `<div style="color: #ef4444; padding: 16px;">转录失败: ${escapeHtml(st.error || '未知错误')}</div>`;
        } else if (st.stage) {
          bodyEl.innerHTML = `<div class="loading-placeholder">${escapeHtml(st.stage)}</div>`;
        }
      } catch (_) {}
    }, 3000);
  } catch (err) {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '下载转录';
    }
    showError('机核电台转录异常: ' + err.message);
  }
};

// X (Twitter) Module Elements
const twitterBadge = document.getElementById('twitter-badge');
const twitterContent = document.getElementById('twitter-content');
let twitterActiveCategory = 'all';
let cachedTwitterTweets = [];

/**
 * Render X (Twitter) Intel Outpost Card
 */
function renderTwitter(data) {
  if (!twitterContent) return;
  const twitterTitleEl = document.getElementById('twitter-feed-title');
  if (twitterTitleEl && data?.name) {
    twitterTitleEl.textContent = data.name;
  }

  if (!data || data.status === 'error' || data.status === 'session_expired') {
    if (twitterBadge) {
      if (data?.status === 'session_expired') {
        twitterBadge.className = 'badge badge-warning';
        twitterBadge.textContent = '🟡 会话已过期';
      } else {
        twitterBadge.className = 'badge badge-danger';
        twitterBadge.textContent = '未同步';
      }
    }
    const warningMsg = data?.status === 'session_expired' 
      ? `🟡 ${escapeHtml(data?.error || '𝕏 登录态凭证已失效，请更新 sessions.json 中的 auth_token')}`
      : `⚠️ ${escapeHtml(data?.error || '暂未同步 𝕏 个人关注流')}`;
    twitterContent.innerHTML = `<div class="empty-placeholder" style="padding: 24px; text-align: center; color: var(--text-muted); background: rgba(0,0,0,0.2); border-radius: 12px; margin: 10px 0;">${warningMsg}</div>`;
    return;
  }

  if (twitterBadge) {
    twitterBadge.className = 'badge badge-success';
    twitterBadge.textContent = `🟢 ${data.tweets?.length || 0}条动态`;
  }

  cachedTwitterTweets = (data.tweets || []).filter(
    t => (t.content && t.content.trim().length > 0) || (t.images && t.images.length > 0)
  );
  window._currentTwitterTweets = cachedTwitterTweets;
  if (twitterBadge) {
    if (data.status === 'stale') {
      twitterBadge.className = 'badge badge-warning';
      twitterBadge.textContent = `🟡 旧缓存 · ${cachedTwitterTweets.length}条动态`;
    } else {
      twitterBadge.className = 'badge badge-success';
      twitterBadge.textContent = `🟢 ${cachedTwitterTweets.length}条动态`;
    }
  }
  renderFilteredTweets();

  const twBar = document.querySelector('.twitter-category-bar');
  if (twBar) {
    const twTabs = twBar.querySelectorAll('.twitter-tab');
    twTabs.forEach(tab => {
      tab.onclick = () => {
        twTabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        twitterActiveCategory = tab.getAttribute('data-cat') || 'all';
        renderFilteredTweets();
      };
    });
  }
}

function formatCompactNum(num) {
  const n = Number(num) || 0;
  if (n >= 10000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(n);
}

function renderFilteredTweets() {
  if (!twitterContent) return;

  let filtered = cachedTwitterTweets;
  if (twitterActiveCategory === 'game') {
    filtered = cachedTwitterTweets.filter(t => t.category.includes('游戏') || t.category.includes('引擎') || (t.content && /godot|unity|unreal|shader|mesh|vsti|fm音源|game|ゲーム|スプライト/i.test(t.content)));
  } else if (twitterActiveCategory === 'ai') {
    filtered = cachedTwitterTweets.filter(t => t.category.includes('AI') || (t.content && /ai|llm|gpt|claude|deepseek|model|agent|prompt/i.test(t.content)));
  } else if (twitterActiveCategory === 'cg') {
    filtered = cachedTwitterTweets.filter(t => t.category.includes('创意') || t.category.includes('CG') || (t.content && /cg|art|イラスト|猫|3d|vrc|作画|pixelart|metahuman/i.test(t.content)));
  } else if (twitterActiveCategory === 'follow') {
    filtered = cachedTwitterTweets.filter(t => t.category.includes('生活') || t.category.includes('日常') || t.category.includes('关注') || (!t.category.includes('游戏') && !t.category.includes('AI') && !t.category.includes('创意')));
  }

  if (filtered.length === 0) {
    twitterContent.innerHTML = `<div class="empty-placeholder" style="padding: 14px; text-align: center; color: var(--text-muted);">暂无该分类的推文内容</div>`;
    return;
  }

  // Filter out empty mention-only replies and enforce per-author diversity
  const { normal: normalTweetsRaw, noise: noiseTweets } = splitNoiseIntelItems(filtered);
  const diversified = [];
  const authorTotal = new Map();
  const authorReplies = new Map();
  for (const t of normalTweetsRaw) {
    const text = String(t?.content || '').trim();
    const hasImg = (Array.isArray(t?.images) && t.images.length > 0) || Boolean(t?.cover_url);
    const isEmptyMention = !hasImg && text.replace(/(?:回复|Replying\s+to)\s*/gi, '').replace(/@[A-Za-z0-9_.-]+/g, '').trim().length === 0;
    if (isEmptyMention) continue;
    const user = String(t?.username || 'unknown').toLowerCase();
    const isReply = /^(?:回复|Replying\s+to)\s+@/i.test(text);
    const totalCnt = authorTotal.get(user) || 0;
    const replyCnt = authorReplies.get(user) || 0;
    if (totalCnt >= 6 || (isReply && replyCnt >= 2)) continue;
    authorTotal.set(user, totalCnt + 1);
    if (isReply) authorReplies.set(user, replyCnt + 1);
    diversified.push(t);
  }
  const displayTweets = (diversified.length > 0 ? diversified : normalTweetsRaw).slice(0, 40);

  const renderTweetItem = (t) => {
    const origIdx = cachedTwitterTweets.indexOf(t);
    const cleanText = (t.content || '').trim();
    const imgs = (Array.isArray(t.images) && t.images.length > 0) ? t.images : (t.cover_url ? [t.cover_url] : []);
    const bodyHtml = t.ai_title
      ? renderDualModeIntelContent(t, {
          rawTitle: t.title || '',
          rawBody: cleanText,
          linkifyRaw: true
        })
      : (cleanText ? `<div class="tweet-content-text">${linkifyText(cleanText)}</div>` : '');

    return `
        <div class="tweet-item" data-nav-url="${escapeHtml(t.url || ('https://x.com/' + t.username))}">
          <div class="tweet-top-group">
            <div class="tweet-author-row">
              <div class="tweet-author-left">
                <img src="${escapeHtml(t.avatar || 'https://unavatar.io/x/' + t.username)}" alt="${escapeHtml(t.authorName)}" class="tweet-avatar" onerror="this.src='https://abs.twimg.com/sticky/default_profile_images/default_profile_normal.png'" />
                <div class="tweet-author-meta">
                  <a href="${escapeHtml(t.url || ('https://x.com/' + t.username))}" target="_blank" rel="noopener" class="tweet-author-name" title="${escapeHtml(t.authorName)}">${escapeHtml(t.authorName)}</a>
                  <span class="tweet-handle">@${escapeHtml(t.username)}</span>
                </div>
              </div>
              ${t.ai_title ? '' : `<span class="tweet-cat-badge">${escapeHtml(t.category)}</span>`}
            </div>
            ${bodyHtml}
            ${imgs.length > 0 ? `
              <div class="tweet-media-grid">
                ${imgs.slice(0, 2).map(imgUrl => `
                  <a href="${escapeHtml(t.url || ('https://x.com/' + t.username))}" target="_blank" rel="noopener" class="tweet-img-link" data-lightbox-src="${escapeHtml(imgUrl)}" title="点击放大查看图片">
                    <img src="${escapeHtml(imgUrl)}" class="tweet-thumb-img" loading="lazy" alt="推文配图" onerror="this.parentElement.style.display='none'" />
                  </a>
                `).join('')}
              </div>
            ` : ''}
          </div>
          <div class="tweet-bottom-row">
            <div style="display: flex; align-items: center; gap: 8px;">
              <span class="tweet-time">🕒 ${escapeHtml(formatRelativeTime(t.createdAt, t.timeAgo || '最近'))}</span>
              <a href="${escapeHtml(t.url || ('https://x.com/' + t.username))}" target="_blank" rel="noopener" class="telegram-post-link">↗ 查看原帖</a>
            </div>
            <div class="tweet-actions-group">
              <div class="tweet-stats-group">
                ${t.replies ? `<span class="tweet-stat-item" title="回复 ${t.replies.toLocaleString()}">💬 ${formatCompactNum(t.replies)}</span>` : ''}
                ${t.retweets ? `<span class="tweet-stat-item" title="转推 ${t.retweets.toLocaleString()}">🔁 ${formatCompactNum(t.retweets)}</span>` : ''}
                ${t.likes ? `<span class="tweet-stat-item" title="点赞 ${t.likes.toLocaleString()}" style="color: #f43f5e;">❤️ ${formatCompactNum(t.likes)}</span>` : ''}
              </div>
              <button class="btn-discuss-tweet" onclick="openChatWithTweet(${origIdx})" title="针对此条推文开启 AI 研讨">💬 探讨</button>
            </div>
          </div>
        </div>
      `;
  };

  twitterContent.innerHTML = `
    <div class="twitter-tweets-list">
      ${displayTweets.map(renderTweetItem).join('')}
    </div>
    ${renderNoiseCollapse(noiseTweets, 'twitter-tweets-list', renderTweetItem)}
  `;
}

window.openChatWithTweet = function(idx) {
  const tweets = window._currentTwitterTweets || [];
  const tweet = tweets[idx];
  if (!tweet) return;

  activeChatContext = {
    headline: `${tweet.authorName} (@${tweet.username}): ${tweet.content.slice(0, 30)}...`,
    takeaway: tweet.content,
    source: { name: `𝕏 推文 (@${tweet.username})`, url: tweet.url, title: tweet.content },
    fullText: `推文作者: ${tweet.authorName} (@${tweet.username})\n发布时间: ${tweet.timeAgo}\n内容: ${tweet.content}\n链接: ${tweet.url}`
  };

  const drawer = document.getElementById('ai-chat-drawer');
  const contextText = document.getElementById('chat-context-text');
  const contextBar = document.getElementById('chat-context-bar');
  
  if (drawer) drawer.classList.remove('hidden');
  if (contextText) {
    contextText.innerHTML = `聚焦推文: <strong>${escapeHtml(tweet.authorName)}</strong> <span class="context-src-tag">𝕏 @${escapeHtml(tweet.username)}</span>`;
  }
  if (contextBar) contextBar.classList.add('has-context');

  const input = document.getElementById('chat-input-text');
  if (input) {
    input.placeholder = `针对 @${tweet.username} 的推文探讨技术方案或灵感应用...`;
    input.focus();
  }
};

/**
 * Render Telegram Intel Outpost Card
 */
const telegramContent = document.getElementById('telegram-content');
const telegramBadge = document.getElementById('telegram-badge');
let telegramActiveCategory = 'all';
let cachedTelegramMessages = [];

function renderTelegram(data) {
  if (!telegramContent) return;

  if (!data || data.status === 'error') {
    if (telegramBadge) {
      telegramBadge.className = 'badge badge-danger';
      telegramBadge.textContent = '未同步';
    }
    const warningMsg = `⚠️ ${escapeHtml(data?.error || '暂未同步 Telegram 频道消息')}`;
    telegramContent.innerHTML = `<div class="empty-placeholder" style="padding: 24px; text-align: center; color: var(--text-muted); background: rgba(0,0,0,0.2); border-radius: 12px; margin: 10px 0;">${warningMsg}</div>`;
    return;
  }

  cachedTelegramMessages = (data.messages || []).filter(
    m => (m.text && m.text.trim().length > 0) || m.photoUrl
  );
  window._currentTelegramMessages = cachedTelegramMessages;
  if (telegramBadge) {
    telegramBadge.className = 'badge badge-success';
    telegramBadge.textContent = `🟢 ${cachedTelegramMessages.length}条前沿消息`;
  }
  renderFilteredTelegramMessages();

  const tgTabs = document.querySelectorAll('.telegram-card .telegram-tab');
  tgTabs.forEach(tab => {
    tab.onclick = () => {
      tgTabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      telegramActiveCategory = tab.getAttribute('data-cat') || 'all';
      renderFilteredTelegramMessages();
    };
  });
}

function renderFilteredTelegramMessages() {
  if (!telegramContent) return;

  let filtered = cachedTelegramMessages;
  if (telegramActiveCategory !== 'all') {
    filtered = cachedTelegramMessages.filter(m => m.channelUsername === telegramActiveCategory);
  }

  if (filtered.length === 0) {
    telegramContent.innerHTML = `
      <div class="empty-placeholder" style="padding: 14px; text-align: center; color: var(--text-muted);">暂无该频道的广播消息</div>
    `;
    return;
  }

  const { normal: normalMessages, noise: noiseMessages } = splitNoiseIntelItems(filtered);
  const renderTelegramItem = (m) => {
    const origIdx = cachedTelegramMessages.indexOf(m);
    const cleanText = (m.text || m.content || '').trim();
    const bodyHtml = m.ai_title
      ? renderDualModeIntelContent(m, {
          rawTitle: m.title || '',
          rawBody: cleanText,
          linkifyRaw: true
        })
      : (cleanText ? `<div class="telegram-text-content">${linkifyText(cleanText)}</div>` : '');

    const extraImages = (!m.photoUrl && Array.isArray(m.images) && m.images.length > 0) ? m.images : (!m.photoUrl && m.cover_url ? [m.cover_url] : []);

    return `
        <div class="telegram-item" data-nav-url="${escapeHtml(m.url || 'https://t.me/s/' + m.channelUsername)}">
          <div class="telegram-top-group">
            <div class="telegram-header-row">
              <span class="telegram-channel-badge">${escapeHtml(m.channelTitle || m.channelUsername)}</span>
              <div class="telegram-meta-right">
                ${m.views ? `<span class="telegram-views">👁️ ${escapeHtml(m.views)}</span>` : ''}
                <span>${m.datetime ? new Date(m.datetime).toLocaleDateString() + ' ' + new Date(m.datetime).toLocaleTimeString().slice(0, 5) : ''}</span>
              </div>
            </div>
            ${bodyHtml}
            ${m.photoUrl ? `
              <div class="telegram-media-box">
                <a href="${escapeHtml(m.url || '#')}" target="_blank" rel="noopener" class="telegram-img-link" data-lightbox-src="/api/image-proxy?url=${encodeURIComponent(m.photoUrl)}" title="点击放大查看图片">
                  <img src="/api/image-proxy?url=${encodeURIComponent(m.photoUrl)}" loading="lazy" class="telegram-thumb-img" alt="频道配图" onerror="this.parentElement.parentElement.style.display='none'" />
                </a>
              </div>
            ` : (extraImages.length > 0 ? `
              <div class="telegram-media-box">
                ${extraImages.slice(0, 2).map(imgUrl => `
                  <a href="${escapeHtml(m.url || '#')}" target="_blank" rel="noopener" class="telegram-img-link" data-lightbox-src="${escapeHtml(imgUrl)}" title="点击放大查看图片">
                    <img src="${escapeHtml(imgUrl)}" loading="lazy" class="telegram-thumb-img" alt="频道配图" onerror="this.parentElement.style.display='none'" />
                  </a>
                `).join('')}
              </div>
            ` : '')}
          </div>
          <div class="telegram-footer-row">
            <a href="${escapeHtml(m.url || 'https://t.me/s/' + m.channelUsername)}" target="_blank" rel="noopener" class="telegram-post-link">↗ 查看原帖</a>
            <button class="telegram-discuss-btn" onclick="window.openChatWithTelegram(${origIdx})">💬 探讨</button>
          </div>
        </div>
      `;
  };

  telegramContent.innerHTML = `
    <div class="telegram-messages-list">
      ${normalMessages.map(renderTelegramItem).join('')}
    </div>
    ${renderNoiseCollapse(noiseMessages, 'telegram-messages-list', renderTelegramItem)}
  `;
}

window.openChatWithTelegram = function(idx) {
  const msgs = window._currentTelegramMessages || [];
  const msg = msgs[idx];
  if (!msg) return;

  activeChatContext = {
    headline: `[${msg.channelTitle}] ${msg.text.slice(0, 30)}...`,
    takeaway: msg.text,
    source: { name: `Telegram (${msg.channelTitle})`, url: msg.url, title: msg.text.slice(0, 50) },
    fullText: `频道: ${msg.channelTitle} (@${msg.channelUsername})\n发布时间: ${msg.datetime}\n阅读量: ${msg.views || '未知'}\n正文: ${msg.text}\n链接: ${msg.url}`
  };

  const drawer = document.getElementById('ai-chat-drawer');
  const contextText = document.getElementById('chat-context-text');
  const contextBar = document.getElementById('chat-context-bar');

  if (drawer) drawer.classList.remove('hidden');
  if (contextText) {
    contextText.innerHTML = `聚焦频道: <strong>${escapeHtml(msg.channelTitle)}</strong> <span class="context-src-tag">Telegram</span>`;
  }
  if (contextBar) contextBar.classList.add('has-context');

  const input = document.getElementById('chat-input-text');
  if (input) {
    input.placeholder = `针对 ${msg.channelTitle} 的资讯探讨技术方案或前沿关联...`;
    input.focus();
  }
};

/**
 * Render Steam Workshop cards
 */
function renderSteam(items) {
  if (!items || items.length === 0) {
    steamCardsContainer.innerHTML = '<div class="loading-placeholder">暂无监控的创意工坊物品</div>';
    return;
  }

  steamCardsContainer.innerHTML = items.map(item => {
    const deltaSubs = item.deltaToday?.subscriptions || 0;
    let deltaPill = '<span class="delta-tag neutral">今日持平</span>';
    if (deltaSubs > 0) {
      deltaPill = `<span class="delta-tag positive">+${deltaSubs} 今日</span>`;
    } else if (deltaSubs < 0) {
      deltaPill = `<span class="delta-tag negative">${deltaSubs} 今日</span>`;
    }

    const preview = item.previewUrl || 'https://via.placeholder.com/400x200?text=Steam+Workshop';

    return `
      <div class="steam-card" data-nav-url="${escapeHtml(item.workshopUrl)}">
        <div class="steam-card-hero">
          <img src="${preview}" alt="${item.title}" class="steam-card-img" onerror="this.src='https://via.placeholder.com/400x200?text=No+Preview'" />
          <div class="steam-card-overlay"></div>
          <div class="steam-card-badges">
            <span class="steam-game-badge">${item.game}</span>
          </div>
        </div>

        <div class="steam-card-content">
          <div class="steam-title-row">
            <h3>${item.alias || item.title}</h3>
            <a href="${item.workshopUrl}" target="_blank" rel="noopener" class="btn-steam-link" title="在Steam社区中打开">
              工坊链接 ↗
            </a>
          </div>

          <div class="steam-metrics-grid">
            <div class="metric-cell highlight">
              <div class="cell-title">
                <span>当前有效订阅</span>
                ${deltaPill}
              </div>
              <div class="cell-value">${item.subscriptions.toLocaleString()}</div>
            </div>

            <div class="metric-cell">
              <div class="cell-title">累计历史总订阅</div>
              <div class="cell-value">${item.lifetimeSubscriptions.toLocaleString()}</div>
            </div>

            <div class="metric-cell">
              <div class="cell-title">访客 / 页面浏览</div>
              <div class="cell-value">${item.views.toLocaleString()}</div>
            </div>

            <div class="metric-cell">
              <div class="cell-title">当前收藏数</div>
              <div class="cell-value">${item.favorited.toLocaleString()}</div>
            </div>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

/**
 * Render activity logs
 */
function renderLogs(logs) {
  if (!logs || logs.length === 0) return;
  activityLogStream.innerHTML = logs.map(l => `
    <div class="log-item">
      <span class="log-time">[${l.time}]</span>
      <span class="log-msg">${l.message}</span>
    </div>
  `).join('');
}

function showError(msg) {
  errorBanner.textContent = msg;
  errorBanner.classList.remove('hidden');
}

function hideError() {
  errorBanner.classList.add('hidden');
}

// Event Listeners
refreshBtn.addEventListener('click', triggerRefresh);

// Modal handling
addItemModalBtn.addEventListener('click', () => {
  addModal.classList.remove('hidden');
  newItemId.focus();
});

function closeModal() {
  addModal.classList.add('hidden');
  newItemId.value = '';
  newItemAlias.value = '';
  newItemGame.value = '';
}

modalCloseBtn.addEventListener('click', closeModal);
modalCancelBtn.addEventListener('click', closeModal);

modalSubmitBtn.addEventListener('click', async () => {
  const id = newItemId.value.trim();
  const alias = newItemAlias.value.trim();
  const game = newItemGame.value.trim();

  if (!id) {
    alert('请输入 PublishedFileID');
    return;
  }

  try {
    const res = await fetch('/api/config/add-item', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, alias, game })
    });
    const resData = await res.json();
    if (!res.ok) throw new Error(resData.error || '添加失败');
    closeModal();
    fetchStatus();
  } catch (err) {
    alert('添加失败: ' + err.message);
  }
});

// ================= Orders Hall Logic =================
const ordersContainer = document.getElementById('orders-cards-container');
const ordersCountBadge = document.getElementById('orders-count-badge');
const ordersHeartbeat = document.getElementById('orders-heartbeat');
const filterTabs = document.querySelectorAll('.filter-tab');

let currentFilterDays = 1;

filterTabs.forEach(tab => {
  tab.addEventListener('click', () => {
    filterTabs.forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    currentFilterDays = parseInt(tab.getAttribute('data-days')) || 1;
    fetchOrders();
  });
});

// View Mode Switching (个人主页 vs 前沿视野 vs 派单大厅 vs 资产与运维 vs 闪念微记 vs 深度长文 vs 行动待办 vs 战略方向)
const viewTabHome = document.getElementById('view-tab-home');
const viewTabOrders = document.getElementById('view-tab-orders');
const viewTabMonitor = document.getElementById('view-tab-monitor');
const viewTabSystem = document.getElementById('view-tab-system');
const viewTabChat = document.getElementById('view-tab-chat');
const viewTabMemos = document.getElementById('view-tab-memos');
const viewTabTodos = document.getElementById('view-tab-todos');
const viewTabDirections = document.getElementById('view-tab-directions');
const viewTabLife = document.getElementById('view-tab-life');
const viewHomeContainer = document.getElementById('view-home-container');
const viewOrdersContainer = document.getElementById('view-orders-container');
const viewMonitorContainer = document.getElementById('view-monitor-container');
const viewSystemContainer = document.getElementById('view-system-container');
const viewChatContainer = document.getElementById('view-chat-container');
const viewMemosContainer = document.getElementById('view-memos-container');
const viewTodosContainer = document.getElementById('view-todos-container');
const viewDirectionsContainer = document.getElementById('view-directions-container');
const viewLifeContainer = document.getElementById('view-life-container');
const navOrdersCountDot = document.getElementById('nav-orders-count-dot');
const navTodosCountDot = document.getElementById('nav-todos-count-dot');
const navDirectionsCountDot = document.getElementById('nav-directions-count-dot');
const navLifeCountDot = document.getElementById('nav-life-count-dot');

async function updateNavTodoBadges() {
  try {
    const res = await fetch('/api/todos/stats/all-domains');
    if (!res.ok) return;
    const data = await res.json();
    if (data.success && data.stats) {
      const workActive = data.stats.work?.active || 0;
      const lifeActive = data.stats.life?.active || 0;
      const totalActive = workActive + lifeActive;
      const dotTodos = document.getElementById('nav-todos-count-dot');
      if (dotTodos) {
        dotTodos.textContent = String(totalActive);
        if (totalActive > 0) {
          dotTodos.classList.remove('hidden');
        } else {
          dotTodos.classList.add('hidden');
        }
      }

      // Sync internal workspace domain badges if present in DOM
      const badgeWork = document.getElementById('todos-domain-badge-work');
      const badgeLife = document.getElementById('todos-domain-badge-life');
      if (badgeWork) {
        badgeWork.textContent = String(workActive);
        badgeWork.classList.toggle('has-count', workActive > 0);
      }
      if (badgeLife) {
        badgeLife.textContent = String(lifeActive);
        badgeLife.classList.toggle('has-count', lifeActive > 0);
      }
    }
  } catch (e) {
    // Silent on network error
  }

  // Update Curated Inbox Badge
  try {
    const dotInbox = document.getElementById('nav-inbox-count-dot');
    if (dotInbox) {
      const inboxRes = await fetch('/api/curated-inbox/stats');
      if (inboxRes.ok) {
        const inboxData = await inboxRes.json();
        if (inboxData.success && typeof inboxData.stats?.unread === 'number') {
          const unreadCount = inboxData.stats.unread;
          dotInbox.textContent = String(unreadCount);
          if (unreadCount > 0) {
            dotInbox.classList.remove('hidden');
          } else {
            dotInbox.classList.add('hidden');
          }
        }
      }
    }
  } catch (e) {
    // Silent on network error
  }

  // Update Directions Badge
  try {
    const dotDirections = document.getElementById('nav-directions-count-dot');
    if (dotDirections) {
      const dirRes = await fetch('/api/directions');
      if (dirRes.ok) {
        const dirData = await dirRes.json();
        if (dirData.success && typeof dirData.count === 'number') {
          dotDirections.textContent = String(dirData.count);
          if (dirData.count > 0) {
            dotDirections.classList.remove('hidden');
          } else {
            dotDirections.classList.add('hidden');
          }
        }
      }
    }
  } catch (e) {
    // Silent on network error
  }

  // Update Domain Hub badge
  try {
    const hubBadge = document.getElementById('nav-hub-badge');
    if (hubBadge) {
      const dotInbox = document.getElementById('nav-inbox-count-dot');
      const dotOrders = document.getElementById('nav-orders-count-dot');
      const hasInbox = dotInbox && !dotInbox.classList.contains('hidden') && parseInt(dotInbox.textContent, 10) > 0;
      const hasOrders = dotOrders && !dotOrders.classList.contains('hidden') && parseInt(dotOrders.textContent, 10) > 0;
      hubBadge.classList.toggle('hidden', !(hasInbox || hasOrders));
    }
  } catch (e) {}
}
window.updateNavTodoBadges = updateNavTodoBadges;

function switchView(viewName) {
  // Normalize redirects early
  if (viewName === 'chat' || viewName === 'inbox') {
    switchView('monitor');
    return;
  }
  if (viewName === 'todos' || viewName === 'life') {
    switchView('directions');
    return;
  }

  // Clear all actives
  if (viewTabHome) viewTabHome.classList.remove('active');
  if (viewTabOrders) viewTabOrders.classList.remove('active');
  if (viewTabMonitor) viewTabMonitor.classList.remove('active');
  if (viewTabChat) viewTabChat.classList.remove('active');
  if (viewTabSystem) viewTabSystem.classList.remove('active');
  if (viewTabMemos) viewTabMemos.classList.remove('active');
  if (viewTabTodos) viewTabTodos.classList.remove('active');
  if (viewTabDirections) viewTabDirections.classList.remove('active');
  if (viewTabLife) viewTabLife.classList.remove('active');

  if (viewHomeContainer) viewHomeContainer.classList.add('hidden');
  if (viewOrdersContainer) viewOrdersContainer.classList.add('hidden');
  if (viewMonitorContainer) viewMonitorContainer.classList.add('hidden');
  if (viewChatContainer) viewChatContainer.classList.add('hidden');
  if (viewSystemContainer) viewSystemContainer.classList.add('hidden');
  if (viewMemosContainer) viewMemosContainer.classList.add('hidden');
  if (viewTodosContainer) viewTodosContainer.classList.add('hidden');
  if (viewDirectionsContainer) viewDirectionsContainer.classList.add('hidden');
  if (viewLifeContainer) viewLifeContainer.classList.add('hidden');

  currentActiveView = viewName;
  window.currentActiveView = viewName;

  if (viewName === 'home') {
    if (viewTabHome) viewTabHome.classList.add('active');
    if (viewHomeContainer) viewHomeContainer.classList.remove('hidden');
    if (window.HomeHub?.refresh) {
      window.HomeHub.refresh();
    }
  } else if (viewName === 'orders') {
    if (viewTabOrders) viewTabOrders.classList.add('active');
    if (viewOrdersContainer) viewOrdersContainer.classList.remove('hidden');
    if (cachedOrders && cachedOrders.length > 0) {
      renderOrderCards(cachedOrders);
    } else {
      fetchOrders();
    }
  } else if (viewName === 'system') {
    if (viewTabSystem) viewTabSystem.classList.add('active');
    if (viewSystemContainer) viewSystemContainer.classList.remove('hidden');
    if (monitorData) renderDashboard(monitorData);
    updateBackupStatus();
    updateChatMeshGatewayStatus();
    updateDisplayProbe();
    loadYouTubeOfflineData();
  } else if (viewName === 'memos') {
    if (viewTabMemos) viewTabMemos.classList.add('active');
    if (viewMemosContainer) viewMemosContainer.classList.remove('hidden');
    if (window.MemosHub?.refresh) window.MemosHub.refresh();
  } else if (viewName === 'directions') {
    if (viewTabDirections) viewTabDirections.classList.add('active');
    if (viewDirectionsContainer) viewDirectionsContainer.classList.remove('hidden');
    if (window.DirectionsHub?.refresh) {
      window.DirectionsHub.refresh();
    }
  } else {
    viewName = 'monitor';
    currentActiveView = 'monitor';
    window.currentActiveView = 'monitor';
    if (viewTabMonitor) viewTabMonitor.classList.add('active');
    if (viewMonitorContainer) viewMonitorContainer.classList.remove('hidden');
    if (monitorData) renderDashboard(monitorData);
    if (window.CuratedInboxHub?.refresh) {
      window.CuratedInboxHub.refresh();
    }
  }

  try {
    localStorage.setItem('pulse_active_view', viewName);
  } catch (e) {}

  // Toggle active class on Secondary Domain Hub trigger
  const navDomainHub = document.getElementById('nav-domain-hub');
  if (navDomainHub) {
    const isHubChildActive = ['monitor', 'orders', 'system'].includes(viewName);
    navDomainHub.classList.toggle('has-active', isHubChildActive);
  }

  updateNavTodoBadges();
}

window.switchView = switchView;

if (viewTabHome) {
  viewTabHome.addEventListener('click', () => switchView('home'));
}
if (viewTabOrders) {
  viewTabOrders.addEventListener('click', () => switchView('orders'));
}
if (viewTabMonitor) {
  viewTabMonitor.addEventListener('click', () => switchView('monitor'));
}
if (viewTabSystem) {
  viewTabSystem.addEventListener('click', () => switchView('system'));
}
if (viewTabMemos) {
  viewTabMemos.addEventListener('click', () => switchView('memos'));
}
if (viewTabTodos) {
  viewTabTodos.addEventListener('click', () => switchView('todos'));
}
if (viewTabDirections) {
  viewTabDirections.addEventListener('click', () => switchView('directions'));
}
if (viewTabLife) {
  viewTabLife.addEventListener('click', () => switchView('directions'));
}

// Secondary Domain Hub Dropdown Menu Toggle
const navDomainHub = document.getElementById('nav-domain-hub');
const navHubTrigger = document.getElementById('nav-hub-trigger');
const navHubDropdown = document.getElementById('nav-hub-dropdown');

if (navHubTrigger && navHubDropdown) {
  navHubTrigger.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = navHubDropdown.classList.contains('hidden');
    if (isHidden) {
      navHubDropdown.classList.remove('hidden');
      navDomainHub?.classList.add('is-open');
    } else {
      navHubDropdown.classList.add('hidden');
      navDomainHub?.classList.remove('is-open');
    }
  });

  document.addEventListener('click', (e) => {
    if (navDomainHub && !navDomainHub.contains(e.target)) {
      navHubDropdown.classList.add('hidden');
      navDomainHub.classList.remove('is-open');
    }
  });

  navHubDropdown.addEventListener('click', (e) => {
    if (e.target.closest('.hub-menu-item')) {
      navHubDropdown.classList.add('hidden');
      navDomainHub?.classList.remove('is-open');
    }
  });
}

// Restore saved view on initial load if present
try {
  let savedView = localStorage.getItem('pulse_active_view');
  if (savedView === 'life' || savedView === 'inbox') savedView = 'monitor';
  if (savedView && ['home', 'monitor', 'orders', 'system', 'memos', 'todos', 'directions'].includes(savedView)) {
    switchView(savedView);
  }
} catch (e) {}
updateNavTodoBadges();

async function fetchOrders() {
  if (document.visibilityState === 'hidden') return;
  if (!ordersContainer) return;
  try {
    const res = await fetch(`/api/orders?days=${currentFilterDays}&limit=50`);
    const data = await res.json();
    if (data.success) {
      cachedOrders = data.orders || [];
      if (ordersCountBadge && data.stats) {
        ordersCountBadge.textContent = `今日: ${data.stats.todayCount} 单 | 近7天: ${data.stats.weekCount} 单`;
      }
      if (navOrdersCountDot && data.stats) {
        navOrdersCountDot.textContent = String(data.stats.todayCount || data.stats.weekCount || cachedOrders.length);
      }
      if (currentActiveView === 'orders') {
        renderOrderCards(cachedOrders);
      }
    }
  } catch (err) {
    console.error('获取派单数据失败:', err);
  }
}


window.handleCardNavigation = function(event, directUrl) {
  const targetCard = event.target ? event.target.closest('[data-nav-url]') : null;
  const card = targetCard || (event.currentTarget instanceof Element ? event.currentTarget : null);
  const url = directUrl || (card && typeof card.getAttribute === 'function' ? card.getAttribute('data-nav-url') : null);
  if (!url || url === '#' || url.startsWith('javascript:')) return;

  // 1. Text selection check (don't navigate if user is highlighting text to copy)
  try {
    const sel = window.getSelection ? window.getSelection().toString() : '';
    if (sel && sel.trim().length > 0) return;
  } catch (e) {}

  // 2. Interactive child element check (don't navigate if clicked on button, link, input, popover, lightbox media, or raw text box)
  if (event.target && event.target.closest('button, a, input, textarea, select, summary, .intel-raw-toggle, .intel-raw-box, .intel-noise-collapse, [data-lightbox-src], .todo-md-img-card, .cite-pill-actions-popover, .ai-discuss-btn, .btn-discuss-tweet, .telegram-discuss-btn, .btn-gamedev-comments, .btn-steam-link, .weekly-issue-btn, .ai-entity-link-chip, .sop-box, .btn-secondary, .btn-primary')) {
    return;
  }

  // 3. Open in new tab cleanly
  window.open(url, '_blank', 'noopener,noreferrer');
};

// Global delegation listener for any element with data-nav-url
document.addEventListener('click', (event) => {
  const card = event.target ? event.target.closest('[data-nav-url]') : null;
  if (card) {
    window.handleCardNavigation(event);
  }
});

// Also support middle-click (mouse wheel click) on cards
document.addEventListener('auxclick', (event) => {
  if (event.button === 1) {
    const card = event.target ? event.target.closest('[data-nav-url]') : null;
    if (card) {
      window.handleCardNavigation(event);
    }
  }
});


function renderOrderCards(orders) {
  if (!ordersContainer) return;
  if (!orders || orders.length === 0) {
    ordersContainer.innerHTML = `
      <div class="empty-state" style="padding: 24px; text-align: center; color: var(--text-muted); font-size: 0.85rem;">
        暂无该时间段的派单记录 (派单群静默监听中...)
      </div>
    `;
    return;
  }

  ordersContainer.innerHTML = orders.map(order => {
    const a = order.analysis || {};
    const title = a.title || order.title || '派单需求';
    const taskType = a.task_type || '通用项目';
    const techStack = a.tech_stack || '未指定';
    const difficulty = a.difficulty || '中等';
    const price = a.suggested_price || '待评估';
    const timeEst = a.estimated_time || '1~2天';
    const valueTag = a.value_tag || '';
    const verdict = a.brief_verdict || '';
    const reqs = Array.isArray(a.key_requirements) ? a.key_requirements : [];
    const pitfalls = Array.isArray(a.risk_and_pitfalls) ? a.risk_and_pitfalls : [];
    const images = Array.isArray(order.image_files) ? order.image_files : [];
    const docs = Array.isArray(order.doc_files) ? order.doc_files : [];
    const isPending = order.status === 'pending';

    let diffBadgeClass = 'badge-info';
    if (difficulty.includes('困难') || difficulty.includes('极难')) diffBadgeClass = 'badge-danger';
    else if (difficulty.includes('简单')) diffBadgeClass = 'badge-success';
    else if (difficulty.includes('中等')) diffBadgeClass = 'badge-warning';

    return `
      <div class="order-bento-card ${isPending ? 'order-card-pending' : ''}">
        <div class="order-card-header">
          <div class="order-main-title">
            ${order.order_seq ? `<span class="badge" style="background: linear-gradient(135deg, rgba(245,158,11,0.25), rgba(239,68,68,0.2)); color: #f59e0b; border: 1px solid rgba(245,158,11,0.4); font-weight: 800; font-size: 0.8rem; letter-spacing: 0.5px;">🏷️ ${escapeHtml(order.order_seq)}</span>` : ''}
            <span class="badge ${diffBadgeClass}">${escapeHtml(difficulty)}</span>
            ${valueTag ? `<span class="badge" style="background: rgba(245,158,11,0.2); color: #fbbf24; border: 1px solid rgba(245,158,11,0.3); font-size: 0.75rem;">${escapeHtml(valueTag)}</span>` : ''}
            <h4>${escapeHtml(title)}</h4>
            <span class="badge" style="background: rgba(255,255,255,0.06); font-size: 0.7rem;">🏷️ ${escapeHtml(taskType)}</span>
            ${isPending ? `<span class="badge badge-warning">⏳ 待补算</span>` : ''}
          </div>
          <div class="order-meta-row">
            <span>🕒 ${order.created_at || '刚刚'}</span>
            <span>👥 ${escapeHtml(order.group_name || '派单群')}</span>
            <span>👤 客户: ${escapeHtml(order.sender_name || '未知')}</span>
          </div>
        </div>

        <div class="order-pricing-row">
          <div class="pricing-pill">
            <span>💰 AI预估报价:</span>
            <span>${escapeHtml(price)}</span>
          </div>
          <div class="pricing-time">
            <span>⏱️ 预计周期: ${escapeHtml(timeEst)}</span>
          </div>
          <div class="pricing-time" style="color: var(--accent-cyan);">
            <span>🛠️ 技术栈: ${escapeHtml(techStack)}</span>
          </div>
        </div>

        ${verdict ? `<div style="font-size: 0.8rem; color: #cbd5e1; background: rgba(99,102,241,0.08); padding: 8px 12px; border-radius: 6px; border-left: 3px solid var(--accent-indigo);"><strong>🎯 核心研判结论:</strong> ${escapeHtml(verdict)}</div>` : ''}

        <div class="order-content-grid">
          <div class="content-block">
            <h5>📋 核心需求要点</h5>
            <ul>
              ${reqs.length > 0 ? reqs.map(r => `<li>${escapeHtml(r)}</li>`).join('') : '<li>文档及对话提取完毕，暂无细分要点</li>'}
            </ul>
          </div>
          <div class="content-block warning-block">
            <h5>⚠️ 难点与避坑提示</h5>
            <ul>
              ${pitfalls.length > 0 ? pitfalls.map(p => `<li>${escapeHtml(p)}</li>`).join('') : '<li>暂未发现高风险障碍</li>'}
            </ul>
          </div>
        </div>

        ${(docs.length > 0 || images.length > 0) ? `
          <div class="order-media-strip">
            <span style="font-size: 0.75rem; color: var(--text-muted);">提取附件:</span>
            ${docs.map(d => {
              const dName = typeof d === 'object' ? (d.name || '文档.docx') : String(d);
              const dUrl = typeof d === 'object' ? (d.url || '') : '';
              if (dUrl) {
                return `<a href="${escapeHtml(dUrl)}" download="${escapeHtml(dName)}" class="order-doc-badge" title="点击直接下载该文档">📄 ${escapeHtml(dName)} <span style="font-size: 0.65rem; opacity: 0.8;">📥下载</span></a>`;
              }
              return `<span class="order-doc-badge" title="文档已提取正文">📄 ${escapeHtml(dName)}</span>`;
            }).join('')}
            ${order.word_text ? `
              <button class="order-doc-btn" onclick="openDocModal(${order.id})" title="展开查看从 Word 解密提取的完整文字内容">
                📖 查看 Word 提取原文
              </button>
            ` : ''}
            ${images.map(img => `<a href="${escapeHtml(img)}" target="_blank" rel="noopener" data-lightbox-src="${escapeHtml(img)}"><img src="${escapeHtml(img)}" class="order-img-thumb" loading="lazy" title="点击放大查看高清大图" /></a>`).join('')}
          </div>
        ` : ''}

        ${order.summary_text ? `
          <details class="dialogue-accordion">
            <summary>💬 展开查看客户与群聊原始对话 (${order.summary_text.split('\n').length} 条记录)</summary>
            <div class="dialogue-body">${escapeHtml(order.summary_text)}</div>
          </details>
        ` : ''}
      </div>
    `;
  }).join('');
}

// Global cache for modal lookups
let cachedOrders = [];

// Hook into fetchOrders to keep cached orders
const originalFetchOrders = fetchOrders;

// Document Modal Controls
const docModal = document.getElementById('doc-modal');
const docModalTitle = document.getElementById('doc-modal-title');
const docModalText = document.getElementById('doc-modal-text');
const docModalCloseBtn = document.getElementById('doc-modal-close-btn');
const docModalDoneBtn = document.getElementById('doc-modal-done-btn');
const docModalCopyBtn = document.getElementById('doc-modal-copy-btn');
const docModalDownloadBtn = document.getElementById('doc-modal-download-btn');

window.openDocModal = function(orderId) {
  const order = cachedOrders.find(o => o.id === orderId);
  if (!order) return;
  const docs = Array.isArray(order.doc_files) ? order.doc_files : [];
  const firstDoc = docs.find(d => typeof d === 'object' && d.url);
  
  if (docModalTitle) {
    const docNames = docs.map(d => typeof d === 'object' ? d.name : d).join(', ');
    docModalTitle.textContent = `📄 ${docNames || order.title || 'Word 文档正文'}`;
  }
  if (docModalText) {
    docModalText.value = order.word_text || '暂无文档提取正文';
  }
  if (docModalDownloadBtn) {
    if (firstDoc && firstDoc.url) {
      docModalDownloadBtn.href = firstDoc.url;
      docModalDownloadBtn.download = firstDoc.name;
      docModalDownloadBtn.classList.remove('hidden');
    } else {
      docModalDownloadBtn.classList.add('hidden');
    }
  }
  if (docModal) docModal.classList.remove('hidden');
};

function closeDocModal() {
  if (docModal) docModal.classList.add('hidden');
}

if (docModalCloseBtn) docModalCloseBtn.addEventListener('click', closeDocModal);
if (docModalDoneBtn) docModalDoneBtn.addEventListener('click', closeDocModal);
if (docModal) {
  docModal.addEventListener('click', (e) => {
    if (e.target === docModal) closeDocModal();
  });
}

if (docModalCopyBtn) {
  docModalCopyBtn.addEventListener('click', async () => {
    if (!docModalText) return;
    try {
      await navigator.clipboard.writeText(docModalText.value);
      const oldText = docModalCopyBtn.textContent;
      docModalCopyBtn.textContent = '✅ 已复制到剪贴板';
      setTimeout(() => { docModalCopyBtn.textContent = oldText; }, 2000);
    } catch (e) {
      alert('复制失败，请手动全选复制');
    }
  });
}

// Auto refresh UI (Metrics every 30s, Orders stream every 15s)
setInterval(() => {
  if (document.visibilityState === 'hidden') return;
  fetchOrders();
}, 15000);

setInterval(() => {
  if (document.visibilityState === 'hidden') return;
  fetchStatus();
}, 30000);

// Auto-detect computer wake-up and tab activation
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    fetchStatus(true);
    if (currentActiveView === 'orders') {
      fetchOrders();
    }
    if (typeof updateBackupStatus === 'function') updateBackupStatus();
    if (currentActiveView === 'system') {
      if (typeof updateChatMeshGatewayStatus === 'function') updateChatMeshGatewayStatus();
      if (typeof updateDisplayProbe === 'function') updateDisplayProbe();
      if (typeof loadYouTubeOfflineData === 'function') loadYouTubeOfflineData();
    }
  }
});

window.addEventListener('focus', () => {
  fetchStatus();
  fetchOrders();
});

// ==================== Interactive AI Chat Module ====================
let activeChatContext = null;
const chatHistory = [];
let isChatSubmitting = false;

function formatChatMarkdown(text = '') {
  if (window.PulseUtils && typeof window.PulseUtils.renderMarkdown === 'function') {
    return window.PulseUtils.renderMarkdown(text, { chatMode: true });
  }
  let html = escapeHtml(text.trim());
  // Code blocks: ```lang ... ```
  html = html.replace(/```(?:[a-zA-Z0-9_\-]+)?\s*([\s\S]*?)```/g, '<pre class="chat-code-block"><code>$1</code></pre>');
  // Inline code: `code`
  html = html.replace(/`([^`]+)`/g, '<code class="chat-inline-code">$1</code>');
  // Bold: **text**
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Headers: ### Title
  html = html.replace(/(?:^|\n)\s*####\s+([^\n]+)/g, '<h4 class="chat-h4">$1</h4>');
  html = html.replace(/(?:^|\n)\s*###\s+([^\n]+)/g, '<h4 class="chat-h4">$1</h4>');
  html = html.replace(/(?:^|\n)\s*##\s+([^\n]+)/g, '<h3 class="chat-h3">$1</h3>');
  // Numbered list items (use div.chat-oli to prevent <ol> auto-numbering collision like "1. 3.")
  html = html.replace(/(?:^|\n)\s*(\d+)\.\s+([^\n]+)/g, '<div class="chat-oli"><span class="chat-ol-num">$1.</span> $2</div>');
  // List items: - text or * text (including indented sub-bullets)
  html = html.replace(/(?:^|\n)\s*[-•*]\s+([^\n]+)/g, '<li class="chat-li">$1</li>');
  html = html.replace(/(<li class="chat-li">[\s\S]*?<\/li>)+/g, '<ul class="chat-ul">$&</ul>');
  // Strip newlines immediately before/after block elements so they don't turn into extra <br> gaps
  html = html.replace(/\n+(?=<(?:h3|h4|ul|li|div|pre))/g, '');
  html = html.replace(/(<\/(?:h3|h4|ul|li|div|pre)>)\n+/g, '$1');
  html = html.replace(/\n{2,}/g, '<br>').replace(/\n/g, '<br>');
  return html;
}

window.openChatWithInsight = function(secIdx, insIdx) {
  const sections = window._currentDigestSections || [];
  const sec = sections[secIdx];
  if (!sec) return;
  const ins = sec.insights?.[insIdx];
  if (!ins) return;

  activeChatContext = {
    headline: ins.headline,
    takeaway: ins.takeaway,
    source: ins.source,
    fullText: ins.source?.fullText || ins.takeaway
  };

  const drawer = document.getElementById('ai-chat-drawer');
  const contextText = document.getElementById('chat-context-text');
  const contextBar = document.getElementById('chat-context-bar');
  
  if (drawer) drawer.classList.remove('hidden');
  if (contextText) {
    contextText.innerHTML = `聚焦研讨: <strong>${escapeHtml(ins.headline)}</strong> <span class="context-src-tag">${escapeHtml(ins.source?.name || '')}</span>`;
  }
  if (contextBar) contextBar.classList.add('has-context');

  const input = document.getElementById('chat-input-text');
  if (input) {
    input.placeholder = `针对《${ins.headline}》探讨底层实现、机制设计或避坑经验...`;
    input.focus();
  }
};

window.openChatWithRecRead = function(rIdx) {
  const recReads = window._currentRecReads || [];
  const rec = recReads[rIdx];
  if (!rec) return;

  const matchedEv = (window._currentEvidenceList || []).find(
    e => (rec.url && e.url === rec.url) || (rec.title && (e.title === rec.title || e.headline === rec.title))
  );

  activeChatContext = {
    headline: rec.title,
    takeaway: rec.reason,
    source: {
      name: rec.source || matchedEv?.sourceName || '精选必读',
      type: matchedEv?.sourceType || 'community',
      url: rec.url,
      title: rec.title
    },
    fullText: matchedEv?.fullText || rec.reason
  };

  const drawer = document.getElementById('ai-chat-drawer');
  const contextText = document.getElementById('chat-context-text');
  const contextBar = document.getElementById('chat-context-bar');

  if (drawer) drawer.classList.remove('hidden');
  if (contextText) {
    contextText.innerHTML = `精选研讨: <strong>${escapeHtml(rec.title)}</strong> <span class="context-src-tag">${escapeHtml(rec.source || '精选')}</span>`;
  }
  if (contextBar) contextBar.classList.add('has-context');

  const input = document.getElementById('chat-input-text');
  if (input) {
    input.placeholder = `针对精选必读《${(rec.title || '').slice(0, 22)}》深入探讨技术细节与实践方案...`;
    input.focus();
  }
};

function initAiChat() {
  const edgeTab = document.getElementById('ai-chat-edge-tab');
  const fab = document.getElementById('ai-chat-fab');
  const drawer = document.getElementById('ai-chat-drawer');
  const cardPanel = document.getElementById('chat-draggable-card') || drawer?.querySelector('.chat-drawer-panel');
  const cardHeader = document.getElementById('chat-card-header') || drawer?.querySelector('.chat-drawer-header');
  const dockBtn = document.getElementById('chat-card-dock-btn');
  const closeBtn = document.getElementById('chat-drawer-close-btn');
  const clearContextBtn = document.getElementById('chat-context-clear-btn');
  const contextText = document.getElementById('chat-context-text');
  const contextBar = document.getElementById('chat-context-bar');
  const messagesContainer = document.getElementById('chat-messages-container');
  const input = document.getElementById('chat-input-text');
  const sendBtn = document.getElementById('chat-send-btn');
  const promptChips = document.querySelectorAll('.chat-prompt-chip');

  let isDragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let cardInitialLeft = 0;
  let cardInitialTop = 0;

  function getDefaultPosition() {
    const cardWidth = 460;
    const cardHeight = 600;
    const pad = 24;
    const left = Math.max(16, window.innerWidth - cardWidth - pad);
    const top = Math.max(16, Math.round((window.innerHeight - cardHeight) / 2));
    return { left, top };
  }

  function setCardPosition(left, top) {
    if (!cardPanel) return;
    const cardWidth = cardPanel.offsetWidth || 460;
    const cardHeight = cardPanel.offsetHeight || 600;
    const clampedLeft = Math.max(8, Math.min(window.innerWidth - cardWidth - 8, left));
    const clampedTop = Math.max(8, Math.min(window.innerHeight - cardHeight - 8, top));
    cardPanel.style.left = `${clampedLeft}px`;
    cardPanel.style.top = `${clampedTop}px`;
    cardPanel.style.right = 'auto';
    cardPanel.style.bottom = 'auto';
  }

  function openCard() {
    if (!drawer || !cardPanel) return;
    drawer.classList.remove('hidden');
    if (edgeTab) edgeTab.classList.add('drawer-open');
    if (fab) fab.classList.add('drawer-open');

    const saved = localStorage.getItem('pulse_chat_card_pos');
    let pos = getDefaultPosition();
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed.left !== undefined && parsed.top !== undefined) {
          pos = parsed;
        }
      } catch (_) {}
    }

    cardPanel.classList.add('is-animating');
    cardPanel.style.transform = 'translateX(100px) scale(0.96)';
    cardPanel.style.opacity = '0';
    setCardPosition(pos.left, pos.top);

    requestAnimationFrame(() => {
      cardPanel.style.transform = 'translateX(0) scale(1)';
      cardPanel.style.opacity = '1';
      setTimeout(() => {
        cardPanel.classList.remove('is-animating');
      }, 300);
    });

    if (input) setTimeout(() => input.focus(), 160);
  }

  function dockCardToEdge() {
    if (!drawer || !cardPanel) return;
    cardPanel.classList.add('is-animating');
    cardPanel.style.transform = 'translateX(120%) scale(0.95)';
    cardPanel.style.opacity = '0';

    setTimeout(() => {
      drawer.classList.add('hidden');
      cardPanel.classList.remove('is-animating');
      cardPanel.style.transform = '';
      cardPanel.style.opacity = '';
      if (edgeTab) edgeTab.classList.remove('drawer-open');
      if (fab) fab.classList.remove('drawer-open');
    }, 280);
  }

  window.openAiChatCard = function(ctx = null) {
    if (ctx) {
      activeChatContext = ctx;
      if (contextText) {
        contextText.innerHTML = `聚焦研讨: <strong>${escapeHtml(ctx.headline || ctx.title || '')}</strong>`;
      }
      if (contextBar) contextBar.classList.add('has-context');
    }
    openCard();
  };

  if (edgeTab) edgeTab.addEventListener('click', () => openCard());
  if (fab) fab.addEventListener('click', () => openCard());
  if (dockBtn) dockBtn.addEventListener('click', (e) => { e.stopPropagation(); dockCardToEdge(); });
  if (closeBtn) closeBtn.addEventListener('click', (e) => { e.stopPropagation(); dockCardToEdge(); });

  // Draggable logic on cardHeader
  if (cardHeader && cardPanel) {
    cardHeader.addEventListener('mousedown', (e) => {
      if (e.target.closest('button') || e.target.closest('.chat-header-actions')) return;
      isDragging = true;
      dragStartX = e.clientX;
      dragStartY = e.clientY;

      const rect = cardPanel.getBoundingClientRect();
      cardInitialLeft = rect.left;
      cardInitialTop = rect.top;
      cardPanel.classList.add('is-dragging');
      e.preventDefault();
    });

    document.addEventListener('mousemove', (e) => {
      if (!isDragging || !cardPanel) return;
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      setCardPosition(cardInitialLeft + dx, cardInitialTop + dy);
    });

    document.addEventListener('mouseup', () => {
      if (!isDragging || !cardPanel) return;
      isDragging = false;
      cardPanel.classList.remove('is-dragging');

      const rect = cardPanel.getBoundingClientRect();
      // Auto snap to right edge if dragged within 65px of right screen edge
      if (rect.right >= window.innerWidth - 65 || rect.left >= window.innerWidth - 130) {
        dockCardToEdge();
      } else {
        try {
          localStorage.setItem('pulse_chat_card_pos', JSON.stringify({ left: rect.left, top: rect.top }));
        } catch (_) {}
      }
    });

    // Touch support for drag
    cardHeader.addEventListener('touchstart', (e) => {
      if (e.target.closest('button')) return;
      const t = e.touches[0];
      isDragging = true;
      dragStartX = t.clientX;
      dragStartY = t.clientY;
      const rect = cardPanel.getBoundingClientRect();
      cardInitialLeft = rect.left;
      cardInitialTop = rect.top;
      cardPanel.classList.add('is-dragging');
    }, { passive: true });

    document.addEventListener('touchmove', (e) => {
      if (!isDragging || !cardPanel) return;
      const t = e.touches[0];
      const dx = t.clientX - dragStartX;
      const dy = t.clientY - dragStartY;
      setCardPosition(cardInitialLeft + dx, cardInitialTop + dy);
    }, { passive: true });

    document.addEventListener('touchend', () => {
      if (!isDragging || !cardPanel) return;
      isDragging = false;
      cardPanel.classList.remove('is-dragging');
      const rect = cardPanel.getBoundingClientRect();
      if (rect.right >= window.innerWidth - 65) {
        dockCardToEdge();
      }
    });
  }

  if (clearContextBtn) {
    clearContextBtn.addEventListener('click', () => {
      activeChatContext = null;
      if (contextText) contextText.textContent = '讨论范围: 全局情报大盘视野';
      if (contextBar) contextBar.classList.remove('has-context');
      if (input) {
        input.placeholder = '探讨技术细节、避坑实战或宏观风向... (Shift+Enter换行, Enter发送)';
      }
    });
  }

  // Handle prompt chips
  promptChips.forEach(chip => {
    chip.addEventListener('click', () => {
      const prompt = chip.getAttribute('data-prompt');
      if (prompt && input) {
        input.value = prompt;
        sendMessage();
      }
    });
  });

  // Streaming sendMessage implementation
  async function sendMessage() {
    if (isChatSubmitting || !input) return;
    const text = input.value.trim();
    if (!text) return;

    input.value = '';
    isChatSubmitting = true;
    if (sendBtn) sendBtn.disabled = true;

    // Append user message
    const userMsg = { role: 'user', content: text };
    chatHistory.push(userMsg);

    const userBubble = document.createElement('div');
    userBubble.className = 'chat-bubble chat-bubble-user';
    userBubble.innerHTML = `<div class="bubble-content">${escapeHtml(text)}</div>`;
    messagesContainer.appendChild(userBubble);
    messagesContainer.scrollTop = messagesContainer.scrollHeight;

    // Append assistant streaming bubble
    const aiBubble = document.createElement('div');
    aiBubble.className = 'chat-bubble chat-bubble-assistant';
    aiBubble.innerHTML = `
      <div class="bubble-content">
        <div class="chat-citation-bar hidden"></div>
        <div class="chat-markdown-body">
          <span class="chat-thinking-dots"><span>.</span><span>.</span><span>.</span></span>
          <span style="color:#94a3b8; font-size:0.8rem; margin-left:6px;">正在调取情报与构思解答...</span>
        </div>
        <span class="chat-cursor"></span>
      </div>
    `;
    messagesContainer.appendChild(aiBubble);
    messagesContainer.scrollTop = messagesContainer.scrollHeight;

    const citationBar = aiBubble.querySelector('.chat-citation-bar');
    const markdownBody = aiBubble.querySelector('.chat-markdown-body');
    const cursor = aiBubble.querySelector('.chat-cursor');

    let assistantText = '';
    let hasReceivedDelta = false;
    const charQueue = [];
    let isTyping = false;
    let lastRenderTime = 0;

    function renderMarkdown(force = false) {
      const now = Date.now();
      if (force || now - lastRenderTime >= 100) {
        markdownBody.innerHTML = formatChatMarkdown(assistantText);
        messagesContainer.scrollTop = messagesContainer.scrollHeight;
        lastRenderTime = now;
      }
    }

    function feedTypewriter() {
      if (isTyping) return;
      isTyping = true;
      function tick() {
        if (charQueue.length > 0) {
          // Dynamic adaptive burst sizing to maintain fluid 60fps typing
          const step = charQueue.length > 80 ? 6 : (charQueue.length > 30 ? 3 : (charQueue.length > 10 ? 2 : 1));
          const chunk = charQueue.splice(0, step).join('');
          assistantText += chunk;
          renderMarkdown(false);
          setTimeout(tick, 16);
        } else {
          isTyping = false;
          renderMarkdown(true);
        }
      }
      tick();
    }

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: chatHistory,
          contextItem: activeChatContext,
          stream: true
        })
      });

      if (!res.ok) {
        throw new Error(`网络响应异常 (HTTP ${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let sseBuffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        sseBuffer += decoder.decode(value, { stream: true });
        const lines = sseBuffer.split('\n');
        sseBuffer = lines.pop(); // keep remainder

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          if (trimmed === 'data: [DONE]') continue;

          if (trimmed.startsWith('data: ')) {
            try {
              const eventData = JSON.parse(trimmed.slice(6));

              // 1. Metadata event (recalled intelligence memories)
              if (eventData.type === 'metadata' && Array.isArray(eventData.retrievedMemories) && eventData.retrievedMemories.length > 0) {
                if (citationBar) {
                  citationBar.classList.remove('hidden');
                  const pillsHtml = eventData.retrievedMemories.map(m => {
                    const title = escapeHtml(m.title || '情报引用');
                    const src = escapeHtml(m.source || '情报源');
                    let rawUrl = (m.url || '').trim();
                    const urlMatch = rawUrl.match(/(https?:\/\/[^\s)\]'"]+)/);
                    const cleanUrl = urlMatch ? urlMatch[1] : '';
                    return cleanUrl ? `<a href="${escapeHtml(cleanUrl)}" target="_blank" rel="noopener" class="chat-citation-pill" title="${title} (${src})">🔗 [${src}] ${title}</a>` : `<span class="chat-citation-pill">📌 [${src}] ${title}</span>`;
                  }).join('');
                  citationBar.innerHTML = `<span class="chat-citation-label">📚 实时情报参考:</span> ${pillsHtml}`;
                }
              }

              // 2. Delta event (streaming token chunks via smooth typewriter)
              if (eventData.type === 'delta' && typeof eventData.content === 'string') {
                if (!hasReceivedDelta) {
                  hasReceivedDelta = true;
                  markdownBody.innerHTML = '';
                }
                charQueue.push(...eventData.content);
                feedTypewriter();
              }

              // 3. Error event
              if (eventData.type === 'error') {
                throw new Error(eventData.error || '大模型生成中断');
              }
            } catch (pErr) {
              if (pErr.message && !pErr.message.includes('Unexpected token')) {
                throw pErr;
              }
            }
          }
        }
      }

      // Wait until typing queue is fully flushed
      while (charQueue.length > 0 || isTyping) {
        await new Promise(r => setTimeout(r, 40));
      }

      renderMarkdown(true);
      if (cursor) cursor.remove();
      if (!assistantText) {
        markdownBody.innerHTML = `<span style="color:#ef4444;">⚠️ 未能接收到有效回复内容</span>`;
      } else {
        chatHistory.push({ role: 'assistant', content: assistantText });
      }

    } catch (err) {
      if (cursor) cursor.remove();
      markdownBody.innerHTML = `<span style="color:#ef4444;">⚠️ 研讨通信中断: ${escapeHtml(err.message)}</span>`;
    } finally {
      isChatSubmitting = false;
      if (sendBtn) sendBtn.disabled = false;
      messagesContainer.scrollTop = messagesContainer.scrollHeight;
      input.focus();
    }
  }

  if (sendBtn) sendBtn.addEventListener('click', sendMessage);

  if (input) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    });
  }
}

// Initialize Chat Module
initAiChat();

// Start live countdown
startCountdown();

// Cloudflare R2 Backup Module
const backupPill = document.getElementById('backup-pill');
const backupDot = document.getElementById('backup-dot');
const backupText = document.getElementById('backup-text');
const backupBtn = document.getElementById('backup-btn');

// Services Mesh Card Elements
const meshBackupBadge = document.getElementById('mesh-backup-badge');
const meshBackupTimeVal = document.getElementById('mesh-backup-time-val');
const meshBackupCountVal = document.getElementById('mesh-backup-count-val');
const meshBackupIntervalVal = document.getElementById('mesh-backup-interval-val');
const meshBackupTriggerBtn = document.getElementById('mesh-backup-trigger-btn');

async function updateBackupStatus() {
  if (document.visibilityState === 'hidden') return;
  try {
    const res = await fetch('/api/backup/status');
    const json = await res.json();
    if (!json.success || !json.data) return;

    const data = json.data;
    if (data.isRunning) {
      if (backupDot) backupDot.className = 'pill-dot pill-dot-warning';
      if (backupText) backupText.textContent = `备份中: ${data.uploadedFiles}/${data.totalFiles}`;
      if (backupBtn) {
        backupBtn.disabled = true;
        backupBtn.innerHTML = '<span class="btn-icon">⏳</span><span class="btn-text">同步中...</span>';
      }
      if (meshBackupBadge) {
        meshBackupBadge.className = 'badge badge-warning';
        meshBackupBadge.textContent = `⏳ 同步中 (${data.uploadedFiles}/${data.totalFiles})`;
      }
      if (meshBackupTriggerBtn) {
        meshBackupTriggerBtn.disabled = true;
        meshBackupTriggerBtn.textContent = '⏳ 同步中...';
      }
    } else {
      if (backupBtn) {
        backupBtn.disabled = false;
        backupBtn.innerHTML = '<span class="btn-icon">☁️</span><span class="btn-text">云备份</span>';
      }
      if (meshBackupTriggerBtn) {
        meshBackupTriggerBtn.disabled = false;
        meshBackupTriggerBtn.textContent = '⚡ 立即同步';
      }

      if (data.stage === 'failed') {
        if (backupDot) backupDot.className = 'pill-dot pill-dot-danger';
        if (backupText) backupText.textContent = '备份异常';
        if (backupPill) backupPill.title = `备份失败: ${data.lastError || '未知错误'}`;
        if (meshBackupBadge) {
          meshBackupBadge.className = 'badge badge-danger';
          meshBackupBadge.textContent = '🔴 备份异常';
        }
      } else if (data.config && data.config.lastBackupTime) {
        if (backupDot) backupDot.className = 'pill-dot pill-dot-success';
        const d = new Date(data.config.lastBackupTime);
        const timeStr = `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
        const sum = data.config.lastBackupSummary;
        const detailStr = sum ? ` (+${sum.uploadedCount}项 / ${sum.uploadedMB}MB)` : '';
        if (backupText) backupText.textContent = `R2备份: ${timeStr}${detailStr}`;
        if (backupPill) backupPill.title = `上次完成: ${d.toLocaleString()} | 差异跳过: ${sum?.skippedCount || 0}项 | 总扫描: ${sum?.totalScanned || 0}项`;

        if (meshBackupBadge) {
          meshBackupBadge.className = 'badge badge-success';
          meshBackupBadge.textContent = '🟢 正常就绪';
        }
        if (meshBackupTimeVal) {
          meshBackupTimeVal.textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        }
        if (meshBackupCountVal) {
          meshBackupCountVal.textContent = sum ? `${sum.totalScanned} 项 (${sum.skippedCount} 差异跳过)` : '--';
        }
      } else {
        if (backupDot) backupDot.className = 'pill-dot pill-dot-success';
        if (backupText) backupText.textContent = 'R2 备份: 就绪';
        if (meshBackupBadge) {
          meshBackupBadge.className = 'badge badge-success';
          meshBackupBadge.textContent = '🟢 已就绪';
        }
      }
    }
  } catch (e) {
    // Ignore transient network errors
  }
}

async function triggerCloudBackup(btn) {
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="btn-icon">⏳</span><span class="btn-text">发起中...</span>';
  }
  try {
    const res = await fetch('/api/backup/trigger', { method: 'POST' });
    const json = await res.json();
    if (json.success) {
      setTimeout(updateBackupStatus, 500);
    } else {
      alert('触发失败: ' + (json.error || '未知错误'));
    }
  } catch (err) {
    alert('网络请求异常: ' + err.message);
  } finally {
    setTimeout(updateBackupStatus, 1500);
  }
}

if (backupBtn) {
  backupBtn.addEventListener('click', () => triggerCloudBackup(backupBtn));
}

if (meshBackupTriggerBtn) {
  meshBackupTriggerBtn.addEventListener('click', () => triggerCloudBackup(meshBackupTriggerBtn));
}

setInterval(() => {
  if (document.visibilityState === 'hidden') return;
  updateBackupStatus();
}, 10000);
updateBackupStatus();

// ============================================================================
// 社群通信网关守护 (View 3 服务网格)
// ============================================================================
async function updateChatMeshGatewayStatus() {
  if (document.visibilityState === 'hidden') return;
  if (currentActiveView !== 'system' && currentActiveView !== 'monitor') return;
  const meshWlCount = document.getElementById('chat-mesh-whitelist-count');
  const meshWxBadge = document.getElementById('chat-mesh-wechat-badge');
  const meshQqBadge = document.getElementById('chat-mesh-qq-badge');
  const meshWxStatus = document.getElementById('chat-mesh-wechat-status');
  const meshQqStatus = document.getElementById('chat-mesh-qq-status');
  const meshSubtext = document.getElementById('chat-mesh-subtext');
  const meshLatency = document.getElementById('chat-mesh-latency');
  const meshTotalMsgs = document.getElementById('chat-mesh-total-msgs');

  if (!meshWlCount && !meshWxStatus) return;

  try {
    const res = await fetch('/api/chat-pulse/status');
    if (!res.ok) return;
    const data = await res.json();
    if (!data.success || !data.channels) return;

    const wx = data.channels.wechat || {};
    const qq = data.channels.qq || {};

    const isWxOnline = wx.status === 'online';
    const isQqOnline = qq.status === 'online';

    if (meshWxBadge) {
      meshWxBadge.className = isWxOnline ? 'badge badge-success' : 'badge badge-danger';
      meshWxBadge.textContent = isWxOnline ? `微信在线 (${wx.port || 5031})` : '微信离线';
    }
    if (meshQqBadge) {
      meshQqBadge.className = isQqOnline ? 'badge badge-success' : 'badge badge-warning';
      meshQqBadge.textContent = isQqOnline ? `QQ 在线 (${qq.port || 36099})` : 'QQ 监听就绪';
    }
    if (meshWxStatus) {
      meshWxStatus.textContent = isWxOnline ? `在线 (${wx.port || 5031})` : '未连接';
      meshWxStatus.style.color = isWxOnline ? '#34d399' : '#ef4444';
    }
    if (meshQqStatus) {
      meshQqStatus.textContent = isQqOnline ? `在线 (${qq.port || 36099})` : '待启动 (36099)';
      meshQqStatus.style.color = isQqOnline ? '#34d399' : '#94a3b8';
    }

    const wlList = Array.isArray(wx.whitelist) ? wx.whitelist : [];
    const count = wx.whitelistCount ?? wlList.length;
    if (meshWlCount) {
      meshWlCount.textContent = `${count} 个高权目标`;
      meshWlCount.title = `监听白名单:\n${wlList.join('\n')}`;
    }
    if (meshSubtext) {
      meshSubtext.textContent = `本地端口 ${wx.port || 5031} / ${qq.port || 36099} // 微信 ${count} 目标白名单监听 · QQ (${qq.groupId || '828709611'}) OneBot 11 注入网关`;
    }

    // Try fetching latest metadata for latency & total msgs
    try {
      const latRes = await fetch('/api/chat-pulse/latest');
      if (latRes.ok) {
        const latData = await latRes.json();
        if (latData.success) {
          if (meshLatency && typeof latData.latency_ms === 'number') {
            meshLatency.textContent = `${latData.latency_ms} ms`;
          }
          if (meshTotalMsgs && latData.meta) {
            const total = (latData.meta.wechatCount || 0) + (latData.meta.qqCount || 0);
            meshTotalMsgs.textContent = `${total} 条`;
          }
        }
      }
    } catch (_) {}
  } catch (err) {
    // ignore transient network errors
  }
}

updateChatMeshGatewayStatus();
setInterval(() => {
  if (document.visibilityState === 'hidden') return;
  if (currentActiveView === 'system' || currentActiveView === 'monitor') {
    updateChatMeshGatewayStatus();
  }
}, 15000);

// Initial Load
fetchStatus();
fetchOrders();

async function updateDisplayProbe() {
  if (document.visibilityState === 'hidden') return;
  if (currentActiveView !== 'system' && currentActiveView !== 'monitor') return;
  const badge = document.getElementById('display-probe-badge');
  if (!badge) return;
  try {
    const response = await fetch('/api/display-probe/status');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { data } = await response.json();
    const current = data.current;
    badge.className = data.active ? 'badge badge-success' : 'badge badge-warning';
    badge.textContent = data.active ? '🟢 采样中' : '🟡 心跳中断';
    document.getElementById('display-probe-heartbeat').textContent = current?.at ? new Date(current.at).toLocaleString() : '暂无记录';
    document.getElementById('display-probe-gap').textContent = current?.gapMs == null ? '--' : `${(current.gapMs / 1000).toFixed(1)} 秒`;
    document.getElementById('display-probe-cpu').textContent = current?.cpuPercent == null ? '--' : `${current.cpuPercent}%`;
    document.getElementById('display-probe-gpu').textContent = current?.gpu?.utilizationPercent == null ? '--' : `${current.gpu.utilizationPercent}%`;
    document.getElementById('display-probe-gaps').textContent = `${data.recentGaps.length} 次（最近两天）`;
    document.getElementById('display-probe-event-count').textContent = `${data.eventCount} 条`;
    const latest = data.incidents[0];
    const evidence = document.getElementById('display-probe-evidence');
    if (latest) {
      const heartbeat = latest.heartbeatDistanceMs == null ? '无心跳记录' : `最近心跳距标记时间 ${(latest.heartbeatDistanceMs / 1000).toFixed(1)} 秒`;
      const events = latest.events.slice(0, 5).map(event => `${new Date(event.at).toLocaleTimeString()} · ${event.source} #${event.id} · ${event.message}`).join('\n');
      evidence.textContent = `${heartbeat}；附近相关事件 ${latest.events.length} 条。${latest.eventError ? `事件查询失败：${latest.eventError}` : ''}${events ? `\n${events}` : ''}`;
    } else if (data.recentEvents.length) {
      const events = data.recentEvents.slice(0, 5).map(event => `${new Date(event.at).toLocaleString()} · ${event.source} #${event.id} · ${event.message}`).join('\n');
      evidence.textContent = `最近自动捕获的 Windows 事件：\n${events}`;
    } else if (data.recentGaps.length) {
      const gap = data.recentGaps[0];
      evidence.textContent = `最近一次心跳间隔超过 3 秒：${new Date(gap.at).toLocaleString()}，间隔 ${(gap.gapMs / 1000).toFixed(1)} 秒。睡眠、重启或进程暂停也会造成间隔，需结合系统事件判断。`;
    } else {
      evidence.textContent = 'CPU、显卡、心跳与 Windows 图形/电源事件会自动记录；无需手动点击。画面冻结后可直接告诉我，我会检查这段时间线。';
    }
  } catch (error) {
    badge.className = 'badge badge-warning';
    badge.textContent = '🟡 读取失败';
  }
}

updateDisplayProbe();
setInterval(() => {
  if (document.visibilityState === 'hidden') return;
  if (currentActiveView === 'system' || currentActiveView === 'monitor') {
    updateDisplayProbe();
  }
}, 15000);

// ============================================================================
// YouTube 离线流媒体网关监控 (View 3 服务网格)
// ============================================================================

const ytOfflineBadge = document.getElementById('yt-offline-status-badge');
const ytOfflineStatusVal = document.getElementById('yt-offline-service-status');
const ytOfflineCountVal = document.getElementById('yt-offline-total-count');
const ytOfflineBytesVal = document.getElementById('yt-offline-total-bytes');
const ytOfflineListSummary = document.getElementById('yt-offline-list-summary');
const ytOfflineItemsList = document.getElementById('yt-offline-items-list');
const ytOfflineOpenDirBtn = document.getElementById('yt-offline-open-dir-btn');
const ytOfflineRefreshBtn = document.getElementById('yt-offline-refresh-btn');

async function loadYouTubeOfflineData() {
  if (document.visibilityState === 'hidden') return;
  if (currentActiveView !== 'system') return;
  if (!ytOfflineItemsList) return;
  try {
    const res = await fetch('/api/youtube/list');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '获取离线列表失败');

    if (ytOfflineBadge) {
      ytOfflineBadge.className = 'badge badge-success';
      ytOfflineBadge.textContent = '监听中 (3600)';
    }
    if (ytOfflineStatusVal) {
      ytOfflineStatusVal.textContent = '正常在线';
      ytOfflineStatusVal.style.color = '#34d399';
    }
    if (ytOfflineCountVal) {
      ytOfflineCountVal.textContent = `${data.totalCount || 0} 首`;
    }
    if (ytOfflineBytesVal) {
      const bytesStr = window.PulseUtils ? window.PulseUtils.formatBytes(data.totalBytes || 0) : `${((data.totalBytes || 0) / 1024 / 1024).toFixed(1)} MB`;
      ytOfflineBytesVal.textContent = bytesStr;
    }
    if (ytOfflineListSummary) {
      ytOfflineListSummary.textContent = `共 ${data.totalCount || 0} 项`;
    }

    if (!data.list || data.list.length === 0) {
      ytOfflineItemsList.innerHTML = `
        <div style="padding: 18px 12px; text-align: center; color: #94a3b8; font-size: 0.82rem; background: rgba(0,0,0,0.15); border-radius: 8px;">
          当前暂无本地离线曲目。在 Edge 浏览器播放 YouTube 时开启伴侣循环待命，即可自动录制并持久化。
        </div>
      `;
      return;
    }

    ytOfflineItemsList.innerHTML = data.list.map(item => {
      const sizeStr = window.PulseUtils ? window.PulseUtils.formatBytes(item.size) : `${(item.size / 1024 / 1024).toFixed(1)} MB`;
      const dateStr = item.mtime ? new Date(item.mtime).toLocaleString('zh-CN', { hour12: false }) : '--';
      const safeFilename = window.escapeHtml ? window.escapeHtml(item.filename) : item.filename;
      const safeId = window.escapeHtml ? window.escapeHtml(item.id) : item.id;
      const safeExt = (item.ext || 'mp4').toUpperCase();

      return `
        <div class="yt-offline-item" style="display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; background: rgba(0, 0, 0, 0.32); border: 1px solid rgba(255, 255, 255, 0.06); border-radius: 8px; font-size: 0.82rem;">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;">
            <div style="display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1;">
              <span class="badge badge-info" style="font-size: 0.65rem; padding: 1px 5px;">${safeExt}</span>
              <a href="/api/youtube/stream/${safeId}" target="_blank" rel="noopener" style="color: #f1f5f9; font-weight: 600; text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="在浏览器新标签页测试本地 HTTP 206 流: ${safeFilename}">${safeFilename}</a>
            </div>
            <div style="display: flex; align-items: center; gap: 5px; flex-shrink: 0;">
              <a href="https://www.youtube.com/watch?v=${safeId}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm" style="padding: 2px 7px; font-size: 0.72rem;">原片 ↗</a>
              <a href="/api/youtube/stream/${safeId}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm" style="padding: 2px 7px; font-size: 0.72rem;">本地流 ↗</a>
              <button class="btn btn-danger btn-sm yt-offline-del-btn" data-id="${safeId}" style="padding: 2px 7px; font-size: 0.72rem;">删除</button>
            </div>
          </div>
          <div style="display: flex; justify-content: space-between; align-items: center; font-size: 0.73rem; color: #94a3b8; font-family: var(--font-mono, monospace);">
            <span>ID: ${safeId} · ${sizeStr}</span>
            <span>${dateStr}</span>
          </div>
        </div>
      `;
    }).join('');

  } catch (err) {
    if (ytOfflineBadge) {
      ytOfflineBadge.className = 'badge badge-danger';
      ytOfflineBadge.textContent = '异常';
    }
    if (ytOfflineStatusVal) {
      ytOfflineStatusVal.textContent = '未连接';
      ytOfflineStatusVal.style.color = '#ef4444';
    }
    if (ytOfflineItemsList) {
      ytOfflineItemsList.innerHTML = `
        <div style="padding: 14px; text-align: center; color: #ef4444; font-size: 0.8rem;">
          获取离线列表失败: ${err.message}
        </div>
      `;
    }
  }
}

// Bind event listeners
if (ytOfflineRefreshBtn) {
  ytOfflineRefreshBtn.addEventListener('click', () => {
    loadYouTubeOfflineData();
    if (window.showToast) window.showToast('已刷新离线媒体库数据');
  });
}

if (ytOfflineOpenDirBtn) {
  ytOfflineOpenDirBtn.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/youtube/open-folder', { method: 'POST' });
      const json = await res.json();
      if (json.ok) {
        if (window.showToast) window.showToast('已在资源管理器中打开离线目录');
      } else {
        if (window.showToast) window.showToast('打开目录失败: ' + (json.error || '未知错误'));
      }
    } catch (err) {
      if (window.showToast) window.showToast('请求异常: ' + err.message);
    }
  });
}

if (ytOfflineItemsList) {
  ytOfflineItemsList.addEventListener('click', async (e) => {
    const delBtn = e.target.closest('.yt-offline-del-btn');
    if (!delBtn) return;
    const id = delBtn.getAttribute('data-id');
    if (!id) return;

    if (!confirm(`确定要物理删除离线曲目 [${id}] 的本地文件吗？`)) {
      return;
    }

    try {
      delBtn.disabled = true;
      delBtn.textContent = '删除中...';
      const res = await fetch(`/api/youtube/delete?id=${encodeURIComponent(id)}`, { method: 'POST' });
      const json = await res.json();
      if (json.ok) {
        if (window.showToast) window.showToast(`已删除离线文件: ${id}`);
        loadYouTubeOfflineData();
      } else {
        if (window.showToast) window.showToast('删除失败: ' + (json.error || '未知错误'));
        delBtn.disabled = false;
        delBtn.textContent = '删除';
      }
    } catch (err) {
      if (window.showToast) window.showToast('删除请求异常: ' + err.message);
      delBtn.disabled = false;
      delBtn.textContent = '删除';
    }
  });
}

// Initial load & periodic poll
loadYouTubeOfflineData();
setInterval(() => {
  if (document.visibilityState === 'hidden') return;
  if (currentActiveView === 'system') {
    loadYouTubeOfflineData();
  }
}, 30000);
