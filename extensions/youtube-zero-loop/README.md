# YouTube Local Takeover Engine (Edge / Chrome 独立纯净微扩展)

专为 YouTube 原生播放器打造的纯本地离线无损接管与零流量无限循环回放引擎。

## 核心设计理念
1. **普通视频零干预**：未离线的普通视频 100% 保持 YouTube 原生纯净播放，不注入任何网络拦截，零干扰、零风险。
2. **纯浏览器原生 Blob 接管 (免 Pulse 依赖·零卡顿)**：
   - 采用浏览器原生 `IndexedDB` (`PulseYtOfflineDB`) 与 `URL.createObjectURL(blob)`。
   - 视频直接由 Chromium 内部 `BlobReader` 从磁盘高速读取，**完全脱离 HTTP 服务器与 TCP 网络套接字**。
   - 彻底根除因 Chromium 前进缓冲区上限（~80MB / ~168秒）导致的 TCP 空闲超时卡顿，即使 Pulse Monitor 服务完全关闭，播放、无限循环与毫秒级拖拽定位依然 100% 独立稳定工作。
3. **多轨极速离线注入**：
   - **自动同步**：初次加载时若本地 Pulse 服务存在已下载的 `data/youtube-offline/:id.mp4`，自动一次性拉取并存入 IndexedDB，永久脱离端口。
   - **拖拽直传**：直接将电脑里的任意 `.mp4` 文件拖入 YouTube 播放器区域，即可瞬间完成离线持久化与接管。
   - **文件选择**：点击右下角 HUD 按钮，在弹窗中点击「选择电脑中的 MP4 文件直接接管」，任意选择本地文件。
   - **顺水推舟录制**：在正常听歌时开启「下轮循环自动录制」，待自然跳回 0:00 时录制一整轮音画，收工后直接存入浏览器离线库。
4. **完整保留原生 UI**：所有原生播放器交互（播放/暂停、进度条拖拽、音量调整、快捷键、Edge F 键 Win11 DirectComposition 硬件加速真全屏、死循环回绕）均 100% 正常工作。
5. **单一真理来源 (SSOT)**：
   `youtube-loop-cache.js` 与 `extensions/pulse-companion/youtube-loop-cache.js` 建立 NTFS 物理硬链接（Hardlink）。修改任意一处，两端实时自动同步。

## Edge / Chrome 启用与刷新
1. 打开浏览器扩展管理页：
   - Edge: `edge://extensions/`
   - Chrome: `chrome://extensions/`
2. 打开「开发人员模式」
3. 点击「重新加载」本插件（目录：`D:\Study\Vue-\pulse-monitor\extensions\youtube-zero-loop` 或 `pulse-companion`）
4. 刷新 YouTube 视频页面（F5）即可自动生效。

## 离线视频放置目录
`D:\Study\Vue-\pulse-monitor\data\youtube-offline\{视频ID}.mp4`
（点击播放器右下角控制栏的 HUD 按钮，即可在弹窗中一键在资源管理器中打开该目录，或直接选择本地视频文件绑定）。
