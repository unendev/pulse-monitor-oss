import fs from 'fs';
import path from 'path';
import assert from 'assert';
import { fileURLToPath } from 'url';
import { isMessageWithinTimeWindow } from '../services/chat_pulse.js';
import { saveChatSnapshot, initChatPulseSchema } from '../services/chatPulseStore.js';
import { syncAllDataToMemory, searchMemory, queryMemory, getMemoryDB, buildSearchTokens } from '../services/memoryEngine.js';
import { synthesizeIntelligence } from '../services/synthesizer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.join(__dirname, '..');

console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log('🧪 Starting Chat Pulse 72h Window, FTS5 & Digest Test Suite (SPEC-2026-CP-WIDEN-FTS)');
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

let totalTests = 0;
let passedTests = 0;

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

async function main() {
  // ---------------------------------------------------------
  // Gate 1: 72h 时间窗口门禁与配置放宽审查
  // ---------------------------------------------------------
  runTest('Gate 1.1: config.json 中 chatPulse 已正确配置 maxAgeHours: 72', () => {
    const rawConfig = fs.readFileSync(path.join(ROOT_DIR, 'config.json'), 'utf8');
    const config = JSON.parse(rawConfig);
    assert.strictEqual(
      config.chatPulse?.maxAgeHours,
      72,
      'config.json 中的 chatPulse.maxAgeHours 必须为 72！'
    );
  });

  runTest('Gate 1.2: isMessageWithinTimeWindow 默认放宽至 72h 并成功召回近3天消息', () => {
    const now = Date.now();
    const twentySevenHoursAgo = now - 27 * 3600 * 1000; // WatchAlert 典型时差
    const fiftyHoursAgo = now - 50 * 3600 * 1000;       // NoteGen 典型时差
    const fiftyThreeHoursAgo = now - 53 * 3600 * 1000;  // PuerTS 典型时差
    const seventyOneHoursAgo = now - 71 * 3600 * 1000;  // 极限边界通过
    const seventyThreeHoursAgo = now - 73 * 3600 * 1000; // 超出 72h
    const ancient2025 = new Date('2025-01-01T00:00:00Z').getTime();

    // 1. 近 3 天消息必须默认放行
    assert.strictEqual(isMessageWithinTimeWindow(now), true, '当前消息必须放行');
    assert.strictEqual(isMessageWithinTimeWindow(twentySevenHoursAgo), true, '27h前 (WatchAlert) 必须放行');
    assert.strictEqual(isMessageWithinTimeWindow(fiftyHoursAgo), true, '50h前 (NoteGen) 必须放行');
    assert.strictEqual(isMessageWithinTimeWindow(fiftyThreeHoursAgo), true, '53h前 (PuerTS) 必须放行');
    assert.strictEqual(isMessageWithinTimeWindow(seventyOneHoursAgo), true, '71h前消息必须放行');

    // 2. 超出 72h 刚性拦截
    assert.strictEqual(isMessageWithinTimeWindow(seventyThreeHoursAgo), false, '73h前消息必须被拦截');
    assert.strictEqual(isMessageWithinTimeWindow(ancient2025), false, '2025年脏数据必须被拦截');

    // 3. 显式覆盖支持
    assert.strictEqual(isMessageWithinTimeWindow(twentySevenHoursAgo, 24), false, '显式传入24h门禁时，27h前消息应被拦截');
    assert.strictEqual(isMessageWithinTimeWindow(twentySevenHoursAgo, 48), true, '显式传入48h门禁时，27h前消息应放行');

    // 4. 时钟偏移与异常时间戳
    assert.strictEqual(isMessageWithinTimeWindow(now + 3 * 3600 * 1000), false, '未来 > 2h 异常时间戳必须拦截');
    assert.strictEqual(isMessageWithinTimeWindow(null), false, 'null 必须拦截');
    assert.strictEqual(isMessageWithinTimeWindow(undefined), false, 'undefined 必须拦截');
    assert.strictEqual(isMessageWithinTimeWindow('not-a-valid-date'), false, '无效字符串时间必须拦截');
  });

  // ---------------------------------------------------------
  // Gate 2: FTS5 全文索引编入与社群情报检索打通
  // ---------------------------------------------------------
  await runAsyncTest('Gate 2.1: syncAllDataToMemory 成功将社群快照议题平铺写入 FTS5 long-term memory', async () => {
    const memDb = getMemoryDB();
    const chatDb = initChatPulseSchema();

    // 刚性防污染前置清理
    chatDb.prepare("DELETE FROM chat_intel_snapshots WHERE id LIKE ?").run('%test%');
    memDb.prepare("DELETE FROM intelligence_docs WHERE id LIKE ?").run('cp_test%');
    memDb.prepare("DELETE FROM intel_fts WHERE doc_id LIKE ?").run('cp_test%');

    const testSnapshotId = `cps_test_${Date.now()}`;
    const nowIso = new Date(Date.now() + 1000).toISOString();

    const mockTopics = [
      {
        id: `test_topic_watchalert_${Date.now()}`,
        channel: 'WatchAlert运维群',
        source: 'wechat',
        title: 'WatchAlert 告警静默与高可用集群部署',
        summary: 'WatchAlert 在生产环境下基于 Prometheus 和 Alertmanager 的告警降噪与自动恢复机制。',
        facts: ['集群节点需至少 3 副本保障 Raft 多数派', 'webhook 必须配置重试与幂等校验'],
        quote: '昨晚监控集群网关抖动，告警规则全部静默了',
        category: 'ops',
        category_label: '💼 运维与业务',
        links_or_tools: ['https://github.com/cloud-native/watchalert']
      },
      {
        id: `test_topic_audit_${Date.now()}`,
        channel: '微信小程序开发者联盟',
        source: 'wechat',
        title: '微信版本提审与资质审核合规新规',
        summary: '微信官方团队近期收紧了类目资质审核，要求提供工信部备案号与前置审批凭证。',
        facts: ['提审等待期平均延长至 48 小时', '隐私保护指引需精确声明定位权限用途'],
        quote: '今天提审又被驳回了，提示资质材料不齐全',
        category: 'dev',
        category_label: '🛠️ 研发与引擎',
        links_or_tools: ['https://developers.weixin.qq.com/doc']
      },
      {
        id: `test_topic_puerts_${Date.now()}`,
        channel: 'PuerTS官方交流群',
        source: 'qq',
        title: 'PuerTS UE5 热重载机制深度解析',
        summary: '讨论 TypeScript 绑定在 Unreal Engine 5.4 下的反射生成与热更新实践。',
        facts: ['V8 虚拟机内存占用在热重载时需强制垃圾回收', '蓝图继承节点存在元数据缓存'],
        quote: '5.4 引擎切换时反射头文件需要重新生一遍',
        category: 'dev',
        category_label: '🛠️ 研发与引擎',
        links_or_tools: ['https://github.com/Tencent/puerts']
      }
    ];

    try {
      // 1. 保存快照到 SQLite chat_intel_snapshots
      saveChatSnapshot({
        id: testSnapshotId,
        last_synthesized_at: nowIso,
        latency_ms: 150,
        intel: {
          summary: '社群前沿议题测试大盘',
          topics: mockTopics,
          items: mockTopics
        },
        raw_messages: { wechat: [], qq: [] },
        channels: { wechat: { status: 'online', count: 2 }, qq: { status: 'online', count: 1 } }
      });

      // 2. 执行内存同步
      const count = syncAllDataToMemory();
      assert.ok(typeof count === 'number' && count >= 3, `syncAllDataToMemory 应至少同步并编入 3 个议题，实际同步: ${count}`);

      // 3. 验证 SQLite intelligence_docs 表中数据格式合规
      const doc = memDb.prepare("SELECT * FROM intelligence_docs WHERE id = ?").get(`cp_${mockTopics[0].id}`);
      assert.ok(doc, '文档必须以 cp_ 前缀存入 intelligence_docs！');
      assert.strictEqual(doc.title, 'WatchAlert 告警静默与高可用集群部署');
      assert.ok(doc.source.includes('社群 · WatchAlert运维群 (微信)'), `source 格式不符合规范: ${doc.source}`);
      assert.ok(doc.content.includes('WatchAlert'), 'content 必须包含 summary 内容');
      assert.ok(doc.content.includes('原声: 昨晚监控集群网关抖动'), 'content 必须包含原声 quote');
      assert.strictEqual(doc.url, 'https://github.com/cloud-native/watchalert');
      assert.strictEqual(doc.category, '💼 运维与业务');

      // 4. 验证 FTS5 全文索引查询：召回 WatchAlert
      const searchResWatch = searchMemory('WatchAlert', { limit: 50 });
      assert.ok(searchResWatch.length > 0, 'searchMemory("WatchAlert") 应成功召回社群议题！');
      const matchedWatch = searchResWatch.find(r => r.id === `cp_${mockTopics[0].id}`);
      assert.ok(matchedWatch, '召回结果中必须包含测试录入的 WatchAlert 议题');
      assert.ok(matchedWatch.source.includes('社群'), '召回来源必须标注社群');

      // 5. 验证 FTS5 CJK 2-gram 检索：召回“审核”
      const searchResAudit = searchMemory('审核', { limit: 50 });
      assert.ok(searchResAudit.length > 0, 'searchMemory("审核") 应成功通过 CJK 2-gram 召回提审议题！');
      const matchedAudit = searchResAudit.find(r => r.id === `cp_${mockTopics[1].id}`);
      assert.ok(matchedAudit, '召回结果中必须包含微信版本提审议题');

      // 6. 验证 queryMemory 别名互通性
      const queryRes = queryMemory('PuerTS', { limit: 50 });
      assert.ok(queryRes.length > 0, 'queryMemory("PuerTS") 应等价召回');
      const matchedPuerts = queryRes.find(r => r.id === `cp_${mockTopics[2].id}`);
      assert.ok(matchedPuerts, '召回结果中必须包含 PuerTS 议题');

    } finally {
      // 刚性清理测试桩数据
      const chatDb = initChatPulseSchema();
      chatDb.prepare("DELETE FROM chat_intel_snapshots WHERE id = ?").run(testSnapshotId);
      for (const t of mockTopics) {
        memDb.prepare("DELETE FROM intelligence_docs WHERE id = ?").run(`cp_${t.id}`);
        memDb.prepare("DELETE FROM intel_fts WHERE doc_id = ?").run(`cp_${t.id}`);
      }
    }
  });

  // ---------------------------------------------------------
  // Gate 3: 全局宏观情报简报输入接入验证
  // ---------------------------------------------------------
  runTest('Gate 3.1: synthesizer.js 源码中正确构建 chatPulsePromptSection 注入全局研判 prompt', () => {
    const code = fs.readFileSync(path.join(ROOT_DIR, 'services', 'synthesizer.js'), 'utf8');
    assert.ok(code.includes('=== 社群前沿讨论 (微信 & QQ极客群) ==='), 'synthesizer.js 必须注入社群前沿讨论标头');
    assert.ok(code.includes('metrics.chatPulse'), 'synthesizer.js 必须消费 metrics.chatPulse');
    assert.ok(code.includes('chatPulsePromptSection'), 'synthesizer.js 必须构造 chatPulsePromptSection');
  });

  runTest('Gate 3.2: scheduler.js 正确将最新社群快照注入 synthesizeIntelligence', () => {
    const code = fs.readFileSync(path.join(ROOT_DIR, 'services', 'scheduler.js'), 'utf8');
    assert.ok(code.includes('getLatestChatSnapshot'), 'scheduler.js 必须引入 getLatestChatSnapshot');
    assert.ok(code.includes('chatPulse: latestChatIntel') || code.includes('chatPulse:'), 'scheduler.js 必须向 synthesizeIntelligence 传递 chatPulse 参数');
  });

  await runAsyncTest('Gate 3.3: synthesizeIntelligence 在提供与缺失 chatPulse 时均 100% Fail-Safe', async () => {
    const fastConfig = { force: true, llmUrl: 'http://127.0.0.1:59999/v1/chat/completions' };

    // 1. 无 chatPulse 输入（降级测试）
    const resNoChat = await synthesizeIntelligence(
      { gamedevArticles: [], linuxdoTopics: [] },
      fastConfig
    );
    assert.ok(resNoChat, '无 chatPulse 时 synthesizeIntelligence 必须正常返回启发式或模型结果');
    assert.ok(resNoChat.globalVerdict || resNoChat.globalPulse, '必须具备全局定调内容');

    // 2. 有 chatPulse 输入
    const mockChatPulse = {
      summary: '今日极客群聚焦于跨端引擎热更与云原生监控',
      topics: [
        { title: 'WatchAlert 高可用测试', channel: '运维群', summary: '节点配置讨论' },
        { title: 'PuerTS 5.4 适配', channel: '技术交流', summary: '反射性能提升' }
      ]
    };
    const resWithChat = await synthesizeIntelligence(
      { gamedevArticles: [], linuxdoTopics: [], chatPulse: mockChatPulse },
      fastConfig
    );
    assert.ok(resWithChat, '含 chatPulse 时 synthesizeIntelligence 必须正常返回');
    assert.ok(resWithChat.globalVerdict || resWithChat.globalPulse, '必须具备全局定调内容');

    // 3. 对抗性破坏测试 A：topics 为非数组污染字符串 (corrupt_string)
    const resCorruptString = await synthesizeIntelligence(
      { gamedevArticles: [], linuxdoTopics: [], chatPulse: { topics: 'corrupt_string' } },
      fastConfig
    );
    assert.ok(resCorruptString, 'topics 为非数组字符串时 synthesizeIntelligence 必须免疫崩溃');

    // 4. 对抗性破坏测试 B：topics 包含 null, undefined 畸形元素
    const resCorruptArray = await synthesizeIntelligence(
      { gamedevArticles: [], linuxdoTopics: [], chatPulse: { topics: [null, undefined, { title: 'ok' }] } },
      fastConfig
    );
    assert.ok(resCorruptArray, 'topics 包含 null/undefined 时 synthesizeIntelligence 必须免疫崩溃');
  });

  // ---------------------------------------------------------
  // Gate 4: 全系统静态语法与工程规范复核
  // ---------------------------------------------------------
  runTest('Gate 4.1: 全局无禁用词与自造黑话违规', () => {
    const filesToCheck = [
      path.join(ROOT_DIR, 'services', 'chat_pulse.js'),
      path.join(ROOT_DIR, 'services', 'memoryEngine.js'),
      path.join(ROOT_DIR, 'services', 'scheduler.js'),
      path.join(ROOT_DIR, 'services', 'synthesizer.js')
    ];

    const forbiddenWords = ['穿透检索', '自愈', '自治织网', '跨时空', '降维', '智库脉冲'];
    for (const f of filesToCheck) {
      const content = fs.readFileSync(f, 'utf8');
      for (const word of forbiddenWords) {
        assert.strictEqual(
          content.includes(word),
          false,
          `文件 ${path.basename(f)} 违反 AGENTS.md 规范，包含禁用黑话: "${word}"`
        );
      }
    }
  });

  // ---------------------------------------------------------
  // Summary
  // ---------------------------------------------------------
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`🎉 Chat Pulse Widen & FTS Test Suite: ${passedTests}/${totalTests} Passed (${passedTests === totalTests ? '100% PASS' : 'FAILED'})`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  if (passedTests !== totalTests) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
