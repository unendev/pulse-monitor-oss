import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

console.log('=== [PULSE MONITOR STAGE 3: DAEMON GOVERNANCE & LIFECYCLE AUDIT] ===\n');

// ----------------------------------------------------
// Test 1: Complete Lifecycle Hooks in server.js
// ----------------------------------------------------
console.log('[Test 1] Verifying server.js lifecycle cleanup hooks...');
const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'server.js'), 'utf8');

const cleanupFnMatch = serverSrc.match(/async\s+function\s+cleanupChildProcesses\s*\(\)\s*\{([\s\S]*?)\n\}/);
assert.ok(cleanupFnMatch, 'cleanupChildProcesses function must be defined in server.js');
const cleanupBody = cleanupFnMatch[1];

const requiredStoppers = [
  'stopVoiceStackSentinel',
  'stopGeminiTimerMonitor',
  'stopOrderSniffer',
  'stopGeminiProxy',
  'stopAIStudio',
  'stopScreenshotIngest',
  'stopSyncthing',
  'stopMouseGuardDaemon',
  'stopQQBridge',
  'stopChromeBridge',
  'stopDisplayProbe'
];

for (const stopper of requiredStoppers) {
  assert.ok(
    cleanupBody.includes(stopper),
    `cleanupChildProcesses must invoke ${stopper}()`
  );
  console.log(`  OK: cleanupChildProcesses invokes ${stopper}()`);
}

assert.ok(
  cleanupBody.includes('displayProbeTimer') && cleanupBody.includes('clearInterval'),
  'cleanupChildProcesses must clear displayProbeTimer'
);
console.log('  OK: displayProbeTimer is safely cleared on shutdown');

assert.ok(
  serverSrc.includes('startVoiceStackSentinel(60)'),
  'startVoiceStackSentinel must be initialized with 60 seconds interval'
);
console.log('  OK: startVoiceStackSentinel(60) configured');

// ----------------------------------------------------
// Test 2: Recursive Tree Termination in stop-service.bat
// ----------------------------------------------------
console.log('\n[Test 2] Verifying stop-service.bat process tree termination...');
const stopBatSrc = fs.readFileSync(path.join(ROOT_DIR, 'stop-service.bat'), 'utf8');

const requiredPorts = ['3600', '7860', '8300', '13579', '36099'];
for (const port of requiredPorts) {
  assert.ok(
    stopBatSrc.includes(`:${port}`),
    `stop-service.bat must scan and stop listening port ${port}`
  );
  console.log(`  OK: stop-service.bat covers port ${port}`);
}

const taskkillMatches = stopBatSrc.match(/taskkill[^\r\n]+/gi) || [];
assert.ok(taskkillMatches.length >= 5, 'Must have taskkill commands for all ports');

for (const tk of taskkillMatches) {
  const upper = tk.toUpperCase();
  assert.ok(
    upper.includes('/T') && upper.includes('/F') && upper.includes('/PID'),
    `taskkill must use /F /T /PID for recursive tree termination: "${tk.trim()}"`
  );
}
console.log(`  OK: all ${taskkillMatches.length} taskkill commands enforce recursive /F /T /PID flags`);

assert.ok(
  stopBatSrc.includes('probe.pid'),
  'stop-service.bat must clean up display probe pid'
);
console.log('  OK: stop-service.bat cleans up probe.pid');

// ----------------------------------------------------
// Test 3: Precision Orphan Reaper Guardrail & Host Process Topology
// ----------------------------------------------------
console.log('\n[Test 3] Verifying reap_orphan_daemons.ps1 precision guardrail...');
const reaperPath = 'C:\\Users\\a1634\\.gemini\\config\\reap_orphan_daemons.ps1';
assert.ok(fs.existsSync(reaperPath), 'reap_orphan_daemons.ps1 must exist');
const reaperSrc = fs.readFileSync(reaperPath, 'utf8');

assert.ok(
  !reaperSrc.includes('pulse-monitor|universal_miner'),
  'reap_orphan_daemons.ps1 must NOT have unconditional exemption for pulse-monitor'
);
assert.ok(
  reaperSrc.includes('$cmdLine -match "pulse-monitor"'),
  'reap_orphan_daemons.ps1 must have targeted parent check for pulse-monitor'
);
assert.ok(
  reaperSrc.includes('$parent.CreationDate -le $proc.CreationDate'),
  'reap_orphan_daemons.ps1 must verify parent is alive before exempting pulse-monitor'
);
console.log('  OK: reap_orphan_daemons.ps1 precision parent liveness check validated');

// Verify historical orphan PID 26448 is dead
try {
  process.kill(26448, 0);
  assert.fail('PID 26448 should NOT be running');
} catch (e) {
  assert.ok(e.code === 'ESRCH', 'PID 26448 was safely reaped');
  console.log('  OK: historical orphan PID 26448 is dead');
}

// ----------------------------------------------------
// Test 4: VoiceStackSentinel Polling Frequency Relaxation
// ----------------------------------------------------
console.log('\n[Test 4] Verifying voiceStackSentinel polling frequency relaxation...');
const sentinelSrc = fs.readFileSync(path.join(ROOT_DIR, 'daemons', 'voiceStackSentinel.js'), 'utf8');
assert.ok(
  sentinelSrc.includes('intervalSeconds = 60'),
  'voiceStackSentinel default interval must be 60 seconds (relaxed from 15s)'
);
console.log('  OK: voiceStackSentinel default interval relaxed to 60s');

// ----------------------------------------------------
// Test 5: Async File Writing & SSE Client Disconnect Abort
// ----------------------------------------------------
console.log('\n[Test 5] Verifying async writeFile and SSE abort handling...');
const ytSrc = fs.readFileSync(path.join(ROOT_DIR, 'routes', 'youtubeOffline.js'), 'utf8');
const syncWriteMatches = ytSrc.match(/fs\.writeFileSync/g) || [];
assert.strictEqual(syncWriteMatches.length, 0, 'youtubeOffline.js must have 0 fs.writeFileSync calls');
assert.ok(
  ytSrc.includes('await fs.promises.writeFile'),
  'youtubeOffline.js must use await fs.promises.writeFile'
);
console.log('  OK: youtubeOffline.js has 0 sync writes, fully async');

const servicesSrc = fs.readFileSync(path.join(ROOT_DIR, 'routes', 'services.js'), 'utf8');
assert.ok(
  servicesSrc.includes("req.on('close', onClientClose)") || servicesSrc.includes('req.on("close", onClientClose)'),
  'services.js /api/chat must listen to req close event'
);
assert.ok(
  servicesSrc.includes('clientAbortController.abort()'),
  'services.js /api/chat must abort upstream on client disconnect'
);
assert.ok(
  servicesSrc.includes('clientAbortController.signal'),
  'services.js /api/chat must bind clientAbortController.signal to upstream fetch'
);
console.log('  OK: services.js /api/chat SSE has client disconnect abort controller wired');

// ----------------------------------------------------
// Test 6: Functional DisplayProbe Daemon Lifecycle
// ----------------------------------------------------
console.log('\n[Test 6] Functional DisplayProbe start/stop lifecycle verification...');
const { startDisplayProbe, stopDisplayProbe } = await import('../daemons/displayProbeDaemon.js');
const testPid = startDisplayProbe();
assert.ok(Number.isInteger(testPid) && testPid > 0, `startDisplayProbe must return valid PID: ${testPid}`);

// Verify process is alive
let isAlive = false;
try {
  process.kill(testPid, 0);
  isAlive = true;
} catch (_) {}
assert.ok(isAlive, `Display probe process ${testPid} must be running`);
console.log(`  OK: DisplayProbe successfully spawned with PID ${testPid}`);

// Stop probe
stopDisplayProbe();
// Give Windows up to 1 second to reap the process
let probeTerminated = false;
for (let i = 0; i < 20; i++) {
  await new Promise(r => setTimeout(r, 100));
  try {
    process.kill(testPid, 0);
  } catch (err) {
    if (err.code === 'ESRCH') {
      probeTerminated = true;
      break;
    }
  }
}
assert.ok(probeTerminated, `Display probe process ${testPid} must terminate after stopDisplayProbe()`);
console.log(`  OK: DisplayProbe PID ${testPid} cleanly terminated by stopDisplayProbe()`);

const lockFilePath = path.join(ROOT_DIR, 'data', 'logs', 'display-probe', 'probe.pid');
assert.ok(!fs.existsSync(lockFilePath), 'probe.pid lock file must be removed after stopDisplayProbe()');
console.log('  OK: probe.pid lock file cleanly unlinked');

console.log('\n=== ALL STAGE 3 GOVERNANCE VERIFICATIONS PASSED (6/6) ===');
