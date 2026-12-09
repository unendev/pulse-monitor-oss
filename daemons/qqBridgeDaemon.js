import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { stateManager } from '../services/stateManager.js';
import { killPidTree } from '../services/winProcessUtils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.join(__dirname, '..');

let bridgeProcess = null;
let isStopping = false;

export function startQQBridge() {
  const pythonPath = 'C:\\Users\\a1634\\AppData\\Roaming\\uv\\python\\cpython-3.13-windows-x86_64-none\\python.exe';
  const scriptPath = path.join(__dirname, 'qq_db_bridge.py');

  const finalPython = fs.existsSync(pythonPath) ? pythonPath : 'python';

  if (!fs.existsSync(scriptPath)) {
    stateManager.addLog('warning', '未找到 qq_db_bridge.py，QQ 本地数据库桥接跳过启动');
    return;
  }

  try {
    isStopping = false;
    bridgeProcess = spawn(finalPython, [scriptPath], {
      cwd: ROOT_DIR,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    bridgeProcess.stdout.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) console.log(`[QQBridge] ${msg}`);
    });

    bridgeProcess.stderr.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) console.error(`[QQBridge ERR] ${msg}`);
    });

    bridgeProcess.on('exit', (code, signal) => {
      console.log(`[QQBridge] 进程退出 (code: ${code}, signal: ${signal})`);
      bridgeProcess = null;
      if (!isStopping && !process.exitCode) {
        setTimeout(() => {
          if (!bridgeProcess && !isStopping && !process.exitCode) {
            console.log('[QQBridge] 正在重新拉起 QQ 数据库桥接守护进程...');
            startQQBridge();
          }
        }, 5000);
      }
    });

    stateManager.addLog('success', '✅ QQ NT 纯只读数据库桥接守护进程 (36099) 已成功绑定启动');
  } catch (err) {
    stateManager.addLog('error', `启动 QQ 数据库桥接失败: ${err.message}`);
  }
}

export function stopQQBridge() {
  isStopping = true;
  if (bridgeProcess) {
    try {
      if (bridgeProcess.pid) {
        killPidTree(bridgeProcess.pid, { tree: true }).catch(() => {});
      }
      bridgeProcess.kill();
    } catch (_) {}
    bridgeProcess = null;
  }
}
