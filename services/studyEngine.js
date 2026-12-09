import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Single Source of Truth: Vault Root
export const VAULT_ROOT = path.resolve('D:/Study/Vue-/考研备考');
export const DEFAULT_SUBDIR = '';
export const DEFAULT_FILE = 'ROADMAP.md';

// Load KaTeX offline instance
let katex = null;
try {
  const katexPath = path.resolve(__dirname, '..', 'public', 'vendor', 'katex', 'katex.min.js');
  if (fs.existsSync(katexPath)) {
    const katexCode = fs.readFileSync(katexPath, 'utf8');
    const context = { module: {}, exports: {} };
    vm.createContext(context);
    vm.runInContext(katexCode, context);
    katex = context.katex || context.module.exports;
  }
} catch (err) {
  console.error('[StudyEngine] Failed to initialize offline KaTeX:', err.message);
}

const CALLOUT_ICONS = {
  tip: '💡',
  success: '✅',
  note: '📝',
  info: 'ℹ️',
  warning: '⚠️',
  caution: '🚨',
  danger: '🔥',
  bug: '🐛',
  example: '📋',
  quote: '💬',
  question: '❓',
  summary: '📌',
  details: '📦'
};

/**
 * Validate path strictly within VAULT_ROOT to eliminate path traversal vulnerabilities
 */
export function resolveSafePath(relPathOrSubDir = '', fileName = '') {
  const combined = fileName ? path.join(relPathOrSubDir, fileName) : (relPathOrSubDir || '');
  const fullPath = path.resolve(VAULT_ROOT, combined);
  const rel = path.relative(VAULT_ROOT, fullPath);

  if (rel === '..' || rel.startsWith('..' + path.sep) || rel.startsWith('../') || path.isAbsolute(rel)) {
    throw new Error('Security Error: Path traversal attempt denied');
  }
  return fullPath;
}

const TREE_IGNORED_NAMES = new Set(['.git', '.obsidian', '.agents', '.gemini', 'node_modules', '.trash', '.vscode']);

/**
 * Recursively build the complete vault file tree
 */
export function getStudyTree(currentDir = VAULT_ROOT, relPath = '') {
  if (!fs.existsSync(currentDir)) return [];
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  const dirs = [];
  const files = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.') || TREE_IGNORED_NAMES.has(entry.name)) continue;
    const entryRel = relPath ? `${relPath}/${entry.name}` : entry.name;
    const fullPath = path.join(currentDir, entry.name);

    if (entry.isDirectory()) {
      const children = getStudyTree(fullPath, entryRel);
      dirs.push({
        name: entry.name,
        path: entryRel.replace(/\\/g, '/'),
        type: 'dir',
        children
      });
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      try {
        const stat = fs.statSync(fullPath);
        files.push({
          name: entry.name,
          path: entryRel.replace(/\\/g, '/'),
          type: 'file',
          size: stat.size,
          mtime: stat.mtimeMs,
          mtimeFormatted: new Date(stat.mtime).toLocaleString('zh-CN', {
            month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
          })
        });
      } catch (_) {}
    }
  }

  // Sort natural ascending
  dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' }));
  files.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' }));

  return [...dirs, ...files];
}

/**
 * Save markdown content safely to vault disk
 */
export function saveStudyFile(relPath, content) {
  if (!relPath || typeof relPath !== 'string') {
    throw new Error('Invalid file path');
  }
  if (typeof content !== 'string') {
    throw new Error('Content must be a string');
  }

  const filePath = resolveSafePath(relPath);
  const dirPath = path.dirname(filePath);
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }

  fs.writeFileSync(filePath, content, 'utf8');
  const stat = fs.statSync(filePath);

  return {
    success: true,
    relPath: path.relative(VAULT_ROOT, filePath).replace(/\\/g, '/'),
    size: stat.size,
    mtime: stat.mtimeMs,
    mtimeFormatted: new Date(stat.mtime).toLocaleString('zh-CN')
  };
}

/**
 * List available subject / category folders in the vault
 */
export function getAvailableFolders() {
  if (!fs.existsSync(VAULT_ROOT)) return [DEFAULT_SUBDIR];
  const entries = fs.readdirSync(VAULT_ROOT, { withFileTypes: true });
  const ignored = new Set(['.agents', '.gemini', '.obsidian', 'node_modules', '.git']);

  const folders = entries
    .filter(e => e.isDirectory() && !ignored.has(e.name) && !e.name.startsWith('.'))
    .map(e => e.name);

  // Keep DEFAULT_SUBDIR at the top if present
  return folders.sort((a, b) => {
    if (a === DEFAULT_SUBDIR) return -1;
    if (b === DEFAULT_SUBDIR) return 1;
    return a.localeCompare(b, 'zh-CN');
  });
}

/**
 * List all markdown files in a sub-folder
 */
export function listStudyFiles(subDir = DEFAULT_SUBDIR) {
  const dirPath = resolveSafePath(subDir, '');
  if (!fs.existsSync(dirPath)) return [];

  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.md')) {
      const filePath = path.join(dirPath, entry.name);
      try {
        const stat = fs.statSync(filePath);
        // Quick peek at the first non-empty heading for title
        let title = entry.name.replace(/\.md$/, '');
        try {
          const fd = fs.openSync(filePath, 'r');
          const buffer = Buffer.alloc(1024);
          const bytesRead = fs.readSync(fd, buffer, 0, 1024, 0);
          fs.closeSync(fd);
          const headChunk = buffer.toString('utf8', 0, bytesRead);
          const h1Match = headChunk.match(/^#\s+(.+)$/m);
          if (h1Match) {
            title = h1Match[1].trim();
          }
        } catch (_) {}

        files.push({
          name: entry.name,
          title,
          size: stat.size,
          mtime: stat.mtimeMs,
          mtimeFormatted: new Date(stat.mtime).toLocaleString('zh-CN', {
            month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
          })
        });
      } catch (_) {}
    }
  }

  // Sort natural descending: 综合_09.md before 综合_08.md
  return files.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true, sensitivity: 'base' }));
}

/**
 * Parse markdown with Obsidian Callouts, KaTeX Math & Dracula Rainbow Headings
 */
export function renderStudyFile(relPathOrSubDir = DEFAULT_SUBDIR, fileName = '') {
  let relPath = '';
  if (fileName) {
    relPath = path.join(relPathOrSubDir, fileName);
  } else {
    relPath = relPathOrSubDir || path.join(DEFAULT_SUBDIR, DEFAULT_FILE);
  }

  const filePath = resolveSafePath(relPath);
  if (!fs.existsSync(filePath)) {
    throw new Error(`File not found: ${relPath}`);
  }

  const stat = fs.statSync(filePath);
  const rawText = fs.readFileSync(filePath, 'utf8');

  // 1. Math protection & rendering
  const mathTokens = [];
  function saveMathToken(rendered) {
    const token = '@@@MATH_' + mathTokens.length + '@@@';
    mathTokens.push(rendered);
    return token;
  }

  let processed = rawText.replace(/\r\n/g, '\n');

  // Display math: $$ ... $$
  processed = processed.replace(/\$\$([\s\S]*?)\$\$/g, (_, formula) => {
    if (katex) {
      try {
        const rendered = katex.renderToString(formula.trim(), { displayMode: true, throwOnError: false });
        return '\n\n' + saveMathToken('<div class="katex-display-wrapper">' + rendered + '</div>') + '\n\n';
      } catch (e) {
        return '\n\n' + saveMathToken('<pre class="katex-error">' + formula + '</pre>') + '\n\n';
      }
    }
    return '\n\n<pre class="katex-raw">$$\n' + formula.trim() + '\n$$</pre>\n\n';
  });

  // Inline math: $ ... $
  processed = processed.replace(/(?<!\\|\$)\$(?!\$)(.+?)(?<!\\|\$)\$/g, (_, formula) => {
    if (katex) {
      try {
        const rendered = katex.renderToString(formula.trim(), { displayMode: false, throwOnError: false });
        return saveMathToken(rendered);
      } catch (e) {
        return saveMathToken('<code>$' + formula + '$</code>');
      }
    }
    return '<code>$' + formula + '$</code>';
  });

  // 2. Headings and Table of Contents (TOC) Extraction
  const toc = [];
  let headingCounter = 0;

  // Custom renderer for marked to attach IDs, anchor links and Dracula rainbow classes
  const renderer = new marked.Renderer();

  renderer.heading = ({ text, depth }) => {
    headingCounter++;
    const cleanText = text.replace(/<[^>]+>/g, '').trim();
    const id = `heading-${headingCounter}`;

    toc.push({
      id,
      text: cleanText,
      level: depth
    });

    const rainbowClass = `rainbow-h${Math.min(depth, 6)}`;
    return `<h${depth} id="${id}" class="study-heading ${rainbowClass}"><a href="#${id}" class="heading-anchor" aria-hidden="true">#</a>${text}</h${depth}>\n`;
  };

  // Checkbox styling for task items
  renderer.checkbox = ({ checked }) => {
    return `<input type="checkbox" class="study-task-checkbox" ${checked ? 'checked' : ''} disabled> `;
  };

  // 3. Obsidian Callouts Processor
  const lines = processed.split('\n');
  const newLines = [];
  let currentCallout = null;
  let calloutCount = 0;

  function flushCallout() {
    if (!currentCallout) return;
    calloutCount++;
    const isOpen = currentCallout.fold !== '-';
    const icon = CALLOUT_ICONS[currentCallout.type] || '📌';
    const innerMd = currentCallout.lines.join('\n');
    const innerHtml = marked.parse(innerMd, { renderer });

    newLines.push(`
<details class="obsidian-callout callout-${currentCallout.type}" ${isOpen ? 'open' : ''}>
  <summary class="callout-header">
    <span class="callout-fold-icon">▸</span>
    <span class="callout-icon">${icon}</span>
    <span class="callout-title">${currentCallout.title}</span>
  </summary>
  <div class="callout-body">
    ${innerHtml}
  </div>
</details>
    `);
    currentCallout = null;
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const bqMatch = line.match(/^>\s?(.*)$/);
    if (bqMatch) {
      const content = bqMatch[1];
      const calloutHeader = content.match(/^\[!([a-zA-Z0-9_-]+)\]([+-]?)\s*(.*)$/);
      if (calloutHeader) {
        flushCallout();
        currentCallout = {
          type: calloutHeader[1].toLowerCase(),
          fold: calloutHeader[2], // '-' = collapsed, '+' or '' = open
          title: calloutHeader[3] || calloutHeader[1].toUpperCase(),
          lines: []
        };
        continue;
      }
      if (currentCallout) {
        currentCallout.lines.push(content);
        continue;
      }
      // Standard blockquote
      newLines.push(line);
    } else {
      flushCallout();
      newLines.push(line);
    }
  }
  flushCallout();

  const finalMd = newLines.join('\n');
  let html = marked.parse(finalMd, { renderer });

  // 4. Restore math tokens in both HTML and TOC
  html = html.replace(/@@@MATH_(\d+)@@@/g, (_, idx) => {
    return mathTokens[parseInt(idx, 10)] || '';
  });

  toc.forEach(item => {
    item.text = item.text.replace(/@@@MATH_(\d+)@@@/g, (_, idx) => {
      // In TOC, strip HTML tags for clean label or keep math spans
      const mathHtml = mathTokens[parseInt(idx, 10)] || '';
      return mathHtml.replace(/<annotation[^>]*>([\s\S]*?)<\/annotation>/gi, '$1').replace(/<[^>]+>/g, '').trim() || '$';
    });
  });

  const normalizedRel = path.relative(VAULT_ROOT, filePath).replace(/\\/g, '/');
  const baseName = path.basename(filePath);
  const dirName = path.dirname(normalizedRel).replace(/\\/g, '/');

  return {
    name: baseName,
    relPath: normalizedRel,
    subDir: dirName === '.' ? '' : dirName,
    size: stat.size,
    mtime: stat.mtimeMs,
    mtimeFormatted: new Date(stat.mtime).toLocaleString('zh-CN'),
    rawText,
    html,
    toc,
    stats: {
      mathCount: mathTokens.length,
      calloutCount,
      headingCount: toc.length,
      charCount: rawText.length
    }
  };
}
