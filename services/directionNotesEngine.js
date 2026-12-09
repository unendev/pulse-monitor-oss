import crypto from 'crypto';
import { getMemosDB, createMemo } from './memoEngine.js';

let initialized = false;

/**
 * Initialize Direction Notes schema in the shared SQLite database
 */
export function initDirectionNotesSchema() {
  if (initialized) return;
  const db = getMemosDB();

  db.exec(`
    CREATE TABLE IF NOT EXISTS direction_notes (
      id TEXT PRIMARY KEY,
      direction_id TEXT NOT NULL,
      document_id TEXT DEFAULT NULL,
      content TEXT NOT NULL,
      pinned INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (direction_id) REFERENCES directions(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_dir_notes_direction ON direction_notes(direction_id);
    CREATE INDEX IF NOT EXISTS idx_dir_notes_created ON direction_notes(created_at);
  `);

  // Migration check: ensure document_id exists
  try {
    const tableInfo = db.prepare(`PRAGMA table_info(direction_notes)`).all();
    const hasDocId = tableInfo.some(col => col.name === 'document_id');
    if (!hasDocId) {
      db.exec(`ALTER TABLE direction_notes ADD COLUMN document_id TEXT DEFAULT NULL`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_dir_notes_document ON direction_notes(document_id)`);

    // Auto-migrate legacy direction notes with NULL document_id to their direction's default document
    const orphanNotes = db.prepare(`
      SELECT DISTINCT direction_id FROM direction_notes 
      WHERE direction_id IS NOT NULL AND direction_id != '' AND (document_id IS NULL OR document_id = '')
    `).all();

    for (const row of orphanNotes) {
      const defaultDoc = db.prepare(`
        SELECT id FROM direction_documents 
        WHERE direction_id = ? 
        ORDER BY is_default DESC, order_rank ASC, created_at ASC 
        LIMIT 1
      `).get(row.direction_id);

      if (defaultDoc && defaultDoc.id) {
        db.prepare(`
          UPDATE direction_notes 
          SET document_id = ? 
          WHERE direction_id = ? AND (document_id IS NULL OR document_id = '')
        `).run(defaultDoc.id, row.direction_id);
      }
    }
  } catch (err) {
    console.error('[DirectionNotesEngine] Migration check error:', err);
  }

  initialized = true;
}

/**
 * Get all notes belonging to a specific direction and optional document
 */
export function getNotesByDirection(directionId, documentId = null) {
  initDirectionNotesSchema();
  if (!directionId) return [];

  const db = getMemosDB();
  if (directionId === 'all') {
    const rows = db.prepare(`
      SELECT n.*, d.title as direction_title, d.icon as direction_icon
      FROM direction_notes n
      LEFT JOIN directions d ON n.direction_id = d.id
      ORDER BY n.pinned DESC, n.created_at DESC
    `).all();
    return rows;
  }

  if (documentId && documentId !== 'all') {
    const rows = db.prepare(`
      SELECT * FROM direction_notes
      WHERE direction_id = ? AND document_id = ?
      ORDER BY pinned DESC, created_at DESC
    `).all(directionId, documentId);
    return rows;
  }

  const rows = db.prepare(`
    SELECT * FROM direction_notes
    WHERE direction_id = ?
    ORDER BY pinned DESC, created_at DESC
  `).all(directionId);

  return rows;
}

/**
 * Get a single direction note by ID
 */
export function getNoteById(id) {
  initDirectionNotesSchema();
  if (!id) return null;

  const db = getMemosDB();
  const row = db.prepare(`SELECT * FROM direction_notes WHERE id = ?`).get(id);
  return row || null;
}

/**
 * Create a new direction note bound to direction and blueprint document
 */
export function createDirectionNote({ id: customId, directionId, documentId = null, content, pinned = 0 }) {
  initDirectionNotesSchema();

  if (!directionId) {
    throw new Error('未提供所属战略方向 ID');
  }
  const cleanContent = typeof content === 'string' ? content.trim() : '';
  if (!cleanContent) {
    throw new Error('小记内容不能为空');
  }

  const db = getMemosDB();
  const id = customId || `dir_note_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();
  const finalDocId = (documentId && String(documentId).trim()) ? String(documentId).trim() : null;

  db.prepare(`
    INSERT OR REPLACE INTO direction_notes (id, direction_id, document_id, content, pinned, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    directionId,
    finalDocId,
    cleanContent,
    pinned ? 1 : 0,
    now,
    now
  );

  return getNoteById(id);
}

/**
 * Idempotent alias for direction note creation
 */
export const createNote = createDirectionNote;

/**
 * Update an existing direction note
 */
export function updateDirectionNote(id, { content, pinned, documentId }) {
  initDirectionNotesSchema();

  const existing = getNoteById(id);
  if (!existing) {
    throw new Error(`方向小记不存在: ${id}`);
  }

  const db = getMemosDB();
  const now = new Date().toISOString();

  const newContent = content !== undefined ? String(content).trim() : existing.content;
  if (!newContent) {
    throw new Error('小记内容不能为空');
  }
  const newPinned = pinned !== undefined ? (pinned ? 1 : 0) : existing.pinned;
  const newDocId = documentId !== undefined ? (documentId ? String(documentId).trim() : null) : existing.document_id;

  db.prepare(`
    UPDATE direction_notes
    SET content = ?, pinned = ?, document_id = ?, updated_at = ?
    WHERE id = ?
  `).run(newContent, newPinned, newDocId, now, id);

  return getNoteById(id);
}

/**
 * Delete a direction note
 */
export function deleteDirectionNote(id) {
  initDirectionNotesSchema();
  if (!id) return false;

  const db = getMemosDB();
  const res = db.prepare(`DELETE FROM direction_notes WHERE id = ?`).run(id);
  return res.changes > 0;
}

/**
 * Promote a direction note to a global memo (沉淀至全局闪念微记)
 */
export async function promoteNoteToMemo(noteId) {
  initDirectionNotesSchema();

  const note = getNoteById(noteId);
  if (!note) {
    throw new Error(`方向小记不存在: ${noteId}`);
  }

  const db = getMemosDB();
  const dir = db.prepare(`SELECT title FROM directions WHERE id = ?`).get(note.direction_id);
  const dirTitle = dir ? dir.title : '战略方向';

  const memo = await createMemo({
    content: note.content,
    category: '知识 / 思考 / 闪念',
    tags: [dirTitle],
    provenance: 'human',
    sourceRef: {
      source: 'direction_note',
      directionId: note.direction_id,
      directionTitle: dirTitle,
      noteId: note.id,
      createdAt: note.created_at
    }
  });

  return {
    success: true,
    note,
    memo
  };
}
