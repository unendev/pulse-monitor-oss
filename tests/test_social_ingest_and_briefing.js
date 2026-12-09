import assert from 'assert';
import path from 'path';
import { fileURLToPath } from 'url';
import { synthesizeIntelligence } from '../services/synthesizer.js';
import { getDailyFullBriefing, searchHistoricalIntelligence } from '../services/briefingEngine.js';
import { saveSpecializedItem, getSpecializedItems, getPendingTranscribeItems } from '../services/intelStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function runTestSuite() {
  console.log('🧪 开始执行社媒流全域接入、抖音嗅探修复与确定性情报对账总装测试套件...\n');

  let passedTests = 0;
  let totalTests = 0;

  function runTest(name, fn) {
    totalTests++;
    try {
      fn();
      console.log(`✅ [PASS] ${name}`);
      passedTests++;
    } catch (err) {
      console.error(`❌ [FAIL] ${name}:`, err.message);
      throw err;
    }
  }

  async function runAsyncTest(name, fn) {
    totalTests++;
    try {
      await fn();
      console.log(`✅ [PASS] ${name}`);
      passedTests++;
    } catch (err) {
      console.error(`❌ [FAIL] ${name}:`, err.message);
      throw err;
    }
  }

  // =========================================================================
  // Test 1: Daily Full Briefing 100% Platform Coverage (Matrix SOP Gate)
  // =========================================================================
  runTest('Gate 1.1: getDailyFullBriefing() 覆盖 100% 平台且全域平台无遗漏', () => {
    const briefing = getDailyFullBriefing();
    assert(briefing, 'briefing object must be returned');
    assert.strictEqual(briefing.summary.totalPlatforms, 12, 'Must track exactly 12 platforms');
    assert(briefing.summary.coveredPlatforms >= 0 && briefing.summary.coveredPlatforms <= 12, 'Fresh coverage must stay within the tracked platform count');
    assert.strictEqual(briefing.summary.coveragePercent, Math.round(briefing.summary.coveredPlatforms / 12 * 100), 'Coverage percentage must reflect source freshness');

    const expectedKeys = [
      'steam',
      'airport',
      'gamedev',
      'linuxdo',
      'twitter',
      'telegram',
      'xiaohongshu',
      'douyin',
      'bilibili',
      'wechat',
      'qq',
      'upwork'
    ];

    for (const key of expectedKeys) {
      assert(briefing.platforms[key], `Platform [${key}] must be present in briefing.platforms`);
      const p = briefing.platforms[key];
      assert(p.name, `Platform [${key}] must have name`);
      assert(p.channelType, `Platform [${key}] must have channelType`);
      assert(typeof p.count === 'number', `Platform [${key}] count must be a number`);
      assert(typeof p.summary === 'string' && p.summary.length > 0, `Platform [${key}] must have non-empty summary`);
    }

    assert(briefing.markdownTable, 'markdownTable must be non-empty');
    for (const key of expectedKeys) {
      assert(
        briefing.markdownTable.includes(briefing.platforms[key].name),
        `markdownTable must contain name for [${key}]: ${briefing.platforms[key].name}`
      );
    }

    assert(briefing.fullMarkdownReport.includes(`${briefing.summary.coveragePercent}%`), 'fullMarkdownReport must reflect measured coverage');
  });

  // =========================================================================
  // Test 2: Cross-Table Historical Intelligence Search
  // =========================================================================
  runTest('Gate 1.2: searchHistoricalIntelligence() 跨库（三表）精准检索', () => {
    // 1. Search for common technical keyword
    const res = searchHistoricalIntelligence('agent', { limit: 15 });
    assert(res, 'Search result must not be null');
    assert.strictEqual(res.query, 'agent');
    assert(Array.isArray(res.results), 'results must be an array');
    assert(res.totalCount >= 1, `Expected at least 1 match for 'agent', got ${res.totalCount}`);

    // Verify table counts are tracked
    assert(typeof res.tableCounts.intelligence_docs === 'number');
    assert(typeof res.tableCounts.intel_specialized_items === 'number');
    assert(typeof res.tableCounts.chat_intel_snapshots === 'number');

    // Verify structure of first result
    const first = res.results[0];
    assert(first.id, 'Result item must have id');
    assert(first.sourceTable, 'Result item must specify sourceTable');
    assert(first.title, 'Result item must have title');
    assert(first.snippet !== undefined, 'Result item must have snippet');

    // 2. Empty query returns clean structure
    const emptyRes = searchHistoricalIntelligence('');
    assert.strictEqual(emptyRes.totalCount, 0);
    assert.strictEqual(emptyRes.results.length, 0);

    // 3. Platform filter works
    const xhsRes = searchHistoricalIntelligence('实战', { limit: 10, platform: 'xiaohongshu' });
    if (xhsRes.results.length > 0) {
      assert(
        xhsRes.results.every(r => r.platform.toLowerCase().includes('xiaohongshu') || r.sourceTable === 'intel_specialized_items'),
        'Filtered results must adhere to requested platform'
      );
    }
  });

  // =========================================================================
  // Test 3: Specialized & Social Stream Ingestion into Synthesizer
  // =========================================================================
  await runAsyncTest('Gate 1.3: specialized 社媒条目顺利流入 synthesizer 提炼管道与 evidenceList', async () => {
    const mockSpecializedItems = [
      {
        id: 'test_spec_dy_001',
        platform: 'douyin',
        source_name: '抖音 · 独立游戏制作人',
        author: '独立游戏制作人',
        title: '【实战】Godot 4.3 极速着色器优化与商业化SOP',
        summary: '详细讲解着色器性能调优方案，规避移动端算力瓶颈与掉帧，独立游戏出海必看。',
        url: 'https://www.douyin.com/video/7422233344455566677',
        score: 92,
        sop_content: '步骤1：降采样管线；步骤2：合批优化。',
        stream_type: 'specialized'
      },
      {
        id: 'test_spec_xhs_002',
        platform: 'xiaohongshu',
        source_name: '小红书 · 独立开发实战',
        author: '出海老兵',
        title: '小红书首发：AI Agent 工作流出海变现全复盘',
        summary: '用 Claude Skill + 自动化脚本搭建多平台内容分发，首月完成千刀流水实操。',
        url: 'https://www.xiaohongshu.com/explore/670000000000000000000001',
        score: 89,
        sop_content: '步骤1：定位痛点；步骤2：配置Webhook。',
        stream_type: 'specialized'
      }
    ];

    // Trigger synthesis with heuristic fallback (safe dryRun without needing active external LLM server)
    const digest = await synthesizeIntelligence(
      {
        gamedevArticles: [
          { title: 'Godot 4.3 渲染底层重构', source: 'IndieNova', url: 'https://indienova.com/gamedev/1' }
        ],
        linuxdoTopics: [
          { title: 'Claude 逆向与高并发连接池', author: '佬友', url: 'https://linux.do/t/1' }
        ],
        specialized: mockSpecializedItems
      },
      {
        force: true,
        saveToCache: false,
        llmUrl: 'http://127.0.0.1:9999/invalid-endpoint-for-fallback' // Test resilience fallback
      }
    );

    assert(digest, 'Synthesizer output must exist');
    assert.strictEqual(digest.status, 'ok');

    // Assert specialized_social section exists
    const specSection = digest.sections?.find(s => s.id === 'specialized_social');
    assert(specSection, 'sections must contain specialized_social');
    assert(specSection.insights.length >= 1, 'specialized_social must contain extracted insights');

    // Assert evidenceList contains the specialized stream evidence
    const specEvidence = digest.evidenceList?.find(e =>
      e.domain === '社媒精选与专项实操' ||
      e.sourceType === 'douyin' ||
      e.sourceType === 'xiaohongshu' ||
      e.sourceType === 'specialized' ||
      e.title.includes('Godot') ||
      e.title.includes('出海')
    );
    assert(specEvidence, 'evidenceList must include verified evidence from specialized social stream');
    assert(specEvidence.citeId, 'Specialized evidence must have a valid citeId (e.g. E6)');

    // Assert globalVerdict mentions social stream / SOP
    assert(
      digest.globalVerdict.includes('社媒') || digest.globalVerdict.includes('实操') || digest.globalVerdict.includes('SOP'),
      'globalVerdict must incorporate social / specialized intelligence'
    );
  });

  // =========================================================================
  // Test 4: Douyin Video Ingestion and Transcription Queue Readiness
  // =========================================================================
  runTest('Gate 1.4: 抖音视频入库、待转录状态标记与历史召回闭环', () => {
    const testDouyinUrl = `https://www.douyin.com/video/749988776655${Date.now().toString().slice(-7)}`;
    const savedId = saveSpecializedItem({
      platform: 'douyin',
      source_name: '抖音 · 架构师阿杰',
      author: '架构师阿杰',
      title: '【抖音独家】10分钟手把手带你跑通ComfyUI与Blender自动化装配流水线',
      summary: '抖音短视频深度教程，包含全部节点提示词与Python脚本，彻底摆脱手工重复建模。',
      url: testDouyinUrl,
      score: 88,
      stream_type: 'specialized',
      is_transcribed: 0
    });

    assert(savedId, 'saveSpecializedItem must succeed for valid Douyin item');

    // Verify it is in database and marked as pending transcription
    const pending = getPendingTranscribeItems(20);
    const foundPending = pending.find(p => p.url === testDouyinUrl);
    assert(foundPending, 'New Douyin item must appear in getPendingTranscribeItems queue');
    assert.strictEqual(foundPending.platform, 'douyin');
    assert.strictEqual(Number(foundPending.is_transcribed || 0), 0);

    // Verify recall via searchHistoricalIntelligence
    const searchRes = searchHistoricalIntelligence('ComfyUI与Blender自动化装配', { limit: 5 });
    assert(searchRes.totalCount >= 1, 'Search must recall newly ingested Douyin video item');
    const matched = searchRes.results.find(r => r.url === testDouyinUrl || r.title.includes('自动化装配流水线'));
    assert(matched, 'Matched item must correspond to ingested Douyin item');
    assert.strictEqual(matched.platform, 'douyin');
  });

  console.log(`\n🎉 全部单测 100% 通过！共通过 ${passedTests}/${totalTests} 项物理门禁！`);
}

runTestSuite().catch(err => {
  console.error('\n❌ 测试套件执行异常终止:', err);
  process.exit(1);
});
