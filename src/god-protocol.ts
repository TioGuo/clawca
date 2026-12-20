import type { AgentWatchState } from './protocol'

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

export const DEFAULT_WATCH_STATES: AgentWatchState[] = ['done', 'blocked', 'waiting']

function normalizeWatchStates(raw: unknown): AgentWatchState[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const valid = raw.filter(
    (s): s is AgentWatchState => s === 'done' || s === 'blocked' || s === 'waiting'
  )
  return valid.length > 0 ? Array.from(new Set(valid)) : undefined
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function coerceCommand(raw: unknown): GodCommand | null {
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
        if (key in rec && !asNonEmptyString(rec[key])) return null
      }
      if (rec.project && rec.projectName && rec.project !== rec.projectName) return null
      const agent = asNonEmptyString(rec.agent) ?? 'codex'
      const projectId = asNonEmptyString(rec.projectId)
      const projectName = asNonEmptyString(rec.projectName) ?? asNonEmptyString(rec.project)
      const workspaceId = asNonEmptyString(rec.workspaceId)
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
      const terminalId = asNonEmptyString(rec.terminalId)
      if (!terminalId) return null
      return { action: 'close_agent', terminalId }
    }

    case 'subscribe_agent': {
      const terminalId = asNonEmptyString(rec.terminalId)
      if (!terminalId) return null
      const watchStates = normalizeWatchStates(rec.watchStates)
      return {
        action: 'subscribe_agent',
        terminalId,
        ...(watchStates ? { watchStates } : {})
      }
    }

    case 'unsubscribe_agent': {
      const terminalId = asNonEmptyString(rec.terminalId)
      if (!terminalId) return null
      return { action: 'unsubscribe_agent', terminalId }
    }

    case 'read_agent': {
      const terminalId = asNonEmptyString(rec.terminalId)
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

    default:
      return null
  }
}

export function parseGodCommands(text: string): GodCommand[] {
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
          const cmd = coerceCommand(item)
          if (cmd) results.push(cmd)
        }
      } else {
        const cmd = coerceCommand(parsed)
        if (cmd) results.push(cmd)
      }
    } catch {
      // Ignore malformed command blocks.
    }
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
      return `读取智能体 ${cmd.terminalId} 的终端输出`
  }
}

export function buildGodBriefMessage(params: {
  projects: Array<{ id: string; name: string; path: string }>
  workspaces: Array<{ id: string; name: string; project: string | null; branch: string | null }>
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

  return [
    '[Clawca Agent Team 指挥协议已启用]',
    '你现在是本机 Orca Agent Team 的总指挥（God）。当你需要在本机 Orca 创建/关闭/订阅/查看智能体时，在回复中输出一个或多个 ```clawca JSON 代码块即可执行：',
    '',
    '可用指令：',
    '1. 查项目与工作区：{"action":"list_projects"}',
    '2. 查智能体状态：{"action":"list_agents"}',
    '3. 在项目中创建智能体：{"action":"spawn_agent","projectName":"项目名","agent":"codex","prompt":"任务说明","newWorktree":false,"subscribe":false}',
    '   - 项目名必须精确匹配，存在多个工作区时请指定 workspaceId。newWorktree:true 会在该项目中新建独立分支与 Worktree。',
    '   - 重要约定：默认 subscribe 为 false，智能体完成后不会自动回传消息给你；只有在你显式设 subscribe:true 或调用 subscribe_agent 后，Clawca 才会在该智能体 done/blocked/waiting 时把输出推给你。',
    '4. 订阅某个智能体消息：{"action":"subscribe_agent","terminalId":"<terminalId>","watchStates":["done","blocked","waiting"]}',
    '5. 取消订阅：{"action":"unsubscribe_agent","terminalId":"<terminalId>"}',
    '6. 主动查看智能体输出：{"action":"read_agent","terminalId":"<terminalId>","maxLines":60}',
    '7. 关闭智能体：{"action":"close_agent","terminalId":"<terminalId>"}',
    '',
    '当前本机 Orca 项目：',
    ...projectLines,
    '当前工作区：',
    ...wsLines,
    '',
    '收到请简短确认即可，无需立刻创建智能体。'
  ].join('\n')
}
