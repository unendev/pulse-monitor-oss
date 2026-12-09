import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  inferCardSubject,
  inferCardQuestionKind,
  computeSrsStats,
  getDueCards,
  getAllSrsCards,
  reviewSrsCard,
  updateSrsCardNote,
  archiveActiveNote,
  getNotedSrsCards
} from '../services/studySrs.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function withTempStore(cards, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srs-test-'));
  const filePath = path.join(dir, 'study_srs_cards.json');
  fs.writeFileSync(
    filePath,
    JSON.stringify({ version: 1, cursor: 0, cards }, null, 2),
    'utf8'
  );
  try {
    return fn(filePath);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function makeCard(id, subject, extra = {}) {
  return {
    id,
    subject,
    mode: subject === '数学一' ? '90秒入口' : '真题速刷',
    front: `题面 ${id}`,
    entryHint: `切入 ${id}`,
    answer: `解析 ${id}`,
    source: `${subject} · ${id}`,
    dueDate: '2026-12-03',
    status: 'H',
    intervalDays: 1,
    history: [],
    ...extra
  };
}

function loadRenderMath() {
  const src = fs.readFileSync(path.join(ROOT, 'public/memory/memory.js'), 'utf8');
  const escStart = src.indexOf('  function escapeHtml(');
  const escEnd = src.indexOf('  function formatDuration(');
  const rmStart = src.indexOf('  function renderMath(');
  const rmEnd = src.indexOf('  function stopTimer(');
  assert.ok(escStart > 0 && escEnd > escStart, 'Cannot locate escapeHtml in memory.js');
  assert.ok(rmStart > 0 && rmEnd > rmStart, 'Cannot locate renderMath in memory.js');
  const snippet = `${src.slice(escStart, escEnd)}\n${src.slice(rmStart, rmEnd)}\nreturn renderMath;`;
  return new Function('window', snippet)({});
}

test('SUBJECT_ORDER places 408-真题速刷 directly after 408 and preserves legacy inference', () => {
  assert.equal(inferCardSubject({ id: 'Q1', source: '数学一真题' }), '数学一');
  assert.equal(inferCardSubject({ id: '408-01', source: '408' }), '408');
  assert.equal(inferCardSubject({ id: '408-fast-01', subject: '408-真题速刷' }), '408-真题速刷');
  assert.equal(inferCardSubject({ id: 'ENG-1', source: '英语一' }), '英语一');
  assert.equal(inferCardSubject({ id: 'POL-1', source: '政治' }), '政治');

  const stats = computeSrsStats([
    makeCard('m1', '数学一'),
    makeCard('c1', '408'),
    makeCard('f1', '408-真题速刷'),
    makeCard('e1', '英语一'),
    makeCard('p1', '政治')
  ]);
  assert.deepEqual(
    stats.subjects.map(s => s.name),
    ['数学一', '408', '408-真题速刷', '英语一', '政治']
  );
});

test('legacy SRS subjects preserve R(+3)/H(+8)/I(+15) preemption behavior', () => {
  const cards = [
    makeCard('M1', '数学一'),
    makeCard('M2', '数学一'),
    makeCard('M3', '数学一'),
    makeCard('M4', '数学一'),
    makeCard('M5', '数学一')
  ];

  withTempStore(cards, filePath => {
    const now = new Date('2026-12-03T10:00:00Z');
    reviewSrsCard({ id: 'M1', rating: 'R', elapsedSeconds: 10, subject: '数学一' }, filePath, now);
    reviewSrsCard({ id: 'M2', rating: 'H', elapsedSeconds: 10, subject: '数学一' }, filePath, now);
    reviewSrsCard({ id: 'M3', rating: 'H', elapsedSeconds: 10, subject: '数学一' }, filePath, now);
    reviewSrsCard({ id: 'M4', rating: 'H', elapsedSeconds: 10, subject: '数学一' }, filePath, now);

    // cursor is now 4, M1 had readyAt = 1 + 3 = 4, so M1 jumps ahead of unreviewed M5
    const due = getDueCards(filePath, now, '数学一').dueCards;
    assert.equal(due[0].id, 'M1');

    // Legacy note save without explicit pendingWriteback remains non-intrusive
    const noted = updateSrsCardNote({ id: 'M2', note: '思路卡点', subject: '数学一' }, filePath, now);
    assert.equal(noted.card.pendingWriteback, undefined);
    assert.equal(noted.stats.pendingWritebackCount, 0);
  });
});

test('408-真题速刷 keeps unbrushed cards ahead of R/H/pendingWriteback cards until batch finishes', () => {
  const cards = Array.from({ length: 8 }, (_, idx) =>
    makeCard(`408_2019_q0${idx + 1}`, '408-真题速刷')
  );

  withTempStore(cards, filePath => {
    const now = new Date('2026-12-03T10:00:00Z');

    // Brush first 5 cards with R / H and pendingWriteback
    reviewSrsCard({ id: '408_2019_q01', rating: 'R', pendingWriteback: true, subject: '408-真题速刷' }, filePath, now);
    reviewSrsCard({ id: '408_2019_q02', rating: 'H', pendingWriteback: true, subject: '408-真题速刷' }, filePath, now);
    reviewSrsCard({ id: '408_2019_q03', rating: 'R', subject: '408-真题速刷' }, filePath, now);
    reviewSrsCard({ id: '408_2019_q04', rating: 'H', subject: '408-真题速刷' }, filePath, now);
    reviewSrsCard({ id: '408_2019_q05', rating: 'I', subject: '408-真题速刷' }, filePath, now);

    // Cursor is now 5; q01 (readyAt=4) and q03 (readyAt=6) must NOT interrupt q06..q08
    let due = getDueCards(filePath, now, '408-真题速刷').dueCards;
    assert.deepEqual(
      due.slice(0, 3).map(c => c.id),
      ['408_2019_q06', '408_2019_q07', '408_2019_q08']
    );

    // Finish q06..q08
    reviewSrsCard({ id: '408_2019_q06', rating: 'H', subject: '408-真题速刷' }, filePath, now);
    reviewSrsCard({ id: '408_2019_q07', rating: 'H', subject: '408-真题速刷' }, filePath, now);
    reviewSrsCard({ id: '408_2019_q08', rating: 'I', subject: '408-真题速刷' }, filePath, now);

    // All 8 cards remain in queue for the next pass, with R cards surfacing before H/I
    due = getDueCards(filePath, now, '408-真题速刷').dueCards;
    assert.equal(due.length, 8);
    assert.equal(due[0].status, 'R');
    assert.ok(due.some(c => c.id === '408_2019_q01' && c.pendingWriteback === true));
  });
});

test('updateSrsCardNote and computeSrsStats track pendingWriteback accurately', () => {
  const cards = [
    makeCard('F1', '408-真题速刷'),
    makeCard('F2', '408-真题速刷'),
    makeCard('M1', '数学一')
  ];

  withTempStore(cards, filePath => {
    const now = new Date('2026-12-03T10:00:00Z');

    // Saving non-empty note on 408-真题速刷 auto-sets pendingWriteback: true
    const r1 = updateSrsCardNote({ id: 'F1', note: '二叉树线索化前驱判断容易错', subject: '408-真题速刷' }, filePath, now);
    assert.equal(r1.card.pendingWriteback, true);
    assert.equal(r1.stats.pendingWritebackCount, 1);

    // Explicit pendingWriteback on F2 via reviewSrsCard
    const r2 = reviewSrsCard({ id: 'F2', rating: 'H', pendingWriteback: true, subject: '408-真题速刷' }, filePath, now);
    assert.equal(r2.card.pendingWriteback, true);
    assert.equal(r2.stats.pendingWritebackCount, 2);
    assert.equal(r2.stats.todayRemainingCount, 0);

    // Subject filter isolates pendingWritebackCount
    const mathStats = getAllSrsCards(filePath, now, '数学一').stats;
    assert.equal(mathStats.pendingWritebackCount, 0);

    // Clearing note sets pendingWriteback: false
    const r3 = updateSrsCardNote({ id: 'F1', note: '   ', subject: '408-真题速刷' }, filePath, now);
    assert.equal(r3.card.pendingWriteback, false);
    assert.equal(r3.card.note, undefined);
    assert.equal(r3.stats.pendingWritebackCount, 1);

    // Mastering F2 clears pendingWriteback, archives active note, and keeps it searchable via getNotedSrsCards
    updateSrsCardNote({ id: 'F2', note: '这题掌握了，注意边界条件', subject: '408-真题速刷' }, filePath, now);
    const r4 = reviewSrsCard({ id: 'F2', rating: 'M', subject: '408-真题速刷' }, filePath, now);
    assert.equal(r4.card.status, 'mastered');
    assert.equal(r4.card.pendingWriteback, false);
    assert.equal(r4.card.note, undefined);
    assert.equal(r4.card.resolvedNotes.length, 1);
    assert.equal(r4.card.resolvedNotes[0].note, '这题掌握了，注意边界条件');
    assert.equal(r4.stats.pendingWritebackCount, 0);
    assert.equal(getNotedSrsCards(filePath, '408-真题速刷').cards.map(c => c.id).includes('F2'), true);

    // Direct archiveActiveNote helper cleanly archives and resets active input
    const sample = { note: '下轮不再混进输入框', writebackVerdict: '半偏', writebackAt: '2026-12-08' };
    assert.equal(archiveActiveNote(sample), true);
    assert.equal(sample.note, undefined);
    assert.deepEqual(sample.resolvedNotes, [{ at: '2026-12-08', verdict: '半偏', note: '下轮不再混进输入框' }]);

    // Invalid pendingWriteback type throws
    assert.throws(
      () => reviewSrsCard({ id: 'F1', rating: 'H', pendingWriteback: 'yes' }, filePath, now),
      /Invalid pendingWriteback/
    );
    assert.throws(
      () => updateSrsCardNote({ id: 'F1', note: 'abc', pendingWriteback: 1 }, filePath, now),
      /Invalid pendingWriteback/
    );
  });
});

test('renderMath safely renders /memory/assets/ images and blocks XSS or non-asset URLs', () => {
  const renderMath = loadRenderMath();

  const ok = renderMath('看图分析：\n![2019第4题二叉树](/memory/assets/408/2019_q04.png)\n结论成立。');
  assert.equal(
    ok,
    '看图分析：<br><div class="srs-img-wrap"><img class="srs-card-img" src="/memory/assets/408/2019_q04.png" alt="2019第4题二叉树" loading="lazy"></div><br>结论成立。'
  );

  const escapedAlt = renderMath('![a" onclick="alert(1)](/memory/assets/408/fig.png)');
  assert.ok(escapedAlt.includes('alt="a&quot; onclick=&quot;alert(1)"'));
  assert.ok(!escapedAlt.includes('onclick="alert(1)"'));

  const blockedExternal = renderMath('![ext](https://evil.example/a.png)');
  assert.ok(!blockedExternal.includes('<img'));

  const blockedJs = renderMath('![xss](javascript:alert(1))');
  assert.ok(!blockedJs.includes('<img'));

  const blockedTraversal = renderMath('![trav](/memory/assets/../secret.png)');
  assert.ok(!blockedTraversal.includes('<img'));

  const blockedAttrBreak = renderMath('![attr](/memory/assets/408/a.png"onerror="alert(1))');
  assert.ok(!blockedAttrBreak.includes('<img'));

  const inCode = renderMath('`![code](/memory/assets/408/a.png)`');
  assert.ok(!inCode.includes('<img'));
  assert.ok(inCode.includes('<code class="srs-inline-code">'));

  const tableHtml = renderMath('| 项 | 值 |\n| :--- | :--- |\n| `R1` | $|A|$ & <script> |');
  assert.ok(tableHtml.includes('<table class="srs-md-table">'));
  assert.ok(tableHtml.includes('<th>项</th><th>值</th>'));
  assert.ok(tableHtml.includes('<code class="srs-inline-code">R1</code>'));
  assert.ok(tableHtml.includes('&lt;script&gt;'));
  assert.ok(!tableHtml.includes('@@SRS_MATH_'));
});

test('memory frontend syntax and required 408-真题速刷 UI controls are intact without emoji', () => {
  const memoryJs = fs.readFileSync(path.join(ROOT, 'public/memory/memory.js'), 'utf8');
  const memoryCss = fs.readFileSync(path.join(ROOT, 'public/memory/memory.css'), 'utf8');
  const studySrsJs = fs.readFileSync(path.join(ROOT, 'services/studySrs.js'), 'utf8');
  const studyRoutesJs = fs.readFileSync(path.join(ROOT, 'routes/study.js'), 'utf8');

  // Valid JS syntax
  new Function(memoryJs);

  // Required UI strings & handlers
  assert.ok(memoryJs.includes('408-真题速刷'));
  assert.ok(memoryJs.includes('直接语音/打字口述你的思路或卡点（提交评分或点下方按钮自动保存并跳下一题）...'));
  assert.ok(memoryJs.includes('保存想法并下一题'));
  assert.ok(memoryJs.includes('待助手回写 <strong>${pendingWritebackCount}</strong> 题'));
  assert.ok(memoryJs.includes('待回写'));
  assert.ok(memoryJs.includes("const showModeFilter = activeSubject === 'all' || activeSubject === '数学一';"));
  assert.ok(memoryCss.includes('.srs-card-img'));
  assert.ok(memoryCss.includes('.srs-inline-note-box'));
  assert.ok(memoryCss.includes('.srs-side-dock'));
  assert.ok(memoryCss.includes('.srs-speed-layout'));
  assert.ok(memoryCss.includes('.srs-speed-stage-bar'));
  assert.ok(memoryCss.includes('.srs-stage-badge'));
  assert.ok(memoryJs.includes('只看未刷'));
  assert.ok(memoryJs.includes('只看已回写'));
  assert.ok(memoryJs.includes('已回写 · 曾错'));
  assert.ok(memoryJs.includes("querySelectorAll('.srs-subject-btn[data-subject]')"));
  assert.ok(memoryJs.includes("querySelectorAll('.srs-speed-stage-btn[data-speed-stage]')"));
  assert.ok(memoryJs.includes("querySelectorAll('.srs-mode-filter-btn[data-mode]')"));
  assert.ok(memoryJs.includes("querySelectorAll('.srs-all-status-btn[data-all-status]')"));
  assert.ok(memoryJs.includes("querySelectorAll('.srs-speed-type-btn[data-speed-type]')"));
  assert.ok(memoryJs.includes('双科速刷混排'));
  assert.ok(memoryJs.includes('双科速刷 · 数一+408'));
  assert.ok(!memoryJs.includes('全部学科 ('));
  assert.ok(memoryJs.includes('只看选择/填空'));
  assert.ok(memoryJs.includes('只看大题'));
  assert.ok(memoryCss.includes('.srs-kind-badge'));
  assert.ok(memoryCss.includes('.srs-subject-btn-mixed'));
  assert.ok(memoryCss.includes('srs-mobile-speed-lock'));
  assert.ok(memoryCss.includes('.srs-dock-body'));
  assert.ok(memoryJs.includes('syncMobileViewportLock'));
  assert.ok(memoryJs.includes('srs-filters-collapsed'));
  assert.ok(memoryJs.includes('renderFrontMetaBadges'));
  assert.ok(memoryJs.includes('renderKnowledgePointBack'));
  assert.ok(memoryJs.includes('renderResolvedNotesBack'));
  assert.ok(memoryJs.includes('renderSideNoteDock'));
  assert.ok(memoryJs.includes('isBottomDockViewport'));
  assert.ok(!memoryJs.includes('srs-note-panel'));
  assert.ok(!memoryJs.includes('noteOpen'));
  assert.ok(!memoryCss.includes('.srs-note-panel'));
  assert.ok(memoryCss.includes('.srs-meta-badge'));
  assert.ok(memoryCss.includes('.srs-kp-strip'));
  assert.ok(memoryCss.includes('.srs-resolved-note-item'));
  assert.ok(memoryCss.includes('orientation: landscape'));
  assert.ok(!/querySelectorAll\(\s*['"]\.srs-subject-btn['"]\s*\)/.test(memoryJs), 'subject click handler must not match secondary pill buttons sharing .srs-subject-btn');

  // Zero decorative emoji in modified files
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  for (const [name, content] of [
    ['memory.js', memoryJs],
    ['memory.css', memoryCss],
    ['studySrs.js', studySrsJs],
    ['study.js', studyRoutesJs]
  ]) {
    assert.ok(!emojiRe.test(content), `${name} must not contain decorative emoji`);
  }
});

test('数学一-真题速刷 uses non-interrupting speed-brush ordering, batchOrder, pendingWriteback, and SUBJECT_ORDER placement', () => {
  const cards = [
    makeCard('M1-2018-Q01', '数学一'),
    makeCard('M1-2019-Q15', '数学一-真题速刷', { status: 'R', batchOrder: 3 }),
    makeCard('M1-2019-Q02', '数学一-真题速刷', { status: 'R', batchOrder: 1 }),
    makeCard('M1-2020-Q01', '数学一-真题速刷', { status: 'R', batchOrder: 2 }),
    makeCard('408-2019-Q01', '408-真题速刷', { status: 'R' })
  ];

  withTempStore(cards, filePath => {
    const now = new Date('2026-12-03T10:00:00Z');

    let dueRes = getDueCards(filePath, now, '数学一-真题速刷');
    assert.deepEqual(
      dueRes.stats.subjects.map(s => s.name),
      ['数学一', '数学一-真题速刷', '408', '408-真题速刷']
    );
    assert.deepEqual(
      dueRes.dueCards.map(c => c.id),
      ['M1-2019-Q02', 'M1-2020-Q01', 'M1-2019-Q15']
    );

    const noted = updateSrsCardNote(
      { id: 'M1-2019-Q02', note: '分段点左导数用-x^2算', subject: '数学一-真题速刷' },
      filePath,
      now
    );
    assert.equal(noted.card.pendingWriteback, true);
    assert.equal(noted.stats.pendingWritebackCount, 1);

    reviewSrsCard({ id: 'M1-2019-Q02', rating: 'H', pendingWriteback: true, subject: '数学一-真题速刷' }, filePath, now);
    dueRes = getDueCards(filePath, now, '数学一-真题速刷');
    assert.deepEqual(
      dueRes.dueCards.map(c => c.id),
      ['M1-2020-Q01', 'M1-2019-Q15', 'M1-2019-Q02']
    );
  });
});

test('双科速刷混排 interleaves Math 1 and 408 speed-brush decks and separates obj from frq', () => {
  const cards = [
    makeCard('M1-2019-Q19', '数学一-真题速刷', { source: '2019 年数学一真题 · Q19 (解答题)', status: 'R' }),
    makeCard('M1-2020-Q01', '数学一-真题速刷', { source: '2020 年数学一真题 · Q01 (选择题)', status: 'R' }),
    makeCard('M1-2020-Q02', '数学一-真题速刷', { source: '2020 年数学一真题 · Q02 (选择题)', status: 'R' }),
    makeCard('408-2023-Q41', '408-真题速刷', { mode: '真题大题', source: '2023 年 408 真题 · Q41 (综合大题)', status: 'R' }),
    makeCard('408-2023-Q01', '408-真题速刷', { source: '2023 年 408 真题 · Q01', status: 'R' }),
    makeCard('408-2023-Q02', '408-真题速刷', { source: '2023 年 408 真题 · Q02', status: 'mastered' }),
    makeCard('Q_LEGACY', '数学一')
  ];

  assert.equal(inferCardQuestionKind(cards[0]), 'frq');
  assert.equal(inferCardQuestionKind(cards[1]), 'obj');
  assert.equal(inferCardQuestionKind(cards[3]), 'frq');
  assert.equal(inferCardQuestionKind(cards[4]), 'obj');

  withTempStore(cards, filePath => {
    const now = new Date('2026-12-06T12:00:00Z');
    let dueRes = getDueCards(filePath, now, '双科速刷混排');
    // Obj sorted ahead of frq within each subject, then 1:1 interleaved Math <-> 408
    assert.deepEqual(
      dueRes.dueCards.map(c => c.id),
      ['M1-2020-Q01', '408-2023-Q01', 'M1-2020-Q02', '408-2023-Q41', 'M1-2019-Q19']
    );
    // Mixed stats track both decks without inflating allTotalCards / allDueCount
    assert.equal(dueRes.stats.mixedSpeed.totalCount, 6);
    assert.equal(dueRes.stats.mixedSpeed.dueCount, 5);
    assert.equal(dueRes.stats.mixedSpeed.masteredCount, 1);
    assert.equal(dueRes.stats.allTotalCards, 7);
    assert.equal(dueRes.stats.allDueCount, 6);
    assert.equal(dueRes.stats.lastMixedSubject, '');

    // Reviewing a Math speed-brush card flips next slot 0 to 408; obj tier completes before frq tier
    const sameInstant = new Date('2026-12-06T12:01:00Z');
    const afterMath = reviewSrsCard(
      { id: 'M1-2020-Q01', rating: 'I', subject: '双科速刷混排' },
      filePath,
      sameInstant
    );
    assert.equal(afterMath.stats.lastMixedSubject, '数学一-真题速刷');
    dueRes = getDueCards(filePath, new Date('2026-12-06T12:01:05Z'), '双科速刷混排');
    assert.equal(dueRes.dueCards[0].id, '408-2023-Q01');
    assert.deepEqual(
      dueRes.dueCards.map(c => c.id),
      ['408-2023-Q01', 'M1-2020-Q02', 'M1-2020-Q01', '408-2023-Q41', 'M1-2019-Q19']
    );
    assert.deepEqual(dueRes.stats.facets, {
      modeTotal: 5,
      obj: 3,
      frq: 2,
      kindTotal: 5,
      unbrushed: 4,
      written_back: 0,
      pending_wb: 0
    });

    // Reviewing a 408 speed-brush card (even at identical timestamp via monotonic seq) flips slot 0 right back to Math
    const after408 = reviewSrsCard(
      { id: '408-2023-Q01', rating: 'H', subject: '双科速刷混排' },
      filePath,
      sameInstant
    );
    assert.equal(after408.stats.lastMixedSubject, '408-真题速刷');
    dueRes = getDueCards(filePath, new Date('2026-12-06T12:02:05Z'), '双科速刷混排');
    assert.equal(dueRes.dueCards[0].id, 'M1-2020-Q02');
    assert.deepEqual(
      dueRes.dueCards.map(c => c.id),
      ['M1-2020-Q02', '408-2023-Q01', 'M1-2020-Q01', '408-2023-Q41', 'M1-2019-Q19']
    );

    // Backend kind & stage filters work as SSOT while preserving full mode facets and subject alternation
    const frqOnly = getDueCards(filePath, new Date('2026-12-06T12:02:05Z'), '双科速刷混排', { kind: 'frq' });
    assert.deepEqual(frqOnly.dueCards.map(c => c.id), ['M1-2019-Q19', '408-2023-Q41']);
    assert.equal(frqOnly.stats.facets.modeTotal, 5);
    assert.equal(frqOnly.stats.facets.kindTotal, 2);

    const unbrushedOnly = getDueCards(filePath, new Date('2026-12-06T12:02:05Z'), '双科速刷混排', { stage: 'unbrushed' });
    assert.deepEqual(unbrushedOnly.dueCards.map(c => c.id), ['M1-2020-Q02', '408-2023-Q41', 'M1-2019-Q19']);
    assert.equal(unbrushedOnly.stats.facets.unbrushed, 3);

    // Saving a note/pendingWriteback on M1-2020-Q02 moves it strictly behind ALL actionable obj & frq cards
    reviewSrsCard(
      { id: 'M1-2020-Q02', rating: 'H', pendingWriteback: true, subject: '双科速刷混排' },
      filePath,
      new Date('2026-12-06T12:03:00Z')
    );
    const afterPending = getDueCards(filePath, new Date('2026-12-06T12:03:05Z'), '双科速刷混排');
    assert.deepEqual(
      afterPending.dueCards.map(c => c.id),
      ['408-2023-Q01', 'M1-2020-Q01', '408-2023-Q41', 'M1-2019-Q19', 'M1-2020-Q02']
    );
  });

  // Legacy timestamp history works seamlessly without persisted lastMixedSubject
  const legacyCards = [
    makeCard('M1-2020-Q01', '数学一-真题速刷', {
      status: 'H',
      readyAt: 10,
      history: [{ date: '2026-12-07', timestamp: '2026-12-07T04:55:00.000Z', rating: 'H', elapsedSeconds: 30 }]
    }),
    makeCard('M1-2020-Q02', '数学一-真题速刷', { status: 'R', readyAt: 0 }),
    makeCard('408-2019-Q21', '408-真题速刷', { status: 'R', readyAt: 0 })
  ];
  withTempStore(legacyCards, filePath => {
    const dueRes = getDueCards(filePath, new Date('2026-12-07T05:00:00Z'), '双科速刷混排');
    assert.equal(dueRes.stats.lastMixedSubject, '数学一-真题速刷');
    assert.equal(dueRes.dueCards[0].id, '408-2019-Q21');
  });

  // Speed-brush queue prioritizes 高频 -> 中频 -> 低频 within each tier
  const freqCards = [
    makeCard('M1-2020-Q01', '数学一-真题速刷', { frequency: '低频', status: 'R' }),
    makeCard('M1-2020-Q02', '数学一-真题速刷', { frequency: '中频', status: 'H' }),
    makeCard('M1-2020-Q03', '数学一-真题速刷', { frequency: '高频', status: 'I' }),
    makeCard('408-2023-Q01', '408-真题速刷', { frequency: '低频', status: 'R' }),
    makeCard('408-2023-Q02', '408-真题速刷', { frequency: '高频', status: 'H' })
  ];
  withTempStore(freqCards, filePath => {
    const dueRes = getDueCards(filePath, new Date('2026-12-09T08:00:00Z'), '双科速刷混排');
    assert.deepEqual(
      dueRes.dueCards.map(c => c.id),
      ['M1-2020-Q03', '408-2023-Q02', 'M1-2020-Q02', '408-2023-Q01', 'M1-2020-Q01']
    );
  });

  // Frontend keeps zero duplicate interleaving logic
  const memoryJs = fs.readFileSync(path.join(ROOT, 'public/memory/memory.js'), 'utf8');
  assert.ok(!memoryJs.includes('interleaveMixedSpeed'));
});
