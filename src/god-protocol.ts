import type { AgentWatchState } from './protocol'

export const MAX_GOD_COMMANDS = 12
export const MAX_GOD_PAYLOAD_BYTES = 128 * 1024
export const MAX_GOD_FIELD_LENGTH = 4_000
const MAX_GOD_ID_LENGTH = 256

export type GodCommand =
  | { action: 'list_projects' }
  | { action: 'list_agents'; workspaceId?: string }
  | {
      action: 'spawn_agent'
      projectId?: string
      projectName?: string
      workspaceId?: string
      agent: string
      prompt?: string
      newWorktree?: boolean
      name?: string
      baseBranch?: string
      open?: boolean
      subscribe?: boolean
      watchStates?: AgentWatchState[]
    }
  | { action: 'close_agent'; terminalId: string }
  | { action: 'subscribe_agent'; terminalId: string; watchStates?: AgentWatchState[] }
  | { action: 'unsubscribe_agent'; terminalId: string }
  | { action: 'read_agent'; terminalId: string; maxLines?: number }
  | { action: 'send_agent'; terminalId: string; prompt: string; now?: boolean }
  | { action: 'list_automations' }
  | {
      action: 'create_automation'
      name: string
      prompt: string
      agent: string
      schedule: string
      projectId?: string
      projectName?: string
      workspaceId?: string
      timezone?: string
      enabled?: boolean
    }
  | {
      action: 'update_automation'
      automationId: string
      name?: string
      prompt?: string
      schedule?: string
      timezone?: string
      enabled?: boolean
    }
  | { action: 'delete_automation'; automationId: string }

export const DEFAULT_WATCH_STATES: AgentWatchState[] = ['done', 'blocked', 'waiting']

function normalizeWatchStates(raw: unknown): AgentWatchState[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const valid = raw.filter(
    (s): s is AgentWatchState => s === 'done' || s === 'blocked' || s === 'waiting'
  )
  return valid.length > 0 ? Array.from(new Set(valid)) : undefined
}

function asNonEmptyString(value: unknown, maxLength = MAX_GOD_FIELD_LENGTH): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed && trimmed.length <= maxLength ? trimmed : undefined
}

function asTargetAgentId(rec: Record<string, unknown>): string | undefined {
  return (
    asNonEmptyString(rec.agentId, MAX_GOD_ID_LENGTH) ??
    asNonEmptyString(rec.terminalId, MAX_GOD_ID_LENGTH) ??
    asNonEmptyString(rec.orcaSessionId, MAX_GOD_ID_LENGTH)
  )
}

export function coerceGodCommand(raw: unknown): GodCommand | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const action = asNonEmptyString(rec.action)
  if (!action) return null

  switch (action) {
    case 'list_projects':
      return { action: 'list_projects' }

    case 'list_agents': {
      const workspaceId = asNonEmptyString(rec.workspaceId)
      return { action: 'list_agents', ...(workspaceId ? { workspaceId } : {}) }
    }

    case 'spawn_agent': {
      for (const key of ['projectId', 'projectName', 'project', 'workspaceId']) {
        if (key in rec && !asNonEmptyString(rec[key], MAX_GOD_ID_LENGTH)) return null
      }
      if (rec.project && rec.projectName && rec.project !== rec.projectName) return null
      const agent = asNonEmptyString(rec.agent) ?? 'codex'
      const projectId = asNonEmptyString(rec.projectId)
      const projectName = asNonEmptyString(rec.projectName) ?? asNonEmptyString(rec.project)
      const workspaceId = asNonEmptyString(rec.workspaceId, MAX_GOD_ID_LENGTH)
      const prompt = typeof rec.prompt === 'string' ? rec.prompt.trim() : undefined
      const name = asNonEmptyString(rec.name)
      const baseBranch = asNonEmptyString(rec.baseBranch)
      const watchStates = normalizeWatchStates(rec.watchStates)
      return {
        action: 'spawn_agent',
        agent,
        ...(projectId ? { projectId } : {}),
        ...(projectName ? { projectName } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        ...(prompt ? { prompt } : {}),
        ...(typeof rec.newWorktree === 'boolean' ? { newWorktree: rec.newWorktree } : {}),
        ...(name ? { name } : {}),
        ...(baseBranch ? { baseBranch } : {}),
        ...(typeof rec.open === 'boolean' ? { open: rec.open } : {}),
        ...(typeof rec.subscribe === 'boolean' ? { subscribe: rec.subscribe } : {}),
        ...(watchStates ? { watchStates } : {})
      }
    }

    case 'close_agent': {
      const terminalId = asTargetAgentId(rec)
      if (!terminalId) return null
      return { action: 'close_agent', terminalId }
    }

    case 'subscribe_agent': {
      const terminalId = asTargetAgentId(rec)
      if (!terminalId) return null
      const watchStates = normalizeWatchStates(rec.watchStates)
      return {
        action: 'subscribe_agent',
        terminalId,
        ...(watchStates ? { watchStates } : {})
      }
    }

    case 'unsubscribe_agent': {
      const terminalId = asTargetAgentId(rec)
      if (!terminalId) return null
      return { action: 'unsubscribe_agent', terminalId }
    }

    case 'read_agent': {
      const terminalId = asTargetAgentId(rec)
      if (!terminalId) return null
      const maxLines =
        typeof rec.maxLines === 'number' && Number.isFinite(rec.maxLines)
          ? Math.min(200, Math.max(5, Math.round(rec.maxLines)))
          : undefined
      return {
        action: 'read_agent',
        terminalId,
        ...(maxLines !== undefined ? { maxLines } : {})
      }
    }

    case 'send_agent': {
      const terminalId = asTargetAgentId(rec)
      const prompt =
        asNonEmptyString(rec.prompt) ??
        asNonEmptyString(rec.message) ??
        asNonEmptyString(rec.text)
      if (!terminalId || !prompt) return null
      return {
        action: 'send_agent',
        terminalId,
        prompt,
        ...(typeof rec.now === 'boolean' ? { now: rec.now } : {})
      }
    }

    case 'list_automations':
      return { action: 'list_automations' }

    case 'create_automation': {
      for (const key of ['projectId', 'projectName', 'project', 'workspaceId']) {
        if (key in rec && !asNonEmptyString(rec[key], MAX_GOD_ID_LENGTH)) return null
      }
      if (rec.project && rec.projectName && rec.project !== rec.projectName) return null
      const name = asNonEmptyString(rec.name)
      const prompt = asNonEmptyString(rec.prompt)
      const schedule = asNonEmptyString(rec.schedule) ?? asNonEmptyString(rec.cron)
      if (!name || !prompt || !schedule) return null
      const agent = asNonEmptyString(rec.agent) ?? 'codex'
      const projectId = asNonEmptyString(rec.projectId)
      const projectName = asNonEmptyString(rec.projectName) ?? asNonEmptyString(rec.project)
      const workspaceId = asNonEmptyString(rec.workspaceId)
      const timezone = asNonEmptyString(rec.timezone)
      return {
        action: 'create_automation',
        name,
        prompt,
        agent,
        schedule,
        ...(projectId ? { projectId } : {}),
        ...(projectName ? { projectName } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        ...(timezone ? { timezone } : {}),
        ...(typeof rec.enabled === 'boolean' ? { enabled: rec.enabled } : {})
      }
    }

    case 'update_automation': {
      const automationId =
        asNonEmptyString(rec.automationId, MAX_GOD_ID_LENGTH) ?? asNonEmptyString(rec.id, MAX_GOD_ID_LENGTH)
      if (!automationId) return null
      const name = asNonEmptyString(rec.name)
      const prompt = asNonEmptyString(rec.prompt)
      const schedule = asNonEmptyString(rec.schedule) ?? asNonEmptyString(rec.cron)
      const timezone = asNonEmptyString(rec.timezone)
      const enabled = typeof rec.enabled === 'boolean' ? rec.enabled : undefined
      if (
        name === undefined &&
        prompt === undefined &&
        schedule === undefined &&
        timezone === undefined &&
        enabled === undefined
      ) {
        return null
      }
      return {
        action: 'update_automation',
        automationId,
        ...(name !== undefined ? { name } : {}),
        ...(prompt !== undefined ? { prompt } : {}),
        ...(schedule !== undefined ? { schedule } : {}),
        ...(timezone !== undefined ? { timezone } : {}),
        ...(enabled !== undefined ? { enabled } : {})
      }
    }

    case 'delete_automation': {
      const automationId =
        asNonEmptyString(rec.automationId, MAX_GOD_ID_LENGTH) ?? asNonEmptyString(rec.id, MAX_GOD_ID_LENGTH)
      if (!automationId) return null
      return { action: 'delete_automation', automationId }
    }

    default:
      return null
  }
}

export function parseGodCommands(text: string): GodCommand[] {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_GOD_PAYLOAD_BYTES) {
    throw new Error(`God 指令总大小不能超过 ${MAX_GOD_PAYLOAD_BYTES} 字节`)
  }
  const results: GodCommand[] = []
  const fenceRe = /```clawca\s*\n([\s\S]*?)```/gi
  let match: RegExpExecArray | null
  while ((match = fenceRe.exec(text)) !== null) {
    const body = match[1]?.trim()
    if (!body) continue
    try {
      const parsed = JSON.parse(body) as unknown
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const cmd = coerceGodCommand(item)
          if (cmd) {
            results.push(cmd)
            if (results.length > MAX_GOD_COMMANDS) {
              throw new Error(`God 单轮最多执行 ${MAX_GOD_COMMANDS} 条指令`)
            }
          }
        }
      } else {
        const cmd = coerceGodCommand(parsed)
        if (cmd) {
          results.push(cmd)
          if (results.length > MAX_GOD_COMMANDS) {
            throw new Error(`God 单轮最多执行 ${MAX_GOD_COMMANDS} 条指令`)
          }
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('God ')) throw err
      // Ignore malformed command blocks.
    }
  }
  if (results.length > MAX_GOD_COMMANDS) {
    throw new Error(`God 单轮最多执行 ${MAX_GOD_COMMANDS} 条指令`)
  }
  return results
}

export function describeGodCommand(cmd: GodCommand): string {
  switch (cmd.action) {
    case 'list_projects':
      return '查询本机 Orca 项目与工作区列表'
    case 'list_agents':
      return cmd.workspaceId
        ? `查看工作区 ${cmd.workspaceId} 中的智能体状态`
        : '查看当前 Orca 智能体军团状态'
    case 'spawn_agent': {
      const target = cmd.projectName || cmd.projectId || cmd.workspaceId || '当前工作区'
      const mode = cmd.newWorktree ? '（新建 Worktree）' : ''
      const sub = cmd.subscribe ? '并订阅消息' : '（默认静默）'
      const promptHint = cmd.prompt ? `：${cmd.prompt.slice(0, 48)}` : ''
      return `在 ${target} 启动 ${cmd.agent} 智能体${mode}${sub}${promptHint}`
    }
    case 'close_agent':
      return `关闭智能体终端 ${cmd.terminalId}`
    case 'subscribe_agent':
      return `订阅智能体 ${cmd.terminalId} 的状态与完成消息`
    case 'unsubscribe_agent':
      return `取消订阅智能体 ${cmd.terminalId}`
    case 'read_agent':
      return `读取智能体 ${cmd.terminalId} 的最新输出`
    case 'send_agent': {
      const mode = cmd.now ? '（立即插队）' : ''
      return `向智能体 ${cmd.terminalId} 追加任务${mode}：${cmd.prompt.slice(0, 48)}`
    }
    case 'list_automations':
      return '查询本机 Orca 定时自动化任务列表'
    case 'create_automation': {
      const target = cmd.projectName || cmd.projectId || cmd.workspaceId || '默认工作区'
      return `在 ${target} 创建定时自动化「${cmd.name}」（${cmd.agent} · ${cmd.schedule}）`
    }
    case 'update_automation': {
      const stateHint =
        cmd.enabled === true ? '启用' : cmd.enabled === false ? '暂停' : '更新配置'
      return `修改定时自动化 ${cmd.automationId}（${stateHint}）`
    }
    case 'delete_automation':
      return `删除 Clawca 创建的定时自动化 ${cmd.automationId}`
  }
}

export function buildGodBriefMessage(params: {
  projects: Array<{ id: string; name: string; path: string }>
  workspaces: Array<{ id: string; name: string; project: string | null; branch: string | null }>
  agents?: Array<{
    agentId: string
    kind: 'terminal' | 'chat'
    agent: string
    projectName: string | null
    workspaceName: string | null
    title?: string | null
    state: string
    subscribed: boolean
    adopted: boolean
  }>
}): string {
  const projectLines =
    params.projects.length > 0
      ? params.projects.slice(0, 15).map((p) => `  - ${p.name} (projectId: ${p.id})`)
      : ['  - （暂无项目）']

  const wsLines =
    params.workspaces.length > 0
      ? params.workspaces
          .slice(0, 15)
          .map(
            (w) =>
              `  - ${w.project ? `${w.project}/` : ''}${w.name}${w.branch ? ` [${w.branch}]` : ''} (workspaceId: ${w.id})`
          )
      : ['  - （暂无工作区）']

  const agentLines =
    params.agents && params.agents.length > 0
      ? params.agents.slice(0, 15).map((a) => {
          const loc = [a.projectName, a.workspaceName].filter(Boolean).join('/')
          const titlePart = a.title ? `「${a.title.slice(0, 32)}」` : ''
          return `  - ${a.agent} [${a.kind}${a.adopted ? '/已接管' : ''}] ${loc}${titlePart} (${a.state}, ${a.subscribed ? '已订阅' : '静默'}) agentId: ${a.agentId}`
        })
      : ['  - （暂无已创建或已授权接管的智能体）']

  return [
    '[Clawca Agent Team 指挥协议已启用]',
    '你现在是本机 Orca Agent Team 的总指挥（God）。当你需要在本机 Orca 创建/接管后控制/追加任务/订阅/查看/关闭智能体时，在回复中输出一个或多个 ```clawca JSON 代码块即可执行：',
    '',
    '可用指令：',
    '1. 查项目与工作区：{"action":"list_projects"}',
    '2. 查已授权/已创建的智能体状态：{"action":"list_agents"}',
    '3. 在项目中创建终端智能体：{"action":"spawn_agent","projectName":"项目名","agent":"codex","prompt":"任务说明","newWorktree":false,"subscribe":false}',
    '   - 项目名必须精确匹配，存在多个工作区时请指定 workspaceId。newWorktree:true 会在该项目中新建独立分支与 Worktree。',
    '   - 重要约定：默认 subscribe 为 false，智能体完成后不会自动回传消息给你；只有在你显式设 subscribe:true 或调用 subscribe_agent 后，Clawca 才会在该智能体 done/blocked/waiting 时把回复/输出推给你。',
    '4. 向智能体追加任务/发送消息：{"action":"send_agent","agentId":"<agentId>","prompt":"后续任务说明","now":false}',
    '   - 同时支持终端智能体与用户主动授权接管的聊天智能体；聊天智能体忙碌时默认排队，设 now:true 可立即插队引导。',
    '5. 订阅某个智能体消息：{"action":"subscribe_agent","agentId":"<agentId>","watchStates":["done","blocked","waiting"]}',
    '6. 取消订阅：{"action":"unsubscribe_agent","agentId":"<agentId>"}',
    '7. 主动查看智能体输出/对话：{"action":"read_agent","agentId":"<agentId>","maxLines":60}',
    '8. 关闭自建终端智能体：{"action":"close_agent","agentId":"<agentId>"}（用户授权接管的会话不可远程关闭）',
    '9. 管理 Orca 定时自动化：{"action":"list_automations"} / {"action":"create_automation","name":"每日巡检","projectName":"项目名","agent":"codex","schedule":"0 9 * * 1-5","prompt":"任务说明"} / {"action":"update_automation","automationId":"<id>","enabled":false} / {"action":"delete_automation","automationId":"<id>"}（远程仅允许修改/删除 Clawca 创建的自动化）',
    '',
    '当前本机 Orca 项目：',
    ...projectLines,
    '当前工作区：',
    ...wsLines,
    '当前已授权/已托管的智能体（未授权的本机会话默认不公开）：',
    ...agentLines,
    '',
    '收到请简短确认即可，无需立刻创建智能体。'
  ].join('\n')
}

export function buildOpenClawSkillMarkdown(): string {
  return `---
name: clawca-orca
description: Drive local Orca workspaces, coding agents (terminal & adopted chat), and scheduled automations through Clawca (chat God commands or native OpenClaw Node orca.* RPCs).
---

# Clawca — OpenClaw × Orca Control Skill

> **Where claws meet fins. · Clawca by youtiaostudio 🦞🐋**

Use this skill when the user asks you to inspect Orca projects/workspaces, launch or message coding agents (\`codex\`, \`claude\`, \`antigravity\`, etc.), monitor subscribed agents, or manage Orca scheduled automations on their machine connected via **Clawca**.

## 1. Two Control Channels

### Channel A: Native OpenClaw Node (\`role: "node"\`, recommended for phone/headless control)
When the user's machine is connected as \`Clawca Node (Orca)\` (\`caps: ["orca"]\`), invoke any of the 13 registered \`orca.*\` commands directly via \`node.invoke\`:

| Command | Mode | Purpose |
| --- | --- | --- |
| \`orca.status\` | Read-only | Inspect current godMode, focused workspace, and active/subscribed agent counts |
| \`orca.list_projects\` | Read-only | List non-hidden Orca projects and workspaces |
| \`orca.list_agents\` | Read-only | List Clawca-spawned and user-adopted agents (never exposes unadopted chats) |
| \`orca.read_agent\` | Read-only | Read terminal tail or chat transcript of a managed/adopted agent |
| \`orca.list_automations\` | Read-only | List scheduled Orca automations |
| \`orca.spawn_agent\` | Mutating | Launch a terminal agent in an exact project/workspace (optional \`newWorktree: true\`) |
| \`orca.send_agent\` | Mutating | Send a follow-up prompt to a terminal or adopted chat agent (chat supports \`now: true\`) |
| \`orca.subscribe_agent\` | Mutating | Subscribe to \`done\` / \`blocked\` / \`waiting\` notifications |
| \`orca.unsubscribe_agent\` | Mutating | Stop automatic notifications for an agent |
| \`orca.close_agent\` | Mutating | Close a Clawca-spawned terminal agent (refused on user-adopted sessions) |
| \`orca.create_automation\` | Mutating | Create a scheduled Orca automation |
| \`orca.update_automation\` | Mutating | Update or pause/resume a Clawca-created automation |
| \`orca.delete_automation\` | Mutating | Delete a Clawca-created automation |

Clawca Node also emits outbound \`node.event\` notifications:
- \`orca.node.ready\`: emitted when the Node connects.
- \`orca.agent.status\`: emitted when a **subscribed** managed/adopted agent reaches \`done\`, \`blocked\`, or \`waiting\`.

### Channel B: Chat \`clawca\` Command Blocks
Inside an active Clawca chat session, emit one or more \`\`\`clawca JSON blocks:

\`\`\`clawca
{"action":"list_projects"}
\`\`\`

\`\`\`clawca
{"action":"spawn_agent","projectName":"Clawca","agent":"codex","prompt":"Run tests","newWorktree":false,"subscribe":false}
\`\`\`

\`\`\`clawca
{"action":"send_agent","agentId":"orca_session_id:...","prompt":"Follow up with a summary","now":false}
\`\`\`

\`\`\`clawca
{"action":"create_automation","name":"Daily checks","projectName":"Clawca","agent":"codex","schedule":"0 9 * * 1-5","prompt":"Run tests and report regressions"}
\`\`\`

## 2. Mandatory Safety & Etiquette Rules

1. **Exact targets first**: Call \`list_projects\` before \`spawn_agent\` or \`create_automation\` if unsure of the exact \`projectName\` / \`projectId\` / \`workspaceId\`.
2. **Default silent**: \`subscribe\` defaults to \`false\`. Only pass \`subscribe: true\` or call \`subscribe_agent\` when you actually need automatic completion callbacks.
3. **Respect privacy**: Clawca only exposes agents it created or that the user explicitly adopted one by one. Never ask to bypass adoption.
4. **Respect user assets**: Do not call \`close_agent\` on adopted sessions, and only update/delete automations created by Clawca (\`createdByThisPlugin: true\`).
5. **Respect approval mode**: If a mutating command returns \`APPROVAL_REQUIRED\`, inform the user to approve it in Clawca on their computer (or switch to full-auto God mode).
`
}

export function buildOpenClawAutoSetupPrompt(commands: readonly string[]): string {
  return [
    '请帮我自动配置 Clawca（Orca Node 远程直控），按以下 2 步执行并回报结果：',
    '',
    '1. 安装 Skill：下载 https://raw.githubusercontent.com/TioGuo/clawca/main/skills/clawca-orca/SKILL.md 保存到你的 skills/clawca-orca/SKILL.md（如 GitHub 直连慢可用 https://gh-proxy.com/ 前缀）。',
    '2. 配置命令白名单：把以下 commands 合并进你的 openclaw.json 的 gateway.nodes.commands.allow（不要覆盖原有条目），并重载或重启 Gateway：',
    `   ${commands.join(', ')}`
  ].join('\n')
}
