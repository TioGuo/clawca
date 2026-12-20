import type { OrcaWorkerApi } from 'orca/worker'
import {
  buildGodBriefMessage,
  DEFAULT_WATCH_STATES,
  describeGodCommand,
  type GodCommand
} from './god-protocol'
import type {
  AgentWatchState,
  GodMode,
  ManagedAgentRecord,
  PendingGodAction,
  TeamState
} from './protocol'

const AGENTS_KEY = 'team.agents'
const PENDING_ACTIONS_KEY = 'team.pendingActions'
const MAX_STORED_AGENTS = 40
const MAX_TERMINAL_REPORT_CHARS = 5000

export function asGodMode(value: unknown): GodMode {
  if (value === 'off' || value === 'approve' || value === 'auto') {
    return value
  }
  return 'approve'
}

export function stripAnsiCodes(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '')
}

function makeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`
  return `${prefix}-${rand}`
}

function isManagedAgent(value: unknown): value is ManagedAgentRecord {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.serverUrl === 'string' &&
    typeof rec.terminalId === 'string' &&
    typeof rec.agent === 'string' &&
    typeof rec.subscribed === 'boolean' &&
    typeof rec.createdAt === 'number'
  )
}

function isPendingAction(value: unknown): value is PendingGodAction {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.serverUrl === 'string' &&
    typeof rec.id === 'string' &&
    typeof rec.action === 'string' &&
    typeof rec.summary === 'string' &&
    typeof rec.commandJson === 'string'
  )
}

export async function readManagedAgents(orca: OrcaWorkerApi): Promise<ManagedAgentRecord[]> {
  const raw = await orca.storage.get(AGENTS_KEY)
  if (!Array.isArray(raw)) return []
  return raw.filter(isManagedAgent)
}

export async function saveManagedAgents(
  orca: OrcaWorkerApi,
  agents: ManagedAgentRecord[]
): Promise<ManagedAgentRecord[]> {
  const trimmed = agents.slice(-MAX_STORED_AGENTS)
  await orca.storage.set(AGENTS_KEY, trimmed)
  return trimmed
}

export async function readPendingActions(orca: OrcaWorkerApi): Promise<PendingGodAction[]> {
  const raw = await orca.storage.get(PENDING_ACTIONS_KEY)
  if (!Array.isArray(raw)) return []
  return raw.filter(isPendingAction)
}

export async function savePendingActions(
  orca: OrcaWorkerApi,
  actions: PendingGodAction[]
): Promise<PendingGodAction[]> {
  const trimmed = actions.slice(-20)
  await orca.storage.set(PENDING_ACTIONS_KEY, trimmed)
  return trimmed
}

function currentServer(settings: { serverUrl?: unknown }): string {
  return String(settings.serverUrl || '').trim()
}

export async function readTeamState(orca: OrcaWorkerApi): Promise<TeamState> {
  const [settings, agents, pendingActions] = await Promise.all([
    orca.settings.get(),
    readManagedAgents(orca),
    readPendingActions(orca)
  ])
  const serverUrl = currentServer(settings)
  const sessionKey = String(settings.sessionKey || '').trim() || 'agent:main:main'
  const owned = (item: ManagedAgentRecord | PendingGodAction) =>
    item.serverUrl === serverUrl && item.sessionKey === sessionKey
  return {
    godMode: asGodMode(settings.godMode),
    agents: agents.filter(owned),
    pendingActions: settings.godMode === 'off' ? [] : pendingActions.filter(owned)
  }
}

export async function queuePendingGodCommands(
  orca: OrcaWorkerApi,
  commands: readonly GodCommand[],
  sessionKey: string
): Promise<PendingGodAction[]> {
  const existing = await readPendingActions(orca)
  const now = Date.now()
  const serverUrl = currentServer(await orca.settings.get())
  const added: PendingGodAction[] = commands.map((cmd) => ({
    id: makeId('act'),
    action: cmd.action,
    summary: describeGodCommand(cmd),
    commandJson: JSON.stringify(cmd),
    serverUrl,
    sessionKey,
    createdAt: now
  }))
  return await savePendingActions(orca, [...existing, ...added])
}

export async function readTerminalOutputById(
  orca: OrcaWorkerApi,
  terminalId: string,
  maxLines = 45
): Promise<{ output: string; lineCount: number; truncated: boolean }> {
  if (!orca.host.has('terminal.read')) {
    return { output: '', lineCount: 0, truncated: false }
  }
  try {
    const res = await orca.host.call('terminal.read', {
      terminalId,
      maxLines: Math.min(200, Math.max(5, maxLines))
    })
    const rawLines = Array.isArray(res?.lines) ? res.lines : []
    const cleaned = rawLines.map((line) => stripAnsiCodes(String(line ?? '')).trimEnd())
    while (cleaned.length > 0 && cleaned[cleaned.length - 1] === '') cleaned.pop()
    while (cleaned.length > 0 && cleaned[0] === '') cleaned.shift()

    let output = cleaned.join('\n')
    if (output.length > MAX_TERMINAL_REPORT_CHARS) {
      output = `…（已截断前部输出）\n${output.slice(-MAX_TERMINAL_REPORT_CHARS)}`
    }
    return {
      output,
      lineCount: cleaned.length,
      truncated: Boolean(res?.truncated)
    }
  } catch {
    return { output: '', lineCount: 0, truncated: false }
  }
}

export async function buildTeamBriefText(orca: OrcaWorkerApi): Promise<string> {
  let projects: Array<{ id: string; name: string; path: string }> = []
  let workspaces: Array<{ id: string; name: string; project: string | null; branch: string | null }> =
    []

  if (orca.host.has('project.list')) {
    try {
      const res = await orca.host.call('project.list', {})
      projects = (res?.projects ?? [])
        .filter((p) => !p.hidden)
        .map((p) => ({ id: p.id, name: p.name, path: p.path }))
    } catch {
      // Optional
    }
  }

  if (orca.host.has('workspace.list')) {
    try {
      const res = await orca.host.call('workspace.list', {})
      workspaces = (res?.workspaces ?? []).map((w) => ({
        id: w.id,
        name: w.name,
        project: w.project ?? null,
        branch: w.branch ?? null
      }))
    } catch {
      // Optional
    }
  }

  return buildGodBriefMessage({ projects, workspaces })
}

export async function executeGodCommand(
  orca: OrcaWorkerApi,
  cmd: GodCommand,
  sessionKey: string
): Promise<Record<string, unknown>> {
  const settings = await orca.settings.get()
  if (settings.godMode === 'off') throw new Error('军团已关闭')
  const serverUrl = currentServer(settings)
  const owned = (item: ManagedAgentRecord) =>
    item.serverUrl === serverUrl && item.sessionKey === sessionKey
  if ('terminalId' in cmd) {
    const managed = await readManagedAgents(orca)
    if (!managed.some(item => owned(item) && item.terminalId === cmd.terminalId && item.state !== 'closed')) {
      throw new Error('只能操作本会话创建且尚未关闭的智能体')
    }
  }
  switch (cmd.action) {
    case 'list_projects': {
      const projects = orca.host.has('project.list')
        ? ((await orca.host.call('project.list', {}))?.projects ?? [])
            .filter((p) => !p.hidden)
            .map((p) => ({
              projectId: p.id,
              name: p.name,
              kind: p.kind,
              path: p.path,
              hostId: p.hostId
            }))
        : []
      const workspaces = orca.host.has('workspace.list')
        ? ((await orca.host.call('workspace.list', { includeStatus: true }))?.workspaces ?? []).map(
            (w) => ({
              workspaceId: w.id,
              projectId: w.projectId ?? null,
              project: w.project ?? null,
              name: w.name,
              branch: w.branch ?? null,
              path: w.path,
              status: w.status?.state ?? null
            })
          )
        : []
      return { ok: true, action: 'list_projects', projects, workspaces }
    }

    case 'list_agents': {
      const managed = (await readManagedAgents(orca)).filter(item =>
        owned(item) && (!cmd.workspaceId || item.workspaceId === cmd.workspaceId))
      const live = orca.host.has('agents.list')
        ? ((await orca.host.call('agents.list', cmd.workspaceId ? { workspaceId: cmd.workspaceId } : {}))
            ?.agents ?? [])
        : []
      const liveByTerm = new Map(
        live
          .filter((a): a is typeof a & { terminalId: string } => typeof a.terminalId === 'string')
          .map((a) => [a.terminalId, a])
      )
      const merged = managed.map((rec) => {
        const liveItem = liveByTerm.get(rec.terminalId)
        return {
          terminalId: rec.terminalId,
          agent: liveItem?.agent || rec.agent,
          projectName: rec.projectName,
          workspaceName: rec.workspaceName,
          workspaceId: rec.workspaceId,
          state: rec.state === 'closed' ? 'closed' : liveItem?.state || rec.state,
          subscribed: rec.subscribed,
          watchStates: rec.watchStates,
          promptPreview: rec.promptPreview
        }
      })
      return { ok: true, action: 'list_agents', agents: merged }
    }

    case 'spawn_agent': {
      const projects = orca.host.has('project.list')
        ? ((await orca.host.call('project.list', {}))?.projects ?? [])
        : []
      const workspaces = orca.host.has('workspace.list')
        ? ((await orca.host.call('workspace.list', {}))?.workspaces ?? [])
        : []
      const focused = orca.host.has('workspace.readContext')
        ? await orca.host.call('workspace.readContext', {}).catch(() => null)
        : null

      const explicitProject = Boolean(cmd.projectId || cmd.projectName)
      const requestedId = cmd.workspaceId || (!explicitProject ? focused?.workspaceId : null)
      const requested = workspaces.find((ws) => ws.id === requestedId)
      if (cmd.workspaceId && (!requested || cmd.newWorktree)) {
        throw new Error('工作区不存在或与 newWorktree 冲突，请重新选择工作区')
      }
      const candidates = projects.filter((p) => !p.hidden &&
        (!cmd.projectId || p.id === cmd.projectId) &&
        (!cmd.projectName || p.name.toLowerCase() === cmd.projectName.toLowerCase()) &&
        (explicitProject || p.id === requested?.projectId))
      const project = candidates.length === 1 ? candidates[0] : null
      if (explicitProject && !project) {
        throw new Error('项目不存在、重名或标识不一致，请用 list_projects 确认 projectId')
      }
      if (requested && project && requested.projectId !== project.id) {
        throw new Error('指定工作区不属于目标项目')
      }
      let workspaceId: string
      let workspaceName: string
      let terminalId: string | null = null

      if (cmd.newWorktree) {
        if (!project) {
          throw new Error(
            `找不到目标项目（projectId=${cmd.projectId ?? ''} / projectName=${cmd.projectName ?? ''}），请先调用 list_projects 查看项目列表`
          )
        }
        if ((await orca.settings.get()).godMode === 'off') throw new Error('军团已关闭')
        const created = await orca.host.call('workspace.create', {
          projectId: project.id,
          ...(project.hostId ? { hostId: project.hostId } : {}),
          ...(cmd.name ? { name: cmd.name } : {}),
          ...(cmd.baseBranch ? { baseBranch: cmd.baseBranch } : {}),
          agent: cmd.agent,
          ...(cmd.prompt ? { prompt: cmd.prompt } : {}),
          ...(typeof cmd.open === 'boolean' ? { open: cmd.open } : {})
        })
        workspaceId = created.workspaceId
        workspaceName = cmd.name || project.name
        terminalId = created.terminalId ?? null
      } else {
        const matches = requested ? [requested] :
          workspaces.filter((ws) => project && ws.projectId === project.id)
        if (matches.length !== 1) {
          throw new Error('未找到唯一的目标工作区，请指定 workspaceId 或使用 newWorktree')
        }
        workspaceId = matches[0].id
        workspaceName = matches[0].name
        if ((await orca.settings.get()).godMode === 'off') throw new Error('军团已关闭')
        const launched = await orca.host.call('agent.launch', {
          workspaceId,
          agent: cmd.agent,
          ...(cmd.prompt ? { prompt: cmd.prompt } : {})
        })
        terminalId = launched.terminalId
      }

      if (!terminalId) {
        throw new Error('工作区已创建，但未能获取到智能体 terminalId')
      }

      const subscribed = Boolean(cmd.subscribe)
      const watchStates: AgentWatchState[] = cmd.watchStates ?? [...DEFAULT_WATCH_STATES]
      const now = Date.now()
      const record: ManagedAgentRecord = {
        terminalId,
        workspaceId,
        projectId: project?.id ?? null,
        projectName: project?.name ?? cmd.projectName ?? null,
        workspaceName,
        agent: cmd.agent,
        promptPreview: (cmd.prompt || '').slice(0, 120),
        state: 'working',
        subscribed,
        watchStates,
        serverUrl,
        sessionKey,
        createdAt: now,
        updatedAt: now,
        lastReportedStateAt: null
      }

      const existing = await readManagedAgents(orca)
      await saveManagedAgents(orca, [
        ...existing.filter((item) => item.terminalId !== terminalId),
        record
      ])

      return {
        ok: true,
        action: 'spawn_agent',
        terminalId,
        workspaceId,
        projectName: record.projectName,
        workspaceName: record.workspaceName,
        agent: cmd.agent,
        subscribed,
        watchStates,
        note: subscribed
          ? '已开启订阅：该智能体完成/阻塞/等待时会自动推送消息给你'
          : '默认未订阅：该智能体完成后不会主动返回消息给你；如需接收通知请调用 subscribe_agent'
      }
    }

    case 'close_agent': {
      await orca.host.call('terminal.close', { terminalId: cmd.terminalId })
      const existing = await readManagedAgents(orca)
      const updated = existing.map((item) =>
        item.terminalId === cmd.terminalId
          ? { ...item, state: 'closed' as const, subscribed: false, updatedAt: Date.now() }
          : item
      )
      await saveManagedAgents(orca, updated)
      return { ok: true, action: 'close_agent', terminalId: cmd.terminalId, closed: true }
    }

    case 'subscribe_agent': {
      const watchStates: AgentWatchState[] = cmd.watchStates ?? [...DEFAULT_WATCH_STATES]
      const existing = await readManagedAgents(orca)
      const next = existing.map((item) =>
        item.terminalId === cmd.terminalId
          ? { ...item, subscribed: true, watchStates, updatedAt: Date.now() }
          : item
      )
      await saveManagedAgents(orca, next)
      return {
        ok: true,
        action: 'subscribe_agent',
        terminalId: cmd.terminalId,
        subscribed: true,
        watchStates
      }
    }

    case 'unsubscribe_agent': {
      const existing = await readManagedAgents(orca)
      const updated = existing.map((item) =>
        item.terminalId === cmd.terminalId
          ? { ...item, subscribed: false, updatedAt: Date.now() }
          : item
      )
      await saveManagedAgents(orca, updated)
      return {
        ok: true,
        action: 'unsubscribe_agent',
        terminalId: cmd.terminalId,
        subscribed: false
      }
    }

    case 'read_agent': {
      const existing = await readManagedAgents(orca)
      const rec = existing.find((item) => item.terminalId === cmd.terminalId)
      const tail = await readTerminalOutputById(orca, cmd.terminalId, cmd.maxLines ?? 60)
      return {
        ok: true,
        action: 'read_agent',
        terminalId: cmd.terminalId,
        state: rec?.state ?? 'unknown',
        subscribed: rec?.subscribed ?? false,
        lineCount: tail.lineCount,
        truncated: tail.truncated,
        output: tail.output
      }
    }
  }
}

export function formatGodExecutionFeedback(
  results: Array<{ summary: string; result: Record<string, unknown> }>
): string {
  const payload = results.map((item) => ({
    summary: item.summary,
    ...item.result
  }))
  return [
    '[Clawca 指令执行结果]',
    '```json',
    JSON.stringify(payload, null, 2),
    '```',
    '请基于以上结果继续下一步指令，或向用户汇报当前进展。'
  ].join('\n')
}
