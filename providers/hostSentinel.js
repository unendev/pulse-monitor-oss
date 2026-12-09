import os from 'os';
import fs from 'fs';
import path from 'path';
import { execHiddenFile, killProcessByImageName } from '../services/winProcessUtils.js';

const LOG_PATH = 'C:\\Users\\a1634\\.gemini\\config\\reap_orphan_daemons.log';
const REAPER_SCRIPT = 'C:\\Users\\a1634\\.gemini\\config\\reap_orphan_daemons.ps1';
const ANTIGRAVITY_PRUNE_LOG = path.join(os.homedir(), '.gemini', 'config', 'prune_antigravity_logs.log');

function formatUptime(seconds) {
  if (!seconds || seconds <= 0) return '刚启动';
  const d = Math.floor(seconds / (3600 * 24));
  const h = Math.floor((seconds % (3600 * 24)) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const parts = [];
  if (d > 0) parts.push(`${d}天`);
  if (h > 0) parts.push(`${h}小时`);
  parts.push(`${m}分`);
  return parts.join(' ');
}

let cachedCommit = null;
let lastCommitFetchTime = 0;

export async function fetchHostMetrics(forceRefresh = false) {
  const uptimeSeconds = os.uptime();
  const uptimeFormatted = formatUptime(uptimeSeconds);
  const totalRamGB = +(os.totalmem() / (1024 ** 3)).toFixed(1);
  const freeRamGB = +(os.freemem() / (1024 ** 3)).toFixed(1);
  const usedRamGB = +(totalRamGB - freeRamGB).toFixed(1);

  // Commit / Virtual memory & Voice Input Stack via PowerShell with 120s cache
  const now = Date.now();
  if (forceRefresh || !cachedCommit || (now - lastCommitFetchTime > 120000)) {
    try {
      const psScript = "$os = Get-CimInstance Win32_OperatingSystem; $v = Get-Process TextInputHost, audiodg -ErrorAction SilentlyContinue; $tiMem = [math]::Round((($v | Where-Object ProcessName -eq 'TextInputHost' | Measure-Object -Property WorkingSet64 -Sum).Sum / 1MB), 1); $tiH = ($v | Where-Object ProcessName -eq 'TextInputHost' | Measure-Object -Property Handles -Sum).Sum; $adMem = [math]::Round((($v | Where-Object ProcessName -eq 'audiodg' | Measure-Object -Property WorkingSet64 -Sum).Sum / 1MB), 1); $adH = ($v | Where-Object ProcessName -eq 'audiodg' | Measure-Object -Property Handles -Sum).Sum; [PSCustomObject]@{ CommitUsedGB = [math]::Round(($os.TotalVirtualMemorySize - $os.FreeVirtualMemory) / 1MB, 1); CommitTotalGB = [math]::Round($os.TotalVirtualMemorySize / 1MB, 1); TextInputMemMB = $(if ($tiMem) { $tiMem } else { 0 }); TextInputHandles = $(if ($tiH) { $tiH } else { 0 }); AudiodgMemMB = $(if ($adMem) { $adMem } else { 0 }); AudiodgHandles = $(if ($adH) { $adH } else { 0 }) } | ConvertTo-Json -Compress";
      const { stdout } = await execHiddenFile('powershell', ['-NoProfile', '-Command', psScript], { timeout: 6000 });
      const parsed = JSON.parse(stdout.trim());
      const tiMB = Number(parsed.TextInputMemMB) || 0;
      cachedCommit = {
        commitUsedGB: parsed.CommitUsedGB,
        commitTotalGB: parsed.CommitTotalGB,
        commitPercent: Math.round((parsed.CommitUsedGB / parsed.CommitTotalGB) * 100),
        voiceStack: {
          textInputMemMB: tiMB,
          textInputHandles: Number(parsed.TextInputHandles) || 0,
          audiodgMemMB: Number(parsed.AudiodgMemMB) || 0,
          audiodgHandles: Number(parsed.AudiodgHandles) || 0,
          isBloated: tiMB >= 350
        }
      };
      lastCommitFetchTime = now;
    } catch (e) {
      if (!cachedCommit) {
        cachedCommit = {
          commitUsedGB: usedRamGB,
          commitTotalGB: totalRamGB,
          commitPercent: Math.round((usedRamGB / totalRamGB) * 100),
          voiceStack: {
            textInputMemMB: 0,
            textInputHandles: 0,
            audiodgMemMB: 0,
            audiodgHandles: 0,
            isBloated: false
          }
        };
      }
    }
  }

  // Read latest reaper log
  let lastReap = {
    timestamp: '未记录',
    killed: 0,
    freedGB: 0,
    raw: '暂无清理记录'
  };

  if (fs.existsSync(LOG_PATH)) {
    try {
      const logContent = fs.readFileSync(LOG_PATH, 'utf-8').trim();
      const lines = logContent.split('\n').filter(Boolean);
      if (lines.length > 0) {
        const lastLine = lines[lines.length - 1];
        lastReap.raw = lastLine;
        // Parse: [2026-10-07 19:19:10] Killed=0 (None) | Commit: ... Freed 0.02G
        const timeMatch = lastLine.match(/\[(.*?)\]/);
        const killMatch = lastLine.match(/Killed=(\d+)/);
        const trimMatch = lastLine.match(/Trimmed=(\d+)/);
        const freedMatch = lastLine.match(/Freed ([\d.-]+)G/);
        const ramFreedMatch = lastLine.match(/\(\+([\d.-]+)G\)/);
        if (timeMatch) lastReap.timestamp = timeMatch[1].split(' ')[1] || timeMatch[1];
        if (killMatch) lastReap.killed = parseInt(killMatch[1], 10);
        if (trimMatch) lastReap.trimmed = parseInt(trimMatch[1], 10);
        if (freedMatch) lastReap.freedGB = parseFloat(freedMatch[1]);
        if (ramFreedMatch) lastReap.ramFreedGB = parseFloat(ramFreedMatch[1]);
      }
    } catch (_) {}
  }

  // Disk metrics for C: drive (via native statfs, 0ms overhead, zero subprocesses)
  let diskC = null;
  try {
    const s = await fs.promises.statfs('C:');
    diskC = {
      freeGB: +(s.bavail * s.bsize / (1024 ** 3)).toFixed(1),
      totalGB: +(s.blocks * s.bsize / (1024 ** 3)).toFixed(1),
      freePercent: Math.round((s.bavail / s.blocks) * 100)
    };
  } catch (_) {}

  // Read latest Antigravity task prune log
  let lastAntigravityPrune = {
    timestamp: '未记录',
    raw: '暂无自净记录'
  };
  if (fs.existsSync(ANTIGRAVITY_PRUNE_LOG)) {
    try {
      const pruneLines = fs.readFileSync(ANTIGRAVITY_PRUNE_LOG, 'utf-8').trim().split('\n').filter(Boolean);
      if (pruneLines.length > 0) {
        lastAntigravityPrune.raw = pruneLines[pruneLines.length - 1];
        const tMatch = lastAntigravityPrune.raw.match(/\[(.*?)\]/);
        if (tMatch) lastAntigravityPrune.timestamp = tMatch[1];
      }
    } catch (_) {}
  }

  return {
    status: 'ok',
    uptimeSeconds,
    uptimeFormatted,
    totalRamGB,
    freeRamGB,
    usedRamGB,
    commitUsedGB: cachedCommit.commitUsedGB,
    commitTotalGB: cachedCommit.commitTotalGB,
    commitPercent: cachedCommit.commitPercent,
    diskC,
    isLowDisk: diskC ? (diskC.freeGB < 10 || diskC.freePercent < 5) : false,
    lastReap,
    lastAntigravityPrune,
    isHighCommit: cachedCommit.commitPercent >= 80,
    voiceStack: cachedCommit.voiceStack,
    fetchedAt: new Date().toISOString()
  };
}

/**
 * 100% 纯原生 Node.js 异步自净守则 (Zero-PowerShell, Zero-child_process, 毫秒级执行)
 * 扫描 Antigravity 历史任务日志，保留近 2 小时活跃会话，清理超过指定天数的 tasks/*.log
 */
export async function pruneAntigravityLogs(daysToKeep = 3) {
  const brainDir = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
  if (!fs.existsSync(brainDir)) {
    return { success: true, count: 0, freedMB: 0, output: '未检测到脑图目录' };
  }

  const limitTime = Date.now() - (daysToKeep * 24 * 3600 * 1000);
  const activeThreshold = Date.now() - (2 * 3600 * 1000); // 2小时内活跃会话豁免
  let count = 0;
  let freedBytes = 0;

  try {
    const entries = await fs.promises.readdir(brainDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const subDir = path.join(brainDir, entry.name);
      try {
        const stat = await fs.promises.stat(subDir);
        if (stat.mtimeMs >= activeThreshold) continue; // 活跃会话保护

        const tasksDir = path.join(subDir, '.system_generated', 'tasks');
        if (!fs.existsSync(tasksDir)) continue;

        const taskFiles = await fs.promises.readdir(tasksDir);
        for (const tf of taskFiles) {
          if (!tf.endsWith('.log')) continue;
          const tPath = path.join(tasksDir, tf);
          try {
            const tStat = await fs.promises.stat(tPath);
            if (tStat.mtimeMs < limitTime) {
              await fs.promises.unlink(tPath);
              count++;
              freedBytes += tStat.size;
            }
          } catch (_) {}
        }
      } catch (_) {}
    }

    const freedMB = +(freedBytes / (1024 * 1024)).toFixed(2);
    const nowStr = new Date().toLocaleString('zh-CN', { hour12: false });
    const logLine = `[${nowStr}] [Antigravity Sentinel] 原生清理 ${count} 个历史日志，释放 ${freedMB} MB (保留天数=${daysToKeep})`;

    // 审计留痕
    try {
      fs.appendFileSync(ANTIGRAVITY_PRUNE_LOG, logLine + '\n', 'utf-8');
    } catch (_) {}

    return {
      success: true,
      count,
      freedMB,
      output: logLine
    };
  } catch (err) {
    return {
      success: false,
      error: err.message
    };
  }
}

export async function reapOrphanDaemons() {
  try {
    const { stdout } = await execHiddenFile(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', REAPER_SCRIPT],
      { timeout: 30000 }
    );
    // Invalidate cache
    lastCommitFetchTime = 0;
    const metrics = await fetchHostMetrics(true);
    return {
      success: true,
      output: stdout.trim(),
      metrics
    };
  } catch (err) {
    return {
      success: false,
      error: err.message
    };
  }
}

export async function resetDwmCompositor() {
  try {
    let method = 'runas';
    try {
      await execHiddenFile('schtasks', ['/run', '/tn', 'Pulse_ResetDWM'], { timeout: 3000 });
      method = 'schtasks';
    } catch (_) {
      await execHiddenFile(
        'powershell',
        ['-NoProfile', '-Command', "Start-Process taskkill -ArgumentList '/f /im dwm.exe' -Verb RunAs -WindowStyle Hidden"],
        { timeout: 5000 }
      );
    }
    lastCommitFetchTime = 0;
    const metrics = await fetchHostMetrics(true);
    return { success: true, method, metrics };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * 重置 Windows 11 语音输入与输入法宿主 (TextInputHost.exe)
 * 释放 400MB+ 累积内存并解除长期开机后 WASAPI 录音与音频通道占用，消除网易云等音频播放微顿挫
 */
export async function resetVoiceStack() {
  try {
    await killProcessByImageName('TextInputHost.exe', { timeout: 3000 });
    lastCommitFetchTime = 0;
    const metrics = await fetchHostMetrics(true);
    return { success: true, metrics };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * 安全修剪长时间闲置的后台开发/Electron 进程物理工作集 (Zero-Crash, Zero-Exit)
 * 基于 Win32 EmptyWorkingSet API，受交互白名单与单轮最大 5 进程预算保护
 */
export async function trimIdleDevWorkingset() {
  try {
    const cleanerScript = 'C:\\Users\\a1634\\.gemini\\config\\skills\\host-system-agent\\scripts\\clean_actions.ps1';
    if (!fs.existsSync(cleanerScript)) {
      return { success: false, error: '未找到内存清理脚本' };
    }
    const { stdout } = await execHiddenFile(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', cleanerScript, '-Action', 'trim-workingset'],
      { timeout: 20000 }
    );
    lastCommitFetchTime = 0;
    const metrics = await fetchHostMetrics(true);
    return {
      success: true,
      output: stdout.trim(),
      metrics
    };
  } catch (err) {
    return {
      success: false,
      error: err.message
    };
  }
}

let isMaintenanceRunning = false;

/**
 * 带有全局互斥锁的顺序自愈流水线 (Sequential Self-Healing Pipeline under Mutex)
 * 解决 Promise.all 并发竞争与指标快照冲突：
 * 1. 采集前快照并上锁
 * 2. 顺序执行孤儿收割 (reapOrphanDaemons)
 * 3. 顺序执行闲置工作集安全修剪 (trimIdleDevWorkingset, 受白名单与最大5进程预算保护)
 * 4. 顺序执行 Antigravity 历史任务日志自净 (pruneAntigravityLogs)
 * 5. 采集统一后快照并释放锁
 */
export async function runSequentialMaintenancePipeline(options = {}) {
  if (isMaintenanceRunning) {
    return {
      success: false,
      skipped: true,
      reason: '维护管线正在执行中，已自动跳过重复触发'
    };
  }

  isMaintenanceRunning = true;
  const startedAt = Date.now();

  try {
    // 步骤 1：顺序执行孤儿收割
    const reap = await reapOrphanDaemons();

    // 步骤 2：顺序执行闲置工作集安全修剪
    let trim = null;
    if (options.trimWorkingset !== false) {
      trim = await trimIdleDevWorkingset();
    }

    // 步骤 3：历史日志清理
    let prune = null;
    if (options.pruneLogs !== false) {
      prune = await pruneAntigravityLogs(options.daysToKeep || 3);
    }

    // 步骤 4：刷新统一指标
    lastCommitFetchTime = 0;
    const finalMetrics = await fetchHostMetrics(true);

    return {
      success: true,
      durationMs: Date.now() - startedAt,
      reap,
      trim,
      prune,
      metrics: finalMetrics
    };
  } finally {
    isMaintenanceRunning = false;
  }
}


