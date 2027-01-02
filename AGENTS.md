# AGENTS.md — Clawca (爪卡)

> **Where claws meet fins. / 当龙虾钳遇见虎鲸鳍。**  
> **Clawca by youtiaostudio 🦞🐋**

本文件是面向所有在本仓库协作的 AI 智能体（Orca / Codex / Claude / Antigravity 等）的项目执行规范。在修改代码、文档或执行发布动作前，必须遵守以下约定。

---

## 1. 项目身份与目标

- **项目名**：Clawca（中文昵称：**爪卡**）
- **品牌署名**：`Clawca by youtiaostudio 🦞🐋`
- **当前仓库**：`https://github.com/TioGuo/clawca`（后续创建 `youtiaostudio` 组织后可整体迁移至 `youtiaostudio/clawca`）
- **核心目标**：将 **OpenClaw** 接入 **Orca**，打通 OpenClaw 的能力与 Orca 的工作区（Worktree）、终端（Terminal）、插件（Plugin）、MCP、自动化（Automations）与智能体会话（Agent / Bot）生态。

---

## 2. 品牌与视觉规范（只读约定）

所有品牌资产统一存放在 `assets/brand/`，禁止擅自重绘或篡改原始矢量路径：

| 资产组 | 路径 | 主题色 |
| --- | --- | --- |
| **Clawca 主品牌** | `assets/brand/clawca/` | 深海蓝/虎鲸黑 `#0A2038` · 浅海蓝/海洋蓝 `#68D9FF` · 珊瑚红/龙虾红 `#FF493E` · 白 `#FFFFFF` |
| **youtiaostudio 工作室** | `assets/brand/youtiaostudio/` | 麦芽金 `#F4A323` · 烤棕 `#40271F` · 奶油白 `#FFF9ED` |

使用细则见 [`docs/brand.md`](./docs/brand.md)：
- 浅色背景使用常规版，深色背景使用 `*-on-dark.*` / `youtiaostudio-dark-bg.svg`。
- 小于 `32px` 的网页或桌面图标优先使用 `assets/brand/clawca/web/`。
- UI 与文档署名统一写作 `Clawca by youtiaostudio 🦞🐋`。

---

## 3. 强制 Git 提交与版本发布规范

这是本项目最高优先级的工程纪律，任何智能体都必须严格执行：

### 3.1 小功能即时提交（Per-Feature Commit）
- **每完成一个独立的小功能、修复、文档模块或配置改动，必须立即执行一次原子化 `git commit`**，禁止把多个不相关改动攒成一个巨型提交。
- 提交前必须确认：
  1. 用 `git status`、`git diff` 和 `git diff --cached` 核对范围，仅暂存当前任务的文件或改动块，排除临时日志、调试产物、本机配置和密钥。
  2. 按第 3.5 节验证改动，确认无新增错误。没有对应测试时至少执行一次最小可运行验证。验证并提交后再开始下一项任务。
- 提交信息采用 **Conventional Commits**：
  - `feat(<scope>): <简明描述>` — 新功能
  - `fix(<scope>): <简明描述>` — 缺陷修复
  - `docs(<scope>): <简明描述>` — 文档、README、AGENTS.md 更新
  - `refactor(<scope>): <简明描述>` — 重构（不改变外部行为）
  - `test(<scope>): <简明描述>` — 测试补充或修正
  - `chore(<scope>): <简明描述>` — 构建、依赖、品牌资产、脚手架

### 3.2 每次推送 GitHub 前核对文档

1. 核对 [`README.md`](./README.md) 的简介、功能、配置、安装与运行命令、截图和徽章。
2. 核对 [`docs/`](./docs/) 的架构、接口协议、使用指南与路线图。涉及 OpenClaw 指令时同时检查 [技能模板](./skills/clawca-orca/SKILL.md)。
3. 用户可见行为、交互、配置或命令有变化时，先更新对应文档并单独提交 `docs(...)`，再推送。纯内部重构且已文档化的行为不变时可跳过修改，最终回复须说明「已核对 README 与项目文档，无需更新」。

### 3.3 版本里程碑推送与 Release

积累一组相关改动（通常 2–5 个提交）、完成阶段目标或用户明确要求发版时，按以下顺序发布：

  1. 完成第 3.2 节核对，确认工作区干净、核心测试通过。检查当前版本和目标版本的本地标签、远端标签与 GitHub Release，避免复用已发布的版本号。
  2. 按 SemVer 选择新版本（修复或微调升 patch，向后兼容的新功能升 minor，破坏性变更升 major）。同步 `orca-plugin.json` 的 `version` 和 `src/protocol.ts` 的 `CLAWCA_VERSION`，单独提交版本变更。
  3. 更新 [`CHANGELOG.md`](./CHANGELOG.md)，按新增、修复、优化等类别汇总上个版本以来的重要变更，单独提交。复核测试结果、发布条目及干净的工作区。
  4. 创建带注释标签，推送主分支和标签：
     ```bash
     git tag -a vX.Y.Z -m "Clawca vX.Y.Z"
     git push origin main --follow-tags
     ```
  5. 若已配置自动发布工作流，确认运行成功且 Release 已生成。否则手动创建 GitHub Release，附更新说明及必要的构建产物：
     ```bash
     gh release create vX.Y.Z --verify-tag --title "Clawca vX.Y.Z" --notes-file /path/to/release-notes.md
     ```
- 详细操作清单见 [`docs/workflow.md`](./docs/workflow.md)。

### 3.4 安全边界与豁免

- 纯问答、只读排查、方案讨论，或用户明确说「先不提交」「先不发版」时，不触发 Git 提交、推送、打标签或发布。
- 强制推送、`git reset --hard`、删除远端分支、删除已发布的标签或 Release 前，必须先取得用户明确确认。

### 3.5 Clawca 校验与交付

- 运行环境为 Orca 原生插件，使用 TypeScript、Node.js trusted-worker 和 HTML 面板。以下 `orca` 命令优先使用 `ORCA_CLI_COMMAND` 指定的可执行文件。
- 插件改动运行 `orca plugin validate . --json`、`orca plugin test . --json` 和 `orca plugin check . --json`。纯文档改动核对链接和示例命令，并运行 `git diff --check`。
- 插件直接从 Git 标签安装，无需单独构建。发布前用 `orca plugin inspect . --json` 核对权限，用 `orca plugin release-entry . --json` 核对已提交的版本和提交号。发布后确认 GitHub Release 和远端标签指向预期版本。

---

## 4. 工程原则与技术边界

1. **优先对接官方接口**：
   - Orca 侧优先使用 `orca` CLI（`--json` 输出）、Orca Plugin 体系（`orca plugin ...`）、MCP 或公开的运行时能力，不依赖易碎的私有内部状态。
   - 若环境中设置了 `ORCA_CLI_COMMAND`，优先调用该环境变量指向的可执行文件。
   - OpenClaw 侧优先遵循 OpenClaw 官方网关/插件/技能/CLI 协议。
2. **最小可行复杂度（KISS / YAGNI）**：
   - 先做能跑通、易调试的最小闭环，不提前堆砌抽象层或未经验证的依赖。
3. **文档与代码同步**：
   - 新增接入方式、配置项、CLI 命令或架构调整时，紧随功能提交单独提交对应的文档更新，按第 3.2 节执行推送前核对。
4. **安全底线**：
   - 严禁提交 `.env`、Token、API Key、私钥、Pairing Code、Cookie、个人本机路径配置或其他隐私信息。示例配置统一使用 `.env.example` 或占位符。

---

## 5. 仓库目录约定

```text
Clawca/
├── AGENTS.md                 # 本文件：AI 智能体协作与发布规范
├── README.md                 # 项目主页与快速上手
├── LICENSE                   # MIT 许可证全文
├── CHANGELOG.md              # 版本变更记录（按 SemVer 维护）
├── orca-plugin.json          # Orca 插件清单（v2, trusted-worker + html 聊天面板）
├── tsconfig.json             # 继承 .orca/types/tsconfig.json（由 orca plugin types 生成）
├── src/
│   ├── protocol.ts           # Panel <-> Worker 强类型契约（含附件、上下文、长连接与军团状态）
│   ├── setup-code.ts         # OpenClaw 设置码解码与 Ed25519 设备身份签名
│   ├── gateway-session.ts    # 常驻 OpenClaw Gateway WebSocket 长连接与断线重连
│   ├── node-session.ts       # OpenClaw 原生 role=node 持久连接与 node.invoke 路由
│   ├── god-protocol.ts       # OpenClaw God 指挥指令解析与协议简报生成
│   ├── orca-cli.ts           # 本机 Orca CLI 桥接（聊天/终端智能体列表、对话读取与消息发送）
│   ├── team-runtime.ts       # Agent Team 注册表、接管/创建/追加任务/关闭智能体与按需订阅逻辑
│   ├── openclaw-client.ts    # 云端 OpenClaw Gateway WS（配对/历史分页/附件/流式/中断）与 HTTP 客户端
│   ├── worker.ts             # Orca trusted-worker（常驻长连接、实时推送、军团编排、钥匙串、状态栏）
│   ├── panel.html            # Orca 侧边栏面板（对话 / 军团 / 配置 / 关于、Enter 发送、附件、搜索、审批、赞助）
│   └── worker.test.ts        # Worker 单元测试（配对、长连接、附件、上下文、终端、分页、军团、Node 与自动化）
├── skills/
│   └── clawca-orca/
│       └── SKILL.md          # OpenClaw 侧技能模板（Node orca.* RPC + 对话 clawca 指令）
├── assets/
│   └── brand/
│       ├── clawca/           # Clawca 主视觉（svg / png / web / cover）
│       └── youtiaostudio/    # youtiaostudio 工作室视觉资产
└── docs/
    ├── architecture.md       # OpenClaw × Orca 架构与接入设计
    ├── brand.md              # 品牌视觉、配色与署名使用指南
    └── workflow.md           # Git 提交、版本号与 GitHub Release 流程
```

随着代码模块落地，可在根目录按需扩展 `src/`、`packages/`、`plugins/` 或 `scripts/`，并同步更新上表。
