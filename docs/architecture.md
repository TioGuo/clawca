# Clawca 架构与集成设计（OpenClaw × Orca）

> **Where claws meet fins. / 当龙虾钳遇见虎鲸鳍。**  
> **Clawca by youtiaostudio 🦞🐋**

本文档梳理 **OpenClaw** 与 **Orca** 的能力边界、当前插件架构以及后续演进路线。

---

## 0. 已落地实现（`v1.3.0`）

`v1.3.0` 采用 **纯 Orca 原生插件（`trusted-worker` + `html` 侧边栏面板，`"whenHidden": "keep"`）**，零构建步骤、零第三方依赖：

- **UI 层（`src/panel.html`）**：Orca 右侧活动栏原生主题面板（含 Clawca 鲸钳矢量图标），包含「对话 / 军团 / 配置 / 关于」四个视图，使用 Orca 注入的 `--orca-*` CSS 变量自适应深浅主题；支持全高度滚动、自动跟滚、`Enter` 发送 / `Shift+Enter` 换行（带 IME 保护）、**`Ctrl+V` 粘贴截图/文件与拖拽预览**、**一键附带当前 Orca 工作区上下文与终端最近输出**、会话下拉切换、**顶部「加载更早记录」历史分页与 `Ctrl+F` 关键词搜索**、Markdown 与代码块一键复制、设置码一键配对，以及「关于」页展示版本信息、Orca 插件市场自动更新说明与自愿赞助二维码。面板本身在沙盒内禁网，所有网络操作通过 `orca.plugin.request` / `orca.plugin.on` 委派给 Worker，自动更新由 Orca 插件市场原生托管。
  > 说明：Orca `v1.4.314` 将左侧栏自定义卡片（`sidebarCards`）列为保留扩展点，暂不支持插件向左侧栏 `Bots` 上方注入区域；待 Orca 开放该能力后可无缝适配。
- **常驻长连接与认证层（`src/gateway-session.ts` + `src/worker.ts` + `src/openclaw-client.ts` + `src/setup-code.ts`）**：
  - 插件使用 `storage:own`、`secrets:own`、`settings:own` 保存状态，通过 `workspace:read`、`terminal:read`、`agent:read` 获取上下文。军团使用 `workspace:create`、`agent:launch` 与 `terminal:send` 创建工作区、启动智能体和关闭所管理的终端。
  - **常驻 WebSocket 长连接（`PersistentGatewayClient`）**：Worker 维护单一持久连接，所有 RPC（`sessions.list`、`chat.history`、`chat.send`、`chat.abort`）零握手延迟复用同一条通道；断线自动指数退避重连，并实时接收来自手机/网页等外部通道推送到当前会话的流式与最终消息。
  - **OpenClaw 设置码一键配对**：解码 Base64URL / `oc-pair://`、`Ed25519` 设备密钥挑战签名、`bootstrapToken` 换取长期 `deviceToken` 并存入系统钥匙串。
  - **多模态附件与双协议回退**：Gateway WS 原生封装 `attachments`（图片/文件 base64、MIME、宽高、来源），OpenAI HTTP 模式同步支持 `image_url` 与文本附件。

---

## 1. 集成目标

解决两类核心场景：

1. **OpenClaw → Orca（从 OpenClaw 调度 Orca）**
   - 在 OpenClaw 对话/技能/定时任务中，安全地查询 Orca 工作区状态、创建 Worktree、启动编码智能体（Codex / Claude / Antigravity 等）、读取终端输出或拉起自动化任务。
   - 支持本地 Orca 运行时以及远程配对环境（`--environment` / `--pairing-code`）。
2. **Orca → OpenClaw（在 Orca 内连接 OpenClaw）**
   - 在 Orca 面板或智能体工作流中，查看 OpenClaw 运行状态、会话记录与技能，并将开发结果、构建状态或审批请求推送回 OpenClaw 通道。

---

## 2. Orca 可用的官方接入面

基于本地 Orca CLI（已确认 v1.4.x 能力），Orca 提供以下一等接入接口，Clawca 优先复用这些公开能力：

| 接入面 | 对应能力 / 命令 | 适用场景 |
| --- | --- | --- |
| **Orca CLI（JSON 模式）** | `orca status --json`、`orca worktree ...`、`orca terminal ...`、`orca agent launch`、`orca automations ...` | 跨语言、低耦合的命令行桥接与 OpenClaw Skill 封装 |
| **Orca Plugin 系统** | `orca plugin create / dev watch / open / dev hook / dev request / dev emit` | 在 Orca UI 内提供可视化 Clawca 面板、状态监听与事件钩子 |
| **MCP Servers** | `orca mcp list` 及标准 MCP 协议 | 将 OpenClaw 工具或 Orca 能力以标准 MCP Tool 暴露给双端智能体 |
| **Bots & Automations** | `orca bot reply`、`orca automations create / run` | 异步事件驱动、定时巡检与机器人回复闭环 |
| **Remote Runtime** | `orca environment add`、`ORCA_PAIRING_CODE`、`ORCA_ENVIRONMENT` | 远程主机或容器化 OpenClaw 实例跨机控制本机 Orca |

---

## 3. 分层架构蓝图（草案）

```mermaid
flowchart LR
    subgraph OpenClaw["🦞 OpenClaw 生态"]
        OC_Channel["消息通道 / Chat"]
        OC_Agent["OpenClaw Agent / Skills"]
        OC_Gateway["OpenClaw Gateway / CLI"]
    end

    subgraph Clawca["Clawca 桥接层 (爪卡)"]
        Adapter["协议适配器\n(OpenClaw Skill / Bridge)"]
        Policy["安全与权限边界\n(白名单 / 确认门控)"]
        OrcaClient["Orca Client\n(CLI --json / Plugin / MCP)"]
    end

    subgraph Orca["🐋 Orca 运行时"]
        Worktree["Worktrees & Repos"]
        Agents["Agent Sessions"]
        Terminal["Managed Terminals"]
        PluginUI["Orca Plugin Panel"]
        Browser["Embedded Browser"]
    end

    OC_Channel <--> OC_Agent
    OC_Agent <--> OC_Gateway
    OC_Gateway <--> Adapter
    Adapter <--> Policy
    Policy <--> OrcaClient
    OrcaClient <--> Worktree
    OrcaClient <--> Agents
    OrcaClient <--> Terminal
    OrcaClient <--> PluginUI
    OrcaClient <--> Browser
```

---

## 4. 安全与边界设计原则

1. **最小权限原则**：默认先开放只读能力（`status`、列出 worktree/terminal、读取会话状态），涉及代码修改、命令执行、外部发送或删除动作必须经过显式配置或确认门控。
2. **凭据零落盘到仓库**：OpenClaw Token、Orca Pairing Code 等敏感信息只通过环境变量或系统密钥链读取，不写入代码或日志。
3. **显式超时与幂等**：HTTP 对话读取正常或错误响应正文时保留取消监听和超时计时器。预先取消的对话不会创建新连接。所有桥接调用都需设置超时（避免阻塞 OpenClaw 通道），并对可重试操作提供幂等标识或状态复核。

### 4.1 连接输入、TLS 绑定与运行时预算

- 手工服务器地址拒绝用户名、密码、查询参数和片段，错误详情会移除凭据、URL 查询值与过长内容。
- 设置码中的 `tlsFingerprint` 只接受 SHA-256 指纹，并在 Gateway 与 Node 的 WSS 建连前执行证书指纹校验。指纹缺失或不匹配时连接失败关闭。
- Worker 入口限制 God 单轮指令数量、JSON 总字节数和字段长度，自动 God 链路同时受总指令数与总时长预算限制。
- 面板附件在 Worker 入口重新校验数量、单项大小、Base64 编码总量和元数据长度，不能只依赖面板端限制。
- 后台同步、自动 God、模型刷新和中止失败会写入结构化诊断，并随 `ClawcaSnapshot.diagnostics` 回传，保留可重试提示。

---

## 5. 里程碑演进（`v0.1.0` → `v1.2.1`）

| 版本 | 里程碑 | 核心交付 |
| --- | --- | --- |
| **`v0.1.0` – `v0.4.0`** | 原生插件、配对与长连接 ✅ | 品牌视觉、Orca 原生插件、设置码 Ed25519 配对、常驻 WS 长连接、多端推送与多模态附件 |
| **`v0.5.0` – `v0.6.0`** | 上下文与历史检索 ✅ | 当前工作区上下文联动、终端输出 ANSI 清洗附带、云端历史分页与 `Ctrl+F` 搜索 |
| **`v0.7.0` – `v0.8.1`** | 军团总指挥与会话稳定性 ✅ | God Mode 创建/关闭/默认静默订阅、紧急停止、新建/置顶会话、加密草稿、失败重试与耗时 |
| **`v0.9.0`** | 接管本机智能体与追加任务 ✅ | 逐个授权接管本机聊天/终端智能体、`send_agent` 排队/插队、聊天读取与去重订阅回传 |
| **`v0.10.0` – `v0.11.0`** | 原生 Node 直控与自动化编排 ✅ | 后台 `role=node` 常驻连接、13 条 `orca.*` 命令、`node.event` 主动上报与 Orca Automations 编排 |
| **`v1.0.0`** | 正式稳定版 ✅ | 统一版本常量、内置 `skills/clawca-orca/SKILL.md` 与面板一键导出、19 项全链路回归验证 |
| **`v1.0.1`** | 加密草稿恢复 ✅ | `clawca.draft` 读取时省略 `text`，保存时传入正文，清空时传入空字符串 |
| **`v1.0.2`** | 授权与消息可靠性 ✅ | 凭据分区、撤销接管保护、WS 回复归属校验、并发审批和回传重试 |
| **`v1.0.3`** | 超时取消、历史分页与流式渲染 ✅ | HTTP 响应正文超时与取消、独立旧页分页与搜索、按帧合并仅刷新当前流式气泡 |
| **`v1.0.4`** | Windows CLI 路径解析修复 ✅ | 优先定位内置 Orca CLI 并剥离 `ELECTRON_RUN_AS_NODE`，修复扫描/读取本机智能体报错 |
| **`v1.0.5`** | Markdown 表格与剪贴板修复 ✅ | 支持 GFM 表格/扩展语法/未闭合代码块渲染，沙盒面板复制增加 `execCommand` 与 Worker 剪贴板回退 |
| **`v1.0.6`** | 一键自动配置与已学习分割条 ✅ | 一键发送两步自动配置指令（Skill + 白名单）及 `Learned` 技能学习精简分割条与一键撤销 |
| **`v1.1.0` – `v1.1.1`** | 长时任务防超时与模型/推理控制 ✅ | 后台异步发送绕开 120s IPC 限制、WS 活动看门狗（300s–3600s）、`models.list` / `sessions.patch` 模型与推理强度选择器及深色下拉对比度修复 |
| **`v1.2.0`** | 多工作区批量任务与命令模板 ✅ | 多工作区并行派发与实时进度汇总、对话工具栏自定义命令模板抽屉（支持一键发送与持久化） |
| **`v1.2.1`** | 高优先级安全边界修复 ✅ | TLS 指纹校验、URL 与错误脱敏、God/附件预算限制、按服务器隔离连接状态和结构化诊断 |

## v0.7.1 的会话与执行边界

`clawca.loadMoreHistory` 只返回指定服务器、会话及偏移量对应的一页，不把旧页写入最近 500 条消息的持久缓存。面板按消息 ID 去重，合并到当前会话的历史视图。重新同步时更新历史版本标识，丢弃迟到的旧页。

消息和历史游标按服务地址与会话键分开缓存，会话列表按服务地址缓存。旧版无归属记录不参与读取。后台订阅回复写回创建智能体的会话。军团按服务地址、会话键和终端 ID 校验归属，无法唯一定位项目和工作区时拒绝启动。

长连接和临时连接在 `chat.send` 确认前暂存同会话事件（最多 128 帧或 1,048,576 个 JSON 字符），确认后仅按顺序处理匹配 `sessionKey` 和 `runId` 的帧。超过缓存上限或确认缺少运行 ID 时返回协议错误，避免将其他回复作为本轮指令执行。

审批入队、批准、拒绝和清空共享同一写入队列。批准与拒绝先核对服务器和会话，取出记录后再释放队列，远程执行不阻塞入队。

面板紧急停止会清空待审批指令并暂停回传。已提交给宿主的操作与已发出的请求无法撤回。自动模式仅在 WebSocket 消息提交前允许回退到 HTTP。Worker 在内存中保留最近 256 个运行 ID 以过滤重复的结束事件，重启后重新计数。

## v0.8.0 的会话管理与重试

`clawca.editSession` 沿用当前智能体的命名空间，为新会话生成独立键。新建、改名和置顶均无需发送聊天消息。同步网关列表时按键合并本地标签，优先保留置顶项，列表最多 50 项。HTTP 使用本地会话历史构造请求。

从 v0.8.1 起，面板通过 `clawca.draft` 将文字按服务器和会话键写入 Orca 加密存储。附件与重试记录只暂存在面板内存里。重试由用户主动触发。HTTP 上下文排除失败消息，军团反馈失败会单独显示，防止误重发已成功的用户消息。

## 本机智能体接管、追加任务与聊天回传

接管与订阅变更会更新授权标识。注册表逐次串行修改，外部读取不占用写入队列。轮询和状态事件共享授权检查，回写及发送前分别核对记录，撤销后重新接管也不会沿用上一次读取。

`src/orca-cli.ts` 通过 `ORCA_CLI_COMMAND`（默认 `orca`）调用本机 `orca agent list/read/send --json --environment local`，与宿主 API `agents.list` / `terminal.sendText` 协同支持两类托管智能体（`terminal` 与 `chat`）：

- **逐个授权接管**：仅面板侧 `clawca.discoverAgents` 可扫描本机智能体，OpenClaw 侧 `list_agents` 严禁返回未授权会话；用户逐个点击「授权接管」后记入当前 `(serverUrl, sessionKey)` 归属并标记 `adopted: true`。远程 `close_agent` 拒绝关闭接管会话，用户可随时「取消接管」而不影响原会话。
- **追加任务（`send_agent`）**：聊天智能体经 `orca agent send` 排队发送（支持 `now: true` 即 `--now` 插队引导），终端智能体经 `terminal.sendText` 发送并回车。
- **订阅回传与去重**：聊天智能体同时支持 `agent.status.changed`（按 `paneKey` / `sessionId` 匹配）与按需轻量轮询（仅存在已订阅聊天智能体且未紧急停止时启动），同一授权下的通知依次处理。聊天请求成功后才记录送达时间和回复摘要。重试复用 WebSocket `idempotencyKey` 或 HTTP `Idempotency-Key`。Node 事件按本机发送结果独立去重，内存保留最近 256 个标识，不代表云端已确认。

## v0.10.0 的 OpenClaw 原生 Node 远程直控

`src/node-session.ts` 在 Orca 后台 `trusted-worker` 中建立独立的 OpenClaw Gateway `role: "node"` 长连接（`client.id: "node-host"`、`mode: "node"`、`caps: ["orca"]`），与 `operator` 聊天通道解耦：

- **独立设备身份与配对**：Node 角色使用独立的 Ed25519 密钥对（`openclaw.nodeDeviceIdentity`）与设备凭据（按服务器地址隔离），支持复用 Gateway Token 或通过「Node 设置码」单独配对，并在面板提供 `gateway.nodes.commands.allow` 白名单一键复制。
- **受控 `orca.*` 命令路由**：仅暴露 `orca.status`、`orca.list_projects`、`orca.list_agents`、`orca.spawn_agent`、`orca.send_agent`、`orca.read_agent`、`orca.subscribe_agent`、`orca.unsubscribe_agent`、`orca.close_agent`，拒绝任意未声明命令；收到 `node.invoke.request` 后校验 `godMode` 与会话归属，并通过 `node.invoke.result` 返回 `payloadJSON` 或结构化 `error`（`APPROVAL_REQUIRED` / `NODE_DISABLED` / `UNKNOWN_COMMAND` / `ACTION_FAILED`）。
- **默认关闭与即时急停**：默认 `nodeEnabled: false`，开启「紧急停止」时立即断开 Node 长连接，并按服务器隔离记录最近远程调用审计日志。

Gateway Token、聊天和 Node 设备令牌以及设备权限范围按完整服务器地址的 SHA-256 摘要分开存取。握手回调使用建连时的地址写入。宿主直接修改地址时断开旧连接，旧版未绑定地址的令牌保留在原加密存储中，不参与鉴权。设备身份密钥继续按角色复用。

## v0.11.0 的 Node 主动事件推送与 Orca 定时自动化编排

- **主动事件推送（`node.event`）**：Node 建连成功后发送 `orca.node.ready`，已订阅终端/聊天智能体到达观察状态时在推回对话的同时通过 `node.event` 发送 `orca.agent.status`（`payloadJSON`）；未订阅或未接管的本机会话严禁触发事件上报。
- **定时自动化编排（`automation:read` / `automation:write`）**：基于 Orca Host API 1.8+ 原生 `automation.list/create/update/delete`，在 God 指令与 Node `orca.*` 命令面同步暴露 `list_automations` / `create_automation` / `update_automation` / `delete_automation`；远程修改/删除强制限定 `createdByThisPlugin === true`，保护用户手动创建的定时任务。
