# 更新日志（Changelog）

本项目变更记录遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 风格，版本号遵循 [Semantic Versioning (SemVer)](https://semver.org/lang/zh-CN/)。

---

## [Unreleased]

---

## [1.3.0] - 2027-01-02

本版本未新增权限或设置项，从 `v1.2.x` 升级无需重新批准或重新配对。

### 新增功能

- **面板「关于」与赞助页**（[panel.html](./src/panel.html)、[worker.ts](./src/worker.ts)、[protocol.ts](./src/protocol.ts)）：
  - 在 Clawca 侧边栏新增 **「关于」** 标签页，展示当前运行版本号（`CLAWCA_VERSION`）、MIT 许可信息、Orca 插件页 / GitHub 仓库 / Releases 快捷入口、Orca 插件市场自动更新说明，以及自愿赞助二维码（支付宝 / 微信）。
- **README 赞助入口与插件市场指引**（[README.md](./README.md)、[assets/sponsor/](./assets/sponsor/)）：
  - 新增支付宝与微信自愿赞助二维码与顶部导航入口，补充 Orca 社区插件库安装与自动更新说明。

### 修复

- **修复 Orca 社区插件库收录拦截**（[assets/brand/clawca/](./assets/brand/clawca/)、[docs/brand.md](./docs/brand.md)）：
  - 移除被 `stablyai/orca-community-plugins` 判定为 `binary-files` 的 `assets/brand/clawca/web/favicon.ico`（保留 `favicon.svg` 及全部 PNG 图标），使仓库新版本标签可正常被 Orca 社区插件库自动抓取，并由 Orca 原生托管自动更新。

### 验证

- `orca plugin test . --json`：42/42 通过。
- `orca plugin validate . --json`、`orca plugin check . --json`、`orca plugin inspect . --json`、`orca plugin release-entry . --json`：全部通过。

[查看完整变更](https://github.com/TioGuo/clawca/compare/v1.2.1...v1.3.0)

---

## [1.2.1] - 2026-12-31

本版本为安全与可靠性补丁，不新增权限或设置项，从 `v1.2.0` 升级无需重新批准或重新配对。

### 修复

- 设置码中的 `tlsFingerprint` 在 Gateway 与 Node 的 WSS 建连前校验，指纹格式错误或证书不匹配时失败关闭。
- 拒绝带用户名、密码、查询参数或片段的手工服务器地址，并对错误详情中的 URL 与凭据进行脱敏。
- 为 God 指令、自动执行链路和面板附件增加数量、字节数、字段长度与总时长预算。
- 按服务器隔离连接状态，后台同步、模型刷新、自动 God 和中止失败会通过结构化诊断回传。

### 验证

- `orca plugin test . --json`：41/41 通过。
- `orca plugin validate . --json`、`orca plugin check . --json`：通过。

---

## [1.2.0] - 2026-12-27

本版本未新增权限或设置项，从 `v1.1.0` / `v1.1.1` 升级无需重新批准或重新配对。

### 新增功能

- **多工作区批量任务视图**（[team-runtime.ts](./src/team-runtime.ts)、[worker.ts](./src/worker.ts)、[panel.html](./src/panel.html)）：
  - 在「军团」页新增 **「多工作区批量任务」** 卡片，支持列出所有未隐藏项目的 Orca 工作区（最多一次勾选 12 个，支持全选/清空）、选择编码智能体（`codex` / `claude` / `antigravity` / `cursor` / `opencode`）、可选新建 Worktree 与完成后回传 OpenClaw，并行派发任务。
  - 自动按当前服务器与会话保留最近 5 组批量任务汇总，关联实时托管智能体状态展示完成 / 进行中 / 失败计数与各工作区状态标签，并遵循「紧急停止」安全边界。
- **自定义命令模板**（[worker.ts](./src/worker.ts)、[panel.html](./src/panel.html)）：
  - 在「对话」输入框工具栏新增 **「⚡ 模板」** 快捷抽屉，内置 4 条开箱即用模板（项目巡检、跑测试并汇总、总结最近改动、检查发版就绪），支持新建、删除、点击插入草稿或勾选「点击后立即发送」，最多保存 30 条并持久化在插件存储中。

### 验证

- 新增自定义命令模板与多工作区批量任务单元测试，全部 38 项测试与 `orca plugin validate / check` 通过。

[查看完整变更](https://github.com/TioGuo/clawca/compare/v1.1.1...v1.2.0)

---

## [1.1.1] - 2026-12-27

本版本未新增权限或设置项，从 `v1.1.0` 升级无需重新批准或重新配对。

### 修复

- 修复深色主题下 Windows 原生 `<select>` 下拉列表背景变白导致选项文字几乎看不清的问题（为 `html.dark` / `html.light` 显式设置 `color-scheme` 并统一 `select` / `option` 背景与前景色，修正 `.runtime-select` 背景变量）。
- 修复侧边栏较窄时模型下拉框把右侧推理强度选择器与刷新按钮挤出边界的问题。

[查看完整变更](https://github.com/TioGuo/clawca/compare/v1.1.0...v1.1.1)

---

## [1.1.0] - 2026-12-27

本版本未新增权限，从 `v1.0.2`–`v1.0.6` 升级无需重新配对。

### 新增功能

- **模型选择与推理强度控制**（[openclaw-client.ts](./src/openclaw-client.ts)、[worker.ts](./src/worker.ts)、[panel.html](./src/panel.html)）：
  - 聊天输入框上方新增 **模型下拉框**、**推理强度下拉框**（默认 / 关闭 / 极低 / 低 / 中 / 高 / 极高 / 最大，自动适配所选模型返回的 `thinkingLevels`）与 **刷新模型列表** 按钮。
  - Gateway WebSocket 模式自动通过 `models.list` 拉取云端可用模型，切换后经 `sessions.patch`（`key` / `model` / `thinkingLevel`）即时生效，并在 `chat.send` 附带 `thinking` 参数；OpenAI HTTP 模式从 `/v1/models` 拉取模型，并在 `/v1/chat/completions` 附带所选 `model` 与 `reasoning_effort`。选择按服务器与会话持久化。
- **配置页支持自定义无响应超时时间**：在「配置 → 手动填写」中可直接设置 `10–3600` 秒的长时任务无响应超时（默认由 `60s` 提升至 `300s`）。

### 修复与优化

- **修复长时任务超时**：
  - 面板发送消息改为 Worker 后台异步执行（`clawca.sendMessage` `async: true`）并通过 `clawca.stateChanged` / `clawca.stream` 推送进展与完成状态，彻底绕开 Orca `plugin.request` 的 120 秒单次 IPC 上限；重载或切页后仍保持回复中状态，点「停止」可立即中断本机等待与云端生成。
  - Gateway WebSocket 对话超时改为基于活动的静默看门狗：收到 `chat` / `chat.stream` / `status` / `agent` / `tool` 事件时自动续期，长时工具执行或流式输出期间不再因总耗时超限被提前打断。

### 验证

- 新增 3 组单元测试覆盖长时任务活动续期、异步后台发送与 `models.list` / `sessions.patch` / `thinking` 透传，全部 36 项测试与 `orca plugin validate / check` 通过。

[查看完整变更](https://github.com/TioGuo/clawca/compare/v1.0.6...v1.1.0)

---

## [1.0.6] - 2026-12-27

本版本未新增权限，从 `v1.0.2`–`v1.0.5` 升级无需重新配对。

### 新增与优化

- **一键让 OpenClaw 自动配置**（[god-protocol.ts](./src/god-protocol.ts)、[worker.ts](./src/worker.ts)、[panel.html](./src/panel.html)）：在「军团 → OpenClaw Node 远程直控」新增 **「让 OpenClaw 自动配置」** 按钮，点击后自动切换到对话页并发送两步指令，让云端 OpenClaw 自动安装 `skills/clawca-orca/SKILL.md` 并把 13 条 `orca.*` 命令合并进 `gateway.nodes.commands.allow` 后重载 Gateway。
- **OpenClaw「已学习」消息精简样式**（[panel.html](./src/panel.html)）：将 OpenClaw 发出的 `Learned: updated <skill> (...). Say "undo" to revert...` 技能学习提示渲染为居中细线分割条（`已学习 · 更新 <skill>` + 一键 **「撤销」** 按钮），点击文字可展开查看学习摘要，点击「撤销」直接发送 `"undo"`。

### 验证

- 补充 `setupPrompt` 与 `parseLearnedNotice` 单元测试，全部 33 项测试与 `orca plugin validate / check` 通过。

[查看完整变更](https://github.com/TioGuo/clawca/compare/v1.0.5...v1.0.6)

---

## [1.0.5] - 2026-12-27

本版本未新增权限，从 `v1.0.2`–`v1.0.4` 升级无需重新配对。

### 优化与修复

- **Markdown 渲染全面升级**：支持 GFM 表格（含左/中/右对齐、横向滚动与表底「复制表格」按钮）、`h1`–`h6` 标题、分隔线（`---`）、多行引用合并、任务列表（`- [ ]` / `- [x]`）、删除线（`~~text~~`）、粗斜体、裸链接自动识别、同段落单换行合并以及流式输出期间未闭合代码块的实时渲染。
- **修复沙盒面板复制失效**：当 Orca 沙盒 iframe 拦截 `navigator.clipboard.writeText` 时，自动依次回退到 `document.execCommand('copy')` 与 Worker 本机剪贴板写入（`clawca.copyText`），覆盖消息复制、代码块复制、表格复制、命令白名单与 OpenClaw Skill 复制；同时显式启用消息正文的鼠标选中复制（`user-select: text`）。

### 验证

- 新增 Markdown 表格/扩展语法与 `clawca.copyText` 单元测试，全部 33 项测试与 `orca plugin validate / check` 通过。

[查看完整变更](https://github.com/TioGuo/clawca/compare/v1.0.4...v1.0.5)

---

## [1.0.4] - 2026-12-27

本版本未新增权限，从 `v1.0.2` 或 `v1.0.3` 升级无需重新配对。

### 修复

- 修复 Windows 上在「军团 → 接管本机 Orca 智能体」点击「扫描本机」（以及读取/追加聊天智能体）时报错 `Cannot find module '...\orca\agent'` 的问题：当 `ORCA_CLI_COMMAND` 未设置时，优先解析 Orca 安装目录下的 `resources\bin\orca.exe`（macOS/Linux 同理定位内置 CLI），避免 Windows 按当前工作目录优先命中 Electron 主程序 `Orca.exe` 并在继承 `ELECTRON_RUN_AS_NODE=1` 时将其当作 Node 执行；同时在拉起 Orca CLI 子进程时清除 `ELECTRON_RUN_AS_NODE`。

### 验证

- 新增 Windows 与 macOS 的 Orca CLI 路径解析单元测试，全部 31 项测试与 `orca plugin validate / check` 通过。

[查看完整变更](https://github.com/TioGuo/clawca/compare/v1.0.3...v1.0.4)

---

## [1.0.3] - 2026-12-27

本版本未新增权限，从 `v1.0.2` 升级无需重新配对（从 `v1.0.1` 或更早版本升级仍需按 `v1.0.2` 说明重新配对）。

### 修复

- HTTP 对话的取消监听与超时计时覆盖完整响应正文读取（含正常与错误响应），预先取消的请求不再打开新的 Gateway 连接或触发协议回退重发。
- WebSocket 历史分页改为由面板在当前内存中保留已加载旧页并按消息 ID 去重合并，突破本地 500 条持久化缓存裁剪上限，避免翻页跳过历史记录；面板内搜索覆盖已加载旧页，重新同步后自动丢弃迟到的旧页。

### 性能优化

- 流式输出期间按动画帧合并增量更新，仅刷新正在生成的助手消息气泡而不重建历史列表或重复解析历史 Markdown，同时在向上翻阅历史时保持滚动位置。500 条消息场景下，连续 24 次流式更新的 Markdown 渲染次数从 12,024 次降至 1 次。

### 验证与文档

- 30 项模拟测试、TypeScript 与 Orca 插件校验全部通过，并在 Orca 内置浏览器中完成流式更新基准与旧页搜索验证。未连接真实云端。
- 同步更新 HTTP 超时取消说明与历史分页缓存边界文档。

[查看完整变更](https://github.com/TioGuo/clawca/compare/v1.0.2...v1.0.3)

---

## [1.0.2] - 2026-12-27

**升级前请准备好设置码或 Gateway Token。** 从 v1.0.1 及更早版本升级时，请核对服务器地址并重新配对或输入 Token。独立配对的 Node 也需重新配对。旧凭据缺少服务器归属信息，保留在原加密存储中，不会自动迁移。插件未新增权限。

### 安全修复

- 取消接管或取消订阅后，尚未完成的读取不会恢复授权或继续回传内容。已经发出的请求无法撤回。
- Gateway Token、聊天和 Node 设备令牌、权限范围按服务器地址分开存取。直接修改 Orca 宿主设置也会断开旧连接。

### 可靠性修复

- WebSocket 长连接与临时连接等待 `chat.send` 确认，仅接收会话和运行 ID 都匹配的事件。
- 审批入队、批准、拒绝和清空按顺序写入，防止并发覆盖或重复批准。队列保留最近 20 项。
- 订阅消息成功后才写入去重记录。后续轮询或重复事件可用相同请求标识重试，终端依赖事件重发。HTTP 服务端需要支持 `Idempotency-Key` 才能防止响应丢失时重复处理。

### 验证与文档

- 27 项模拟测试、TypeScript 和 Orca 插件检查通过。未连接真实云端或使用真实凭据。
- 更新协作规范、发布流程和升级指南。

[查看完整变更](https://github.com/TioGuo/clawca/compare/v1.0.1...v1.0.2)

---

## [1.0.1] - 2026-12-26

### Fixed
- 修复打开或切换会话时出现「无法读写加密草稿」的问题。读取请求现在只发送服务器地址和会话键，避免 Orca 拒绝含 `undefined` 的参数。保存和清空草稿仍沿用原来的加密存储。
- 本次更新无需新增权限或重新配对。升级前请先备份未发送的文字，重载后需重新选择待发附件。

### Tests
- 新增面板请求回归测试，覆盖读取、保存和清空草稿。同步自动化测试数据与 Orca 的可空项目 ID 类型。

---

## [1.0.0] - 2026-12-26

> **Clawca 首个正式稳定版（`v1.0.0`）** — 完整打通 **OpenClaw ⇄ Orca** 双向生态闭环：原生聊天侧边栏、常驻长连接、工作区/终端上下文、军团总指挥、本机智能体逐个接管与追加任务、原生 `role=node` 后台直控、`node.event` 主动上报、Orca 定时自动化编排，以及开箱即用的 OpenClaw Skill。

### Added
- **官方 OpenClaw Skill 模板**（[`skills/clawca-orca/SKILL.md`](./skills/clawca-orca/SKILL.md)）：可直接放入云端 OpenClaw `skills/` 目录，涵盖全部 13 条 `orca.*` Node RPC 命令、`gateway.nodes.commands.allow` 白名单配置、`node.event` 事件说明与聊天 ` ```clawca ` 指挥协议。
- **一键复制 OpenClaw Skill**（[`src/god-protocol.ts`](./src/god-protocol.ts)、[`src/worker.ts`](./src/worker.ts)、[`src/panel.html`](./src/panel.html)）：「军团」面板新增 **「复制 OpenClaw Skill」** 按钮（`clawca.exportSkill`），免手动整理提示词。

### Changed
- **统一客户端版本常量**：在 [`src/protocol.ts`](./src/protocol.ts) 定义 `CLAWCA_VERSION = '1.0.0'`，统一 `gateway-session.ts`、`openclaw-client.ts`、`node-session.ts` 握手版本并与 `orca-plugin.json` 通过单元测试强制校验一致。
- **正式版文档整理**：全面更新 [`README.md`](./README.md)、[`docs/architecture.md`](./docs/architecture.md) 与 [`AGENTS.md`](./AGENTS.md)，移除早期草案占位章节。
- **回归验证**：全部 19/19 单元测试通过，`orca plugin validate` / `check` / `inspect` / `release-entry` 全通过。

---

## [0.11.0] - 2026-12-26

### Node 主动事件推送与 Orca 定时自动化编排
- **OpenClaw Node 主动事件推送（`node.event`）**（[`src/node-session.ts`](./src/node-session.ts)、[`src/worker.ts`](./src/worker.ts)）：
  - `OpenClawNodeClient` 新增 `sendEvent(event, payload)`，遵循 OpenClaw Gateway `node.event`（`payloadJSON`）协议。
  - Node 上线时主动上报 `orca.node.ready`（含当前指挥模式、命令列表与托管/订阅智能体计数）；已订阅的终端或聊天智能体进入 `done` / `blocked` / `waiting` 时，同步通过 `node.event` 推送 `orca.agent.status`（未订阅或未接管的本机会话绝不上报）。
  - 在「军团 → OpenClaw Node 远程直控」面板展示累计推送事件次数与最近推送时间。
- **Orca 定时自动化（Automations）编排**（[`src/god-protocol.ts`](./src/god-protocol.ts)、[`src/team-runtime.ts`](./src/team-runtime.ts)、[`src/panel.html`](./src/panel.html)、[`orca-plugin.json`](./orca-plugin.json)）：
  - 新增官方最小权限 `automation:read` 与 `automation:write`，通过 `orca.host` 原生 `automation.list` / `create` / `update` / `delete` 接口对接 Orca 定时自动化。
  - 军团指令与 Node 命令面均新增 `list_automations` / `create_automation` / `update_automation` / `delete_automation`（`orca.*` 对应命令已自动加入一键复制的 `gateway.nodes.commands.allow` 白名单）。
  - **远程安全保护**：远程修改与删除指令仅允许操作由 Clawca 创建的自动化（`createdByThisPlugin: true`），严禁远程改写或删除用户手动创建的 Orca 自动化；写操作同样受「紧急停止 / 审批执行 / 全自动 God」控制。
  - 在「军团」面板新增「定时自动化（Orca Automations）」卡片，支持查看调度计划、一键暂停/启用及删除 Clawca 创建的自动化任务。
- **回归测试**：新增 2 组测试覆盖 `node.event` 主动上报、订阅隔离、自动化 CRUD 与非 Clawca 自动化防误改保护（共 18/18 通过）。

### 升级提示
本版本在 `orca-plugin.json` 中新增 `automation:read` 与 `automation:write` 权限以支持 Orca 定时自动化编排；更新或重新加载插件时按 Orca 提示附带 `--approve <fingerprint>` 确认即可。

---

## [0.10.0] - 2026-12-26

### OpenClaw 原生 Node 远程直控
- **原生 `role: "node"` 持久连接**（[`src/node-session.ts`](./src/node-session.ts)、[`src/worker.ts`](./src/worker.ts)）：
  - 在后台 Worker 中以独立 Ed25519 设备身份（`client.id: "node-host"`、`mode: "node"`、`role: "node"`、`caps: ["orca"]`）连接云端 OpenClaw Gateway，即使关闭侧边栏面板也保持在线，支持指数退避自动重连。
  - 注册受控 `orca.*` 命令面：`orca.status`、`orca.list_projects`、`orca.list_agents`、`orca.spawn_agent`、`orca.send_agent`、`orca.read_agent`、`orca.subscribe_agent`、`orca.unsubscribe_agent`、`orca.close_agent`，处理 `node.invoke.request` 并按标准 `node.invoke.result`（`payloadJSON` / `error`）回传。
- **沿用军团安全边界与无弹窗策略**：
  - 默认关闭（`nodeEnabled: false`），由用户显式开启；「紧急停止」立即断开 Node 长连接并拒绝调用。
  - 只读命令在「审批执行」与「全自动 God」下均可直接响应；写操作在「审批执行」下自动入队本地审批并返回 `APPROVAL_REQUIRED`，在「全自动 God」下实现手机端/其他会话零弹窗直控。
  - 严禁返回未授权接管的本机其他会话，且禁止远程关闭接管会话、拒绝未声明命令（如 `system.run`）。
- **「军团」面板新增 Node 直控卡片与调用审计**（[`src/panel.html`](./src/panel.html)）：
  - 支持一键启停、重连、单独粘贴设置码为 Node 配对、清除 Node 凭据、一键复制 `gateway.nodes.commands.allow` 白名单 JSON，并实时展示最近 5 条远程调用审计记录与底部状态栏 `Node` 在线标识。
- **零新增权限**：仅新增 `nodeEnabled` 插件设置项，新增 2 组 Node 协议与安全边界回归测试（共 16/16 通过）。

---

## [0.9.0] - 2026-12-26

### 军团接管与追加任务
- **逐个授权接管本机 Orca 智能体**（[`src/orca-cli.ts`](./src/orca-cli.ts)、[`src/team-runtime.ts`](./src/team-runtime.ts)、[`src/panel.html`](./src/panel.html)）：
  - 在「军团」面板新增「接管本机 Orca 智能体」区域，点击「扫描本机」列出当前本机的聊天智能体与终端智能体，由用户逐个点击「授权接管」后才纳入当前会话军团；未授权的本机会话默认不向 OpenClaw 公开。
  - 已接管的智能体保持默认静默，随时可点击「取消接管」移出军团而不关闭原会话，且禁止 OpenClaw 远程关闭接管会话。
- **支持向智能体追加任务（`send_agent`）**（[`src/god-protocol.ts`](./src/god-protocol.ts)、[`src/team-runtime.ts`](./src/team-runtime.ts)、[`src/worker.ts`](./src/worker.ts)）：
  - 新增 `send_agent` 指挥指令与面板「追加任务」内联输入框：向聊天智能体发送任务默认排队，支持勾选/传参 `now: true`（`--now`）立即插队引导；向终端智能体则通过 `terminal.sendText` 直接输入并回车执行。
  - `read_agent`、`subscribe_agent`、`unsubscribe_agent` 同时支持 `agentId`（含 `orca_session_id:...`）与 `terminalId`，聊天智能体直接读取结构化对话记录。
- **聊天智能体订阅实时回传与去重**：
  - 订阅聊天智能体后，Worker 结合 `agent.status.changed` 事件与按需轻量轮询监听新回复，按时间戳与内容摘要去重后自动推送给 OpenClaw；无已订阅聊天智能体或开启「紧急停止」时自动停止轮询。
- **零新增权限**：复用现有权限集，新增 2 组全链路回归测试（共 14/14 通过）。

---

## [0.8.1] - 2026-12-20

### 聊天与稳定性
- 文字草稿按服务器与会话加密保存，重新打开面板时自动恢复。待发附件仍只保留在内存中。
- 消息显示时间，新收到的回复显示耗时。
- 修复 Orca 工作区标识格式不一致时漏掉订阅回传的问题。

---

## [0.8.0] - 2026-12-20

### 新增
- 用「＋」新建会话，在「···」中设置本地名称和置顶。HTTP 也可切换本地会话。
- 在面板内分会话保留草稿和待发附件，支持手动重试、编辑重发和引用回复。
- 失败的 HTTP 消息不再混入后续请求。军团回传失败与聊天发送失败分开提示。

### 使用提示
重载面板会清除未发送的草稿与待发附件。超时后请先核对历史，终端输出需重新勾选。没有新增权限。从 v0.7.0 直接升级时，旧版本地缓存、审批和军团记录无法验证归属，不会自动载入。配对保留，网关历史可以重新同步。

---

## [0.7.1] - 2026-12-20

### 修复
- 修复工作区按钮截断分支名的问题，超长项目名和分支分别省略。
- 严格校验项目和工作区，限制军团读取、订阅和关闭智能体的范围。紧急停止会清空审批并暂停回传，保留运行中的终端。
- 按服务器与会话隔离缓存，防止网关超时后自动重复提交，过滤近期重复事件。

### 升级提示
权限未增加，原有配对保留。旧版本地缓存与军团记录缺少可验证的归属，不会自动载入。可重新同步网关历史。更换服务地址需要重新提供凭据。

---

## [0.7.0] - 2026-12-20

### Added
- **OpenClaw 军团总指挥（Agent Team / God Mode）**（[`src/god-protocol.ts`](./src/god-protocol.ts)、[`src/team-runtime.ts`](./src/team-runtime.ts)、[`src/worker.ts`](./src/worker.ts)）：
  - 支持云端 OpenClaw 通过 ` ```clawca ` 指令块在本机 Orca 项目中 **创建智能体**（`spawn_agent`，支持在现有工作区启动 `agent.launch` 或新建独立分支/Worktree `workspace.create`）、**关闭智能体**（`close_agent` → `terminal.close`）、**查询项目/军团状态**（`list_projects` / `list_agents`）以及 **按需读取终端输出**（`read_agent`）
  - **默认静默 + 按需订阅机制**：OpenClaw 创建的智能体默认 `subscribe: false`，完成后**不会**自动打扰 OpenClaw；仅当 OpenClaw 显式调用 `subscribe_agent`（或 `spawn_agent` 传 `subscribe: true`，或用户在「军团」面板手动点亮 `🔔 已订阅`）时，才在监听到 `agent.status.changed`（`done` / `blocked` / `waiting`）后自动把终端最新输出回传给 OpenClaw
  - 提供三档指挥模式：**关闭** / **审批执行（默认）** / **全自动 God 模式**，并内置连续自动执行步数上限保护
- **新增「军团」面板页与内联审批条**（[`src/panel.html`](./src/panel.html)）：
  - 支持一键 **「同步项目与指挥协议给 OpenClaw」**、审批/拒绝待执行指令、查看每个智能体的实时状态、一键切换 `🔔 已订阅` / `🔕 静默` 以及一键关闭智能体
- `orca-plugin.json` 升级至 `0.7.0`，新增 `workspace:create`、`agent:read`、`agent:launch`、`terminal:send` 权限与 `agent.status.changed` 事件订阅
- 新增 [`src/worker.test.ts`](./src/worker.test.ts) God 模式全链路回归测试（验证创建、默认静默不回传、订阅后自动回报以及自动关闭，5/5 通过）

---

## [0.6.0] - 2026-12-20

### Added
- **一键附带当前终端最近输出 / 报错**（[`src/worker.ts`](./src/worker.ts)、[`src/panel.html`](./src/panel.html)、[`orca-plugin.json`](./orca-plugin.json)）：
  - 新增只读权限 `terminal:read`，输入框底部新增一次性 **「🖥 终端」** 胶囊开关（点亮后仅在本次发送附带当前工作区终端最后 45 行输出并自动剥离 ANSI 颜色转义符，发完自动复位）
  - 发送后的消息气泡保留清爽正文并显示轻量 `🖥 终端名 · N行` 标签
- **云端历史分页加载与面板内关键词搜索**（[`src/openclaw-client.ts`](./src/openclaw-client.ts)、[`src/worker.ts`](./src/worker.ts)、[`src/panel.html`](./src/panel.html)）：
  - 支持 `chat.history` `offset` / `hasMore` / `nextOffset` 分页，聊天顶部自动显示 **「⬆ 加载更早记录」** 按钮并保持当前滚动位置不跳动（单会话缓存上限提升至 500 条）
  - 顶部新增 **「🔍」** 搜索按钮与 **`Ctrl+F`** 快捷键，实时过滤当前会话消息并显示命中条数
- **正式发布与分发支持**：为仓库配置 `orca-plugin` 主题标签，支持 `orca plugin install https://github.com/TioGuo/clawca` 正式安装与 `orca plugin release-entry` 目录条目生成
- 补充 [`src/worker.test.ts`](./src/worker.test.ts) 终端 ANSI 清洗与云端历史分页回归测试（4/4 通过）

---

## [0.5.0] - 2026-12-20

### Added
- **一键附加当前 Orca 工作区上下文**（[`src/worker.ts`](./src/worker.ts)、[`src/panel.html`](./src/panel.html)、[`orca-plugin.json`](./orca-plugin.json)）：
  - 新增只读权限 `workspace:read` 并订阅 `workspace.changed` 事件，实时同步当前聚焦 Orca 工作区的项目名、分支、路径与终端列表
  - 输入框底部新增「📁 项目 · 分支」上下文开关胶囊（点击开关并记住偏好，悬停查看将附带的完整上下文）
  - 开启后发消息自动向云端 OpenClaw 附带结构化 `[Orca 当前工作区上下文]` 前缀，同时在本地聊天气泡保持干净正文并显示轻量工作区标签
- 补充 [`src/worker.test.ts`](./src/worker.test.ts) 工作区上下文读取、`workspace.changed` 实时广播与按需注入回归测试

---

## [0.4.0] - 2026-12-20

### Added
- **常驻 WebSocket 长连接与断线重连**（[`src/gateway-session.ts`](./src/gateway-session.ts)、[`src/worker.ts`](./src/worker.ts)）：
  - Worker 启动后复用单一常驻 OpenClaw Gateway WebSocket 连接（`WS 长连接` 状态指示），发消息、查历史与切会话免去重复握手延迟，支持指数退避自动重连与 `deactivate()` 优雅清理
  - 实时监听云端 OpenClaw 主动推送的 `chat` 流式与完成事件：在手机/网页端或其他通道对话时，Orca 面板自动实时同步回复与历史记录
- **图片与文件粘贴 / 拖拽 / 选择发送**（[`src/panel.html`](./src/panel.html)、[`src/openclaw-client.ts`](./src/openclaw-client.ts)）：
  - 支持在对话框直接 **`Ctrl+V` 粘贴截图/文件**、拖拽文件到聊天区、或点击 **「📎 附件」** 选取多文件（单条最多 4 个，单文件上限 6 MB）
  - 发送前支持图片缩略图与文件芯片预览/移除；Gateway WS 模式严格按 OpenClaw `chat.send` `attachments` 协议发送（含宽高与原始来源），OpenAI HTTP 模式同步兼容 `image_url` 多模态与文本附件

### Changed
- `orca-plugin.json` 升级至 `0.4.0`（权限集保持最小 `storage:own` / `secrets:own` / `settings:own` 不变）
- 完善 [`src/worker.test.ts`](./src/worker.test.ts)，新增单常驻连接复用、图片附件编码与外部实时推送事件回归测试

---

## [0.3.0] - 2026-12-20

### Added
- **OpenClaw 设置码一键配对**（[`src/setup-code.ts`](./src/setup-code.ts)）：支持直接粘贴 OpenClaw「连接设备」生成的 Base64URL 设置码或 `oc-pair://...` 链接，自动生成并持久化 Ed25519 设备密钥，通过 `bootstrapToken` 签名握手换取长期 `deviceToken` 并加密存入系统钥匙串
- **载入云端 OpenClaw 历史会话**（[`src/openclaw-client.ts`](./src/openclaw-client.ts)、[`src/worker.ts`](./src/worker.ts)）：新增 `sessions.list`、`chat.history` 与 `chat.abort` RPC 支持，打开面板或配对完成后自动拉取云端会话列表与历史对话，支持下拉切换会话和一键「同步历史」
- **全高度 HTML 原生主题聊天面板**（[`src/panel.html`](./src/panel.html)，`"whenHidden": "keep"`）：
  - 支持 **Enter 直接发送**、**Shift+Enter 换行**（内置中文输入法 IME 保护）
  - 去除消息气泡上的相对时间标签，采用更清爽的左右气泡排版
  - 支持流式 `deltaText` / `replace` 输出、自动滚到底部、中途「停止」生成、以及回复与代码块一键复制

### Changed
- 调整 [`README.md`](./README.md) 顶部排版：将 `youtiaostudio` 工作室 Logo 上移至 Clawca 主标下方与 `Clawca by youtiaostudio 🦞🐋` 署名组合展示
- `orca-plugin.json` 升级至 `0.3.0`（`engines.orca >= 1.4.291`，保持最小权限集 `storage:own` / `secrets:own` / `settings:own` 不变）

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
- 新增 Orca 侧边栏面板 [`src/panel.tsx`](https://github.com/TioGuo/clawca/blob/v0.2.0/src/panel.tsx)（对话页 + 连接配置页 + 流式回复 + Markdown 渲染）
- 新增插件测试与场景检查 [`src/worker.test.ts`](./src/worker.test.ts)、[`src/panel.test.tsx`](https://github.com/TioGuo/clawca/blob/v0.2.0/src/panel.test.tsx)、[`src/panel.check.ts`](https://github.com/TioGuo/clawca/blob/v0.2.0/src/panel.check.ts)，全部通过 `orca plugin validate`、`orca plugin test` 与 `orca plugin check`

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
