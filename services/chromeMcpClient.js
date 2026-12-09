import net from 'node:net';

const BRIDGE_HOST = '127.0.0.1';
const BRIDGE_PORT = 13579;

/**
 * Lightweight MCP-over-TCP client for Pulse Monitor's persistent Chrome Bridge (127.0.0.1:13579).
 * Reuses the user's real logged-in Chrome without launching headless browsers or triggering auth popups.
 */
export class ChromeMcpClient {
  constructor(timeoutMs = 25000) {
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.buffer = '';
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect() {
    if (this.socket) return;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('ChromeBridge TCP connect timeout'));
      }, 4000);
      const sock = net.connect(BRIDGE_PORT, BRIDGE_HOST, () => {
        clearTimeout(timer);
        this.socket = sock;
        resolve();
      });
      sock.on('data', (chunk) => {
        this.buffer += chunk.toString('utf8');
        let idx;
        while ((idx = this.buffer.indexOf('\n')) !== -1) {
          const line = this.buffer.slice(0, idx).trim();
          this.buffer = this.buffer.slice(idx + 1);
          if (!line) continue;
          try {
            const msg = JSON.parse(line);
            if (msg.id !== undefined && this.pending.has(msg.id)) {
              const { res, rej, timer: t } = this.pending.get(msg.id);
              clearTimeout(t);
              this.pending.delete(msg.id);
              if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
              else res(msg.result);
            }
          } catch (_) {}
        }
      });
      sock.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      sock.on('close', () => {
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.rej(new Error('ChromeBridge socket closed'));
        }
        this.pending.clear();
        this.socket = null;
      });
    });

    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'pulse-monitor-provider', version: '1.0.0' }
    });
    this.notify('notifications/initialized', {});
  }

  notify(method, params) {
    if (!this.socket) return;
    this.socket.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  request(method, params) {
    return new Promise((resolve, reject) => {
      if (!this.socket) return reject(new Error('Not connected'));
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request timeout: ${method}`));
      }, this.timeoutMs);
      this.pending.set(id, { res: resolve, rej: reject, timer });
      this.socket.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async callTool(name, args = {}) {
    const res = await this.request('tools/call', { name, arguments: args });
    if (res?.isError) {
      const text = (res.content || []).map(c => c.text || '').join('\n');
      throw new Error(text || `Tool ${name} error`);
    }
    return (res?.content || []).map(c => c.text || '').join('\n');
  }

  close() {
    if (this.socket) {
      try { this.socket.end(); } catch (_) {}
      this.socket = null;
    }
  }
}

export function parsePagesList(text = '') {
  const pages = [];
  for (const line of String(text).split('\n')) {
    const m = line.match(/^(\d+):\s+(.*?)\s+\((https?:\/\/.+)\)(?:\s+\[selected\])?$/);
    if (m) {
      pages.push({ id: Number(m[1]), title: m[2], url: m[3] });
    }
  }
  return pages;
}

export function extractEvalJson(text = '') {
  const m = String(text).match(/```json\s*([\s\S]*?)\s*```/);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch (_) {
    return null;
  }
}
