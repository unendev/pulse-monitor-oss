/**
 * Memos Hub Main Entry (Zero-Build ESM, v6.0)
 * Orchestrates store, api, card, composer, and taxonomy modules.
 * Exposes window.MemosHub for global application integration.
 */

import { fetchMemos, fetchMemo, fetchTaxonomy, fetchEntities, fetchEntityIntel } from './api.js';
import { store } from './store.js';
import { renderSingleMemoCardHtml, attachCardListeners } from './card.js';
import { MemoComposer } from './composer.js';
import { MemosTaxonomy } from './taxonomy.js';

function safeEscapeHtml(val) {
  if (window.escapeHtml) return window.escapeHtml(val);
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function safeShowToast(msg, duration = 2200) {
  if (window.showToast) {
    window.showToast(msg, duration);
  } else {
    console.log('[Toast]', msg);
  }
}

class MemosHubController {
  constructor() {
    this.els = {
      viewContainer: document.getElementById('view-memos-container'),
      viewTabBtn: document.getElementById('view-tab-memos'),
      navCountDot: document.getElementById('nav-memos-count-dot'),
      streamStats: document.getElementById('memo-stream-stats'),
      streamContainer: document.getElementById('memos-stream-container'),
      thoughtsSubPerspective: document.getElementById('thoughts-sub-perspective')
    };

    this.activeMemosAbortController = null;
    this.latestMemosRequestId = 0;
    this.memosScrollObserver = null;

    this.composer = new MemoComposer({
      onPublishSuccess: () => {
        this.loadMemos();
        this.taxonomy?.loadTaxonomy();
      }
    });

    this.taxonomy = new MemosTaxonomy();
  }

  init() {
    if (!this.els.viewContainer) return;

    this.composer.init();
    this.taxonomy.init();
    this.setupPerspectiveEvents();
    this.bindStoreEvents();

    // Render initial cached stream immediately (0ms hydration)
    this.renderMemosStream();

    // Fetch initial fresh data from server
    this.loadMemos();
  }

  bindStoreEvents() {
    store.on('memos:change', () => {
      this.renderMemosStream();
    });

    store.on('memos:append', ({ newMemos }) => {
      this.appendMemosToStream(newMemos);
    });

    store.on('memo:patch', () => {
      this.updateCountsDisplay();
    });

    store.on('memo:remove', () => {
      this.updateCountsDisplay();
    });

    store.on('filter:change', () => {
      this.loadMemos();
    });

    store.on('perspective:change', () => {
      this.loadMemos();
    });
  }

  setupPerspectiveEvents() {
    const subTabsEl = this.els.thoughtsSubPerspective;

    document.querySelectorAll('.perspective-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const perspective = btn.getAttribute('data-perspective');
        if (!perspective) return;

        store.getState().activePerspective = perspective;
        document.querySelectorAll('.perspective-tab-btn').forEach(b => {
          b.classList.toggle('active', b === btn);
        });

        if (perspective === 'thoughts') {
          subTabsEl?.classList.remove('hidden');
        } else {
          subTabsEl?.classList.add('hidden');
          store.getState().subThoughtFilter = 'all';
          document.querySelectorAll('#thoughts-sub-perspective .sub-tab-btn').forEach(sb => {
            sb.classList.toggle('active', sb.getAttribute('data-sub') === 'all');
          });
        }

        window.scrollTo({ top: 0, behavior: 'smooth' });

        const statsEl = this.els.streamStats;
        if (statsEl) {
          statsEl.classList.remove('memo-stream-stats-flash');
          void statsEl.offsetWidth;
          statsEl.classList.add('memo-stream-stats-flash');
        }

        const counts = store.getState().counts;
        const pNames = {
          all: `🌐 全部 (${counts?.all || 0} 条)`,
          captures: `⚡ 自动捕获 (${counts?.captures || 0} 条)`,
          thoughts: `💡 主动思考 (全部)`
        };
        safeShowToast(`已切换视角：${pNames[perspective] || perspective}`);

        this.loadMemos();
      });
    });

    // Sub-perspective buttons (全部 / ✍️ 人类 / 🤖 AI)
    document.querySelectorAll('#thoughts-sub-perspective .sub-tab-btn').forEach(subBtn => {
      subBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const sub = subBtn.getAttribute('data-sub') || 'all';
        store.setSubThought(sub);

        document.querySelectorAll('#thoughts-sub-perspective .sub-tab-btn').forEach(b => {
          b.classList.toggle('active', b === subBtn);
        });

        const subNames = {
          all: '全部思考 (人类 + AI)',
          human: '✍️ 人类手写随笔',
          ai: '🤖 AI 深度代写档案'
        };
        safeShowToast(`已筛选：${subNames[sub]}`);

        this.loadMemos();
      });
    });
  }

  async loadMemos(append = false) {
    const streamContainer = this.els.streamContainer;
    if (!streamContainer) return;
    const state = store.getState();

    if (!append) {
      state.offset = 0;
      state.hasMore = true;
      state.isLoadingMore = false;
      if (this.activeMemosAbortController) {
        this.activeMemosAbortController.abort();
      }
      this.activeMemosAbortController = new AbortController();
    } else {
      if (state.isLoadingMore || !state.hasMore) return;
      state.isLoadingMore = true;
      this.updateLoadingSentinel(true);
    }

    const signal = this.activeMemosAbortController ? this.activeMemosAbortController.signal : null;
    const currentRequestId = ++this.latestMemosRequestId;

    try {
      const currentOffset = append ? state.offset : 0;
      const [data, intelRes] = await Promise.all([
        fetchMemos({
          limit: state.pageSize,
          offset: currentOffset,
          perspective: state.activePerspective,
          provenance: state.subThoughtFilter,
          entity: state.activeEntityFilter,
          tag: state.activeTagFilter,
          category: state.activeCategoryFilter,
          search: state.searchQuery,
          signal
        }),
        (!append && state.activeEntityFilter)
          ? fetchEntityIntel(state.activeEntityFilter, 7, 10, signal).catch(() => null)
          : Promise.resolve(null)
      ]);

      if (currentRequestId !== this.latestMemosRequestId) {
        return;
      }

      if (!append) {
        if (intelRes && intelRes.stories) {
          store.setEntityIntelStories(intelRes.stories);
        } else {
          store.setEntityIntelStories([]);
        }
      }

      if (data.success) {
        const fetchedMemos = data.memos || [];
        const hasMore = fetchedMemos.length >= state.pageSize;

        if (append) {
          store.setMemos(fetchedMemos, { append: true, hasMore });
        } else {
          store.setMemos(fetchedMemos, { append: false, counts: data.counts, hasMore });

          // Principle of Locality: Adopt category if composer has no category
          if (state.stagedCategories.length === 0 && !localStorage.getItem('memos_locality_explicit_cleared')) {
            const latestCat = fetchedMemos[0]?.category;
            if (latestCat && latestCat !== '随想 / 杂记') {
              const split = latestCat.split(/\s*·\s*/).map(c => c.trim()).filter(Boolean);
              if (split.length > 0) {
                store.setStagedCategories(split);
              }
            }
          }
        }
      }
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (currentRequestId !== this.latestMemosRequestId) return;
      console.error('[Memos] Failed to load memos:', err);
      if (!append) {
        streamContainer.innerHTML = `<div class="memos-empty-state"><div class="memos-empty-icon">⚠️</div>加载闪念记录失败: ${err.message}</div>`;
      }
    } finally {
      if (append) {
        state.isLoadingMore = false;
        this.updateLoadingSentinel(false);
      }
    }
  }

  updateCountsDisplay() {
    const state = store.getState();
    const totalCount = state.counts?.all ?? state.memos.length;
    const capturesCount = state.counts?.captures ?? state.memos.filter(m => m.provenance === 'capture').length;
    const thoughtsCount = state.counts?.thoughts ?? (totalCount - capturesCount);

    const countAllEl = document.getElementById('perspective-count-all');
    const countCapEl = document.getElementById('perspective-count-captures');
    const countThoEl = document.getElementById('perspective-count-thoughts');
    const taxTotalEl = document.getElementById('tax-total-count');

    if (countAllEl) countAllEl.textContent = totalCount;
    if (countCapEl) countCapEl.textContent = capturesCount;
    if (countThoEl) countThoEl.textContent = thoughtsCount;
    if (taxTotalEl) taxTotalEl.textContent = totalCount;

    if (state.counts) {
      const subAllBtn = document.querySelector('#thoughts-sub-perspective [data-sub="all"]');
      const subHumanBtn = document.querySelector('#thoughts-sub-perspective [data-sub="human"]');
      const subAiBtn = document.querySelector('#thoughts-sub-perspective [data-sub="ai"]');
      if (subAllBtn && state.counts.thoughts !== undefined) {
        subAllBtn.title = `展示全部思考 (${state.counts.thoughts} 条)`;
      }
      if (subHumanBtn && state.counts.thoughtsHuman !== undefined) {
        subHumanBtn.title = `仅看人类手写随笔 (${state.counts.thoughtsHuman} 条)`;
      }
      if (subAiBtn && state.counts.thoughtsAi !== undefined) {
        subAiBtn.title = `仅看 AI 深度代写档案 (${state.counts.thoughtsAi} 条)`;
      }
    }
  }

  renderMemosStream() {
    const streamContainer = this.els.streamContainer;
    if (!streamContainer) return;

    this.updateCountsDisplay();

    const state = store.getState();
    const displayedMemos = store.getDisplayedMemos();

    this.updateStreamStats(displayedMemos.length);

    const intelStories = Array.isArray(state.entityIntelStories) ? state.entityIntelStories : [];
    let intelBridgeHtml = '';
    if (state.activeEntityFilter && intelStories.length > 0) {
      intelBridgeHtml = `
        <div class="memo-entity-intel-bridge">
          <div class="memo-entity-intel-header">
            <span>📡 关联近期情报 · ${safeEscapeHtml(state.activeEntityFilter)} (近7日事件归组)</span>
            <span class="memo-entity-intel-count">${intelStories.length} 项</span>
          </div>
          <div class="memo-entity-intel-list">
            ${intelStories.map(st => {
              const firstItem = st.items?.[0] || {};
              return `
                <div class="memo-entity-intel-item" data-nav-url="${safeEscapeHtml(firstItem.url || '')}">
                  <div class="memo-entity-intel-row">
                    <span class="ai-score-badge score-${(st.maxScore || 70) >= 78 ? 'high' : 'mid'}">${st.maxScore || 70}分</span>
                    <a href="${safeEscapeHtml(firstItem.url || '#')}" target="_blank" rel="noopener" class="memo-entity-intel-title">${safeEscapeHtml(st.title)} ↗</a>
                    <span class="memo-entity-intel-src">${safeEscapeHtml((st.sources || [])[0] || st.domain || '')}</span>
                  </div>
                  ${firstItem.takeaway ? `<div class="memo-entity-intel-desc">${safeEscapeHtml(firstItem.takeaway)}</div>` : ''}
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }

    if (displayedMemos.length === 0 && !intelBridgeHtml) {
      let emptyMsg = '暂无匹配的闪念记录。';
      if (state.activePerspective === 'captures') {
        emptyMsg = '暂无自动捕获记录。手机端使用 Mihon 或 起点读书 截图后将自动同步至此。';
      } else if (state.activePerspective === 'thoughts') {
        if (state.subThoughtFilter === 'human') {
          emptyMsg = '暂无人类手写随笔。随时在上方输入框写下你的灵感，按 Ctrl+S 快捷发布。';
        } else if (state.subThoughtFilter === 'ai') {
          emptyMsg = '暂无 AI 代写记录。可以在会话中让 AI 沉淀特定议题或资源到微记库。';
        } else {
          emptyMsg = '暂无主动思考记录。随时在上方输入框写下你的灵感，按 Ctrl+S 快捷发布。';
        }
      }
      streamContainer.innerHTML = `
        <div class="memos-empty-state">
          <div class="memos-empty-icon">🍃</div>
          <div>${emptyMsg}</div>
        </div>
      `;
      return;
    }

    let html = intelBridgeHtml;
    displayedMemos.forEach(memo => {
      html += renderSingleMemoCardHtml(memo);
    });

    if (state.hasMore) {
      html += `
        <div id="memos-scroll-sentinel" class="memos-scroll-sentinel">
          <div class="memos-loading-more-pill">
            <span>⚡ 滚动加载更多闪念...</span>
          </div>
        </div>
      `;
    } else if (displayedMemos.length > 20) {
      html += `
        <div class="memos-stream-end-hint">
          <span>✓ 已展示全部 ${displayedMemos.length} 条闪念</span>
        </div>
      `;
    }

    streamContainer.innerHTML = html;
    streamContainer.classList.remove('memos-stream-fade');
    void streamContainer.offsetWidth; // Force reflow
    streamContainer.classList.add('memos-stream-fade');

    // Attach card listeners
    streamContainer.querySelectorAll('.memo-card').forEach(card => {
      const memoId = card.getAttribute('data-id');
      const memoData = state.memos.find(m => m.id === memoId);
      attachCardListeners(card, memoData);
    });

    this.setupMemosInfiniteScrollObserver();
  }

  appendMemosToStream(newMemos) {
    const streamContainer = this.els.streamContainer;
    if (!streamContainer || !Array.isArray(newMemos) || newMemos.length === 0) return;

    const state = store.getState();
    let filteredNewMemos = newMemos;
    if (state.activePerspective === 'captures') {
      filteredNewMemos = newMemos.filter(m => m.provenance === 'capture');
    } else if (state.activePerspective === 'thoughts') {
      if (state.subThoughtFilter === 'human') {
        filteredNewMemos = newMemos.filter(m => m.provenance === 'human');
      } else if (state.subThoughtFilter === 'ai') {
        filteredNewMemos = newMemos.filter(m => m.provenance === 'ai');
      } else {
        filteredNewMemos = newMemos.filter(m => m.provenance !== 'capture');
      }
    }

    const sentinel = document.getElementById('memos-scroll-sentinel');
    const tempWrap = document.createElement('div');
    tempWrap.innerHTML = filteredNewMemos.map(renderSingleMemoCardHtml).join('');
    const newCards = Array.from(tempWrap.children);

    newCards.forEach(card => {
      if (sentinel) {
        streamContainer.insertBefore(card, sentinel);
      } else {
        streamContainer.appendChild(card);
      }
      const memoId = card.getAttribute('data-id');
      const memoData = state.memos.find(m => m.id === memoId);
      attachCardListeners(card, memoData);
    });

    const currentDisplayedCount = streamContainer.querySelectorAll('.memo-card').length;
    this.updateStreamStats(currentDisplayedCount);

    if (!state.hasMore) {
      if (sentinel) {
        sentinel.outerHTML = `
          <div class="memos-stream-end-hint">
            <span>✓ 已展示全部 ${currentDisplayedCount} 条闪念</span>
          </div>
        `;
      }
    }
  }

  updateStreamStats(count) {
    const statsEl = this.els.streamStats;
    if (!statsEl) return;
    const state = store.getState();
    const intelStories = Array.isArray(state.entityIntelStories) ? state.entityIntelStories : [];
    let pLabel = '全部';
    if (state.activePerspective === 'captures') {
      pLabel = '⚡ 捕获';
    } else if (state.activePerspective === 'thoughts') {
      if (state.subThoughtFilter === 'human') pLabel = '✍️ 人类';
      else if (state.subThoughtFilter === 'ai') pLabel = '🤖 AI代写';
      else pLabel = '💡 思考(全部)';
    }
    statsEl.textContent = intelStories.length > 0
      ? `[${pLabel}] 共 ${count} 条 · ${intelStories.length} 条近期情报`
      : `[${pLabel}] 共 ${count} 条闪念`;
  }

  updateLoadingSentinel(isLoading) {
    const sentinel = document.getElementById('memos-scroll-sentinel');
    if (!sentinel) return;
    if (isLoading) {
      sentinel.innerHTML = `
        <div class="memos-loading-more-pill is-loading">
          <span class="spinner-inline">⏳</span>
          <span>正在加载更多闪念...</span>
        </div>
      `;
    } else {
      sentinel.innerHTML = `
        <div class="memos-loading-more-pill">
          <span>⚡ 滚动加载更多闪念...</span>
        </div>
      `;
    }
  }

  setupMemosInfiniteScrollObserver() {
    if (this.memosScrollObserver) {
      this.memosScrollObserver.disconnect();
      this.memosScrollObserver = null;
    }
    const sentinel = document.getElementById('memos-scroll-sentinel');
    const state = store.getState();
    if (!sentinel || !state.hasMore) return;

    this.memosScrollObserver = new IntersectionObserver((entries) => {
      const entry = entries[0];
      if (entry && entry.isIntersecting) {
        if (!state.isLoadingMore && state.hasMore) {
          this.loadMemos(true);
        }
      }
    }, {
      root: null,
      rootMargin: '300px 0px',
      threshold: 0.05
    });

    this.memosScrollObserver.observe(sentinel);
  }
}

// Instantiate controller
const controller = new MemosHubController();

// Global integration API on window.MemosHub (Full compatibility with app.js and other views)
window.MemosHub = {
  refresh: () => {
    controller.taxonomy.loadTaxonomy();
    controller.taxonomy.loadEntities();
    controller.loadMemos();
  },
  loadMemos: (append) => controller.loadMemos(append),
  setPerspective: (p) => {
    store.getState().activePerspective = p;
    document.querySelectorAll('.perspective-tab-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-perspective') === p);
    });
    controller.loadMemos();
  },
  openWithIntelligence: (item) => {
    if (typeof window.switchView === 'function') {
      window.switchView('memos');
    }
    store.setStagedSourceRef({
      title: item.title || '情报项',
      url: item.url || '',
      source: item.source || '前沿情报'
    });
    const badge = document.getElementById('composer-source-ref-badge');
    const text = document.getElementById('composer-source-ref-text');
    if (badge && text) {
      text.textContent = `[${item.source || '情报'}] ${item.title?.slice(0, 20)}...`;
      badge.classList.remove('hidden');
    }
    const quoteText = item.snippet || item.takeaway || item.content || '';
    const contentInput = document.getElementById('memo-input-content');
    if (contentInput) {
      contentInput.value = `> ${item.title}\n\n${quoteText ? `*${quoteText}*\n\n` : ''}思考与批注：\n`;
      controller.composer.autoResizeComposer();
      contentInput.focus();
    }
    setTimeout(() => {
      controller.composer.handleAiAutoTag();
    }, 300);
  },
  filterByEntity: (entityName) => {
    if (!entityName) return;
    if (typeof window.switchView === 'function') {
      window.switchView('memos');
    }
    controller.taxonomy.switchTaxTab('entities');
    store.setFilters({ entity: entityName });
    safeShowToast(`已筛选实体：${entityName}`);
  },
  focusMemo: async (memoId) => {
    if (!memoId) return;
    const stream = document.getElementById('memos-stream-container');
    let card = stream ? stream.querySelector(`.memo-card[data-id="${memoId}"]`) : null;
    if (!card) {
      try {
        const data = await fetchMemo(memoId);
        if (data.success && data.memo) {
          const state = store.getState();
          const exists = state.memos.some(m => m.id === memoId);
          if (!exists) {
            state.memos.unshift(data.memo);
          }
          controller.renderMemosStream();
          card = stream ? stream.querySelector(`.memo-card[data-id="${memoId}"]`) : null;
        }
      } catch (err) {
        console.warn('[Memos] focusMemo fetch failed:', err);
      }
    }
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.classList.remove('memo-card-focus-pulse');
      void card.offsetWidth;
      card.classList.add('memo-card-focus-pulse');
      setTimeout(() => {
        card.classList.remove('memo-card-focus-pulse');
      }, 2500);
    }
  }
};

// Bootstrap controller on DOM ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => controller.init());
} else {
  controller.init();
}

export { controller, store };
