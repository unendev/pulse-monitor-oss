/**
 * Pulse Monitor - Home / About Me / Digital Garden Module
 * Integrates CodeMirror 6 Live Preview, Real-time Telemetry & Editable Profile Slogan
 */
(function() {
  'use strict';

  const state = {
    profile: null,
    editor: null,
    isSaving: false,
    saveTimer: null,
    statsTimer: null
  };

  const els = {};

  function initElements() {
    els.container = document.getElementById('view-home-container');
    els.name = document.getElementById('home-user-name');
    els.motto = document.getElementById('home-motto-text');
    els.bio = document.getElementById('home-bio-text');
    els.avatar = document.getElementById('home-avatar-badge');
    els.cm6Container = document.getElementById('home-cm6-container');
    els.mottoPickerBtn = document.getElementById('home-motto-picker-btn');
    els.mottoModal = document.getElementById('home-motto-modal');
    els.mottoModalClose = document.getElementById('home-motto-modal-close');

    // Telemetry
    els.statUptime = document.getElementById('home-stat-uptime');
    els.statMemos = document.getElementById('home-stat-memos');
    els.statDirections = document.getElementById('home-stat-directions');

    els.chipMemos = document.getElementById('home-chip-memos');
    els.chipDirections = document.getElementById('home-chip-directions');
  }

  function setAutosaveStatus(status, text) {
    if (!els.autosaveBadge) return;
    if (status === 'saving') {
      els.autosaveBadge.className = 'home-autosave-badge saving';
      els.autosaveBadge.textContent = text || '保存中...';
    } else if (status === 'error') {
      els.autosaveBadge.className = 'home-autosave-badge';
      els.autosaveBadge.style.background = 'rgba(239, 68, 68, 0.15)';
      els.autosaveBadge.style.color = '#f87171';
      els.autosaveBadge.textContent = text || '保存失败';
    } else {
      els.autosaveBadge.className = 'home-autosave-badge';
      els.autosaveBadge.style.background = '';
      els.autosaveBadge.style.color = '';
      els.autosaveBadge.textContent = text || '已保存';
    }
  }

  function scheduleAutoSave() {
    setAutosaveStatus('saving', '待保存...');
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(performAutoSave, 600);
  }

  async function performAutoSave() {
    if (state.isSaving) return;
    state.isSaving = true;
    setAutosaveStatus('saving', '正在同步...');

    const payload = {
      name: els.name?.innerText?.trim() || '渥奇 (Ogee)',
      motto: els.motto?.innerText?.trim() || 'Simple is the best',
      bio: els.bio?.innerText?.trim() || '',
      avatar: els.avatar?.innerText?.trim() || '⚡',
      content_md: getEditorContent()
    };

    try {
      const res = await fetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.success && data.data) {
        state.profile = data.data;
      }
      setAutosaveStatus('saved', '已保存');
    } catch (err) {
      console.error('[HomeHub] Auto-save failed:', err);
      setAutosaveStatus('error', '保存失败');
    } finally {
      state.isSaving = false;
    }
  }

  function getEditorContent() {
    return state.editor ? state.editor.getValue() : (state.profile?.content_md || '');
  }

  function setEditorContent(text) {
    if (state.editor) {
      state.editor.setValue(text || '');
    }
  }

  function initCM6Editor() {
    if (!els.cm6Container || state.editor) return;
    if (!window.PulseEditor) {
      setTimeout(initCM6Editor, 50);
      return;
    }

    state.editor = window.PulseEditor.mount(els.cm6Container, {
      value: state.profile?.content_md || '',
      placeholder: '在这里书写你的个人宣言、核心准则与数字花园总览...',
      onChange: () => scheduleAutoSave(),
      onSave: () => performAutoSave()
    });
  }

  async function loadProfile() {
    try {
      const res = await fetch('/api/profile');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const result = await res.json();
      if (result.success && result.data) {
        state.profile = result.data;
        renderHero();
        if (state.editor) {
          setEditorContent(state.profile.content_md || '');
        } else {
          initCM6Editor();
        }
      }
    } catch (err) {
      console.error('[HomeHub] Load profile failed:', err);
    }
  }

  function renderHero() {
    if (!state.profile) return;
    if (els.name) els.name.textContent = state.profile.name || '渥奇 (Ogee)';
    if (els.motto) els.motto.textContent = state.profile.motto || 'Simple is the best';
    if (els.bio) els.bio.textContent = state.profile.bio || '个人认知中枢 · 数字主权 · 极客工作台';
    if (els.avatar) els.avatar.textContent = state.profile.avatar || '⚡';
  }

  async function loadTelemetryStats() {
    try {
      // 1. Status & Uptime
      const statusRes = await fetch('/api/status').catch(() => null);
      if (statusRes && statusRes.ok) {
        const s = await statusRes.json();
        const uptime = s.hostSentinel?.uptimeFormatted || s.system?.uptimeStr;
        if (uptime && els.statUptime) {
          els.statUptime.textContent = uptime;
        } else if (s.system && typeof s.system.uptime === 'number' && els.statUptime) {
          const days = Math.floor(s.system.uptime / 86400);
          const hours = Math.floor((s.system.uptime % 86400) / 3600);
          els.statUptime.textContent = `${days}天 ${hours}时`;
        }
      }

      // 2. Memos Count
      const memosRes = await fetch('/api/memos?limit=1').catch(() => null);
      if (memosRes && memosRes.ok) {
        const m = await memosRes.json();
        const total = m.counts?.all ?? m.total ?? m.count ?? 0;
        if (els.statMemos) els.statMemos.textContent = `${total} 条`;
        const routerMemos = document.getElementById('router-memos-metric');
        if (routerMemos) routerMemos.textContent = `${total} 条笔记 · 实体索引就绪`;
      }

      // 4. Directions Count
      const directionsRes = await fetch('/api/directions').catch(() => null);
      if (directionsRes && directionsRes.ok) {
        const d = await directionsRes.json();
        const total = d.directions?.length ?? 0;
        if (els.statDirections) els.statDirections.textContent = `${total} 个`;
      }

      // 5. Intelligence Inbox Count (Daily Routine 首项：情报获取)
      const inboxRes = await fetch('/api/curated-inbox/stats').catch(() => null);
      if (inboxRes && inboxRes.ok) {
        const inboxData = await inboxRes.json();
        const unread = inboxData.stats?.totalUnread ?? 0;
        state.intelTotalUnread = unread;
        renderDailyRoutine();
      }
    } catch (err) {
      console.warn('[HomeHub] Telemetry stats fetch error:', err);
    }
  }

  // --------------------------------------------------------------------------
  // Daily Routine Manager (每日例行任务管理器)
  // --------------------------------------------------------------------------
  // Daily Routine / Router Tasks Manager (每日例行任务配置与打卡)
  // --------------------------------------------------------------------------
  const DEFAULT_ROUTER_TASKS = [
    {
      id: 'intel',
      title: 'pulse观察',
      badge: '核心日课',
      desc: '每日接收一次信息，查看脉搏系统最新情报',
      isPrimary: true,
      jumpTarget: 'monitor',
      jumpText: '查阅'
    }
  ];

  function getRouterTasks() {
    try {
      const raw = localStorage.getItem('pulse_router_tasks_config');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          // Migration: auto-update legacy '情报获取' to 'pulse观察'
          parsed.forEach(t => {
            if (t.id === 'intel' && (t.title === '情报获取' || !t.title)) {
              t.title = 'pulse观察';
            }
          });
          return parsed;
        }
      }
    } catch (e) {}
    return DEFAULT_ROUTER_TASKS;
  }

  function saveRouterTasks(tasks) {
    try {
      localStorage.setItem('pulse_router_tasks_config', JSON.stringify(tasks));
    } catch (e) {}
  }

  function getLocalDateStr() {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function getDailyRoutineState() {
    const today = getLocalDateStr();
    try {
      const raw = localStorage.getItem('pulse_daily_routine_state');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.date === today && parsed.tasks) {
          return parsed;
        }
      }
    } catch (e) {}
    return { date: today, tasks: { intel: false } };
  }

  function saveDailyRoutineState(routine) {
    try {
      localStorage.setItem('pulse_daily_routine_state', JSON.stringify(routine));
    } catch (e) {}
  }

  function renderDailyRoutine() {
    const listEl = document.getElementById('routine-tasks-list');
    const progressBadge = document.getElementById('home-routine-progress');
    if (!listEl) return;

    const routine = getDailyRoutineState();
    const tasks = getRouterTasks();

    let completedCount = 0;
    const totalCount = state.intelTotalUnread ? `${state.intelTotalUnread.toLocaleString()} 条动态` : '实时动态';

    const itemsHtml = tasks.map(task => {
      const isDone = !!routine.tasks[task.id];
      if (isDone) completedCount++;

      const titleSafe = window.PulseUtils?.escapeHtml ? window.PulseUtils.escapeHtml(task.title) : task.title;
      const descSafe = task.desc ? (window.PulseUtils?.escapeHtml ? window.PulseUtils.escapeHtml(task.desc) : task.desc) : '';

      if (task.isPrimary) {
        const dotBg = isDone ? '#22c55e' : '#eab308';
        const metricStr = isDone ? '今日已完成接收' : `待接收 · ${totalCount}`;
        return `
          <div class="routine-task-card routine-task-primary ${isDone ? 'completed' : ''}" draggable="true" data-task-id="${task.id}">
            <div class="routine-task-left">
              <div class="routine-drag-handle" title="按住拖拽自由重排">⋮⋮</div>
              <button type="button" class="routine-checkbox ${isDone ? 'checked' : ''}" data-action="toggle-routine" data-task-id="${task.id}" title="点击打卡标记完成" aria-label="标记完成">
                <span class="checkbox-tick">✓</span>
              </button>
              <div class="routine-task-info">
                <div class="routine-task-title-row">
                  <span class="routine-task-title" contenteditable="true" spellcheck="false" data-field="title" data-task-id="${task.id}" title="点击可直接编辑名称">${titleSafe}</span>
                  <span class="routine-task-badge">${task.badge || '核心日课'}</span>
                </div>
                <p class="routine-task-desc" contenteditable="true" spellcheck="false" data-field="desc" data-task-id="${task.id}" title="点击可直接编辑说明">${descSafe}</p>
                <div class="routine-task-meta">
                  <span class="routine-status-dot" style="background: ${dotBg}; box-shadow: 0 0 6px ${dotBg};"></span>
                  <span class="routine-status-text">${metricStr}</span>
                </div>
              </div>
            </div>
            <div class="routine-task-action">
              <button type="button" class="routine-jump-btn" data-jump="${task.jumpTarget || 'monitor'}" title="前往脉搏前沿情报视野查看最新动态">
                <span>${task.jumpText || '查阅'}</span>
                <span class="jump-arrow">↗</span>
              </button>
            </div>
          </div>
        `;
      } else {
        return `
          <div class="routine-task-card ${isDone ? 'completed' : ''}" draggable="true" data-task-id="${task.id}">
            <div class="routine-task-left">
              <div class="routine-drag-handle" title="按住拖拽自由重排">⋮⋮</div>
              <button type="button" class="routine-checkbox ${isDone ? 'checked' : ''}" data-action="toggle-routine" data-task-id="${task.id}" title="点击打卡标记完成" aria-label="标记完成">
                <span class="checkbox-tick">✓</span>
              </button>
              <div class="routine-task-info">
                <div class="routine-task-title-row">
                  <span class="routine-task-title" contenteditable="true" spellcheck="false" data-field="title" data-task-id="${task.id}" title="点击可直接编辑名称">${titleSafe}</span>
                  <span class="routine-task-badge routine-task-badge-custom">自定</span>
                </div>
                <p class="routine-task-desc" contenteditable="true" spellcheck="false" data-field="desc" data-task-id="${task.id}" title="点击可直接编辑说明">${descSafe || '日常必做事项'}</p>
              </div>
            </div>
            <div class="routine-task-action">
              <button type="button" class="routine-del-btn" data-action="delete-routine" data-task-id="${task.id}" title="删除该例行任务">×</button>
            </div>
          </div>
        `;
      }
    }).join('');

    const addSlotHtml = `
      <div class="routine-add-slot" id="routine-add-slot" title="点击添加新的每日例行任务">
        <span class="empty-slot-icon">＋</span>
        <span class="empty-slot-text">添加例行任务 (Router)</span>
      </div>
      <div class="routine-add-form hidden" id="routine-add-form">
        <input type="text" id="routine-add-input" class="routine-add-input" placeholder="输入例行任务名 (按 Enter 提交)..." maxlength="60" autocomplete="off" />
        <button type="button" id="routine-add-btn" class="routine-add-submit-btn">添加</button>
        <button type="button" id="routine-add-cancel" class="routine-add-cancel-btn">取消</button>
      </div>
    `;

    listEl.innerHTML = itemsHtml + addSlotHtml;

    if (progressBadge) {
      const totalTasks = tasks.length;
      if (completedCount === totalTasks && totalTasks > 0) {
        progressBadge.textContent = `${completedCount}/${totalTasks} 全部达成`;
        progressBadge.classList.add('all-done');
      } else {
        progressBadge.textContent = `${completedCount}/${totalTasks} 完成`;
        progressBadge.classList.remove('all-done');
      }
    }
  }

  function toggleRoutineTask(taskId) {
    const routine = getDailyRoutineState();
    if (!routine.tasks) routine.tasks = {};
    const nextState = !routine.tasks[taskId];
    routine.tasks[taskId] = nextState;
    saveDailyRoutineState(routine);
    renderDailyRoutine();

    const tasks = getRouterTasks();
    const target = tasks.find(t => t.id === taskId);
    const title = target ? target.title : '例行任务';

    if (window.PulseUtils?.showToast) {
      window.PulseUtils.showToast(nextState ? `每日例行：${title} 已打卡完成` : `每日例行：${title} 已重置为待办`);
    }
  }

  // --------------------------------------------------------------------------
  // Quick Todos Manager (临时待办管理器)
  // --------------------------------------------------------------------------
  async function loadQuickTodos() {
    const listEl = document.getElementById('home-todos-list');
    const badgeEl = document.getElementById('home-todos-count');
    if (!listEl) return;

    try {
      const res = await fetch('/api/todos?status=todo&limit=5');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const todos = data.todos || [];

      if (badgeEl) {
        badgeEl.textContent = `${todos.length} 项`;
      }

      if (todos.length === 0) {
        listEl.innerHTML = '<div class="home-todo-empty">暂无待办，在上方输入框随手记</div>';
        return;
      }

      listEl.innerHTML = todos.map(todo => {
        const titleSafe = window.PulseUtils?.escapeHtml ? window.PulseUtils.escapeHtml(todo.title) : todo.title;
        const catSafe = todo.category ? (window.PulseUtils?.escapeHtml ? window.PulseUtils.escapeHtml(todo.category) : todo.category) : '临时';
        return `
          <div class="home-todo-item" draggable="true" data-id="${todo.id}">
            <div class="home-todo-drag-handle" title="按住拖拽自由重排">⋮⋮</div>
            <button type="button" class="home-todo-check" data-action="done" title="完成待办" aria-label="完成"></button>
            <span class="home-todo-content" title="${titleSafe}">${titleSafe}</span>
            <span class="home-todo-tag">${catSafe}</span>
            <button type="button" class="home-todo-del" data-action="delete" title="删除">×</button>
          </div>
        `;
      }).join('');
    } catch (err) {
      console.warn('[HomeHub] Load quick todos failed:', err);
      if (listEl) {
        listEl.innerHTML = '<div class="home-todo-empty">加载待办失败</div>';
      }
    }
  }

  async function createQuickTodo() {
    const inputEl = document.getElementById('home-todo-input');
    if (!inputEl) return;
    const title = inputEl.value.trim();
    if (!title) return;

    inputEl.disabled = true;
    try {
      const res = await fetch('/api/todos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title,
          category: '临时',
          priority: 'p1',
          domain: 'work'
        })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      inputEl.value = '';
      await loadQuickTodos();
      if (window.PulseUtils?.showToast) {
        window.PulseUtils.showToast('临时待办已创建');
      }
    } catch (err) {
      alert('创建待办失败: ' + err.message);
    } finally {
      inputEl.disabled = false;
      inputEl.focus();
    }
  }

  async function handleTodoItemAction(action, todoId) {
    if (!todoId) return;
    if (action === 'done') {
      try {
        const res = await fetch(`/api/todos/${todoId}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'done' })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await loadQuickTodos();
        if (window.PulseUtils?.showToast) {
          window.PulseUtils.showToast('待办已完成');
        }
      } catch (err) {
        console.error('Update todo failed:', err);
      }
    } else if (action === 'delete') {
      try {
        const res = await fetch(`/api/todos/${todoId}`, { method: 'DELETE' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await loadQuickTodos();
        if (window.PulseUtils?.showToast) {
          window.PulseUtils.showToast('待办已删除');
        }
      } catch (err) {
        console.error('Delete todo failed:', err);
      }
    }
  }

  // --------------------------------------------------------------------------
  // Curated Master Mottos & Daily Rotation
  // --------------------------------------------------------------------------
  const CURATED_MOTTOS = [
    { quote: "One mission a day — do what you love", sub: "每日聚焦单点，热爱驱动突破 · MrBeast" },
    { quote: "Simple is the best", sub: "极简即至美 · 剥离冗余复杂度，留存核心力量" },
    { quote: "As simple as possible, not simpler", sub: "尽可能极简，但绝不过简 · 剥离冗余，留存物理本真 · 爱因斯坦" },
    { quote: "Think faster", sub: "思考极限速度，决定认知边界与交付质量" },
    { quote: "时钟只记录有效时间", sub: "拒绝虚浮噪音与表演性忙碌，唯有交付是真实的推进" },
    { quote: "Play to think", sub: "琴键是无需言语的最高维沉思" },
    { quote: "Cultivate, don't command", sub: "顺从引导，勿发号施令 · 答案是长出来的" },
    { quote: "Flow, don't force", sub: "顺流而动，切莫强求 · 顺应模型心流" },
    { quote: "In the year of our lord 1239", sub: "以深时间编年史尺度审视当下，锚定沉静与定力" },
    { quote: "Invert, always invert", sub: "反向思考，永远反向思考 · 避开愚蠢比追求聪明更重要 · 查理·芒格" },
    { quote: "What I cannot create, I do not understand", sub: "凡我不能创造者，我便未能真正理解 · 理查德·费曼" },
    { quote: "Stay hungry, stay foolish", sub: "求知若饥，虚心若愚 · 保持原始探索欲 · 史蒂夫·乔布斯" },
    { quote: "First principles thinking", sub: "第一性原理 · 剥离类比噪音，回归物理本质推演 · 埃隆·马斯克" },
    { quote: "Specific knowledge cannot be taught", sub: "专精认知不可被机械传授，唯有在实战心流中习得 · 纳瓦尔" },
    { quote: "Do things that don't scale", sub: "在起步时，亲自做那些无法规模化的笨拙实事 · 保罗·格雷厄姆" },
    { quote: "Think deeper, Ship faster", sub: "深思破局，疾速交付" }
  ];

  function updateMottoSpotlight() {
    const quoteEl = document.getElementById('motto-spotlight-quote');
    const subEl = document.getElementById('motto-spotlight-sub');
    const dateEl = document.getElementById('motto-spotlight-date');
    if (!quoteEl || !subEl) return;

    const dateStr = getLocalDateStr();
    if (dateEl) dateEl.textContent = dateStr;

    const startOfYear = new Date(now.getFullYear(), 0, 0);
    const diff = now - startOfYear;
    const oneDay = 1000 * 60 * 60 * 24;
    const dayOfYear = Math.floor(diff / oneDay);
    const dailyItem = CURATED_MOTTOS[dayOfYear % CURATED_MOTTOS.length];

    quoteEl.textContent = dailyItem.quote;
    subEl.textContent = dailyItem.sub;
  }

  function bindEvents() {
    // Editable inline fields
    const makeEditable = (el, maxLen = 80) => {
      if (!el) return;
      el.addEventListener('input', () => {
        if (el.innerText.length > maxLen) {
          el.innerText = el.innerText.slice(0, maxLen);
        }
        scheduleAutoSave();
      });
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          el.blur();
        }
      });
      el.addEventListener('blur', performAutoSave);
    };

    makeEditable(els.name, 40);
    makeEditable(els.motto, 120);
    makeEditable(els.bio, 120);

    // Avatar click -> emoji prompt
    els.avatar?.addEventListener('click', () => {
      const current = els.avatar.textContent.trim() || '⚡';
      const next = window.prompt('请输入主页个性化代表图标 (Emoji)：', current);
      if (next && next.trim() && next.trim() !== current) {
        els.avatar.textContent = next.trim();
        performAutoSave();
      }
    });

    // Telemetry chip jumps
    els.chipMemos?.addEventListener('click', () => window.switchView && window.switchView('memos'));
    els.chipDirections?.addEventListener('click', () => window.switchView && window.switchView('directions'));

    // Quick nav cards & Routine action jumps
    const handleJump = (btn) => {
      const target = btn.getAttribute('data-jump');
      if (target && window.switchView) {
        window.switchView(target);
      }
    };

    document.querySelectorAll('.home-nav-card[data-jump]').forEach(btn => {
      btn.addEventListener('click', () => handleJump(btn));
    });

    // --------------------------------------------------------------------------
    // Daily Routine / Router Event Delegation (Toggle, Add, Delete, In-place Edit)
    // --------------------------------------------------------------------------
    const routineListEl = document.getElementById('routine-tasks-list');

    function submitNewRoutineTask() {
      const input = document.getElementById('routine-add-input');
      if (!input) return;
      const title = input.value.trim();
      if (!title) return;
      const tasks = getRouterTasks();
      const newTask = {
        id: 'custom_' + Date.now().toString(36),
        title: title,
        desc: '日常必做事项',
        isPrimary: false
      };
      tasks.push(newTask);
      saveRouterTasks(tasks);
      renderDailyRoutine();
      if (window.PulseUtils?.showToast) {
        window.PulseUtils.showToast(`已添加例行任务：${title}`);
      }
    }

    routineListEl?.addEventListener('click', (e) => {
      // 1. Toggle Routine Checkbox
      const toggleBtn = e.target.closest('[data-action="toggle-routine"]');
      if (toggleBtn) {
        e.stopPropagation();
        const taskId = toggleBtn.getAttribute('data-task-id');
        toggleRoutineTask(taskId);
        return;
      }

      // 2. Delete Routine Task
      const delBtn = e.target.closest('[data-action="delete-routine"]');
      if (delBtn) {
        e.stopPropagation();
        const taskId = delBtn.getAttribute('data-task-id');
        const tasks = getRouterTasks().filter(t => t.id !== taskId);
        saveRouterTasks(tasks);
        const routine = getDailyRoutineState();
        if (routine.tasks) delete routine.tasks[taskId];
        saveDailyRoutineState(routine);
        renderDailyRoutine();
        if (window.PulseUtils?.showToast) {
          window.PulseUtils.showToast('已移除例行任务');
        }
        return;
      }

      // 3. Jump to view
      const jumpBtn = e.target.closest('.routine-jump-btn[data-jump]');
      if (jumpBtn) {
        const target = jumpBtn.getAttribute('data-jump');
        if (target && window.switchView) {
          window.switchView(target);
        }
        return;
      }

      // 4. Reveal Add Form Slot
      const addSlot = e.target.closest('#routine-add-slot');
      if (addSlot) {
        addSlot.classList.add('hidden');
        const form = document.getElementById('routine-add-form');
        const input = document.getElementById('routine-add-input');
        if (form) {
          form.classList.remove('hidden');
          input?.focus();
        }
        return;
      }

      // 5. Cancel Add Form
      const cancelBtn = e.target.closest('#routine-add-cancel');
      if (cancelBtn) {
        const slot = document.getElementById('routine-add-slot');
        const form = document.getElementById('routine-add-form');
        const input = document.getElementById('routine-add-input');
        if (form) form.classList.add('hidden');
        if (slot) slot.classList.remove('hidden');
        if (input) input.value = '';
        return;
      }

      // 6. Submit Add Form
      const submitBtn = e.target.closest('#routine-add-btn');
      if (submitBtn) {
        submitNewRoutineTask();
        return;
      }
    });

    // Routine Add Input Keydown
    routineListEl?.addEventListener('keydown', (e) => {
      if (e.target.id === 'routine-add-input') {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitNewRoutineTask();
        } else if (e.key === 'Escape') {
          const slot = document.getElementById('routine-add-slot');
          const form = document.getElementById('routine-add-form');
          const input = document.getElementById('routine-add-input');
          if (form) form.classList.add('hidden');
          if (slot) slot.classList.remove('hidden');
          if (input) input.value = '';
        }
      } else if (e.target.hasAttribute('contenteditable') && e.target.hasAttribute('data-field')) {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.target.blur();
        }
      }
    });

    // Editable text blur / focusout save handler
    routineListEl?.addEventListener('focusout', (e) => {
      const el = e.target;
      if (el.hasAttribute('contenteditable') && el.hasAttribute('data-field')) {
        const taskId = el.getAttribute('data-task-id');
        const field = el.getAttribute('data-field');
        const newText = el.innerText.trim();
        const tasks = getRouterTasks();
        const target = tasks.find(t => t.id === taskId);
        if (target && target[field] !== newText) {
          target[field] = newText || (field === 'title' ? (target.isPrimary ? 'pulse观察' : '未命名例行') : '');
          saveRouterTasks(tasks);
          if (window.PulseUtils?.showToast) {
            window.PulseUtils.showToast(`已更新例行：${target.title}`);
          }
        }
      }
    });

    // Quick todo input & submit
    const todoInput = document.getElementById('home-todo-input');
    const todoSubmitBtn = document.getElementById('home-todo-submit-btn');

    todoInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        createQuickTodo();
      }
    });

    todoSubmitBtn?.addEventListener('click', () => {
      createQuickTodo();
    });

    // Quick todo item actions (Done checkbox & Delete)
    document.getElementById('home-todos-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const item = btn.closest('.home-todo-item');
      if (!item) return;
      const todoId = item.getAttribute('data-id');
      const action = btn.getAttribute('data-action');
      handleTodoItemAction(action, todoId);
    });

    // Motto inspiration picker modal
    els.mottoPickerBtn?.addEventListener('click', () => {
      updateMottoSpotlight();
      els.mottoModal?.classList.remove('hidden');
    });

    document.getElementById('motto-spotlight-apply')?.addEventListener('click', () => {
      const quoteEl = document.getElementById('motto-spotlight-quote');
      if (quoteEl && els.motto) {
        const newMotto = quoteEl.textContent.trim();
        els.motto.textContent = newMotto;
        performAutoSave();
        els.mottoModal?.classList.add('hidden');
        if (window.PulseUtils?.showToast) {
          window.PulseUtils.showToast(`座右铭已更新为: ${newMotto}`);
        }
      }
    });

    els.mottoModalClose?.addEventListener('click', () => {
      els.mottoModal?.classList.add('hidden');
    });

    els.mottoModal?.addEventListener('click', (e) => {
      if (e.target === els.mottoModal) {
        els.mottoModal.classList.add('hidden');
      }
    });

    document.querySelectorAll('.motto-pill[data-motto]').forEach(pill => {
      pill.addEventListener('click', () => {
        const newMotto = pill.getAttribute('data-motto');
        if (!newMotto) return;
        if (els.motto) {
          els.motto.textContent = newMotto;
        }

        performAutoSave();
        els.mottoModal?.classList.add('hidden');
        if (window.PulseUtils?.showToast) {
          window.PulseUtils.showToast(`座右铭已更新为: ${newMotto}`);
        }
      });
    });

    // --------------------------------------------------------------------------
    // Universal Drag & Drop Reordering (Routine Tasks & Quick Todos)
    // --------------------------------------------------------------------------
    if (window.PulseUtils?.enableDragReorder) {
      // 1. Routine Tasks Reorder
      window.PulseUtils.enableDragReorder(routineListEl, {
        itemSelector: '.routine-task-card',
        dataAttr: 'data-task-id',
        onReorder: ({ draggedId, targetId, position }) => {
          const tasks = getRouterTasks();
          const dragIdx = tasks.findIndex(t => t.id === draggedId);
          if (dragIdx === -1) return;
          const [draggedItem] = tasks.splice(dragIdx, 1);
          const targetIdx = tasks.findIndex(t => t.id === targetId);
          if (targetIdx === -1) {
            tasks.push(draggedItem);
          } else {
            const insertIdx = position === 'before' ? targetIdx : targetIdx + 1;
            tasks.splice(insertIdx, 0, draggedItem);
          }
          saveRouterTasks(tasks);
          renderDailyRoutine();
          window.PulseUtils?.showToast?.('例行任务顺序已调整');
        }
      });

      // 2. Quick Todos Reorder
      const todosListEl = document.getElementById('home-todos-list');
      window.PulseUtils.enableDragReorder(todosListEl, {
        itemSelector: '.home-todo-item',
        dataAttr: 'data-id',
        onReorder: async ({ draggedId, targetId, position }) => {
          try {
            const res = await fetch(`/api/todos/${draggedId}/reorder`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ targetId, position })
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            await loadQuickTodos();
            window.PulseUtils?.showToast?.('待办排序已更新');
          } catch (err) {
            console.warn('Reorder quick todo error:', err);
          }
        }
      });
    }
  }

  const HomeHub = {
    init: function() {
      initElements();
      bindEvents();
      renderDailyRoutine();
      loadQuickTodos();
      loadProfile();
      loadTelemetryStats();
      // Poll telemetry stats every 60s
      clearInterval(state.statsTimer);
      state.statsTimer = setInterval(loadTelemetryStats, 60000);
    },
    refresh: function() {
      renderDailyRoutine();
      loadQuickTodos();
      loadProfile();
      loadTelemetryStats();
    },
    getEditorContent: getEditorContent
  };

  window.HomeHub = HomeHub;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', HomeHub.init);
  } else {
    HomeHub.init();
  }
})();
