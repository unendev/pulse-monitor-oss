/**
 * 考研备考 · 知识库与试题工作台 (Obsidian Dracula Slate 风格)
 * 单画布 CodeMirror 6 Live Preview 架构（对齐战略区所见即所得体验）
 * 具备防抖自动保存、Ctrl+S 即时保存、无限级目录树与外部文件热同步
 */

(function () {
  'use strict';

  // 状态总账
  const state = {
    treeData: [],
    currentPath: '',
    rawText: '',
    lastSavedText: '',
    isDirty: false,
    mtime: 0,
    fontSize: parseFloat(localStorage.getItem('study_font_size') || '16.5'),
    expandedDirs: new Set(JSON.parse(localStorage.getItem('study_tree_expanded_dirs') || '[]')),
    searchQuery: '',
    editor: null,
    autoSaveTimer: null,
    eventSource: null,
    toc: []
  };

  // DOM 元素缓存
  const els = {
    progressBar: document.getElementById('reading-progress-bar'),
    sidebar: document.getElementById('study-sidebar'),
    sidebarOverlay: document.getElementById('sidebar-overlay'),
    btnToggleSidebar: document.getElementById('btn-toggle-sidebar'),
    docBreadcrumb: document.getElementById('doc-breadcrumb'),
    breadcrumbFile: document.getElementById('breadcrumb-current-file'),
    treeContainer: document.getElementById('study-tree-container'),
    treeCountBadge: document.getElementById('tree-file-count-badge'),
    treeSearchInput: document.getElementById('tree-search-input'),
    btnTreeSearchClear: document.getElementById('btn-tree-search-clear'),
    btnTreeExpandAll: document.getElementById('btn-tree-expand-all'),
    btnTreeCollapseAll: document.getElementById('btn-tree-collapse-all'),
    btnTreeRefresh: document.getElementById('btn-tree-refresh'),
    cmContainer: document.getElementById('study-cm6-container'),
    wordCount: document.getElementById('study-word-count'),
    btnSaveDoc: document.getElementById('btn-save-doc'),
    saveStatusIndicator: document.getElementById('save-status-indicator'),
    syncPill: document.getElementById('sync-status-pill'),
    syncTimeText: document.getElementById('sync-time-text'),
    btnFontDec: document.getElementById('btn-font-dec'),
    btnFontInc: document.getElementById('btn-font-inc'),
    btnToggleToc: document.getElementById('btn-toggle-toc'),
    btnCloseToc: document.getElementById('btn-close-toc'),
    tocDrawer: document.getElementById('toc-drawer'),
    tocOverlay: document.getElementById('toc-overlay'),
    tocList: document.getElementById('toc-list'),
    btnScrollTop: document.getElementById('btn-scroll-top'),
    toastContainer: document.getElementById('study-toast-container')
  };

  // SVG 图标定义 (纯矢量物理渲染，零网络依赖)
  const ICONS = {
    folder: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>`,
    folderOpen: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path><line x1="2" y1="10" x2="22" y2="10"></line></svg>`,
    file: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline></svg>`,
    chevronRight: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>`
  };

  /**
   * 应用入口初始化
   */
  async function init() {
    // 1. 设置字号
    applyFontSize(state.fontSize);

    // 2. 确定初始打开文件
    const urlParams = new URLSearchParams(window.location.search);
    const queryPath = urlParams.get('path');
    const legacyFolder = urlParams.get('folder');
    const legacyFile = urlParams.get('file');

    if (queryPath) {
      state.currentPath = queryPath;
    } else if (legacyFolder && legacyFile) {
      state.currentPath = `${legacyFolder}/${legacyFile}`;
    } else {
      state.currentPath = localStorage.getItem('study_last_file_path') || 'ROADMAP.md';
    }

    // 3. 绑定全局交互与键盘事件
    bindEvents();

    // 4. 预先初始化 CodeMirror 6 Live Preview 画布
    initEditor();

    // 5. 加载目录树并装载当前文档
    await loadTree();
    await loadContent(state.currentPath);
  }

  /**
   * 初始化 CodeMirror 6 Live Preview 单画布
   */
  function initEditor() {
    if (state.editor) return;
    const container = els.cmContainer;
    if (!container) return;

    if (!window.PulseEditor && !window.initCM6LivePreview) {
      console.warn('[Study] CodeMirror 6 模块等待加载中...');
      setTimeout(initEditor, 100);
      return;
    }

    try {
      const mountFn = window.PulseEditor?.mount || window.PulseEditor?.create;
      if (typeof mountFn === 'function') {
        state.editor = mountFn(container, {
          value: state.rawText || '',
          placeholder: '在知识库中直接打字记录或推演试题... (所见即所得 Live Preview，支持公式、Callout 与图表)',
          onChange: (newContent) => {
            handleDocChange(newContent);
          },
          onSave: () => {
            performSave(false);
          }
        });
      } else {
        console.error('[Study] 未找到 PulseEditor.mount 方法');
      }
    } catch (err) {
      console.error('[Study] 初始化 CodeMirror 6 失败:', err);
      showToast('初始化编辑器失败: ' + err.message, 'error');
    }
  }

  /**
   * 文档内容变化处理 (防抖自动保存与指标同步)
   */
  function handleDocChange(newContent) {
    state.rawText = newContent;
    updateWordCount(newContent);
    updateTocFromMarkdown(newContent);

    const isModified = newContent !== state.lastSavedText;
    if (isModified) {
      state.isDirty = true;
      updateSaveStatus('dirty');
      scheduleAutoSave();
    } else {
      state.isDirty = false;
      updateSaveStatus('saved');
      if (state.autoSaveTimer) {
        clearTimeout(state.autoSaveTimer);
        state.autoSaveTimer = null;
      }
    }
  }

  /**
   * 安排 1200ms 防抖静默自动保存
   */
  function scheduleAutoSave() {
    if (state.autoSaveTimer) {
      clearTimeout(state.autoSaveTimer);
    }
    state.autoSaveTimer = setTimeout(() => {
      performSave(true);
    }, 1200);
  }

  /**
   * 执行物理保存到磁盘
   */
  async function performSave(isAuto = false) {
    if (!state.currentPath) return;

    if (state.autoSaveTimer) {
      clearTimeout(state.autoSaveTimer);
      state.autoSaveTimer = null;
    }

    const contentToSave = state.editor ? state.editor.getValue() : state.rawText;

    // 若无实际改动且属于自动触发，直接置为已保存
    if (isAuto && contentToSave === state.lastSavedText) {
      state.isDirty = false;
      updateSaveStatus('saved');
      return;
    }

    updateSaveStatus('saving');

    try {
      const res = await fetch('/api/study/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: state.currentPath,
          content: contentToSave
        })
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();

      if (json.code === 200 && json.data?.success) {
        state.lastSavedText = contentToSave;
        state.rawText = contentToSave;
        state.isDirty = false;
        state.mtime = json.data.mtime;

        updateSaveStatus('saved');
        if (!isAuto) {
          showToast('已保存至物理磁盘', 'success');
        }
      } else {
        throw new Error(json.message || '保存失败');
      }
    } catch (err) {
      console.error('[Study] 保存文档出错:', err);
      updateSaveStatus('error');
      showToast('保存失败: ' + err.message, 'error');
    }
  }

  /**
   * 更新保存状态文本与视觉
   */
  function updateSaveStatus(status) {
    if (!els.saveStatusIndicator) return;
    els.saveStatusIndicator.className = 'save-status-text ' + status;

    if (status === 'dirty') {
      els.saveStatusIndicator.textContent = '未保存变更';
    } else if (status === 'saving') {
      els.saveStatusIndicator.textContent = '正在保存...';
    } else if (status === 'saved') {
      els.saveStatusIndicator.textContent = '已自动保存';
    } else if (status === 'error') {
      els.saveStatusIndicator.textContent = '保存失败';
    }
  }

  /**
   * 更新字数统计
   */
  function updateWordCount(text) {
    if (!els.wordCount) return;
    const clean = (text || '').replace(/\s+/g, '');
    els.wordCount.textContent = `${clean.length.toLocaleString()} 字`;
  }

  /**
   * 绑定所有交互与快捷键
   */
  function bindEvents() {
    // 侧边栏折叠/展开 (移动端抽屉 / 桌面端隐藏)
    els.btnToggleSidebar?.addEventListener('click', () => {
      if (window.innerWidth <= 992) {
        const isOpen = els.sidebar.classList.toggle('open-drawer');
        els.sidebarOverlay.classList.toggle('open', isOpen);
      } else {
        els.sidebar.classList.toggle('collapsed');
      }
    });

    els.sidebarOverlay?.addEventListener('click', () => {
      els.sidebar.classList.remove('open-drawer');
      els.sidebarOverlay.classList.remove('open');
    });

    // 目录树搜索过滤
    els.treeSearchInput?.addEventListener('input', (e) => {
      state.searchQuery = (e.target.value || '').trim();
      if (els.btnTreeSearchClear) {
        els.btnTreeSearchClear.style.display = state.searchQuery ? 'block' : 'none';
      }
      renderTree();
    });

    els.btnTreeSearchClear?.addEventListener('click', () => {
      state.searchQuery = '';
      if (els.treeSearchInput) els.treeSearchInput.value = '';
      els.btnTreeSearchClear.style.display = 'none';
      renderTree();
    });

    // 全部展开 / 全部折叠 / 刷新
    els.btnTreeExpandAll?.addEventListener('click', () => {
      expandAllDirs(state.treeData);
      saveExpandedDirs();
      renderTree();
    });

    els.btnTreeCollapseAll?.addEventListener('click', () => {
      state.expandedDirs.clear();
      saveExpandedDirs();
      renderTree();
    });

    els.btnTreeRefresh?.addEventListener('click', async () => {
      showToast('正在重新扫描知识库...');
      await loadTree();
    });

    // 显式保存按钮
    els.btnSaveDoc?.addEventListener('click', () => performSave(false));

    // 字号调节
    els.btnFontDec?.addEventListener('click', () => {
      if (state.fontSize > 13) {
        state.fontSize -= 1;
        applyFontSize(state.fontSize);
      }
    });

    els.btnFontInc?.addEventListener('click', () => {
      if (state.fontSize < 24) {
        state.fontSize += 1;
        applyFontSize(state.fontSize);
      }
    });

    // 大纲目录抽屉
    els.btnToggleToc?.addEventListener('click', toggleToc);
    els.btnCloseToc?.addEventListener('click', closeToc);
    els.tocOverlay?.addEventListener('click', closeToc);

    // 全局快捷键: Ctrl+S 即时保存, Esc 关闭弹层
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        performSave(false);
      } else if (e.key === 'Escape') {
        if (els.tocDrawer?.classList.contains('open')) {
          closeToc();
        } else if (els.sidebar?.classList.contains('open-drawer')) {
          els.sidebar.classList.remove('open-drawer');
          els.sidebarOverlay.classList.remove('open');
        }
      }
    });
  }

  /**
   * 应用字号
   */
  function applyFontSize(size) {
    document.documentElement.style.setProperty('--reading-font-size', size + 'px');
    localStorage.setItem('study_font_size', size.toString());
  }

  /**
   * 加载完整多级目录树
   */
  async function loadTree() {
    try {
      const res = await fetch('/api/study/tree');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();

      if (json.code === 200 && Array.isArray(json.data)) {
        state.treeData = json.data;

        // 统计总文件数
        const totalFiles = countFiles(state.treeData);
        if (els.treeCountBadge) {
          els.treeCountBadge.textContent = `${totalFiles} 篇`;
        }

        // 自动展开当前激活文件的祖先路径
        ensureActivePathExpanded(state.currentPath);

        // 渲染树
        renderTree();
      }
    } catch (err) {
      console.error('[Study] 加载目录树失败:', err);
      if (els.treeContainer) {
        els.treeContainer.innerHTML = `<div class="tree-empty" style="color: var(--accent-red);">加载目录树失败: ${escapeHtml(err.message)}</div>`;
      }
    }
  }

  /**
   * 递归统计树中文件总数
   */
  function countFiles(nodes) {
    let count = 0;
    for (const node of nodes) {
      if (node.type === 'file') count++;
      if (node.children) count += countFiles(node.children);
    }
    return count;
  }

  /**
   * 确保当前文档的所有祖先文件夹都展开
   */
  function ensureActivePathExpanded(filePath) {
    if (!filePath) return;
    const parts = filePath.split('/');
    let current = '';
    for (let i = 0; i < parts.length - 1; i++) {
      current = current ? `${current}/${parts[i]}` : parts[i];
      state.expandedDirs.add(current);
    }
    saveExpandedDirs();
  }

  /**
   * 展开所有目录
   */
  function expandAllDirs(nodes) {
    for (const node of nodes) {
      if (node.type === 'dir') {
        state.expandedDirs.add(node.path);
        if (node.children) expandAllDirs(node.children);
      }
    }
  }

  /**
   * 持久化展开目录状态到 localStorage
   */
  function saveExpandedDirs() {
    try {
      localStorage.setItem('study_tree_expanded_dirs', JSON.stringify(Array.from(state.expandedDirs)));
    } catch (_) {}
  }

  /**
   * 渲染目录树到 DOM
   */
  function renderTree() {
    if (!els.treeContainer) return;

    const query = (state.searchQuery || '').toLowerCase();
    const fragment = document.createDocumentFragment();
    let matchedAny = false;

    function buildNodeDom(node, depth = 0) {
      // 搜索过滤检查
      if (query) {
        const matchesSelf = node.name.toLowerCase().includes(query);
        const matchesChild = node.children && nodeHasMatch(node, query);
        if (!matchesSelf && !matchesChild) {
          return null;
        }
      }

      matchedAny = true;
      const isExpanded = query ? true : state.expandedDirs.has(node.path);

      const nodeWrapper = document.createElement('div');
      nodeWrapper.className = `tree-node ${node.type} ${isExpanded ? 'expanded' : ''}`;
      nodeWrapper.setAttribute('data-path', node.path);
      nodeWrapper.style.setProperty('--depth', depth);

      const row = document.createElement('div');
      row.className = `tree-row ${state.currentPath === node.path ? 'active' : ''}`;
      row.style.paddingLeft = `${12 + depth * 14}px`;

      // 1. 折叠指示箭头 (目录特有)
      const chevron = document.createElement('span');
      chevron.className = 'tree-chevron';
      if (node.type === 'dir') {
        chevron.innerHTML = ICONS.chevronRight;
      }
      row.appendChild(chevron);

      // 2. 图标
      const icon = document.createElement('span');
      icon.className = 'tree-icon';
      if (node.type === 'dir') {
        icon.innerHTML = isExpanded ? ICONS.folderOpen : ICONS.folder;
      } else {
        icon.innerHTML = ICONS.file;
      }
      row.appendChild(icon);

      // 3. 标签文本 (支持高亮搜索)
      const label = document.createElement('span');
      label.className = 'tree-label';
      label.title = node.path;
      if (query && node.name.toLowerCase().includes(query)) {
        label.innerHTML = highlightMatch(node.name, query);
      } else {
        label.textContent = node.name;
      }
      row.appendChild(label);

      // 子节点渲染
      let childNodesDom = null;
      if (node.type === 'dir' && Array.isArray(node.children)) {
        childNodesDom = document.createElement('div');
        childNodesDom.className = 'tree-children';
        for (const child of node.children) {
          const childDom = buildNodeDom(child, depth + 1);
          if (childDom) childNodesDom.appendChild(childDom);
        }
      }

      // 行点击事件
      row.addEventListener('click', () => {
        if (node.type === 'dir') {
          toggleDir(node.path, nodeWrapper);
        } else {
          selectFile(node.path);
        }
      });

      nodeWrapper.appendChild(row);
      if (childNodesDom) {
        nodeWrapper.appendChild(childNodesDom);
      }

      return nodeWrapper;
    }

    for (const rootNode of state.treeData) {
      const dom = buildNodeDom(rootNode, 0);
      if (dom) fragment.appendChild(dom);
    }

    els.treeContainer.innerHTML = '';
    if (!matchedAny) {
      els.treeContainer.innerHTML = `<div class="tree-empty">未找到匹配的文档或目录</div>`;
    } else {
      els.treeContainer.appendChild(fragment);
    }
  }

  function nodeHasMatch(node, query) {
    if (node.name.toLowerCase().includes(query)) return true;
    if (node.children) {
      return node.children.some(child => nodeHasMatch(child, query));
    }
    return false;
  }

  /**
   * 切换目录展开/折叠
   */
  function toggleDir(dirPath, nodeEl) {
    if (state.expandedDirs.has(dirPath)) {
      state.expandedDirs.delete(dirPath);
      nodeEl?.classList.remove('expanded');
    } else {
      state.expandedDirs.add(dirPath);
      nodeEl?.classList.add('expanded');
    }
    saveExpandedDirs();

    // 更新文件夹图标
    const iconEl = nodeEl?.querySelector('.tree-icon');
    if (iconEl) {
      iconEl.innerHTML = nodeEl.classList.contains('expanded') ? ICONS.folderOpen : ICONS.folder;
    }
  }

  /**
   * 选择并加载文件（单画布直出，无需切换模式）
   */
  async function selectFile(filePath) {
    if (filePath === state.currentPath) return;

    // 移动端自动收起侧边栏抽屉
    if (window.innerWidth <= 992) {
      els.sidebar?.classList.remove('open-drawer');
      els.sidebarOverlay?.classList.remove('open');
    }

    await loadContent(filePath);
  }

  /**
   * 搜索词高亮辅助
   */
  function highlightMatch(text, query) {
    if (!query) return escapeHtml(text);
    const escapedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(${escapedQuery})`, 'gi');
    return escapeHtml(text).replace(regex, '<span class="search-highlight">$1</span>');
  }

  /**
   * 加载文档正文并直接写入 CodeMirror 6 Live Preview 画布
   */
  async function loadContent(filePath) {
    if (!filePath) return;

    // 如果当前有未保存内容，先自动保存落盘
    if (state.isDirty && state.currentPath && state.currentPath !== filePath) {
      await performSave(true);
    }

    try {
      const res = await fetch(`/api/study/content?path=${encodeURIComponent(filePath)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();

      if (json.code === 200 && json.data) {
        const data = json.data;

        state.currentPath = data.relPath;
        state.rawText = data.rawText || '';
        state.lastSavedText = state.rawText;
        state.isDirty = false;
        state.mtime = data.mtime;

        // 更新保存指示状态与字数
        updateSaveStatus('saved');
        updateWordCount(state.rawText);

        // 更新面包屑与页面标题
        updateBreadcrumb(data.relPath);
        document.title = `${data.name} · 考研备考知识库`;

        // 更新同步状态药丸
        updateSyncPill('connected', data.mtimeFormatted);

        // 确保编辑器已就绪并装载 Markdown
        initEditor();
        if (state.editor) {
          state.editor.setValue(state.rawText);
        }

        // 解析并更新 TOC 大纲
        if (data.toc && data.toc.length > 0) {
          state.toc = data.toc;
          renderToc(state.toc);
        } else {
          updateTocFromMarkdown(state.rawText);
        }

        // 记住最后打开的文件路径与 URL
        localStorage.setItem('study_last_file_path', data.relPath);
        updateUrlParams(data.relPath);

        // 高亮树中的当前行并展开祖先
        ensureActivePathExpanded(data.relPath);
        updateTreeActiveNode(data.relPath);

        // 建立 SSE 实时文件监听
        connectWatcher(data.relPath);
      } else {
        throw new Error(json.message || '文档装载失败');
      }
    } catch (err) {
      console.error('[Study] 加载文档出错:', err);
      showToast('装载文档失败: ' + err.message, 'error');
      updateSyncPill('disconnected');
    }
  }

  /**
   * 更新面包屑路径
   */
  function updateBreadcrumb(relPath) {
    if (!els.breadcrumbFile) return;
    els.breadcrumbFile.textContent = relPath;
    els.breadcrumbFile.title = relPath;
  }

  /**
   * 高亮树中的当前激活文件
   */
  function updateTreeActiveNode(relPath) {
    if (!els.treeContainer) return;
    const currentActives = els.treeContainer.querySelectorAll('.tree-row.active');
    currentActives.forEach(el => el.classList.remove('active'));

    const targetNode = els.treeContainer.querySelector(`.tree-node[data-path="${CSS.escape(relPath)}"] > .tree-row`);
    if (targetNode) {
      targetNode.classList.add('active');
    }
  }

  /**
   * 建立 Server-Sent Events (SSE) 文件热同步
   */
  function connectWatcher(filePath) {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }

    const sseUrl = `/api/study/watch?path=${encodeURIComponent(filePath)}`;
    const es = new EventSource(sseUrl);
    state.eventSource = es;

    es.onopen = () => {
      updateSyncPill('connected');
    };

    es.onmessage = (e) => {
      try {
        const payload = JSON.parse(e.data);
        if (payload.event === 'change') {
          // 如果用户当前有正在编辑且尚未保存的草稿，保护用户工作区
          if (state.isDirty) {
            console.warn('[StudySSE] 磁盘文件已在外部被修改，当前未覆盖正在编辑的草稿');
            showToast('外部文件已修改，当前未覆盖未保存的草稿', 'info');
            return;
          }

          console.log('[StudySSE] 检测到本地磁盘修改，热更新画布:', payload);
          updateSyncPill('syncing');
          loadContent(state.currentPath);
        }
      } catch (_) {}
    };

    es.onerror = () => {
      updateSyncPill('disconnected');
    };
  }

  /**
   * 更新同步状态指示药丸
   */
  function updateSyncPill(status, timeText) {
    if (!els.syncPill) return;

    els.syncPill.className = 'sync-status-pill ' + status;
    const label = els.syncTimeText;

    if (status === 'connected') {
      label.textContent = timeText ? `已同步 · ${timeText}` : '实时同步';
    } else if (status === 'syncing') {
      label.textContent = '更新中...';
    } else {
      label.textContent = '重连中';
    }
  }

  /**
   * 从 Markdown 正文中实时提取大纲标题
   */
  function updateTocFromMarkdown(mdText) {
    const lines = (mdText || '').split('\n');
    const list = [];
    for (const line of lines) {
      const match = line.match(/^(#{1,6})\s+(.+)$/);
      if (match) {
        const level = match[1].length;
        const text = match[2].trim().replace(/[*_`#]/g, '');
        list.push({ level, text, raw: line });
      }
    }
    state.toc = list;
    renderToc(list);
  }

  /**
   * 渲染大纲目录并在点击时滚动定位 CodeMirror 6
   */
  function renderToc(tocList) {
    if (!els.tocList) return;
    if (!tocList || tocList.length === 0) {
      els.tocList.innerHTML = '<div style="color: var(--text-faint); padding: 12px; font-size: 0.85em;">本文暂无标题大纲</div>';
      return;
    }

    els.tocList.innerHTML = tocList.map((item, idx) => `
      <div class="toc-item level-${item.level}" data-idx="${idx}" data-text="${escapeHtml(item.text)}">
        ${escapeHtml(item.text)}
      </div>
    `).join('');

    els.tocList.querySelectorAll('.toc-item').forEach(el => {
      el.addEventListener('click', () => {
        const headingText = el.getAttribute('data-text');
        scrollToHeadingInEditor(headingText);
        closeToc();
      });
    });
  }

  /**
   * 在 CodeMirror 6 编辑画布中平滑滚动至对应标题
   */
  function scrollToHeadingInEditor(headingText) {
    if (!state.editor || !state.editor.view) return;
    const view = state.editor.view;
    const doc = view.state.doc;

    for (let i = 1; i <= doc.lines; i++) {
      const line = doc.line(i);
      if (line.text.includes(headingText)) {
        view.dispatch({
          selection: { anchor: line.from },
          scrollIntoView: true
        });
        view.focus();
        break;
      }
    }
  }

  /**
   * 大纲抽屉开闭
   */
  function toggleToc() {
    if (!els.tocDrawer) return;
    const isOpen = els.tocDrawer.classList.contains('open');
    if (isOpen) {
      closeToc();
    } else {
      els.tocDrawer.classList.add('open');
      els.tocOverlay?.classList.add('open');
    }
  }

  function closeToc() {
    els.tocDrawer?.classList.remove('open');
    els.tocOverlay?.classList.remove('open');
  }

  /**
   * 更新 URL 查询参数
   */
  function updateUrlParams(filePath) {
    const url = new URL(window.location);
    url.searchParams.set('path', filePath);
    url.searchParams.delete('folder');
    url.searchParams.delete('file');
    window.history.replaceState({}, '', url);
  }

  /**
   * Toast 提示组件
   */
  let toastTimer = null;
  function showToast(message, type = 'info') {
    if (!els.toastContainer) return;

    clearTimeout(toastTimer);
    const toast = document.createElement('div');
    toast.className = `study-toast toast-${type}`;
    toast.textContent = message;

    els.toastContainer.innerHTML = '';
    els.toastContainer.appendChild(toast);

    requestAnimationFrame(() => {
      toast.classList.add('show');
    });

    toastTimer = setTimeout(() => {
      toast.classList.remove('show');
      setTimeout(() => {
        toast.remove();
      }, 250);
    }, 2400);
  }

  /**
   * HTML 安全转义
   */
  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // 启动入口
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
