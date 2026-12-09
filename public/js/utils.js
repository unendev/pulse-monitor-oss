/**
 * Pulse Monitor - Unified Core Utilities (前端公共工具单例库)
 * Single Source of Truth for text escaping, toast alerts, relative time, and clipboard helpers.
 */
(function() {
  'use strict';

  /**
   * Escape HTML special characters for XSS safety
   */
  function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Universal Toast Notification across all tabs/views
   */
  function showToast(msg, duration = 2200) {
    if (!msg) return;
    let toast = document.getElementById('pulse-global-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'pulse-global-toast';
      toast.style.cssText = `
        position: fixed;
        bottom: 30px;
        left: 50%;
        transform: translateX(-50%);
        background: rgba(33, 34, 44, 0.95);
        border: 1px solid rgba(189, 147, 249, 0.5);
        color: #f8f8f2;
        padding: 9px 18px;
        border-radius: 8px;
        font-size: 0.84rem;
        box-shadow: 0 8px 24px rgba(0,0,0,0.5), 0 0 14px rgba(189, 147, 249, 0.25);
        z-index: 10000;
        transition: opacity 0.3s ease;
        pointer-events: none;
      `;
      document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.style.opacity = '1';
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
      toast.style.opacity = '0';
    }, duration);
  }

  /**
   * Format relative time string from ISO timestamp
   */
  function formatRelativeTime(isoString, fallback = '近期') {
    if (!isoString) return fallback;
    const date = new Date(isoString);
    const diff = Date.now() - date.getTime();
    if (isNaN(diff) || diff < 0) return fallback || '刚刚';
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return '刚刚';
    if (mins < 60) return `${mins}分钟前`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}小时前`;
    const days = Math.floor(hours / 24);
    return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }

  /**
   * Format bytes to human readable string (KB, MB, GB)
   */
  function formatBytes(bytes) {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }

  /**
   * Linkify raw text URLs with security attributes
   */
  function linkifyText(text) {
    if (!text) return '';
    const escaped = escapeHtml(text);
    return escaped.replace(/(https?:\/\/[^\s<]+)/g, (matched) => {
      return `<a href="${matched}" target="_blank" rel="noopener" class="inline-detected-link" onclick="event.stopPropagation()">${matched} ↗</a>`;
    });
  }

  /**
   * Copy plain text to clipboard
   */
  async function copyText(text) {
    if (!text) return false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {}
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      return ok;
    } catch (_) {
      return false;
    }
  }

  /**
   * Universal Image Lightbox Modal across all views (Memos, Todos, Directions, Intel, Orders)
   */
  let globalLightboxEl = null;

  function showImageLightbox(url) {
    if (!url) return;
    const isDirectScheme = /^(?:https?:|data:|blob:)/i.test(url);
    const fullUrl = isDirectScheme ? url : (window.location.origin + (url.startsWith('/') ? '' : '/') + url);

    if (!globalLightboxEl) {
      globalLightboxEl = document.getElementById('pulse-global-image-lightbox');
      if (!globalLightboxEl) {
        globalLightboxEl = document.createElement('div');
        globalLightboxEl.id = 'pulse-global-image-lightbox';
        globalLightboxEl.style.cssText = `
          position: fixed;
          inset: 0;
          z-index: 99999;
          background: rgba(0, 0, 0, 0.88);
          backdrop-filter: blur(8px);
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: zoom-out;
          padding: 24px;
          box-sizing: border-box;
          transition: opacity 0.2s ease;
        `;
        globalLightboxEl.title = '点击空白处关闭 (Esc)';
        globalLightboxEl.innerHTML = `
          <img id="pulse-global-lightbox-img" src="" alt="放大图片" style="max-width: 92vw; max-height: 92vh; object-fit: contain; border-radius: 8px; box-shadow: 0 12px 36px rgba(0,0,0,0.8); cursor: default;">
        `;
        document.body.appendChild(globalLightboxEl);

        const close = () => {
          globalLightboxEl.style.display = 'none';
          const img = globalLightboxEl.querySelector('#pulse-global-lightbox-img');
          if (img) img.src = '';
        };

        globalLightboxEl.addEventListener('click', (e) => {
          e.stopPropagation();
          if (e.target.id !== 'pulse-global-lightbox-img') close();
        });
        window.addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && globalLightboxEl.style.display !== 'none') {
            e.preventDefault();
            e.stopImmediatePropagation();
            close();
          }
        }, true);
      }
    }

    const img = globalLightboxEl.querySelector('#pulse-global-lightbox-img');
    if (img) img.src = fullUrl;
    globalLightboxEl.style.display = 'flex';
  }

  /**
   * Single-point global event delegation for lightbox triggers ([data-lightbox-src] & read-only .todo-md-img-card)
   */
  let globalLightboxDelegationBound = false;
  function initGlobalImageLightboxDelegation() {
    if (globalLightboxDelegationBound || typeof document === 'undefined') return;
    globalLightboxDelegationBound = true;

    document.addEventListener('click', (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;

      // 1. Declarative lightbox triggers (keyframes, order attachments, tweet/telegram photos, etc.)
      const trigger = target.closest('[data-lightbox-src]');
      if (trigger) {
        const src = trigger.getAttribute('data-lightbox-src');
        if (src) {
          e.preventDefault();
          e.stopPropagation();
          showImageLightbox(src);
        }
        return;
      }

      // 2. Read-only markdown image cards across all modules (Todos, Directions Companion Tray, etc.)
      const imgCard = target.closest('.todo-md-img-card');
      if (imgCard && !imgCard.classList.contains('cm-live-img-card')) {
        const imgEl = imgCard.querySelector('.todo-md-img');
        if (imgEl && imgEl.classList.contains('img-load-failed')) {
          e.preventDefault();
          e.stopPropagation();
          imgEl.classList.remove('img-load-failed');
          const originalSrc = imgEl.src.split('?')[0];
          imgEl.src = originalSrc + '?retry=' + Date.now();
          return;
        }
        const url = imgCard.getAttribute('data-img-url') || imgEl?.src;
        if (url) {
          e.preventDefault();
          e.stopPropagation();
          showImageLightbox(url);
        }
      }
    });
  }

  /**
   * Unified Inline Markdown Parser
   */
  function renderInline(str = '', options = {}) {
    if (!str) return '';
    let s = escapeHtml(str);

    // Safe inline HTML breaks <br> (allow explicit line breaks in table cells and notes)
    s = s.replace(/&lt;br\s*\/?&gt;/gi, '<br>');

    // Protect tokens (\x00TOK_N\x00) so inner symbols in code, URLs, and filenames are never mangled by bold/italic/strike
    const tokens = [];
    function saveToken(html) {
      const idx = tokens.length;
      tokens.push(html);
      return `\x00TOK_${idx}\x00`;
    }

    // 1. Inline Code `...` (Protected first so code contents like `<!-- more -->` are never mangled)
    s = s.replace(/`([^`]+)`/g, (_, codeContent) => {
      return saveToken(`<code>${codeContent}</code>`);
    });

    // Strip Jekyll legacy control markers from text outside inline code
    s = s.replace(/&lt;!--\s*more\s*--&gt;/gi, '');

    // 2. Attachment links: [📄 filename](url) or [📎 filename](url)
    s = s.replace(/\[([📄📎][^\]]+)\]\(([^)]+)\)/g, (_, label, url) => {
      const cleanLabel = escapeHtml(label.replace(/^[📄📎]\s*/, '').trim() || '下载附件');
      const safeUrl = escapeHtml(url.trim());
      return saveToken(`<a href="${safeUrl}" target="_blank" rel="noopener" class="todo-md-attachment-pill" download="${cleanLabel}"><span class="attachment-icon">📎</span><span class="attachment-name">${cleanLabel}</span><span class="attachment-action">下载 ⤓</span></a>`);
    });

    // 3. Markdown images: ![alt](url) or ![alt|size](url)
    s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, rawAlt, url) => {
      let cleanAlt = rawAlt || 'image.png';
      let customWidth = '';
      if (cleanAlt.includes('|')) {
        const parts = cleanAlt.split('|');
        cleanAlt = parts[0].trim() || 'image.png';
        const sizePart = parts[1].trim().toLowerCase();
        if (/^\d+(?:px)?$/.test(sizePart)) {
          customWidth = parseInt(sizePart, 10) + 'px';
        } else if (/^\d+%$/.test(sizePart)) {
          customWidth = sizePart;
        } else if (sizePart === 's') {
          customWidth = '240px';
        } else if (sizePart === 'm') {
          customWidth = '460px';
        } else if (sizePart === 'l') {
          customWidth = '100%';
        }
      }
      const safeUrl = escapeHtml(url.trim());
      const safeAlt = escapeHtml(cleanAlt);
      const widthStyle = customWidth ? `style="width: ${customWidth} !important; max-width: 100% !important;"` : '';
      if (options.imageCard) {
        return saveToken(`<div class="todo-md-img-card ${customWidth ? 'has-custom-size' : 'is-default-small'}" ${widthStyle} data-img-url="${safeUrl}" data-img-alt="${safeAlt}" title="🖱️ 单击放大查看 · 右键复制(发微信)或下载"><div class="todo-md-img-wrapper"><img src="${safeUrl}" alt="${safeAlt}" class="todo-md-img" loading="lazy" onerror="this.classList.add('img-load-failed')"></div><div class="todo-md-img-caption" title="${safeAlt}">🖼️ ${safeAlt}</div></div>`);
      } else {
        return saveToken(`<img src="${safeUrl}" alt="${safeAlt}" class="memo-inline-img" loading="lazy" ${widthStyle} onclick="(window.showImageLightbox||window.PulseUtils?.showImageLightbox||window.open)('${safeUrl}')">`);
      }
    });

    // 4. Links [text](url)
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, text, url) => {
      const safeUrl = escapeHtml(url.trim());
      return saveToken(`<a href="${safeUrl}" target="_blank" rel="noopener" class="memo-inline-link">${text} ↗</a>`);
    });

    // 4.5 Bare Autolinks: https://... or http://...
    s = s.replace(/(https?:\/\/[^\s<)"']+)/g, (matched) => {
      const cleanUrl = matched.replace(/[.,;!?，。！？\)\>\]]+$/, '');
      const trailing = matched.slice(cleanUrl.length);
      const safeUrl = escapeHtml(cleanUrl.trim());
      return saveToken(`<a href="${safeUrl}" target="_blank" rel="noopener" class="memo-inline-link inline-raw-link">${safeUrl} ↗</a>`) + trailing;
    });

    // 5. Sanitize and render multimodal OCR / LLM citation markers e.g. [cite: 1] or [cite: 1, 2]
    s = s.replace(/\[(?:cite|citation|source):\s*([0-9,\s]+)\]/gi, (match, p1) => {
      const cleanIds = escapeHtml(p1.trim());
      return saveToken(`<sup class="memo-cite-chip" title="引用依据 ${cleanIds}">[${cleanIds}]</sup>`);
    });

    // 6. Inline #tag
    if (options.highlightTags !== false) {
      s = s.replace(/(?<=^|[\s\(\[\{])(#[\u4e00-\u9fa5a-zA-Z0-9_\-\/]+)(?=$|[\s\)\]\},.!?，。！？])/g, (match) => {
        return saveToken(`<span class="memo-content-tag">${match}</span>`);
      });
    }

    // 7. Mark / Highlight ==text==
    s = s.replace(/==(.+?)==/g, '<mark class="memo-highlight">$1</mark>');

    // 8. Bold **text** or __text__
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(?<=^|[\s\(\[\{])__(.+?)__(?=$|[\s\)\]\},.!?，。！？])/g, '<strong>$1</strong>');

    // 9. Italics *text* or _text_ (strictly requiring boundaries for underscores to protect snake_case)
    s = s.replace(/(?<!\*)\*([^* \n]+(?:\s+[^* \n]+)*)\*(?!\*)/g, '<em>$1</em>');
    s = s.replace(/(?<=^|[\s\(\[\{])_([^_ \n]+(?:\s+[^_ \n]+)*)_(?=$|[\s\)\]\},.!?，。！？])/g, '<em>$1</em>');

    // 10. Strikethrough ~~text~~
    s = s.replace(/~~(.+?)~~/g, '<del>$1</del>');

    // 11. Restore all protected tokens
    while (/\x00TOK_\d+\x00/.test(s)) {
      s = s.replace(/\x00TOK_(\d+)\x00/g, (_, idx) => tokens[parseInt(idx, 10)] || '');
    }

    return s;
  }

  /**
   * Unified Industrial-grade Markdown Engine across Memos, Todos, Directions, and AI Chat
   * Single Source of Truth (SSOT) compliant with AGENTS.md Rule 8
   */
  function renderMarkdown(md = '', options = {}) {
    if (!md) return '';

    const lines = md.replace(/\r\n/g, '\n').split('\n');
    const out = [];

    let inCode = false;
    let codeBuffer = [];
    let codeLang = '';

    let quoteBuffer = [];
    let subQuoteBuffer = [];
    let listStack = []; // [{ type: 'ul'|'ol', indent: number }]
    let tableBuffer = [];
    let tableHasHeader = false;

    const chatMode = !!options.chatMode;
    const interactiveTodoId = options.interactiveTodoId || '';

    const calloutIconMap = {
      NOTE: '📝', INFO: 'ℹ️', TIP: '💡', IMPORTANT: '🔥',
      WARNING: '⚠️', CAUTION: '🚨', TODO: '🎯', SUCCESS: '✅', BUG: '🐛',
      DETAILS: '📦', SUMMARY: '📋'
    };

    function flushQuote() {
      if (quoteBuffer.length === 0) return;
      const firstLine = quoteBuffer[0].trim();
      const calloutMatch = firstLine.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|INFO|TODO|SUCCESS|BUG|DETAILS|SUMMARY)\]([-+]?)\s*(.*)$/i);

      if (calloutMatch) {
        const cType = calloutMatch[1].toUpperCase();
        const foldFlag = calloutMatch[2]; // '-' = collapsed, '+' or '' = open
        const isFoldable = options.enableCollapsibleCallouts && (foldFlag === '-' || foldFlag === '+' || cType === 'DETAILS' || cType === 'SUMMARY');
        const defaultOpen = foldFlag === '+' || (!foldFlag && cType !== 'DETAILS' && cType !== 'SUMMARY');
        const cTitle = calloutMatch[3].trim() || (cType === 'DETAILS' ? '详细步骤与折叠备忘' : cType);
        const icon = calloutIconMap[cType] || '📌';
        const restLines = quoteBuffer.slice(1);
        const bodyHtml = restLines.filter(Boolean).map(l => renderInline(l, options)).join('<br>');

        if (isFoldable) {
          out.push(`
            <details class="todo-collapsible-block todo-callout callout-${cType.toLowerCase()}" ${defaultOpen ? 'open' : ''}>
              <summary class="todo-collapsible-summary todo-callout-header">
                <span class="todo-fold-icon">▸</span>
                <span class="todo-callout-type-icon">${icon}</span>
                <span class="todo-collapsible-title">${renderInline(cTitle, options)}</span>
              </summary>
              ${bodyHtml ? `<div class="todo-collapsible-body todo-callout-body">${bodyHtml}</div>` : ''}
            </details>
          `);
        } else {
          out.push(`
            <blockquote class="memo-blockquote memo-callout callout-${cType.toLowerCase()}">
              <div class="callout-header"><span class="callout-icon">${icon}</span> <strong class="callout-title">${renderInline(cTitle, options)}</strong></div>
              ${bodyHtml ? `<div class="callout-body">${bodyHtml}</div>` : ''}
            </blockquote>
          `);
        }
      } else {
        out.push(`<blockquote class="memo-blockquote">${quoteBuffer.map(l => renderInline(l, options)).join('<br>')}</blockquote>`);
      }
      quoteBuffer = [];
    }

    function flushSubQuote() {
      if (subQuoteBuffer.length === 0) return;
      out.push(`<blockquote class="memo-blockquote memo-sub-quote">${subQuoteBuffer.map(l => renderInline(l, options)).join('<br>')}</blockquote>`);
      subQuoteBuffer = [];
    }

    function closeLists(targetIndent = -1) {
      flushSubQuote();
      while (listStack.length > 0 && listStack[listStack.length - 1].indent > targetIndent) {
        const top = listStack.pop();
        out.push(`</li></${top.type}>`);
      }
    }

    function flushAllLists() {
      flushSubQuote();
      closeLists(-1);
    }

    function flushTable() {
      if (tableBuffer.length === 0) return;
      let html = '<div class="memo-table-wrap"><table class="memo-table">';
      if (tableHasHeader && tableBuffer.length > 0) {
        const headerRow = tableBuffer[0];
        html += '<thead><tr>' + headerRow.map(c => `<th>${renderInline(c, options)}</th>`).join('') + '</tr></thead>';
        const bodyRows = tableBuffer.slice(1);
        if (bodyRows.length > 0) {
          html += '<tbody>' + bodyRows.map(r => '<tr>' + r.map(c => `<td>${renderInline(c, options)}</td>`).join('') + '</tr>').join('') + '</tbody>';
        }
      } else {
        html += '<tbody>' + tableBuffer.map(r => '<tr>' + r.map(c => `<td>${renderInline(c, options)}</td>`).join('') + '</tr>').join('') + '</tbody>';
      }
      html += '</table></div>';
      out.push(html);
      tableBuffer = [];
      tableHasHeader = false;
    }

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();

      // 1. Fenced Code Blocks (```)
      if (trimmed.startsWith('```')) {
        flushQuote();
        flushAllLists();
        flushTable();
        if (inCode) {
          const langClass = codeLang ? ` class="language-${escapeHtml(codeLang)}"` : '';
          if (chatMode) {
            out.push(`<pre class="chat-code-block"${langClass}><code${langClass}>${escapeHtml(codeBuffer.join('\n'))}</code></pre>`);
          } else {
            const langTag = codeLang ? `<span class="memo-code-lang">${escapeHtml(codeLang)}</span>` : '';
            out.push(`<div class="memo-code-block">${langTag}<pre${langClass}><code${langClass}>${escapeHtml(codeBuffer.join('\n'))}</code></pre></div>`);
          }
          codeBuffer = [];
          codeLang = '';
          inCode = false;
        } else {
          inCode = true;
          codeLang = trimmed.slice(3).trim();
          codeBuffer = [];
        }
        continue;
      }

      if (inCode) {
        codeBuffer.push(rawLine);
        continue;
      }

      // Blank line -> flush blocks
      if (!trimmed) {
        flushQuote();
        flushAllLists();
        flushTable();
        continue;
      }

      // Standalone HTML comments (e.g. <!-- more --> or arbitrary HTML comments) -> silently ignore to prevent visual leaks
      if (/^\s*<!--[\s\S]*?-->\s*$/i.test(rawLine)) {
        flushQuote();
        flushAllLists();
        flushTable();
        continue;
      }

      // 2. Custom container blocks (:::todo, :::memo, :::container, etc.)
      if (trimmed.startsWith(':::')) {
        flushQuote();
        flushAllLists();
        flushTable();
        const blockMatch = trimmed.match(/^:::([a-zA-Z0-9_\-]+)(.*)$/);
        if (blockMatch) {
          const blockType = blockMatch[1];
          const blockHeader = blockMatch[2].trim();
          const blockLines = [];
          i++;
          while (i < lines.length && !lines[i].trim().startsWith(':::')) {
            blockLines.push(lines[i]);
            i++;
          }
          if (typeof options.customBlockRenderer === 'function') {
            const customHtml = options.customBlockRenderer(blockType, blockHeader, blockLines);
            if (customHtml) {
              const taggedHtml = options.lineIndexing ? customHtml.replace(/^(<div[^>]*class="[^"]*)/, `$1 direction-doc-block" data-line-idx="${i}`) : customHtml;
              out.push(taggedHtml);
              continue;
            }
          }
        }
        continue;
      }

      // 3. Native HTML <details><summary>
      if (trimmed.toLowerCase().startsWith('<details')) {
        flushQuote();
        flushAllLists();
        flushTable();
        const detailsLines = [];
        while (i < lines.length) {
          detailsLines.push(lines[i]);
          if (lines[i].toLowerCase().includes('</details>')) break;
          i++;
        }
        out.push(detailsLines.join('\n'));
        continue;
      }

      // 4. Table Row (| cell | cell |)
      const tableRowMatch = rawLine.match(/^\s*\|(.+)\|\s*$/);
      if (tableRowMatch) {
        flushQuote();
        flushAllLists();
        const isDivider = /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(rawLine);
        if (isDivider) {
          if (tableBuffer.length > 0) tableHasHeader = true;
          continue;
        }
        const cells = tableRowMatch[1].split('|').map(c => c.trim());
        tableBuffer.push(cells);
        continue;
      } else {
        flushTable();
      }

      // 5. Blockquotes: Matches `> text` or `  > text` (indented quotes)
      const bqMatch = rawLine.match(/^(\s*)(?:>|▎|»)\s?(.*)$/);
      if (bqMatch) {
        const bqIndent = bqMatch[1].length;
        if (listStack.length > 0 && bqIndent >= 2) {
          // Nested blockquote directly within current list item!
          flushQuote();
          subQuoteBuffer.push(bqMatch[2]);
        } else {
          flushSubQuote();
          flushAllLists();
          quoteBuffer.push(bqMatch[2]);
        }
        continue;
      } else {
        flushSubQuote();
        flushQuote();
      }

      // 6. Horizontal Rule
      if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(rawLine)) {
        flushAllLists();
        out.push('<hr class="memo-hr">');
        continue;
      }

      // 7. Headings (# to ######)
      const hMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
      if (hMatch) {
        flushAllLists();
        const level = hMatch[1].length;
        if (chatMode) {
          const chatTag = level <= 2 ? 'h3' : 'h4';
          out.push(`<${chatTag} class="chat-${chatTag}">${renderInline(hMatch[2], options)}</${chatTag}>`);
        } else {
          const tag = level <= 2 ? `h${level + 1}` : `h${Math.min(6, level + 1)}`;
          const lineAttr = options.lineIndexing ? ` direction-doc-block" data-line-idx="${i}` : "";
          out.push(`<${tag} class="memo-h memo-${tag}${lineAttr}">${renderInline(hMatch[2], options)}</${tag}>`);
        }
        continue;
      }

      // 8. Checklist task items (- [ ] / - [x])
      const taskMatch = rawLine.match(/^(\s*)[-*]\s+\[([ xX])\]\s*(.*)$/);
      if (taskMatch) {
        flushQuote();
        flushTable();
        const indent = taskMatch[1].length;
        const checked = taskMatch[2].toLowerCase() === 'x';
        const taskText = taskMatch[3];

        if (interactiveTodoId) {
          flushAllLists();
          const level = Math.floor(indent / 2);
          const statusCls = checked ? 'checked' : 'pending';

          // Count direct children under this task
          let childTotal = 0;
          let childDone = 0;
          for (let j = i + 1; j < lines.length; j++) {
            const nextLine = lines[j];
            const nextMatch = nextLine.match(/^(\s*)[-*]\s+\[([ xX])\]/);
            if (!nextMatch) {
              if (nextLine.trim() === '') continue;
              break;
            }
            const nextIndent = nextMatch[1].length;
            if (nextIndent <= indent) break;
            childTotal++;
            if (nextMatch[2].toLowerCase() === 'x') childDone++;
          }

          const childBadgeHtml = childTotal > 0
            ? `<span class="md-subtask-children-badge ${childDone === childTotal ? 'all-done' : ''}" title="包含 ${childTotal} 个子级待办 (已完成 ${childDone}/${childTotal})">${childDone}/${childTotal}</span>`
            : '';

          out.push(`
            <div class="md-checkbox-item level-${level} ${statusCls}" style="margin-left: ${level * 22}px;" data-action="toggle-subtask" data-todo-id="${interactiveTodoId}" data-line-index="${i}" data-level="${level}">
              <input type="checkbox" class="todo-inline-subtask-cb" ${checked ? 'checked' : ''} tabindex="-1">
              <span class="todo-inline-subtask-text">${renderInline(taskText, options)}</span>
              ${childBadgeHtml}
            </div>
          `);
          continue;
        }

        // Read-only checklist item inside standard list item
        const itemHtml = `<input type="checkbox" class="memo-task-checkbox" ${checked ? 'checked' : ''} disabled> ${renderInline(taskText, options)}`;
        if (listStack.length === 0) {
          listStack.push({ type: 'ul', indent });
          out.push(`<ul class="${chatMode ? 'chat-ul' : 'memo-list'}"><li>${itemHtml}`);
        } else {
          const current = listStack[listStack.length - 1];
          if (indent > current.indent) {
            flushSubQuote();
            listStack.push({ type: 'ul', indent });
            out.push(`<ul class="memo-list memo-sublist"><li>${itemHtml}`);
          } else if (indent < current.indent) {
            closeLists(indent);
            out.push(`</li><li>${itemHtml}`);
          } else {
            flushSubQuote();
            out.push(`</li><li>${itemHtml}`);
          }
        }
        continue;
      }

      // 9. Unordered List Items (*, -, +, •)
      const ulMatch = rawLine.match(/^(\s*)(?:[\*\-\+]|•)\s+(.*)$/);
      if (ulMatch) {
        const indent = ulMatch[1].length;
        const text = ulMatch[2];
        const itemHtml = renderInline(text, options);

        if (chatMode) {
          flushAllLists();
          out.push(`<ul class="chat-ul"><li class="chat-li">${itemHtml}</li></ul>`);
          continue;
        }

        if (listStack.length === 0) {
          listStack.push({ type: 'ul', indent });
          out.push(`<ul class="memo-list"><li>${itemHtml}`);
        } else {
          const current = listStack[listStack.length - 1];
          if (indent > current.indent) {
            flushSubQuote();
            listStack.push({ type: 'ul', indent });
            out.push(`<ul class="memo-list memo-sublist"><li>${itemHtml}`);
          } else if (indent < current.indent) {
            closeLists(indent);
            out.push(`</li><li>${itemHtml}`);
          } else {
            flushSubQuote();
            out.push(`</li><li>${itemHtml}`);
          }
        }
        continue;
      }

      // 10. Ordered List Items (1. item, 1) item)
      const olMatch = rawLine.match(/^(\s*)(\d+)[\.\、\)]\s+(.*)$/);
      if (olMatch) {
        const indent = olMatch[1].length;
        const num = olMatch[2];
        const text = olMatch[3];
        const itemHtml = renderInline(text, options);

        if (chatMode) {
          flushAllLists();
          out.push(`<div class="chat-oli"><span class="chat-ol-num">${num}.</span> ${itemHtml}</div>`);
          continue;
        }

        if (listStack.length === 0) {
          listStack.push({ type: 'ol', indent });
          out.push(`<ol class="memo-list memo-ol"><li>${itemHtml}`);
        } else {
          const current = listStack[listStack.length - 1];
          if (indent > current.indent) {
            flushSubQuote();
            listStack.push({ type: 'ol', indent });
            out.push(`<ol class="memo-list memo-sublist"><li>${itemHtml}`);
          } else if (indent < current.indent) {
            closeLists(indent);
            out.push(`</li><li>${itemHtml}`);
          } else {
            flushSubQuote();
            out.push(`</li><li>${itemHtml}`);
          }
        }
        continue;
      }

      // 11. Regular paragraph
      flushAllLists();
      if (chatMode) {
        out.push(renderInline(rawLine, options));
      } else {
        const lineAttr = options.lineIndexing ? ` direction-doc-block" data-line-idx="${i}` : "";
        out.push(`<p class="memo-p${lineAttr}">${renderInline(rawLine, options)}</p>`);
      }
    }

    flushSubQuote();
    flushQuote();
    flushAllLists();
    flushTable();

    if (inCode) {
      if (chatMode) {
        out.push(`<pre class="chat-code-block"><code>${escapeHtml(codeBuffer.join('\n'))}</code></pre>`);
      } else {
        out.push(`<div class="memo-code-block"><pre><code>${escapeHtml(codeBuffer.join('\n'))}</code></pre></div>`);
      }
    }

    if (chatMode) {
      return out.join('<br>').replace(/<br>(?=<(?:h3|h4|ul|li|div|pre|blockquote))/gi, '').replace(/(<\/(?:h3|h4|ul|li|div|pre|blockquote)>)<br>/gi, '$1');
    }

    return out.join('');
  }

  /**
   * Cycle markdown task status for a single line (SSOT 3-State Task Machine):
   * - Normal text / Empty -> - [ ] (unchecked)
   * - Unordered list (- / * / +) -> - [ ] (unchecked)
   * - Ordered list (1. / 1)) -> - [ ] (unchecked)
   * - Unchecked todo (- [ ]) -> - [x] (checked)
   * - Checked todo (- [x] / - [X]) -> - (unordered list)
   * - Other todo statuses (- [-] / - [/]) -> - [x] (checked)
   *
   * Fully preserves leading indentation whitespace.
   */
  function cycleMarkdownTaskStatus(lineText) {
    if (typeof lineText !== 'string') return '';
    const indentMatch = lineText.match(/^(\s*)/);
    const indent = indentMatch ? indentMatch[1] : '';
    const rest = lineText.slice(indent.length);

    // 1. Unchecked checkbox: - [ ] or * [ ] or + [ ]
    const uncheckedMatch = rest.match(/^[*+-]\s+\[ \](?:\s+(.*)|$)/);
    if (uncheckedMatch) {
      const content = uncheckedMatch[1] !== undefined ? uncheckedMatch[1] : '';
      return `${indent}- [x]${content ? ' ' + content : ' '}`;
    }

    // 2. Checked checkbox: - [x] or - [X]
    const checkedMatch = rest.match(/^[*+-]\s+\[[xX]\](?:\s+(.*)|$)/);
    if (checkedMatch) {
      const content = checkedMatch[1] !== undefined ? checkedMatch[1] : '';
      return `${indent}-${content ? ' ' + content : ' '}`;
    }

    // 3. Other todo statuses: - [-] or - [/]
    const otherTodoMatch = rest.match(/^[*+-]\s+\[[/\-]\](?:\s+(.*)|$)/);
    if (otherTodoMatch) {
      const content = otherTodoMatch[1] !== undefined ? otherTodoMatch[1] : '';
      return `${indent}- [x]${content ? ' ' + content : ' '}`;
    }

    // 4. Unordered bullet list: - or * or + (negative lookahead for todo checkboxes: [ ], [x], [-], [/])
    const bulletMatch = rest.match(/^[*+-](?:\s+(?!\[[ xX/\-]\](?:\s+|$))(?:(.*)|$)|\s*$)/);
    if (bulletMatch) {
      const content = bulletMatch[1] !== undefined ? bulletMatch[1] : '';
      return `${indent}- [ ]${content ? ' ' + content : ' '}`;
    }

    // 5. Ordered list: 1. or 1)
    const orderedMatch = rest.match(/^\d+[\.\)](?:\s+(.*)|$)/);
    if (orderedMatch) {
      const content = orderedMatch[1] !== undefined ? orderedMatch[1] : '';
      return `${indent}- [ ]${content ? ' ' + content : ' '}`;
    }

    // 6. Plain text or empty line
    const content = rest;
    return `${indent}- [ ]${content ? ' ' + content : ' '}`;
  }

  /**
   * Toggle markdown task status for the current line or selection in a textarea
   */
  function toggleTextareaTaskStatus(textareaEl) {
    if (!textareaEl || textareaEl.readOnly || textareaEl.disabled) return false;
    const val = textareaEl.value;
    const selStart = textareaEl.selectionStart;
    const selEnd = textareaEl.selectionEnd;

    // Find full line bounds intersecting selection
    const blockStart = val.lastIndexOf('\n', selStart - 1) + 1;
    let lastCharIndex = selEnd > selStart ? selEnd - 1 : selStart;
    if (lastCharIndex < blockStart) lastCharIndex = blockStart;
    let blockEnd = val.indexOf('\n', lastCharIndex);
    if (blockEnd === -1) blockEnd = val.length;

    const blockText = val.slice(blockStart, blockEnd);
    const lines = blockText.split('\n');
    const newLines = lines.map(line => cycleMarkdownTaskStatus(line));
    const replacement = newLines.join('\n');

    // Replace the block in textarea
    textareaEl.value = val.slice(0, blockStart) + replacement + val.slice(blockEnd);

    if (selStart === selEnd) {
      // Single line / collapsed cursor: compute delta
      const oldLine = lines[0] || '';
      const newLine = newLines[0] || '';
      const delta = newLine.length - oldLine.length;
      const newCursorPos = Math.max(blockStart, Math.min(blockStart + newLine.length, selStart + delta));
      textareaEl.selectionStart = textareaEl.selectionEnd = newCursorPos;
    } else {
      // Multi-line selection: keep the entire replacement block selected
      textareaEl.selectionStart = blockStart;
      textareaEl.selectionEnd = blockStart + replacement.length;
    }

    textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }

  /**
   * Universal Markdown Editor Keybindings (Obsidian-grade ergonomics)
   * - Tab / Shift+Tab: Indent / outdent 2 spaces
   * - Enter: Smart continuation of checklists (- [ ]), bullet lists (- ), or ordered lists (1. )
   * - Ctrl+Enter / Cmd+Enter: Cycle task status (- [ ] -> - [x] -> - -> - [ ])
   */
  function bindMarkdownEditorKeys(textareaEl) {
    if (!textareaEl || textareaEl.readOnly || textareaEl.disabled || textareaEl._mdKeysBound) return;
    textareaEl._mdKeysBound = true;

    textareaEl.addEventListener('keydown', (e) => {
      // 1. Ctrl+Enter / Cmd+Enter -> Toggle checklist / bullet status
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        toggleTextareaTaskStatus(textareaEl);
        return;
      }

      // 2. Tab / Shift+Tab -> Multi-level Indent / Outdent
      if (e.key === 'Tab') {
        e.preventDefault();
        const val = textareaEl.value;
        const start = textareaEl.selectionStart;
        const end = textareaEl.selectionEnd;

        const lineStart = val.lastIndexOf('\n', start - 1) + 1;
        let lineEnd = val.indexOf('\n', end);
        if (lineEnd === -1) lineEnd = val.length;

        const block = val.slice(lineStart, lineEnd);
        const blockLines = block.split('\n');

        if (!e.shiftKey) {
          // Indent by 2 spaces
          const updatedLines = blockLines.map(l => '  ' + l);
          const replaced = updatedLines.join('\n');
          textareaEl.value = val.slice(0, lineStart) + replaced + val.slice(lineEnd);
          textareaEl.selectionStart = start + 2;
          textareaEl.selectionEnd = end + 2 * blockLines.length;
        } else {
          // Outdent by up to 2 spaces or 1 tab
          let removedFirst = 0;
          let removedTotal = 0;
          const updatedLines = blockLines.map((l, idx) => {
            let removed = 0;
            let nl = l;
            if (nl.startsWith('  ')) {
              nl = nl.slice(2);
              removed = 2;
            } else if (nl.startsWith(' ') || nl.startsWith('\t')) {
              nl = nl.slice(1);
              removed = 1;
            }
            if (idx === 0) removedFirst = removed;
            removedTotal += removed;
            return nl;
          });
          const replaced = updatedLines.join('\n');
          textareaEl.value = val.slice(0, lineStart) + replaced + val.slice(lineEnd);
          textareaEl.selectionStart = Math.max(lineStart, start - removedFirst);
          textareaEl.selectionEnd = Math.max(textareaEl.selectionStart, end - removedTotal);
        }
        textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }

      // 3. Smart Enter -> Continue checklist / bullet / numbered list at same indentation
      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        const val = textareaEl.value;
        const pos = textareaEl.selectionStart;
        if (pos !== textareaEl.selectionEnd) return;

        const lineStart = val.lastIndexOf('\n', pos - 1) + 1;
        let lineEnd = val.indexOf('\n', pos);
        if (lineEnd === -1) lineEnd = val.length;

        const lineBeforeCursor = val.slice(lineStart, pos);
        const lineAfterCursor = val.slice(pos, lineEnd);

        // Case A: Checkbox item `- [ ] `
        const checkMatch = lineBeforeCursor.match(/^(\s*)([-*+]\s*)\[[ xX/\-]\]\s*(.*)$/);
        if (checkMatch) {
          const indent = checkMatch[1];
          const bullet = checkMatch[2];
          const contentBefore = checkMatch[3];
          e.preventDefault();

          if (!contentBefore.trim() && !lineAfterCursor.trim()) {
            if (indent.length >= 2) {
              const newPrefix = indent.slice(2) + bullet + '[ ] ';
              textareaEl.value = val.slice(0, lineStart) + newPrefix + val.slice(lineEnd);
              textareaEl.selectionStart = textareaEl.selectionEnd = lineStart + newPrefix.length;
            } else {
              textareaEl.value = val.slice(0, lineStart) + val.slice(lineEnd);
              textareaEl.selectionStart = textareaEl.selectionEnd = lineStart;
            }
          } else {
            const insertStr = `\n${indent}${bullet}[ ] `;
            textareaEl.value = val.slice(0, pos) + insertStr + val.slice(pos);
            textareaEl.selectionStart = textareaEl.selectionEnd = pos + insertStr.length;
          }
          textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
          return;
        }

        // Case B: Unordered bullet `- `
        const ulMatch = lineBeforeCursor.match(/^(\s*)([-*+]\s+)(.*)$/);
        if (ulMatch) {
          const indent = ulMatch[1];
          const bullet = ulMatch[2];
          const contentBefore = ulMatch[3];
          e.preventDefault();

          if (!contentBefore.trim() && !lineAfterCursor.trim()) {
            if (indent.length >= 2) {
              const newPrefix = indent.slice(2) + bullet;
              textareaEl.value = val.slice(0, lineStart) + newPrefix + val.slice(lineEnd);
              textareaEl.selectionStart = textareaEl.selectionEnd = lineStart + newPrefix.length;
            } else {
              textareaEl.value = val.slice(0, lineStart) + val.slice(lineEnd);
              textareaEl.selectionStart = textareaEl.selectionEnd = lineStart;
            }
          } else {
            const insertStr = `\n${indent}${bullet}`;
            textareaEl.value = val.slice(0, pos) + insertStr + val.slice(pos);
            textareaEl.selectionStart = textareaEl.selectionEnd = pos + insertStr.length;
          }
          textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
          return;
        }

        // Case C: Ordered list `1. `
        const olMatch = lineBeforeCursor.match(/^(\s*)(\d+)\.\s+(.*)$/);
        if (olMatch) {
          const indent = olMatch[1];
          const num = parseInt(olMatch[2], 10);
          const contentBefore = olMatch[3];
          e.preventDefault();

          if (!contentBefore.trim() && !lineAfterCursor.trim()) {
            if (indent.length >= 2) {
              const newPrefix = `${indent.slice(2)}1. `;
              textareaEl.value = val.slice(0, lineStart) + newPrefix + val.slice(lineEnd);
              textareaEl.selectionStart = textareaEl.selectionEnd = lineStart + newPrefix.length;
            } else {
              textareaEl.value = val.slice(0, lineStart) + val.slice(lineEnd);
              textareaEl.selectionStart = textareaEl.selectionEnd = lineStart;
            }
          } else {
            const insertStr = `\n${indent}${num + 1}. `;
            textareaEl.value = val.slice(0, pos) + insertStr + val.slice(pos);
            textareaEl.selectionStart = textareaEl.selectionEnd = pos + insertStr.length;
          }
          textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
          return;
        }
      }
    });
  }

  /**
   * Universal HTML5 Drag-and-Drop Reorder Utility
   * Standardizes drag handle, visual classes (.is-dragging, .drop-before, .drop-after), and reorder callbacks
   */
  /**
   * Universal HTML5 Drag-and-Drop Reorder Utility (Obsidian / Discord grade)
   * Natural, frictionless dragging across whole card with interactive control shielding.
   */
  function enableDragReorder(container, options = {}) {
    if (!container) return;
    const {
      itemSelector,
      dataAttr = 'data-id',
      ignoreSelector = 'button, input, textarea, a, select, [contenteditable="true"]',
      onReorder
    } = options;

    let draggedItem = null;
    let draggedId = null;

    container.addEventListener('dragstart', (e) => {
      // 1. Guard against interactive controls: buttons, inputs, editable text, links
      if (ignoreSelector && e.target.closest(ignoreSelector)) {
        e.preventDefault();
        return;
      }

      // 2. Find closest draggable item
      const item = e.target.closest(itemSelector);
      if (!item) return;

      draggedItem = item;
      draggedId = item.getAttribute(dataAttr);
      item.classList.add('is-dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', draggedId || '');
    });

    container.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';

      const targetItem = e.target.closest(itemSelector);
      if (!targetItem || targetItem === draggedItem) return;

      const rect = targetItem.getBoundingClientRect();
      const isBefore = e.clientY < rect.top + rect.height / 2;
      targetItem.classList.toggle('drop-before', isBefore);
      targetItem.classList.toggle('drop-after', !isBefore);
    });

    container.addEventListener('dragleave', (e) => {
      const targetItem = e.target.closest(itemSelector);
      if (targetItem && !targetItem.contains(e.relatedTarget)) {
        targetItem.classList.remove('drop-before', 'drop-after');
      }
    });

    container.addEventListener('drop', (e) => {
      e.preventDefault();
      const targetItem = e.target.closest(itemSelector);
      if (!targetItem || !draggedId) return;

      const targetId = targetItem.getAttribute(dataAttr);
      if (!targetId || targetId === draggedId) return;

      const position = targetItem.classList.contains('drop-before') ? 'before' : 'after';
      targetItem.classList.remove('drop-before', 'drop-after');

      if (typeof onReorder === 'function') {
        onReorder({ draggedId, targetId, position, targetItem, draggedItem });
      }
    });

    container.addEventListener('dragend', () => {
      container.querySelectorAll(itemSelector).forEach(el => {
        el.classList.remove('is-dragging', 'drop-before', 'drop-after');
      });
      draggedItem = null;
      draggedId = null;
    });
  }

  const PulseUtils = {
    escapeHtml,
    showToast,
    formatBytes,
    formatRelativeTime,
    linkifyText,
    copyText,
    showImageLightbox,
    renderMarkdown,
    renderInline,
    cycleMarkdownTaskStatus,
    toggleTextareaTaskStatus,
    bindMarkdownEditorKeys,
    enableDragReorder
  };

  // Expose as namespace singleton
  if (typeof window !== 'undefined') {
    window.PulseUtils = PulseUtils;
    initGlobalImageLightboxDelegation();

    // Backward compatibility: export directly to global scope so existing inline templates continue to work 100% seamlessly
    window.escapeHtml = escapeHtml;
    window.showToast = showToast;
    window.formatBytes = formatBytes;
    window.formatRelativeTime = formatRelativeTime;
    window.linkifyText = linkifyText;
    window.showImageLightbox = showImageLightbox;
    window.viewTodoImage = showImageLightbox;
    window.renderMarkdown = renderMarkdown;
    window.formatMemoMarkdown = renderMarkdown;
    window.cycleMarkdownTaskStatus = cycleMarkdownTaskStatus;
    window.toggleTextareaTaskStatus = toggleTextareaTaskStatus;
    window.bindMarkdownEditorKeys = bindMarkdownEditorKeys;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PulseUtils;
  }
})();
