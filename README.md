<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/brand/clawca/svg/clawca-horizontal-on-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/brand/clawca/svg/clawca-horizontal.svg" />
    <img alt="Clawca — Where claws meet fins." src="./assets/brand/clawca/svg/clawca-horizontal.svg" width="460" />
  </picture>
</p>

<h3 align="center">Where claws meet fins. · 当龙虾钳遇见虎鲸鳍。</h3>

<p align="center">
  <strong>Clawca（爪卡）</strong> —— 把 <strong>OpenClaw</strong> 接入 <strong>Orca</strong> 的桥接与集成项目<br />
  <sub>Clawca by youtiaostudio 🦞🐋</sub>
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

## 核心规划方向

| 方向 | 说明 | 状态 |
| --- | --- | --- |
| **项目基建与规范** | 品牌视觉资产、文档体系、`AGENTS.md`、Git 与 Release 自动化规范 | ✅ `v0.1.0` 已完成 |
| **连接桥接层（Bridge）** | 基于 `orca` CLI (`--json`) 与 OpenClaw 协议实现基础会话/指令互通 | 🚧 规划中 (`v0.2.0`) |
| **Orca Plugin 扩展** | 通过 `orca plugin` 在 Orca 内提供 OpenClaw 状态面板、日志与快捷触发 | ⏳ 规划中 (`v0.3.0`) |
| **双向工作流与自动化** | 打通 Worktree 任务派发、状态回传、Bot 回复与定时 Automation | ⏳ 规划中 (`v0.4.0+`) |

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

---

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/brand/youtiaostudio/youtiaostudio-dark-bg.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/brand/youtiaostudio/youtiaostudio.svg" />
    <img alt="youtiaostudio" src="./assets/brand/youtiaostudio/youtiaostudio.svg" width="180" />
  </picture>
</p>

<p align="center">
  <strong>Clawca by youtiaostudio 🦞🐋</strong>
</p>
