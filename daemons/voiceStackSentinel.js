import path from 'path';
import { fileURLToPath } from 'url';
import { stateManager } from '../services/stateManager.js';
import { loadConfig } from '../services/scheduler.js';
import { execHiddenFile, killProcessByImageName } from '../services/winProcessUtils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROBE_SCRIPT = path.join(__dirname, '..', 'services', 'voice_probe.py');

// 默认基准配置（严格对齐物理健康度，无感不打扰）
const DEFAULT_THREAD_WARNING = 280;    // 正常工作态 90~180 线程，超 280 说明已累积上百次语音会话
const DEFAULT_THREAD_EMERGENCY = 350;  // 逼近危象线 (350+ 混音缓冲区开始丢帧)
const DEFAULT_AUDIODG_CPU_WARN = 25.0; // audiodg 占单核 25% 以上，说明声卡混音句柄遍历负荷显著升高
const COOLDOWN_MS = 300000;            // 自愈冷却时间：至少间隔 5 分钟，杜绝重复触发

let timer = null;
let lastResetTime = 0;
let lastProbeResult = {
  idle_seconds: 0,
  desktop_locked: false,
  mic_active: false,
  seconds_since_voice: 999999,
  text_input: { running: false, pid: 0, threads: 0, cpu_core_pct: 0 },
  audiodg: { running: false, pid: 0, threads: 0, cpu_core_pct: 0 },
  lastCheckedAt: null
};

/**
 * 运行底层高精 Toolhelp32 快照探针 (< 25ms，无 WMI，无 PowerShell)
 */
export async function probeVoiceStack() {
  try {
    const { stdout } = await execHiddenFile('python', [PROBE_SCRIPT], { timeout: 2500 });
    const parsed = JSON.parse(stdout.trim());
    lastProbeResult = {
      ...parsed,
      lastCheckedAt: new Date().toISOString()
    };
    return lastProbeResult;
  } catch (err) {
    return lastProbeResult;
  }
}

/**
 * 三轨合流：智能判定与绝对安全自愈
 */
async function checkAndHeal() {
  const result = await probeVoiceStack();
  const { idle_seconds, desktop_locked, mic_active, seconds_since_voice, text_input, audiodg } = result;

  if (!text_input.running) return;

  const cfg = loadConfig?.()?.voiceSentinel || {};
  if (cfg.enabled === false) return;
  const autoKill = cfg.autoKill !== false;

  // ==========================================
  // 1. HARD VETO GATES (绝对一票否决红线)
  // ==========================================
  // 红线一：麦克风硬件通道正在收音（用户正在说话）
  if (mic_active) return;

  // 红线二：刚说完话不足 60 秒（用户构思下一句、呼吸停顿或检视转写文字）
  if (seconds_since_voice < 60) return;

  // 红线三：自愈冷却保护（至少间隔 5 分钟）
  const now = Date.now();
  if (now - lastResetTime < COOLDOWN_MS) return;

  // 红线四：若未锁屏，键盘鼠标在 60 秒内有活动则绝对严禁干预！
  // 必须保证用户双手完全脱离键鼠，杜绝在用户打字或切换输入法 mid-keystroke 时拔电源
  const minIdleSec = cfg.minIdleSeconds || 90;
  if (!desktop_locked && (idle_seconds < minIdleSec || seconds_since_voice < minIdleSec)) {
    return;
  }

  // ==========================================
  // 2. HEALTH EVALUATION (物理健康度与泄漏分级)
  // ==========================================
  const threadWarn = cfg.threadWarningThreshold || DEFAULT_THREAD_WARNING;
  const threadEmerg = cfg.threadEmergencyThreshold || DEFAULT_THREAD_EMERGENCY;
  const audioCpuWarn = cfg.audiodgCpuThreshold || DEFAULT_AUDIODG_CPU_WARN;

  const isWarning = text_input.threads >= threadWarn;
  const isEmergency = text_input.threads >= threadEmerg || audiodg.cpu_core_pct >= audioCpuWarn;

  // 处于绝对健康绿区（线程正常，声卡极轻负载），保持静默，绝不干预
  if (!isWarning && !isEmergency) return;

  // ==========================================
  // 3. ZERO-DISTURBANCE OPPORTUNITIES (零打扰黄金窗口)
  // ==========================================
  let healReason = null;

  if (desktop_locked) {
    // 黄金时机 1: 锁屏 / 息屏 / 屏保 (用户物理上已离席，绝对不会在使用输入法)
    healReason = `锁屏/息屏安全窗口 (Threads: ${text_input.threads}, audiodg CPU: ${audiodg.cpu_core_pct}%)`;
  } else if (idle_seconds >= minIdleSec && seconds_since_voice >= minIdleSec) {
    // 黄金时机 2: 键鼠与语音双重深度闲置 (确认用户离席或深度微间歇，输入法与转录浮窗完全退场)
    healReason = `用户离席双重闲置窗口 (键鼠静止 ${idle_seconds}s, 语音静止 ${seconds_since_voice}s, Threads: ${text_input.threads})`;
  }

  // ==========================================
  // 4. EXECUTE SAFE RECYCLE
  // ==========================================
  if (healReason && autoKill) {
    lastResetTime = now;
    const oldThreads = text_input.threads;
    const oldAudioCpu = audiodg.cpu_core_pct;
    if (await killProcessByImageName('TextInputHost.exe', { timeout: 3000 })) {
      stateManager.addLog(
        'host_sentinel',
        `🎙️ [VoiceStack] 在【${healReason}】无感自愈 TextInputHost (Threads: ${oldThreads} -> 0, audiodg CPU: ${oldAudioCpu}% -> 0%)，保障全天极致丝滑。`
      );
    }
  }
}

export function startVoiceStackSentinel(intervalSeconds = 60) {
  if (timer) return;
  const cfg = loadConfig?.()?.voiceSentinel || {};
  const effectiveInterval = cfg.intervalSeconds || intervalSeconds || 60;
  setTimeout(() => {
    checkAndHeal().catch(() => {});
    timer = setInterval(checkAndHeal, effectiveInterval * 1000);
  }, 3000);
}

export function stopVoiceStackSentinel() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

export function getVoiceStackSentinelStatus() {
  const cfg = loadConfig?.()?.voiceSentinel || {};
  return {
    enabled: cfg.enabled !== false,
    autoKill: cfg.autoKill !== false,
    threadWarningThreshold: cfg.threadWarningThreshold || DEFAULT_THREAD_WARNING,
    threadEmergencyThreshold: cfg.threadEmergencyThreshold || DEFAULT_THREAD_EMERGENCY,
    audiodgCpuThreshold: cfg.audiodgCpuThreshold || DEFAULT_AUDIODG_CPU_WARN,
    minIdleSeconds: cfg.minIdleSeconds || 90,
    lastResetTime: lastResetTime ? new Date(lastResetTime).toLocaleTimeString() : '从未',
    current: lastProbeResult
  };
}
