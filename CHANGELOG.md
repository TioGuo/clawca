# 更新日志（Changelog）

本项目变更记录遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 风格，版本号遵循 [Semantic Versioning (SemVer)](https://semver.org/lang/zh-CN/)。

---

## [Unreleased]

### Planned
- 多会话（Session）切换与按需附加当前 Orca Worktree / 终端上下文

---

## [0.2.0] - 2026-12-20

### Added
- 新增 Orca 原生插件清单 [`orca-plugin.json`](./orca-plugin.json) 与 [`tsconfig.json`](./tsconfig.json)（`trusted-worker` + `components` 面板 + 底部状态栏 + 自定义 Clawca 鲸钳矢量图标）
- 新增云端 OpenClaw 双协议连接器 [`src/openclaw-client.ts`](./src/openclaw-client.ts)：
  - 支持 **OpenClaw Gateway WebSocket**（`connect.challenge` / `connect` 握手、`chat.send` 与 `delta`/`final` 流式事件）
  - 支持 **OpenAI 兼容 HTTP**（`/v1/chat/completions` 与 `/v1/models` / `/health` 探测）
  - 默认 `auto` 自动检测，WS 不可用时自动回退 HTTP
- 新增插件 Worker 桥接 [`src/worker.ts`](./src/worker.ts) 与类型契约 [`src/protocol.ts`](./src/protocol.ts)：
  - Token 通过 Orca `secrets:own` 加密存入 OS 钥匙串
  - 对话记录与连接状态持久化在 `storage:own`
  - 实时同步底部状态栏 `Clawca · 在线 / 离线 / 未配置` 并提供命令面板 `Clawca: Test Cloud OpenClaw Connection`
- 新增 Orca 侧边栏面板 [`src/panel.tsx`](./src/panel.tsx)（对话页 + 连接配置页 + 流式回复 + Markdown 渲染）
- 新增插件测试与场景检查 [`src/worker.test.ts`](./src/worker.test.ts)、[`src/panel.test.tsx`](./src/panel.test.tsx)、[`src/panel.check.ts`](./src/panel.check.ts)，全部通过 `orca plugin validate`、`orca plugin test` 与 `orca plugin check`

---

## [0.1.0] - 2026-12-20

### Added
- 导入 Clawca v1 全套品牌资产（`svg`、`png`、`web`、`cover`、`preview`）至 `assets/brand/clawca/`
- 导入 youtiaostudio 工作室品牌资产（`svg`、`png`、`gif`、`mp4`）至 `assets/brand/youtiaostudio/`
- 新增 `.gitignore` 基础忽略配置
- 新增 [`AGENTS.md`](./AGENTS.md)，定义 AI 智能体协作规则、品牌约定以及强制小功能 Git 提交与版本 Release 规范
- 新增 [`README.md`](./README.md) 与核心项目文档：
  - [`docs/architecture.md`](./docs/architecture.md)（OpenClaw × Orca 架构与集成设计）
  - [`docs/brand.md`](./docs/brand.md)（品牌视觉与色值规范）
  - [`docs/workflow.md`](./docs/workflow.md)（Git 提交与 GitHub Release 工作流）
- 初始化并关联 GitHub 仓库 `TioGuo/clawca`
