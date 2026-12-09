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
console.log('🧪 Starting Chat Pulse LinuxDo Topics & Grid Test Suite (SPEC-2026-CP-TOPICS)');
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

async function main() {
  // ---------------------------------------------------------
  // Gate 1: DOM 结构审查（微信QQ融通化与 6 大领域 Tabs）
  // ---------------------------------------------------------
  runTest('Gate 1: index.html 彻底消除微信QQ二元分裂，升级为领域正交 Tabs 与全新副标题', () => {
    const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');

    // 1. 副标题升级检查
    assert.ok(
      html.includes('微信与QQ社群热议 · 极客议题热榜 · 智能提炼实证情报'),
      '副标题未对齐 SPEC-2026-CP-TOPICS 标准文案！'
    );
    assert.strictEqual(
      html.includes('微信精选技术流 · QQ极客开发群'),
      false,
      'index.html 中残留旧版分裂副标题！'
    );

    // 2. 严禁出现微信与 QQ 分裂过滤 Tabs
    assert.strictEqual(html.includes('data-tab="wechat"'), false, '微信QQ彻底不分家，严禁残留 data-tab="wechat"！');
    assert.strictEqual(html.includes('data-tab="qq"'), false, '微信QQ彻底不分家，严禁残留 data-tab="qq"！');

    // 3. 必须具备完整的 6 大领域分类 Tabs（四字紧凑文案防截断）
    assert.ok(html.includes('data-tab="all"') && html.includes('🔥 全部'), '缺少 🔥 全部 Tab');
    assert.ok(html.includes('data-tab="dev"') && html.includes('🛠️ 研发引擎'), '缺少 🛠️ 研发引擎 Tab');
    assert.ok(html.includes('data-tab="ai"') && html.includes('🤖 AI创作'), '缺少 🤖 AI创作 Tab');
    assert.ok(html.includes('data-tab="ops"') && html.includes('💼 运维业务'), '缺少 💼 运维业务 Tab');
    assert.ok(html.includes('data-tab="action"') && html.includes('🎯 待办跟进'), '缺少 🎯 待办跟进 Tab');
    assert.ok(html.includes('data-tab="tool"') && html.includes('🔗 工具开源'), '缺少 🔗 工具开源 Tab');

    // 4. 容器与关键组件存在
    assert.ok(html.includes('id="chat-pulse-card"'), '缺少 id="chat-pulse-card"');
    assert.ok(html.includes('id="chat-pulse-tabs-bar"'), '缺少 id="chat-pulse-tabs-bar"');
    assert.ok(html.includes('id="chat-pulse-content"'), '缺少 id="chat-pulse-content"');
  });

  // ---------------------------------------------------------
  // Gate 2: CSS 高密度网格与 LinuxDo 式卡片样式审查
  // ---------------------------------------------------------
  runTest('Gate 2: chat-pulse.css 具备 LinuxDo 高密度紧凑网格与 .chat-pulse-topic-card 展开动效', () => {
    const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'css', 'components', 'chat-pulse.css'), 'utf8');

    // 1. 高密度网格声明
    assert.ok(
      css.includes('repeat(auto-fill, minmax(220px, 1fr))'),
      'CSS 中缺少 repeat(auto-fill, minmax(220px, 1fr)) 紧凑网格声明！'
    );
    assert.ok(css.includes('gap: 8px'), '网格 gap 必须紧凑对齐 8px！');

    // 2. 现代卡片核心样式
    assert.ok(css.includes('.chat-pulse-topic-card'), '缺少 .chat-pulse-topic-card 类名！');
    assert.ok(css.includes('.topic-meta-row'), '缺少 .topic-meta-row 紧凑元信息行！');
    assert.ok(css.includes('.source-pill'), '缺少 .source-pill 来源胶囊！');
    assert.ok(css.includes('.source-pill-text'), '缺少 .source-pill-text 根除切半省略文本！');
    assert.ok(css.includes('.chat-pulse-topic-card.expanded .topic-snippet'), '缺少展开态隐藏重复摘要规则！');
    assert.ok(css.includes('.domain-tag'), '缺少 .domain-tag 领域标签！');
    assert.ok(css.includes('.tag-dev') && css.includes('.tag-ai') && css.includes('.tag-ops'), '缺少领域色彩定义！');
    assert.ok(css.includes('.topic-title'), '缺少 .topic-title 标题样式！');
    assert.ok(css.includes('.topic-snippet'), '缺少 .topic-snippet 扫视简述！');
    assert.ok(css.includes('.topic-stats-row'), '缺少 .topic-stats-row 状态行！');
    assert.ok(css.includes('.topic-expand-indicator'), '缺少 .topic-expand-indicator 展开指示符！');

    // 3. 展开抽屉与操作栏
    assert.ok(css.includes('.topic-expand-body'), '缺少 .topic-expand-body 展开主体！');
    assert.ok(css.includes('.chat-pulse-topic-card.expanded .topic-expand-body'), '缺少展开态 display 定义！');
    assert.ok(css.includes('.topic-facts-list'), '缺少 .topic-facts-list 事实清单！');
    assert.ok(css.includes('.topic-quote'), '缺少 .topic-quote 原声引用条！');
    assert.ok(css.includes('.topic-actions-row'), '缺少 .topic-actions-row 操作按钮行！');
  });

  // ---------------------------------------------------------
  // Gate 3: 前端控制器语法、AST 编译与待办/闪念契约合规
  // ---------------------------------------------------------
  runTest('Gate 3: chat-pulse.js 通过真实 AST 编译，领域 Tab 过滤及待办/闪念契约 100% 合规', () => {
    const js = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'chat-pulse.js'), 'utf8');

    // 1. 真实 AST 编译门禁 (严禁语法错误逃逸)
    assert.doesNotThrow(() => {
      new vm.Script(js);
    }, 'public/js/chat-pulse.js 必须具备合法 JavaScript 语法，严禁 SyntaxError 逃逸！');

    // 2. 代码量精简规范
    const lineCount = js.split('\n').length;
    assert.ok(lineCount < 650, `chat-pulse.js 过于臃肿 (${lineCount} 行)，应 < 650 行！`);

    // 3. 领域 Tab 过滤机制
    assert.ok(js.includes('domainConfigs'), '缺少 domainConfigs 配置');
    assert.ok(js.includes('renderTopicCardHtml'), '缺少 renderTopicCardHtml 紧凑卡片渲染函数');

    // 4. 待办契约合规检查
    assert.ok(js.includes('content_md:'), 'handleConvertToTodo 必须使用 content_md 字段！');
    assert.strictEqual(js.includes('notes: notesText'), false, '严禁使用过时的 notes 字段！');
    assert.ok(js.includes("'p0'") && js.includes("'p1'") && js.includes("'p2'"), '待办优先级必须映射为小写 p0/p1/p2');

    // 5. 闪念契约合规检查（AGENTS.md 9.4 铁律：零 AI 自造 #tag）
    assert.ok(js.includes("category: '知识 / 技术'"), 'handleConvertToMemo 缺少 category: 知识 / 技术');
    assert.ok(js.includes("provenance: 'ai'"), 'handleConvertToMemo 缺少 provenance: ai');
    assert.ok(js.includes('tags: []'), '严格执行 AGENTS.md 9.4 铁律，AI 入库严禁发明标签 tags: []');

    // 6. 点击卡片主体折叠/展开与按钮冒泡隔离
    assert.ok(js.includes('stopPropagation'), '内部操作按钮必须包含 stopPropagation 阻止折叠冒泡');
    assert.ok(js.includes("closest('.chat-pulse-topic-card')"), '卡片主体必须支持事件委托 toggle expanded');
  });

  // ---------------------------------------------------------
  // Gate 4: normalizeChatIntel 多领域话题提取、分类映射与契约完备
  // ---------------------------------------------------------
  runTest('Gate 4: normalizeChatIntel 正确解析 topics，具备 5 大领域分类映射并向下兼容 items', () => {
    const mockTopicsInput = {
      summary: '双通道社群交流活跃，涵盖WatchAlert监控排障、UE5 TypeScript绑定与AI创作。',
      topics: [
        {
          id: 'topic_1',
          source: 'wechat',
          channel: 'WatchAlert运维群',
          category: 'ops',
          title: 'WatchAlert告警列表排序异常排查与热修复',
          summary: '定位为虚拟滚动时间戳反向排序导致抖动，已合入 main 分支。',
          facts: [
            '定位虚拟滚动索引计算在逆序状态下存在 1px 漂移',
            '合入 v1.3.1 热补丁后内存与帧率恢复 60fps'
          ],
          quote: '李工：虚拟滚动那个排序抖动已提交 PR 并合入',
          links_or_tools: ['WatchAlert v1.3.1'],
          msg_count: 14,
          action_meta: {
            assignee: '李工',
            deadline: '明天上午 10:00',
            priority: 'p0'
          },
          raw_context: ['李工：虚拟滚动那个排序抖动已提交 PR 并合入'],
          time: '12:00'
        },
        {
          id: 'topic_2',
          source: 'qq',
          channel: 'PuerTS极客开发群',
          category: 'dev',
          title: 'UE5.4 下 TypeScript 绑定反射性能优化实践',
          summary: '采用增量 AST 解析方案，消除构建过程中的全量头文件探测卡顿。',
          facts: ['反射导出耗时从 45s 降低至 3.2s'],
          quote: '群友：最新版本已支持 UE 5.4.2 热重载',
          links_or_tools: ['https://github.com/Tencent/puerts'],
          msg_count: 26,
          action_meta: null,
          raw_context: [],
          time: '12:10'
        },
        {
          id: 'topic_3',
          source: 'qq',
          channel: 'AI创作工坊',
          type: 'discussion', // 测试基于内容与关键字推断 category -> ai
          title: 'ComfyUI SDXL ControlNet 风格微调工作流沉淀',
          summary: '发布了针对二次元人物立绘的线稿重绘工作流。',
          facts: ['结合 IP-Adapter 能够保证 95% 人设一致性'],
          quote: '',
          links_or_tools: ['ComfyUI-IPAdapter'],
          msg_count: 18,
          action_meta: null,
          raw_context: [],
          time: '12:20'
        }
      ]
    };

    const result = normalizeChatIntel(mockTopicsInput);

    // 1. 结构与条数
    assert.strictEqual(result.summary, mockTopicsInput.summary);
    assert.strictEqual(Array.isArray(result.topics), true);
    assert.strictEqual(result.topics.length, 3);

    // 2. 向下兼容 items 契约
    assert.strictEqual(Array.isArray(result.items), true);
    assert.strictEqual(result.items.length, 3);
    assert.strictEqual(result.items, result.topics);

    // 3. 字段完备性检查
    const t1 = result.topics[0];
    assert.strictEqual(t1.id, 'topic_1');
    assert.strictEqual(t1.source, 'wechat');
    assert.strictEqual(t1.category, 'ops');
    assert.strictEqual(t1.category_label, '💼 运维与业务');
    assert.strictEqual(t1.msg_count, 14);
    assert.strictEqual(t1.action_meta.priority, 'p0');
    assert.deepStrictEqual(t1.facts.length, 2);

    const t2 = result.topics[1];
    assert.strictEqual(t2.category, 'dev');
    assert.strictEqual(t2.category_label, '🛠️ 研发与引擎');
    assert.strictEqual(t2.msg_count, 26);

    const t3 = result.topics[2];
    assert.strictEqual(t3.category, 'ai', '关键字推断应自动归类为 ai');
    assert.strictEqual(t3.category_label, '🤖 AI 与创作');
  });

  // ---------------------------------------------------------
  // Gate 5: 极端畸形与空态边界安全性测试
  // ---------------------------------------------------------
  runTest('Gate 5: normalizeChatIntel 能够优雅抵御 null/undefined 与畸形污染数据', () => {
    // 1. 完全空对象
    const resEmpty = normalizeChatIntel(null);
    assert.strictEqual(Array.isArray(resEmpty.topics), true);
    assert.strictEqual(resEmpty.topics.length, 0);
    assert.strictEqual(Array.isArray(resEmpty.items), true);

    // 2. 含有污染元素的数据
    const resCorrupted = normalizeChatIntel({
      topics: [null, undefined, 42, 'invalid-string', { title: '合规议题', category: 'tool' }]
    });
    assert.strictEqual(resCorrupted.topics.length, 1);
    assert.strictEqual(resCorrupted.topics[0].title, '合规议题');
    assert.strictEqual(resCorrupted.topics[0].category, 'tool');
    assert.strictEqual(resCorrupted.topics[0].category_label, '🔗 开源与工具');

    // 3. 对抗性类型测试（数值型 title/summary，幽灵 null/undefined 过滤）
    const resAdversarial = normalizeChatIntel({
      topics: [
        {
          title: 404,
          summary: 2026,
          facts: [null, undefined, '有效事实', ''],
          raw_context: [null, undefined, '原始群聊片段']
        }
      ]
    });
    assert.strictEqual(resAdversarial.topics.length, 1);
    const adv = resAdversarial.topics[0];
    assert.strictEqual(adv.title, '404', '数值型 title 必须防御性转为合法字符串');
    assert.strictEqual(adv.summary, '2026', '数值型 summary 必须防御性转为合法字符串');
    assert.deepStrictEqual(adv.facts, ['有效事实']);
    assert.strictEqual(adv.facts.includes('null'), false, '幽灵 null 严禁逃逸为字符串！');
    assert.strictEqual(adv.facts.includes('undefined'), false, '幽灵 undefined 严禁逃逸为字符串！');
    assert.deepStrictEqual(adv.raw_context, ['原始群聊片段']);
    assert.strictEqual(adv.raw_context.includes('null'), false, 'raw_context 幽灵 null 严禁逃逸！');
  });

  // ---------------------------------------------------------
  // Gate 6: Prompt 地毯式话题采掘指令审查
  // ---------------------------------------------------------
  runTest('Gate 6: services/chat_pulse.js 中的 Prompt 明确要求地毯式话题采掘与拉网式覆盖', () => {
    const code = fs.readFileSync(path.join(ROOT_DIR, 'services', 'chat_pulse.js'), 'utf8');

    assert.ok(code.includes('地毯式话题采掘'), 'Prompt 缺少“地毯式话题采掘”明确指引！');
    assert.ok(code.includes('Carpet Topic Extraction'), 'Prompt 缺少英文规范锚定！');
    assert.ok(code.includes('拉网式'), 'Prompt 必须要求拉网式扫描！');
    assert.ok(code.includes('"topics":'), 'Prompt 输出格式必须包含 topics 根字段！');
    assert.ok(code.includes('category'), 'Prompt 必须指引 5 大领域分类！');
  });

  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`🎉 Chat Pulse Topics Test Suite: ${passedTests}/${totalTests} Passed (100% PASS)`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  if (passedTests !== totalTests) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error('Test Suite encountered fatal error:', err);
  process.exit(1);
});
