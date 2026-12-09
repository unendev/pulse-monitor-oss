/**
 * Memos Hub Taxonomy Component (Zero-Build ESM)
 * Encapsulates the collapsible sidebar, 5-pillar taxonomy tree,
 * autonomous entity dossier, search/filter controls, and Markdown definition modal.
 */

import { fetchTaxonomy, updateTaxonomyMarkdown, fetchEntities } from './api.js';
import { store } from './store.js';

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

export class MemosTaxonomy {
  constructor(options = {}) {
    this.options = options; // e.g. { onFilterChange: () => {} }

    this.els = {
      taxDrawer: document.getElementById('memos-taxonomy-drawer'),
      btnToggleTaxDrawer: document.getElementById('btn-toggle-tax-drawer'),
      drawerCloseBtn: document.getElementById('memos-drawer-close-btn'),
      btnOpenTaxMdModal: document.getElementById('btn-open-tax-md-modal'),
      taxMdModal: document.getElementById('memos-taxonomy-md-modal'),
      taxMdModalCloseBtn: document.getElementById('tax-md-modal-close-btn'),
      taxMdModalCancelBtn: document.getElementById('tax-md-modal-cancel-btn'),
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
      searchInput: document.getElementById('memo-search-input'),
      activeFilterWrap: document.getElementById('memo-active-filter-wrap'),
      activeFilterText: document.getElementById('memo-active-filter-text'),
      clearFilterBtn: document.getElementById('memo-clear-filter-btn')
    };

    this.searchDebounceTimer = null;
  }

  init() {
    this.initSidebarState();
    this.setupEvents();

    // Subscribe to store updates
    store.on('taxonomy:change', () => {
      this.renderTaxonomyTree();
      if (store.getState().taxonomy?.markdownDef && this.els.taxMdEditor) {
        this.els.taxMdEditor.value = store.getState().taxonomy.markdownDef;
      }
    });

    store.on('entities:change', ({ entities }) => {
      this.renderEntities(entities);
    });

    store.on('filter:change', () => {
      this.updateFilterUI();
      this.renderTaxonomyTree();
    });

    store.on('taxonomy:tree-toggle', () => {
      this.renderTaxonomyTree();
    });

    // Initial fetch of taxonomy
    this.loadTaxonomy();
  }

  initSidebarState() {
    const isCollapsed = localStorage.getItem('pulse_memos_sidebar_collapsed') === 'true';
    if (isCollapsed && this.els.taxDrawer) {
      this.els.taxDrawer.classList.add('collapsed');
    }
  }

  toggleTaxDrawer(forceState) {
    if (!this.els.taxDrawer) return;
    const willCollapse = typeof forceState === 'boolean'
      ? forceState
      : !this.els.taxDrawer.classList.contains('collapsed');

    this.els.taxDrawer.classList.toggle('collapsed', willCollapse);
    localStorage.setItem('pulse_memos_sidebar_collapsed', willCollapse ? 'true' : 'false');
  }

  setupEvents() {
    const els = this.els;

    // Sidebar collapse / expand
    els.btnToggleTaxDrawer?.addEventListener('click', () => this.toggleTaxDrawer());
    els.drawerCloseBtn?.addEventListener('click', () => this.toggleTaxDrawer(true));

    // Drawer Tabs: Tree vs Entities
    els.taxTreeBtn?.addEventListener('click', () => this.switchTaxTab('tree'));
    els.taxEntitiesBtn?.addEventListener('click', () => this.switchTaxTab('entities'));

    // Filter All button
    els.taxFilterAllBtn?.addEventListener('click', () => {
      store.clearFilters();
      if (els.searchInput) els.searchInput.value = '';
    });

    // Clear filter badge button
    els.clearFilterBtn?.addEventListener('click', () => {
      store.clearFilters();
      if (els.searchInput) els.searchInput.value = '';
    });

    // Search input (debounced)
    els.searchInput?.addEventListener('input', (e) => {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = setTimeout(() => {
        store.setFilters({ search: e.target.value.trim() });
      }, 250);
    });

    // Markdown definition modal
    els.btnOpenTaxMdModal?.addEventListener('click', () => {
      const taxonomy = store.getState().taxonomy;
      if (taxonomy?.markdownDef && els.taxMdEditor) {
        els.taxMdEditor.value = taxonomy.markdownDef;
      }
      els.taxMdModal?.classList.remove('hidden');
    });

    const closeTaxMdModal = () => els.taxMdModal?.classList.add('hidden');
    els.taxMdModalCloseBtn?.addEventListener('click', closeTaxMdModal);
    els.taxMdModalCancelBtn?.addEventListener('click', closeTaxMdModal);
    els.taxMdSaveBtn?.addEventListener('click', () => this.handleSaveTaxonomyMd());
    els.taxMdModal?.addEventListener('click', (e) => {
      if (e.target === els.taxMdModal) closeTaxMdModal();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (els.taxMdModal && !els.taxMdModal.classList.contains('hidden')) {
          els.taxMdModal.classList.add('hidden');
        }
      }
    });
  }

  switchTaxTab(tab) {
    store.setTaxTab(tab);
    const els = this.els;
    els.taxTreeBtn?.classList.toggle('active', tab === 'tree');
    els.taxEntitiesBtn?.classList.toggle('active', tab === 'entities');
    els.taxTreeContainer?.classList.toggle('hidden', tab !== 'tree');
    els.taxEntitiesContainer?.classList.toggle('hidden', tab !== 'entities');

    if (tab === 'entities' && !store.getState().entities) {
      this.loadEntities();
    }
  }

  async loadTaxonomy() {
    try {
      const data = await fetchTaxonomy();
      if (data.success) {
        store.setTaxonomy(data.taxonomy);
      }
    } catch (err) {
      console.warn('[Memos] Failed to load taxonomy:', err);
    }
  }

  async loadEntities() {
    try {
      const data = await fetchEntities();
      if (data.success && data.entities) {
        store.setEntities(data.entities);
      }
    } catch (err) {
      console.warn('[Memos] Failed to load entities:', err);
    }
  }

  async handleSaveTaxonomyMd() {
    const md = this.els.taxMdEditor?.value;
    if (!md || !md.trim()) {
      safeShowToast('内容不能为空');
      return;
    }

    try {
      const d = await updateTaxonomyMarkdown(md);
      if (d.success) {
        store.setTaxonomy(d.taxonomy);
        safeShowToast('标签体系已更新');
        this.els.taxMdModal?.classList.add('hidden');
      } else {
        safeShowToast('保存失败: ' + (d.error || ''));
      }
    } catch (err) {
      safeShowToast('网络错误: ' + err.message);
    }
  }

  renderTaxonomyTree() {
    const content = this.els.taxTreeContent;
    const taxonomy = store.getState().taxonomy;
    if (!content || !taxonomy?.tree?.categories) return;

    const cats = taxonomy.tree.categories;
    const state = store.getState();
    let html = '';

    cats.forEach(cat => {
      const cleanCatName = cat.name;
      const isPillarExpanded = state.expandedPillars.has(cleanCatName);
      const isActivePillar = state.activeCategoryFilter === cleanCatName;
      const hasNodes = Array.isArray(cat.nodes) && cat.nodes.length > 0;

      html += `
        <div class="tax-pillar-item" data-pillar="${safeEscapeHtml(cleanCatName)}">
          <div class="tax-node-row tax-pillar-header ${isActivePillar ? 'active' : ''}" data-cat="${safeEscapeHtml(cleanCatName)}">
            ${hasNodes ? `
              <button class="tax-expand-btn ${isPillarExpanded ? 'expanded' : ''}" type="button" data-toggle-pillar="${safeEscapeHtml(cleanCatName)}" title="折叠/展开主干">
                ${isPillarExpanded ? '▾' : '▸'}
              </button>
            ` : `<span class="tax-expand-spacer"></span>`}
            <span class="tax-node-icon">📁</span>
            <span class="tax-node-label" title="${safeEscapeHtml(cat.displayName || cleanCatName)}">${safeEscapeHtml(cleanCatName)}</span>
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
            <div class="tax-subcat-item" data-subcat="${safeEscapeHtml(subPath)}">
              <div class="tax-node-row tax-subcat-row ${isActiveSub ? 'active' : ''}" data-cat="${safeEscapeHtml(subPath)}">
                ${hasChildren ? `
                  <button class="tax-expand-btn ${isSubExpanded ? 'expanded' : ''}" type="button" data-toggle-sub="${safeEscapeHtml(subPath)}" title="折叠/展开作品列表">
                    ${isSubExpanded ? '▾' : '▸'}
                  </button>
                ` : `<span class="tax-expand-spacer"></span>`}
                <span class="tax-node-label" title="${safeEscapeHtml(subPath)}">${safeEscapeHtml(node.subCategory)}</span>
                <span class="tax-count-badge">${node.count}</span>
              </div>
          `;

          if (hasChildren) {
            html += `<div class="tax-subcat-children ${isSubExpanded ? '' : 'hidden'}">`;
            node.children.forEach(child => {
              const childPath = child.path || `${subPath} / ${child.name}`;
              const isActiveChild = state.activeCategoryFilter === childPath;

              html += `
                <div class="tax-node-row tax-leaf-row ${isActiveChild ? 'active' : ''}" data-cat="${safeEscapeHtml(childPath)}" title="${safeEscapeHtml(childPath)}">
                  <span class="tax-leaf-dot">•</span>
                  <span class="tax-node-label">${safeEscapeHtml(child.name)}</span>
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

    content.innerHTML = html;

    // Attach expand/collapse button events
    content.querySelectorAll('[data-toggle-pillar]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const pillarName = btn.getAttribute('data-toggle-pillar');
        store.togglePillarExpanded(pillarName);
      });
    });

    content.querySelectorAll('[data-toggle-sub]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const subPath = btn.getAttribute('data-toggle-sub');
        store.toggleSubcatExpanded(subPath);
      });
    });

    // Attach click events on all category rows
    content.querySelectorAll('.tax-node-row[data-cat]').forEach(row => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('.tax-expand-btn')) return;
        const cat = row.getAttribute('data-cat');
        if (cat) {
          store.setFilters({ category: cat });
        }
      });
    });
  }

  renderEntities(grouped) {
    const container = this.els.taxEntitiesContent;
    if (!container) return;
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
            <span>${safeEscapeHtml(catName)}</span>
            <span class="entity-group-count">${list.length}</span>
          </div>
          <div class="entity-chips-grid">
            ${list.map(ent => `
              <div class="entity-chip-item" data-name="${safeEscapeHtml(ent.name)}" title="${safeEscapeHtml(ent.summary || ent.name)}&#10;关联笔记: ${ent.mentionCount || 1} 条${ent.intelCount ? ` · 近7日情报: ${ent.intelCount} 条` : ''}&#10;(点击筛选关联笔记与情报)">
                <span class="entity-chip-name">${safeEscapeHtml(ent.name)}</span>
                <span class="entity-chip-badge">${ent.mentionCount || 1}${ent.intelCount ? `+${ent.intelCount}` : ''}</span>
              </div>
            `).join('')}
          </div>
        </div>
      `;
    }

    container.innerHTML = html || '<div class="empty-placeholder">暂无实体数据</div>';

    container.querySelectorAll('.entity-chip-item').forEach(item => {
      item.addEventListener('click', () => {
        const name = item.getAttribute('data-name');
        if (name) {
          store.setFilters({ entity: name });
          safeShowToast(`已筛选实体：${name}`);
        }
      });
    });
  }

  updateFilterUI() {
    const state = store.getState();
    let activeLabel = '';
    if (state.activeEntityFilter) {
      activeLabel = `※ 实体：${state.activeEntityFilter}`;
    } else if (state.activeTagFilter) {
      activeLabel = `🏷️ 标签：${state.activeTagFilter}`;
    } else if (state.activeCategoryFilter) {
      activeLabel = `📁 分类：${state.activeCategoryFilter}`;
    }

    if (activeLabel) {
      this.els.activeFilterWrap?.classList.remove('hidden');
      if (this.els.activeFilterText) {
        this.els.activeFilterText.textContent = activeLabel;
      }
      this.els.taxFilterAllBtn?.classList.remove('active');
    } else {
      this.els.activeFilterWrap?.classList.add('hidden');
      this.els.taxFilterAllBtn?.classList.add('active');
    }
  }
}
