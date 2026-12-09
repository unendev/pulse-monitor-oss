/**
 * 记忆台 · 考研错题间隔复测 (独立工作台)
 * 复用后端 /api/study/srs/* 接口与本地 KaTeX
 */

(function () {
  'use strict';

  const SRS_REDLINE_SECONDS = 25 * 60;
  const SUBJECT_STORAGE_KEY = 'memory_active_subject';

  function loadSavedSubject() {
    try {
      const saved = localStorage.getItem(SUBJECT_STORAGE_KEY);
      return !saved || saved === 'all' ? '双科速刷混排' : saved;
    } catch (_) {
      return '双科速刷混排';
    }
  }

  function saveSubject(subj) {
    try {
      localStorage.setItem(SUBJECT_STORAGE_KEY, subj || '双科速刷混排');
    } catch (_) {}
  }

  const state = {
    viewMode: 'due',
    activeSubject: loadSavedSubject(),
    activeMode: 'all',
    speedStageFilter: 'all',
    speedTypeFilter: 'all',
    allStatusFilter: 'all',
    dueCards: [],
    allCards: [],
    allLoaded: false,
    allIndex: 0,
    allFlipped: false,
    stats: null,
    flipped: false,
    noteSaving: false,
    inlineNoteCardId: null,
    inlineNoteDraft: '',
    mobileFiltersCollapsed: false,
    cardStartedAt: 0,
    cardElapsedSeconds: 0,
    timerId: null,
    submitting: false
  };

  const container = document.getElementById('memory-srs-container');
  const toastContainer = document.getElementById('memory-toast-container');

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDuration(totalSeconds) {
    const sec = Math.max(0, Math.floor(totalSeconds || 0));
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  let toastTimer = null;
  function showToast(message, type = 'info') {
    if (!toastContainer) return;
    clearTimeout(toastTimer);
    const toast = document.createElement('div');
    toast.className = `memory-toast toast-${type}`;
    toast.textContent = message;
    toastContainer.innerHTML = '';
    toastContainer.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('show'));
    toastTimer = setTimeout(() => {
      toast.classList.remove('show');
      setTimeout(() => toast.remove(), 250);
    }, 2400);
  }

  function renderMath(text) {
    if (!text) return '';
    const tokens = [];
    const saveToken = (html) => {
      const key = `@@SRS_MATH_${tokens.length}@@`;
      tokens.push(html);
      return key;
    };

    let processed = String(text).replace(/\r\n/g, '\n');

    processed = processed.replace(/```[\w-]*\n([\s\S]*?)```/g, (_, code) => {
      return saveToken(`<pre class="srs-code-block"><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
    });

    processed = processed.replace(/`([^`\n]+)`/g, (_, code) => {
      return saveToken(`<code class="srs-inline-code">${escapeHtml(code)}</code>`);
    });

    processed = processed.replace(/!\[([^\]\n]*)\]\(([^)\n]+)\)/g, (fullMatch, alt, rawSrc) => {
      const src = String(rawSrc || '').trim();
      if (!src.startsWith('/memory/assets/') || src.includes('..') || /[\s"'<>\\]/.test(src)) {
        return fullMatch;
      }
      return saveToken(
        `<div class="srs-img-wrap"><img class="srs-card-img" src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy"></div>`
      );
    });

    processed = processed.replace(/\$\$([\s\S]*?)\$\$/g, (_, formula) => {
      if (window.katex) {
        try {
          return saveToken(
            `<div class="srs-math-block">${window.katex.renderToString(formula.trim(), { displayMode: true, throwOnError: false })}</div>`
          );
        } catch (_) {}
      }
      return saveToken(`<pre class="srs-math-fallback">${escapeHtml(formula.trim())}</pre>`);
    });

    processed = processed.replace(/(?<!\\|\$)\$(?!\$)(.+?)(?<!\\|\$)\$/g, (_, formula) => {
      if (window.katex) {
        try {
          return saveToken(
            window.katex.renderToString(formula.trim(), { displayMode: false, throwOnError: false })
          );
        } catch (_) {}
      }
      return saveToken(`<code>$${escapeHtml(formula)}$</code>`);
    });

    processed = processed.replace(
      /(^|\n)(\|.+\|)\n(\|[\s:|-]+\|)((?:\n\|.+\|)+)/g,
      (_, lead, headerLine, _sepLine, bodyLines) => {
        const parseRow = (line) =>
          line
            .trim()
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map(cell => escapeHtml(cell.trim()).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>'));
        const headers = parseRow(headerLine).map(c => `<th>${c}</th>`).join('');
        const rows = bodyLines
          .trim()
          .split('\n')
          .map(r => `<tr>${parseRow(r).map(c => `<td>${c}</td>`).join('')}</tr>`)
          .join('');
        return `${lead}${saveToken(
          `<div class="srs-table-wrap"><table class="srs-md-table"><thead><tr>${headers}</tr></thead><tbody>${rows}</tbody></table></div>`
        )}`;
      }
    );

    let safeHtml = escapeHtml(processed)
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|\n)- /g, '$1• ')
      .replace(/\n/g, '<br>');
    while (/@@SRS_MATH_(\d+)@@/.test(safeHtml)) {
      safeHtml = safeHtml.replace(/@@SRS_MATH_(\d+)@@/g, (_, idx) => tokens[Number(idx)] || '');
    }
    return safeHtml;
  }

  function stopTimer() {
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
  }

  function updateTimerDom() {
    const timerEl = document.getElementById('srs-card-timer');
    const todayTimeEl = document.getElementById('srs-today-time-pill');
    const currentElapsed = getActiveDueList().length > 0
      ? Math.floor((Date.now() - state.cardStartedAt) / 1000)
      : 0;
    state.cardElapsedSeconds = Math.max(0, currentElapsed);

    if (timerEl) {
      timerEl.textContent = formatDuration(state.cardElapsedSeconds);
    }
    if (todayTimeEl) {
      const baseSeconds = state.stats?.todayElapsedSeconds || 0;
      const totalToday = baseSeconds + state.cardElapsedSeconds;
      todayTimeEl.textContent = `今日累计 ${formatDuration(totalToday)}`;
    }
  }

  function startTimer() {
    stopTimer();
    if (getActiveDueList().length === 0) {
      updateTimerDom();
      return;
    }
    state.cardStartedAt = Date.now();
    state.cardElapsedSeconds = 0;
    updateTimerDom();
    state.timerId = setInterval(updateTimerDom, 1000);
  }

  function buildSubjectQuery() {
    if (!state.activeSubject || state.activeSubject === 'all') return '';
    return `?subject=${encodeURIComponent(state.activeSubject)}`;
  }

  function buildDueQuery() {
    const params = new URLSearchParams();
    if (state.activeSubject && state.activeSubject !== 'all') {
      params.set('subject', state.activeSubject);
    }
    if (isSpeedBrushSubject(state.activeSubject)) {
      if (state.speedTypeFilter && state.speedTypeFilter !== 'all') {
        params.set('kind', state.speedTypeFilter);
      }
      if (state.speedStageFilter && state.speedStageFilter !== 'all') {
        params.set('stage', state.speedStageFilter);
      }
    }
    if (state.activeMode && state.activeMode !== 'all') {
      params.set('mode', state.activeMode);
    }
    const qs = params.toString();
    return qs ? `?${qs}` : '';
  }

  async function loadDue() {
    if (!container) return;
    if (!state.stats) {
      container.innerHTML = '<div class="srs-loading">正在加载今日到期卡片...</div>';
    }
    try {
      const res = await fetch(`/api/study/srs/due${buildDueQuery()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.code !== 200) throw new Error(json.message || '加载失败');

      state.dueCards = json.data.dueCards || [];
      state.stats = json.data.stats || null;
      state.flipped = false;
      render();
      if (state.viewMode === 'due') startTimer();
    } catch (err) {
      console.error('[Memory] 加载失败:', err);
      container.innerHTML = `<div class="srs-empty-box"><p>加载 SRS 队列失败：${escapeHtml(err.message)}</p></div>`;
    }
  }

  async function loadAll() {
    if (!container) return;
    container.innerHTML = '<div class="srs-loading">正在加载全部卡片...</div>';
    try {
      const res = await fetch(`/api/study/srs/all${buildSubjectQuery()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.code !== 200) throw new Error(json.message || '加载失败');

      state.allCards = json.data.cards || [];
      state.stats = json.data.stats || state.stats;
      state.allLoaded = true;
      state.allIndex = Math.max(0, Math.min(state.allCards.length - 1, state.allIndex));
      render();
    } catch (err) {
      console.error('[Memory] 加载全部卡片失败:', err);
      container.innerHTML = `<div class="srs-empty-box"><p>加载全部卡片失败：${escapeHtml(err.message)}</p></div>`;
    }
  }

  async function switchSubject(subject) {
    const nextSubject = subject || 'all';
    if (state.activeSubject === nextSubject) return;
    state.activeSubject = nextSubject;
    saveSubject(nextSubject);
    if (nextSubject !== 'all' && nextSubject !== '数学一') {
      state.activeMode = 'all';
    }
    state.speedStageFilter = 'all';
    state.speedTypeFilter = 'all';
    state.allStatusFilter = 'all';
    state.allLoaded = false;
    state.allIndex = 0;
    state.allFlipped = false;
    state.flipped = false;
    state.inlineNoteCardId = null;
    state.inlineNoteDraft = '';
    stopTimer();
    if (state.viewMode === 'all') {
      await loadAll();
    } else {
      await loadDue();
    }
  }

  function isMath408GroupSubject(subj) {
    const s = String(subj || '');
    return s === '双科速刷混排' || s === '数学一-真题速刷' || s === '408-真题速刷' || s === '数学一' || s === '408';
  }

  function isSpeedBrushSubject(subj) {
    const s = String(subj || '');
    return s === '双科速刷混排' || s === '408-真题速刷' || s === '政治-肖四速刷' || s.endsWith('-真题速刷');
  }

  function isSpeedBrushCard(card) {
    return String(card?.subject || '').endsWith('-真题速刷');
  }

  function getSpeedQuestionKind(card) {
    return card?.questionType === 'frq' ? 'frq' : 'obj';
  }

  function matchesSpeedType(card) {
    if (!isSpeedBrushSubject(state.activeSubject) || !state.speedTypeFilter || state.speedTypeFilter === 'all') {
      return true;
    }
    return getSpeedQuestionKind(card) === state.speedTypeFilter;
  }

  function renderSpeedKindBadge(card) {
    if (!isSpeedBrushCard(card)) return '';
    return getSpeedQuestionKind(card) === 'frq'
      ? '<span class="srs-kind-badge kind-frq">大题</span>'
      : '<span class="srs-kind-badge kind-obj">选择/填空</span>';
  }

  function getSpeedBrushStage(card) {
    if (card?.speedStage) return card.speedStage;
    return card?.pendingWriteback === true ? 'pending_wb' : 'unbrushed';
  }

  function renderSpeedStageBadge(card) {
    if (!isSpeedBrushCard(card)) return '';
    const stage = getSpeedBrushStage(card);
    if (stage === 'pending_wb') {
      return '<span class="srs-stage-badge stage-pending">待助手回写</span>';
    }
    if (stage === 'written_back') {
      const v = String(card.writebackVerdict || '');
      if (v === '错或盲区') return '<span class="srs-stage-badge stage-wb-wrong">已回写 · 曾错</span>';
      if (v === '半偏') return '<span class="srs-stage-badge stage-wb-partial">已回写 · 曾偏</span>';
      return '<span class="srs-stage-badge stage-wb-partial">已回写 · 待复刷</span>';
    }
    if (stage === 'unbrushed') {
      return '<span class="srs-stage-badge stage-new">未刷</span>';
    }
    return '<span class="srs-stage-badge stage-seen">已刷待巩固</span>';
  }

  const DIFF_CLASS_MAP = {
    基础: 'meta-diff-easy',
    中档: 'meta-diff-mid',
    难题: 'meta-diff-hard'
  };
  const FREQ_CLASS_MAP = {
    高频: 'meta-freq-high',
    中频: 'meta-freq-mid',
    低频: 'meta-freq-low'
  };

  function renderFrontMetaBadges(card) {
    const parts = [];
    const diff = String(card?.difficulty || '').trim();
    const freq = String(card?.frequency || '').trim();
    if (diff) {
      parts.push(`<span class="srs-meta-badge ${DIFF_CLASS_MAP[diff] || 'meta-diff-mid'}">${escapeHtml(diff)}</span>`);
    }
    if (freq) {
      parts.push(`<span class="srs-meta-badge ${FREQ_CLASS_MAP[freq] || 'meta-freq-mid'}">${escapeHtml(freq)}</span>`);
    }
    return parts.join('');
  }

  function renderKnowledgePointBack(card) {
    const kp = String(card?.knowledgePoint || '').trim();
    if (!kp) return '';
    return `<div class="srs-kp-strip"><span class="srs-kp-label">考点</span><span class="srs-kp-value">${escapeHtml(kp)}</span></div>`;
  }

  function renderResolvedNotesBack(card) {
    const items = Array.isArray(card?.resolvedNotes) ? card.resolvedNotes : [];
    if (!items.length) return '';
    const rows = items.slice(-3).reverse().map(entry => {
      const meta = [entry.at, entry.verdict].filter(Boolean).join(' · ');
      return `<div class="srs-resolved-note-item">${meta ? `<span class="srs-resolved-note-meta">${escapeHtml(meta)}</span>` : ''}<div class="srs-resolved-note-text">${escapeHtml(entry.note || '')}</div></div>`;
    }).join('');
    return `
      <details class="srs-source-details">
        <summary>历史口述记录 (${items.length})</summary>
        <div class="srs-source-body">${rows}</div>
      </details>
    `;
  }

  function hasAnyNote(card) {
    return Boolean((card?.note && String(card.note).trim()) || (Array.isArray(card?.resolvedNotes) && card.resolvedNotes.length > 0));
  }

  function getActiveDueList() {
    return state.dueCards || [];
  }

  async function saveInlineNoteIfDirty(card, markPending = true) {
    const inlineInput = document.getElementById('srs-inline-note-input');
    const currentDraft = inlineInput ? inlineInput.value : state.inlineNoteDraft;
    const trimmedDraft = String(currentDraft || '').trim();
    const prevNote = String(card.note || '').trim();
    if (!trimmedDraft || trimmedDraft === prevNote) return;

    const payload = {
      id: card.id,
      note: currentDraft,
      subject: state.activeSubject
    };
    if (isSpeedBrushCard(card)) {
      payload.pendingWriteback = Boolean(markPending);
    }

    const noteRes = await fetch('/api/study/srs/note', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!noteRes.ok) throw new Error(`HTTP ${noteRes.status}`);
    const noteJson = await noteRes.json();
    if (noteJson.code !== 200) throw new Error(noteJson.message || '自动保存想法失败');
  }

  async function saveNoteAndNext(card) {
    if (!card || state.submitting || state.noteSaving) return;
    const inlineInput = document.getElementById('srs-inline-note-input');
    const currentDraft = inlineInput ? inlineInput.value : state.inlineNoteDraft;
    const trimmedDraft = String(currentDraft || '').trim();
    const prevNote = String(card.note || '').trim();

    state.submitting = true;
    state.noteSaving = true;
    stopTimer();
    const elapsedSeconds = Math.max(0, Math.floor((Date.now() - state.cardStartedAt) / 1000));

    try {
      const shouldMarkPending = trimmedDraft.length > 0;
      if (trimmedDraft !== prevNote || shouldMarkPending) {
        const noteRes = await fetch('/api/study/srs/note', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: card.id,
            note: currentDraft,
            subject: state.activeSubject,
            pendingWriteback: shouldMarkPending
          })
        });
        if (!noteRes.ok) throw new Error(`HTTP ${noteRes.status}`);
        const noteJson = await noteRes.json();
        if (noteJson.code !== 200) throw new Error(noteJson.message || '保存想法失败');
      }

      const reviewRes = await fetch('/api/study/srs/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: card.id,
          rating: 'H',
          elapsedSeconds,
          subject: state.activeSubject,
          pendingWriteback: shouldMarkPending
        })
      });
      if (!reviewRes.ok) throw new Error(`HTTP ${reviewRes.status}`);
      const reviewJson = await reviewRes.json();
      if (reviewJson.code !== 200) throw new Error(reviewJson.message || '提交失败');

      showToast(shouldMarkPending ? '想法已保存并标记待回写，已切下一题' : '已跳过并切下一题', 'success');
      state.allLoaded = false;
      state.flipped = false;
      state.inlineNoteCardId = null;
      state.inlineNoteDraft = '';
      await loadDue();
    } catch (err) {
      console.error('[Memory] 保存想法并下一题失败:', err);
      showToast('保存想法并下一题失败: ' + err.message, 'error');
      startTimer();
    } finally {
      state.submitting = false;
      state.noteSaving = false;
    }
  }

  async function submitReview(rating, targetCardId = null) {
    const activeList = getActiveDueList();
    const card = targetCardId
      ? (state.dueCards.find(c => c.id === targetCardId) || state.allCards.find(c => c.id === targetCardId) || { id: targetCardId })
      : (activeList[0] || state.dueCards[0]);
    if (!card || state.submitting) return;

    state.submitting = true;
    stopTimer();
    const elapsedSeconds = targetCardId
      ? 0
      : Math.max(0, Math.floor((Date.now() - state.cardStartedAt) / 1000));

    try {
      if (!targetCardId && state.viewMode === 'due') {
        await saveInlineNoteIfDirty(card, rating !== 'M');
      }

      const res = await fetch('/api/study/srs/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: card.id,
          rating,
          elapsedSeconds,
          subject: state.activeSubject
        })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.code !== 200) throw new Error(json.message || '提交失败');

      if (rating === 'M') {
        showToast('已移出刷卡队列（未删除，可在「全部卡片 → 已归档」找回）', 'info');
      } else if (rating === 'ACTIVATE') {
        showToast('已放回活跃刷卡队列', 'success');
      } else if (rating === 'I' && json.data?.card?.status === 'mastered') {
        showToast('已连续 2 次独立会做，自动归档为已掌握', 'success');
      }

      state.allLoaded = false;
      state.flipped = false;
      state.inlineNoteCardId = null;
      state.inlineNoteDraft = '';
      if (state.viewMode === 'all') {
        await loadAll();
      } else {
        await loadDue();
      }
    } catch (err) {
      console.error('[Memory] 提交复测失败:', err);
      showToast('提交失败: ' + err.message, 'error');
      startTimer();
    } finally {
      state.submitting = false;
    }
  }

  function matchesActiveMode(card) {
    if (!state.activeMode || state.activeMode === 'all') return true;
    const m = String(card?.mode || '整题复测');
    if (state.activeMode === 'entry') return m.includes('入口') || m === 'entry';
    if (state.activeMode === 'full') return !m.includes('入口') && m !== 'entry';
    return true;
  }

  function bindTabEvents() {
    container.querySelectorAll('.srs-subject-btn[data-subject]').forEach(btn => {
      btn.addEventListener('click', () => {
        const subj = btn.getAttribute('data-subject') || 'all';
        switchSubject(subj);
      });
    });
    container.querySelectorAll('.srs-mode-filter-btn[data-mode]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const modeVal = btn.getAttribute('data-mode') || 'all';
        if (state.activeMode === modeVal) return;
        state.activeMode = modeVal;
        state.allIndex = 0;
        state.allFlipped = false;
        state.flipped = false;
        if (state.viewMode === 'due') {
          await loadDue();
        } else {
          render();
        }
      });
    });
    container.querySelectorAll('.srs-speed-stage-btn[data-speed-stage]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const nextStage = btn.getAttribute('data-speed-stage') || 'all';
        if (state.speedStageFilter === nextStage) return;
        state.speedStageFilter = nextStage;
        state.flipped = false;
        state.inlineNoteCardId = null;
        state.inlineNoteDraft = '';
        await loadDue();
      });
    });
    container.querySelectorAll('.srs-speed-type-btn[data-speed-type]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const nextType = btn.getAttribute('data-speed-type') || 'all';
        if (state.speedTypeFilter === nextType) return;
        state.speedTypeFilter = nextType;
        state.allIndex = 0;
        state.allFlipped = false;
        state.flipped = false;
        state.inlineNoteCardId = null;
        state.inlineNoteDraft = '';
        if (state.viewMode === 'due') {
          await loadDue();
        } else {
          render();
        }
      });
    });
    document.getElementById('btn-srs-tab-due')?.addEventListener('click', async () => {
      if (state.viewMode === 'due') return;
      state.viewMode = 'due';
      await loadDue();
    });
    document.getElementById('btn-srs-tab-all')?.addEventListener('click', async () => {
      if (state.viewMode === 'all') return;
      state.viewMode = 'all';
      stopTimer();
      if (!state.allLoaded) {
        await loadAll();
      } else {
        render();
      }
    });
  }

  function resolveEntryLabel(card) {
    if (card && card.entryLabel) return card.entryLabel;
    return card?.subject === '408' ? '核心破局切入 / 关键公式' : '第一条破局关系式';
  }

  function matchesAllStatus(card) {
    if (state.allStatusFilter === 'mastered') return card.status === 'mastered';
    if (state.allStatusFilter === 'active') return card.status !== 'mastered';
    if (state.allStatusFilter === 'noted') return hasAnyNote(card);
    if (state.allStatusFilter === 'pendingWriteback') return card.pendingWriteback === true && card.status !== 'mastered';
    if (state.allStatusFilter === 'writtenBack') {
      return card.status !== 'mastered' && getSpeedBrushStage(card) === 'written_back';
    }
    return true;
  }

  function syncSideNoteDraft(card) {
    if (!card) {
      state.inlineNoteCardId = null;
      state.inlineNoteDraft = '';
      return;
    }
    if (state.inlineNoteCardId !== card.id) {
      state.inlineNoteCardId = card.id;
      state.inlineNoteDraft = String(card.note || '');
    }
  }

  function renderSideNoteDock(card, { isSpeedDue = false } = {}) {
    syncSideNoteDraft(card);
    const title = isSpeedDue ? '口述想法 / 疑问速记' : '疑问 / 笔记';
    const placeholder = isSpeedDue
      ? '直接语音/打字口述你的思路或卡点（提交评分或点下方按钮自动保存并跳下一题）...'
      : '写下你对这题的疑问、卡壳点或想让助手直接排查的问题...';
    const existingNote = String(card?.note || '').trim();
    const actionsHtml = isSpeedDue
      ? `<button id="btn-srs-save-note-next" class="srs-inline-save-next-btn" type="button" ${state.submitting || state.noteSaving ? 'disabled' : ''}>保存想法并下一题</button>`
      : `
        <div class="srs-side-dock-actions">
          ${existingNote ? `<button id="btn-srs-side-clear" class="srs-secondary-btn srs-side-clear-btn" type="button" ${state.noteSaving ? 'disabled' : ''}>清空</button>` : ''}
          <button id="btn-srs-side-save" class="srs-inline-save-next-btn" type="button" ${state.noteSaving ? 'disabled' : ''}>${state.noteSaving ? '保存中...' : '保存笔记'}</button>
        </div>
      `;
    const hintText = isSpeedDue
      ? '点左侧 1/2/3/4 评分时也会自动带存此想法'
      : (state.viewMode === 'due' ? '点左侧 1/2/3/4 评分时也会自动带存此笔记' : '保存后直接写入本地词库，随时可让助手检索答疑');

    return `
      <aside class="srs-inline-note-box srs-side-dock" aria-label="${title}">
        <div class="srs-side-dock-head">
          <span class="srs-side-dock-title">${title}</span>
          <span class="srs-side-dock-sub">侧边悬浮</span>
        </div>
        <div class="srs-dock-body">
          <textarea id="srs-inline-note-input" class="srs-inline-note-input" rows="8" placeholder="${placeholder}">${escapeHtml(state.inlineNoteDraft)}</textarea>
          ${actionsHtml}
        </div>
        <div class="srs-side-dock-hint">${hintText}</div>
      </aside>
    `;
  }

  function bindSideNoteDock(card, activeSubject, { isSpeedDue = false } = {}) {
    document.getElementById('btn-srs-mobile-filter-toggle')?.addEventListener('click', () => {
      state.mobileFiltersCollapsed = !state.mobileFiltersCollapsed;
      const bar = document.getElementById('srs-status-bar');
      const btn = document.getElementById('btn-srs-mobile-filter-toggle');
      if (bar) bar.classList.toggle('srs-filters-collapsed', state.mobileFiltersCollapsed);
      if (btn) btn.textContent = state.mobileFiltersCollapsed ? `展开筛选 (${activeSubject})` : '收起筛选';
      syncMobileViewportLock(Boolean(card));
    });
    const inlineInput = document.getElementById('srs-inline-note-input');
    inlineInput?.addEventListener('focus', () => {
      if (isCompactViewport()) {
        state.mobileFiltersCollapsed = true;
        document.getElementById('srs-status-bar')?.classList.add('srs-filters-collapsed');
        const btn = document.getElementById('btn-srs-mobile-filter-toggle');
        if (btn) btn.textContent = `展开筛选 (${activeSubject})`;
      }
    });
    inlineInput?.addEventListener('input', (e) => {
      state.inlineNoteDraft = e.target.value;
      if (isBottomDockViewport()) {
        e.target.scrollLeft = e.target.scrollWidth;
      }
    });
    if (isSpeedDue) {
      document.getElementById('btn-srs-save-note-next')?.addEventListener('click', () => {
        saveNoteAndNext(card);
      });
    } else {
      document.getElementById('btn-srs-side-save')?.addEventListener('click', () => {
        const val = inlineInput ? inlineInput.value : state.inlineNoteDraft;
        saveCardNote(card, val);
      });
      document.getElementById('btn-srs-side-clear')?.addEventListener('click', () => {
        saveCardNote(card, '');
      });
    }
  }

  async function saveCardNote(card, noteText) {
    if (!card || state.noteSaving) return;
    state.noteSaving = true;
    try {
      const res = await fetch('/api/study/srs/note', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: card.id,
          note: noteText,
          subject: state.activeSubject
        })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.code !== 200) throw new Error(json.message || '保存失败');

      const updated = json.data?.card;
      const applyUpdate = (list) => {
        const target = Array.isArray(list) ? list.find(c => c.id === card.id) : null;
        if (target && updated) {
          if (updated.note) {
            target.note = updated.note;
            target.noteUpdatedAt = updated.noteUpdatedAt;
          } else {
            delete target.note;
            delete target.noteUpdatedAt;
          }
          if (typeof updated.pendingWriteback === 'boolean') {
            target.pendingWriteback = updated.pendingWriteback;
          }
        }
      };
      applyUpdate(state.dueCards);
      applyUpdate(state.allCards);
      if (json.data?.stats) {
        state.stats = json.data.stats;
      }
      state.inlineNoteCardId = card.id;
      state.inlineNoteDraft = String(updated?.note || '');
      render();
      if (state.viewMode === 'due') updateTimerDom();
      showToast(updated?.note ? '疑问已保存，随时可让助手检索答疑' : '已清空该卡片疑问', 'success');
    } catch (err) {
      console.error('[Memory] 保存疑问失败:', err);
      showToast('保存疑问失败: ' + err.message, 'error');
    } finally {
      state.noteSaving = false;
    }
  }

  function renderAllCardsView(statusBarHtml) {
    const baseModeCards = (state.allCards || []).filter(matchesActiveMode);
    const isSpeedAll = isSpeedBrushSubject(state.activeSubject);
    const modeCards = isSpeedAll ? baseModeCards.filter(matchesSpeedType) : baseModeCards;
    const objAllCount = isSpeedAll ? baseModeCards.filter(c => getSpeedQuestionKind(c) === 'obj').length : 0;
    const frqAllCount = isSpeedAll ? baseModeCards.filter(c => getSpeedQuestionKind(c) === 'frq').length : 0;
    const activeTotal = modeCards.filter(c => c.status !== 'mastered').length;
    const masteredTotal = modeCards.filter(c => c.status === 'mastered').length;
    const notedTotal = modeCards.filter(hasAnyNote).length;
    const pendingWritebackTotal = modeCards.filter(c => c.pendingWriteback === true && c.status !== 'mastered').length;
    const writtenBackTotal = modeCards.filter(c => c.status !== 'mastered' && getSpeedBrushStage(c) === 'written_back').length;
    const allTypeFilterHtml = isSpeedAll ? `
      <div class="srs-subject-bar" style="margin-bottom:8px;">
        <span class="srs-filter-label">题型：</span>
        <button class="srs-subject-btn srs-speed-type-btn ${state.speedTypeFilter === 'all' ? 'active' : ''}" data-speed-type="all" type="button">全部题型 (${baseModeCards.length})</button>
        <button class="srs-subject-btn srs-speed-type-btn ${state.speedTypeFilter === 'obj' ? 'active' : ''}" data-speed-type="obj" type="button">只看选择/填空 (${objAllCount})</button>
        <button class="srs-subject-btn srs-speed-type-btn ${state.speedTypeFilter === 'frq' ? 'active' : ''}" data-speed-type="frq" type="button">只看大题 (${frqAllCount})</button>
      </div>
    ` : '';
    const allFilterBarHtml = `
      ${allTypeFilterHtml}
      <div class="srs-subject-bar" style="margin-bottom:12px;">
        <button class="srs-subject-btn srs-all-status-btn ${state.allStatusFilter === 'all' ? 'active' : ''}" data-all-status="all" type="button">全部 (${modeCards.length})</button>
        <button class="srs-subject-btn srs-all-status-btn ${state.allStatusFilter === 'active' ? 'active' : ''}" data-all-status="active" type="button">活跃中 (${activeTotal})</button>
        <button class="srs-subject-btn srs-all-status-btn ${state.allStatusFilter === 'mastered' ? 'active' : ''}" data-all-status="mastered" type="button">已归档 (${masteredTotal})</button>
        <button class="srs-subject-btn srs-all-status-btn ${state.allStatusFilter === 'noted' ? 'active' : ''}" data-all-status="noted" type="button">有疑问 (${notedTotal})</button>
        <button class="srs-subject-btn srs-all-status-btn ${state.allStatusFilter === 'pendingWriteback' ? 'active' : ''}" data-all-status="pendingWriteback" type="button">待回写 (${pendingWritebackTotal})</button>
        ${isSpeedAll ? `<button class="srs-subject-btn srs-all-status-btn ${state.allStatusFilter === 'writtenBack' ? 'active' : ''}" data-all-status="writtenBack" type="button">已回写 (${writtenBackTotal})</button>` : ''}
      </div>
    `;
    const cards = modeCards.filter(matchesAllStatus);
    if (cards.length === 0) {
      syncMobileViewportLock(false);
      container.innerHTML = `
        <div class="srs-workspace">
          ${statusBarHtml}
          ${allFilterBarHtml}
          <div class="srs-empty-box"><div class="srs-empty-title">当前筛选下暂无卡片</div></div>
        </div>
      `;
      bindTabEvents();
      bindAllFilterEvents();
      return;
    }

    const idx = Math.max(0, Math.min(cards.length - 1, state.allIndex || 0));
    state.allIndex = idx;
    const c = cards[idx];
    const statusVal = String(c.status || 'H');
    const statusKey = statusVal.toLowerCase();
    const reviewCount = Array.isArray(c.history) ? c.history.length : 0;
    const frontHtml = renderMath(c.front);
    const entryHtml = renderMath(c.entryHint || c.backEntry || '');
    const answerHtml = renderMath(c.answer || c.backSolution || '');
    const sourceText = escapeHtml(c.source || '');
    const subjectText = escapeHtml(c.subject || '数学一');
    const entryLabelText = escapeHtml(resolveEntryLabel(c));

    const cardHtml = `
      <div class="srs-card">
        <div class="srs-card-header srs-all-card-header">
          <div class="srs-all-badges">
            <span class="srs-subject-badge">${subjectText}</span>
            <span class="srs-mode-badge">${escapeHtml(c.mode || '整题复测')}</span>
            ${renderSpeedKindBadge(c)}
            ${renderSpeedStageBadge(c)}
            ${renderFrontMetaBadges(c)}
            ${c.status === 'mastered' ? `<span class="srs-status-badge status-mastered">已归档</span>` : ''}
          </div>
          <div class="srs-all-meta" style="display:flex;align-items:center;gap:8px;">
            ${c.status === 'mastered' ? `<button id="btn-srs-reactivate-top" class="srs-secondary-btn" type="button" style="padding:3px 10px;font-size:12px;">放回活跃队列</button>` : ''}
            <span class="srs-meta-tag">第 ${idx + 1} / ${cards.length} 张</span>
          </div>
        </div>
        <div class="srs-card-front">
          <div class="srs-math-content">${frontHtml}</div>
        </div>
        ${!state.allFlipped ? `
          <div class="srs-flip-bar srs-nav-row">
            <button id="btn-srs-all-prev" class="srs-secondary-btn" type="button" ${idx === 0 ? 'disabled' : ''}>上一张</button>
            <button id="btn-srs-all-flip" class="srs-primary-btn" type="button">翻面核对</button>
            <button id="btn-srs-all-next" class="srs-secondary-btn" type="button" ${idx === cards.length - 1 ? 'disabled' : ''}>下一张</button>
          </div>
        ` : `
          <div class="srs-card-back">
            ${renderKnowledgePointBack(c)}
            <div class="srs-back-section">
              <div class="srs-back-label">${entryLabelText}</div>
              <div class="srs-math-content">${entryHtml}</div>
            </div>
            <div class="srs-back-section">
              <div class="srs-back-label">完整答案解析</div>
              <div class="srs-math-content">${answerHtml}</div>
            </div>
            <div class="srs-all-meta" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
              <span class="srs-id-badge">${escapeHtml(c.id)}</span>
              <span class="srs-status-badge status-${escapeHtml(statusKey)}">${escapeHtml(statusVal)}</span>
              <span class="srs-meta-tag">连对 ${Number(c.streak) || 0} 次</span>
              <span class="srs-meta-tag">复测 ${reviewCount} 次</span>
              ${c.status === 'mastered' ? `<button id="btn-srs-reactivate" class="srs-secondary-btn" type="button" style="padding:3px 10px;font-size:12px;">放回活跃队列</button>` : ''}
            </div>
            ${renderResolvedNotesBack(c)}
            ${sourceText ? `
              <details class="srs-source-details">
                <summary>来源信息</summary>
                <div class="srs-source-body">${sourceText}</div>
              </details>
            ` : ''}
            <div class="srs-flip-bar srs-nav-row">
              <button id="btn-srs-all-prev" class="srs-secondary-btn" type="button" ${idx === 0 ? 'disabled' : ''}>上一张</button>
              <button id="btn-srs-all-unflip" class="srs-secondary-btn" type="button">合上答案</button>
              <button id="btn-srs-all-next" class="srs-primary-btn" type="button" ${idx === cards.length - 1 ? 'disabled' : ''}>下一张</button>
            </div>
          </div>
        `}
      </div>
    `;
    const sideDockHtml = renderSideNoteDock(c, { isSpeedDue: false });

    container.innerHTML = `
      <div class="srs-workspace srs-workspace-wide">
        ${statusBarHtml}
        ${allFilterBarHtml}
        <div class="srs-speed-layout">${cardHtml}${sideDockHtml}</div>
      </div>
    `;

    syncMobileViewportLock(true);
    bindTabEvents();
    bindAllFilterEvents();
    bindSideNoteDock(c, state.activeSubject || '双科速刷混排', { isSpeedDue: false });
    document.getElementById('btn-srs-reactivate-top')?.addEventListener('click', () => {
      submitReview('ACTIVATE', c.id);
    });
    document.getElementById('btn-srs-all-flip')?.addEventListener('click', () => {
      state.allFlipped = true;
      render();
    });
    document.getElementById('btn-srs-all-unflip')?.addEventListener('click', () => {
      state.allFlipped = false;
      render();
    });
    document.getElementById('btn-srs-all-prev')?.addEventListener('click', () => {
      if (state.allIndex > 0) {
        state.allIndex -= 1;
        state.allFlipped = false;
        render();
      }
    });
    document.getElementById('btn-srs-all-next')?.addEventListener('click', () => {
      if (state.allIndex < cards.length - 1) {
        state.allIndex += 1;
        state.allFlipped = false;
        render();
      }
    });
    document.getElementById('btn-srs-reactivate')?.addEventListener('click', () => {
      submitReview('ACTIVATE', c.id);
    });
  }

  function bindAllFilterEvents() {
    container.querySelectorAll('.srs-all-status-btn[data-all-status]').forEach(btn => {
      btn.addEventListener('click', () => {
        const nextFilter = btn.getAttribute('data-all-status') || 'all';
        if (state.allStatusFilter === nextFilter) return;
        state.allStatusFilter = nextFilter;
        state.allIndex = 0;
        state.allFlipped = false;
        render();
      });
    });
  }

  function isCompactViewport() {
    return typeof window !== 'undefined' && window.innerWidth <= 980;
  }

  function isBottomDockViewport() {
    if (typeof window === 'undefined') return false;
    return window.innerWidth < 600 || (window.innerWidth <= 980 && window.innerHeight > window.innerWidth);
  }

  function syncMobileViewportLock(active) {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const shouldLock = Boolean(active) && isBottomDockViewport();
    document.body.classList.toggle('srs-mobile-speed-lock', shouldLock);
  }

  function render() {
    if (!container) return;
    const stats = state.stats || { reviewedTodayCount: 0, todayElapsedSeconds: 0, dueCount: 0, totalCards: 0, allTotalCards: 0, subjects: [] };
    const filteredDueCards = getActiveDueList();
    const facets = stats.facets || null;
    const dueCount = facets ? facets.modeTotal : filteredDueCards.length;
    const totalCount = stats.totalCards ?? state.allCards.length;
    const allTotalCards = stats.allTotalCards ?? totalCount;
    const allDueCount = stats.allDueCount ?? dueCount;
    const baseElapsed = stats.todayElapsedSeconds || 0;
    const pendingWritebackCount = Number(stats.pendingWritebackCount) || 0;
    const subjectsList = Array.isArray(stats.subjects) ? stats.subjects : [];
    const activeSubject = state.activeSubject || '双科速刷混排';
    const activeMode = state.activeMode || 'all';
    const isMath408Group = isMath408GroupSubject(activeSubject);
    const isSpeedView = isSpeedBrushSubject(activeSubject) && state.viewMode === 'due';
    const filtersCollapsed = isCompactViewport() && state.mobileFiltersCollapsed;

    const findSubjStat = (name) => subjectsList.find(s => s.name === name) || { name, totalCount: 0, dueCount: 0, masteredCount: 0 };
    const m1SpeedStat = findSubjStat('数学一-真题速刷');
    const c408SpeedStat = findSubjStat('408-真题速刷');
    const m1LegacyStat = findSubjStat('数学一');
    const c408LegacyStat = findSubjStat('408');
    const mixedMeta = stats.mixedSpeed || {
      name: '双科速刷混排',
      dueCount: m1SpeedStat.dueCount + c408SpeedStat.dueCount,
      totalCount: m1SpeedStat.totalCount + c408SpeedStat.totalCount
    };
    const metricVal = (stObj) => (state.viewMode === 'due' ? stObj.dueCount : stObj.totalCount);
    const math408GroupCount = metricVal(mixedMeta) + metricVal(m1LegacyStat) + metricVal(c408LegacyStat);

    const standaloneSubjects = subjectsList.filter(s => !isMath408GroupSubject(s.name));
    const subjectButtonsHtml = [
      `<button class="srs-subject-btn srs-subject-btn-mixed ${isMath408Group ? 'active' : ''}" data-subject="双科速刷混排" type="button">双科速刷 · 数一+408 (${math408GroupCount})</button>`,
      ...standaloneSubjects.map(stObj => {
        const name = escapeHtml(stObj.name);
        return `<button class="srs-subject-btn ${activeSubject === stObj.name ? 'active' : ''}" data-subject="${name}" type="button">${name} (${metricVal(stObj)})</button>`;
      })
    ].join('');

    const math408ScopeBarHtml = isMath408Group ? `
      <div class="srs-speed-stage-bar" role="tablist" aria-label="数一与408内部子分类">
        <span class="srs-filter-label">范围：</span>
        <button class="srs-subject-btn ${activeSubject === '双科速刷混排' ? 'active' : ''}" data-subject="双科速刷混排" type="button">双科真题混排 (${metricVal(mixedMeta)})</button>
        <button class="srs-subject-btn ${activeSubject === '数学一-真题速刷' ? 'active' : ''}" data-subject="数学一-真题速刷" type="button">只看数学一真题 (${metricVal(m1SpeedStat)})</button>
        <button class="srs-subject-btn ${activeSubject === '408-真题速刷' ? 'active' : ''}" data-subject="408-真题速刷" type="button">只看 408 真题 (${metricVal(c408SpeedStat)})</button>
        <button class="srs-subject-btn ${activeSubject === '数学一' ? 'active' : ''}" data-subject="数学一" type="button">数一回忆组 (${metricVal(m1LegacyStat)})</button>
        <button class="srs-subject-btn ${activeSubject === '408' ? 'active' : ''}" data-subject="408" type="button">408 回忆组 (${metricVal(c408LegacyStat)})</button>
      </div>
    ` : '';

    let speedStageBarHtml = '';
    if (isSpeedView) {
      const modeTotalCount = facets ? facets.modeTotal : filteredDueCards.length;
      const objDueCount = facets ? facets.obj : filteredDueCards.filter(c => getSpeedQuestionKind(c) === 'obj').length;
      const frqDueCount = facets ? facets.frq : filteredDueCards.filter(c => getSpeedQuestionKind(c) === 'frq').length;
      const typeScopedTotal = facets ? facets.kindTotal : filteredDueCards.length;
      const unbrushedCount = facets ? facets.unbrushed : filteredDueCards.filter(c => getSpeedBrushStage(c) === 'unbrushed').length;
      const writtenBackCount = facets ? facets.written_back : filteredDueCards.filter(c => getSpeedBrushStage(c) === 'written_back').length;
      const pendingWbCount = facets ? facets.pending_wb : filteredDueCards.filter(c => getSpeedBrushStage(c) === 'pending_wb').length;
      speedStageBarHtml = `
        <div class="srs-speed-filter-wrap">
          ${math408ScopeBarHtml}
          <div class="srs-speed-stage-bar" role="tablist" aria-label="速刷题型筛选">
            <span class="srs-filter-label">题型：</span>
            <button class="srs-subject-btn srs-speed-type-btn ${state.speedTypeFilter === 'all' ? 'active' : ''}" data-speed-type="all" type="button">全部题型 (${modeTotalCount})</button>
            <button class="srs-subject-btn srs-speed-type-btn ${state.speedTypeFilter === 'obj' ? 'active' : ''}" data-speed-type="obj" type="button">只看选择/填空 (${objDueCount})</button>
            <button class="srs-subject-btn srs-speed-type-btn ${state.speedTypeFilter === 'frq' ? 'active' : ''}" data-speed-type="frq" type="button">只看大题 (${frqDueCount})</button>
          </div>
          <div class="srs-speed-stage-bar" role="tablist" aria-label="速刷进度筛选">
            <span class="srs-filter-label">进度：</span>
            <button class="srs-subject-btn srs-speed-stage-btn ${state.speedStageFilter === 'all' ? 'active' : ''}" data-speed-stage="all" type="button">全部活跃 (${typeScopedTotal})</button>
            <button class="srs-subject-btn srs-speed-stage-btn ${state.speedStageFilter === 'unbrushed' ? 'active' : ''}" data-speed-stage="unbrushed" type="button">只看未刷 (${unbrushedCount})</button>
            <button class="srs-subject-btn srs-speed-stage-btn ${state.speedStageFilter === 'written_back' ? 'active' : ''}" data-speed-stage="written_back" type="button">只看已回写 (${writtenBackCount})</button>
            <button class="srs-subject-btn srs-speed-stage-btn ${state.speedStageFilter === 'pending_wb' ? 'active' : ''}" data-speed-stage="pending_wb" type="button">待助手回写 (${pendingWbCount})</button>
          </div>
        </div>
      `;
    } else if (math408ScopeBarHtml) {
      speedStageBarHtml = `<div class="srs-speed-filter-wrap">${math408ScopeBarHtml}</div>`;
    }

    const showModeFilter = activeSubject === 'all' || activeSubject === '数学一';
    const modeButtonsHtml = showModeFilter ? `
      <span class="srs-mode-sep" style="color:var(--border-strong);margin:0 4px;">|</span>
      <button class="srs-subject-btn srs-mode-filter-btn ${activeMode === 'all' ? 'active' : ''}" data-mode="all" type="button">全部模式</button>
      <button class="srs-subject-btn srs-mode-filter-btn ${activeMode === 'entry' ? 'active' : ''}" data-mode="entry" type="button">90秒入口</button>
      <button class="srs-subject-btn srs-mode-filter-btn ${activeMode === 'full' ? 'active' : ''}" data-mode="full" type="button">整题/手算</button>
    ` : '';

    const statusBarHtml = `
      <div id="srs-status-bar" class="srs-status-bar ${filtersCollapsed ? 'srs-filters-collapsed' : ''}">
        <div class="srs-subject-bar" role="tablist" aria-label="学科与模式筛选">
          ${subjectButtonsHtml}
          ${modeButtonsHtml}
        </div>
        ${speedStageBarHtml}
        <div class="srs-status-left">
          <div class="srs-view-tabs" role="tablist">
            <button id="btn-srs-tab-due" class="srs-tab-btn ${state.viewMode === 'due' ? 'active' : ''}" type="button">刷卡队列 (${dueCount})</button>
            <button id="btn-srs-tab-all" class="srs-tab-btn ${state.viewMode === 'all' ? 'active' : ''}" type="button">全部卡片 (${totalCount})</button>
          </div>
          <span class="srs-stat-pill">今日待过 <strong>${stats.todayRemainingCount ?? dueCount}</strong> 张</span>
          <span class="srs-stat-pill">今日已刷 <strong>${stats.reviewedTodayCount}</strong> 张</span>
          <span class="srs-stat-pill">已掌握 <strong>${stats.masteredCount || 0}</strong> 张</span>
          ${pendingWritebackCount > 0 ? `<span class="srs-stat-pill srs-pending-writeback-pill">待助手回写 <strong>${pendingWritebackCount}</strong> 题</span>` : ''}
          ${state.viewMode === 'due' ? `
            <span id="srs-card-timer" class="srs-stat-pill srs-timer-pill" title="当前卡片用时">00:00</span>
            <span id="srs-today-time-pill" class="srs-stat-pill" title="今日累计刷卡时长">今日累计 ${formatDuration(baseElapsed)}</span>
          ` : ''}
          <button id="btn-srs-mobile-filter-toggle" class="srs-mobile-filter-toggle" type="button">${filtersCollapsed ? `展开筛选 (${escapeHtml(activeSubject)})` : '收起筛选'}</button>
        </div>
      </div>
    `;

    if (state.viewMode === 'all') {
      renderAllCardsView(statusBarHtml);
      return;
    }

    const card = filteredDueCards[0] || null;
    if (!card) {
      syncMobileViewportLock(false);
      const isStageFiltered = isSpeedView && (state.speedStageFilter !== 'all' || state.speedTypeFilter !== 'all') && dueCount > 0;
      container.innerHTML = `
        <div class="srs-workspace">
          ${statusBarHtml}
          <div class="srs-empty-box">
            <div class="srs-empty-title">${isStageFiltered ? '当前题型/进度分组下暂无待刷卡片' : '当前活跃队列已全部清空'}</div>
            <div class="srs-empty-meta">${isStageFiltered
              ? '当前分组下已无卡片，可点击下方按钮恢复“全部题型 / 全部活跃”或切换其他分组继续。'
              : `今日共刷 ${stats.reviewedTodayCount} 张，累计用时 ${formatDuration(baseElapsed)}。已掌握卡片可在“全部卡片”中随时放回队列。`}</div>
            <div class="srs-empty-actions">
              ${isStageFiltered
                ? '<button id="btn-srs-reset-stage" class="srs-primary-btn" type="button">查看全部题型与活跃</button>'
                : `<button id="btn-srs-goto-all" class="srs-primary-btn" type="button">浏览全部卡片 (${totalCount})</button>`}
              <a href="/study/?path=ROADMAP.md" class="srs-secondary-btn">前往方向文档</a>
            </div>
          </div>
        </div>
      `;
      bindTabEvents();
      document.getElementById('btn-srs-reset-stage')?.addEventListener('click', async () => {
        state.speedStageFilter = 'all';
        state.speedTypeFilter = 'all';
        await loadDue();
      });
      document.getElementById('btn-srs-goto-all')?.addEventListener('click', async () => {
        state.viewMode = 'all';
        stopTimer();
        if (!state.allLoaded) {
          await loadAll();
        } else {
          render();
        }
      });
      return;
    }

    const modeText = escapeHtml(card.mode || '入口复测');
    const subjectText = escapeHtml(card.subject || '数学一');
    const entryLabelText = escapeHtml(resolveEntryLabel(card));
    const frontHtml = renderMath(card.front);
    const entryHtml = renderMath(card.entryHint || card.backEntry || '');
    const answerHtml = renderMath(card.answer || card.backSolution || '');
    const sourceText = escapeHtml(card.source || '');
    const goodSubText = (Number(card.streak) || 0) >= 1 ? '再对一次自动归档' : '拉开间隔 (+15)';
    const speedBrush = isSpeedBrushCard(card);
    const sideDockHtml = renderSideNoteDock(card, { isSpeedDue: speedBrush });

    const cardHtml = `
      <div class="srs-card">
        <div class="srs-card-header">
          <div class="srs-all-badges">
            <span class="srs-subject-badge">${subjectText}</span>
            <span class="srs-mode-badge">${modeText}</span>
            ${renderSpeedKindBadge(card)}
            ${renderSpeedStageBadge(card)}
            ${renderFrontMetaBadges(card)}
          </div>
        </div>
        <div class="srs-card-front">
          <div class="srs-math-content">${frontHtml}</div>
        </div>

        ${!state.flipped ? `
          <div class="srs-flip-bar">
            <button id="btn-srs-flip" class="srs-primary-btn" type="button">翻面核对 (Space)</button>
          </div>
        ` : `
          <div class="srs-card-back">
            ${renderKnowledgePointBack(card)}
            <div class="srs-back-section">
              <div class="srs-back-label">${entryLabelText}</div>
              <div class="srs-math-content">${entryHtml}</div>
            </div>
            <div class="srs-back-section">
              <div class="srs-back-label">完整答案解析</div>
              <div class="srs-math-content">${answerHtml}</div>
            </div>
            ${renderResolvedNotesBack(card)}
            ${sourceText ? `
              <details class="srs-source-details">
                <summary>来源信息</summary>
                <div class="srs-source-body">${sourceText}</div>
              </details>
            ` : ''}
            <div class="srs-rating-bar">
              <button class="srs-rate-btn rate-r" data-rating="R" type="button">
                <span>1 · 不会 / 重来</span>
                <span class="srs-rate-sub">插回前排 (+3)</span>
              </button>
              <button class="srs-rate-btn rate-h" data-rating="H" type="button">
                <span>2 · 模糊 / 需提示</span>
                <span class="srs-rate-sub">稍后再见 (+8)</span>
              </button>
              <button class="srs-rate-btn rate-i" data-rating="I" type="button">
                <span>3 · 独立会做</span>
                <span class="srs-rate-sub">${goodSubText}</span>
              </button>
              <button class="srs-rate-btn rate-m" data-rating="M" type="button">
                <span>4 · 暂时归档</span>
                <span class="srs-rate-sub">移出主队列(待抽查)</span>
              </button>
            </div>
          </div>
        `}
      </div>
    `;

    container.innerHTML = `
      <div class="srs-workspace srs-workspace-wide">
        ${statusBarHtml}
        <div class="srs-speed-layout">${cardHtml}${sideDockHtml}</div>
      </div>
    `;

    syncMobileViewportLock(true);
    bindTabEvents();
    bindSideNoteDock(card, activeSubject, { isSpeedDue: speedBrush });

    if (!state.flipped) {
      document.getElementById('btn-srs-flip')?.addEventListener('click', () => {
        state.flipped = true;
        render();
        updateTimerDom();
      });
    } else {
      container.querySelectorAll('.srs-rate-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const rating = btn.getAttribute('data-rating');
          submitReview(rating);
        });
      });
    }
  }

  function handleKeydown(e) {
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/i.test(e.target.tagName)) return;
    if (state.viewMode !== 'due' || state.submitting) return;
    const activeList = getActiveDueList();
    if (!activeList.length) return;

    if (!state.flipped && (e.code === 'Space' || e.key === ' ')) {
      e.preventDefault();
      state.flipped = true;
      render();
      updateTimerDom();
      return;
    }
    if (state.flipped) {
      const keyMap = { '1': 'R', '2': 'H', '3': 'I', '4': 'M' };
      const rating = keyMap[e.key];
      if (rating) {
        e.preventDefault();
        submitReview(rating);
      }
    }
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('resize', () => {
      const hasDock = state.viewMode === 'all'
        ? (state.allCards || []).length > 0
        : getActiveDueList().length > 0;
      syncMobileViewportLock(hasDock);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadDue);
  } else {
    loadDue();
  }
  document.addEventListener('keydown', handleKeydown);
})();
