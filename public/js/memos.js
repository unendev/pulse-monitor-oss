/**
 * Memos Hub Frontend Controller (闪念微记工作台)
 * Implements: Left taxonomy tree & Markdown editor + Right card stream + AI auto-tagging + Screenshot paste
 */

(function() {
  'use strict';

  const state = {
    memos: [],
    taxonomy: null,
    entities: null,
    activeTagFilter: null,
    activeCategoryFilter: null,
    searchQuery: '',
    stagedCategories: (() => {
      try {
        const saved = localStorage.getItem('memos_locality_categories');
        return saved ? JSON.parse(saved) : [];
      } catch (_) {
        return [];
      }
    })(),
    stagedImages: [],
    stagedTags: [],
    stagedSourceRef: null,
    isLoading: false,
    activeTaxTab: 'tree', // 'tree' | 'entities'
    activeEntityFilter: null,
    activePerspective: 'all', // 'all' | 'captures' | 'thoughts' (默认全部显示，不隐藏任何内容)
    subThoughtFilter: 'all', // 'all' (全部思考：人类+AI) | 'human' (仅手写) | 'ai' (仅AI代写)
    expandedPillars: new Set(['知识', '深思', '根源', '资源']),
    expandedSubcats: new Set(),
    pageSize: 50,
    offset: 0,
    hasMore: true,
    isLoadingMore: false
  };


  // DOM Elements
  const els = {
    viewContainer: document.getElementById('view-memos-container'),
    viewTabBtn: document.getElementById('view-tab-memos'),
    navCountDot: document.getElementById('nav-memos-count-dot'),

    // Collapsible Taxonomy Sidebar
    taxDrawer: document.getElementById('memos-taxonomy-drawer'),
    btnToggleTaxDrawer: document.getElementById('btn-toggle-tax-drawer'),
    drawerCloseBtn: document.getElementById('memos-drawer-close-btn'),
    btnOpenTaxMdModal: document.getElementById('btn-open-tax-md-modal'),
    taxMdModal: document.getElementById('memos-taxonomy-md-modal'),
    taxMdModalCloseBtn: document.getElementById('tax-md-modal-close-btn'),
    taxMdModalCancelBtn: document.getElementById('tax-md-modal-cancel-btn'),

    // Perspective Tabs (全部 / 捕获 / 思考)
    perspectiveTabBtns: document.querySelectorAll('.perspective-tab-btn'),
    perspectiveCountAll: document.getElementById('perspective-count-all'),
    perspectiveCountCaptures: document.getElementById('perspective-count-captures'),
    perspectiveCountThoughts: document.getElementById('perspective-count-thoughts'),

    // Taxonomy Sidebar Inner
    taxTreeBtn: document.getElementById('tax-tab-tree-btn'),
    taxEntitiesBtn: document.getElementById('tax-tab-entities-btn'),
    taxTreeContainer: document.getElementById('tax-tree-view-container'),
    taxEntitiesContainer: document.getElementById('tax-entities-view-container'),
    taxEntitiesContent: document.getElementById('tax-entities-content'),
    taxTreeContent: document.getElementById('tax-tree-content'),
    taxMdEditor: document.getElementById('tax-md-editor'),
    taxMdSaveBtn: document.getElementById('tax-md-save-btn'),
    taxFilterAllBtn: document.getElementById('tax-filter-all-btn'),
    taxTotalCount: document.getElementById('tax-total-count'),

    // Right Composer
    catWrap: document.getElementById('composer-category-select-wrap'),
    catChips: document.getElementById('composer-cat-chips'),
    catInput: document.getElementById('memo-input-category'),
    catCreateBtn: document.getElementById('memo-btn-create-category'),
    catDropdown: document.getElementById('memo-cat-dropdown'),
    sourceRefBadge: document.getElementById('composer-source-ref-badge'),
    sourceRefText: document.getElementById('composer-source-ref-text'),
    sourceRefClear: document.getElementById('composer-source-ref-clear'),
    contentInput: document.getElementById('memo-input-content'),
    composerPreview: document.getElementById('memo-composer-preview'),
    modeWriteBtn: document.getElementById('memo-mode-write-btn'),
    modePreviewBtn: document.getElementById('memo-mode-preview-btn'),
    imagesStrip: document.getElementById('composer-images-strip'),
    tagsStrip: document.getElementById('composer-tags-strip'),
    imageInput: document.getElementById('memo-tool-image-input'),
    aiTagBtn: document.getElementById('memo-tool-ai-tag-btn'),
    aiBtnText: document.getElementById('memo-ai-btn-text'),
    publishBtn: document.getElementById('memo-publish-btn'),

    // Filter & Search
    searchInput: document.getElementById('memo-search-input'),
    activeFilterWrap: document.getElementById('memo-active-filter-wrap'),
    activeFilterText: document.getElementById('memo-active-filter-text'),
    clearFilterBtn: document.getElementById('memo-clear-filter-btn'),
    streamStats: document.getElementById('memo-stream-stats'),
    streamContainer: document.getElementById('memos-stream-container')
  };

  function persistLocalityCategories() {
    try {
      if (state.stagedCategories && state.stagedCategories.length > 0) {
        localStorage.setItem('memos_locality_categories', JSON.stringify(state.stagedCategories));
        localStorage.removeItem('memos_locality_explicit_cleared');
      } else {
        localStorage.removeItem('memos_locality_categories');
        localStorage.setItem('memos_locality_explicit_cleared', '1');
      }
    } catch (_) {}
  }

  // --- Initializer ---
  function init() {
    if (!els.viewContainer) return;

    setupEvents();
    renderComposerCategories();

    // 0. Instant Hydration from localStorage cache to eliminate "正在加载闪念卡片..." placeholder (0ms render)
    try {
      const cached = localStorage.getItem('pulse_cached_memos');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && Array.isArray(parsed.memos) && parsed.memos.length > 0) {
          state.memos = parsed.memos;
          if (parsed.counts) state.counts = parsed.counts;
          renderMemosStream();
        }
      }
    } catch (_) {}

    initSidebarState();
    loadTaxonomy();
    // Note: loadEntities() is deferred to drawer tab switch to eliminate blocking main rendering
    loadMemos();
  }

  function initSidebarState() {
    const isCollapsed = localStorage.getItem('pulse_memos_sidebar_collapsed') === 'true';
    if (isCollapsed && els.taxDrawer) {
      els.taxDrawer.classList.add('collapsed');
    }
  }

  function toggleTaxDrawer(forceState) {
    if (!els.taxDrawer) return;
    const willCollapse = typeof forceState === 'boolean'
      ? forceState
      : !els.taxDrawer.classList.contains('collapsed');

    els.taxDrawer.classList.toggle('collapsed', willCollapse);
    localStorage.setItem('pulse_memos_sidebar_collapsed', willCollapse ? 'true' : 'false');
  }

  function ensureCategoryTreeExpanded(catPath) {
    if (!catPath) return;
    const parts = catPath.split(/\s*\/\s*/).filter(Boolean);
    if (parts.length >= 1) {
      state.expandedPillars.add(parts[0]);
    }
    if (parts.length >= 2) {
      state.expandedSubcats.add(`${parts[0]} / ${parts[1]}`);
    }
  }

  function autoResizeComposer() {
    if (!els.contentInput) return;
    els.contentInput.style.height = 'auto';
    const scrollH = els.contentInput.scrollHeight;
    const maxViewportH = Math.max(650, Math.floor(window.innerHeight * 0.75));
    const targetH = Math.max(120, Math.min(scrollH, maxViewportH));
    els.contentInput.style.height = `${targetH}px`;
    if (els.composerPreview) {
      els.composerPreview.style.minHeight = `${targetH}px`;
    }
  }

  // --- Event Bindings ---
  function setupEvents() {
    // Dynamic Auto-Resize for Composer Textarea on init & focus
    autoResizeComposer();
    els.contentInput?.addEventListener('focus', autoResizeComposer);

    // Sidebar toggle / collapse bindings
    els.btnToggleTaxDrawer?.addEventListener('click', () => toggleTaxDrawer());
    els.drawerCloseBtn?.addEventListener('click', () => toggleTaxDrawer(true));

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (els.taxMdModal && !els.taxMdModal.classList.contains('hidden')) {
          els.taxMdModal.classList.add('hidden');
        }
      }
    });

    // Tri-Perspective tabs (全部 / 捕获 / 思考)
    const subTabsEl = document.getElementById('thoughts-sub-perspective');

    document.querySelectorAll('.perspective-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const perspective = btn.getAttribute('data-perspective');
        if (!perspective) return;
        state.activePerspective = perspective;
        document.querySelectorAll('.perspective-tab-btn').forEach(b => {
          b.classList.toggle('active', b === btn);
        });

        // Toggle sub-perspective tabs for thoughts (default all)
        if (perspective === 'thoughts') {
          subTabsEl?.classList.remove('hidden');
        } else {
          subTabsEl?.classList.add('hidden');
          state.subThoughtFilter = 'all';
          document.querySelectorAll('#thoughts-sub-perspective .sub-tab-btn').forEach(sb => {
            sb.classList.toggle('active', sb.getAttribute('data-sub') === 'all');
          });
        }

        // 1. 平滑回到顶部，消除深层滚动时的空白或错位
        window.scrollTo({ top: 0, behavior: 'smooth' });

        // 2. 统计徽章微闪烁动效
        const statsEl = els.streamStats;
        if (statsEl) {
          statsEl.classList.remove('memo-stream-stats-flash');
          void statsEl.offsetWidth;
          statsEl.classList.add('memo-stream-stats-flash');
        }

        // 3. 明确的物理反馈 Toast，让用户确切感知切换动作已发生
        const pNames = {
          all: `🌐 全部 (${state.counts?.all || 0} 条)`,
          captures: `⚡ 自动捕获 (${state.counts?.captures || 0} 条)`,
          thoughts: `💡 主动思考 (全部)`
        };
        showToast(`已切换视角：${pNames[perspective] || perspective}`);

        loadMemos();
      });
    });

    // Sub-perspective buttons (全部 / ✍️ 人类 / 🤖 AI代写)
    document.querySelectorAll('#thoughts-sub-perspective .sub-tab-btn').forEach(subBtn => {
      subBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const sub = subBtn.getAttribute('data-sub') || 'all';
        state.subThoughtFilter = sub;
        document.querySelectorAll('#thoughts-sub-perspective .sub-tab-btn').forEach(b => {
          b.classList.toggle('active', b === subBtn);
        });

        const subNames = {
          all: '全部思考 (人类 + AI)',
          human: '✍️ 人类手写随笔',
          ai: '🤖 AI 深度代写档案'
        };
        showToast(`已筛选：${subNames[sub]}`);

        loadMemos();
      });
    });


    // Taxonomy tabs inside sidebar
    els.taxTreeBtn?.addEventListener('click', () => switchTaxTab('tree'));
    els.taxEntitiesBtn?.addEventListener('click', () => switchTaxTab('entities'));
    els.taxFilterAllBtn?.addEventListener('click', () => {
      clearFilter();
      renderTaxonomyTree();
    });

    // Custom taxonomy markdown rule modal bindings
    els.btnOpenTaxMdModal?.addEventListener('click', () => {
      if (state.taxonomy?.markdownDef && els.taxMdEditor) {
        els.taxMdEditor.value = state.taxonomy.markdownDef;
      }
      els.taxMdModal?.classList.remove('hidden');
    });

    const closeTaxMdModal = () => els.taxMdModal?.classList.add('hidden');
    els.taxMdModalCloseBtn?.addEventListener('click', closeTaxMdModal);
    els.taxMdModalCancelBtn?.addEventListener('click', closeTaxMdModal);
    els.taxMdSaveBtn?.addEventListener('click', handleSaveTaxonomyMd);
    els.taxMdModal?.addEventListener('click', (e) => {
      if (e.target === els.taxMdModal) closeTaxMdModal();
    });

    // Search input (debounced)
    let searchDebounceTimer = null;
    els.searchInput?.addEventListener('input', (e) => {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => {
        state.searchQuery = e.target.value.trim();
        loadMemos();
      }, 250);
    });

    els.clearFilterBtn?.addEventListener('click', () => clearFilter());

    // Multi-Select Category & Tag Autocomplete Dropdown
    els.catInput?.addEventListener('focus', () => {
      renderCategoryDropdown(els.catInput.value.trim());
    });

    els.catInput?.addEventListener('input', () => {
      renderCategoryDropdown(els.catInput.value.trim());
    });

    els.catInput?.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        if (currentDropdownCandidates.length > 0) {
          e.preventDefault();
          if (currentDropdownActiveIndex < 0) {
            currentDropdownActiveIndex = 0;
          } else {
            currentDropdownActiveIndex = (currentDropdownActiveIndex + 1) % currentDropdownCandidates.length;
          }
          updateDropdownHighlight();
        }
      } else if (e.key === 'ArrowUp') {
        if (currentDropdownCandidates.length > 0) {
          e.preventDefault();
          if (currentDropdownActiveIndex <= 0) {
            currentDropdownActiveIndex = currentDropdownCandidates.length - 1;
          } else {
            currentDropdownActiveIndex = currentDropdownActiveIndex - 1;
          }
          updateDropdownHighlight();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        // If there's an active/default match candidate, complete and select it!
        if (currentDropdownActiveIndex >= 0 && currentDropdownActiveIndex < currentDropdownCandidates.length) {
          const cand = currentDropdownCandidates[currentDropdownActiveIndex];
          toggleCategoryOrTagOption(cand.value);
          els.catInput.value = '';
          renderCategoryDropdown('');
        } else {
          // If no candidate is highlighted, commit user input directly
          const val = els.catInput?.value.trim().replace(/[,，]+$/, '');
          if (val) {
            commitCategoryOrTagInput(val);
            if (els.catInput) els.catInput.value = '';
            renderCategoryDropdown('');
          }
        }
      } else if (e.key === 'Backspace' && !els.catInput.value) {
        if (state.stagedTags.length > 0) {
          const lastTag = state.stagedTags.pop();
          renderComposerCategories();
          renderComposerTags();
          els.catInput.value = lastTag;
          renderCategoryDropdown(lastTag);
          els.catInput.select();
        } else if (state.stagedCategories.length > 0) {
          const lastCat = state.stagedCategories.pop();
          persistLocalityCategories();
          renderComposerCategories();
          renderComposerTags();
          els.catInput.value = lastCat;
          renderCategoryDropdown(lastCat);
          els.catInput.select();
        }
      } else if (e.key === 'Escape') {
        els.catDropdown?.classList.add('hidden');
      }
    });

    // Explicit Create Button: Only clicking this creates a new category/tag
    els.catCreateBtn?.addEventListener('click', (e) => {
      e.preventDefault();
      const val = els.catInput?.value.trim().replace(/[,，]+$/, '');
      if (val) {
        commitCategoryOrTagInput(val);
        if (els.catInput) els.catInput.value = '';
        renderCategoryDropdown('');
      }
    });

    document.addEventListener('click', (e) => {
      if (els.catWrap && !els.catWrap.contains(e.target)) {
        els.catDropdown?.classList.add('hidden');
      }
    });

    // Composer Edit / Live Preview Mode Switch
    els.modeWriteBtn?.addEventListener('click', () => {
      els.modeWriteBtn.classList.add('active');
      els.modePreviewBtn?.classList.remove('active');
      els.contentInput.classList.remove('hidden');
      els.composerPreview?.classList.add('hidden');
      autoResizeComposer();
      els.contentInput.focus();
    });

    els.modePreviewBtn?.addEventListener('click', () => {
      els.modePreviewBtn.classList.add('active');
      els.modeWriteBtn?.classList.remove('active');
      els.contentInput.classList.add('hidden');
      if (els.composerPreview) {
        els.composerPreview.classList.remove('hidden');
        const rawContent = els.contentInput.value.trim();
        els.composerPreview.innerHTML = rawContent
          ? formatMemoMarkdown(rawContent)
          : '<div class="memos-preview-empty">✏️ 输入框暂无内容，随时键入文字或粘贴截图查看实时渲染效果</div>';
        autoResizeComposer();
      }
    });

    els.composerPreview?.addEventListener('click', (e) => {
      const sel = window.getSelection();
      if (sel && sel.toString().trim().length > 0) return;
      if (e.target.closest('a, button, input')) return;
      els.modeWriteBtn?.click();
    });

    // Composer Toolbar
    els.aiTagBtn?.addEventListener('click', handleAiAutoTag);
    els.publishBtn?.addEventListener('click', handlePublishMemo);

    // Live auto-matching of tags & entities as user types in contentInput
    let matchDebounce = null;
    els.contentInput?.addEventListener('input', () => {
      autoResizeComposer();
      clearTimeout(matchDebounce);
      matchDebounce = setTimeout(() => {
        liveAutoMatchFromContent(els.contentInput.value);
      }, 300);
    });

    if (els.contentInput && window.PulseUtils?.bindMarkdownEditorKeys) {
      window.PulseUtils.bindMarkdownEditorKeys(els.contentInput);
    }

    // Ctrl + S / Cmd + S to Publish
    els.contentInput?.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        handlePublishMemo();
      }
    });

    // Image file input
    els.imageInput?.addEventListener('change', handleImageFileInput);

    // Image Paste listener on textarea
    els.contentInput?.addEventListener('paste', handlePasteImage);

    // Source Ref Clear
    els.sourceRefClear?.addEventListener('click', () => {
      state.stagedSourceRef = null;
      els.sourceRefBadge.classList.add('hidden');
    });
  }

  // --- View & Tab Switching ---
  function switchTaxTab(tab) {
    state.activeTaxTab = tab;
    els.taxTreeBtn?.classList.toggle('active', tab === 'tree');
    els.taxEntitiesBtn?.classList.toggle('active', tab === 'entities');

    els.taxTreeContainer?.classList.toggle('hidden', tab !== 'tree');
    els.taxEntitiesContainer?.classList.toggle('hidden', tab !== 'entities');

    if (tab === 'entities') {
      loadEntities();
    }
  }

  // --- API Calls ---

  async function loadEntities() {
    try {
      const res = await fetch('/api/memos/entities');
      const data = await res.json();
      if (data.success && data.entities) {
        state.entities = data.entities;
        if (els.taxEntitiesContent) {
          renderEntities(data.entities);
        }
      }
    } catch (err) {
      console.warn('[Memos] Failed to load entities:', err);
    }
  }

  function renderEntities(grouped) {
    if (!els.taxEntitiesContent) return;
    const catIcons = {
      '作品与IP': '🎮',
      '技术与工具': '🛠️',
      '关键人物': '👤',
      '核心概念': '💡'
    };

    let html = '';
    for (const [catName, list] of Object.entries(grouped || {})) {
      if (!list || list.length === 0) continue;
      const icon = catIcons[catName] || '📌';
      html += `
        <div class="entity-group-box">
          <div class="entity-group-title">
            <span>${icon}</span>
            <span>${escapeHtml(catName)}</span>
            <span class="entity-group-count">${list.length}</span>
          </div>
          <div class="entity-chips-grid">
            ${list.map(ent => `
              <div class="entity-chip-item" data-name="${escapeHtml(ent.name)}" title="${escapeHtml(ent.summary || ent.name)}&#10;关联笔记: ${ent.mentionCount || 1} 条${ent.intelCount ? ` · 近7日情报: ${ent.intelCount} 条` : ''}&#10;(点击筛选关联笔记与情报)">
                <span class="entity-chip-name">${escapeHtml(ent.name)}</span>
                <span class="entity-chip-badge">${ent.mentionCount || 1}${ent.intelCount ? `+${ent.intelCount}` : ''}</span>
              </div>
            `).join('')}
          </div>
        </div>
      `;
    }

    els.taxEntitiesContent.innerHTML = html || '<div class="empty-placeholder">暂无实体数据</div>';

    // Click handler on entity chips
    els.taxEntitiesContent.querySelectorAll('.entity-chip-item').forEach(item => {
      item.addEventListener('click', () => {
        const name = item.getAttribute('data-name');
        if (!name) return;
        setEntityFilter(name);
      });
    });
  }

  // --- API Calls ---

  async function loadTaxonomy() {
    try {
      const res = await fetch('/api/memos/taxonomy');
      const data = await res.json();
      if (data.success) {
        state.taxonomy = data.taxonomy;
        renderTaxonomyTree();
        if (els.taxMdEditor) {
          els.taxMdEditor.value = data.taxonomy.markdownDef;
        }
      }
    } catch (err) {
      console.warn('[Memos] Failed to load taxonomy:', err);
    }
  }

  let activeMemosAbortController = null;
  let latestMemosRequestId = 0;

  async function loadMemos(append = false) {
    if (!els.streamContainer) return;

    if (!append) {
      state.offset = 0;
      state.hasMore = true;
      state.isLoadingMore = false;
      // Abort previous in-flight request to prevent race conditions
      if (activeMemosAbortController) {
        activeMemosAbortController.abort();
      }
      activeMemosAbortController = new AbortController();
    } else {
      if (state.isLoadingMore || !state.hasMore) return;
      state.isLoadingMore = true;
      updateLoadingSentinel(true);
    }

    const signal = activeMemosAbortController ? activeMemosAbortController.signal : null;
    const currentRequestId = ++latestMemosRequestId;

    try {
      const currentOffset = append ? state.offset : 0;
      let url = `/api/memos?limit=${state.pageSize}&offset=${currentOffset}&perspective=${encodeURIComponent(state.activePerspective || 'all')}`;
      if (state.activePerspective === 'thoughts' && state.subThoughtFilter && state.subThoughtFilter !== 'all') {
        url += `&provenance=${encodeURIComponent(state.subThoughtFilter)}`;
      }
      if (state.activeEntityFilter) {
        url += `&entity=${encodeURIComponent(state.activeEntityFilter)}`;
      }
      if (state.activeTagFilter) {
        url += `&tag=${encodeURIComponent(state.activeTagFilter)}`;
      }
      if (state.activeCategoryFilter) {
        url += `&category=${encodeURIComponent(state.activeCategoryFilter)}`;
      }
      if (state.searchQuery) {
        url += `&search=${encodeURIComponent(state.searchQuery)}`;
      }

      const [res, intelRes] = await Promise.all([
        fetch(url, signal ? { signal } : {}),
        (!append && state.activeEntityFilter)
          ? fetch(`/api/intel/stories?entity=${encodeURIComponent(state.activeEntityFilter)}&days=7&limit=10`, signal ? { signal } : {}).catch(() => null)
          : Promise.resolve(null)
      ]);

      const data = await res.json();

      // Guard against stale responses: ignore if a newer request was dispatched
      if (currentRequestId !== latestMemosRequestId) {
        return;
      }

      if (!append) {
        if (intelRes && intelRes.ok) {
          const intelData = await intelRes.json();
          state.entityIntelStories = intelData.stories || [];
        } else {
          state.entityIntelStories = [];
        }
      }

      if (data.success) {
        const fetchedMemos = data.memos || [];
        if (fetchedMemos.length < state.pageSize) {
          state.hasMore = false;
        } else {
          state.hasMore = true;
        }

        if (append) {
          state.memos.push(...fetchedMemos);
          state.offset = state.memos.length;
          appendMemosToStream(fetchedMemos);
        } else {
          state.memos = fetchedMemos;
          state.offset = fetchedMemos.length;
          if (data.counts) {
            state.counts = data.counts;
          }

          // Cache default perspective to localStorage for instant 0ms hydration
          try {
            if (!state.activeTagFilter && !state.activeCategoryFilter && !state.activeEntityFilter && !state.searchQuery && (!state.activePerspective || state.activePerspective === 'all')) {
              localStorage.setItem('pulse_cached_memos', JSON.stringify({
                memos: state.memos.slice(0, 40),
                counts: state.counts
              }));
            }
          } catch (_) {}

          renderMemosStream();
          updateFilterUI();

          // Principle of Locality: If composer has no categories and user hasn't explicitly cleared it,
          // automatically adopt the category from the most recent memo so user never has to re-type it!
          if (state.stagedCategories.length === 0 && !localStorage.getItem('memos_locality_explicit_cleared')) {
            const latestCat = state.memos[0]?.category;
            if (latestCat && latestCat !== '随想 / 杂记') {
              const split = latestCat.split(/\s*·\s*/).map(c => c.trim()).filter(Boolean);
              if (split.length > 0) {
                state.stagedCategories = split;
                renderComposerCategories();
              }
            }
          }
        }
      }
    } catch (err) {
      if (err.name === 'AbortError') return; // Ignore intentional abort
      if (currentRequestId !== latestMemosRequestId) return;
      console.error('[Memos] Failed to load memos:', err);
      if (!append) {
        els.streamContainer.innerHTML = `<div class="memos-empty-state"><div class="memos-empty-icon">⚠️</div>加载闪念记录失败: ${err.message}</div>`;
      }
    } finally {
      if (append) {
        state.isLoadingMore = false;
        updateLoadingSentinel(false);
      }
    }
  }

  // --- Renderers ---

  function renderTaxonomyTree() {
    if (!els.taxTreeContent || !state.taxonomy?.tree?.categories) return;

    const cats = state.taxonomy.tree.categories;
    let html = '';

    cats.forEach(cat => {
      const cleanCatName = cat.name;
      const isPillarExpanded = state.expandedPillars.has(cleanCatName);
      const isActivePillar = state.activeCategoryFilter === cleanCatName;
      const hasNodes = Array.isArray(cat.nodes) && cat.nodes.length > 0;

      html += `
        <div class="tax-pillar-item" data-pillar="${escapeHtml(cleanCatName)}">
          <div class="tax-node-row tax-pillar-header ${isActivePillar ? 'active' : ''}" data-cat="${escapeHtml(cleanCatName)}">
            ${hasNodes ? `
              <button class="tax-expand-btn ${isPillarExpanded ? 'expanded' : ''}" type="button" data-toggle-pillar="${escapeHtml(cleanCatName)}" title="折叠/展开主干">
                ${isPillarExpanded ? '▾' : '▸'}
              </button>
            ` : `<span class="tax-expand-spacer"></span>`}
            <span class="tax-node-icon">📁</span>
            <span class="tax-node-label" title="${escapeHtml(cat.displayName || cleanCatName)}">${escapeHtml(cleanCatName)}</span>
            <span class="tax-count-badge">${cat.count}</span>
          </div>
      `;

      if (hasNodes) {
        html += `<div class="tax-pillar-children ${isPillarExpanded ? '' : 'hidden'}">`;

        cat.nodes.forEach(node => {
          const subPath = node.path || `${cleanCatName} / ${node.subCategory}`;
          const isSubExpanded = state.expandedSubcats.has(subPath);
          const isActiveSub = state.activeCategoryFilter === subPath;
          const hasChildren = Array.isArray(node.children) && node.children.length > 0;

          html += `
            <div class="tax-subcat-item" data-subcat="${escapeHtml(subPath)}">
              <div class="tax-node-row tax-subcat-row ${isActiveSub ? 'active' : ''}" data-cat="${escapeHtml(subPath)}">
                ${hasChildren ? `
                  <button class="tax-expand-btn ${isSubExpanded ? 'expanded' : ''}" type="button" data-toggle-sub="${escapeHtml(subPath)}" title="折叠/展开作品列表">
                    ${isSubExpanded ? '▾' : '▸'}
                  </button>
                ` : `<span class="tax-expand-spacer"></span>`}
                <span class="tax-node-label" title="${escapeHtml(subPath)}">${escapeHtml(node.subCategory)}</span>
                <span class="tax-count-badge">${node.count}</span>
              </div>
          `;

          if (hasChildren) {
            html += `<div class="tax-subcat-children ${isSubExpanded ? '' : 'hidden'}">`;
            node.children.forEach(child => {
              const childPath = child.path || `${subPath} / ${child.name}`;
              const isActiveChild = state.activeCategoryFilter === childPath;

              html += `
                <div class="tax-node-row tax-leaf-row ${isActiveChild ? 'active' : ''}" data-cat="${escapeHtml(childPath)}" title="${escapeHtml(childPath)}">
                  <span class="tax-leaf-dot">•</span>
                  <span class="tax-node-label">${escapeHtml(child.name)}</span>
                  <span class="tax-count-badge">${child.count}</span>
                </div>
              `;
            });
            html += `</div>`;
          }

          html += `</div>`; // end .tax-subcat-item
        });

        html += `</div>`; // end .tax-pillar-children
      }

      html += `</div>`; // end .tax-pillar-item
    });

    els.taxTreeContent.innerHTML = html;

    // Attach expand/collapse button events
    els.taxTreeContent.querySelectorAll('[data-toggle-pillar]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const pillarName = btn.getAttribute('data-toggle-pillar');
        if (state.expandedPillars.has(pillarName)) {
          state.expandedPillars.delete(pillarName);
        } else {
          state.expandedPillars.add(pillarName);
        }
        renderTaxonomyTree();
      });
    });

    els.taxTreeContent.querySelectorAll('[data-toggle-sub]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const subPath = btn.getAttribute('data-toggle-sub');
        if (state.expandedSubcats.has(subPath)) {
          state.expandedSubcats.delete(subPath);
        } else {
          state.expandedSubcats.add(subPath);
        }
        renderTaxonomyTree();
      });
    });

    // Attach click events on all category rows (Pillar, SubCat, Leaf)
    els.taxTreeContent.querySelectorAll('.tax-node-row[data-cat]').forEach(row => {
      row.addEventListener('click', (e) => {
        // If clicking on expand button, don't trigger filter
        if (e.target.closest('.tax-expand-btn')) return;
        const cat = row.getAttribute('data-cat');
        if (cat) {
          setCategoryFilter(cat);
        }
      });
    });
  }

  function renderSingleMemoCardHtml(memo) {
    if (!memo) return '';
    const isPinnedClass = memo.pinned ? 'is-pinned' : '';
    const formattedTime = formatTimestamp(memo.createdAt);
    const parsedBody = formatMemoMarkdown(memo.content);
    const prov = memo.provenance || 'human';
    const provenanceHtml = prov === 'capture'
      ? `<span class="memo-provenance-badge is-capture" title="来自手机端自动捕获 (Mihon/起点读书)">⚡ 捕获</span>`
      : (prov === 'ai'
        ? `<span class="memo-provenance-badge is-ai" title="AI 协助整理与沉淀档案">🤖 AI代写</span>`
        : `<span class="memo-provenance-badge is-thought" title="人类手写随笔">✍️ 人类</span>`);

    // Attached images
    let imagesHtml = '';
    if (Array.isArray(memo.images) && memo.images.length > 0) {
      imagesHtml = `<div class="memo-card-images">` +
        memo.images.map(imgUrl => `
          <img src="${escapeHtml(imgUrl)}" class="memo-card-image-thumb" loading="lazy" onclick="(window.showImageLightbox || window.PulseUtils?.showImageLightbox || window.open)('${escapeHtml(imgUrl)}')" title="点击查看高清大图 (Esc退出)" alt="Memo attachment">
        `).join('') +
      `</div>`;
    }

    // Source reference
    let sourceRefHtml = '';
    if (memo.sourceRef && memo.sourceRef.title) {
      sourceRefHtml = `
        <a href="${escapeHtml(memo.sourceRef.url || '#')}" target="_blank" rel="noopener" class="memo-source-ref">
          <span>🔗</span>
          <span>[${escapeHtml(memo.sourceRef.source || '情报源')}] ${escapeHtml(memo.sourceRef.title)}</span>
        </a>
      `;
    }

    // Tag pills (with compact entity badge "※ Name" and hover tooltip)
    let tagsHtml = '';
    if (Array.isArray(memo.tags) && memo.tags.length > 0) {
      const shortTypeMap = { '作品与IP': '作品', '技术与工具': '技术', '关键人物': '人物', '核心概念': '概念' };
      tagsHtml = `<div class="memo-card-tags">` +
        memo.tags.map(tag => {
          const isEntity = tag.startsWith('※') || tag.includes('实体');
          const isNature = tag.includes('性质') || tag.startsWith('※ #性质');
          let pillClass = 'memo-tag-pill';
          if (isEntity) pillClass += ' is-entity';
          else if (isNature) pillClass += ' is-nature';

          let displayLabel = tag;
          let tooltipText = `点击筛选: ${tag}`;
          let entityAttr = '';

          if (isEntity && !isNature) {
            const entName = tag.includes('/')
              ? tag.split('/').pop().trim()
              : tag.replace(/^※\s*/, '').replace(/^#实体\s*/, '').trim();
            displayLabel = `※ ${entName}`;
            entityAttr = `data-entity="${escapeHtml(entName)}"`;

            if (state.entities) {
              for (const [entCat, list] of Object.entries(state.entities)) {
                const found = (list || []).find(e => e.name === entName);
                if (found) {
                  const shortLabel = shortTypeMap[entCat] || '概念';
                  tooltipText = `${shortLabel}：${found.summary || entName}`;
                  break;
                }
              }
            }
          }

          return `<span class="${pillClass}" data-tag="${escapeHtml(tag)}" ${entityAttr} title="${escapeHtml(tooltipText)}">${escapeHtml(displayLabel)}</span>`;
        }).join('') +
      `</div>`;
    }

    const categoryItems = (memo.category || '随想 / 杂记')
      .split(/\s*·\s*/)
      .map(c => c.trim())
      .filter(Boolean);
    const categoryBadgesHtml = categoryItems
      .map(c => `<span class="memo-card-cat-badge" data-cat="${escapeHtml(c)}" title="点击筛选此分类">📁 ${escapeHtml(c)}</span>`)
      .join('');

    // Tags rendered directly in card header alongside category (never buried by tall images)
    const tagBadgesInHeader = (Array.isArray(memo.tags) ? memo.tags : []).map(tag => {
      const isEntity = tag.startsWith('※') || tag.includes('实体');
      const isNature = tag.includes('性质') || tag.startsWith('※ #性质');
      let pillClass = 'memo-tag-pill';
      if (isEntity) pillClass += ' is-entity';
      else if (isNature) pillClass += ' is-nature';

      let displayLabel = tag;
      let tooltipText = `点击筛选: ${tag}`;
      let entityAttr = '';

      if (isEntity && !isNature) {
        const entName = tag.includes('/')
          ? tag.split('/').pop().trim()
          : tag.replace(/^※\s*/, '').replace(/^#实体\s*/, '').trim();
        displayLabel = `※ ${entName}`;
        entityAttr = `data-entity="${escapeHtml(entName)}"`;

        if (state.entities) {
          for (const [entCat, list] of Object.entries(state.entities)) {
            const found = (list || []).find(e => e.name === entName);
            if (found) {
              const shortLabel = shortTypeMap[entCat] || '概念';
              tooltipText = `${shortLabel}：${found.summary || entName}`;
              break;
            }
          }
        }
      }

      return `<span class="${pillClass}" data-tag="${escapeHtml(tag)}" ${entityAttr} title="${escapeHtml(tooltipText)}">${escapeHtml(displayLabel)}</span>`;
    }).join('');

    return `
      <article class="memo-card ${isPinnedClass}" data-id="${memo.id}">
        <header class="memo-card-header">
          <div class="memo-card-category">
            ${provenanceHtml}
            ${categoryBadgesHtml}
            ${tagBadgesInHeader}
          </div>
          <div class="memo-card-time-wrap">
            ${memo.pinned ? '<span class="memo-pin-indicator" title="已置顶">📌</span>' : ''}
            <time datetime="${memo.createdAt}">${formattedTime}</time>
          </div>
        </header>

        ${sourceRefHtml}

        <div class="memo-card-body">
          ${parsedBody}
        </div>

        ${imagesHtml}

        <footer class="memo-card-footer">
          <button class="memo-card-action-btn" data-action="copy" title="复制内容">📋 复制</button>
          <button class="memo-card-action-btn btn-edit" data-action="edit" title="编辑闪念">✏️ 编辑</button>
          <button class="memo-card-action-btn btn-pin" data-action="pin" title="${memo.pinned ? '取消置顶' : '置顶'}">📌 ${memo.pinned ? '取消置顶' : '置顶'}</button>
          <button class="memo-card-action-btn btn-delete" data-action="delete" title="删除闪念">🗑️ 删除</button>
        </footer>
      </article>
    `;
  }

  function renderMemosStream() {
    if (!els.streamContainer) return;

    const totalCount = state.counts?.all ?? state.memos.length;
    const capturesCount = state.counts?.captures ?? state.memos.filter(m => m.provenance === 'capture').length;
    const thoughtsCount = state.counts?.thoughts ?? (totalCount - capturesCount);

    // Update perspective count badges
    const countAllEl = document.getElementById('perspective-count-all');
    const countCapEl = document.getElementById('perspective-count-captures');
    const countThoEl = document.getElementById('perspective-count-thoughts');
    if (countAllEl) countAllEl.textContent = totalCount;
    if (countCapEl) countCapEl.textContent = capturesCount;
    if (countThoEl) countThoEl.textContent = thoughtsCount;
    if (els.taxTotalCount) els.taxTotalCount.textContent = totalCount;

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

    // Filter displayed memos based on perspective (default 'all' shows 100% of cards!)
    let displayedMemos = state.memos;
    if (state.activePerspective === 'captures') {
      displayedMemos = state.memos.filter(m => m.provenance === 'capture');
    } else if (state.activePerspective === 'thoughts') {
      if (state.subThoughtFilter === 'human') {
        displayedMemos = state.memos.filter(m => m.provenance === 'human');
      } else if (state.subThoughtFilter === 'ai') {
        displayedMemos = state.memos.filter(m => m.provenance === 'ai');
      } else {
        displayedMemos = state.memos.filter(m => m.provenance !== 'capture');
      }
    }

    updateStreamStats(displayedMemos.length);

    const intelStories = Array.isArray(state.entityIntelStories) ? state.entityIntelStories : [];
    let intelBridgeHtml = '';
    if (state.activeEntityFilter && intelStories.length > 0) {
      intelBridgeHtml = `
        <div class="memo-entity-intel-bridge">
          <div class="memo-entity-intel-header">
            <span>📡 关联近期情报 · ${escapeHtml(state.activeEntityFilter)} (近7日事件归组)</span>
            <span class="memo-entity-intel-count">${intelStories.length} 项</span>
          </div>
          <div class="memo-entity-intel-list">
            ${intelStories.map(st => {
              const firstItem = st.items?.[0] || {};
              return `
                <div class="memo-entity-intel-item" data-nav-url="${escapeHtml(firstItem.url || '')}">
                  <div class="memo-entity-intel-row">
                    <span class="ai-score-badge score-${(st.maxScore || 70) >= 78 ? 'high' : 'mid'}">${st.maxScore || 70}分</span>
                    <a href="${escapeHtml(firstItem.url || '#')}" target="_blank" rel="noopener" class="memo-entity-intel-title">${escapeHtml(st.title)} ↗</a>
                    <span class="memo-entity-intel-src">${escapeHtml((st.sources || [])[0] || st.domain || '')}</span>
                  </div>
                  ${firstItem.takeaway ? `<div class="memo-entity-intel-desc">${escapeHtml(firstItem.takeaway)}</div>` : ''}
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
      els.streamContainer.innerHTML = `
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

    els.streamContainer.innerHTML = html;
    els.streamContainer.classList.remove('memos-stream-fade');
    void els.streamContainer.offsetWidth; // Force reflow
    els.streamContainer.classList.add('memos-stream-fade');

    // Attach card event listeners
    els.streamContainer.querySelectorAll('.memo-card').forEach(card => {
      const memoId = card.getAttribute('data-id');
      const memoData = state.memos.find(m => m.id === memoId);
      attachCardListeners(card, memoData);
    });

    setupMemosInfiniteScrollObserver();
  }

  function appendMemosToStream(newMemos) {
    if (!els.streamContainer || !Array.isArray(newMemos) || newMemos.length === 0) return;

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
        els.streamContainer.insertBefore(card, sentinel);
      } else {
        els.streamContainer.appendChild(card);
      }
      const memoId = card.getAttribute('data-id');
      const memoData = state.memos.find(m => m.id === memoId);
      attachCardListeners(card, memoData);
    });

    const currentDisplayedCount = els.streamContainer.querySelectorAll('.memo-card').length;
    updateStreamStats(currentDisplayedCount);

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

  function updateStreamStats(count) {
    if (!els.streamStats) return;
    const intelStories = Array.isArray(state.entityIntelStories) ? state.entityIntelStories : [];
    let pLabel = '全部';
    if (state.activePerspective === 'captures') {
      pLabel = '⚡ 捕获';
    } else if (state.activePerspective === 'thoughts') {
      if (state.subThoughtFilter === 'human') pLabel = '✍️ 人类';
      else if (state.subThoughtFilter === 'ai') pLabel = '🤖 AI代写';
      else pLabel = '💡 思考(全部)';
    }
    els.streamStats.textContent = intelStories.length > 0
      ? `[${pLabel}] 共 ${count} 条 · ${intelStories.length} 条近期情报`
      : `[${pLabel}] 共 ${count} 条闪念`;
  }

  function updateLoadingSentinel(isLoading) {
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

  let memosScrollObserver = null;
  function setupMemosInfiniteScrollObserver() {
    if (memosScrollObserver) {
      memosScrollObserver.disconnect();
      memosScrollObserver = null;
    }
    const sentinel = document.getElementById('memos-scroll-sentinel');
    if (!sentinel || !state.hasMore) return;

    memosScrollObserver = new IntersectionObserver((entries) => {
      const entry = entries[0];
      if (entry && entry.isIntersecting) {
        if (!state.isLoadingMore && state.hasMore) {
          loadMemos(true);
        }
      }
    }, {
      root: null,
      rootMargin: '300px 0px',
      threshold: 0.05
    });

    memosScrollObserver.observe(sentinel);
  }


  function attachCardListeners(card, memoData) {
    if (!card || !memoData) return;
    const memoId = memoData.id;

    // Direct click on memo body to enter inline edit mode (Obsidian paradigm)
    const bodyEl = card.querySelector('.memo-card-body');
    if (bodyEl) {
      bodyEl.setAttribute('title', '点击正文直接编辑闪念 (Esc 退出)');
      bodyEl.addEventListener('click', (e) => {
        const sel = window.getSelection();
        if (sel && sel.toString().trim().length > 0) return;
        if (e.target.closest('a, button, img, input, select, textarea, .memo-tag-pill, .memo-card-cat-badge')) return;
        enterMemoEditMode(card, memoData);
      });
    }

    // Category badge click to filter
    card.querySelectorAll('.memo-card-cat-badge').forEach(badge => {
      badge.addEventListener('click', () => {
        const cat = badge.getAttribute('data-cat');
        if (cat) setCategoryFilter(cat);
      });
    });

    // Tag / Entity pill click to filter
    card.querySelectorAll('.memo-tag-pill').forEach(pill => {
      pill.addEventListener('click', () => {
        const entName = pill.getAttribute('data-entity');
        if (entName) {
          setEntityFilter(entName);
        } else {
          const tag = pill.getAttribute('data-tag');
          setTagFilter(tag);
        }
      });
    });

    // Copy action
    card.querySelector('[data-action="copy"]')?.addEventListener('click', () => {
      navigator.clipboard.writeText(memoData.content).then(() => {
        showToast('已复制到剪贴板');
      });
    });

    // Edit action
    card.querySelector('[data-action="edit"]')?.addEventListener('click', () => {
      enterMemoEditMode(card, memoData);
    });

    // Pin action
    const pinBtn = card.querySelector('[data-action="pin"]');
    pinBtn?.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (pinBtn.disabled) return;
      pinBtn.disabled = true;

      try {
        const res = await fetch(`/api/memos/${memoId}/pin`, { method: 'POST' });
        const d = await res.json();
        if (d.success) {
          const nextPinned = d.pinned !== undefined ? d.pinned : Boolean(d.memo?.pinned);
          showToast(nextPinned ? '已置顶' : '已取消置顶');
          loadMemos();
        } else {
          showToast('置顶操作失败: ' + (d.error || '未知错误'));
          pinBtn.disabled = false;
        }
      } catch (e) {
        console.error(e);
        showToast('置顶操作失败: ' + e.message);
        pinBtn.disabled = false;
      }
    });

    // Delete action
    card.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
      if (!confirm('确定删除此条闪念记录吗？')) return;
      try {
        const res = await fetch(`/api/memos/${memoId}`, { method: 'DELETE' });
        const d = await res.json();
        if (d.success) {
          showToast('已删除');
          loadMemos();
        }
      } catch (e) {
        console.error(e);
      }
    });
  }

  // --- Inline Card Edit Mode (Supports Multi-Category + Tag Autocomplete) ---
  function enterMemoEditMode(card, memo) {
    if (card.querySelector('.memo-inline-editor')) return;

    let editCategories = (memo.category || '')
      .split(/\s*·\s*/)
      .map(c => c.trim())
      .filter(c => c && c !== '随想 / 杂记');
    let editTags = Array.isArray(memo.tags) ? [...memo.tags] : [];
    let editImages = Array.isArray(memo.images) ? [...memo.images] : [];
    const originalHtml = card.innerHTML;
    const candidates = getAllCandidateOptions();
    const datalistId = `inline-datalist-${memo.id}`;

    function renderEditForm() {
      card.innerHTML = `
        <div class="memo-inline-editor">
          <datalist id="${datalistId}">
            ${candidates.allOptions.map(opt => `<option value="${escapeHtml(opt.value)}">${escapeHtml(opt.label)}</option>`).join('')}
          </datalist>
          <div class="inline-edit-header">
            <div class="inline-edit-cat-group" style="flex-wrap:wrap;flex:1;">
              <span class="inline-edit-label">分类/标签:</span>
              ${editCategories.map((cat, idx) => `
                <span class="composer-cat-chip" data-cat-idx="${idx}">
                  <span class="composer-cat-chip-text" title="点击直接修改此分类">📁 ${escapeHtml(cat)}</span>
                  <button type="button" class="composer-cat-chip-del" data-cat-idx="${idx}">&times;</button>
                </span>
              `).join('')}
              ${editTags.map((t, idx) => `
                <span class="composer-cat-chip composer-tag-chip ${t.includes('实体') || t.startsWith('※') ? 'is-entity' : ''}" data-tag-idx="${idx}">
                  <span class="composer-tag-chip-text">🏷️ ${escapeHtml(t)}</span>
                  <button type="button" class="composer-cat-chip-del" data-tag-idx="${idx}">&times;</button>
                </span>
              `).join('')}
              <input type="text" list="${datalistId}" class="inline-edit-cat-input" value="" placeholder="+ 分类/标签 (回车添加)...">
            </div>
            <span class="inline-edit-status">✏️ 正在编辑闪念</span>
          </div>

          <textarea class="inline-edit-textarea" placeholder="编辑闪念内容...">${escapeHtml(memo.content)}</textarea>

          <div class="inline-edit-images-strip ${editImages.length === 0 ? 'hidden' : ''}">
            ${editImages.map((img, idx) => `
              <div class="inline-edit-img-item" data-idx="${idx}">
                <img src="${escapeHtml(img)}" class="inline-edit-img-thumb" onclick="(window.showImageLightbox || window.PulseUtils?.showImageLightbox || window.open)('${escapeHtml(img)}')" title="点击查看大图 (Esc退出)" alt="attachment">
                <button type="button" class="inline-edit-img-del-btn" title="删除图片">&times;</button>
              </div>
            `).join('')}
          </div>

          <div class="inline-edit-footer">
            <span class="inline-edit-tip">💡 支持粘贴图片 · Tab 缩进 · Ctrl+Enter 切换待办/列表 · Ctrl+S 保存 · Esc 取消</span>
            <div class="inline-edit-btn-group">
              <button type="button" class="btn btn-secondary btn-sm inline-edit-cancel-btn">取消</button>
              <button type="button" class="btn btn-primary btn-sm inline-edit-save-btn">💾 保存修改</button>
            </div>
          </div>
        </div>
      `;

      const textarea = card.querySelector('.inline-edit-textarea');
      const catInput = card.querySelector('.inline-edit-cat-input');
      const cancelBtn = card.querySelector('.inline-edit-cancel-btn');
      const saveBtn = card.querySelector('.inline-edit-save-btn');

      if (textarea) {
        textarea.style.height = 'auto';
        textarea.style.height = Math.max(76, textarea.scrollHeight) + 'px';
        textarea.focus();
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);

        textarea.addEventListener('input', () => {
          textarea.style.height = 'auto';
          textarea.style.height = Math.max(76, textarea.scrollHeight) + 'px';
        });

        textarea.addEventListener('paste', async (e) => {
          const items = e.clipboardData?.items;
          if (!items) return;
          for (let i = 0; i < items.length; i++) {
            if (items[i].type.indexOf('image') !== -1) {
              e.preventDefault();
              const file = items[i].getAsFile();
              if (file) {
                const reader = new FileReader();
                reader.onload = async (re) => {
                  try {
                    const res = await fetch('/api/memos/upload', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ dataUrl: re.target.result, filename: file.name || 'inline_paste.png' })
                    });
                    const d = await res.json();
                    if (d.success && d.url) {
                      editImages.push(d.url);
                      renderEditForm();
                      showToast('图片已添加');
                    }
                  } catch (err) {
                    showToast('图片上传失败: ' + err.message);
                  }
                };
                reader.readAsDataURL(file);
              }
              break;
            }
          }
        });

        if (window.PulseUtils?.bindMarkdownEditorKeys) {
          window.PulseUtils.bindMarkdownEditorKeys(textarea);
        }

        textarea.addEventListener('keydown', (e) => {
          if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
            e.preventDefault();
            handleSave();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            handleCancel();
          }
        });
      }

      // Inline chip direct editing in card editor
      card.querySelectorAll('.inline-edit-cat-group .composer-cat-chip:not(.composer-tag-chip) .composer-cat-chip-text').forEach(textSpan => {
        textSpan.addEventListener('click', (e) => {
          e.stopPropagation();
          const chip = textSpan.closest('.composer-cat-chip');
          const idx = parseInt(chip.getAttribute('data-cat-idx') || '-1', 10);
          const currentVal = editCategories[idx];
          if (!currentVal) return;

          chip.classList.add('is-editing');
          chip.innerHTML = `
            <span style="font-size:0.75rem;">📁</span>
            <input type="text" class="composer-cat-chip-inline-input" value="${escapeHtml(currentVal)}">
            <button type="button" class="composer-cat-chip-confirm" title="确认修改 (Enter)">✓</button>
            <button type="button" class="composer-cat-chip-cancel" title="取消 (Esc)">✕</button>
          `;

          const input = chip.querySelector('.composer-cat-chip-inline-input');
          const confirmBtn = chip.querySelector('.composer-cat-chip-confirm');
          const cancelBtn = chip.querySelector('.composer-cat-chip-cancel');

          input.focus();
          input.select();

          let committed = false;
          function commitEdit() {
            if (committed) return;
            committed = true;
            const newVal = input.value.trim().replace(/^#+/, '').replace(/\s*\/\s*/g, ' / ');
            if (newVal) {
              editCategories[idx] = newVal;
            } else {
              editCategories.splice(idx, 1);
            }
            renderEditForm();
          }

          function cancelEdit() {
            if (committed) return;
            committed = true;
            renderEditForm();
          }

          confirmBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            commitEdit();
          });
          cancelBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            cancelEdit();
          });

          input.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
              ev.preventDefault();
              commitEdit();
            } else if (ev.key === 'Escape') {
              ev.preventDefault();
              cancelEdit();
            }
          });

          input.addEventListener('blur', () => {
            setTimeout(() => {
              if (!committed) commitEdit();
            }, 150);
          });
        });
      });

      // Delete category chip in inline editor
      card.querySelectorAll('.inline-edit-cat-group .composer-cat-chip:not(.composer-tag-chip) .composer-cat-chip-del').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const idx = parseInt(btn.getAttribute('data-cat-idx') || '-1', 10);
          if (idx >= 0 && idx < editCategories.length) {
            editCategories.splice(idx, 1);
            renderEditForm();
          }
        });
      });

      // Delete tag chip in inline editor
      card.querySelectorAll('.inline-edit-cat-group .composer-tag-chip .composer-cat-chip-del').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const idx = parseInt(btn.getAttribute('data-tag-idx') || '-1', 10);
          if (idx >= 0 && idx < editTags.length) {
            editTags.splice(idx, 1);
            renderEditForm();
          }
        });
      });

      function addInlineItem(raw) {
        const val = raw.trim();
        if (!val) return;
        if (val.startsWith('※') || val.startsWith('#')) {
          const cleanTag = val.startsWith('※') ? val : `#${val.replace(/^#+/, '').replace(/\s*\/\s*/g, '/')}`;
          if (!editTags.includes(cleanTag)) {
            editTags.push(cleanTag);
          }
        } else if (candidates.categories.includes(val) || val.includes('/')) {
          const cleanCat = val.replace(/^#+/, '').replace(/\s*\/\s*/g, ' / ');
          if (!editCategories.includes(cleanCat)) {
            editCategories.push(cleanCat);
          }
        } else if (candidates.tags.includes('#' + val)) {
          const cleanTag = '#' + val;
          if (!editTags.includes(cleanTag)) {
            editTags.push(cleanTag);
          }
        } else {
          // If already has category, default unlisted custom label to tag (e.g. '美少女')
          if (editCategories.length > 0) {
            const cleanTag = `#${val.replace(/\s*\/\s*/g, '/')}`;
            if (!editTags.includes(cleanTag)) {
              editTags.push(cleanTag);
            }
          } else {
            editCategories.push(val.replace(/\s*\/\s*/g, ' / '));
          }
        }
      }

      if (catInput) {
        catInput.addEventListener('change', () => {
          const val = catInput.value.trim();
          if (val) {
            addInlineItem(val);
            renderEditForm();
          }
        });
        catInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ',' || e.key === '，' || e.key === ' ') {
            e.preventDefault();
            const val = catInput.value.trim().replace(/[,，]+$/, '');
            if (val) {
              addInlineItem(val);
              renderEditForm();
            }
          } else if (e.key === 'Backspace' && !catInput.value) {
            if (editTags.length > 0) {
              const lastTag = editTags.pop();
              renderEditForm();
              const reInput = card.querySelector('.inline-edit-cat-input');
              if (reInput) {
                reInput.value = lastTag;
                reInput.focus();
                reInput.select();
              }
            } else if (editCategories.length > 0) {
              const lastCat = editCategories.pop();
              renderEditForm();
              const reInput = card.querySelector('.inline-edit-cat-input');
              if (reInput) {
                reInput.value = lastCat;
                reInput.focus();
                reInput.select();
              }
            }
          }
        });
      }

      card.querySelectorAll('.inline-edit-img-del-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const wrap = btn.closest('.inline-edit-img-item');
          const idx = parseInt(wrap?.getAttribute('data-idx') || '-1', 10);
          if (idx >= 0 && idx < editImages.length) {
            editImages.splice(idx, 1);
            renderEditForm();
          }
        });
      });

      cancelBtn?.addEventListener('click', handleCancel);

      async function handleSave() {
        const newContent = textarea?.value.trim() || '';
        if (!newContent) {
          showToast('内容不能为空');
          textarea?.focus();
          return;
        }

        const pendingItem = catInput?.value.trim();
        if (pendingItem) {
          addInlineItem(pendingItem);
        }

        const newCategory = editCategories.length > 0
          ? editCategories.join(' · ')
          : '随想 / 杂记';

        // 0ms Instant Local Save (Optimistic UI)
        const optimisticMemo = {
          ...memo,
          content: newContent,
          category: newCategory,
          tags: [...editTags],
          images: [...editImages],
          updatedAt: new Date().toISOString()
        };

        const targetIdx = state.memos.findIndex(m => m.id === memo.id);
        if (targetIdx !== -1) {
          state.memos[targetIdx] = optimisticMemo;
        }

        // Replace card element in-place with zero stream jank
        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = renderSingleMemoCardHtml(optimisticMemo);
        const newCardEl = tempDiv.firstElementChild;
        card.replaceWith(newCardEl);
        attachCardListeners(newCardEl, optimisticMemo);
        showToast('✅ 闪念已保存 (本地0ms)');

        // Background server sync (non-blocking)
        try {
          const res = await fetch(`/api/memos/${memo.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              content: newContent,
              category: newCategory,
              tags: editTags,
              images: editImages
            })
          });

          const data = await res.json();
          if (data.success && data.memo) {
            if (targetIdx !== -1) {
              state.memos[targetIdx] = data.memo;
            }
            const currentCard = document.querySelector(`[data-id="${memo.id}"]`);
            if (currentCard && !currentCard.querySelector('.memo-inline-editor')) {
              tempDiv.innerHTML = renderSingleMemoCardHtml(data.memo);
              const refreshedCard = tempDiv.firstElementChild;
              currentCard.replaceWith(refreshedCard);
              attachCardListeners(refreshedCard, data.memo);
            }
            loadTaxonomy();
            loadEntities();
          } else {
            showToast('⚠️ 服务器保存警告: ' + (data.error || '未知错误'));
          }
        } catch (err) {
          showToast('⚠️ 后台同步异常: ' + err.message);
        }
      }

      function handleCancel() {
        card.innerHTML = originalHtml;
        attachCardListeners(card, memo);
      }

      saveBtn?.addEventListener('click', handleSave);
    }

    renderEditForm();
  }

  // --- Filtering & Searching ---

  function setEntityFilter(name) {
    state.activeEntityFilter = name;
    state.activeTagFilter = null;
    state.activeCategoryFilter = null;
    state.searchQuery = '';
    if (els.searchInput) els.searchInput.value = '';
    renderTaxonomyTree();
    loadMemos();
    showToast(`已筛选实体：${name}`);
  }

  function setTagFilter(tag) {
    state.activeTagFilter = tag;
    state.activeCategoryFilter = null;
    state.activeEntityFilter = null;
    renderTaxonomyTree();
    loadMemos();

    // Locality of Reference: If browsing a category tag and composer is not being actively typed into, adopt it
    if (tag && tag.includes('/') && (!els.contentInput || !els.contentInput.value.trim())) {
      const cleanCat = tag.replace(/^#+/, '').replace(/\s*\/\s*/g, ' / ').trim();
      if (cleanCat && !state.stagedCategories.includes(cleanCat)) {
        state.stagedCategories = [cleanCat];
        persistLocalityCategories();
        renderComposerCategories();
      }
    }
  }

  function setCategoryFilter(cat) {
    state.activeCategoryFilter = cat;
    state.activeTagFilter = null;
    state.activeEntityFilter = null;
    ensureCategoryTreeExpanded(cat);
    renderTaxonomyTree();
    loadMemos();

    // Locality of Reference: If browsing a category and composer is not being actively typed into, adopt it
    if (cat && (!els.contentInput || !els.contentInput.value.trim())) {
      const cleanCat = cat.replace(/^#+/, '').replace(/\s*\/\s*/g, ' / ').trim();
      if (cleanCat && !state.stagedCategories.includes(cleanCat)) {
        state.stagedCategories = [cleanCat];
        persistLocalityCategories();
        renderComposerCategories();
      }
    }
  }

  function clearFilter() {
    state.activeEntityFilter = null;
    state.activeTagFilter = null;
    state.activeCategoryFilter = null;
    state.searchQuery = '';
    if (els.searchInput) els.searchInput.value = '';
    renderTaxonomyTree();
    loadMemos();
  }

  function updateFilterUI() {
    let activeLabel = '';
    if (state.activeEntityFilter) {
      activeLabel = `※ 实体：${state.activeEntityFilter}`;
    } else if (state.activeTagFilter) {
      activeLabel = `🏷️ 标签：${state.activeTagFilter}`;
    } else if (state.activeCategoryFilter) {
      activeLabel = `📁 分类：${state.activeCategoryFilter}`;
    }

    if (activeLabel) {
      els.activeFilterWrap?.classList.remove('hidden');
      if (els.activeFilterText) {
        els.activeFilterText.textContent = activeLabel;
      }
      els.taxFilterAllBtn?.classList.remove('active');
    } else {
      els.activeFilterWrap?.classList.add('hidden');
      els.taxFilterAllBtn?.classList.add('active');
    }
  }

  // --- Composer Multi-Category & Tag Autocomplete Engine ---

  function getAllCandidateOptions() {
    const categoryOptions = new Map();
    const tagOptions = new Map();

    // 1. From 5-Pillar Taxonomy Tree
    const categories = state.taxonomy?.tree?.categories || [];
    for (const cat of categories) {
      const isSpecial = cat.name.includes('标记') || cat.name.includes('属性');
      for (const node of cat.nodes || []) {
        if (isSpecial) {
          const specialTag = `#${node.subCategory}`;
          tagOptions.set(specialTag, { value: specialTag, label: `🏷️ 特别标记 · ${specialTag}`, kind: 'tag' });
          for (const leaf of node.leaves || []) {
            const leafTag = `#${leaf}`;
            tagOptions.set(leafTag, { value: leafTag, label: `🏷️ 特别标记 · ${leafTag}`, kind: 'tag' });
          }
        } else {
          const subPath = `${cat.name} / ${node.subCategory}`;
          categoryOptions.set(subPath, { value: subPath, label: `📁 ${subPath}`, kind: 'category' });
          for (const leaf of node.leaves || []) {
            const leafPath = `${cat.name} / ${node.subCategory} / ${leaf}`;
            categoryOptions.set(leafPath, { value: leafPath, label: `📁 ${leafPath}`, kind: 'category' });
          }
        }
      }
    }

    // Helper to check chapter-like titles
    const isChapterTitle = (s = '') => {
      if (!s) return false;
      const clean = s.trim().replace(/^#+/, '').replace(/^※\s*/, '').trim();
      return /^(第\s*\d+\s*[章回节卷集话]|第\s*[一二三四五六七八九十百千万\d]+\s*[章回节卷集话]|条约（[上中下]）)/i.test(clean);
    };

    // 2. From Historical Memos
    for (const m of state.memos || []) {
      if (m.category) {
        const parts = m.category.split(/\s*·\s*/).map(c => c.trim().replace(/\s*\/\s*/g, ' / ')).filter(Boolean);
        for (const p of parts) {
          const segs = p.split(/\s*\/\s*/);
          if (segs.some(s => isChapterTitle(s))) continue;
          if (p !== '随想 / 杂记' && !categoryOptions.has(p)) {
            categoryOptions.set(p, { value: p, label: `📁 ${p}`, kind: 'category' });
          }
        }
      }
      for (const t of m.tags || []) {
        if (t && !isChapterTitle(t) && !tagOptions.has(t)) {
          tagOptions.set(t, { value: t, label: `🏷️ ${t}`, kind: 'tag' });
        }
      }
    }

    // 3. From Entities Dossier
    if (state.entities) {
      for (const [entCat, list] of Object.entries(state.entities)) {
        for (const ent of list || []) {
          if (!ent.name || isChapterTitle(ent.name)) continue;
          const eTag = `※ ${ent.name}`;
          tagOptions.set(eTag, { value: eTag, label: `※ ${ent.name} (${entCat}${ent.summary ? ' · ' + ent.summary : ''})`, kind: 'tag' });
          if (entCat === '作品与IP') {
            const workCat = `根源 / 动画 / ${ent.name}`;
            if (!categoryOptions.has(workCat) && !Array.from(categoryOptions.keys()).some(k => k.endsWith(`/ ${ent.name}`))) {
              categoryOptions.set(workCat, { value: workCat, label: `📁 ${workCat}`, kind: 'category' });
            }
          }
        }
      }
    }

    const allOptions = [
      ...Array.from(categoryOptions.values()),
      ...Array.from(tagOptions.values())
    ];

    return {
      categories: Array.from(categoryOptions.values()),
      tags: Array.from(tagOptions.values()),
      allOptions
    };
  }

  function isEntRedundantWithStagedCats(entName) {
    if (!entName) return true;
    const cleanEnt = entName.trim().toLowerCase();
    for (const catStr of state.stagedCategories) {
      const parts = catStr.split(/\s*\/\s*/).map(s => s.trim()).filter(Boolean);
      for (const p of parts) {
        const cleanP = p.toLowerCase();
        if (cleanP === cleanEnt) return true;
        if (parts.length >= 3 && cleanP.length >= 4 && cleanEnt.length >= 2 && cleanP.includes(cleanEnt)) {
          return true;
        }
      }
    }
    return false;
  }

  function commitCategoryOrTagInput(rawVal) {
    if (!rawVal || !rawVal.trim()) return;
    const items = rawVal.split(/[·,，;；]+/).map(s => s.trim()).filter(Boolean);

    for (const item of items) {
      if (item.startsWith('※')) {
        const entName = item.includes('/') ? item.split('/').pop().trim() : item.replace(/^※\s*/, '').trim();
        const compactTag = `※ ${entName}`;
        if (entName && !isEntRedundantWithStagedCats(entName) && !state.stagedTags.includes(compactTag)) {
          state.stagedTags.push(compactTag);
        }
        continue;
      }

      const cleanNoHash = item.replace(/^#+/, '').trim();
      const parts = cleanNoHash.split(/\s*[/／]\s*/).filter(Boolean);
      if (parts.length === 0) continue;

      const knownPillars = ['知识', '深思', '根源', '资源', '生活', '冲浪'];
      if (item.startsWith('#')) {
        const tagStr = `#${parts.join('/')}`;
        if (!state.stagedTags.includes(tagStr)) {
          state.stagedTags.push(tagStr);
        }
      } else if (parts.length === 1 && !knownPillars.includes(parts[0])) {
        const tagStr = `#${parts[0]}`;
        if (!state.stagedTags.includes(tagStr)) {
          state.stagedTags.push(tagStr);
        }
      } else {
        const normalizedCat = parts.join(' / ');
        if (!state.stagedCategories.includes(normalizedCat)) {
          state.stagedCategories.push(normalizedCat);
        }
      }
    }

    // Prune any staged entity tags that are now redundant with stagedCategories
    state.stagedTags = state.stagedTags.filter(t => {
      if (t.startsWith('※')) {
        const entName = t.replace(/^※\s*/, '').trim();
        return !isEntRedundantWithStagedCats(entName);
      }
      return true;
    });

    persistLocalityCategories();
    renderComposerCategories();
    renderComposerTags();
  }

  function toggleCategoryOrTagOption(optValue) {
    if (!optValue) return;
    if (optValue.startsWith('※') || optValue.startsWith('#')) {
      const idx = state.stagedTags.indexOf(optValue);
      if (idx >= 0) {
        state.stagedTags.splice(idx, 1);
      } else {
        state.stagedTags.push(optValue);
      }
    } else {
      const cleanCat = optValue.replace(/^#+/, '').replace(/\s*[/／]\s*/g, ' / ').trim();
      const catIdx = state.stagedCategories.indexOf(cleanCat);
      if (catIdx >= 0) {
        state.stagedCategories.splice(catIdx, 1);
      } else {
        state.stagedCategories.push(cleanCat);
      }
      // Prune any entity tag redundant with newly selected category
      state.stagedTags = state.stagedTags.filter(t => {
        if (t.startsWith('※')) {
          const entName = t.replace(/^※\s*/, '').trim();
          return !isEntRedundantWithStagedCats(entName);
        }
        return true;
      });
    }
    persistLocalityCategories();
    renderComposerCategories();
    renderComposerTags();
  }

  function renderComposerCategories() {
    if (!els.catChips) return;
    const hasCats = state.stagedCategories && state.stagedCategories.length > 0;
    const hasTags = state.stagedTags && state.stagedTags.length > 0;

    if (!hasCats && !hasTags) {
      els.catChips.innerHTML = '';
      return;
    }

    let html = '';

    // 1. Render Category Chips
    if (hasCats) {
      html += state.stagedCategories.map((cat, idx) => `
        <span class="composer-cat-chip" data-idx="${idx}" data-kind="cat">
          <span class="composer-cat-chip-text" title="点击或双击直接修改此分类">📁 ${escapeHtml(cat)}</span>
          <button type="button" class="composer-cat-chip-del" data-idx="${idx}" data-kind="cat" title="移除此分类">✕</button>
        </span>
      `).join('');
    }

    // 2. Render Tag Chips right alongside Category Chips in the same multi-select bar!
    if (hasTags) {
      html += state.stagedTags.map((tag, idx) => {
        const isEntity = tag.startsWith('※') || tag.includes('实体');
        const displayLabel = isEntity && tag.includes('/')
          ? `※ ${tag.split('/').pop().trim()}`
          : tag;
        return `
          <span class="composer-cat-chip composer-tag-chip ${isEntity ? 'is-entity' : ''}" data-idx="${idx}" data-kind="tag">
            <span class="composer-cat-chip-text" style="cursor:default;">🏷️ ${escapeHtml(displayLabel)}</span>
            <button type="button" class="composer-cat-chip-del" data-idx="${idx}" data-kind="tag" title="移除此标签">✕</button>
          </span>
        `;
      }).join('');
    }

    els.catChips.innerHTML = html;

    // Click on chip text to turn into inline editable input!
    els.catChips.querySelectorAll('.composer-cat-chip[data-kind="cat"] .composer-cat-chip-text').forEach(textSpan => {
      textSpan.addEventListener('click', (e) => {
        e.stopPropagation();
        const chip = textSpan.closest('.composer-cat-chip');
        const idx = parseInt(chip.getAttribute('data-idx'), 10);
        const currentVal = state.stagedCategories[idx];
        if (!currentVal) return;

        chip.classList.add('is-editing');
        chip.innerHTML = `
          <span style="font-size:0.75rem;">📁</span>
          <input type="text" class="composer-cat-chip-inline-input" value="${escapeHtml(currentVal)}">
          <button type="button" class="composer-cat-chip-confirm" title="确认修改 (Enter)">✓</button>
          <button type="button" class="composer-cat-chip-cancel" title="取消 (Esc)">✕</button>
        `;

        const input = chip.querySelector('.composer-cat-chip-inline-input');
        const confirmBtn = chip.querySelector('.composer-cat-chip-confirm');
        const cancelBtn = chip.querySelector('.composer-cat-chip-cancel');

        input.focus();
        input.select();

        let committed = false;
        function commitEdit() {
          if (committed) return;
          committed = true;
          const newVal = input.value.trim().replace(/^#+/, '').replace(/\s*\/\s*/g, ' / ');
          if (newVal) {
            state.stagedCategories[idx] = newVal;
          } else {
            state.stagedCategories.splice(idx, 1);
          }
          persistLocalityCategories();
          renderComposerCategories();
          renderComposerTags();
          if (!els.catDropdown?.classList.contains('hidden')) {
            renderCategoryDropdown(els.catInput?.value.trim() || '');
          }
        }

        function cancelEdit() {
          if (committed) return;
          committed = true;
          renderComposerCategories();
        }

        confirmBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          commitEdit();
        });

        cancelBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          cancelEdit();
        });

        input.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            commitEdit();
          } else if (ev.key === 'Escape') {
            ev.preventDefault();
            cancelEdit();
          }
        });

        input.addEventListener('blur', () => {
          setTimeout(() => {
            if (!committed) commitEdit();
          }, 150);
        });
      });
    });

    els.catChips.querySelectorAll('.composer-cat-chip-del').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const kind = btn.getAttribute('data-kind');
        const idx = parseInt(btn.getAttribute('data-idx'), 10);
        if (kind === 'cat') {
          state.stagedCategories.splice(idx, 1);
          persistLocalityCategories();
        } else if (kind === 'tag') {
          state.stagedTags.splice(idx, 1);
        }
        renderComposerCategories();
        renderComposerTags();
        if (!els.catDropdown?.classList.contains('hidden')) {
          renderCategoryDropdown(els.catInput?.value.trim() || '');
        }
      });
    });
  }

  let currentDropdownCandidates = [];
  let currentDropdownActiveIndex = -1;

  function updateDropdownHighlight() {
    if (!els.catDropdown) return;
    const items = els.catDropdown.querySelectorAll('.memo-dropdown-item[data-cand-idx]');
    items.forEach(el => {
      const idx = parseInt(el.getAttribute('data-cand-idx'), 10);
      if (idx === currentDropdownActiveIndex) {
        el.classList.add('is-highlighted');
        el.scrollIntoView({ block: 'nearest' });
      } else {
        el.classList.remove('is-highlighted');
      }
    });
  }

  function renderCategoryDropdown(filterText = '') {
    if (!els.catDropdown) return;
    const { categories, tags } = getAllCandidateOptions();
    const rawInput = (filterText || '').trim();
    const isTagExplicit = rawInput.startsWith('#');
    const norm = (s) => (s || '').toLowerCase().replace(/^#+/, '').replace(/\s*[/／]\s*/g, '/').trim();
    const normQ = norm(rawInput);

    const matchedCats = categories.filter(c => !normQ || norm(c.value).includes(normQ) || norm(c.label).includes(normQ));
    const matchedTags = tags.filter(t => !normQ || norm(t.value).includes(normQ) || norm(t.label).includes(normQ));

    currentDropdownCandidates = [];
    currentDropdownActiveIndex = -1;

    let html = `<div class="memo-dropdown-header">✨ 点击或回车选择 · 输入关键字自动匹配</div>`;

    // Principle of Locality: Recommend 3 most recently used categories from historical memos
    if (!normQ) {
      const recentCats = [];
      const seenRecent = new Set();
      for (const m of (state.memos || [])) {
        if (!m.category || m.category === '随想 / 杂记') continue;
        const splitCats = m.category.split(/\s*·\s*/).map(c => c.trim().replace(/\s*[/／]\s*/g, ' / ')).filter(Boolean);
        for (const sc of splitCats) {
          if (!seenRecent.has(sc)) {
            seenRecent.add(sc);
            recentCats.push(sc);
            if (recentCats.length >= 3) break;
          }
        }
        if (recentCats.length >= 3) break;
      }

      if (recentCats.length > 0) {
        html += `<div class="memo-dropdown-group-title">🕒 最近记录 (局部性推荐)</div>`;
        for (const rc of recentCats) {
          const isSelected = state.stagedCategories.includes(rc);
          const candIdx = currentDropdownCandidates.length;
          currentDropdownCandidates.push({ value: rc, kind: 'category' });
          html += `
            <div class="memo-dropdown-item ${isSelected ? 'is-selected' : ''}" data-val="${escapeHtml(rc)}" data-cand-idx="${candIdx}">
              <span>⚡ 📁 ${escapeHtml(rc)}</span>
              <span class="dropdown-check-mark">${isSelected ? '✓ 已选' : '+ 选择'}</span>
            </div>
          `;
        }
      }
    }

    if (matchedCats.length > 0) {
      html += `<div class="memo-dropdown-group-title">📁 体系分类 (支持多选叠加)</div>`;
      for (const c of matchedCats.slice(0, 14)) {
        const isSelected = state.stagedCategories.includes(c.value);
        const candIdx = currentDropdownCandidates.length;
        currentDropdownCandidates.push({ value: c.value, kind: 'category' });
        html += `
          <div class="memo-dropdown-item ${isSelected ? 'is-selected' : ''}" data-val="${escapeHtml(c.value)}" data-cand-idx="${candIdx}">
            <span>${escapeHtml(c.label)}</span>
            <span class="dropdown-check-mark">${isSelected ? '✓ 已选' : '+ 选择'}</span>
          </div>
        `;
      }
    }

    if (matchedTags.length > 0) {
      html += `<div class="memo-dropdown-group-title">🏷️ 关联标签 & 实体索引</div>`;
      for (const t of matchedTags.slice(0, 14)) {
        const isSelected = state.stagedTags.includes(t.value);
        const candIdx = currentDropdownCandidates.length;
        currentDropdownCandidates.push({ value: t.value, kind: 'tag' });
        html += `
          <div class="memo-dropdown-item ${isSelected ? 'is-selected' : ''}" data-val="${escapeHtml(t.value)}" data-cand-idx="${candIdx}">
            <span>${escapeHtml(t.label)}</span>
            <span class="dropdown-check-mark">${isSelected ? '✓ 已选' : '+ 选择'}</span>
          </div>
        `;
      }
    }

    // New custom category or tag options
    const parts = rawInput.replace(/^#+/, '').split(/\s*[/／]\s*/).filter(Boolean);
    if (parts.length > 0 && normQ) {
      const exactCatExists = matchedCats.some(c => norm(c.value) === normQ);
      const exactTagExists = matchedTags.some(t => norm(t.value) === normQ || norm(t.value) === norm(`#${normQ}`));

      if (!exactCatExists || !exactTagExists) {
        const asCatVal = parts.join(' / ');
        const asTagVal = `#${parts.join('/')}`;

        html += `<div class="memo-dropdown-group-title">➕ 新建自定义分类或标签</div>`;

        if (isTagExplicit) {
          if (!exactTagExists) {
            const candIdx = currentDropdownCandidates.length;
            currentDropdownCandidates.push({ value: asTagVal, kind: 'tag' });
            html += `
              <div class="memo-dropdown-item is-create" data-val="${escapeHtml(asTagVal)}" data-cand-idx="${candIdx}">
                <span>➕ 🏷️ 新建标签：<strong>${escapeHtml(asTagVal)}</strong></span>
                <span class="dropdown-item-hint">Enter 或点击添加</span>
              </div>
            `;
          }
        } else {
          if (!exactCatExists) {
            const candIdx = currentDropdownCandidates.length;
            currentDropdownCandidates.push({ value: asCatVal, kind: 'category' });
            html += `
              <div class="memo-dropdown-item is-create" data-val="${escapeHtml(asCatVal)}" data-cand-idx="${candIdx}">
                <span>➕ 📁 新建分类：<strong>${escapeHtml(asCatVal)}</strong></span>
                <span class="dropdown-item-hint">作为多级分类</span>
              </div>
            `;
          }
          if (!exactTagExists) {
            const candIdx = currentDropdownCandidates.length;
            currentDropdownCandidates.push({ value: asTagVal, kind: 'tag' });
            html += `
              <div class="memo-dropdown-item is-create" data-val="${escapeHtml(asTagVal)}" data-cand-idx="${candIdx}">
                <span>➕ 🏷️ 新建标签：<strong>${escapeHtml(asTagVal)}</strong></span>
                <span class="dropdown-item-hint">作为自定义标签</span>
              </div>
            `;
          }
        }
      }
    }

    if (normQ && currentDropdownCandidates.length > 0) {
      currentDropdownActiveIndex = 0;
    }

    els.catDropdown.innerHTML = html;
    els.catDropdown.classList.remove('hidden');

    updateDropdownHighlight();

    els.catDropdown.querySelectorAll('.memo-dropdown-item').forEach(item => {
      item.addEventListener('mouseenter', () => {
        const candIdx = item.getAttribute('data-cand-idx');
        if (candIdx !== null && candIdx !== undefined) {
          currentDropdownActiveIndex = parseInt(candIdx, 10);
          updateDropdownHighlight();
        }
      });
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const val = item.getAttribute('data-val');
        if (val) {
          toggleCategoryOrTagOption(val);
          if (els.catInput && els.catInput.value.trim()) {
            els.catInput.value = '';
          }
          renderCategoryDropdown(els.catInput?.value.trim() || '');
        }
      });
    });
  }

  // Real-Time Content Auto-Matcher as User Types in Composer Textarea
  function liveAutoMatchFromContent(text = '') {
    if (!text || !text.trim()) return;
    const lower = text.toLowerCase();
    let changed = false;

    // 1. Match inline #tags typed in content
    const inlineTags = (text.match(/#[^\s#<\[\]\(\)，。！？；：“”‘’]+/g) || [])
      .filter(t => !t.startsWith('#/') && t.length > 1);
    for (const t of inlineTags) {
      if (!state.stagedTags.includes(t)) {
        state.stagedTags.push(t);
        changed = true;
      }
    }

    // 2. Match Taxonomy leaves & special markers (categories go to stagedCategories only, no duplicate bottom tag)
    const categories = state.taxonomy?.tree?.categories || [];
    for (const cat of categories) {
      const isSpecial = cat.name.includes('标记') || cat.name.includes('属性');
      for (const node of cat.nodes || []) {
        if (isSpecial && node.subCategory && lower.includes(node.subCategory.toLowerCase())) {
          const sTag = `#${node.subCategory}`;
          if (!state.stagedTags.includes(sTag)) {
            state.stagedTags.push(sTag);
            changed = true;
          }
        }
        for (const leaf of node.leaves || []) {
          if (leaf && leaf.length >= 2 && lower.includes(leaf.toLowerCase())) {
            if (isSpecial) {
              const lTag = `#${leaf}`;
              if (!state.stagedTags.includes(lTag)) {
                state.stagedTags.push(lTag);
                changed = true;
              }
            } else {
              const catPath = `${cat.name} / ${node.subCategory} / ${leaf}`;
              if (!state.stagedCategories.includes(catPath)) {
                state.stagedCategories.push(catPath);
                changed = true;
              }
            }
          }
        }
      }
    }

    // 3. Match known Entities in state.entities (compact "※ Name", excluding current category works)
    if (state.entities) {
      for (const [, list] of Object.entries(state.entities)) {
        for (const ent of list || []) {
          if (ent.name && ent.name.length >= 2 && lower.includes(ent.name.toLowerCase())) {
            if (!isEntRedundantWithStagedCats(ent.name)) {
              const eTag = `※ ${ent.name}`;
              if (!state.stagedTags.includes(eTag)) {
                state.stagedTags.push(eTag);
                changed = true;
              }
            }
          }
        }
      }
    }

    if (changed) {
      renderComposerCategories();
      renderComposerTags();
    }
  }

  function renderComposerTags() {
    if (!els.tagsStrip) return;
    // Tags and entities are now unified into the top composer-cat-chips multi-select bar
    els.tagsStrip.classList.add('hidden');
    els.tagsStrip.innerHTML = '';
  }

  function renderComposerImages() {
    if (!els.imagesStrip) return;
    if (state.stagedImages.length === 0) {
      els.imagesStrip.classList.add('hidden');
      els.imagesStrip.innerHTML = '';
      return;
    }

    els.imagesStrip.classList.remove('hidden');
    els.imagesStrip.innerHTML = state.stagedImages.map((imgUrl, idx) => `
      <div class="composer-img-preview" data-idx="${idx}" data-url="${escapeHtml(imgUrl)}" title="点击查看大图 (Esc退出)">
        <img src="${escapeHtml(imgUrl)}" alt="Upload preview">
        <button class="composer-img-remove-btn" data-idx="${idx}" title="移除图片">✕</button>
      </div>
    `).join('');

    // Click preview card to open universal lightbox modal
    els.imagesStrip.querySelectorAll('.composer-img-preview').forEach(card => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('.composer-img-remove-btn')) return;
        const url = card.getAttribute('data-url');
        if (url && (window.showImageLightbox || window.PulseUtils?.showImageLightbox)) {
          (window.showImageLightbox || window.PulseUtils.showImageLightbox)(url);
        }
      });
    });

    els.imagesStrip.querySelectorAll('.composer-img-remove-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = parseInt(btn.getAttribute('data-idx'), 10);
        state.stagedImages.splice(idx, 1);
        renderComposerImages();
      });
    });
  }

  async function handlePasteImage(e) {
    const clipboardData = e.clipboardData || window.clipboardData;
    if (!clipboardData) return;

    let handledImage = false;
    if (clipboardData.items) {
      for (let item of clipboardData.items) {
        if (item.type.indexOf('image') !== -1) {
          e.preventDefault();
          handledImage = true;
          const file = item.getAsFile();
          if (file) {
            await uploadAndStageImage(file);
          }
        }
      }
    }
    if (!handledImage && clipboardData.files && clipboardData.files.length > 0) {
      for (let file of clipboardData.files) {
        if (file.type.startsWith('image/')) {
          e.preventDefault();
          await uploadAndStageImage(file);
        }
      }
    }
  }

  async function handleImageFileInput(e) {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    for (let file of files) {
      await uploadAndStageImage(file);
    }
    e.target.value = '';
  }

  async function uploadAndStageImage(file) {
    showToast('正在上传图片...');
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const dataUrl = event.target.result;
        const res = await fetch('/api/memos/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dataUrl, filename: file.name || 'screenshot.png' })
        });
        const d = await res.json();
        if (d.success && d.url) {
          state.stagedImages.push(d.url);
          renderComposerImages();
          showToast('图片已添加，正在提取文字...');

          // Run local RapidOCR in background to automatically extract and populate text
          try {
            const ocrRes = await fetch('/api/memos/ocr', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ filename: d.filename, url: d.url })
            });
            const ocrData = await ocrRes.json();
            if (ocrData.success && ocrData.fullText) {
              const extractedText = ocrData.fullText.trim();
              if (extractedText) {
                if (els.contentInput) {
                  const currentVal = els.contentInput.value.trim();
                  els.contentInput.value = currentVal ? `${currentVal}\n\n${extractedText}` : extractedText;
                  els.contentInput.dispatchEvent(new Event('input', { bubbles: true }));
                  liveAutoMatchFromContent(els.contentInput.value);
                }
                showToast('已提取图片文字');
              } else {
                showToast('图片已添加');
              }
            } else {
              showToast('图片已添加');
            }
          } catch (ocrErr) {
            console.warn('[Memo Composer OCR Error]:', ocrErr);
            showToast('图片已添加');
          }
        } else {
          showToast('上传失败: ' + (d.error || '未知错误'));
        }
      } catch (err) {
        showToast('上传异常: ' + err.message);
      }
    };
    reader.readAsDataURL(file);
  }

  // AI Auto-Tag Action (Appends to Multi-Category Chips & Tags without wiping user choices)
  async function handleAiAutoTag() {
    const content = els.contentInput?.value.trim() || '';
    if (!content && state.stagedImages.length === 0) {
      showToast('请先输入笔记内容或上传图片');
      return;
    }

    const pendingCatInput = els.catInput?.value.trim();
    if (pendingCatInput) {
      commitCategoryOrTagInput(pendingCatInput);
      els.catInput.value = '';
    }

    const inlineTags = (content.match(/#[^\s#<\[\]\(\)，。！？；：“”‘’]+/g) || [])
      .filter(t => !t.startsWith('#/') && t.length > 1);
    const existingTags = Array.from(new Set([...state.stagedTags, ...inlineTags]));

    if (els.aiTagBtn) {
      els.aiTagBtn.classList.add('loading');
      els.aiBtnText.textContent = '正在打标...';
    }

    try {
      const res = await fetch('/api/memos/ai-tag', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content,
          existingTags,
          images: state.stagedImages
        })
      });
      const data = await res.json();
      if (data.success) {
        if (data.category && data.category !== '随想 / 杂记') {
          commitCategoryOrTagInput(data.category);
        }
        if (Array.isArray(data.tags)) {
          for (const t of data.tags) {
            commitCategoryOrTagInput(t);
          }
        }
        showToast('已完成智能打标');
        loadTaxonomy();
        loadEntities();
      } else {
        showToast('打标失败: ' + (data.error || ''));
      }
    } catch (err) {
      showToast('请求超时: ' + err.message);
    } finally {
      if (els.aiTagBtn) {
        els.aiTagBtn.classList.remove('loading');
        els.aiBtnText.textContent = 'AI 智能打标';
      }
    }
  }

  // Publish Memo
  async function handlePublishMemo() {
    const content = els.contentInput?.value.trim();
    if (!content && state.stagedImages.length === 0) {
      showToast('请输入闪念内容或上传图片');
      return;
    }

    // Commit any text typed in category input box that wasn't Enter-committed yet
    const pendingCat = els.catInput?.value.trim();
    if (pendingCat) {
      commitCategoryOrTagInput(pendingCat);
      els.catInput.value = '';
    }

    // Run synchronous content matcher once more before publishing
    liveAutoMatchFromContent(content);

    const category = state.stagedCategories.length > 0
      ? state.stagedCategories.join(' · ')
      : '随想 / 杂记';

    const inlineTags = (content.match(/#[^\s#<\[\]\(\)，。！？；：“”‘’]+/g) || [])
      .filter(t => !t.startsWith('#/') && t.length > 1);

    // 自动为「创作灵感」等关键分类派生底部标签，保证卡片下方与体系树 100% 同步
    const derivedCategoryTags = [];
    for (const cat of state.stagedCategories) {
      if (cat.includes('创作灵感')) {
        derivedCategoryTags.push('#创作灵感');
        const parts = cat.split(/\s*\/\s*/).map(s => s.trim()).filter(Boolean);
        if (parts.length >= 2) {
          derivedCategoryTags.push(`#创作灵感/${parts[1]}`);
        }
      }
    }

    const combinedTags = Array.from(new Set([...state.stagedTags, ...inlineTags, ...derivedCategoryTags]));

    const inlineImages = (content.match(/!\[.*?\]\((\/api\/memos\/uploads\/[^\s)]+)\)/g) || [])
      .map(m => m.replace(/^!\[.*?\]\(/, '').replace(/\)$/, ''));
    const combinedImages = Array.from(new Set([...state.stagedImages, ...inlineImages]));

    els.publishBtn.disabled = true;
    els.publishBtn.innerHTML = `<span>保存中...</span>`;

    try {
      const res = await fetch('/api/memos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content,
          category,
          tags: combinedTags,
          images: combinedImages,
          sourceRef: state.stagedSourceRef,
          autoTag: false
        })
      });

      const d = await res.json();
      if (d.success) {
        // Reset composer (Principle of Locality: Preserve active categories for consecutive memos!)
        els.contentInput.value = '';
        autoResizeComposer();
        if (els.catInput) els.catInput.value = '';
        persistLocalityCategories();
        state.stagedTags = [];
        state.stagedImages = [];
        state.stagedSourceRef = null;
        renderComposerCategories();
        renderComposerTags();
        renderComposerImages();
        els.catDropdown?.classList.add('hidden');
        els.sourceRefBadge?.classList.add('hidden');
        if (els.composerPreview) els.composerPreview.innerHTML = '';
        if (els.modeWriteBtn) els.modeWriteBtn.click();

        showToast('发布成功');
        loadMemos();
        loadTaxonomy();

        // Silently refresh after 3.5s when background multimodal AI entity & tag extraction completes
        setTimeout(() => {
          loadMemos();
          loadTaxonomy();
          loadEntities();
        }, 3500);
      } else {
        showToast('保存失败: ' + (d.error || '未知错误'));
      }
    } catch (err) {
      showToast('网络错误: ' + err.message);
    } finally {
      els.publishBtn.disabled = false;
      els.publishBtn.innerHTML = `<span>发布闪念</span><span class="btn-icon">🚀</span>`;
    }
  }

  // Save Markdown Taxonomy
  async function handleSaveTaxonomyMd() {
    const md = els.taxMdEditor?.value;
    if (!md || !md.trim()) {
      showToast('内容不能为空');
      return;
    }

    try {
      const res = await fetch('/api/memos/taxonomy', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ markdownDef: md })
      });
      const d = await res.json();
      if (d.success) {
        state.taxonomy = d.taxonomy;
        renderTaxonomyTree();
        showToast('标签体系已更新');
        els.taxMdModal?.classList.add('hidden');
      } else {
        showToast('保存失败: ' + (d.error || ''));
      }
    } catch (err) {
      showToast('网络错误: ' + err.message);
    }
  }

  // --- Public API for Cross-Component Integration ---
  window.MemosHub = {
    openWithIntelligence: function(item) {
      // Switch view to memos
      if (typeof window.switchView === 'function') {
        window.switchView('memos');
      }

      // Pre-fill
      state.stagedSourceRef = {
        title: item.title || '情报项',
        url: item.url || '',
        source: item.source || '前沿情报'
      };

      if (els.sourceRefBadge && els.sourceRefText) {
        els.sourceRefText.textContent = `[${item.source || '情报'}] ${item.title?.slice(0, 20)}...`;
        els.sourceRefBadge.classList.remove('hidden');
      }

      const quoteText = item.snippet || item.takeaway || item.content || '';
      if (els.contentInput) {
        els.contentInput.value = `> ${item.title}\n\n${quoteText ? `*${quoteText}*\n\n` : ''}思考与批注：\n`;
        autoResizeComposer();
        els.contentInput.focus();
      }

      // Trigger AI Auto-tag automatically
      setTimeout(() => {
        handleAiAutoTag();
      }, 300);
    },
    filterByEntity: function(entityName) {
      if (!entityName) return;
      if (typeof window.switchView === 'function') {
        window.switchView('memos');
      }
      switchTaxTab('entities');
      setEntityFilter(entityName);
    },
    refresh: function() {
      loadTaxonomy();
      loadEntities();
      loadMemos();
    }
  };

  // --- Helper Functions ---

  function insertAtCursor(textarea, text) {
    if (!textarea) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const val = textarea.value;
    textarea.value = val.substring(0, start) + text + val.substring(end);
    textarea.selectionStart = textarea.selectionEnd = start + text.length;
    textarea.focus();
  }

  function formatTimestamp(isoStr) {
    if (!isoStr) return '';
    try {
      const d = new Date(isoStr);
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      const hour = String(d.getHours()).padStart(2, '0');
      const min = String(d.getMinutes()).padStart(2, '0');
      const sec = String(d.getSeconds()).padStart(2, '0');
      return `${year}/${month}/${day} ${hour}:${min}:${sec}`;
    } catch (e) {
      return isoStr;
    }
  }

  function formatMemoMarkdown(text = '') {
    if (!text) return '';
    if (window.PulseUtils && typeof window.PulseUtils.renderMarkdown === 'function') {
      return window.PulseUtils.renderMarkdown(text, { highlightTags: true });
    }
    if (typeof window.renderMarkdown === 'function') {
      return window.renderMarkdown(text, { highlightTags: true });
    }
    return escapeHtml(text);
  }


  // Expose MemosHub globally for smooth tab switching & programmatic interaction
  window.MemosHub = {
    refresh: () => {
      loadTaxonomy();
      loadMemos();
    },
    loadMemos,
    setPerspective: (p) => {
      state.activePerspective = p;
      document.querySelectorAll('.perspective-tab-btn').forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-perspective') === p);
      });
      loadMemos();
    },
    focusMemo: async (memoId) => {
      if (!memoId) return;
      let card = els.streamContainer ? els.streamContainer.querySelector(`.memo-card[data-id="${memoId}"]`) : null;
      if (!card) {
        try {
          const res = await fetch(`/api/memos/${encodeURIComponent(memoId)}`);
          const data = await res.json();
          if (data.success && data.memo) {
            const exists = state.memos.some(m => m.id === memoId);
            if (!exists) {
              state.memos.unshift(data.memo);
            }
            renderMemosStream();
            card = els.streamContainer ? els.streamContainer.querySelector(`.memo-card[data-id="${memoId}"]`) : null;
          }
        } catch (err) {
          console.warn('[Memos] focusMemo fetch failed:', err);
        }
      }
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card.classList.remove('memo-card-focus-pulse');
        void card.offsetWidth; // Force reflow
        card.classList.add('memo-card-focus-pulse');
        setTimeout(() => {
          card.classList.remove('memo-card-focus-pulse');
        }, 2500);
      }
    }
  };

  // Run init on DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
