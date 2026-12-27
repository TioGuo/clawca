import { createHash } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  buildGodBriefMessage,
  DEFAULT_WATCH_STATES,
  describeGodCommand,
  type GodCommand
} from './god-protocol'
import {
  normalizeOrcaSessionId,
  stripOrcaSessionPrefix,
  type OrcaCliAdapter,
  type OrcaCliReadResult
} from './orca-cli'
import type {
  AgentWatchState,
  BatchTaskItem,
  BatchTaskRun,
  BatchWorkspaceOption,
  DiscoverableAgent,
  GodMode,
  ManagedAgentKind,
  ManagedAgentRecord,
  OrcaAutomationSummary,
  PendingGodAction,
  TeamState
} from './protocol'

const AGENTS_KEY = 'team.agents'
const PENDING_ACTIONS_KEY = 'team.pendingActions'
const BATCH_RUNS_KEY = 'team.batchRuns'
const MAX_STORED_AGENTS = 40
const MAX_BATCH_RUNS = 5
const MAX_BATCH_WORKSPACES = 12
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

export function resolveAgentKind(rec: Pick<ManagedAgentRecord, 'kind'>): ManagedAgentKind {
  return rec.kind === 'chat' ? 'chat' : 'terminal'
}

export function digestReportText(text: string): string | null {
  const clean = text.trim()
  if (!clean) return null
  return createHash('sha256').update(clean).digest('hex').slice(0, 24)
}

export function matchesAgentTarget(rec: ManagedAgentRecord, rawTarget: string): boolean {
  const target = rawTarget.trim()
  if (!target) return false
  if (rec.terminalId === target) return true
  if (rec.orcaSessionId) {
    if (rec.orcaSessionId === target) return true
    if (stripOrcaSessionPrefix(rec.orcaSessionId) === stripOrcaSessionPrefix(target)) return true
  }
  return false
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

// Serialize only storage transactions. Never hold a queue while calling an agent or gateway.
function createStorageQueue() {
  const tails = new WeakMap<OrcaWorkerApi, Promise<void>>()
  return function run<T>(orca: OrcaWorkerApi, task: () => Promise<T>): Promise<T> {
    const result = (tails.get(orca) ?? Promise.resolve()).then(task)
    tails.set(orca, result.then(() => {}, () => {}))
    return result
  }
}

const agentQueue = createStorageQueue()

export function sameGrant(a: ManagedAgentRecord, b: ManagedAgentRecord): boolean {
  return a.serverUrl === b.serverUrl && a.sessionKey === b.sessionKey &&
    a.terminalId === b.terminalId && a.createdAt === b.createdAt && a.grantId === b.grantId
}

function updateManagedAgents(
  orca: OrcaWorkerApi,
  change: (agents: ManagedAgentRecord[]) => ManagedAgentRecord[]
): Promise<void> {
  return agentQueue(orca, async () => {
    const current = await readManagedAgents(orca)
    const next = change(current)
    if (next !== current) await orca.storage.set(AGENTS_KEY, next.slice(-MAX_STORED_AGENTS))
  })
}

export async function patchManagedAgent(
  orca: OrcaWorkerApi, target: ManagedAgentRecord, patch: Partial<ManagedAgentRecord>
): Promise<boolean> {
  let applied = false
  await updateManagedAgents(orca, agents => {
    const index = agents.findIndex(item => sameGrant(item, target) && item.state !== 'closed')
    if (index < 0) return agents
    const next = agents.slice()
    next[index] = { ...agents[index]!, ...patch, updatedAt: Date.now() }
    applied = true
    return next
  })
  return applied
}

export async function readPendingActions(orca: OrcaWorkerApi): Promise<PendingGodAction[]> {
  const raw = await orca.storage.get(PENDING_ACTIONS_KEY)
  if (!Array.isArray(raw)) return []
  return raw.filter(isPendingAction)
}

const approvalQueue = createStorageQueue()

export function clearPendingActions(orca: OrcaWorkerApi): Promise<void> {
  return approvalQueue(orca, () => orca.storage.set(PENDING_ACTIONS_KEY, []))
}

// Claim once under the same lock as enqueue. Execute outside the lock.
export function takePendingAction(orca: OrcaWorkerApi, id: string): Promise<PendingGodAction | undefined> {
  return approvalQueue(orca, async () => {
    const pending = await readPendingActions(orca)
    const settings = await orca.settings.get()
    if (asGodMode(settings.godMode) !== 'approve') return
    const sessionKey = String(settings.sessionKey || '').trim() || 'agent:main:main'
    const target = pending.find(item => item.id === id && item.serverUrl === currentServer(settings) &&
      item.sessionKey === sessionKey)
    if (!target) return
    await orca.storage.set(PENDING_ACTIONS_KEY, pending.filter(item => item.id !== id))
    return target
  })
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
  return approvalQueue(orca, async () => {
    const existing = await readPendingActions(orca)
    const settings = await orca.settings.get()
    if (asGodMode(settings.godMode) !== 'approve') return existing
    const now = Date.now()
    const serverUrl = currentServer(settings)
    const added: PendingGodAction[] = commands.map(cmd => ({
      id: makeId('act'),
      action: cmd.action,
      summary: describeGodCommand(cmd),
      commandJson: JSON.stringify(cmd),
      serverUrl,
      sessionKey,
      createdAt: now
    }))
    const next = [...existing, ...added].slice(-20)
    await orca.storage.set(PENDING_ACTIONS_KEY, next)
    return next
  })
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

export function formatTranscriptEntries(result: OrcaCliReadResult): {
  output: string
  entryCount: number
  latestAssistant: string
} {
  const lines = result.entries.map((entry) => {
    const label = entry.role === 'user' ? '用户' : entry.role === 'assistant' ? '助手' : entry.role
    return `[${label}] ${entry.text}`
  })
  let output = lines.join('\n\n')
  if (output.length > MAX_TERMINAL_REPORT_CHARS) {
    output = `…（已截断较早对话）\n${output.slice(-MAX_TERMINAL_REPORT_CHARS)}`
  }
  const latestAssistantEntry = [...result.entries]
    .reverse()
    .find((entry) => entry.role === 'assistant' && entry.text.trim())
  let latestAssistant = latestAssistantEntry?.text.trim() ?? ''
  if (latestAssistant.length > MAX_TERMINAL_REPORT_CHARS) {
    latestAssistant = `…（已截断前部内容）\n${latestAssistant.slice(-MAX_TERMINAL_REPORT_CHARS)}`
  }
  return {
    output,
    entryCount: result.entries.length,
    latestAssistant
  }
}

export async function readChatAgentLatestReply(
  cli: OrcaCliAdapter,
  orcaSessionId: string,
  fallbackPreview?: string | null
): Promise<{ replyText: string; entryCount: number; state: string | null }> {
  try {
    const res = await cli.readAgent(orcaSessionId, 12)
    const formatted = formatTranscriptEntries(res)
    const replyText =
      formatted.latestAssistant || formatted.output || (fallbackPreview || '').trim()
    return {
      replyText,
      entryCount: formatted.entryCount,
      state: res.state
    }
  } catch {
    return {
      replyText: (fallbackPreview || '').trim(),
      entryCount: 0,
      state: null
    }
  }
}

function stateSortRank(state: string): number {
  if (state === 'working') return 0
  if (state === 'blocked' || state === 'waiting') return 1
  return 2
}

export async function discoverLocalAgents(
  orca: OrcaWorkerApi,
  cli: OrcaCliAdapter
): Promise<{ agents: DiscoverableAgent[]; error?: string }> {
  const settings = await orca.settings.get()
  const serverUrl = currentServer(settings)
  const sessionKey = String(settings.sessionKey || '').trim() || 'agent:main:main'
  const managed = (await readManagedAgents(orca)).filter(
    (item) => item.serverUrl === serverUrl && item.sessionKey === sessionKey && item.state !== 'closed'
  )

  const isAlreadyManaged = (candidate: {
    agentId: string
    terminalId: string | null
    orcaSessionId: string | null
  }): boolean =>
    managed.some(
      (rec) =>
        matchesAgentTarget(rec, candidate.agentId) ||
        (candidate.terminalId ? matchesAgentTarget(rec, candidate.terminalId) : false) ||
        (candidate.orcaSessionId ? matchesAgentTarget(rec, candidate.orcaSessionId) : false)
    )

  const results: DiscoverableAgent[] = []
  const byTerminalId = new Map<string, DiscoverableAgent>()
  const bySessionId = new Map<string, DiscoverableAgent>()
  let cliError: string | undefined

  try {
    const cliAgents = await cli.listAgents()
    for (const item of cliAgents) {
      const normalizedSession = normalizeOrcaSessionId(item.orcaSessionId)
      const isTerminal = item.kind === 'terminal'
      const agentId = isTerminal && item.terminalId ? item.terminalId : normalizedSession
      const record: DiscoverableAgent = {
        agentId,
        kind: item.kind,
        agent: item.agent,
        state: item.state,
        title: item.title,
        projectName: item.repo,
        workspaceName: item.workspace,
        workspaceId: item.worktreeId,
        orcaSessionId: normalizedSession,
        paneKey: item.paneKey,
        terminalId: item.terminalId,
        preview: item.lastAssistantMessage ? item.lastAssistantMessage.slice(0, 140) : null,
        updatedAt: item.updatedAt,
        alreadyManaged: isAlreadyManaged({
          agentId,
          terminalId: item.terminalId,
          orcaSessionId: normalizedSession
        })
      }
      results.push(record)
      bySessionId.set(stripOrcaSessionPrefix(normalizedSession), record)
      if (item.terminalId) {
        byTerminalId.set(item.terminalId, record)
      }
    }
  } catch (err) {
    cliError = err instanceof Error ? err.message : String(err)
  }

  if (orca.host.has('agents.list')) {
    const workspaces = orca.host.has('workspace.list')
      ? ((await orca.host.call('workspace.list', {}).catch(() => null))?.workspaces ?? [])
      : []
    const targets =
      workspaces.length > 0
        ? workspaces.slice(0, 25).map((ws) => ({
            id: ws.id,
            name: ws.name,
            project: ws.project ?? null
          }))
        : [{ id: undefined as string | undefined, name: null as string | null, project: null as string | null }]

    const batches = await Promise.allSettled(
      targets.map(async (ws) => {
        const res = await orca.host.call(
          'agents.list',
          ws.id ? { workspaceId: ws.id } : {}
        )
        return { ws, agents: res?.agents ?? [] }
      })
    )

    for (const batch of batches) {
      if (batch.status !== 'fulfilled') continue
      const { ws, agents } = batch.value
      for (const a of agents) {
        const termId = typeof a.terminalId === 'string' && a.terminalId.trim() ? a.terminalId.trim() : null
        const rawSess = typeof a.sessionId === 'string' && a.sessionId.trim() ? a.sessionId.trim() : null
        const normalizedSess = rawSess ? normalizeOrcaSessionId(rawSess) : null
        const existing =
          (termId ? byTerminalId.get(termId) : undefined) ??
          (rawSess ? bySessionId.get(stripOrcaSessionPrefix(rawSess)) : undefined)

        if (existing) {
          if (termId && !existing.terminalId) {
            existing.terminalId = termId
            if (existing.kind === 'terminal') {
              existing.agentId = termId
            }
            byTerminalId.set(termId, existing)
          }
          if (ws.id && !existing.workspaceId) existing.workspaceId = ws.id
          if (ws.project && !existing.projectName) existing.projectName = ws.project
          if (ws.name && !existing.workspaceName) existing.workspaceName = ws.name
          existing.alreadyManaged = isAlreadyManaged(existing)
          continue
        }

        if (!termId) continue
        const record: DiscoverableAgent = {
          agentId: termId,
          kind: 'terminal',
          agent: a.agent || 'agent',
          state: a.state,
          title: a.task?.title || a.title || null,
          projectName: ws.project,
          workspaceName: ws.name,
          workspaceId: ws.id ?? null,
          orcaSessionId: normalizedSess,
          paneKey: null,
          terminalId: termId,
          preview: a.task?.title || a.title || null,
          updatedAt: a.stateStartedAt || null,
          alreadyManaged: isAlreadyManaged({
            agentId: termId,
            terminalId: termId,
            orcaSessionId: normalizedSess
          })
        }
        results.push(record)
        byTerminalId.set(termId, record)
        if (rawSess) {
          bySessionId.set(stripOrcaSessionPrefix(rawSess), record)
        }
      }
    }
  }

  results.sort(
    (a, b) =>
      stateSortRank(a.state) - stateSortRank(b.state) ||
      (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
  )

  return { agents: results, ...(cliError ? { error: cliError } : {}) }
}

export async function adoptManagedAgent(
  orca: OrcaWorkerApi,
  cli: OrcaCliAdapter,
  agentId: string,
  sessionKey: string,
  subscribe = false
): Promise<ManagedAgentRecord> {
  const settings = await orca.settings.get()
  const serverUrl = currentServer(settings)
  if (!serverUrl) {
    throw new Error('请先连接 OpenClaw 服务器后再授权接管智能体')
  }

  const { agents: discovered } = await discoverLocalAgents(orca, cli)
  const target = discovered.find(
    (item) =>
      item.agentId === agentId ||
      (item.terminalId && item.terminalId === agentId) ||
      (item.orcaSessionId &&
        stripOrcaSessionPrefix(item.orcaSessionId) === stripOrcaSessionPrefix(agentId))
  )
  if (!target) {
    throw new Error('未找到该本机智能体，请刷新列表后重试')
  }

  const now = Date.now()
  const baselineDigest = target.preview ? digestReportText(target.preview) : null
  const record: ManagedAgentRecord = {
    terminalId: target.agentId,
    kind: target.kind,
    adopted: true,
    grantId: makeId('grant'),
    orcaSessionId: target.orcaSessionId,
    paneKey: target.paneKey,
    title: target.title,
    workspaceId: target.workspaceId,
    projectId: null,
    projectName: target.projectName,
    workspaceName: target.workspaceName,
    agent: target.agent,
    promptPreview: (target.title || target.preview || '').slice(0, 120),
    state: target.state,
    subscribed: Boolean(subscribe),
    watchStates: [...DEFAULT_WATCH_STATES],
    serverUrl,
    sessionKey,
    createdAt: now,
    updatedAt: target.updatedAt ?? now,
    lastReportedStateAt: target.updatedAt ?? now,
    lastReportedDigest: baselineDigest
  }

  let adopted = record
  await updateManagedAgents(orca, existing => {
    const matches = (item: ManagedAgentRecord) => item.serverUrl === serverUrl &&
      item.sessionKey === sessionKey && matchesAgentTarget(item, record.terminalId)
    const active = existing.find(item => matches(item) && item.state !== 'closed')
    if (active) {
      adopted = active
      return existing
    }
    return [...existing.filter(item => !matches(item)), record]
  })
  return adopted
}

export async function unadoptManagedAgent(
  orca: OrcaWorkerApi,
  agentId: string,
  sessionKey: string
): Promise<boolean> {
  const settings = await orca.settings.get()
  const serverUrl = currentServer(settings)
  let removed = false
  await updateManagedAgents(orca, existing => {
    const target = existing.find(item => item.serverUrl === serverUrl &&
      item.sessionKey === sessionKey && matchesAgentTarget(item, agentId))
    if (!target) return existing
    if (!target.adopted) throw new Error('仅支持对已接管的智能体取消接管；自建终端请使用关闭')
    removed = true
    return existing.filter(item => item !== target)
  })
  return removed
}

export async function sendFollowUpToManagedAgent(
  orca: OrcaWorkerApi,
  cli: OrcaCliAdapter,
  target: ManagedAgentRecord,
  prompt: string,
  now = false
): Promise<Record<string, unknown>> {
  const cleanPrompt = prompt.trim()
  if (!cleanPrompt) {
    throw new Error('追加任务内容不能为空')
  }
  const kind = resolveAgentKind(target)
  const markWorking = () => patchManagedAgent(orca, target, {
    state: 'working', promptPreview: cleanPrompt.slice(0, 120)
  })

  if (kind === 'chat') {
    const sessionId = target.orcaSessionId || target.terminalId
    if (!sessionId) {
      throw new Error('缺少聊天智能体会话 ID，无法发送消息')
    }
    const res = await cli.sendChatAgent(sessionId, cleanPrompt, { now })
    await markWorking()
    return {
      ok: true,
      action: 'send_agent',
      agentId: target.terminalId,
      terminalId: target.terminalId,
      kind: 'chat',
      accepted: res.accepted,
      queued: Boolean(res.queued),
      now: Boolean(now),
      requestId: res.requestId ?? null,
      state: res.state ?? 'working',
      detail:
        res.detail ??
        (now ? '已向聊天智能体插队发送指令' : res.queued ? '聊天智能体忙碌中，指令已加入队列' : '指令已发送给聊天智能体')
    }
  }

  if (!orca.host.has('terminal.sendText')) {
    throw new Error('当前 Orca 版本不支持向终端发送指令')
  }
  const res = await orca.host.call('terminal.sendText', {
    terminalId: target.terminalId,
    text: cleanPrompt,
    enter: true
  })
  await markWorking()
  return {
    ok: true,
    action: 'send_agent',
    agentId: target.terminalId,
    terminalId: target.terminalId,
    kind: 'terminal',
    accepted: Boolean(res?.accepted),
    detail: '指令已写入终端智能体并回车执行'
  }
}

export async function listOrcaAutomations(
  orca: OrcaWorkerApi
): Promise<{ automations: OrcaAutomationSummary[]; supported: boolean }> {
  if (!orca.host.has('automation.list')) {
    return { automations: [], supported: false }
  }
  const res = await orca.host.call('automation.list', {})
  const list = Array.isArray(res?.automations) ? res.automations : []
  const mapped: OrcaAutomationSummary[] = list.map((item) => ({
    id: item.id,
    name: item.name,
    agent: item.agent,
    promptPreview: item.prompt.slice(0, 140),
    projectId: item.projectId ?? null,
    workspaceId: item.workspaceId ?? null,
    schedule: item.schedule ?? null,
    timezone: item.timezone,
    enabled: Boolean(item.enabled),
    nextRunAt: item.nextRunAt ?? null,
    lastRunAt: item.lastRunAt ?? null,
    createdByThisPlugin: Boolean(item.createdByThisPlugin)
  }))
  mapped.sort(
    (a, b) =>
      Number(b.createdByThisPlugin) - Number(a.createdByThisPlugin) ||
      Number(b.enabled) - Number(a.enabled) ||
      a.name.localeCompare(b.name)
  )
  return { automations: mapped, supported: true }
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

  const team = await readTeamState(orca)
  const agents = team.agents
    .filter((a) => a.state !== 'closed')
    .map((a) => ({
      agentId: a.terminalId,
      kind: resolveAgentKind(a),
      agent: a.agent,
      projectName: a.projectName,
      workspaceName: a.workspaceName,
      title: a.title ?? null,
      state: a.state,
      subscribed: a.subscribed,
      adopted: Boolean(a.adopted)
    }))

  return buildGodBriefMessage({ projects, workspaces, agents })
}

export async function executeGodCommand(
  orca: OrcaWorkerApi,
  cmd: GodCommand,
  sessionKey: string,
  cli?: OrcaCliAdapter
): Promise<Record<string, unknown>> {
  const settings = await orca.settings.get()
  if (settings.godMode === 'off') throw new Error('军团已关闭')
  const serverUrl = currentServer(settings)
  const owned = (item: ManagedAgentRecord) =>
    item.serverUrl === serverUrl && item.sessionKey === sessionKey

  let matchedRecord: ManagedAgentRecord | undefined
  if ('terminalId' in cmd) {
    const managed = await readManagedAgents(orca)
    matchedRecord = managed.find(
      (item) => owned(item) && item.state !== 'closed' && matchesAgentTarget(item, cmd.terminalId)
    )
    if (!matchedRecord) {
      throw new Error('只能操作本会话创建或已授权接管且尚未关闭的智能体')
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
      const managed = (await readManagedAgents(orca)).filter(
        (item) => owned(item) && (!cmd.workspaceId || item.workspaceId === cmd.workspaceId)
      )
      const live = orca.host.has('agents.list')
        ? ((await orca.host.call('agents.list', cmd.workspaceId ? { workspaceId: cmd.workspaceId } : {}))
            ?.agents ?? [])
        : []
      const liveByTerm = new Map(
        live
          .filter((a): a is typeof a & { terminalId: string } => typeof a.terminalId === 'string')
          .map((a) => [a.terminalId, a])
      )

      const hasChatAgents = managed.some((rec) => resolveAgentKind(rec) === 'chat' && rec.state !== 'closed')
      const liveCliBySession = new Map<string, { state: string; title: string | null; agent: string }>()
      if (hasChatAgents && cli) {
        try {
          const cliList = await cli.listAgents()
          for (const item of cliList) {
            liveCliBySession.set(stripOrcaSessionPrefix(item.orcaSessionId), {
              state: item.state,
              title: item.title,
              agent: item.agent
            })
          }
        } catch {
          // Best-effort live state refresh.
        }
      }

      const merged = managed.map((rec) => {
        const kind = resolveAgentKind(rec)
        const liveTerm = kind === 'terminal' ? liveByTerm.get(rec.terminalId) : undefined
        const liveChat =
          kind === 'chat' && rec.orcaSessionId
            ? liveCliBySession.get(stripOrcaSessionPrefix(rec.orcaSessionId))
            : undefined
        return {
          agentId: rec.terminalId,
          terminalId: rec.terminalId,
          kind,
          adopted: Boolean(rec.adopted),
          orcaSessionId: rec.orcaSessionId ?? null,
          title: liveChat?.title ?? rec.title ?? null,
          agent: liveTerm?.agent || liveChat?.agent || rec.agent,
          projectName: rec.projectName,
          workspaceName: rec.workspaceName,
          workspaceId: rec.workspaceId,
          state: rec.state === 'closed' ? 'closed' : liveTerm?.state || liveChat?.state || rec.state,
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
      const candidates = projects.filter(
        (p) =>
          !p.hidden &&
          (!cmd.projectId || p.id === cmd.projectId) &&
          (!cmd.projectName || p.name.toLowerCase() === cmd.projectName.toLowerCase()) &&
          (explicitProject || p.id === requested?.projectId)
      )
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
        const matches = requested
          ? [requested]
          : workspaces.filter((ws) => project && ws.projectId === project.id)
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
        kind: 'terminal',
        adopted: false,
        grantId: makeId('grant'),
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
        lastReportedStateAt: null,
        lastReportedDigest: null
      }

      await updateManagedAgents(orca, existing => [
        ...existing.filter((item) => item.terminalId !== terminalId),
        record
      ])

      return {
        ok: true,
        action: 'spawn_agent',
        agentId: terminalId,
        terminalId,
        kind: 'terminal',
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
      const rec = matchedRecord!
      if (rec.adopted || resolveAgentKind(rec) === 'chat') {
        throw new Error('该智能体为用户授权接管的会话，不可远程关闭；请由用户在军团面板取消接管')
      }
      await orca.host.call('terminal.close', { terminalId: rec.terminalId })
      await patchManagedAgent(orca, rec, { state: 'closed', subscribed: false, grantId: makeId('grant') })
      return {
        ok: true,
        action: 'close_agent',
        agentId: rec.terminalId,
        terminalId: rec.terminalId,
        closed: true
      }
    }

    case 'subscribe_agent': {
      const rec = matchedRecord!
      const watchStates: AgentWatchState[] = cmd.watchStates ?? [...DEFAULT_WATCH_STATES]
      await patchManagedAgent(orca, rec, { subscribed: true, watchStates, grantId: makeId('grant') })
      return {
        ok: true,
        action: 'subscribe_agent',
        agentId: rec.terminalId,
        terminalId: rec.terminalId,
        kind: resolveAgentKind(rec),
        subscribed: true,
        watchStates
      }
    }

    case 'unsubscribe_agent': {
      const rec = matchedRecord!
      await patchManagedAgent(orca, rec, { subscribed: false, grantId: makeId('grant') })
      return {
        ok: true,
        action: 'unsubscribe_agent',
        agentId: rec.terminalId,
        terminalId: rec.terminalId,
        kind: resolveAgentKind(rec),
        subscribed: false
      }
    }

    case 'read_agent': {
      const rec = matchedRecord!
      const kind = resolveAgentKind(rec)
      if (kind === 'chat') {
        if (!cli) {
          throw new Error('当前环境缺少 Orca CLI，无法读取聊天智能体对话')
        }
        const sessionId = rec.orcaSessionId || rec.terminalId
        const limit = Math.min(50, Math.max(4, cmd.maxLines ?? 16))
        const readRes = await cli.readAgent(sessionId, limit)
        const formatted = formatTranscriptEntries(readRes)
        return {
          ok: true,
          action: 'read_agent',
          agentId: rec.terminalId,
          terminalId: rec.terminalId,
          kind: 'chat',
          state: readRes.state ?? rec.state,
          subscribed: rec.subscribed,
          entryCount: formatted.entryCount,
          truncated: readRes.limited,
          output: formatted.output
        }
      }
      const tail = await readTerminalOutputById(orca, rec.terminalId, cmd.maxLines ?? 60)
      return {
        ok: true,
        action: 'read_agent',
        agentId: rec.terminalId,
        terminalId: rec.terminalId,
        kind: 'terminal',
        state: rec.state,
        subscribed: rec.subscribed,
        lineCount: tail.lineCount,
        truncated: tail.truncated,
        output: tail.output
      }
    }

    case 'send_agent': {
      const rec = matchedRecord!
      if (!cli && resolveAgentKind(rec) === 'chat') {
        throw new Error('当前环境缺少 Orca CLI，无法向聊天智能体追加任务')
      }
      return await sendFollowUpToManagedAgent(
        orca,
        cli!,
        rec,
        cmd.prompt,
        Boolean(cmd.now)
      )
    }

    case 'list_automations': {
      const { automations, supported } = await listOrcaAutomations(orca)
      if (!supported) {
        throw new Error('当前 Orca 版本或权限不支持读取定时自动化')
      }
      return {
        ok: true,
        action: 'list_automations',
        automations
      }
    }

    case 'create_automation': {
      if (!orca.host.has('automation.create')) {
        throw new Error('当前 Orca 版本或权限不支持创建定时自动化')
      }
      const projects = orca.host.has('project.list')
        ? ((await orca.host.call('project.list', {}))?.projects ?? [])
        : []
      const workspaces = orca.host.has('workspace.list')
        ? ((await orca.host.call('workspace.list', {}))?.workspaces ?? [])
        : []

      let projectId: string | undefined = cmd.projectId
      let hostId: string | undefined
      let workspaceId: string | undefined = cmd.workspaceId

      if (cmd.workspaceId) {
        const ws = workspaces.find((w) => w.id === cmd.workspaceId)
        if (!ws) {
          throw new Error('指定的工作区不存在，请先调用 list_projects 确认 workspaceId')
        }
        workspaceId = ws.id
        if (ws.projectId && !projectId) projectId = ws.projectId
        if (ws.hostId) hostId = ws.hostId
      }

      if (cmd.projectId || cmd.projectName) {
        const candidates = projects.filter(
          (p) =>
            !p.hidden &&
            (!cmd.projectId || p.id === cmd.projectId) &&
            (!cmd.projectName || p.name.toLowerCase() === cmd.projectName.toLowerCase())
        )
        if (candidates.length !== 1) {
          throw new Error('目标项目不存在、重名或标识不一致，请先调用 list_projects 确认 projectId')
        }
        const project = candidates[0]!
        if (workspaceId) {
          const ws = workspaces.find((w) => w.id === workspaceId)
          if (ws && ws.projectId && ws.projectId !== project.id) {
            throw new Error('指定工作区不属于目标项目')
          }
        }
        projectId = project.id
        if (project.hostId) hostId = project.hostId
      }

      if ((await orca.settings.get()).godMode === 'off') throw new Error('军团已关闭')
      const created = await orca.host.call('automation.create', {
        name: cmd.name,
        prompt: cmd.prompt,
        agent: cmd.agent,
        schedule: cmd.schedule,
        ...(projectId ? { projectId } : {}),
        ...(hostId ? { hostId } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        ...(cmd.timezone ? { timezone: cmd.timezone } : {}),
        ...(typeof cmd.enabled === 'boolean' ? { enabled: cmd.enabled } : {})
      })
      return {
        ok: true,
        action: 'create_automation',
        automationId: created.automationId,
        name: cmd.name,
        agent: cmd.agent,
        schedule: cmd.schedule,
        projectId: projectId ?? null,
        workspaceId: workspaceId ?? null
      }
    }

    case 'update_automation': {
      if (!orca.host.has('automation.update') || !orca.host.has('automation.list')) {
        throw new Error('当前 Orca 版本或权限不支持修改定时自动化')
      }
      const listed = await listOrcaAutomations(orca)
      const target = listed.automations.find((item) => item.id === cmd.automationId)
      if (!target) {
        throw new Error('未找到指定的定时自动化任务')
      }
      if (!target.createdByThisPlugin) {
        throw new Error('远程指令仅允许修改由 Clawca 创建的定时自动化，其他任务请在 Orca 中手动调整')
      }
      const res = await orca.host.call('automation.update', {
        automationId: cmd.automationId,
        ...(cmd.name !== undefined ? { name: cmd.name } : {}),
        ...(cmd.prompt !== undefined ? { prompt: cmd.prompt } : {}),
        ...(cmd.schedule !== undefined ? { schedule: cmd.schedule } : {}),
        ...(cmd.timezone !== undefined ? { timezone: cmd.timezone } : {}),
        ...(cmd.enabled !== undefined ? { enabled: cmd.enabled } : {})
      })
      return {
        ok: Boolean(res.updated),
        action: 'update_automation',
        automationId: cmd.automationId,
        updated: Boolean(res.updated),
        ...(res.reason ? { reason: res.reason } : {})
      }
    }

    case 'delete_automation': {
      if (!orca.host.has('automation.delete') || !orca.host.has('automation.list')) {
        throw new Error('当前 Orca 版本或权限不支持删除定时自动化')
      }
      const listed = await listOrcaAutomations(orca)
      const target = listed.automations.find((item) => item.id === cmd.automationId)
      if (!target) {
        throw new Error('未找到指定的定时自动化任务')
      }
      if (!target.createdByThisPlugin) {
        throw new Error('远程指令仅允许删除由 Clawca 创建的定时自动化，其他任务请在 Orca 中手动删除')
      }
      const res = await orca.host.call('automation.delete', { automationId: cmd.automationId })
      return {
        ok: Boolean(res.deleted),
        action: 'delete_automation',
        automationId: cmd.automationId,
        deleted: Boolean(res.deleted),
        ...(res.reason ? { reason: res.reason } : {})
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

function batchScopeKey(serverUrl: string, sessionKey: string): string {
  const hash = createHash('sha256')
    .update(`${serverUrl.trim()}\0${sessionKey.trim() || 'agent:main:main'}`)
    .digest('hex')
    .slice(0, 20)
  return `${BATCH_RUNS_KEY}.${hash}`
}

function isBatchTaskRun(value: unknown): value is BatchTaskRun {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.id === 'string' &&
    typeof rec.prompt === 'string' &&
    typeof rec.agent === 'string' &&
    typeof rec.createdAt === 'number' &&
    Array.isArray(rec.items)
  )
}

export async function readBatchRuns(
  orca: OrcaWorkerApi,
  scope: { serverUrl: string; sessionKey: string }
): Promise<BatchTaskRun[]> {
  if (!scope.serverUrl.trim()) return []
  const raw = await orca.storage.get(batchScopeKey(scope.serverUrl, scope.sessionKey))
  if (!Array.isArray(raw)) return []
  return raw.filter(isBatchTaskRun).slice(0, MAX_BATCH_RUNS)
}

async function appendBatchRun(
  orca: OrcaWorkerApi,
  scope: { serverUrl: string; sessionKey: string },
  run: BatchTaskRun
): Promise<BatchTaskRun[]> {
  const existing = await readBatchRuns(orca, scope)
  const next = [run, ...existing].slice(0, MAX_BATCH_RUNS)
  if (scope.serverUrl.trim()) {
    await orca.storage.set(batchScopeKey(scope.serverUrl, scope.sessionKey), next)
  }
  return next
}

export async function listBatchWorkspaces(orca: OrcaWorkerApi): Promise<BatchWorkspaceOption[]> {
  const projects = orca.host.has('project.list')
    ? ((await orca.host.call('project.list', {}))?.projects ?? []).filter((p) => !p.hidden)
    : []
  const projectById = new Map(projects.map((p) => [p.id, p]))
  const projectByName = new Map(projects.map((p) => [p.name, p]))

  const rawWorkspaces = orca.host.has('workspace.list')
    ? ((await orca.host.call('workspace.list', {}))?.workspaces ?? [])
    : []

  const options: BatchWorkspaceOption[] = []
  for (const ws of rawWorkspaces) {
    const matchedProject =
      (ws.projectId ? projectById.get(ws.projectId) : undefined) ??
      (ws.project ? projectByName.get(ws.project) : undefined)
    if (projects.length > 0 && !matchedProject) continue
    options.push({
      projectId: matchedProject?.id ?? ws.projectId ?? ws.id,
      projectName: matchedProject?.name ?? ws.project ?? ws.name,
      workspaceId: ws.id,
      workspaceName: ws.name,
      branch: ws.branch ?? null
    })
  }

  options.sort((a, b) => {
    const byProj = a.projectName.localeCompare(b.projectName)
    return byProj !== 0 ? byProj : a.workspaceName.localeCompare(b.workspaceName)
  })
  return options
}

export async function dispatchBatchTask(
  orca: OrcaWorkerApi,
  input: {
    workspaceIds: readonly string[]
    agent: string
    prompt: string
    newWorktree?: boolean
    subscribe?: boolean
  },
  sessionKey: string
): Promise<BatchTaskRun> {
  const settings = await orca.settings.get()
  if (asGodMode(settings.godMode) === 'off') {
    throw new Error('军团已处于紧急停止状态，请先切回审批或全自动模式')
  }
  const serverUrl = currentServer(settings)
  const cleanPrompt = input.prompt.trim()
  const cleanAgent = input.agent.trim() || 'codex'
  const uniqueIds = Array.from(
    new Set(
      (Array.isArray(input.workspaceIds) ? input.workspaceIds : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    )
  ).slice(0, MAX_BATCH_WORKSPACES)

  if (!cleanPrompt) throw new Error('批量任务指令不能为空')
  if (uniqueIds.length === 0) throw new Error('请至少选择一个工作区')

  const available = await listBatchWorkspaces(orca)
  const byId = new Map(available.map((ws) => [ws.workspaceId, ws]))

  const items: BatchTaskItem[] = await Promise.all(
    uniqueIds.map(async (wsId): Promise<BatchTaskItem> => {
      const ws = byId.get(wsId)
      if (!ws) {
        return {
          projectId: '',
          projectName: '未知项目',
          workspaceId: wsId,
          workspaceName: wsId,
          agent: cleanAgent,
          terminalId: null,
          status: 'failed',
          error: '未找到该工作区（可能已关闭或隐藏）'
        }
      }
      try {
        const res = await executeGodCommand(
          orca,
          {
            action: 'spawn_agent',
            projectId: ws.projectId,
            workspaceId: ws.workspaceId,
            agent: cleanAgent,
            prompt: cleanPrompt,
            newWorktree: Boolean(input.newWorktree),
            subscribe: Boolean(input.subscribe)
          },
          sessionKey
        )
        const terminalId =
          typeof res.terminalId === 'string' && res.terminalId.trim() ? res.terminalId.trim() : null
        return {
          projectId: ws.projectId,
          projectName: ws.projectName,
          workspaceId: ws.workspaceId,
          workspaceName: ws.workspaceName,
          agent: cleanAgent,
          terminalId,
          status: 'launched'
        }
      } catch (err) {
        return {
          projectId: ws.projectId,
          projectName: ws.projectName,
          workspaceId: ws.workspaceId,
          workspaceName: ws.workspaceName,
          agent: cleanAgent,
          terminalId: null,
          status: 'failed',
          error: err instanceof Error ? err.message : String(err)
        }
      }
    })
  )

  const run: BatchTaskRun = {
    id: `batch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    prompt: cleanPrompt.slice(0, 500),
    agent: cleanAgent,
    newWorktree: Boolean(input.newWorktree),
    subscribe: Boolean(input.subscribe),
    createdAt: Date.now(),
    items
  }
  await appendBatchRun(orca, { serverUrl, sessionKey }, run)
  return run
}
