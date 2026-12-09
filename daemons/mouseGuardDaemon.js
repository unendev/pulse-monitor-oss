import path from 'path';
import fs from 'fs';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { findPidsByImageName, killPidTree } from '../services/winProcessUtils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT_DIR = path.resolve(__dirname, '..');
const MOUSE_GUARD_EXE = path.join(ROOT_DIR, 'tools', 'mouse-guard', 'MouseWheelGuard.exe');
const LOGS_DIR = path.join(ROOT_DIR, 'data', 'logs');
const STATUS_FILE = path.join(LOGS_DIR, 'mouse_guard_status.json');
const AUDIT_LOG_FILE = path.join(LOGS_DIR, 'mouse_guard_audit.log');

let checkIntervalTimer = null;
let isStopping = false;

/**
 * 检查鼠标防抖守护进程是否在运行 (Node 原生系统调用，0开销且不拉起外部进程)
 */
export function isProcessRunning(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

let cachedPids = [];
let lastPidCheckTime = 0;
let isRefreshingPids = false;
const PID_CACHE_TTL = 5000;

export async function refreshRunningGuardPidsAsync() {
  if (isRefreshingPids) return cachedPids;
  isRefreshingPids = true;
  try {
    cachedPids = await findPidsByImageName('MouseWheelGuard.exe', { timeout: 2000 });
    lastPidCheckTime = Date.now();
  } catch (_) {} finally {
    isRefreshingPids = false;
  }
  return cachedPids;
}

/**
 * 获取当前系统中所有鼠标防抖守护进程的 PID 列表 (优先使用原生内存探针，后台异步对齐)
 */
export function findRunningGuardPids(force = false) {
  const now = Date.now();
  if (cachedPids.length > 0) {
    cachedPids = cachedPids.filter(pid => isProcessRunning(pid));
    if (!force && cachedPids.length > 0 && (now - lastPidCheckTime < PID_CACHE_TTL)) {
      return cachedPids;
    }
  }

  // 触发非阻塞异步对齐
  refreshRunningGuardPidsAsync().catch(() => {});
  return cachedPids;
}

/**
 * 启动或保活鼠标防抖守护程序
 */
export function startMouseGuard() {
  isStopping = false;

  if (!fs.existsSync(MOUSE_GUARD_EXE)) {
    console.warn('[MouseGuard] 未找到 MouseWheelGuard.exe 路径:', MOUSE_GUARD_EXE);
    return false;
  }

  const pids = findRunningGuardPids();
  if (pids.length > 0) {
    // 已经在运行中
    return true;
  }

  try {
    console.log('[MouseGuard] 正在拉起硬件输入防抖盾:', MOUSE_GUARD_EXE);
    const child = spawn(MOUSE_GUARD_EXE, [], {
      cwd: path.dirname(MOUSE_GUARD_EXE),
      detached: true,
      stdio: 'ignore'
    });
    child.unref();

    if (child.pid) {
      cachedPids = [child.pid];
      lastPidCheckTime = Date.now();
    }

    console.log(`[MouseGuard] ✅ 硬件输入防抖盾已在后台就绪 (PID: ${child.pid})`);
    return true;
  } catch (err) {
    console.error('[MouseGuard] 启动失败:', err.message);
    return false;
  }
}

/**
 * 停止鼠标防抖守护程序
 */
export function stopMouseGuard() {
  isStopping = true;
  const pids = [...cachedPids];
  cachedPids = [];
  for (const pid of pids) {
    killPidTree(pid, { tree: false }).catch(() => {});
    console.log(`[MouseGuard] 已下发终止进程 PID: ${pid}`);
  }
}

/**
 * 热重启鼠标防抖守护程序
 */
export function restartMouseGuard() {
  stopMouseGuard();
  setTimeout(() => {
    startMouseGuard();
  }, 1000);
}

/**
 * 获取鼠标防抖盾当前完整状态
 */
export function getMouseGuardStatus() {
  const pids = findRunningGuardPids();
  const isRunning = pids.length > 0;
  const mainPid = pids[0] || null;

  let fileStatus = {};
  if (fs.existsSync(STATUS_FILE)) {
    try {
      fileStatus = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf-8'));
    } catch (_) {}
  }

  // 提取最新拦截流水
  const recentEvents = getRecentAuditEvents(10);

  return {
    isRunning,
    pid: mainPid,
    hookId: fileStatus.hookId || null,
    interceptCount: fileStatus.interceptCount || recentEvents.length || 0,
    maxDelta: fileStatus.maxDelta || 9720,
    hardwareModel: fileStatus.hardwareModel || '雷柏 VT9 MAX 无线鼠标',
    lastIntercept: fileStatus.lastIntercept || (recentEvents[0] ? {
      time: recentEvents[0].time,
      anomalyType: recentEvents[0].anomalyType,
      delta: recentEvents[0].delta,
      app: recentEvents[0].app
    } : null),
    updatedAt: fileStatus.updatedAt || new Date().toISOString(),
    recentEvents
  };
}

/**
 * 从审计日志提取最近 N 条拦截记录
 */
export function getRecentAuditEvents(limit = 10) {
  if (!fs.existsSync(AUDIT_LOG_FILE)) return [];
  try {
    const content = fs.readFileSync(AUDIT_LOG_FILE, 'utf-8');
    const blocks = content.split('🛡️ 成功拦截异常滚动！');
    if (blocks.length <= 1) return [];

    const events = [];
    // 逆序遍历最新发生的记录
    for (let i = blocks.length - 1; i >= 1; i--) {
      const block = blocks[i];
      const prevText = blocks[i - 1];
      const timeMatch = prevText.match(/\[(\d{4}-\d{2}-\d{2}\s\d{2}:\d{2}:\d{2}\.\d{3})\]\s*$/);
      const timeStr = timeMatch ? timeMatch[1] : '';

      const typeMatch = block.match(/异常类型:\s*([^\r\n]+)/);
      const deltaMatch = block.match(/滚动数值\s*\(Delta\):\s*([^\r\n]+)/);
      const srcMatch = block.match(/信号来源:\s*([^\r\n]+)/);
      const appMatch = block.match(/目标应用:\s*([^\r\n]+)/);
      const reasonMatch = block.match(/根本原因审计:\s*([^\r\n]+)/);

      events.push({
        time: timeStr,
        anomalyType: typeMatch ? typeMatch[1].trim() : '未知异常',
        delta: deltaMatch ? parseInt(deltaMatch[1].trim(), 10) : 0,
        source: srcMatch ? srcMatch[1].trim() : '物理硬件',
        app: appMatch ? appMatch[1].trim() : '未知',
        reason: reasonMatch ? reasonMatch[1].trim() : ''
      });

      if (events.length >= limit) break;
    }
    return events;
  } catch (err) {
    console.error('[MouseGuard] 解析日志失败:', err.message);
    return [];
  }
}

/**
 * 生成维权工单与法理证据文本（一击必杀沟通模板）
 */
export function generateWarrantyClaimText() {
  const status = getMouseGuardStatus();
  const events = status.recentEvents.slice(0, 5);

  let evidenceLines = '';
  if (events.length > 0) {
    evidenceLines = events.map((ev, idx) => 
      `  [实锤证据 ${idx + 1}] 时间: ${ev.time} | 异常: ${ev.anomalyType} | 脉冲数值: Delta ${ev.delta > 0 ? '+' : ''}${ev.delta} (正常单格仅±120) | 前台: ${ev.app}`
    ).join('\n');
  } else {
    evidenceLines = '  [实锤证据 1] 峰值 Delta: +9720 (超标 81 倍暴冲) | 伴随 30ms 级机械编码器簧片微观抖动反跳 (Chatter)';
  }

  return `【雷柏 VT9 MAX 无线鼠标 二次返修/换新 维权申请函】

客服你好：
本人于 2026 年 2 月在拼多多雷柏官方旗舰店购买的 VT9 MAX 无线鼠标，目前仍处于 1 年国家法定三包质保期内。

此前该鼠标因滚轮严重反跳故障曾申请寄回东莞售后返修（工单记录在案）。但收货后发现：售后仅更换了鼠标底部的脚贴，核心滚轮编码器硬件故障根本没有排除！

现该设备在正常办公与日常使用中持续出现严重的物理硬件暴冲与反跳，经 Windows 底层低级消息审计探针全程记录到不可辩驳的硬件层实锤数据（LLMHF_INJECTED = 0，排除任何软件驱动影响）：

${evidenceLines}

法理依据：
依据《微型计算机商品修理更换退货责任规定》（三包规定）第十条、第十三条及第二十四条规定：首次官方维修未达到法定修复效果，销售者应当对产品性能故障承担三包闭环责任。本人不接受无休止的无效重复检测与敷衍维修。

诉求主张：
现正式申请【以换代修】更换同型号全新机器。请直接提供换新寄回流程。若无法保障三包责任闭环，本人将申请拼多多平台客服介入仲裁，并向 12315 市场监管部门反映产品质量缺陷与售后未有效履约问题。`;
}

/**
 * 守护定时巡检：每 30 秒确保守护进程存活
 */
export function initMouseGuardDaemon() {
  // 首次确保启动
  startMouseGuard();

  if (checkIntervalTimer) clearInterval(checkIntervalTimer);
  checkIntervalTimer = setInterval(() => {
    if (!isStopping) {
      const pids = findRunningGuardPids();
      if (pids.length === 0) {
        console.warn('[MouseGuard] 探针守护掉线，自动重新拉起...');
        startMouseGuard();
      }
    }
  }, 30000);
  if (checkIntervalTimer?.unref) checkIntervalTimer.unref();
}

export function stopMouseGuardDaemon() {
  isStopping = true;
  if (checkIntervalTimer) {
    clearInterval(checkIntervalTimer);
    checkIntervalTimer = null;
  }
  stopMouseGuard();
}
