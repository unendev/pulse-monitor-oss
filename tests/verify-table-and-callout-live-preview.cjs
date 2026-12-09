const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

// 1. Setup simulated browser window
const windowMock = {
  console: console,
  document: {
    documentElement: { style: {} },
    head: { appendChild: () => {} },
    body: { appendChild: () => {} },
    createElement: (tag) => ({
      tagName: tag.toUpperCase(),
      className: '',
      innerHTML: '',
      style: {},
      setAttribute: () => {},
      getAttribute: () => null,
      appendChild: () => {},
      addEventListener: () => {}
    }),
    createTextNode: (text) => ({ textContent: text })
  }
};
windowMock.window = windowMock;

const context = vm.createContext(windowMock);

// 2. Load utils.js
const utilsCode = fs.readFileSync('public/js/utils.js', 'utf8');
vm.runInContext(utilsCode, context);
assert(context.window.PulseUtils, 'PulseUtils should be mounted on window');

// 3. Load codemirror.bundle.js
const bundleCode = fs.readFileSync('public/vendor/codemirror.bundle.js', 'utf8');
vm.runInContext(bundleCode, context);
assert(context.window.CodeMirrorModule, 'CodeMirrorModule should be mounted on window');

// 4. Load cm6-live-preview.js
const previewCode = fs.readFileSync('public/js/cm6-live-preview.js', 'utf8');
vm.runInContext(previewCode, context);
assert(typeof context.window.initCM6LivePreview === 'function', 'initCM6LivePreview should be a function');

const cm = context.window.initCM6LivePreview();
assert(cm, 'cm should be initialized');

// 5. Test Markdown with Callouts and Tables
const testDoc = [
  '# 个人画像测试',
  '',
  '> [!IMPORTANT]',
  '> **画像定位契约**：严格听从人类指令沉淀一手画像。',
  '> **真理来源**：Android 手机美团外卖历史订单。',
  '',
  '### 外卖避雷黑榜',
  '',
  '| 订单时间与商家 | 品类 / 套餐 | 实测真实反馈与避雷理由 | 避雷等级 |',
  '| :--- | :--- | :--- | :--- |',
  '| **2026-10-28 12:10**<br>肯德基宅急送 | **特大号鸡腿桶** | **【严重差评·大雷】** 肉腥大膻 | 🛑 绝对拉黑 |',
  '| **2026-10-28 18:34**<br>沙县小吃 | **蒸饺 + 拌面** | **【勉强及格】** 拌面水烂 | ⚠️ 慎点 |',
  '',
  '> [!TIP]',
  '> 这是小贴士提示。',
  '',
  '普通尾部文本'
].join('\n');

console.log('--- TEST 1: Cursor at line 1 (outside Callout and Table) ---');
let state1 = cm.EditorState.create({
  doc: testDoc,
  selection: { anchor: 0 },
  extensions: [cm.livePreviewPlugin, cm.markdown()]
});

const decs1 = state1.field(cm.livePreviewPlugin);
console.log('State 1 total decorations:', decs1.size);
assert(decs1.size > 0, 'Decorations should be generated');

let foundTableWidget = false;
let foundCalloutHeaderWidget = false;
let foundCalloutLineDec = false;

decs1.between(0, testDoc.length, (from, to, value) => {
  if (value.spec && value.spec.widget) {
    const w = value.spec.widget;
    if (w.rawTableText) {
      foundTableWidget = true;
      console.log('✓ Found TableWidget from', from, 'to', to);
      const dom = w.toDOM();
      assert(dom.innerHTML.includes('<table class="memo-table">'), 'TableWidget should render memo-table HTML');
      assert(dom.innerHTML.includes('肯德基宅急送'), 'TableWidget should contain row data');
      assert(dom.innerHTML.includes('<br>'), 'TableWidget should preserve <br> tag cleanly');
    }
    if (w.type === 'IMPORTANT') {
      foundCalloutHeaderWidget = true;
      console.log('✓ Found CalloutHeaderWidget [!IMPORTANT] from', from, 'to', to);
      const dom = w.toDOM();
      assert(dom.innerHTML.includes('🔥'), 'CalloutHeaderWidget should show 🔥 icon');
      assert(dom.innerHTML.includes('IMPORTANT'), 'CalloutHeaderWidget should show IMPORTANT title');
    }
  }
  if (value.spec && value.spec.class && value.spec.class.includes('callout-important')) {
    foundCalloutLineDec = true;
  }
});

assert(foundTableWidget, 'TableWidget MUST be created when cursor is away from table');
assert(foundCalloutHeaderWidget, 'CalloutHeaderWidget MUST be created when cursor is away from callout header');
assert(foundCalloutLineDec, 'Callout line decoration MUST be applied to quote lines');
console.log('✓ TEST 1 PASSED: TableWidget and CalloutHeaderWidget successfully rendered!');

console.log('--- TEST 2: Cursor inside Table (Editing Table) ---');
const tablePos = testDoc.indexOf('肯德基宅急送');
let state2 = cm.EditorState.create({
  doc: testDoc,
  selection: { anchor: tablePos },
  extensions: [cm.livePreviewPlugin, cm.markdown()]
});

const decs2 = state2.field(cm.livePreviewPlugin);
let tableReplacedInState2 = false;
let tableRowClassFoundInState2 = false;

decs2.between(0, testDoc.length, (from, to, value) => {
  if (value.spec && value.spec.widget && value.spec.widget.rawTableText) {
    tableReplacedInState2 = true;
  }
  if (value.spec && value.spec.class && value.spec.class.includes('cm-table-row')) {
    tableRowClassFoundInState2 = true;
  }
});

assert(!tableReplacedInState2, 'Table MUST NOT be replaced with widget when cursor is inside (smooth edit mode)');
assert(tableRowClassFoundInState2, 'Table rows MUST have cm-table-row for monospace alignment while editing');
console.log('✓ TEST 2 PASSED: Table smoothly enters edit mode with monospace alignment!');

console.log('--- TEST 3: Cursor on Callout Header (Editing Callout Header) ---');
const calloutHeaderPos = testDoc.indexOf('> [!IMPORTANT]') + 4;
let state3 = cm.EditorState.create({
  doc: testDoc,
  selection: { anchor: calloutHeaderPos },
  extensions: [cm.livePreviewPlugin, cm.markdown()]
});

const decs3 = state3.field(cm.livePreviewPlugin);
let calloutHeaderReplacedInState3 = false;

decs3.between(0, testDoc.length, (from, to, value) => {
  if (value.spec && value.spec.widget && value.spec.widget.type === 'IMPORTANT') {
    calloutHeaderReplacedInState3 = true;
  }
});

assert(!calloutHeaderReplacedInState3, 'Callout header MUST reveal raw markdown syntax when cursor is on it');
console.log('✓ TEST 3 PASSED: Callout header smoothly reveals raw markdown when editing!');

console.log('🎉 ALL TESTS PASSED SUCCESSFULLY! Ground-level Markdown engine is 100% solid.');
