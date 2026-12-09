/**
 * Todos Hub Frontend Controller (行动待办工作台)
 * Implements: Agile Task Checklist + Inline Markdown Thoughts/Notes + Obsidian Alternative
 */

(function() {
  'use strict';

  function getFilterCategoryForDomain(domain) {
    try {
      return localStorage.getItem('pulse_todos_filter_category_' + domain) || 'all';
    } catch (e) {
      return 'all';
    }
  }

  function setFilterCategoryForDomain(domain, cat) {
    try {
      localStorage.setItem('pulse_todos_filter_category_' + domain, cat || 'all');
    } catch (e) {}
  }

  const initialDomain = (function() {
    try {
      const saved = localStorage.getItem('pulse_todos_active_domain');
      return (saved === 'life' || saved === 'work') ? saved : 'work';
    } catch (e) {
      return 'work';
    }
  })();

  const state = {
    domain: initialDomain,
    todos: [],
    stats: {
      total: 0,
      active: 0,
      in_progress: 0,
      todo: 0,
      done: 0,
      p0_count: 0,
      completion_rate: 0
    },
    categories: [],
    filterStatus: 'active', // 'active' | 'in_progress' | 'todo' | 'done' | 'all'
    filterPriority: 'all',  // 'all' | 'p0' | 'p1' | 'p2' | 'p3'
    filterCategory: getFilterCategoryForDomain(initialDomain),  // 'all' | categoryName
    searchQuery: '',
    expandedCards: new Set(),
    editingCardId: null,
    isComposerMdOpen: false,
    isLoading: false,
    viewMode: localStorage.getItem('todos_view_mode') || 'stream'
  };

  // DOM Cache
  const els = {
    viewContainer: document.getElementById('view-todos-container'),
    navCountDot: document.getElementById('nav-todos-count-dot'),

    // Sidebar elements
    countActive: document.getElementById('todos-count-active'),
    countInProgress: document.getElementById('todos-count-in_progress'),
    countTodo: document.getElementById('todos-count-todo'),
    countDone: document.getElementById('todos-count-done'),
    pFilterBtns: document.querySelectorAll('.todos-p-filter-btn'),
    catChipsWrap: document.getElementById('todos-cat-chips-wrap'),
    progressPercent: document.getElementById('todos-progress-percent'),
    progressBarFill: document.getElementById('todos-progress-bar-fill'),
    progressRatio: document.getElementById('todos-progress-ratio'),
    progressP0: document.getElementById('todos-progress-p0'),

    // Composer elements
    inputTitle: document.getElementById('todo-input-title'),
    inputPriority: document.getElementById('todo-input-priority'),
    inputCategory: document.getElementById('todo-input-category'),
    catAutocompleteWrap: document.getElementById('todo-cat-autocomplete-wrap'),
    catDropdown: document.getElementById('todo-cat-dropdown'),
    inputMd: document.getElementById('todo-input-md'),
    submitBtn: document.getElementById('todo-submit-btn'),
    composerExpandBtn: document.getElementById('todo-composer-expand-btn'),
    composerMdWrap: document.getElementById('todo-composer-md-wrap'),
    composerUploadBtn: document.getElementById('todo-composer-upload-btn'),
    composerWechatBtn: document.getElementById('todo-composer-wechat-btn'),
    composerFileInput: document.getElementById('todo-composer-file-input'),

    // Stream elements
    searchInput: document.getElementById('todo-search-input'),
    filterStats: document.getElementById('todos-filter-stats'),
    cardsContainer: document.getElementById('todos-cards-container'),
    viewSwitcher: document.getElementById('todos-view-switcher'),
    viewBtns: document.querySelectorAll('.todos-view-btn')
  };

  /**
   * Fetch todos and stats from backend (with instant localStorage cache hydration)
   */
  /**
   * Update active state of segmented switcher buttons
   */
  function updateDomainSwitcherUI() {
    const btns = document.querySelectorAll('.todos-domain-tab-btn');
    btns.forEach(btn => {
      const isActive = btn.dataset.domain === state.domain;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
  }

  /**
   * Update dual-domain badges (#todos-domain-badge-work, #todos-domain-badge-life)
   */
  async function updateDomainBadges() {
    try {
      const res = await fetch('/api/todos/stats/all-domains');
      if (!res.ok) return;
      const data = await res.json();
      if (data.success && data.stats) {
        const workCount = data.stats.work?.active ?? 0;
        const lifeCount = data.stats.life?.active ?? 0;

        const badgeWork = document.getElementById('todos-domain-badge-work');
        const badgeLife = document.getElementById('todos-domain-badge-life');
        if (badgeWork) {
          badgeWork.textContent = String(workCount);
          badgeWork.classList.toggle('has-count', workCount > 0);
        }
        if (badgeLife) {
          badgeLife.textContent = String(lifeCount);
          badgeLife.classList.toggle('has-count', lifeCount > 0);
        }
      }
    } catch (err) {
      console.warn('[TodosHub updateDomainBadges Warning]:', err);
    }
  }

  /**
   * Update header, placeholders and typography based on current active domain
   */
  function updateDomainUI() {
    const isLife = state.domain === 'life';
    const domainTitle = document.getElementById('todos-domain-title');
    const domainSubtitle = document.getElementById('todos-domain-subtitle');
    if (domainTitle) {
      domainTitle.textContent = isLife ? '🌿 生活待办空间' : '💼 工作待办工作台';
    }
    if (domainSubtitle) {
      domainSubtitle.textContent = isLife ? '给想玩的、想看的、想体验的美好事物留个位置' : '专注高优行动闭环与深度任务推进';
    }
    if (els.inputTitle) {
      els.inputTitle.placeholder = isLife
        ? '🌿 记录生活心愿、体验清单或日常活动... (按 Enter 秒级创建)'
        : '⚡ 记录当前工作待办或行动计划... (按 Enter 秒级创建)';
    }
    if (els.inputCategory) {
      els.inputCategory.placeholder = isLife ? '分类 (如: 日常体验)' : '分类 (如: 考研备考)';
    }
    updateDomainSwitcherUI();
  }

  /**
   * Public domain switcher: work <-> life
   */
  function setDomain(domain) {
    const d = domain === 'life' ? 'life' : 'work';
    const changed = state.domain !== d;
    state.domain = d;

    try {
      localStorage.setItem('pulse_todos_active_domain', d);
    } catch (e) {}

    // Load domain-isolated category filter
    state.filterCategory = getFilterCategoryForDomain(d);

    // Reset expanded and editing states
    state.expandedCards.clear();
    state.editingCardId = null;

    // Update UI headers, switcher active state & placeholders
    updateDomainUI();

    // Reset sticky category input for this domain
    initCategoryLocality();

    // Instant hydration from domain cache
    try {
      const cached = localStorage.getItem('pulse_cached_todos_' + state.domain);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && Array.isArray(parsed.todos)) {
          if (state.filterCategory && state.filterCategory !== 'all') {
            state.todos = parsed.todos.filter(t => t.category === state.filterCategory);
          } else {
            state.todos = parsed.todos;
          }
          if (parsed.stats) state.stats = parsed.stats;
          renderTodos();
          renderSidebarStats();
        }
      } else if (changed && els.cardsContainer) {
        els.cardsContainer.innerHTML = '<div class="loading-placeholder">正在载入' + (state.domain === 'life' ? '生活待办' : '工作待办') + '...</div>';
      }
    } catch (e) {}

    fetchTodos();
    fetchCategories();
    updateDomainBadges();
  }

  /**
   * Fetch todos and stats from backend (strictly filtered by domain)
   */
  async function fetchTodos() {
    if (!els.cardsContainer) return;
    state.isLoading = true;

    try {
      const params = new URLSearchParams();
      if (state.filterStatus) params.set('status', state.filterStatus);
      if (state.filterPriority && state.filterPriority !== 'all') params.set('priority', state.filterPriority);
      if (state.filterCategory && state.filterCategory !== 'all') params.set('category', state.filterCategory);
      if (state.searchQuery && state.searchQuery.trim()) params.set('search', state.searchQuery.trim());
      params.set('domain', state.domain || 'work');
      params.set('limit', '100');

      const res = await fetch(`/api/todos?${params.toString()}`);
      const data = await res.json();

      if (data.success) {
        state.todos = data.todos || [];
        if (data.stats) state.stats = data.stats;
        try {
          localStorage.setItem('pulse_cached_todos_' + state.domain, JSON.stringify({
            todos: state.todos,
            stats: state.stats
          }));
        } catch (e) {}
        renderTodos();
        renderSidebarStats();
        renderCategoryChips();
        updateDomainBadges();
        updateNavBadge();
        if (els.inputCategory && !els.inputCategory.value.trim()) {
          initCategoryLocality();
        }
        if (window.updateNavTodoBadges) {
          window.updateNavTodoBadges();
        }
      }
    } catch (err) {
      console.error('[TodosHub Fetch Error]:', err);
      if (els.cardsContainer && state.todos.length === 0) {
        els.cardsContainer.innerHTML = `<div class="banner banner-error" style="margin:10px 0;">同步待办列表失败: ${escapeHtml(err.message)}</div>`;
      }
    } finally {
      state.isLoading = false;
    }
  }

  /**
   * Fetch category breakdown strictly isolated by domain
   */
  async function fetchCategories() {
    try {
      const res = await fetch(`/api/todos/categories?domain=${encodeURIComponent(state.domain || 'work')}`);
      const data = await res.json();
      if (data.success) {
        state.categories = data.categories || [];
        if (state.filterCategory !== 'all' && state.categories.length > 0) {
          const exists = state.categories.some(c => c.name === state.filterCategory);
          if (!exists) {
            state.filterCategory = 'all';
            setFilterCategoryForDomain(state.domain, 'all');
            fetchTodos();
          }
        }
        renderCategoryChips();
      }
    } catch (err) {
      console.error('[TodosHub Categories Error]:', err);
    }
  }

  /**
   * Update top navigation badge
   */
  function updateNavBadge() {
    if (typeof window.updateNavTodoBadges === 'function') {
      window.updateNavTodoBadges();
    }
  }

  /**
   * Render sidebar counters and progress bar
   */
  function renderSidebarStats() {
    const s = state.stats;
    if (els.countActive) els.countActive.textContent = s.active;
    if (els.countInProgress) els.countInProgress.textContent = s.in_progress;
    if (els.countTodo) els.countTodo.textContent = s.todo;
    if (els.countDone) els.countDone.textContent = s.done;

    if (els.progressPercent) els.progressPercent.textContent = `${s.completion_rate}%`;
    if (els.progressBarFill) els.progressBarFill.style.width = `${s.completion_rate}%`;
    if (els.progressRatio) els.progressRatio.textContent = `${s.done} / ${s.total} 项已闭环`;
    if (els.progressP0) els.progressP0.textContent = `P0 紧急: ${s.p0_count}`;

    if (els.filterStats) {
      const shownCount = state.todos.length;
      let label = `共 ${shownCount} 项待办`;
      if (s.in_progress > 0) label += ` · ${s.in_progress} 项进行中 🔥`;
      els.filterStats.textContent = label;
    }
  }

  /**
   * Render category filter chips in left sidebar
   */
  function renderCategoryChips() {
    if (!els.catChipsWrap) return;

    let html = `<button class="todos-cat-chip ${state.filterCategory === 'all' ? 'active' : ''}" data-cat="all">全部分类 (${state.stats.total || 0})</button>`;

    let activeCatFound = state.filterCategory === 'all';

    for (const cat of state.categories) {
      const isActive = state.filterCategory === cat.name;
      if (isActive) activeCatFound = true;
      html += `
        <button class="todos-cat-chip ${isActive ? 'active' : ''}" data-cat="${escapeHtml(cat.name)}">
          ${escapeHtml(cat.name)} (${cat.activeCount}/${cat.total})
        </button>
      `;
    }

    if (!activeCatFound && state.filterCategory && state.filterCategory !== 'all') {
      html += `
        <button class="todos-cat-chip active" data-cat="${escapeHtml(state.filterCategory)}">
          ${escapeHtml(state.filterCategory)}
        </button>
      `;
    }

    els.catChipsWrap.innerHTML = html;
  }

  // Category Autocomplete State
  let currentTodoCandidates = [];
  let currentTodoActiveIndex = -1;

  /**
   * Principle of Locality: Get last used category from localStorage or newest todo (domain-isolated)
   */
  function getLastCategory() {
    if (state.filterCategory && state.filterCategory !== 'all') {
      return state.filterCategory;
    }
    const defaultCat = state.domain === 'life' ? '日常体验' : '综合';
    try {
      const stored = localStorage.getItem('pulse_todos_last_category_' + state.domain);
      if (stored && stored.trim()) return stored.trim();
    } catch (e) {}
    if (state.todos && state.todos.length > 0) {
      const firstCat = state.todos.find(t => t.category && t.category.trim())?.category;
      if (firstCat && firstCat.trim()) return firstCat.trim();
    }
    return defaultCat;
  }

  /**
   * Save last used category to localStorage and sync input (domain-isolated)
   */
  function setLastCategory(cat) {
    const defaultCat = state.domain === 'life' ? '日常体验' : '综合';
    const val = (cat || '').trim() || defaultCat;
    try {
      localStorage.setItem('pulse_todos_last_category_' + state.domain, val);
    } catch (e) {}
    if (els.inputCategory) {
      els.inputCategory.value = val;
    }
  }

  function initCategoryLocality() {
    if (els.inputCategory) {
      els.inputCategory.value = getLastCategory();
    }
  }

  /**
   * Aggregate all available categories with task counts and recency (domain-isolated)
   */
  function getAllTodoCategories() {
    const recents = [];
    const seenRecent = new Set();
    const counts = {};

    // 1. Traverse state.todos (already domain-isolated)
    if (Array.isArray(state.todos)) {
      for (const t of state.todos) {
        const cat = (t.category || '').trim();
        if (!cat) continue;
        counts[cat] = (counts[cat] || 0) + 1;
        if (!seenRecent.has(cat)) {
          seenRecent.add(cat);
          recents.push(cat);
        }
      }
    }

    // 2. Traverse state.categories from backend (already domain-isolated)
    if (Array.isArray(state.categories)) {
      for (const c of state.categories) {
        const name = (c.name || '').trim();
        if (!name) continue;
        if (!seenRecent.has(name)) {
          seenRecent.add(name);
        }
        if (typeof c.count === 'number') {
          counts[name] = Math.max(counts[name] || 0, c.count);
        }
      }
    }

    // 3. Ensure last stored category is included in recents at top
    const last = getLastCategory();
    if (last && !seenRecent.has(last)) {
      seenRecent.add(last);
      recents.unshift(last);
    }

    const defaultCat = state.domain === 'life' ? '日常体验' : '综合';
    if (seenRecent.size === 0) {
      seenRecent.add(defaultCat);
      recents.push(defaultCat);
    }

    const allList = Array.from(seenRecent);
    return { recents, allList, counts };
  }

  function hideTodoCategoryDropdown() {
    if (els.catDropdown) {
      els.catDropdown.classList.add('hidden');
    }
    currentTodoCandidates = [];
    currentTodoActiveIndex = -1;
  }

  function updateTodoDropdownHighlight() {
    if (!els.catDropdown) return;
    const items = els.catDropdown.querySelectorAll('.todo-dropdown-item');
    items.forEach((item, idx) => {
      if (idx === currentTodoActiveIndex) {
        item.classList.add('is-highlighted');
        item.scrollIntoView({ block: 'nearest' });
      } else {
        item.classList.remove('is-highlighted');
      }
    });
  }

  function renderTodoCategoryDropdown(filterText = '') {
    if (!els.catDropdown) return;
    const { recents, allList, counts } = getAllTodoCategories();
    const q = (filterText || '').trim().toLowerCase();
    const currentVal = els.inputCategory ? els.inputCategory.value.trim() : '';

    currentTodoCandidates = [];
    currentTodoActiveIndex = -1;

    let html = `<div class="todo-dropdown-header">✨ 方向键/回车或点击选择 · 局部性记忆</div>`;

    if (!q) {
      // 1. Recents Group (Principle of Locality)
      if (recents.length > 0) {
        html += `<div class="todo-dropdown-group-title">🕒 最近使用 (局部性推荐)</div>`;
        for (const rc of recents.slice(0, 4)) {
          const candIdx = currentTodoCandidates.length;
          const isSelected = rc === currentVal;
          if (isSelected && currentTodoActiveIndex === -1) currentTodoActiveIndex = candIdx;
          currentTodoCandidates.push({ value: rc });
          html += `
            <div class="todo-dropdown-item ${isSelected ? 'is-selected' : ''}" data-val="${escapeHtml(rc)}" data-cand-idx="${candIdx}">
              <div class="todo-dropdown-item-left">
                <span>⚡ 📁 ${escapeHtml(rc)}</span>
              </div>
              <span class="todo-dropdown-badge">${counts[rc] || 1} 项</span>
            </div>
          `;
        }
      }

      // 2. All Categories Group
      const otherList = allList.filter(c => !recents.slice(0, 4).includes(c));
      if (otherList.length > 0) {
        html += `<div class="todo-dropdown-group-title">📁 所有分类</div>`;
        for (const cat of otherList) {
          const candIdx = currentTodoCandidates.length;
          const isSelected = cat === currentVal;
          if (isSelected && currentTodoActiveIndex === -1) currentTodoActiveIndex = candIdx;
          currentTodoCandidates.push({ value: cat });
          html += `
            <div class="todo-dropdown-item ${isSelected ? 'is-selected' : ''}" data-val="${escapeHtml(cat)}" data-cand-idx="${candIdx}">
              <div class="todo-dropdown-item-left">
                <span>📁 ${escapeHtml(cat)}</span>
              </div>
              <span class="todo-dropdown-badge">${counts[cat] || 0} 项</span>
            </div>
          `;
        }
      }
    } else {
      // User is typing a filter query
      const matched = allList.filter(c => c.toLowerCase().includes(q));
      if (matched.length > 0) {
        html += `<div class="todo-dropdown-group-title">🔍 匹配已有分类</div>`;
        for (const cat of matched) {
          const candIdx = currentTodoCandidates.length;
          const isSelected = cat.toLowerCase() === q;
          if (isSelected && currentTodoActiveIndex === -1) currentTodoActiveIndex = candIdx;
          currentTodoCandidates.push({ value: cat });
          html += `
            <div class="todo-dropdown-item ${isSelected ? 'is-selected' : ''}" data-val="${escapeHtml(cat)}" data-cand-idx="${candIdx}">
              <div class="todo-dropdown-item-left">
                <span>📁 ${escapeHtml(cat)}</span>
              </div>
              <span class="todo-dropdown-badge">${counts[cat] || 0} 项</span>
            </div>
          `;
        }
        if (currentTodoActiveIndex === -1 && currentTodoCandidates.length > 0) {
          currentTodoActiveIndex = 0;
        }
      }

      // If typed string doesn't exactly match any existing category, offer to create it
      const hasExactMatch = allList.some(c => c.toLowerCase() === q);
      if (!hasExactMatch && filterText.trim()) {
        const newCat = filterText.trim();
        const candIdx = currentTodoCandidates.length;
        if (currentTodoActiveIndex === -1) currentTodoActiveIndex = candIdx;
        currentTodoCandidates.push({ value: newCat, isNew: true });
        html += `
          <div class="todo-dropdown-item todo-dropdown-item-new" data-val="${escapeHtml(newCat)}" data-cand-idx="${candIdx}">
            <div class="todo-dropdown-item-left">
              <span>✨ <b>使用新分类:</b> "${escapeHtml(newCat)}"</span>
            </div>
            <span class="todo-dropdown-badge" style="background: rgba(189, 147, 249, 0.25); color: #bd93f9;">新分类</span>
          </div>
        `;
      }
    }

    if (currentTodoCandidates.length === 0) {
      html += `<div style="padding: 10px; font-size: 0.76rem; color: #64748b; text-align: center;">暂无匹配分类，直接回车即可创建</div>`;
    }

    els.catDropdown.innerHTML = html;
    els.catDropdown.classList.remove('hidden');

    if (currentTodoActiveIndex < 0 && currentTodoCandidates.length > 0) {
      currentTodoActiveIndex = 0;
    }
    updateTodoDropdownHighlight();
  }

  function selectTodoCategory(val) {
    const defaultCat = state.domain === 'life' ? '日常体验' : '综合';
    const cleanVal = (val || '').trim() || defaultCat;
    if (els.inputCategory) {
      els.inputCategory.value = cleanVal;
    }
    setLastCategory(cleanVal);
    hideTodoCategoryDropdown();
  }

  /**
   * Render todo cards list (supports Stream & Kanban views)
   */
  function renderTodos() {
    if (!els.cardsContainer) return;

    // Update view switcher buttons active class
    const viewBtns = document.querySelectorAll('.todos-view-btn');
    if (viewBtns) {
      viewBtns.forEach(btn => {
        if (btn.getAttribute('data-view') === state.viewMode) {
          btn.classList.add('active');
        } else {
          btn.classList.remove('active');
        }
      });
    }

    if (state.todos.length === 0) {
      els.cardsContainer.className = 'todos-cards-list';
      els.cardsContainer.innerHTML = `
        <div style="text-align: center; padding: 48px 16px; background: rgba(15, 23, 42, 0.4); border: 1px dashed rgba(255, 255, 255, 0.1); border-radius: 12px; color: #94a3b8;">
          <div style="font-size: 2.2rem; margin-bottom: 10px;">✨</div>
          <div style="font-size: 0.95rem; font-weight: 600; color: #e2e8f0; margin-bottom: 4px;">当前无待办事项</div>
          <div style="font-size: 0.8rem; color: #64748b;">可以在上方快速敲击标题创建新任务，或切换左侧筛选视角。</div>
        </div>
      `;
      return;
    }

    if (state.viewMode === 'kanban') {
      renderKanbanView();
    } else {
      renderStreamView();
    }

    initDragAndDrop();
  }

  function renderStreamView() {
    els.cardsContainer.className = 'todos-cards-list view-stream';
    const html = state.todos.map(todo => renderSingleCard(todo)).join('');
    els.cardsContainer.innerHTML = html;
  }

  function renderKanbanView() {
    els.cardsContainer.className = 'todos-kanban-board';

    const cols = [
      { id: 'todo', title: '📥 待办队列', status: 'todo' },
      { id: 'in_progress', title: '🔥 正在攻坚', status: 'in_progress' },
      { id: 'done', title: '✓ 已完成', status: 'done' }
    ];

    let html = '';
    for (const col of cols) {
      const colTodos = state.todos.filter(t => t.status === col.status);
      html += `
        <div class="kanban-column" data-kanban-status="${col.status}">
          <div class="kanban-column-header">
            <div class="kanban-column-title-wrap">
              <span>${col.title}</span>
              <span class="kanban-column-count">${colTodos.length}</span>
            </div>
            <button type="button" class="btn btn-secondary btn-xs" onclick="window.quickAddKanbanTodo('${col.status}')" title="快速添加此状态任务">+ 添加</button>
          </div>
          <div class="kanban-column-cards" data-kanban-drop-zone="${col.status}">
            ${colTodos.map(todo => renderSingleCard(todo)).join('')}
          </div>
        </div>
      `;
    }

    els.cardsContainer.innerHTML = html;
  }

  /**
   * Universal Drag & Drop and Fractional Reorder
   */
  let draggedCardId = null;
  let placeholderEl = null;

  function initDragAndDrop() {
    const cards = els.cardsContainer.querySelectorAll('.todo-card:not(.is-editing)');
    
    cards.forEach(card => {
      card.setAttribute('draggable', 'true');

      card.ondragstart = (e) => {
        // Prevent drag on input, textarea, button or expanded Markdown content
        if (e.target.closest('input, textarea, select, button, .todo-rendered-md, a')) {
          e.preventDefault();
          return;
        }

        draggedCardId = card.getAttribute('data-card-id');
        card.classList.add('is-dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', draggedCardId);

        if (!placeholderEl) {
          placeholderEl = document.createElement('div');
          placeholderEl.className = 'todo-drop-placeholder';
        }
      };

      card.ondragend = () => {
        card.classList.remove('is-dragging');
        if (placeholderEl && placeholderEl.parentNode) {
          placeholderEl.parentNode.removeChild(placeholderEl);
        }
        draggedCardId = null;
        document.querySelectorAll('.kanban-column').forEach(c => c.classList.remove('is-drag-over'));
      };
    });

    // Delegate dragover on cardsContainer
    els.cardsContainer.ondragover = (e) => {
      e.preventDefault();
      if (!draggedCardId || !placeholderEl) return;
      e.dataTransfer.dropEffect = 'move';

      const targetCard = e.target.closest('.todo-card:not(.is-dragging)');
      const dropZone = e.target.closest('[data-kanban-drop-zone]') || els.cardsContainer;

      if (targetCard && targetCard.parentNode) {
        const rect = targetCard.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        if (e.clientY < midY) {
          targetCard.parentNode.insertBefore(placeholderEl, targetCard);
        } else {
          targetCard.parentNode.insertBefore(placeholderEl, targetCard.nextSibling);
        }
      } else if (dropZone) {
        if (!dropZone.contains(placeholderEl)) {
          dropZone.appendChild(placeholderEl);
        }
      }
    };

    els.cardsContainer.ondrop = async (e) => {
      e.preventDefault();
      if (!draggedCardId || !placeholderEl || !placeholderEl.parentNode) return;

      const newContainer = placeholderEl.parentNode;
      const targetStatus = newContainer.getAttribute('data-kanban-drop-zone') || null;

      let targetId = null;
      let position = 'before';

      const nextCard = placeholderEl.nextElementSibling;
      const prevCard = placeholderEl.previousElementSibling;

      if (nextCard && nextCard.classList.contains('todo-card') && !nextCard.classList.contains('is-dragging')) {
        targetId = nextCard.getAttribute('data-card-id');
        position = 'before';
      } else if (prevCard && prevCard.classList.contains('todo-card') && !prevCard.classList.contains('is-dragging')) {
        targetId = prevCard.getAttribute('data-card-id');
        position = 'after';
      }

      const movingId = draggedCardId;
      const statusToApply = targetStatus || undefined;

      // Clean up placeholder immediately
      if (placeholderEl && placeholderEl.parentNode) {
        placeholderEl.parentNode.removeChild(placeholderEl);
      }

      try {
        const res = await fetch(`/api/todos/${movingId}/reorder`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targetId,
            position,
            newStatus: statusToApply
          })
        });
        const data = await res.json();
        if (data.success) {
          await fetchTodos();
        }
      } catch (err) {
        console.error('[Reorder Error]:', err);
        await fetchTodos();
      }
    };
  }

  /**
   * Compute indentation spaces and nesting level (2 spaces or 1 tab = 1 level)
   */
  function getIndentSpaces(rawIndent = '') {
    return (rawIndent || '').replace(/\t/g, '  ').length;
  }

  function getIndentLevel(rawIndent = '') {
    return Math.min(6, Math.floor(getIndentSpaces(rawIndent) / 2));
  }

  /**
   * Extract subtask checklist statistics from Markdown content
   */
  function extractSubtaskStats(mdText = '') {
    if (!mdText) return { total: 0, done: 0, inProgress: 0, percent: 0 };
    const lines = mdText.split('\n');
    let inCode = false;
    let total = 0;
    let done = 0;
    let inProgress = 0;

    for (const line of lines) {
      if (line.trim().startsWith('```')) {
        inCode = !inCode;
        continue;
      }
      if (inCode) continue;
      const m = line.match(/^(\s*)[-*+]\s*\[([ xX/\-])\]\s*(.*)$/);
      if (m) {
        const marker = m[2].toLowerCase();
        if (marker === '-') continue; // Canceled item excluded from denominator
        total++;
        if (marker === 'x') done++;
        else if (marker === '/') inProgress++;
      }
    }

    const percent = total > 0 ? Math.round((done / total) * 100) : 0;
    return { total, done, inProgress, percent };
  }

  /**
   * Extract clean plain-text preview snippet (first line or first sentence)
   */
  function extractPreviewSnippet(mdText = '', maxLen = 85) {
    if (!mdText) return '';
    const lines = mdText
      .split('\n')
      .map(line => line.trim())
      .filter(line => line && !/^(?:---+|\*\*\*+|___+)$/.test(line) && !line.startsWith('```') && !line.startsWith('<details') && !line.startsWith('</details>'));

    if (lines.length === 0) return '';

    // Take the first non-empty meaningful sentence/line
    let firstLine = lines[0]
      .replace(/<summary>([\s\S]*?)<\/summary>/gi, '$1')
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s*(?:\[![^\]]+\][-+]?\s*)?/, '')
      .replace(/^[-*+]\s*\[[ xX/\-]\]\s*/, '▫ ')
      .replace(/^[-*+]\s+/, '• ')
      .replace(/\*\*(.*?)\*\*/g, '$1')
      .replace(/~~(.*?)~~/g, '$1')
      .replace(/==(.*?)==/g, '$1')
      .replace(/\*(.*?)\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .trim();

    if (!firstLine) return '';
    if (firstLine.length <= maxLen) return firstLine;
    return firstLine.slice(0, maxLen) + '...';
  }

  /**
   * Render single card HTML
   */
  function renderSingleCard(todo) {
    const isDone = todo.status === 'done';
    const isInProgress = todo.status === 'in_progress';
    const isExpanded = state.expandedCards.has(todo.id);
    const isEditing = state.editingCardId === todo.id;
    const hasMd = Boolean(todo.content_md && todo.content_md.trim());
    const subStats = hasMd ? extractSubtaskStats(todo.content_md) : { total: 0, done: 0, percent: 0 };

    // Priority display
    const pMap = {
      p0: { label: '🔴 P0 紧急', cls: 'todo-badge-p0' },
      p1: { label: '🟡 P1 核心', cls: 'todo-badge-p1' },
      p2: { label: '🔵 P2 常规', cls: 'todo-badge-p2' },
      p3: { label: '⚪ P3 备忘', cls: 'todo-badge-p3' }
    };
    const pInfo = pMap[todo.priority] || pMap.p1;

    // Status pill
    let statusBadgeHtml = '';
    if (isDone) {
      statusBadgeHtml = `<span class="todo-badge todo-badge-status done" data-action="cycle-status" data-id="${todo.id}" title="点击切回待办">✓ 已完成</span>`;
    } else if (isInProgress) {
      statusBadgeHtml = `<span class="todo-badge todo-badge-status in_progress" data-action="cycle-status" data-id="${todo.id}" title="点击退回待办">🔥 进行中</span>`;
    } else {
      statusBadgeHtml = `<span class="todo-badge todo-badge-status" data-action="cycle-status" data-id="${todo.id}" title="点击推进为进行中">待办</span>`;
    }

    // Subtask progress badge
    const subtaskBadgeHtml = subStats.total > 0
      ? `<span class="todo-badge todo-badge-subtasks ${subStats.done === subStats.total ? 'all-done' : ''}" title="多级子任务进度: ${subStats.done}/${subStats.total} 已完成 (${subStats.percent}%)">
          <span>☑ ${subStats.done}/${subStats.total}</span>
          <span class="subtask-mini-bar"><span class="subtask-mini-fill" style="width:${subStats.percent}%"></span></span>
        </span>`
      : '';

    if (isEditing) {
      return `
        <div class="todo-card priority-${todo.priority} is-editing" id="card-${todo.id}" data-card-id="${todo.id}">
          <div class="todo-edit-panel">
            <div class="todo-edit-header">
              <span>✏️ 编辑行动任务与深度思路 (支持多级嵌套 Todo 与增强 Markdown)</span>
              <span style="font-size:0.75rem;color:#64748b;font-weight:400;">Tab 缩进 · Ctrl+Enter 切换待办/列表 · Ctrl+S 保存 · Esc 取消</span>
            </div>
            <input class="todo-edit-input" id="edit-title-${todo.id}" type="text" value="${escapeHtml(todo.title)}" placeholder="待办标题...">
            <textarea class="todo-edit-textarea" id="edit-md-${todo.id}" placeholder="# 任务步骤与思路备忘 (支持 > [!DETAILS]- 折叠长步骤、<details><summary>标题</summary>内容</details>、- [ ] 子任务、> [!NOTE]、表格)...">${escapeHtml(todo.content_md || '')}</textarea>
            <div class="todo-edit-actions-bar">
              <div style="display: flex; gap: 10px; align-items: center;">
                <select id="edit-domain-${todo.id}" class="composer-select-pill">
                  <option value="work" ${(todo.domain || 'work') === 'work' ? 'selected' : ''}>💼 工作待办</option>
                  <option value="life" ${todo.domain === 'life' ? 'selected' : ''}>🌿 生活待办</option>
                </select>
                <select id="edit-p-${todo.id}" class="composer-select-pill">
                  <option value="p0" ${todo.priority === 'p0' ? 'selected' : ''}>🔴 P0 紧急要务</option>
                  <option value="p1" ${todo.priority === 'p1' ? 'selected' : ''}>🟡 P1 核心行动</option>
                  <option value="p2" ${todo.priority === 'p2' ? 'selected' : ''}>🔵 P2 日常事务</option>
                  <option value="p3" ${todo.priority === 'p3' ? 'selected' : ''}>⚪ P3 低优备忘</option>
                </select>
                <input id="edit-cat-${todo.id}" class="composer-cat-input-sm" type="text" value="${escapeHtml(todo.category || (todo.domain === 'life' ? '日常体验' : '综合'))}" placeholder="分类...">
                <button type="button" class="btn btn-secondary btn-sm" onclick="window.triggerCardFileUpload('${todo.id}')" title="上传本地图片或文档附件">🖼️ 插入图片/附件</button>
                <input type="file" id="edit-file-input-${todo.id}" multiple accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.md,.zip" style="display:none;" onchange="window.handleCardFileSelected(this, '${todo.id}')">
              </div>
              <div class="todo-edit-btns-right">
                <button class="btn btn-secondary btn-sm" data-action="cancel-edit" data-id="${todo.id}">取消</button>
                <button class="btn btn-primary btn-sm" data-action="save-edit" data-id="${todo.id}">💾 保存修改</button>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    const previewSnippetHtml = (!isExpanded && hasMd)
      ? `<div class="todo-preview-snippet">${escapeHtml(extractPreviewSnippet(todo.content_md, 95))}</div>`
      : '';

    return `
      <div class="todo-card priority-${todo.priority} ${isDone ? 'is-done' : ''}" id="card-${todo.id}" data-card-id="${todo.id}" draggable="true">
        <div class="todo-card-header">
          <!-- Drag Handle -->
          <div class="todo-drag-handle" data-drag-handle="${todo.id}" title="按住拖拽自由重排">⋮⋮</div>

          <!-- Checkbox Button -->
          <button class="todo-check-btn" data-action="toggle-check" data-id="${todo.id}" title="${isDone ? '标记为未完成' : '打勾完成此项'}">
            <span class="check-icon">✓</span>
          </button>

          <!-- Center Info (Click anywhere here to expand/collapse) -->
          <div class="todo-card-center">
            <div class="todo-title">${escapeHtml(todo.title)}</div>
            ${previewSnippetHtml}
            <div class="todo-meta-row">
              ${statusBadgeHtml}
              <span class="todo-badge ${pInfo.cls}">${pInfo.label}</span>
              ${todo.category ? `<span class="todo-badge todo-badge-cat">📁 ${escapeHtml(todo.category)}</span>` : ''}
              ${subtaskBadgeHtml}
              <span class="todo-expand-hint">
                ${isExpanded ? '▴ 点击收起详情' : (hasMd ? '▾ 点击展开全文' : '+ 点击补充思路')}
              </span>
            </div>
          </div>

          <!-- Actions Right -->
          <div class="todo-card-actions">
            <button class="todo-action-icon-btn todo-wechat-btn" data-action="copy-wechat-pitch" data-id="${todo.id}" title="复制文本到剪贴板 (自动清理 Markdown 标记，方便直接贴微信)">📋 复制文本</button>
            <button class="todo-action-icon-btn todo-transfer-btn" data-action="transfer-domain" data-id="${todo.id}" title="${todo.domain === 'life' ? '一键移至工作待办' : '一键移至生活待办'}">${todo.domain === 'life' ? '💼 转工作' : '🌿 转生活'}</button>
            <button class="todo-action-icon-btn" data-action="start-edit" data-id="${todo.id}" title="编辑任务与思路">✏️</button>
            <button class="todo-action-icon-btn delete-btn" data-action="delete-todo" data-id="${todo.id}" title="删除任务">🗑️</button>
          </div>
        </div>

        <!-- Collapsible Markdown Panel -->
        ${isExpanded ? `
          <div class="todo-details-panel">
            ${hasMd ? `
              <div class="todo-rendered-md" data-todo-id="${todo.id}" title="点击正文直接进入沉浸编辑 (Esc 退出)">
                ${formatTodoMarkdown(todo.content_md, todo.id)}
              </div>
            ` : `
              <div style="font-size:0.84rem; color:#64748b; padding: 8px 4px; display:flex; justify-content:space-between; align-items:center;">
                <span>暂无步骤思路备忘</span>
                <button class="btn btn-secondary btn-sm" data-action="start-edit" data-id="${todo.id}">✏️ 立即编写 Markdown 详情</button>
              </div>
            `}
          </div>
        ` : ''}
      </div>
    `;
  }

  /**
   * Rich Markdown formatter supporting Multi-Level Nested Checklists, Callouts, Tables & Inline Syntax
   */
  function formatTodoMarkdown(text = '', todoId = '') {
    if (!text) return '';
    if (window.PulseUtils && typeof window.PulseUtils.renderMarkdown === 'function') {
      return window.PulseUtils.renderMarkdown(text, {
        interactiveTodoId: todoId,
        enableCollapsibleCallouts: true,
        imageCard: true
      });
    }
    const lines = text.split('\n');
    let out = [];
    let inCode = false;
    let codeLang = '';
    let codeBuffer = [];

    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];

      // 1. Fenced Code blocks ```lang
      if (line.trim().startsWith('```')) {
        if (inCode) {
          const langTag = codeLang ? `<span class="todo-code-lang">${escapeHtml(codeLang)}</span>` : '';
          out.push(`<div class="todo-code-block-wrap">${langTag}<pre><code>${escapeHtml(codeBuffer.join('\n'))}</code></pre></div>`);
          codeBuffer = [];
          codeLang = '';
          inCode = false;
        } else {
          inCode = true;
          codeLang = line.trim().slice(3).trim();
          codeBuffer = [];
        }
        continue;
      }
      if (inCode) {
        codeBuffer.push(line);
        continue;
      }

      // 2. Horizontal rule --- / *** / ___
      if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
        out.push(`<hr class="todo-md-hr">`);
        continue;
      }

      // 3. Multi-line Blockquote & Obsidian Callouts (> [!NOTE], > [!WARNING], etc.)
      if (line.trimStart().startsWith('>')) {
        const quoteLines = [];
        while (i < lines.length && lines[i].trimStart().startsWith('>')) {
          quoteLines.push(lines[i].trimStart().replace(/^>\s?/, ''));
          i++;
        }
        i--; // step back so outer loop increments properly

        const firstLine = quoteLines[0] || '';
        // Support collapsible callout syntax: > [!NOTE]- or > [!NOTE]+ (folded/unfolded)
        const calloutMatch = firstLine.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|INFO|TODO|SUCCESS|BUG|DETAILS|SUMMARY)\]([-+]?)\s*(.*)$/i);
        if (calloutMatch) {
          const cType = calloutMatch[1].toUpperCase();
          const foldFlag = calloutMatch[2]; // '-' = default collapsed, '+' or '' = open
          const isFoldable = foldFlag === '-' || foldFlag === '+' || cType === 'DETAILS' || cType === 'SUMMARY';
          const defaultOpen = foldFlag === '+' || (!foldFlag && cType !== 'DETAILS' && cType !== 'SUMMARY');

          const iconMap = {
            NOTE: '📝', INFO: 'ℹ️', TIP: '💡', IMPORTANT: '🔥',
            WARNING: '⚠️', CAUTION: '🚨', TODO: '🎯', SUCCESS: '✅', BUG: '🐛',
            DETAILS: '📦', SUMMARY: '📋'
          };
          const cTitle = calloutMatch[3].trim() || (cType === 'DETAILS' ? '详细步骤与折叠备忘' : cType);
          const bodyHtml = quoteLines.slice(1).map(ql => renderInlineMd(ql)).join('<br>');

          if (isFoldable) {
            out.push(`
              <details class="todo-collapsible-block todo-callout callout-${cType.toLowerCase()}" ${defaultOpen ? 'open' : ''}>
                <summary class="todo-collapsible-summary todo-callout-header">
                  <span class="todo-fold-icon">▸</span>
                  <span class="todo-callout-type-icon">${iconMap[cType] || '📌'}</span>
                  <span class="todo-collapsible-title">${renderInlineMd(cTitle)}</span>
                </summary>
                ${bodyHtml ? `<div class="todo-collapsible-body todo-callout-body">${bodyHtml}</div>` : ''}
              </details>
            `);
          } else {
            out.push(`
              <div class="todo-callout callout-${cType.toLowerCase()}">
                <div class="todo-callout-header"><span>${iconMap[cType] || '📌'}</span> <span>${renderInlineMd(cTitle)}</span></div>
                ${bodyHtml ? `<div class="todo-callout-body">${bodyHtml}</div>` : ''}
              </div>
            `);
          }
        } else {
          out.push(`<blockquote>${quoteLines.map(ql => renderInlineMd(ql)).join('<br>')}</blockquote>`);
        }
        continue;
      }

      // 3.5 Native HTML <details><summary>...</summary>...</details>
      if (line.trim().toLowerCase().startsWith('<details')) {
        const detailsLines = [];
        let openTag = line.trim();
        while (i < lines.length) {
          detailsLines.push(lines[i]);
          if (lines[i].toLowerCase().includes('</details>')) break;
          i++;
        }
        const blockText = detailsLines.join('\n');
        const summaryMatch = blockText.match(/<summary>([\s\S]*?)<\/summary>/i);
        const summaryText = summaryMatch ? summaryMatch[1].trim() : '查看详细内容';
        const rawBody = blockText
          .replace(/<\/?details[^>]*>/gi, '')
          .replace(/<summary>[\s\S]*?<\/summary>/gi, '')
          .trim();
        const isOpen = /<details[^>]*\s+open/i.test(openTag);
        const bodyHtml = rawBody ? rawBody.split('\n').map(l => renderInlineMd(l)).join('<br>') : '';

        out.push(`
          <details class="todo-collapsible-block todo-native-details" ${isOpen ? 'open' : ''}>
            <summary class="todo-collapsible-summary">
              <span class="todo-fold-icon">▸</span>
              <span class="todo-collapsible-title">${renderInlineMd(summaryText)}</span>
            </summary>
            ${bodyHtml ? `<div class="todo-collapsible-body">${bodyHtml}</div>` : ''}
          </details>
        `);
        continue;
      }

      // 4. Markdown Tables (| col1 | col2 |)
      if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
        const tableLines = [];
        while (i < lines.length && lines[i].trim().startsWith('|') && lines[i].trim().endsWith('|')) {
          tableLines.push(lines[i].trim());
          i++;
        }
        i--;

        if (tableLines.length >= 2) {
          const parseRow = r => r.slice(1, -1).split('|').map(c => c.trim());
          const headers = parseRow(tableLines[0]);
          const isSep = /^[\s|:\-]+$/.test(tableLines[1]);
          const bodyRows = tableLines.slice(isSep ? 2 : 1).map(parseRow);

          const thHtml = headers.map(h => `<th>${renderInlineMd(h)}</th>`).join('');
          const trHtml = bodyRows.map(row => `<tr>${row.map(c => `<td>${renderInlineMd(c)}</td>`).join('')}</tr>`).join('');
          out.push(`<div class="todo-table-wrap"><table class="todo-md-table"><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table></div>`);
          continue;
        }
      }

      // 5. Multi-Level Checkbox list items: - [ ], - [x], - [/], - [-]
      const checkMatch = line.match(/^(\s*)[-*+]\s*\[([ xX/\-])\]\s*(.*)$/);
      if (checkMatch) {
        const rawIndent = checkMatch[1];
        const parentSpaces = getIndentSpaces(rawIndent);
        const level = getIndentLevel(rawIndent);
        const marker = checkMatch[2].toLowerCase();
        const isChecked = marker === 'x';
        const isHalf = marker === '/';
        const isCanceled = marker === '-';
        const itemContent = renderInlineMd(checkMatch[3]);

        // Detect nested child checkboxes under this item
        let childTotal = 0;
        let childDone = 0;
        for (let j = i + 1; j < lines.length; j++) {
          const nextLine = lines[j];
          if (!nextLine.trim()) continue;
          const nextListMatch = nextLine.match(/^(\s*)(?:[-*+]|\d+\.)\s+/);
          if (!nextListMatch) break;
          const nextSpaces = getIndentSpaces(nextListMatch[1]);
          if (nextSpaces <= parentSpaces) break;
          const nextCheck = nextLine.match(/^(\s*)[-*+]\s*\[([ xX/\-])\]/);
          if (nextCheck) {
            const cm = nextCheck[2].toLowerCase();
            if (cm !== '-') {
              childTotal++;
              if (cm === 'x') childDone++;
            }
          }
        }

        const childrenBadgeHtml = childTotal > 0
          ? `<span class="md-subtask-children-badge ${childDone === childTotal ? 'all-done' : ''}" title="包含 ${childTotal} 个子级待办 (已完成 ${childDone}/${childTotal})">${childDone}/${childTotal}</span>`
          : '';

        const statusCls = isChecked ? 'is-checked' : (isHalf ? 'is-half' : (isCanceled ? 'is-canceled' : ''));
        out.push(`
          <div class="md-checkbox-item level-${level} ${statusCls}" style="margin-left: ${level * 22}px;" data-action="toggle-subtask" data-todo-id="${todoId}" data-line-index="${i}" data-level="${level}">
            ${level > 0 ? `<span class="md-tree-elbow">└</span>` : ''}
            <input type="checkbox" ${isChecked ? 'checked' : ''} tabindex="-1" style="pointer-events:none;">
            <span class="md-checkbox-label">${itemContent}</span>
            ${childrenBadgeHtml}
          </div>
        `);
        continue;
      }

      // 6. Headings (# to ######)
      const hMatch = line.match(/^(#{1,6})\s+(.*)$/);
      if (hMatch) {
        const hLevel = hMatch[1].length;
        out.push(`<h${hLevel} class="todo-md-h${hLevel}">${renderInlineMd(hMatch[2])}</h${hLevel}>`);
        continue;
      }

      // 7. Multi-Level Unordered list (- / * / +)
      const ulMatch = line.match(/^(\s*)[-*+]\s+(.*)$/);
      if (ulMatch) {
        const level = getIndentLevel(ulMatch[1]);
        const bulletChar = level === 0 ? '•' : (level === 1 ? '◦' : '▪');
        out.push(`
          <div class="todo-md-list-item ul-item level-${level}" style="margin-left: ${level * 22}px;">
            <span class="md-list-bullet">${bulletChar}</span>
            <span class="md-list-content">${renderInlineMd(ulMatch[2])}</span>
          </div>
        `);
        continue;
      }

      // 8. Multi-Level Ordered list (1. )
      const olMatch = line.match(/^(\s*)(\d+)\.\s+(.*)$/);
      if (olMatch) {
        const level = getIndentLevel(olMatch[1]);
        out.push(`
          <div class="todo-md-list-item ol-item level-${level}" style="margin-left: ${level * 22}px;">
            <span class="md-list-num">${olMatch[2]}.</span>
            <span class="md-list-content">${renderInlineMd(olMatch[3])}</span>
          </div>
        `);
        continue;
      }

      // Standalone Image: ![alt](url)
      const imgLineMatch = line.trim().match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
      if (imgLineMatch) {
        out.push(renderImageCard(imgLineMatch[1], imgLineMatch[2]));
        continue;
      }

      // 9. Paragraph
      if (line.trim()) {
        out.push(`<p>${renderInlineMd(line)}</p>`);
      }
    }

    if (inCode) {
      out.push(`<div class="todo-code-block-wrap"><pre><code>${escapeHtml(codeBuffer.join('\n'))}</code></pre></div>`);
    }

    return out.join('');
  }

  /**
   * Render compact, eye-friendly Image Thumbnail Card
   * Left-click: view full image
   * Right-click: context menu (copy to WeChat, view original, download)
   */
  function renderImageCard(alt = '', url = '') {
    const safeUrl = escapeHtml(url);
    const safeAlt = escapeHtml(alt || 'image.png');
    return `
      <div class="todo-md-img-card" data-img-url="${safeUrl}" data-img-alt="${safeAlt}" title="🖱️ 单击放大查看 · 右键复制(发微信)或下载">
        <div class="todo-md-img-wrapper">
          <img src="${safeUrl}" alt="${safeAlt}" class="todo-md-img" loading="lazy" onerror="this.classList.add('img-load-failed')">
        </div>
        <div class="todo-md-img-caption" title="${safeAlt}">🖼️ ${safeAlt}</div>
      </div>
    `;
  }

  /**
   * Render document / file attachment download pill
   */
  function renderAttachmentPill(rawLabel = '', url = '') {
    const safeUrl = escapeHtml(url);
    const cleanLabel = rawLabel.replace(/^[📄📎]\s*/, '').trim() || '下载附件';
    return `
      <a href="${safeUrl}" target="_blank" rel="noopener" class="todo-md-attachment-pill" download="${escapeHtml(cleanLabel)}">
        <span class="attachment-icon">📎</span>
        <span class="attachment-name">${escapeHtml(cleanLabel)}</span>
        <span class="attachment-action">下载 ⤓</span>
      </a>
    `;
  }

  /**
   * Inline Markdown renderer with code-span protection
   */
  function renderInlineMd(str = '') {
    let s = escapeHtml(str);

    // 1. Protect inline code `...` first so inner symbols (*, ~, =, #) are never mangled
    const codeTokens = [];
    s = s.replace(/`([^`]+)`/g, (_, codeContent) => {
      const token = `\x00CODE_${codeTokens.length}\x00`;
      codeTokens.push(`<code>${codeContent}</code>`);
      return token;
    });

    // 2. Bold **text**
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    // 3. Strikethrough ~~text~~
    s = s.replace(/~~(.+?)~~/g, '<del class="todo-md-del">$1</del>');
    // 4. Highlight ==text==
    s = s.replace(/==(.+?)==/g, '<mark class="todo-md-mark">$1</mark>');
    // 5. Italics *text*
    s = s.replace(/\*(.+?)\*/g, '<em>$1</em>');
    // 5.5 Images: ![alt](url)
    s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, url) => {
      return renderImageCard(alt, url);
    });
    // 5.8 Attachment links: [📄 filename](url) or [📎 filename](url)
    s = s.replace(/\[([📄📎][^\]]+)\]\(([^)]+)\)/g, (_, label, url) => {
      return renderAttachmentPill(label, url);
    });
    // 6. Links [text](url) (supporting relative /api/... and http/https)
    s = s.replace(/\[([^\]]+)\]\(((?:https?:\/\/|\/)[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1 ↗</a>');
    // 7. Hashtags #tag
    s = s.replace(/(^|\s)(#[^\s#<.,;!?]+)/g, '$1<span class="todo-inline-tag">$2</span>');

    // 8. Restore inline code tokens
    s = s.replace(/\x00CODE_(\d+)\x00/g, (_, idx) => codeTokens[Number(idx)] || '');
    return s;
  }


  /**
   * Attach Obsidian-grade keyboard ergonomics to a Markdown textarea:
   * - Tab / Shift+Tab: indent / outdent current line or selection by 2 spaces
   * - Enter: auto-continue `- [ ] `, `- `, or `1. ` at the current indentation level
   *          (pressing Enter on an empty list item outdents or exits list mode)
   */
  function bindMarkdownEditorKeys(textareaEl) {
    if (window.PulseUtils && window.PulseUtils.bindMarkdownEditorKeys) {
      window.PulseUtils.bindMarkdownEditorKeys(textareaEl);
    }
  }

  /**
   * Action Handlers
   */
  async function handleToggleCheck(id) {
    try {
      const res = await fetch(`/api/todos/${id}/toggle`, { method: 'PATCH' });
      const data = await res.json();
      if (data.success) {
        showToast(data.todo.status === 'done' ? '✓ 待办已完成' : '↺ 待办已重新激活');
        fetchTodos();
        fetchCategories();
        if (window.updateNavTodoBadges) window.updateNavTodoBadges();
      }
    } catch (err) {
      console.error('[Toggle Error]:', err);
    }
  }

  async function handleCycleStatus(id) {
    const todo = state.todos.find(t => t.id === id);
    if (!todo) return;

    let nextStatus = 'in_progress';
    if (todo.status === 'todo') nextStatus = 'in_progress';
    else if (todo.status === 'in_progress') nextStatus = 'todo';
    else if (todo.status === 'done') nextStatus = 'todo';

    try {
      const res = await fetch(`/api/todos/${id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus })
      });
      const data = await res.json();
      if (data.success) {
        showToast(nextStatus === 'in_progress' ? '🔥 已推进至进行中' : '📥 已恢复为待办');
        fetchTodos();
        if (window.updateNavTodoBadges) window.updateNavTodoBadges();
      }
    } catch (err) {
      console.error('[Status Error]:', err);
    }
  }

  async function handleDeleteTodo(id) {
    if (!confirm('确定删除此项待办吗？')) return;
    try {
      const res = await fetch(`/api/todos/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        state.expandedCards.delete(id);
        showToast('🗑️ 待办已删除');
        fetchTodos();
        fetchCategories();
        if (window.updateNavTodoBadges) window.updateNavTodoBadges();
      }
    } catch (err) {
      console.error('[Delete Error]:', err);
    }
  }

  function handleToggleExpand(id) {
    if (state.expandedCards.has(id)) {
      state.expandedCards.delete(id);
    } else {
      state.expandedCards.add(id);
    }
    renderTodos();
  }

  function handleStartEdit(id) {
    state.editingCardId = id;
    state.expandedCards.add(id);
    renderTodos();

    // Auto-resize textarea to fit full Markdown content comfortably & bind shortcuts
    const mdEl = document.getElementById(`edit-md-${id}`);
    const cardEl = document.getElementById(`card-${id}`);
    if (mdEl) {
      const autoGrow = () => {
        mdEl.style.height = 'auto';
        mdEl.style.height = Math.max(400, mdEl.scrollHeight + 24) + 'px';
      };
      autoGrow();
      mdEl.addEventListener('input', autoGrow);
      bindMarkdownEditorKeys(mdEl);
      attachMediaPasteAndDrop(mdEl);
      mdEl.focus();
    }
    if (cardEl) {
      cardEl.addEventListener('keydown', (e) => {
        if ((e.key === 's' || e.key === 'S') && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          handleSaveEdit(id);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          handleCancelEdit(id);
        }
      });
    }
  }

  function handleCancelEdit(id) {
    state.editingCardId = null;
    renderTodos();
  }

  async function handleSaveEdit(id) {
    const titleEl = document.getElementById(`edit-title-${id}`);
    const mdEl = document.getElementById(`edit-md-${id}`);
    const pEl = document.getElementById(`edit-p-${id}`);
    const catEl = document.getElementById(`edit-cat-${id}`);
    const domainEl = document.getElementById(`edit-domain-${id}`);

    if (!titleEl || !titleEl.value.trim()) {
      alert('标题不能为空');
      return;
    }

    const defaultCat = state.domain === 'life' ? '日常体验' : '综合';
    const targetDomain = domainEl ? domainEl.value : state.domain;

    try {
      const res = await fetch(`/api/todos/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: titleEl.value.trim(),
          content_md: mdEl ? mdEl.value : '',
          priority: pEl ? pEl.value : 'p1',
          category: catEl ? catEl.value.trim() : defaultCat,
          domain: targetDomain
        })
      });
      const data = await res.json();
      if (data.success) {
        state.editingCardId = null;
        showToast(targetDomain !== state.domain ? '待办已转移至对应板块' : '💾 待办已保存');
        fetchTodos();
        fetchCategories();
        if (window.updateNavTodoBadges) window.updateNavTodoBadges();
      }
    } catch (err) {
      console.error('[Save Edit Error]:', err);
    }
  }

  async function handleTransferDomain(id) {
    const todo = state.todos.find(t => t.id === id);
    if (!todo) return;
    const targetDomain = (todo.domain === 'life') ? 'work' : 'life';
    const targetLabel = targetDomain === 'life' ? '🌿 生活待办' : '💼 工作待办';
    try {
      const res = await fetch(`/api/todos/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain: targetDomain })
      });
      const data = await res.json();
      if (data.success) {
        showToast(`已成功将待办移至 ${targetLabel}`);
        fetchTodos();
        fetchCategories();
        if (window.updateNavTodoBadges) window.updateNavTodoBadges();
      }
    } catch (err) {
      console.error('[Transfer Error]:', err);
      showToast('迁移失败: ' + err.message);
    }
  }

  /**
   * Handle subtask checkbox click inside markdown rendered view
   * Supports bidirectional parent-child cascading:
   * 1. Toggling a parent cascades to all nested descendant checkboxes
   * 2. Toggling a child auto-updates ancestor checkboxes when all children are done/undone
   */
  async function handleToggleSubtask(todoId, lineIndex) {
    const todo = state.todos.find(t => t.id === todoId);
    if (!todo || !todo.content_md) return;

    const lines = todo.content_md.split('\n');
    const targetLine = lines[lineIndex];
    if (!targetLine) return;

    const checkMatch = targetLine.match(/^(\s*)[-*+]\s*\[([ xX/\-])\]/);
    if (!checkMatch) return;

    const parentSpaces = getIndentSpaces(checkMatch[1]);
    const isCurrentlyChecked = checkMatch[2].toLowerCase() === 'x';
    const newMarker = isCurrentlyChecked ? ' ' : 'x';

    // 1. Toggle the clicked line
    lines[lineIndex] = targetLine.replace(/^(\s*[-*+]\s*\[)[ xX/\-](\])/, `$1${newMarker}$2`);

    // 2. Downward Cascade: update all nested child checkboxes in this subtree
    for (let j = lineIndex + 1; j < lines.length; j++) {
      if (!lines[j].trim()) continue;
      const listMatch = lines[j].match(/^(\s*)(?:[-*+]|\d+\.)\s+/);
      if (!listMatch) break;
      const childSpaces = getIndentSpaces(listMatch[1]);
      if (childSpaces <= parentSpaces) break;

      if (/^(\s*)[-*+]\s*\[([ xX/\ ])\]/.test(lines[j])) {
        lines[j] = lines[j].replace(/^(\s*[-*+]\s*\[)[ xX/\ ](\])/, `$1${newMarker}$2`);
      }
    }

    // 3. Upward Auto-Sync: bottom-up pass to keep ancestor checkboxes synchronized with their children
    for (let idx = lines.length - 1; idx >= 0; idx--) {
      const m = lines[idx].match(/^(\s*)[-*+]\s*\[([ xX/\-])\]/);
      if (!m || m[2] === '-') continue;
      const ancSpaces = getIndentSpaces(m[1]);
      let subTotal = 0;
      let subDone = 0;

      for (let k = idx + 1; k < lines.length; k++) {
        if (!lines[k].trim()) continue;
        const lm = lines[k].match(/^(\s*)(?:[-*+]|\d+\.)\s+/);
        if (!lm) break;
        const kSpaces = getIndentSpaces(lm[1]);
        if (kSpaces <= ancSpaces) break;

        const cm = lines[k].match(/^(\s*)[-*+]\s*\[([ xX/\-])\]/);
        if (cm && cm[2] !== '-') {
          subTotal++;
          if (cm[2].toLowerCase() === 'x') subDone++;
        }
      }

      if (subTotal > 0) {
        if (subDone === subTotal) {
          lines[idx] = lines[idx].replace(/^(\s*[-*+]\s*\[)[ xX/\-](\])/, '$1x$2');
        } else if (m[2].toLowerCase() === 'x' && subDone < subTotal) {
          lines[idx] = lines[idx].replace(/^(\s*[-*+]\s*\[)[ xX/\-](\])/, '$1 $2');
        }
      }
    }

    const updatedMd = lines.join('\n');
    todo.content_md = updatedMd;

    try {
      await fetch(`/api/todos/${todoId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content_md: updatedMd })
      });
      renderTodos();
    } catch (e) {
      console.error('[Subtask Save Error]:', e);
    }
  }

  /**
   * Quick Create from Top Composer
   */
  async function submitComposer() {
    if (!els.inputTitle) return;
    const title = els.inputTitle.value.trim();
    if (!title) {
      els.inputTitle.focus();
      return;
    }

    const priority = els.inputPriority ? els.inputPriority.value : 'p1';
    const defaultCat = state.domain === 'life' ? '日常体验' : '综合';
    const category = els.inputCategory ? (els.inputCategory.value.trim() || defaultCat) : defaultCat;
    const content_md = els.inputMd ? els.inputMd.value.trim() : '';

    const targetStatus = (els.submitBtn && els.submitBtn._targetStatus) ? els.submitBtn._targetStatus : 'todo';
    if (els.submitBtn) els.submitBtn._targetStatus = null;
    els.inputTitle.placeholder = state.domain === 'life'
      ? '🌿 记录生活心愿、体验清单或日常活动... (按 Enter 秒级创建)'
      : '⚡ 记录当前工作待办或行动计划... (按 Enter 秒级创建)';

    try {
      const res = await fetch('/api/todos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          priority,
          category,
          content_md,
          status: targetStatus,
          domain: state.domain || 'work'
        })
      });
      const data = await res.json();
      if (data.success) {
        els.inputTitle.value = '';
        if (els.inputMd) els.inputMd.value = '';
        if (state.isComposerMdOpen) toggleComposerMd();
        // Principle of Locality: persist category and keep sticky in input
        setLastCategory(category);
        hideTodoCategoryDropdown();
        showToast('🚀 待办已创建');
        fetchTodos();
        fetchCategories();
        if (window.updateNavTodoBadges) window.updateNavTodoBadges();
      }
    } catch (err) {
      console.error('[Create Error]:', err);
    }
  }

  function toggleComposerMd() {
    state.isComposerMdOpen = !state.isComposerMdOpen;
    if (els.composerMdWrap) {
      if (state.isComposerMdOpen) {
        els.composerMdWrap.classList.remove('hidden');
        if (els.composerExpandBtn) els.composerExpandBtn.classList.add('active');
        if (els.inputMd) els.inputMd.focus();
      } else {
        els.composerMdWrap.classList.add('hidden');
        if (els.composerExpandBtn) els.composerExpandBtn.classList.remove('active');
      }
    }
  }


  /**
   * Upload file list (images or documents) and insert Markdown at cursor
   */
  async function handleUploadFilesAndInsert(files, textareaEl) {
    if (!files || files.length === 0 || !textareaEl) return;

    for (const file of files) {
      const isImg = file.type.startsWith('image/');
      const placeholder = isImg
        ? `\n![正在上传图片: ${file.name || 'image.png'}...]()\n`
        : `\n[📄 正在上传文件: ${file.name}...]()\n`;

      insertTextAtCursor(textareaEl, placeholder);

      try {
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });

        let uploadRes;
        try {
          const r = await fetch('/api/todos/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              dataUrl,
              filename: file.name || (isImg ? 'pasted_image.png' : 'file')
            })
          });
          if (r.ok) {
            uploadRes = await r.json();
          }
        } catch (e) {
          // ignore
        }

        if (!uploadRes || !uploadRes.success) {
          const r = await fetch('/api/memos/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              dataUrl,
              filename: file.name || (isImg ? 'pasted_image.png' : 'file')
            })
          });
          uploadRes = await r.json();
        }

        if (!uploadRes || !uploadRes.success) {
          throw new Error(uploadRes?.error || '上传未成功');
        }

        const fileUrl = uploadRes.url;
        const realMd = isImg
          ? `\n![${file.name || '图片'}](${fileUrl})\n`
          : `\n[📄 ${file.name}](${fileUrl})\n`;

        textareaEl.value = textareaEl.value.replace(placeholder, realMd);
        textareaEl.dispatchEvent(new Event('input', { bubbles: true }));

        showToast(isImg ? '🖼️ 图片已上传并插入待办！' : '📎 附件已上传并插入待办！');
      } catch (err) {
        console.error('[Upload File Error]:', err);
        textareaEl.value = textareaEl.value.replace(placeholder, `\n(⚠️ 上传失败: ${err.message})\n`);
        textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
        showToast('上传失败: ' + err.message);
      }
    }
  }

  function insertTextAtCursor(textarea, text) {
    const start = textarea.selectionStart || 0;
    const end = textarea.selectionEnd || 0;
    const before = textarea.value.substring(0, start);
    const after = textarea.value.substring(end);
    textarea.value = before + text + after;
    textarea.selectionStart = textarea.selectionEnd = start + text.length;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.focus();
  }

  /**
   * Bind Clipboard Paste (Ctrl+V) & Drag-Drop uploading to a Markdown textarea
   */
  function attachMediaPasteAndDrop(textareaEl) {
    if (!textareaEl || textareaEl._mediaPasteBound) return;
    textareaEl._mediaPasteBound = true;

    // Paste handling
    textareaEl.addEventListener('paste', async (e) => {
      const clipboardData = e.clipboardData;
      if (!clipboardData) return;

      const items = clipboardData.items;
      const files = [];
      if (items) {
        for (let i = 0; i < items.length; i++) {
          if (items[i].kind === 'file') {
            const file = items[i].getAsFile();
            if (file) files.push(file);
          }
        }
      }

      if (files.length > 0) {
        e.preventDefault();
        await handleUploadFilesAndInsert(files, textareaEl);
      }
    });

    // Drag-Drop handling
    textareaEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      textareaEl.classList.add('drag-hover');
    });

    textareaEl.addEventListener('dragleave', (e) => {
      e.preventDefault();
      textareaEl.classList.remove('drag-hover');
    });

    textareaEl.addEventListener('drop', async (e) => {
      e.preventDefault();
      textareaEl.classList.remove('drag-hover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        await handleUploadFilesAndInsert(Array.from(e.dataTransfer.files), textareaEl);
      }
    });
  }

  /**
   * Copy image as native PNG binary blob to system clipboard
   * so user can immediately press Ctrl+V inside WeChat PC to paste the real image!
   */
  window.copyImageForWeChat = async function(imgUrl, btnEl) {
    const originalText = btnEl ? btnEl.innerHTML : '';
    if (btnEl) btnEl.innerHTML = '⏳ 正在转码...';

    try {
      const fullUrl = imgUrl.startsWith('http') ? imgUrl : (window.location.origin + imgUrl);
      const resp = await fetch(fullUrl);
      if (!resp.ok) throw new Error('网络请求异常 HTTP ' + resp.status);
      const blob = await resp.blob();

      // Convert whatever format (jpg, webp, png, gif) to standard image/png via Canvas
      const img = new Image();
      img.crossOrigin = 'anonymous';
      const blobUrl = URL.createObjectURL(blob);

      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error('图片解码失败'));
        img.src = blobUrl;
      });

      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(blobUrl);

      await new Promise((resolve, reject) => {
        canvas.toBlob(async (pngBlob) => {
          if (!pngBlob) return reject(new Error('Canvas 导出 PNG 失败'));
          try {
            await navigator.clipboard.write([
              new ClipboardItem({ 'image/png': pngBlob })
            ]);
            resolve();
          } catch (clipErr) {
            reject(clipErr);
          }
        }, 'image/png');
      });

      if (btnEl) btnEl.innerHTML = '✅ 已复制！';
      showToast('🎉 图片已复制到系统剪贴板！现在切换到微信输入框，直接按 Ctrl+V 即可粘贴发送！');
      setTimeout(() => {
        if (btnEl) btnEl.innerHTML = originalText;
      }, 2500);
    } catch (err) {
      console.error('[Copy WeChat Image Error]:', err);
      if (btnEl) btnEl.innerHTML = '❌ 复制失败';
      showToast('复制图片失败: ' + (err.message || '系统权限限制'));
      setTimeout(() => {
        if (btnEl) btnEl.innerHTML = originalText;
      }, 2500);
    }
  };

  window.viewTodoImage = function(url) {
    if (!url) return;
    if (window.PulseUtils?.showImageLightbox) {
      window.PulseUtils.showImageLightbox(url);
    } else if (window.showImageLightbox) {
      window.showImageLightbox(url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  let imgContextMenuEl = null;

  function getOrCreateImgContextMenu() {
    if (!imgContextMenuEl) {
      imgContextMenuEl = document.getElementById('todo-img-context-menu');
      if (!imgContextMenuEl) {
        imgContextMenuEl = document.createElement('div');
        imgContextMenuEl.id = 'todo-img-context-menu';
        imgContextMenuEl.className = 'todo-img-context-menu hidden';
        document.body.appendChild(imgContextMenuEl);

        document.addEventListener('click', (e) => {
          if (!imgContextMenuEl.contains(e.target)) hideImgContextMenu();
        });
        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') hideImgContextMenu();
        });
        window.addEventListener('scroll', hideImgContextMenu, true);
      }
    }
    return imgContextMenuEl;
  }

  function hideImgContextMenu() {
    if (imgContextMenuEl) imgContextMenuEl.classList.add('hidden');
  }

  function showImgContextMenu(x, y, url, alt = 'image.png') {
    const menu = getOrCreateImgContextMenu();
    menu.innerHTML = `
      <div class="ctx-item" data-action="copy">
        <span class="ctx-icon">📋</span>
        <span class="ctx-label">复制图片 (发微信)</span>
        <span class="ctx-shortcut">Ctrl+V</span>
      </div>
      <div class="ctx-item" data-action="view">
        <span class="ctx-icon">🔍</span>
        <span class="ctx-label">在新标签页查看原图</span>
      </div>
      <div class="ctx-divider"></div>
      <div class="ctx-item" data-action="download">
        <span class="ctx-icon">📥</span>
        <span class="ctx-label">下载保存图片</span>
      </div>
    `;

    menu.querySelectorAll('.ctx-item').forEach(item => {
      item.onclick = (e) => {
        e.stopPropagation();
        const action = item.getAttribute('data-action');
        hideImgContextMenu();
        if (action === 'copy') {
          window.copyImageForWeChat(url);
        } else if (action === 'view') {
          window.viewTodoImage(url);
        } else if (action === 'download') {
          const a = document.createElement('a');
          a.href = url;
          a.download = alt || 'image.png';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          showToast('已开始下载图片');
        }
      };
    });

    menu.classList.remove('hidden');

    const menuWidth = 195;
    const menuHeight = 125;
    const winWidth = window.innerWidth;
    const winHeight = window.innerHeight;

    let left = x;
    let top = y;
    if (left + menuWidth > winWidth - 12) {
      left = Math.max(10, winWidth - menuWidth - 12);
    }
    if (top + menuHeight > winHeight - 12) {
      top = Math.max(10, winHeight - menuHeight - 12);
    }

    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  window.triggerCardFileUpload = function(cardId) {
    const fi = document.getElementById(`edit-file-input-${cardId}`);
    if (fi) fi.click();
  };

  window.handleCardFileSelected = async function(inputEl, cardId) {
    if (inputEl.files && inputEl.files.length > 0) {
      const mdEl = document.getElementById(`edit-md-${cardId}`);
      if (mdEl) {
        await handleUploadFilesAndInsert(Array.from(inputEl.files), mdEl);
      }
      inputEl.value = '';
    }
  };

  /**
   * Convert Todo Markdown content to ultra-clean WeChat-native format and copy to clipboard
   */
  async function copyWechatPitch(id) {
    const todo = state.todos.find(t => t.id === id);
    if (!todo) return;
    copyPitchFromData(todo.title, todo.content_md, todo.priority, todo.category);
  }

  async function copyPitchFromData(title = '', rawMd = '', priority = 'p1', category = '') {
    const pLabels = { p0: '🔴 P0 紧急', p1: '🟡 P1 核心', p2: '🔵 P2 常规', p3: '⚪ P3 备忘' };
    const pStr = pLabels[priority] || '';
    const catStr = category ? `📁 ${category}` : '';

    let out = [];
    if (title.trim()) {
      out.push(`【${title.trim()}】`);
    }
    const metaParts = [];
    if (pStr) metaParts.push(pStr);
    if (catStr) metaParts.push(catStr);
    if (metaParts.length > 0) out.push(metaParts.join(' · '));
    out.push('───────────────');

    let imageCount = 0;

    if (rawMd && rawMd.trim()) {
      const lines = rawMd.split('\n');
      let inCode = false;

      for (let line of lines) {
        if (line.trim().startsWith('```')) {
          inCode = !inCode;
          continue;
        }
        if (inCode) {
          out.push(`  ${line}`);
          continue;
        }

        if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
          out.push('───────────────');
          continue;
        }

        const hMatch = line.match(/^(#{1,6})\s+(.*)$/);
        if (hMatch) {
          const lvl = hMatch[1].length;
          const hText = cleanMdInlineForWechat(hMatch[2]);
          if (lvl === 1) out.push(`\n【${hText}】`);
          else if (lvl === 2) out.push(`\n▶ ${hText}`);
          else out.push(`\n▪ ${hText}`);
          continue;
        }

        const calloutMatch = line.match(/^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|INFO|TODO|SUCCESS|BUG)\]\s*(.*)$/i);
        if (calloutMatch) {
          const type = calloutMatch[1].toUpperCase();
          const icons = { NOTE: '📝', TIP: '💡', IMPORTANT: '🔥', WARNING: '⚠️', TODO: '🎯', SUCCESS: '✅' };
          const icon = icons[type] || '📌';
          out.push(`${icon} 【${calloutMatch[2].trim() || type}】`);
          continue;
        }
        if (line.trimStart().startsWith('>')) {
          out.push(`▎${cleanMdInlineForWechat(line.trimStart().replace(/^>\s?/, ''))}`);
          continue;
        }

        const checkMatch = line.match(/^(\s*)[-*+]\s*\[([ xX/\-])\]\s*(.*)$/);
        if (checkMatch) {
          const indentLvl = Math.min(4, Math.floor(checkMatch[1].length / 2));
          const spaces = '  '.repeat(indentLvl);
          const marker = checkMatch[2].toLowerCase();
          let icon = '▫️';
          if (marker === 'x') icon = '✅';
          else if (marker === '/') icon = '🔄';
          else if (marker === '-') icon = '➖';
          out.push(`${spaces}${icon} ${cleanMdInlineForWechat(checkMatch[3])}`);
          continue;
        }

        const ulMatch = line.match(/^(\s*)[-*+]\s+(.*)$/);
        if (ulMatch) {
          const indentLvl = Math.min(4, Math.floor(ulMatch[1].length / 2));
          const spaces = '  '.repeat(indentLvl);
          out.push(`${spaces}• ${cleanMdInlineForWechat(ulMatch[2])}`);
          continue;
        }

        const olMatch = line.match(/^(\s*)(\d+)\.\s+(.*)$/);
        if (olMatch) {
          const indentLvl = Math.min(4, Math.floor(olMatch[1].length / 2));
          const spaces = '  '.repeat(indentLvl);
          out.push(`${spaces}${olMatch[2]}. ${cleanMdInlineForWechat(olMatch[3])}`);
          continue;
        }

        const imgMatch = line.match(/!\[([^\]]*)\]\(([^)]+)\)/);
        if (imgMatch) {
          imageCount++;
          const alt = imgMatch[1] || '图片';
          out.push(`🖼️ [图片: ${alt}]`);
          continue;
        }

        if (line.trim()) {
          out.push(cleanMdInlineForWechat(line));
        } else {
          out.push('');
        }
      }
    }

    const finalPitch = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();

    try {
      await navigator.clipboard.writeText(finalPitch);
      if (imageCount > 0) {
        showToast(`📋 文本已复制！若含图片，可在卡片内点击【复制图片】补发到微信。`);
      } else {
        showToast('📋 文本已复制到剪贴板，可直接在微信按 Ctrl+V 粘贴！');
      }
    } catch (err) {
      console.error('[Copy Pitch Error]:', err);
      const ta = document.createElement('textarea');
      ta.value = finalPitch;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      showToast('📋 文本已复制到剪贴板！');
    }
  }

  function cleanMdInlineForWechat(str = '') {
    return str
      .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '🖼️ [$1]')
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
      .replace(/\*\*(.*?)\*\*/g, '$1')
      .replace(/~~(.*?)~~/g, '$1')
      .replace(/==(.*?)==/g, '【$1】')
      .replace(/\*(.*?)\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .trim();
  }

  /**
   * Event Bindings
   */
  function bindEvents() {
    // Quick Composer
    if (els.submitBtn) {
      els.submitBtn.addEventListener('click', submitComposer);
    }
    if (els.inputTitle) {
      els.inputTitle.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitComposer();
        }
      });
      // Intercept file/image paste into title -> auto expand details & insert
      els.inputTitle.addEventListener('paste', async (e) => {
        const clipboardData = e.clipboardData;
        if (!clipboardData) return;
        const items = clipboardData.items;
        const files = [];
        if (items) {
          for (let i = 0; i < items.length; i++) {
            if (items[i].kind === 'file') {
              const file = items[i].getAsFile();
              if (file) files.push(file);
            }
          }
        }
        if (files.length > 0) {
          e.preventDefault();
          if (els.composerMdWrap && els.composerMdWrap.classList.contains('hidden')) {
            els.composerMdWrap.classList.remove('hidden');
            if (els.composerExpandBtn) els.composerExpandBtn.classList.add('active');
          }
          if (els.inputMd) {
            els.inputMd.focus();
            await handleUploadFilesAndInsert(files, els.inputMd);
          }
        }
      });
    }
    if (els.inputMd) {
      bindMarkdownEditorKeys(els.inputMd);
      attachMediaPasteAndDrop(els.inputMd);
      els.inputMd.addEventListener('keydown', (e) => {
        if ((e.key === 's' || e.key === 'S') && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          submitComposer();
        }
      });
    }
    if (els.composerExpandBtn) {
      els.composerExpandBtn.addEventListener('click', toggleComposerMd);
    }
    if (els.composerUploadBtn) {
      els.composerUploadBtn.addEventListener('click', () => {
        if (els.composerFileInput) els.composerFileInput.click();
      });
    }
    if (els.composerFileInput) {
      els.composerFileInput.addEventListener('change', async function() {
        if (this.files && this.files.length > 0) {
          if (els.composerMdWrap && els.composerMdWrap.classList.contains('hidden')) {
            els.composerMdWrap.classList.remove('hidden');
            if (els.composerExpandBtn) els.composerExpandBtn.classList.add('active');
          }
          await handleUploadFilesAndInsert(Array.from(this.files), els.inputMd);
          this.value = '';
        }
      });
    }
    if (els.composerWechatBtn) {
      els.composerWechatBtn.addEventListener('click', () => {
        const title = els.inputTitle ? els.inputTitle.value : '';
        const md = els.inputMd ? els.inputMd.value : '';
        const priority = els.inputPriority ? els.inputPriority.value : 'p1';
        const category = els.inputCategory ? els.inputCategory.value : '';
        copyPitchFromData(title, md, priority, category);
      });
    }

    // Category Autocomplete & Locality in Composer
    if (els.inputCategory) {
      els.inputCategory.addEventListener('focus', () => {
        renderTodoCategoryDropdown('');
        els.inputCategory.select();
      });

      els.inputCategory.addEventListener('click', () => {
        if (els.catDropdown && els.catDropdown.classList.contains('hidden')) {
          renderTodoCategoryDropdown('');
          els.inputCategory.select();
        }
      });

      els.inputCategory.addEventListener('input', () => {
        renderTodoCategoryDropdown(els.inputCategory.value.trim());
      });

      els.inputCategory.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (els.catDropdown && els.catDropdown.classList.contains('hidden')) {
            renderTodoCategoryDropdown(els.inputCategory.value.trim());
            return;
          }
          if (currentTodoCandidates.length > 0) {
            if (currentTodoActiveIndex < 0) {
              currentTodoActiveIndex = 0;
            } else {
              currentTodoActiveIndex = (currentTodoActiveIndex + 1) % currentTodoCandidates.length;
            }
            updateTodoDropdownHighlight();
          }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (els.catDropdown && els.catDropdown.classList.contains('hidden')) {
            renderTodoCategoryDropdown(els.inputCategory.value.trim());
            return;
          }
          if (currentTodoCandidates.length > 0) {
            if (currentTodoActiveIndex <= 0) {
              currentTodoActiveIndex = currentTodoCandidates.length - 1;
            } else {
              currentTodoActiveIndex = currentTodoActiveIndex - 1;
            }
            updateTodoDropdownHighlight();
          }
        } else if (e.key === 'Enter') {
          e.preventDefault();
          if (els.catDropdown && !els.catDropdown.classList.contains('hidden') && currentTodoActiveIndex >= 0 && currentTodoActiveIndex < currentTodoCandidates.length) {
            selectTodoCategory(currentTodoCandidates[currentTodoActiveIndex].value);
          } else {
            selectTodoCategory(els.inputCategory.value.trim());
          }
          if (els.inputTitle) els.inputTitle.focus();
        } else if (e.key === 'Escape') {
          hideTodoCategoryDropdown();
        } else if (e.key === 'Tab') {
          if (els.catDropdown && !els.catDropdown.classList.contains('hidden') && currentTodoActiveIndex >= 0 && currentTodoActiveIndex < currentTodoCandidates.length) {
            selectTodoCategory(currentTodoCandidates[currentTodoActiveIndex].value);
          }
        }
      });
    }

    if (els.catDropdown) {
      els.catDropdown.addEventListener('mousedown', (e) => {
        // Prevent category input blur before click registers
        e.preventDefault();
      });

      els.catDropdown.addEventListener('click', (e) => {
        const item = e.target.closest('.todo-dropdown-item');
        if (!item) return;
        const val = item.getAttribute('data-val');
        if (val) {
          selectTodoCategory(val);
          if (els.inputTitle) els.inputTitle.focus();
        }
      });
    }

    document.addEventListener('click', (e) => {
      if (els.catAutocompleteWrap && !els.catAutocompleteWrap.contains(e.target)) {
        hideTodoCategoryDropdown();
      }
    });

    // Dual-Domain Switcher (工作待办 vs 生活待办)
    const domainSwitcher = document.getElementById('todos-domain-switcher');
    if (domainSwitcher) {
      domainSwitcher.addEventListener('click', (e) => {
        const btn = e.target.closest('.todos-domain-tab-btn');
        if (!btn || !btn.dataset.domain) return;
        setDomain(btn.dataset.domain);
      });
    }

    // Left Navigation Status items
    const navItems = document.querySelectorAll('.todos-nav-item');
    navItems.forEach(item => {
      item.addEventListener('click', () => {
        navItems.forEach(n => n.classList.remove('active'));
        item.classList.add('active');
        state.filterStatus = item.getAttribute('data-status');
        fetchTodos();
      });
    });

    // Priority filter buttons
    if (els.pFilterBtns) {
      els.pFilterBtns.forEach(btn => {
        btn.addEventListener('click', () => {
          els.pFilterBtns.forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          state.filterPriority = btn.getAttribute('data-p');
          fetchTodos();
        });
      });
    }

    // Category filter delegation
    if (els.catChipsWrap) {
      els.catChipsWrap.addEventListener('click', (e) => {
        const chip = e.target.closest('.todos-cat-chip');
        if (!chip) return;
        const targetCat = chip.getAttribute('data-cat') || 'all';
        state.filterCategory = targetCat;
        setFilterCategoryForDomain(state.domain, targetCat);
        renderCategoryChips();
        fetchTodos();
      });
    }

    // Search input
    let searchTimer = null;
    if (els.searchInput) {
      els.searchInput.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
          state.searchQuery = els.searchInput.value;
          fetchTodos();
        }, 250);
      });
    }

    // Cards list event delegation
    if (els.cardsContainer) {
      els.cardsContainer.addEventListener('click', (e) => {
        // Ignore if user is highlighting/selecting text
        const sel = window.getSelection();
        if (sel && sel.toString().trim().length > 0) return;

        // 1. Explicit action buttons
        const actionTarget = e.target.closest('[data-action]');
        if (actionTarget) {
          const action = actionTarget.getAttribute('data-action');
          const id = actionTarget.getAttribute('data-id');

          if (action === 'toggle-check') {
            handleToggleCheck(id);
          } else if (action === 'cycle-status') {
            handleCycleStatus(id);
          } else if (action === 'delete-todo') {
            handleDeleteTodo(id);
          } else if (action === 'toggle-expand') {
            handleToggleExpand(id);
          } else if (action === 'transfer-domain') {
            handleTransferDomain(id);
          } else if (action === 'copy-wechat-pitch') {
            copyWechatPitch(id);
          } else if (action === 'start-edit') {
            handleStartEdit(id);
          } else if (action === 'cancel-edit') {
            handleCancelEdit(id);
          } else if (action === 'save-edit') {
            handleSaveEdit(id);
          } else if (action === 'toggle-subtask') {
            const todoId = actionTarget.getAttribute('data-todo-id');
            const lineIndex = parseInt(actionTarget.getAttribute('data-line-index'), 10);
            handleToggleSubtask(todoId, lineIndex);
          }
          return;
        }

        // 2. Ignore clicks on links or form inputs
        if (e.target.closest('a, input, textarea, select, button')) return;

        // If user clicks on an image card, view full image without toggling card (or retry if failed)
        const imgCard = e.target.closest('.todo-md-img-card');
        if (imgCard) {
          e.preventDefault();
          e.stopPropagation();
          const imgEl = imgCard.querySelector('.todo-md-img');
          if (imgEl && imgEl.classList.contains('img-load-failed')) {
            // Auto retry on click if it failed due to brief server restart
            imgEl.classList.remove('img-load-failed');
            const originalSrc = imgEl.src.split('?')[0];
            imgEl.src = originalSrc + '?retry=' + Date.now();
            return;
          }
          const url = imgCard.getAttribute('data-img-url');
          const alt = imgCard.getAttribute('data-img-alt') || '图片大图预览';
          if (url) window.viewTodoImage(url, alt);
          return;
        }

        // 3. Click anywhere on card (or card header when expanded) to toggle expand
        const card = e.target.closest('.todo-card:not(.is-editing)');
        if (!card) return;
        const cardId = card.getAttribute('data-card-id');
        if (!cardId) return;

        // If already expanded and user clicks inside rendered markdown body, enter Obsidian-like edit mode!
        const renderedMd = e.target.closest('.todo-rendered-md');
        if (state.expandedCards.has(cardId) && renderedMd) {
          // If user clicked inside an interactive element, allow standard handling without entering edit mode
          if (e.target.closest('input[type="checkbox"], a, button, select, textarea, summary, details, .todo-md-img-card, [data-action="toggle-subtask"]')) {
            return;
          }
          // If user is highlighting text to copy, do not trigger edit mode
          const sel = window.getSelection();
          if (sel && sel.toString().trim().length > 0) return;

          // Switch to edit mode!
          const clickedTarget = e.target;
          handleStartEdit(cardId);

          // Smart cursor positioning
          const mdEl = document.getElementById(`edit-md-${cardId}`);
          if (mdEl && clickedTarget) {
            const text = (clickedTarget.innerText || clickedTarget.textContent || '').trim();
            if (text.length >= 4) {
              const snippet = text.slice(0, 25).replace(/[\r\n\t]+/g, ' ');
              const idx = mdEl.value.indexOf(snippet);
              if (idx !== -1) {
                mdEl.focus();
                mdEl.setSelectionRange(idx, idx);
              }
            }
          }
          return;
        }

        handleToggleExpand(cardId);
      });

      // Contextmenu event delegation for Todo image cards
      document.addEventListener('contextmenu', (e) => {
        const imgCard = e.target.closest('.todo-md-img-card');
        if (!imgCard) return;
        const url = imgCard.getAttribute('data-img-url');
        if (!url) return;
        e.preventDefault();
        e.stopPropagation();
        const alt = imgCard.getAttribute('data-img-alt') || 'image.png';
        showImgContextMenu(e.clientX, e.clientY, url, alt);
      });
    }

    // 4. View Switcher buttons (Stream vs Kanban)
    const viewSwitcher = document.getElementById('todos-view-switcher');
    if (viewSwitcher) {
      viewSwitcher.addEventListener('click', (e) => {
        const btn = e.target.closest('.todos-view-btn');
        if (!btn) return;
        const targetView = btn.getAttribute('data-view');
        if (!targetView || targetView === state.viewMode) return;

        state.viewMode = targetView;
        localStorage.setItem('todos_view_mode', targetView);
        renderTodos();
      });
    }

    // 5. Keyboard shortcut for reordering Alt+Up / Alt+Down
    document.addEventListener('keydown', (e) => {
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      if (e.target.closest('input, textarea')) return;

      const hoveredCard = document.querySelector('.todo-card:hover:not(.is-editing)');
      if (!hoveredCard) return;

      const cardId = hoveredCard.getAttribute('data-card-id');
      if (!cardId) return;

      e.preventDefault();
      const isUp = e.key === 'ArrowUp';
      const sibling = isUp ? hoveredCard.previousElementSibling : hoveredCard.nextElementSibling;
      if (!sibling || !sibling.classList.contains('todo-card')) return;

      const targetId = sibling.getAttribute('data-card-id');
      if (!targetId) return;

      fetch(`/api/todos/${cardId}/reorder`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetId,
          position: isUp ? 'before' : 'after'
        })
      }).then(r => r.json()).then(data => {
        if (data && data.success) fetchTodos();
      });
    });
  }

  // Global helper for quick adding card into specific kanban column
  window.quickAddKanbanTodo = (targetStatus) => {
    if (els.inputTitle) {
      els.inputTitle.scrollIntoView({ behavior: 'smooth', block: 'center' });
      els.inputTitle.focus();
      const nameMap = { todo: '待办队列', in_progress: '正在攻坚', done: '已完成' };
      els.inputTitle.placeholder = `正在为「${nameMap[targetStatus] || targetStatus}」添加新任务...`;
      if (els.submitBtn) els.submitBtn._targetStatus = targetStatus;
    }
  };

  /**
   * Initializer
   */
  function init() {
    // 0. Detect active domain from localStorage
    try {
      const saved = localStorage.getItem('pulse_todos_active_domain');
      state.domain = (saved === 'life' || saved === 'work') ? saved : 'work';
    } catch (e) {
      state.domain = 'work';
    }

    state.filterCategory = getFilterCategoryForDomain(state.domain);
    updateDomainUI();
    updateDomainSwitcherUI();

    // Instant Hydration from domain-isolated localStorage cache
    try {
      const cached = localStorage.getItem('pulse_cached_todos_' + state.domain);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && Array.isArray(parsed.todos) && parsed.todos.length > 0) {
          if (state.filterCategory && state.filterCategory !== 'all') {
            state.todos = parsed.todos.filter(t => t.category === state.filterCategory);
          } else {
            state.todos = parsed.todos;
          }
          if (parsed.stats) state.stats = parsed.stats;
          renderTodos();
          renderSidebarStats();
        }
      }
    } catch (e) {}

    renderCategoryChips();
    initCategoryLocality();
    bindEvents();
    fetchTodos();
    fetchCategories();
    updateDomainBadges();
  }

  // Export public interface for app.js
  window.TodosHub = {
    setDomain: (domain) => {
      setDomain(domain);
    },
    focusTodo: async (id, editMode = false) => {
      if (!id) return;
      try {
        let todo = state.todos.find(t => t.id === id);
        if (!todo) {
          const res = await fetch(`/api/todos/${encodeURIComponent(id)}`);
          if (res.ok) {
            const data = await res.json();
            if (data.success && data.todo) {
              todo = data.todo;
              if (todo.domain && todo.domain !== state.domain) {
                setDomain(todo.domain);
              }
              await fetchTodos();
            }
          }
        } else if (todo.domain && todo.domain !== state.domain) {
          setDomain(todo.domain);
          await fetchTodos();
        }

        state.filterStatus = 'all';
        state.filterPriority = 'all';
        state.filterCategory = 'all';
        state.searchQuery = '';
        if (els.searchInput) els.searchInput.value = '';

        state.expandedCards.add(id);
        if (editMode) {
          state.editingCardId = id;
        }

        renderTodos();
        renderSidebarStats();

        setTimeout(() => {
          const cardEl = document.getElementById(`card-${id}`);
          if (cardEl) {
            cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
            cardEl.classList.add('highlight-pulse');
            setTimeout(() => cardEl.classList.remove('highlight-pulse'), 2500);
          }
        }, 120);
      } catch (err) {
        console.error('[TodosHub focusTodo error]:', err);
      }
    },
    refresh: () => {
      fetchTodos();
      fetchCategories();
      updateDomainBadges();
    }
  };

  // Run on DOM load
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
