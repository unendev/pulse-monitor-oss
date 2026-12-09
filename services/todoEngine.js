import crypto from 'crypto';
import { getMemosDB } from './memoEngine.js';

let initialized = false;

/**
 * Initialize Todos schema in the shared SQLite database
 */
export function initTodoSchema() {
  if (initialized) return;
  const db = getMemosDB();

  db.exec(`
    CREATE TABLE IF NOT EXISTS todos (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      content_md TEXT DEFAULT '',
      status TEXT DEFAULT 'todo',
      priority TEXT DEFAULT 'p1',
      category TEXT DEFAULT '综合',
      domain TEXT DEFAULT 'work',
      direction_id TEXT DEFAULT NULL,
      document_id TEXT DEFAULT NULL,
      tags_json TEXT DEFAULT '[]',
      due_date TEXT DEFAULT '',
      pinned INTEGER DEFAULT 0,
      order_index INTEGER DEFAULT 0,
      order_rank REAL DEFAULT 0,
      completed_at TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_todos_status ON todos(status);
    CREATE INDEX IF NOT EXISTS idx_todos_created ON todos(created_at);
    CREATE INDEX IF NOT EXISTS idx_todos_priority ON todos(priority);
    CREATE INDEX IF NOT EXISTS idx_todos_rank ON todos(order_rank);
    CREATE INDEX IF NOT EXISTS idx_todos_direction ON todos(direction_id);
    CREATE INDEX IF NOT EXISTS idx_todos_domain ON todos(domain);
  `);

  // Migration check: ensure direction_id column exists
  try {
    const tableInfo = db.prepare(`PRAGMA table_info(todos)`).all();
    const hasDirectionId = tableInfo.some(col => col.name === 'direction_id');
    if (!hasDirectionId) {
      db.exec(`ALTER TABLE todos ADD COLUMN direction_id TEXT DEFAULT NULL`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_todos_direction ON todos(direction_id)`);

    const hasDocumentId = tableInfo.some(col => col.name === 'document_id');
    if (!hasDocumentId) {
      db.exec(`ALTER TABLE todos ADD COLUMN document_id TEXT DEFAULT NULL`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_todos_document ON todos(document_id)`);

    // Auto-migrate legacy direction todos with NULL document_id to their direction's default document
    const orphanTodos = db.prepare(`
      SELECT DISTINCT direction_id FROM todos 
      WHERE direction_id IS NOT NULL AND direction_id != '' AND (document_id IS NULL OR document_id = '')
    `).all();

    for (const row of orphanTodos) {
      const defaultDoc = db.prepare(`
        SELECT id FROM direction_documents 
        WHERE direction_id = ? 
        ORDER BY is_default DESC, order_rank ASC, created_at ASC 
        LIMIT 1
      `).get(row.direction_id);

      if (defaultDoc && defaultDoc.id) {
        db.prepare(`
          UPDATE todos 
          SET document_id = ? 
          WHERE direction_id = ? AND (document_id IS NULL OR document_id = '')
        `).run(defaultDoc.id, row.direction_id);
      }
    }
  } catch (err) {
    console.error('[TodoEngine] direction_id / document_id migration check error:', err);
  }

  // Ensure order_rank column exists for existing installations
  try {
    const tableInfo = db.prepare(`PRAGMA table_info(todos)`).all();
    const hasRank = tableInfo.some(col => col.name === 'order_rank');
    if (!hasRank) {
      db.exec(`ALTER TABLE todos ADD COLUMN order_rank REAL DEFAULT 0`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_todos_rank ON todos(order_rank)`);
    }
    // Initialize order_rank if all are zero
    const unranked = db.prepare(`SELECT count(*) as cnt FROM todos WHERE order_rank = 0`).get();
    const total = db.prepare(`SELECT count(*) as cnt FROM todos`).get();
    if (unranked && total && unranked.cnt === total.cnt && total.cnt > 0) {
      const allItems = db.prepare(`
        SELECT id FROM todos 
        ORDER BY pinned DESC, 
          CASE status WHEN 'in_progress' THEN 1 WHEN 'todo' THEN 2 WHEN 'done' THEN 3 ELSE 4 END ASC,
          CASE priority WHEN 'p0' THEN 1 WHEN 'p1' THEN 2 WHEN 'p2' THEN 3 WHEN 'p3' THEN 4 ELSE 5 END ASC,
          created_at ASC
      `).all();
      const updateStmt = db.prepare(`UPDATE todos SET order_rank = ? WHERE id = ?`);
      allItems.forEach((item, idx) => {
        updateStmt.run((idx + 1) * 1000.0, item.id);
      });
    }
  } catch (err) {
    console.error('[TodoEngine] order_rank migration check error:', err);
  }

  initialized = true;
}

/**
 * Get todos with multi-dimensional filtering & sorting, supporting direction_id, document_id, and backward-compatible domain
 */
export function getTodos({
  status = 'all',
  priority,
  category,
  domain,
  direction_id,
  document_id,
  search,
  limit = 100,
  offset = 0
} = {}) {
  initTodoSchema();
  const db = getMemosDB();

  let sql = `SELECT * FROM todos WHERE 1=1`;
  const params = [];

  // 1. direction_id takes highest precedence for spatial organization
  if (direction_id !== undefined && direction_id !== null && direction_id !== '') {
    if (direction_id === 'inbox' || direction_id === 'none') {
      sql += ` AND (direction_id IS NULL OR direction_id = '')`;
    } else if (direction_id !== 'all') {
      sql += ` AND direction_id = ?`;
      params.push(direction_id);
    }
    // if 'all', do not constrain by direction_id
  } else if (domain && domain !== 'all') {
    // Backward compatibility with domain
    sql += ` AND domain = ?`;
    params.push(domain === 'life' ? 'life' : 'work');
  }

  // 2. document_id takes precedence for Tier 2 blueprint document isolation
  if (document_id !== undefined && document_id !== null && document_id !== '') {
    if (document_id === 'none') {
      sql += ` AND (document_id IS NULL OR document_id = '')`;
    } else if (document_id !== 'all') {
      sql += ` AND document_id = ?`;
      params.push(document_id);
    }
  }

  if (status && status !== 'all') {
    if (status === 'active') {
      sql += ` AND status IN ('todo', 'in_progress')`;
    } else {
      sql += ` AND status = ?`;
      params.push(status);
    }
  }

  if (priority && priority !== 'all') {
    sql += ` AND priority = ?`;
    params.push(priority);
  }

  if (category && category !== 'all') {
    sql += ` AND category = ?`;
    params.push(category);
  }

  if (search && search.trim()) {
    const q = `%${search.trim()}%`;
    sql += ` AND (title LIKE ? OR content_md LIKE ? OR tags_json LIKE ?)`;
    params.push(q, q, q);
  }

  // Sort: custom order_rank ASC, then created_at DESC
  sql += `
    ORDER BY 
      order_rank ASC,
      created_at DESC
    LIMIT ? OFFSET ?
  `;
  params.push(Number(limit), Number(offset));

  const rows = db.prepare(sql).all(...params);
  return rows.map(r => ({
    ...r,
    tags: JSON.parse(r.tags_json || '[]')
  }));
}

/**
 * Get comprehensive statistics for todos supporting direction_id, document_id, or domain
 */
export function getTodoStats({ domain, direction_id, document_id } = {}) {
  initTodoSchema();
  const db = getMemosDB();

  let whereClause = `WHERE 1=1`;
  const params = [];

  if (direction_id !== undefined && direction_id !== null && direction_id !== '') {
    if (direction_id === 'inbox' || direction_id === 'none') {
      whereClause += ` AND (direction_id IS NULL OR direction_id = '')`;
    } else if (direction_id !== 'all') {
      whereClause += ` AND direction_id = ?`;
      params.push(direction_id);
    }
  } else if (domain && domain !== 'all') {
    whereClause += ` AND domain = ?`;
    params.push(domain === 'life' ? 'life' : 'work');
  }

  if (document_id !== undefined && document_id !== null && document_id !== '') {
    if (document_id === 'none') {
      whereClause += ` AND (document_id IS NULL OR document_id = '')`;
    } else if (document_id !== 'all') {
      whereClause += ` AND document_id = ?`;
      params.push(document_id);
    }
  }

  const totalRow = db.prepare(`SELECT count(*) as count FROM todos ${whereClause}`).get(...params) || { count: 0 };
  const todoRow = db.prepare(`SELECT count(*) as count FROM todos ${whereClause} AND status = 'todo'`).get(...params) || { count: 0 };
  const inProgressRow = db.prepare(`SELECT count(*) as count FROM todos ${whereClause} AND status = 'in_progress'`).get(...params) || { count: 0 };
  const doneRow = db.prepare(`SELECT count(*) as count FROM todos ${whereClause} AND status = 'done'`).get(...params) || { count: 0 };
  const p0Row = db.prepare(`SELECT count(*) as count FROM todos ${whereClause} AND priority = 'p0' AND status != 'done'`).get(...params) || { count: 0 };

  const total = totalRow.count;
  const in_progress = inProgressRow.count;
  const todo = todoRow.count;
  const active = todo + in_progress;
  const done = doneRow.count;

  const completion_rate = total > 0 ? Math.round((done / total) * 100) : 0;

  return {
    domain: domain || 'all',
    direction_id: direction_id || null,
    total,
    active,
    in_progress,
    todo,
    done,
    p0_count: p0Row.count,
    completion_rate
  };
}

/**
 * Get stats for both work and life domains (for backward-compatible badge counters)
 */
export function getAllDomainsStats() {
  initTodoSchema();
  return {
    work: getTodoStats({ domain: 'work' }),
    life: getTodoStats({ domain: 'life' })
  };
}

/**
 * Get single todo by ID
 */
export function getTodoById(id) {
  initTodoSchema();
  const db = getMemosDB();
  const row = db.prepare(`SELECT * FROM todos WHERE id = ?`).get(id);
  if (!row) return null;
  return {
    ...row,
    tags: JSON.parse(row.tags_json || '[]')
  };
}

/**
 * Create a new todo
 */
export function createTodo({
  id: customId,
  title,
  content_md = '',
  status = 'todo',
  priority = 'p1',
  category = '综合',
  domain = 'work',
  direction_id = null,
  document_id = null,
  tags = [],
  due_date = '',
  pinned = 0
}) {
  initTodoSchema();
  const db = getMemosDB();

  if (!title || !title.trim()) {
    throw new Error('待办标题不能为空');
  }

  const d = domain === 'life' ? 'life' : 'work';
  const finalCategory = (category && category.trim()) ? category.trim() : '综合';
  const finalDirectionId = (direction_id && String(direction_id).trim()) ? String(direction_id).trim() : null;
  const finalDocumentId = (document_id && String(document_id).trim()) ? String(document_id).trim() : null;

  const id = customId || `todo_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();

  // Validate status & priority
  const validStatuses = ['todo', 'in_progress', 'done', 'archived'];
  const finalStatus = validStatuses.includes(status) ? status : 'todo';
  const validPriorities = ['p0', 'p1', 'p2', 'p3'];
  const finalPriority = validPriorities.includes(priority) ? priority : 'p1';

  const completed_at = finalStatus === 'done' ? now : '';

  // Determine initial order_rank
  let minRank = 1000.0;
  if (finalDocumentId) {
    const minRankRow = db.prepare(`SELECT MIN(order_rank) as min_rank FROM todos WHERE document_id = ?`).get(finalDocumentId);
    if (minRankRow && minRankRow.min_rank !== null) {
      minRank = Number(minRankRow.min_rank);
    }
  } else if (finalDirectionId) {
    const minRankRow = db.prepare(`SELECT MIN(order_rank) as min_rank FROM todos WHERE direction_id = ?`).get(finalDirectionId);
    if (minRankRow && minRankRow.min_rank !== null) {
      minRank = Number(minRankRow.min_rank);
    }
  } else {
    const minRankRow = db.prepare(`SELECT MIN(order_rank) as min_rank FROM todos WHERE domain = ?`).get(d);
    if (minRankRow && minRankRow.min_rank !== null) {
      minRank = Number(minRankRow.min_rank);
    }
  }
  const initialRank = minRank - 1000.0;

  try {
    db.prepare(`
      INSERT OR REPLACE INTO todos (
        id, title, content_md, status, priority, category, domain, direction_id, document_id, tags_json, due_date, pinned, order_index, order_rank, completed_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      title.trim(),
      (content_md || '').trim(),
      finalStatus,
      finalPriority,
      finalCategory,
      d,
      finalDirectionId,
      finalDocumentId,
      JSON.stringify(Array.isArray(tags) ? tags : []),
      due_date || '',
      pinned ? 1 : 0,
      0,
      initialRank,
      completed_at,
      now,
      now
    );
  } catch (err) {
    console.error('[TodoEngine] createTodo error isolated:', err.message);
    throw err;
  }

  return getTodoById(id);
}

/**
 * Update an existing todo
 */
export function updateTodo(id, updates = {}) {
  initTodoSchema();
  const db = getMemosDB();

  const existing = getTodoById(id);
  if (!existing) {
    throw new Error(`待办不存在: ${id}`);
  }

  const now = new Date().toISOString();
  const title = updates.title !== undefined ? String(updates.title).trim() : existing.title;
  const content_md = updates.content_md !== undefined ? String(updates.content_md) : existing.content_md;
  const priority = updates.priority !== undefined ? updates.priority : existing.priority;
  const category = updates.category !== undefined ? String(updates.category).trim() : existing.category;
  const domain = updates.domain !== undefined ? (updates.domain === 'life' ? 'life' : 'work') : (existing.domain || 'work');
  const direction_id = updates.direction_id !== undefined ? (updates.direction_id ? String(updates.direction_id).trim() : null) : existing.direction_id;
  const document_id = updates.document_id !== undefined ? (updates.document_id ? String(updates.document_id).trim() : null) : existing.document_id;
  const tags = updates.tags !== undefined ? (Array.isArray(updates.tags) ? updates.tags : []) : existing.tags;
  const due_date = updates.due_date !== undefined ? updates.due_date : existing.due_date;
  const pinned = updates.pinned !== undefined ? (updates.pinned ? 1 : 0) : existing.pinned;
  
  let status = updates.status !== undefined ? updates.status : existing.status;
  let completed_at = existing.completed_at;

  if (updates.status !== undefined) {
    if (updates.status === 'done' && existing.status !== 'done') {
      completed_at = now;
    } else if (updates.status !== 'done') {
      completed_at = '';
    }
  }

  db.prepare(`
    UPDATE todos SET
      title = ?,
      content_md = ?,
      status = ?,
      priority = ?,
      category = ?,
      domain = ?,
      direction_id = ?,
      document_id = ?,
      tags_json = ?,
      due_date = ?,
      pinned = ?,
      completed_at = ?,
      updated_at = ?
    WHERE id = ?
  `).run(
    title,
    content_md,
    status,
    priority,
    category,
    domain,
    direction_id,
    document_id,
    JSON.stringify(tags),
    due_date,
    pinned,
    completed_at,
    now,
    id
  );

  return getTodoById(id);
}

/**
 * Toggle completion status (todo/in_progress -> done, done -> todo)
 */
export function toggleTodo(id) {
  initTodoSchema();
  const existing = getTodoById(id);
  if (!existing) {
    throw new Error(`待办不存在: ${id}`);
  }

  const newStatus = existing.status === 'done' ? 'todo' : 'done';
  return updateTodo(id, { status: newStatus });
}

/**
 * Update status directly ('todo' | 'in_progress' | 'done' | 'archived')
 */
export function updateTodoStatus(id, newStatus) {
  return updateTodo(id, { status: newStatus });
}

/**
 * Delete a todo
 */
export function deleteTodo(id) {
  initTodoSchema();
  const db = getMemosDB();
  const info = db.prepare(`DELETE FROM todos WHERE id = ?`).run(id);
  return info.changes > 0;
}

/**
 * Get all categories and their task counts
 */
export function getCategories({ domain, direction_id } = {}) {
  initTodoSchema();
  const db = getMemosDB();

  let whereClause = `WHERE 1=1`;
  const params = [];

  if (direction_id !== undefined && direction_id !== null && direction_id !== '') {
    if (direction_id === 'inbox' || direction_id === 'none') {
      whereClause += ` AND (direction_id IS NULL OR direction_id = '')`;
    } else if (direction_id !== 'all') {
      whereClause += ` AND direction_id = ?`;
      params.push(direction_id);
    }
  } else if (domain && domain !== 'all') {
    whereClause += ` AND domain = ?`;
    params.push(domain === 'life' ? 'life' : 'work');
  }

  const rows = db.prepare(`
    SELECT 
      category, 
      count(*) as total,
      SUM(CASE WHEN status IN ('todo', 'in_progress') THEN 1 ELSE 0 END) as active_count
    FROM todos 
    ${whereClause}
    GROUP BY category 
    ORDER BY active_count DESC, total DESC
  `).all(...params);

  return rows.map(r => ({
    name: r.category || '综合',
    total: r.total,
    activeCount: r.active_count || 0
  }));
}

/**
 * Reorder a todo using Fractional Indexing
 */
export function reorderTodo({ id, targetId, position = 'before', newRank = null, newStatus = null }) {
  initTodoSchema();
  const db = getMemosDB();

  const current = getTodoById(id);
  if (!current) {
    throw new Error(`待办不存在: ${id}`);
  }

  let finalRank = current.order_rank;

  // 1. If explicit rank is provided, use it directly
  if (typeof newRank === 'number' && !isNaN(newRank)) {
    finalRank = newRank;
  } else if (targetId && targetId !== id) {
    // 2. Compute fractional rank based on targetId and position
    const target = getTodoById(targetId);
    if (target) {
      if (position === 'before') {
        const prevItem = db.prepare(`
          SELECT order_rank FROM todos 
          WHERE order_rank < ? AND id != ?
          ORDER BY order_rank DESC LIMIT 1
        `).get(target.order_rank, id);

        if (prevItem && prevItem.order_rank !== null) {
          finalRank = (prevItem.order_rank + target.order_rank) / 2.0;
        } else {
          finalRank = target.order_rank - 1000.0;
        }
      } else { // 'after'
        const nextItem = db.prepare(`
          SELECT order_rank FROM todos 
          WHERE order_rank > ? AND id != ?
          ORDER BY order_rank ASC LIMIT 1
        `).get(target.order_rank, id);

        if (nextItem && nextItem.order_rank !== null) {
          finalRank = (target.order_rank + nextItem.order_rank) / 2.0;
        } else {
          finalRank = target.order_rank + 1000.0;
        }
      }
    }
  }

  // Safety check: avoid rank <= 0 or NaN
  if (typeof finalRank !== 'number' || isNaN(finalRank)) {
    finalRank = 1000.0;
  }

  const now = new Date().toISOString();
  let statusUpdate = null;
  let completedAtUpdate = null;

  if (newStatus && ['todo', 'in_progress', 'done', 'archived'].includes(newStatus)) {
    statusUpdate = newStatus;
    if (newStatus === 'done' && current.status !== 'done') {
      completedAtUpdate = now;
    } else if (newStatus !== 'done' && current.status === 'done') {
      completedAtUpdate = '';
    }
  }

  if (statusUpdate !== null) {
    db.prepare(`
      UPDATE todos SET
        order_rank = ?,
        status = ?,
        completed_at = COALESCE(?, completed_at),
        updated_at = ?
      WHERE id = ?
    `).run(finalRank, statusUpdate, completedAtUpdate, now, id);
  } else {
    db.prepare(`
      UPDATE todos SET
        order_rank = ?,
        updated_at = ?
      WHERE id = ?
    `).run(finalRank, now, id);
  }

  return getTodoById(id);
}
