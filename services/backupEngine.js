import fs from 'fs';
import path from 'path';
import os from 'os';
import zlib from 'zlib';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { DatabaseSync } from 'node:sqlite';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const CONFIG_PATH = path.join(ROOT_DIR, 'config.json');
const MANIFEST_PATH = path.join(DATA_DIR, 'backup-manifest.json');
const TEMP_BACKUP_DIR = path.join(DATA_DIR, 'temp_backup_snapshots');

if (!fs.existsSync(TEMP_BACKUP_DIR)) {
  fs.mkdirSync(TEMP_BACKUP_DIR, { recursive: true });
}

import { loadConfig, saveConfig } from './scheduler.js';

function readConfig() {
  return loadConfig();
}

function writeConfig(cfg) {
  saveConfig(cfg);
}

// In-memory runtime state for backup engine
const backupState = {
  isRunning: false,
  stage: 'idle', // 'idle' | 'snapshotting' | 'uploading' | 'completed' | 'failed'
  startTime: null,
  completedTime: null,
  totalFiles: 0,
  uploadedFiles: 0,
  skippedFiles: 0,
  uploadedBytes: 0,
  currentFile: null,
  lastError: null,
  lastSummary: null
};

const MIME_TYPES = {
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.db': 'application/x-sqlite3',
  '.gz': 'application/gzip',
  '.canvas': 'application/json; charset=utf-8'
};

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function loadManifest() {
  if (fs.existsSync(MANIFEST_PATH)) {
    try {
      return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
    } catch {
      return {};
    }
  }
  return {};
}

function saveManifest(manifest) {
  try {
    fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2), 'utf-8');
  } catch (err) {
    console.error('[BackupEngine] Failed to save manifest:', err.message);
  }
}

function getS3Client(backupConfig) {
  return new S3Client({
    region: 'auto',
    endpoint: backupConfig.endpoint,
    credentials: {
      accessKeyId: backupConfig.accessKeyId,
      secretAccessKey: backupConfig.secretAccessKey
    }
  });
}

/**
 * Creates a clean, consistent SQLite snapshot using VACUUM INTO.
 */
function createSqliteSnapshot(sourceDbPath, targetSnapshotPath) {
  if (!fs.existsSync(sourceDbPath)) return null;
  if (fs.existsSync(targetSnapshotPath)) {
    try { fs.unlinkSync(targetSnapshotPath); } catch {}
  }

  let db = null;
  try {
    db = new DatabaseSync(sourceDbPath, { readOnly: true });
    const normalizedTarget = targetSnapshotPath.replace(/\\/g, '/');
    db.exec(`VACUUM INTO '${normalizedTarget}'`);
    return targetSnapshotPath;
  } catch (err) {
    console.error(`[BackupEngine] VACUUM INTO failed for ${sourceDbPath}, fallback to atomic copy:`, err.message);
    try {
      fs.copyFileSync(sourceDbPath, targetSnapshotPath);
      return targetSnapshotPath;
    } catch (copyErr) {
      console.error(`[BackupEngine] Atomic copy failed for ${sourceDbPath}:`, copyErr.message);
      return null;
    }
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
}

/**
 * Collect all target files recursively.
 */
function collectFiles(dirPath, excludePatterns = ['.git', 'node_modules', '.obsidian/cache']) {
  const results = [];
  if (!fs.existsSync(dirPath)) return results;

  function walk(currentDir) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPath = path.relative(dirPath, fullPath).replace(/\\/g, '/');

      if (excludePatterns.some(p => relPath.includes(p) || entry.name === p)) {
        continue;
      }

      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const stat = fs.statSync(fullPath);
        results.push({
          fullPath,
          relPath,
          size: stat.size,
          mtimeMs: stat.mtimeMs
        });
      }
    }
  }

  walk(dirPath);
  return results;
}

/**
 * Main Backup Execution Core
 */
export async function runBackup(triggerSource = 'manual') {
  if (backupState.isRunning) {
    throw new Error('云备份任务正在进行中，请勿重复触发');
  }

  const config = readConfig();
  const backupConfig = config.backup;
  if (!backupConfig || !backupConfig.enabled) {
    throw new Error('云备份服务未在 config.json 中启用');
  }

  backupState.isRunning = true;
  backupState.stage = 'snapshotting';
  backupState.startTime = Date.now();
  backupState.completedTime = null;
  backupState.totalFiles = 0;
  backupState.uploadedFiles = 0;
  backupState.skippedFiles = 0;
  backupState.uploadedBytes = 0;
  backupState.currentFile = null;
  backupState.lastError = null;

  console.log(`[BackupEngine] ====== 开始执行增量云备份 (来源: ${triggerSource}) ======`);

  const manifest = loadManifest();
  const s3 = getS3Client(backupConfig);
  const bucket = backupConfig.bucket;
  const snapshotFiles = [];

  try {
    // Stage 1: Check and generate SQLite snapshots only if source DB modified or not in manifest
    console.log('[BackupEngine] 检查核心 SQLite 数据库变更状态...');
    const dbsToSnapshot = [
      { name: 'memos.db', src: path.join(DATA_DIR, 'memos.db') },
      { name: 'intelligence_memory.db', src: path.join(DATA_DIR, 'intelligence_memory.db') },
      { name: 'orders.db', src: path.join(DATA_DIR, 'orders.db') }
    ];

    for (const dbInfo of dbsToSnapshot) {
      if (fs.existsSync(dbInfo.src)) {
        const srcStat = fs.statSync(dbInfo.src);
        const walPath = `${dbInfo.src}-wal`;
        const walMtime = fs.existsSync(walPath) ? fs.statSync(walPath).mtimeMs : 0;
        const effectiveMtime = Math.max(srcStat.mtimeMs, walMtime);
        const r2Key = `databases/${dbInfo.name}`;
        const cached = manifest[r2Key];

        // If neither the DB nor its WAL has been modified since last backup, skip snapshot & upload!
        if (cached && cached.sourceMtimeMs && Math.abs(cached.sourceMtimeMs - effectiveMtime) < 1000) {
          snapshotFiles.push({
            r2Key,
            size: cached.size,
            mtimeMs: effectiveMtime,
            sourceMtimeMs: effectiveMtime,
            isSnapshot: true,
            unchanged: true
          });
          continue;
        }

        const snapPath = path.join(TEMP_BACKUP_DIR, `snapshot_${dbInfo.name}`);
        const res = createSqliteSnapshot(dbInfo.src, snapPath);
        if (res && fs.existsSync(res)) {
          const stat = fs.statSync(res);
          snapshotFiles.push({
            fullPath: res,
            r2Key,
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            sourceMtimeMs: effectiveMtime,
            isSnapshot: true,
            unchanged: false
          });
        }
      }
    }

    // Stage 2: Collect target files
    backupState.stage = 'collecting';
    const uploadQueue = [];

    // 2.1 考研备考知识库
    const kaoyanVaultDir = 'D:\\Study\\Vue-\\考研备考';
    if (fs.existsSync(kaoyanVaultDir)) {
      const files = collectFiles(kaoyanVaultDir, ['.git', '.obsidian/cache', '.obsidian/workspace']);
      for (const f of files) {
        uploadQueue.push({
          fullPath: f.fullPath,
          r2Key: `kaoyan-vault/${f.relPath}`,
          size: f.size,
          mtimeMs: f.mtimeMs
        });
      }
    }

    // 2.2 Memos 图片与附件
    const memosUploadsDir = path.join(DATA_DIR, 'memos');
    if (fs.existsSync(memosUploadsDir)) {
      const files = collectFiles(memosUploadsDir);
      for (const f of files) {
        uploadQueue.push({
          fullPath: f.fullPath,
          r2Key: `memos-data/${f.relPath}`,
          size: f.size,
          mtimeMs: f.mtimeMs
        });
      }
    }

    // 2.3 待办事项目录 (todos)
    const todosDir = path.join(DATA_DIR, 'todos');
    if (fs.existsSync(todosDir)) {
      const files = collectFiles(todosDir);
      for (const f of files) {
        uploadQueue.push({
          fullPath: f.fullPath,
          r2Key: `todos-data/${f.relPath}`,
          size: f.size,
          mtimeMs: f.mtimeMs
        });
      }
    }

    // 2.4 可选：手机抓取截图目录 (incoming_captures)
    if (backupConfig.includeCaptures) {
      const capturesDir = path.join(DATA_DIR, 'incoming_captures');
      if (fs.existsSync(capturesDir)) {
        const files = collectFiles(capturesDir);
        for (const f of files) {
          uploadQueue.push({
            fullPath: f.fullPath,
            r2Key: `incoming_captures/${f.relPath}`,
            size: f.size,
            mtimeMs: f.mtimeMs
          });
        }
      }
    }

    // 2.5 Agent 生产环境核心资产 (Skills, MCP Config, Rules, Plugins & Scripts)
    if (backupConfig.includeAgentEnvironment !== false) {
      const userHome = process.env.USERPROFILE || process.env.HOME || os.homedir();
      const geminiDir = path.join(userHome, '.gemini');
      const geminiConfigDir = path.join(geminiDir, 'config');
      const mcpConfigDir = path.join(userHome, '.config', 'mcp');

      // 2.5.1 Skills 全量技能库
      const skillsDir = path.join(geminiConfigDir, 'skills');
      if (fs.existsSync(skillsDir)) {
        const skillsFiles = collectFiles(skillsDir, ['.git', 'node_modules', '.cache', 'tmp', '.obsidian', '.venv', 'venv', '__pycache__']);
        for (const f of skillsFiles) {
          uploadQueue.push({
            fullPath: f.fullPath,
            r2Key: `agent-environment/skills/${f.relPath}`,
            size: f.size,
            mtimeMs: f.mtimeMs
          });
        }
      }

      // 2.5.2 MCP 总账与全局配置
      const singleConfigFiles = [
        { src: path.join(geminiConfigDir, 'mcp_config.json'), r2Key: 'agent-environment/config/mcp_config.json' },
        { src: path.join(geminiConfigDir, 'config.json'), r2Key: 'agent-environment/config/config.json' },
        { src: path.join(geminiDir, 'GEMINI.md'), r2Key: 'agent-environment/GEMINI.md' },
        { src: path.join(geminiDir, 'settings.json'), r2Key: 'agent-environment/settings.json' },
        { src: path.join(mcpConfigDir, 'client-servers.json'), r2Key: 'agent-environment/mcp-distribution/client-servers.json' },
        { src: path.join(mcpConfigDir, 'generate-configs.js'), r2Key: 'agent-environment/mcp-distribution/generate-configs.js' }
      ];

      for (const item of singleConfigFiles) {
        if (fs.existsSync(item.src)) {
          const stat = fs.statSync(item.src);
          uploadQueue.push({
            fullPath: item.src,
            r2Key: item.r2Key,
            size: stat.size,
            mtimeMs: stat.mtimeMs
          });
        }
      }

      // 2.5.3 自定义插件、系统运维脚本与 Sidecars
      const subConfigDirs = [
        { dir: path.join(geminiConfigDir, 'plugins'), prefix: 'agent-environment/config/plugins' },
        { dir: path.join(geminiConfigDir, 'scripts'), prefix: 'agent-environment/config/scripts' },
        { dir: path.join(geminiConfigDir, 'sidecars'), prefix: 'agent-environment/config/sidecars' }
      ];

      for (const sub of subConfigDirs) {
        if (fs.existsSync(sub.dir)) {
          const files = collectFiles(sub.dir, ['.git', 'node_modules', '.log', '.bak']);
          for (const f of files) {
            uploadQueue.push({
              fullPath: f.fullPath,
              r2Key: `${sub.prefix}/${f.relPath}`,
              size: f.size,
              mtimeMs: f.mtimeMs
            });
          }
        }
      }
    }

    // 2.6 数据库快照加入队列
    uploadQueue.push(...snapshotFiles);

    backupState.totalFiles = uploadQueue.length;
    backupState.stage = 'uploading';
    console.log(`[BackupEngine] 扫描完成！待比对条目: ${backupState.totalFiles} 项`);

    // Stage 3: Incremental differential upload
    for (const item of uploadQueue) {
      backupState.currentFile = item.r2Key;
      const cached = manifest[item.r2Key];

      if (item.isSnapshot) {
        if (item.unchanged) {
          backupState.skippedFiles++;
          continue;
        }
      } else if (cached && cached.size === item.size && Math.abs(cached.mtimeMs - item.mtimeMs) < 1000) {
        backupState.skippedFiles++;
        continue;
      }

      // Read file body and upload
      const fileBuffer = fs.readFileSync(item.fullPath);
      const mime = getMimeType(item.fullPath);

      const cmd = new PutObjectCommand({
        Bucket: bucket,
        Key: item.r2Key,
        Body: fileBuffer,
        ContentType: mime
      });

      await s3.send(cmd);

      manifest[item.r2Key] = {
        size: item.size,
        mtimeMs: item.mtimeMs,
        sourceMtimeMs: item.sourceMtimeMs || item.mtimeMs,
        uploadedAt: new Date().toISOString()
      };

      backupState.uploadedFiles++;
      backupState.uploadedBytes += item.size;

      if (backupState.uploadedFiles % 25 === 0) {
        saveManifest(manifest);
      }
    }

    saveManifest(manifest);

    // Stage 4: Clean up temporary snapshots
    for (const s of snapshotFiles) {
      try {
        if (s.fullPath && fs.existsSync(s.fullPath)) fs.unlinkSync(s.fullPath);
      } catch {}
    }

    backupState.completedTime = Date.now();
    backupState.stage = 'completed';
    const durationSec = Math.round((backupState.completedTime - backupState.startTime) / 1000);
    const mbUploaded = (backupState.uploadedBytes / 1024 / 1024).toFixed(2);

    backupState.lastSummary = {
      timestamp: new Date().toISOString(),
      durationSeconds: durationSec,
      totalScanned: backupState.totalFiles,
      uploadedCount: backupState.uploadedFiles,
      skippedCount: backupState.skippedFiles,
      uploadedMB: mbUploaded,
      triggerSource
    };

    const latestConfig = readConfig();
    if (!latestConfig.backup) latestConfig.backup = {};
    latestConfig.backup.lastBackupTime = new Date().toISOString();
    latestConfig.backup.lastBackupSummary = backupState.lastSummary;
    writeConfig(latestConfig);

    console.log(`[BackupEngine] ====== 增量云备份圆满完成! 耗时: ${durationSec}s, 新增/更新: ${backupState.uploadedFiles} 个 (${mbUploaded} MB), 差异跳过: ${backupState.skippedFiles} 个 ======`);
    return backupState.lastSummary;

  } catch (err) {
    backupState.stage = 'failed';
    backupState.lastError = err.message;
    console.error('[BackupEngine] 云备份执行失败:', err);
    throw err;
  } finally {
    backupState.isRunning = false;
    backupState.currentFile = null;
    for (const s of snapshotFiles) {
      try {
        if (s.fullPath && fs.existsSync(s.fullPath)) fs.unlinkSync(s.fullPath);
      } catch {}
    }
  }
}

/**
 * Returns the live backup status
 */
export function getBackupStatus() {
  const config = readConfig();
  return {
    ...backupState,
    config: {
      enabled: config.backup?.enabled ?? false,
      bucket: config.backup?.bucket ?? 'pulse-backup',
      autoBackupHours: config.backup?.autoBackupHours ?? 24,
      lastBackupTime: config.backup?.lastBackupTime ?? null,
      lastBackupSummary: config.backup?.lastBackupSummary ?? null
    }
  };
}

/**
 * Periodic auto-backup check (invoked by scheduler)
 */
export function checkAutoBackup() {
  const config = readConfig();
  const backupConfig = config.backup;
  if (!backupConfig || !backupConfig.enabled) return;

  const intervalMs = (backupConfig.autoBackupHours || 24) * 3600 * 1000;
  const lastTime = backupConfig.lastBackupTime ? new Date(backupConfig.lastBackupTime).getTime() : 0;
  const now = Date.now();

  if (now - lastTime >= intervalMs && !backupState.isRunning) {
    console.log('[BackupEngine] 达到定时备份周期，启动静默自动增量备份...');
    runBackup('scheduled_timer').catch(err => {
      console.error('[BackupEngine] 定时备份触发异常:', err.message);
    });
  }
}
