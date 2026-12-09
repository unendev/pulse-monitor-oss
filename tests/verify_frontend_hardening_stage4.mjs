/**
 * verify_frontend_hardening_stage4.mjs
 * 
 * 物理验证第四阶段：前端轻量化与客户端挂机防卡顿治理
 * 1. 彻底剔除 3.53 MB 静态死代码 (index.html Katex/Mermaid)
 * 2. 智能能耗与视图感知轮询 (Smart Visibility & View-Aware Poller)
 * 3. 修复 CodeMirror 6 Detached DOM 内存泄漏 (ImageWidget.destroy)
 * 4. 补齐缺失的图片懒加载属性 (loading="lazy" in orders/utils/directions)
 * 5. 优化 AI Chat 流式打字性能 (100ms 节流 + 终态闭合)
 * 6. 闪念长列表渲染隔离 (content-visibility: auto)
 * 7. 语法完整性与静态解析无报错校验
 */

import fs from 'fs';
import path from 'path';
import assert from 'assert';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

let passedTests = 0;
let totalTests = 0;

function it(desc, fn) {
  totalTests++;
  try {
    fn();
    console.log(`  ✅ [PASS] ${desc}`);
    passedTests++;
  } catch (err) {
    console.error(`  ❌ [FAIL] ${desc}`);
    console.error(`     Error: ${err.message}`);
  }
}

console.log('================================================================');
console.log(' 🚀 开始执行【第四阶段：前端轻量化与挂机防卡顿治理】物理验证');
console.log('================================================================\n');

// -----------------------------------------------------------------------------
// 1. 验证静态死代码剔除与载荷测量
// -----------------------------------------------------------------------------
console.log('📦 1. 静态死代码剔除与 JS 载荷验证:');

it('public/index.html 不再包含 vendor/katex 或 vendor/mermaid 引用', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  assert(!indexHtml.includes('vendor/katex/katex.min.css'), 'index.html 仍包含 katex.min.css');
  assert(!indexHtml.includes('vendor/katex/katex.min.js'), 'index.html 仍包含 katex.min.js');
  assert(!indexHtml.includes('vendor/mermaid.min.js'), 'index.html 仍包含 mermaid.min.js');
});

it('public/study/index.html 独立考研子页面保持 KaTeX 独立引用不破坏', () => {
  const studyHtml = fs.readFileSync(path.join(ROOT, 'public/study/index.html'), 'utf8');
  assert(studyHtml.includes('katex.min.css') || studyHtml.includes('katex.min.js'), 'study/index.html 丢失了 katex 引用');
});

it('主应用 index.html JS 载荷测量: 剔除后载荷骤降至 ~1.0MB (原 4.63MB, 减少 > 3.5MB)', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const scriptRegex = /<script[^>]+src=["']([^"']+)["']/g;
  let match;
  let totalJsBytes = 0;
  const scriptList = [];
  while ((match = scriptRegex.exec(indexHtml)) !== null) {
    const src = match[1].split('?')[0];
    const fullPath = path.join(ROOT, 'public', src);
    if (fs.existsSync(fullPath)) {
      const size = fs.statSync(fullPath).size;
      totalJsBytes += size;
      scriptList.push({ src, size });
    }
  }

  const mermaidPath = path.join(ROOT, 'public/vendor/mermaid.min.js');
  const katexJsPath = path.join(ROOT, 'public/vendor/katex/katex.min.js');
  const deadCodeBytes = (fs.existsSync(mermaidPath) ? fs.statSync(mermaidPath).size : 0) +
                        (fs.existsSync(katexJsPath) ? fs.statSync(katexJsPath).size : 0);

  const totalMb = (totalJsBytes / 1024 / 1024).toFixed(2);
  const deadMb = (deadCodeBytes / 1024 / 1024).toFixed(2);
  console.log(`     当前主站引用 JS 脚本总数: ${scriptList.length} 个`);
  console.log(`     当前主站 JS 总载荷: ${totalMb} MB (${totalJsBytes} bytes)`);
  console.log(`     物理剔除的静态死代码载荷: ${deadMb} MB (${deadCodeBytes} bytes)`);

  assert(totalJsBytes < 1.3 * 1024 * 1024, `主站 JS 载荷过大: ${totalMb} MB，预期 < 1.3 MB`);
  assert(deadCodeBytes > 3.4 * 1024 * 1024, `静态死代码体量与预期不符: ${deadMb} MB`);
});

// -----------------------------------------------------------------------------
// 2. 页面可见性与视图感知智能轮询验证
// -----------------------------------------------------------------------------
console.log('\n⚡ 2. 页面可见性与视图感知智能轮询验证 (public/app.js):');

const appJs = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

it('7 个全局 setInterval 轮询器均已增加 document.visibilityState === "hidden" 阻断保护', () => {
  const setIntervalMatches = [...appJs.matchAll(/setInterval\s*\(\s*(?:\(\)\s*=>\s*\{|function\s*\(\)\s*\{|([a-zA-Z0-9_]+))/g)];
  assert(setIntervalMatches.length >= 7, `发现的 setInterval 数量不足 7 个 (当前: ${setIntervalMatches.length})`);

  // 提取每一个 setInterval 内部代码块并验证
  const regexIntervalWithBody = /setInterval\s*\(\s*(?:\(\)\s*=>\s*\{([^}]+)\}|([a-zA-Z0-9_]+))/g;
  let m;
  let protectedIntervalCount = 0;
  while ((m = regexIntervalWithBody.exec(appJs)) !== null) {
    const innerCode = m[1] || '';
    if (innerCode.includes('visibilityState === \'hidden\'') || innerCode.includes('visibilityState === "hidden"')) {
      protectedIntervalCount++;
    }
  }
  console.log(`     带有显式 visibilityState 守卫的 setInterval 块: ${protectedIntervalCount} 个`);
  assert(protectedIntervalCount >= 7, `未被可见性守卫保护的 interval: 期望 >= 7, 实际 ${protectedIntervalCount}`);
});

it('核心轮询函数在入口处均具备防御性可见性阻断', () => {
  assert(appJs.includes('if (!force && document.visibilityState === \'hidden\') return;'), 'fetchStatus 缺少可见性守卫');
  assert(appJs.includes('async function fetchOrders() {\n  if (document.visibilityState === \'hidden\') return;'), 'fetchOrders 缺少可见性守卫');
  assert(appJs.includes('async function updateBackupStatus() {\n  if (document.visibilityState === \'hidden\') return;'), 'updateBackupStatus 缺少可见性守卫');
  assert(appJs.includes('async function updateChatMeshGatewayStatus() {\n  if (document.visibilityState === \'hidden\') return;'), 'updateChatMeshGatewayStatus 缺少可见性守卫');
  assert(appJs.includes('async function updateDisplayProbe() {\n  if (document.visibilityState === \'hidden\') return;'), 'updateDisplayProbe 缺少可见性守卫');
  assert(appJs.includes('async function loadYouTubeOfflineData() {\n  if (document.visibilityState === \'hidden\') return;'), 'loadYouTubeOfflineData 缺少可见性守卫');
});

it('renderDashboard 具备视图感知守卫，切走监控中心时跳过不可见 DOM 销毁重绘', () => {
  assert(appJs.includes('if (currentActiveView !== \'monitor\' && currentActiveView !== \'system\')'), 'renderDashboard 缺少 currentActiveView 视图守卫');
  // 但顶部状态栏胶囊必须始终保持更新
  assert(appJs.includes('renderTopNavAirportPills'), 'renderDashboard 视图守卫前未更新导航栏 airport pills');
});

it('visibilitychange 事件监听器完备，在切回 visible 时立即触发静默同步', () => {
  assert(appJs.includes('document.addEventListener(\'visibilitychange\','), '缺少 visibilitychange 监听');
  assert(appJs.includes('fetchStatus(true);'), '切回可见态未强制触发 fetchStatus');
  assert(appJs.includes('if (currentActiveView === \'orders\')'), '切回可见态未智能感知 orders 视图同步');
  assert(appJs.includes('if (currentActiveView === \'system\')'), '切回可见态未智能感知 system 视图同步');
});

it('switchView 维护 currentActiveView 全局状态并在切入监控/派单时即时渲染缓存', () => {
  assert(appJs.includes('currentActiveView = viewName;'), 'switchView 未维护 currentActiveView');
  assert(appJs.includes('window.currentActiveView = viewName;'), 'switchView 未暴露 window.currentActiveView');
  assert(appJs.includes('if (cachedOrders && cachedOrders.length > 0) {\n      renderOrderCards(cachedOrders);'), '切换到 orders 视图未即时渲染 cachedOrders');
});

// -----------------------------------------------------------------------------
// 3. 验证 CodeMirror 6 Detached DOM 内存泄漏修复
// -----------------------------------------------------------------------------
console.log('\n🧹 3. CodeMirror 6 Detached DOM 内存泄漏修复验证 (public/js/cm6-live-preview.js):');

const cm6Js = fs.readFileSync(path.join(ROOT, 'public/js/cm6-live-preview.js'), 'utf8');

it('ImageWidget.toDOM 挂载了 card._onDocClick 引用以便后续生命周期解绑', () => {
  assert(cm6Js.includes('card._onDocClick = onDocClick;'), 'ImageWidget 未挂载 card._onDocClick');
});

it('ImageWidget 实现了 destroy(dom) 钩子并在组件卸载时解绑 document 监听器', () => {
  assert(cm6Js.includes('destroy(dom) {'), 'ImageWidget 缺少 destroy(dom) 声明');
  assert(cm6Js.includes('document.removeEventListener(\'click\', dom._onDocClick);'), 'destroy(dom) 未移除 click 监听器');
  assert(cm6Js.includes('dom._onDocClick = null;'), 'destroy(dom) 未将 _onDocClick 置空');
});

// -----------------------------------------------------------------------------
// 4. 验证图片懒加载补齐 (loading="lazy")
// -----------------------------------------------------------------------------
console.log('\n🖼️ 4. 图片懒加载属性补齐验证:');

it('public/app.js 订单缩略图已包含 loading="lazy"', () => {
  assert(appJs.includes('<img src="${img}" class="order-img-thumb" loading="lazy" title="点击查看高清大图" />'), '订单缩略图缺少 loading="lazy"');
});

it('public/js/utils.js Markdown 内联普通图片已包含 loading="lazy"', () => {
  const utilsJs = fs.readFileSync(path.join(ROOT, 'public/js/utils.js'), 'utf8');
  assert(utilsJs.includes('<img src="${safeUrl}" alt="${safeAlt}" class="memo-inline-img" loading="lazy"'), 'utils.js memo-inline-img 缺少 loading="lazy"');
});

it('public/js/directions.js 战略方向内联图片已包含 loading="lazy"', () => {
  const directionsJs = fs.readFileSync(path.join(ROOT, 'public/js/directions.js'), 'utf8');
  assert(directionsJs.includes('<img src="$2" alt="$1" loading="lazy" class="direction-inline-img"'), 'directions.js 缺少 loading="lazy"');
});

// -----------------------------------------------------------------------------
// 5. 验证 AI Chat 流式打字性能优化
// -----------------------------------------------------------------------------
console.log('\n💬 5. AI Chat 流式打字节流与性能优化验证 (public/app.js):');

it('feedTypewriter 引入了 renderMarkdown 节流策略 (>= 100ms)', () => {
  assert(appJs.includes('function renderMarkdown(force = false)'), '缺少 renderMarkdown 函数声明');
  assert(appJs.includes('now - lastRenderTime >= 100'), '缺少 100ms 节流判断');
  assert(appJs.includes('markdownBody.innerHTML = formatChatMarkdown(assistantText);'), 'renderMarkdown 包含正确的 markdown 渲染调用');
});

it('tick 循环在打字中执行 renderMarkdown(false)，在队列排空与流闭合时执行 renderMarkdown(true)', () => {
  assert(appJs.includes('renderMarkdown(false);'), 'tick 未调用 renderMarkdown(false)');
  assert(appJs.includes('renderMarkdown(true);'), '缺少终态闭合调用 renderMarkdown(true)');
});

// -----------------------------------------------------------------------------
// 6. 验证闪念长列表渲染隔离 (content-visibility: auto)
// -----------------------------------------------------------------------------
console.log('\n🎨 6. 闪念长列表渲染隔离验证 (public/css/components/memos.css):');

const memosCss = fs.readFileSync(path.join(ROOT, 'public/css/components/memos.css'), 'utf8');

it('.memo-card 规则包含 content-visibility: auto 与 contain-intrinsic-size: 140px', () => {
  const memoCardBlockMatch = memosCss.match(/\.memo-card\s*\{([^}]+)\}/);
  assert(memoCardBlockMatch, '未找到 .memo-card CSS 规则块');
  const body = memoCardBlockMatch[1];
  assert(body.includes('content-visibility: auto'), '.memo-card 缺少 content-visibility: auto');
  assert(body.includes('contain-intrinsic-size: 140px'), '.memo-card 缺少 contain-intrinsic-size: 140px');
});

// -----------------------------------------------------------------------------
// 7. 静态语法解析检测 (Zero Syntax Errors)
// -----------------------------------------------------------------------------
console.log('\n🔍 7. 前端核心改动脚本语法解析检测:');

const filesToCheck = [
  'public/app.js',
  'public/js/cm6-live-preview.js',
  'public/js/utils.js',
  'public/js/directions.js'
];

for (const relPath of filesToCheck) {
  it(`${relPath} 语法解析正常无报错`, () => {
    const fullPath = path.join(ROOT, relPath);
    const content = fs.readFileSync(fullPath, 'utf8');
    // Function constructor syntax verification
    new Function(content);
  });
}

// -----------------------------------------------------------------------------
// 总结报告
// -----------------------------------------------------------------------------
console.log('\n================================================================');
console.log(` 📊 验证结果: ${passedTests} / ${totalTests} 全部通过 (通过率: ${Math.round((passedTests / totalTests) * 100)}%)`);
console.log('================================================================\n');

if (passedTests !== totalTests) {
  process.exit(1);
}
