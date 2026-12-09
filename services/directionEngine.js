import crypto from 'crypto';
import { getMemosDB } from './memoEngine.js';
import { initTodoSchema, createTodo, getTodos, getTodoStats } from './todoEngine.js';
import { initDirectionNotesSchema, getNotesByDirection } from './directionNotesEngine.js';

let initialized = false;

/**
 * Initialize Directions schema in the shared SQLite database (data/memos.db)
 */
export function initDirectionSchema() {
  if (initialized) return;
  const db = getMemosDB();

  db.exec(`
    CREATE TABLE IF NOT EXISTS directions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      icon TEXT DEFAULT '🧭',
      summary TEXT DEFAULT '',
      content_md TEXT DEFAULT '',
      pinned INTEGER DEFAULT 0,
      order_rank REAL DEFAULT 0,
      tags_json TEXT DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_directions_pinned ON directions(pinned);
    CREATE INDEX IF NOT EXISTS idx_directions_rank ON directions(order_rank);
    CREATE INDEX IF NOT EXISTS idx_directions_updated ON directions(updated_at);

    CREATE TABLE IF NOT EXISTS direction_documents (
      id TEXT PRIMARY KEY,
      direction_id TEXT NOT NULL,
      title TEXT NOT NULL,
      icon TEXT DEFAULT '#',
      content_md TEXT DEFAULT '',
      order_rank REAL DEFAULT 0,
      is_default INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (direction_id) REFERENCES directions(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_dir_docs_dir ON direction_documents(direction_id);
  `);

  // Ensure helper columns for legacy link compatibility exist
  try {
    const tableInfo = db.prepare(`PRAGMA table_info(directions)`).all();
    const colNames = tableInfo.map(c => c.name);
    if (!colNames.includes('linked_todo_ids')) {
      db.prepare(`ALTER TABLE directions ADD COLUMN linked_todo_ids TEXT DEFAULT '[]'`).run();
    }
    if (!colNames.includes('linked_memo_ids')) {
      db.prepare(`ALTER TABLE directions ADD COLUMN linked_memo_ids TEXT DEFAULT '[]'`).run();
    }
    if (!colNames.includes('excluded_todo_ids')) {
      db.prepare(`ALTER TABLE directions ADD COLUMN excluded_todo_ids TEXT DEFAULT '[]'`).run();
    }
    if (!colNames.includes('excluded_memo_ids')) {
      db.prepare(`ALTER TABLE directions ADD COLUMN excluded_memo_ids TEXT DEFAULT '[]'`).run();
    }
  } catch (err) {
    console.error('[DirectionEngine] Migration error:', err);
  }

  // Ensure dependent schemas are initialized
  initTodoSchema();
  initDirectionNotesSchema();

  initialized = true;
}

/**
 * Format raw SQLite row into typed direction object with parsed arrays
 */
function formatDirectionRow(r) {
  if (!r) return null;
  let linkedTodoIds = [];
  let linkedMemoIds = [];
  let excludedTodoIds = [];
  let excludedMemoIds = [];
  try {
    linkedTodoIds = JSON.parse(r.linked_todo_ids || '[]');
  } catch (e) {
    linkedTodoIds = [];
  }
  try {
    linkedMemoIds = JSON.parse(r.linked_memo_ids || '[]');
  } catch (e) {
    linkedMemoIds = [];
  }
  try {
    excludedTodoIds = JSON.parse(r.excluded_todo_ids || '[]');
  } catch (e) {
    excludedTodoIds = [];
  }
  try {
    excludedMemoIds = JSON.parse(r.excluded_memo_ids || '[]');
  } catch (e) {
    excludedMemoIds = [];
  }
  return {
    ...r,
    tags: JSON.parse(r.tags_json || '[]'),
    linked_todo_ids: Array.isArray(linkedTodoIds) ? linkedTodoIds : [],
    linked_memo_ids: Array.isArray(linkedMemoIds) ? linkedMemoIds : [],
    excluded_todo_ids: Array.isArray(excludedTodoIds) ? excludedTodoIds : [],
    excluded_memo_ids: Array.isArray(excludedMemoIds) ? excludedMemoIds : []
  };
}

/**
 * List all strategic directions ordered by pinned status, order_rank, and updated_at
 * Enriched with dynamic todo and notes counters
 */
export function listDirections() {
  initDirectionSchema();
  const db = getMemosDB();
  const rows = db.prepare(`
    SELECT * FROM directions
    ORDER BY pinned DESC, order_rank ASC, updated_at DESC
  `).all();

  return rows.map(r => {
    const dir = formatDirectionRow(r);
    // Aggregate real-time stats
    const todoStat = db.prepare(`
      SELECT 
        count(*) as total,
        SUM(CASE WHEN status IN ('todo', 'in_progress') THEN 1 ELSE 0 END) as active
      FROM todos
      WHERE direction_id = ?
    `).get(dir.id) || { total: 0, active: 0 };

    const notesCount = db.prepare(`
      SELECT count(*) as count FROM direction_notes WHERE direction_id = ?
    `).get(dir.id) || { count: 0 };

    return {
      ...dir,
      todoStats: {
        total: todoStat.total || 0,
        active: todoStat.active || 0
      },
      notesCount: notesCount.count || 0
    };
  });
}

/**
 * Get single direction by ID
 */
export function getDirection(id) {
  initDirectionSchema();
  if (!id) return null;
  const db = getMemosDB();
  const row = db.prepare(`SELECT * FROM directions WHERE id = ?`).get(id);
  if (!row) return null;
  return formatDirectionRow(row);
}

/**
 * Create a new strategic direction
 */
export function createDirection({
  id: customId,
  title,
  icon = '🧭',
  summary = '',
  content_md = '',
  pinned = 0,
  order_rank,
  tags = []
}) {
  initDirectionSchema();
  const db = getMemosDB();

  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  if (!cleanTitle) {
    throw new Error('战略方向标题不能为空');
  }

  const id = customId || `dir_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();

  let rank = Number(order_rank);
  if (isNaN(rank)) {
    const maxRankRow = db.prepare(`SELECT MAX(order_rank) as max_rank FROM directions`).get();
    rank = (maxRankRow && maxRankRow.max_rank !== null) ? Number(maxRankRow.max_rank) + 10.0 : 10.0;
  }

  const tagsArr = Array.isArray(tags) ? tags.map(t => String(t).trim()).filter(Boolean) : [];

  db.prepare(`
    INSERT OR REPLACE INTO directions (
      id, title, icon, summary, content_md, pinned, order_rank, tags_json, linked_todo_ids, linked_memo_ids, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?)
  `).run(
    id,
    cleanTitle,
    icon || '🧭',
    summary || '',
    content_md || '',
    pinned ? 1 : 0,
    rank,
    JSON.stringify(tagsArr),
    now,
    now
  );

  return getDirection(id);
}

/**
 * Update existing strategic direction
 */
export function updateDirection(id, changes = {}) {
  initDirectionSchema();
  const existing = getDirection(id);
  if (!existing) {
    throw new Error(`战略方向不存在: ${id}`);
  }

  const db = getMemosDB();
  const now = new Date().toISOString();

  const title = changes.title !== undefined ? String(changes.title).trim() : existing.title;
  if (!title) {
    throw new Error('战略方向标题不能为空');
  }
  const icon = changes.icon !== undefined ? (String(changes.icon).trim() || '🧭') : existing.icon;
  const summary = changes.summary !== undefined ? String(changes.summary) : existing.summary;
  const content_md = changes.content_md !== undefined ? String(changes.content_md) : existing.content_md;
  const pinned = changes.pinned !== undefined ? (changes.pinned ? 1 : 0) : existing.pinned;
  const order_rank = changes.order_rank !== undefined ? Number(changes.order_rank) : existing.order_rank;
  const tags = changes.tags !== undefined ? (Array.isArray(changes.tags) ? changes.tags : []) : existing.tags;
  const linked_todo_ids = changes.linked_todo_ids !== undefined ? (Array.isArray(changes.linked_todo_ids) ? changes.linked_todo_ids : []) : existing.linked_todo_ids;
  const linked_memo_ids = changes.linked_memo_ids !== undefined ? (Array.isArray(changes.linked_memo_ids) ? changes.linked_memo_ids : []) : existing.linked_memo_ids;

  db.prepare(`
    UPDATE directions SET
      title = ?,
      icon = ?,
      summary = ?,
      content_md = ?,
      pinned = ?,
      order_rank = ?,
      tags_json = ?,
      linked_todo_ids = ?,
      linked_memo_ids = ?,
      updated_at = ?
    WHERE id = ?
  `).run(
    title,
    icon,
    summary,
    content_md,
    pinned,
    order_rank,
    JSON.stringify(tags),
    JSON.stringify(linked_todo_ids),
    JSON.stringify(linked_memo_ids),
    now,
    id
  );

  return getDirection(id);
}

/**
 * Delete strategic direction safely (unbinds todos to Inbox, deletes direction notes)
 */
export function deleteDirection(id) {
  initDirectionSchema();
  const db = getMemosDB();

  // Safety: revert todos linked to this direction to Inbox (direction_id = NULL)
  db.prepare(`UPDATE todos SET direction_id = NULL WHERE direction_id = ?`).run(id);

  // Delete direction notes cascade
  db.prepare(`DELETE FROM direction_notes WHERE direction_id = ?`).run(id);

  // Delete direction documents cascade
  db.prepare(`DELETE FROM direction_documents WHERE direction_id = ?`).run(id);

  // Delete direction
  const res = db.prepare(`DELETE FROM directions WHERE id = ?`).run(id);
  return res.changes > 0;
}

/**
 * Get all documents for a direction
 */
export function getDocumentsByDirection(directionId) {
  initDirectionSchema();
  if (!directionId) return [];
  const db = getMemosDB();
  const rows = db.prepare(`
    SELECT * FROM direction_documents
    WHERE direction_id = ?
    ORDER BY is_default DESC, order_rank ASC, created_at ASC
  `).all(directionId);
  return rows.map(r => ({
    ...r,
    is_default: Boolean(r.is_default)
  }));
}

/**
 * Get single document by ID
 */
export function getDocument(docId) {
  initDirectionSchema();
  if (!docId) return null;
  const db = getMemosDB();
  const row = db.prepare(`SELECT * FROM direction_documents WHERE id = ?`).get(docId);
  if (!row) return null;
  return {
    ...row,
    is_default: Boolean(row.is_default)
  };
}

/**
 * Create a new document under a direction
 */
export function createDocument({ id: customId, directionId, title, content_md = '', icon = '#', order_rank }) {
  initDirectionSchema();
  const direction = getDirection(directionId);
  if (!direction) {
    throw new Error(`战略方向不存在: ${directionId}`);
  }
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  if (!cleanTitle) {
    throw new Error('文档标题不能为空');
  }

  const db = getMemosDB();
  const now = new Date().toISOString();
  const id = customId || `doc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

  let rank = Number(order_rank);
  if (isNaN(rank)) {
    const maxRankRow = db.prepare(`SELECT MAX(order_rank) as max_rank FROM direction_documents WHERE direction_id = ?`).get(directionId);
    rank = (maxRankRow && maxRankRow.max_rank !== null) ? Number(maxRankRow.max_rank) + 10.0 : 10.0;
  }

  db.prepare(`
    INSERT OR REPLACE INTO direction_documents (
      id, direction_id, title, icon, content_md, order_rank, is_default, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
  `).run(
    id,
    directionId,
    cleanTitle,
    icon || '#',
    content_md || '',
    rank,
    now,
    now
  );

  return getDocument(id);
}

/**
 * Update an existing document
 */
export function updateDocument(docId, changes = {}) {
  initDirectionSchema();
  const existing = getDocument(docId);
  if (!existing) {
    throw new Error(`文档不存在: ${docId}`);
  }

  const db = getMemosDB();
  const now = new Date().toISOString();

  const title = changes.title !== undefined ? String(changes.title).trim() : existing.title;
  if (!title) {
    throw new Error('文档标题不能为空');
  }
  const icon = changes.icon !== undefined ? (String(changes.icon).trim() || '#') : existing.icon;
  const content_md = changes.content_md !== undefined ? String(changes.content_md) : existing.content_md;
  const order_rank = changes.order_rank !== undefined ? Number(changes.order_rank) : existing.order_rank;

  db.prepare(`
    UPDATE direction_documents SET
      title = ?,
      icon = ?,
      content_md = ?,
      order_rank = ?,
      updated_at = ?
    WHERE id = ?
  `).run(
    title,
    icon,
    content_md,
    order_rank,
    now,
    docId
  );

  // If this is default doc, also sync back to direction's content_md for backwards compatibility
  if (existing.is_default) {
    db.prepare(`UPDATE directions SET content_md = ?, updated_at = ? WHERE id = ?`).run(
      content_md,
      now,
      existing.direction_id
    );
  }

  return getDocument(docId);
}

/**
 * Delete a document
 */
export function deleteDocument(docId) {
  initDirectionSchema();
  const existing = getDocument(docId);
  if (!existing) {
    throw new Error(`文档不存在: ${docId}`);
  }

  const db = getMemosDB();
  const res = db.prepare(`DELETE FROM direction_documents WHERE id = ?`).run(docId);
  return res.changes > 0;
}

/**
 * Reorder direction using fractional indexing
 */
export function reorderDirection({ id, targetId, position = 'before', newRank = null }) {
  initDirectionSchema();
  const db = getMemosDB();

  const current = getDirection(id);
  if (!current) {
    throw new Error(`战略方向不存在: ${id}`);
  }

  let finalRank = current.order_rank;

  if (typeof newRank === 'number' && !isNaN(newRank)) {
    finalRank = newRank;
  } else if (targetId && targetId !== id) {
    const target = getDirection(targetId);
    if (target) {
      if (position === 'before') {
        const prevItem = db.prepare(`
          SELECT order_rank FROM directions 
          WHERE order_rank < ? AND id != ?
          ORDER BY order_rank DESC LIMIT 1
        `).get(target.order_rank, id);

        if (prevItem && prevItem.order_rank !== null) {
          finalRank = (prevItem.order_rank + target.order_rank) / 2;
        } else {
          finalRank = target.order_rank - 10.0;
        }
      } else {
        const nextItem = db.prepare(`
          SELECT order_rank FROM directions 
          WHERE order_rank > ? AND id != ?
          ORDER BY order_rank ASC LIMIT 1
        `).get(target.order_rank, id);

        if (nextItem && nextItem.order_rank !== null) {
          finalRank = (target.order_rank + nextItem.order_rank) / 2;
        } else {
          finalRank = target.order_rank + 10.0;
        }
      }
    }
  }

  const now = new Date().toISOString();
  db.prepare(`UPDATE directions SET order_rank = ?, updated_at = ? WHERE id = ?`).run(finalRank, now, id);

  return getDirection(id);
}

/**
 * Reorder document within a direction using fractional indexing
 */
export function reorderDocument({ docId, targetDocId, position = 'before', newRank = null }) {
  initDirectionSchema();
  const db = getMemosDB();

  const current = getDocument(docId);
  if (!current) {
    throw new Error(`文档不存在: ${docId}`);
  }

  const directionId = current.direction_id;
  let finalRank = current.order_rank;

  if (typeof newRank === 'number' && !isNaN(newRank)) {
    finalRank = newRank;
  } else if (targetDocId && targetDocId !== docId) {
    const target = getDocument(targetDocId);
    if (target && target.direction_id === directionId) {
      if (position === 'before') {
        const prevItem = db.prepare(`
          SELECT order_rank FROM direction_documents 
          WHERE direction_id = ? AND order_rank < ? AND id != ?
          ORDER BY order_rank DESC LIMIT 1
        `).get(directionId, target.order_rank, docId);

        if (prevItem && prevItem.order_rank !== null) {
          finalRank = (prevItem.order_rank + target.order_rank) / 2;
        } else {
          finalRank = target.order_rank - 10.0;
        }
      } else {
        const nextItem = db.prepare(`
          SELECT order_rank FROM direction_documents 
          WHERE direction_id = ? AND order_rank > ? AND id != ?
          ORDER BY order_rank ASC LIMIT 1
        `).get(directionId, target.order_rank, docId);

        if (nextItem && nextItem.order_rank !== null) {
          finalRank = (target.order_rank + nextItem.order_rank) / 2;
        } else {
          finalRank = target.order_rank + 10.0;
        }
      }
    }
  }

  const now = new Date().toISOString();
  db.prepare(`UPDATE direction_documents SET order_rank = ?, updated_at = ? WHERE id = ?`).run(finalRank, now, docId);

  return getDocument(docId);
}

/**
 * Get companion context for a direction: first-class related Todos, Notes, and legacy linked Memos
 * Supports Tier 2 blueprint document isolation via documentId
 */
export function getDirectionContext(id, documentId = null) {
  initDirectionSchema();
  const direction = getDirection(id);
  if (!direction) return null;

  const db = getMemosDB();

  // Documents linked to this direction
  const documents = getDocumentsByDirection(id);

  // Determine active document ID (if not explicitly specified, fallback to default document)
  let effectiveDocId = documentId;
  if (!effectiveDocId && documents.length > 0) {
    const defaultDoc = documents.find(d => d.is_default) || documents[0];
    effectiveDocId = defaultDoc ? defaultDoc.id : null;
  }

  // 1. First-Class Todos linked via direction_id and document_id (Primary SSOT)
  let todoRows = [];
  if (effectiveDocId && effectiveDocId !== 'all') {
    todoRows = db.prepare(`
      SELECT * FROM todos
      WHERE direction_id = ? AND document_id = ?
      ORDER BY pinned DESC,
        CASE status WHEN 'in_progress' THEN 1 WHEN 'todo' THEN 2 WHEN 'done' THEN 3 ELSE 4 END ASC,
        order_rank ASC,
        updated_at DESC
    `).all(id, effectiveDocId);
  } else {
    todoRows = db.prepare(`
      SELECT * FROM todos
      WHERE direction_id = ?
      ORDER BY pinned DESC,
        CASE status WHEN 'in_progress' THEN 1 WHEN 'todo' THEN 2 WHEN 'done' THEN 3 ELSE 4 END ASC,
        order_rank ASC,
        updated_at DESC
    `).all(id);
  }

  const relatedTodos = todoRows.map(r => ({
    ...r,
    tags: JSON.parse(r.tags_json || '[]'),
    isExplicitlyLinked: true
  }));

  // 2. Direction Notes (Lightweight draft scratchpad strictly bound to document)
  const relatedNotes = getNotesByDirection(id, effectiveDocId);

  // 3. Explicitly Linked Memos (Global Obsidian Memos, user-curated)
  const linkedMemoIds = Array.isArray(direction.linked_memo_ids) ? direction.linked_memo_ids : [];
  const excludedMemoIds = new Set(direction.excluded_memo_ids || []);
  const activeMemoIds = linkedMemoIds.filter(mid => mid && !excludedMemoIds.has(mid));

  let relatedMemos = [];
  if (activeMemoIds.length > 0) {
    const placeholders = activeMemoIds.map(() => '?').join(',');
    const memoRows = db.prepare(`
      SELECT * FROM memos
      WHERE id IN (${placeholders})
      ORDER BY pinned DESC, updated_at DESC
    `).all(...activeMemoIds);

    relatedMemos = memoRows.map(r => ({
      ...r,
      tags: JSON.parse(r.tags_json || '[]'),
      images: JSON.parse(r.images_json || '[]'),
      isExplicitlyLinked: true
    }));
  }

  // Summary stats for active document / direction
  const todoStats = getTodoStats({
    direction_id: id,
    document_id: effectiveDocId && effectiveDocId !== 'all' ? effectiveDocId : null
  });

  return {
    direction,
    documents,
    activeDocId: effectiveDocId,
    relatedTodos,
    relatedNotes,
    relatedMemos,
    todoStats
  };
}

/**
 * Quick create a Todo physically bound to a specific direction and document
 */
export function createTodoForDirection(directionId, {
  title,
  content_md = '',
  priority = 'p1',
  status = 'todo',
  category,
  tags = [],
  due_date = '',
  document_id = null
}) {
  const direction = getDirection(directionId);
  if (!direction) {
    throw new Error(`战略方向不存在: ${directionId}`);
  }

  const cleanCategory = category || '';
  
  // Merge direction's primary tag if present
  const primaryTag = (direction.tags && direction.tags[0]) ? direction.tags[0] : null;
  const mergedTags = Array.isArray(tags) ? [...tags] : [];
  if (primaryTag && !mergedTags.includes(primaryTag)) {
    mergedTags.push(primaryTag);
  }

  const linkedContent = content_md ? String(content_md).trim() : '';

  return createTodo({
    title,
    content_md: linkedContent,
    priority,
    status,
    category: cleanCategory,
    direction_id: directionId,
    document_id: document_id || null,
    tags: mergedTags,
    due_date
  });
}

/**
 * Link an existing Todo or Memo explicitly to a direction
 */
export function linkItemToDirection(directionId, { type, itemId }) {
  initDirectionSchema();
  const direction = getDirection(directionId);
  if (!direction) {
    throw new Error(`战略方向不存在: ${directionId}`);
  }
  if (!itemId) {
    throw new Error('未提供目标条目 ID');
  }

  const db = getMemosDB();
  const now = new Date().toISOString();
  const sid = String(itemId);

  if (type === 'todo') {
    // Physical update: bind direction_id
    db.prepare(`UPDATE todos SET direction_id = ?, updated_at = ? WHERE id = ?`).run(
      directionId,
      now,
      sid
    );
  } else if (type === 'memo') {
    const ids = new Set(direction.linked_memo_ids || []);
    ids.add(sid);
    const exc = (direction.excluded_memo_ids || []).filter(id => id !== sid);
    db.prepare(`UPDATE directions SET linked_memo_ids = ?, excluded_memo_ids = ?, updated_at = ? WHERE id = ?`).run(
      JSON.stringify(Array.from(ids)),
      JSON.stringify(exc),
      now,
      directionId
    );
  } else {
    throw new Error(`不支持的关联类型: ${type}`);
  }

  return getDirectionContext(directionId);
}

/**
 * Unlink an existing Todo or Memo from a direction
 */
export function unlinkItemFromDirection(directionId, { type, itemId }) {
  initDirectionSchema();
  const direction = getDirection(directionId);
  if (!direction) {
    throw new Error(`战略方向不存在: ${directionId}`);
  }
  if (!itemId) {
    throw new Error('未提供目标条目 ID');
  }

  const db = getMemosDB();
  const now = new Date().toISOString();
  const sid = String(itemId);

  if (type === 'todo') {
    // Physical update: revert to Inbox
    db.prepare(`UPDATE todos SET direction_id = NULL, updated_at = ? WHERE id = ? AND direction_id = ?`).run(
      now,
      sid,
      directionId
    );
  } else if (type === 'memo') {
    const newLinked = (direction.linked_memo_ids || []).filter(id => id !== sid);
    const excSet = new Set(direction.excluded_memo_ids || []);
    excSet.add(sid);
    db.prepare(`UPDATE directions SET linked_memo_ids = ?, excluded_memo_ids = ?, updated_at = ? WHERE id = ?`).run(
      JSON.stringify(newLinked),
      JSON.stringify(Array.from(excSet)),
      now,
      directionId
    );
  } else {
    throw new Error(`不支持的解绑类型: ${type}`);
  }

  return getDirectionContext(directionId);
}

/**
 * Search items (Todos or Memos) available for linking, with link status
 */
export function searchItemsForLinking(directionId, { type = 'todo', query = '', limit = 30 }) {
  initDirectionSchema();
  initTodoSchema();
  const direction = getDirection(directionId);
  if (!direction) {
    throw new Error(`战略方向不存在: ${directionId}`);
  }

  const db = getMemosDB();
  const q = (query || '').trim().toLowerCase();

  if (type === 'todo') {
    const rows = db.prepare(`SELECT * FROM todos ORDER BY updated_at DESC LIMIT 200`).all().map(r => ({
      ...r,
      tags: JSON.parse(r.tags_json || '[]')
    }));

    let filtered = rows;
    if (q) {
      filtered = rows.filter(t => 
        (t.title || '').toLowerCase().includes(q) ||
        (t.category || '').toLowerCase().includes(q) ||
        (t.content_md || '').toLowerCase().includes(q) ||
        t.tags.some(tag => tag.toLowerCase().includes(q))
      );
    }
    return filtered.slice(0, limit).map(t => ({
      ...t,
      isLinked: t.direction_id === directionId
    }));
  } else if (type === 'memo') {
    const linkedSet = new Set(direction.linked_memo_ids || []);
    const rows = db.prepare(`SELECT * FROM memos ORDER BY updated_at DESC LIMIT 300`).all().map(r => ({
      ...r,
      tags: JSON.parse(r.tags_json || '[]'),
      images: JSON.parse(r.images_json || '[]')
    }));

    let filtered = rows;
    if (q) {
      filtered = rows.filter(m => 
        (m.content || '').toLowerCase().includes(q) ||
        (m.category || '').toLowerCase().includes(q) ||
        m.tags.some(tag => tag.toLowerCase().includes(q))
      );
    } else {
      // Default view without query filters out pure web novels noise
      filtered = rows.filter(m => {
        const cat = m.category || '';
        return !cat.startsWith('根源 / 网文') && !cat.startsWith('根源 / 小说');
      });
    }

    return filtered.slice(0, limit).map(m => ({
      ...m,
      isLinked: linkedSet.has(m.id)
    }));
  }

  throw new Error(`未知检索类型: ${type}`);
}
