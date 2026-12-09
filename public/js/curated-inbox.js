/**
 * ==========================================================================
 * Curated Intelligence Inbox Hub (AI 精选未读池 // 前端状态机与四键消费流水线)
 * ==========================================================================
 */

(function () {
  'use strict';

  const state = {
    items: [],
    currentFilter: 'unread',
    searchQuery: '',
    stats: { totalUnread: 0, bySource: {} },
    directionsCache: [],
    isLoading: false,
    offset: 0, total: 0, hasMore: false, since: '', requestId: 0
  };

  const els = {
    container: document.getElementById('ai-curated-inbox-section') || document.getElementById('view-inbox-container'),
    stream: document.getElementById('inbox-cards-stream'),
    filterPills: document.getElementById('inbox-filter-pills'),
    unreadBadge: document.getElementById('inbox-unread-count-badge'),
    navBadge: document.getElementById('nav-inbox-count-dot'),
    searchInput: document.getElementById('inbox-search-input'),
    searchClear: document.getElementById('inbox-search-clear'),
    markAllReadBtn: document.getElementById('inbox-mark-all-read-btn'),
    syncBtn: document.getElementById('inbox-sync-btn')
  };

  const utils = window.PulseUtils || {};
  const escapeHtml = utils.escapeHtml || function(val) {
    if (val === null || val === undefined) return '';
    return String(val).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  };
  const formatTime = utils.formatRelativeTime || function(iso) { return iso ? String(iso).slice(0, 10) : ''; };
  const showToast = utils.showToast || function(msg) { console.log('[Toast]', msg); };

  /**
   * Update top navigation badge and local counter
   */
  function updateBadges(stats) {
    if (!stats) return;
    state.stats = stats;
    const unread = stats.totalUnread || 0;

    if (els.navBadge) {
      els.navBadge.textContent = String(unread);
      els.navBadge.classList.toggle('hidden', unread === 0);
    }
    if (els.unreadBadge) {
      els.unreadBadge.textContent = `未读: ${unread} 条`;
      els.unreadBadge.className = `badge ${unread > 0 ? 'badge-warning' : 'badge-success'}`;
    }
  }

  /**
   * Fetch Directions for Todo Quick Linking
   */
  async function loadDirectionsCache() {
    try {
      const res = await fetch('/api/directions');
      if (res.ok) {
        const data = await res.json();
        state.directionsCache = data.directions || [];
      }
    } catch (_) {}
  }

  /**
   * Fetch Inbox Items from Backend
   */
  async function fetchInboxItems(append = false) {
    const requestId = ++state.requestId;
    const offset = append ? state.offset : 0;
    state.isLoading = true;
    if (els.stream && !append) {
      els.stream.innerHTML = '<div class="loading-placeholder">加载中...</div>';
    }

    try {
      let statusParam = state.currentFilter;
      let sourceParam = 'all';

      if (state.currentFilter === 'chat') {
        statusParam = 'unread';
        sourceParam = 'chat';
      } else if (state.currentFilter === 'community') {
        statusParam = 'unread';
        sourceParam = 'community';
      } else if (state.currentFilter === 'video') {
        statusParam = 'unread';
        sourceParam = 'video';
      }

      const params = new URLSearchParams({
        status: statusParam,
        source: sourceParam,
        search: state.searchQuery || '',
        limit: '60', offset: String(offset), since: state.since
      });

      const res = await fetch(`/api/curated-inbox?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      if (requestId !== state.requestId) return;
      const received = data.items || [];
      state.offset = offset + received.length;
      state.items = [...new Map((append ? [...state.items, ...received] : received).map(item => [item.id, item])).values()];
      state.total = data.total ?? state.items.length;
      state.hasMore = !!data.hasMore;
      updateBadges(data.stats);
      renderCards();
      updatePagination();
    } catch (err) {
      if (requestId !== state.requestId) return;
      console.error('[CuratedInboxHub] Fetch items failed:', err);
      if (els.stream && !append) {
        els.stream.innerHTML = `<div class="inbox-empty-card" style="color: var(--accent-red);"><p>载入精选未读池失败: ${escapeHtml(err.message)}</p></div>`;
      }
    } finally {
      if (requestId === state.requestId) { state.isLoading = false; updatePagination(); }
    }
  }

  function updatePagination() {
    const btn = document.getElementById('inbox-load-more');
    if (!btn) return;
    btn.hidden = !state.hasMore;
    btn.style.display = state.hasMore ? '' : 'none';
    btn.disabled = state.isLoading;
    btn.textContent = state.isLoading ? '加载中…' : `加载更多（已显示 ${state.items.length} / ${state.total} 条）`;
  }

  function mountReadingControls() {
    if (!els.stream || document.getElementById('inbox-reading-window')) return;
    const toolbar = document.createElement('div');
    toolbar.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0';
    const label = document.createElement('label');
    label.textContent = '到达时间：';
    const select = document.createElement('select');
    select.id = 'inbox-reading-window';
    select.setAttribute('aria-label', '情报到达时间');
    select.innerHTML = '<option value="all">全部时间（新到优先）</option><option value="today">今天新增</option>';
    select.addEventListener('change', () => {
      const start = new Date(); start.setHours(0, 0, 0, 0);
      state.since = select.value === 'today' ? start.toISOString() : '';
      fetchInboxItems();
    });
    label.append(select); toolbar.append(label); els.stream.before(toolbar);
    const more = document.createElement('button'); more.id = 'inbox-load-more'; more.type = 'button';
    more.className = 'item-action-btn'; more.hidden = true;
    more.addEventListener('click', () => { if (!state.isLoading) fetchInboxItems(true); });
    els.stream.after(more);
  }

  function getCleanSummary(item) {
    let summary = (item.ai_summary || '').trim();

    // 1. Strip markdown header prefix
    summary = summary.replace(/^#+\s*[^\n]*\n+/gm, '').trim();

    // 2. Strip '标题: xxx' lines
    summary = summary.replace(/^标题[:：]\s*[^\n]*\n*/gm, '').trim();

    // 3. Strip '作者: xxx' lines
    summary = summary.replace(/^作者[:：]\s*[^\n]*\n*/gm, '').trim();

    // 4. Strip duplicate title
    if (summary === item.title.trim() || item.title.includes(summary)) {
      summary = '';
    }

    // 5. If summary is empty, extract informative excerpt from content_raw
    if (!summary && item.content_raw) {
      let raw = item.content_raw.trim();
      if (raw.includes('=======================================================')) {
        raw = raw.split('=======================================================')[1].trim();
      } else if (raw.includes('【元数据信息】')) {
        raw = raw.replace(/【元数据信息】[\s\S]*?(?:\n\n|\r\n\r\n)/, '').trim();
      }
      raw = raw.replace(/\[\d{2}:\d{2}:\d{2}[,\.]\d{3}\s*->\s*\d{2}:\d{2}:\d{2}[,\.]\d{3}\]/g, '').trim();
      raw = raw.replace(/^#+\s*[^\n]*$/gm, '').trim();
      raw = raw.replace(/^---+\s*$/gm, '').trim();
      summary = raw;
    }

    summary = summary.replace(/\s+/g, ' ').trim();
    if (!summary) return '暂无详细摘要';
    return summary.length > 150 ? summary.slice(0, 150) + '...' : summary;
  }

  /**
   * Render Cards in Stream
   */
  function renderCards() {
    if (!els.stream) return;

    if (state.items.length === 0) {
      els.stream.innerHTML = `
        <div class="inbox-empty-card">
          <div class="inbox-empty-title">当前分类已全盘消费完毕</div>
          <div class="inbox-empty-desc">所有高价值条目已完成归档或转化为待办/闪念。<br>后台各雷达正在持续巡检，一旦捕获高质量议题将自动追加。</div>
        </div>
      `;
      return;
    }

    const intelUI = window.PulseIntelUI || {};
    const splitNoise = intelUI.splitNoiseIntelItems || ((items) => ({
      normal: items.filter(it => !(it && (it.is_noise === true || it.is_noise === 1 || it.is_noise === '1'))),
      noise: items.filter(it => it && (it.is_noise === true || it.is_noise === 1 || it.is_noise === '1'))
    }));
    const renderCollapse = intelUI.renderNoiseCollapse || ((noiseItems, listClass, fn) => {
      if (!noiseItems.length) return '';
      return `<details class="intel-noise-collapse"><summary>已折叠 ${noiseItems.length} 条广告/水帖</summary><div class="${escapeHtml(listClass)} intel-noise-list">${noiseItems.map(fn).join('')}</div></details>`;
    });

    const { normal: normalItems, noise: noiseItems } = splitNoise(state.items);

    const renderCard = (item) => {
      const srcClass = `source-${item.source || 'community'}`;
      const isRead = item.status === 'read';
      const isTodo = item.status === 'todo';
      const isMemo = item.status === 'memo';
      const statusClass = isRead ? 'status-read' : (isTodo || isMemo ? 'status-converted' : 'status-unread');

      let statusBadge = '';
      if (isTodo) statusBadge = '<span class="badge badge-success" style="font-size: 0.65rem;">已转待办</span>';
      else if (isMemo) statusBadge = '<span class="badge badge-info" style="font-size: 0.65rem;">已存闪念</span>';
      else if (isRead) statusBadge = '<span class="badge" style="font-size: 0.65rem; opacity: 0.7;">已读</span>';

      const cleanSummary = getCleanSummary(item);
      const rawImages = Array.isArray(item.images) && item.images.length > 0
        ? item.images
        : (item.cover_url ? [item.cover_url] : []);
      const mediaHtml = rawImages.length > 0 ? `
        <div class="intel-media-strip">
          ${rawImages.slice(0, 2).map(imgUrl => `
            <a href="${escapeHtml(item.url || '#')}" target="_blank" rel="noopener" class="tweet-img-link" data-lightbox-src="${escapeHtml(imgUrl)}" title="点击放大查看图片">
              <img src="${escapeHtml(imgUrl)}" class="intel-strip-img" loading="lazy" alt="情报配图" onerror="this.parentElement.style.display='none'" />
            </a>
          `).join('')}
        </div>
      ` : '';

      const dualOrLegacyBody = (item.ai_title && intelUI.renderDualModeIntelContent)
        ? intelUI.renderDualModeIntelContent(item, {
            headlineUrl: item.url,
            headlineClass: 'inbox-card-title-link',
            rawTitle: item.title || '',
            rawBody: item.content || item.content_raw || item.summary || '',
            summaryClass: 'inbox-card-body'
          })
        : `
          <h3 class="inbox-card-title">
            ${item.url ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener">${escapeHtml(item.title)}</a>` : escapeHtml(item.title)}
          </h3>
          <div class="inbox-card-body">${escapeHtml(cleanSummary)}</div>
        `;

      return `
        <article class="inbox-card ${statusClass}" data-id="${escapeHtml(item.id)}">
          <header class="inbox-card-header">
            <div class="inbox-card-meta-wrap">
              <span class="inbox-source-badge ${srcClass}">${escapeHtml(item.source_display)}</span>
              <span class="inbox-score-badge">★ ${item.score || 85}</span>
              ${statusBadge}
              <span class="inbox-time-badge">${formatTime(item.created_at)}</span>
            </div>
            ${item.url ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener" class="inbox-card-link" title="查看原件">↗</a>` : ''}
          </header>

          ${dualOrLegacyBody}
          ${mediaHtml}

          <footer class="inbox-card-actions">
            <div class="inbox-btn-group-primary">
              ${item.status === 'unread' ? `
                <button type="button" class="inbox-action-btn inbox-btn-read" data-action="mark-read" data-id="${escapeHtml(item.id)}" title="标为已读并归档">
                  <span>已读</span>
                </button>
              ` : `
                <button type="button" class="inbox-action-btn inbox-btn-read" data-action="mark-unread" data-id="${escapeHtml(item.id)}" title="恢复未读">
                  <span>未读</span>
                </button>
              `}
              <button type="button" class="inbox-action-btn inbox-btn-todo" data-action="to-todo" data-id="${escapeHtml(item.id)}" title="转化为行动待办">
                <span>转待办</span>
              </button>
              <button type="button" class="inbox-action-btn inbox-btn-memo" data-action="to-memo" data-id="${escapeHtml(item.id)}" title="沉淀至闪念微记">
                <span>存闪念</span>
              </button>
            </div>
            <button type="button" class="inbox-action-btn inbox-btn-dismiss" data-action="dismiss" data-id="${escapeHtml(item.id)}" title="标记为噪音并剔除">
              <span>忽略</span>
            </button>
          </footer>
        </article>
      `;
    };

    const html = normalItems.map(renderCard).join('') + renderCollapse(noiseItems, 'inbox-cards-noise-grid', renderCard);

    els.stream.innerHTML = html;

    // Attach card event listeners
    els.stream.querySelectorAll('[data-action]').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const action = btn.dataset.action;
        const id = btn.dataset.id;
        if (!id) return;

        if (action === 'mark-read') await handleStatusChange(id, 'read');
        else if (action === 'mark-unread') await handleStatusChange(id, 'unread');
        else if (action === 'dismiss') await handleStatusChange(id, 'dismissed');
        else if (action === 'to-todo') await handleConvertToTodo(id);
        else if (action === 'to-memo') await handleConvertToMemo(id);
      });
    });
  }

  /**
   * Handle Status Transition (read, unread, dismissed)
   */
  async function handleStatusChange(id, status) {
    try {
      const card = els.stream?.querySelector(`.inbox-card[data-id="${id}"]`);
      if (card && (status === 'read' || status === 'dismissed')) {
        card.style.opacity = '0.3';
        card.style.transform = 'scale(0.98)';
      }

      const res = await fetch(`/api/curated-inbox/${encodeURIComponent(id)}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      updateBadges(data.stats);
      if (status === 'read') showToast('已标记为已读');
      else if (status === 'unread') showToast('已恢复未读');
      else if (status === 'dismissed') showToast('已忽略');
      // Remove from current unread list smoothly
      if (state.currentFilter === 'unread' && (status === 'read' || status === 'dismissed')) {
        state.items = state.items.filter(it => it.id !== id);
        renderCards();
      } else {
        await fetchInboxItems();
      }
    } catch (err) {
      console.error('[CuratedInboxHub] Status change failed:', err);
      showToast('操作失败: ' + err.message);
    }
  }

  /**
   * Convert to Action Todo
   */
  async function handleConvertToTodo(id) {
    const item = state.items.find(it => it.id === id);
    if (!item) return;

    // Default to the first strategic direction if available (Non-blocking)
    const dirId = state.directionsCache[0]?.id || null;

    try {
      const res = await fetch(`/api/curated-inbox/${encodeURIComponent(id)}/to-todo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ directionId: dirId, priority: 'p1', domain: 'work' })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      showToast('已转为待办');
      updateBadges(data.stats);
      if (window.updateNavTodoBadges) window.updateNavTodoBadges();
      await fetchInboxItems();
    } catch (err) {
      console.error('[CuratedInboxHub] Convert to todo failed:', err);
      showToast('转化待办失败: ' + err.message);
    }
  }

  /**
   * Convert to Permanent Memo
   */
  async function handleConvertToMemo(id) {
    const item = state.items.find(it => it.id === id);
    if (!item) return;

    try {
      const res = await fetch(`/api/curated-inbox/${encodeURIComponent(id)}/to-memo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: '知识 / 思考 / 根源' })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      showToast('已存为闪念');
      updateBadges(data.stats);
      if (window.MemosHub?.refresh) window.MemosHub.refresh();
      await fetchInboxItems();
    } catch (err) {
      console.error('[CuratedInboxHub] Convert to memo failed:', err);
      showToast('沉淀闪念失败: ' + err.message);
    }
  }

  /**
   * Batch Mark All Read
   */
  async function handleMarkAllRead() {
    if (state.items.length === 0) return;

    try {
      const res = await fetch('/api/curated-inbox/mark-all-read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'all' })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      showToast('全部已读完成');
      updateBadges(data.stats);
      await fetchInboxItems();
    } catch (err) {
      console.error('[CuratedInboxHub] Mark all read failed:', err);
      showToast('批量操作失败: ' + err.message);
    }
  }

  /**
   * Trigger Manual Sync
   */
  async function handleSync() {
    if (els.syncBtn) els.syncBtn.disabled = true;
    showToast('正在对账全域资产...');
    try {
      const res = await fetch('/api/curated-inbox/sync', { method: 'POST' });
      if (res.ok) {
        showToast('对账完成');
        await fetchInboxItems();
      }
    } catch (err) {
      showToast('对账失败: ' + err.message);
    } finally {
      if (els.syncBtn) els.syncBtn.disabled = false;
    }
  }

  /**
   * Bind DOM Events
   */
  function bindEvents() {
    // Filter Pills
    if (els.filterPills) {
      els.filterPills.querySelectorAll('.inbox-filter-pill').forEach(pill => {
        pill.addEventListener('click', () => {
          els.filterPills.querySelectorAll('.inbox-filter-pill').forEach(p => p.classList.remove('active'));
          pill.classList.add('active');
          state.currentFilter = pill.dataset.filter || 'unread';
          fetchInboxItems();
        });
      });
    }

    // Search input
    let searchTimer = null;
    els.searchInput?.addEventListener('input', (e) => {
      const q = e.target.value.trim();
      state.searchQuery = q;
      els.searchClear?.classList.toggle('hidden', !q);
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        fetchInboxItems();
      }, 250);
    });

    els.searchClear?.addEventListener('click', () => {
      if (els.searchInput) els.searchInput.value = '';
      state.searchQuery = '';
      els.searchClear.classList.add('hidden');
      fetchInboxItems();
    });

    // Mark All Read
    els.markAllReadBtn?.addEventListener('click', handleMarkAllRead);

    // Sync
    els.syncBtn?.addEventListener('click', handleSync);
  }

  /**
   * Initial Setup
   */
  async function init() {
    if (!els.container || !els.stream) return;
    mountReadingControls();
    bindEvents();
    await Promise.all([loadDirectionsCache(), fetchInboxItems()]);
  }

  // Export to global window
  window.CuratedInboxHub = {
    init,
    refresh: fetchInboxItems,
    updateBadges
  };

  // Auto-init on DOMContentLoaded
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
