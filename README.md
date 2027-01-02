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
  <a href="./CHANGELOG.md">更新日志</a> ·
  <a href="#赞助-clawca">赞助项目</a> ·
  <a href="./LICENSE">MIT 许可证</a>
</p>

---

## 简介

**Clawca（中文昵称：爪卡）** 致力于打通 **OpenClaw** 与 **Orca** 两大智能体工作流生态：

- **🦞 OpenClaw 侧**：多通道消息触达、个人助理能力、记忆、技能与自动化任务调度。
- **🐋 Orca 侧**：Git Worktree 隔离、多智能体会话编排、托管终端（Terminal）、内置浏览器（Browser）、Plugin 扩展面板与 MCP 工具体系。

Clawca 的目标是在两者之间建立稳定、可控、低心智负担的连接层，让你可以从 OpenClaw 顺畅驱动 Orca 工作区与编码智能体，也能在 Orca 中直观观测、控制并协作调用 OpenClaw。

---

## 快速上手

Clawca 已是一个开箱即用的 **Orca 原生插件**（无需额外构建步骤、零第三方依赖）：

1. **在 Orca 中加载插件**（推荐通过 Orca 插件市场安装，以获得 Orca 原生自动更新）：
   - **从 Orca 社区插件库安装（推荐，支持 Orca 自动更新）**：
     - 在 Orca 打开 **Settings → Plugins**，启用社区插件源（`https://github.com/stablyai/orca-community-plugins.git`，`main`），搜索安装 **Clawca**；或访问插件目录页 [`onorca.dev/plugins/TioGuo/clawca`](https://www.onorca.dev/plugins/TioGuo/clawca)。
     - 保持 Orca 的 **「Update plugins automatically（自动更新插件）」** 开启，新版本上架后将由 Orca 自动更新（权限无新增时无需重新批准）。
   - 或从 GitHub 直接安装：
     ```bash
     orca plugin install https://github.com/TioGuo/clawca
     ```
   - 或在本地开发目录加载：
     ```bash
     orca plugin dev load .
     ```
   > 首次加载时请检查 Orca 列出的插件存储、钥匙串、设置、工作区、终端、智能体和自动化权限。确认后附带 Orca 给出的 `--approve <fingerprint>` 即可启用。
2. **打开 Clawca 侧边栏面板**：点击 Orca 右侧活动栏的 **Clawca 鲸钳图标**（或运行 `orca plugin open tioguo.clawca --panel chat`）。
3. **连接云端 OpenClaw**（二选一）：
   - **设置码一键配对（推荐）**：在云端 OpenClaw 打开 **「设置 → 设备 → 连接设备 → 复制设置码」**，粘贴到 Clawca 的 **「设置码一键连接」** 输入框并点 **「使用设置码连接」**（自动完成 Ed25519 设备配对并在系统钥匙串加密保存设备凭据）。
   - **手动配置**：展开 **「手动填写地址 / Token / 协议」**，填写 `https://...` / `wss://...` 与 Gateway Token（支持自动检测 Gateway WebSocket 与 OpenAI 兼容 HTTP）。
4. 看到绿色 **「连接成功」** 后点 **「开始对话」** 即可直接与云端 OpenClaw 聊天。

---

**从 v1.0.1 或更早版本升级**时，请先核对服务器地址，重新输入 Gateway Token 或使用设置码配对。独立配对的 Node 也需要重新配对。旧版凭据没有记录所属地址，插件不会自动迁移。此后凭据按去除首尾空格的完整地址隔离，切回已配对地址可复用该地址的凭据。要移除凭据，请在对应地址分别清除聊天和 Node 凭据。

## 会话与草稿

- WebSocket 会话可继续加载超过 500 条的历史记录。搜索范围包含已加载的旧页，搜索无匹配时仍可继续翻页。旧页只保留在当前面板内存中，切换会话、重新同步或重载后需重新加载。

- 点击会话下拉框旁的「＋」新建会话，首次发送时使用新的会话键。「···」可修改本地名称或置顶，名称和置顶状态不会写回云端。HTTP 模式只管理本地对话。
- 文字草稿在停止输入约 300 毫秒或输入框失焦时加密保存到本机，按服务器和会话恢复。待发附件只保留在面板内存中，重载后需重新选择。
- 发送失败时，先确认云端是否已收到消息，再点「重试」。如果已输入新草稿，「重试原消息」会保留新草稿。要附加终端输出，请重新勾选。
- 消息显示本地时间，本机收到的新回复还显示响应耗时。在消息上悬停可复制文字、引用回复或编辑重发。编辑会把原文追加到输入框，原消息保持不变。
- 聊天输入框上方支持切换当前会话的**模型**与**推理强度**（WS 模式经 `models.list` 与 `sessions.patch` 同步并在 `chat.send` 附带 `thinking`，HTTP 模式经 `/v1/models` 与 `reasoning_effort` 透传）。长时任务在 Worker 后台异步执行且收到流式/工具事件时自动续期，默认无响应超时为 `300` 秒（可在配置中调至 `10–3600` 秒）。
- 点击输入框工具栏 **「⚡ 模板」** 可快捷插入或一键发送自定义命令模板（内置 4 条常用模板，支持新增与删除，最多保存 30 条）。

## 军团、Node 与自动化

- 在「军团」中选择「审批执行」或「全自动 God」。项目名需精确匹配，多个工作区时请指定 `workspaceId`。军团只能管理本服务器、本会话创建的终端智能体以及你逐个授权接管的本机智能体。
- 在「接管本机 Orca 智能体」中点击「扫描本机」并逐个「授权接管」后，OpenClaw 才可读取、订阅或通过 `send_agent` 向该聊天/终端智能体追加任务（聊天智能体忙碌时默认排队，支持 `now: true` 插队引导）。默认不向 OpenClaw 公开未授权会话；取消接管不会关闭原会话，远程 `close_agent` 也不会关闭已接管会话。取消接管或取消订阅后，尚未发出的旧读取结果会被丢弃。
- 同时到达的审批按顺序入队，每项只能由所属服务器和会话处理一次。待审批列表保留最近 20 项。
- 订阅回传成功后才记录送达。失败后，下一次聊天轮询或相同状态事件可重试，终端回传依赖事件再次到达。HTTP 服务须支持 `Idempotency-Key` 才能在响应丢失时避免服务端重复处理。
- 「紧急停止」清除待审批项并暂停指令、聊天轮询、Node 远程直控与订阅回传。现有终端与会话继续运行，重新启用后已有订阅与 Node 连接恢复。
- 在「军团 → OpenClaw Node 远程直控」中开启开关后，Clawca 后台 Worker 会以原生 `role=node` 角色常驻连接云端 Gateway，支持手机端或其他 OpenClaw 会话通过 `orca.*` 命令直控本机 Orca（含 `orca.*_automation` 定时自动化编排，支持一键复制 `gateway.nodes.commands.allow` 白名单与独立 Node 设置码配对），并在订阅智能体状态变化时主动通过 `node.event` 上报 `orca.agent.status`。
- 在「军团 → 多工作区批量任务」中可一次勾选最多 12 个工作区并行派发编码任务，并实时汇总各工作区执行进度（受「紧急停止」策略保护）。
- 在「军团 → 定时自动化（Orca Automations）」中可直接查看、启停或删除 Clawca 创建的定时任务；远程指令仅允许修改或删除 Clawca 自己创建的自动化，保护用户手动创建的任务。
- **OpenClaw Skill**：仓库内置 [`skills/clawca-orca/SKILL.md`](./skills/clawca-orca/SKILL.md)，也可在「军团」面板点击 **「复制 OpenClaw Skill」** 直接粘贴到云端 OpenClaw。
- HTTP 对话的超时覆盖从发出请求到读完响应正文的全过程。请求取消后不会自动切换协议重发。
- WebSocket 回复仅接收会话键和运行 ID 都匹配的事件。消息提交后遇到超时或缺少运行 ID，请先核对云端历史，避免重复下发任务。

## 核心规划方向

| 方向 | 说明 | 状态 |
| --- | --- | --- |
| **项目基建与规范** | 品牌视觉资产、文档体系、`AGENTS.md`、Git 与 Release 自动化规范 | ✅ `v0.1.0` 已完成 |
| **Orca 侧边栏云端对话插件** | `trusted-worker` + 全高度原生主题聊天面板 + 设置码一键配对 + 云端历史会话载入 + `Enter` 发送 / `Shift+Enter` 换行 + 停止生成 | ✅ `v0.3.0` 已完成 |
| **常驻长连接与多模态附件** | 单一常驻 WebSocket 长连接（自动重连 + 多端实时推送同步）+ `Ctrl+V` 截图粘贴 / 拖拽 / 选择图片与文件发送 | ✅ `v0.4.0` 已完成 |
| **Orca 工作区上下文联动** | 只读 `workspace:read` + `workspace.changed` 实时同步，输入框一键开关附带当前项目、分支、路径与终端上下文 | ✅ `v0.5.0` 已完成 |
| **终端报错附带、历史分页与搜索** | 只读 `terminal:read` 一键附带最后 45 行终端输出、顶部「加载更早记录」分页、`Ctrl+F` 面板内搜索与正式安装分发 | ✅ `v0.6.0` 已完成 |
| **OpenClaw 军团总指挥（God Mode）** | OpenClaw 在 Orca 项目中创建/关闭智能体，默认完成后静默，支持按需订阅/取消订阅单个智能体消息，提供「紧急停止 / 审批 / 全自动」三档模式与「军团」面板 | ✅ `v0.7.0` 已完成 |
| **会话管理与消息重试** | 新建会话、本地改名与置顶、分会话加密草稿、失败重试、编辑重发、引用与消息耗时 | ✅ `v0.8.1` 已完成 |
| **接管本机智能体与追加任务** | 逐个授权接管本机 Orca 聊天/终端智能体、`send_agent` 追加任务（支持聊天排队与 `--now` 插队）、聊天对话读取与订阅去重回传 | ✅ `v0.9.0` 已完成 |
| **OpenClaw Node 远程直控** | 后台原生 `role=node` 常驻连接、`orca.*` 远程调用路由（`node.invoke.request/result`）、独立 Ed25519 配对与调用审计 | ✅ `v0.10.0` 已完成 |
| **Node 事件推送与定时自动化** | `node.event` 主动推送（`orca.node.ready` / `orca.agent.status`）+ Orca Automations 定时任务编排与非插件任务防误改保护 | ✅ `v0.11.0` 已完成 |
| **正式版与 OpenClaw Skill** | 统一客户端版本、内置 `skills/clawca-orca/SKILL.md` 与面板一键复制 Skill，全量 19 项回归测试通过 | ✅ `v1.0.0` 已完成 |
| **加密草稿恢复** | 修复打开或切换会话时的草稿读取错误，补充面板请求回归测试 | ✅ `v1.0.1` 已完成 |
| **授权与消息可靠性** | 撤销接管、按地址隔离凭据、匹配 WS 回复、并发审批和回传重试 | ✅ `v1.0.2` 已完成 |
| **超时取消、历史分页与流式渲染** | HTTP 全程超时与取消、500 条以上独立分页与搜索、单气泡按帧合并流式渲染 | ✅ `v1.0.3` 已完成 |
| **Windows CLI 路径解析修复** | 优先定位内置 `resources/bin/orca.exe` 并剥离 `ELECTRON_RUN_AS_NODE`，修复本机扫描误命中 `Orca.exe` | ✅ `v1.0.4` 已完成 |
| **Markdown 表格与剪贴板修复** | GFM 表格/任务列表/删除线/未闭合代码块渲染 + 沙盒面板三层剪贴板回退（含 Worker 原生复制） | ✅ `v1.0.5` 已完成 |
| **一键自动配置与已学习分割条** | 「让 OpenClaw 自动配置」两步安装 Skill 与白名单 + `Learned` 技能学习消息精简分割条与一键撤销 | ✅ `v1.0.6` 已完成 |
| **长时任务防超时 + 模型/推理强度** | 后台异步对话绕开 120s IPC 上限、WS 活动看门狗续期（默认 300s / 最高 3600s）、模型与推理强度选择器 | ✅ `v1.1.1` 已完成 |
| **多工作区批量任务与命令模板** | 「军团」多工作区并行派发与实时进度汇总 + 「对话」自定义命令模板抽屉（含一键发送） | ✅ `v1.2.0` 已完成 |
| **安全边界加固** | 设置码 TLS 指纹绑定与失败关闭、手工 URL 脱敏、God 指令/附件入口限额与结构化诊断 | ✅ `v1.2.1` 已完成 |
| **关于/赞助页与 Orca 插件库上架** | 面板新增「关于」页（版本信息、Orca 插件市场自动更新指引、支付宝/微信赞助入口），移除被社区插件库拦截的 `favicon.ico` 二进制文件 | ✅ `v1.3.0` 已完成 |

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

## 赞助 Clawca

如果 Clawca 对你有帮助，欢迎扫码支持项目维护与后续开发。赞助完全自愿，感谢每一份鼓励。

<p align="center">
  <img src="./assets/sponsor/alipay-qr.jpg" alt="支付宝赞助二维码" width="260" />
  &nbsp;&nbsp;&nbsp;
  <img src="./assets/sponsor/wechat-qr.jpg" alt="微信赞助二维码" width="260" />
</p>

<p align="center"><sub>扫码即可赞助 Clawca by youtiaostudio 🦞🐋</sub></p>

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

1. 每完成一个独立功能、修复或文档模块，验证通过后立即在本地提交。
2. 每次推送前核对 README 和项目文档。涉及用户可见变化时，先单独提交文档更新。
3. 版本里程碑完成时，核对标签和 Release，分别提交版本号和更新日志，再推送并发布 GitHub Release。
