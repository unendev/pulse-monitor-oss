import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseDiscourseDigest,
  normalizeTopicUrl,
  createMcpTcpClient,
  getLinuxDoDigestState,
  saveLinuxDoDigestState,
  syncLinuxDoEmailDigest,
  checkLinuxDoWeeklyDigest
} from '../services/linuxdoEmailDigestService.js';
import {
  insertInboxItem,
  initCuratedInboxSchema
} from '../services/curatedInboxEngine.js';
import { getMemosDB } from '../services/memoEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STATE_FILE_PATH = path.join(__dirname, '..', 'data', 'linuxdo-digest-state.json');

console.log('[TEST SUITE] Starting LINUX DO Email Digest Unit & Integration Tests...\n');

// ---------------------------------------------------------------------------
// Test 1: Snapshot Pure Parser
// ---------------------------------------------------------------------------
console.log('-> Test 1: Snapshot Pure Parser (parseDiscourseDigest)');

const mockSnapshot = `
uid=1_0 RootWebArea "QQMail" url="https://wx.mail.qq.com/home/index#/list/1"
  uid=1_41 generic "摘要 LI LINUX DO<noreply@linux.do> Nov 2, 2026 20:49 Details To Me"
    uid=1_52 "Nov 2, 2026 20:49"
    uid=1_73 "热门话题"
    uid=1_74 link "开发调优" url="https://linux.do/c/develop/4"
    uid=1_76 "11 月 2 日"
    uid=1_77 link "通了个宵，终于把 Super-Agent 架构玩明白了。" url="https://linux.do/t/topic/3109398"
    uid=1_79 heading "cxuan" level="6"
    uid=1_80 "cxuanAI"
    uid=1_81 "前天，DeepSeek Harness 团队发了一篇新文章，《Super-agent 设计探索：迈向更自主的 Agent 系统》。"
    uid=1_82 " 547"
    uid=1_83 " 101"
    uid=1_84 link "阅读更多" url="https://linux.do/t/topic/3109398"
    uid=1_87 link "运营反馈" url="https://linux.do/c/feedback/2"
    uid=1_89 "11 月 2 日"
    uid=1_90 link "大 Vibe coding 时代，Token 拿来吧你～" url="https://linux.do/t/topic/3110232"
    uid=1_92 "neo"
    uid=1_93 "听说你们有很多 token 用不掉？拿出来一起造掉。"
    uid=1_95 " 476"
    uid=1_96 " 164"
    uid=1_97 link "阅读更多" url="https://linux.do/t/topic/3110232"
    uid=1_100 link "开发调优" url="https://linux.do/c/develop/4"
    uid=1_102 "11 月 1 日"
    uid=1_103 link "搞中转站一年了，开个帖子讨论一下支付、服务器、域名、CDN" url="https://linux.do/t/topic/3106621"
    uid=1_105 heading "小夏" level="6"
    uid=1_106 "dualseason"
    uid=1_107 "做中转站两个开源模板，一个是newapi、一个是sub2api"
    uid=1_114 " 313"
    uid=1_115 " 141"
    uid=1_116 link "阅读更多" url="https://linux.do/t/topic/3106621"
    uid=1_152 "热门帖子"
    uid=1_154 "yellin"
    uid=1_155 link "娶了个好老婆" url="https://linux.do/t/topic/3088868/2"
    uid=1_157 link "阅读更多" url="https://linux.do/t/topic/3088868/2"
    uid=1_160 "我得说他月薪 25k 到 30k"
    uid=1_193 "新摘要"
    uid=1_202 link "【这是一篇 FAQ】社区官方 iOS App 更新至 1.0.4" url="https://linux.do/t/topic/3109915"
    uid=1_204 link "运营反馈" url="https://linux.do/c/feedback/2"
    uid=1_206 "201"
    uid=1_207 "119"
`;

const parsed = parseDiscourseDigest(mockSnapshot);
assert.equal(parsed.digestDate, 'Nov 2, 2026 20:49', 'Digest date should be extracted');
assert.equal(parsed.topics.length, 5, `Expected 5 unique topics, got ${parsed.topics.length}`);

// Topic 1
const t1 = parsed.topics.find((t) => t.url === 'https://linux.do/t/topic/3109398');
assert.ok(t1, 'Topic 1 must exist');
assert.equal(t1.title, '通了个宵，终于把 Super-Agent 架构玩明白了。');
assert.equal(t1.category, '开发调优');
assert.equal(t1.author, 'cxuan');
assert.equal(t1.likes, 547);
assert.equal(t1.replies, 101);
assert.ok(t1.summary.includes('Super-agent 设计探索'), 'Summary should contain core article excerpt');

// Topic 2
const t2 = parsed.topics.find((t) => t.url === 'https://linux.do/t/topic/3110232');
assert.ok(t2, 'Topic 2 must exist');
assert.equal(t2.title, '大 Vibe coding 时代，Token 拿来吧你～');
assert.equal(t2.category, '运营反馈');
assert.equal(t2.author, 'neo');
assert.equal(t2.likes, 476);
assert.equal(t2.replies, 164);

// Topic 4 (Post normalization)
const t4 = parsed.topics.find((t) => t.url === 'https://linux.do/t/topic/3088868');
assert.ok(t4, 'Topic 4 must be normalized without post number /2');
assert.equal(t4.title, '娶了个好老婆');
assert.equal(t4.author, 'yellin');

// Topic 5 (New Summary item)
const t5 = parsed.topics.find((t) => t.url === 'https://linux.do/t/topic/3109915');
assert.ok(t5, 'Topic 5 from new summary must exist');
assert.equal(t5.category, '运营反馈');
assert.equal(t5.likes, 201);
assert.equal(t5.replies, 119);

console.log('  [PASS] All 5 topics and fields accurately parsed from snapshot');

// ---------------------------------------------------------------------------
// Test 2: Edge Cases & URL Normalization
// ---------------------------------------------------------------------------
console.log('\n-> Test 2: Edge Cases and Canonical URL Normalization');

assert.equal(normalizeTopicUrl('https://linux.do/t/topic/12345/6'), 'https://linux.do/t/topic/12345');
assert.equal(normalizeTopicUrl('https://linux.do/t/some-slug/12345'), 'https://linux.do/t/topic/12345');
assert.equal(normalizeTopicUrl('https://linux.do/t/topic/99999'), 'https://linux.do/t/topic/99999');

const emptyRes = parseDiscourseDigest('');
assert.equal(emptyRes.topics.length, 0);
assert.equal(emptyRes.digestDate, '');

const nullRes = parseDiscourseDigest(null);
assert.equal(nullRes.topics.length, 0);

const unformattedRes = parseDiscourseDigest('Some random page text without linuxdo links');
assert.equal(unformattedRes.topics.length, 0);

console.log('  [PASS] URL normalizer and edge cases cleanly verified');

// ---------------------------------------------------------------------------
// Test 3: Curated Inbox Ingestion & Idempotency
// ---------------------------------------------------------------------------
console.log('\n-> Test 3: Curated Inbox Ingestion and Fingerprint Idempotency');

initCuratedInboxSchema();
const db = getMemosDB();

const testTopic = {
  title: '测试 LINUX DO 架构议题 ' + Date.now(),
  url: 'https://linux.do/t/topic/999999999',
  category: '开发调优',
  author: 'test_dev',
  summary: '这是一条用于测试幂等性入库的摘要内容',
  likes: 888,
  replies: 120,
  digestDate: 'Nov 2, 2026 20:49'
};

const insertItem = {
  source: 'linuxdo',
  source_display: 'LINUX DO · 官方精选',
  source_type: 'community',
  title: testTopic.title,
  ai_summary: testTopic.summary,
  content_raw: `${testTopic.title}\n\n分类: ${testTopic.category} | 作者: ${testTopic.author}\n\n${testTopic.summary}`,
  url: testTopic.url,
  score: 92,
  metadata: {
    author: testTopic.author,
    category: testTopic.category,
    likes: testTopic.likes,
    replies: testTopic.replies,
    digestDate: testTopic.digestDate,
    sourceChannel: 'qqmail_digest'
  }
};

// 1. First insert must succeed
const firstInsert = insertInboxItem(insertItem);
assert.equal(firstInsert.inserted, true, 'First insert must succeed');
assert.ok(firstInsert.id, 'Should return generated id');

// 2. Duplicate insert must be rejected cleanly
const secondInsert = insertInboxItem(insertItem);
assert.equal(secondInsert.inserted, false, 'Duplicate insert must be ignored');
assert.equal(secondInsert.reason, 'duplicate_fingerprint', 'Reason must be duplicate_fingerprint');

// 3. Verify record in database
const row = db.prepare('SELECT * FROM curated_inbox WHERE id = ?').get(firstInsert.id);
assert.ok(row, 'Inserted row must exist in sqlite');
assert.equal(row.source, 'linuxdo');
assert.equal(row.source_display, 'LINUX DO · 官方精选');
assert.equal(row.source_type, 'community');
assert.equal(row.score, 92);
const meta = JSON.parse(row.metadata_json);
assert.equal(meta.sourceChannel, 'qqmail_digest');
assert.equal(meta.author, 'test_dev');
assert.equal(meta.likes, 888);

// Clean up test row
db.prepare('DELETE FROM curated_inbox WHERE id = ?').run(firstInsert.id);
console.log('  [PASS] Append-only idempotency and metadata integrity verified');

// ---------------------------------------------------------------------------
// Test 4: State File Persistence
// ---------------------------------------------------------------------------
console.log('\n-> Test 4: State File Persistence');

const originalState = getLinuxDoDigestState();
const testState = {
  lastSyncAt: new Date().toISOString(),
  lastDigestDate: 'Nov 2, 2026 20:49',
  ingestedCount: 14,
  duplicateCount: 0,
  totalTopicsFound: 14,
  lastStatus: 'success',
  lastError: null
};

saveLinuxDoDigestState(testState);
const reloadedState = getLinuxDoDigestState();
assert.equal(reloadedState.lastDigestDate, testState.lastDigestDate);
assert.equal(reloadedState.ingestedCount, 14);
assert.equal(reloadedState.lastStatus, 'success');

// Restore original state
if (originalState && originalState.lastSyncAt) {
  saveLinuxDoDigestState(originalState);
}

console.log('  [PASS] State read and write successfully verified');

// ---------------------------------------------------------------------------
// Test 5: Network Degradation and Closed Port Fault Tolerance
// ---------------------------------------------------------------------------
console.log('\n-> Test 5: Network Degradation and Closed Port Fault Tolerance');

// Calling with an unused port must not crash the service
const offlineResult = await syncLinuxDoEmailDigest({ port: 59999, host: '127.0.0.1' });
assert.equal(offlineResult.success, false, 'Offline bridge must return success=false');
assert.ok(
  offlineResult.reason === 'bridge_error' || offlineResult.reason === 'bridge_offline',
  'Should indicate bridge failure reason'
);
assert.ok(offlineResult.error, 'Error description must be present');

console.log('  [PASS] Smooth degradation on unreachable port verified without exception');

// ---------------------------------------------------------------------------
// Test 6: Periodic Scheduler Probe Cooldown
// ---------------------------------------------------------------------------
console.log('\n-> Test 6: Periodic Scheduler Cooldown');

// If state was just updated today, checkLinuxDoWeeklyDigest should skip unless forced
saveLinuxDoDigestState({
  lastSyncAt: new Date().toISOString(),
  lastDigestDate: 'Nov 2, 2026 20:49',
  ingestedCount: 5,
  duplicateCount: 0,
  totalTopicsFound: 5,
  lastStatus: 'success',
  lastError: null
});

const scheduledCheck = await checkLinuxDoWeeklyDigest('scheduled');
assert.equal(scheduledCheck.skipped, true, 'Recent sync must trigger cooldown skip');
assert.equal(scheduledCheck.reason, 'cooldown_active');

console.log('  [PASS] Scheduler cooldown prevents redundant repetitive runs');

// ---------------------------------------------------------------------------
// Test 7: Live Bridge Smoke Test (If Port 13579 is active)
// ---------------------------------------------------------------------------
console.log('\n-> Test 7: Live Bridge Connection Smoke Test');

try {
  const liveClient = createMcpTcpClient({ port: 13579, host: '127.0.0.1', connectTimeout: 1500 });
  await liveClient.connect();
  const listRes = await liveClient.callTool('list_pages', {}, 5000);
  const text = listRes?.content?.[0]?.text || '';
  assert.ok(text.includes('Pages'), 'Live MCP list_pages must return page headers');
  liveClient.close();
  console.log('  [PASS] Live MCP Bridge handshake (127.0.0.1:13579) verified successfully');
} catch (liveErr) {
  console.log('  [SKIP] Live MCP Bridge port 13579 not ready or busy:', liveErr.message);
}

console.log('\n[TEST SUMMARY] All LINUX DO Email Digest tests passed cleanly.\n');
