/**
 * CodeMirror 6 Live Preview Extension for Pulse Monitor
 * Real WYSIWYG Single-Canvas Markdown Architecture (Obsidian-grade)
 * 
 * Rules:
 * 1. Single unified canvas (Zero mode buttons).
 * 2. When cursor is away from a line: renders full markdown preview (hides syntax markers: #, **, [ ], [text](url), etc.).
 * 3. When cursor enters a line: enters edit mode, revealing raw markdown syntax for direct editing.
 * 4. Interactive widgets: in-place images with lightbox zoom, clickable task checkboxes that toggle state directly in document, horizontal rules, and embedded Todo / Memo cards.
 */
(function() {
  'use strict';

  function initCM6LivePreview() {
    if (!window.CodeMirrorModule) {
      console.error('[CM6 Live Preview] window.CodeMirrorModule not found.');
      return null;
    }

    const {
      EditorView,
      ViewPlugin,
      Decoration,
      WidgetType,
      RangeSetBuilder,
      EditorState,
      StateField,
      keymap,
      placeholder,
      drawSelection,
      dropCursor,
      highlightActiveLine,
      syntaxHighlighting,
      defaultHighlightStyle,
      defaultKeymap,
      history,
      historyKeymap,
      indentWithTab,
      markdown,
      markdownLanguage
    } = window.CodeMirrorModule;

    function escapeHtml(str) {
      if (!str) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    /**
     * Image Widget for Rendered Markdown Images (Yuque-grade Interactive Resizing + Obsidian standard)
     */
    class ImageWidget extends WidgetType {
      constructor(rawAlt, url) {
        super();
        this.rawAlt = rawAlt || '图片';
        this.url = url;

        let cleanAlt = this.rawAlt;
        let width = '';
        if (cleanAlt.includes('|')) {
          const parts = cleanAlt.split('|');
          cleanAlt = parts[0].trim() || '图片';
          const sizePart = parts[1].trim().toLowerCase();
          if (/^\d+(?:px)?$/.test(sizePart)) {
            width = parseInt(sizePart, 10) + 'px';
          } else if (/^\d+%$/.test(sizePart)) {
            width = sizePart;
          } else if (sizePart === 's') {
            width = '240px';
          } else if (sizePart === 'm') {
            width = '460px';
          } else if (sizePart === 'l') {
            width = '100%';
          }
        }
        this.alt = cleanAlt;
        this.width = width;
      }

      eq(other) {
        return other.rawAlt === this.rawAlt && other.url === this.url;
      }

      toDOM(view) {
        const card = document.createElement('div');
        const hasCustomSize = Boolean(this.width);
        card.className = `cm-live-img-card todo-md-img-card ${hasCustomSize ? 'has-custom-size' : 'is-default-small'}`;
        card.setAttribute('data-img-url', this.url);
        card.setAttribute('data-img-alt', this.alt);
        card.setAttribute('data-raw-alt', this.rawAlt);
        card.title = '🖱️ 单击放大查看 (Esc退出) · 光标移入此行可编辑链接';
        if (this.width) {
          card.style.setProperty('width', this.width, 'important');
          if (this.width === '100%') {
            card.style.setProperty('max-width', '100%', 'important');
          }
        }

        // Floating quick-size toolbar (Yuque style)
        const isS = this.width === '240px' || !this.width;
        const isM = this.width === '460px';
        const isL = this.width === '100%';

        const toolbar = document.createElement('div');
        toolbar.className = 'cm-img-resize-toolbar';
        toolbar.innerHTML = `
          <button type="button" class="cm-img-btn ${isS ? 'active' : ''}" data-size="240" title="紧凑小图 (240px) 护眼">S</button>
          <button type="button" class="cm-img-btn ${isM ? 'active' : ''}" data-size="460" title="中等宽度 (460px)">M</button>
          <button type="button" class="cm-img-btn ${isL ? 'active' : ''}" data-size="100%" title="全宽撑满 (100%)">L</button>
          <span class="cm-img-btn-divider"></span>
          <button type="button" class="cm-img-btn cm-img-zoom-btn" title="单击放大查看 (Lightbox)">🔍</button>
        `;

        const wrapper = document.createElement('div');
        wrapper.className = 'todo-md-img-wrapper';

        const img = document.createElement('img');
        img.src = this.url;
        img.alt = this.alt;
        img.className = 'cm-live-img todo-md-img';
        img.loading = 'lazy';
        img.onerror = () => {
          img.classList.add('img-load-failed');
        };

        wrapper.appendChild(img);
        card.appendChild(toolbar);
        card.appendChild(wrapper);

        if (this.alt && this.alt !== '图片' && this.alt !== 'image.png' && !this.alt.includes('正在上传')) {
          const caption = document.createElement('div');
          caption.className = 'todo-md-img-caption';
          caption.textContent = `🖼️ ${this.alt}`;
          card.appendChild(caption);
        } else if (this.alt.includes('正在上传')) {
          const uploading = document.createElement('div');
          uploading.className = 'todo-md-img-caption';
          uploading.style.color = '#f59e0b';
          uploading.textContent = `⏳ ${this.alt}`;
          card.appendChild(uploading);
        }

        // Interactive resize handle at bottom-right (Yuque/Obsidian style)
        const resizeHandle = document.createElement('div');
        resizeHandle.className = 'cm-img-resize-handle';
        resizeHandle.title = '拖拽调整图片宽度 · 双击重置为小图';
        resizeHandle.innerHTML = '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M14 10l-4 4h3a1 1 0 0 0 1-1v-3zm0-5L9 14h2.5L14 11.5V5zm0-4.5L4.5 15H7L14 8V.5z"/></svg>';
        card.appendChild(resizeHandle);

        // Resize tooltip indicator
        const sizeTooltip = document.createElement('div');
        sizeTooltip.className = 'cm-img-size-tooltip';
        card.appendChild(sizeTooltip);

        // Helper to update document markdown
        const updateDocSize = (sizeStr) => {
          if (!view) return;
          try {
            const pos = view.posAtDOM(card);
            const line = view.state.doc.lineAt(pos);
            const lineText = line.text;
            const imgRegex = /!\[([^\]]*)\]\(([^)]+)\)/g;
            let m;
            while ((m = imgRegex.exec(lineText)) !== null) {
              if (m[2].trim() === this.url.trim()) {
                const matchFrom = line.from + m.index;
                const matchTo = matchFrom + m[0].length;
                let newTag;
                if (!sizeStr || sizeStr === 'default') {
                  newTag = `![${this.alt}](${this.url})`;
                } else {
                  newTag = `![${this.alt}|${sizeStr}](${this.url})`;
                }
                if (m[0] !== newTag) {
                  view.dispatch({
                    changes: { from: matchFrom, to: matchTo, insert: newTag }
                  });
                }
                break;
              }
            }
          } catch (err) {
            console.error('[CM6 ImageWidget] Failed to update doc image size:', err);
          }
        };

        // Toolbar button clicks
        toolbar.addEventListener('click', (e) => {
          e.stopPropagation();
          const target = e.target.closest('button');
          if (!target) return;
          if (target.classList.contains('cm-img-zoom-btn')) {
            if (window.showImageLightbox || window.PulseUtils?.showImageLightbox) {
              (window.showImageLightbox || window.PulseUtils.showImageLightbox)(this.url);
            }
            return;
          }
          const size = target.getAttribute('data-size');
          if (size) {
            updateDocSize(size);
          }
        });

        // Click image -> zoom Lightbox
        img.addEventListener('click', (e) => {
          e.stopPropagation();
          e.preventDefault();
          if (window.showImageLightbox || window.PulseUtils?.showImageLightbox) {
            (window.showImageLightbox || window.PulseUtils.showImageLightbox)(this.url);
          }
        });

        // Toggle active toolbar on card click
        card.addEventListener('click', (e) => {
          if (e.target.closest('.cm-img-resize-toolbar') || e.target.closest('.cm-img-resize-handle')) return;
          card.classList.toggle('is-active');
        });

        const onDocClick = (e) => {
          if (!card.contains(e.target)) {
            card.classList.remove('is-active');
          }
        };
        card._onDocClick = onDocClick;
        document.addEventListener('click', onDocClick);

        // Drag handle events
        let startX = 0;
        let startWidth = 0;
        let isDragging = false;

        const onMouseMove = (e) => {
          if (!isDragging) return;
          e.preventDefault();
          const deltaX = e.clientX - startX;
          const containerWidth = view.dom?.clientWidth || 800;
          const maxAllowedWidth = Math.max(160, containerWidth - 48);
          const rawWidth = startWidth + deltaX;
          const clampedWidth = Math.min(Math.max(140, rawWidth), maxAllowedWidth);
          card.style.setProperty('width', clampedWidth + 'px', 'important');
          card.style.setProperty('max-width', '100%', 'important');
          sizeTooltip.textContent = `${Math.round(clampedWidth)}px`;
          sizeTooltip.classList.add('visible');
        };

        const onMouseUp = (e) => {
          if (!isDragging) return;
          isDragging = false;
          card.classList.remove('is-resizing');
          sizeTooltip.classList.remove('visible');
          document.removeEventListener('mousemove', onMouseMove);
          document.removeEventListener('mouseup', onMouseUp);

          const finalWidth = Math.round(card.getBoundingClientRect().width);
          updateDocSize(String(finalWidth));
        };

        resizeHandle.addEventListener('mousedown', (e) => {
          e.stopPropagation();
          e.preventDefault();
          isDragging = true;
          startX = e.clientX;
          startWidth = card.getBoundingClientRect().width;
          card.classList.add('is-resizing');
          document.addEventListener('mousemove', onMouseMove);
          document.addEventListener('mouseup', onMouseUp);
        });

        // Double-click handle to reset to default
        resizeHandle.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          e.preventDefault();
          updateDocSize('default');
        });

        return card;
      }

      destroy(dom) {
        if (dom && dom._onDocClick) {
          document.removeEventListener('click', dom._onDocClick);
          dom._onDocClick = null;
        }
      }

      ignoreEvent(event) {
        return event.type === 'click' || event.type === 'mousedown' || event.type === 'mouseup' || event.type === 'dblclick';
      }
    }

    /**
     * Interactive Task Checkbox Widget (Obsidian-grade)
     * Renders a real checkbox in place of `- [ ] ` or `- [x] `
     * Clicking it updates the document directly!
     */
    class TaskCheckboxWidget extends WidgetType {
      constructor(checked, pos) {
        super();
        this.checked = checked;
        this.pos = pos; // Document index of '[' in '[ ]' or '[x]'
      }

      eq(other) {
        return this.checked === other.checked && this.pos === other.pos;
      }

      toDOM(view) {
        const wrap = document.createElement('span');
        wrap.className = 'cm-task-checkbox-wrap';

        const input = document.createElement('input');
        input.type = 'checkbox';
        input.className = 'cm-task-checkbox';
        input.checked = this.checked;
        input.title = this.checked ? '点击标记为未完成' : '点击标记为已完成';

        input.addEventListener('click', (e) => {
          e.stopPropagation();
        });

        input.addEventListener('change', (e) => {
          e.stopPropagation();
          const nextMark = input.checked ? 'x' : ' ';
          if (view && typeof this.pos === 'number') {
            const docStr = view.state.doc.toString();
            const targetSlice = docStr.slice(this.pos, this.pos + 3);
            if (targetSlice === '[ ]' || targetSlice === '[x]' || targetSlice === '[X]') {
              view.dispatch({
                changes: { from: this.pos + 1, to: this.pos + 2, insert: nextMark }
              });
            }
          }
        });

        wrap.appendChild(input);
        return wrap;
      }

      ignoreEvent(event) {
        return event.type === 'click' || event.type === 'change';
      }
    }

    /**
     * Horizontal Rule Widget (---)
     */
    class HrWidget extends WidgetType {
      toDOM() {
        const div = document.createElement('div');
        div.className = 'cm-live-hr';
        div.innerHTML = '<hr class="cm-hr">';
        return div;
      }
    }

    /**
     * Todo Widget for Embedded Todo Cards (:::todo ... :::)
     */
    class TodoWidget extends WidgetType {
      constructor(data) {
        super();
        this.data = data;
      }

      eq(other) {
        return this.data.id === other.data.id &&
               this.data.status === other.data.status &&
               this.data.title === other.data.title &&
               this.data.priority === other.data.priority;
      }

      toDOM(view) {
        const isDone = this.data.status === 'done';
        const domainLabel = this.data.domain === 'life' ? '🌿 生活' : '💼 工作';
        const priority = this.data.priority || 'p1';

        const card = document.createElement('div');
        card.className = `blueprint-embed-card embed-todo-card ${isDone ? 'done' : ''}`;
        card.setAttribute('data-id', this.data.id || '');
        card.title = '🖱️ 点击复选框直接闭环 · 光标移入此块可编辑源码';

        card.innerHTML = `
          <div class="embed-card-header">
            <div class="embed-card-badge-row">
              <span class="embed-card-type-tag">🎯 战略待办</span>
              <span class="tray-priority-badge tray-priority-${escapeHtml(priority)}">${escapeHtml(priority.toUpperCase())}</span>
              <span class="tray-domain-badge">${escapeHtml(domainLabel)}</span>
              ${this.data.category ? `<span class="tray-category-tag">[${escapeHtml(this.data.category)}]</span>` : ''}
            </div>
            <div style="display: flex; align-items: center; gap: 6px;">
              <span class="embed-card-status-badge ${isDone ? 'status-done' : 'status-pending'}">${isDone ? '✓ 已闭环' : '⚡ 推进中'}</span>
              ${this.data.id ? `<button type="button" class="embed-card-jump-btn" data-todo-id="${escapeHtml(this.data.id)}" title="在行动待办大厅中打开">查看原项 ↗</button>` : ''}
            </div>
          </div>
          <div class="embed-card-body">
            <input type="checkbox" class="embed-todo-checkbox" ${isDone ? 'checked' : ''} data-id="${escapeHtml(this.data.id || '')}" title="点击切换待办状态 (与全局数据实时同步)">
            <span class="embed-todo-title ${isDone ? 'title-done' : ''}">${escapeHtml(this.data.title || '待办事项')}</span>
          </div>
        `;

        const jumpBtn = card.querySelector('.embed-card-jump-btn');
        jumpBtn?.addEventListener('click', (e) => {
          e.stopPropagation();
          if (window.focusTodoInHub) {
            window.focusTodoInHub(this.data.id);
          }
        });

        const checkbox = card.querySelector('.embed-todo-checkbox');
        checkbox?.addEventListener('change', async (e) => {
          e.stopPropagation();
          const nextStatus = checkbox.checked ? 'done' : 'todo';
          if (this.data.id) {
            try {
              await fetch(`/api/todos/${encodeURIComponent(this.data.id)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: nextStatus })
              });
              if (window.TodosHub?.refresh) window.TodosHub.refresh();
              if (window.DirectionsHub?.refresh) window.DirectionsHub.refresh();
            } catch (err) {
              console.error('[TodoWidget] Toggle status failed:', err);
            }
          }
        });

        return card;
      }

      ignoreEvent(event) {
        return event.type === 'click' || event.type === 'change';
      }
    }

    /**
     * Memo Widget for Embedded Memo Cards (:::memo ... :::)
     */
    class MemoWidget extends WidgetType {
      constructor(data) {
        super();
        this.data = data;
      }

      eq(other) {
        return this.data.id === other.data.id &&
               this.data.content === other.data.content &&
               this.data.category === other.data.category;
      }

      toDOM(view) {
        const card = document.createElement('div');
        card.className = 'blueprint-embed-card embed-memo-card';
        card.setAttribute('data-id', this.data.id || '');
        card.title = '🖱️ 点击跳转闪念大厅 · 光标移入此块可编辑源码';

        card.innerHTML = `
          <div class="embed-card-header">
            <div class="embed-card-badge-row">
              <span class="embed-card-type-tag memo-tag">💡 关联微记</span>
              <span class="tray-memo-category">${escapeHtml(this.data.category || '微记')}</span>
              ${this.data.time ? `<span class="tray-memo-time">${escapeHtml(this.data.time)}</span>` : ''}
            </div>
            ${this.data.id ? `<button type="button" class="embed-card-jump-btn" data-memo-id="${escapeHtml(this.data.id)}" title="在闪念大厅中聚焦查看">查看原篇 ↗</button>` : ''}
          </div>
          <div class="embed-card-body embed-memo-body">
            <div class="embed-memo-text">${escapeHtml(this.data.content || '').replace(/\n/g, '<br>')}</div>
          </div>
        `;

        const jumpBtn = card.querySelector('.embed-card-jump-btn');
        jumpBtn?.addEventListener('click', (e) => {
          e.stopPropagation();
          if (window.focusMemoInHall) {
            window.focusMemoInHall(this.data.id);
          }
        });

        return card;
      }

      ignoreEvent(event) {
        return event.type === 'click';
      }
    }

    const calloutIconMap = {
      NOTE: '📝',
      INFO: 'ℹ️',
      TIP: '💡',
      IMPORTANT: '🔥',
      WARNING: '⚠️',
      CAUTION: '🚨',
      TODO: '🎯',
      SUCCESS: '✅',
      BUG: '🐛',
      DETAILS: '📦',
      SUMMARY: '📋'
    };

    /**
     * Table Widget for Rendered Markdown Tables (Obsidian-grade Live Table)
     */
    class TableWidget extends WidgetType {
      constructor(rawTableText) {
        super();
        this.rawTableText = rawTableText;
      }

      eq(other) {
        return other.rawTableText === this.rawTableText;
      }

      toDOM(view) {
        const wrap = document.createElement('div');
        wrap.className = 'cm-live-table-widget memo-table-wrapper';
        if (window.PulseUtils && typeof window.PulseUtils.renderMarkdown === 'function') {
          wrap.innerHTML = window.PulseUtils.renderMarkdown(this.rawTableText);
        } else {
          wrap.textContent = this.rawTableText;
        }
        wrap.title = '🖱️ 点击表格任意区域即可就地编辑 Markdown 源码';
        wrap.addEventListener('click', () => {
          if (view && typeof view.focus === 'function') {
            view.focus();
          }
        });
        return wrap;
      }

      ignoreEvent(event) {
        return false;
      }
    }

    /**
     * Callout Header Widget for Rendered Markdown Callouts (> [!TYPE] Title)
     */
    class CalloutHeaderWidget extends WidgetType {
      constructor(type, title, icon) {
        super();
        this.type = (type || 'NOTE').toUpperCase();
        this.title = title || this.type;
        this.icon = icon || '📌';
      }

      eq(other) {
        return other.type === this.type && other.title === this.title && other.icon === this.icon;
      }

      toDOM(view) {
        const wrap = document.createElement('div');
        wrap.className = 'cm-callout-header';
        wrap.innerHTML = `<span class="callout-icon">${this.icon}</span> <strong class="callout-title">${escapeHtml(this.title)}</strong>`;
        wrap.title = '🖱️ 光标移入此行可编辑告警类型与标题';
        wrap.addEventListener('click', () => {
          if (view && typeof view.focus === 'function') {
            view.focus();
          }
        });
        return wrap;
      }

      ignoreEvent(event) {
        return false;
      }
    }

    /**
     * Build live preview decorations across the entire document
     * Implements Obsidian-grade Live Preview:
     * - Lines NOT containing the cursor are fully rendered (syntax hidden, rich widgets displayed).
     * - Line containing the cursor enters EDIT MODE, revealing raw markdown syntax.
     */
    function buildLiveDecorations(state) {
      const builder = new RangeSetBuilder();
      const doc = state.doc;
      const selection = state.selection.main;
      const cursorLineFrom = doc.lineAt(selection.from).number;
      const cursorLineTo = doc.lineAt(selection.to).number;

      let activeCallout = null;
      let pos = 0;
      while (pos < doc.length) {
        const line = doc.lineAt(pos);
        const lineNum = line.number;
        const lineText = line.text;

        // 1. Embedded Todo Block: :::todo ... :::
        if (lineText.trim().startsWith(':::todo')) {
          let endLine = line;
          let scanPos = line.to + 1;
          while (scanPos <= doc.length) {
            const nextLine = doc.lineAt(scanPos);
            if (nextLine.text.trim().startsWith(':::')) {
              endLine = nextLine;
              break;
            }
            if (scanPos === doc.length) break;
            scanPos = Math.min(doc.length, nextLine.to + 1);
          }
          const isCursorInside = (selection.from <= endLine.to && selection.to >= line.from);
          if (!isCursorInside) {
            const header = lineText.trim();
            const id = (header.match(/id="([^"]+)"/) || [])[1] || '';
            const title = (header.match(/title="([^"]+)"/) || [])[1] || '待办事项';
            const priority = (header.match(/priority="([^"]+)"/) || [])[1] || 'p1';
            const domain = (header.match(/domain="([^"]+)"/) || [])[1] || 'work';
            const status = (header.match(/status="([^"]+)"/) || [])[1] || 'todo';
            const category = (header.match(/category="([^"]+)"/) || [])[1] || '';
            builder.add(line.from, endLine.to, Decoration.replace({
              widget: new TodoWidget({ id, title, priority, domain, status, category })
            }));
          }
          pos = endLine.to + 1;
          continue;
        }

        // 2. Embedded Memo Block: :::memo ... :::
        if (lineText.trim().startsWith(':::memo')) {
          let endLine = line;
          let scanPos = line.to + 1;
          const memoContent = [];
          while (scanPos <= doc.length) {
            const nextLine = doc.lineAt(scanPos);
            if (nextLine.text.trim().startsWith(':::')) {
              endLine = nextLine;
              break;
            }
            memoContent.push(nextLine.text);
            if (scanPos === doc.length) break;
            scanPos = Math.min(doc.length, nextLine.to + 1);
          }
          const isCursorInside = (selection.from <= endLine.to && selection.to >= line.from);
          if (!isCursorInside) {
            const header = lineText.trim();
            const id = (header.match(/id="([^"]+)"/) || [])[1] || '';
            const category = (header.match(/category="([^"]+)"/) || [])[1] || '微记';
            const time = (header.match(/time="([^"]+)"/) || [])[1] || '';
            builder.add(line.from, endLine.to, Decoration.replace({
              widget: new MemoWidget({ id, category, time, content: memoContent.join('\n') })
            }));
          }
          pos = endLine.to + 1;
          continue;
        }

        const isCursorOnLine = (lineNum >= cursorLineFrom && lineNum <= cursorLineTo);

        // 2.5 Markdown Table Block (| header | header |)
        const trimmed = lineText.trim();
        if (trimmed.startsWith('|') && trimmed.includes('|')) {
          let isTable = false;
          let endLine = line;
          let scanPos = line.to + 1;
          const tableLines = [lineText];

          if (scanPos <= doc.length) {
            const nextLine = doc.lineAt(scanPos);
            const nextTrimmed = nextLine.text.trim();
            // Delimiter row: e.g. | :--- | :--- | or | --- | --- |
            if (nextTrimmed.startsWith('|') && /^\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/.test(nextTrimmed)) {
              isTable = true;
              tableLines.push(nextLine.text);
              endLine = nextLine;
              scanPos = nextLine.to + 1;

              while (scanPos <= doc.length) {
                const rowLine = doc.lineAt(scanPos);
                const rowTrimmed = rowLine.text.trim();
                if (rowTrimmed.startsWith('|') && rowTrimmed.includes('|')) {
                  tableLines.push(rowLine.text);
                  endLine = rowLine;
                  if (scanPos === doc.length) break;
                  scanPos = rowLine.to + 1;
                } else {
                  break;
                }
              }
            }
          }

          if (isTable) {
            const isCursorInside = (selection.from <= endLine.to && selection.to >= line.from);
            if (!isCursorInside) {
              builder.add(line.from, endLine.to, Decoration.replace({
                widget: new TableWidget(tableLines.join('\n'))
              }));
              pos = endLine.to + 1;
              continue;
            }
          }

          // If cursor is inside table, style every table row with monospace
          builder.add(line.from, line.from, Decoration.line({
            class: 'cm-table-row'
          }));
        }

        // 3. Horizontal Rule: --- or *** or ___
        if (/^(?:---|\*\*\*|___)\s*$/.test(lineText)) {
          if (!isCursorOnLine) {
            builder.add(line.from, line.to, Decoration.replace({
              widget: new HrWidget()
            }));
          }
          pos = line.to + 1;
          continue;
        }

        // 4. Heading decorations (#, ##, ###, etc.)
        const hMatch = lineText.match(/^(#{1,6})\s+(.*)$/);
        if (hMatch) {
          const level = hMatch[1].length;
          builder.add(line.from, line.from, Decoration.line({
            class: `cm-heading cm-heading-${level}`
          }));

          // When cursor is NOT on heading line, hide '# ' prefix!
          const prefixLen = hMatch[1].length + 1;
          if (!isCursorOnLine && prefixLen > 0) {
            builder.add(line.from, line.from + prefixLen, Decoration.replace({}));
          }
        }

        // 5. Blockquote (> quote) & Callout Alert Blocks (> [!IMPORTANT])
        const bMatch = lineText.match(/^>\s?(.*)$/);
        if (bMatch) {
          // Check if it's a legacy memo quote: > 💡 **关联闪念 [分类]**: ...
          if (lineText.includes('💡') && (lineText.includes('关联闪念') || lineText.includes('闪念卡片') || lineText.includes('[!memo]'))) {
            if (!isCursorOnLine) {
              const catMatch = lineText.match(/\[([^\]]+)\]/);
              const category = catMatch ? catMatch[1] : '微记';
              let content = lineText
                .replace(/^>\s*/, '')
                .replace(/💡/g, '')
                .replace(/\*\*关联闪念[^*]*\*\*:?/g, '')
                .replace(/\*\*闪念卡片[^*]*\*\*:?/g, '')
                .replace(/\[!memo\]/g, '')
                .replace(/\[[^\]]+\]:?/g, '')
                .trim();
              builder.add(line.from, line.to, Decoration.replace({
                widget: new MemoWidget({ id: '', category, time: '关联微记', content })
              }));
              pos = line.to + 1;
              continue;
            }
          }

          const calloutMatch = bMatch[1].match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|INFO|TODO|SUCCESS|BUG|DETAILS|SUMMARY)\](?:[-+]?)\s*(.*)$/i);
          if (calloutMatch) {
            const cType = calloutMatch[1].toUpperCase();
            const cTitle = calloutMatch[2].trim() || (cType === 'IMPORTANT' ? '重要提示 (IMPORTANT)' : (cType === 'TIP' ? '提示 (TIP)' : (cType === 'WARNING' ? '警告 (WARNING)' : (cType === 'CAUTION' ? '注意 (CAUTION)' : cType))));
            const cIcon = calloutIconMap[cType] || '📌';
            activeCallout = { type: cType, title: cTitle, icon: cIcon };

            builder.add(line.from, line.from, Decoration.line({
              class: `cm-blockquote memo-blockquote memo-callout callout-${cType.toLowerCase()}`
            }));

            if (!isCursorOnLine) {
              builder.add(line.from, line.to, Decoration.replace({
                widget: new CalloutHeaderWidget(cType, cTitle, cIcon)
              }));
              pos = line.to + 1;
              continue;
            }
          } else if (activeCallout) {
            builder.add(line.from, line.from, Decoration.line({
              class: `cm-blockquote memo-blockquote memo-callout callout-${activeCallout.type.toLowerCase()}`
            }));
            if (!isCursorOnLine) {
              const quotePrefixLen = lineText.startsWith('> ') ? 2 : 1;
              builder.add(line.from, line.from + quotePrefixLen, Decoration.replace({}));
            }
          } else {
            // Check if line inside quote contains a heading (e.g. > ### Title)
            const innerHeadingMatch = bMatch[1].match(/^\s*(#{1,6})\s+(.*)$/);
            if (innerHeadingMatch) {
              const hLevel = innerHeadingMatch[1].length;
              builder.add(line.from, line.from, Decoration.line({
                class: `cm-blockquote cm-heading cm-heading-${hLevel}`
              }));
              if (!isCursorOnLine) {
                const fullPrefixMatch = lineText.match(/^>\s*#{1,6}\s+/);
                const fullPrefixLen = fullPrefixMatch ? fullPrefixMatch[0].length : ((lineText.startsWith('> ') ? 2 : 1) + innerHeadingMatch[1].length + 1);
                builder.add(line.from, line.from + fullPrefixLen, Decoration.replace({}));
              }
            } else {
              builder.add(line.from, line.from, Decoration.line({
                class: 'cm-blockquote'
              }));
              if (!isCursorOnLine) {
                const quoteMatch = lineText.match(/^>\s?/);
                const quotePrefixLen = quoteMatch ? quoteMatch[0].length : 1;
                builder.add(line.from, line.from + quotePrefixLen, Decoration.replace({}));
              }
            }
          }
        } else {
          activeCallout = null;
        }

        // IF CURSOR IS ON THIS LINE: EDIT MODE!
        // Keep raw markdown syntax visible so user can freely edit!
        if (isCursorOnLine) {
          pos = line.to + 1;
          continue;
        }

        // PREVIEW MODE: Parse inline tokens & task checkboxes
        const tokens = [];
        const lineFrom = line.from;

        // 6. Task Checkbox: ^(\s*[-*]\s+)\[([ xX])\]\s*
        const taskMatch = lineText.match(/^(\s*[-*]\s+)\[([ xX])\]\s*/);
        if (taskMatch) {
          const checked = taskMatch[2].toLowerCase() === 'x';
          const markStart = lineFrom + taskMatch[1].length;
          const markEnd = lineFrom + taskMatch[0].length;
          tokens.push({
            type: 'task',
            from: markStart,
            to: markEnd,
            checked,
            checkboxPos: markStart + 1
          });
          if (checked && markEnd < line.to) {
            tokens.push({
              type: 'task-done',
              from: markEnd,
              to: line.to
            });
          }
        }

        // 7. Images: ![alt](url)
        const imgRegex = /!\[([^\]]*)\]\(([^)]+)\)/g;
        let m;
        while ((m = imgRegex.exec(lineText)) !== null) {
          tokens.push({
            type: 'image',
            from: lineFrom + m.index,
            to: lineFrom + m.index + m[0].length,
            alt: m[1],
            url: m[2]
          });
        }

        // 8. Links: [text](url) - ignore if preceded by !
        const linkRegex = /(?<!\!)\[([^\]]+)\]\(([^)]+)\)/g;
        while ((m = linkRegex.exec(lineText)) !== null) {
          const matchFrom = lineFrom + m.index;
          tokens.push({
            type: 'link',
            from: matchFrom,
            to: matchFrom + m[0].length,
            text: m[1],
            url: m[2],
            bracketFrom: matchFrom,
            bracketTo: matchFrom + 1,
            textFrom: matchFrom + 1,
            textTo: matchFrom + 1 + m[1].length,
            urlFrom: matchFrom + 1 + m[1].length,
            urlTo: matchFrom + m[0].length
          });
        }

        // 8.5 Bare URLs / Autolinks: https://... or http://...
        const bareUrlRegex = /https?:\/\/[^\s<)"']+/g;
        while ((m = bareUrlRegex.exec(lineText)) !== null) {
          const matchFrom = lineFrom + m.index;
          const rawUrl = m[0];
          const punctMatch = rawUrl.match(/[.,;!?，。！？\)\>\]]+$/);
          const trailingLen = punctMatch ? punctMatch[0].length : 0;
          const cleanUrl = rawUrl.slice(0, rawUrl.length - trailingLen);
          const matchTo = matchFrom + cleanUrl.length;

          // Ignore if overlaps with existing image or markdown link token
          const overlaps = tokens.some(t => (matchFrom < t.to && matchTo > t.from));
          if (!overlaps && cleanUrl.length > 0) {
            tokens.push({
              type: 'bare-url',
              from: matchFrom,
              to: matchTo,
              url: cleanUrl
            });
          }
        }

        // 9. Inline Code: `code`
        const codeRegex = /`([^`\n]+)`/g;
        while ((m = codeRegex.exec(lineText)) !== null) {
          const matchFrom = lineFrom + m.index;
          tokens.push({
            type: 'code',
            from: matchFrom,
            to: matchFrom + m[0].length,
            startMark: { from: matchFrom, to: matchFrom + 1 },
            textRange: { from: matchFrom + 1, to: matchFrom + m[0].length - 1 },
            endMark: { from: matchFrom + m[0].length - 1, to: matchFrom + m[0].length }
          });
        }

        // 10. Strikethrough: ~~del~~
        const strikeRegex = /~~([^~\n]+)~~/g;
        while ((m = strikeRegex.exec(lineText)) !== null) {
          const matchFrom = lineFrom + m.index;
          tokens.push({
            type: 'strike',
            from: matchFrom,
            to: matchFrom + m[0].length,
            startMark: { from: matchFrom, to: matchFrom + 2 },
            textRange: { from: matchFrom + 2, to: matchFrom + m[0].length - 2 },
            endMark: { from: matchFrom + m[0].length - 2, to: matchFrom + m[0].length }
          });
        }

        // 11. Bold: **bold** or __bold__
        const boldRegex = /(?:\*\*([^*\n]+)\*\*|__([^_\n]+)__)/g;
        while ((m = boldRegex.exec(lineText)) !== null) {
          const matchFrom = lineFrom + m.index;
          tokens.push({
            type: 'bold',
            from: matchFrom,
            to: matchFrom + m[0].length,
            startMark: { from: matchFrom, to: matchFrom + 2 },
            textRange: { from: matchFrom + 2, to: matchFrom + m[0].length - 2 },
            endMark: { from: matchFrom + m[0].length - 2, to: matchFrom + m[0].length }
          });
        }

        // 12. Italic: *italic* or _italic_
        const italicRegex = /(?:(?<!\*)\*([^*\n]+)\*(?!\*)|(?<!_)_([^_\n]+)_(?!_))/g;
        while ((m = italicRegex.exec(lineText)) !== null) {
          const matchFrom = lineFrom + m.index;
          tokens.push({
            type: 'italic',
            from: matchFrom,
            to: matchFrom + m[0].length,
            startMark: { from: matchFrom, to: matchFrom + 1 },
            textRange: { from: matchFrom + 1, to: matchFrom + m[0].length - 1 },
            endMark: { from: matchFrom + m[0].length - 1, to: matchFrom + m[0].length }
          });
        }

        // Calculate line start boundary (after heading/quote prefix if present)
        const headingPrefixEnd = hMatch ? (lineFrom + hMatch[1].length + 1) : 0;
        let quotePrefixLen = 0;
        if (bMatch) {
          const fullPrefixMatch = lineText.match(/^>\s*#{1,6}\s+/);
          if (fullPrefixMatch) {
            quotePrefixLen = fullPrefixMatch[0].length;
          } else {
            const qm = lineText.match(/^>\s?/);
            quotePrefixLen = qm ? qm[0].length : 1;
          }
        }
        const quotePrefixEnd = bMatch ? (lineFrom + quotePrefixLen) : 0;
        const reservedEnd = Math.max(headingPrefixEnd, quotePrefixEnd);

        // Sort non-overlapping tokens by start index
        tokens.sort((a, b) => a.from - b.from);
        let lastTo = reservedEnd;

        for (const t of tokens) {
          if (t.from < lastTo) continue; // Skip overlapping tokens
          lastTo = t.to;

          if (t.type === 'task') {
            builder.add(t.from, t.to, Decoration.replace({
              widget: new TaskCheckboxWidget(t.checked, t.checkboxPos)
            }));
          } else if (t.type === 'task-done') {
            builder.add(t.from, t.to, Decoration.mark({ class: 'cm-task-done' }));
          } else if (t.type === 'image') {
            builder.add(t.from, t.to, Decoration.replace({
              widget: new ImageWidget(t.alt, t.url)
            }));
          } else if (t.type === 'link') {
            builder.add(t.bracketFrom, t.bracketTo, Decoration.replace({}));
            builder.add(t.textFrom, t.textTo, Decoration.mark({
              class: 'cm-link-text',
              attributes: { 'data-url': t.url, title: `Ctrl+单击打开网页: ${t.url}` }
            }));
            builder.add(t.urlFrom, t.urlTo, Decoration.replace({}));
          } else if (t.type === 'bare-url') {
            builder.add(t.from, t.to, Decoration.mark({
              class: 'cm-link-text cm-bare-url',
              attributes: { 'data-url': t.url, title: `Ctrl+单击打开网页: ${t.url}` }
            }));
          } else if (t.type === 'code') {
            builder.add(t.startMark.from, t.startMark.to, Decoration.replace({}));
            builder.add(t.textRange.from, t.textRange.to, Decoration.mark({ class: 'cm-inline-code' }));
            builder.add(t.endMark.from, t.endMark.to, Decoration.replace({}));
          } else if (t.type === 'strike') {
            builder.add(t.startMark.from, t.startMark.to, Decoration.replace({}));
            builder.add(t.textRange.from, t.textRange.to, Decoration.mark({ class: 'cm-strikethrough' }));
            builder.add(t.endMark.from, t.endMark.to, Decoration.replace({}));
          } else if (t.type === 'bold') {
            builder.add(t.startMark.from, t.startMark.to, Decoration.replace({}));
            builder.add(t.textRange.from, t.textRange.to, Decoration.mark({ class: 'cm-bold' }));
            builder.add(t.endMark.from, t.endMark.to, Decoration.replace({}));
          } else if (t.type === 'italic') {
            builder.add(t.startMark.from, t.startMark.to, Decoration.replace({}));
            builder.add(t.textRange.from, t.textRange.to, Decoration.mark({ class: 'cm-italic' }));
            builder.add(t.endMark.from, t.endMark.to, Decoration.replace({}));
          }
        }

        pos = line.to + 1;
      }

      return builder.finish();
    }

    /**
     * Live Preview StateField: Real WYSIWYG Single-Canvas Markdown Architecture (Obsidian-grade)
     */
    const livePreviewPlugin = StateField.define({
      create(state) {
        return buildLiveDecorations(state);
      },
      update(decorations, tr) {
        if (tr.docChanged || tr.selection) {
          return buildLiveDecorations(tr.state);
        }
        return decorations.map(tr.changes);
      },
      provide: f => EditorView.decorations.from(f)
    });

    /**
     * Custom Dark Theme matching Pulse Monitor & Obsidian
     */
    const pulseDarkTheme = EditorView.theme({
      '&': {
        color: '#cbd5e1',
        backgroundColor: 'transparent',
        height: '100%',
        fontFamily: 'var(--font-mono, "Fira Code", monospace)',
        fontSize: '0.94rem',
        lineHeight: '1.75'
      },
      '.cm-content': {
        caretColor: '#bd93f9',
        padding: '24px 28px',
        maxWidth: '100%'
      },
      '&.cm-focused .cm-cursor': {
        borderLeftColor: '#bd93f9',
        borderLeftWidth: '2px'
      },
      '&.cm-focused .cm-selectionBackground, ::selection': {
        backgroundColor: 'rgba(189, 147, 249, 0.28) !important'
      },
      '.cm-line': {
        padding: '3px 0'
      },
      '.cm-activeLine': {
        backgroundColor: 'rgba(255, 255, 255, 0.02)'
      },
      // Headings (Strictly padding, ZERO margin to protect posAtCoords line mapping)
      '.cm-heading': {
        fontWeight: '700',
        paddingTop: '12px',
        paddingBottom: '4px',
        margin: '0',
        lineHeight: '1.4'
      },
      '.cm-heading-1': {
        fontSize: '1.5rem',
        color: '#8be9fd',
        borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
        paddingBottom: '6px'
      },
      '.cm-heading-2': {
        fontSize: '1.3rem',
        color: '#50fa7b',
        borderBottom: '1px solid rgba(255, 255, 255, 0.05)',
        paddingBottom: '4px'
      },
      '.cm-heading-3': {
        fontSize: '1.15rem',
        color: '#ffb86c'
      },
      '.cm-heading-4': {
        fontSize: '1.05rem',
        color: '#ff79c6'
      },
      '.cm-heading-5': {
        fontSize: '0.98rem',
        color: '#bd93f9'
      },
      '.cm-heading-6': {
        fontSize: '0.92rem',
        color: '#f1fa8c'
      },
      // Blockquote (Strictly padding, ZERO margin to protect posAtCoords line mapping)
      '.cm-blockquote': {
        borderLeft: '3px solid #bd93f9 !important',
        background: 'rgba(189, 147, 249, 0.08)',
        paddingLeft: '14px !important',
        paddingTop: '4px !important',
        paddingBottom: '4px !important',
        margin: '0 !important',
        color: '#94a3b8 !important',
        fontStyle: 'normal'
      },
      // GFM Alert Callouts
      '.cm-blockquote.callout-important': {
        borderLeft: '3px solid #f87171 !important',
        background: 'rgba(239, 68, 68, 0.08) !important',
        color: '#fca5a5 !important'
      },
      '.cm-blockquote.callout-warning': {
        borderLeft: '3px solid #fbbf24 !important',
        background: 'rgba(245, 158, 11, 0.08) !important',
        color: '#fde68a !important'
      },
      '.cm-blockquote.callout-tip': {
        borderLeft: '3px solid #34d399 !important',
        background: 'rgba(16, 185, 129, 0.08) !important',
        color: '#a7f3d0 !important'
      },
      '.cm-blockquote.callout-note, .cm-blockquote.callout-info': {
        borderLeft: '3px solid #60a5fa !important',
        background: 'rgba(59, 130, 246, 0.08) !important',
        color: '#bfdbfe !important'
      },
      '.cm-blockquote.callout-caution': {
        borderLeft: '3px solid #f43f5e !important',
        background: 'rgba(244, 63, 94, 0.08) !important',
        color: '#fda4af !important'
      },
      '.cm-callout-header': {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        fontWeight: '700',
        fontSize: '0.85rem',
        letterSpacing: '0.02em',
        userSelect: 'none',
        padding: '2px 0'
      },
      '.cm-callout-header .callout-icon': {
        fontSize: '1rem',
        lineHeight: '1'
      },
      '.cm-callout-header .callout-title': {
        fontWeight: '700',
        letterSpacing: '0.03em'
      },
      '.callout-important .callout-title': { color: '#f87171 !important' },
      '.callout-warning .callout-title': { color: '#fbbf24 !important' },
      '.callout-tip .callout-title': { color: '#34d399 !important' },
      '.callout-note .callout-title, .callout-info .callout-title': { color: '#60a5fa !important' },
      '.callout-caution .callout-title': { color: '#f43f5e !important' },
      // Markdown Live Table Widget (Obsidian-grade)
      '.cm-live-table-widget': {
        margin: '12px 0 !important',
        cursor: 'pointer',
        display: 'block',
        userSelect: 'text'
      },
      '.cm-live-table-widget .memo-table-wrap': {
        margin: '0 !important',
        background: 'rgba(15, 23, 42, 0.65)',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        borderRadius: '8px',
        boxShadow: '0 4px 16px rgba(0, 0, 0, 0.25)',
        transition: 'border-color 0.2s ease, box-shadow 0.2s ease'
      },
      '.cm-live-table-widget:hover .memo-table-wrap': {
        borderColor: 'rgba(189, 147, 249, 0.35)',
        boxShadow: '0 6px 20px rgba(0, 0, 0, 0.35)'
      },
      '.cm-table-row, .home-cm6-container .cm-line.cm-table-row': {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace !important',
        fontSize: '0.88rem !important',
        lineHeight: '1.6 !important',
        whiteSpace: 'pre !important',
        wordBreak: 'normal !important',
        overflowWrap: 'normal !important',
        color: '#cbd5e1'
      },
      // Suppress accidental bracket underlines from Lezer Markdown highlight
      '.cm-content a:not(.cm-link-text), .cm-content span:not(.cm-link-text):not(.cm-task-done):not(.cm-strikethrough)': {
        textDecoration: 'none'
      },
      // Inline Elements
      '.cm-bold': {
        fontWeight: '700 !important',
        color: '#f8fafc !important'
      },
      '.cm-italic': {
        fontStyle: 'italic !important',
        color: '#e2e8f0 !important'
      },
      '.cm-strikethrough': {
        textDecoration: 'line-through !important',
        opacity: '0.65'
      },
      '.cm-inline-code': {
        background: 'rgba(255, 255, 255, 0.08) !important',
        border: '1px solid rgba(255, 255, 255, 0.12) !important',
        padding: '1px 6px !important',
        borderRadius: '4px !important',
        fontFamily: 'var(--font-mono, "Fira Code", monospace) !important',
        fontSize: '0.88em !important',
        color: '#38bdf8 !important'
      },
      '.cm-link-text': {
        color: '#60a5fa !important',
        textDecoration: 'underline !important',
        textUnderlineOffset: '3px !important',
        cursor: 'pointer',
        wordBreak: 'break-all',
        transition: 'color 0.15s ease'
      },
      '.cm-link-text:hover': {
        color: '#93c5fd !important'
      },
      // Task Checkboxes
      '.cm-task-checkbox-wrap': {
        display: 'inline-flex',
        alignItems: 'center',
        marginRight: '6px',
        verticalAlign: 'middle'
      },
      '.cm-task-checkbox': {
        appearance: 'none',
        WebkitAppearance: 'none',
        width: '16px',
        height: '16px',
        border: '1.5px solid rgba(255, 255, 255, 0.35)',
        borderRadius: '4px',
        background: 'rgba(255, 255, 255, 0.04)',
        cursor: 'pointer',
        outline: 'none',
        transition: 'all 0.15s ease',
        position: 'relative',
        display: 'inline-block',
        verticalAlign: 'middle',
        margin: '0'
      },
      '.cm-task-checkbox:checked': {
        background: '#10b981',
        borderColor: '#10b981'
      },
      '.cm-task-checkbox:checked::after': {
        content: '""',
        position: 'absolute',
        left: '4px',
        top: '1px',
        width: '5px',
        height: '9px',
        border: 'solid white',
        borderWidth: '0 2px 2px 0',
        transform: 'rotate(45deg)'
      },
      '.cm-task-done': {
        textDecoration: 'line-through !important',
        opacity: '0.55'
      },
      // Horizontal Rule
      '.cm-live-hr': {
        padding: '10px 0',
        cursor: 'default'
      },
      '.cm-live-hr hr.cm-hr': {
        border: '0',
        borderTop: '1px solid rgba(255, 255, 255, 0.12)',
        margin: '0'
      },
      // In-place Images
      '.cm-live-img-card': {
        margin: '12px 0',
        display: 'inline-block',
        maxWidth: '100%',
        cursor: 'default'
      },
      '.cm-live-img': {
        maxWidth: '100%',
        borderRadius: '8px',
        border: '1px solid rgba(255, 255, 255, 0.1)',
        boxShadow: '0 4px 16px rgba(0, 0, 0, 0.4)',
        cursor: 'zoom-in',
        transition: 'transform 0.2s ease, box-shadow 0.2s ease'
      },
      '.cm-live-img:hover': {
        transform: 'scale(1.008)',
        borderColor: 'rgba(189, 147, 249, 0.45)',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)'
      }
    }, { dark: true });

    /**
     * CodeMirror 6 Command: Toggle task status on selected line(s) (Mod-Enter)
     * Cycles: plain text -> - [ ] -> - [x] -> - -> - [ ]
     */
    function toggleTaskStatusCommand(view) {
      if (!view || view.state.readOnly) return false;
      const { state } = view;
      const changes = [];
      const processedLineNumbers = new Set();

      for (const range of state.selection.ranges) {
        const startLine = state.doc.lineAt(range.from);
        let endLine = state.doc.lineAt(range.to);
        if (range.to > range.from && range.to === endLine.from) {
          endLine = state.doc.lineAt(range.to - 1);
        }

        for (let l = startLine.number; l <= endLine.number; l++) {
          if (processedLineNumbers.has(l)) continue;
          processedLineNumbers.add(l);

          const line = state.doc.line(l);
          const originalText = line.text;
          const newText = (window.PulseUtils && window.PulseUtils.cycleMarkdownTaskStatus)
            ? window.PulseUtils.cycleMarkdownTaskStatus(originalText)
            : originalText;

          if (newText !== originalText) {
            changes.push({
              from: line.from,
              to: line.to,
              insert: newText
            });
          }
        }
      }

      if (changes.length > 0) {
        view.dispatch({
          changes,
          userEvent: 'input'
        });
        return true;
      }
      return false;
    }

    return {
      EditorView,
      EditorState,
      pulseDarkTheme,
      livePreviewPlugin,
      lineWrapping: EditorView.lineWrapping,
      markdown,
      defaultKeymap,
      history,
      historyKeymap,
      indentWithTab,
      keymap,
      placeholder,
      drawSelection,
      dropCursor,
      highlightActiveLine,
      syntaxHighlighting,
      defaultHighlightStyle,
      toggleTaskStatusCommand
    };
  }

  const PulseEditor = {
    mount(container, options = {}) {
      if (!container) return null;
      const cm = initCM6LivePreview();
      if (!cm) return null;

      const {
        value = '',
        placeholder: placeholderText = '在这里书写 Markdown...',
        onChange = null,
        onSave = null,
        extraExtensions = [],
        domEventHandlers = {}
      } = options;

      const extensions = [
        cm.pulseDarkTheme,
        cm.livePreviewPlugin,
        cm.lineWrapping,
        cm.markdown(),
        cm.highlightActiveLine(),
        cm.drawSelection(),
        cm.dropCursor(),
        cm.history(),
        cm.syntaxHighlighting(cm.defaultHighlightStyle, { fallback: true }),
        cm.placeholder(placeholderText),
        cm.keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              if (onSave) onSave();
              return true;
            }
          },
          {
            key: 'Mod-Enter',
            run: (view) => {
              if (cm.toggleTaskStatusCommand) {
                return cm.toggleTaskStatusCommand(view);
              }
              return false;
            }
          },
          ...cm.defaultKeymap,
          ...cm.historyKeymap,
          cm.indentWithTab
        ]),
        ...extraExtensions
      ];

      if (onChange) {
        extensions.push(cm.EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChange(update.state.doc.toString(), update);
          }
        }));
      }

      const mergedDomEventHandlers = {
        mousedown(event, view) {
          if (event.ctrlKey || event.metaKey) {
            const linkEl = event.target.closest('.cm-link-text');
            if (linkEl) {
              event.preventDefault();
              return true;
            }
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (typeof pos === 'number') {
              const line = view.state.doc.lineAt(pos);
              const bareUrlRegex = /https?:\/\/[^\s<)"']+/g;
              let m;
              while ((m = bareUrlRegex.exec(line.text)) !== null) {
                const start = line.from + m.index;
                const end = start + m[0].length;
                if (pos >= start && pos <= end) {
                  event.preventDefault();
                  return true;
                }
              }
            }
          }
          if (typeof domEventHandlers.mousedown === 'function') {
            return domEventHandlers.mousedown(event, view);
          }
          return false;
        },
        click(event, view) {
          if (event.ctrlKey || event.metaKey) {
            const linkEl = event.target.closest('.cm-link-text');
            if (linkEl) {
              const url = linkEl.getAttribute('data-url') || linkEl.textContent.trim();
              if (url && /^https?:\/\//i.test(url)) {
                event.preventDefault();
                event.stopPropagation();
                window.open(url, '_blank', 'noopener,noreferrer');
                return true;
              }
            }
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (typeof pos === 'number') {
              const line = view.state.doc.lineAt(pos);
              const bareUrlRegex = /https?:\/\/[^\s<)"']+/g;
              let m;
              while ((m = bareUrlRegex.exec(line.text)) !== null) {
                const start = line.from + m.index;
                const end = start + m[0].length;
                if (pos >= start && pos <= end) {
                  const cleanUrl = m[0].replace(/[.,;!?，。！？\)\>\]]+$/, '');
                  event.preventDefault();
                  event.stopPropagation();
                  window.open(cleanUrl, '_blank', 'noopener,noreferrer');
                  return true;
                }
              }
            }
          }
          if (typeof domEventHandlers.click === 'function') {
            return domEventHandlers.click(event, view);
          }
          return false;
        },
        ...domEventHandlers
      };
      extensions.push(cm.EditorView.domEventHandlers(mergedDomEventHandlers));

      const startState = cm.EditorState.create({
        doc: value,
        extensions
      });

      const view = new cm.EditorView({
        state: startState,
        parent: container
      });

      return {
        view,
        getValue() {
          return view.state.doc.toString();
        },
        setValue(text) {
          const current = view.state.doc.toString();
          if (current === text) return;
          view.dispatch({
            changes: { from: 0, to: current.length, insert: text || '' }
          });
        },
        focus() {
          view.focus();
        },
        destroy() {
          view.destroy();
        }
      };
    },
    create(container, options = {}) {
      return this.mount(container, options);
    }
  };

  window.PulseEditor = PulseEditor;
  window.initCM6LivePreview = initCM6LivePreview;
})();
