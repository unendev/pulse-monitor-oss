// ==============================================================================
// Agent Hygiene Daemon — 后台 Agent 衍生进程的无人工干预自愈守则
// ------------------------------------------------------------------------------
// 设计要点（与 Pulse Monitor 现有体系保持一致，零重复造轮子）：
//   1. 孤儿收割 → 直接复用既有的 reap_orphan_daemons.ps1
//      （它已具备 PPID 祖先链回溯、监听端口树豁免、自身链豁免，比新写更成熟）
//   2. 指标采集 → scripts/agent-hygiene.ps1 -Mode json
//      （补上既有 hostSentinel 缺失的 CPU/调度维度：上下文切换、内核态占比、进程残留）
//   3. 能效标记 → scripts/agent-hygiene.ps1 -Mode eco -Scope background
//      （EcoQoS / ProcessPowerThrottling，官方支持的后台降级机制）
//   4. 双硬门禁 → 任何动作前必须先过「用户闲置」闸门，杜绝打断键鼠操作
//
// 红线：本守护进程绝不调用 EmptyWorkingSet / SetProcessWorkingSetSize，
//       绝不触碰工作集（避免缺页中断风暴导致全应用暴死）。
// ==============================================================================

import path from 'path';
import { fileURLToPath } from 'url';
import { stateManager } from '../services/stateManager.js';
import { loadConfig } from '../services/scheduler.js';
import { execHiddenFile } from '../services/winProcessUtils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HYGIENE_SCRIPT = path.join(__dirname, '..', 'scripts', 'agent-hygiene.ps1');
const IDLE_PROBE_SCRIPT = path.join(__dirname, '..', 'services', 'host_probe.py');
const ORPHAN_REAPER_SCRIPT = 'C:\\Users\\a1634\\.gemini\\config\\reap_orphan_daemons.ps1';

// 触发阈值（全部基于现场实测基线，可在 config.json 的 agentHygiene 块覆盖）
const DEFAULTS = {
  intervalSeconds: 180,
  autoReap: true,
  ecoQos: true,
  // —— 用户活跃判定 ——
  activeIdleSeconds: 60,        // 键鼠闲置 < 60s 视为「用户在场」，此时才需要保护前台
  ecoReleaseIdleSeconds: 600,   // 闲置 >= 10min 视为「无人值守」，撤销能效标记让 Agent 全速跑完
  // —— 收割闸门 ——
  reapMinIdleSeconds: 600,      // 至少闲置 10min 才允许杀进程（绝不在用户操作时收割）
  reapCooldownSeconds: 1800,    // 两轮收割最小间隔 30min
  // —— 触发阈值（任一越线即视为该治理） ——
  processWarn: 400,
  ctxSwitchWarn: 40000,
  privWarn: 12,
  commitWarnPercent: 88,
  // —— 能效候选保护名单（正则，命中则永不降级） ——
  protectRegex: 'server\\.js|language_server|Antigravity|weixin|pulse-monitor|multica|codegraph|blender|chromeBridge|aiStudio'
};

let timer = null;
let ecoApplied = false;
let lastReapTime = 0;
let lastCheckAt = null;
let lastDecision = '未启动';
let lastSnapshot = null;
let lastEcoResult = null;

function cfgOf() {
  const c = loadConfig?.()?.agentHygiene || {};
  return {
    ...DEFAULTS,
    ...Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined && v !== null))
  };
}

/** 真实键鼠闲置秒数；探测失败按「用户在场」从严处理（返回 0，即不允许任何破坏性动作） */
export async function probeIdleSeconds() {
  try {
    const { stdout } = await execHiddenFile('python', [IDLE_PROBE_SCRIPT], { timeout: 2500 });
    const parsed = JSON.parse(stdout.trim());
    const idle = Number(parsed.idle_seconds);
    return Number.isFinite(idle) ? Math.max(0, idle) : 0;
  } catch (_) {
    return 0; // 从严：宁可不动，也不打断用户
  }
}

/** 采集一次 JSON 指标快照（含 CPU/调度/进程残留/孤儿） */
export async function sampleHygiene() {
  const { stdout } = await execHiddenFile(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', HYGIENE_SCRIPT, '-Mode', 'json'],
    { timeout: 30000 }
  );
  const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop() || '{}';
  return JSON.parse(line);
}

/** 前台/后台能效核动态标记：enable=true 降级后台，false 恢复 */
export async function applyEcoQos(enable, protectRegex) {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', HYGIENE_SCRIPT, '-Mode', 'eco', '-Scope', 'background'];
  if (!enable) args.push('-Clear');
  if (protectRegex) args.push('-Protect', protectRegex);
  const { stdout } = await execHiddenFile('powershell', args, { timeout: 20000 });
  const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop() || '{}';
  return JSON.parse(line);
}

/** 复用既有成熟孤儿收割器（PPID 祖先链 + 监听端口树豁免） */
export async function reapOrphanShells() {
  const { stdout } = await execHiddenFile(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ORPHAN_REAPER_SCRIPT, '-Silent'],
    { timeout: 40000 }
  );
  return stdout.trim();
}

/** 判定是否需要治理，返回命中的理由列表 */
export function evaluateTriggers(snap, cfg) {
  const reasons = [];
  if (!snap) return reasons;
  if ((snap.Processes ?? 0) >= cfg.processWarn) reasons.push(`进程数 ${snap.Processes} >= ${cfg.processWarn}`);
  if ((snap.CtxSwitchPerSec ?? 0) >= cfg.ctxSwitchWarn) reasons.push(`上下文切换 ${snap.CtxSwitchPerSec}/s >= ${cfg.ctxSwitchWarn}`);
  if ((snap.PrivPct ?? 0) >= cfg.privWarn) reasons.push(`内核态 ${snap.PrivPct}% >= ${cfg.privWarn}%`);
  if ((snap.CommitPercent ?? 0) >= cfg.commitWarnPercent) reasons.push(`提交内存 ${snap.CommitPercent}% >= ${cfg.commitWarnPercent}%`);
  return reasons;
}

/** 单轮自愈循环（导出以便测试与外部一键调用） */
export async function runAgentHygieneCycle(options = {}) {
  const cfg = { ...cfgOf(), ...options };
  if (cfg.enabled === false) return { skipped: true, reason: 'agentHygiene.disabled' };

  const now = Date.now();
  lastCheckAt = new Date(now).toISOString();

  let snap = null;
  try {
    snap = await sampleHygiene();
    lastSnapshot = snap;
  } catch (err) {
    lastDecision = `采样失败: ${err.message}`;
    return { success: false, error: err.message };
  }

  let idle = await probeIdleSeconds();
  if (options.forceIdleSeconds != null) idle = options.forceIdleSeconds;

  const result = {
    success: true,
    idleSeconds: idle,
    snapshot: {
      processes: snap.Processes,
      ctxSwitchPerSec: snap.CtxSwitchPerSec,
      privPct: snap.PrivPct,
      burnTotalPct: snap.burnTotalPct,
      commitPercent: snap.CommitPercent,
      orphans: snap.orphans?.count ?? 0
    },
    eco: null,
    reap: null,
    reasons: []
  };

  // ---------------------------------------------------------------
  // A. 前/后台能效核动态标记
  //    在用户操作时把后台衍生进程降级到 E 核，保护前台 P 核响应
  // ---------------------------------------------------------------
  if (cfg.ecoQos !== false) {
    const userActive = idle < cfg.activeIdleSeconds;
    const shouldRelease = idle >= cfg.ecoReleaseIdleSeconds;

    if (userActive && !ecoApplied) {
      try {
        const eco = await applyEcoQos(true, cfg.protectRegex);
        ecoApplied = true;
        lastEcoResult = eco;
        result.eco = { action: 'mark', ...eco };
        stateManager.addLog('host_sentinel',
          `⚡ [AgentHygiene] 用户在场（闲置 ${idle}s），已将 ${eco.applied} 个后台 Agent 衍生进程标记为 EcoQoS 能效调度，前台保护 P 核`);
      } catch (err) {
        stateManager.addLog('host_sentinel_err', `[AgentHygiene] 能效标记失败: ${err.message}`);
      }
    } else if (!userActive && shouldRelease && ecoApplied) {
      try {
        const eco = await applyEcoQos(false, cfg.protectRegex);
        ecoApplied = false;
        lastEcoResult = eco;
        result.eco = { action: 'release', ...eco };
        stateManager.addLog('host_sentinel',
          `⚡ [AgentHygiene] 无人值守（闲置 ${Math.round(idle / 60)}min），已解除 ${eco.applied} 个进程的能效限制，Agent 全速收敛`);
      } catch (err) {
        stateManager.addLog('host_sentinel_err', `[AgentHygiene] 能效恢复失败: ${err.message}`);
      }
    }
  }

  // ---------------------------------------------------------------
  // B. 门禁式孤儿收割
  //    三重门禁：指标越线 + 用户闲置达标 + 冷却期已过
  // ---------------------------------------------------------------
  const reasons = evaluateTriggers(snap, cfg);
  result.reasons = reasons;
  const cooldownOk = (now - lastReapTime) >= cfg.reapCooldownSeconds * 1000;
  const idleOk = idle >= cfg.reapMinIdleSeconds;

  if (cfg.autoReap !== false && reasons.length > 0 && idleOk && cooldownOk) {
    lastReapTime = now;
    try {
      const out = await reapOrphanShells();
      result.reap = { executed: true, output: out };
      stateManager.addLog('host_sentinel',
        `🧹 [AgentHygiene] 自愈收割完成（闲置 ${Math.round(idle / 60)}min | ${reasons.join(' / ')}）: ${out}`);
      // 收割后重新采样，让仪表盘立即反映真实结果
      try { lastSnapshot = await sampleHygiene(); } catch (_) {}
    } catch (err) {
      result.reap = { executed: false, error: err.message };
      stateManager.addLog('host_sentinel_err', `[AgentHygiene] 收割失败: ${err.message}`);
    }
  } else if (cfg.autoReap !== false && reasons.length > 0) {
    result.reap = { executed: false, skippedBy: idleOk ? 'cooldown' : 'user-active' };
    lastDecision = idleOk ? '冷却期内，跳过收割' : `用户在场（闲置 ${idle}s），拒绝收割`;
  } else {
    lastDecision = reasons.length ? '未满足执行条件' : '指标健康，无需治理';
  }

  stateManager.updateHeartbeat('agentHygiene', {
    status: reasons.length ? 'warning' : 'ok',
    idleSeconds: idle,
    ecoApplied,
    lastCheck: new Date(now).toLocaleTimeString()
  });
  stateManager.set('agentHygiene', { ...result, lastDecision, at: lastCheckAt });

  return result;
}

export function startAgentHygieneDaemon(intervalSeconds = 180) {
  if (timer) return;
  const cfg = cfgOf();
  const effectiveInterval = cfg.intervalSeconds || intervalSeconds || 180;
  // 启动后延迟 45s 再首次执行，避免与服务器冷启动抢资源
  setTimeout(() => {
    runAgentHygieneCycle().catch(() => {});
    timer = setInterval(() => { runAgentHygieneCycle().catch(() => {}); }, effectiveInterval * 1000);
  }, 45000);
}

export function stopAgentHygieneDaemon() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

export function getAgentHygieneStatus() {
  const cfg = cfgOf();
  return {
    enabled: cfg.enabled !== false,
    autoReap: cfg.autoReap !== false,
    ecoQos: cfg.ecoQos !== false,
    intervalSeconds: cfg.intervalSeconds,
    ecoApplied,
    lastReapTime: lastReapTime ? new Date(lastReapTime).toLocaleTimeString() : '从未',
    lastCheckAt,
    lastDecision,
    lastEcoResult,
    snapshot: lastSnapshot
      ? {
          processes: lastSnapshot.Processes,
          handles: lastSnapshot.Handles,
          threads: lastSnapshot.Threads,
          ctxSwitchPerSec: lastSnapshot.CtxSwitchPerSec,
          privPct: lastSnapshot.PrivPct,
          burnTotalPct: lastSnapshot.burnTotalPct,
          commitPercent: lastSnapshot.CommitPercent,
          uptimeHours: lastSnapshot.UptimeHours,
          residue: lastSnapshot.residue,
          orphans: lastSnapshot.orphans,
          topBurn: lastSnapshot.topBurn
        }
      : null
  };
}
