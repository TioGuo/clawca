<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/brand/clawca/svg/clawca-horizontal-on-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/brand/clawca/svg/clawca-horizontal.svg" />
    <img alt="Clawca — Where claws meet fins." src="./assets/brand/clawca/svg/clawca-horizontal.svg" width="460" />
  </picture>
</p>

<h3 align="center">Where claws meet fins. · 当龙虾钳遇见虎鲸鳍。</h3>

<p align="center">
  <strong>Clawca（爪卡）</strong> —— 把 <strong>OpenClaw</strong> 接入 <strong>Orca</strong> 的桥接与集成项目
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/brand/youtiaostudio/youtiaostudio-dark-bg.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/brand/youtiaostudio/youtiaostudio.svg" />
    <img alt="youtiaostudio" src="./assets/brand/youtiaostudio/youtiaostudio.svg" width="160" />
  </picture><br />
  <sub><strong>Clawca by youtiaostudio 🦞🐋</strong></sub>
</p>

<p align="center">
  <a href="./docs/architecture.md">架构设计</a> ·
  <a href="./docs/brand.md">品牌规范</a> ·
  <a href="./docs/workflow.md">提交与发布规范</a> ·
  <a href="./AGENTS.md">AGENTS.md</a> ·
  <a href="./CHANGELOG.md">更新日志</a>
</p>

---

## 简介

**Clawca（中文昵称：爪卡）** 致力于打通 **OpenClaw** 与 **Orca** 两大智能体工作流生态：

- **🦞 OpenClaw 侧**：多通道消息触达、个人助理能力、记忆、技能与自动化任务调度。
- **🐋 Orca 侧**：Git Worktree 隔离、多智能体会话编排、托管终端（Terminal）、内置浏览器（Browser）、Plugin 扩展面板与 MCP 工具体系。

Clawca 的目标是在两者之间建立稳定、可控、低心智负担的连接层，让你可以从 OpenClaw 顺畅驱动 Orca 工作区与编码智能体，也能在 Orca 中直观观测、控制并协作调用 OpenClaw。

---

## 快速上手（`v0.2.0`：在 Orca 里和云端 OpenClaw 对话）

Clawca 已是一个开箱即用的 **Orca 原生插件**（无需额外构建步骤、零第三方依赖）：

1. **在 Orca 中加载插件**（二选一）：
   - 从 GitHub 直接安装：
     ```bash
     orca plugin install https://github.com/TioGuo/clawca
     ```
   - 或在本地开发目录加载：
     ```bash
     orca plugin dev load .
     ```
   > 首次加载时 Orca 会提示权限确认（`storage:own`、`secrets:own`、`settings:own`），确认后附带 Orca 给出的 `--approve <fingerprint>` 即可启用。
2. **打开 Clawca 侧边栏面板**：点击 Orca 右侧活动栏的 **Clawca 鲸钳图标**（或运行 `orca plugin open local.clawca --panel chat`）。
3. **连接云端 OpenClaw**（二选一）：
   - **设置码一键配对（推荐）**：在云端 OpenClaw 打开 **「设置 → 设备 → 连接设备 → 复制设置码」**，粘贴到 Clawca 的 **「设置码一键连接」** 输入框并点 **「使用设置码连接」**（自动完成 Ed25519 设备配对并在系统钥匙串加密保存设备凭据）。
   - **手动配置**：展开 **「手动填写地址 / Token / 协议」**，填写 `https://...` / `wss://...` 与 Gateway Token（支持自动检测 Gateway WebSocket 与 OpenAI 兼容 HTTP）。
4. 看到绿色 **「连接成功」** 后点 **「开始对话」** 即可直接与云端 OpenClaw 聊天。

---

## 核心规划方向

| 方向 | 说明 | 状态 |
| --- | --- | --- |
| **项目基建与规范** | 品牌视觉资产、文档体系、`AGENTS.md`、Git 与 Release 自动化规范 | ✅ `v0.1.0` 已完成 |
| **Orca 侧边栏云端对话插件** | `trusted-worker` + 全高度原生主题聊天面板 + 设置码一键配对 + 云端历史会话载入 + `Enter` 发送 / `Shift+Enter` 换行 + 停止生成 | ✅ `v0.3.0` 已完成 |
| **常驻长连接与多模态附件** | 单一常驻 WebSocket 长连接（自动重连 + 多端实时推送同步）+ `Ctrl+V` 截图粘贴 / 拖拽 / 选择图片与文件发送 | ✅ `v0.4.0` 已完成 |
| **Orca 工作区上下文联动** | 只读 `workspace:read` + `workspace.changed` 实时同步，输入框一键开关附带当前项目、分支、路径与终端上下文 | ✅ `v0.5.0` 已完成 |
| **终端报错附带、历史分页与搜索** | 只读 `terminal:read` 一键附带最后 45 行终端输出、顶部「加载更早记录」分页、`Ctrl+F` 面板内搜索与正式安装分发 | ✅ `v0.6.0` 已完成 |
| **OpenClaw 军团总指挥（God Mode）** | OpenClaw 在 Orca 项目中创建/关闭智能体，默认完成后静默，支持按需订阅/取消订阅单个智能体消息，提供「关闭 / 审批 / 全自动」三档模式与「军团」面板 | ✅ `v0.7.0` 已完成 |
| **OpenClaw Node 远程直控与体验打磨** | 接入 OpenClaw 原生 `node` 角色、新建会话与失败重试 | 🚧 规划中 (`v0.8.0`) |

> 详细接入方案与选型见 [`docs/architecture.md`](./docs/architecture.md)。

---

## 主题色与品牌视觉

Clawca 品牌采用 **虎鲸黑 / 深海蓝、海洋蓝、龙虾红** 三色体系，全部矢量与位图资源位于 [`assets/brand/`](./assets/brand/)：

| 色彩名 | 视觉角色 | Hex |
| --- | --- | --- |
| **深海蓝（虎鲸黑）** | 主色 / 深色画布与虎鲸主体 | `#0A2038` |
| **浅海蓝（海洋蓝）** | 海洋高光 / 交互与连接态 | `#68D9FF` |
| **珊瑚红（龙虾红）** | 龙虾钳强调色 / 关键动作 | `#FF493E` |
| **纯白** | 反白字标与高对比文字 | `#FFFFFF` |

完整配色表与 Logo 使用规范见 [`docs/brand.md`](./docs/brand.md)。

---

## 文档导航

| 文档 | 内容 |
| --- | --- |
| [`AGENTS.md`](./AGENTS.md) | 面向所有 AI 智能体的协作规范、目录约定与强制提交/发布纪律 |
| [`docs/architecture.md`](./docs/architecture.md) | OpenClaw × Orca 集成架构、接口能力面与分阶段路线图 |
| [`docs/brand.md`](./docs/brand.md) | Clawca 与 youtiaostudio 的品牌资产清单、色值与使用规范 |
| [`docs/workflow.md`](./docs/workflow.md) | 小功能即时 Git 提交与版本里程碑 GitHub Push / Release 操作指南 |
| [`CHANGELOG.md`](./CHANGELOG.md) | 语义化版本变更记录 |

---

## 开发与发布纪律

本项目遵循严格的原子化提交与版本发布流程（详见 [`docs/workflow.md`](./docs/workflow.md)）：

1. **小功能即提交**：每完成一个独立小功能、修复或文档模块，立即做一次语义化 `git commit`。
2. **版本即发布**：每完成一个版本里程碑，更新 `CHANGELOG.md`，推送到 GitHub 仓库并发布对应的 GitHub Release。
