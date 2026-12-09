/**
 * Pulse Monitor - 💬 社群通信情报 (Chat Pulse) Controller
 * SPEC-2026-CP-TOPICS: 微信与QQ融通化、正交领域热榜与 LinuxDo 高密度卡片流
 */
(() => {
  'use strict';

  // Shared Utilities
  const utils = window.PulseUtils || {
    escapeHtml: (s) => (s ? String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') : ''),
    showToast: (m) => console.log('[Toast]', m),
    formatRelativeTime: (t) => {
      if (!t) return '刚刚';
      try {
        const d = new Date(t);
        return isNaN(d.getTime()) ? String(t) : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      } catch (_) { return '刚刚'; }
    }
  };

  // State
  const state = {
    intelData: null,
    activeTab: 'all', // 'all' | 'dev' | 'ai' | 'ops' | 'action' | 'tool'
    convertedTodoIds: new Set(),
    convertedMemoIds: new Set(),
    isSyncing: false,
    isSynthesizing: false
  };

  // DOM Cache
  const els = {
    card: document.getElementById('chat-pulse-card'),
    wechatPill: document.getElementById('chat-pulse-wechat-pill'),
    wechatText: document.getElementById('chat-pulse-wechat-text'),
    qqPill: document.getElementById('chat-pulse-qq-pill'),
    qqText: document.getElementById('chat-pulse-qq-text'),
    updatedBadge: document.getElementById('chat-pulse-updated-badge'),
    syncBtn: document.getElementById('chat-pulse-sync-btn'),
    synthBtn: document.getElementById('chat-pulse-synth-btn'),
    synthIcon: document.getElementById('chat-pulse-synth-icon'),
    tabsBar: document.getElementById('chat-pulse-tabs-bar'),
    summaryBanner: document.getElementById('chat-pulse-summary-banner'),
    summaryText: document.getElementById('chat-pulse-summary-text'),
    content: document.getElementById('chat-pulse-content')
  };

  const domainConfigs = {
    dev: { label: '🛠️ 研发与引擎', class: 'tag-dev' },
    ai: { label: '🤖 AI 与创作', class: 'tag-ai' },
    ops: { label: '💼 运维与业务', class: 'tag-ops' },
    action: { label: '🎯 待办跟进', class: 'tag-action' },
    tool: { label: '🔗 开源与工具', class: 'tag-tool' }
  };

  /**
   * Client-side Normalizer: Guarantees 100% Homogeneity across Topics & Legacy Items
   */
  function normalizeData(raw) {
    if (!raw || typeof raw !== 'object') return { summary: '', topics: [], items: [], channels: {}, meta: {} };

    const channels = raw.channels || {};
    const summary = raw.summary || raw.intel?.summary || '社群通信态势正常，双通道暂无新增研判。';
    const lastSynthesizedAt = raw.meta?.lastSynthesizedAt || raw.last_synthesized_at || new Date().toISOString();
    const meta = {
      wechatCount: raw.meta?.wechatCount ?? raw.intel?.stats?.wechat_msg_count ?? 0,
      qqCount: raw.meta?.qqCount ?? raw.intel?.stats?.qq_msg_count ?? 0,
      lastSynthesizedAt
    };

    let list = Array.isArray(raw.topics) ? raw.topics
      : (Array.isArray(raw.intel?.topics) ? raw.intel.topics
      : (Array.isArray(raw.items) ? raw.items
      : (Array.isArray(raw.intel?.items) ? raw.intel.items : [])));

    if (list.length === 0 && (raw.intel?.wechat_pulse || raw.intel?.qq_clusters)) {
      const p = raw.intel.wechat_pulse || {};
      (p.action_items || []).forEach(it => list.push({
        id: it.id, source: 'wechat', channel: it.session || '微信通信', category: 'action', type: 'action', title: it.title,
        facts: [it.raw_text || it.title].filter(Boolean), quote: it.raw_text || '', action_meta: { assignee: it.sender, deadline: it.deadline, priority: it.priority }
      }));
      (p.key_notices || []).forEach(it => list.push({
        id: it.id, source: 'wechat', channel: it.source || '微信通知', category: 'ops', type: 'notice', title: it.title, facts: [it.detail].filter(Boolean)
      }));
      (p.highlights || []).forEach(it => list.push({
        id: it.id, source: 'wechat', channel: it.session || '微信要闻', category: 'dev', type: 'discussion', title: it.topic, facts: [it.summary].filter(Boolean)
      }));
      (raw.intel.qq_clusters || []).forEach(it => list.push({
        id: it.id, source: 'qq', channel: it.group || 'QQ极客群', category: 'dev', type: 'discussion', title: it.topic, facts: [it.summary, it.consensus].filter(Boolean), quote: it.key_quote, links_or_tools: it.tools_or_links
      }));
      (raw.intel.qq_qa || []).forEach(it => list.push({
        id: it.id, source: 'qq', channel: it.group || 'QQ极客群', category: 'dev', type: 'troubleshooting', title: it.question, facts: [it.solution].filter(Boolean), links_or_tools: it.tags
      }));
      (raw.intel.qq_tools_radar || []).forEach(it => list.push({
        id: it.id, source: 'qq', channel: it.group || 'QQ极客群', category: 'tool', type: 'tool', title: it.name, facts: [it.description].filter(Boolean), links_or_tools: [it.name]
      }));
    }

    const topics = list
      .filter(it => it && typeof it === 'object')
      .map((it, idx) => {
        const id = it.id || `cp_ui_${idx}_${Date.now()}`;
        const source = (it.source === 'wechat' || it.source === 'qq')
          ? it.source
          : (String(it.channel || '').includes('微信') ? 'wechat' : 'qq');
        const channel = it.channel || (source === 'wechat' ? '微信精选' : 'QQ极客群');

        // Resolve domain category
        const validCats = ['dev', 'ai', 'ops', 'action', 'tool'];
        let category = validCats.includes(it.category) ? it.category : null;
        if (!category) {
          if (it.type === 'action') category = 'action';
          else if (it.type === 'tool') category = 'tool';
          else if (it.type === 'troubleshooting') category = 'dev';
          else {
            const text = `${it.title || ''} ${channel} ${Array.isArray(it.facts) ? it.facts.join(' ') : ''}`.toLowerCase();
            if (/ai|llm|gpt|claude|gemini|comfyui|sd|提示词|大模型|模型|智谱|绘图/.test(text)) {
              category = 'ai';
            } else if (/watchalert|监控|告警|运维|部署|docker|k8s|服务器|网关|端口/.test(text)) {
              category = 'ops';
            } else {
              category = 'dev';
            }
          }
        }
        const category_label = it.category_label || domainConfigs[category]?.label || '🛠️ 研发与引擎';

        const validTypes = ['action', 'tool', 'troubleshooting', 'discussion', 'notice'];
        const type = validTypes.includes(it.type)
          ? it.type
          : (category === 'action' ? 'action' : (category === 'tool' ? 'tool' : 'discussion'));

        const title = String(it.title ?? '').trim() || (category === 'action' ? '待办跟进事项' : '社群议题研判');
        const facts = Array.isArray(it.facts)
          ? it.facts.filter(Boolean).map(f => String(f).trim()).filter(Boolean)
          : (it.fact != null && String(it.fact).trim() ? [String(it.fact).trim()] : []);
        const summary = String(it.summary ?? '').trim() || (facts[0] || title);
        const quote = it.quote ? String(it.quote).trim() : '';
        const links_or_tools = Array.isArray(it.links_or_tools)
          ? it.links_or_tools.filter(Boolean)
          : (Array.isArray(it.tools) ? it.tools.filter(Boolean) : []);

        const msg_count = typeof it.msg_count === 'number' && it.msg_count > 0
          ? it.msg_count
          : (Array.isArray(it.raw_context) && it.raw_context.length > 0 ? it.raw_context.length : (quote ? 2 : 1));

        let action_meta = null;
        if (it.action_meta && typeof it.action_meta === 'object') {
          const p = String(it.action_meta.priority || 'p1').toLowerCase();
          const normP = p === 'high' || p === 'p0' ? 'p0' : (p === 'low' || p === 'p2' ? 'p2' : 'p1');
          action_meta = {
            assignee: it.action_meta.assignee || '',
            deadline: it.action_meta.deadline || '',
            priority: normP
          };
        } else if (category === 'action' || type === 'action') {
          const p = String(it.priority || 'p1').toLowerCase();
          const normP = p === 'high' || p === 'p0' ? 'p0' : (p === 'low' || p === 'p2' ? 'p2' : 'p1');
          action_meta = {
            assignee: it.sender || '',
            deadline: it.deadline || '近期',
            priority: normP
          };
        }

        const raw_context = Array.isArray(it.raw_context)
          ? it.raw_context.filter(Boolean).map(String).filter(Boolean)
          : (it.raw_text ? [String(it.raw_text)] : (quote ? [quote] : []));
        const time = it.time ? String(it.time) : '';

        return {
          id,
          source,
          channel,
          category,
          category_label,
          type,
          title,
          summary,
          facts,
          quote,
          links_or_tools,
          msg_count,
          action_meta,
          raw_context,
          time
        };
      });

    return { summary, topics, items: topics, channels, meta };
  }

  /**
   * Update Header Badges & Pill States
   */
  function updateHeaderStatus(channels, lastUpdated) {
    const ch = channels || {};
    const isWxOnline = ch.wechat?.status === 'online';
    const isQqOnline = ch.qq?.status === 'online';
    const timeText = lastUpdated ? utils.formatRelativeTime(lastUpdated) : '刚刚';

    if (els.wechatPill && els.wechatText) {
      els.wechatPill.className = `channel-pill ${isWxOnline ? 'online' : 'offline'}`;
      els.wechatText.textContent = isWxOnline ? '🟢 微信在线 (5031)' : '⚪ 微信离线';
    }
    if (els.qqPill && els.qqText) {
      els.qqPill.className = `channel-pill ${isQqOnline ? 'online' : 'offline'}`;
      els.qqText.textContent = isQqOnline ? (ch.qq?.syncStatus && ch.qq.syncStatus !== 'ok' ? 'QQ 桥接在线 · 消息同步待更新' : `QQ 在线 (${ch.qq?.port || 36099})`) : 'QQ 离线';
      els.qqPill.title = ch.qq?.lastSync ? `最近消息同步：${ch.qq.lastSync}` : '最近消息同步时间未验证';
    }
    if (els.updatedBadge) {
      els.updatedBadge.textContent = `⏱️ ${timeText}`;
    }
  }

  /**
   * Render LinuxDo-Inspired High-Density Topic Card (.chat-pulse-topic-card)
   */
  function renderTopicCardHtml(item) {
    const isWx = item.source === 'wechat';
    const sourceClass = isWx ? 'wechat' : 'qq';
    const sourceLabel = isWx ? '🟢 微信' : '🔵 QQ';

    const domCfg = domainConfigs[item.category] || domainConfigs.dev;

    let priorityClass = '';
    let actionMetaHtml = '';
    if (item.category === 'action' && item.action_meta) {
      const p = item.action_meta.priority;
      priorityClass = p === 'p0' ? 'priority-p0' : (p === 'p2' ? 'priority-p2' : 'priority-p1');
      const pText = p === 'p0' ? '🔥 紧急 P0' : (p === 'p2' ? '📌 常规 P2' : '⚡ 关注 P1');
      actionMetaHtml = `<div class="topic-action-meta-strip"><span class="meta-item">责任人: <strong>${utils.escapeHtml(item.action_meta.assignee || '未指定')}</strong></span> · <span class="meta-item">时限: <strong>${utils.escapeHtml(item.action_meta.deadline || '近期')}</strong></span> · <span class="meta-item">优先级: <strong>${pText}</strong></span></div>`;
    }

    const factsHtml = Array.isArray(item.facts) && item.facts.length > 0
      ? `<ul class="topic-facts-list">${item.facts.map(f => `<li class="topic-fact-line">${utils.escapeHtml(f)}</li>`).join('')}</ul>`
      : '';
    const quoteHtml = item.quote ? `<div class="topic-quote">“${utils.escapeHtml(item.quote)}”</div>` : '';

    const tagsHtml = (item.links_or_tools || []).length > 0
      ? `<div class="topic-tags-row">${item.links_or_tools.map(tool => {
          const isUrl = typeof tool === 'string' && tool.startsWith('http');
          return isUrl
            ? `<a href="${utils.escapeHtml(tool)}" target="_blank" rel="noopener" class="topic-tag-pill" data-nav-url="${utils.escapeHtml(tool)}">↗ ${utils.escapeHtml(tool.replace(/^https?:\/\//, '').slice(0, 26))}</a>`
            : `<span class="topic-tag-pill">🏷️ ${utils.escapeHtml(tool)}</span>`;
        }).join('')}</div>`
      : '';

    const hasContext = Array.isArray(item.raw_context) && item.raw_context.length > 0;
    const drawerId = `ctx-drawer-${item.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const drawerHtml = hasContext
      ? `<div class="topic-context-drawer" id="${drawerId}"><div class="drawer-title">📜 原始群聊片段</div>${item.raw_context.map(m => `<div class="topic-context-msg">${utils.escapeHtml(m)}</div>`).join('')}</div>`
      : '';

    const isTodoDone = state.convertedTodoIds.has(item.id);
    const isMemoDone = state.convertedMemoIds.has(item.id);
    const primaryLink = (item.links_or_tools || []).find(l => typeof l === 'string' && l.startsWith('http'));
    const firstTool = (item.links_or_tools || []).find(l => typeof l === 'string' && !l.startsWith('http'));

    return `
      <div class="chat-pulse-topic-card chat-pulse-item ${priorityClass}" data-topic-id="${utils.escapeHtml(item.id)}" data-item-id="${utils.escapeHtml(item.id)}">
        <!-- 1. Meta Row -->
        <div class="topic-meta-row item-header-row">
          <span class="source-pill ${sourceClass}" title="${utils.escapeHtml(item.channel)}">${sourceLabel} · <span class="source-pill-text">${utils.escapeHtml(item.channel)}</span></span>
          <span class="domain-tag ${domCfg.class}">${domCfg.label}</span>
          <span class="topic-time item-time">${utils.escapeHtml(item.time || '')}</span>
        </div>

        <!-- 2. Strong Title -->
        <div class="topic-title item-title">${utils.escapeHtml(item.title)}</div>

        <!-- 3. Summary Snippet -->
        <div class="topic-snippet">${utils.escapeHtml(item.summary || (item.facts && item.facts[0]) || item.title)}</div>

        <!-- 4. Stats Row / Expand Trigger -->
        <div class="topic-stats-row">
          <div class="topic-stats-left">
            <span class="topic-stat-badge">💬 ${item.msg_count || 1}条讨论</span>
            ${firstTool ? `<span class="topic-stat-badge">🛠️ ${utils.escapeHtml(firstTool.slice(0, 14))}</span>` : ''}
            ${primaryLink ? `<span class="topic-stat-badge">🔗</span>` : ''}
          </div>
          <span class="topic-expand-indicator" title="点击展开/折叠">▾</span>
        </div>

        <!-- 5. Expand Body -->
        <div class="topic-expand-body">
          ${factsHtml}
          ${quoteHtml}
          ${actionMetaHtml}
          ${tagsHtml}
          ${drawerHtml}
          <div class="topic-actions-row item-actions-row">
            ${primaryLink ? `<a href="${utils.escapeHtml(primaryLink)}" target="_blank" rel="noopener" class="item-action-btn btn-link">↗ 原帖</a>` : ''}
            ${hasContext ? `<button type="button" class="item-action-btn btn-drawer" data-drawer-id="${drawerId}">📜 证据</button>` : ''}
            <button type="button" class="item-action-btn btn-todo ${isTodoDone ? 'done' : ''}" data-id="${utils.escapeHtml(item.id)}" ${isTodoDone ? 'disabled' : ''}>
              ${isTodoDone ? '✓ 已转待办' : '🎯 转待办'}
            </button>
            <button type="button" class="item-action-btn btn-memo ${isMemoDone ? 'done' : ''}" data-id="${utils.escapeHtml(item.id)}" ${isMemoDone ? 'disabled' : ''}>
              ${isMemoDone ? '✓ 已沉淀' : '📝 沉淀闪念'}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  /**
   * Render Intelligence Stream with Domain Filter
   */
  function renderStream() {
    if (!els.content) return;
    if (!state.intelData) {
      els.content.innerHTML = '<div class="loading-placeholder">正在加载社群通信态势...</div>';
      return;
    }

    const { summary, topics, channels, meta } = state.intelData;
    updateHeaderStatus(channels, meta.lastSynthesizedAt);

    if (els.summaryBanner && els.summaryText) {
      if (summary) {
        els.summaryText.textContent = summary;
        els.summaryBanner.classList.remove('hidden');
      } else {
        els.summaryBanner.classList.add('hidden');
      }
    }

    let filtered = topics || [];
    if (state.activeTab !== 'all') {
      filtered = filtered.filter(it => it.category === state.activeTab || it.type === state.activeTab);
    }

    if (filtered.length === 0) {
      els.content.innerHTML = '<div class="chat-pulse-empty">暂无匹配的社群议题情报。可点击上方 ⚡ 立即研判 或 🔄 同步 获取最新动态。</div>';
      return;
    }

    els.content.innerHTML = `<div class="chat-pulse-stream">${filtered.map(renderTopicCardHtml).join('')}</div>`;
  }

  /**
   * Data Operations (Fetch, Sync, Synthesize)
   */
  async function fetchLatestIntel() {
    try {
      const res = await fetch('/api/chat-pulse/latest');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.success) {
        state.intelData = normalizeData(data);
        renderStream();
      }
    } catch (err) {
      console.warn('[ChatPulse] Fetch latest warning:', err.message);
    }
  }

  async function handleSync() {
    if (state.isSyncing) return;
    state.isSyncing = true;
    if (els.syncBtn) els.syncBtn.disabled = true;

    try {
      const res = await fetch('/api/chat-pulse/incremental', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: false })
      });
      if (res.ok) {
        const result = await res.json();
        if (result.success && (result.data || result.topics || result.items)) {
          state.intelData = normalizeData(result.data || result);
          renderStream();
          utils.showToast(result.isNewSynthesis ? '已抓取最新社群消息并研判' : '社群状态最新，已复用态势');
        } else {
          await fetchLatestIntel();
          utils.showToast('通信态势已同步');
        }
      } else {
        await fetchLatestIntel();
      }
    } catch (_) {
      await fetchLatestIntel();
    } finally {
      state.isSyncing = false;
      if (els.syncBtn) els.syncBtn.disabled = false;
    }
  }

  async function handleSynthesize() {
    if (state.isSynthesizing) return;
    state.isSynthesizing = true;
    if (els.synthBtn) els.synthBtn.disabled = true;
    if (els.synthIcon) els.synthIcon.classList.add('spinning');

    try {
      utils.showToast('正在即时抓取微信与QQ并触发 AI 地毯式话题采掘...');
      const res = await fetch('/api/chat-pulse/synthesize', { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.success) {
        state.intelData = normalizeData(data);
        renderStream();
        utils.showToast('社群议题热榜采掘完成');
      } else {
        throw new Error(data.error || '研判异常');
      }
    } catch (err) {
      utils.showToast(`研判失败: ${err.message}`);
    } finally {
      state.isSynthesizing = false;
      if (els.synthBtn) els.synthBtn.disabled = false;
      if (els.synthIcon) els.synthIcon.classList.remove('spinning');
    }
  }

  async function handleConvertToTodo(itemId, btn) {
    if (!state.intelData || state.convertedTodoIds.has(itemId)) return;
    const item = (state.intelData.topics || state.intelData.items || []).find(it => it.id === itemId);
    if (!item) return;

    btn.disabled = true;
    btn.textContent = '转换中...';
    const notesText = (item.facts || []).join('\n') + (item.quote ? `\n\n💬 原声依据: ${item.quote}` : '');
    const rawPriority = item.action_meta?.priority || 'p1';
    const priority = rawPriority === 'p0' || rawPriority === 'high' ? 'p0' : (rawPriority === 'p2' || rawPriority === 'low' ? 'p2' : 'p1');

    try {
      const res = await fetch('/api/todos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: item.title,
          priority,
          category: 'work',
          content_md: notesText,
          due_date: item.action_meta?.deadline || null,
          tags: [item.source === 'wechat' ? '微信脉冲' : 'QQ极客', item.channel || '社群']
        })
      });
      if (res.ok) {
        state.convertedTodoIds.add(itemId);
        btn.classList.add('done');
        btn.textContent = '✓ 已转待办';
        utils.showToast('已成功转为待办事项');
        if (typeof window.refreshTodos === 'function') window.refreshTodos();
        if (typeof window.updateNavTodoBadges === 'function') window.updateNavTodoBadges();
      } else {
        btn.disabled = false;
        btn.textContent = '🎯 转待办';
        utils.showToast('转待办失败，请重试');
      }
    } catch (_) {
      btn.disabled = false;
      btn.textContent = '🎯 转待办';
    }
  }

  async function handleConvertToMemo(itemId, btn) {
    if (!state.intelData || state.convertedMemoIds.has(itemId)) return;
    const item = (state.intelData.topics || state.intelData.items || []).find(it => it.id === itemId);
    if (!item) return;

    btn.disabled = true;
    btn.textContent = '沉淀中...';
    const factsList = (item.facts || []).map(f => `- ${f}`).join('\n');
    const content = `### 【${item.source === 'wechat' ? '微信' : 'QQ'}研判】${item.title}\n- **来源**: ${item.channel}\n${item.time ? `- **时间**: ${item.time}\n` : ''}\n${factsList}${item.quote ? `\n\n> 💬 代表性原声: ${item.quote}` : ''}`;

    try {
      const res = await fetch('/api/memos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content,
          category: '知识 / 技术',
          provenance: 'ai',
          tags: []
        })
      });
      if (res.ok) {
        state.convertedMemoIds.add(itemId);
        btn.classList.add('done');
        btn.textContent = '✓ 已沉淀';
        utils.showToast('已沉淀为闪念微记');
        if (window.MemosHub?.refresh) window.MemosHub.refresh();
      } else {
        btn.disabled = false;
        btn.textContent = '📝 沉淀闪念';
        utils.showToast('沉淀失败，请重试');
      }
    } catch (_) {
      btn.disabled = false;
      btn.textContent = '📝 沉淀闪念';
    }
  }

  /**
   * Event Listeners Registration
   */
  function setupEvents() {
    if (els.tabsBar) {
      els.tabsBar.addEventListener('click', (e) => {
        const btn = e.target.closest('.chat-pulse-tab');
        if (!btn) return;
        const tab = btn.dataset.tab;
        if (!tab || tab === state.activeTab) return;
        els.tabsBar.querySelectorAll('.chat-pulse-tab').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.activeTab = tab;
        renderStream();
      });
    }

    if (els.syncBtn) els.syncBtn.addEventListener('click', handleSync);
    if (els.synthBtn) els.synthBtn.addEventListener('click', handleSynthesize);

    if (els.content) {
      els.content.addEventListener('click', (e) => {
        // 1. Evidence context drawer toggle
        const drawerBtn = e.target.closest('.btn-drawer');
        if (drawerBtn) {
          e.stopPropagation();
          const drawer = document.getElementById(drawerBtn.dataset.drawerId);
          if (drawer) {
            drawer.classList.toggle('expanded');
            drawerBtn.textContent = drawer.classList.contains('expanded') ? '🔼 收起' : '📜 证据';
          }
          return;
        }

        // 2. Action: Convert to Todo
        const todoBtn = e.target.closest('.btn-todo');
        if (todoBtn) {
          e.stopPropagation();
          if (!todoBtn.disabled) handleConvertToTodo(todoBtn.dataset.id, todoBtn);
          return;
        }

        // 3. Action: Convert to Memo
        const memoBtn = e.target.closest('.btn-memo');
        if (memoBtn) {
          e.stopPropagation();
          if (!memoBtn.disabled) handleConvertToMemo(memoBtn.dataset.id, memoBtn);
          return;
        }

        // 4. Action: External link navigation
        const linkBtn = e.target.closest('.btn-link') || e.target.closest('.topic-tag-pill[data-nav-url]');
        if (linkBtn) {
          e.stopPropagation();
          return;
        }

        // 5. Card body toggle accordion (ignore text selection)
        const selection = window.getSelection ? window.getSelection().toString() : '';
        if (selection && selection.length > 0) return;

        const card = e.target.closest('.chat-pulse-topic-card');
        if (card) {
          card.classList.toggle('expanded');
        }
      });
    }
  }

  setupEvents();
  fetchLatestIntel();
  window.refreshChatPulse = fetchLatestIntel;
})();
