import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SRS_DATA_PATH = process.env.STUDY_SRS_DATA_PATH
  ? path.resolve(process.env.STUDY_SRS_DATA_PATH)
  : path.resolve(__dirname, '..', 'data', 'study_srs_cards.json');
export const DAILY_REVIEW_CAP = 12;

const STATUS_ORDER = { R: 0, H: 1, I: 2 };
const FREQ_ORDER = { 高频: 0, 中频: 1, 低频: 2 };
const RATING_RULES = {
  R: { status: 'R', resetStreak: true, baseStep: 3 },
  H: { status: 'H', resetStreak: true, baseStep: 8 },
  I: { status: 'I', resetStreak: false, baseStep: 15 },
  M: { status: 'mastered', resetStreak: false, baseStep: 0 }
};
const VALID_RATINGS = new Set([...Object.keys(RATING_RULES), 'ACTIVATE']);
const SPEED_BRUSH_SUBJECT = '408-真题速刷';
const MATH_SPEED_BRUSH_SUBJECT = '数学一-真题速刷';
const MIXED_SPEED_SUBJECT = '双科速刷混排';
const SUBJECT_ORDER = ['数学一', MATH_SPEED_BRUSH_SUBJECT, '408', SPEED_BRUSH_SUBJECT, '英语一', '政治', '政治-肖四速刷'];

function isSpeedBrushCard(card) {
  return inferCardSubject(card).endsWith('-真题速刷');
}

function isBatchUnbrushedFirstCard(card) {
  return isSpeedBrushCard(card) || String(card?.mode || '').trim() === '真题速刷';
}

export function inferCardQuestionKind(card) {
  if (card?.questionType === 'frq') return 'frq';
  if (card?.questionType === 'obj') return 'obj';
  const mode = String(card?.mode || '');
  if (mode.includes('大题')) return 'frq';
  const src = String(card?.source || '');
  if (/(解答题|证明题|综合大题|大题)/.test(src)) return 'frq';
  const m408 = String(card?.id || '').match(/^408-\d{4}-Q(\d{2})$/);
  if (m408 && Number(m408[1]) >= 41) return 'frq';
  return 'obj';
}

export function inferCardSpeedStage(card) {
  if (card?.pendingWriteback === true) return 'pending_wb';
  const ans = String(card?.answer || '');
  if (card?.writebackVerdict || ans.includes('【针对你本次口述的直击纠偏') || ans.includes('【上轮卡点直答】')) {
    return 'written_back';
  }
  const hasHist = Array.isArray(card?.history) && card.history.length > 0;
  if (!hasHist && !(Number(card?.readyAt) > 0)) return 'unbrushed';
  return 'reviewed_other';
}

function matchesCardMode(card, mode = 'all') {
  if (!mode || mode === 'all') return true;
  const m = String(card?.mode || '整题复测');
  if (mode === 'entry') return m.includes('入口') || m === 'entry';
  if (mode === 'full') return !m.includes('入口') && m !== 'entry';
  return true;
}

function serializeCard(card) {
  return {
    ...card,
    subject: inferCardSubject(card),
    questionType: inferCardQuestionKind(card),
    speedStage: inferCardSpeedStage(card)
  };
}

/**
 * Infer normalized subject label for a card while keeping legacy cards backward-compatible.
 */
export function inferCardSubject(card) {
  if (card && typeof card.subject === 'string' && card.subject.trim()) {
    return card.subject.trim();
  }
  const source = String(card?.source || '');
  const id = String(card?.id || '');
  if (/408/.test(source) || /^408[-_]/i.test(id)) return '408';
  if (/政治/.test(source)) return '政治';
  if (/英语/.test(source)) return '英语一';
  return '数学一';
}

function normalizeSubjectFilter(subject) {
  if (!subject || typeof subject !== 'string') return '';
  const trimmed = subject.trim();
  return !trimmed || trimmed === 'all' || trimmed === '全部' ? '' : trimmed;
}

function matchesSubject(card, subjectFilter) {
  if (!subjectFilter) return true;
  if (subjectFilter === MIXED_SPEED_SUBJECT) return isSpeedBrushCard(card);
  return inferCardSubject(card) === subjectFilter;
}

/**
 * Derive the most recently reviewed speed-brush subject directly from card history.
 */
function resolveLastMixedSubject(cards) {
  let bestSeq = -1;
  let bestTs = '';
  let bestSubject = '';
  for (const card of cards || []) {
    if (!isSpeedBrushCard(card) || !Array.isArray(card.history) || !card.history.length) continue;
    const lastEntry = card.history[card.history.length - 1];
    const seq = Number.isFinite(Number(lastEntry?.seq)) ? Number(lastEntry.seq) : -1;
    const ts = String(lastEntry?.timestamp || '');
    const isNewer = seq >= 0 && bestSeq >= 0
      ? seq > bestSeq || (seq === bestSeq && ts > bestTs)
      : ts > bestTs || (ts === bestTs && seq > bestSeq);
    if (isNewer) {
      bestSeq = seq;
      bestTs = ts;
      bestSubject = inferCardSubject(card);
    }
  }
  return bestSubject;
}

function zipAlternating(mathCards, otherCards, preferFirstSubject = MATH_SPEED_BRUSH_SUBJECT) {
  const c408First = preferFirstSubject === SPEED_BRUSH_SUBJECT;
  const firstList = c408First ? otherCards : mathCards;
  const secondList = c408First ? mathCards : otherCards;
  const merged = [];
  const maxLen = Math.max(firstList.length, secondList.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < firstList.length) merged.push(firstList[i]);
    if (i < secondList.length) merged.push(secondList[i]);
  }
  return merged;
}

const SPEED_TIER_KEYS = ['act_obj', 'act_frq', 'hold_obj', 'hold_frq'];

function getSpeedTierIndex(card) {
  const holdOffset = card?.pendingWriteback === true ? 2 : 0;
  const kindOffset = inferCardQuestionKind(card) === 'frq' ? 1 : 0;
  return holdOffset + kindOffset;
}

/**
 * Move an active speed-brush oral note into resolvedNotes so the right-hand input dock opens clean on the next pass.
 */
export function archiveActiveNote(card, at = getLocalDateStr()) {
  if (!card || typeof card.note !== 'string' || !card.note.trim()) return false;
  if (!Array.isArray(card.resolvedNotes)) {
    card.resolvedNotes = [];
  }
  card.resolvedNotes.push({
    at: card.writebackAt || at,
    ...(card.writebackVerdict ? { verdict: card.writebackVerdict } : {}),
    note: card.note.trim()
  });
  delete card.note;
  delete card.noteUpdatedAt;
  return true;
}

/**
 * Stratified 1:1 interleaving: keep pending-writeback cards out of active loop until actionable tiers finish,
 * exhaust MCQ/fill-in tier before FRQ tier, and flip opening subject across every tier boundary.
 */
function interleaveBySubject(cards, preferFirstSubject = MATH_SPEED_BRUSH_SUBJECT) {
  const buckets = SPEED_TIER_KEYS.map(() => ({ math: [], other: [] }));
  for (const card of cards) {
    const tier = buckets[getSpeedTierIndex(card)];
    if (inferCardSubject(card) === MATH_SPEED_BRUSH_SUBJECT) {
      tier.math.push(card);
    } else {
      tier.other.push(card);
    }
  }
  const merged = [];
  let nextPrefer = preferFirstSubject;
  for (const bucket of buckets) {
    const chunk = zipAlternating(bucket.math, bucket.other, nextPrefer);
    if (chunk.length > 0) {
      merged.push(...chunk);
      const tailSubject = inferCardSubject(chunk[chunk.length - 1]);
      nextPrefer = tailSubject === MATH_SPEED_BRUSH_SUBJECT ? SPEED_BRUSH_SUBJECT : MATH_SPEED_BRUSH_SUBJECT;
    }
  }
  return merged;
}

/**
 * Return local calendar date in YYYY-MM-DD format (never UTC toISOString).
 */
export function getLocalDateStr(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Add days to a YYYY-MM-DD local date string and return YYYY-MM-DD.
 */
export function addLocalDays(dateStr, days) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return getLocalDateStr(dt);
}

/**
 * Build initial 6 Math-1 preset cards for 2026-11-26.
 * Front text strictly contains no problem-type labels or hints.
 */
export function createInitialCards() {
  return [
    {
      id: 'Q1',
      mode: '整题复测',
      front: '设函数 $f(x)$ 在 $(-\\infty, +\\infty)$ 内可导，且满足 $f(x + 2) = f(x) + 2x$，又 $\\lim_{x \\to 0} \\frac{f(x) - f(0)}{x} = 1$，求 $\\lim_{x \\to 2} \\frac{f(x) - f(2)}{x - 2}$。',
      entryHint: '导数定义 $f\'(0)=1$ 与 $f\'(2)$，函数方程两边对 $x$ 求导得 $f\'(x+2)=f\'(x)+2$',
      answer: '由导数定义知 $\\lim_{x \\to 0} \\frac{f(x) - f(0)}{x} = f\'(0) = 1$，所求极限为 $f\'(2)$。对 $f(x+2) = f(x) + 2x$ 两边关于 $x$ 求导，得 $f\'(x+2) = f\'(x) + 2$。令 $x = 0$，得 $f\'(2) = f\'(0) + 2 = 1 + 2 = 3$。\n\n答案：$3$',
      source: '2026-11-26 数学一真题复测 · Q1',
      dueDate: '2026-11-27',
      status: 'H',
      intervalDays: 1,
      history: []
    },
    {
      id: 'Q2',
      mode: '整题复测',
      front: '设 $A$ 为 $3$ 阶矩阵，$|A| = \\frac{1}{2}$，将 $A$ 按列分块为 $A = (\\boldsymbol{\\alpha}_1, \\boldsymbol{\\alpha}_2, \\boldsymbol{\\alpha}_3)$。若矩阵 $B = (\\boldsymbol{\\alpha}_1 + \\boldsymbol{\\alpha}_2,\\; \\boldsymbol{\\alpha}_2 + \\boldsymbol{\\alpha}_3,\\; \\boldsymbol{\\alpha}_3 + \\boldsymbol{\\alpha}_1)$，求 $|B|$ 及 $|(2B)^{-1}|$。',
      entryHint: '右乘系数矩阵 $B=AK$，$|B|=|A||K|$，及 $|(2B)^{-1}| = \\frac{1}{2^3|B|}$',
      answer: '由列分块关系得 $B = (\\boldsymbol{\\alpha}_1, \\boldsymbol{\\alpha}_2, \\boldsymbol{\\alpha}_3)\\begin{pmatrix} 1 & 0 & 1 \\\\ 1 & 1 & 0 \\\\ 0 & 1 & 1 \\end{pmatrix} = AK$。计算 $|K| = 1\\cdot 1 + 1\\cdot 1 = 2$，故 $|B| = |A||K| = \\frac{1}{2} \\times 2 = 1$。又 $B$ 为 $3$ 阶矩阵，故 $|(2B)^{-1}| = \\frac{1}{|2B|} = \\frac{1}{2^3 |B|} = \\frac{1}{8}$。\n\n答案：$|B|=1,\\; |(2B)^{-1}|=\\frac{1}{8}$',
      source: '2026-11-26 数学一真题复测 · Q2',
      dueDate: '2026-11-27',
      status: 'H',
      intervalDays: 1,
      history: []
    },
    {
      id: 'Q3',
      mode: '整题复测',
      front: '设随机变量 $X$ 与 $Y$ 相互独立，且都服从参数为 $\\lambda$（$\\lambda > 0$）的指数分布，求 $Z = \\min(X, Y)$ 的分布函数 $F_Z(z)$ 与数学期望 $E(Z)$。',
      entryHint: '$F_Z(z) = 1 - P\\{X>z, Y>z\\} = 1 - [1-F_X(z)][1-F_Y(z)]$，且指数分布 $P\\{X>z\\}=e^{-\\lambda z}\\;(z>0)$',
      answer: '当 $z \\le 0$ 时，$F_Z(z) = 0$；当 $z > 0$ 时，由独立性得 $F_Z(z) = 1 - P\\{X > z\\}P\\{Y > z\\} = 1 - e^{-\\lambda z} \\cdot e^{-\\lambda z} = 1 - e^{-2\\lambda z}$。可见 $Z$ 服从参数为 $2\\lambda$ 的指数分布，因此 $E(Z) = \\frac{1}{2\\lambda}$。\n\n答案：$F_Z(z)=1-e^{-2\\lambda z}\\;(z>0)$，$E(Z)=\\frac{1}{2\\lambda}$',
      source: '2026-11-26 数学一真题复测 · Q3',
      dueDate: '2026-11-27',
      status: 'H',
      intervalDays: 1,
      history: []
    },
    {
      id: 'Q4',
      mode: '整题复测',
      front: '设函数 $f(x)$ 在 $[0, +\\infty)$ 上连续，且满足 $f(x) = e^{2x} + \\int_0^x 2 f(t)\\,dt$，求 $f(x)$ 的表达式。',
      entryHint: '代入 $x=0$ 得 $f(0)=1$，两边求导得 $f\'(x)-2f(x)=2e^{2x}$',
      answer: '令 $x = 0$ 得 $f(0) = e^0 + 0 = 1$。方程两边对 $x$ 求导得 $f\'(x) = 2e^{2x} + 2f(x)$，即一阶线性微分方程 $f\'(x) - 2f(x) = 2e^{2x}$。两边同乘积分因子 $e^{-2x}$ 得 $(f(x)e^{-2x})\' = 2$，积分得 $f(x)e^{-2x} = 2x + C$。代入 $f(0)=1$ 得 $C=1$，故 $f(x) = (2x+1)e^{2x}$。\n\n答案：$f(x)=(2x+1)e^{2x}$',
      source: '2026-11-26 数学一真题复测 · Q4',
      dueDate: '2026-11-27',
      status: 'H',
      intervalDays: 1,
      history: []
    },
    {
      id: 'Q5',
      mode: '整题复测',
      front: '已知 $A$ 为 $3$ 阶实对称矩阵，且 $A$ 的各行元素之和均为 $3$，矩阵 $A$ 有两个特征值为 $-1$ 和 $2$，求矩阵 $A$ 属于特征值 $3$ 的全部特征向量，并判断 $A$ 是否正定。',
      entryHint: '右乘全 $1$ 列向量得 $A(1,1,1)^T = 3(1,1,1)^T$，全部特征向量需乘 $k\\neq 0$；实对称阵正定 $\\iff$ 全部特征值 $>0$',
      answer: '因 $A$ 各行元素之和均为 $3$，故 $A(1,1,1)^T = 3(1,1,1)^T$，即 $3$ 是 $A$ 的特征值，且 $(1,1,1)^T$ 是对应特征向量。又 $A$ 为 $3$ 阶实对称矩阵，已有三个互异特征值 $-1, 2, 3$，故特征值 $3$ 为单重特征值，其全部特征向量为 $k(1,1,1)^T\\;(k \\neq 0)$。因存在负特征值 $-1 < 0$，故 $A$ 不正定。\n\n答案：$k(1,1,1)^T\\;(k\\neq 0)$，不正定',
      source: '2026-11-26 数学一真题复测 · Q5',
      dueDate: '2026-11-27',
      status: 'H',
      intervalDays: 1,
      history: []
    },
    {
      id: 'Q6',
      mode: '整题复测',
      front: '计算定积分 $\\int_{-1}^{1} \\left(x^3 \\cos x + \\sqrt{1 - x^2}\\right) dx$。',
      entryHint: '对称区间先看奇偶“奇0偶2”，$\\sqrt{1-x^2}$ 在 $[-1,1]$ 为半径 $1$ 的上半圆面积',
      answer: '积分区间 $[-1, 1]$ 关于原点对称。$x^3\\cos x$ 为奇函数，其积分为 $0$；$\\sqrt{1-x^2}$ 为偶函数，且表示半径为 $1$ 的上半圆，其定积分等于半圆面积 $\\frac{1}{2}\\pi \\cdot 1^2 = \\frac{\\pi}{2}$。\n\n答案：$\\frac{\\pi}{2}$',
      source: '2026-11-26 数学一真题复测 · Q6',
      dueDate: '2026-11-27',
      status: 'H',
      intervalDays: 1,
      history: []
    }
  ];
}

function writeStoreAtomic(store, filePath = SRS_DATA_PATH) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function loadSrsStore(filePath = SRS_DATA_PATH) {
  if (!fs.existsSync(filePath)) {
    const initial = {
      version: 1,
      createdAt: new Date().toISOString(),
      cards: createInitialCards()
    };
    writeStoreAtomic(initial, filePath);
    return initial;
  }

  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.cards)) {
    throw new Error('Invalid SRS store format');
  }
  return parsed;
}

export function computeSrsStats(cards, today = getLocalDateStr(), subjectFilter = '', cursor = 0, lastMixedSubject = resolveLastMixedSubject(cards)) {
  const normalizedFilter = normalizeSubjectFilter(subjectFilter);
  let reviewedTodayCount = 0;
  let todayElapsedSeconds = 0;
  let masteredCount = 0;
  let activeCount = 0;
  let todayClearedActiveCount = 0;
  let filteredTotal = 0;
  let pendingWritebackCount = 0;

  const subjectMap = new Map();
  for (const name of SUBJECT_ORDER) {
    subjectMap.set(name, { name, totalCount: 0, dueCount: 0, masteredCount: 0 });
  }
  const mixedSpeed = { name: MIXED_SPEED_SUBJECT, totalCount: 0, dueCount: 0, masteredCount: 0 };

  for (const card of cards) {
    const subj = inferCardSubject(card);
    if (!subjectMap.has(subj)) {
      subjectMap.set(subj, { name: subj, totalCount: 0, dueCount: 0, masteredCount: 0 });
    }
    const bucket = subjectMap.get(subj);
    bucket.totalCount++;
    if (card.status === 'mastered') {
      bucket.masteredCount++;
    } else {
      bucket.dueCount++;
    }

    if (isSpeedBrushCard(card)) {
      mixedSpeed.totalCount++;
      if (card.status === 'mastered') {
        mixedSpeed.masteredCount++;
      } else {
        mixedSpeed.dueCount++;
      }
    }

    const history = Array.isArray(card.history) ? card.history : [];
    const latestTodayItem = history.length > 0 ? history[history.length - 1] : null;
    const clearedToday = card.status !== 'mastered' && (
      (latestTodayItem?.date === today && latestTodayItem?.rating === 'I') ||
      (isSpeedBrushCard(card) && (card.pendingWriteback === true || latestTodayItem?.date === today))
    );

    if (matchesSubject(card, normalizedFilter)) {
      filteredTotal++;
      if (card.status === 'mastered') {
        masteredCount++;
      } else {
        activeCount++;
        if (clearedToday) {
          todayClearedActiveCount++;
        }
        if (card.pendingWriteback === true) {
          pendingWritebackCount++;
        }
      }
    }

    for (const item of history) {
      if (item.date === today) {
        reviewedTodayCount++;
        todayElapsedSeconds += Number(item.elapsedSeconds) || 0;
      }
    }
  }

  const subjects = Array.from(subjectMap.values()).filter(
    item => item.totalCount > 0 || item.name === '数学一' || item.name === '408' || item.name === SPEED_BRUSH_SUBJECT
  );

  const allDueCount = subjects.reduce((sum, item) => sum + item.dueCount, 0);
  const todayRemainingCount = Math.max(0, activeCount - todayClearedActiveCount);

  return {
    today,
    cursor,
    lastMixedSubject,
    activeSubject: normalizedFilter || 'all',
    allTotalCards: cards.length,
    allDueCount,
    totalCards: filteredTotal,
    dueCount: activeCount,
    todayRemainingCount,
    masteredCount,
    pendingWritebackCount,
    reviewedTodayCount,
    todayElapsedSeconds,
    dailyCap: DAILY_REVIEW_CAP,
    subjects,
    mixedSpeed
  };
}

function compareQueueCards(a, b, cursor = 0) {
  if (isSpeedBrushCard(a) && isSpeedBrushCard(b)) {
    const tierDiff = getSpeedTierIndex(a) - getSpeedTierIndex(b);
    if (tierDiff !== 0) return tierDiff;
  }

  const rawA = Number.isFinite(Number(a.readyAt)) ? Number(a.readyAt) : 0;
  const rawB = Number.isFinite(Number(b.readyAt)) ? Number(b.readyAt) : 0;

  // 真题速刷模式: keep never-reviewed cards (raw === 0) ahead of already-reviewed cards (raw > 0)
  // so saving an idea or marking R/H does not interrupt traversing the remaining unbrushed batch.
  const phaseA = isBatchUnbrushedFirstCard(a) && rawA > 0 ? 1 : 0;
  const phaseB = isBatchUnbrushedFirstCard(b) && rawB > 0 ? 1 : 0;
  if (phaseA !== phaseB) return phaseA - phaseB;

  const effA = rawA > cursor ? rawA : cursor;
  const effB = rawB > cursor ? rawB : cursor;
  if (effA !== effB) return effA - effB;

  if (isSpeedBrushCard(a) && isSpeedBrushCard(b)) {
    const freqA = FREQ_ORDER[a.frequency] ?? 1;
    const freqB = FREQ_ORDER[b.frequency] ?? 1;
    if (freqA !== freqB) return freqA - freqB;
  }

  const orderA = STATUS_ORDER[a.status] ?? 9;
  const orderB = STATUS_ORDER[b.status] ?? 9;
  if (orderA !== orderB) return orderA - orderB;

  // Scheduled cards whose readyAt just matured (> 0) take precedence over never-scheduled cards (0)
  const schedA = rawA > 0 ? rawA : Number.MAX_SAFE_INTEGER;
  const schedB = rawB > 0 ? rawB : Number.MAX_SAFE_INTEGER;
  if (schedA !== schedB) return schedA - schedB;

  const batchA = Number.isFinite(Number(a.batchOrder)) ? Number(a.batchOrder) : Number.MAX_SAFE_INTEGER;
  const batchB = Number.isFinite(Number(b.batchOrder)) ? Number(b.batchOrder) : Number.MAX_SAFE_INTEGER;
  if (batchA !== batchB) return batchA - batchB;

  return String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
}

export function getDueCards(filePath = SRS_DATA_PATH, now = new Date(), subjectFilter = '', options = {}) {
  const today = getLocalDateStr(now);
  const store = loadSrsStore(filePath);
  const normalizedFilter = normalizeSubjectFilter(subjectFilter);
  const cursor = Number(store.cursor) || 0;
  const kindFilter = options?.kind && options.kind !== 'all' ? String(options.kind) : 'all';
  const stageFilter = options?.stage && options.stage !== 'all' ? String(options.stage) : 'all';
  const modeFilter = options?.mode && options.mode !== 'all' ? String(options.mode) : 'all';

  const modeScoped = store.cards
    .filter(card => card.status !== 'mastered' && matchesSubject(card, normalizedFilter) && matchesCardMode(card, modeFilter))
    .map(serializeCard);

  const kindScoped = kindFilter === 'all'
    ? modeScoped
    : modeScoped.filter(card => card.questionType === kindFilter);

  const stageScoped = stageFilter === 'all'
    ? kindScoped
    : kindScoped.filter(card => card.speedStage === stageFilter);

  const facets = {
    modeTotal: modeScoped.length,
    obj: modeScoped.filter(card => card.questionType === 'obj').length,
    frq: modeScoped.filter(card => card.questionType === 'frq').length,
    kindTotal: kindScoped.length,
    unbrushed: kindScoped.filter(card => card.speedStage === 'unbrushed').length,
    written_back: kindScoped.filter(card => card.speedStage === 'written_back').length,
    pending_wb: kindScoped.filter(card => card.speedStage === 'pending_wb').length
  };

  const sortedDueCards = stageScoped.sort((a, b) => compareQueueCards(a, b, cursor));

  const lastMixedSubject = resolveLastMixedSubject(store.cards);
  const preferFirstSubject = lastMixedSubject === MATH_SPEED_BRUSH_SUBJECT
    ? SPEED_BRUSH_SUBJECT
    : MATH_SPEED_BRUSH_SUBJECT;

  const dueCards = normalizedFilter === MIXED_SPEED_SUBJECT
    ? interleaveBySubject(sortedDueCards, preferFirstSubject)
    : sortedDueCards;

  const stats = computeSrsStats(store.cards, today, normalizedFilter, cursor, lastMixedSubject);
  stats.facets = facets;

  return {
    today,
    dueCards,
    stats
  };
}

export function reviewSrsCard({ id, rating, elapsedSeconds = 0, subject = '', pendingWriteback }, filePath = SRS_DATA_PATH, now = new Date()) {
  if (!id || typeof id !== 'string') {
    throw new Error('Missing or invalid card id');
  }
  if (!VALID_RATINGS.has(rating)) {
    throw new Error('Invalid rating: must be R, H, I, M, or ACTIVATE');
  }
  if (pendingWriteback !== undefined && typeof pendingWriteback !== 'boolean') {
    throw new Error('Invalid pendingWriteback: must be a boolean');
  }

  const seconds = Number(elapsedSeconds);
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new Error('Invalid elapsedSeconds');
  }

  const today = getLocalDateStr(now);
  const store = loadSrsStore(filePath);
  const card = store.cards.find(c => c.id === id);
  if (!card) {
    const err = new Error(`Card not found: ${id}`);
    err.statusCode = 404;
    throw err;
  }

  const currentCursor = (Number(store.cursor) || 0) + 1;
  store.cursor = currentCursor;

  if (rating === 'ACTIVATE') {
    card.status = 'H';
    card.streak = 0;
    card.readyAt = currentCursor;
  } else {
    const rule = RATING_RULES[rating];
    const nextStreak = rule.resetStreak ? 0 : (Number(card.streak) || 0) + 1;
    card.status = rule.status;
    card.streak = nextStreak;
    if (rating === 'I') {
      if (nextStreak >= 2) {
        card.status = 'mastered';
        card.readyAt = Number.MAX_SAFE_INTEGER;
      } else {
        const stepOffset = rule.baseStep;
        card.readyAt = currentCursor + stepOffset;
        card.intervalDays = stepOffset;
      }
    } else if (rating === 'M') {
      card.readyAt = Number.MAX_SAFE_INTEGER;
    } else {
      card.readyAt = currentCursor + rule.baseStep;
      card.intervalDays = rule.baseStep;
    }

    if (!Array.isArray(card.history)) {
      card.history = [];
    }
    card.history.push({
      date: today,
      timestamp: now.toISOString(),
      rating,
      elapsedSeconds: Math.round(seconds),
      seq: currentCursor
    });
  }

  if (typeof pendingWriteback === 'boolean') {
    card.pendingWriteback = pendingWriteback;
  } else if (rating === 'M') {
    card.pendingWriteback = false;
  }

  if (rating === 'M' && isSpeedBrushCard(card) && card.pendingWriteback !== true) {
    archiveActiveNote(card, today);
  }

  if ('lastMixedSubject' in store) {
    delete store.lastMixedSubject;
  }

  writeStoreAtomic(store, filePath);

  return {
    card: serializeCard(card),
    stats: computeSrsStats(store.cards, today, subject, currentCursor, resolveLastMixedSubject(store.cards))
  };
}

export function getAllSrsCards(filePath = SRS_DATA_PATH, now = new Date(), subjectFilter = '') {
  const today = getLocalDateStr(now);
  const store = loadSrsStore(filePath);
  const normalizedFilter = normalizeSubjectFilter(subjectFilter);
  const cursor = Number(store.cursor) || 0;

  const sortedAllCards = store.cards
    .filter(card => matchesSubject(card, normalizedFilter))
    .map(serializeCard)
    .sort((a, b) => {
      const mA = a.status === 'mastered' ? 1 : 0;
      const mB = b.status === 'mastered' ? 1 : 0;
      if (mA !== mB) return mA - mB;
      return compareQueueCards(a, b, cursor);
    });

  const cards = sortedAllCards;

  return {
    today,
    cards,
    stats: computeSrsStats(store.cards, today, normalizedFilter, cursor, resolveLastMixedSubject(store.cards))
  };
}

export function exportSrsStore(filePath = SRS_DATA_PATH) {
  return loadSrsStore(filePath);
}

export function updateSrsCardNote({ id, note = '', subject = '', pendingWriteback }, filePath = SRS_DATA_PATH, now = new Date()) {
  if (!id || typeof id !== 'string') {
    throw new Error('Missing or invalid card id');
  }
  if (typeof note !== 'string') {
    throw new Error('Invalid note: must be a string');
  }
  if (pendingWriteback !== undefined && typeof pendingWriteback !== 'boolean') {
    throw new Error('Invalid pendingWriteback: must be a boolean');
  }

  const today = getLocalDateStr(now);
  const store = loadSrsStore(filePath);
  const card = store.cards.find(c => c.id === id);
  if (!card) {
    const err = new Error(`Card not found: ${id}`);
    err.statusCode = 404;
    throw err;
  }

  const trimmed = note.trim();
  const isSpeedBrush = isSpeedBrushCard(card);
  if (trimmed) {
    card.note = trimmed;
    card.noteUpdatedAt = now.toISOString();
    if (typeof pendingWriteback === 'boolean') {
      card.pendingWriteback = pendingWriteback;
    } else if (isSpeedBrush) {
      card.pendingWriteback = true;
    }
  } else {
    delete card.note;
    delete card.noteUpdatedAt;
    if (typeof pendingWriteback === 'boolean') {
      card.pendingWriteback = pendingWriteback;
    } else if (isSpeedBrush || card.pendingWriteback !== undefined) {
      card.pendingWriteback = false;
    }
  }

  writeStoreAtomic(store, filePath);

  return {
    card: serializeCard(card),
    stats: computeSrsStats(store.cards, today, subject, Number(store.cursor) || 0, resolveLastMixedSubject(store.cards))
  };
}

export function getNotedSrsCards(filePath = SRS_DATA_PATH, subjectFilter = '') {
  const store = loadSrsStore(filePath);
  const normalizedFilter = normalizeSubjectFilter(subjectFilter);
  const cards = store.cards
    .filter(card => {
      const hasActive = typeof card.note === 'string' && card.note.trim().length > 0;
      const hasResolved = Array.isArray(card.resolvedNotes) && card.resolvedNotes.length > 0;
      return (hasActive || hasResolved) && matchesSubject(card, normalizedFilter);
    })
    .map(serializeCard)
    .sort((a, b) => String(b.noteUpdatedAt || b.writebackAt || '').localeCompare(String(a.noteUpdatedAt || a.writebackAt || '')));
  return { cards };
}
