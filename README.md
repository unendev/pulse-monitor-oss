# Pulse Monitor (Open-Source Edition)

个人全景情报中枢、知识工作台与宿主机守护系统（开源精简版）。

## 核心模块

- **多源情报聚合与 AI 提炼 (`providers/` & `services/synthesizer.js`)**
  - 聚合技术社区（LINUX DO、阮一峰周刊）、游戏开发动态（Gamedev / Reddit / 小黑盒）及定向专栏流，支持五轴结构化评分与近 7 日事件归组。
- **闪念微记、行动待办与深度长文 (`routes/memos.js`, `routes/todos.js`, `services/articleEngine.js`)**
  - 基于 SQLite（WAL 模式）的本地优先知识库，支持 CodeMirror 6 实时预览、KaTeX / Mermaid 离线渲染、本地 RapidOCR 图片文字提取及静态博客导出。
- **宿主机守护与网关协同 (`daemons/` & `tray/`)**
  - 包含 Chrome DevTools 持久化网关、Windows 闲置工作集修剪与孤儿进程回收（PPID 祖先链追踪）、以及系统托盘常驻控制。
- **浏览器伴侣扩展 (`extensions/pulse-companion`)**
  - 复用本地已登录浏览器会话，支持低频静默回传与页面辅助增强。

## 目录结构

```text
pulse-monitor-oss/
├── server.js              # Express 主服务入口
├── routes/                # REST API 路由
├── services/              # 核心业务引擎（情报、笔记、待办、长文、调度）
├── providers/             # 外部数据源抓取与宿主机探针
├── daemons/               # 后台常驻守护进程
├── public/                # 前端工作台（Vanilla JS + CSS + CM6）
├── extensions/            # Chrome 伴侣扩展
├── tools/                 # OCR 与底层辅助工具源码
├── tray/                  # Windows 系统托盘源码 (C#)
└── config.example.json    # 配置文件模板
```

## 快速开始

```bash
# 1. 安装依赖
pnpm install

# 2. 复制配置模板并按需修改
cp config.example.json config.json

# 3. 启动服务
pnpm start
```

## 开源说明

本仓库为 `Pulse Monitor` 的公开开源精简版本，已剥离个人数据库（`data/*.db`）、本地 Cookies、运行日志与私有配置。

## License

MIT
