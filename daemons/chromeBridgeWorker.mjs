import { retainBrowserConnection } from './chromeBridgeLifecycle.mjs';
import 'file:///E:/Tool/npm_global/node_modules/chrome-devtools-mcp/build/src/utils/polyfill.js';
import net from 'node:net';
import { ConfigParser } from 'file:///E:/Tool/npm_global/node_modules/chrome-devtools-mcp/build/src/config/ConfigParser.js';
import { BrowserManager } from 'file:///E:/Tool/npm_global/node_modules/chrome-devtools-mcp/build/src/BrowserManager.js';
import { McpServer } from 'file:///E:/Tool/npm_global/node_modules/chrome-devtools-mcp/build/src/index.js';
import { StdioServerTransport } from 'file:///E:/Tool/npm_global/node_modules/chrome-devtools-mcp/build/src/third_party/index.js';
import { VERSION } from 'file:///E:/Tool/npm_global/node_modules/chrome-devtools-mcp/build/src/version.js';

const PORT = 13579;
const HOST = '127.0.0.1';

// Prevent process crash if parent closes stdout/stderr pipe
process.stdout?.on('error', (err) => { if (err.code === 'EPIPE') return; });
process.stderr?.on('error', (err) => { if (err.code === 'EPIPE') return; });

import path from 'node:path';
import os from 'node:os';

const userDataDir = path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'User Data');

// Configure CLI arguments for chrome-devtools-mcp
process.argv = [
  'node',
  'chromeBridgeWorker.mjs',
  '--no-usage-statistics',
  '--no-performance-crux',
  '--autoConnect',
  '--userDataDir',
  userDataDir
];

const configParser = new ConfigParser(VERSION);
const serverConfig = configParser.parseConfig();
serverConfig.resolved.usageStatistics = false;
serverConfig.resolved.performanceCrux = false;

// Create single persistent BrowserManager holding the authorized Chrome WebSocket connection
const browserManager = new BrowserManager(serverConfig);

const realBrowserClose = retainBrowserConnection(browserManager);

// Lazy connection model: Do NOT eagerly connect on boot to prevent spontaneous Chrome dialogs during Pulse/Tray restarts.
// The connection will be established and locked on first actual tool usage.

const server = net.createServer((socket) => {
  let mcp = null;
  let isInitialized = false;

  // Real MCP clients (like client.mjs) send JSON-RPC stdio data immediately.
  // Health probes (like testTcpLatency / isPortListeningAsync) disconnect without sending data.
  const onFirstData = async (chunk) => {
    isInitialized = true;
    socket.pause();
    try {
      mcp = await McpServer.from(serverConfig, { browserManager });
      const transport = new StdioServerTransport(socket, socket);
      await mcp.connect(transport);
      socket.unshift(chunk);
      socket.resume();
    } catch (err) {
      console.error('[ChromeBridgeWorker CLIENT ERROR]', err?.stack || err);
      socket.destroy();
    }
  };

  socket.once('data', onFirstData);

  socket.on('close', async () => {
    socket.off('data', onFirstData);
    if (mcp && isInitialized) {
      try {
        await mcp.close();
      } catch (_) {}
    }
  });

  socket.on('error', (err) => {
    if (err.code !== 'ECONNRESET') {
      console.error('[ChromeBridgeWorker SOCKET ERR]', err.message);
    }
  });
});

server.on('error', (err) => {
  console.error('[ChromeBridgeWorker SERVER ERROR]', err.code, err.message);
  if (err.code === 'EADDRINUSE') {
    // Port already bound by another daemon instance
    process.exit(0);
  } else {
    console.error('[ChromeBridgeWorker ERR]', err);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[ChromeBridgeWorker] Persistent bridge active on ${HOST}:${PORT} (PID: ${process.pid})`);
});

// Only tear down the physical connection when the daemon itself is terminated
async function gracefulExit() {
  try {
    await realBrowserClose();
  } catch (_) {}
  server.close(() => process.exit(0));
}

process.on('SIGTERM', gracefulExit);
process.on('SIGINT', gracefulExit);

