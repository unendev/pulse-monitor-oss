/**
 * Directions Hub - Living Strategic Blueprint: Dual-Track Workspace Controller
 * Module for Pulse Monitor
 */
(function() {
  'use strict';

  // State Management
  const state = {
    directions: [],
    activeDirectionId: null,
    activeDirection: null,
    documents: [],
    activeDocId: null,
    activeDocument: null,
    relatedTodos: [],
    relatedNotes: [],
    activeTrayTab: 'todos', // 'todos' | 'notes'
    trayTodoStatusFilter: 'all', // 'all' | 'active' | 'done'
    viewMode: 'preview', // 'edit' | 'split' | 'preview'
    isPreviewMode: true,
    saveTimer: null,
    docSaveTimer: null,
    dirSaveTimer: null,
    activeLineIdx: null,
    dropTargetLineIdx: null,
    cmView: null,
    expandedTodoIds: new Set(),
    editingTodoId: null
  };

  // DOM Elements cache
  const els = {};

  function initElements() {
    els.workspace = document.getElementById('view-directions-container');

    // Tier 1: Discord Icon Rail
    els.iconList = document.getElementById('directions-icon-list');
    els.createBtn = document.getElementById('direction-create-btn');

    // Tier 2: Channel / Document Rail
    els.channelDirectionIcon = document.getElementById('direction-active-icon');
    els.channelDirectionName = document.getElementById('channel-direction-name');
    els.channelDirectionSummary = document.getElementById('channel-direction-summary');
    els.pinToggleBtn = document.getElementById('direction-pin-toggle-btn');
    els.pinIcon = document.getElementById('direction-pin-icon');
    els.deleteBtn = document.getElementById('direction-delete-btn');
    els.addDocBtn = document.getElementById('direction-add-doc-btn');
    els.docsList = document.getElementById('direction-docs-list');

    // Main Stage
    els.docIcon = document.getElementById('direction-current-doc-icon');
    els.titleInput = document.getElementById('direction-title-input');
    els.summaryInput = document.getElementById('direction-summary-input');
    els.autosaveIndicator = document.getElementById('direction-autosave-indicator');
    els.autosaveText = document.getElementById('direction-autosave-text');
    els.wordCount = document.getElementById('direction-word-count');
    els.updatedTime = document.getElementById('direction-updated-time');
    els.stageBody = document.querySelector('.stage-body');
    els.fileInput = document.getElementById('direction-file-input');
    els.cm6Container = document.getElementById('direction-cm6-editor');
    els.markdownEditor = document.getElementById('direction-markdown-editor');
    els.markdownPreview = document.getElementById('direction-markdown-preview');

    // Companion Tray (Strict 2 Tabs: Todos vs Notes)
    els.trayTabTodos = document.getElementById('tray-tab-todos');
    els.trayTabNotes = document.getElementById('tray-tab-notes');
    els.trayTodosCount = document.getElementById('tray-todos-count');
    els.trayNotesCount = document.getElementById('tray-notes-count');
    els.trayPanelTodos = document.getElementById('tray-panel-todos');
    els.trayPanelNotes = document.getElementById('tray-panel-notes');
    els.trayTodoStatusAll = document.getElementById('tray-todo-status-all');
    els.trayTodoStatusActive = document.getElementById('tray-todo-status-active');
    els.trayTodoStatusDone = document.getElementById('tray-todo-status-done');
    els.trayTodoForm = document.getElementById('tray-todo-quick-form');
    els.trayTodoInput = document.getElementById('tray-todo-input');
    els.trayTodosList = document.getElementById('tray-todos-list');

    // Direction Notes Elements
    els.trayNoteInput = document.getElementById('tray-note-input');
    els.trayNotePinChk = document.getElementById('tray-note-pin-chk');
    els.trayNoteSubmitBtn = document.getElementById('tray-note-submit-btn');
    els.trayNotesList = document.getElementById('tray-notes-list');

    // Modals
    els.directionModal = document.getElementById('direction-modal');
    els.directionModalClose = document.getElementById('direction-modal-close-btn');
    els.directionModalCancel = document.getElementById('direction-modal-cancel-btn');
    els.directionModalSubmit = document.getElementById('direction-modal-submit-btn');
    els.modalTitle = document.getElementById('modal-direction-title');
    els.modalIcon = document.getElementById('modal-direction-icon');
    els.modalSummary = document.getElementById('modal-direction-summary');
    els.modalTags = document.getElementById('modal-direction-tags');
    els.modalPinned = document.getElementById('modal-direction-pinned');
  }

  /**
   * CodeMirror 6 Live Preview Instance Lifecycle
   */
  function initCM6Editor() {
    if (!els.cm6Container) return;
    if (state.cmView) return;
    if (!window.initCM6LivePreview) {
      console.warn('[DirectionsHub] window.initCM6LivePreview not found, falling back to textarea.');
      return;
    }

    const cm = window.initCM6LivePreview();
    if (!cm) return;

    const updateListener = cm.EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        const newContent = update.state.doc.toString();
        if (els.markdownEditor) {
          els.markdownEditor.value = newContent;
        }
        updateEditorMetrics();
        scheduleAutoSave();
      }
    });

    const eventHandlers = cm.EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.ctrlKey || event.metaKey) {
          const linkEl = event.target.closest('.cm-link-text');
          if (linkEl) {
            // Prevent CodeMirror from moving cursor and tearing down Live Preview DOM!
            event.preventDefault();
            return true;
          }
          // If in raw edit mode, check if clicked position is on a URL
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
          // In raw edit mode, Ctrl+click on URL also opens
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
        return false;
      },
      paste(event, view) {
        const items = event.clipboardData?.items;
        if (!items) return false;
        const files = [];
        for (let i = 0; i < items.length; i++) {
          if (items[i].kind === 'file') {
            const file = items[i].getAsFile();
            if (file && file.type.startsWith('image/')) files.push(file);
          }
        }
        if (files.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          handleUploadDirectionImages(files);
          return true;
        }
        return false;
      },
      drop(event, view) {
        if (event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files.length > 0) {
          const files = Array.from(event.dataTransfer.files).filter(f => f.type.startsWith('image/'));
          if (files.length > 0) {
            event.preventDefault();
            event.stopPropagation();
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
            handleUploadDirectionImages(files, pos);
            return true;
          }
        }
        return false;
      }
    });

    const startState = cm.EditorState.create({
      doc: els.markdownEditor?.value || '',
      extensions: [
        cm.pulseDarkTheme,
        cm.livePreviewPlugin,
        cm.lineWrapping,
        cm.markdown(),
        cm.highlightActiveLine(),
        cm.drawSelection(),
        cm.dropCursor(),
        cm.history(),
        cm.syntaxHighlighting(cm.defaultHighlightStyle, { fallback: true }),
        cm.placeholder('在这里记录战略方向的推演脉络、核心技术决策与执行卡片... (支持直接 Ctrl+V 粘贴图片与拖拽)'),
        cm.keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              performAutoSave();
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
        updateListener,
        eventHandlers
      ]
    });

    state.cmView = new cm.EditorView({
      state: startState,
      parent: els.cm6Container
    });
  }

  function getEditorContent() {
    if (state.cmView) {
      return state.cmView.state.doc.toString();
    }
    return els.markdownEditor?.value || '';
  }

  function setEditorContent(content) {
    const text = content || '';
    if (els.markdownEditor) {
      els.markdownEditor.value = text;
    }
    if (state.cmView) {
      const curDoc = state.cmView.state.doc.toString();
      if (curDoc !== text) {
        state.cmView.dispatch({
          changes: { from: 0, to: curDoc.length, insert: text }
        });
      }
    }
    updateEditorMetrics();
  }

  function renderEmbeddedTodoBlock(header = '') {
    const idMatch = header.match(/id="([^"]+)"/);
    const titleMatch = header.match(/title="([^"]+)"/);
    const pMatch = header.match(/priority="([^"]+)"/);
    const dMatch = header.match(/domain="([^"]+)"/);
    const sMatch = header.match(/status="([^"]+)"/);
    const cMatch = header.match(/category="([^"]+)"/);

    const todoId = idMatch ? idMatch[1] : '';
    const title = titleMatch ? titleMatch[1] : '待办事项';
    const priority = pMatch ? pMatch[1] : 'p1';
    const domain = dMatch ? dMatch[1] : 'work';
    let status = sMatch ? sMatch[1] : 'todo';
    const category = cMatch ? cMatch[1] : '';

    const liveTodo = state.relatedTodos?.find(t => t.id === todoId);
    if (liveTodo) {
      status = liveTodo.status || status;
    }

    const isDone = status === 'done';
    const domainLabel = domain === 'life' ? '🌿 生活' : '💼 工作';

    return `
      <div class="blueprint-embed-card embed-todo-card ${isDone ? 'done' : ''}" data-id="${escapeHtml(todoId)}">
        <div class="embed-card-header">
          <div class="embed-card-badge-row">
            <span class="embed-card-type-tag">🎯 战略待办</span>
            <span class="tray-priority-badge tray-priority-${escapeHtml(priority)}">${escapeHtml(priority.toUpperCase())}</span>
            <span class="tray-domain-badge">${escapeHtml(domainLabel)}</span>
            ${category ? `<span class="tray-category-tag">[${escapeHtml(category)}]</span>` : ''}
          </div>
          <span class="embed-card-status-badge ${isDone ? 'status-done' : 'status-pending'}">${isDone ? '✓ 已闭环' : '⚡ 推进中'}</span>
        </div>
        <div class="embed-card-body">
          <input type="checkbox" class="embed-todo-checkbox" ${isDone ? 'checked' : ''} data-id="${escapeHtml(todoId)}" title="点击切换待办状态 (与全局数据实时同步)">
          <span class="embed-todo-title ${isDone ? 'title-done' : ''}">${escapeHtml(title)}</span>
        </div>
      </div>
    `;
  }

  function renderEmbeddedMemoBlock(header = '', memoLines = []) {
    const idMatch = header.match(/id="([^"]+)"/);
    const cMatch = header.match(/category="([^"]+)"/);
    const tMatch = header.match(/time="([^"]+)"/);

    const memoId = idMatch ? idMatch[1] : '';
    const category = cMatch ? cMatch[1] : '微记';
    const timeStr = tMatch ? tMatch[1] : '';

    return `
      <div class="blueprint-embed-card embed-memo-card" data-id="${escapeHtml(memoId)}">
        <div class="embed-card-header">
          <div class="embed-card-badge-row">
            <span class="embed-card-type-tag memo-tag">💡 关联微记</span>
            <span class="tray-memo-category">${escapeHtml(category)}</span>
            ${timeStr ? `<span class="tray-memo-time">${escapeHtml(timeStr)}</span>` : ''}
          </div>
          ${memoId ? `<button type="button" class="embed-card-jump-btn" data-memo-id="${escapeHtml(memoId)}" title="在闪念大厅中聚焦查看">查看原篇 ↗</button>` : ''}
        </div>
        <div class="embed-card-body embed-memo-body">
          <div class="embed-memo-text">${escapeHtml(memoLines.join('\n')).replace(/\n/g, '<br>')}</div>
        </div>
      </div>
    `;
  }

  /**
   * Rich Markdown Parser for Strategic Blueprint
   * Delegated directly to PulseUtils.renderMarkdown SSOT kernel (AGENTS.md Rule 8)
   */
  function renderMarkdown(md) {
    if (!md) return '<p style="color: var(--text-muted); font-style: italic;">暂无正文内容，请在左侧编辑器中书写战略蓝图纲领。</p>';
    if (window.PulseUtils && typeof window.PulseUtils.renderMarkdown === 'function') {
      return window.PulseUtils.renderMarkdown(md, {
        imageCard: true,
        lineIndexing: true,
        customBlockRenderer: (blockType, blockHeader, blockLines) => {
          if (blockType === 'todo') return renderEmbeddedTodoBlock(blockHeader);
          if (blockType === 'memo') return renderEmbeddedMemoBlock(blockHeader, blockLines);
          return null;
        }
      });
    }
    const lines = md.split('\n');
    const out = [];
    let inCode = false;
    let codeBuffer = [];
    let codeLang = '';
    let codeStartLine = 0;

    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];

      // Code blocks
      if (line.trim().startsWith('```')) {
        if (inCode) {
          out.push(`<pre class="direction-doc-block" data-line-idx="${codeStartLine}"><code class="lang-${escapeHtml(codeLang)}">${escapeHtml(codeBuffer.join('\n'))}</code></pre>`);
          codeBuffer = [];
          codeLang = '';
          inCode = false;
        } else {
          inCode = true;
          codeStartLine = i;
          codeLang = line.trim().slice(3).trim();
          codeBuffer = [];
        }
        continue;
      }

      if (inCode) {
        codeBuffer.push(line);
        continue;
      }

      // Horizontal rule
      if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
        out.push(`<hr class="direction-doc-block" data-line-idx="${i}">`);
        continue;
      }

      // Headings (# to ######)
      const hMatch = line.match(/^(#{1,6})\s+(.+)$/);
      if (hMatch) {
        const lvl = hMatch[1].length;
        out.push(`<h${lvl} class="direction-doc-block" data-line-idx="${i}">${renderInline(hMatch[2])}</h${lvl}>`);
        continue;
      }

      // Embedded Todo Card block (:::todo ... :::)
      if (line.trim().startsWith(':::todo')) {
        const cardStartLine = i;
        const header = line.trim();
        const idMatch = header.match(/id="([^"]+)"/);
        const titleMatch = header.match(/title="([^"]+)"/);
        const pMatch = header.match(/priority="([^"]+)"/);
        const dMatch = header.match(/domain="([^"]+)"/);
        const sMatch = header.match(/status="([^"]+)"/);
        const cMatch = header.match(/category="([^"]+)"/);

        const todoId = idMatch ? idMatch[1] : '';
        const title = titleMatch ? titleMatch[1] : '待办事项';
        const priority = pMatch ? pMatch[1] : 'p1';
        const domain = dMatch ? dMatch[1] : 'work';
        let status = sMatch ? sMatch[1] : 'todo';
        const category = cMatch ? cMatch[1] : '';

        // Check if there is a live status in state.relatedTodos
        const liveTodo = state.relatedTodos.find(t => t.id === todoId);
        if (liveTodo) {
          status = liveTodo.status || status;
        }

        i++;
        while (i < lines.length && !lines[i].trim().startsWith(':::')) {
          i++;
        }

        const isDone = status === 'done';
        const domainLabel = domain === 'life' ? '🌿 生活' : '💼 工作';

        out.push(`
          <div class="blueprint-embed-card embed-todo-card direction-doc-block ${isDone ? 'done' : ''}" data-line-idx="${cardStartLine}" data-id="${escapeHtml(todoId)}">
            <div class="embed-card-header">
              <div class="embed-card-badge-row">
                <span class="embed-card-type-tag">🎯 战略待办</span>
                <span class="tray-priority-badge tray-priority-${escapeHtml(priority)}">${escapeHtml(priority.toUpperCase())}</span>
                <span class="tray-domain-badge">${escapeHtml(domainLabel)}</span>
                ${category ? `<span class="tray-category-tag">[${escapeHtml(category)}]</span>` : ''}
              </div>
              <span class="embed-card-status-badge ${isDone ? 'status-done' : 'status-pending'}">${isDone ? '✓ 已闭环' : '⚡ 推进中'}</span>
            </div>
            <div class="embed-card-body">
              <input type="checkbox" class="embed-todo-checkbox" ${isDone ? 'checked' : ''} data-id="${escapeHtml(todoId)}" title="点击切换待办状态 (与全局数据实时同步)">
              <span class="embed-todo-title ${isDone ? 'title-done' : ''}">${escapeHtml(title)}</span>
            </div>
          </div>
        `);
        continue;
      }

      // Embedded Memo Card block (:::memo ... :::)
      if (line.trim().startsWith(':::memo')) {
        const memoStartLine = i;
        const header = line.trim();
        const idMatch = header.match(/id="([^"]+)"/);
        const cMatch = header.match(/category="([^"]+)"/);
        const tMatch = header.match(/time="([^"]+)"/);

        const memoId = idMatch ? idMatch[1] : '';
        const category = cMatch ? cMatch[1] : '微记';
        const timeStr = tMatch ? tMatch[1] : '';

        const memoLines = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(':::')) {
          memoLines.push(lines[i]);
          i++;
        }

        out.push(`
          <div class="blueprint-embed-card embed-memo-card direction-doc-block" data-line-idx="${memoStartLine}" data-id="${escapeHtml(memoId)}">
            <div class="embed-card-header">
              <div class="embed-card-badge-row">
                <span class="embed-card-type-tag memo-tag">💡 关联微记</span>
                <span class="tray-memo-category">${escapeHtml(category)}</span>
                ${timeStr ? `<span class="tray-memo-time">${escapeHtml(timeStr)}</span>` : ''}
              </div>
              ${memoId ? `<button type="button" class="embed-card-jump-btn" data-memo-id="${escapeHtml(memoId)}" title="在闪念大厅中聚焦查看">查看原篇 ↗</button>` : ''}
            </div>
            <div class="embed-card-body embed-memo-body">
              <div class="embed-memo-text">${escapeHtml(memoLines.join('\n')).replace(/\n/g, '<br>')}</div>
            </div>
          </div>
        `);
        continue;
      }

      // Blockquotes
      if (line.trimStart().startsWith('>')) {
        const quoteStartLine = i;
        const quoteLines = [];
        while (i < lines.length && lines[i].trimStart().startsWith('>')) {
          quoteLines.push(lines[i].trimStart().replace(/^>\s?/, ''));
          i++;
        }
        i--;
        const fullQuote = quoteLines.join(' ');

        // Check if legacy or callout memo
        if (fullQuote.includes('💡') && (fullQuote.includes('关联闪念') || fullQuote.includes('闪念卡片') || fullQuote.includes('[!memo]'))) {
          const catMatch = fullQuote.match(/\[([^\]]+)\]/);
          const category = catMatch ? catMatch[1] : '微记';
          const content = fullQuote
            .replace(/\[!memo\]/g, '')
            .replace(/💡/g, '')
            .replace(/\*\*关联闪念[^*]*\*\*:?/g, '')
            .replace(/\*\*闪念卡片[^*]*\*\*:?/g, '')
            .replace(/\[[^\]]+\]:?/g, '')
            .trim();

          out.push(`
            <div class="blueprint-embed-card embed-memo-card direction-doc-block" data-line-idx="${quoteStartLine}">
              <div class="embed-card-header">
                <div class="embed-card-badge-row">
                  <span class="embed-card-type-tag memo-tag">💡 关联微记</span>
                  <span class="tray-memo-category">${escapeHtml(category)}</span>
                </div>
              </div>
              <div class="embed-card-body embed-memo-body">
                <div class="embed-memo-text">${escapeHtml(content)}</div>
              </div>
            </div>
          `);
          continue;
        }

        // Check if legacy or callout todo
        if (fullQuote.includes('🎯') && (fullQuote.includes('关联待办') || fullQuote.includes('待办卡片') || fullQuote.includes('[!todo]'))) {
          const content = fullQuote
            .replace(/\[!todo\]/g, '')
            .replace(/🎯/g, '')
            .replace(/\*\*关联待办[^*]*\*\*:?/g, '')
            .replace(/\*\*待办卡片[^*]*\*\*:?/g, '')
            .trim();

          out.push(`
            <div class="blueprint-embed-card embed-todo-card direction-doc-block" data-line-idx="${quoteStartLine}">
              <div class="embed-card-header">
                <div class="embed-card-badge-row">
                  <span class="embed-card-type-tag">🎯 战略待办</span>
                </div>
              </div>
              <div class="embed-card-body">
                <span class="embed-todo-title">${escapeHtml(content)}</span>
              </div>
            </div>
          `);
          continue;
        }

        out.push(`<blockquote class="direction-doc-block" data-line-idx="${quoteStartLine}">${quoteLines.map(ql => renderInline(ql)).join('<br>')}</blockquote>`);
        continue;
      }

      // Unordered List & Checklists
      if (/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/.test(line)) {
        const match = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/);
        const checked = match[1].toLowerCase() === 'x';
        out.push(`<div class="direction-doc-block" data-line-idx="${i}" style="display: flex; align-items: center; gap: 8px; margin: 4px 0;"><input type="checkbox" disabled ${checked ? 'checked' : ''} style="accent-color: var(--accent-purple);"><span style="${checked ? 'text-decoration: line-through; opacity: 0.6;' : ''}">${renderInline(match[2])}</span></div>`);
        continue;
      }

      if (/^\s*[-*]\s+(.+)$/.test(line)) {
        const text = line.replace(/^\s*[-*]\s+/, '');
        out.push(`<li class="direction-doc-block" data-line-idx="${i}" style="margin-left: 20px; list-style-type: disc;">${renderInline(text)}</li>`);
        continue;
      }

      // Numbered List
      if (/^\s*\d+\.\s+(.+)$/.test(line)) {
        const match = line.match(/^\s*(\d+)\.\s+(.+)$/);
        out.push(`<li class="direction-doc-block" data-line-idx="${i}" style="margin-left: 20px; list-style-type: decimal;">${renderInline(match[2])}</li>`);
        continue;
      }

      // Empty line
      if (!line.trim()) {
        out.push(`<div class="direction-doc-block direction-doc-empty" data-line-idx="${i}" style="height: 8px;"></div>`);
        continue;
      }

      // Regular paragraph
      out.push(`<p class="direction-doc-block" data-line-idx="${i}">${renderInline(line)}</p>`);
    }

    if (inCode && codeBuffer.length > 0) {
      out.push(`<pre class="direction-doc-block" data-line-idx="${codeStartLine}"><code>${escapeHtml(codeBuffer.join('\n'))}</code></pre>`);
    }

    return out.join('');
  }

  /**
   * Inline Markdown Parser (bold, italic, code, links)
   */
  function renderInline(str) {
    if (!str) return '';
    let res = escapeHtml(str);

    // Inline code `code`
    res = res.replace(/`([^`]+)`/g, '<code>$1</code>');

    // Images ![alt](url)
    res = res.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1" loading="lazy" class="direction-inline-img" onclick="(window.showImageLightbox||window.PulseUtils?.showImageLightbox||window.open)(\'$2\')">');

    // Bold **text**
    res = res.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

    // Italic *text*
    res = res.replace(/\*([^*]+)\*/g, '<em>$1</em>');

    // Links [text](url)
    res = res.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener" style="color: var(--accent-cyan); text-decoration: underline;">$1</a>');

    return res;
  }

  /**
   * Format relative/local time
   */
  function formatFriendlyTime(isoStr) {
    if (!isoStr) return '--';
    try {
      const d = new Date(isoStr);
      if (isNaN(d.getTime())) return isoStr;
      const hours = String(d.getHours()).padStart(2, '0');
      const mins = String(d.getMinutes()).padStart(2, '0');
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${month}-${day} ${hours}:${mins}`;
    } catch (e) {
      return isoStr;
    }
  }

  /**
   * Load list of directions
   */
  async function loadDirections(preserveActiveId = null, preserveDocId = null) {
    try {
      const res = await fetch('/api/directions');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.directions = data.directions || [];

      renderDirectionIconRail();

      // Determine active Direction ID
      let targetId = preserveActiveId || state.activeDirectionId;
      if (!targetId) {
        try {
          targetId = localStorage.getItem('pulse_active_direction_id');
        } catch (e) {}
      }
      const targetExists = state.directions.some(d => d.id === targetId);
      if (!targetExists) {
        targetId = state.directions.length > 0 ? state.directions[0].id : null;
      }

      // Determine active Document ID
      let targetDocId = preserveDocId || state.activeDocId;
      if (!targetDocId && targetId) {
        try {
          const rawMap = localStorage.getItem('pulse_direction_last_doc_map');
          if (rawMap) {
            const docMap = JSON.parse(rawMap);
            if (docMap && docMap[targetId]) {
              targetDocId = docMap[targetId];
            }
          }
          if (!targetDocId && localStorage.getItem('pulse_active_direction_id') === targetId) {
            targetDocId = localStorage.getItem('pulse_active_doc_id');
          }
        } catch (e) {}
      }

      if (targetId) {
        await selectDirection(targetId, targetDocId);
      } else {
        renderEmptyState();
      }
    } catch (err) {
      console.error('[DirectionsHub] Load directions failed:', err);
      if (els.docsList) {
        els.docsList.innerHTML = `<div class="loading-placeholder" style="color: var(--accent-red);">加载战略方向失败: ${escapeHtml(err.message)}</div>`;
      }
    }
  }

  /**
   * Render Tier 1 Discord-style Icon Rail (Supports Drag-and-Drop Reordering)
   */
  function renderDirectionIconRail() {
    if (!els.iconList) return;

    if (state.directions.length === 0) {
      els.iconList.innerHTML = '';
      return;
    }

    const html = state.directions.map(dir => {
      const isActive = dir.id === state.activeDirectionId;
      const rawTitle = dir.title || '战略方向';
      const icon = (dir.icon || '🧭').trim() || '🧭';
      return `
        <button type="button" draggable="true" class="discord-rail-btn ${isActive ? 'active' : ''}" data-id="${escapeHtml(dir.id)}" title="${escapeHtml(rawTitle)} (可拖拽上下排序)">
          <span class="discord-pill-indicator"></span>
          <div class="discord-icon-wrapper">
            <span class="discord-icon">${escapeHtml(icon)}</span>
          </div>
        </button>
      `;
    }).join('');

    els.iconList.innerHTML = html;

    // Attach click and drag-drop listeners to Discord rail items
    let draggedDirId = null;

    els.iconList.querySelectorAll('.discord-rail-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.id;
        if (id) {
          selectDirection(id);
        }
      });

      // Drag events
      btn.addEventListener('dragstart', (e) => {
        draggedDirId = btn.dataset.id;
        e.dataTransfer.setData('text/plain', draggedDirId);
        e.dataTransfer.effectAllowed = 'move';
        btn.classList.add('is-dragging');
      });

      btn.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const rect = btn.getBoundingClientRect();
        const isBefore = e.clientY < rect.top + rect.height / 2;
        btn.classList.toggle('drop-before', isBefore);
        btn.classList.toggle('drop-after', !isBefore);
      });

      btn.addEventListener('dragleave', () => {
        btn.classList.remove('drop-before', 'drop-after');
      });

      btn.addEventListener('drop', async (e) => {
        e.preventDefault();
        const targetId = btn.dataset.id;
        const rect = btn.getBoundingClientRect();
        const position = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
        btn.classList.remove('drop-before', 'drop-after');

        if (draggedDirId && targetId && draggedDirId !== targetId) {
          await handleReorderDirection(draggedDirId, targetId, position);
        }
      });

      btn.addEventListener('dragend', () => {
        btn.classList.remove('is-dragging', 'drop-before', 'drop-after');
        draggedDirId = null;
      });
    });
  }

  /**
   * Handle Drag-and-Drop Reorder Direction
   */
  async function handleReorderDirection(draggedId, targetId, position) {
    const fromIdx = state.directions.findIndex(d => d.id === draggedId);
    const toIdx = state.directions.findIndex(d => d.id === targetId);
    if (fromIdx === -1 || toIdx === -1) return;

    // Optimistic UI reordering
    const [moved] = state.directions.splice(fromIdx, 1);
    const newIdx = state.directions.findIndex(d => d.id === targetId);
    const insertIdx = position === 'before' ? newIdx : newIdx + 1;
    state.directions.splice(insertIdx, 0, moved);
    renderDirectionIconRail();

    try {
      const res = await fetch(`/api/directions/${encodeURIComponent(draggedId)}/reorder`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetId, position })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.success && data.direction) {
        moved.order_rank = data.direction.order_rank;
      }
    } catch (err) {
      console.error('[Reorder Direction Error]:', err);
      await loadDirections(state.activeDirectionId, state.activeDocId);
    }
  }

  /**
   * Render Tier 2 Document / Channel List (Supports Drag-and-Drop Reordering)
   */
  function renderDocumentsList() {
    if (!els.docsList) return;

    if (!state.documents || state.documents.length === 0) {
      els.docsList.innerHTML = `
        <div style="padding: 12px 8px; color: var(--text-muted); font-size: 0.76rem;">
          暂无蓝图文档，点击右上角 “+” 创建
        </div>
      `;
      return;
    }

    const html = state.documents.map(doc => {
      const isActive = doc.id === state.activeDocId;
      const icon = doc.icon || '#';
      const canDelete = true;

      return `
        <div class="channel-doc-item ${isActive ? 'active' : ''}" draggable="true" data-id="${escapeHtml(doc.id)}" title="${escapeHtml(doc.title)} (可拖拽上下排序)">
          <div class="doc-item-title-wrap">
            <span class="doc-item-icon">${escapeHtml(icon)}</span>
            <span class="doc-item-name" title="${escapeHtml(doc.title)}">${escapeHtml(doc.title)}</span>
          </div>
          ${canDelete ? `<button type="button" class="doc-delete-btn" data-id="${escapeHtml(doc.id)}" title="删除此子文档">🗑️</button>` : ''}
        </div>
      `;
    }).join('');

    els.docsList.innerHTML = html;

    let draggedDocId = null;

    // Click and drag on doc item
    els.docsList.querySelectorAll('.channel-doc-item').forEach(item => {
      item.addEventListener('click', (e) => {
        if (e.target.closest('.doc-delete-btn')) return;
        const id = item.dataset.id;
        if (id && id !== state.activeDocId) {
          selectDocument(id);
        }
      });

      // Drag events
      item.addEventListener('dragstart', (e) => {
        if (e.target.closest('.doc-delete-btn')) {
          e.preventDefault();
          return;
        }
        draggedDocId = item.dataset.id;
        e.dataTransfer.setData('text/plain', draggedDocId);
        e.dataTransfer.effectAllowed = 'move';
        item.classList.add('is-dragging');
      });

      item.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const rect = item.getBoundingClientRect();
        const isBefore = e.clientY < rect.top + rect.height / 2;
        item.classList.toggle('drop-before', isBefore);
        item.classList.toggle('drop-after', !isBefore);
      });

      item.addEventListener('dragleave', () => {
        item.classList.remove('drop-before', 'drop-after');
      });

      item.addEventListener('drop', async (e) => {
        e.preventDefault();
        const targetDocId = item.dataset.id;
        const rect = item.getBoundingClientRect();
        const position = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
        item.classList.remove('drop-before', 'drop-after');

        if (draggedDocId && targetDocId && draggedDocId !== targetDocId) {
          await handleReorderDocument(draggedDocId, targetDocId, position);
        }
      });

      item.addEventListener('dragend', () => {
        item.classList.remove('is-dragging', 'drop-before', 'drop-after');
        draggedDocId = null;
      });
    });

    // Click on delete doc button
    els.docsList.querySelectorAll('.doc-delete-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.id;
        handleDeleteDocument(id);
      });
    });
  }

  /**
   * Handle Drag-and-Drop Reorder Document
   */
  async function handleReorderDocument(draggedDocId, targetDocId, position) {
    const fromIdx = state.documents.findIndex(d => d.id === draggedDocId);
    const toIdx = state.documents.findIndex(d => d.id === targetDocId);
    if (fromIdx === -1 || toIdx === -1) return;

    // Optimistic UI reordering
    const [moved] = state.documents.splice(fromIdx, 1);
    const newIdx = state.documents.findIndex(d => d.id === targetDocId);
    const insertIdx = position === 'before' ? newIdx : newIdx + 1;
    state.documents.splice(insertIdx, 0, moved);
    renderDocumentsList();

    try {
      const res = await fetch(`/api/directions/documents/${encodeURIComponent(draggedDocId)}/reorder`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetDocId, position })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.success && data.document) {
        moved.order_rank = data.document.order_rank;
      }
    } catch (err) {
      console.error('[Reorder Document Error]:', err);
      if (state.activeDirectionId) {
        const res = await fetch(`/api/directions/${encodeURIComponent(state.activeDirectionId)}/documents`);
        const data = await res.json();
        if (data.success) {
          state.documents = data.documents || [];
          renderDocumentsList();
        }
      }
    }
  }

  /**
   * Select a strategic direction
   */
  async function selectDirection(id, targetDocId = null) {
    if (!id) return;
    state.activeDirectionId = id;
    try {
      localStorage.setItem('pulse_active_direction_id', id);
    } catch (e) {}

    // If targetDocId is not explicitly specified, restore this direction's last active document!
    if (!targetDocId) {
      try {
        const rawMap = localStorage.getItem('pulse_direction_last_doc_map');
        if (rawMap) {
          const docMap = JSON.parse(rawMap);
          if (docMap && docMap[id]) {
            targetDocId = docMap[id];
          }
        }
        if (!targetDocId && localStorage.getItem('pulse_active_direction_id') === id) {
          targetDocId = localStorage.getItem('pulse_active_doc_id');
        }
      } catch (e) {}
    }

    // Update active class in Tier 1 icon rail
    if (els.iconList) {
      els.iconList.querySelectorAll('.discord-rail-btn').forEach(el => {
        el.classList.toggle('active', el.dataset.id === id);
      });
    }

    // Set saving indicator to loading
    setAutosaveStatus('saving', '正在同步上下文...');

    try {
      const res = await fetch(`/api/directions/${encodeURIComponent(id)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      state.activeDirection = data.direction;
      state.documents = data.documents || [];
      state.relatedTodos = data.relatedTodos || [];
      state.relatedNotes = data.relatedNotes || [];

      // Update Tier 2 Channel Header
      if (els.channelDirectionIcon) {
        els.channelDirectionIcon.textContent = state.activeDirection.icon || '🧭';
        els.channelDirectionIcon.title = '点击修改代表图标';
        els.channelDirectionIcon.style.pointerEvents = 'auto';
        els.channelDirectionIcon.style.cursor = 'pointer';
      }
      if (els.channelDirectionName) els.channelDirectionName.textContent = state.activeDirection.title || '战略方向';
      if (els.channelDirectionSummary) els.channelDirectionSummary.textContent = state.activeDirection.summary || 'Living Strategic Blueprint';
      updatePinUI(state.activeDirection.pinned);

      // Restore Tier 2 action buttons & add doc button
      if (els.pinToggleBtn) els.pinToggleBtn.classList.remove('hidden');
      if (els.deleteBtn) els.deleteBtn.classList.remove('hidden');
      if (els.addDocBtn) els.addDocBtn.classList.remove('hidden');
      const docsTitle = document.querySelector('.channel-docs-title');
      if (docsTitle) docsTitle.textContent = '蓝图文档';

      // Restore Main stage inputs editable state
      if (els.titleInput) {
        els.titleInput.readOnly = false;
        els.titleInput.style.pointerEvents = 'auto';
      }
      if (els.summaryInput) {
        els.summaryInput.readOnly = false;
        els.summaryInput.style.pointerEvents = 'auto';
      }

      // Render Tier 2 Document list
      renderDocumentsList();

      // Determine active doc
      let docToSelect = null;
      if (targetDocId) {
        docToSelect = state.documents.find(d => d.id === targetDocId);
      }
      if (!docToSelect) {
        docToSelect = state.documents.find(d => d.is_default) || state.documents[0];
      }

      if (docToSelect) {
        selectDocument(docToSelect.id);
      } else {
        // Fallback if no documents found
        state.activeDocId = null;
        state.activeDocument = null;
        try {
          localStorage.removeItem('pulse_active_doc_id');
        } catch (e) {}
        if (els.docIcon) els.docIcon.textContent = '#';
        if (els.titleInput) {
          els.titleInput.value = '';
          els.titleInput.placeholder = '暂无文档，点击左侧 “+” 创建战略文档...';
        }
        if (els.summaryInput) els.summaryInput.value = state.activeDirection.summary || '';
        setEditorContent('');
        updateEditorMetrics();
      }

      // Render companion tray
      renderCompanionTray();
      setAutosaveStatus('saved', '已就绪');
    } catch (err) {
      console.error('[DirectionsHub] Select direction failed:', err);
      setAutosaveStatus('error', '加载失败');
    }
  }

  let companionDataReqId = 0;
  /**
   * Load Todos and Notes bound to a specific blueprint document
   */
  async function loadDocumentCompanionData(directionId, docId) {
    if (!directionId || !docId) return;
    const reqId = ++companionDataReqId;

    try {
      const [todosRes, notesRes] = await Promise.all([
        fetch(`/api/directions/${encodeURIComponent(directionId)}/todos?document_id=${encodeURIComponent(docId)}`),
        fetch(`/api/directions/${encodeURIComponent(directionId)}/notes?document_id=${encodeURIComponent(docId)}`)
      ]);

      if (reqId !== companionDataReqId) return; // Prevent race conditions

      if (todosRes.ok) {
        const todosData = await todosRes.json();
        if (todosData.success) {
          state.relatedTodos = (todosData.todos || []).map(t => ({ ...t, isExplicitlyLinked: true }));
        }
      }

      if (notesRes.ok) {
        const notesData = await notesRes.json();
        if (notesData.success) {
          state.relatedNotes = notesData.notes || [];
        }
      }

      renderCompanionTray();
      renderDirectionNotes();
    } catch (err) {
      console.error('[DirectionsHub] Load document companion data error:', err);
    }
  }

  /**
   * Select and load a document into the main stage canvas
   */
  function selectDocument(docId) {
    if (!docId) return;
    const doc = state.documents.find(d => d.id === docId);
    if (!doc) return;

    state.activeDocId = docId;
    state.activeDocument = doc;

    try {
      localStorage.setItem('pulse_active_doc_id', docId);
      if (state.activeDirectionId) {
        let docMap = {};
        try {
          const raw = localStorage.getItem('pulse_direction_last_doc_map');
          if (raw) docMap = JSON.parse(raw) || {};
        } catch (_) {}
        docMap[state.activeDirectionId] = docId;
        localStorage.setItem('pulse_direction_last_doc_map', JSON.stringify(docMap));
      }
    } catch (e) {}

    // Highlight in Tier 2 docs list
    if (els.docsList) {
      els.docsList.querySelectorAll('.channel-doc-item').forEach(el => {
        el.classList.toggle('active', el.dataset.id === docId);
      });
    }

    // Update Stage Top Fields
    if (els.docIcon) els.docIcon.textContent = doc.icon || '#';
    if (els.titleInput) {
      els.titleInput.value = doc.title || '';
      els.titleInput.placeholder = '战略文档标题...';
    }
    if (els.summaryInput) {
      els.summaryInput.value = state.activeDirection?.summary || '';
      els.summaryInput.placeholder = '战略基线与目标概述...';
    }

    // Load content into CodeMirror 6
    setEditorContent(doc.content_md || '');
    updateEditorMetrics();
    setAutosaveStatus('saved', '已就绪');

    // Load companion data (todos & notes) strictly bound to this document
    loadDocumentCompanionData(state.activeDirectionId, docId);
  }

  /**
   * Handle Create New Sub-document
   */
  async function handleCreateDocument() {
    if (!state.activeDirectionId) return;

    const title = window.prompt('请输入新战略蓝图文档标题（如：核心机制、商业化、里程碑）：');
    if (!title || !title.trim()) return;

    try {
      const res = await fetch(`/api/directions/${encodeURIComponent(state.activeDirectionId)}/documents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim(),
          content_md: ''
        })
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.success && data.document) {
        state.documents.push(data.document);
        renderDocumentsList();
        selectDocument(data.document.id);
        if (window.PulseUtils?.showToast) {
          window.PulseUtils.showToast(`已创建文档：${data.document.title}`);
        }
      }
    } catch (err) {
      console.error('[DirectionsHub] Create document failed:', err);
      alert('创建文档失败: ' + err.message);
    }
  }

  /**
   * Handle Delete Sub-document
   */
  async function handleDeleteDocument(docId) {
    if (!docId) return;
    const doc = state.documents.find(d => d.id === docId);
    if (!doc) return;

    if (!window.confirm(`确定删除文档【${doc.title}】吗？此操作不可逆。`)) return;

    try {
      const res = await fetch(`/api/directions/documents/${encodeURIComponent(docId)}`, {
        method: 'DELETE'
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      if (data.success) {
        state.documents = state.documents.filter(d => d.id !== docId);
        renderDocumentsList();

        // If active document was deleted, switch back to remaining doc or reset to empty
        if (state.activeDocId === docId) {
          const nextDoc = state.documents.find(d => d.is_default) || state.documents[0];
          if (nextDoc) {
            selectDocument(nextDoc.id);
          } else {
            state.activeDocId = null;
            state.activeDocument = null;
            try {
              localStorage.removeItem('pulse_active_doc_id');
            } catch (e) {}
            if (els.docIcon) els.docIcon.textContent = '#';
            if (els.titleInput) {
              els.titleInput.value = '';
              els.titleInput.placeholder = '暂无文档，点击左侧 “+” 创建战略文档...';
            }
            if (els.summaryInput) {
              els.summaryInput.value = state.activeDirection?.summary || '';
            }
            setEditorContent('');
            updateEditorMetrics();
            setAutosaveStatus('saved', '已就绪');
          }
        }
        if (window.PulseUtils?.showToast) {
          window.PulseUtils.showToast('文档已删除');
        }
      }
    } catch (err) {
      console.error('[DirectionsHub] Delete document failed:', err);
      alert('删除文档失败: ' + err.message);
    }
  }



  /**
   * Set status filter for direction todos (all / active / done)
   */
  function setTodoStatusFilter(status) {
    state.trayTodoStatusFilter = status || 'all';

    if (els.trayTodoStatusAll) {
      els.trayTodoStatusAll.classList.toggle('active', state.trayTodoStatusFilter === 'all');
    }
    if (els.trayTodoStatusActive) {
      els.trayTodoStatusActive.classList.toggle('active', state.trayTodoStatusFilter === 'active');
    }
    if (els.trayTodoStatusDone) {
      els.trayTodoStatusDone.classList.toggle('active', state.trayTodoStatusFilter === 'done');
    }

    renderCompanionTray();
  }

  /**
   * Render Companion Tray (Todos & Memos)
   */
  function renderCompanionTray() {
    // 1. Filter Todos based on status filter (all / active / done)
    let displayedTodos = state.relatedTodos;
    if (state.trayTodoStatusFilter === 'active') {
      displayedTodos = state.relatedTodos.filter(t => t.status !== 'done');
    } else if (state.trayTodoStatusFilter === 'done') {
      displayedTodos = state.relatedTodos.filter(t => t.status === 'done');
    }

    // Update Badges
    if (els.trayTodosCount) els.trayTodosCount.textContent = String(state.relatedTodos.length);
    if (els.trayNotesCount) els.trayNotesCount.textContent = String(state.relatedNotes.length);
    if (els.trayMemosCount) els.trayMemosCount.textContent = String(state.relatedMemos.length);

    // 2. Render Todos (only when not in search mode)
    if (els.trayTodosList && !state.isTodoSearching) {
      if (displayedTodos.length === 0) {
        const statusText = state.trayTodoStatusFilter === 'active' ? '未完成待办' : (state.trayTodoStatusFilter === 'done' ? '已完成待办' : '待办');
        els.trayTodosList.innerHTML = `<div class="tray-empty-hint">当前方向暂无${statusText}<br>可在上方快速创建专属行动项</div>`;
      } else {
        const todosHtml = displayedTodos.map(todo => {
          const isDone = todo.status === 'done';
          const isExpanded = state.expandedTodoIds.has(todo.id);
          const isEditing = state.editingTodoId === todo.id;
          const p = todo.priority || 'p1';
          const hasMd = Boolean(todo.content_md && todo.content_md.trim());

          if (isEditing) {
            return `
              <div class="tray-todo-item editing" data-id="${escapeHtml(todo.id)}">
                <div class="tray-todo-edit-panel">
                  <div class="tray-todo-edit-header">
                    <span>✏️ 编辑待办</span>
                    <button type="button" class="tray-todo-edit-close" data-id="${escapeHtml(todo.id)}" title="取消编辑">✕</button>
                  </div>
                  <input type="text" class="tray-todo-edit-title" data-id="${escapeHtml(todo.id)}" value="${escapeHtml(todo.title)}" placeholder="待办标题...">
                  <textarea class="tray-todo-edit-textarea" data-id="${escapeHtml(todo.id)}" placeholder="详细思路、任务清单或图片 (Markdown)...">${escapeHtml(todo.content_md || '')}</textarea>
                  <div class="tray-todo-edit-meta-row">
                    <select class="tray-todo-edit-priority" data-id="${escapeHtml(todo.id)}">
                      <option value="p0" ${todo.priority === 'p0' ? 'selected' : ''}>🔴 P0 紧急</option>
                      <option value="p1" ${todo.priority === 'p1' ? 'selected' : ''}>🟡 P1 核心</option>
                      <option value="p2" ${todo.priority === 'p2' ? 'selected' : ''}>🔵 P2 常规</option>
                      <option value="p3" ${todo.priority === 'p3' ? 'selected' : ''}>⚪ P3 备忘</option>
                    </select>
                    <button type="button" class="tray-todo-upload-img-btn" data-id="${escapeHtml(todo.id)}" title="插入图片附件">🖼️</button>
                    <input type="file" class="tray-todo-file-input" data-id="${escapeHtml(todo.id)}" accept="image/*" style="display:none;">
                  </div>
                  <div class="tray-todo-edit-actions">
                    <button type="button" class="btn btn-secondary btn-xs tray-todo-cancel-btn" data-id="${escapeHtml(todo.id)}">取消</button>
                    <button type="button" class="btn btn-primary btn-xs tray-todo-save-btn" data-id="${escapeHtml(todo.id)}">💾 保存</button>
                  </div>
                </div>
              </div>
            `;
          }

          return `
            <div class="tray-todo-item ${isDone ? 'done' : ''} ${isExpanded ? 'expanded' : ''}" data-id="${escapeHtml(todo.id)}">
              <div class="tray-todo-top-row">
                <input type="checkbox" class="tray-todo-checkbox" ${isDone ? 'checked' : ''} data-id="${escapeHtml(todo.id)}" title="${isDone ? '点击恢复为未完成' : '点击标记为已完成'}">
                <div class="tray-todo-body" data-id="${escapeHtml(todo.id)}" title="点击展开/收起详情">
                  <span class="tray-todo-title">${escapeHtml(todo.title)}</span>
                  <div class="tray-todo-meta">
                    <span class="tray-priority-badge tray-priority-${p}">${p.toUpperCase()}</span>
                    ${todo.category ? `<span class="tray-category-tag">[${escapeHtml(todo.category)}]</span>` : ''}
                    ${hasMd ? `<span class="tray-has-md-dot" title="包含详细思路笔记">📝</span>` : ''}
                  </div>
                </div>
                <div class="tray-todo-item-actions">
                  <button type="button" class="tray-item-action-btn tray-item-edit-btn" data-id="${escapeHtml(todo.id)}" title="就地编辑此待办">✏️</button>
                  <button type="button" class="tray-item-action-btn tray-item-delete-btn" data-id="${escapeHtml(todo.id)}" title="删除此待办">✕</button>
                </div>
              </div>
              ${isExpanded ? `
                <div class="tray-todo-expanded-panel">
                  ${hasMd ? `
                    <div class="tray-todo-rendered-md" data-id="${escapeHtml(todo.id)}">
                      ${window.PulseUtils?.renderMarkdown ? window.PulseUtils.renderMarkdown(todo.content_md, { interactiveTodoId: todo.id, imageCard: true }) : escapeHtml(todo.content_md).replace(/\n/g, '<br>')}
                    </div>
                  ` : `
                    <div class="tray-todo-empty-md">暂无详细思路备忘</div>
                  `}
                  <div class="tray-todo-expanded-footer">
                    <button type="button" class="btn btn-secondary btn-xs tray-expand-edit-btn" data-id="${escapeHtml(todo.id)}">✏️ 就地编辑</button>
                  </div>
                </div>
              ` : ''}
            </div>
          `;
        }).join('');
        els.trayTodosList.innerHTML = todosHtml;

        // Bind Checkbox Toggles (marks task done/undone)
        els.trayTodosList.querySelectorAll('.tray-todo-checkbox').forEach(cb => {
          cb.addEventListener('change', async (e) => {
            const todoId = e.target.dataset.id;
            const newStatus = e.target.checked ? 'done' : 'todo';
            await updateTodoItemStatus(todoId, newStatus);
          });
        });

        // Bind Body Click (toggle expand)
        els.trayTodosList.querySelectorAll('.tray-todo-body').forEach(body => {
          body.addEventListener('click', (e) => {
            const id = body.dataset.id;
            if (!id) return;
            if (state.expandedTodoIds.has(id)) {
              state.expandedTodoIds.delete(id);
            } else {
              state.expandedTodoIds.add(id);
            }
            renderCompanionTray();
          });
        });

        // Bind Edit Buttons (open inline edit)
        els.trayTodosList.querySelectorAll('.tray-item-edit-btn, .tray-expand-edit-btn').forEach(btn => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const id = btn.dataset.id;
            state.expandedTodoIds.add(id);
            state.editingTodoId = id;
            renderCompanionTray();
          });
        });

        // Bind Cancel / Close Edit Buttons
        els.trayTodosList.querySelectorAll('.tray-todo-cancel-btn, .tray-todo-edit-close').forEach(btn => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            state.editingTodoId = null;
            renderCompanionTray();
          });
        });

        // Bind Image Upload in Edit Panel
        els.trayTodosList.querySelectorAll('.tray-todo-upload-img-btn').forEach(btn => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const id = btn.dataset.id;
            const fileInput = els.trayTodosList.querySelector(`.tray-todo-file-input[data-id="${id}"]`);
            fileInput?.click();
          });
        });

        els.trayTodosList.querySelectorAll('.tray-todo-file-input').forEach(input => {
          input.addEventListener('change', async (e) => {
            const id = input.dataset.id;
            const file = e.target.files?.[0];
            if (!file) return;
            const textarea = els.trayTodosList.querySelector(`.tray-todo-edit-textarea[data-id="${id}"]`);
            const placeholder = `\n![正在上传: ${file.name}...]()\n`;
            if (textarea) textarea.value += placeholder;
            try {
              const reader = new FileReader();
              reader.onload = async () => {
                const res = await fetch('/api/todos/upload', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ dataUrl: reader.result, filename: file.name })
                });
                if (res.ok) {
                  const data = await res.json();
                  if (data.success && data.url) {
                    if (textarea) {
                      textarea.value = textarea.value.replace(placeholder, `\n![${file.name}](${data.url})\n`);
                    }
                  }
                }
              };
              reader.readAsDataURL(file);
            } catch (err) {
              console.error('[TrayTodo upload image failed]:', err);
            }
          });
        });

        // Bind Save Edit Button
        els.trayTodosList.querySelectorAll('.tray-todo-save-btn').forEach(btn => {
          btn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const id = btn.dataset.id;
            const titleInput = els.trayTodosList.querySelector(`.tray-todo-edit-title[data-id="${id}"]`);
            const textarea = els.trayTodosList.querySelector(`.tray-todo-edit-textarea[data-id="${id}"]`);
            const prioritySel = els.trayTodosList.querySelector(`.tray-todo-edit-priority[data-id="${id}"]`);

            const newTitle = titleInput?.value?.trim() || '待办事项';
            const newContentMd = textarea?.value || '';
            const newPriority = prioritySel?.value || 'p1';

            try {
              btn.disabled = true;
              btn.textContent = '保存中...';
              const res = await fetch(`/api/todos/${encodeURIComponent(id)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  title: newTitle,
                  content_md: newContentMd,
                  priority: newPriority
                })
              });
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              const data = await res.json();
              if (data.success && data.todo) {
                const idx = state.relatedTodos.findIndex(t => t.id === id);
                if (idx !== -1) {
                  state.relatedTodos[idx] = { ...state.relatedTodos[idx], ...data.todo };
                }
                state.editingTodoId = null;
                renderCompanionTray();
                if (window.TodosHub?.refresh) window.TodosHub.refresh();
                if (window.PulseUtils?.showToast) window.PulseUtils.showToast('待办修改已保存');
              }
            } catch (err) {
              console.error('[TrayTodo save error]:', err);
              btn.disabled = false;
              btn.textContent = '保存失败';
              setTimeout(() => { btn.textContent = '💾 保存'; }, 2000);
            }
          });
        });

        // Bind Delete Todo Buttons
        els.trayTodosList.querySelectorAll('.tray-item-delete-btn').forEach(btn => {
          btn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const itemId = btn.dataset.id;
            if (!itemId) return;
            if (!confirm('确定删除此待办事项吗？')) return;
            try {
              const res = await fetch(`/api/todos/${encodeURIComponent(itemId)}`, {
                method: 'DELETE'
              });
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              state.relatedTodos = state.relatedTodos.filter(t => t.id !== itemId);
              renderCompanionTray();
              if (window.updateNavTodoBadges) window.updateNavTodoBadges();
              if (window.PulseUtils?.showToast) window.PulseUtils.showToast('待办已删除');
            } catch (err) {
              console.error('[TrayTodo delete error]:', err);
              alert('删除待办失败: ' + err.message);
            }
          });
        });
      }
    }

    // 3. Render Direction Notes
    renderDirectionNotes();
  }

  /**
   * Render Direction Notes (Lightweight Direction-Bound Scratchpad)
   */
  function renderDirectionNotes() {
    if (els.trayNotesCount) {
      els.trayNotesCount.textContent = String(state.relatedNotes.length);
    }
    const composeWrap = document.querySelector('.tray-note-compose-wrap');
    if (composeWrap) {
      composeWrap.classList.remove('hidden');
    }

    if (!els.trayNotesList) return;

    if (state.relatedNotes.length === 0) {
      els.trayNotesList.innerHTML = '<div class="tray-empty-hint">当前方向暂无战术小记<br>在上方写下临时想法、草稿或灵感，按 Ctrl+Enter 瞬时发送</div>';
      return;
    }

    const html = state.relatedNotes.map(note => {
      const isPinned = Boolean(note.pinned);
      const timeStr = window.PulseUtils?.formatRelativeTime
        ? window.PulseUtils.formatRelativeTime(note.created_at)
        : (note.created_at ? note.created_at.slice(5, 16).replace('T', ' ') : '');
      const renderedHtml = window.PulseUtils?.renderMarkdown
        ? window.PulseUtils.renderMarkdown(note.content)
        : escapeHtml(note.content).replace(/\n/g, '<br>');

      return `
        <div class="tray-note-card ${isPinned ? 'is-pinned' : ''}" data-id="${escapeHtml(note.id)}">
          <div class="tray-note-header">
            <div class="tray-note-meta-left">
              ${isPinned ? '<span class="tray-note-pinned-tag">📌 置顶</span>' : ''}
              <span class="tray-note-time">${escapeHtml(timeStr)}</span>
            </div>
            <div class="tray-note-actions">
              <button type="button" class="tray-note-btn btn-edit" data-id="${escapeHtml(note.id)}" title="编辑小记 (也可双击正文编辑)">✏️ 编辑</button>
              <button type="button" class="tray-note-btn btn-pin" data-id="${escapeHtml(note.id)}" title="${isPinned ? '取消置顶' : '置顶小记'}">${isPinned ? '📌' : '📍'}</button>
              <button type="button" class="tray-note-btn btn-promote" data-id="${escapeHtml(note.id)}" title="一键沉淀转录为全局闪念微记">💎 转为微记</button>
              <button type="button" class="tray-note-btn btn-delete" data-id="${escapeHtml(note.id)}" title="删除此小记">🗑️</button>
            </div>
          </div>
          <div class="tray-note-content" data-id="${escapeHtml(note.id)}" title="双击就地编辑">${renderedHtml}</div>
          <div class="tray-note-edit-box hidden" data-id="${escapeHtml(note.id)}">
            <textarea class="tray-note-edit-textarea" placeholder="在此编辑小记 Markdown 内容...">${escapeHtml(note.content)}</textarea>
            <div class="tray-note-edit-actions">
              <span class="tray-note-edit-tip">Ctrl+Enter 保存 · Esc 取消</span>
              <div class="tray-note-edit-btns">
                <button type="button" class="tray-note-btn-cancel">取消</button>
                <button type="button" class="tray-note-btn-save">保存</button>
              </div>
            </div>
          </div>
        </div>
      `;
    }).join('');

    els.trayNotesList.innerHTML = html;

    // Bind Note Actions
    els.trayNotesList.querySelectorAll('.btn-edit').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        enterNoteEditMode(btn.dataset.id);
      });
    });

    els.trayNotesList.querySelectorAll('.tray-note-content').forEach(contentEl => {
      contentEl.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        enterNoteEditMode(contentEl.dataset.id);
      });
    });

    els.trayNotesList.querySelectorAll('.btn-pin').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleTogglePinDirectionNote(btn.dataset.id);
      });
    });

    els.trayNotesList.querySelectorAll('.btn-promote').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handlePromoteNoteToMemo(btn.dataset.id);
      });
    });

    els.trayNotesList.querySelectorAll('.btn-delete').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleDeleteDirectionNote(btn.dataset.id);
      });
    });

    // Bind Inline Note Edit Box Actions
    els.trayNotesList.querySelectorAll('.tray-note-edit-box').forEach(box => {
      const noteId = box.dataset.id;
      const textarea = box.querySelector('.tray-note-edit-textarea');
      const cancelBtn = box.querySelector('.tray-note-btn-cancel');
      const saveBtn = box.querySelector('.tray-note-btn-save');

      cancelBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        exitNoteEditMode(noteId, true);
      });

      saveBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        handleSaveDirectionNote(noteId, textarea?.value || '');
      });

      textarea?.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          handleSaveDirectionNote(noteId, textarea.value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          exitNoteEditMode(noteId, true);
        }
      });

      textarea?.addEventListener('input', () => {
        textarea.style.height = 'auto';
        textarea.style.height = Math.max(80, Math.min(360, textarea.scrollHeight + 4)) + 'px';
      });
    });
  }

  /**
   * Enter inline edit mode for a direction note
   */
  function enterNoteEditMode(noteId) {
    if (!els.trayNotesList) return;
    const card = els.trayNotesList.querySelector(`.tray-note-card[data-id="${noteId}"]`);
    if (!card) return;
    const contentEl = card.querySelector('.tray-note-content');
    const editBox = card.querySelector('.tray-note-edit-box');
    const textarea = card.querySelector('.tray-note-edit-textarea');
    if (!contentEl || !editBox || !textarea) return;

    contentEl.classList.add('hidden');
    editBox.classList.remove('hidden');
    textarea.focus();
    const len = textarea.value.length;
    textarea.setSelectionRange(len, len);
    textarea.style.height = 'auto';
    textarea.style.height = Math.max(80, Math.min(360, textarea.scrollHeight + 4)) + 'px';
  }

  /**
   * Exit inline edit mode for a direction note
   */
  function exitNoteEditMode(noteId, resetText = true) {
    if (!els.trayNotesList) return;
    const card = els.trayNotesList.querySelector(`.tray-note-card[data-id="${noteId}"]`);
    if (!card) return;
    const contentEl = card.querySelector('.tray-note-content');
    const editBox = card.querySelector('.tray-note-edit-box');
    const textarea = card.querySelector('.tray-note-edit-textarea');
    if (!contentEl || !editBox) return;

    if (resetText && textarea) {
      const note = state.relatedNotes.find(n => n.id === noteId);
      if (note) textarea.value = note.content;
    }
    editBox.classList.add('hidden');
    contentEl.classList.remove('hidden');
  }

  /**
   * Save an edited direction note via PUT /api/directions/notes/:noteId
   */
  async function handleSaveDirectionNote(noteId, newContent) {
    const trimmed = (newContent || '').trim();
    if (!trimmed) {
      if (window.PulseUtils?.showToast) window.PulseUtils.showToast('小记内容不能为空', 'warning');
      return;
    }

    try {
      const res = await fetch(`/api/directions/notes/${encodeURIComponent(noteId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: trimmed })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const updatedNote = data.note;
      const noteIndex = state.relatedNotes.findIndex(n => n.id === noteId);
      if (noteIndex !== -1) {
        state.relatedNotes[noteIndex] = updatedNote || { ...state.relatedNotes[noteIndex], content: trimmed };
      }
      renderDirectionNotes();
      if (window.PulseUtils?.showToast) window.PulseUtils.showToast('小记已保存');
    } catch (err) {
      console.error('[Save Note Error]:', err);
      if (window.PulseUtils?.showToast) window.PulseUtils.showToast('保存小记失败: ' + err.message, 'error');
    }
  }

  /**
   * Create a new Direction Note
   */
  async function handleCreateDirectionNote() {
    if (!state.activeDirectionId) return;

    const content = (els.trayNoteInput?.value || '').trim();
    if (!content) return;
    const pinned = els.trayNotePinChk?.checked ? 1 : 0;

    try {
      const res = await fetch(`/api/directions/${encodeURIComponent(state.activeDirectionId)}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          content, 
          pinned,
          document_id: state.activeDocId
        })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.success && data.note) {
        state.relatedNotes.unshift(data.note);
        state.relatedNotes.sort((a, b) => (b.pinned - a.pinned) || (new Date(b.created_at) - new Date(a.created_at)));
        renderDirectionNotes();
        if (els.trayNoteInput) els.trayNoteInput.value = '';
        if (els.trayNotePinChk) els.trayNotePinChk.checked = false;
        if (window.PulseUtils?.showToast) window.PulseUtils.showToast('小记已发布');
      }
    } catch (err) {
      console.error('[Create Note Error]:', err);
      if (window.PulseUtils?.showToast) window.PulseUtils.showToast('发布小记失败: ' + err.message, 'error');
    }
  }

  /**
   * Delete a Direction Note
   */
  async function handleDeleteDirectionNote(noteId) {
    if (!confirm('确定删除此条小记？')) return;
    try {
      const res = await fetch(`/api/directions/notes/${encodeURIComponent(noteId)}`, {
        method: 'DELETE'
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.relatedNotes = state.relatedNotes.filter(n => n.id !== noteId);
      renderDirectionNotes();
      if (window.PulseUtils?.showToast) window.PulseUtils.showToast('小记已删除');
    } catch (err) {
      console.error('[Delete Note Error]:', err);
      if (window.PulseUtils?.showToast) window.PulseUtils.showToast('删除小记失败', 'error');
    }
  }

  /**
   * Toggle Pin state of Direction Note
   */
  async function handleTogglePinDirectionNote(noteId) {
    const note = state.relatedNotes.find(n => n.id === noteId);
    if (!note) return;
    const nextPinned = note.pinned ? 0 : 1;
    try {
      const res = await fetch(`/api/directions/notes/${encodeURIComponent(noteId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pinned: nextPinned })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      note.pinned = nextPinned;
      state.relatedNotes.sort((a, b) => (b.pinned - a.pinned) || (new Date(b.created_at) - new Date(a.created_at)));
      renderDirectionNotes();
    } catch (err) {
      console.error('[Pin Note Error]:', err);
    }
  }

  /**
   * Promote a Direction Note to Global Memo (Obsidian Cross-Domain Knowledge Base)
   */
  async function handlePromoteNoteToMemo(noteId) {
    try {
      const res = await fetch(`/api/directions/notes/${encodeURIComponent(noteId)}/promote-memo`, {
        method: 'POST'
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.success) {
        if (window.PulseUtils?.showToast) window.PulseUtils.showToast('已沉淀至全局闪念微记');
        if (window.MemosHub?.refresh) {
          window.MemosHub.refresh();
        }
      }
    } catch (err) {
      console.error('[Promote Note Error]:', err);
      if (window.PulseUtils?.showToast) window.PulseUtils.showToast('沉淀微记失败: ' + err.message, 'error');
    }
  }

  /**
   * Toggle Todo Inline Search Mode
   */
  function toggleTodoSearchMode(searching) {
    state.isTodoSearching = !!searching;
    if (els.trayTodoForm) els.trayTodoForm.classList.toggle('hidden', state.isTodoSearching);
    if (els.trayTodoSearchWrap) els.trayTodoSearchWrap.classList.toggle('hidden', !state.isTodoSearching);
    if (els.trayTodoSearchToggleBtn) {
      els.trayTodoSearchToggleBtn.classList.toggle('active', state.isTodoSearching);
      if (els.trayTodoSearchToggleText) {
        els.trayTodoSearchToggleText.textContent = state.isTodoSearching ? '新建待办' : '关联已有';
      }
    }
    if (state.isTodoSearching) {
      els.trayTodoSearchInput?.focus();
      searchAndRenderTrayTodos(els.trayTodoSearchInput?.value || '');
    } else {
      if (els.trayTodoSearchInput) els.trayTodoSearchInput.value = '';
      state.todoSearchQuery = '';
      renderCompanionTray();
    }
  }

  /**
   * Search and Render Todos directly inside Tray List
   */
  async function searchAndRenderTrayTodos(query) {
    if (!els.trayTodosList || !state.activeDirectionId) return;
    const cleanQ = (query || '').trim();

    els.trayTodosList.innerHTML = '<div class="loading-placeholder">正在检索全量待办...</div>';

    try {
      const res = await fetch(`/api/directions/${encodeURIComponent(state.activeDirectionId)}/search-items?type=todo&q=${encodeURIComponent(cleanQ)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const items = data.items || [];

      if (items.length === 0) {
        els.trayTodosList.innerHTML = `<div class="tray-empty-hint">未找到匹配 "${escapeHtml(cleanQ)}" 的待办</div>`;
        return;
      }

      const html = `
        <div class="tray-search-result-header">
          <span>🔍 候选待办 (${items.length} 条)</span>
          <span>点击右侧按钮挂载/解绑</span>
        </div>
        ${items.map(t => {
          const isLinked = !!t.isLinked;
          const domainLabel = t.domain === 'life' ? '🌿 生活' : '💼 工作';
          return `
            <div class="link-picker-item" data-id="${escapeHtml(t.id)}">
              <div class="link-picker-info">
                <div class="link-picker-header">
                  <span class="link-picker-title">${escapeHtml(t.title)}</span>
                  <span class="tray-domain-badge">${domainLabel}</span>
                  ${t.category ? `<span class="tray-category-tag">[${escapeHtml(t.category)}]</span>` : ''}
                </div>
                ${t.content_md ? `<div class="link-picker-subtext">${escapeHtml(t.content_md)}</div>` : ''}
              </div>
              <button type="button" class="btn link-picker-action-btn ${isLinked ? 'btn-linked' : 'btn-link'}" data-id="${escapeHtml(t.id)}" data-type="todo" data-linked="${isLinked ? 'true' : 'false'}">
                ${isLinked ? '✓ 已挂载' : '+ 挂载'}
              </button>
            </div>
          `;
        }).join('')}
      `;

      els.trayTodosList.innerHTML = html;

      // Attach button events
      els.trayTodosList.querySelectorAll('.link-picker-action-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const itemId = btn.dataset.id;
          const wasLinked = btn.dataset.linked === 'true';

          btn.disabled = true;
          try {
            if (wasLinked) {
              await handleUnlinkItem('todo', itemId);
              btn.dataset.linked = 'false';
              btn.className = 'btn link-picker-action-btn btn-link';
              btn.textContent = '+ 挂载';
            } else {
              await handleLinkItem('todo', itemId);
              btn.dataset.linked = 'true';
              btn.className = 'btn link-picker-action-btn btn-linked';
              btn.textContent = '✓ 已挂载';
            }
            if (els.trayTodosCount) {
              let disp = state.relatedTodos;
              if (state.trayDomainFilter && state.trayDomainFilter !== 'all') {
                disp = disp.filter(t => t.domain === state.trayDomainFilter);
              }
              els.trayTodosCount.textContent = String(disp.length);
            }
          } catch (err) {
            console.error(err);
          } finally {
            btn.disabled = false;
          }
        });
      });
    } catch (err) {
      console.error('[DirectionsHub] Search tray todos failed:', err);
      els.trayTodosList.innerHTML = `<div class="tray-empty-hint" style="color: var(--accent-red);">检索失败: ${escapeHtml(err.message)}</div>`;
    }
  }

  /**
   * Search and Render Memos directly inside Tray List
   */
  async function searchAndRenderTrayMemos(query) {
    if (!els.trayMemosList || !state.activeDirectionId) return;
    const cleanQ = (query || '').trim();
    if (!cleanQ) {
      renderCompanionTray();
      return;
    }

    els.trayMemosList.innerHTML = '<div class="loading-placeholder">正在检索全量微记...</div>';

    try {
      const res = await fetch(`/api/directions/${encodeURIComponent(state.activeDirectionId)}/search-items?type=memo&q=${encodeURIComponent(cleanQ)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const items = data.items || [];

      if (items.length === 0) {
        if (els.trayMemoStatusHint) els.trayMemoStatusHint.textContent = '无匹配结果';
        els.trayMemosList.innerHTML = `<div class="tray-empty-hint">未找到匹配 "${escapeHtml(cleanQ)}" 的微记</div>`;
        return;
      }

      if (els.trayMemoStatusHint) {
        els.trayMemoStatusHint.textContent = `检索结果 (${items.length} 条)`;
      }

      const html = `
        <div class="tray-search-result-header">
          <span>🔍 搜索结果 (${items.length} 条)</span>
          <span>点击右侧按钮挂载/解绑</span>
        </div>
        ${items.map(m => {
          const isLinked = !!m.isLinked;
          const dateStr = formatFriendlyTime(m.updated_at || m.created_at);
          return `
            <div class="link-picker-item" data-id="${escapeHtml(m.id)}">
              <div class="link-picker-info">
                <div class="link-picker-header">
                  <span class="tray-memo-category">${escapeHtml(m.category || '微记')}</span>
                  <span class="tray-memo-time">${escapeHtml(dateStr)}</span>
                  ${(m.tags || []).slice(0, 2).map(t => `<span class="direction-tag-pill">#${escapeHtml(t)}</span>`).join('')}
                </div>
                <div class="link-picker-subtext">${escapeHtml(m.content || '')}</div>
              </div>
              <button type="button" class="btn link-picker-action-btn ${isLinked ? 'btn-linked' : 'btn-link'}" data-id="${escapeHtml(m.id)}" data-type="memo" data-linked="${isLinked ? 'true' : 'false'}">
                ${isLinked ? '✓ 已挂载' : '+ 挂载'}
              </button>
            </div>
          `;
        }).join('')}
      `;

      els.trayMemosList.innerHTML = html;

      // Attach button events
      els.trayMemosList.querySelectorAll('.link-picker-action-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const itemId = btn.dataset.id;
          const wasLinked = btn.dataset.linked === 'true';

          btn.disabled = true;
          try {
            if (wasLinked) {
              await handleUnlinkItem('memo', itemId);
              btn.dataset.linked = 'false';
              btn.className = 'btn link-picker-action-btn btn-link';
              btn.textContent = '+ 挂载';
            } else {
              await handleLinkItem('memo', itemId);
              btn.dataset.linked = 'true';
              btn.className = 'btn link-picker-action-btn btn-linked';
              btn.textContent = '✓ 已挂载';
            }
            if (els.trayMemosCount) {
              els.trayMemosCount.textContent = String(state.relatedMemos.length);
            }
          } catch (err) {
            console.error(err);
          } finally {
            btn.disabled = false;
          }
        });
      });
    } catch (err) {
      console.error('[DirectionsHub] Search tray memos failed:', err);
      els.trayMemosList.innerHTML = `<div class="tray-empty-hint" style="color: var(--accent-red);">检索失败: ${escapeHtml(err.message)}</div>`;
    }
  }

  /**
   * Update Todo Status
   */
  async function updateTodoItemStatus(todoId, status) {
    try {
      const res = await fetch(`/api/todos/${encodeURIComponent(todoId)}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      
      // Update local state item
      const item = state.relatedTodos.find(t => t.id === todoId);
      if (item) {
        item.status = status;
      }
      renderCompanionTray();

      // Refresh global badge if TodosHub is available
      if (window.TodosHub?.refresh) {
        window.TodosHub.refresh();
      }
      if (window.updateNavTodoBadges) {
        window.updateNavTodoBadges();
      }
    } catch (err) {
      console.error('[DirectionsHub] Update todo status failed:', err);
    }
  }

  /**
   * Quick Add Todo under active Direction (respecting selected domain work / life)
   */
  async function handleQuickAddTodo(e) {
    e.preventDefault();

    const input = els.trayTodoInput;
    const title = (input?.value || '').trim();
    if (!title) return;

    try {
      if (!state.activeDirectionId) return;
      const res = await fetch(`/api/directions/${encodeURIComponent(state.activeDirectionId)}/todos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          priority: 'p1',
          document_id: state.activeDocId
        })
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      if (data.success && data.todo) {
        state.relatedTodos.unshift({ ...data.todo, isExplicitlyLinked: true });
        renderCompanionTray();
        input.value = '';

        if (window.TodosHub?.refresh) {
          window.TodosHub.refresh();
        }
        if (window.updateNavTodoBadges) {
          window.updateNavTodoBadges();
        }
      }
    } catch (err) {
      console.error('[DirectionsHub] Quick add todo failed:', err);
      alert('添加待办失败: ' + err.message);
    }
  }

  /**
   * Explicitly Unlink an Item (Todo or Memo) from Current Direction
   */
  async function handleUnlinkItem(type, itemId) {
    if (!state.activeDirectionId || !itemId) return;
    try {
      const res = await fetch(`/api/directions/${encodeURIComponent(state.activeDirectionId)}/unlink`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, itemId })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.success) {
        state.relatedTodos = data.relatedTodos || [];
        state.relatedMemos = data.relatedMemos || [];
        renderCompanionTray();
      }
    } catch (err) {
      console.error('[DirectionsHub] Unlink failed:', err);
      alert('解除关联失败: ' + err.message);
    }
  }

  /**
   * Explicitly Link an Item (Todo or Memo) to Current Direction
   */
  async function handleLinkItem(type, itemId) {
    if (!state.activeDirectionId || !itemId) return;
    try {
      const res = await fetch(`/api/directions/${encodeURIComponent(state.activeDirectionId)}/link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, itemId })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.success) {
        state.relatedTodos = data.relatedTodos || [];
        state.relatedMemos = data.relatedMemos || [];
        renderCompanionTray();
      }
    } catch (err) {
      console.error('[DirectionsHub] Link failed:', err);
      alert('关联失败: ' + err.message);
    }
  }

  /**
   * Open Universal Link Picker Modal (search & link existing Todos or Memos)
   */
  async function openLinkPicker(type = 'todo') {
    if (!state.activeDirectionId || !els.linkPickerModal) return;
    state.linkPickerType = type;

    if (els.linkPickerTitle) {
      els.linkPickerTitle.textContent = type === 'todo' ? '🎯 搜索并关联已有待办' : '💡 搜索并关联已有闪念微记';
    }
    if (els.linkPickerSearch) {
      els.linkPickerSearch.value = '';
      els.linkPickerSearch.placeholder = type === 'todo'
        ? '输入待办标题、分类或 Markdown 正文实时筛选...'
        : '输入微记内容或标签进行实时筛选...';
    }

    els.linkPickerModal.classList.remove('hidden');
    if (els.linkPickerSearch) els.linkPickerSearch.focus();
    await fetchAndRenderLinkPickerItems('');
  }

  /**
   * Fetch and render search candidates in Link Picker
   */
  async function fetchAndRenderLinkPickerItems(query = '') {
    if (!els.linkPickerList || !state.activeDirectionId) return;
    els.linkPickerList.innerHTML = '<div class="loading-placeholder">正在检索全量条目...</div>';

    try {
      const res = await fetch(`/api/directions/${encodeURIComponent(state.activeDirectionId)}/search-items?type=${state.linkPickerType}&q=${encodeURIComponent(query)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      renderLinkPickerList(data.items || []);
    } catch (err) {
      console.error('[DirectionsHub] Search items failed:', err);
      els.linkPickerList.innerHTML = `<div class="tray-empty-hint" style="color: var(--accent-red);">检索失败: ${escapeHtml(err.message)}</div>`;
    }
  }

  /**
   * Render item list inside Link Picker Modal
   */
  function renderLinkPickerList(items) {
    if (!els.linkPickerList) return;
    if (items.length === 0) {
      els.linkPickerList.innerHTML = '<div class="tray-empty-hint">未找到匹配条目</div>';
      return;
    }

    const isTodo = state.linkPickerType === 'todo';
    const html = items.map(item => {
      const isLinked = !!item.isLinked;
      const title = isTodo ? item.title : (item.content || '').slice(0, 100);
      const sub = isTodo ? (item.content_md || '') : '';
      const cat = item.category || (isTodo ? '待办' : '微记');
      const domainLabel = isTodo ? (item.domain === 'life' ? '🌿 生活' : '💼 工作') : '';
      const tags = item.tags || [];

      return `
        <div class="link-picker-item" data-id="${escapeHtml(item.id)}">
          <div class="link-picker-info">
            <div class="link-picker-header">
              <span class="link-picker-title">${escapeHtml(title)}</span>
              ${domainLabel ? `<span class="tray-domain-badge">${domainLabel}</span>` : ''}
              <span class="tray-category-tag">[${escapeHtml(cat)}]</span>
              ${tags.slice(0, 2).map(t => `<span class="direction-tag-pill">#${escapeHtml(t)}</span>`).join('')}
            </div>
            ${sub ? `<div class="link-picker-subtext">${escapeHtml(sub)}</div>` : ''}
          </div>
          <button type="button" class="btn link-picker-action-btn ${isLinked ? 'btn-linked' : 'btn-link'}" data-id="${escapeHtml(item.id)}" data-linked="${isLinked ? 'true' : 'false'}">
            ${isLinked ? '✓ 已关联 (点击解绑)' : '+ 关联至此方向'}
          </button>
        </div>
      `;
    }).join('');

    els.linkPickerList.innerHTML = html;

    // Attach toggle link events
    els.linkPickerList.querySelectorAll('.link-picker-action-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const itemId = btn.dataset.id;
        const wasLinked = btn.dataset.linked === 'true';

        btn.disabled = true;
        btn.textContent = wasLinked ? '正在解绑...' : '正在关联...';

        try {
          if (wasLinked) {
            await handleUnlinkItem(state.linkPickerType, itemId);
            btn.dataset.linked = 'false';
            btn.className = 'btn link-picker-action-btn btn-link';
            btn.textContent = '+ 关联至此方向';
          } else {
            await handleLinkItem(state.linkPickerType, itemId);
            btn.dataset.linked = 'true';
            btn.className = 'btn link-picker-action-btn btn-linked';
            btn.textContent = '✓ 已关联 (点击解绑)';
          }
        } catch (err) {
          console.error(err);
        } finally {
          btn.disabled = false;
        }
      });
    });
  }

  /**
   * Handle Insert Todo Card (selection extraction or picker selection)
   */
  async function handleInsertTodoCard() {
    if (!state.activeDirectionId) return;

    let rawSelected = '';
    if (state.cmView) {
      const sel = state.cmView.state.selection.main;
      rawSelected = state.cmView.state.sliceDoc(sel.from, sel.to).trim();
    } else if (els.markdownEditor) {
      const start = els.markdownEditor.selectionStart;
      const end = els.markdownEditor.selectionEnd;
      rawSelected = els.markdownEditor.value.substring(start, end).trim();
    }

    if (!rawSelected) {
      // No text selected: open todo picker modal to choose existing todo
      openTodoPicker();
      return;
    }

    // Clean markdown symbols from selected text for the title
    const cleanTitle = rawSelected
      .replace(/^[#*->\s\d.]+/g, '')
      .replace(/\[[ xX]\]/g, '')
      .trim();

    const finalTitle = cleanTitle.slice(0, 120);

    setAutosaveStatus('saving', '正在生成待办卡片...');

    try {
      const res = await fetch(`/api/directions/${encodeURIComponent(state.activeDirectionId)}/todos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: finalTitle,
          content_md: rawSelected,
          domain: state.quickAddDomain || 'work',
          priority: 'p1',
          document_id: state.activeDocId
        })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      if (data.success && data.todo) {
        state.relatedTodos.unshift({ ...data.todo, isExplicitlyLinked: true });
        renderCompanionTray();

        // Insert card into editor replacing selection
        insertTodoCardIntoEditor(data.todo);

        setAutosaveStatus('saved', '已生成待办卡片');
        setTimeout(() => setAutosaveStatus('saved', '已保存至本地'), 2500);

        if (window.TodosHub?.refresh) window.TodosHub.refresh();
        if (window.updateNavTodoBadges) window.updateNavTodoBadges();
      }
    } catch (err) {
      console.error('[DirectionsHub] Extract todo card failed:', err);
      setAutosaveStatus('error', '生成失败');
    }
  }

  // Alias for backward compatibility
  const handleExtractTodoFromSelection = handleInsertTodoCard;

  /**
   * Insert Todo Card syntax into Editor
   */
  function insertTodoCardIntoEditor(todo, selStart, selEnd) {
    const cleanTitle = (todo.title || '待办事项').replace(/\n+/g, ' ').trim();
    const cardSyntax = `\n\n:::todo id="${todo.id}" title="${cleanTitle}" priority="${todo.priority || 'p1'}" domain="${todo.domain || 'work'}" status="${todo.status || 'todo'}" category="${todo.category || ''}"\n:::\n\n`;

    if (state.cmView) {
      const view = state.cmView;
      const sel = view.state.selection.main;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: cardSyntax },
        selection: { anchor: sel.from + cardSyntax.length }
      });
      view.focus();
    } else if (els.markdownEditor) {
      const start = (typeof selStart === 'number') ? selStart : els.markdownEditor.selectionStart;
      const end = (typeof selEnd === 'number') ? selEnd : els.markdownEditor.selectionEnd;
      const val = els.markdownEditor.value;
      els.markdownEditor.value = val.substring(0, start) + cardSyntax + val.substring(end);
      els.markdownEditor.selectionStart = els.markdownEditor.selectionEnd = start + cardSyntax.length;
      els.markdownEditor.focus();
    }

    scheduleAutoSave();
  }

  /**
   * Helper: Focus Editor at specific line index
   */
  function focusEditorAtLine(lineIdx) {
    if (state.cmView) {
      const doc = state.cmView.state.doc;
      const targetLineNum = Math.min(doc.lines, Math.max(1, (lineIdx || 0) + 1));
      const line = doc.line(targetLineNum);
      state.cmView.dispatch({
        selection: { anchor: line.from },
        scrollIntoView: true
      });
      state.cmView.focus();
      return;
    }
    const editor = els.markdownEditor;
    if (!editor) return;
    const lines = (editor.value || '').split('\n');
    let pos = 0;
    for (let i = 0; i < Math.min(lineIdx, lines.length); i++) {
      pos += lines[i].length + 1;
    }
    editor.focus();
    editor.setSelectionRange(pos, pos);
    const totalLines = Math.max(1, lines.length);
    editor.scrollTop = Math.max(0, (lineIdx / totalLines) * editor.scrollHeight - (editor.clientHeight / 3));
  }

  /**
   * Upload Image Files and Insert Markdown into CodeMirror 6 Editor
   */
  async function handleUploadDirectionImages(files, insertPos = null) {
    if (!files || files.length === 0) return;
    const validFiles = Array.from(files).filter(f => f.type && f.type.startsWith('image/'));
    if (validFiles.length === 0) {
      if (window.showToast) window.showToast('请选择或粘贴图片文件');
      return;
    }

    for (const file of validFiles) {
      const placeholder = `\n![正在上传图片: ${file.name || 'image.png'}...]()\n`;

      if (state.cmView) {
        const view = state.cmView;
        const targetFrom = (typeof insertPos === 'number' && insertPos >= 0 && insertPos <= view.state.doc.length)
          ? insertPos
          : view.state.selection.main.from;

        view.dispatch({
          changes: { from: targetFrom, insert: placeholder },
          selection: { anchor: targetFrom + placeholder.length }
        });
      } else if (els.markdownEditor) {
        insertTextAtEditorCursor(els.markdownEditor, placeholder);
      }

      setAutosaveStatus('saving', '正在上传图片...');

      try {
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });

        let uploadRes = null;
        try {
          const r = await fetch('/api/directions/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              dataUrl,
              filename: file.name || 'direction_image.png'
            })
          });
          if (r.ok) uploadRes = await r.json();
        } catch (e) {
          console.warn('[Direction Upload] Endpoint fallback to todos:', e);
        }

        if (!uploadRes || !uploadRes.success) {
          try {
            const r2 = await fetch('/api/todos/upload', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ dataUrl, filename: file.name || 'direction_image.png' })
            });
            if (r2.ok) uploadRes = await r2.json();
          } catch (e2) {}
        }

        if (!uploadRes || !uploadRes.success) {
          throw new Error(uploadRes?.error || '图片上传未成功');
        }

        const fileUrl = uploadRes.url;
        const realMd = `\n![${file.name || '图片'}](${fileUrl})\n\n`;

        if (state.cmView) {
          const view = state.cmView;
          const curDoc = view.state.doc.toString();
          const phIdx = curDoc.indexOf(placeholder);
          if (phIdx !== -1) {
            view.dispatch({
              changes: { from: phIdx, to: phIdx + placeholder.length, insert: realMd },
              // Place cursor after the image line on the empty line so the image card renders immediately!
              selection: { anchor: phIdx + realMd.length }
            });
          }
        } else if (els.markdownEditor) {
          els.markdownEditor.value = els.markdownEditor.value.replace(placeholder, realMd);
          els.markdownEditor.dispatchEvent(new Event('input', { bubbles: true }));
        }

        await performAutoSave();
        if (window.showToast) window.showToast('🖼️ 图片已就地呈现！');
      } catch (err) {
        console.error('[Direction Upload Error]:', err);
        const failText = `\n(⚠️ 图片上传失败: ${err.message})\n`;
        if (state.cmView) {
          const view = state.cmView;
          const curDoc = view.state.doc.toString();
          const phIdx = curDoc.indexOf(placeholder);
          if (phIdx !== -1) {
            view.dispatch({
              changes: { from: phIdx, to: phIdx + placeholder.length, insert: failText }
            });
          }
        } else if (els.markdownEditor) {
          els.markdownEditor.value = els.markdownEditor.value.replace(placeholder, failText);
          els.markdownEditor.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (window.showToast) window.showToast('图片上传失败: ' + err.message);
      }
    }
  }

  function insertTextAtEditorCursor(textarea, text) {
    if (!textarea) return;
    const start = (typeof textarea.selectionStart === 'number' && textarea.selectionStart >= 0)
      ? textarea.selectionStart
      : textarea.value.length;
    const end = (typeof textarea.selectionEnd === 'number' && textarea.selectionEnd >= 0)
      ? textarea.selectionEnd
      : textarea.value.length;
    const before = textarea.value.substring(0, start);
    const after = textarea.value.substring(end);
    textarea.value = before + text + after;
    textarea.selectionStart = textarea.selectionEnd = start + text.length;
  }

  /**
   * Open Todo Picker Modal
   */
  async function openTodoPicker() {
    if (!els.todoPickerModal) return;
    els.todoPickerModal.classList.remove('hidden');
    if (els.todoPickerSearch) {
      els.todoPickerSearch.value = '';
      els.todoPickerSearch.focus();
    }

    try {
      const res = await fetch('/api/todos?limit=50');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.cachedTodosForPicker = data.todos || [];
      renderTodoPickerList(state.cachedTodosForPicker);
    } catch (err) {
      if (els.todoPickerList) {
        els.todoPickerList.innerHTML = `<div class="loading-placeholder" style="color: var(--accent-red);">载入待办失败: ${escapeHtml(err.message)}</div>`;
      }
    }
  }

  /**
   * Render Todo Picker List
   */
  function renderTodoPickerList(todos) {
    if (!els.todoPickerList) return;

    if (todos.length === 0) {
      els.todoPickerList.innerHTML = '<div class="tray-empty-hint">未找到匹配的待办事项</div>';
      return;
    }

    const html = todos.map(t => {
      const isDone = t.status === 'done';
      const p = t.priority || 'p1';
      const domainLabel = t.domain === 'life' ? '🌿 生活' : '💼 工作';
      return `
        <div class="tray-todo-item ${isDone ? 'done' : ''}" data-id="${escapeHtml(t.id)}" style="background: rgba(255,255,255,0.04); cursor: pointer;" title="点击作为卡片插入正文">
          <div class="tray-todo-body" style="pointer-events: none;">
            <span class="tray-todo-title">${escapeHtml(t.title)}</span>
            <div class="tray-todo-meta">
              <span class="tray-priority-badge tray-priority-${p}">${p.toUpperCase()}</span>
              <span class="tray-domain-badge">${domainLabel}</span>
              ${t.category ? `<span class="tray-category-tag">[${escapeHtml(t.category)}]</span>` : ''}
              <span class="tray-bar-hint" style="font-size: 0.65rem; color: #a5b4fc;">点击插入卡片 ↵</span>
            </div>
          </div>
        </div>
      `;
    }).join('');

    els.todoPickerList.innerHTML = html;

    els.todoPickerList.querySelectorAll('.tray-todo-item').forEach(item => {
      item.addEventListener('click', () => {
        const id = item.dataset.id;
        const todo = state.cachedTodosForPicker.find(t => t.id === id);
        if (todo) {
          insertTodoCardIntoEditor(todo);
          const alreadyLinked = state.relatedTodos.some(t => t.id === todo.id);
          if (!alreadyLinked && state.activeDirectionId) {
            handleLinkItem('todo', todo.id);
          }
        }
        els.todoPickerModal.classList.add('hidden');
      });
    });
  }

  /**
   * Update Word Count & Metrics
   */
  function updateEditorMetrics() {
    const text = getEditorContent();
    const cleanText = text.replace(/\s+/g, '');
    const count = cleanText.length;
    if (els.wordCount) els.wordCount.textContent = `${count} 字`;
    if (els.updatedTime && state.activeDirection) {
      els.updatedTime.textContent = formatFriendlyTime(state.activeDirection.updated_at);
    }
  }

  /**
   * Render Live Markdown Preview & Bind Interactive Card Listeners
   */
  function renderMarkdownPreview() {
    if (!els.markdownPreview) return;
    const text = els.markdownEditor?.value || '';
    if (!text.trim()) {
      els.markdownPreview.innerHTML = `
        <div class="directions-preview-empty" title="点击开始编写 Markdown 战略纲领 (Esc 退出)">
          <div class="empty-icon">🧭</div>
          <div class="empty-title">当前战略方向暂无正文内容</div>
          <div class="empty-desc">点击此处直接进入沉浸编辑 · 支持 Markdown、代码块、任务清单及卡片插入</div>
          <div class="empty-tip">💡 按 Esc 或点击上方模式按钮可随时返回预览模式</div>
        </div>
      `;
      return;
    }
    els.markdownPreview.innerHTML = renderMarkdown(text);

    // Bind interactive checkbox toggles on embedded todo cards
    els.markdownPreview.querySelectorAll('.embed-todo-checkbox').forEach(cb => {
      cb.addEventListener('change', async (e) => {
        const todoId = cb.dataset.id;
        const newStatus = cb.checked ? 'done' : 'todo';
        if (todoId) {
          await updateTodoItemStatus(todoId, newStatus);
        }

        // Live visual update on the card itself
        const card = cb.closest('.embed-todo-card');
        if (card) {
          card.classList.toggle('done', cb.checked);
          const titleEl = card.querySelector('.embed-todo-title');
          if (titleEl) titleEl.classList.toggle('title-done', cb.checked);
          const statusBadge = card.querySelector('.embed-card-status-badge');
          if (statusBadge) {
            statusBadge.className = `embed-card-status-badge ${cb.checked ? 'status-done' : 'status-pending'}`;
            statusBadge.textContent = cb.checked ? '✓ 已闭环' : '⚡ 推进中';
          }
        }
      });
    });

    // Bind jump buttons on embedded memo cards
    els.markdownPreview.querySelectorAll('.embed-card-jump-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const memoId = btn.dataset.memoId;
        if (memoId && window.switchView) {
          window.switchView('memos');
          if (window.MemosHub?.focusMemo) {
            window.MemosHub.focusMemo(memoId);
          }
        }
      });
    });
  }

  /**
   * Update Pin UI button on Main Stage
   */
  function updatePinUI(isPinned) {
    if (!els.pinToggleBtn) return;
    if (isPinned) {
      els.pinToggleBtn.classList.add('active', 'pinned');
      if (els.pinText) els.pinText.textContent = '已置顶';
      els.pinToggleBtn.title = '点击取消置顶';
    } else {
      els.pinToggleBtn.classList.remove('active', 'pinned');
      if (els.pinText) els.pinText.textContent = '置顶';
      els.pinToggleBtn.title = '点击置顶此战略方向';
    }
  }

  /**
   * Toggle Pin Status for a Direction
   */
  async function togglePinDirection(id, nextPinned) {
    if (!id) return;
    try {
      setAutosaveStatus('saving', nextPinned ? '正在置顶...' : '正在取消置顶...');
      const res = await fetch(`/api/directions/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pinned: nextPinned ? 1 : 0 })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      // Update local state if it's the active direction
      if (state.activeDirectionId === id && state.activeDirection) {
        state.activeDirection.pinned = nextPinned ? 1 : 0;
        updatePinUI(state.activeDirection.pinned);
      }
      // Reload list to respect order (pinned items float to top)
      await loadDirections(state.activeDirectionId);
      setAutosaveStatus('saved', nextPinned ? '已成功置顶' : '已取消置顶');
    } catch (err) {
      console.error('[DirectionsHub] Toggle pin failed:', err);
      setAutosaveStatus('error', '操作置顶失败');
    }
  }

  /**
   * Set View Mode for Main Stage (Unified CodeMirror 6 Live Preview)
   */
  function setViewMode(mode) {
    state.viewMode = 'live';
    state.isPreviewMode = false;
  }

  /**
   * Toggle between Editor and Live Preview
   */
  function togglePreviewMode() {
    // Single canvas live preview
  }

  /**
   * Switch Companion Tray Tab ('todos' | 'notes') - Strict Two-Tab Mode
   */
  function switchTrayTab(tabName) {
    state.activeTrayTab = tabName === 'notes' ? 'notes' : 'todos';
    els.trayTabTodos?.classList.toggle('active', state.activeTrayTab === 'todos');
    els.trayTabNotes?.classList.toggle('active', state.activeTrayTab === 'notes');

    els.trayPanelTodos?.classList.toggle('hidden', state.activeTrayTab !== 'todos');
    els.trayPanelNotes?.classList.toggle('hidden', state.activeTrayTab !== 'notes');
  }

  /**
   * Set Autosave Status Indicator
   */
  function setAutosaveStatus(status, text) {
    if (!els.autosaveIndicator) return;
    els.autosaveIndicator.className = `autosave-indicator ${status}`;
    if (els.autosaveText) els.autosaveText.textContent = text;
  }

  /**
   * Debounced Auto-Save for Document content and title
   */
  function scheduleAutoSave() {
    if (!state.activeDirectionId || !state.activeDocId) return;

    setAutosaveStatus('saving', '正在保存...');
    updateEditorMetrics();

    if (state.saveTimer) {
      clearTimeout(state.saveTimer);
    }

    state.saveTimer = setTimeout(async () => {
      await performAutoSave();
    }, 600);
  }

  /**
   * Execute Auto-Save PATCH for current document
   */
  async function performAutoSave() {
    if (!state.activeDirectionId || !state.activeDocId) return;

    const title = (els.titleInput?.value || '').trim();
    const content_md = getEditorContent();

    if (!title) {
      setAutosaveStatus('error', '文档标题不能为空');
      return;
    }

    try {
      const res = await fetch(`/api/directions/documents/${encodeURIComponent(state.activeDocId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, content_md })
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      if (data.success && data.document) {
        state.activeDocument = data.document;

        // Also update direction in local state array
        const docIdx = state.documents.findIndex(d => d.id === state.activeDocId);
        if (docIdx !== -1) {
          state.documents[docIdx] = { ...state.documents[docIdx], ...data.document };
        }

        // Dynamically update Tier 2 document list item
        const docItem = els.docsList?.querySelector(`.channel-doc-item[data-id="${state.activeDocId}"]`);
        if (docItem) {
          const nameEl = docItem.querySelector('.doc-item-name');
          if (nameEl) nameEl.textContent = data.document.title;
        }

        setAutosaveStatus('saved', '已保存至本地');
      }
    } catch (err) {
      console.error('[DirectionsHub] Document Auto-save error:', err);
      setAutosaveStatus('error', '保存失败: ' + err.message);
    }
  }

  /**
   * Debounced Auto-Save for Strategic Direction summary
   */
  function scheduleDirectionSummarySave() {
    if (!state.activeDirectionId) return;

    if (state.dirSaveTimer) {
      clearTimeout(state.dirSaveTimer);
    }

    state.dirSaveTimer = setTimeout(async () => {
      const summary = (els.summaryInput?.value || '').trim();
      try {
        const res = await fetch(`/api/directions/${encodeURIComponent(state.activeDirectionId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ summary })
        });
        if (res.ok) {
          const data = await res.json();
          if (data.success && data.direction) {
            state.activeDirection = data.direction;
            if (els.channelDirectionSummary) {
              els.channelDirectionSummary.textContent = data.direction.summary || 'Living Strategic Blueprint';
            }
          }
        }
      } catch (err) {
        console.error('[DirectionsHub] Summary auto-save error:', err);
      }
    }, 500);
  }

  /**
   * Bind Obsidian-grade keyboard shortcuts to editor
   */
  function bindEditorKeyErgonomics(editor) {
    if (!editor) return;

    if (window.PulseUtils?.bindMarkdownEditorKeys) {
      window.PulseUtils.bindMarkdownEditorKeys(editor);
    }

    editor.addEventListener('keydown', (e) => {
      // Escape: Exit edit mode back to preview
      if (e.key === 'Escape') {
        e.preventDefault();
        scheduleAutoSave();
        setViewMode('preview');
        return;
      }

      // Ctrl+S / Cmd+S: Quick save and return to preview
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        performAutoSave();
        setViewMode('preview');
        return;
      }
    });
  }

  /**
   * Open Memo Picker Modal
   */
  async function openMemoPicker() {
    if (!els.memoPickerModal) return;
    els.memoPickerModal.classList.remove('hidden');
    if (els.memoPickerSearch) {
      els.memoPickerSearch.value = '';
      els.memoPickerSearch.focus();
    }

    try {
      const res = await fetch('/api/memos?limit=40');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.cachedMemosForPicker = data.memos || [];
      renderMemoPickerList(state.cachedMemosForPicker);
    } catch (err) {
      if (els.memoPickerList) {
        els.memoPickerList.innerHTML = `<div class="loading-placeholder" style="color: var(--accent-red);">载入微记失败: ${escapeHtml(err.message)}</div>`;
      }
    }
  }

  /**
   * Render Memo Picker List
   */
  function renderMemoPickerList(memos) {
    if (!els.memoPickerList) return;

    if (memos.length === 0) {
      els.memoPickerList.innerHTML = '<div class="tray-empty-hint">未找到匹配的闪念微记</div>';
      return;
    }

    const html = memos.map(m => `
      <div class="tray-memo-item" data-id="${escapeHtml(m.id)}" style="background: rgba(255,255,255,0.04);">
        <div class="tray-memo-header">
          <span class="tray-memo-category">${escapeHtml(m.category || '微记')}</span>
          <span class="tray-memo-time">${escapeHtml(formatFriendlyTime(m.updated_at || m.created_at))}</span>
        </div>
        <div class="tray-memo-content">${escapeHtml(m.content)}</div>
      </div>
    `).join('');

    els.memoPickerList.innerHTML = html;

    // Attach click to insert memo card
    els.memoPickerList.querySelectorAll('.tray-memo-item').forEach(item => {
      item.addEventListener('click', () => {
        const id = item.dataset.id;
        const memo = state.cachedMemosForPicker.find(m => m.id === id);
        if (memo) {
          insertMemoCardIntoEditor(memo);
        }
        els.memoPickerModal.classList.add('hidden');
      });
    });
  }

  /**
   * Insert Memo Card syntax into Editor
   */
  function insertMemoCardIntoEditor(memo) {
    const cleanContent = (memo.content || '').replace(/\r/g, '').trim();
    const timeStr = formatFriendlyTime(memo.updated_at || memo.created_at);
    const cardSyntax = `\n\n:::memo id="${memo.id}" category="${memo.category || '微记'}" time="${timeStr}"\n${cleanContent}\n:::\n\n`;

    if (state.cmView) {
      const view = state.cmView;
      const sel = view.state.selection.main;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: cardSyntax },
        selection: { anchor: sel.from + cardSyntax.length }
      });
      view.focus();
    } else if (els.markdownEditor) {
      insertTextAtEditorCursor(els.markdownEditor, cardSyntax);
    }

    // Auto-link to active direction if not already linked
    const alreadyLinked = state.relatedMemos.some(m => m.id === memo.id);
    if (!alreadyLinked && state.activeDirectionId) {
      handleLinkItem('memo', memo.id);
    }

    scheduleAutoSave();
  }

  // Alias for backward compatibility
  const insertMemoReferenceIntoEditor = insertMemoCardIntoEditor;

  /**
   * Open Create Direction Modal
   */
  function openCreateDirectionModal() {
    if (!els.directionModal) return;
    if (els.modalTitle) els.modalTitle.value = '';
    if (els.modalIcon) els.modalIcon.value = '🧭';
    if (els.modalSummary) els.modalSummary.value = '';
    if (els.modalTags) els.modalTags.value = '';
    if (els.modalPinned) els.modalPinned.checked = false;

    els.directionModal.classList.remove('hidden');
    els.modalTitle?.focus();
  }

  /**
   * Submit Create Direction Form
   */
  async function submitCreateDirection() {
    const title = (els.modalTitle?.value || '').trim();
    if (!title) {
      alert('请输入战略方向标题');
      els.modalTitle?.focus();
      return;
    }

    const icon = (els.modalIcon?.value || '🧭').trim();
    const summary = (els.modalSummary?.value || '').trim();
    const rawTags = (els.modalTags?.value || '').split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean);
    const pinned = els.modalPinned?.checked ? 1 : 0;

    try {
      const res = await fetch('/api/directions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          icon,
          summary,
          tags: rawTags,
          pinned
        })
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      if (data.success && data.direction) {
        els.directionModal.classList.add('hidden');
        await loadDirections(data.direction.id);

        if (window.updateNavTodoBadges) {
          window.updateNavTodoBadges();
        }
      }
    } catch (err) {
      console.error('[DirectionsHub] Create direction failed:', err);
      alert('创建战略方向失败: ' + err.message);
    }
  }

  /**
   * Delete Active Direction
   */
  async function handleDeleteDirection(targetId = null) {
    const id = (typeof targetId === 'string' && targetId) ? targetId : state.activeDirectionId;
    if (!id) return;

    let targetTitle = '';
    if (state.activeDirection && state.activeDirection.id === id) {
      targetTitle = state.activeDirection.title;
    } else {
      const found = state.directions.find(d => d.id === id);
      targetTitle = found?.title || '此战略方向';
    }

    const confirmed = confirm(`确定要删除战略方向 “${targetTitle}” 吗？\n\n关联的行动待办和闪念微记将完好保留。`);
    if (!confirmed) return;

    try {
      setAutosaveStatus('saving', '正在删除战略方向...');
      const res = await fetch(`/api/directions/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      if (state.activeDirectionId === id) {
        state.activeDirectionId = null;
        state.activeDirection = null;
      }
      await loadDirections();
      setAutosaveStatus('saved', '战略方向已删除');

      if (window.updateNavTodoBadges) {
        window.updateNavTodoBadges();
      }
    } catch (err) {
      console.error('[DirectionsHub] Delete direction failed:', err);
      alert('删除战略方向失败: ' + err.message);
    }
  }

  /**
   * Render Empty State
   */
  function renderEmptyState() {
    if (els.pinToggleBtn) els.pinToggleBtn.classList.add('hidden');
    if (els.deleteBtn) els.deleteBtn.classList.add('hidden');
    if (els.addDocBtn) els.addDocBtn.classList.add('hidden');
    if (els.titleInput) els.titleInput.value = '';
    if (els.summaryInput) els.summaryInput.value = '';
    setEditorContent('');
    if (els.wordCount) els.wordCount.textContent = '0 字';
    if (els.updatedTime) els.updatedTime.textContent = '--';
    if (els.trayTodosList) els.trayTodosList.innerHTML = '<div class="tray-empty-hint">暂无关联待办</div>';
    if (els.trayMemosList) els.trayMemosList.innerHTML = '<div class="tray-empty-hint">暂无关联微记</div>';
    setAutosaveStatus('saved', '暂无方向');
  }

  /**
   * Event Listeners Registration
   */
  function bindEvents() {
    // Tier 1: Discord Icon Rail Events
    els.createBtn?.addEventListener('click', openCreateDirectionModal);

    // Tier 2: Channel & Document Events
    els.addDocBtn?.addEventListener('click', handleCreateDocument);
    els.pinToggleBtn?.addEventListener('click', () => {
      if (!state.activeDirectionId || !state.activeDirection) return;
      const nextPinned = state.activeDirection.pinned ? 0 : 1;
      togglePinDirection(state.activeDirectionId, nextPinned);
    });
    els.deleteBtn?.addEventListener('click', () => handleDeleteDirection());

    // Main Stage: Document Title & Direction Summary Auto-Save
    els.titleInput?.addEventListener('input', scheduleAutoSave);
    els.summaryInput?.addEventListener('input', scheduleDirectionSummarySave);
    els.markdownEditor?.addEventListener('input', () => {
      scheduleAutoSave();
      if (state.viewMode === 'split' || state.viewMode === 'preview') renderMarkdownPreview();
    });

    // Editor Ergonomics
    bindEditorKeyErgonomics(els.markdownEditor);

    // Preview Panel Interactions
    els.markdownPreview?.addEventListener('click', (e) => {
      // 1. Lightbox for images
      const imgCard = e.target.closest('.todo-md-img-card, .direction-img-card');
      const imgEl = e.target.tagName === 'IMG' ? e.target : imgCard?.querySelector('img');
      if (imgEl || imgCard) {
        const url = imgCard?.getAttribute('data-img-url') || imgEl?.src;
        if (url) {
          e.preventDefault();
          e.stopPropagation();
          (window.showImageLightbox || window.PulseUtils?.showImageLightbox || window.open)(url);
          return;
        }
      }

      // 2. Ignore text selection
      const sel = window.getSelection();
      if (sel && sel.toString().trim().length > 0) return;

      // 3. Ignore clicks on interactive elements
      if (e.target.closest('input, button, a, select, textarea, .embed-card-jump-btn, .embed-todo-checkbox')) {
        return;
      }

      // 4. Anchor active block
      const block = e.target.closest('.direction-doc-block, [data-line-idx]');
      if (block && block.dataset.lineIdx !== undefined) {
        const lineIdx = parseInt(block.dataset.lineIdx, 10);
        state.activeLineIdx = isNaN(lineIdx) ? null : lineIdx;
        els.markdownPreview.querySelectorAll('.direction-block-active').forEach(b => b.classList.remove('direction-block-active'));
        block.classList.add('direction-block-active');
      } else {
        els.markdownPreview.querySelectorAll('.direction-block-active').forEach(b => b.classList.remove('direction-block-active'));
        state.activeLineIdx = null;
      }
    });

    // Image Upload File Input
    els.fileInput?.addEventListener('change', () => {
      if (els.fileInput.files && els.fileInput.files.length > 0) {
        handleUploadDirectionImages(els.fileInput.files);
      }
      els.fileInput.value = '';
    });

    // Fallback Window Paste Handler
    window.addEventListener('paste', async (e) => {
      if (!els.workspace || els.workspace.classList.contains('hidden')) return;
      if (e.target.closest('#direction-cm6-editor') || e.target.closest('.cm-editor')) return;
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
      if (!state.activeDirectionId && !state.activeDocId) return;

      const items = e.clipboardData?.items;
      if (!items) return;
      const files = [];
      for (let i = 0; i < items.length; i++) {
        if (items[i].kind === 'file') {
          const file = items[i].getAsFile();
          if (file && file.type.startsWith('image/')) files.push(file);
        }
      }

      if (files.length > 0) {
        e.preventDefault();
        e.stopImmediatePropagation();
        await handleUploadDirectionImages(files);
      }
    });

    // Drag and Drop Upload onto Main Stage Body
    els.stageBody?.addEventListener('dragover', (e) => {
      e.preventDefault();
      els.stageBody.classList.add('drag-hover');
    });

    els.stageBody?.addEventListener('dragleave', (e) => {
      e.preventDefault();
      if (!els.stageBody.contains(e.relatedTarget)) {
        els.stageBody.classList.remove('drag-hover');
      }
    });

    els.stageBody?.addEventListener('drop', async (e) => {
      e.preventDefault();
      els.stageBody.classList.remove('drag-hover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        const files = Array.from(e.dataTransfer.files).filter(f => f.type.startsWith('image/'));
        if (files.length > 0) {
          await handleUploadDirectionImages(files);
        }
      }
    });

    // Companion Tray Strict 2-Tab Navigation
    els.trayTabTodos?.addEventListener('click', () => switchTrayTab('todos'));
    els.trayTabNotes?.addEventListener('click', () => switchTrayTab('notes'));

    // Companion Tray Quick Add Todo
    els.trayTodoForm?.addEventListener('submit', handleQuickAddTodo);

    // Companion Tray Todo Status Switcher
    els.trayTodoStatusAll?.addEventListener('click', () => setTodoStatusFilter('all'));
    els.trayTodoStatusActive?.addEventListener('click', () => setTodoStatusFilter('active'));
    els.trayTodoStatusDone?.addEventListener('click', () => setTodoStatusFilter('done'));

    // Companion Tray Note Actions
    els.trayNoteSubmitBtn?.addEventListener('click', handleCreateDirectionNote);
    els.trayNoteInput?.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        handleCreateDirectionNote();
      }
    });

    // Direction Modal Actions
    els.directionModalClose?.addEventListener('click', () => els.directionModal?.classList.add('hidden'));
    els.directionModalCancel?.addEventListener('click', () => els.directionModal?.classList.add('hidden'));
    els.directionModalSubmit?.addEventListener('click', submitCreateDirection);

    // Icon presets
    document.querySelectorAll('.icon-preset-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        if (els.modalIcon) els.modalIcon.value = btn.textContent.trim();
      });
    });

    // Channel header icon click to change icon
    els.channelDirectionIcon?.addEventListener('click', () => {
      if (!state.activeDirectionId || !state.activeDirection) return;
      const current = state.activeDirection.icon || '🧭';
      const newIcon = window.prompt('请输入新的战略方向代表图标 (Emoji)：', current);
      if (newIcon && newIcon.trim() && newIcon.trim() !== current) {
        fetch(`/api/directions/${encodeURIComponent(state.activeDirectionId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ icon: newIcon.trim() })
        }).then(() => loadDirections(state.activeDirectionId, state.activeDocId));
      }
    });
  }

  /**
   * Public API
   */
  const DirectionsHub = {
    init: function() {
      initElements();
      initCM6Editor();
      bindEvents();
      loadDirections();
    },
    refresh: function() {
      if (state.activeDirectionId) {
        selectDirection(state.activeDirectionId, state.activeDocId);
      } else {
        loadDirections();
      }
    },
    selectDirection: function(id, targetDocId = null) {
      return selectDirection(id, targetDocId);
    },
    getCurrentDirection: function() {
      return state.activeDirection;
    },
    getEditorView: function() {
      return state.cmView;
    }
  };

  window.DirectionsHub = DirectionsHub;

  // Auto initialize on DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', DirectionsHub.init);
  } else {
    DirectionsHub.init();
  }
})();
