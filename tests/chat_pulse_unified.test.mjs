import fs from 'fs';
import path from 'path';
import assert from 'assert';
import vm from 'vm';
import { fileURLToPath } from 'url';
import { normalizeChatIntel } from '../services/chat_pulse.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.join(__dirname, '..');

console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log('🧪 Starting Chat Pulse Unified Redesign Test Suite (SPEC-2026-CP-UNIFIED)');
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

async function main() {
  // ---------------------------------------------------------
  // Gate 1: 物理 DOM 审查与去独立化验收 (index.html)
  // ---------------------------------------------------------
  runTest('Gate 1: index.html 物理彻底删除 view-tab-chat 与 view-chat-container，恢复标准 6 栏', () => {
    const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');

    // 严禁存在独立工作台 tab 与全屏容器
    assert.strictEqual(
      html.includes('id="view-tab-chat"'),
      false,
      'index.html 中依然残留 id="view-tab-chat" 独立 Tab！'
    );
    assert.strictEqual(
      html.includes('id="view-chat-container"'),
      false,
      'index.html 中依然残留 id="view-chat-container" 独立全量工作台容器！'
    );
    assert.strictEqual(
      html.includes('chat-pulse-hub-card'),
      false,
      'index.html 中依然残留 chat-pulse-hub-card 类名！'
    );

    // 必须存在规范化的 Bento Card #chat-pulse-card
    assert.ok(html.includes('id="chat-pulse-card"'), 'index.html 缺少 id="chat-pulse-card"');
    assert.ok(html.includes('id="chat-pulse-tabs-bar"'), 'index.html 缺少 id="chat-pulse-tabs-bar"');
    assert.ok(html.includes('data-tab="all"'), '缺少 全部热议 Tab');
    assert.ok(html.includes('data-tab="dev"'), '缺少 研发与引擎 Tab');
    assert.ok(html.includes('data-tab="ai"'), '缺少 AI与创作 Tab');
    assert.ok(html.includes('data-tab="ops"'), '缺少 运维与业务 Tab');
    assert.ok(html.includes('data-tab="action"'), '缺少 待办跟进 Tab');
    assert.ok(html.includes('data-tab="tool"'), '缺少 开源与工具 Tab');
    assert.strictEqual(html.includes('data-tab="wechat"'), false, '微信QQ不分家，严禁残留 data-tab="wechat"');
    assert.strictEqual(html.includes('data-tab="qq"'), false, '微信QQ不分家，严禁残留 data-tab="qq"');

    // 验证彻底移除“进入独立工作台 ↗”按钮
    assert.strictEqual(
      html.includes('进入独立工作台'),
      false,
      'index.html 中依然残留“进入独立工作台”按钮！'
    );
  });

  // ---------------------------------------------------------
  // Gate 2: CSS 样式收敛与独立工作台冗余清除审查 (chat-pulse.css)
  // ---------------------------------------------------------
  runTest('Gate 2: chat-pulse.css 彻底删除独立工作台双栏与大尺寸冗余，建立统一卡片契约样式', () => {
    const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'css', 'components', 'chat-pulse.css'), 'utf8');

    // 严禁残留旧工作台样式
    assert.strictEqual(css.includes('.chat-pulse-hub-card'), false, 'CSS 中残留 .chat-pulse-hub-card！');
    assert.strictEqual(css.includes('.chat-hub-header'), false, 'CSS 中残留 .chat-hub-header！');
    assert.strictEqual(css.includes('.chat-region-card'), false, 'CSS 中残留 .chat-region-card！');
    assert.strictEqual(css.includes('.action-item-card'), false, 'CSS 中残留异构 .action-item-card！');
    assert.strictEqual(css.includes('.qq-cluster-card'), false, 'CSS 中残留异构 .qq-cluster-card！');

    // 必须具备统一卡片契约
    assert.ok(css.includes('.chat-pulse-item'), '缺少统一卡片类名 .chat-pulse-item');
    assert.ok(css.includes('.item-header-row'), '缺少 .item-header-row');
    assert.ok(css.includes('.item-source-badge'), '缺少 .item-source-badge');
    assert.ok(css.includes('.item-type-badge'), '缺少 .item-type-badge');
    assert.ok(css.includes('.item-facts-body'), '缺少 .item-facts-body');
    assert.ok(css.includes('.item-context-drawer'), '缺少 .item-context-drawer');
    assert.ok(css.includes('.item-actions-row'), '缺少 .item-actions-row');
  });

  // ---------------------------------------------------------
  // Gate 3: 前端控制器与导航联动审查 (chat-pulse.js & app.js)
  // ---------------------------------------------------------
  runTest('Gate 3: chat-pulse.js 瘦身至紧凑优雅控制器，app.js 阻断 chat 独立路由，且待办与微记契约合规', () => {
    const js = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'chat-pulse.js'), 'utf8');
    const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');

    // 代码量控制在合理现代水准（旧版 >1200 行，现应 < 600 行）
    const lineCount = js.split('\n').length;
    assert.ok(lineCount < 600, `chat-pulse.js 依然过于臃肿 (${lineCount} 行)，应 < 600 行！`);

    // 刚性 AST 语法编译校验 (彻底杜绝 SyntaxError 逃逸)
    assert.doesNotThrow(() => {
      new vm.Script(js);
    }, 'public/js/chat-pulse.js 必须具备合法 JavaScript 语法，严禁 SyntaxError 逃逸！');

    // 包含核心交互函数
    assert.ok(js.includes('handleConvertToTodo'), '缺少 handleConvertToTodo');
    assert.ok(js.includes('handleConvertToMemo'), '缺少 handleConvertToMemo');
    assert.ok(js.includes('normalizeData'), '缺少 normalizeData 前端兼容适配函数');

    // 契约合规检查：content_md 与小写优先级
    assert.ok(js.includes('content_md:'), 'handleConvertToTodo 必须使用 content_md 字段');
    assert.strictEqual(js.includes('notes: notesText'), false, 'handleConvertToTodo 严禁使用过时的 notes 字段');
    assert.ok(js.includes("'p0'") && js.includes("'p1'") && js.includes("'p2'"), '待办优先级必须映射为小写 p0/p1/p2');

    // 闪念规范与防发明标签检查
    assert.ok(js.includes("category: '知识 / 技术'"), 'handleConvertToMemo 缺少 category: 知识 / 技术');
    assert.ok(js.includes("provenance: 'ai'"), 'handleConvertToMemo 缺少 provenance: ai');
    assert.ok(js.includes('tags: []'), '严格执行 AGENTS.md 9.4 铁律，AI 入库严禁发明标签 tags: []');

    // app.js 中切换到 chat 时重定向至 monitor
    assert.ok(appJs.includes("switchView('monitor')"), 'app.js 中缺少向 monitor 的平滑重定向');
  });

  // ---------------------------------------------------------
  // Gate 4: normalizeChatIntel 新格式契约合规性测试
  // ---------------------------------------------------------
  runTest('Gate 4: normalizeChatIntel 解析全新统一格式并补齐全部 11 个一等公民字段', () => {
    const newFormatInput = {
      summary: '今日微信与QQ社群技术态势总体活跃，重点围绕UE5 PuerTS与WatchAlert告警优化。',
      items: [
        {
          id: 'cp_1',
          source: 'wechat',
          channel: 'WatchAlert监控群',
          type: 'action',
          title: '修复告警列表虚拟滚动抖动',
          facts: ['定位在虚拟滚动索引计算溢出', '明天上午打补丁解决'],
          quote: '李工：虚拟滚动那个抖动明天上午打个补丁',
          links_or_tools: ['WatchAlert v1.3'],
          action_meta: {
            assignee: '李工',
            deadline: '明天上午',
            priority: 'high'
          },
          raw_context: ['李工：虚拟滚动那个抖动明天上午打个补丁'],
          time: '10:15'
        },
        {
          id: 'cp_2',
          source: 'qq',
          channel: 'puerts官方群(UE)',
          type: 'tool',
          title: '推荐开源 TypeScript 绑定生成器',
          facts: ['支持 UE5.4 反射自动化导出，提升 30% 构建效率'],
          quote: '',
          links_or_tools: ['https://github.com/Tencent/puerts'],
          action_meta: null,
          raw_context: [],
          time: '11:00'
        }
      ],
      channels: {
        wechat: { status: 'online', port: 5031 },
        qq: { status: 'online', port: 36099 }
      },
      meta: {
        wechatCount: 15,
        qqCount: 42,
        lastSynthesizedAt: '2026-10-24T10:15:00.000Z'
      }
    };

    const result = normalizeChatIntel(newFormatInput);

    assert.strictEqual(result.summary, newFormatInput.summary);
    assert.strictEqual(Array.isArray(result.items), true);
    assert.strictEqual(result.items.length, 2);

    const item1 = result.items[0];
    assert.strictEqual(item1.id, 'cp_1');
    assert.strictEqual(item1.source, 'wechat');
    assert.strictEqual(item1.channel, 'WatchAlert监控群');
    assert.strictEqual(item1.type, 'action');
    assert.strictEqual(item1.title, '修复告警列表虚拟滚动抖动');
    assert.deepStrictEqual(item1.facts, ['定位在虚拟滚动索引计算溢出', '明天上午打补丁解决']);
    assert.strictEqual(item1.quote, '李工：虚拟滚动那个抖动明天上午打个补丁');
    assert.deepStrictEqual(item1.links_or_tools, ['WatchAlert v1.3']);
    assert.strictEqual(item1.action_meta.assignee, '李工');
    assert.strictEqual(item1.action_meta.priority, 'high');
    assert.strictEqual(item1.time, '10:15');

    const item2 = result.items[1];
    assert.strictEqual(item2.id, 'cp_2');
    assert.strictEqual(item2.source, 'qq');
    assert.strictEqual(item2.type, 'tool');
    assert.strictEqual(item2.action_meta, null);
    assert.deepStrictEqual(item2.links_or_tools, ['https://github.com/Tencent/puerts']);
  });

  // ---------------------------------------------------------
  // Gate 5: normalizeChatIntel 旧快照平滑无损向后兼容测试
  // ---------------------------------------------------------
  runTest('Gate 5: normalizeChatIntel 将旧版 6 类异构快照平滑无损升格为统一 items 列表', () => {
    const legacySnapshot = {
      id: 'cps_legacy_123',
      last_synthesized_at: '2026-10-24T09:00:00.000Z',
      channels: {
        wechat: { status: 'online', port: 5031 },
        qq: { status: 'offline', port: 36099 }
      },
      intel: {
        summary: '旧版双通道研判快照',
        wechat_pulse: {
          action_items: [
            {
              id: 'old_act_1',
              title: '优化 NoteGen 导出格式',
              sender: '张三',
              session: 'NoteGen核心组',
              deadline: '本周五',
              priority: 'high',
              raw_text: '张三：本周五前完成导出优化'
            }
          ],
          key_notices: [
            {
              title: '微信群规则更新',
              detail: '严禁发送非技术广告',
              time: '08:30',
              source: '运维通知'
            }
          ],
          highlights: [
            {
              session: 'AI创作群',
              topic: 'SDXL ControlNet 实践',
              summary: '群友分享了新模型在游戏立绘的落地'
            }
          ]
        },
        qq_clusters: [
          {
            topic: 'UE5 渲染管线卡顿优化',
            group: 'UE开发者联盟',
            heat: 'high',
            summary: '深度剖析 Lumen 开启后的帧率骤降',
            consensus: '建议降级软光追或采用缓存方案',
            key_quote: '某群友：Lumen 软光追开销比想象小',
            tools_or_links: ['UE5', 'Lumen']
          }
        ],
        qq_qa: [
          {
            question: '编译报错 LNK2019 怎么解决',
            group: 'C++极客群',
            solution: '缺少对应的模块依赖，需在 Build.cs 中添加',
            tags: ['C++', 'LinkError']
          }
        ],
        qq_tools_radar: [
          {
            name: 'RenderDoc',
            group: '图形开发群',
            description: '强力的 GPU 抓帧诊断工具',
            category: 'GameDev'
          }
        ],
        stats: {
          wechat_msg_count: 50,
          qq_msg_count: 120,
          action_items_count: 1
        }
      }
    };

    const result = normalizeChatIntel(legacySnapshot);

    assert.strictEqual(result.summary, '旧版双通道研判快照');
    assert.strictEqual(Array.isArray(result.items), true);
    assert.strictEqual(result.items.length, 6);

    // 验证 action_items 映射
    const actionItem = result.items.find(it => it.type === 'action');
    assert.ok(actionItem);
    assert.strictEqual(actionItem.source, 'wechat');
    assert.strictEqual(actionItem.title, '优化 NoteGen 导出格式');
    assert.strictEqual(actionItem.action_meta.assignee, '张三');
    assert.strictEqual(actionItem.action_meta.deadline, '本周五');
    assert.strictEqual(actionItem.action_meta.priority, 'high');

    // 验证 key_notices 映射
    const noticeItem = result.items.find(it => it.type === 'notice');
    assert.ok(noticeItem);
    assert.strictEqual(noticeItem.source, 'wechat');
    assert.strictEqual(noticeItem.title, '微信群规则更新');
    assert.deepStrictEqual(noticeItem.facts, ['严禁发送非技术广告']);

    // 验证 qq_clusters 映射
    const clusterItem = result.items.find(it => it.type === 'discussion' && it.source === 'qq');
    assert.ok(clusterItem);
    assert.strictEqual(clusterItem.channel, 'UE开发者联盟');
    assert.strictEqual(clusterItem.quote, '某群友：Lumen 软光追开销比想象小');
    assert.deepStrictEqual(clusterItem.links_or_tools, ['UE5', 'Lumen']);

    // 验证 qq_qa 映射
    const qaItem = result.items.find(it => it.type === 'troubleshooting');
    assert.ok(qaItem);
    assert.strictEqual(qaItem.source, 'qq');
    assert.strictEqual(qaItem.title, '排查: 编译报错 LNK2019 怎么解决');
    assert.deepStrictEqual(qaItem.links_or_tools, ['C++', 'LinkError']);

    // 验证 qq_tools_radar 映射
    const toolItem = result.items.find(it => it.type === 'tool');
    assert.ok(toolItem);
    assert.strictEqual(toolItem.source, 'qq');
    assert.strictEqual(toolItem.title, '工具: RenderDoc');
    assert.deepStrictEqual(toolItem.links_or_tools, ['RenderDoc']);

    // 验证 meta 正确注入
    assert.strictEqual(result.meta.wechatCount, 50);
    assert.strictEqual(result.meta.qqCount, 120);
  });

  // ---------------------------------------------------------
  // Gate 6: 空态与极端破坏性边界容错测试
  // ---------------------------------------------------------
  runTest('Gate 6: normalizeChatIntel 空态输入与 null/undefined 极端破坏性边界安全防护', () => {
    const emptyRes = normalizeChatIntel(null);
    assert.strictEqual(typeof emptyRes.summary, 'string');
    assert.deepStrictEqual(emptyRes.items, []);
    assert.strictEqual(emptyRes.channels.wechat.status, 'offline');
    assert.strictEqual(emptyRes.channels.qq.status, 'offline');
    assert.strictEqual(emptyRes.meta.wechatCount, 0);
    assert.strictEqual(emptyRes.meta.qqCount, 0);

    // 注入 null、undefined、非对象等破坏性元素
    const brokenRes = normalizeChatIntel({
      items: [null, undefined, 'bad_string', 12345, { title: '测试残缺项' }, false]
    });
    // 应该只保留 1 个合法的 object
    assert.strictEqual(brokenRes.items.length, 1);
    const it = brokenRes.items[0];
    assert.ok(it.id);
    assert.strictEqual(it.type, 'discussion');
    assert.deepStrictEqual(it.facts, []);
    assert.strictEqual(it.quote, '');
    assert.deepStrictEqual(it.links_or_tools, []);
    assert.deepStrictEqual(it.raw_context, []);
  });

  // ---------------------------------------------------------
  // Gate 7: API 路由集成与返回格式测试 (防假通过)
  // ---------------------------------------------------------
  await runAsyncTest('Gate 7: getLatestChatIntel 导出函数返回符合 SPEC-2026-CP-UNIFIED 的标准对象，严格校验实证 items', async () => {
    const { getLatestChatIntel } = await import('../services/chat_pulse.js');
    const data = await getLatestChatIntel();

    assert.ok(data);
    assert.strictEqual(typeof data.summary, 'string');
    assert.strictEqual(Array.isArray(data.items), true);
    assert.ok(data.channels);
    assert.ok(data.meta);
    assert.strictEqual(typeof data.meta.wechatCount, 'number');
    assert.strictEqual(typeof data.meta.qqCount, 'number');
    assert.strictEqual(typeof data.meta.lastSynthesizedAt, 'string');

    // 强化非空校验，杜绝空循环假通过
    assert.ok(data.items.length > 0, 'data.items 必须包含有效条目，防止空循环假通过！');

    // 验证每个 item 满足必须具备的全部核心字段
    for (const item of data.items) {
      assert.ok(item.id, 'item 必须包含 id');
      assert.ok(['wechat', 'qq'].includes(item.source), `item.source 必须为 wechat 或 qq，实际: ${item.source}`);
      assert.ok(item.channel, 'item 必须包含 channel');
      assert.ok(['action', 'tool', 'troubleshooting', 'discussion', 'notice'].includes(item.type), `item.type 非法: ${item.type}`);
      assert.ok(typeof item.title === 'string' && item.title.length > 0, 'item 必须包含有效 title');
      assert.strictEqual(Array.isArray(item.facts), true, 'item.facts 必须为数组');
      assert.strictEqual(typeof item.quote, 'string', 'item.quote 必须为字符串');
      assert.strictEqual(Array.isArray(item.links_or_tools), true, 'item.links_or_tools 必须为数组');
      assert.strictEqual(Array.isArray(item.raw_context), true, 'item.raw_context 必须为数组');
    }
  });

  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`🎉 Chat Pulse Test Results: ${passedTests}/${totalTests} Passed`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  if (passedTests !== totalTests) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
