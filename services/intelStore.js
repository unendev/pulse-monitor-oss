import crypto from 'crypto';
import { canonicalSourceUrl } from './sourceIdentity.js';
import { getMemosDB } from './memoEngine.js';
import { insertInboxItem, resolveSourceType, resolvePlatformDisplay } from './curatedInboxEngine.js';

/**
 * AIHOT-inspired 5-axis weight matrix by content type.
 * Each row's weights sum to 10, mapping 0-10 integer axes to a 0-100 score.
 * Axes:
 *  - sig: 实质份量 (Significance)
 *  - nov: 信息增量 (Novelty)
 *  - cred: 证据强度 (Credibility)
 *  - reson: 受众共振 (Resonance)
 *  - act: 立即可用性 (Actionability)
 */
export const SCORE_WEIGHT_MATRIX = {
  model_release:      { sig: 3, nov: 2, cred: 2, reson: 2, act: 1 },
  product_launch:     { sig: 2, nov: 2, cred: 1, reson: 2, act: 3 },
  tool_or_prompt:     { sig: 1, nov: 2, cred: 1, reson: 2, act: 4 },
  research_paper:     { sig: 5, nov: 3, cred: 1, reson: 0, act: 1 },
  industry_event:     { sig: 3, nov: 1, cred: 2, reson: 4, act: 0 },
  opinion_analysis:   { sig: 1, nov: 3, cred: 1, reson: 4, act: 1 },
  tutorial_explainer: { sig: 1, nov: 1, cred: 1, reson: 3, act: 4 },
  creator_daily:      { sig: 1, nov: 2, cred: 1, reson: 4, act: 2 }
};

let tablesInitialized = false;

export function ensureIntelTables() {
  const db = getMemosDB();
  if (tablesInitialized) return db;

  try {
    db.exec('PRAGMA busy_timeout = 5000;');
  } catch (_) {}

  db.exec(`
    CREATE TABLE IF NOT EXISTS intel_stories (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      subject TEXT DEFAULT '',
      action TEXT DEFAULT '',
      object TEXT DEFAULT '',
      domain TEXT DEFAULT '',
      content_type TEXT DEFAULT 'opinion_analysis',
      max_score INTEGER DEFAULT 0,
      source_count INTEGER DEFAULT 1,
      sources_json TEXT DEFAULT '[]',
      entities_json TEXT DEFAULT '[]',
      conditions_json TEXT DEFAULT '[]',
      status TEXT DEFAULT 'new',
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS intel_story_items (
      id TEXT PRIMARY KEY,
      story_id TEXT NOT NULL,
      url TEXT NOT NULL,
      headline TEXT NOT NULL,
      takeaway TEXT DEFAULT '',
      source_name TEXT DEFAULT '',
      source_type TEXT DEFAULT '',
      domain TEXT DEFAULT '',
      content_type TEXT DEFAULT 'opinion_analysis',
      score INTEGER DEFAULT 0,
      axes_json TEXT DEFAULT '{}',
      fact_json TEXT DEFAULT '{}',
      conditions_json TEXT DEFAULT '[]',
      entities_json TEXT DEFAULT '[]',
      relation_type TEXT DEFAULT 'NEW',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_intel_stories_last_seen ON intel_stories(last_seen);
    CREATE INDEX IF NOT EXISTS idx_intel_items_story_id ON intel_story_items(story_id);
    CREATE INDEX IF NOT EXISTS idx_intel_items_url ON intel_story_items(url);
    CREATE INDEX IF NOT EXISTS idx_intel_items_created_at ON intel_story_items(created_at);
    CREATE INDEX IF NOT EXISTS idx_intel_items_story_score ON intel_story_items(story_id, score DESC, created_at DESC);

    CREATE TABLE IF NOT EXISTS intel_specialized_items (
      id TEXT PRIMARY KEY,
      stream_type TEXT DEFAULT 'specialized',
      platform TEXT NOT NULL,
      source_name TEXT NOT NULL,
      author TEXT DEFAULT '',
      title TEXT NOT NULL,
      summary TEXT DEFAULT '',
      content TEXT DEFAULT '',
      url TEXT NOT NULL UNIQUE,
      cover_url TEXT DEFAULT '',
      top_comments_json TEXT DEFAULT '[]',
      score INTEGER DEFAULT 0,
      axes_json TEXT DEFAULT '{}',
      sop_content TEXT DEFAULT '',
      is_transcribed INTEGER DEFAULT 0,
      transcription_text TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_intel_specialized_stream ON intel_specialized_items(stream_type);
    CREATE INDEX IF NOT EXISTS idx_intel_specialized_created ON intel_specialized_items(created_at);
  `);

  try {
    db.exec("ALTER TABLE intel_specialized_items ADD COLUMN keyframes_json TEXT DEFAULT '[]';");
  } catch (_) {}

  tablesInitialized = true;
  return db;
}

/**
 * Clamp axis integer to [0, 10]
 */
function clampAxis(val, fallback = 6) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(10, Math.round(num)));
}

/**
 * Compute deterministic 0-100 score from 5 axes and content type
 */
export function computeWeightedScore(contentType = 'opinion_analysis', axes = {}, fallbackText = '') {
  const weights = SCORE_WEIGHT_MATRIX[contentType] || SCORE_WEIGHT_MATRIX.opinion_analysis;

  // Provide deterministic heuristic axes if LLM omitted axes
  const hasAxes = axes && typeof axes === 'object' && (
    axes.sig !== undefined || axes.nov !== undefined || axes.act !== undefined
  );

  let normalizedAxes;
  if (hasAxes) {
    normalizedAxes = {
      sig: clampAxis(axes.sig, 6),
      nov: clampAxis(axes.nov, 6),
      cred: clampAxis(axes.cred, 7),
      reson: clampAxis(axes.reson, 7),
      act: clampAxis(axes.act, 6)
    };
  } else {
    // Deterministic baseline derived from content features when running offline/heuristic
    const hasNumbers = /\d+(\.\d+)?(%|ms|fps|GB|MB|万|亿)/i.test(fallbackText);
    const hasToolKeywords = /(开源|发布|插件|工具|框架|优化|指南|方案|API|Shader|Godot|Unity|UE)/i.test(fallbackText);
    normalizedAxes = {
      sig: hasNumbers ? 7 : 6,
      nov: hasToolKeywords ? 7 : 6,
      cred: hasNumbers ? 8 : 7,
      reson: 7,
      act: hasToolKeywords ? 8 : 6
    };
  }

  const rawScore =
    normalizedAxes.sig * weights.sig +
    normalizedAxes.nov * weights.nov +
    normalizedAxes.cred * weights.cred +
    normalizedAxes.reson * weights.reson +
    normalizedAxes.act * weights.act;

  return {
    score: Math.max(0, Math.min(100, Math.round(rawScore))),
    axes: normalizedAxes,
    contentType: SCORE_WEIGHT_MATRIX[contentType] ? contentType : 'opinion_analysis'
  };
}

/**
 * Extract bigrams & normalized tokens for similarity comparison
 */
function extractTokens(str = '') {
  const clean = String(str || '').toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9]/g, '');
  const set = new Set();
  const words = String(str || '').toLowerCase().match(/[a-z0-9]{2,}/g) || [];
  words.forEach(w => set.add(w));
  for (let i = 0; i < clean.length - 1; i++) {
    const pair = clean.slice(i, i + 2);
    if (/[\u4e00-\u9fa5]/.test(pair)) set.add(pair);
  }
  return set;
}

function jaccardSimilarity(strA = '', strB = '') {
  const setA = extractTokens(strA);
  const setB = extractTokens(strB);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Determine relationship between an incoming insight and an existing story from the last 7 days:
 * - SAME_OCCURRENCE: Exact URL match, or same subject + high object/headline similarity
 * - SAME_STORY: Same subject + shared entity/topic, representing a follow-up development
 * - UNRELATED: Distinct event
 */
export function classifyStoryRelation(insight, existingStory, existingItems = []) {
  const url = insight.source?.url || '';
  if (url && existingItems.some(it => it.url === url)) {
    return 'SAME_OCCURRENCE';
  }

  const factSubj = (insight.fact?.subject || '').trim().toLowerCase();
  const storySubj = (existingStory.subject || '').trim().toLowerCase();
  const factObj = (insight.fact?.object || '').trim().toLowerCase();
  const storyObj = (existingStory.object || '').trim().toLowerCase();
  const factAct = (insight.fact?.action || '').trim().toLowerCase();
  const storyAct = (existingStory.action || '').trim().toLowerCase();

  const textA = `${insight.headline || ''} ${factSubj} ${factAct} ${factObj}`;
  const textB = `${existingStory.title || ''} ${storySubj} ${storyAct} ${storyObj}`;
  const sim = jaccardSimilarity(textA, textB);

  // High text + fact similarity => same occurrence reported by another source or same cycle
  if (sim >= 0.48) {
    return 'SAME_OCCURRENCE';
  }

  // Same explicit subject and overlapping object
  if (factSubj && storySubj && factSubj.length >= 2 && (factSubj === storySubj || factSubj.includes(storySubj) || storySubj.includes(factSubj))) {
    const objSim = jaccardSimilarity(`${factObj} ${insight.headline}`, `${storyObj} ${existingStory.title}`);
    if (objSim >= 0.32) {
      return factAct === storyAct ? 'SAME_OCCURRENCE' : 'SAME_STORY';
    }
    if (objSim >= 0.16) {
      return 'SAME_STORY';
    }
  }

  // Check shared named entities
  const insEntities = (insight.entities || []).map(e => String(e).toLowerCase());
  let storyEntities = [];
  try {
    storyEntities = JSON.parse(existingStory.entities_json || '[]').map(e => String(e).toLowerCase());
  } catch (_) {}

  const sharedEntities = insEntities.filter(e => e.length >= 2 && storyEntities.includes(e));
  if (sharedEntities.length >= 2 && sim >= 0.22) {
    return 'SAME_STORY';
  }

  return 'UNRELATED';
}

/**
 * Normalize conditions array (AIHOT rules: concise verbatim or factual constraints, max 3 items)
 */
function normalizeConditions(rawConditions) {
  if (!Array.isArray(rawConditions)) return [];
  return rawConditions
    .map(c => {
      if (typeof c === 'string') return c.trim();
      if (c && typeof c === 'object' && c.quote) return String(c.quote).trim();
      return '';
    })
    .filter(c => c.length >= 2 && c.length <= 120)
    .slice(0, 3);
}

/**
 * Normalize entities array (clean proper nouns)
 */
function normalizeEntities(rawEntities, fact = {}, headline = '') {
  const set = new Set();
  if (Array.isArray(rawEntities)) {
    for (const e of rawEntities) {
      const name = typeof e === 'string' ? e.trim() : (e?.name || '').trim();
      if (name && name.length >= 2 && name.length <= 28 && !['无', '暂无', '日常', '生活', '网友', '玩家', '楼主', '博主'].includes(name)) {
        set.add(name);
      }
    }
  }
  if (fact?.subject && fact.subject.trim().length >= 2 && !['网友', '玩家', '楼主', '博主', '开发者', '用户'].includes(fact.subject.trim())) {
    set.add(fact.subject.trim());
  }
  // Fallback: extract explicit English/tech terms or 《Works》 from headline if empty
  if (set.size === 0 && headline) {
    const workMatches = headline.match(/《([^》]{2,20})》/g) || [];
    workMatches.forEach(w => set.add(w.replace(/[《》]/g, '').trim()));
    const engMatches = headline.match(/[A-Za-z][A-Za-z0-9\.\-\+]{2,18}/g) || [];
    engMatches.forEach(w => set.add(w));
  }
  return Array.from(set).slice(0, 5);
}

/**
 * Cluster Stage 1 insights against 7-day rolling SQLite store and enrich each insight in-place.
 */
export function clusterAndPersistInsights(sections = []) {
  const db = ensureIntelTables();
  const now = new Date();
  const nowIso = now.toISOString();
  const todayPrefix = nowIso.slice(0, 10);
  const sevenDaysAgoIso = new Date(now.getTime() - 7 * 24 * 3600 * 1000).toISOString();

  // Load recent 7-day stories and their items
  const activeStories = db.prepare(`
    SELECT * FROM intel_stories
    WHERE last_seen >= ?
    ORDER BY last_seen DESC
  `).all(sevenDaysAgoIso);

  const itemsByStory = new Map();
  const selectItemsStmt = db.prepare(`SELECT url, source_name, headline, created_at FROM intel_story_items WHERE story_id = ?`);
  for (const st of activeStories) {
    itemsByStory.set(st.id, selectItemsStmt.all(st.id));
  }

  const insertStoryStmt = db.prepare(`
    INSERT INTO intel_stories (
      id, title, subject, action, object, domain, content_type,
      max_score, source_count, sources_json, entities_json, conditions_json,
      status, first_seen, last_seen
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      max_score = MAX(intel_stories.max_score, excluded.max_score),
      sources_json = excluded.sources_json,
      entities_json = excluded.entities_json,
      conditions_json = excluded.conditions_json,
      status = excluded.status,
      last_seen = excluded.last_seen
  `);

  const updateStoryStmt = db.prepare(`
    UPDATE intel_stories
    SET max_score = ?,
        source_count = ?,
        sources_json = ?,
        entities_json = ?,
        conditions_json = ?,
        status = ?,
        last_seen = ?
    WHERE id = ?
  `);

  const insertItemStmt = db.prepare(`
    INSERT OR REPLACE INTO intel_story_items (
      id, story_id, url, headline, takeaway, source_name, source_type,
      domain, content_type, score, axes_json, fact_json, conditions_json,
      entities_json, relation_type, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let newStoriesCount = 0;
  let followupCount = 0;
  let multiSourceCount = 0;

  for (const sec of sections) {
    if (!Array.isArray(sec.insights)) continue;

    for (const ins of sec.insights) {
      // 1. Compute 5-axis weighted score
      const defaultType = sec.id === 'twitter_feed' && (ins.headline || '').includes('生活')
        ? 'creator_daily'
        : (sec.id === 'gamedev_engine' ? 'tool_or_prompt' : 'opinion_analysis');
      const { score, axes, contentType } = computeWeightedScore(
        ins.contentType || defaultType,
        ins.axes,
        `${ins.headline || ''} ${ins.takeaway || ''}`
      );

      ins.score = score;
      ins.axes = axes;
      ins.contentType = contentType;

      // 2. Normalize fact, conditions, and entities
      const fact = {
        subject: (ins.fact?.subject || '').trim(),
        action: (ins.fact?.action || '').trim(),
        object: (ins.fact?.object || '').trim()
      };
      ins.fact = fact;
      ins.conditions = normalizeConditions(ins.conditions);
      ins.entities = normalizeEntities(ins.entities, fact, `${ins.headline || ''} ${ins.source?.title || ''}`);

      // 3. Match against 7-day rolling stories
      let matchedStory = null;
      let matchedRelation = 'NEW';

      for (const st of activeStories) {
        const stItems = itemsByStory.get(st.id) || [];
        const rel = classifyStoryRelation(ins, st, stItems);
        if (rel === 'SAME_OCCURRENCE' || rel === 'SAME_STORY') {
          matchedStory = st;
          matchedRelation = rel;
          break;
        }
      }

      const sourceName = ins.source?.name || sec.title || '社区';
      const sourceUrl = ins.source?.url || `local://${sec.id}/${encodeURIComponent(ins.headline || '')}`;
      const itemId = 'item_' + crypto.createHash('md5').update(`${sourceUrl}::${ins.headline || ''}`).digest('hex').slice(0, 12);

      if (!matchedStory) {
        // Create new story
        const storyId = 'story_' + crypto.createHash('md5').update(`${ins.headline || ''}::${sourceUrl}`).digest('hex').slice(0, 12);
        const sourcesArr = [sourceName];
        const newStory = {
          id: storyId,
          title: ins.headline || ins.source?.title || '未命名事件',
          subject: fact.subject,
          action: fact.action,
          object: fact.object,
          domain: sec.title || sec.id,
          content_type: contentType,
          max_score: score,
          source_count: 1,
          sources_json: JSON.stringify(sourcesArr),
          entities_json: JSON.stringify(ins.entities),
          conditions_json: JSON.stringify(ins.conditions),
          status: 'new',
          first_seen: nowIso,
          last_seen: nowIso
        };

        try {
          insertStoryStmt.run(
            newStory.id, newStory.title, newStory.subject, newStory.action, newStory.object,
            newStory.domain, newStory.content_type, newStory.max_score, newStory.source_count,
            newStory.sources_json, newStory.entities_json, newStory.conditions_json,
            newStory.status, newStory.first_seen, newStory.last_seen
          );
        } catch (dbErr) {
          console.warn('[IntelStore] 忽略 story 插入幂等冲突:', dbErr.message);
        }

        activeStories.unshift(newStory);
        itemsByStory.set(storyId, [{ url: sourceUrl, source_name: sourceName, headline: ins.headline, created_at: nowIso }]);

        ins.storyId = storyId;
        ins.storyStatus = 'new';
        ins.relationType = 'NEW';
        ins.sourceCount = 1;
        ins.storySources = sourcesArr;
        newStoriesCount++;
      } else {
        // Merge into existing story
        const stItems = itemsByStory.get(matchedStory.id) || [];
        const isNewUrl = !stItems.some(it => it.url === sourceUrl);
        if (isNewUrl) {
          stItems.push({ url: sourceUrl, source_name: sourceName, headline: ins.headline, created_at: nowIso });
          itemsByStory.set(matchedStory.id, stItems);
        }

        let sourcesArr = [];
        try { sourcesArr = JSON.parse(matchedStory.sources_json || '[]'); } catch (_) {}
        if (!sourcesArr.includes(sourceName)) sourcesArr.push(sourceName);

        let mergedEntities = [];
        try { mergedEntities = JSON.parse(matchedStory.entities_json || '[]'); } catch (_) {}
        for (const e of ins.entities) {
          if (!mergedEntities.includes(e)) mergedEntities.push(e);
        }
        mergedEntities = mergedEntities.slice(0, 8);

        let mergedConditions = [];
        try { mergedConditions = JSON.parse(matchedStory.conditions_json || '[]'); } catch (_) {}
        for (const c of ins.conditions) {
          if (!mergedConditions.includes(c)) mergedConditions.push(c);
        }
        mergedConditions = mergedConditions.slice(0, 4);

        const uniqueUrls = new Set(stItems.map(it => it.url)).size;
        const sourceCount = Math.max(uniqueUrls, sourcesArr.length, 1);
        const maxScore = Math.max(matchedStory.max_score || 0, score);
        const isCrossDay = !String(matchedStory.first_seen || '').startsWith(todayPrefix);
        const status = (matchedRelation === 'SAME_STORY' || isCrossDay || sourceCount > 1) ? 'followup' : matchedStory.status;

        updateStoryStmt.run(
          maxScore,
          sourceCount,
          JSON.stringify(sourcesArr),
          JSON.stringify(mergedEntities),
          JSON.stringify(mergedConditions),
          status,
          nowIso,
          matchedStory.id
        );

        matchedStory.max_score = maxScore;
        matchedStory.source_count = sourceCount;
        matchedStory.sources_json = JSON.stringify(sourcesArr);
        matchedStory.entities_json = JSON.stringify(mergedEntities);
        matchedStory.conditions_json = JSON.stringify(mergedConditions);
        matchedStory.status = status;
        matchedStory.last_seen = nowIso;

        ins.storyId = matchedStory.id;
        ins.storyStatus = status;
        ins.relationType = matchedRelation;
        ins.sourceCount = sourceCount;
        ins.storySources = sourcesArr;
        if (matchedStory.title && matchedStory.title !== ins.headline) {
          ins.relatedStoryTitle = matchedStory.title;
        }

        if (status === 'followup') followupCount++;
        if (sourceCount > 1) multiSourceCount++;
      }

      insertItemStmt.run(
        itemId,
        ins.storyId,
        sourceUrl,
        ins.headline || '',
        ins.takeaway || '',
        sourceName,
        ins.source?.type || 'community',
        sec.title || sec.id,
        contentType,
        score,
        JSON.stringify(axes),
        JSON.stringify(fact),
        JSON.stringify(ins.conditions),
        JSON.stringify(ins.entities),
        ins.relationType,
        nowIso
      );
    }

    // Sort insights within each section deterministically by score descending
    sec.insights.sort((a, b) => (b.score || 0) - (a.score || 0));
  }

  return {
    newStoriesCount,
    followupCount,
    multiSourceCount
  };
}

const STOP_WORDS_SET = new Set([
  '一个', '我们', '他们', '这个', '那个', '通过', '进行', '可以', '以及', '并且', '在', '的', '了', '是', '与',
  '和', '等', '对', '将', '从', '到', '为', '已', '并', '这', '那', '有', '也', '就', '都', '要', '会', '能',
  '上', '中', '下', '出', '来', '去', '把', '被', '让', '给', '但', '而', '或', '如果', '虽然', '因为', '所以',
  '不过', '不仅', '而且', '不仅如此', '随着', '此外', '同时', '由于', '为了', '从而', '因此', '即', '其', '至',
  '由', '向', '按', '据', '以', '及', '乃', '各', '每', '某', '同', '共', '自', '诸', '本', '该'
]);

function extractSignificantKeywords(str = '') {
  if (!str) return [];
  const tokens = [];
  const enWords = str.match(/[A-Za-z0-9_\-\+]{2,}/g) || [];
  for (const w of enWords) {
    tokens.push(w.toLowerCase());
  }
  const cnMatches = str.match(/[\u4e00-\u9fa5]{2,6}/g) || [];
  for (const seg of cnMatches) {
    if (!STOP_WORDS_SET.has(seg)) {
      tokens.push(seg);
    }
    if (seg.length > 2) {
      for (let i = 0; i < seg.length - 1; i++) {
        const bg = seg.slice(i, i + 2);
        if (!STOP_WORDS_SET.has(bg)) tokens.push(bg);
      }
    }
  }
  return Array.from(new Set(tokens));
}

const DOMAIN_KEYWORDS_MAP = {
  gamedev: ['游戏', '引擎', '渲染', '着色器', 'godot', 'unity', 'unreal', 'ue', '独立游戏', 'steam', 'gamedev', '管线', '光照', '愿望单', '美术', '贴图'],
  buzz: ['玩家', '新游', '小黑盒', '社区', '口碑', '舆情', '发售', '首发', '掌机', 'cosplay', 'coser', '游戏圈', '策划', '首周', '敏感词'],
  linuxdo: ['linux do', 'linuxdo', '大模型', 'api', '反代', '极客', '开源', '降本', '逆向', '并发', '连接池', '模型', '自愈', '状态池'],
  twitter: ['𝕏', '推特', 'twitter', '创作者', '管线', 'npr', 'blender', '二次元', '日常', '随笔', '3d', '建模', '动效', '贴图', 'cg'],
  telegram: ['telegram', '电报', '资源', '工具', '签证', '数字游民', '居留', '少数派', 'obsidian', '看板', '资产', '出海', '闭环', '本地化'],
  specialized: ['小红书', '抖音', 'b站', 'bilibili', '出海', '独立开发', 'sop', '视频', '干货', '实操', '教程', '变现', '商业化', '工作流', '获客', 'agent']
};

function checkSemanticAlignment(sentence, fullLine, evidence, currentSectionTitle) {
  if (!evidence) return false;
  const sentenceLower = (sentence || '').toLowerCase();
  const fullLineLower = (fullLine || '').toLowerCase();
  const sec = (currentSectionTitle || '').toLowerCase();
  const dom = (evidence.domain || '').toLowerCase();
  const srcType = (evidence.sourceType || '').toLowerCase();

  // Helper: check if any predicate matches either sentence or fullLine
  const matchesText = (predicate) => predicate(sentenceLower) || predicate(fullLineLower);

  // 1. Entities match (Highest confidence)
  const entities = Array.isArray(evidence.entities) ? evidence.entities : [];
  for (const ent of entities) {
    if (ent && ent.length >= 2 && matchesText(t => t.includes(ent.toLowerCase()))) {
      return true;
    }
  }

  // 2. Source Name match
  const srcName = (evidence.sourceName || '').trim().toLowerCase();
  if (srcName && srcName.length >= 2 && matchesText(t => t.includes(srcName))) {
    return true;
  }

  // 3. Significant Title / Headline Keywords match
  const evidenceKeywords = extractSignificantKeywords(`${evidence.headline || ''} ${evidence.title || ''}`);
  for (const kw of evidenceKeywords) {
    if (kw.length >= 2 && matchesText(t => t.includes(kw))) {
      return true;
    }
  }

  // 4. Significant Takeaway Keywords match
  const takeawayKeywords = extractSignificantKeywords(evidence.takeaway || '');
  for (const kw of takeawayKeywords) {
    if (kw.length >= 2 && matchesText(t => t.includes(kw))) {
      return true;
    }
  }

  // 5. Macro Overview Synthesis Alignment (### 🌐 【全盘定调·核心脉络】)
  const isOverviewSection = sec.includes('全盘定调') || sec.includes('核心脉络') || sec.includes('全局宏观') || sec.includes('全盘风向');
  if (isOverviewSection) {
    let domainKeys = [];
    if (dom.includes('游戏') || dom.includes('引擎') || srcType === 'reddit' || srcType === 'indienova') {
      domainKeys = DOMAIN_KEYWORDS_MAP.gamedev;
    } else if (dom.includes('玩家') || dom.includes('小黑盒') || srcType === 'xiaoheihe') {
      domainKeys = DOMAIN_KEYWORDS_MAP.buzz;
    } else if (dom.includes('linux') || srcType === 'linuxdo') {
      domainKeys = DOMAIN_KEYWORDS_MAP.linuxdo;
    } else if (dom.includes('𝕏') || dom.includes('twitter') || srcType === 'twitter') {
      domainKeys = DOMAIN_KEYWORDS_MAP.twitter;
    } else if (dom.includes('telegram') || srcType === 'telegram') {
      domainKeys = DOMAIN_KEYWORDS_MAP.telegram;
    }

    for (const dk of domainKeys) {
      if (matchesText(t => t.includes(dk))) {
        return true;
      }
    }
  }

  // 6. Section Context & Anti-Drift Cross-Domain Guard
  if (currentSectionTitle) {
    const isGameSection = sec.includes('游戏') || sec.includes('底层') || sec.includes('引擎');
    const isBuzzSection = sec.includes('玩家') || sec.includes('新游') || sec.includes('小黑盒');
    const isLinuxDoSection = sec.includes('linux do') || sec.includes('linuxdo') || sec.includes('极客');
    const isTwitterSection = sec.includes('𝕏') || sec.includes('twitter') || sec.includes('推文');
    const isTelegramSection = sec.includes('telegram') || sec.includes('电报') || sec.includes('资源');

    // Cross-domain mismatch: Citing completely unrelated sources in another section without keyword overlap
    if (isGameSection && (srcType === 'telegram' || srcType === 'xiaoheihe')) return false;
    if (isTelegramSection && (srcType === 'indienova' || srcType === 'reddit')) return false;
    if (isLinuxDoSection && (srcType === 'reddit' && !matchesText(t => t.includes('代码') || t.includes('架构') || t.includes('开源')))) return false;

    // Within-domain: check if claim text touches domain concepts
    let sectionDomainKeys = [];
    if (isGameSection) sectionDomainKeys = DOMAIN_KEYWORDS_MAP.gamedev;
    else if (isBuzzSection) sectionDomainKeys = DOMAIN_KEYWORDS_MAP.buzz;
    else if (isLinuxDoSection) sectionDomainKeys = DOMAIN_KEYWORDS_MAP.linuxdo;
    else if (isTwitterSection) sectionDomainKeys = DOMAIN_KEYWORDS_MAP.twitter;
    else if (isTelegramSection) sectionDomainKeys = DOMAIN_KEYWORDS_MAP.telegram;

    for (const sdk of sectionDomainKeys) {
      if (matchesText(t => t.includes(sdk))) {
        return true;
      }
    }
  }

  return false;
}

/**
 * AIHOT-inspired Anti-Hallucination & Citation Verification for Stage 2 Executive Verdict.
 * 1. Strips out any [E#] citation tag that does not exist in evidenceList.
 * 2. Checks semantic alignment between the claim/sentence and the cited evidence.
 * 3. Removes semantically drifted citations (e.g. citing immigration visa for Godot shader).
 * 4. Post-processes text to eliminate stray whitespace artifacts before punctuation.
 */
export function sanitizeAndAuditVerdict(verdictText = '', evidenceList = []) {
  if (!verdictText || typeof verdictText !== 'string') {
    return { cleanedVerdict: '', validCitations: [], droppedCitations: [] };
  }

  const evidenceMap = new Map();
  evidenceList.forEach(e => {
    const id = e.citeId || e.id;
    if (id) evidenceMap.set(id, e);
  });

  const validCitations = new Set();
  const droppedCitations = [];

  const lines = verdictText.split('\n');
  let currentSectionTitle = '';

  const processedLines = lines.map(line => {
    // Detect section header
    const headerMatch = line.match(/^#{1,4}\s+(.*)/) || line.match(/^[🎮🔥🐧𝕏✈️]\s*[*_]*([^*_]+)/);
    if (headerMatch) {
      currentSectionTitle = headerMatch[1].trim();
    }

    if (!line.includes('[E')) return line;

    return line.replace(/\[(E\d+)\]/g, (match, id, offset, fullLine) => {
      const evidence = evidenceMap.get(id);
      if (!evidence) {
        droppedCitations.push({ id, reason: 'not_found' });
        return '';
      }

      // Extract local clause around citation
      const preText = fullLine.slice(0, offset);
      const postText = fullLine.slice(offset + match.length);
      const preSentIdx = Math.max(
        preText.lastIndexOf('。'),
        preText.lastIndexOf('；'),
        preText.lastIndexOf(';'),
        preText.lastIndexOf('！'),
        preText.lastIndexOf('？'),
        preText.lastIndexOf('•'),
        preText.lastIndexOf('-')
      );
      const postSentIdx = postText.search(/[。；;！？\n]/);
      const sentence = (preSentIdx !== -1 ? preText.slice(preSentIdx + 1) : preText) +
                       match +
                       (postSentIdx !== -1 ? postText.slice(0, postSentIdx) : postText);

      const isAligned = checkSemanticAlignment(sentence, fullLine, evidence, currentSectionTitle);
      if (isAligned) {
        validCitations.add(id);
        return match;
      }

      console.warn(`[sanitizeAndAuditVerdict] ⚠️ 检测到实证引用语义漂移: [${id}] 《${evidence.title || evidence.headline}》 与论述「${sentence.trim().slice(0, 30)}...」无关联，已自动剔除`);
      droppedCitations.push({
        id,
        reason: 'semantic_drift',
        evidenceTitle: evidence.title || evidence.headline,
        claim: sentence.trim()
      });
      return '';
    });
  });

  // Post-process to eliminate formatting artifacts from dropped citations
  const cleanedVerdict = processedLines
    .join('\n')
    // Remove whitespace before punctuation caused by dropped citations: e.g. "优化 。" -> "优化。"
    .replace(/[ \t]+([。；，、？！\.\,\;\!\?])/g, '$1')
    // Remove double/triple spaces left inside text
    .replace(/[ \t]{2,}/g, ' ')
    // Remove empty bullet items that only contained dropped citations
    .replace(/^[ \t]*[•\-\*][ \t]*[。；，、？！\.\,\;\!\?]?[ \t]*$/gm, '');

  return {
    cleanedVerdict,
    validCitations: Array.from(validCitations),
    droppedCitations
  };
}

/**
 * Query 7-day rolling stories & items (optionally filtered by entity name)
 */
export function getRecentStories({ days = 7, entity = '', limit = 40 } = {}) {
  const db = ensureIntelTables();
  const cutoffIso = new Date(Date.now() - Number(days) * 24 * 3600 * 1000).toISOString();

  let stories;
  if (entity && entity.trim()) {
    const cleanEnt = entity.trim();
    const pattern = `%${cleanEnt}%`;
    const numLimit = Number(limit);

    // Stage 1: Fast direct query on indexed intel_stories
    stories = db.prepare(`
      SELECT s.* FROM intel_stories s
      WHERE s.last_seen >= ?
        AND (s.entities_json LIKE ? OR s.title LIKE ? OR s.subject LIKE ?)
      ORDER BY s.max_score DESC, s.last_seen DESC
      LIMIT ?
    `).all(cutoffIso, pattern, pattern, pattern, numLimit);

    // Stage 2: If limit not satisfied, supplement with stories matching on items
    if (stories.length < numLimit) {
      const existingIds = new Set(stories.map(s => s.id));
      const needed = numLimit - stories.length;

      const additional = db.prepare(`
        SELECT DISTINCT s.*
        FROM intel_story_items i
        JOIN intel_stories s ON s.id = i.story_id
        WHERE i.created_at >= ?
          AND s.last_seen >= ?
          AND (i.headline LIKE ? OR i.takeaway LIKE ?)
        ORDER BY s.max_score DESC, s.last_seen DESC
        LIMIT ?
      `).all(cutoffIso, cutoffIso, pattern, pattern, needed + existingIds.size);

      let added = false;
      for (const st of additional) {
        if (!existingIds.has(st.id)) {
          stories.push(st);
          existingIds.add(st.id);
          added = true;
          if (stories.length >= numLimit) break;
        }
      }

      if (added) {
        stories.sort((a, b) => (b.max_score || 0) - (a.max_score || 0) || String(b.last_seen).localeCompare(String(a.last_seen)));
        if (stories.length > numLimit) {
          stories = stories.slice(0, numLimit);
        }
      }
    }
  } else {
    stories = db.prepare(`
      SELECT * FROM intel_stories s
      WHERE s.last_seen >= ?
      ORDER BY s.max_score DESC, s.last_seen DESC
      LIMIT ?
    `).all(cutoffIso, Number(limit));
  }

  const itemsStmt = db.prepare(`
    SELECT * FROM intel_story_items
    WHERE story_id = ?
    ORDER BY score DESC, created_at DESC
    LIMIT 25
  `);

  return stories.map(st => {
    const rawItems = itemsStmt.all(st.id);
    return {
      id: st.id,
      title: st.title,
      subject: st.subject,
      action: st.action,
      object: st.object,
      domain: st.domain,
      contentType: st.content_type,
      maxScore: st.max_score,
      sourceCount: st.source_count,
      sources: safeJsonParse(st.sources_json, []),
      entities: safeJsonParse(st.entities_json, []),
      conditions: safeJsonParse(st.conditions_json, []),
      status: st.status,
      firstSeen: st.first_seen,
      lastSeen: st.last_seen,
      items: rawItems.map(it => ({
        id: it.id,
        url: it.url,
        headline: it.headline,
        takeaway: it.takeaway,
        sourceName: it.source_name,
        sourceType: it.source_type,
        domain: it.domain,
        contentType: it.content_type,
        score: it.score,
        axes: safeJsonParse(it.axes_json, {}),
        fact: safeJsonParse(it.fact_json, {}),
        conditions: safeJsonParse(it.conditions_json, []),
        entities: safeJsonParse(it.entities_json, []),
        relationType: it.relation_type,
        createdAt: it.created_at
      }))
    };
  });
}

/**
 * Count how many 7-day intelligence items match a given entity name
 */
export function countEntityIntelMatches(entityName = '') {
  if (!entityName || !entityName.trim()) return 0;
  const db = ensureIntelTables();
  const cutoffIso = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const pattern = `%${entityName.trim()}%`;
  const row = db.prepare(`
    SELECT COUNT(DISTINCT id) as cnt FROM intel_story_items
    WHERE created_at >= ?
      AND (entities_json LIKE ? OR headline LIKE ? OR takeaway LIKE ?)
  `).get(cutoffIso, pattern, pattern, pattern);
  return row ? Number(row.cnt || 0) : 0;
}

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch (_) {
    return fallback;
  }
}

/**
 * Purge any hardcoded mock items, fake URLs, or decommissioned platforms (Zero Mock Iron Law)
 */
export function purgeMockSpecializedItems() {
  const db = ensureIntelTables();
  db.prepare(`
    DELETE FROM intel_specialized_items
    WHERE id IN ('spec_1bd3cc81d30bb3f9', 'spec_aad1575552252825', 'spec_9b75f0b3b6cbdf0b', 'spec_c22a6b5f57725811')
       OR url LIKE '%sample_xhs_note%'
       OR url LIKE '%1780000000000000001%'
       OR url LIKE '%BV1qeaJ6YEHr%'
       OR platform = 'chuhaiqu'
       OR url LIKE '%chuhaiqu%'
       OR source_name LIKE '%出海去%'
  `).run();
}

/**
 * Save or update specialized / social intelligence item
 */
export function saveSpecializedItem(item) {
  const db = ensureIntelTables();
  if (!item || !item.url) return null;
  if (
    item.url.includes('sample_xhs_note') ||
    item.url.includes('1780000000000000001') ||
    item.url.includes('BV1qeaJ6YEHr') ||
    item.platform === 'chuhaiqu' ||
    item.url.includes('chuhaiqu') ||
    (item.source_name || '').includes('出海去')
  ) {
    return null;
  }

  const canonicalUrl = canonicalSourceUrl(item.url);
  let id = item.id || `spec_${crypto.createHash('md5').update(canonicalUrl).digest('hex').slice(0, 16)}`;
  if (canonicalUrl !== item.url || canonicalUrl.includes('www.xiaohongshu.com/explore/')) {
    const noteId = canonicalUrl.split('/').pop();
    // Reuse an existing row, preferring exact URL to avoid a second UNIQUE(url)
    // collision when legacy duplicate signed records already exist. No merging
    // or deleting historical rows, and no user read state is changed.
    const existing = db.prepare(`SELECT id FROM intel_specialized_items
      WHERE url = ? OR id = ? OR url = ? OR url LIKE ? OR url LIKE ?
      ORDER BY CASE WHEN url = ? THEN 0 WHEN id = ? THEN 1 ELSE 2 END, created_at, id LIMIT 1`)
      .get(item.url, id, canonicalUrl, canonicalUrl + '?%', `https://www.xiaohongshu.com/discovery/item/${noteId}?%`, item.url, id);
    if (existing) id = existing.id;
  }
  const now = new Date().toISOString();
  const isTranscribedInt = typeof item.is_transcribed === 'number'
    ? item.is_transcribed
    : (item.is_transcribed ? 1 : 0);

  const stmt = db.prepare(`
    INSERT INTO intel_specialized_items (
      id, stream_type, platform, source_name, author, title, summary, content,
      url, cover_url, top_comments_json, keyframes_json, score, axes_json, sop_content,
      is_transcribed, transcription_text, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?
    )
    ON CONFLICT DO UPDATE SET
      url = excluded.url,
      stream_type = CASE
        WHEN intel_specialized_items.stream_type = 'curated' THEN 'curated'
        WHEN excluded.sop_content != '' THEN 'curated'
        ELSE excluded.stream_type
      END,
      platform = excluded.platform,
      source_name = excluded.source_name,
      author = CASE WHEN excluded.author != '' THEN excluded.author ELSE intel_specialized_items.author END,
      title = excluded.title,
      summary = CASE WHEN excluded.summary != '' THEN excluded.summary ELSE intel_specialized_items.summary END,
      content = CASE WHEN excluded.content != '' THEN excluded.content ELSE intel_specialized_items.content END,
      top_comments_json = CASE WHEN excluded.top_comments_json != '[]' THEN excluded.top_comments_json ELSE intel_specialized_items.top_comments_json END,
      keyframes_json = CASE WHEN excluded.keyframes_json != '[]' THEN excluded.keyframes_json ELSE intel_specialized_items.keyframes_json END,
      cover_url = CASE WHEN excluded.cover_url != '' THEN excluded.cover_url ELSE intel_specialized_items.cover_url END,
      score = CASE WHEN excluded.score > 0 THEN excluded.score ELSE intel_specialized_items.score END,
      axes_json = CASE WHEN excluded.axes_json != '{}' THEN excluded.axes_json ELSE intel_specialized_items.axes_json END,
      sop_content = CASE WHEN excluded.sop_content != '' THEN excluded.sop_content ELSE intel_specialized_items.sop_content END,
      is_transcribed = CASE WHEN excluded.is_transcribed != 0 THEN excluded.is_transcribed ELSE intel_specialized_items.is_transcribed END,
      transcription_text = CASE WHEN excluded.transcription_text != '' THEN excluded.transcription_text ELSE intel_specialized_items.transcription_text END,
      updated_at = excluded.updated_at
  `);

  stmt.run(
    id,
    item.stream_type || 'specialized',
    item.platform || 'web',
    item.source_name || '未知来源',
    item.author || '',
    item.title || '无标题',
    item.summary || '',
    item.content || '',
    item.url,
    item.cover_url || '',
    typeof item.top_comments === 'string' ? item.top_comments : JSON.stringify(item.top_comments || []),
    typeof item.keyframes === 'string' ? item.keyframes : JSON.stringify(item.keyframes || []),
    item.score || 0,
    typeof item.axes === 'string' ? item.axes : JSON.stringify(item.axes || {}),
    item.sop_content || '',
    isTranscribedInt,
    item.transcription_text || '',
    item.created_at || now,
    now
  );

  // Auto-pipe into Curated Intelligence Inbox if high value SOP or curated
  if (item.score >= 80 || item.sop_content || item.stream_type === 'curated') {
    try {
      insertInboxItem({
        source: item.platform || 'community',
        source_display: resolvePlatformDisplay(item.platform, item.source_name, item.author),
        source_type: resolveSourceType(item.platform),
        title: item.title,
        ai_summary: item.sop_content || item.summary || item.content,
        content_raw: item.content || item.summary,
        url: item.url,
        cover_url: item.cover_url || '',
        score: item.score || 85,
        metadata: { author: item.author, is_transcribed: item.is_transcribed }
      });
    } catch (_) {}
  }

  return id;
}

/**
 * Query specialized items (with strict 72-hour freshness window by default)
 */
export function getSpecializedItems({ stream_type = null, platform = null, limit = 40, maxAgeHours = 72, offset = 0, withPagination = false } = {}) {
  const db = ensureIntelTables();
  purgeMockSpecializedItems();

  const limitNum = Math.min(200, Math.max(1, Math.floor(Number(limit) || 40)));
  const offsetNum = Number.isFinite(Number(offset)) ? Math.max(0, Math.floor(Number(offset))) : 0;
  const page = rows => {
    const total = Number(rows[0]?.total_count || 0);
    const items = rows.map(({ total_count, ...r }) => ({ ...r, top_comments: safeJsonParse(r.top_comments_json, []), keyframes: safeJsonParse(r.keyframes_json, []), axes: safeJsonParse(r.axes_json, {}), transcribe_status: Number(r.is_transcribed || 0), is_transcribed: Number(r.is_transcribed) === 1 }));
    return withPagination ? { items, total, offset: offsetNum, limit: limitNum, hasMore: offsetNum + items.length < total } : items;
  };
  const hasAgeLimit = Number.isFinite(maxAgeHours) && maxAgeHours > 0;
  const ageHoursVal = hasAgeLimit ? Math.round(maxAgeHours) : null;

  let query = "SELECT *, COUNT(*) OVER() AS total_count FROM intel_specialized_items WHERE 1=1";
  let orderClause = ' ORDER BY datetime(created_at) DESC, id DESC LIMIT ? OFFSET ?';
  const params = [];

  if (hasAgeLimit) {
    query += " AND datetime(created_at) >= datetime('now', '-' || ? || ' hours')";
    params.push(ageHoursVal);
  }

  if (stream_type === 'specialized') {
    query += " AND (stream_type IN ('specialized', 'curated') OR score >= 82)";
    orderClause = ' ORDER BY score DESC, datetime(created_at) DESC, id DESC LIMIT ? OFFSET ?';
  } else if (stream_type === 'curated') {
    query += " AND (stream_type = 'curated' OR is_transcribed = 1 OR sop_content != '' OR score >= 88)";
    orderClause = ' ORDER BY score DESC, datetime(created_at) DESC, id DESC LIMIT ? OFFSET ?';
  } else if (stream_type === 'general') {
    query += " AND (platform IN ('bilibili', 'douyin', 'xiaohongshu') OR stream_type = 'general')";
    orderClause = " ORDER BY datetime(created_at) DESC, id DESC LIMIT ? OFFSET ?";
  } else if (stream_type) {
    query += ' AND stream_type = ?';
    params.push(stream_type);
  }

  if (platform) {
    query += ' AND platform = ?';
    params.push(platform);
  }

  query += orderClause;
  params.push(limitNum, offsetNum);

  const rows = db.prepare(query).all(...params);
  const result = page(rows);
  if (withPagination && !rows.length) {
    const countSql = query.replace('SELECT *, COUNT(*) OVER() AS total_count', 'SELECT COUNT(*) AS total').split(' ORDER BY ')[0];
    result.total = Number(db.prepare(countSql).get(...params.slice(0, -2)).total);
  }
  return result;
}

/**
 * Update SOP, comments, keyframes and transcription details for an item
 */
export function updateSpecializedItemSOP(urlOrId, {
  sopContent = '',
  transcriptionText = '',
  topComments = null,
  keyframes = null,
  isTranscribed = 1
} = {}) {
  const db = ensureIntelTables();
  const now = new Date().toISOString();
  const statusInt = typeof isTranscribed === 'number' ? isTranscribed : (isTranscribed ? 1 : 0);

  if (statusInt < 0) {
    db.prepare(`
      UPDATE intel_specialized_items
      SET is_transcribed = ?,
          updated_at = ?
      WHERE id = ? OR url = ?
    `).run(statusInt, now, urlOrId, urlOrId);
    return;
  }

  const commentsJson = topComments !== null
    ? (typeof topComments === 'string' ? topComments : JSON.stringify(topComments))
    : null;

  const keyframesJson = keyframes !== null
    ? (typeof keyframes === 'string' ? keyframes : JSON.stringify(keyframes))
    : null;

  db.prepare(`
    UPDATE intel_specialized_items
    SET sop_content = ?,
        transcription_text = ?,
        is_transcribed = ?,
        stream_type = CASE WHEN ? != '' THEN 'curated' ELSE stream_type END,
        top_comments_json = CASE WHEN ? IS NOT NULL THEN ? ELSE top_comments_json END,
        keyframes_json = CASE WHEN ? IS NOT NULL THEN ? ELSE keyframes_json END,
        updated_at = ?
    WHERE id = ? OR url = ?
  `).run(
    sopContent || '',
    transcriptionText || '',
    statusInt,
    sopContent || '',
    commentsJson,
    commentsJson || '[]',
    keyframesJson,
    keyframesJson || '[]',
    now,
    urlOrId,
    urlOrId
  );
}

/**
 * Get pending video items waiting for transcription
 */
export function getPendingTranscribeItems(limit = 1) {
  const db = ensureIntelTables();
  // Support Bilibili, Douyin, and Xiaohongshu video items, FIFO by creation
  const rows = db.prepare(`
    SELECT * FROM intel_specialized_items
    WHERE is_transcribed = 0
      AND (
        (platform = 'bilibili' AND url LIKE '%bilibili.com/video/%')
        OR (platform = 'douyin' AND (url LIKE '%douyin.com/video/%' OR url LIKE '%modal_id=%'))
        OR (platform = 'xiaohongshu' AND (url LIKE '%xiaohongshu.com/explore/%' OR url LIKE '%xiaohongshu.com/discovery/item/%'))
      )
      AND url NOT LIKE '%/search/%'
    ORDER BY updated_at DESC, created_at DESC
    LIMIT ?
  `).all(limit);

  return rows.map(r => ({
    ...r,
    top_comments: safeJsonParse(r.top_comments_json, []),
    keyframes: safeJsonParse(r.keyframes_json, []),
    axes: safeJsonParse(r.axes_json, {})
  }));
}


