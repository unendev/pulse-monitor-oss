import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getMemosDB } from './memoEngine.js';
import { getMemoryDB } from './memoryEngine.js';
import { ensureIntelTables } from './intelStore.js';
import { initCuratedInboxSchema } from './curatedInboxEngine.js';
import { initChatPulseSchema } from './chatPulseStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const RETENTION_STATE_PATH = path.join(__dirname, '..', 'data', '.data_retention_state.json');

let isPruneInProgress = false;

/**
 * Retrieve the last data pruning run state from disk
 */
export function getLastPruneState() {
  try {
    if (fs.existsSync(RETENTION_STATE_PATH)) {
      return JSON.parse(fs.readFileSync(RETENTION_STATE_PATH, 'utf-8'));
    }
  } catch (_) {}
  return null;
}

/**
 * Data Retention & Storage Temperature Control Engine
 * Prunes expired historical stream data and reclaims disk space across SQLite databases.
 *
 * @param {Object} options
 * @param {number} [options.storyItemsDays=14] - Keep last N days of intel story items
 * @param {number} [options.storiesDays=14] - Keep last N days of intel stories
 * @param {number} [options.curatedInboxDays=30] - Keep last N days of read curated inbox items
 * @param {number} [options.chatInboxUnreadDays=7] - Auto-archive unread chat (qq/wechat) inbox items older than N days
 * @param {number} [options.communityInboxUnreadDays=30] - Auto-archive unread community/video inbox items older than N days
 * @param {number} [options.generalSocialDays=30] - Keep last N days of non-transcribed general social stream items
 * @param {number} [options.chatSnapshotsDays=7] - Keep last N days of chat intelligence snapshots (preserves latest 1)
 * @param {number} [options.intelDocsDays=90] - Keep last N days of unstarred crawled intelligence docs
 * @param {boolean} [options.runCheckpoint=true] - Execute PRAGMA wal_checkpoint(TRUNCATE) after pruning
 * @returns {Promise<Object>} Execution statistics and summary report
 */
export async function pruneExpiredData(options = {}) {
  if (isPruneInProgress) {
    return {
      success: false,
      skipped: true,
      reason: 'Another data pruning cycle is currently in progress',
      timestamp: new Date().toISOString()
    };
  }

  isPruneInProgress = true;
  const startTime = performance.now();

  const storyItemsDays = Math.max(1, parseInt(options.storyItemsDays, 10) || 14);
  const storiesDays = Math.max(1, parseInt(options.storiesDays, 10) || 14);
  const curatedInboxDays = Math.max(1, parseInt(options.curatedInboxDays, 10) || 30);
  const chatInboxUnreadDays = Math.max(1, parseInt(options.chatInboxUnreadDays, 10) || 7);
  const communityInboxUnreadDays = Math.max(1, parseInt(options.communityInboxUnreadDays, 10) || 30);
  const generalSocialDays = Math.max(1, parseInt(options.generalSocialDays, 10) || 30);
  const chatSnapshotsDays = Math.max(1, parseInt(options.chatSnapshotsDays, 10) || 7);
  const intelDocsDays = Math.max(1, parseInt(options.intelDocsDays, 10) || 90);
  const runCheckpoint = options.runCheckpoint !== false;

  const report = {
    success: false,
    startedAt: new Date().toISOString(),
    durationMs: 0,
    memosDb: {
      deletedStoryItems: 0,
      deletedStories: 0,
      deletedOrphanStories: 0,
      archivedStaleInbox: 0,
      deletedCuratedInbox: 0,
      deletedGeneralSocial: 0,
      deletedChatSnapshots: 0,
      totalDeleted: 0,
      checkpoint: null
    },
    intelligenceMemoryDb: {
      deletedFts: 0,
      deletedDocs: 0,
      deletedOrphanFts: 0,
      totalDeleted: 0,
      checkpoint: null
    },
    grandTotalDeleted: 0
  };

  try {
    // ----------------------------------------------------
    // Phase 1: Prune data/memos.db
    // ----------------------------------------------------
    ensureIntelTables();
    initCuratedInboxSchema();
    initChatPulseSchema();

    const mdb = getMemosDB();
    const storyItemsCutoffIso = new Date(Date.now() - storyItemsDays * 86400000).toISOString();
    const storyItemsCutoffSql = `-${storyItemsDays} days`;

    const storiesCutoffIso = new Date(Date.now() - storiesDays * 86400000).toISOString();
    const storiesCutoffSql = `-${storiesDays} days`;

    const inboxCutoffIso = new Date(Date.now() - curatedInboxDays * 86400000).toISOString();
    const inboxCutoffSql = `-${curatedInboxDays} days`;

    const chatUnreadCutoffIso = new Date(Date.now() - chatInboxUnreadDays * 86400000).toISOString();
    const communityUnreadCutoffIso = new Date(Date.now() - communityInboxUnreadDays * 86400000).toISOString();
    const generalSocialCutoffIso = new Date(Date.now() - generalSocialDays * 86400000).toISOString();

    const chatCutoffIso = new Date(Date.now() - chatSnapshotsDays * 86400000).toISOString();
    const chatCutoffSql = `-${chatSnapshotsDays} days`;

    mdb.exec('BEGIN TRANSACTION;');
    try {
      // 1.a intel_story_items: prune older than 14 days
      const delStoryItemsStmt = mdb.prepare(`
        DELETE FROM intel_story_items 
        WHERE created_at < ? OR created_at < datetime('now', ?)
      `);
      const storyItemsRes = delStoryItemsStmt.run(storyItemsCutoffIso, storyItemsCutoffSql);
      report.memosDb.deletedStoryItems = storyItemsRes.changes || 0;

      // 1.b intel_stories: prune older than 14 days
      const delStoriesStmt = mdb.prepare(`
        DELETE FROM intel_stories 
        WHERE last_seen < ? OR last_seen < datetime('now', ?)
      `);
      const storiesRes = delStoriesStmt.run(storiesCutoffIso, storiesCutoffSql);
      report.memosDb.deletedStories = storiesRes.changes || 0;

      // 1.b.2 intel_stories: clean any orphaned stories with 0 items remaining
      const delOrphanStoriesStmt = mdb.prepare(`
        DELETE FROM intel_stories 
        WHERE id NOT IN (SELECT DISTINCT story_id FROM intel_story_items)
          AND (last_seen < ? OR last_seen < datetime('now', ?))
      `);
      const orphanStoriesRes = delOrphanStoriesStmt.run(storiesCutoffIso, storiesCutoffSql);
      report.memosDb.deletedOrphanStories = orphanStoriesRes.changes || 0;

      // 1.c.0 curated_inbox: auto-archive stale unread items (7d for chat streams, 30d for community/video)
      const archiveChatStmt = mdb.prepare(`
        UPDATE curated_inbox
        SET status = 'read', updated_at = ?
        WHERE status = 'unread'
          AND source IN ('qq', 'wechat')
          AND created_at < ?
      `);
      const nowIso = new Date().toISOString();
      const archiveChatRes = archiveChatStmt.run(nowIso, chatUnreadCutoffIso);

      const archiveCommStmt = mdb.prepare(`
        UPDATE curated_inbox
        SET status = 'read', updated_at = ?
        WHERE status = 'unread'
          AND source NOT IN ('qq', 'wechat')
          AND created_at < ?
      `);
      const archiveCommRes = archiveCommStmt.run(nowIso, communityUnreadCutoffIso);
      report.memosDb.archivedStaleInbox = (archiveChatRes.changes || 0) + (archiveCommRes.changes || 0);

      // 1.c curated_inbox: prune read items older than 30 days (safe because stale unread already aged above)
      const delInboxStmt = mdb.prepare(`
        DELETE FROM curated_inbox 
        WHERE status = 'read' 
          AND (created_at < ? OR created_at < datetime('now', ?))
      `);
      const inboxRes = delInboxStmt.run(inboxCutoffIso, inboxCutoffSql);
      report.memosDb.deletedCuratedInbox = inboxRes.changes || 0;

      // 1.c.2 intel_specialized_items: prune non-transcribed general social stream > 30 days (preserves specialized SOPs)
      const delSocialStmt = mdb.prepare(`
        DELETE FROM intel_specialized_items
        WHERE stream_type = 'general'
          AND COALESCE(is_transcribed, 0) = 0
          AND created_at < ?
      `);
      const socialRes = delSocialStmt.run(generalSocialCutoffIso);
      report.memosDb.deletedGeneralSocial = socialRes.changes || 0;

      // 1.d chat_intel_snapshots: prune raw JSON snapshots older than 7 days (preserve latest 1)
      const delChatStmt = mdb.prepare(`
        DELETE FROM chat_intel_snapshots 
        WHERE (created_at < ? OR created_at < datetime('now', ?))
          AND id NOT IN (SELECT id FROM chat_intel_snapshots ORDER BY created_at DESC LIMIT 1)
      `);
      const chatRes = delChatStmt.run(chatCutoffIso, chatCutoffSql);
      report.memosDb.deletedChatSnapshots = chatRes.changes || 0;

      mdb.exec('COMMIT;');
    } catch (mErr) {
      mdb.exec('ROLLBACK;');
      throw new Error(`memos.db transaction failed: ${mErr.message}`);
    }

    report.memosDb.totalDeleted =
      report.memosDb.deletedStoryItems +
      report.memosDb.deletedStories +
      report.memosDb.deletedOrphanStories +
      report.memosDb.deletedCuratedInbox +
      report.memosDb.deletedGeneralSocial +
      report.memosDb.deletedChatSnapshots;

    if (runCheckpoint) {
      try {
        const ckpt = mdb.prepare('PRAGMA wal_checkpoint(TRUNCATE);').get();
        report.memosDb.checkpoint = ckpt;
        mdb.exec('PRAGMA optimize;');
      } catch (ckptErr) {
        report.memosDb.checkpoint = { error: ckptErr.message };
      }
    }

    // ----------------------------------------------------
    // Phase 2: Prune data/intelligence_memory.db
    // ----------------------------------------------------
    const idb = getMemoryDB();
    const docCutoffIso = new Date(Date.now() - intelDocsDays * 86400000).toISOString();
    const docCutoffSql = `-${intelDocsDays} days`;

    idb.exec('BEGIN TRANSACTION;');
    try {
      // 1.e.1 intel_fts: delete corresponding virtual table index entries first
      const delFtsStmt = idb.prepare(`
        DELETE FROM intel_fts 
        WHERE doc_id IN (
          SELECT id FROM intelligence_docs 
          WHERE (published_at < ? OR published_at < datetime('now', ?))
            AND (metadata_json NOT LIKE '%"starred":true%' 
                 AND metadata_json NOT LIKE '%"curated":true%' 
                 AND metadata_json NOT LIKE '%"is_starred":true%')
        )
      `);
      const ftsRes = delFtsStmt.run(docCutoffIso, docCutoffSql);
      report.intelligenceMemoryDb.deletedFts = ftsRes.changes || 0;

      // 1.e.2 intelligence_docs: delete documents published > 90 days ago (unstarred)
      const delDocsStmt = idb.prepare(`
        DELETE FROM intelligence_docs 
        WHERE (published_at < ? OR published_at < datetime('now', ?))
          AND (metadata_json NOT LIKE '%"starred":true%' 
               AND metadata_json NOT LIKE '%"curated":true%' 
               AND metadata_json NOT LIKE '%"is_starred":true%')
      `);
      const docsRes = delDocsStmt.run(docCutoffIso, docCutoffSql);
      report.intelligenceMemoryDb.deletedDocs = docsRes.changes || 0;

      // 1.e.3 intel_fts: sweep any orphaned index records
      const sweepOrphanFtsStmt = idb.prepare(`
        DELETE FROM intel_fts 
        WHERE doc_id NOT IN (SELECT id FROM intelligence_docs)
      `);
      const orphanFtsRes = sweepOrphanFtsStmt.run();
      report.intelligenceMemoryDb.deletedOrphanFts = orphanFtsRes.changes || 0;

      idb.exec('COMMIT;');
    } catch (iErr) {
      idb.exec('ROLLBACK;');
      throw new Error(`intelligence_memory.db transaction failed: ${iErr.message}`);
    }

    report.intelligenceMemoryDb.totalDeleted =
      report.intelligenceMemoryDb.deletedDocs +
      report.intelligenceMemoryDb.deletedFts +
      report.intelligenceMemoryDb.deletedOrphanFts;

    if (runCheckpoint) {
      try {
        const ckpt = idb.prepare('PRAGMA wal_checkpoint(TRUNCATE);').get();
        report.intelligenceMemoryDb.checkpoint = ckpt;
        idb.exec('PRAGMA optimize;');
      } catch (ckptErr) {
        report.intelligenceMemoryDb.checkpoint = { error: ckptErr.message };
      }
    }

    report.grandTotalDeleted = report.memosDb.totalDeleted + report.intelligenceMemoryDb.totalDeleted;
    report.success = true;

    try {
      fs.writeFileSync(RETENTION_STATE_PATH, JSON.stringify({
        lastPruneTime: Date.now(),
        lastPruneIso: report.startedAt,
        lastReport: {
          grandTotalDeleted: report.grandTotalDeleted,
          durationMs: Math.round(performance.now() - startTime),
          memosDb: report.memosDb,
          intelligenceMemoryDb: report.intelligenceMemoryDb
        }
      }, null, 2), 'utf-8');
    } catch (_) {}
  } finally {
    report.durationMs = Math.round(performance.now() - startTime);
    report.completedAt = new Date().toISOString();
    isPruneInProgress = false;
  }

  return report;
}
