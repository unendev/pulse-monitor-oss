/**
 * Book Dark Mode Content Script
 * 默认白名单模式：仅在指定开启的网站生效，默认完全不侵入、不挤兑 Dark Reader
 */

(function () {
  const PRESETS = {
    dracula: {
      name: "Dracula 紫夜 (Obsidian同款)",
      bg: "#282a36",
      surface: "#21222c",
      surfaceHigh: "#343746",
      text: "#f8f8f2",
      textMuted: "#94a3b8",
      border: "#44475a",
      borderSubtle: "#2d2f3b",
      accent: "#bd93f9",
      accentSecondary: "#ff79c6",
      codeBg: "#21222c",
      h1: "#8be9fd",
      h2: "#50fa7b",
      h3: "#ffb86c",
      h4: "#ff79c6",
      h5: "#bd93f9",
      h6: "#f1fa8c"
    },
    parchment: {
      name: "黄金书卷",
      bg: "#1E1A15",
      surface: "#26211A",
      surfaceHigh: "#2F2820",
      text: "#DDD4C4",
      textMuted: "#9E9382",
      border: "#3C3429",
      borderSubtle: "#2A241C",
      accent: "#D4A373",
      accentSecondary: "#E0A96D",
      codeBg: "#15120E",
      h1: "#E0A96D",
      h2: "#D4A373",
      h3: "#E5DAC4",
      h4: "#CCA46B",
      h5: "#BFA07A",
      h6: "#E6C898"
    },
    highContrast: {
      name: "高对比纯白",
      bg: "#1E1A15",
      surface: "#26211A",
      surfaceHigh: "#2F2820",
      text: "#F5F5F5",
      textMuted: "#A8A8A8",
      border: "#3C3429",
      borderSubtle: "#2A241C",
      accent: "#bd93f9",
      accentSecondary: "#ff79c6",
      codeBg: "#15120E",
      h1: "#8be9fd",
      h2: "#50fa7b",
      h3: "#ffb86c",
      h4: "#ff79c6",
      h5: "#bd93f9",
      h6: "#f1fa8c"
    },
    kindle: {
      name: "Kindle 暖暗",
      bg: "#221D18",
      surface: "#2A241E",
      surfaceHigh: "#342C24",
      text: "#E5DAC4",
      textMuted: "#A39783",
      border: "#3E362C",
      borderSubtle: "#2C261E",
      accent: "#CCA46B",
      accentSecondary: "#D8B47E",
      codeBg: "#171410",
      h1: "#E5DAC4",
      h2: "#D8B47E",
      h3: "#CCA46B",
      h4: "#E5DAC4",
      h5: "#D8B47E",
      h6: "#CCA46B"
    }
  };

  // 默认全局关闭 (false)，默认针对 Gemini 和 ChatGPT 开启 (白名单机制)
  const DEFAULT_CONFIG = {
    globalEnabled: false,
    siteRules: {
      "gemini.google.com": true,
      "chatgpt.com": true,
      "chat.openai.com": true
    },
    activePreset: "dracula",
    customSettings: {
      bg: "#282a36",
      text: "#f8f8f2",
      accent: "#bd93f9"
    },
    timezoneGuard: {
      enabled: true,
      mode: "auto",
      customTimezone: "America/Los_Angeles",
      detectedTimezone: "America/Los_Angeles"
    }
  };

  const STYLE_ID_VARS = "book-dark-mode-vars";
  const STYLE_ID_RULES = "book-dark-mode-rules";

  function isGeminiHost(hostname) {
    return hostname === "gemini.google.com" || hostname.endsWith(".gemini.google.com");
  }

  function isChatGptHost(hostname) {
    return (
      hostname === "chatgpt.com" ||
      hostname.endsWith(".chatgpt.com") ||
      hostname === "chat.openai.com" ||
      hostname.endsWith(".chat.openai.com")
    );
  }

  function isSiteEnabled(config, hostname) {
    if (config.siteRules) {
      if (typeof config.siteRules[hostname] === "boolean") {
        return config.siteRules[hostname];
      }
      for (const ruleDomain of Object.keys(config.siteRules)) {
        if (hostname.endsWith("." + ruleDomain) && typeof config.siteRules[ruleDomain] === "boolean") {
          return config.siteRules[ruleDomain];
        }
      }
    }
    return !!config.globalEnabled;
  }

  function getPalette(config) {
    if (config.activePreset === "custom" && config.customSettings) {
      const c = config.customSettings;
      const bg = c.bg || "#282a36";
      const text = c.text || "#f8f8f2";
      return {
        bg: bg,
        surface: adjustBrightness(bg, 10),
        surfaceHigh: adjustBrightness(bg, 20),
        text: text,
        textMuted: adjustBrightness(text, -40),
        border: adjustBrightness(bg, 30),
        borderSubtle: adjustBrightness(bg, 15),
        accent: c.accent || "#bd93f9",
        accentSecondary: adjustBrightness(c.accent || "#bd93f9", 15),
        codeBg: adjustBrightness(bg, -8)
      };
    }
    return PRESETS[config.activePreset] || PRESETS.dracula;
  }

  function adjustBrightness(hex, percent) {
    hex = hex.replace(/^\s*#|\s*$/g, "");
    if (hex.length === 3) hex = hex.split("").map((c) => c + c).join("");
    let num = parseInt(hex, 16);
    let r = Math.min(255, Math.max(0, (num >> 16) + percent));
    let g = Math.min(255, Math.max(0, ((num >> 8) & 0x00ff) + percent));
    let b = Math.min(255, Math.max(0, (num & 0x0000ff) + percent));
    return "#" + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
  }

  function generateCSSVars(palette) {
    return `
      :root {
        --book-dark-bg: ${palette.bg} !important;
        --book-dark-surface: ${palette.surface} !important;
        --book-dark-surface-high: ${palette.surfaceHigh} !important;
        --book-dark-text: ${palette.text} !important;
        --book-dark-text-muted: ${palette.textMuted} !important;
        --book-dark-border: ${palette.border} !important;
        --book-dark-border-subtle: ${palette.borderSubtle} !important;
        --book-dark-accent: ${palette.accent} !important;
        --book-dark-accent-secondary: ${palette.accentSecondary} !important;
        --book-dark-code-bg: ${palette.codeBg} !important;
        --book-dark-h1: ${palette.h1 || '#8be9fd'} !important;
        --book-dark-h2: ${palette.h2 || '#50fa7b'} !important;
        --book-dark-h3: ${palette.h3 || '#ffb86c'} !important;
        --book-dark-h4: ${palette.h4 || '#ff79c6'} !important;
        --book-dark-h5: ${palette.h5 || '#bd93f9'} !important;
        --book-dark-h6: ${palette.h6 || '#f1fa8c'} !important;
      }
    `;
  }

  function generateGeminiCSS() {
    return `
      :root, html, body, chat-app, mat-sidenav-container, mat-sidenav, .mat-drawer-container, .mat-drawer-content {
        background-color: var(--book-dark-bg) !important;
        color: var(--book-dark-text) !important;
      }
      :root {
        --gem-sys-color--surface: var(--book-dark-bg) !important;
        --gem-sys-color--surface-container: var(--book-dark-bg) !important;
        --gem-sys-color--surface-container-low: var(--book-dark-bg) !important;
        --gem-sys-color--surface-container-lowest: var(--book-dark-bg) !important;
        --gem-sys-color--surface-container-high: var(--book-dark-surface-high) !important;
        --gem-sys-color--surface-container-highest: var(--book-dark-border) !important;
        --gem-sys-color--surface-dim: var(--book-dark-bg) !important;
        --gem-sys-color--surface-bright: var(--book-dark-bg) !important;
        --gem-sys-color--on-surface: var(--book-dark-text) !important;
        --gem-sys-color--on-surface-variant: #b0bcd4 !important;
        --gem-sys-color--outline: var(--book-dark-border) !important;
        --gem-sys-color--outline-variant: var(--book-dark-border-subtle) !important;
        --gem-sys-color--primary: var(--book-dark-accent) !important;
        --gem-sys-color--on-primary: #282a36 !important;
      }
      mat-sidenav, bard-sidenav, .side-navigation-v2, .side-nav-container, side-navigation-v2 {
        background-color: var(--book-dark-surface) !important;
        border-right: 1px solid var(--book-dark-border) !important;
      }
      bard-sidenav-content, mat-sidenav-content {
        background-color: var(--book-dark-bg) !important;
      }
      header, .top-bar, bard-mode-switcher, .bard-header {
        background-color: var(--book-dark-bg) !important;
        border-bottom: 1px solid var(--book-dark-border-subtle) !important;
      }
      .follow-up-button, button.mat-mdc-button-base {
        background-color: var(--book-dark-surface) !important;
        color: var(--book-dark-text) !important;
        border: 1px solid var(--book-dark-border) !important;
      }
      .input-area-container, .input-area, .text-input-field, rich-textarea, .chat-window-bottom, .bottom-container, fieldset.input-field-wrapper {
        background-color: var(--book-dark-surface) !important;
        border-color: var(--book-dark-border) !important;
        color: var(--book-dark-text) !important;
      }
      .input-area-container:focus-within, .text-input-field:focus-within {
        border-color: var(--book-dark-accent) !important;
        box-shadow: 0 0 0 1px var(--book-dark-accent) !important;
      }
      .model-response-text, .message-content, .user-query-container, .response-container-content, .markdown, .markdown-main-panel, .md-content, message-content, .rendered-markdown,
      .markdown p, .markdown-main-panel p, .md-content p, message-content p, .model-response-text p,
      .markdown li, .md-content li, message-content li,
      .markdown td, .markdown th {
        color: var(--book-dark-text) !important;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Georgia", serif !important;
        line-height: 1.75 !important;
      }
      .markdown p, .markdown-main-panel p {
        font-size: 16.5px !important;
        margin-bottom: 0.85em !important;
      }

      /* 强对比纯白粗体 */
      .markdown strong, .markdown b,
      .md-content strong, .md-content b,
      message-content strong, message-content b,
      .model-response-text strong, .model-response-text b,
      .rendered-markdown strong, .rendered-markdown b,
      strong, b {
        color: #ffffff !important;
        font-weight: 700 !important;
      }

      /* Obsidian Dracula 同款高亮彩虹标题体系 */
      .markdown h1, .md-content h1, message-content h1, .model-response-text h1, .rendered-markdown h1, h1 {
        color: var(--book-dark-h1, #8be9fd) !important;
        font-weight: 700 !important;
        margin-top: 1.2em !important;
        margin-bottom: 0.5em !important;
      }
      .markdown h2, .md-content h2, message-content h2, .model-response-text h2, .rendered-markdown h2, h2 {
        color: var(--book-dark-h2, #50fa7b) !important;
        font-weight: 700 !important;
        margin-top: 1.1em !important;
        margin-bottom: 0.4em !important;
      }
      .markdown h3, .md-content h3, message-content h3, .model-response-text h3, .rendered-markdown h3, h3 {
        color: var(--book-dark-h3, #ffb86c) !important;
        font-weight: 600 !important;
        margin-top: 1em !important;
        margin-bottom: 0.3em !important;
      }
      .markdown h4, .md-content h4, message-content h4, .model-response-text h4, .rendered-markdown h4, h4 {
        color: var(--book-dark-h4, #ff79c6) !important;
        font-weight: 600 !important;
      }
      .markdown h5, .md-content h5, message-content h5, .model-response-text h5, .rendered-markdown h5, h5 {
        color: var(--book-dark-h5, #bd93f9) !important;
        font-weight: 600 !important;
      }
      .markdown h6, .md-content h6, message-content h6, .model-response-text h6, .rendered-markdown h6, h6 {
        color: var(--book-dark-h6, #f1fa8c) !important;
        font-weight: 600 !important;
      }

      /* 链接高光与下划线 */
      .markdown a, .md-content a, message-content a, .model-response-text a, .rendered-markdown a, a {
        color: var(--book-dark-accent) !important;
        text-decoration: underline !important;
        text-underline-offset: 3px !important;
      }
      .markdown a:hover, .md-content a:hover, message-content a:hover, .model-response-text a:hover, .rendered-markdown a:hover {
        color: var(--book-dark-accent-secondary) !important;
      }

      /* 行内代码粉紫高光 (Dracula 经典粉色) */
      .markdown code:not(pre code),
      .md-content code:not(pre code),
      message-content code:not(pre code),
      .model-response-text code:not(pre code),
      .rendered-markdown code:not(pre code),
      code:not(pre code) {
        background-color: var(--book-dark-surface) !important;
        color: var(--book-dark-accent-secondary, #ff79c6) !important;
        border: 1px solid var(--book-dark-border-subtle) !important;
        padding: 0.15em 0.35em !important;
        border-radius: 0.25rem !important;
        font-size: 0.9em !important;
      }

      /* 数学公式高对比纯白 */
      .katex, .katex-display, .math-block, [class*="math"] {
        color: #f8f8f2 !important;
      }

      /* 彻底消灭底部黑色渐变雾 (input-container ::before) */
      .bottom-container, .chat-window-bottom {
        background-color: transparent !important;
      }
      div[class*="gradient"], .gradient, .fade-gradient {
        background: linear-gradient(180deg, transparent 0%, var(--book-dark-bg) 100%) !important;
      }
      input-container, .input-container, .input-gradient {
        background-color: var(--book-dark-bg) !important;
        background: var(--book-dark-bg) !important;
      }
      input-container::before, input-container::after,
      .input-container::before, .input-container::after,
      .input-gradient::before, .input-gradient::after {
        background: linear-gradient(180deg, transparent 0%, var(--book-dark-bg) 100%) !important;
      }

      /* 表格高对比与 Obsidian 同款青蓝标题 / 紫色分割线 */
      table, .table-block, .table-content {
        color: var(--book-dark-text) !important;
      }
      th {
        color: var(--book-dark-h1, #8be9fd) !important;
        font-weight: 700 !important;
        border-bottom: 2px solid var(--book-dark-accent, #bd93f9) !important;
        background-color: var(--book-dark-surface) !important;
        padding: 8px 12px !important;
      }
      td {
        color: var(--book-dark-text) !important;
        border-bottom: 1px solid var(--book-dark-border) !important;
        padding: 8px 12px !important;
      }
      tr:hover td {
        background-color: var(--book-dark-surface-high) !important;
      }

      /* 全局文本划选紫色半透明高亮 */
      ::selection {
        background-color: rgba(189, 147, 249, 0.35) !important;
        color: #ffffff !important;
      }

      /* 提问气泡强化 Obsidian 紫色左边缘与质感 */
      .user-query, .user-query-bubble, .user-query-bubble-with-background {
        background-color: var(--book-dark-surface) !important;
        color: var(--book-dark-text) !important;
        border: 1px solid var(--book-dark-border) !important;
        border-left: 3px solid var(--book-dark-accent) !important;
      }

      /* 发送按钮与核心交互按钮紫光 */
      .send-button, button.send-button, [aria-label*="发送"], [aria-label*="Send"] {
        color: var(--book-dark-accent) !important;
      }
      button.mat-mdc-unelevated-button.mat-primary {
        background-color: var(--book-dark-accent) !important;
        color: #282a36 !important;
      }
      code-block, pre, .code-block, pre:has(code) {
        background-color: var(--book-dark-code-bg) !important;
        border: 1px solid var(--book-dark-border) !important;
      }
      .code-block-decoration, .code-block-header {
        background-color: var(--book-dark-surface) !important;
        border-bottom: 1px solid var(--book-dark-border) !important;
        color: var(--book-dark-text-muted) !important;
      }
      img, video, canvas, picture, .user-avatar, .bard-avatar, svg:not(.theme-tintable) {
        filter: none !important;
      }
    `;
  }

  function generateChatGptCSS() {
    return `
      :root,
      html,
      html.dark,
      html.chatgpt-theme,
      html.book-dark-mode-active,
      body {
        --color-token-main-surface-primary: var(--book-dark-bg) !important;
        --color-token-side-bar-background: var(--book-dark-surface) !important;
        --color-surface-secondary: var(--book-dark-surface) !important;
        --color-token-bg-primary: var(--book-dark-bg) !important;
        --color-token-bg-secondary: var(--book-dark-surface) !important;
        --color-token-border-default: var(--book-dark-border) !important;
        --color-token-border-light: var(--book-dark-border-subtle) !important;
        --color-token-border-heavy: var(--book-dark-border) !important;
        --color-token-input-border: var(--book-dark-border) !important;
        --color-token-dropdown-background: var(--book-dark-surface) !important;
        --color-surface-tertiary: var(--book-dark-surface-high) !important;
        --color-background-callout-surface: var(--book-dark-surface-high) !important;
        --main-surface-primary: var(--book-dark-bg) !important;
        --main-surface-secondary: var(--book-dark-surface) !important;
        --main-surface-tertiary: var(--book-dark-surface-high) !important;
        --sidebar-surface-primary: var(--book-dark-surface) !important;
        --sidebar-surface-secondary: var(--book-dark-surface-high) !important;
        --sidebar-surface-tertiary: var(--book-dark-border) !important;
        --wb-surface-primary: var(--book-dark-bg) !important;
        --wb-surface-secondary: var(--book-dark-surface) !important;
        --wb-border: var(--book-dark-border-subtle) !important;
        --wb-border-hover: var(--book-dark-border) !important;
        --app-color-background-surface: var(--book-dark-bg) !important;
        --app-color-background-card: var(--book-dark-surface) !important;
        --app-color-background-editor-opaque: var(--book-dark-code-bg) !important;
        --input-outline-border-color-hover: var(--book-dark-border) !important;
        --input-outline-border-color-focus: var(--book-dark-accent) !important;
        background-color: var(--book-dark-bg) !important;
      }

      /* 核心布局框架与滚动容器：阅读主画布提升至与 Gemini 一致的暖琥珀表面色 */
      html,
      body {
        background-color: var(--book-dark-bg) !important;
      }

      main,
      [class*="MainContentSurface" i],
      [class*="WorkspaceContent" i],
      [class*="thread-scroll-container" i],
      [class*="Workspace-" i],
      [class*="MainContentViewport" i],
      [class*="MainContentFrame" i],
      [class*="Layout-" i] {
        background-color: var(--book-dark-surface) !important;
      }

      [class*="MainContentLeftBorder"] {
        border-left: 1px solid var(--book-dark-border) !important;
      }

      /* 侧边栏历史记录与导航 (Sidebar & Navigation) */
      nav,
      aside,
      [data-testid="sidebar"],
      [data-testid="chat-history-container"],
      [class*="sidebar"],
      [class*="Sidebar"],
      .bg-surface-secondary,
      .bg-token-sidebar-surface-primary,
      .bg-token-sidebar-surface-secondary {
        background-color: var(--book-dark-surface) !important;
        border-right: 1px solid var(--book-dark-border) !important;
      }

      nav a, aside a, [data-testid*="history-item"], [class*="sidebar"] a {
        color: #D6D1CA !important;
      }

      nav a:hover,
      aside a:hover,
      nav button:hover,
      aside button:hover,
      [data-testid*="history-item"]:hover,
      [class*="sidebar"] a:hover,
      [class*="sidebar"] li:hover,
      li[class*="hover:bg-"]:hover {
        background-color: var(--book-dark-surface-high) !important;
        color: #FFFFFF !important;
      }

      /* 顶部导航栏 (Header Bar) */
      header,
      div[class*="sticky top-0"],
      div[class*="sticky"][class*="top-0"],
      [class*="draggable"] {
        background-color: var(--book-dark-bg) !important;
        border-bottom: 1px solid var(--book-dark-border-subtle) !important;
      }

      /* 用户提问气泡：仅针对消息气泡本体 (User Query Bubble) */
      .bg-user-message,
      [class*="bg-user-message"],
      div[class*="bubble-"] {
        background-color: var(--book-dark-surface-high) !important;
        border: 1px solid var(--book-dark-border) !important;
        border-radius: 1.25rem !important;
        color: #EDE8DF !important;
      }

      .bg-user-message *,
      [class*="bg-user-message"] *,
      div[class*="bubble-"] * {
        color: #EDE8DF !important;
      }

      /* 坚决杜绝父级外层布局容器被误渲染为气泡 (彻底消除外层多余套框) */
      div[class*="group/user-message"],
      [class*="group/user-message"] {
        background: transparent !important;
        background-color: transparent !important;
        border: none !important;
        border-radius: 0 !important;
        box-shadow: none !important;
      }

      /* 模型回复区域：对齐 Gemini 纯白高对比与平滑抗锯齿 (1:1 像素级质感) */
      [data-message-author-role="assistant"] {
        background-color: transparent !important;
      }

      .markdown,
      .prose,
      [class*="markdown" i],
      [class*="MarkdownRoot" i],
      [class*="Paragraph" i],
      [class*="text-size-chat" i],
      main p,
      main li {
        color: #EDE8DF !important;
        font-size: 16.5px !important;
        line-height: 1.75 !important;
        -webkit-font-smoothing: antialiased !important;
        -moz-osx-font-smoothing: grayscale !important;
        text-rendering: optimizeLegibility !important;
      }

      [class*="MarkdownRoot" i] p,
      [class*="MarkdownRoot" i] li,
      [class*="MarkdownRoot" i] span,
      [class*="MarkdownRoot" i] div,
      .markdown p,
      .markdown li,
      .markdown span,
      .markdown div,
      .prose p,
      .prose li,
      .prose span {
        color: #EDE8DF !important;
      }

      /* 大标题彩虹发光体系 (Obsidian Dracula 同款) */
      [class*="Heading" i],
      [class*="MarkdownRoot" i] h1, .markdown h1, .prose h1, main h1 {
        color: var(--book-dark-h1, #8be9fd) !important;
        font-weight: 700 !important;
        border-bottom-color: var(--book-dark-border-subtle) !important;
      }
      [class*="MarkdownRoot" i] h2, .markdown h2, .prose h2, main h2 {
        color: var(--book-dark-h2, #50fa7b) !important;
        font-weight: 700 !important;
        border-bottom-color: var(--book-dark-border-subtle) !important;
      }
      [class*="MarkdownRoot" i] h3, .markdown h3, .prose h3, main h3 {
        color: var(--book-dark-h3, #ffb86c) !important;
        font-weight: 600 !important;
      }
      [class*="MarkdownRoot" i] h4, .markdown h4, .prose h4, main h4 {
        color: var(--book-dark-h4, #ff79c6) !important;
        font-weight: 600 !important;
      }
      [class*="MarkdownRoot" i] h5, .markdown h5, .prose h5, main h5 {
        color: var(--book-dark-h5, #bd93f9) !important;
        font-weight: 600 !important;
      }
      [class*="MarkdownRoot" i] h6, .markdown h6, .prose h6, main h6 {
        color: var(--book-dark-h6, #f1fa8c) !important;
        font-weight: 600 !important;
      }

      /* 粗体高亮纯白 */
      [class*="MarkdownRoot" i] strong,
      [class*="MarkdownRoot" i] b,
      .markdown strong,
      .prose strong,
      .markdown b,
      .prose b,
      main strong,
      main b {
        color: #FFFFFF !important;
        font-weight: 700 !important;
      }

      .markdown a,
      .prose a {
        color: var(--book-dark-accent) !important;
      }

      .markdown blockquote,
      .prose blockquote {
        border-left: 3px solid var(--book-dark-accent) !important;
        background-color: var(--book-dark-surface) !important;
        color: #D6D1CA !important;
        padding: 0.5rem 1rem !important;
        border-radius: 0 0.375rem 0.375rem 0 !important;
      }

      .markdown table,
      .prose table {
        border-color: var(--book-dark-border) !important;
      }

      .markdown th,
      .markdown td,
      .prose th,
      .prose td {
        border: 1px solid var(--book-dark-border) !important;
        background-color: var(--book-dark-surface) !important;
        color: #E3E3E3 !important;
      }

      /* 代码块容器与头部底色 */
      pre,
      pre code,
      div.overflow-y-auto:has(> code) {
        background-color: var(--book-dark-code-bg) !important;
        border: 1px solid var(--book-dark-border) !important;
        border-radius: 0.5rem !important;
      }

      pre div:first-child,
      div:has(> button[aria-label*="Copy"]),
      div:has(> button[aria-label*="复制"]) {
        background-color: var(--book-dark-surface) !important;
        border-bottom: 1px solid var(--book-dark-border) !important;
        color: #D6D1CA !important;
      }

      code:not(pre code) {
        background-color: var(--book-dark-surface) !important;
        color: var(--book-dark-accent) !important;
        border: 1px solid var(--book-dark-border-subtle) !important;
        padding: 0.15em 0.35em !important;
        border-radius: 0.25rem !important;
      }

      /* 输入框区域与底部渐变 (Composer & Prompt Area) */
      [class*="ComposerLayoutRoot"],
      [class*="ComposerModeSurface"],
      [class*="composer-"],
      [class*="RichTextInput"],
      form:has(.ProseMirror),
      form:has(#prompt-textarea) {
        background-color: var(--book-dark-surface) !important;
        border: 1px solid var(--book-dark-border) !important;
        color: #E3E3E3 !important;
      }

      [class*="ComposerLayoutRoot"]:focus-within,
      form:has(.ProseMirror):focus-within,
      form:has(#prompt-textarea):focus-within {
        border-color: var(--book-dark-accent) !important;
        box-shadow: 0 0 0 1px var(--book-dark-accent) !important;
      }

      .ProseMirror,
      #prompt-textarea,
      .ProseMirror p {
        color: #E3E3E3 !important;
      }

      .ProseMirror:focus,
      #prompt-textarea:focus {
        outline: none !important;
      }

      /* 底部防遮挡渐变消除 */
      div[class*="bg-gradient-to-t"],
      div[class*="from-token-main-surface-primary"],
      div:has([class*="ComposerLayoutRoot"])::before {
        background: linear-gradient(180deg, transparent 0%, var(--book-dark-bg) 100%) !important;
      }

      /* 下拉菜单、弹窗与模态框 (Popovers & Modals) */
      [role="dialog"],
      [role="menu"],
      [role="listbox"],
      div[data-radix-popper-content-wrapper] > div,
      div[data-state="open"],
      div[class*="popover"],
      div[class*="dropdown-menu"] {
        background-color: var(--book-dark-surface) !important;
        border: 1px solid var(--book-dark-border) !important;
        color: #E3E3E3 !important;
      }

      [role="menuitem"]:hover,
      [role="option"]:hover,
      button[role="menuitem"]:hover {
        background-color: var(--book-dark-surface-high) !important;
      }

      /* 消息动作按钮 */
      button[class*="turn-action"],
      button[class*="cursor-interaction"] {
        color: #B5AEA4 !important;
      }
      button[class*="turn-action"]:hover,
      button[class*="cursor-interaction"]:hover {
        color: #FFFFFF !important;
        background-color: var(--book-dark-surface-high) !important;
      }

      /* 媒体内容保护 */
      img,
      video,
      canvas,
      picture,
      svg:not(.theme-tintable) {
        filter: none !important;
      }
    `;
  }

  function generateUniversalCSS() {
    return `
      html.book-dark-mode-active,
      html.book-dark-mode-active body {
        background-color: var(--book-dark-bg) !important;
        color: var(--book-dark-text) !important;
      }
      html.book-dark-mode-active div,
      html.book-dark-mode-active section,
      html.book-dark-mode-active article,
      html.book-dark-mode-active aside,
      html.book-dark-mode-active nav,
      html.book-dark-mode-active header,
      html.book-dark-mode-active footer,
      html.book-dark-mode-active main {
        border-color: var(--book-dark-border-subtle) !important;
      }
      html.book-dark-mode-active p,
      html.book-dark-mode-active li,
      html.book-dark-mode-active blockquote {
        color: var(--book-dark-text) !important;
      }
      html.book-dark-mode-active h1 { color: var(--book-dark-h1, #8be9fd) !important; font-weight: 700 !important; }
      html.book-dark-mode-active h2 { color: var(--book-dark-h2, #50fa7b) !important; font-weight: 700 !important; }
      html.book-dark-mode-active h3 { color: var(--book-dark-h3, #ffb86c) !important; font-weight: 600 !important; }
      html.book-dark-mode-active h4 { color: var(--book-dark-h4, #ff79c6) !important; font-weight: 600 !important; }
      html.book-dark-mode-active h5 { color: var(--book-dark-h5, #bd93f9) !important; font-weight: 600 !important; }
      html.book-dark-mode-active h6 { color: var(--book-dark-h6, #f1fa8c) !important; font-weight: 600 !important; }
      html.book-dark-mode-active strong, html.book-dark-mode-active b { color: #ffffff !important; font-weight: 700 !important; }
      html.book-dark-mode-active [class*="card"],
      html.book-dark-mode-active [class*="panel"],
      html.book-dark-mode-active [class*="box"],
      html.book-dark-mode-active [class*="menu"],
      html.book-dark-mode-active [class*="dropdown"],
      html.book-dark-mode-active [class*="modal"],
      html.book-dark-mode-active [class*="dialog"],
      html.book-dark-mode-active [class*="sidebar"],
      html.book-dark-mode-active table,
      html.book-dark-mode-active tr,
      html.book-dark-mode-active td,
      html.book-dark-mode-active th {
        background-color: var(--book-dark-surface) !important;
        color: var(--book-dark-text) !important;
        border-color: var(--book-dark-border) !important;
      }
      html.book-dark-mode-active a {
        color: var(--book-dark-accent) !important;
      }
      html.book-dark-mode-active input:not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]),
      html.book-dark-mode-active textarea,
      html.book-dark-mode-active select {
        background-color: var(--book-dark-surface-high) !important;
        color: var(--book-dark-text) !important;
        border: 1px solid var(--book-dark-border) !important;
      }
      html.book-dark-mode-active pre,
      html.book-dark-mode-active code {
        background-color: var(--book-dark-code-bg) !important;
        color: var(--book-dark-text) !important;
        border-color: var(--book-dark-border) !important;
      }
    `;
  }

  function updateStyleTag(id, cssContent) {
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement("style");
      el.id = id;
    }
    el.textContent = cssContent;
    const parent = document.head || document.documentElement;
    if (parent) {
      parent.appendChild(el); // 确保置于 head 尾部，获得最高级联优先级，防止被后置样式或冲突插件覆盖
    }
  }

  function removeStyleTag(id) {
    const el = document.getElementById(id);
    if (el) el.remove();
  }

  function syncTimezoneGuard(config) {
    const hostname = window.location.hostname;
    if (!isChatGptHost(hostname)) return;

    const tzGuard = config.timezoneGuard || DEFAULT_CONFIG.timezoneGuard;
    const isEnabled = tzGuard.enabled !== false;
    let targetTz = tzGuard.mode === "custom" && tzGuard.customTimezone
      ? tzGuard.customTimezone
      : (tzGuard.detectedTimezone || "America/Los_Angeles");

    window.dispatchEvent(
      new CustomEvent("PULSE_TIMEZONE_CONFIG_UPDATE", {
        detail: { enabled: isEnabled, timezone: targetTz }
      })
    );
  }

  function applyConfig(config) {
    const hostname = window.location.hostname;
    syncTimezoneGuard(config);

    const isEnabled = isSiteEnabled(config, hostname);

    // 若未启用，完全清除任何注入样式与标记，彻底让位给原生或 Dark Reader
    if (!isEnabled) {
      removeStyleTag(STYLE_ID_VARS);
      removeStyleTag(STYLE_ID_RULES);
      document.documentElement.classList.remove("book-dark-mode-active");
      return;
    }

    const palette = getPalette(config);
    updateStyleTag(STYLE_ID_VARS, generateCSSVars(palette));

    if (isGeminiHost(hostname)) {
      updateStyleTag(STYLE_ID_RULES, generateGeminiCSS());
      document.documentElement.classList.add("book-dark-mode-active");
    } else if (isChatGptHost(hostname)) {
      updateStyleTag(STYLE_ID_RULES, generateChatGptCSS());
      document.documentElement.classList.add("book-dark-mode-active");
    } else {
      updateStyleTag(STYLE_ID_RULES, generateUniversalCSS());
      document.documentElement.classList.add("book-dark-mode-active");
    }
  }

  function mergeWithDefault(stored) {
    if (!stored) return { ...DEFAULT_CONFIG };
    const siteRules = { ...DEFAULT_CONFIG.siteRules, ...(stored.siteRules || {}) };
    const timezoneGuard = { ...DEFAULT_CONFIG.timezoneGuard, ...(stored.timezoneGuard || {}) };
    let activePreset = stored.activePreset;
    // 自动对齐：若为原默认黄金书卷 parchment 或历史旧 obsidian，自动平滑对齐为 Dracula 紫夜 (Obsidian同款)
    if (!activePreset || activePreset === "parchment" || activePreset === "obsidian") {
      activePreset = "dracula";
    }
    return {
      ...DEFAULT_CONFIG,
      ...stored,
      activePreset,
      siteRules,
      timezoneGuard
    };
  }

  chrome.storage.local.get(DEFAULT_CONFIG, (items) => {
    applyConfig(mergeWithDefault(items));
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local") {
      chrome.storage.local.get(DEFAULT_CONFIG, (items) => {
        applyConfig(mergeWithDefault(items));
      });
    }
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message && message.type === "BOOK_DARK_MODE_CONFIG_UPDATE") {
      applyConfig(mergeWithDefault(message.config));
      sendResponse({ status: "ok" });
    }
  });
})();
