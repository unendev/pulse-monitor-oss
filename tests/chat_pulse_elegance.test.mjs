import fs from 'fs';
import path from 'path';
import assert from 'assert';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.join(__dirname, '..');

console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log('🧪 Starting Chat Pulse Elegance Refactor Test Suite');
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

let passedTests = 0;
let totalTests = 0;

function runTest(name, fn) {
  totalTests++;
  try {
    fn();
    console.log(`✅ [PASS] ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`❌ [FAIL] ${name}`);
    console.error(`   Error: ${err.message}`);
    if (err.stack) console.error(`   ${err.stack.split('\n')[1]}`);
  }
}

async function runAsyncTest(name, fn) {
  totalTests++;
  try {
    await fn();
    console.log(`✅ [PASS] ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`❌ [FAIL] ${name}`);
    console.error(`   Error: ${err.message}`);
    if (err.stack) console.error(`   ${err.stack.split('\n')[1]}`);
  }
}

// ---------------------------------------------------------
// 1. CP-M1: 守护权责彻底收束测试
// ---------------------------------------------------------
runTest('CP-M1: scheduler.js 绝对无 restartGeminiProxy 或底层强杀代码', () => {
  const schedulerCode = fs.readFileSync(path.join(ROOT_DIR, 'services', 'scheduler.js'), 'utf8');
  assert.strictEqual(
    schedulerCode.includes('restartGeminiProxy'),
    false,
    'scheduler.js 中依然残留 restartGeminiProxy 调用或导入！'
  );
  assert.strictEqual(
    schedulerCode.includes('restartAIStudio'),
    false,
    'scheduler.js 中依然残留 restartAIStudio 调用或导入！'
  );
});

// ---------------------------------------------------------
// 2. CP-M2: 刚性时间窗口门禁与切除降级死链测试 (72h放宽兼容)
// ---------------------------------------------------------
runAsyncTest('CP-M2: isMessageWithinTimeWindow 严格阻断 72h 之外的历史消息与 2025 年脏数据', async () => {
  const { isMessageWithinTimeWindow } = await import('../services/chat_pulse.js');

  const now = Date.now();
  const oneHourAgo = now - 1 * 3600 * 1000;
  const twentyHoursAgo = now - 20 * 3600 * 1000;
  const twentyFiveHoursAgo = now - 25 * 3600 * 1000;
  const seventyFiveHoursAgo = now - 75 * 3600 * 1000;
  const ancient2025 = new Date('2025-01-01T00:00:00Z').getTime();

  // Within default 72h window
  assert.strictEqual(isMessageWithinTimeWindow(now), true, '当前消息应放行');
  assert.strictEqual(isMessageWithinTimeWindow(oneHourAgo), true, '1小时前消息应放行');
  assert.strictEqual(isMessageWithinTimeWindow(twentyHoursAgo), true, '20小时前消息应放行');
  assert.strictEqual(isMessageWithinTimeWindow(twentyFiveHoursAgo), true, '72h窗口下，25小时前消息应放行');
  assert.strictEqual(isMessageWithinTimeWindow(new Date(oneHourAgo).toISOString()), true, 'ISO 字符串时间应放行');
  assert.strictEqual(isMessageWithinTimeWindow(Math.floor(oneHourAgo / 1000)), true, 'Unix 秒时间戳应放行');

  // Explicit 24h window test
  assert.strictEqual(isMessageWithinTimeWindow(twentyFiveHoursAgo, 24), false, '指定24h时，25小时前消息必须被拦截！');

  // Outside 72h window
  assert.strictEqual(isMessageWithinTimeWindow(seventyFiveHoursAgo), false, '75小时前消息必须被拦截！');
  assert.strictEqual(isMessageWithinTimeWindow(ancient2025), false, '2025年远古历史消息必须被刚性丢弃！');

  // Abnormal / invalid timestamps
  assert.strictEqual(isMessageWithinTimeWindow(null), false, 'null 应拦截');
  assert.strictEqual(isMessageWithinTimeWindow(undefined), false, 'undefined 应拦截');
  assert.strictEqual(isMessageWithinTimeWindow('invalid-date'), false, '无效时间格式应拦截');
  assert.strictEqual(isMessageWithinTimeWindow(now + 10 * 3600 * 1000), false, '未来异常时间应拦截');
});

runTest('CP-M2: chat_pulse.js 源码中绝无 fallback 调用 sessions/:talker/messages', () => {
  const chatPulseCode = fs.readFileSync(path.join(ROOT_DIR, 'services', 'chat_pulse.js'), 'utf8');
  assert.strictEqual(
    chatPulseCode.includes('resFallback'),
    false,
    'chat_pulse.js 仍残留 resFallback 有毒降级代码！'
  );
  assert.strictEqual(
    chatPulseCode.includes('/sessions/${encodeURIComponent(talker)}/messages'),
    false,
    'chat_pulse.js 仍残留调用 /sessions/:talker/messages 的升序旧接口死链！'
  );
});

// ---------------------------------------------------------
// 3. CP-M4: SQLite 一等公民持久化测试 (含严格 Clean-up 防治污染)
// ---------------------------------------------------------
runAsyncTest('CP-M4: SQLite chat_intel_snapshots 事务写入与最新倒序查询 (SSOT)', async () => {
  const { initChatPulseSchema, saveChatSnapshot, getLatestChatSnapshot } = await import('../services/chatPulseStore.js');
  const db = initChatPulseSchema();

  try {
    // 1. Verify table and index existence in SQLite
    const tableCheck = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='chat_intel_snapshots'").get();
    assert.ok(tableCheck, 'SQLite 表 chat_intel_snapshots 必须存在！');

    const indexCheck = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_chat_intel_created_at'").get();
    assert.ok(indexCheck, 'SQLite 索引 idx_chat_intel_created_at 必须存在！');

    // 2. Insert test snapshot A
    const snapshotIdA = 'test_snap_' + Date.now() + '_A';
    const timeA = new Date(Date.now() - 5000).toISOString();
    saveChatSnapshot({
      id: snapshotIdA,
      last_synthesized_at: timeA,
      latency_ms: 320,
      intel: {
        summary: '快照 A 研判测试',
        wechat_pulse: { action_items: [{ title: '事项A' }] },
        qq_clusters: [{ topic: '议题A' }],
        stats: { wechat_msg_count: 5, qq_msg_count: 8, action_items_count: 1 }
      },
      raw_messages: {
        wechat: [{ content: '微信消息A', time: timeA }],
        qq: [{ content: 'QQ消息A', time: timeA }]
      },
      channels: {
        wechat: { status: 'online', count: 5 },
        qq: { status: 'online', count: 8 }
      }
    });

    // Verify retrieval of A
    let latest = getLatestChatSnapshot();
    assert.ok(latest, '应成功读取到最新快照');
    assert.strictEqual(latest.intel.summary, '快照 A 研判测试');
    assert.strictEqual(latest.intel.stats.wechat_msg_count, 5);
    assert.strictEqual(latest.intel.stats.qq_msg_count, 8);
    assert.strictEqual(latest.raw_messages.wechat[0].content, '微信消息A');

    // 3. Insert test snapshot B (newer time)
    const snapshotIdB = 'test_snap_' + Date.now() + '_B';
    const timeB = new Date().toISOString();
    saveChatSnapshot({
      id: snapshotIdB,
      last_synthesized_at: timeB,
      latency_ms: 280,
      intel: {
        summary: '快照 B 增量研判测试 (最新)',
        wechat_pulse: { action_items: [{ title: '事项B' }] },
        qq_clusters: [{ topic: '议题B' }],
        stats: { wechat_msg_count: 10, qq_msg_count: 15, action_items_count: 1 }
      },
      raw_messages: {
        wechat: [{ content: '微信消息B', time: timeB }],
        qq: [{ content: 'QQ消息B', time: timeB }]
      },
      channels: {
        wechat: { status: 'online', count: 10 },
        qq: { status: 'online', count: 15 }
      }
    });

    // Verify B overwrites as latest due to created_at DESC
    latest = getLatestChatSnapshot();
    assert.strictEqual(latest.id, snapshotIdB, '最新快照必须是时间戳更晚的快照 B！');
    assert.strictEqual(latest.intel.summary, '快照 B 增量研判测试 (最新)');
    assert.strictEqual(latest.intel.stats.wechat_msg_count, 10);
  } finally {
    // 刚性 Tear-Down 清理：绝对禁止测试桩数据污染生产数据库！
    db.prepare("DELETE FROM chat_intel_snapshots WHERE id LIKE 'test_snap_%'").run();
  }
});

// ---------------------------------------------------------
// 4. CP-M3: 指纹嗅探与 0-Token 增量编排测试 (含乱序抗抖动)
// ---------------------------------------------------------
runAsyncTest('CP-M3: computeChatFingerprint 确定性与增量变动嗅探', async () => {
  const { computeChatFingerprint } = await import('../services/chat_pulse.js');

  const baseWechat = [
    { sender: '张三', time: '2026-10-22T10:00:00Z', content: '今天讨论一下监控指标' },
    { sender: '李四', time: '2026-10-22T10:05:00Z', content: '收到，马上排查' }
  ];
  const baseQq = [
    { sender: '群友A', time: '2026-10-22T10:10:00Z', content: 'UE5 PuerTS 怎么热重载？' }
  ];

  const fp1 = computeChatFingerprint(baseWechat, baseQq);
  const fp2 = computeChatFingerprint([...baseWechat], [...baseQq]);

  assert.strictEqual(fp1.hash, fp2.hash, '相同消息流计算出的指纹必须完全一致！');
  assert.strictEqual(fp1.wechatCount, 2);
  assert.strictEqual(fp1.qqCount, 1);

  // 对抗测试：乱序传入数组（模拟 Promise.all 网络竞态）
  const reversedWechat = [...baseWechat].reverse();
  const fpReversed = computeChatFingerprint(reversedWechat, baseQq);
  assert.strictEqual(fpReversed.hash, fp1.hash, '乱序数组计算出的指纹哈希必须完全一致（免疫 Promise.all 竞态）！');

  // Add 1 message
  const mutatedWechat = [
    ...baseWechat,
    { sender: '王五', time: '2026-10-22T10:20:00Z', content: '新告警模块已上线' }
  ];
  const fpMutated = computeChatFingerprint(mutatedWechat, baseQq);
  assert.notStrictEqual(fp1.hash, fpMutated.hash, '新增消息后指纹必须发生改变以触发差分研判！');
  assert.strictEqual(fpMutated.wechatCount, 3);
});

// ---------------------------------------------------------
// 5. CP-M3: scheduler.js 中央调度器正交集成测试
// ---------------------------------------------------------
runTest('CP-M3: scheduler.js 正交编排 Chat Pulse 与 stateManager 心跳注册', () => {
  const schedulerCode = fs.readFileSync(path.join(ROOT_DIR, 'services', 'scheduler.js'), 'utf8');
  assert.ok(
    schedulerCode.includes('syncChatPulseIncremental'),
    'scheduler.js 必须引入并执行 syncChatPulseIncremental！'
  );
  assert.ok(
    schedulerCode.includes("stateManager.updateHeartbeat('chatPulse'"),
    'scheduler.js 必须向 stateManager 注册 chatPulse 心跳！'
  );
  assert.ok(
    schedulerCode.includes('state.chatPulse = chatPulseResult'),
    'scheduler.js 必须更新 state.chatPulse！'
  );

  const stateManagerCode = fs.readFileSync(path.join(ROOT_DIR, 'services', 'stateManager.js'), 'utf8');
  assert.ok(
    stateManagerCode.includes("chatPulse: { status: 'pending'"),
    'stateManager.js 初始心跳中必须声明 chatPulse！'
  );
  assert.ok(
    stateManagerCode.includes("chatPulse: 'chat_intel.json'"),
    'stateManager.js cacheFileMap 中必须配置 chatPulse 映射！'
  );
});

// Print test summary
setTimeout(() => {
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`📊 Test Execution Summary: ${passedTests}/${totalTests} Passed (${passedTests === totalTests ? '100% PASS' : 'FAILED'})`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  if (passedTests !== totalTests) {
    process.exit(1);
  }
}, 500);
