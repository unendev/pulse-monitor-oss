(() => {
  const form = document.getElementById('life-create-form');
  const list = document.getElementById('life-items');
  if (!form || !list) return;

  const titleInput = document.getElementById('life-title-input');
  const kindInput = document.getElementById('life-kind-input');
  const message = document.getElementById('life-message');
  const filters = document.querySelector('.life-filters');
  const names = { play: '🎮 玩一玩', watch: '📺 看一看', learn: '✏️ 学一点', other: '🌱 其他' };
  const statusNames = { wish: '想做', doing: '正在体验', done: '回忆' };
  let items = [];
  let filter = 'active';


  function showMessage(value, isError = false) {
    message.textContent = value;
    message.classList.toggle('error', isError);
  }

  async function request(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
    });
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(data.error || '操作失败');
    return data;
  }

  function render() {
    const counts = {
      wish: items.filter(item => item.status === 'wish').length,
      doing: items.filter(item => item.status === 'doing').length,
      done: items.filter(item => item.status === 'done').length
    };
    counts.active = counts.wish + counts.doing;
    for (const [key, count] of Object.entries(counts)) {
      const el = filters.querySelector(`[data-life-count="${key}"]`);
      if (el) el.textContent = count;
    }
    filters.querySelectorAll('[data-life-filter]').forEach(button => {
      button.classList.toggle('active', button.dataset.lifeFilter === filter);
    });
    const visible = items.filter(item => filter === 'active'
      ? item.status !== 'done' : item.status === filter);
    if (!visible.length) {
      list.innerHTML = `<div class="life-empty">${filter === 'done' ? '体验过的事，会在这里留下回忆。' : '还没有记录。想到什么，就从上方写下吧。'}</div>`;
      return;
    }
    list.innerHTML = visible.map(item => `
      <article class="life-card" data-life-id="${escapeHtml(item.id)}">
        <div class="life-card-top">
          <span class="life-kind">${names[item.kind] || names.other}</span>
          <span class="life-state">${statusNames[item.status] || statusNames.wish}</span>
        </div>
        <h2>${escapeHtml(item.title)}</h2>
        <div class="life-card-actions">
          ${item.status !== 'wish' ? '<button type="button" data-life-status="wish">放回想做</button>' : ''}
          ${item.status !== 'doing' ? '<button type="button" data-life-status="doing">开始体验</button>' : ''}
          ${item.status !== 'done' ? '<button type="button" class="life-done" data-life-status="done">体验过了</button>' : ''}
        </div>
        <label class="life-reflection-label" for="life-note-${escapeHtml(item.id)}">留一句感受</label>
        <textarea id="life-note-${escapeHtml(item.id)}" class="life-reflection" maxlength="2000" placeholder="有什么感受，或想留个链接？">${escapeHtml(item.reflection)}</textarea>
        <div class="life-card-footer">
          <button type="button" data-life-save>保存感受</button>
          <button type="button" class="life-delete" data-life-delete aria-label="删除 ${escapeHtml(item.title)}">删除</button>
        </div>
      </article>
    `).join('');
  }

  async function refresh() {
    try {
      const data = await request('/api/life');
      items = data.items;
      showMessage('');
      render();
    } catch (error) {
      showMessage(`加载生活记录失败：${error.message}`, true);
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const title = titleInput.value.trim();
    if (!title) return;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await request('/api/life', { method: 'POST', body: JSON.stringify({ title, kind: kindInput.value }) });
      titleInput.value = '';
      filter = 'active';
      await refresh();
      titleInput.focus();
    } catch (error) { showMessage(error.message, true); }
    finally { button.disabled = false; }
  });

  filters.addEventListener('click', event => {
    const button = event.target.closest('[data-life-filter]');
    if (!button) return;
    filter = button.dataset.lifeFilter;
    render();
  });

  list.addEventListener('click', async event => {
    const button = event.target.closest('button');
    const card = button?.closest('[data-life-id]');
    if (!card) return;
    const id = card.dataset.lifeId;
    try {
      if (button.hasAttribute('data-life-status')) {
        await request(`/api/life/${encodeURIComponent(id)}`, {
          method: 'PATCH', body: JSON.stringify({ status: button.dataset.lifeStatus })
        });
      } else if (button.hasAttribute('data-life-save')) {
        await request(`/api/life/${encodeURIComponent(id)}`, {
          method: 'PATCH', body: JSON.stringify({ reflection: card.querySelector('textarea').value })
        });
      } else if (button.hasAttribute('data-life-delete')) {
        if (!window.confirm('删除这条生活记录？')) return;
        await request(`/api/life/${encodeURIComponent(id)}`, { method: 'DELETE' });
      } else return;
      const savedNote = button.hasAttribute('data-life-save');
      await refresh();
      if (savedNote) showMessage('感受已保存');
    } catch (error) { showMessage(error.message, true); }
  });

  window.LifeHub = { refresh };
  refresh();
})();
