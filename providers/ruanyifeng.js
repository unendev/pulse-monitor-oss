import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ProxyAgent, fetch as undiciFetch } from 'undici';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CACHE_FILE = path.join(__dirname, '..', 'data', 'ruanyifeng-cache.json');

function loadCache() {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
    }
  } catch {
    // ignore
  }
  return null;
}

function saveCache(data) {
  try {
    const dir = path.dirname(CACHE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[RuanyifengProvider] Failed to save cache:', err.message);
  }
}

/**
 * Parses weekly markdown content into structured overview
 */
export function parseWeeklyMarkdown(mdContent, fileName) {
  const lines = mdContent.split('\n');
  let title = '科技爱好者周刊';
  let issueNumber = null;
  let coverImage = null;
  let leadTitle = '';
  let leadSummary = '';
  const tools = [];

  // Match title and issue number
  const numMatch = fileName.match(/issue-(\d+)\.md/i);
  if (numMatch) issueNumber = parseInt(numMatch[1], 10);

  let currentSection = '';
  let leadSectionFound = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();

    // H1 title
    if (line.startsWith('# ') && !issueNumber) {
      title = line.replace(/^#\s*/, '').trim();
      const m = title.match(/第\s*(\d+)\s*期/);
      if (m) issueNumber = parseInt(m[1], 10);
    } else if (line.startsWith('# ')) {
      title = line.replace(/^#\s*/, '').trim();
    }

    // Cover image
    if (!coverImage && line.includes('![')) {
      const imgMatch = line.match(/!\[.*?\]\((https?:\/\/[^\s)]+)\)/);
      if (imgMatch) {
        coverImage = imgMatch[1];
      }
    }

    // Section headers
    if (line.startsWith('## ')) {
      currentSection = line.replace(/^##\s*/, '').trim();
      if (!leadSectionFound && !['封面', '封面图', '谁在招人', '合作', '往年回顾'].includes(currentSection)) {
        leadTitle = currentSection;
        leadSectionFound = true;
      }
      continue;
    }

    // Accumulate lead summary
    if (leadSectionFound && currentSection === leadTitle && !leadSummary && line && !line.startsWith('![')) {
      leadSummary = line.replace(/\[(.*?)\]\(.*?\)/g, '$1');
      if (leadSummary.length > 220) {
        leadSummary = leadSummary.slice(0, 220) + '...';
      }
    }

    // Parse Tools section
    if (currentSection === '工具' || currentSection === '资源') {
      const toolMatch = line.match(/^\d+、\s*\[(.*?)\]\((https?:\/\/[^\s)]+)\)/);
      if (toolMatch && tools.length < 5) {
        const toolName = toolMatch[1];
        const toolUrl = toolMatch[2];
        let toolDesc = '';
        for (let j = i + 1; j < Math.min(i + 6, lines.length); j++) {
          const nextL = lines[j].trim();
          if (nextL.startsWith('## ') || /^\d+、/.test(nextL)) break;
          if (nextL && !nextL.startsWith('![')) {
            toolDesc = nextL.replace(/\[(.*?)\]\(.*?\)/g, '$1').replace(/\(@.*?\)/g, '').trim();
            break;
          }
        }
        tools.push({
          name: toolName,
          url: toolUrl,
          desc: toolDesc || '推荐开源工具/实用资源'
        });
      }
    }
  }

  return {
    title,
    issueNumber: issueNumber || 0,
    coverImage,
    leadTitle,
    leadSummary,
    tools,
    content: mdContent,
    sourceUrl: `https://github.com/ruanyf/weekly/blob/master/docs/${fileName}`
  };
}

/**
 * Ruanyifeng Weekly Metrics Provider
 */
export async function fetchRuanyifengMetrics(config = {}, proxyUrl = null, runtime = {}) {
  let dispatcher = undefined;
  if (proxyUrl) {
    try {
      dispatcher = new ProxyAgent(proxyUrl);
    } catch {
      // ignore
    }
  }

  const request = runtime.fetch || undiciFetch;
  const cached = (runtime.loadCache || loadCache)();
  const startTime = Date.now();

  try {
    // 1. Get docs listing from GitHub API
    const listUrl = 'https://api.github.com/repos/ruanyf/weekly/contents/docs';
    let issueFiles;
    try {
      const listRes = await request(listUrl, {
        headers: { 'Accept': 'application/vnd.github.v3+json', 'User-Agent': 'PulseMonitor/1.0' },
        dispatcher, signal: AbortSignal.timeout(10000)
      });
      if (!listRes.ok) throw new Error(`GitHub API HTTP ${listRes.status}`);
      issueFiles = (await listRes.json()).filter(f => /^issue-\d+\.md$/i.test(f.name))
        .map(f => ({ name: f.name, num: Number(f.name.match(/\d+/)[0]) }));
    } catch (apiError) {
      const readmeRes = await request('https://raw.githubusercontent.com/ruanyf/weekly/master/README.md', {
        dispatcher, signal: AbortSignal.timeout(10000)
      });
      if (!readmeRes.ok) throw new Error(`${apiError.message}; README HTTP ${readmeRes.status}`);
      const readme = await readmeRes.text();
      issueFiles = [...new Set([...readme.matchAll(/docs\/(issue-(\d+)\.md)/g)].map(m => m[1]))]
        .map(name => ({ name, num: Number(name.match(/\d+/)[0]) }));
    }
    issueFiles.sort((a,b) => b.num - a.num);

    if (issueFiles.length === 0) {
      throw new Error('未找到周刊 issue 文件');
    }

    const targetIssues = issueFiles.slice(0, 5);

    // If cache matches latest issue and contains multi-issues and is fresh (<24h), reuse
    if (cached && cached.issues && cached.issues.length >= 3 && cached.issues[0].issueNumber === targetIssues[0].num && (Date.now() - new Date(cached.fetchedAt).getTime() < 86400000)) {
      return {
        ...cached,
        latencyMs: Date.now() - startTime,
        status: 'ok',
        fromCache: true
      };
    }

    // 2. Fetch markdown content of recent 5 issues concurrently
    const issues = await Promise.all(targetIssues.map(async (item) => {
      try {
        const fileRes = await request(`https://raw.githubusercontent.com/ruanyf/weekly/master/docs/${item.name}`, {
          dispatcher, signal: AbortSignal.timeout(15000)
        });
        if (!fileRes.ok) return null;
        const mdContent = await fileRes.text();
        if (!/^#\s+.*(?:科技爱好者周刊|第.*期)/m.test(mdContent)) return null;
        return parseWeeklyMarkdown(mdContent, item.name);
      } catch (err) {
        console.warn(`[RuanyifengProvider] 获取 issue ${item.name} 异常:`, err.message);
        return null;
      }
    }));

    const validIssues = issues.filter(Boolean);
    if (validIssues.length === 0) {
      throw new Error('未能成功解析任何周刊内容');
    }

    const topIssue = validIssues[0];
    const result = {
      ...topIssue,
      issues: validIssues,
      status: validIssues[0].issueNumber === targetIssues[0].num ? 'ok' : 'warning',
      warning: validIssues[0].issueNumber === targetIssues[0].num ? null : '最新一期读取失败，仅显示已取得的往期内容',
      latencyMs: Date.now() - startTime,
      fetchedAt: new Date().toISOString()
    };

    (runtime.saveCache || saveCache)(result);
    return result;
  } catch (err) {
    if (cached) {
      return {
        ...cached,
        status: 'stale',
        warning: `最新数据拉取失败 (${err.message})，已回退至缓存`,
        latencyMs: Date.now() - startTime
      };
    }
    return {
      status: 'error',
      title: '科技爱好者周刊',
      issueNumber: 0,
      leadTitle: '暂未获取到数据',
      leadSummary: err.message,
      tools: [],
      error: err.message,
      fetchedAt: new Date().toISOString()
    };
  } finally {
    await dispatcher?.close();
  }
}
