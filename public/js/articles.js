/**
 * Pulse Monitor - Articles & Blog Unified Content Core (Headless CMS + Astro Reader)
 * Single Source of Truth (SSOT) compliant with AGENTS.md & headless_blog_unification spec
 */
(function () {
  'use strict';

  // State Management
  const state = {
    articles: [],
    pillars: {},
    activePillar: 'all',
    searchQuery: '',
    currentArticle: null,
    isImporting: false,
    isPublishing: false
  };

  // DOM Elements cache
  let dom = {};

  function cacheDom() {
    dom = {
      container: document.getElementById('view-articles-container'),
      listView: document.getElementById('articles-list-view'),
      detailView: document.getElementById('articles-detail-view'),
      grid: document.getElementById('articles-grid'),
      countBadge: document.getElementById('articles-count-badge'),
      searchInput: document.getElementById('articles-search-input'),
      pillarFilter: document.getElementById('articles-pillar-filter'),
      openBlogBtn: document.getElementById('btn-articles-open-blog'),
      openWebBtn: document.getElementById('btn-article-open-web'),
      backBtn: document.getElementById('btn-articles-back'),
      gestureIndicator: document.getElementById('article-gesture-indicator'),
      // Detail view controls
      publishBtn: document.getElementById('btn-article-publish'),
      deleteBtn: document.getElementById('btn-article-delete'),
      // Seamless Astro Blog frame container
      astroFrame: document.getElementById('article-astro-frame')
    };
  }

  /**
   * Safe toast notification wrapper
   */
  function toast(msg, duration) {
    if (window.PulseUtils?.showToast) {
      window.PulseUtils.showToast(msg, duration);
    } else {
      console.log('[Articles Toast]', msg);
    }
  }

  /**
   * Escape HTML safely
   */
  function esc(s) {
    if (window.PulseUtils?.escapeHtml) return window.PulseUtils.escapeHtml(s);
    if (!s) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /**
   * Fetch Pillars definitions
   */
  async function loadPillars() {
    try {
      const res = await fetch('/api/articles/pillars');
      if (res.ok) {
        const json = await res.json();
        state.pillars = json.data || {};
        renderPillarFilter();
      }
    } catch (err) {
      console.error('[Articles] Failed loading pillars:', err);
    }
  }

  function renderPillarFilter() {
    if (!dom.pillarFilter) return;
    const items = [
      { id: 'all', name: '全部长文', icon: '🌐' },
      ...Object.values(state.pillars)
    ];

    dom.pillarFilter.innerHTML = items.map(p => `
      <button class="pillar-pill pillar-pill-${p.id} ${state.activePillar === p.id ? 'active' : ''}" data-pillar="${p.id}">
        <span>${p.icon}</span>
        <span>${p.name}</span>
      </button>
    `).join('');

    dom.pillarFilter.querySelectorAll('.pillar-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        state.activePillar = btn.dataset.pillar;
        dom.pillarFilter.querySelectorAll('.pillar-pill').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        fetchArticles();
      });
    });
  }

  /**
   * Fetch Articles from Backend
   */
  async function fetchArticles() {
    try {
      const params = new URLSearchParams();
      if (state.activePillar !== 'all') params.set('pillar', state.activePillar);
      if (state.searchQuery) params.set('search', state.searchQuery);

      const res = await fetch(`/api/articles?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      state.articles = json.data || [];
      renderArticleGrid();
      updateNavArticlesDot();
    } catch (err) {
      console.error('[Articles] Failed fetching articles:', err);
      toast('长文列表同步失败: ' + err.message);
    }
  }

  /**
   * Update Nav Tab dot count
   */
  function updateNavArticlesDot() {
    const dot = document.getElementById('nav-articles-count-dot');
    if (dot) {
      const count = state.articles.length;
      dot.textContent = String(count);
      dot.classList.toggle('hidden', count === 0);
    }
    if (dom.countBadge) {
      dom.countBadge.textContent = `共 ${state.articles.length} 篇长文`;
    }
  }

  /**
   * Render Article Cards
   */
  function renderArticleGrid() {
    if (!dom.grid) return;
    if (state.articles.length === 0) {
      dom.grid.innerHTML = `
        <div style="grid-column: 1 / -1; text-align: center; padding: 48px 20px; color: #94a3b8; background: rgba(0,0,0,0.2); border-radius: 12px; border: 1px dashed rgba(255,255,255,0.08);">
          <div style="font-size: 2.2rem; margin-bottom: 12px;">📚</div>
          <div style="font-size: 1.05rem; font-weight: 600; color: #f8f8f2;">暂无符合条件的长文</div>
          <p style="font-size: 0.84rem; margin-top: 6px;">长文由 AI 协同编写落库，此处提供沉浸阅读与发布对账服务</p>
        </div>
      `;
      return;
    }

    dom.grid.innerHTML = state.articles.map(article => {
      const pillarInfo = article.pillar_info || { name: '未归类', icon: '📝' };
      const statusClass = article.status === 'published' ? 'status-tag-published' : 'status-tag-draft';
      const statusText = article.status === 'published' ? '发布标记' : '草稿';
      const dateText = window.PulseUtils?.formatRelativeTime(article.updated_at) || article.updated_at.slice(0, 10);

      const tagsHtml = (article.tags || []).slice(0, 4).map(t => `
        <span class="article-tag-chip">#${esc(t)}</span>
      `).join('');

      return `
        <article class="article-card" data-id="${article.id}">
          <div>
            <div class="article-card-header">
              <span class="article-pillar-badge badge-pillar-${article.category_pillar}">
                <span>${pillarInfo.icon}</span>
                <span>${esc(pillarInfo.name.split('与')[0])}</span>
              </span>
              <span class="article-status-tag ${statusClass}">${statusText}</span>
            </div>
            <h3 class="article-card-title">${esc(article.title)}</h3>
            <p class="article-card-summary">${esc(article.summary || '无摘要描述...')}</p>
          </div>

          <div>
            <div class="article-tags-row" style="margin-bottom: 10px;">${tagsHtml}</div>
            <div class="article-card-footer">
              <div class="article-meta-group">
                <span>约 ${article.word_count || 0} 字</span>
                <span class="article-cite-badge" title="引用的闪念微记数量">💬 ${article.cited_memo_count || 0} 引用</span>
              </div>
              <span>${dateText}</span>
            </div>
          </div>
        </article>
      `;
    }).join('');

    dom.grid.querySelectorAll('.article-card').forEach(card => {
      card.addEventListener('click', () => {
        const id = card.dataset.id;
        openArticleDetail(id);
      });
    });
  }

  /**
   * Open Article Detail (Seamless Astro Reader via iframe)
   */
  async function openArticleDetail(id) {
    try {
      if (typeof window.switchView === 'function' && dom.container?.classList.contains('hidden')) {
        window.switchView('articles');
      }
      const res = await fetch(`/api/articles/${id}`);
      if (!res.ok) throw new Error('Article not found');
      const json = await res.json();
      state.currentArticle = json.data;

      // Switch to pure reading detail view
      dom.listView?.classList.add('hidden');
      dom.detailView?.classList.remove('hidden');

      if (dom.astroFrame && state.currentArticle.slug) {
        dom.astroFrame.src = '/blog-preview/' + encodeURIComponent(state.currentArticle.slug) + '/';
      }

      window.scrollTo({ top: 0, behavior: 'smooth' });

      // Push history state for seamless browser back button integration
      try {
        history.pushState({ pulseArticleId: id }, '', '#article-' + id);
      } catch (_) {}
    } catch (err) {
      console.error('[Articles] Failed opening article:', err);
      toast('打开长文失败: ' + err.message);
    }
  }

  /**
   * Remove Memo Citation (API helper)
   */
  async function removeCite(memoId) {
    if (!state.currentArticle || !memoId) return;
    try {
      const res = await fetch(`/api/articles/${state.currentArticle.id}/cite-memo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memo_id: memoId, action: 'remove' })
      });
      if (res.ok) {
        toast('已解除微记引用');
        openArticleDetail(state.currentArticle.id);
      }
    } catch (e) {
      toast('解绑失败: ' + e.message);
    }
  }

  /**
   * Publish Article to Local Git Repository
   */
  async function publishToBlog() {
    if (!state.currentArticle || state.currentArticle.id === 'new') {
      toast('长文未就绪');
      return;
    }

    const confirmed = confirm(
      `确定要将长文《${state.currentArticle.title}》导出至本地博客仓库并执行 Git 提交吗？\n` +
      `将保留文章元数据并写入本地博客目录；此操作不会推送或部署网站。`
    );
    if (!confirmed) return;

    try {
      toast('正在导出博文并执行 Git Commit...');
      const res = await fetch(`/api/articles/${state.currentArticle.id}/publish-git`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      if (!res.ok) {
        const errJson = await res.json();
        throw new Error(errJson.error || `HTTP ${res.status}`);
      }
      const json = await res.json();
      toast(json.data.gitStatus === 'git_already_up_to_date'
        ? '本地文件与 Git 一致，无需新提交；尚未部署。'
        : '本地 Git 提交完成，尚未部署。');
      await openArticleDetail(state.currentArticle.id);
      fetchArticles();
    } catch (err) {
      console.error('[Articles] Publish error:', err);
      toast('本地提交失败: ' + err.message);
    }
  }

  /**
   * Delete Article
   */
  async function deleteCurrentArticle() {
    if (!state.currentArticle || state.currentArticle.id === 'new') return;
    const confirmed = confirm(`确定要永久删除《${state.currentArticle.title}》吗？此操作不可逆。`);
    if (!confirmed) return;

    try {
      const res = await fetch(`/api/articles/${state.currentArticle.id}`, {
        method: 'DELETE'
      });
      if (res.ok) {
        toast('长文已删除');
        returnToListView();
        fetchArticles();
      }
    } catch (err) {
      toast('删除失败: ' + err.message);
    }
  }

  /**
   * Import Local Posts (Utility)
   */
  async function importLocalPosts() {
    if (state.isImporting) return;
    state.isImporting = true;
    toast('正在扫描本地博客 _posts 目录...');

    try {
      const res = await fetch('/api/articles/import-local', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const count = json.data?.importedCount || 0;
      toast(`扫描导入成功！共处理 ${count} 篇博文`);
      fetchArticles();
    } catch (err) {
      console.error('[Articles] Import failed:', err);
      toast('本地博文扫描失败: ' + err.message);
    } finally {
      state.isImporting = false;
    }
  }

  /**
   * Return to List View
   */
  function returnToListView(syncHistory = true) {
    if (!state.currentArticle) return;
    state.currentArticle = null;
    if (dom.astroFrame) {
      dom.astroFrame.src = 'about:blank';
    }
    dom.detailView?.classList.add('hidden');
    dom.listView?.classList.remove('hidden');

    // Clean URL hash if returning to list
    if (syncHistory && window.location.hash.startsWith('#article-')) {
      try {
        history.pushState(null, '', window.location.pathname + window.location.search);
      } catch (_) {}
    }
  }

  /**
   * Bind DOM Events
   */
  function bindEvents() {
    // Search with 300ms debounce
    let searchTimer = null;
    dom.searchInput?.addEventListener('input', (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.searchQuery = e.target.value.trim();
        fetchArticles();
      }, 300);
    });

    // Navigation and external links
    dom.backBtn?.addEventListener('click', () => returnToListView(true));

    dom.openBlogBtn?.addEventListener('click', () => {
      window.open('https://unendev.github.io/', '_blank', 'noopener,noreferrer');
    });

    dom.openWebBtn?.addEventListener('click', () => {
      if (!state.currentArticle) return;
      const slug = state.currentArticle.slug;
      if (slug) {
        window.open(`https://unendev.github.io/${encodeURIComponent(slug)}/`, '_blank', 'noopener,noreferrer');
      } else {
        window.open('https://unendev.github.io/', '_blank', 'noopener,noreferrer');
      }
    });

    // Operations (Publish and Delete)
    dom.publishBtn?.addEventListener('click', publishToBlog);
    dom.deleteBtn?.addEventListener('click', deleteCurrentArticle);

    // Initialize Mouse Gestures, Quick-Back Button, and Key Shortcuts
    initGestureAndKeyboardNavigation();
  }

  /**
   * Setup Mouse Gestures, Back Button, and Keyboard Shortcuts
   */
  function initGestureAndKeyboardNavigation() {
    // Helper: check if Astro iframe media lightbox is currently open
    function closeIframeLightboxIfOpen() {
      try {
        const frameDoc = dom.astroFrame?.contentDocument || dom.astroFrame?.contentWindow?.document;
        const lightbox = frameDoc?.getElementById('mermaid-lightbox');
        if (lightbox && lightbox.classList.contains('active')) {
          frameDoc.getElementById('lightbox-close')?.click();
          return true;
        }
      } catch (_) {}
      return false;
    }

    // 1. 键盘 Esc 快速返回（优先关闭站内或 iframe 内的图片/图表灯箱）
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        if (closeIframeLightboxIfOpen()) return;
        if (state.currentArticle) {
          returnToListView(true);
          toast('已返回长文列表');
        }
      }
    });

    // Same-origin iframe Esc listener & internal preview route bridge
    dom.astroFrame?.addEventListener('load', () => {
      try {
        const frameDoc = dom.astroFrame.contentDocument || dom.astroFrame.contentWindow?.document;
        if (frameDoc) {
          frameDoc.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && state.currentArticle) {
              if (e.defaultPrevented) return;
              const lightbox = frameDoc.getElementById('mermaid-lightbox');
              if (lightbox && lightbox.classList.contains('active')) return;
              returnToListView(true);
              toast('已返回长文列表');
            }
          });

          frameDoc.addEventListener('click', (e) => {
            const anchor = e.target?.closest?.('a[href]');
            if (!anchor) return;
            const rawHref = anchor.getAttribute('href') || '';
            if (!rawHref || rawHref.startsWith('#') || anchor.target === '_blank') return;

            let parsedUrl;
            try {
              parsedUrl = new URL(rawHref, dom.astroFrame.contentWindow?.location?.href || window.location.origin);
            } catch (_) {
              return;
            }
            if (parsedUrl.origin !== window.location.origin) return;

            const path = parsedUrl.pathname;
            if (
              path.startsWith('/blog-preview/') ||
              path.startsWith('/api/') ||
              path.startsWith('/images/') ||
              path.startsWith('/_astro/')
            ) {
              return;
            }

            e.preventDefault();
            const cleanSlug = decodeURIComponent(path).replace(/^\/+|\/+$/g, '');
            const matchedArticle = cleanSlug
              ? state.articles.find((a) => a.slug === cleanSlug)
              : null;

            if (matchedArticle) {
              openArticleDetail(matchedArticle.id);
              return;
            }

            dom.astroFrame.src = `/blog-preview${path}${parsedUrl.search}${parsedUrl.hash}`;
          });
        }
      } catch (_) {}
    });

    // 2. 鼠标侧键 (Back 键: e.button === 3)
    window.addEventListener('mouseup', (e) => {
      if (e.button === 3 && state.currentArticle) {
        e.preventDefault();
        e.stopPropagation();
        returnToListView(true);
        toast('已通过鼠标侧键返回长文列表');
      }
    });

    // 3. 浏览器前进/后退 (PopState)
    window.addEventListener('popstate', (e) => {
      if (state.currentArticle && (!e.state || !e.state.pulseArticleId)) {
        returnToListView(false);
      }
    });

    // 4. 鼠标右键向左拖拽手势 (Right-Drag Left Gesture)
    let isRightMouseDown = false;
    let gestureStartX = 0;
    let gestureStartY = 0;
    let isGestureTriggered = false;
    let suppressNextContextMenu = false;

    const indicator = dom.gestureIndicator;

    dom.detailView?.addEventListener('mousedown', (e) => {
      if (e.button === 2 && state.currentArticle) {
        isRightMouseDown = true;
        gestureStartX = e.clientX;
        gestureStartY = e.clientY;
        isGestureTriggered = false;
      }
    });

    window.addEventListener('mousemove', (e) => {
      if (!isRightMouseDown || !state.currentArticle) return;
      const dx = e.clientX - gestureStartX;
      const dy = e.clientY - gestureStartY;

      // 向左滑动水平位移达到 45px，且水平分量占优
      if (dx < -45 && Math.abs(dx) > Math.abs(dy) * 1.1) {
        isGestureTriggered = true;
        suppressNextContextMenu = true;
        if (indicator) {
          indicator.classList.remove('hidden');
        }
      } else if (dx > -20 && isGestureTriggered) {
        // 用户折返滑动，取消触发
        isGestureTriggered = false;
        if (indicator) {
          indicator.classList.add('hidden');
        }
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 2 && isRightMouseDown) {
        isRightMouseDown = false;
        if (indicator) {
          indicator.classList.add('hidden');
        }
        if (isGestureTriggered && state.currentArticle) {
          isGestureTriggered = false;
          returnToListView(true);
          toast('已通过向左滑动手势返回长文列表');
        }
      }
    });

    // 阻断手势成功后的浏览器默认右键菜单
    window.addEventListener('contextmenu', (e) => {
      if (suppressNextContextMenu) {
        e.preventDefault();
        suppressNextContextMenu = false;
      }
    }, true);

    // 5. 触摸屏/触控板边缘向右滑动手势 (Touch Edge Swipe)
    let touchStartX = 0;
    let touchStartY = 0;
    dom.detailView?.addEventListener('touchstart', (e) => {
      if (e.touches.length === 1 && state.currentArticle) {
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
      }
    }, { passive: true });

    dom.detailView?.addEventListener('touchend', (e) => {
      if (!state.currentArticle) return;
      if (e.changedTouches.length === 1) {
        const dx = e.changedTouches[0].clientX - touchStartX;
        const dy = e.changedTouches[0].clientY - touchStartY;
        // 左边缘附近向右滑 > 70px
        if (touchStartX < 70 && dx > 70 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          returnToListView(true);
          toast('已滑动返回长文列表');
        }
      }
    }, { passive: true });
  }

  /**
   * Initialize module
   */
  async function init() {
    cacheDom();
    bindEvents();
    await loadPillars();
    await fetchArticles();

    // Support direct deep linking via URL hash (#article-<id>)
    if (window.location.hash.startsWith('#article-')) {
      const targetId = window.location.hash.replace('#article-', '').trim();
      if (targetId) {
        openArticleDetail(targetId);
      }
    }

    window.addEventListener('hashchange', () => {
      if (window.location.hash.startsWith('#article-')) {
        const targetId = window.location.hash.replace('#article-', '').trim();
        if (targetId && state.currentArticle?.id !== targetId) {
          openArticleDetail(targetId);
        }
      }
    });
  }

  // Auto initialize on DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // Public Interface
  window.ArticlesApp = {
    init,
    refresh: fetchArticles,
    openArticleDetail,
    removeCite,
    publishToBlog,
    importLocalPosts
  };

})();
