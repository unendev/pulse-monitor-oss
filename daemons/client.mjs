import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const PORT = 13579;
const HOST = '127.0.0.1';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = path.join(__dirname, 'chromeBridgeWorker.mjs');

function trySpawnWorker() {
  try {
    const child = spawn(process.execPath, [WORKER_SCRIPT], {
      cwd: __dirname,
      detached: true,
      windowsHide: true,
      stdio: 'ignore'
    });
    child.unref();
    return true;
  } catch (_) {
    return false;
  }
}

function connectToBridge(allowSpawn = true) {
  const socket = net.connect(PORT, HOST, () => {
    process.stdin.pipe(socket);
    socket.pipe(process.stdout);
  });

  socket.on('error', async (err) => {
    if (allowSpawn && err.code === 'ECONNREFUSED') {
      socket.destroy();
      if (trySpawnWorker()) {
        // Poll briefly for chromeBridgeWorker.mjs to bind 13579
        const deadline = Date.now() + 3500;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 200));
          const probe = await new Promise((resolve) => {
            const s = net.connect(PORT, HOST, () => {
              s.destroy();
              resolve(true);
            });
            s.once('error', () => {
              s.destroy();
              resolve(false);
            });
          });
          if (probe) {
            connectToBridge(false);
            return;
          }
        }
      }
      console.error(`[Client Bridge Error]: Pulse ChromeBridgeWorker (${HOST}:${PORT}) is offline and auto-start timed out: ${err.message}`);
      process.exit(1);
    }
    console.error(`[Client Bridge Error]: Failed to connect to Pulse ChromeBridge (${HOST}:${PORT}): ${err.message}`);
    process.exit(1);
  });

  socket.on('close', () => {
    process.exit(0);
  });
}

connectToBridge(true);
