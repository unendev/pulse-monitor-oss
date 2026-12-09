import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { stateManager } from '../services/stateManager.js';
import {
  isPortListeningAsync,
  killPidTree,
  killPortListeners,
  killProcessByImageName
} from '../services/winProcessUtils.js';

export { isPortListeningAsync };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let geminiProxyProcess = null;
let aiStudioProcess = null;

let isStoppingGemini = false;
let isStoppingAIStudio = false;
let isManualRestartingGemini = false;
let isManualRestartingAIStudio = false;

export async function killPort(port) {
  if (!port) return;
  await killPortListeners(port, { tree: true });
}

export async function killPort7860() {
  await killPort(7860);
  await killPort(7862);
  await killPort(9998);
  await killProcessByImageName('aistudio2api.exe');
  await killProcessByImageName('camoufox.exe');
}

export async function killPort8300() {
  await killPort(8300);
}

// ==========================================
// 1. Gemini 逆向反代服务 (端口 8300)
// ==========================================
export async function startGeminiProxy() {
  const pythonExe = 'C:\\Users\\a1634\\AppData\\Roaming\\uv\\python\\cpython-3.13-windows-x86_64-none\\python.exe';
  const serverDir = path.join(__dirname, 'gemininixiang');
  const serverScript = path.join(serverDir, 'server.py');

  if (!fs.existsSync(serverScript)) {
    stateManager.addLog('warning', '未找到 gemininixiang 路径，跳过 8300 反代引擎拉起');
    return;
  }

  try {
    const listening = await isPortListeningAsync(8300);
    if (listening) {
      console.log('[GeminiProxy] 8300 端口已在监听，无需重复拉起');
      stateManager.addLog('info', '🧠 Gemini 逆向反代服务 (8300端口) 处于监听托管状态');
      return;
    }
  } catch (_) {}

  try {
    const cfgPath = path.join(__dirname, '..', 'config.json');
    let proxy = 'http://127.0.0.1:7897';
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      proxy = cfg.proxy || proxy;
    }

    isStoppingGemini = false;
    geminiProxyProcess = spawn(pythonExe, ['server.py'], {
      cwd: serverDir,
      windowsHide: true,
      env: {
        ...process.env,
        PORT: '8300',
        HTTP_PROXY: proxy,
        HTTPS_PROXY: proxy
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    stateManager.addLog('success', '🧠 Gemini 逆向反代服务 (8300端口) 已启动托管');

    geminiProxyProcess.stdout.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) console.log(`[GeminiProxy] ${msg}`);
    });

    geminiProxyProcess.stderr.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) console.error(`[GeminiProxy ERR] ${msg}`);
    });

    geminiProxyProcess.on('exit', (code, signal) => {
      console.log(`[GeminiProxy] 反代引擎子进程退出 (code: ${code}, signal: ${signal})`);
      geminiProxyProcess = null;
      if (!isManualRestartingGemini && !isStoppingGemini && !process.exitCode) {
        setTimeout(startGeminiProxy, 3000);
      }
    });
  } catch (err) {
    stateManager.addLog('error', `启动 Gemini 反代 (8300) 失败: ${err.message}`);
  }
}

export async function restartGeminiProxy() {
  isManualRestartingGemini = true;
  if (geminiProxyProcess) {
    try {
      geminiProxyProcess.kill('SIGTERM');
    } catch (_) {}
    geminiProxyProcess = null;
  }
  await killPort8300();
  await new Promise(resolve => setTimeout(resolve, 1500));
  isManualRestartingGemini = false;
  await startGeminiProxy();
}

export async function stopGeminiProxy() {
  isStoppingGemini = true;
  if (geminiProxyProcess) {
    try {
      geminiProxyProcess.kill('SIGTERM');
    } catch (_) {}
    geminiProxyProcess = null;
  }
  await killPort8300();
}

// ==========================================
// 2. Google AI Studio 原生服务 (端口 7860)
// ==========================================
export async function startAIStudio() {
  const cfgPath = path.join(__dirname, '..', 'config.json');
  if (fs.existsSync(cfgPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      if (cfg.aistudio && cfg.aistudio.enabled === false) {
        return;
      }
    } catch (_) {}
  }

  const aistudioDir = 'D:\\Study\\Vue-\\AIStudio2API';
  const exePath = path.join(aistudioDir, 'aistudio2api.exe');

  if (!fs.existsSync(exePath)) {
    stateManager.addLog('warning', '未找到 AIStudio2API (aistudio2api.exe) 路径，跳过 7860 引擎拉起');
    return;
  }

  try {
    const listening = await isPortListeningAsync(7860);
    if (listening) {
      console.log('[AIStudio] 7860 端口已在监听，无需重复拉起');
      stateManager.addLog('info', '🧠 AIStudio2API (7860端口) 处于监听托管状态');
      return;
    }
  } catch (_) {}

  // 前置清理任何孤儿进程与残留端口，杜绝死锁与多实例争抢
  await killPort7860();

  try {
    isStoppingAIStudio = false;
    aiStudioProcess = spawn(exePath, ['-open-ui=false'], {
      cwd: aistudioDir,
      windowsHide: true,
      env: {
        ...process.env
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    stateManager.addLog('success', '🧠 AIStudio2API (7860端口) 已启动托管');

    aiStudioProcess.stdout.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) console.log(`[AIStudio] ${msg}`);
    });

    aiStudioProcess.stderr.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) console.error(`[AIStudio ERR] ${msg}`);
    });

    aiStudioProcess.on('exit', (code, signal) => {
      console.log(`[AIStudio] AIStudio2API 子进程退出 (code: ${code}, signal: ${signal})`);
      aiStudioProcess = null;
      if (!isManualRestartingAIStudio && !isStoppingAIStudio && !process.exitCode) {
        setTimeout(startAIStudio, 3000);
      }
    });
  } catch (err) {
    stateManager.addLog('error', `启动 AIStudio2API (7860) 失败: ${err.message}`);
  }
}

export async function restartAIStudio() {
  isManualRestartingAIStudio = true;
  if (aiStudioProcess) {
    if (aiStudioProcess.pid) {
      await killPidTree(aiStudioProcess.pid, { tree: true });
    }
    try {
      aiStudioProcess.kill('SIGTERM');
    } catch (_) {}
    aiStudioProcess = null;
  }
  await killPort7860();
  await new Promise(resolve => setTimeout(resolve, 1500));
  isManualRestartingAIStudio = false;
  await startAIStudio();
}

export async function stopAIStudio() {
  isStoppingAIStudio = true;
  if (aiStudioProcess) {
    if (aiStudioProcess.pid) {
      await killPidTree(aiStudioProcess.pid, { tree: true });
    }
    try {
      aiStudioProcess.kill('SIGTERM');
    } catch (_) {}
    aiStudioProcess = null;
  }
  await killPort7860();
}


let aiStudioWatchdogTimer = null;
let consecutiveFailures = 0;
let lastAutoRestartTime = 0;

export function startAIStudioWatchdog(intervalMs = 45000) {
  if (aiStudioWatchdogTimer) return;
  aiStudioWatchdogTimer = setInterval(async () => {
    if (isStoppingAIStudio || isManualRestartingAIStudio) return;
    const listening = await isPortListeningAsync(7860);
    if (!listening) {
      console.log('[AIStudio Watchdog] 7860 端口未监听，自动拉起');
      await startAIStudio();
      return;
    }
    // 穿透式探活探针：调用 /api/status 校验真实运行状态与可用账号池
    try {
      const res = await fetch('http://127.0.0.1:7860/api/status', {
        headers: { 'Accept': 'application/json' },
        signal: AbortSignal.timeout(8000)
      });
      if (res.ok) {
        const data = await res.json();
        if (data.state === 'RUNNING' && data.accounts && data.accounts.ready > 0) {
          consecutiveFailures = 0;
        } else if (data.accounts && data.accounts.ready === 0) {
          console.warn(`[AIStudio Watchdog] 7860 可用账号数为 0 (state: ${data.state})，等待有效凭证`);
          consecutiveFailures++;
        } else {
          consecutiveFailures++;
        }
      } else {
        consecutiveFailures++;
      }
    } catch (err) {
      consecutiveFailures++;
      console.warn(`[AIStudio Watchdog] 7860 健康探针失败 (${consecutiveFailures}/3): ${err.message}`);
    }

    // 引入与 8300 稳态架构对齐的防抖机制：至少连续 3 次失败且距离上次自动重启超过 10 分钟才准予自愈
    const now = Date.now();
    if (consecutiveFailures >= 3 && (now - lastAutoRestartTime > 600000)) {
      console.warn('[AIStudio Watchdog] ⚠️ 检测到 7860 服务假死且已过冷却期，执行自愈重启...');
      lastAutoRestartTime = now;
      consecutiveFailures = 0;
      await restartAIStudio();
    }
  }, intervalMs);
}
