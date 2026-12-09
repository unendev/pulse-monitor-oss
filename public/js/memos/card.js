/**
 * Memos Hub Card Component (Zero-Build ESM)
 * Handles card HTML rendering (with front-loaded header tags), inline editing, and 0ms optimistic DOM patch.
 */

import { updateMemo, deleteMemo, togglePinMemo, uploadImage, fetchTaxonomy, fetchEntities } from './api.js';
import { store } from './store.js';

// Safe DOM & String Helpers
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

export function formatTimestamp(isoStr) {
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
  } catch (_) {
    return isoStr;
  }
}

export function formatMemoMarkdown(text = '') {
  if (!text) return '';
  if (window.PulseUtils && typeof window.PulseUtils.renderMarkdown === 'function') {
    return window.PulseUtils.renderMarkdown(text, { highlightTags: true });
  }
  if (typeof window.renderMarkdown === 'function') {
    return window.renderMarkdown(text, { highlightTags: true });
  }
  return safeEscapeHtml(text);
}

/**
 * Pure function to render a single memo card HTML string.
 * Tags and categories are front-loaded in the card header.
 */
export function renderSingleMemoCardHtml(memo) {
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
        <img src="${safeEscapeHtml(imgUrl)}" class="memo-card-image-thumb" loading="lazy" onclick="(window.showImageLightbox || window.PulseUtils?.showImageLightbox || window.open)('${safeEscapeHtml(imgUrl)}')" title="点击查看高清大图 (Esc退出)" alt="Memo attachment">
      `).join('') +
    `</div>`;
  }

  // Source reference
  let sourceRefHtml = '';
  if (memo.sourceRef && memo.sourceRef.title) {
    sourceRefHtml = `
      <a href="${safeEscapeHtml(memo.sourceRef.url || '#')}" target="_blank" rel="noopener" class="memo-source-ref">
        <span>🔗</span>
        <span>[${safeEscapeHtml(memo.sourceRef.source || '情报源')}] ${safeEscapeHtml(memo.sourceRef.title)}</span>
      </a>
    `;
  }

  // Category badges
  const categoryItems = (memo.category || '随想 / 杂记')
    .split(/\s*·\s*/)
    .map(c => c.trim())
    .filter(Boolean);
  const categoryBadgesHtml = categoryItems
    .map(c => `<span class="memo-card-cat-badge" data-cat="${safeEscapeHtml(c)}" title="点击筛选此分类">📁 ${safeEscapeHtml(c)}</span>`)
    .join('');

  // Tags rendered directly in card header alongside category (never buried by tall images)
  const entitiesState = store.getState().entities;
  const shortTypeMap = { '作品与IP': '作品', '技术与工具': '技术', '关键人物': '人物', '核心概念': '概念' };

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
      entityAttr = `data-entity="${safeEscapeHtml(entName)}"`;

      if (entitiesState) {
        for (const [entCat, list] of Object.entries(entitiesState)) {
          const found = (list || []).find(e => e.name === entName);
          if (found) {
            const shortLabel = shortTypeMap[entCat] || '概念';
            tooltipText = `${shortLabel}：${found.summary || entName}`;
            break;
          }
        }
      }
    }

    return `<span class="${pillClass}" data-tag="${safeEscapeHtml(tag)}" ${entityAttr} title="${safeEscapeHtml(tooltipText)}">${safeEscapeHtml(displayLabel)}</span>`;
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

/**
 * Bind interactive events to a rendered memo card.
 */
export function attachCardListeners(card, memoData) {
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
      if (cat) {
        store.setFilters({ category: cat });
      }
    });
  });

  // Tag / Entity pill click to filter
  card.querySelectorAll('.memo-tag-pill').forEach(pill => {
    pill.addEventListener('click', () => {
      const entName = pill.getAttribute('data-entity');
      if (entName) {
        store.setFilters({ entity: entName });
        safeShowToast(`已筛选实体：${entName}`);
      } else {
        const tag = pill.getAttribute('data-tag');
        if (tag) {
          store.setFilters({ tag });
        }
      }
    });
  });

  // Copy action
  card.querySelector('[data-action="copy"]')?.addEventListener('click', () => {
    navigator.clipboard.writeText(memoData.content).then(() => {
      safeShowToast('已复制到剪贴板');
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
      const d = await togglePinMemo(memoId);
      if (d.success) {
        const nextPinned = d.pinned !== undefined ? d.pinned : Boolean(d.memo?.pinned);
        if (d.memo) {
          store.patchMemo(d.memo);
        } else {
          memoData.pinned = nextPinned;
          store.patchMemo({ ...memoData, pinned: nextPinned });
        }
        safeShowToast(nextPinned ? '已置顶' : '已取消置顶');
        if (window.MemosHub?.loadMemos) {
          await window.MemosHub.loadMemos();
        }
      } else {
        safeShowToast('置顶操作失败: ' + (d.error || '未知错误'));
        pinBtn.disabled = false;
      }
    } catch (e) {
      console.error('[Memos] Toggle pin failed:', e);
      safeShowToast('置顶操作失败: ' + e.message);
      pinBtn.disabled = false;
    }
  });

  // Delete action
  card.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
    if (!confirm('确定删除此条闪念记录吗？')) return;
    try {
      const d = await deleteMemo(memoId);
      if (d.success) {
        safeShowToast('已删除');
        card.remove();
        store.removeMemo(memoId);
      }
    } catch (e) {
      console.error('[Memos] Delete memo failed:', e);
      safeShowToast('删除失败: ' + e.message);
    }
  });
}

/**
 * Inline Card Edit Mode (Supports Multi-Category + Tag Autocomplete, 0ms Local Patch)
 */
export function enterMemoEditMode(card, memo) {
  if (card.querySelector('.memo-inline-editor')) return;

  let editCategories = (memo.category || '')
    .split(/\s*·\s*/)
    .map(c => c.trim())
    .filter(c => c && c !== '随想 / 杂记');
  let editTags = Array.isArray(memo.tags) ? [...memo.tags] : [];
  let editImages = Array.isArray(memo.images) ? [...memo.images] : [];
  const originalHtml = card.innerHTML;
  const candidates = store.getAllCandidateOptions();
  const datalistId = `inline-datalist-${memo.id}`;

  function renderEditForm() {
    card.innerHTML = `
      <div class="memo-inline-editor">
        <datalist id="${datalistId}">
          ${candidates.allOptions.map(opt => `<option value="${safeEscapeHtml(opt.value)}">${safeEscapeHtml(opt.label)}</option>`).join('')}
        </datalist>
        <div class="inline-edit-header">
          <div class="inline-edit-cat-group" style="flex-wrap:wrap;flex:1;">
            <span class="inline-edit-label">分类/标签:</span>
            ${editCategories.map((cat, idx) => `
              <span class="composer-cat-chip" data-cat-idx="${idx}">
                <span class="composer-cat-chip-text" title="点击直接修改此分类">📁 ${safeEscapeHtml(cat)}</span>
                <button type="button" class="composer-cat-chip-del" data-cat-idx="${idx}">&times;</button>
              </span>
            `).join('')}
            ${editTags.map((t, idx) => `
              <span class="composer-cat-chip composer-tag-chip ${t.includes('实体') || t.startsWith('※') ? 'is-entity' : ''}" data-tag-idx="${idx}">
                <span class="composer-tag-chip-text">🏷️ ${safeEscapeHtml(t)}</span>
                <button type="button" class="composer-cat-chip-del" data-tag-idx="${idx}">&times;</button>
              </span>
            `).join('')}
            <input type="text" list="${datalistId}" class="inline-edit-cat-input" value="" placeholder="+ 分类/标签 (回车添加)...">
          </div>
          <span class="inline-edit-status">✏️ 正在编辑闪念</span>
        </div>

        <textarea class="inline-edit-textarea" placeholder="编辑闪念内容...">${safeEscapeHtml(memo.content)}</textarea>

        <div class="inline-edit-images-strip ${editImages.length === 0 ? 'hidden' : ''}">
          ${editImages.map((img, idx) => `
            <div class="inline-edit-img-item" data-idx="${idx}">
              <img src="${safeEscapeHtml(img)}" class="inline-edit-img-thumb" onclick="(window.showImageLightbox || window.PulseUtils?.showImageLightbox || window.open)('${safeEscapeHtml(img)}')" title="点击查看大图 (Esc退出)" alt="attachment">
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
                  const d = await uploadImage(re.target.result, file.name || 'inline_paste.png');
                  if (d.success && d.url) {
                    editImages.push(d.url);
                    renderEditForm();
                    safeShowToast('图片已添加');
                  }
                } catch (err) {
                  safeShowToast('图片上传失败: ' + err.message);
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
      } else if (candidates.categories.some(c => c.value === val) || val.includes('/')) {
        const cleanCat = val.replace(/^#+/, '').replace(/\s*\/\s*/g, ' / ');
        if (!editCategories.includes(cleanCat)) {
          editCategories.push(cleanCat);
        }
      } else if (candidates.tags.some(t => t.value === '#' + val)) {
        const cleanTag = '#' + val;
        if (!editTags.includes(cleanTag)) {
          editTags.push(cleanTag);
        }
      } else {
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
        safeShowToast('内容不能为空');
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

      // 1. Update store
      store.patchMemo(optimisticMemo);

      // 2. Replace card element in-place with zero stream jank
      const tempDiv = document.createElement('div');
      tempDiv.innerHTML = renderSingleMemoCardHtml(optimisticMemo);
      const newCardEl = tempDiv.firstElementChild;
      card.replaceWith(newCardEl);
      attachCardListeners(newCardEl, optimisticMemo);
      safeShowToast('✅ 闪念已保存 (本地0ms)');

      // 3. Background server sync (non-blocking)
      try {
        const data = await updateMemo(memo.id, {
          content: newContent,
          category: newCategory,
          tags: editTags,
          images: editImages
        });

        if (data.success && data.memo) {
          store.patchMemo(data.memo);
          const currentCard = document.querySelector(`[data-id="${memo.id}"]`);
          if (currentCard && !currentCard.querySelector('.memo-inline-editor')) {
            tempDiv.innerHTML = renderSingleMemoCardHtml(data.memo);
            const refreshedCard = tempDiv.firstElementChild;
            currentCard.replaceWith(refreshedCard);
            attachCardListeners(refreshedCard, data.memo);
          }
          // Refresh taxonomy and entities asynchronously
          fetchTaxonomy().then(taxData => {
            if (taxData.success) store.setTaxonomy(taxData.taxonomy);
          }).catch(() => {});
          fetchEntities().then(entData => {
            if (entData.success) store.setEntities(entData.entities);
          }).catch(() => {});
        } else {
          safeShowToast('⚠️ 服务器保存警告: ' + (data.error || '未知错误'));
        }
      } catch (err) {
        safeShowToast('⚠️ 后台同步异常: ' + err.message);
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
