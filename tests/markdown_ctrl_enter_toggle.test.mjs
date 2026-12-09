import fs from 'fs';
import path from 'path';
import assert from 'assert';
import vm from 'vm';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.join(__dirname, '..');

// Load PulseUtils from public/js/utils.js via VM browser environment simulation
const utilsCode = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'utils.js'), 'utf8');
const fakeWindow = {};
class MockEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = !!init.bubbles;
  }
}
vm.runInNewContext(utilsCode, {
  window: fakeWindow,
  console,
  setTimeout,
  clearTimeout,
  Event: MockEvent
});
const PulseUtils = fakeWindow.PulseUtils;

console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log('🧪 Starting Markdown Editor Ctrl+Enter Toggle Test Suite (V2)');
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
    if (err.stack) {
      console.error(`   ${err.stack.split('\n')[1]}`);
    }
  }
}

function createMockTextarea(initialValue, selStart = 0, selEnd = 0, opts = {}) {
  return {
    value: initialValue,
    selectionStart: selStart,
    selectionEnd: selEnd,
    readOnly: !!opts.readOnly,
    disabled: !!opts.disabled,
    dispatchedEvents: [],
    dispatchEvent(evt) {
      this.dispatchedEvents.push(evt);
    }
  };
}

// =========================================================
// GATE 1: cycleMarkdownTaskStatus 状态机算法与闭环测试
// =========================================================

runTest('G1.1: 普通文本首次触发 -> 转换为 todo 未完成 (- [ ])', () => {
  const result = PulseUtils.cycleMarkdownTaskStatus('架构设计评审');
  assert.strictEqual(result, '- [ ] 架构设计评审');
});

runTest('G1.2: 完整 3-态无缝闭环 (普通文本 -> 未完成 -> 已完成 -> 无序列表 -> 未完成)', () => {
  const s0 = '执行单元测试';
  const s1 = PulseUtils.cycleMarkdownTaskStatus(s0);
  assert.strictEqual(s1, '- [ ] 执行单元测试', '第1步应为 todo未完成');

  const s2 = PulseUtils.cycleMarkdownTaskStatus(s1);
  assert.strictEqual(s2, '- [x] 执行单元测试', '第2步应为 todo已完成');

  const s3 = PulseUtils.cycleMarkdownTaskStatus(s2);
  assert.strictEqual(s3, '- 执行单元测试', '第3步应为 无序列表');

  const s4 = PulseUtils.cycleMarkdownTaskStatus(s3);
  assert.strictEqual(s4, '- [ ] 执行单元测试', '第4步应回到 todo未完成');

  const s5 = PulseUtils.cycleMarkdownTaskStatus(s4);
  assert.strictEqual(s5, '- [x] 执行单元测试', '第5步应继续进入 todo已完成');
});

runTest('G1.3: 大写 - [X] 正常转换为无序列表', () => {
  const result = PulseUtils.cycleMarkdownTaskStatus('- [X] 历史遗留已勾选任务');
  assert.strictEqual(result, '- 历史遗留已勾选任务');
});

runTest('G1.4: 其他 todo 状态 (- [-] 和 - [/]) 正常流转至 todo已完成', () => {
  const r1 = PulseUtils.cycleMarkdownTaskStatus('- [-] 已废弃的任务');
  assert.strictEqual(r1, '- [x] 已废弃的任务');

  const r2 = PulseUtils.cycleMarkdownTaskStatus('- [/] 进行中的任务');
  assert.strictEqual(r2, '- [x] 进行中的任务');
});

runTest('G1.5: 各种形式无序列表 (* 和 +) 正常转换为 todo未完成', () => {
  const r1 = PulseUtils.cycleMarkdownTaskStatus('* 星号列表项');
  assert.strictEqual(r1, '- [ ] 星号列表项');

  const r2 = PulseUtils.cycleMarkdownTaskStatus('+ 加号列表项');
  assert.strictEqual(r2, '- [ ] 加号列表项');
});

runTest('G1.6: 有序列表 (1. xxx 和 2) xxx) 正常转换为 todo未完成', () => {
  const r1 = PulseUtils.cycleMarkdownTaskStatus('1. 第一步骤');
  assert.strictEqual(r1, '- [ ] 第一步骤');

  const r2 = PulseUtils.cycleMarkdownTaskStatus('12) 第十二步骤');
  assert.strictEqual(r2, '- [ ] 第十二步骤');
});

runTest('G1.7: 缩进层级在所有 3-态中严格保持 (2格与4格缩进)', () => {
  const indent2 = '  子任务项';
  const c1 = PulseUtils.cycleMarkdownTaskStatus(indent2);
  assert.strictEqual(c1, '  - [ ] 子任务项');

  const c2 = PulseUtils.cycleMarkdownTaskStatus(c1);
  assert.strictEqual(c2, '  - [x] 子任务项');

  const c3 = PulseUtils.cycleMarkdownTaskStatus(c2);
  assert.strictEqual(c3, '  - 子任务项');

  const c4 = PulseUtils.cycleMarkdownTaskStatus(c3);
  assert.strictEqual(c4, '  - [ ] 子任务项');

  const indent4 = '    四格深度缩进';
  const d1 = PulseUtils.cycleMarkdownTaskStatus(indent4);
  assert.strictEqual(d1, '    - [ ] 四格深度缩进');
});

runTest('G1.8: 空行流转保持闭环且保留必要空格便于输入', () => {
  const e0 = '';
  const e1 = PulseUtils.cycleMarkdownTaskStatus(e0);
  assert.strictEqual(e1, '- [ ] ');

  const e2 = PulseUtils.cycleMarkdownTaskStatus(e1);
  assert.strictEqual(e2, '- [x] ');

  const e3 = PulseUtils.cycleMarkdownTaskStatus(e2);
  assert.strictEqual(e3, '- ');

  const e4 = PulseUtils.cycleMarkdownTaskStatus(e3);
  assert.strictEqual(e4, '- [ ] ');
});

runTest('G1.9: Markdown 超链接 (- [Link](url)) 正常转换为 - [ ] [Link](url) 且完整 3-态循环，绝无重复前缀污染', () => {
  const link0 = '- [Vue 官网](https://vuejs.org)';
  const link1 = PulseUtils.cycleMarkdownTaskStatus(link0);
  assert.strictEqual(link1, '- [ ] [Vue 官网](https://vuejs.org)', '第1次转换应为 todo 未完成');

  const link2 = PulseUtils.cycleMarkdownTaskStatus(link1);
  assert.strictEqual(link2, '- [x] [Vue 官网](https://vuejs.org)', '第2次转换应为 todo 已完成');

  const link3 = PulseUtils.cycleMarkdownTaskStatus(link2);
  assert.strictEqual(link3, '- [Vue 官网](https://vuejs.org)', '第3次转换应恢复为无序列表');

  const link4 = PulseUtils.cycleMarkdownTaskStatus(link3);
  assert.strictEqual(link4, '- [ ] [Vue 官网](https://vuejs.org)', '第4次转换应再次进入 todo 未完成，无前缀堆叠');
});

runTest('G1.10: 带有方括号的常规列表项 (- [WIP] task) 正常转换为 - [ ] [WIP] task 且完整 3-态循环', () => {
  const wip0 = '- [WIP] 核心推演任务';
  const wip1 = PulseUtils.cycleMarkdownTaskStatus(wip0);
  assert.strictEqual(wip1, '- [ ] [WIP] 核心推演任务', '方括号标签列表项应正常进入 todo 未完成');

  const wip2 = PulseUtils.cycleMarkdownTaskStatus(wip1);
  assert.strictEqual(wip2, '- [x] [WIP] 核心推演任务', '应进入 todo 已完成');

  const wip3 = PulseUtils.cycleMarkdownTaskStatus(wip2);
  assert.strictEqual(wip3, '- [WIP] 核心推演任务', '应恢复为列表项');
});

// =========================================================
// GATE 2: toggleTextareaTaskStatus 选区、位移与只读防御测试
// =========================================================

runTest('G2.1: 单行光标处于末尾时，切换后光标自适应位移且可连续触发', () => {
  const textarea = createMockTextarea('核心目标', 4, 4);

  // 1st trigger: '核心目标' -> '- [ ] 核心目标' (delta = +6)
  PulseUtils.toggleTextareaTaskStatus(textarea);
  assert.strictEqual(textarea.value, '- [ ] 核心目标');
  assert.strictEqual(textarea.selectionStart, 10);
  assert.strictEqual(textarea.selectionEnd, 10);
  assert.strictEqual(textarea.dispatchedEvents.length, 1);
  assert.strictEqual(textarea.dispatchedEvents[0].type, 'input');

  // 2nd trigger: '- [ ] 核心目标' -> '- [x] 核心目标' (delta = 0)
  PulseUtils.toggleTextareaTaskStatus(textarea);
  assert.strictEqual(textarea.value, '- [x] 核心目标');
  assert.strictEqual(textarea.selectionStart, 10);
  assert.strictEqual(textarea.selectionEnd, 10);

  // 3rd trigger: '- [x] 核心目标' -> '- 核心目标' (delta = -4)
  PulseUtils.toggleTextareaTaskStatus(textarea);
  assert.strictEqual(textarea.value, '- 核心目标');
  assert.strictEqual(textarea.selectionStart, 6);
  assert.strictEqual(textarea.selectionEnd, 6);

  // 4th trigger: '- 核心目标' -> '- [ ] 核心目标' (delta = +4)
  PulseUtils.toggleTextareaTaskStatus(textarea);
  assert.strictEqual(textarea.value, '- [ ] 核心目标');
  assert.strictEqual(textarea.selectionStart, 10);
  assert.strictEqual(textarea.selectionEnd, 10);
});

runTest('G2.2: 多行选区批量流转，全部行均同步进入下一状态并保持选区覆盖', () => {
  const initial = '第一项\n第二项\n第三项';
  const textarea = createMockTextarea(initial, 0, initial.length);

  PulseUtils.toggleTextareaTaskStatus(textarea);
  assert.strictEqual(textarea.value, '- [ ] 第一项\n- [ ] 第二项\n- [ ] 第三项');
  assert.strictEqual(textarea.selectionStart, 0);
  assert.strictEqual(textarea.selectionEnd, textarea.value.length);

  // 再次触发批量已完成
  PulseUtils.toggleTextareaTaskStatus(textarea);
  assert.strictEqual(textarea.value, '- [x] 第一项\n- [x] 第二项\n- [x] 第三项');
  assert.strictEqual(textarea.selectionStart, 0);
  assert.strictEqual(textarea.selectionEnd, textarea.value.length);

  // 再次触发批量无序列表
  PulseUtils.toggleTextareaTaskStatus(textarea);
  assert.strictEqual(textarea.value, '- 第一项\n- 第二项\n- 第三项');
  assert.strictEqual(textarea.selectionStart, 0);
  assert.strictEqual(textarea.selectionEnd, textarea.value.length);
});

runTest('G2.3: 跨行部分选中仅影响相交行，严禁越界修改未选中的前后行', () => {
  const content = '顶部无关段落\n待处理1\n待处理2\n底部无关段落';
  // 仅选中 待处理1 和 待处理2 的局部字符
  const start = content.indexOf('处理1');
  const end = content.indexOf('处理2') + 3;
  const textarea = createMockTextarea(content, start, end);

  PulseUtils.toggleTextareaTaskStatus(textarea);
  const lines = textarea.value.split('\n');
  assert.strictEqual(lines[0], '顶部无关段落', '第1行绝不应被修改');
  assert.strictEqual(lines[1], '- [ ] 待处理1', '第2行应转换为 todo未完成');
  assert.strictEqual(lines[2], '- [ ] 待处理2', '第3行应转换为 todo未完成');
  assert.strictEqual(lines[3], '底部无关段落', '第4行绝不应被修改');
});

runTest('G2.4: 只读与禁用防御：textarea 为 readOnly 或 disabled 时严禁修改内容', () => {
  const roTextarea = createMockTextarea('只读文本', 0, 0, { readOnly: true });
  const roResult = PulseUtils.toggleTextareaTaskStatus(roTextarea);
  assert.strictEqual(roResult, false, '只读输入框应直接返回 false');
  assert.strictEqual(roTextarea.value, '只读文本', '只读文本严禁被篡改');

  const disTextarea = createMockTextarea('禁用文本', 0, 0, { disabled: true });
  const disResult = PulseUtils.toggleTextareaTaskStatus(disTextarea);
  assert.strictEqual(disResult, false, '禁用输入框应直接返回 false');
  assert.strictEqual(disTextarea.value, '禁用文本', '禁用文本严禁被篡改');
});

// =========================================================
// GATE 3: 静态代码与架构契约断言 (SSOT & Decoupling)
// =========================================================

runTest('G3.1: public/js/utils.js 暴露 SSOT 核心函数且支持模块化', () => {
  assert.strictEqual(typeof PulseUtils.cycleMarkdownTaskStatus, 'function');
  assert.strictEqual(typeof PulseUtils.toggleTextareaTaskStatus, 'function');
  assert.strictEqual(typeof PulseUtils.bindMarkdownEditorKeys, 'function');
});

runTest('G3.2: public/js/todos.js 解耦：移除冗余实现，委托至 PulseUtils.bindMarkdownEditorKeys', () => {
  const todosCode = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'todos.js'), 'utf8');
  assert.ok(todosCode.includes('PulseUtils.bindMarkdownEditorKeys'), 'todos.js 应调用 PulseUtils.bindMarkdownEditorKeys');
  assert.ok(todosCode.includes("(e.key === 's' || e.key === 'S') && (e.ctrlKey || e.metaKey)"), '待办卡片保存应使用 Ctrl+S / Cmd+S');
  assert.ok(todosCode.includes('Ctrl+Enter 切换待办/列表 · Ctrl+S 保存'), '待办编辑面板提示文案应说明快捷键');
});

runTest('G3.3: public/index.html 提示文案与发布器 placeholder 已同步更新', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.ok(html.includes('Ctrl+Enter 切换待办/列表 · Ctrl+S 提交详情'), '首页待办创建器应说明 Ctrl+Enter 切换待办/列表 · Ctrl+S 提交详情');
  assert.ok(html.includes('Ctrl+Enter 切换待办/列表，Ctrl+S 快捷发布'), '首页 Memos 发布框应更新 placeholder');
});

runTest('G3.4: public/js/cm6-live-preview.js 包含只读防御与末尾行边界处理，并导出命令', () => {
  const cm6Code = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'cm6-live-preview.js'), 'utf8');
  assert.ok(cm6Code.includes('function toggleTaskStatusCommand(view)'), 'cm6-live-preview.js 应实现 toggleTaskStatusCommand');
  assert.ok(cm6Code.includes('view.state.readOnly'), 'toggleTaskStatusCommand 应具备只读防御');
  assert.ok(cm6Code.includes('range.to === endLine.from'), 'toggleTaskStatusCommand 应具备末尾行边界回退处理');
  assert.ok(cm6Code.includes('toggleTaskStatusCommand'), 'cm6-live-preview.js 返回对象中应包含 toggleTaskStatusCommand');
});

runTest('G3.5: public/js/directions.js 彻底清理冗余代码 (DRY SSOT) 并注册 Mod-Enter', () => {
  const dirCode = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'directions.js'), 'utf8');
  assert.ok(dirCode.includes("key: 'Mod-Enter'"), 'directions.js cm.keymap 应注册 Mod-Enter');
  assert.ok(dirCode.includes('toggleTaskStatusCommand'), 'directions.js 应调用 toggleTaskStatusCommand');
  assert.ok(dirCode.includes('bindMarkdownEditorKeys(editor)'), 'directions.js bindEditorKeyErgonomics 应委托 bindMarkdownEditorKeys');
  assert.strictEqual(dirCode.includes('// Checklist `- [ ] `'), false, 'directions.js 严禁保留手工重复的 Checklist 续写逻辑');
});

runTest('G3.6: public/js/memos/card.js 绑定 bindMarkdownEditorKeys 并支持 Ctrl+S 保存', () => {
  const cardCode = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'memos', 'card.js'), 'utf8');
  assert.ok(cardCode.includes('bindMarkdownEditorKeys(textarea)'), 'memos/card.js 应绑定 bindMarkdownEditorKeys');
  assert.ok(cardCode.includes("(e.key === 's' || e.key === 'S')"), 'memos/card.js 应使用 Ctrl+S 保存');
  assert.ok(cardCode.includes('Ctrl+Enter 切换待办/列表 · Ctrl+S 保存'), 'memos/card.js 应更新操作提示');
});

runTest('G3.7: public/js/memos/composer.js 顶部主发布器绑定 bindMarkdownEditorKeys 且使用 Ctrl+S 发布', () => {
  const compCode = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'memos', 'composer.js'), 'utf8');
  assert.ok(compCode.includes('bindMarkdownEditorKeys(els.contentInput)'), 'composer.js 应绑定 bindMarkdownEditorKeys');
  assert.ok(compCode.includes("(e.key === 's' || e.key === 'S')"), 'composer.js 发布快捷键应重塑为 Ctrl+S / Cmd+S');
  assert.strictEqual(compCode.includes("// Ctrl + Enter to Publish"), false, 'composer.js 严禁继续使用 Ctrl+Enter 发布');
});

// =========================================================
// 总结报告
// =========================================================
console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log(`📊 测试汇总: 总计 ${totalTests} 项 | 通过 ${passedTests} 项 | 失败 ${totalTests - passedTests} 项`);
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

if (totalTests === passedTests) {
  console.log('🎉 所有 Markdown 编辑器快捷键重塑门禁 100% 通过！\n');
  process.exit(0);
} else {
  console.error('💥 存在未通过门禁，请检查！\n');
  process.exit(1);
}
