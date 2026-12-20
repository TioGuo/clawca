# Clawca 架构与集成设计（OpenClaw × Orca）

> **Where claws meet fins. / 当龙虾钳遇见虎鲸鳍。**  
> **Clawca by youtiaostudio 🦞🐋**

本文档梳理 **OpenClaw** 与 **Orca** 的能力边界、已落地的 `v0.2.0` 插件架构以及后续演进路线。

---

## 0. 已落地实现（`v0.3.0`）

`v0.3.0` 采用 **纯 Orca 原生插件（`trusted-worker` + `html` 侧边栏面板，`"whenHidden": "keep"`）**，聚焦“在 Orca 内像原生聊天窗口一样直连云端 OpenClaw 并同步历史会话”，零构建步骤、零第三方依赖：

- **UI 层（`src/panel.html`）**：Orca 右侧活动栏原生主题面板（含 Clawca 鲸钳矢量图标），使用 Orca 注入的 `--orca-*` CSS 变量自适应深浅主题；支持全高度滚动、自动跟滚、`Enter` 发送 / `Shift+Enter` 换行（带 IME 保护）、会话下拉切换与一键同步历史、Markdown 与代码块一键复制、以及设置码一键配对。面板本身在沙盒内禁网，所有网络操作通过 `orca.plugin.request` / `orca.plugin.on` 委派给 Worker。
  > 说明：Orca `v1.4.314` 将左侧栏自定义卡片（`sidebarCards`）列为保留扩展点，暂不支持插件向左侧栏 `Bots` 上方注入区域；待 Orca 开放该能力后可无缝适配。
- **网络与认证层（`src/worker.ts` + `src/openclaw-client.ts` + `src/setup-code.ts`）**：
  - 使用 Orca 最小权限集：`storage:own`、`secrets:own`、`settings:own`。
  - 支持 **OpenClaw 设置码一键配对**（解码 Base64URL / `oc-pair://`、`Ed25519` 设备密钥挑战签名、`bootstrapToken` 换取长期 `deviceToken` 并存入系统钥匙串）。
  - 支持 **云端历史与多会话**（`sessions.list`、`chat.history`、`chat.abort`）与 `deltaText`/`replace` 实时流式推送，同时兼容 OpenAI HTTP（`/v1/chat/completions`）自动回退。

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
3. **显式超时与幂等**：所有桥接调用都需设置超时（避免阻塞 OpenClaw 通道），并对可重试操作提供幂等标识或状态复核。

---

## 5. 里程碑路线图

| 版本 | 里程碑 | 核心交付 |
| --- | --- | --- |
| **`v0.1.0`** | 项目初始化 ✅ | 品牌视觉资产、`AGENTS.md`、`README.md`、核心文档与 Git/Release 流程 |
| **`v0.2.0`** | 云端对话插件（MVP） ✅ | Orca 侧边栏对话面板、加密 Token、Gateway WS + OpenAI HTTP 双协议自动回退、完整单测与场景检查 |
| **`v0.3.0`** | 多会话与上下文联动 | 切换云端 OpenClaw 会话列表、按需附加当前 Orca Worktree / 终端上下文 |
| **`v0.4.0`** | 双向工作流与自动化 | OpenClaw 调度 Orca Worktree/终端、权限门控与自动化通知闭环 |

---

## 6. 下一步待确认决策（进入 `v0.2.0` 前）

1. **首选集成形态**：先做「OpenClaw Skill + CLI 桥接」、「MCP Server」还是「Orca Plugin」？
2. **开发语言与运行时**：优先 TypeScript（Node.js / pnpm，契合 Orca Plugin typings 与 OpenClaw 生态）还是其他栈？
3. **OpenClaw 部署位置**：与 Orca 同机运行（本机 Windows/WSL）还是部署在远程服务器？
