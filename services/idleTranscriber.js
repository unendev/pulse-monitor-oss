import { isQQSyncRunning } from './qqSyncPolicy.js';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { exec, execFile } from 'child_process';
import { matchesTranscriptSource } from './transcriptIdentity.js';
import { promisify } from 'util';
import { stateManager } from './stateManager.js';
import { loadConfig } from './scheduler.js';
import { getPendingTranscribeItems, updateSpecializedItemSOP, getSpecializedItems } from './intelStore.js';
import { resolveLlmTarget } from './llmResolver.js';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MINER_DIR = 'D:\\Study\\Vue-\\video-subtitle-miner';
let isTranscribing = false;
export const isVideoTranscribing = () => isTranscribing;
let lastIdleCheckTime = 0;

/**
 * Probe actual system load from hardware metrics & user input activity (Zero-Whitelist Physical Inspector)
 * 1. 物理键鼠空闲时间 (User32 GetLastInputInfo)
 * 2. 独立显卡实时核心占用率 (nvidia-smi)
 * 3. CPU 综合负载快照 (os.cpus diff)
 * 4. 可用物理内存 (os.freemem)
 * Returns { isAvailable: boolean, reason: string, cpuUsagePercent: number, gpuUsagePercent: number, idleSeconds: number, freeRamGB: number }
 */
export async function getSystemLoadStatus() {
  try {
    const config = loadConfig();
    const idleCfg = config.idleCompute || {};
    const requiredIdleSec = idleCfg.idleThresholdSeconds ?? 300;
    const maxGpuUsage = idleCfg.maxGpuUsagePercent ?? 20;
    const maxCpuUsage = idleCfg.maxCpuUsagePercent ?? 35;

    // 并发采集真实 GPU 核心占用与物理键鼠静止时间 (host_probe.py)
    const probePromise = execAsync(`python "${path.join(__dirname, 'host_probe.py')}"`, { timeout: 2000 })
      .then(res => {
        try {
          return JSON.parse(res.stdout.trim());
        } catch (_) {
          return { idle_seconds: 0, gpu_utilization: 0 };
        }
      })
      .catch(() => ({ idle_seconds: 0, gpu_utilization: 0 }));

    const getCpuSnapshot = () => os.cpus().map(c => ({
      idle: c.times.idle,
      total: Object.values(c.times).reduce((acc, t) => acc + t, 0)
    }));

    const snap1 = getCpuSnapshot();
    await new Promise(r => setTimeout(r, 400));
    const snap2 = getCpuSnapshot();
    const probeData = await probePromise;

    let totalIdleDiff = 0;
    let totalTimeDiff = 0;
    for (let i = 0; i < snap1.length; i++) {
      totalIdleDiff += (snap2[i].idle - snap1[i].idle);
      totalTimeDiff += (snap2[i].total - snap1[i].total);
    }

    const cpuUsagePercent = totalTimeDiff > 0 
      ? Math.max(0, Math.min(100, Math.round((1 - (totalIdleDiff / totalTimeDiff)) * 100))) 
      : 0;

    const freeRamGB = +(os.freemem() / (1024 ** 3)).toFixed(1);
    const idleSeconds = probeData.idle_seconds ?? 0;
    const gpuUsagePercent = probeData.gpu_utilization ?? 0;

    // 四道纯硬件与交互指标物理门禁 (彻底根除脆弱的进程名白名单)：
    // 1. 用户交互门禁：键鼠静止时间需 >= 阈值 (默认 300 秒)
    // 2. 显卡负载门禁：GPU 占用需 <= 阈值 (默认 20%)，彻底防止争抢 3D 游戏/视频渲染
    // 3. 处理器门禁：CPU 占用需 <= 阈值 (默认 35%)
    // 4. 物理内存门禁：可用内存需 >= 4.0 GB
    let isAvailable = true;
    let reason = '系统物理负载充裕';

    if (idleSeconds < requiredIdleSec) {
      isAvailable = false;
      reason = `用户正在操作电脑 (键鼠静止 ${idleSeconds}s < ${requiredIdleSec}s)`;
    } else if (gpuUsagePercent > maxGpuUsage) {
      isAvailable = false;
      reason = `独立显卡高负载运行中 (${gpuUsagePercent}% > ${maxGpuUsage}%)`;
    } else if (cpuUsagePercent > maxCpuUsage) {
      isAvailable = false;
      reason = `CPU 计算负载偏高 (${cpuUsagePercent}% > ${maxCpuUsage}%)`;
    } else if (freeRamGB < 4.0) {
      isAvailable = false;
      reason = `可用物理内存不足 (${freeRamGB}G < 4.0G)`;
    }

    return {
      isAvailable,
      idleSeconds,
      gpuUsagePercent,
      cpuUsagePercent,
      freeRamGB,
      reason
    };
  } catch (err) {
    return {
      isAvailable: false,
      idleSeconds: 0,
      gpuUsagePercent: 0,
      cpuUsagePercent: 0,
      freeRamGB: 8,
      reason: `探测异常安全熔断: ${err.message}`
    };
  }
}

/**
 * Synthesize structured SOP from transcription and comments using local LLM
 */
async function synthesizeSOP({ title, author, url, transcript, commentsText }) {
  const config = loadConfig();
  const resolvedTarget = await resolveLlmTarget(config);
  const llmUrl = resolvedTarget.url;
  const model = resolvedTarget.model;
  const apiKey = resolvedTarget.apiKey;

  const prompt = `你是一位专注于出海独立开发、技术工作流与工程落地的首席架构师。
请针对以下视频逐字稿及评论区干货，提取出一份极其干练、可直接实操复用的【工程落地 SOP 执行卡片】。

视频标题: ${title}
创作者: ${author}
源链接: ${url}

【评论区核心高赞、作者置顶与实操补充（第一资产）】:
${(commentsText || '无置顶或重点评论补充').slice(0, 3000)}

【视频核心逐字稿】:
${(transcript || '').slice(0, 6000)}

请严格输出 Markdown 格式，包含以下 4 个标准模块，杜绝套话空话，尤其重点结合评论区挖掘真实暗坑与隐藏资源：
### 🎯 核心解决痛点与技术原理
(一句话说明它解决了什么痛点，核心技术栈或商业模式是什么)

### 📋 详细实操执行步骤 (Step-by-Step SOP)
1. ...
2. ...
3. ...

### 🛠️ 关键工具链、提示词与代码/源码/网盘链接
(优先从评论区和视频中提取具体的 GitHub 仓库、网盘/资源链接、模型权重名称或节点名)

### ⚠️ 避坑指南与评论区实战暗坑
(必须优先对账评论区高赞与作者补充中指出的真实暗坑、环境限制、API 成本门槛或容易报错的关键点)`;

  try {
    const res = await fetch(llmUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer sk-geminixxxxx' },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.2,
        max_tokens: 1500
      }),
      signal: AbortSignal.timeout(30000)
    });

    if (res.ok) {
      const data = await res.json();
      return data.choices?.[0]?.message?.content?.trim() || 'SOP 提炼完成，但未生成正文';
    }
  } catch (err) {
    console.warn('[IdleTranscriber] LLM SOP synthesis failed, fallback to raw summary:', err.message);
  }

  return `### 🎯 视频内容概要\n${title} (${author})\n\n### 📜 逐字稿节选\n${(transcript || '').slice(0, 500)}...`;
}

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

/**
 * Run transcription and keyframe pipeline for a given video item
 */
export async function transcribeVideoItem(item) {
  if (!item || !item.url) return { success: false, error: 'Invalid item or missing URL' };
  if (isTranscribing || isQQSyncRunning()) return { success: false, error: 'Background compute is already reserved' };

  isTranscribing = true;
  const taskStartTime = Date.now();
  stateManager.addLog('miner', `🎬 开始采掘视频: ${item.title.slice(0, 20)}... (${item.platform})`);

  try {
    const safeId = String(item.id || `item_${Date.now()}`);
    const keyframesDir = path.join(PUBLIC_DIR, 'uploads', 'keyframes', safeId);
    if (!fs.existsSync(keyframesDir)) {
      fs.mkdirSync(keyframesDir, { recursive: true });
    }

    // Run universal_miner.py with keyframes extraction and direct comment scraping
    const idleCfg = (loadConfig() && loadConfig().idleCompute) || {};
    const model = idleCfg.whisperModel || 'small';
    const device = idleCfg.device || 'cuda';
    const computeType = idleCfg.computeType || 'int8_float16';
    const beamSize = idleCfg.beamSize !== undefined ? idleCfg.beamSize : 1;
    const args = ['run', 'python', 'universal_miner.py', item.url, '--keyframes', '5', '--keyframes-dir', keyframesDir,
      '--model', String(model), '--device', String(device), '--compute-type', String(computeType), '--beam-size', String(beamSize)];
    const { stdout } = await execFileAsync('uv', args, {
      cwd: MINER_DIR,
      timeout: 300000, // 5 min timeout
      windowsHide: true
    });

    let manifest = null;
    const mStart = stdout.indexOf('###MANIFEST_START###');
    const mEnd = stdout.indexOf('###MANIFEST_END###');
    if (mStart !== -1 && mEnd !== -1 && mEnd > mStart) {
      try {
        const rawJson = stdout.slice(mStart + '###MANIFEST_START###'.length, mEnd).trim();
        manifest = JSON.parse(rawJson);
      } catch (_) {}
    }

    if (manifest && !matchesTranscriptSource(item.url, manifest.url)) throw new Error('转录输出来源与请求不一致');
    const safeTitle = item.title.replace(/[\\/:*?"<>|]/g, '').trim();
    let transcript = manifest?.transcript || '';
    let commentsText = manifest?.comments_text || '';
    let topComments = manifest?.comments || [];
    let keyframes = (manifest?.keyframes || []).map(kf => `/uploads/keyframes/${safeId}/${kf}`);

    // If manifest wasn't in stdout, fallback to reading disk files
    if (!transcript) {
      const manifestPath = path.join(MINER_DIR, `${safeTitle}_manifest.json`);
      if (fs.existsSync(manifestPath)) {
        try {
          const diskManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
          if (!matchesTranscriptSource(item.url, diskManifest.url)) throw new Error('缓存转录来源不匹配');
          transcript = diskManifest.transcript || '';
          commentsText = diskManifest.comments_text || '';
          topComments = diskManifest.comments || [];
          keyframes = (diskManifest.keyframes || []).map(kf => `/uploads/keyframes/${safeId}/${kf}`);
        } catch (_) {}
      }
    }

    // Unbound title-named TXT files cannot prove which video was transcribed.
    // Only source-verified manifests may contribute transcript and comments.

    // Also inspect keyframes directory directly if empty
    if (keyframes.length === 0 && fs.existsSync(keyframesDir)) {
      const kfFiles = fs.readdirSync(keyframesDir).filter(f => f.endsWith('.jpg') || f.endsWith('.png'));
      if (kfFiles.length > 0) {
        keyframes = kfFiles.map(f => `/uploads/keyframes/${safeId}/${f}`);
      }
    }

    if (!transcript || !transcript.trim()) {
      updateSpecializedItemSOP(item.id || item.url, { isTranscribed: -1 });
      stateManager.addLog('miner_err', `⚠️ 视频未提取到有效逐字稿，已标记跳过: ${item.title.slice(0, 20)}`);
      return { success: false, error: '未提取到当前视频的有效逐字稿' };
    }

    // Synthesize SOP with Gemini 8300 (combining Level 1 comments & Level 2 transcripts)
    stateManager.addLog('miner', `🧠 音视频及高赞评论提取完毕，正在由 AI 提炼实操 SOP...`);
    const sopContent = await synthesizeSOP({
      title: item.title,
      author: item.author,
      url: item.url,
      transcript,
      commentsText
    });

    // Persist everything back to database
    updateSpecializedItemSOP(item.id || item.url, {
      sopContent,
      transcriptionText: transcript.slice(0, 10000),
      topComments: topComments.length > 0 ? topComments : null,
      keyframes: keyframes.length > 0 ? keyframes : null,
      isTranscribed: 1
    });

    stateManager.addLog('miner', `✅ 视频 SOP 深度采掘完成: ${item.title.slice(0, 20)} (关键帧 ${keyframes.length} 张 · 热评 ${topComments.length} 条)`);
    return {
      success: true,
      sopContent,
      transcriptLength: transcript.length,
      keyframesCount: keyframes.length,
      commentsCount: topComments.length
    };
  } catch (err) {
    updateSpecializedItemSOP(item.id || item.url, { isTranscribed: -1 });
    stateManager.addLog('miner_err', `❌ 视频转录采掘失败 (已标记防死循环): ${err.message}`);
    return { success: false, error: err.message };
  } finally {
    isTranscribing = false;
  }
}

/**
 * Opportunistic scheduler: checks idle and executes pending tasks
 */
export async function checkAndRunIdleTranscription() {
  const now = Date.now();
  if (now - lastIdleCheckTime < 60000 || isTranscribing || isQQSyncRunning()) return;
  lastIdleCheckTime = now;

  const config = loadConfig();
  if (config.idleCompute?.enabled === false) return;

  const loadStatus = await getSystemLoadStatus();

  if (loadStatus.isAvailable && !isQQSyncRunning() && !isTranscribing) {
    const pendingItems = getPendingTranscribeItems(1);
    if (pendingItems && pendingItems.length > 0) {
      stateManager.addLog('idle_miner', `⚡ 系统全指标就绪 (静置 ${loadStatus.idleSeconds}s, GPU ${loadStatus.gpuUsagePercent}%, CPU ${loadStatus.cpuUsagePercent}%, 内存 ${loadStatus.freeRamGB}G)，自动触发后台视频 SOP 采掘: ${pendingItems[0].title.slice(0, 20)}...`);
      transcribeVideoItem(pendingItems[0]).catch(err => {
        console.warn('[IdleTranscriber] Background task error:', err.message);
      });
    }
  } else {
    // Only log if heavy app running or high load
    if (loadStatus.hasHeavyAppRunning) {
      // quiet skip
    }
  }
}
