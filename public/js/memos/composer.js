/**
 * Memos Hub Composer Component (Zero-Build ESM)
 * Encapsulates the top memo composer, unified category/tag chips container,
 * autocomplete dropdown, image drag/paste & OCR, and memo publishing.
 */

import { createMemo, uploadImage, performOcr, aiAutoTag, fetchTaxonomy, fetchEntities } from './api.js';
import { store } from './store.js';
import { formatMemoMarkdown } from './card.js';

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

export class MemoComposer {
  constructor(options = {}) {
    this.options = options; // e.g. { onPublishSuccess: () => {} }

    this.els = {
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
      publishBtn: document.getElementById('memo-publish-btn')
    };

    this.currentDropdownCandidates = [];
    this.currentDropdownActiveIndex = -1;
    this.matchDebounce = null;
  }

  init() {
    if (!this.els.contentInput) return;

    this.setupEvents();
    this.renderComposerCategories();
    this.renderComposerTags();
    this.renderComposerImages();
    this.autoResizeComposer();

    // Subscribe to store staged changes
    store.on('staged:change', () => {
      this.renderComposerCategories();
      this.renderComposerTags();
      this.renderComposerImages();
    });
  }

  autoResizeComposer() {
    const input = this.els.contentInput;
    if (!input) return;
    input.style.height = 'auto';
    const scrollH = input.scrollHeight;
    const maxViewportH = Math.max(650, Math.floor(window.innerHeight * 0.75));
    const targetH = Math.max(120, Math.min(scrollH, maxViewportH));
    input.style.height = `${targetH}px`;
    if (this.els.composerPreview) {
      this.els.composerPreview.style.minHeight = `${targetH}px`;
    }
  }

  setupEvents() {
    const els = this.els;

    els.contentInput?.addEventListener('focus', () => this.autoResizeComposer());

    // Multi-Select Category & Tag Autocomplete Dropdown
    els.catInput?.addEventListener('focus', () => {
      this.renderCategoryDropdown(els.catInput.value.trim());
    });

    els.catInput?.addEventListener('input', () => {
      this.renderCategoryDropdown(els.catInput.value.trim());
    });

    els.catInput?.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        if (this.currentDropdownCandidates.length > 0) {
          e.preventDefault();
          if (this.currentDropdownActiveIndex < 0) {
            this.currentDropdownActiveIndex = 0;
          } else {
            this.currentDropdownActiveIndex = (this.currentDropdownActiveIndex + 1) % this.currentDropdownCandidates.length;
          }
          this.updateDropdownHighlight();
        }
      } else if (e.key === 'ArrowUp') {
        if (this.currentDropdownCandidates.length > 0) {
          e.preventDefault();
          if (this.currentDropdownActiveIndex <= 0) {
            this.currentDropdownActiveIndex = this.currentDropdownCandidates.length - 1;
          } else {
            this.currentDropdownActiveIndex = this.currentDropdownActiveIndex - 1;
          }
          this.updateDropdownHighlight();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (this.currentDropdownActiveIndex >= 0 && this.currentDropdownActiveIndex < this.currentDropdownCandidates.length) {
          const cand = this.currentDropdownCandidates[this.currentDropdownActiveIndex];
          this.toggleCategoryOrTagOption(cand.value);
          els.catInput.value = '';
          this.renderCategoryDropdown('');
        } else {
          const val = els.catInput?.value.trim().replace(/[,，]+$/, '');
          if (val) {
            this.commitCategoryOrTagInput(val);
            if (els.catInput) els.catInput.value = '';
            this.renderCategoryDropdown('');
          }
        }
      } else if (e.key === 'Backspace' && !els.catInput.value) {
        const state = store.getState();
        if (state.stagedTags.length > 0) {
          const lastTag = state.stagedTags.pop();
          this.renderComposerCategories();
          this.renderComposerTags();
          els.catInput.value = lastTag;
          this.renderCategoryDropdown(lastTag);
          els.catInput.select();
        } else if (state.stagedCategories.length > 0) {
          const lastCat = state.stagedCategories.pop();
          store.persistLocalityCategories();
          this.renderComposerCategories();
          this.renderComposerTags();
          els.catInput.value = lastCat;
          this.renderCategoryDropdown(lastCat);
          els.catInput.select();
        }
      } else if (e.key === 'Escape') {
        els.catDropdown?.classList.add('hidden');
      }
    });

    els.catCreateBtn?.addEventListener('click', (e) => {
      e.preventDefault();
      const val = els.catInput?.value.trim().replace(/[,，]+$/, '');
      if (val) {
        this.commitCategoryOrTagInput(val);
        if (els.catInput) els.catInput.value = '';
        this.renderCategoryDropdown('');
      }
    });

    document.addEventListener('click', (e) => {
      if (els.catWrap && !els.catWrap.contains(e.target)) {
        els.catDropdown?.classList.add('hidden');
      }
    });

    // Write / Preview Mode Switch
    els.modeWriteBtn?.addEventListener('click', () => {
      els.modeWriteBtn.classList.add('active');
      els.modePreviewBtn?.classList.remove('active');
      els.contentInput.classList.remove('hidden');
      els.composerPreview?.classList.add('hidden');
      this.autoResizeComposer();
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
        this.autoResizeComposer();
      }
    });

    els.composerPreview?.addEventListener('click', (e) => {
      const sel = window.getSelection();
      if (sel && sel.toString().trim().length > 0) return;
      if (e.target.closest('a, button, input')) return;
      els.modeWriteBtn?.click();
    });

    // Toolbar Actions
    els.aiTagBtn?.addEventListener('click', () => this.handleAiAutoTag());
    els.publishBtn?.addEventListener('click', () => this.handlePublishMemo());

    // Live auto-matching of tags & entities as user types in contentInput
    els.contentInput?.addEventListener('input', () => {
      this.autoResizeComposer();
      clearTimeout(this.matchDebounce);
      this.matchDebounce = setTimeout(() => {
        this.liveAutoMatchFromContent(els.contentInput.value);
      }, 300);
    });

    if (els.contentInput && window.PulseUtils?.bindMarkdownEditorKeys) {
      window.PulseUtils.bindMarkdownEditorKeys(els.contentInput);
    }

    // Ctrl + S / Cmd + S to Publish
    els.contentInput?.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        this.handlePublishMemo();
      }
    });

    // Image file input
    els.imageInput?.addEventListener('change', (e) => this.handleImageFileInput(e));

    // Image Paste listener on textarea
    els.contentInput?.addEventListener('paste', (e) => this.handlePasteImage(e));

    // Source Ref Clear
    els.sourceRefClear?.addEventListener('click', () => {
      store.setStagedSourceRef(null);
      els.sourceRefBadge?.classList.add('hidden');
    });
  }

  isEntRedundantWithStagedCats(entName) {
    if (!entName) return true;
    const cleanEnt = entName.trim().toLowerCase();
    const stagedCats = store.getState().stagedCategories;
    for (const catStr of stagedCats) {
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

  commitCategoryOrTagInput(rawVal) {
    if (!rawVal || !rawVal.trim()) return;
    const items = rawVal.split(/[·,，;；]+/).map(s => s.trim()).filter(Boolean);
    const state = store.getState();

    for (const item of items) {
      if (item.startsWith('※')) {
        const entName = item.includes('/') ? item.split('/').pop().trim() : item.replace(/^※\s*/, '').trim();
        const compactTag = `※ ${entName}`;
        if (entName && !this.isEntRedundantWithStagedCats(entName) && !state.stagedTags.includes(compactTag)) {
          state.stagedTags.push(compactTag);
        }
        continue;
      }

      const cleanNoHash = item.replace(/^#+/, '').trim();
      const parts = cleanNoHash.split(/\s*[/／]\s*/).filter(Boolean);
      if (parts.length === 0) continue;

      const knownPillars = ['知识', '深思', '根源', '资源', '生活', '冲浪'];
      if (item.startsWith('#')) {
        // Tag with explicit # -> preserve full hierarchy, e.g. #深思/根源, #生活/冲浪
        const tagStr = `#${parts.join('/')}`;
        if (!state.stagedTags.includes(tagStr)) {
          state.stagedTags.push(tagStr);
        }
      } else if (parts.length === 1 && !knownPillars.includes(parts[0])) {
        // Standalone single word not in known pillars -> default to tag
        const tagStr = `#${parts[0]}`;
        if (!state.stagedTags.includes(tagStr)) {
          state.stagedTags.push(tagStr);
        }
      } else {
        // Multi-segment category path or known pillar -> category (e.g. 深思 / 根源)
        const normalizedCat = parts.join(' / ');
        if (!state.stagedCategories.includes(normalizedCat)) {
          state.stagedCategories.push(normalizedCat);
        }
      }
    }

    // Prune redundant entity tags
    state.stagedTags = state.stagedTags.filter(t => {
      if (t.startsWith('※')) {
        const entName = t.replace(/^※\s*/, '').trim();
        return !this.isEntRedundantWithStagedCats(entName);
      }
      return true;
    });

    store.persistLocalityCategories();
    this.renderComposerCategories();
    this.renderComposerTags();
  }

  toggleCategoryOrTagOption(optValue) {
    if (!optValue) return;
    const state = store.getState();
    if (optValue.startsWith('※') || optValue.startsWith('#')) {
      // All tags (including hierarchical ones like #深思/根源, #生活/冲浪) stay in stagedTags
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
      state.stagedTags = state.stagedTags.filter(t => {
        if (t.startsWith('※')) {
          const entName = t.replace(/^※\s*/, '').trim();
          return !this.isEntRedundantWithStagedCats(entName);
        }
        return true;
      });
    }
    store.persistLocalityCategories();
    this.renderComposerCategories();
    this.renderComposerTags();
  }

  renderComposerCategories() {
    const catChips = this.els.catChips;
    if (!catChips) return;
    const state = store.getState();
    const hasCats = state.stagedCategories && state.stagedCategories.length > 0;
    const hasTags = state.stagedTags && state.stagedTags.length > 0;

    if (!hasCats && !hasTags) {
      catChips.innerHTML = '';
      return;
    }

    let html = '';

    // 1. Render Category Chips
    if (hasCats) {
      html += state.stagedCategories.map((cat, idx) => `
        <span class="composer-cat-chip" data-idx="${idx}" data-kind="cat">
          <span class="composer-cat-chip-text" title="点击或双击直接修改此分类">📁 ${safeEscapeHtml(cat)}</span>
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
            <span class="composer-cat-chip-text" style="cursor:default;">🏷️ ${safeEscapeHtml(displayLabel)}</span>
            <button type="button" class="composer-cat-chip-del" data-idx="${idx}" data-kind="tag" title="移除此标签">✕</button>
          </span>
        `;
      }).join('');
    }

    catChips.innerHTML = html;

    // Click on chip text to turn into inline editable input
    catChips.querySelectorAll('.composer-cat-chip[data-kind="cat"] .composer-cat-chip-text').forEach(textSpan => {
      textSpan.addEventListener('click', (e) => {
        e.stopPropagation();
        const chip = textSpan.closest('.composer-cat-chip');
        const idx = parseInt(chip.getAttribute('data-idx'), 10);
        const currentVal = store.getState().stagedCategories[idx];
        if (!currentVal) return;

        chip.classList.add('is-editing');
        chip.innerHTML = `
          <span style="font-size:0.75rem;">📁</span>
          <input type="text" class="composer-cat-chip-inline-input" value="${safeEscapeHtml(currentVal)}">
          <button type="button" class="composer-cat-chip-confirm" title="确认修改 (Enter)">✓</button>
          <button type="button" class="composer-cat-chip-cancel" title="取消 (Esc)">✕</button>
        `;

        const input = chip.querySelector('.composer-cat-chip-inline-input');
        const confirmBtn = chip.querySelector('.composer-cat-chip-confirm');
        const cancelBtn = chip.querySelector('.composer-cat-chip-cancel');

        input.focus();
        input.select();

        let committed = false;
        const commitEdit = () => {
          if (committed) return;
          committed = true;
          const newVal = input.value.trim().replace(/^#+/, '').replace(/\s*\/\s*/g, ' / ');
          const currentCats = store.getState().stagedCategories;
          if (newVal) {
            currentCats[idx] = newVal;
          } else {
            currentCats.splice(idx, 1);
          }
          store.persistLocalityCategories();
          this.renderComposerCategories();
          this.renderComposerTags();
          if (!this.els.catDropdown?.classList.contains('hidden')) {
            this.renderCategoryDropdown(this.els.catInput?.value.trim() || '');
          }
        };

        const cancelEdit = () => {
          if (committed) return;
          committed = true;
          this.renderComposerCategories();
        };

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

    // Delete chip event
    catChips.querySelectorAll('.composer-cat-chip-del').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const kind = btn.getAttribute('data-kind');
        const idx = parseInt(btn.getAttribute('data-idx'), 10);
        const state = store.getState();
        if (kind === 'cat') {
          state.stagedCategories.splice(idx, 1);
          store.persistLocalityCategories();
        } else if (kind === 'tag') {
          state.stagedTags.splice(idx, 1);
        }
        this.renderComposerCategories();
        this.renderComposerTags();
        if (!this.els.catDropdown?.classList.contains('hidden')) {
          this.renderCategoryDropdown(this.els.catInput?.value.trim() || '');
        }
      });
    });
  }

  renderComposerTags() {
    if (!this.els.tagsStrip) return;
    this.els.tagsStrip.classList.add('hidden');
    this.els.tagsStrip.innerHTML = '';
  }

  renderComposerImages() {
    const strip = this.els.imagesStrip;
    if (!strip) return;
    const images = store.getState().stagedImages;
    if (images.length === 0) {
      strip.classList.add('hidden');
      strip.innerHTML = '';
      return;
    }

    strip.classList.remove('hidden');
    strip.innerHTML = images.map((imgUrl, idx) => `
      <div class="composer-img-preview" data-idx="${idx}" data-url="${safeEscapeHtml(imgUrl)}" title="点击查看大图 (Esc退出)">
        <img src="${safeEscapeHtml(imgUrl)}" alt="Upload preview">
        <button class="composer-img-remove-btn" data-idx="${idx}" title="移除图片">✕</button>
      </div>
    `).join('');

    strip.querySelectorAll('.composer-img-preview').forEach(card => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('.composer-img-remove-btn')) return;
        const url = card.getAttribute('data-url');
        if (url && (window.showImageLightbox || window.PulseUtils?.showImageLightbox)) {
          (window.showImageLightbox || window.PulseUtils.showImageLightbox)(url);
        }
      });
    });

    strip.querySelectorAll('.composer-img-remove-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = parseInt(btn.getAttribute('data-idx'), 10);
        store.getState().stagedImages.splice(idx, 1);
        this.renderComposerImages();
      });
    });
  }

  updateDropdownHighlight() {
    if (!this.els.catDropdown) return;
    const items = this.els.catDropdown.querySelectorAll('.memo-dropdown-item[data-cand-idx]');
    items.forEach(el => {
      const idx = parseInt(el.getAttribute('data-cand-idx'), 10);
      if (idx === this.currentDropdownActiveIndex) {
        el.classList.add('is-highlighted');
        el.scrollIntoView({ block: 'nearest' });
      } else {
        el.classList.remove('is-highlighted');
      }
    });
  }

  renderCategoryDropdown(filterText = '') {
    if (!this.els.catDropdown) return;
    const { categories, tags } = store.getAllCandidateOptions();
    const state = store.getState();
    const rawInput = (filterText || '').trim();
    const isTagExplicit = rawInput.startsWith('#');
    const norm = (s) => (s || '').toLowerCase().replace(/^#+/, '').replace(/\s*[/／]\s*/g, '/').trim();
    const normQ = norm(rawInput);

    const matchedCats = categories.filter(c => !normQ || norm(c.value).includes(normQ) || norm(c.label).includes(normQ));
    const matchedTags = tags.filter(t => !normQ || norm(t.value).includes(normQ) || norm(t.label).includes(normQ));

    this.currentDropdownCandidates = [];
    this.currentDropdownActiveIndex = -1;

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
          const candIdx = this.currentDropdownCandidates.length;
          this.currentDropdownCandidates.push({ value: rc, kind: 'category' });
          html += `
            <div class="memo-dropdown-item ${isSelected ? 'is-selected' : ''}" data-val="${safeEscapeHtml(rc)}" data-cand-idx="${candIdx}">
              <span>⚡ 📁 ${safeEscapeHtml(rc)}</span>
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
        const candIdx = this.currentDropdownCandidates.length;
        this.currentDropdownCandidates.push({ value: c.value, kind: 'category' });
        html += `
          <div class="memo-dropdown-item ${isSelected ? 'is-selected' : ''}" data-val="${safeEscapeHtml(c.value)}" data-cand-idx="${candIdx}">
            <span>${safeEscapeHtml(c.label)}</span>
            <span class="dropdown-check-mark">${isSelected ? '✓ 已选' : '+ 选择'}</span>
          </div>
        `;
      }
    }

    if (matchedTags.length > 0) {
      html += `<div class="memo-dropdown-group-title">🏷️ 关联标签 & 实体索引</div>`;
      for (const t of matchedTags.slice(0, 14)) {
        const isSelected = state.stagedTags.includes(t.value);
        const candIdx = this.currentDropdownCandidates.length;
        this.currentDropdownCandidates.push({ value: t.value, kind: 'tag' });
        html += `
          <div class="memo-dropdown-item ${isSelected ? 'is-selected' : ''}" data-val="${safeEscapeHtml(t.value)}" data-cand-idx="${candIdx}">
            <span>${safeEscapeHtml(t.label)}</span>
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
            const candIdx = this.currentDropdownCandidates.length;
            this.currentDropdownCandidates.push({ value: asTagVal, kind: 'tag' });
            html += `
              <div class="memo-dropdown-item is-create" data-val="${safeEscapeHtml(asTagVal)}" data-cand-idx="${candIdx}">
                <span>➕ 🏷️ 新建标签：<strong>${safeEscapeHtml(asTagVal)}</strong></span>
                <span class="dropdown-item-hint">Enter 或点击添加</span>
              </div>
            `;
          }
        } else {
          if (!exactCatExists) {
            const candIdx = this.currentDropdownCandidates.length;
            this.currentDropdownCandidates.push({ value: asCatVal, kind: 'category' });
            html += `
              <div class="memo-dropdown-item is-create" data-val="${safeEscapeHtml(asCatVal)}" data-cand-idx="${candIdx}">
                <span>➕ 📁 新建分类：<strong>${safeEscapeHtml(asCatVal)}</strong></span>
                <span class="dropdown-item-hint">作为多级分类</span>
              </div>
            `;
          }
          if (!exactTagExists) {
            const candIdx = this.currentDropdownCandidates.length;
            this.currentDropdownCandidates.push({ value: asTagVal, kind: 'tag' });
            html += `
              <div class="memo-dropdown-item is-create" data-val="${safeEscapeHtml(asTagVal)}" data-cand-idx="${candIdx}">
                <span>➕ 🏷️ 新建标签：<strong>${safeEscapeHtml(asTagVal)}</strong></span>
                <span class="dropdown-item-hint">作为自定义标签</span>
              </div>
            `;
          }
        }
      }
    }

    if (normQ && this.currentDropdownCandidates.length > 0) {
      this.currentDropdownActiveIndex = 0;
    }

    this.els.catDropdown.innerHTML = html;
    this.els.catDropdown.classList.remove('hidden');

    this.updateDropdownHighlight();

    this.els.catDropdown.querySelectorAll('.memo-dropdown-item').forEach(item => {
      item.addEventListener('mouseenter', () => {
        const candIdx = item.getAttribute('data-cand-idx');
        if (candIdx !== null && candIdx !== undefined) {
          this.currentDropdownActiveIndex = parseInt(candIdx, 10);
          this.updateDropdownHighlight();
        }
      });
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const val = item.getAttribute('data-val');
        if (val) {
          this.toggleCategoryOrTagOption(val);
          if (this.els.catInput) {
            this.els.catInput.value = '';
          }
          this.renderCategoryDropdown('');
        }
      });
    });
  }

  liveAutoMatchFromContent(text = '') {
    if (!text || !text.trim()) return;
    const lower = text.toLowerCase();
    let changed = false;
    const state = store.getState();

    // 1. Match inline #tags
    const inlineTags = (text.match(/#[^\s#<\[\]\(\)，。！？；：“”‘’]+/g) || [])
      .filter(t => !t.startsWith('#/') && t.length > 1);
    for (const t of inlineTags) {
      if (!state.stagedTags.includes(t)) {
        state.stagedTags.push(t);
        changed = true;
      }
    }

    // 2. Match Taxonomy leaves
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

    // 3. Match known Entities
    if (state.entities) {
      for (const [, list] of Object.entries(state.entities)) {
        for (const ent of list || []) {
          if (ent.name && ent.name.length >= 2 && lower.includes(ent.name.toLowerCase())) {
            if (!this.isEntRedundantWithStagedCats(ent.name)) {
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
      this.renderComposerCategories();
      this.renderComposerTags();
    }
  }

  async handlePasteImage(e) {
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
            await this.uploadAndStageImage(file);
          }
        }
      }
    }
    if (!handledImage && clipboardData.files && clipboardData.files.length > 0) {
      for (let file of clipboardData.files) {
        if (file.type.startsWith('image/')) {
          e.preventDefault();
          await this.uploadAndStageImage(file);
        }
      }
    }
  }

  async handleImageFileInput(e) {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    for (let file of files) {
      await this.uploadAndStageImage(file);
    }
    e.target.value = '';
  }

  async uploadAndStageImage(file) {
    safeShowToast('正在上传图片...');
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const dataUrl = event.target.result;
        const d = await uploadImage(dataUrl, file.name || 'screenshot.png');
        if (d.success && d.url) {
          store.getState().stagedImages.push(d.url);
          this.renderComposerImages();
          safeShowToast('图片已添加，正在提取文字...');

          // Run local RapidOCR in background
          try {
            const ocrData = await performOcr(d.filename, d.url);
            if (ocrData.success && ocrData.fullText) {
              const extractedText = ocrData.fullText.trim();
              if (extractedText) {
                if (this.els.contentInput) {
                  const currentVal = this.els.contentInput.value.trim();
                  this.els.contentInput.value = currentVal ? `${currentVal}\n\n${extractedText}` : extractedText;
                  this.els.contentInput.dispatchEvent(new Event('input', { bubbles: true }));
                  this.liveAutoMatchFromContent(this.els.contentInput.value);
                }
                safeShowToast('已提取图片文字');
              } else {
                safeShowToast('图片已添加');
              }
            } else {
              safeShowToast('图片已添加');
            }
          } catch (ocrErr) {
            console.warn('[Memo Composer OCR Error]:', ocrErr);
            safeShowToast('图片已添加');
          }
        } else {
          safeShowToast('上传失败: ' + (d.error || '未知错误'));
        }
      } catch (err) {
        safeShowToast('上传异常: ' + err.message);
      }
    };
    reader.readAsDataURL(file);
  }

  async handleAiAutoTag() {
    const els = this.els;
    const content = els.contentInput?.value.trim() || '';
    const state = store.getState();
    if (!content && state.stagedImages.length === 0) {
      safeShowToast('请先输入笔记内容或上传图片');
      return;
    }

    const pendingCatInput = els.catInput?.value.trim();
    if (pendingCatInput) {
      this.commitCategoryOrTagInput(pendingCatInput);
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
      const data = await aiAutoTag({
        content,
        existingTags,
        images: state.stagedImages
      });
      if (data.success) {
        if (data.category && data.category !== '随想 / 杂记') {
          this.commitCategoryOrTagInput(data.category);
        }
        if (Array.isArray(data.tags)) {
          for (const t of data.tags) {
            this.commitCategoryOrTagInput(t);
          }
        }
        safeShowToast('已完成智能打标');
        fetchTaxonomy().then(d => { if (d.success) store.setTaxonomy(d.taxonomy); }).catch(() => {});
        fetchEntities().then(d => { if (d.success) store.setEntities(d.entities); }).catch(() => {});
      } else {
        safeShowToast('打标失败: ' + (data.error || ''));
      }
    } catch (err) {
      safeShowToast('请求超时: ' + err.message);
    } finally {
      if (els.aiTagBtn) {
        els.aiTagBtn.classList.remove('loading');
        els.aiBtnText.textContent = 'AI 智能打标';
      }
    }
  }

  async handlePublishMemo() {
    const els = this.els;
    const content = els.contentInput?.value.trim();
    const state = store.getState();
    if (!content && state.stagedImages.length === 0) {
      safeShowToast('请输入闪念内容或上传图片');
      return;
    }

    const pendingCat = els.catInput?.value.trim();
    if (pendingCat) {
      this.commitCategoryOrTagInput(pendingCat);
      els.catInput.value = '';
    }

    this.liveAutoMatchFromContent(content);

    const category = state.stagedCategories.length > 0
      ? state.stagedCategories.join(' · ')
      : '随想 / 杂记';

    const inlineTags = (content.match(/#[^\s#<\[\]\(\)，。！？；：“”‘’]+/g) || [])
      .filter(t => !t.startsWith('#/') && t.length > 1);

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
      const d = await createMemo({
        content,
        category,
        tags: combinedTags,
        images: combinedImages,
        sourceRef: state.stagedSourceRef,
        autoTag: false
      });

      if (d.success) {
        // Reset composer (Categories preserved for locality of reference!)
        els.contentInput.value = '';
        this.autoResizeComposer();
        if (els.catInput) els.catInput.value = '';
        store.persistLocalityCategories();
        state.stagedTags = [];
        state.stagedImages = [];
        state.stagedSourceRef = null;
        this.renderComposerCategories();
        this.renderComposerTags();
        this.renderComposerImages();
        els.catDropdown?.classList.add('hidden');
        els.sourceRefBadge?.classList.add('hidden');
        if (els.composerPreview) els.composerPreview.innerHTML = '';
        if (els.modeWriteBtn) els.modeWriteBtn.click();

        safeShowToast('发布成功');

        if (typeof this.options.onPublishSuccess === 'function') {
          this.options.onPublishSuccess(d.memo);
        }

        // Silently refresh after 3.5s when background multimodal AI entity & tag extraction completes
        setTimeout(() => {
          if (typeof this.options.onPublishSuccess === 'function') {
            this.options.onPublishSuccess(null);
          }
        }, 3500);
      } else {
        safeShowToast('保存失败: ' + (d.error || '未知错误'));
      }
    } catch (err) {
      safeShowToast('网络错误: ' + err.message);
    } finally {
      els.publishBtn.disabled = false;
      els.publishBtn.innerHTML = `<span>发布闪念</span><span class="btn-icon">🚀</span>`;
    }
  }
}
