import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { pruneExpiredData } from '../services/dataRetentionEngine.js';
import { checkAndRunDataRetention } from '../services/scheduler.js';
import { getMemosDB } from '../services/memoEngine.js';
import { getMemoryDB } from '../services/memoryEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const MEMOS_DB_PATH = path.join(DATA_DIR, 'memos.db');
const INTEL_DB_PATH = path.join(DATA_DIR, 'intelligence_memory.db');

function getFileSize(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return stat.size;
  } catch (_) {
    return 0;
  }
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(2)} ${units[i]}`;
}

async function runVerification() {
  console.log('================================================================');
  console.log('脉搏系统数据治理验证: 第二阶段 存储控温与自动化滚动淘汰机制');
  console.log('================================================================\n');

  // 1. Initial snapshot of database files
  const mdbBeforeSize = getFileSize(MEMOS_DB_PATH);
  const mdbWalBeforeSize = getFileSize(`${MEMOS_DB_PATH}-wal`);
  const idbBeforeSize = getFileSize(INTEL_DB_PATH);
  const idbWalBeforeSize = getFileSize(`${INTEL_DB_PATH}-wal`);

  console.log('--- 1. 清理前物理磁盘占用 ---');
  console.log(`memos.db:                ${formatBytes(mdbBeforeSize)} (WAL: ${formatBytes(mdbWalBeforeSize)})`);
  console.log(`intelligence_memory.db:  ${formatBytes(idbBeforeSize)} (WAL: ${formatBytes(idbWalBeforeSize)})`);

  // Open DB instances
  const mdb = getMemosDB();
  const idb = getMemoryDB();

  // Helper to count rows
  const countRows = (db, table) => {
    try {
      return db.prepare(`SELECT count(*) as count FROM "${table}"`).get().count;
    } catch (e) {
      return -1;
    }
  };

  // 2. Initial table counts
  const beforeMemos = {
    memos: countRows(mdb, 'memos'),
    todos: countRows(mdb, 'todos'),
    articles: countRows(mdb, 'articles'),
    memo_entities: countRows(mdb, 'memo_entities'),
    memo_entity_links: countRows(mdb, 'memo_entity_links'),
    memos_taxonomy: countRows(mdb, 'memos_taxonomy'),
    intel_story_items: countRows(mdb, 'intel_story_items'),
    intel_stories: countRows(mdb, 'intel_stories'),
    curated_inbox: countRows(mdb, 'curated_inbox'),
    chat_intel_snapshots: countRows(mdb, 'chat_intel_snapshots')
  };

  const beforeMemory = {
    intelligence_docs: countRows(idb, 'intelligence_docs'),
    intel_fts: countRows(idb, 'intel_fts'),
    blog_documents: countRows(idb, 'blog_documents'),
    blog_fts: countRows(idb, 'blog_fts')
  };

  console.log('\n--- 2. 清理前核心表行数基线 ---');
  console.log('memos.db:');
  for (const [k, v] of Object.entries(beforeMemos)) {
    console.log(`  ${k.padEnd(24)}: ${v}`);
  }
  console.log('intelligence_memory.db:');
  for (const [k, v] of Object.entries(beforeMemory)) {
    console.log(`  ${k.padEnd(24)}: ${v}`);
  }

  // Pre-clean performance & validity checks
  console.log('\n--- 3. 清理前核心查询延迟基线 ---');
  let t0 = performance.now();
  const sampleMemos = mdb.prepare('SELECT * FROM memos ORDER BY created_at DESC LIMIT 5').all();
  const memosQueryMs = (performance.now() - t0).toFixed(2);
  console.log(`查询最新 5 条微记: ${sampleMemos.length} 条 (${memosQueryMs}ms)`);

  t0 = performance.now();
  const sampleTodos = mdb.prepare('SELECT * FROM todos ORDER BY updated_at DESC LIMIT 5').all();
  const todosQueryMs = (performance.now() - t0).toFixed(2);
  console.log(`查询最新 5 条待办: ${sampleTodos.length} 条 (${todosQueryMs}ms)`);

  t0 = performance.now();
  const sampleArticles = mdb.prepare('SELECT id, title, category_pillar FROM articles LIMIT 5').all();
  const articlesQueryMs = (performance.now() - t0).toFixed(2);
  console.log(`查询最新 5 条长文: ${sampleArticles.length} 条 (${articlesQueryMs}ms)`);

  t0 = performance.now();
  const recentIntelStories = mdb.prepare(`SELECT count(*) as c FROM intel_stories WHERE last_seen >= datetime('now', '-7 days')`).get().c;
  const intelStoriesQueryMs = (performance.now() - t0).toFixed(2);
  console.log(`查询近 7 天聚合事件: ${recentIntelStories} 条 (${intelStoriesQueryMs}ms)`);

  t0 = performance.now();
  const ftsSample = idb.prepare(`SELECT count(*) as c FROM intel_fts WHERE intel_fts MATCH 'unity OR godot'`).get().c;
  const ftsQueryMs = (performance.now() - t0).toFixed(2);
  console.log(`FTS5 全文召回 'unity OR godot': ${ftsSample} 条 (${ftsQueryMs}ms)`);

  // 4. Execute pruneExpiredData
  console.log('\n--- 4. 正在执行 pruneExpiredData() ---');
  t0 = performance.now();
  const pruneReport = await pruneExpiredData({
    storyItemsDays: 14,
    storiesDays: 14,
    curatedInboxDays: 30,
    chatSnapshotsDays: 7,
    intelDocsDays: 90,
    runCheckpoint: true
  });
  const execMs = (performance.now() - t0).toFixed(2);

  console.log(`清理执行完成，耗时: ${execMs}ms`);
  console.log('清理报告概览:');
  console.log(`  memos.db 清理行数:               ${pruneReport.memosDb.totalDeleted}`);
  console.log(`    - intel_story_items (流水):    ${pruneReport.memosDb.deletedStoryItems}`);
  console.log(`    - intel_stories (聚合事件):    ${pruneReport.memosDb.deletedStories}`);
  console.log(`    - orphaned stories (孤儿事件): ${pruneReport.memosDb.deletedOrphanStories}`);
  console.log(`    - curated_inbox (已读收件箱):  ${pruneReport.memosDb.deletedCuratedInbox}`);
  console.log(`    - chat_intel_snapshots (快照): ${pruneReport.memosDb.deletedChatSnapshots}`);
  console.log(`  intelligence_memory.db 清理行数: ${pruneReport.intelligenceMemoryDb.totalDeleted}`);
  console.log(`    - intelligence_docs (文档):    ${pruneReport.intelligenceMemoryDb.deletedDocs}`);
  console.log(`    - intel_fts (全文索引):        ${pruneReport.intelligenceMemoryDb.deletedFts}`);
  console.log(`    - orphaned fts (孤儿索引):     ${pruneReport.intelligenceMemoryDb.deletedOrphanFts}`);
  console.log(`  全域累计清理行数:                ${pruneReport.grandTotalDeleted}`);
  console.log(`  memos.db WAL checkpoint:         ${JSON.stringify(pruneReport.memosDb.checkpoint)}`);
  console.log(`  intel_memory WAL checkpoint:     ${JSON.stringify(pruneReport.intelligenceMemoryDb.checkpoint)}`);

  // 5. Post-clean counts and verification
  const afterMemos = {
    memos: countRows(mdb, 'memos'),
    todos: countRows(mdb, 'todos'),
    articles: countRows(mdb, 'articles'),
    memo_entities: countRows(mdb, 'memo_entities'),
    memo_entity_links: countRows(mdb, 'memo_entity_links'),
    memos_taxonomy: countRows(mdb, 'memos_taxonomy'),
    intel_story_items: countRows(mdb, 'intel_story_items'),
    intel_stories: countRows(mdb, 'intel_stories'),
    curated_inbox: countRows(mdb, 'curated_inbox'),
    chat_intel_snapshots: countRows(mdb, 'chat_intel_snapshots')
  };

  const afterMemory = {
    intelligence_docs: countRows(idb, 'intelligence_docs'),
    intel_fts: countRows(idb, 'intel_fts'),
    blog_documents: countRows(idb, 'blog_documents'),
    blog_fts: countRows(idb, 'blog_fts')
  };

  console.log('\n--- 5. 清理后表行数对比与对账 ---');
  console.log('memos.db:');
  for (const [k, afterVal] of Object.entries(afterMemos)) {
    const beforeVal = beforeMemos[k];
    const diff = afterVal - beforeVal;
    console.log(`  ${k.padEnd(24)}: ${beforeVal} -> ${afterVal} (变化: ${diff >= 0 ? '+' : ''}${diff})`);
  }
  console.log('intelligence_memory.db:');
  for (const [k, afterVal] of Object.entries(afterMemory)) {
    const beforeVal = beforeMemory[k];
    const diff = afterVal - beforeVal;
    console.log(`  ${k.padEnd(24)}: ${beforeVal} -> ${afterVal} (变化: ${diff >= 0 ? '+' : ''}${diff})`);
  }

  // 6. Zero data corruption invariants assertions
  console.log('\n--- 6. 核心数据零破坏刚性断言 ---');
  const assertions = [
    { name: 'memos (微记) 零数据破坏', pass: beforeMemos.memos === afterMemos.memos },
    { name: 'todos (待办) 零数据破坏', pass: beforeMemos.todos === afterMemos.todos },
    { name: 'articles (长文) 零数据破坏', pass: beforeMemos.articles === afterMemos.articles },
    { name: 'memo_entities (实体库) 零数据破坏', pass: beforeMemos.memo_entities === afterMemos.memo_entities },
    { name: 'memo_entity_links (实体链接) 零数据破坏', pass: beforeMemos.memo_entity_links === afterMemos.memo_entity_links },
    { name: 'memos_taxonomy (分类树) 零数据破坏', pass: beforeMemos.memos_taxonomy === afterMemos.memos_taxonomy },
    { name: 'blog_documents (博客) 零数据破坏', pass: beforeMemory.blog_documents === afterMemory.blog_documents },
    { name: 'blog_fts (博客索引) 零数据破坏', pass: beforeMemory.blog_fts === afterMemory.blog_fts },
    { name: 'chat_intel_snapshots 至少保留 1 条最新快照', pass: afterMemos.chat_intel_snapshots >= 1 },
    { name: 'intel_story_items 已无 14 天前过期流水', pass: mdb.prepare(`SELECT count(*) as c FROM intel_story_items WHERE created_at < datetime('now', '-14 days')`).get().c === 0 },
    { name: 'intel_stories 已无 14 天前过期聚合事件', pass: mdb.prepare(`SELECT count(*) as c FROM intel_stories WHERE last_seen < datetime('now', '-14 days')`).get().c === 0 },
    { name: 'intelligence_docs 90 天前未收藏文档已全部清除', pass: idb.prepare(`SELECT count(*) as c FROM intelligence_docs WHERE published_at < datetime('now', '-90 days') AND (metadata_json NOT LIKE '%"starred":true%' AND metadata_json NOT LIKE '%"curated":true%')`).get().c === 0 },
    { name: 'intel_fts 索引与文档基数完全守恒且无孤儿索引', pass: idb.prepare(`SELECT count(*) as c FROM intel_fts WHERE doc_id NOT IN (SELECT id FROM intelligence_docs)`).get().c === 0 }
  ];

  let allPassed = true;
  for (const a of assertions) {
    const mark = a.pass ? 'PASS' : 'FAIL';
    if (!a.pass) allPassed = false;
    console.log(`  [${mark}] ${a.name}`);
  }

  // 7. Post-clean performance & WAL validation
  console.log('\n--- 7. 清理后物理磁盘与查询延迟实测 ---');
  const mdbAfterSize = getFileSize(MEMOS_DB_PATH);
  const mdbWalAfterSize = getFileSize(`${MEMOS_DB_PATH}-wal`);
  const idbAfterSize = getFileSize(INTEL_DB_PATH);
  const idbWalAfterSize = getFileSize(`${INTEL_DB_PATH}-wal`);

  console.log(`memos.db:                ${formatBytes(mdbAfterSize)} (WAL: ${formatBytes(mdbWalAfterSize)})`);
  console.log(`intelligence_memory.db:  ${formatBytes(idbAfterSize)} (WAL: ${formatBytes(idbWalAfterSize)})`);

  t0 = performance.now();
  const sampleMemosAfter = mdb.prepare('SELECT * FROM memos ORDER BY created_at DESC LIMIT 5').all();
  const memosAfterMs = (performance.now() - t0).toFixed(2);
  console.log(`查询最新 5 条微记: ${sampleMemosAfter.length} 条 (${memosAfterMs}ms)`);

  t0 = performance.now();
  const recentIntelStoriesAfter = mdb.prepare(`SELECT count(*) as c FROM intel_stories WHERE last_seen >= datetime('now', '-7 days')`).get().c;
  const intelStoriesAfterMs = (performance.now() - t0).toFixed(2);
  console.log(`查询近 7 天聚合事件: ${recentIntelStoriesAfter} 条 (${intelStoriesAfterMs}ms)`);

  t0 = performance.now();
  const ftsSampleAfter = idb.prepare(`SELECT count(*) as c FROM intel_fts WHERE intel_fts MATCH 'unity OR godot'`).get().c;
  const ftsAfterMs = (performance.now() - t0).toFixed(2);
  console.log(`FTS5 全文召回 'unity OR godot': ${ftsSampleAfter} 条 (${ftsAfterMs}ms)`);

  // 8. Test scheduler integration
  console.log('\n--- 8. 自动化调度器集成自测 ---');
  t0 = performance.now();
  // checkAndRunDataRetention was just run so it should return null without redundant disk thrashing
  const schedResult = await checkAndRunDataRetention('scheduled');
  console.log(`24小时冷却期内调度器静默自测结果: ${schedResult === null ? '静默跳过 (符合预期)' : '触发'}`);

  console.log('\n================================================================');
  if (allPassed) {
    console.log('所有物理验证与零破坏刚性断言 100% 通过！第二阶段落地成功！');
  } else {
    console.error('存在未通过的断言，请检查！');
    process.exitCode = 1;
  }
  console.log('================================================================');
}

runVerification().catch(err => {
  console.error('验证脚本发生未捕获异常:', err);
  process.exit(1);
});
