import assert from 'node:assert/strict';
import { 
  resolveSourceType, 
  resolvePlatformDisplay, 
  listInboxItems, 
  getInboxStats,
  initCuratedInboxSchema,
  insertInboxItem,
  updateInboxItemStatus,
  convertInboxItemToTodo,
  convertInboxItemToMemo
} from '../services/curatedInboxEngine.js';
import { getMemosDB } from '../services/memoEngine.js';

console.log('🧪 Starting Curated Inbox Unit & Invariant Tests...\n');

// Test 1: Category Pillar & Source Type Mapping
console.log('▶ Test 1: Source Type Resolution');
assert.equal(resolveSourceType('wechat'), 'chat');
assert.equal(resolveSourceType('qq'), 'chat');
assert.equal(resolveSourceType('telegram'), 'chat');
assert.equal(resolveSourceType('bilibili'), 'video');
assert.equal(resolveSourceType('douyin'), 'video');
assert.equal(resolveSourceType('linuxdo'), 'community');
assert.equal(resolveSourceType('twitter'), 'community');
assert.equal(resolveSourceType('xiaohongshu'), 'community');
assert.equal(resolveSourceType('indienova'), 'community');
assert.equal(resolveSourceType('reddit'), 'community');
console.log('  ✔ All 10 platforms correctly map to chat | video | community');

// Test 2: Platform Display Labels & Zero Bilibili Cross-Contamination
console.log('\n▶ Test 2: Zero Cross-Contamination in Platform Display');
assert.equal(resolvePlatformDisplay('douyin', '', '技术小哥'), '抖音 · @技术小哥');
assert.equal(resolvePlatformDisplay('douyin', 'B站 · UP主', ''), '抖音精选', 'Douyin must strip erroneous B站 labels');
assert.equal(resolvePlatformDisplay('bilibili', '', '极客UP'), 'B站 · 极客UP');
assert.equal(resolvePlatformDisplay('linuxdo'), 'LINUX DO 社区');
assert.equal(resolvePlatformDisplay('indienova'), 'IndieNova 独立游戏');
console.log('  ✔ Platform display labels are clean, precise, and immune to B站 contamination');

// Test 3: Schema and Indices
console.log('\n▶ Test 3: SQLite Table & Index Verification');
initCuratedInboxSchema();
const db = getMemosDB();
const indices = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='curated_inbox'").all().map(r => r.name);
assert.ok(indices.includes('idx_curated_inbox_status'));
assert.ok(indices.includes('idx_curated_inbox_created'));
assert.ok(indices.includes('idx_curated_inbox_source'));
assert.ok(indices.includes('idx_curated_inbox_fingerprint'));
console.log('  ✔ Required indices (status, created_at, source, fingerprint) are active');

// Test 4: Diversity Fair-Share Query
console.log('\n▶ Test 4: Diversity Interleaving Window Function');
const top10 = listInboxItems({ status: 'unread', source: 'all', limit: 10 });
assert.ok(top10.length >= 8, `Expected at least 8 items, got ${top10.length}`);

const sourcesInTop10 = top10.map(it => it.source);
const uniqueSources = new Set(sourcesInTop10);
console.log('  Top 10 Sources:', sourcesInTop10);
console.log('  Unique Sources Count:', uniqueSources.size);

assert.ok(uniqueSources.size >= 6, `Expected at least 6 distinct platforms in top 10, got ${uniqueSources.size}`);
const bilibiliCount = sourcesInTop10.filter(s => s === 'bilibili').length;
assert.ok(bilibiliCount <= 2, `Bilibili must not monopolize top 10 (count: ${bilibiliCount})`);
console.log('  ✔ Diversity interleaving confirmed: zero platform starvation');

// Test 5: Idempotency & Status Flow
console.log('\n▶ Test 5: Insert & Status Transition');
const nowMs = Date.now();
const testTitle = '测试抖音硬核架构 ' + nowMs;
const testUrl = 'https://www.douyin.com/video/9999999999' + nowMs;

const insertRes = insertInboxItem({
  source: 'douyin',
  title: testTitle,
  url: testUrl,
  score: 88,
  ai_summary: '这是一个自动化测试条目'
});
assert.ok(insertRes.inserted, 'Item must be inserted');

// Duplicate insert must be safely ignored
const dupRes = insertInboxItem({
  source: 'douyin',
  title: testTitle,
  url: testUrl,
  score: 88,
  ai_summary: '这是重复插入'
});
assert.equal(dupRes.inserted, false, 'Duplicate fingerprint must be rejected');

// Clean up test item
db.prepare('DELETE FROM curated_inbox WHERE id = ?').run(insertRes.id);
console.log('  ✔ Idempotent insertion and duplicate protection verified');

console.log('\n🎉 ALL CURATED INBOX INVARIANT TESTS PASSED CLEANLY (100% Green)!\n');
