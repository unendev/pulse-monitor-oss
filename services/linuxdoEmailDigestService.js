import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { insertInboxItem } from './curatedInboxEngine.js';
import { stateManager } from './stateManager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STATE_FILE_PATH = path.join(__dirname, '..', 'data', 'linuxdo-digest-state.json');

const DEFAULT_BRIDGE_PORT = 13579;
const DEFAULT_BRIDGE_HOST = '127.0.0.1';

/**
 * Load LinuxDo digest sync state from disk
 */
export function getLinuxDoDigestState() {
  try {
    if (fs.existsSync(STATE_FILE_PATH)) {
      const raw = fs.readFileSync(STATE_FILE_PATH, 'utf-8');
      return JSON.parse(raw);
    }
  } catch (err) {
    console.warn('[LinuxDoDigest] Warning reading state file:', err.message);
  }
  return {
    lastSyncAt: null,
    lastDigestDate: null,
    ingestedCount: 0,
    duplicateCount: 0,
    totalTopicsFound: 0,
    lastStatus: 'idle',
    lastError: null
  };
}

/**
 * Persist LinuxDo digest sync state to disk
 */
export function saveLinuxDoDigestState(state) {
  try {
    const dir = path.dirname(STATE_FILE_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(STATE_FILE_PATH, JSON.stringify(state, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[LinuxDoDigest] Warning saving state file:', err.message);
  }
}

/**
 * Lightweight JSON-RPC 2.0 MCP Client over TCP
 */
export function createMcpTcpClient({
  host = DEFAULT_BRIDGE_HOST,
  port = DEFAULT_BRIDGE_PORT,
  connectTimeout = 3000,
  requestTimeout = 15000
} = {}) {
  let socket = null;
  let buffer = '';
  let msgId = 1;
  const pendingRequests = new Map();
  let isConnected = false;
  let isClosed = false;

  const client = {
    connect() {
      return new Promise((resolve, reject) => {
        let timer = null;

        socket = net.connect(port, host, () => {
          if (timer) clearTimeout(timer);
          isConnected = true;

          // Perform MCP handshake
          const initPayload = {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2024-11-05',
              capabilities: {},
              clientInfo: {
                name: 'pulse-linuxdo-digest-worker',
                version: '1.0.0'
              }
            }
          };

          socket.write(JSON.stringify(initPayload) + '\n');
        });

        timer = setTimeout(() => {
          if (!isConnected) {
            if (socket) socket.destroy();
            reject(new Error(`TCP connection to MCP server at ${host}:${port} timed out after ${connectTimeout}ms`));
          }
        }, connectTimeout);

        socket.on('data', (chunk) => {
          buffer += chunk.toString();
          const lines = buffer.split('\n');
          buffer = lines.pop();

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const msg = JSON.parse(trimmed);

              // Handshake response check (id: 1)
              if (msg.id === 1 && !client.isInitialized) {
                client.isInitialized = true;
                // Send initialized notification
                socket.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
                resolve(client);
                continue;
              }

              // Handle request responses
              if (msg.id && pendingRequests.has(msg.id)) {
                const req = pendingRequests.get(msg.id);
                pendingRequests.delete(msg.id);
                if (req.timer) clearTimeout(req.timer);

                if (msg.error) {
                  req.reject(new Error(`MCP error ${msg.error.code}: ${msg.error.message}`));
                } else {
                  req.resolve(msg.result);
                }
              }
            } catch (parseErr) {
              console.warn('[LinuxDoDigest MCP Client] JSON parse warning:', parseErr.message);
            }
          }
        });

        socket.on('error', (err) => {
          if (timer) clearTimeout(timer);
          for (const [id, req] of pendingRequests.entries()) {
            if (req.timer) clearTimeout(req.timer);
            req.reject(err);
          }
          pendingRequests.clear();
          if (!isConnected) {
            reject(err);
          }
        });

        socket.on('close', () => {
          isClosed = true;
          isConnected = false;
          for (const [id, req] of pendingRequests.entries()) {
            if (req.timer) clearTimeout(req.timer);
            req.reject(new Error('MCP socket closed'));
          }
          pendingRequests.clear();
        });
      });
    },

    callTool(name, args = {}, timeoutMs = requestTimeout) {
      if (!socket || isClosed) {
        return Promise.reject(new Error('MCP client is not connected'));
      }

      return new Promise((resolve, reject) => {
        const id = ++msgId;
        const reqPayload = {
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: {
            name,
            arguments: args
          }
        };

        const timer = setTimeout(() => {
          if (pendingRequests.has(id)) {
            pendingRequests.delete(id);
            reject(new Error(`MCP tool call '${name}' timed out after ${timeoutMs}ms`));
          }
        }, timeoutMs);

        pendingRequests.set(id, { resolve, reject, timer });
        socket.write(JSON.stringify(reqPayload) + '\n');
      });
    },

    close() {
      if (socket && !isClosed) {
        isClosed = true;
        socket.end();
      }
    }
  };

  return client;
}

/**
 * Normalize Discourse topic URL to canonical root topic URL
 * e.g. https://linux.do/t/topic/3109398/2 -> https://linux.do/t/topic/3109398
 * e.g. https://linux.do/t/super-agent/3109398 -> https://linux.do/t/topic/3109398
 */
export function normalizeTopicUrl(rawUrl = '') {
  const clean = String(rawUrl || '').trim();
  const match = clean.match(/https?:\/\/linux\.do\/t\/(?:[^\/]+\/)?(\d+)(?:\/\d+)?/i);
  if (match) {
    return `https://linux.do/t/topic/${match[1]}`;
  }
  return clean;
}

/**
 * Pure parser for Discourse Weekly Digest email accessibility snapshot
 * Extracts topics, metadata, likes, replies, and digest date.
 */
export function parseDiscourseDigest(snapshotText = '') {
  if (!snapshotText || typeof snapshotText !== 'string') {
    return { digestDate: '', topics: [] };
  }

  const lines = snapshotText.split('\n').map((l) => l.trim()).filter(Boolean);

  // 1. Extract email digest delivery date
  let digestDate = '';
  const dateMatch = snapshotText.match(
    /(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},\s+\d{4}(?:\s+\d{1,2}:\d{2})?|\d{4}[-/年]\d{1,2}[-/月]\d{1,2}(?:\s+\d{1,2}:\d{2})?)/i
  );
  if (dateMatch) {
    digestDate = dateMatch[0].trim();
  }

  const topicMap = new Map();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Find links pointing to linux.do/t/
    const linkMatch = line.match(/link\s+"([^"]+)"\s+url="(https?:\/\/linux\.do\/t\/[^"]+)"/i);
    if (!linkMatch) continue;

    const title = linkMatch[1].trim();
    const rawUrl = linkMatch[2].trim();

    // Skip utility action links or non-title anchors
    if (
      title === '阅读更多' ||
      title === '剧透' ||
      title === '新话题' ||
      title === '未读通知' ||
      title === '新用户' ||
      title.length <= 2
    ) {
      continue;
    }

    const cleanUrl = normalizeTopicUrl(rawUrl);

    // 2. Resolve Category (search backward up to 4 lines, then forward up to 3 lines)
    let category = '';
    for (let j = Math.max(0, i - 4); j < i; j++) {
      const catMatch = lines[j].match(/link\s+"([^"]+)"\s+url="https?:\/\/linux\.do\/c\/[^"]+"/i);
      if (catMatch) {
        category = catMatch[1].replace(/,\s*Lv\d+/i, '').trim();
      }
    }
    if (!category) {
      for (let j = i + 1; j <= Math.min(lines.length - 1, i + 3); j++) {
        const catMatch = lines[j].match(/link\s+"([^"]+)"\s+url="https?:\/\/linux\.do\/c\/[^"]+"/i);
        if (catMatch) {
          category = catMatch[1].replace(/,\s*Lv\d+/i, '').trim();
          break;
        }
      }
    }

    // 3. Resolve Author (check backward up to 3 lines for author nodes)
    let author = '';
    for (let j = Math.max(0, i - 3); j < i; j++) {
      const prevLine = lines[j];
      const hMatch = prevLine.match(/heading\s+"([^"]+)"/i);
      if (hMatch) {
        author = hMatch[1].trim();
        break;
      }
      const tMatch = prevLine.match(/^uid=[^\s]+\s+"([a-zA-Z0-9_\u4e00-\u9fa5]+)"$/);
      if (tMatch && !/^\d+$/.test(tMatch[1]) && !['热门话题', '热门帖子', '新摘要', '新话题'].includes(tMatch[1])) {
        author = tMatch[1].trim();
      }
    }

    let summaryParts = [];
    let likes = 0;
    let replies = 0;
    let foundLikes = false;
    let hasHeadingAuthor = false;

    // 4. Scan forward for forward author, summary text, and metrics (likes, replies)
    for (let j = i + 1; j <= Math.min(lines.length - 1, i + 20); j++) {
      const nextLine = lines[j];

      // Stop scanning if reaching next topic or section header
      if (
        j > i + 1 &&
        nextLine.match(/link\s+"[^"]+"\s+url="https?:\/\/linux\.do\/t\//i) &&
        !nextLine.includes('阅读更多') &&
        !nextLine.includes('剧透')
      ) {
        break;
      }
      if (
        nextLine.includes('热门话题') ||
        nextLine.includes('热门帖子') ||
        nextLine.includes('新摘要') ||
        nextLine.includes('此总结发送自')
      ) {
        break;
      }

      // Heading author
      const headingMatch = nextLine.match(/heading\s+"([^"]+)"/i);
      if (headingMatch && !author) {
        author = headingMatch[1].trim();
        hasHeadingAuthor = true;
        continue;
      }

      // Metrics: likes and replies numbers
      const metricMatch = nextLine.match(/^uid=[^\s]+\s+"[\s\u00a0]*(\d+)[\s\u00a0]*"$/);
      if (metricMatch) {
        const num = parseInt(metricMatch[1], 10);
        if (!foundLikes) {
          likes = num;
          foundLikes = true;
        } else {
          replies = num;
          break;
        }
        continue;
      }

      // Plain text nodes
      const textMatch = nextLine.match(/^uid=[^\s]+\s+"([^"]+)"$/);
      if (textMatch) {
        const txt = textMatch[1].trim();
        if (
          txt &&
          txt !== '\u00a0' &&
          txt !== '阅读更多' &&
          !txt.match(/^\d+$/) &&
          !txt.match(/^\d+\s*月\s*\d+\s*日$/)
        ) {
          // If a secondary username handle immediately follows heading author, skip it
          if (hasHeadingAuthor && summaryParts.length === 0 && /^[a-zA-Z0-9_.-]+$/.test(txt)) {
            continue;
          }
          if (!author && summaryParts.length === 0 && txt.length <= 20 && !txt.includes('，') && !txt.includes('。')) {
            author = txt;
          } else {
            summaryParts.push(txt);
          }
        }
      }
    }

    const summary = summaryParts.join('\n').trim();
    const existing = topicMap.get(cleanUrl);
    const item = {
      title,
      url: cleanUrl,
      category: category || '综合',
      author: author || 'LINUX DO 社区',
      summary: summary || title,
      likes,
      replies,
      digestDate
    };

    // If already in map, retain or merge richer information
    if (!existing || (summary && !existing.summary) || likes > existing.likes) {
      topicMap.set(cleanUrl, item);
    }
  }

  return {
    digestDate,
    topics: Array.from(topicMap.values())
  };
}

/**
 * Main service function to connect via TCP MCP, locate QQMail page, snapshot and ingest LINUX DO digest.
 */
export async function syncLinuxDoEmailDigest({
  force = false,
  host = DEFAULT_BRIDGE_HOST,
  port = DEFAULT_BRIDGE_PORT
} = {}) {
  const currentState = getLinuxDoDigestState();

  let client = null;
  let pageId = null;
  let createdNewPage = false;

  try {
    client = createMcpTcpClient({ host, port });
    await client.connect();

    // 1. List current open pages
    const listRes = await client.callTool('list_pages', {});
    const pagesText = listRes?.content?.[0]?.text || '';

    // Look for QQMail in active pages
    const match = pagesText.match(/(\d+):\s*QQMail/i) || pagesText.match(/(\d+):[^\n]*mail\.qq\.com/i);

    if (match) {
      pageId = parseInt(match[1], 10);
      createdNewPage = false;
    } else {
      // Not open: create new background page
      const newPageRes = await client.callTool('new_page', {
        url: 'https://wx.mail.qq.com/home/index#/list/1',
        background: true
      });
      createdNewPage = true;

      // Extract new pageId
      const newPageText = newPageRes?.content?.[0]?.text || '';
      const newMatch = newPageText.match(/(\d+):[^\n]*mail\.qq\.com/i) || newPageText.match(/(\d+):[^\n]*\[selected\]/i);
      if (newMatch) {
        pageId = parseInt(newMatch[1], 10);
      } else {
        // Fallback: list pages again
        const reList = await client.callTool('list_pages', {});
        const reText = reList?.content?.[0]?.text || '';
        const reMatch = reText.match(/(\d+):[^\n]*mail\.qq\.com/i);
        if (reMatch) {
          pageId = parseInt(reMatch[1], 10);
        }
      }

      // Wait for page to initialize
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }

    if (!pageId) {
      throw new Error('Could not identify or launch QQMail page session');
    }

    // 2. Select page context
    try {
      await client.callTool('select_page', { pageId, bringToFront: false });
    } catch (_) {}

    // 3. Take initial snapshot
    const snapRes = await client.callTool('take_snapshot', { pageId });
    let snapshotText = snapRes?.content?.[0]?.text || '';

    // An opened email body contains 'linux.do/t/'. If absent, we are on the mail list or need to open the latest digest.
    let isEmailOpened = snapshotText.includes('linux.do/t/');

    // If force is requested or we're not inside an opened email, navigate to inbox list to guarantee picking the latest email
    if (!isEmailOpened || force) {
      if (force && isEmailOpened) {
        try {
          await client.callTool('navigate_page', { pageId, url: 'https://wx.mail.qq.com/home/index#/list/1' });
          await new Promise((resolve) => setTimeout(resolve, 2000));
          const listSnap = await client.callTool('take_snapshot', { pageId });
          snapshotText = listSnap?.content?.[0]?.text || '';
          isEmailOpened = false;
        } catch (_) {}
      }

      if (!isEmailOpened) {
        // We are on the mail list: locate the latest LINUX DO digest email item
        const lines = snapshotText.split('\n');
        let targetUid = null;

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (line.includes('"LINUX DO"') || line.includes('noreply@linux.do')) {
            const uidMatch = line.match(/uid=([^\s]+)/);
            if (uidMatch) {
              targetUid = uidMatch[1];
              break;
            }
          }
        }

        if (targetUid) {
          await client.callTool('click', { pageId, uid: targetUid });
          await new Promise((resolve) => setTimeout(resolve, 3000));
          const secondSnapRes = await client.callTool('take_snapshot', { pageId });
          snapshotText = secondSnapRes?.content?.[0]?.text || '';
        }
      }
    }

    // 4. Parse digest topics
    const digest = parseDiscourseDigest(snapshotText);

    if (digest.topics.length === 0) {
      const errState = {
        ...currentState,
        lastStatus: 'empty',
        lastError: 'No LINUX DO digest topics parsed from QQMail snapshot'
      };
      saveLinuxDoDigestState(errState);
      return {
        success: false,
        reason: 'no_topics_found',
        message: '未在 QQ 邮箱中找到或解析到 LINUX DO 摘要邮件内容',
        digestDate: digest.digestDate
      };
    }

    // 5. Ingest topics into curated_inbox
    let insertedCount = 0;
    let duplicateCount = 0;
    const ingestedItems = [];

    for (const topic of digest.topics) {
      const inboxItem = {
        source: 'linuxdo',
        source_display: 'LINUX DO · 官方精选',
        source_type: 'community',
        title: topic.title,
        ai_summary: topic.summary || topic.title,
        content_raw: `${topic.title}\n\n分类: ${topic.category} | 作者: ${topic.author} | 点赞: ${topic.likes} | 回复: ${topic.replies}\n\n${topic.summary}`,
        url: topic.url,
        score: 92,
        metadata: {
          author: topic.author,
          category: topic.category,
          likes: topic.likes,
          replies: topic.replies,
          digestDate: topic.digestDate,
          sourceChannel: 'qqmail_digest'
        }
      };

      const result = insertInboxItem(inboxItem);
      if (result.inserted) {
        insertedCount++;
        ingestedItems.push({ id: result.id, title: topic.title, status: 'inserted' });
      } else if (result.reason === 'duplicate_fingerprint') {
        duplicateCount++;
        ingestedItems.push({ title: topic.title, status: 'duplicate' });
      }
    }

    // 6. Update state
    const newState = {
      lastSyncAt: new Date().toISOString(),
      lastDigestDate: digest.digestDate || currentState.lastDigestDate,
      ingestedCount: insertedCount,
      duplicateCount: duplicateCount,
      totalTopicsFound: digest.topics.length,
      lastStatus: 'success',
      lastError: null
    };
    saveLinuxDoDigestState(newState);

    return {
      success: true,
      digestDate: digest.digestDate,
      totalFound: digest.topics.length,
      insertedCount,
      duplicateCount,
      topics: digest.topics,
      ingestedItems
    };
  } catch (err) {
    const errorState = {
      ...currentState,
      lastStatus: 'error',
      lastError: err.message
    };
    saveLinuxDoDigestState(errorState);
    return {
      success: false,
      reason: 'bridge_error',
      error: err.message
    };
  } finally {
    // Clean up: if we opened a new background page, close it to restore browser state
    if (client && createdNewPage && pageId) {
      try {
        await client.callTool('close_page', { pageId });
      } catch (_) {}
    }
    if (client) {
      client.close();
    }
  }
}

/**
 * Weekly periodic scheduler probe: runs every Monday or if > 6 days have passed since last sync
 */
export async function checkLinuxDoWeeklyDigest(trigger = 'scheduled') {
  const state = getLinuxDoDigestState();
  const now = Date.now();
  const lastSyncTime = state?.lastSyncAt ? new Date(state.lastSyncAt).getTime() : 0;
  const daysSinceLastSync = (now - lastSyncTime) / (24 * 60 * 60 * 1000);
  const isMonday = new Date().getDay() === 1;

  const shouldRun =
    trigger === 'force' ||
    trigger === 'manual' ||
    daysSinceLastSync >= 6 ||
    (isMonday && daysSinceLastSync >= 1);

  if (!shouldRun) {
    return {
      skipped: true,
      reason: 'cooldown_active',
      daysSinceLastSync: Number(daysSinceLastSync.toFixed(1))
    };
  }

  try {
    const result = await syncLinuxDoEmailDigest({ force: trigger === 'force' });
    if (result.success && result.insertedCount > 0) {
      stateManager.addLog(
        'curated_inbox',
        `LINUX DO 周度精选邮件同步完成: 新增 ${result.insertedCount} 条高价值议题入库 (日期: ${result.digestDate || '未知'})`
      );
    }
    return result;
  } catch (err) {
    console.warn('[Scheduler] checkLinuxDoWeeklyDigest warning:', err.message);
    stateManager.addLog('curated_inbox_warn', `LINUX DO 周度精选抓取降级: ${err.message}`);
    return { success: false, error: err.message };
  }
}
