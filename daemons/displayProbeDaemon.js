import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { killPidTree } from '../services/winProcessUtils.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const logDir = path.join(root, 'data', 'logs', 'display-probe');
const lockFile = path.join(logDir, 'probe.pid');
const script = path.join(root, 'scripts', 'display-probe.js');

let activeChild = null;
let activePid = null;

function running(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

export function startDisplayProbe() {
  try {
    const pid = Number(fs.readFileSync(lockFile, 'utf8').trim());
    if (running(pid)) {
      activePid = pid;
      return pid;
    }
  } catch (_) {}
  const child = spawn(process.execPath, [script], {
    cwd: root,
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  });
  activeChild = child;
  activePid = child.pid;
  child.unref();
  return child.pid;
}

export function stopDisplayProbe() {
  const pids = new Set();
  if (activePid && running(activePid)) {
    pids.add(activePid);
  }
  try {
    const pid = Number(fs.readFileSync(lockFile, 'utf8').trim());
    if (running(pid)) pids.add(pid);
  } catch (_) {}

  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch (_) {}
    killPidTree(pid, { tree: true }).catch(() => {});
  }

  if (activeChild) {
    try { activeChild.kill(); } catch (_) {}
    activeChild = null;
  }
  activePid = null;

  try {
    if (fs.existsSync(lockFile)) {
      fs.rmSync(lockFile, { force: true });
    }
  } catch (_) {}
}
