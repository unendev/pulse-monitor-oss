# Pulse Monitor Companion // 浏览器伴侣扩展 (Chrome Extension v1.1.0)

专为 **Pulse Monitor** 打造的轻量级浏览器扩展。解决 YouTube Studio 等高风控平台的私密创作者指标（28天观看时长、YPP 4000h 获利进度、完播留存等）难以在后台定时抓取的难题。

---

## ✨ 核心特性

- 🛡️ **零风控·免常驻标签页**：运行在本地合法 Chrome 浏览器环境中，通过 `chrome.cookies` 与后台 Service Worker 自动完成 Google 签名计算与 API 调用，**完全不需要保持 YouTube Studio 标签页开启**！
- ⏰ **定时静默轮询**：每 60 分钟自动在无界面后台向 YouTube 官方创作者 API 请求最新指标，并静默回传至本地 Pulse Monitor (`http://localhost:3600`)。
- ⚡ **双模自适应架构**：
  - **模式 A (主)**：纯后台静默同步（免开任何标签页）。
  - **模式 B (辅)**：若你恰好打开了 YouTube Studio，前台 content script 会以 3 分钟防抖自动嗅探并在右下角弹出呼吸提示。
- 🎨 **赛博暗色控制台**：点击扩展图标即可查验当前 3600 服务连通性、当前捕获指标（时长、订阅、播放量、YPP进度），并支持随时点击 **「⚡ 立即后台静默同步」**。

---

## 🚀 30 秒安装指南 (加载已解压的扩展程序)

1. 打开 Chrome 浏览器，在地址栏输入：
   ```text
   chrome://extensions/
   ```
2. 开启右上角的 **「开发者模式」 (Developer mode)** 开关。
3. 点击左上角的 **「加载已解压的扩展程序」 (Load unpacked)** 按钮。
4. 选择本项目中的扩展目录：
   ```text
   D:\Study\Vue-\pulse-monitor\extensions\pulse-companion
   ```
   *(如果之前已经加载过，只需点击该扩展卡片右下角的 🔄 刷新图标即可生效最新代码)*
5. 完成！在 Chrome 工具栏将 **Pulse Companion** 钉在工具栏即可。

---

## 🔄 同步机制说明

- **完全后台化**：只要 Chrome 浏览器在运行，后台 Service Worker 就会按周期（或在浏览器启动时）静默向 YouTube Studio 官方 API 发起鉴权请求，解析 28 天时长、订阅数并推送到本地 `POST /api/youtube/sync`。
- **一键即时同步**：在任何网页（无论是不是 YouTube），点击插件图标并点击「⚡ 立即后台静默同步」，后台都会立刻执行一次官方接口查询并更新数据。
