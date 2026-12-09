import assert from 'assert';
import path from 'path';
import { fileURLToPath } from 'url';
import { saveChatSnapshot, saveChatIntelSnapshot, getLatestChatSnapshot } from '../services/chatPulseStore.js';
import { createDirection, getDirection, createDocument, initDirectionSchema } from '../services/directionEngine.js';
import { createDirectionNote, createNote, getNoteById } from '../services/directionNotesEngine.js';
import { upsertEntityDirect, upsertEntity, getEntities } from '../services/memoEngine.js';
import { createTodo, getTodoById, updateTodo } from '../services/todoEngine.js';
import { createLifeItem, listLifeItems } from '../services/lifeEngine.js';
import { synthesizeIntelligence } from '../services/synthesizer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log('🧪 Ambient Daemon Hardening Test Suite');
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

let total = 0;
let passed = 0;

function runSync(name, fn) {
  total++;
  try {
    fn();
    console.log(`✅ [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`❌ [FAIL] ${name}:`, err.message);
    if (err.stack) console.error(err.stack.split('\n').slice(0, 3).join('\n'));
    process.exitCode = 1;
  }
}

async function runAsync(name, fn) {
  total++;
  try {
    await fn();
    console.log(`✅ [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`❌ [FAIL] ${name}:`, err.message);
    if (err.stack) console.error(err.stack.split('\n').slice(0, 3).join('\n'));
    process.exitCode = 1;
  }
}

// -------------------------------------------------------------
// 1. chatPulseStore: Idempotent Snapshot Persistence
// -------------------------------------------------------------
runSync('CP-STORE-01: saveChatSnapshot 与 saveChatIntelSnapshot 重复主键幂等替换无冲突', () => {
  const testId = `test_snap_${Date.now()}`;
  const snap1 = {
    id: testId,
    last_synthesized_at: new Date().toISOString(),
    intel: { summary: 'First write' },
    raw_messages: { wechat: ['m1'], qq: [] },
    channels: { active: 1 }
  };

  const id1 = saveChatSnapshot(snap1);
  assert.strictEqual(id1, testId);

  // Overwrite with same id (test INSERT OR REPLACE)
  const snap2 = {
    id: testId,
    last_synthesized_at: new Date().toISOString(),
    intel: { summary: 'Second overwritten write' },
    raw_messages: { wechat: ['m1', 'm2'], qq: [] },
    channels: { active: 2 }
  };
  const id2 = saveChatIntelSnapshot(snap2);
  assert.strictEqual(id2, testId);

  const latest = getLatestChatSnapshot();
  assert(latest, 'Snapshot should be readable');
});

// -------------------------------------------------------------
// 2. directionEngine: Idempotent Directions & Documents
// -------------------------------------------------------------
runSync('DIR-01: createDirection 重复主键幂等替换且自动规避默认文档冲突', () => {
  initDirectionSchema();
  const dirId = `dir_test_${Date.now()}`;

  const d1 = createDirection({
    id: dirId,
    title: '硬表面程序化资产流',
    summary: '测试战略方向'
  });
  assert.strictEqual(d1.id, dirId);
  assert.strictEqual(d1.title, '硬表面程序化资产流');

  // Retry create with same ID (must NOT throw UNIQUE constraint failed)
  const d2 = createDirection({
    id: dirId,
    title: '硬表面程序化资产流 (更新版)',
    summary: '测试战略方向更新'
  });
  assert.strictEqual(d2.id, dirId);
  assert.strictEqual(d2.title, '硬表面程序化资产流 (更新版)');

  // Verify createDocument idempotency
  const docId = `doc_${dirId}_custom`;
  const doc1 = createDocument({
    id: docId,
    directionId: dirId,
    title: '研发里程碑 A'
  });
  assert.strictEqual(doc1.id, docId);

  const doc2 = createDocument({
    id: docId,
    directionId: dirId,
    title: '研发里程碑 A (重试写入)'
  });
  assert.strictEqual(doc2.id, docId);
  assert.strictEqual(doc2.title, '研发里程碑 A (重试写入)');
});

// -------------------------------------------------------------
// 3. directionNotesEngine: Idempotent Notes
// -------------------------------------------------------------
runSync('DIR-NOTE-01: createDirectionNote 与 createNote 重复主键幂等替换无冲突', () => {
  const dirId = `dir_test_${Date.now()}`;
  createDirection({ id: dirId, title: '测试笔记方向' });

  const noteId = `note_test_${Date.now()}`;
  const n1 = createDirectionNote({
    id: noteId,
    directionId: dirId,
    content: '初始笔记条目'
  });
  assert.strictEqual(n1.id, noteId);
  assert.strictEqual(n1.content, '初始笔记条目');

  // Overwrite with createNote alias using same ID
  const n2 = createNote({
    id: noteId,
    directionId: dirId,
    content: '覆盖更新后的笔记条目'
  });
  assert.strictEqual(n2.id, noteId);
  assert.strictEqual(n2.content, '覆盖更新后的笔记条目');
});

// -------------------------------------------------------------
// 4. memoEngine: Concurrent/Duplicate Entity Upsert
// -------------------------------------------------------------
runSync('MEMO-ENT-01: upsertEntityDirect 与 upsertEntity 高频并发/同名实体防碰撞', () => {
  const entityName = `AmbientEntity_${Date.now()}`;

  // First direct upsert
  const e1 = upsertEntityDirect({
    name: entityName,
    category: '技术与工具',
    summary: '首次提取'
  });
  assert(e1, 'Entity should be created');
  assert.strictEqual(e1.name, entityName);
  assert.strictEqual(e1.mention_count, 1);

  // Second direct upsert with same name (test ON CONFLICT DO UPDATE)
  const e2 = upsertEntityDirect({
    name: entityName,
    category: '技术与工具',
    summary: '第二次高频提取'
  });
  assert.strictEqual(e2.name, entityName);
  assert.strictEqual(e2.mention_count, 2);

  // Third upsert via upsertEntity
  upsertEntity({
    name: entityName,
    summary: '第三次提取'
  });

  const finalEnt = upsertEntityDirect({
    name: entityName
  });
  assert(finalEnt, 'Entity must be present');
  assert.strictEqual(finalEnt.mention_count, 4);
});

// -------------------------------------------------------------
// 5. todoEngine: Idempotent Todo Creation & Update
// -------------------------------------------------------------
runSync('TODO-01: createTodo 重复主键幂等写入与异常隔离防护', () => {
  const todoId = `todo_test_${Date.now()}`;

  const t1 = createTodo({
    id: todoId,
    title: '测试待办一号',
    priority: 'p0'
  });
  assert.strictEqual(t1.id, todoId);
  assert.strictEqual(t1.priority, 'p0');

  // Retry with same ID
  const t2 = createTodo({
    id: todoId,
    title: '测试待办一号 (重写覆盖)',
    priority: 'p1'
  });
  assert.strictEqual(t2.id, todoId);
  assert.strictEqual(t2.title, '测试待办一号 (重写覆盖)');

  // Update todo
  const t3 = updateTodo(todoId, { status: 'done' });
  assert.strictEqual(t3.status, 'done');
  assert(t3.completed_at, 'completed_at should be set on done');
});

// -------------------------------------------------------------
// 6. lifeEngine: Idempotent Life Item & Safe Retries
// -------------------------------------------------------------
runSync('LIFE-01: createLifeItem 重复主键幂等写入与安全防冲突', () => {
  const lifeId = `life_test_${Date.now()}`;

  const item1 = createLifeItem({
    id: lifeId,
    title: '体验 Windows 11 环境计算常驻体',
    kind: 'play'
  });
  assert.strictEqual(item1.id, lifeId);
  assert.strictEqual(item1.title, '体验 Windows 11 环境计算常驻体');

  // Retry with same ID
  const item2 = createLifeItem({
    id: lifeId,
    title: '体验 Windows 11 环境计算常驻体 (更新重试)',
    kind: 'play'
  });
  assert.strictEqual(item2.id, lifeId);
  assert.strictEqual(item2.title, '体验 Windows 11 环境计算常驻体 (更新重试)');
});

// -------------------------------------------------------------
// 7. synthesizer: Silent Degradation & Ambient Resilience
// -------------------------------------------------------------
await runAsync('SYNTH-01: synthesizeIntelligence 逆向大模型离线时从容降级并保持 healthy: true', async () => {
  const fakeMetrics = {
    gamedevArticles: [{ title: 'Unreal Engine 5.6 Ambient Pipeline', takeaway: 'Silent background compute' }],
    linuxdoTopics: [{ title: 'Windows 11 Daemon Optimization', takeaway: 'Zero panic design' }],
    twitter: null,
    telegram: null,
    steam: []
  };

  // Point to a non-existent port to simulate network failure / offline LLM
  const fallbackDigest = await synthesizeIntelligence(fakeMetrics, {
    llmUrl: 'http://127.0.0.1:59999/v1/chat/completions',
    llmModel: 'offline-model',
    llmApiKey: 'invalid-key',
    dryRun: true
  });

  assert(fallbackDigest, 'Synthesizer must return fallback digest instead of throwing');
  assert.strictEqual(fallbackDigest.status, 'ok', 'Status should be ok for fallback');
  assert(fallbackDigest.aiHealth, 'aiHealth object must exist');
  assert.strictEqual(fallbackDigest.aiHealth.healthy, true, 'aiHealth.healthy must remain true for ambient resilience');
});

console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log(`📊 Ambient Daemon Hardening Results: ${passed}/${total} PASS`);
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

if (passed !== total) {
  process.exit(1);
}
