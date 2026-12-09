/**
 * Memos Hub Central Store (Zero-Build ESM)
 * Manages reactive state, locality persistence, cache hydration, and pub/sub events.
 */

class MemosStore {
  constructor() {
    this.listeners = new Map();

    this.state = {
      memos: [],
      taxonomy: null,
      entities: null,
      entityIntelStories: [],
      counts: {
        all: 0,
        captures: 0,
        thoughts: 0,
        thoughtsHuman: 0,
        thoughtsAi: 0
      },
      activeTagFilter: null,
      activeCategoryFilter: null,
      activeEntityFilter: null,
      searchQuery: '',
      stagedCategories: this._loadSavedCategories(),
      stagedImages: [],
      stagedTags: [],
      stagedSourceRef: null,
      isLoading: false,
      activeTaxTab: 'tree', // 'tree' | 'entities'
      activePerspective: 'all', // 'all' | 'captures' | 'thoughts'
      subThoughtFilter: 'all', // 'all' | 'human' | 'ai'
      expandedPillars: new Set(['知识', '深思', '根源', '资源']),
      expandedSubcats: new Set(),
      pageSize: 50,
      offset: 0,
      hasMore: true,
      isLoadingMore: false
    };

    // Hydrate from localStorage for instant 0ms startup
    this._hydrateFromCache();
  }

  // --- Pub/Sub Event System ---
  on(event, fn) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event).add(fn);
    return () => this.off(event, fn);
  }

  off(event, fn) {
    if (this.listeners.has(event)) {
      this.listeners.get(event).delete(fn);
    }
  }

  emit(event, data) {
    if (this.listeners.has(event)) {
      for (const fn of this.listeners.get(event)) {
        try {
          fn(data);
        } catch (err) {
          console.error(`[MemosStore] Error in listener for event "${event}":`, err);
        }
      }
    }
  }

  // --- Persistence & Hydration ---
  _loadSavedCategories() {
    try {
      const saved = localStorage.getItem('memos_locality_categories');
      return saved ? JSON.parse(saved) : [];
    } catch (_) {
      return [];
    }
  }

  persistLocalityCategories() {
    try {
      if (this.state.stagedCategories && this.state.stagedCategories.length > 0) {
        localStorage.setItem('memos_locality_categories', JSON.stringify(this.state.stagedCategories));
        localStorage.removeItem('memos_locality_explicit_cleared');
      } else {
        localStorage.removeItem('memos_locality_categories');
        localStorage.setItem('memos_locality_explicit_cleared', '1');
      }
    } catch (_) {}
  }

  _hydrateFromCache() {
    try {
      const cached = localStorage.getItem('pulse_cached_memos');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && Array.isArray(parsed.memos) && parsed.memos.length > 0) {
          this.state.memos = parsed.memos;
          if (parsed.counts) this.state.counts = parsed.counts;
        }
      }
    } catch (_) {}
  }

  saveCache() {
    try {
      if (!this.state.activeTagFilter &&
          !this.state.activeCategoryFilter &&
          !this.state.activeEntityFilter &&
          !this.state.searchQuery &&
          (!this.state.activePerspective || this.state.activePerspective === 'all')) {
        localStorage.setItem('pulse_cached_memos', JSON.stringify({
          memos: this.state.memos.slice(0, 40),
          counts: this.state.counts
        }));
      }
    } catch (_) {}
  }

  // --- Getters ---
  getState() {
    return this.state;
  }

  getDisplayedMemos() {
    const { memos, activePerspective, subThoughtFilter } = this.state;
    if (activePerspective === 'captures') {
      return memos.filter(m => m.provenance === 'capture');
    }
    if (activePerspective === 'thoughts') {
      if (subThoughtFilter === 'human') {
        return memos.filter(m => m.provenance === 'human');
      }
      if (subThoughtFilter === 'ai') {
        return memos.filter(m => m.provenance === 'ai');
      }
      return memos.filter(m => m.provenance !== 'capture');
    }
    return memos;
  }

  // --- State Mutators ---
  setMemos(fetchedMemos, { append = false, counts = null, hasMore = true } = {}) {
    if (append) {
      this.state.memos.push(...fetchedMemos);
      this.state.offset = this.state.memos.length;
      this.state.hasMore = hasMore;
      this.emit('memos:append', { newMemos: fetchedMemos });
    } else {
      this.state.memos = fetchedMemos;
      this.state.offset = fetchedMemos.length;
      this.state.hasMore = hasMore;
      if (counts) {
        this.state.counts = counts;
      }
      this.saveCache();
      this.emit('memos:change', { memos: this.state.memos, counts: this.state.counts });
    }
  }

  patchMemo(updatedMemo) {
    const idx = this.state.memos.findIndex(m => m.id === updatedMemo.id);
    if (idx !== -1) {
      this.state.memos[idx] = updatedMemo;
    } else {
      this.state.memos.unshift(updatedMemo);
    }
    this.saveCache();
    this.emit('memo:patch', { memo: updatedMemo, index: idx });
  }

  removeMemo(memoId) {
    const idx = this.state.memos.findIndex(m => m.id === memoId);
    if (idx !== -1) {
      this.state.memos.splice(idx, 1);
      if (this.state.counts && this.state.counts.all > 0) {
        this.state.counts.all--;
      }
      this.saveCache();
      this.emit('memo:remove', { memoId, index: idx });
    }
  }

  setTaxonomy(taxonomy) {
    this.state.taxonomy = taxonomy;
    this.emit('taxonomy:change', { taxonomy });
  }

  setEntities(entities) {
    this.state.entities = entities;
    this.emit('entities:change', { entities });
  }

  setEntityIntelStories(stories) {
    this.state.entityIntelStories = stories || [];
    this.emit('intel:change', { stories: this.state.entityIntelStories });
  }

  setPerspective(perspective, subThought = 'all') {
    this.state.activePerspective = perspective;
    this.state.subThoughtFilter = subThought;
    this.emit('perspective:change', { perspective, subThought });
  }

  setSubThought(sub) {
    this.state.subThoughtFilter = sub;
    this.emit('perspective:change', { perspective: this.state.activePerspective, subThought: sub });
  }

  setTaxTab(tab) {
    this.state.activeTaxTab = tab;
    this.emit('taxtab:change', { tab });
  }

  setFilters({ category = null, tag = null, entity = null, search = '' } = {}) {
    this.state.activeCategoryFilter = category;
    this.state.activeTagFilter = tag;
    this.state.activeEntityFilter = entity;
    this.state.searchQuery = search;
    if (category) {
      this.ensureCategoryTreeExpanded(category);
    }
    this.emit('filter:change', {
      category: this.state.activeCategoryFilter,
      tag: this.state.activeTagFilter,
      entity: this.state.activeEntityFilter,
      search: this.state.searchQuery
    });
  }

  clearFilters() {
    this.setFilters({ category: null, tag: null, entity: null, search: '' });
  }

  ensureCategoryTreeExpanded(catPath) {
    if (!catPath) return;
    const parts = catPath.split(/\s*\/\s*/).filter(Boolean);
    if (parts.length >= 1) {
      this.state.expandedPillars.add(parts[0]);
    }
    if (parts.length >= 2) {
      this.state.expandedSubcats.add(`${parts[0]} / ${parts[1]}`);
    }
  }

  togglePillarExpanded(pillarName) {
    if (this.state.expandedPillars.has(pillarName)) {
      this.state.expandedPillars.delete(pillarName);
    } else {
      this.state.expandedPillars.add(pillarName);
    }
    this.emit('taxonomy:tree-toggle', { pillar: pillarName });
  }

  toggleSubcatExpanded(subPath) {
    if (this.state.expandedSubcats.has(subPath)) {
      this.state.expandedSubcats.delete(subPath);
    } else {
      this.state.expandedSubcats.add(subPath);
    }
    this.emit('taxonomy:tree-toggle', { subcat: subPath });
  }

  // --- Staged Composer State ---
  setStagedCategories(categories) {
    this.state.stagedCategories = categories;
    this.persistLocalityCategories();
    this.emit('staged:change', this.getStagedData());
  }

  setStagedTags(tags) {
    this.state.stagedTags = tags;
    this.emit('staged:change', this.getStagedData());
  }

  setStagedImages(images) {
    this.state.stagedImages = images;
    this.emit('staged:change', this.getStagedData());
  }

  setStagedSourceRef(sourceRef) {
    this.state.stagedSourceRef = sourceRef;
    this.emit('staged:change', this.getStagedData());
  }

  resetStaged() {
    this.state.stagedTags = [];
    this.state.stagedImages = [];
    this.state.stagedSourceRef = null;
    // Categories are preserved for locality of reference!
    this.emit('staged:change', this.getStagedData());
  }

  getStagedData() {
    return {
      categories: this.state.stagedCategories,
      tags: this.state.stagedTags,
      images: this.state.stagedImages,
      sourceRef: this.state.stagedSourceRef
    };
  }

  // --- Autocomplete Candidates Generation ---
  getAllCandidateOptions() {
    const categoryOptions = new Map();
    const tagOptions = new Map();

    // 1. From 5-Pillar Taxonomy Tree
    const categories = this.state.taxonomy?.tree?.categories || [];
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

    // 2. From Global Historical Tags & Categories (Full Ledger SSOT)
    const globalTags = this.state.taxonomy?.allTags || [
      '#冲浪', '#生活/冲浪', '#日常/冲浪', '#日常', '#重要', '#灵感', '#精华', '#书摘', '#漫画摘录'
    ];
    for (const gt of globalTags) {
      if (gt && !isChapterTitle(gt) && !tagOptions.has(gt)) {
        tagOptions.set(gt, { value: gt, label: `🏷️ ${gt}`, kind: 'tag' });
      }
    }

    const globalCats = this.state.taxonomy?.allCategories || ['冲浪', '随想 / 杂记'];
    for (const gc of globalCats) {
      if (gc && gc !== '随想 / 杂记' && !isChapterTitle(gc) && !categoryOptions.has(gc)) {
        categoryOptions.set(gc, { value: gc, label: `📁 ${gc}`, kind: 'category' });
      }
    }

    // Ensure standalone categories like '冲浪' are also available as tags ('#冲浪')
    for (const catKey of categoryOptions.keys()) {
      if (!catKey.includes(' / ') && catKey !== '随想 / 杂记') {
        const hashTag = `#${catKey}`;
        if (!tagOptions.has(hashTag)) {
          tagOptions.set(hashTag, { value: hashTag, label: `🏷️ ${hashTag}`, kind: 'tag' });
        }
      }
    }

    // 3. From In-Memory Historical Memos (incremental updates)
    for (const m of this.state.memos || []) {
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
    if (this.state.entities) {
      for (const [entCat, list] of Object.entries(this.state.entities)) {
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
}

// Singleton instance
export const store = new MemosStore();
