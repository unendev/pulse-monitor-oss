import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { getMemosDB } from '../services/memoEngine.js';
import { getMemoryDB } from '../services/memoryEngine.js';
import { getRecentStories } from '../services/intelStore.js';
import { searchHistoricalIntelligence } from '../services/briefingEngine.js';
import { getRecentOrders, getOrderStats } from '../providers/orders.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

console.log('=== [PULSE MONITOR STAGE 1 AUDIT & BENCHMARK] ===\n');

// ----------------------------------------------------
// Test 1: Check Physical Indexes Presence
// ----------------------------------------------------
console.log('[Test 1] Verifying physical indexes...');
const memosDb = getMemosDB();
const memDb = getMemoryDB();

const memosIndexes = memosDb.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type='index'").all();
const memIndexes = memDb.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type='index'").all();

const expectedMemos = [
  { name: 'idx_intel_items_created_at', table: 'intel_story_items' },
  { name: 'idx_entity_links_entity', table: 'memo_entity_links' },
  { name: 'idx_intel_stories_last_seen', table: 'intel_stories' }
];

for (const exp of expectedMemos) {
  const match = memosIndexes.find(i => i.name === exp.name && i.tbl_name === exp.table);
  assert.ok(match, `Index ${exp.name} on ${exp.table} must exist in memos.db`);
  console.log(`  OK: memos.db [${exp.table}] -> ${exp.name}`);
}

const expectedMem = [
  { name: 'idx_intel_docs_published', table: 'intelligence_docs' },
  { name: 'idx_intel_docs_source', table: 'intelligence_docs' }
];

for (const exp of expectedMem) {
  const match = memIndexes.find(i => i.name === exp.name && i.tbl_name === exp.table);
  assert.ok(match, `Index ${exp.name} on ${exp.table} must exist in intelligence_memory.db`);
  console.log(`  OK: intelligence_memory.db [${exp.table}] -> ${exp.name}`);
}

// ----------------------------------------------------
// Test 2: Dead Assets Cleanup
// ----------------------------------------------------
console.log('\n[Test 2] Verifying dead assets removal...');
const bakPath = path.join(ROOT_DIR, 'data', 'memos.db.bak_pre_refactor');
const pulseDbPath = path.join(ROOT_DIR, 'pulse.db');
assert.strictEqual(fs.existsSync(bakPath), false, 'data/memos.db.bak_pre_refactor must be deleted');
assert.strictEqual(fs.existsSync(pulseDbPath), false, 'pulse.db must be deleted');
console.log('  OK: data/memos.db.bak_pre_refactor deleted');
console.log('  OK: pulse.db deleted');

// ----------------------------------------------------
// Test 3: orders.db WAL mode and connection
// ----------------------------------------------------
console.log('\n[Test 3] Verifying orders.db WAL mode...');
const ordersDbPath = path.join(ROOT_DIR, 'data', 'orders.db');
const ordersDb = new DatabaseSync(ordersDbPath);
const journalModeRow = ordersDb.prepare('PRAGMA journal_mode;').get();
assert.strictEqual(journalModeRow.journal_mode.toLowerCase(), 'wal', 'orders.db journal_mode must be WAL');
console.log(`  OK: orders.db journal_mode = ${journalModeRow.journal_mode}`);

const orderStats = await getOrderStats();
assert.ok(typeof orderStats.totalCount === 'number', 'getOrderStats must return valid count');
console.log(`  OK: getOrderStats returned ${orderStats.totalCount} total orders in WAL mode`);

// ----------------------------------------------------
// Test 4: getRecentStories Performance & Schema Contract
// ----------------------------------------------------
console.log('\n[Test 4] Benchmarking getRecentStories & checking schema contract...');

// Benchmark with entity filter (previously 5262ms)
const runs = 3;
let totalEntityMs = 0;
let storiesSample = null;

for (let r = 0; r < runs; r++) {
  const t0 = performance.now();
  const res = getRecentStories({ days: 7, entity: 'DeepSeek', limit: 40 });
  const ms = performance.now() - t0;
  totalEntityMs += ms;
  storiesSample = res;
  console.log(`  DeepSeek run ${r + 1}: ${res.length} stories in ${ms.toFixed(2)} ms`);
}
const avgEntityMs = totalEntityMs / runs;
console.log(`  Average DeepSeek query time: ${avgEntityMs.toFixed(2)} ms`);
assert.ok(avgEntityMs < 50, `Average getRecentStories query must be < 50ms, got ${avgEntityMs}ms`);

// Benchmark without entity filter
const tNoEnt = performance.now();
const resNoEnt = getRecentStories({ days: 7, limit: 40 });
const msNoEnt = performance.now() - tNoEnt;
console.log(`  Unfiltered query: ${resNoEnt.length} stories in ${msNoEnt.toFixed(2)} ms`);
assert.ok(msNoEnt < 50, `Unfiltered getRecentStories must be < 50ms, got ${msNoEnt}ms`);

// Verify Schema Contract
assert.ok(Array.isArray(storiesSample) && storiesSample.length > 0, 'Must return array of stories');
const story = storiesSample[0];
const expectedStoryProps = [
  'id', 'title', 'subject', 'action', 'object', 'domain', 'contentType',
  'maxScore', 'sourceCount', 'sources', 'entities', 'conditions', 'status',
  'firstSeen', 'lastSeen', 'items'
];
for (const prop of expectedStoryProps) {
  assert.ok(prop in story, `Story object must contain property "${prop}"`);
}
assert.ok(Array.isArray(story.sources), 'Story sources must be array');
assert.ok(Array.isArray(story.entities), 'Story entities must be array');
assert.ok(Array.isArray(story.conditions), 'Story conditions must be array');
assert.ok(Array.isArray(story.items), 'Story items must be array');

if (story.items.length > 0) {
  const item = story.items[0];
  const expectedItemProps = [
    'id', 'url', 'headline', 'takeaway', 'sourceName', 'sourceType',
    'domain', 'contentType', 'score', 'axes', 'fact', 'conditions',
    'entities', 'relationType', 'createdAt'
  ];
  for (const prop of expectedItemProps) {
    assert.ok(prop in item, `Item object must contain property "${prop}"`);
  }
}
console.log('  OK: getRecentStories schema contract 100% verified');

// ----------------------------------------------------
// Test 5: searchHistoricalIntelligence Performance & Schema Contract
// ----------------------------------------------------
console.log('\n[Test 5] Benchmarking searchHistoricalIntelligence & checking schema contract...');

let totalSearchMs = 0;
let searchSample = null;

for (let r = 0; r < runs; r++) {
  const t0 = performance.now();
  const res = searchHistoricalIntelligence('游戏', { limit: 30 });
  const ms = performance.now() - t0;
  totalSearchMs += ms;
  searchSample = res;
  console.log(`  '游戏' run ${r + 1}: ${res.results.length} results in ${ms.toFixed(2)} ms`);
}
const avgSearchMs = totalSearchMs / runs;
console.log(`  Average searchHistoricalIntelligence time: ${avgSearchMs.toFixed(2)} ms`);
assert.ok(avgSearchMs < 100, `Average searchHistoricalIntelligence must be < 100ms, got ${avgSearchMs}ms`);

// Test rare keyword fallback
const tRare = performance.now();
const resRare = searchHistoricalIntelligence('XYZNonExistentKeyword999', { limit: 10 });
const msRare = performance.now() - tRare;
console.log(`  Rare keyword search completed safely in ${msRare.toFixed(2)} ms with ${resRare.results.length} results`);

// Verify Schema Contract
assert.strictEqual(typeof searchSample.query, 'string');
assert.strictEqual(typeof searchSample.totalCount, 'number');
assert.ok(searchSample.tableCounts && typeof searchSample.tableCounts === 'object');
assert.ok('intelligence_docs' in searchSample.tableCounts);
assert.ok('intel_specialized_items' in searchSample.tableCounts);
assert.ok('chat_intel_snapshots' in searchSample.tableCounts);
assert.ok(Array.isArray(searchSample.results));

if (searchSample.results.length > 0) {
  const sItem = searchSample.results[0];
  const expectedSearchProps = ['id', 'sourceTable', 'platform', 'source', 'title', 'snippet', 'date', 'score'];
  for (const prop of expectedSearchProps) {
    assert.ok(prop in sItem, `Search result must contain property "${prop}"`);
  }
}
console.log('  OK: searchHistoricalIntelligence schema contract 100% verified');

console.log('\n=== [ALL AUDIT CHECKS AND PERFORMANCE GATES PASSED] ===');
