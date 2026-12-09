import express from 'express';
import fs from 'node:fs';
import {
  getAvailableFolders,
  listStudyFiles,
  getStudyTree,
  renderStudyFile,
  saveStudyFile,
  resolveSafePath,
  DEFAULT_SUBDIR,
  DEFAULT_FILE
} from '../services/studyEngine.js';
import {
  getDueCards,
  getAllSrsCards,
  reviewSrsCard,
  updateSrsCardNote,
  getNotedSrsCards,
  exportSrsStore,
  getLocalDateStr
} from '../services/studySrs.js';

const router = express.Router();

function resolveRequestTargetPath(query) {
  if (query.path) return query.path;
  if (query.file) {
    const folder = query.folder || DEFAULT_SUBDIR;
    return folder ? `${folder}/${query.file}` : query.file;
  }
  return DEFAULT_SUBDIR ? `${DEFAULT_SUBDIR}/${DEFAULT_FILE}` : DEFAULT_FILE;
}

/**
 * GET /api/study/tree
 * Return complete multi-level folder and file tree of the Obsidian vault
 */
router.get('/tree', (req, res) => {
  try {
    const tree = getStudyTree();
    res.json({ code: 200, data: tree });
  } catch (err) {
    console.error('[StudyRouter] Error generating study tree:', err);
    res.status(500).json({ code: 500, message: err.message });
  }
});

/**
 * GET /api/study/folders (Backward compatibility)
 * List available subject categories in the Obsidian vault
 */
router.get('/folders', (req, res) => {
  try {
    const folders = getAvailableFolders();
    res.json({ code: 200, data: folders });
  } catch (err) {
    console.error('[StudyRouter] Error fetching folders:', err);
    res.status(500).json({ code: 500, message: err.message });
  }
});

/**
 * GET /api/study/files?folder=每日综合 (Backward compatibility)
 * List markdown files in selected folder
 */
router.get('/files', (req, res) => {
  try {
    const folder = req.query.folder || DEFAULT_SUBDIR;
    const files = listStudyFiles(folder);
    res.json({ code: 200, data: files });
  } catch (err) {
    console.error('[StudyRouter] Error listing files:', err);
    const status = err.message.includes('Security Error') ? 403 : 500;
    res.status(status).json({ code: status, message: err.message });
  }
});

/**
 * GET /api/study/content?path=数学一/自测试卷/模拟_01.md
 * or legacy: ?folder=每日综合&file=综合_09.md
 * Read and render markdown with KaTeX math, Obsidian Callouts, and rawText
 */
router.get('/content', (req, res) => {
  try {
    const targetPath = resolveRequestTargetPath(req.query);
    const result = renderStudyFile(targetPath);
    res.json({ code: 200, data: result });
  } catch (err) {
    console.error('[StudyRouter] Error rendering content:', err);
    if (err.message.includes('Security Error')) {
      return res.status(403).json({ code: 403, message: err.message });
    }
    if (err.message.includes('not found')) {
      return res.status(404).json({ code: 404, message: err.message });
    }
    res.status(500).json({ code: 500, message: err.message });
  }
});

/**
 * POST /api/study/save
 * Save markdown content safely to disk in the Obsidian vault
 * Body: { path: string, content: string }
 */
router.post('/save', (req, res) => {
  try {
    const { path: relPath, content } = req.body || {};
    if (!relPath || typeof relPath !== 'string') {
      return res.status(400).json({ code: 400, message: 'Missing or invalid path parameter' });
    }
    if (typeof content !== 'string') {
      return res.status(400).json({ code: 400, message: 'Content must be a string' });
    }

    const result = saveStudyFile(relPath, content);
    res.json({ code: 200, data: result });
  } catch (err) {
    console.error('[StudyRouter] Error saving file:', err);
    if (err.message.includes('Security Error')) {
      return res.status(403).json({ code: 403, message: err.message });
    }
    res.status(500).json({ code: 500, message: err.message });
  }
});

/**
 * GET /api/study/watch?path=数学一/自测试卷/模拟_01.md
 * or legacy: ?folder=每日综合&file=综合_09.md
 * Server-Sent Events (SSE) stream for real-time document change synchronization
 */
router.get('/watch', (req, res) => {
  const targetPath = resolveRequestTargetPath(req.query);

  let filePath = '';
  try {
    filePath = resolveSafePath(targetPath);
    if (!fs.existsSync(filePath)) {
      return res.status(404).end('File not found');
    }
  } catch (err) {
    return res.status(403).end(err.message);
  }

  // Set SSE Headers
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*'
  });

  // Send initial handshake
  res.write(`data: ${JSON.stringify({ event: 'connected', path: targetPath, time: Date.now() })}\n\n`);

  // Heartbeat ping every 15s to keep connections alive across NAT/proxies
  const heartbeatTimer = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch (_) {}
  }, 15000);

  // Watch file changes with debounce
  let debounceTimer = null;
  let watcher = null;

  try {
    watcher = fs.watch(filePath, (eventType) => {
      if (eventType === 'change' || eventType === 'rename') {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          try {
            if (fs.existsSync(filePath)) {
              const stat = fs.statSync(filePath);
              res.write(`data: ${JSON.stringify({
                event: 'change',
                path: targetPath,
                mtime: stat.mtimeMs,
                size: stat.size
              })}\n\n`);
            }
          } catch (_) {}
        }, 300);
      }
    });
  } catch (watchErr) {
    console.warn('[StudyRouter] fs.watch error on file:', filePath, watchErr.message);
  }

  req.on('close', () => {
    clearInterval(heartbeatTimer);
    clearTimeout(debounceTimer);
    if (watcher) {
      try {
        watcher.close();
      } catch (_) {}
    }
  });
});

/**
 * GET /api/study/srs/due
 * Return today's due cards and review statistics
 */
router.get('/srs/due', (req, res) => {
  try {
    const subject = typeof req.query.subject === 'string' ? req.query.subject : '';
    const kind = typeof req.query.kind === 'string' ? req.query.kind : 'all';
    const stage = typeof req.query.stage === 'string' ? req.query.stage : 'all';
    const mode = typeof req.query.mode === 'string' ? req.query.mode : 'all';
    const result = getDueCards(undefined, new Date(), subject, { kind, stage, mode });
    res.json({ code: 200, data: result });
  } catch (err) {
    console.error('[StudyRouter] Error fetching SRS due cards:', err);
    res.status(500).json({ code: 500, message: err.message });
  }
});

/**
 * GET /api/study/srs/all
 * Return all SRS cards sorted by dueDate + id and review statistics
 */
router.get('/srs/all', (req, res) => {
  try {
    const subject = typeof req.query.subject === 'string' ? req.query.subject : '';
    const result = getAllSrsCards(undefined, new Date(), subject);
    res.json({ code: 200, data: result });
  } catch (err) {
    console.error('[StudyRouter] Error fetching all SRS cards:', err);
    res.status(500).json({ code: 500, message: err.message });
  }
});

/**
 * POST /api/study/srs/review
 * Submit a card review rating (I / H / R) and elapsedSeconds
 */
router.post('/srs/review', (req, res) => {
  try {
    const { id, rating, elapsedSeconds, subject, pendingWriteback } = req.body || {};
    const result = reviewSrsCard({ id, rating, elapsedSeconds, subject, pendingWriteback });
    res.json({ code: 200, data: result });
  } catch (err) {
    console.error('[StudyRouter] Error reviewing SRS card:', err);
    const status = err.statusCode || (err.message.includes('Invalid') || err.message.includes('Missing') ? 400 : 500);
    res.status(status).json({ code: status, message: err.message });
  }
});

/**
 * POST /api/study/srs/note
 * Save or clear user doubt/note on an SRS card
 */
router.post('/srs/note', (req, res) => {
  try {
    const { id, note, subject, pendingWriteback } = req.body || {};
    const result = updateSrsCardNote({ id, note, subject, pendingWriteback });
    res.json({ code: 200, data: result });
  } catch (err) {
    console.error('[StudyRouter] Error saving SRS note:', err);
    const status = err.statusCode || (err.message.includes('Invalid') || err.message.includes('Missing') ? 400 : 500);
    res.status(status).json({ code: status, message: err.message });
  }
});

/**
 * GET /api/study/srs/notes
 * Return all SRS cards that have user notes/doubts
 */
router.get('/srs/notes', (req, res) => {
  try {
    const subject = typeof req.query.subject === 'string' ? req.query.subject : '';
    const result = getNotedSrsCards(undefined, subject);
    res.json({ code: 200, data: result });
  } catch (err) {
    console.error('[StudyRouter] Error fetching SRS notes:', err);
    res.status(500).json({ code: 500, message: err.message });
  }
});

/**
 * GET /api/study/srs/export
 * Export full SRS cards JSON for backup
 */
router.get('/srs/export', (req, res) => {
  try {
    const data = exportSrsStore();
    const filename = `study_srs_cards_${getLocalDateStr()}.json`;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(JSON.stringify(data, null, 2));
  } catch (err) {
    console.error('[StudyRouter] Error exporting SRS cards:', err);
    res.status(500).json({ code: 500, message: err.message });
  }
});

export default router;