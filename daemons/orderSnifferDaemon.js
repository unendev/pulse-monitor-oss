import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { stateManager } from '../services/stateManager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.join(__dirname, '..');

let snifferProcess = null;
let isStopping = false;

export function startOrderSniffer() {
  const pythonPath = 'd:\\Study\\Vue-\\wxbot\\.venv\\Scripts\\python.exe';
  const scriptPath = path.join(ROOT_DIR, 'order_sniffer.py');

  if (!fs.existsSync(pythonPath) || !fs.existsSync(scriptPath)) {
    stateManager.addLog('warning', '未找到 Python 虚拟环境或 order_sniffer.py，派单嗅探跳过启动');
    return;
  }

  try {
    isStopping = false;
    snifferProcess = spawn(pythonPath, [scriptPath], {
      cwd: ROOT_DIR,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    snifferProcess.stdout.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) console.log(`[OrderSniffer] ${msg}`);
    });

    snifferProcess.stderr.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) console.error(`[OrderSniffer ERR] ${msg}`);
    });

    snifferProcess.on('exit', (code, signal) => {
      console.log(`[OrderSniffer] 子进程退出 (code: ${code}, signal: ${signal})`);
      snifferProcess = null;
      if (!isStopping && !process.exitCode) {
        setTimeout(() => {
          if (!snifferProcess && !isStopping && !process.exitCode) {
            console.log('[OrderSniffer] 正在重新拉起嗅探守护进程...');
            startOrderSniffer();
          }
        }, 5000);
      }
    });

    stateManager.addLog('success', '✅ 微信派单智能嗅探守护进程已随脉冲服务成功绑定启动');
  } catch (err) {
    stateManager.addLog('error', `启动派单嗅探失败: ${err.message}`);
  }
}

export function stopOrderSniffer() {
  isStopping = true;
  if (snifferProcess) {
    try {
      snifferProcess.kill('SIGTERM');
    } catch (_) {}
    snifferProcess = null;
  }
}
