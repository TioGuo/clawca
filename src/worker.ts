import { createHash } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  type GatewayFrame,
  PersistentGatewayClient
} from './gateway-session'
import {
  buildOpenClawSkillMarkdown,
  coerceGodCommand,
  describeGodCommand,
  parseGodCommands,
  type GodCommand
} from './god-protocol'
import {
  OpenClawNodeClient,
  ORCA_NODE_COMMANDS,
  type NodeInvokeRequest,
  type NodeInvokeResponse,
  type NodeLifecycleStatus
} from './node-session'
import {
  abortOpenClawChat,
  buildGatewayConfig,
  deriveWsUrl,
  extractTextFromContent,
  listOpenClawSessions,
  loadOpenClawHistory,
  OpenClawError,
  pingOpenClaw,
  sendOpenClawChat,
  toAttachmentMeta
} from './openclaw-client'
import type {
  ActiveProtocol,
  ChatAttachmentInput,
  ChatMessage,
  ChatTerminalMeta,
  ChatWorkspaceMeta,
  ClawcaConfigPatch,
  ClawcaConfigView,
  ClawcaSnapshot,
  ConnectionState,
  GodMode,
  HistoryMeta,
  NodeConnectionStatus,
  NodeInvokeLogEntry,
  NodeState,
  OpenClawProtocol,
  OpenClawSessionSummary,
  OrcaTerminalSummary,
  OrcaWorkspaceContext
} from './protocol'
import {
  decodeSetupCode,
  generateDeviceIdentity,
  isDeviceIdentity,
  type DeviceIdentity
} from './setup-code'
import {
  createOrcaCliAdapter,
  stripOrcaSessionPrefix,
  type OrcaCliAdapter
} from './orca-cli'
import {
  adoptManagedAgent,
  asGodMode,
  buildTeamBriefText,
  digestReportText,
  discoverLocalAgents,
  executeGodCommand,
  formatGodExecutionFeedback,
  listOrcaAutomations,
  matchesAgentTarget,
  queuePendingGodCommands,
  readChatAgentLatestReply,
  readManagedAgents,
  readPendingActions,
  readTeamState,
  readTerminalOutputById,
  resolveAgentKind,
  saveManagedAgents,
  savePendingActions,
  sendFollowUpToManagedAgent,
  unadoptManagedAgent
} from './team-runtime'

const MESSAGES_KEY = 'chat.messages'
const HISTORY_META_KEY = 'chat.historyMeta'
const SESSIONS_KEY = 'chat.sessions'
const CONNECTION_KEY = 'connection.state'
const TOKEN_SECRET_KEY = 'openclaw.token'
const DEVICE_TOKEN_SECRET_KEY = 'openclaw.deviceToken'
const DEVICE_SCOPES_STORAGE_KEY = 'device.scopes'
const DEVICE_IDENTITY_SECRET_KEY = 'openclaw.deviceIdentity'
const NODE_DEVICE_IDENTITY_SECRET_KEY = 'openclaw.nodeDeviceIdentity'
const NODE_DEVICE_TOKEN_SECRET_KEY = 'openclaw.nodeDeviceToken'
const NODE_INVOKES_KEY = 'node.recentInvokes'
const MAX_NODE_INVOKE_LOG = 10
const MAX_STORED_MESSAGES = 500
const HISTORY_PAGE_SIZE = 60
const MAX_TERMINAL_LINES = 45
const MAX_TERMINAL_CHARS = 6000
const MAX_AUTO_GOD_CHAIN = 6

const DEFAULT_HISTORY_META: HistoryMeta = {
  hasMore: false,
  nextOffset: null,
  totalMessages: null
}

export interface WorkerRuntimeDeps {
  fetchImpl?: typeof fetch
  WebSocketImpl?: typeof WebSocket
  orcaCli?: OrcaCliAdapter
  chatPollIntervalMs?: number
}

let activeGatewayForDeactivate: PersistentGatewayClient | null = null
let activeNodeForDeactivate: OpenClawNodeClient | null = null
let activeChatWatchTimer: ReturnType<typeof setInterval> | null = null

export function deactivate(): void {
  if (activeChatWatchTimer) {
    clearInterval(activeChatWatchTimer)
    activeChatWatchTimer = null
  }
  activeNodeForDeactivate?.dispose()
  activeNodeForDeactivate = null
  activeGatewayForDeactivate?.dispose()
  activeGatewayForDeactivate = null
}

function asString(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

function asProtocol(value: unknown): OpenClawProtocol {
  if (value === 'gateway-ws' || value === 'openai-http' || value === 'auto') {
    return value
  }
  return 'auto'
}

function asTimeoutSeconds(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(120, Math.max(5, Math.round(value)))
  }
  return 60
}

function defaultConnection(serverUrl: string): ConnectionState {
  if (!serverUrl.trim()) {
    return {
      status: 'unconfigured',
      activeProtocol: null,
      liveConnected: false,
      latencyMs: null,
      detail: '尚未配置云端 OpenClaw 地址（可直接粘贴设置码一键配对）',
      checkedAt: null
    }
  }
  return {
    status: 'idle',
    activeProtocol: null,
    liveConnected: false,
    latencyMs: null,
    detail: '已保存地址，点击「测试连接」验证云端 OpenClaw',
    checkedAt: null
  }
}

function isChatMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.id === 'string' &&
    (rec.role === 'user' || rec.role === 'assistant') &&
    typeof rec.content === 'string' &&
    typeof rec.createdAt === 'number'
  )
}

function isSessionSummary(value: unknown): value is OpenClawSessionSummary {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  return typeof rec.key === 'string' && typeof rec.title === 'string'
}

function isConnectionState(value: unknown): value is ConnectionState {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  return (
    (rec.status === 'unconfigured' ||
      rec.status === 'idle' ||
      rec.status === 'connected' ||
      rec.status === 'error') &&
    typeof rec.detail === 'string'
  )
}

function makeMessageId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`
  return `${prefix}-${rand}`
}

async function readDeviceIdentity(orca: OrcaWorkerApi): Promise<DeviceIdentity | null> {
  const raw = await orca.secrets.get(DEVICE_IDENTITY_SECRET_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    return isDeviceIdentity(parsed) ? parsed : null
  } catch {
    return null
  }
}

async function getOrCreateDeviceIdentity(orca: OrcaWorkerApi): Promise<DeviceIdentity> {
  const existing = await readDeviceIdentity(orca)
  if (existing) return existing
  const created = generateDeviceIdentity()
  await orca.secrets.set(DEVICE_IDENTITY_SECRET_KEY, JSON.stringify(created))
  return created
}

async function readNodeDeviceIdentity(orca: OrcaWorkerApi): Promise<DeviceIdentity | null> {
  const raw = await orca.secrets.get(NODE_DEVICE_IDENTITY_SECRET_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    return isDeviceIdentity(parsed) ? parsed : null
  } catch {
    return null
  }
}

async function getOrCreateNodeDeviceIdentity(orca: OrcaWorkerApi): Promise<DeviceIdentity> {
  const existing = await readNodeDeviceIdentity(orca)
  if (existing) return existing
  const created = generateDeviceIdentity()
  await orca.secrets.set(NODE_DEVICE_IDENTITY_SECRET_KEY, JSON.stringify(created))
  return created
}

function isNodeInvokeLogEntry(value: unknown): value is NodeInvokeLogEntry {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.id === 'string' &&
    typeof rec.command === 'string' &&
    (rec.status === 'ok' || rec.status === 'approval_required' || rec.status === 'error') &&
    typeof rec.summary === 'string' &&
    typeof rec.at === 'number'
  )
}

async function readNodeInvokes(orca: OrcaWorkerApi, serverUrl: string): Promise<NodeInvokeLogEntry[]> {
  if (!serverUrl) return []
  const raw = await orca.storage.get(
    NODE_INVOKES_KEY + '.' + createHash('sha256').update(serverUrl).digest('hex')
  )
  if (!Array.isArray(raw)) return []
  return raw.filter(isNodeInvokeLogEntry)
}

async function appendNodeInvoke(
  orca: OrcaWorkerApi,
  serverUrl: string,
  entry: NodeInvokeLogEntry
): Promise<NodeInvokeLogEntry[]> {
  if (!serverUrl) return []
  const prev = await readNodeInvokes(orca, serverUrl)
  const next = [...prev, entry].slice(-MAX_NODE_INVOKE_LOG)
  await orca.storage.set(
    NODE_INVOKES_KEY + '.' + createHash('sha256').update(serverUrl).digest('hex'),
    next
  )
  return next
}

async function readDeviceScopes(orca: OrcaWorkerApi): Promise<string[] | null> {
  const raw = await orca.storage.get(DEVICE_SCOPES_STORAGE_KEY)
  if (!Array.isArray(raw)) return null
  const scopes = raw.filter((item): item is string => typeof item === 'string' && item.length > 0)
  return scopes.length > 0 ? scopes : null
}

async function persistIssuedDeviceAuth(
  orca: OrcaWorkerApi,
  issuedDeviceToken?: string,
  issuedScopes?: string[]
): Promise<void> {
  if (issuedDeviceToken) {
    await orca.secrets.set(DEVICE_TOKEN_SECRET_KEY, issuedDeviceToken)
  }
  if (issuedScopes && issuedScopes.length > 0) {
    await orca.storage.set(DEVICE_SCOPES_STORAGE_KEY, issuedScopes)
  }
}

async function readConfig(orca: OrcaWorkerApi): Promise<{
  view: ClawcaConfigView
  token: string | null
  deviceToken: string | null
  deviceScopes: string[] | null
  deviceIdentity: DeviceIdentity | null
}> {
  const [all, token, deviceToken, deviceScopes, deviceIdentity] = await Promise.all([
    orca.settings.get(),
    orca.secrets.get(TOKEN_SECRET_KEY),
    orca.secrets.get(DEVICE_TOKEN_SECRET_KEY),
    readDeviceScopes(orca),
    readDeviceIdentity(orca)
  ])
  const serverUrl = asString(all.serverUrl, '').trim()
  const protocol = asProtocol(all.protocol)
  const sessionKey = asString(all.sessionKey, 'agent:main:main').trim() || 'agent:main:main'
  const model = asString(all.model, 'openclaw:main').trim() || 'openclaw:main'
  const timeoutSeconds = asTimeoutSeconds(all.timeoutSeconds)

  return {
    view: {
      serverUrl,
      protocol,
      sessionKey,
      model,
      timeoutSeconds,
      hasToken: Boolean(token && token.trim().length > 0),
      hasDeviceToken: Boolean(deviceToken && deviceToken.trim().length > 0),
      deviceIdShort: deviceIdentity ? deviceIdentity.deviceId.slice(0, 12) : null
    },
    token,
    deviceToken,
    deviceScopes,
    deviceIdentity
  }
}

type ChatScope = Pick<ClawcaConfigView, 'serverUrl' | 'sessionKey'>

function scopedKey(key: string, scope: ChatScope): string {
  const parts = key === SESSIONS_KEY ? [scope.serverUrl] : [scope.serverUrl, scope.sessionKey]
  return key + '.' + createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

async function readMessages(orca: OrcaWorkerApi, scope: ChatScope): Promise<ChatMessage[]> {
  const stored = await orca.storage.get(scopedKey(MESSAGES_KEY, scope))
  if (!Array.isArray(stored)) return []
  return stored.filter(isChatMessage)
}

async function saveMessages(orca: OrcaWorkerApi, scope: ChatScope, messages: ChatMessage[]): Promise<ChatMessage[]> {
  const trimmed = messages.slice(-MAX_STORED_MESSAGES)
  await orca.storage.set(scopedKey(MESSAGES_KEY, scope), trimmed)
  return trimmed
}

function isHistoryMeta(value: unknown): value is HistoryMeta {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  return typeof rec.hasMore === 'boolean'
}

async function readHistoryMeta(orca: OrcaWorkerApi, scope: ChatScope): Promise<HistoryMeta> {
  const stored = await orca.storage.get(scopedKey(HISTORY_META_KEY, scope))
  if (!isHistoryMeta(stored)) return DEFAULT_HISTORY_META
  return {
    hasMore: stored.hasMore,
    nextOffset: typeof stored.nextOffset === 'number' ? stored.nextOffset : null,
    totalMessages: typeof stored.totalMessages === 'number' ? stored.totalMessages : null
  }
}

async function saveHistoryMeta(orca: OrcaWorkerApi, scope: ChatScope, meta: HistoryMeta): Promise<HistoryMeta> {
  await orca.storage.set(scopedKey(HISTORY_META_KEY, scope), meta)
  return meta
}

async function readSessions(orca: OrcaWorkerApi, scope: ChatScope): Promise<OpenClawSessionSummary[]> {
  const stored = await orca.storage.get(scopedKey(SESSIONS_KEY, scope))
  if (!Array.isArray(stored)) return []
  return stored.filter(isSessionSummary)
}

async function saveSessions(
  orca: OrcaWorkerApi,
  scope: ChatScope,
  sessions: OpenClawSessionSummary[]
): Promise<OpenClawSessionSummary[]> {
  const previous = await readSessions(orca, scope)
  const byKey = new Map(previous.map(item => [item.key, item]))
  for (const item of sessions) {
    const saved = byKey.get(item.key)
    byKey.set(item.key, { ...saved, ...item })
  }
  const trimmed = [...byKey.values()]
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) ||
      (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, 50)
  await orca.storage.set(scopedKey(SESSIONS_KEY, scope), trimmed)
  return trimmed
}

async function readConnection(
  orca: OrcaWorkerApi,
  serverUrl: string,
  liveConnected = false
): Promise<ConnectionState> {
  if (!serverUrl.trim()) return defaultConnection('')
  const stored = await orca.storage.get(CONNECTION_KEY)
  if (isConnectionState(stored)) {
    return { ...stored, liveConnected }
  }
  return { ...defaultConnection(serverUrl), liveConnected }
}

async function saveConnection(orca: OrcaWorkerApi, state: ConnectionState): Promise<void> {
  await orca.storage.set(CONNECTION_KEY, state)
  await syncStatusBar(orca, state)
}

async function readCurrentWorkspace(orca: OrcaWorkerApi): Promise<OrcaWorkspaceContext | null> {
  if (!orca.host.has('workspace.readContext')) return null
  try {
    const ctx = await orca.host.call('workspace.readContext', {})
    if (!ctx) return null

    const terminals: OrcaTerminalSummary[] = Array.isArray(ctx.terminals)
      ? ctx.terminals
          .filter((t): t is { id: string; title?: string } => Boolean(t && typeof t.id === 'string' && t.id))
          .slice(0, 12)
          .map((t) => ({
            id: t.id,
            title: typeof t.title === 'string' && t.title.trim() ? t.title.trim() : t.id
          }))
      : []
    const terminalTitles = terminals.map((t) => t.title).slice(0, 8)

    let project: string | null = null
    let path: string | null = null
    let hostId: string | null = null

    if (orca.host.has('workspace.list')) {
      try {
        const listed = await orca.host.call('workspace.list', {})
        const workspaces = Array.isArray(listed?.workspaces) ? listed.workspaces : []
        const matched =
          (ctx.workspaceId
            ? workspaces.find((w) => w.id === ctx.workspaceId)
            : undefined) ??
          workspaces.find(
            (w) => w.name === ctx.displayName && (!ctx.branch || w.branch === ctx.branch)
          )
        if (matched) {
          project = typeof matched.project === 'string' && matched.project.trim() ? matched.project.trim() : null
          path = typeof matched.path === 'string' && matched.path.trim() ? matched.path.trim() : null
          hostId = typeof matched.hostId === 'string' && matched.hostId.trim() ? matched.hostId.trim() : null
        }
      } catch {
        // workspace.list enrichment is optional; fall back to readContext fields.
      }
    }

    return {
      workspaceId: typeof ctx.workspaceId === 'string' && ctx.workspaceId ? ctx.workspaceId : null,
      project,
      displayName: ctx.displayName || project || '当前工作区',
      branch: typeof ctx.branch === 'string' && ctx.branch.trim() ? ctx.branch.trim() : null,
      path,
      hostId,
      terminalTitles,
      terminals
    }
  } catch {
    return null
  }
}

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '')
}

async function readTerminalTail(
  orca: OrcaWorkerApi,
  workspace: OrcaWorkspaceContext | null,
  preferredTerminalId?: string
): Promise<{ title: string; output: string; lineCount: number } | null> {
  if (!workspace || workspace.terminals.length === 0) return null
  if (!orca.host.has('terminal.read')) return null

  const target =
    (preferredTerminalId
      ? workspace.terminals.find((t) => t.id === preferredTerminalId)
      : undefined) ?? workspace.terminals[workspace.terminals.length - 1]
  if (!target) return null

  try {
    const res = await orca.host.call('terminal.read', {
      terminalId: target.id,
      maxLines: MAX_TERMINAL_LINES
    })
    const rawLines = Array.isArray(res?.lines) ? res.lines : []
    const cleaned = rawLines.map((line) => stripAnsi(String(line ?? '')).trimEnd())
    while (cleaned.length > 0 && cleaned[cleaned.length - 1] === '') {
      cleaned.pop()
    }
    while (cleaned.length > 0 && cleaned[0] === '') {
      cleaned.shift()
    }
    if (cleaned.length === 0) return null

    let joined = cleaned.join('\n')
    if (joined.length > MAX_TERMINAL_CHARS) {
      joined = `…（已截断前部输出）\n${joined.slice(-MAX_TERMINAL_CHARS)}`
    }
    return {
      title: target.title,
      output: joined,
      lineCount: cleaned.length
    }
  } catch {
    return null
  }
}

export function formatWorkspaceContextPrefix(
  workspace: OrcaWorkspaceContext | null,
  terminalTail: { title: string; output: string; lineCount: number } | null,
  userText: string
): string {
  const sections: string[] = []
  if (workspace) {
    const lines = ['[Orca 当前工作区上下文]']
    if (workspace.project) {
      lines.push(`- 项目：${workspace.project}`)
    }
    lines.push(`- 工作区：${workspace.displayName}`)
    if (workspace.branch) {
      lines.push(`- 分支：${workspace.branch}`)
    }
    if (workspace.path) {
      lines.push(`- 路径：${workspace.path}`)
    }
    if (workspace.hostId && workspace.hostId !== 'local') {
      lines.push(`- 主机：${workspace.hostId}`)
    }
    if (workspace.terminalTitles.length > 0) {
      lines.push(`- 终端：${workspace.terminalTitles.join('、')}`)
    }
    sections.push(lines.join('\n'))
  }

  if (terminalTail) {
    sections.push(
      `[Orca 终端最近输出：${terminalTail.title}（最后 ${terminalTail.lineCount} 行）]\n\`\`\`text\n${terminalTail.output}\n\`\`\``
    )
  }

  const trimmed = userText.trim()
  if (trimmed) {
    sections.push(trimmed)
  }
  return sections.join('\n\n')
}

function toWorkspaceMeta(workspace: OrcaWorkspaceContext): ChatWorkspaceMeta {
  return {
    project: workspace.project,
    displayName: workspace.displayName,
    branch: workspace.branch
  }
}

function toTerminalMeta(tail: { title: string; lineCount: number }): ChatTerminalMeta {
  return {
    title: tail.title,
    lineCount: tail.lineCount
  }
}

async function syncStatusBar(
  orca: OrcaWorkerApi,
  state: ConnectionState,
  nodeConnected = false
): Promise<void> {
  if (!orca.host.has('statusBar.update')) return
  const tone =
    state.status === 'connected' || nodeConnected
      ? 'success'
      : state.status === 'error'
        ? 'danger'
        : state.status === 'idle'
          ? 'accent'
          : 'neutral'
  const text =
    state.status === 'connected'
      ? state.liveConnected
        ? nodeConnected
          ? 'Clawca · 长连接 · Node'
          : 'Clawca · 长连接'
        : nodeConnected
          ? 'Clawca · 在线 · Node'
          : 'Clawca · 在线'
      : nodeConnected
        ? 'Clawca · Node 在线'
        : state.status === 'error'
          ? 'Clawca · 离线'
          : state.status === 'idle'
            ? 'Clawca · 待连接'
            : 'Clawca · 未配置'
  try {
    await orca.host.call('statusBar.update', {
      id: 'clawca-status',
      text,
      icon: 'bot',
      tone,
      tooltip: nodeConnected ? `${state.detail}（OpenClaw Node 在线）` : state.detail
    })
  } catch {
    // Status bar updates are desktop-only; ignore when unsupported in headless environments.
  }
}

export function createWorkerActivator(deps: WorkerRuntimeDeps = {}) {
  return function activate(orca: OrcaWorkerApi): void {
    const orcaCli = deps.orcaCli ?? createOrcaCliAdapter()
    const chatPollIntervalMs = deps.chatPollIntervalMs ?? 4_000
    // Suppress replayed finals, including local replies echoed after a reconnect.
    const recentRuns = new Set<string>()
    const rememberRun = (runId: string) => {
      recentRuns.add(runId)
      if (recentRuns.size > 256) recentRuns.delete(recentRuns.values().next().value!)
    }
    const externalStreams = new Map<string, string>()
    let sendsInFlight = 0
    let activeSessionKey = 'agent:main:main'
    let historyRefreshPending = false
    let chatPollInFlight = false
    let teamEpoch = 0
    const approving = new Set<string>()
    let nodeStatus: NodeConnectionStatus = 'disabled'
    let nodeDetail = '未启用 OpenClaw Node 远程直控（开启后可从手机/其他会话免弹窗直控本机 Orca）'
    let nodeEventsSentCount = 0
    let nodeLastEventSentAt: number | null = null
    const teamEnabled = async (epoch: number) =>
      (await orca.settings.get()).godMode !== 'off' && epoch === teamEpoch

    const readNodeState = async (): Promise<NodeState> => {
      const [settings, nodeIdentity, nodeDeviceToken] = await Promise.all([
        orca.settings.get(),
        readNodeDeviceIdentity(orca),
        orca.secrets.get(NODE_DEVICE_TOKEN_SECRET_KEY)
      ])
      const serverUrl = asString(settings.serverUrl, '').trim()
      const enabled = Boolean(settings.nodeEnabled)
      const godMode = asGodMode(settings.godMode)
      const recentInvokes = await readNodeInvokes(orca, serverUrl)

      let status: NodeConnectionStatus = nodeStatus
      let detail = nodeDetail
      if (!enabled) {
        if (nodeStatus === 'error' || nodeStatus === 'pairing') {
          status = nodeStatus
          detail = nodeDetail
        } else {
          status = 'disabled'
          detail = '未启用 OpenClaw Node 远程直控（开启后支持离线/手机端直控本机 Orca）'
        }
      } else if (godMode === 'off') {
        status = 'disabled'
        detail = '已处于紧急停止状态，Node 远程直控已暂停'
      } else if (!serverUrl) {
        status = 'disconnected'
        detail = '请先配置云端 OpenClaw 地址'
      } else if (asProtocol(settings.protocol) === 'openai-http') {
        status = 'error'
        detail = 'OpenClaw Node 需要 Gateway WebSocket 协议（当前为 HTTP 模式）'
      } else if (nodeClient.isConnected()) {
        status = 'connected'
      }

      return {
        enabled,
        status,
        detail,
        nodeDeviceIdShort: nodeIdentity ? nodeIdentity.deviceId.slice(0, 12) : null,
        hasNodeDeviceToken: Boolean(nodeDeviceToken && nodeDeviceToken.trim().length > 0),
        commands: [...ORCA_NODE_COMMANDS],
        recentInvokes,
        eventsSentCount: nodeEventsSentCount,
        lastEventSentAt: nodeLastEventSentAt
      }
    }

    const emitNodeEvent = (event: string, payload: Record<string, unknown>): boolean => {
      if (!nodeClient.isConnected()) return false
      const ok = nodeClient.sendEvent(event, payload)
      if (ok) {
        nodeEventsSentCount += 1
        nodeLastEventSentAt = Date.now()
      }
      return ok
    }

    const handleNodeInvoke = async (req: NodeInvokeRequest): Promise<NodeInvokeResponse> => {
      const epoch = teamEpoch
      const [settings, { view }] = await Promise.all([orca.settings.get(), readConfig(orca)])
      const enabled = Boolean(settings.nodeEnabled)
      const godMode = asGodMode(settings.godMode)
      const recordLog = async (status: NodeInvokeLogEntry['status'], summary: string) => {
        await appendNodeInvoke(orca, view.serverUrl, {
          id: req.id,
          command: req.command,
          status,
          summary: summary.slice(0, 140),
          at: Date.now()
        })
      }

      if (!enabled || godMode === 'off' || epoch !== teamEpoch) {
        const msg = 'Clawca Node 未启用或已处于紧急停止状态'
        await recordLog('error', msg)
        broadcastSnapshot(orca, await buildSnapshot())
        return { ok: false, error: { code: 'NODE_DISABLED', message: msg } }
      }

      if (!(ORCA_NODE_COMMANDS as readonly string[]).includes(req.command)) {
        const msg = `不支持的 Node 命令：${req.command}`
        await recordLog('error', msg)
        broadcastSnapshot(orca, await buildSnapshot())
        return { ok: false, error: { code: 'UNKNOWN_COMMAND', message: msg } }
      }

      if (req.command === 'orca.status') {
        const [workspace, team] = await Promise.all([
          readCurrentWorkspace(orca),
          readTeamState(orca)
        ])
        const activeAgents = team.agents.filter((a) => a.state !== 'closed')
        const payload: Record<string, unknown> = {
          ok: true,
          command: 'orca.status',
          godMode,
          sessionKey: view.sessionKey,
          workspace,
          managedAgentCount: team.agents.length,
          activeAgentCount: activeAgents.length,
          subscribedAgentCount: activeAgents.filter((a) => a.subscribed).length
        }
        await recordLog('ok', `查询本机状态（活跃智能体 ${activeAgents.length} 个）`)
        broadcastSnapshot(orca, await buildSnapshot())
        return { ok: true, payload }
      }

      const action = req.command.slice('orca.'.length)
      const cmd = coerceGodCommand({ ...req.params, action })
      if (!cmd) {
        const msg = `命令 ${req.command} 缺少必要参数或参数格式无效`
        await recordLog('error', msg)
        broadcastSnapshot(orca, await buildSnapshot())
        return { ok: false, error: { code: 'INVALID_PARAMS', message: msg } }
      }

      const summary = describeGodCommand(cmd)
      const isReadOnly =
        cmd.action === 'list_projects' ||
        cmd.action === 'list_agents' ||
        cmd.action === 'read_agent' ||
        cmd.action === 'list_automations'

      if (!isReadOnly && godMode === 'approve') {
        await queuePendingGodCommands(orca, [cmd], view.sessionKey)
        const msg = `该操作已进入本机 Clawca 审批队列（${summary}），请在电脑端批准或切至全自动 God 模式`
        await recordLog('approval_required', summary)
        broadcastSnapshot(orca, await buildSnapshot())
        return { ok: false, error: { code: 'APPROVAL_REQUIRED', message: msg } }
      }

      try {
        const result = await executeGodCommand(orca, cmd, view.sessionKey, orcaCli)
        await refreshChatWatcher()
        await recordLog('ok', summary)
        broadcastSnapshot(orca, await buildSnapshot())
        return { ok: true, payload: result }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        await recordLog('error', `${summary}：${msg}`)
        broadcastSnapshot(orca, await buildSnapshot())
        return { ok: false, error: { code: 'ACTION_FAILED', message: msg } }
      }
    }

    const nodeClient = new OpenClawNodeClient(
      {
        onHello: (info) => {
          if (info.issuedDeviceToken) {
            void orca.secrets.set(NODE_DEVICE_TOKEN_SECRET_KEY, info.issuedDeviceToken)
          }
          void (async () => {
            const team = await readTeamState(orca)
            const activeAgents = team.agents.filter((a) => a.state !== 'closed')
            emitNodeEvent('orca.node.ready', {
              displayName: 'Clawca Node (Orca)',
              platform: typeof process !== 'undefined' && process.platform ? process.platform : 'node',
              godMode: team.godMode,
              commands: [...ORCA_NODE_COMMANDS],
              activeAgentCount: activeAgents.length,
              subscribedAgentCount: activeAgents.filter((a) => a.subscribed).length,
              sentAtMs: Date.now()
            })
          })()
        },
        onStatus: (state: NodeLifecycleStatus, detail?: string) => {
          nodeStatus = state
          if (detail) {
            nodeDetail = detail
          } else if (state === 'disconnected') {
            nodeDetail = 'OpenClaw Node 已断开'
          }
          void buildSnapshot().then((snapshot) => {
            void syncStatusBar(orca, snapshot.connection, nodeClient.isConnected())
            broadcastSnapshot(orca, snapshot)
          })
        },
        onInvoke: handleNodeInvoke
      },
      deps.WebSocketImpl
    )

    activeNodeForDeactivate?.dispose()
    activeNodeForDeactivate = nodeClient

    const syncNodeConnection = async (): Promise<void> => {
      const [settings, { view, token }, nodeDeviceToken] = await Promise.all([
        orca.settings.get(),
        readConfig(orca),
        orca.secrets.get(NODE_DEVICE_TOKEN_SECRET_KEY)
      ])
      const enabled = Boolean(settings.nodeEnabled)
      const godMode = asGodMode(settings.godMode)

      if (!enabled || godMode === 'off' || !view.serverUrl || view.protocol === 'openai-http') {
        if (nodeClient.isConnected()) {
          nodeClient.disconnect(true)
        }
        if (godMode === 'off') {
          nodeStatus = 'disabled'
        } else if (!enabled) {
          if (nodeStatus !== 'error' && nodeStatus !== 'pairing') {
            nodeStatus = 'disabled'
          }
        } else {
          nodeStatus = 'disconnected'
        }
        return
      }

      const deviceIdentity = await getOrCreateNodeDeviceIdentity(orca)
      try {
        await nodeClient.ensureConnected({
          wsUrl: deriveWsUrl(view.serverUrl),
          token,
          deviceToken: nodeDeviceToken,
          deviceIdentity,
          timeoutMs: Math.min(view.timeoutSeconds * 1000, 30_000)
        })
      } catch {
        // Error/pairing detail is surfaced through onStatus into snapshot.node.
      }
    }

    const gateway = new PersistentGatewayClient(
      {
        onHello: (info) => {
          void persistIssuedDeviceAuth(orca, info.issuedDeviceToken, info.issuedScopes)
        },
        onStatus: (state, detail) => {
          void readConfig(orca).then(async ({ view }) => {
            if (!view.serverUrl) return
            const prev = await readConnection(orca, view.serverUrl, state === 'connected')
            if (state === 'connected') {
              const next: ConnectionState = {
                ...prev,
                status: 'connected',
                activeProtocol: 'gateway-ws',
                liveConnected: true,
                checkedAt: Date.now()
              }
              await saveConnection(orca, next)
              broadcastSnapshot(orca, await buildSnapshot())
            } else if (state === 'disconnected' && prev.activeProtocol === 'gateway-ws') {
              const next: ConnectionState = {
                ...prev,
                liveConnected: false,
                ...(detail ? { detail } : {})
              }
              await saveConnection(orca, next)
              broadcastSnapshot(orca, await buildSnapshot())
            }
          })
        },
        onEvent: (frame: GatewayFrame) => {
          if (frame.type !== 'event') return
          if (frame.event !== 'chat' && frame.event !== 'chat.stream') return
          if (sendsInFlight > 0) return

          const payload = frame.payload ?? {}
          const runId = typeof payload.runId === 'string' ? payload.runId : ''
          if (runId && recentRuns.has(runId)) return

          const eventSession =
            typeof payload.sessionKey === 'string' && payload.sessionKey.trim()
              ? payload.sessionKey.trim()
              : activeSessionKey
          if (eventSession !== activeSessionKey) return

          const state = typeof payload.state === 'string' ? payload.state : ''
          const streamKey = runId || eventSession
          const messageObj =
            payload.message && typeof payload.message === 'object'
              ? (payload.message as Record<string, unknown>)
              : null
          const messageText = messageObj ? extractTextFromContent(messageObj.content) : ''

          let latest = externalStreams.get(streamKey) ?? ''
          if (messageText) {
            latest = messageText
          } else if (typeof payload.deltaText === 'string' && payload.deltaText.length > 0) {
            latest = payload.replace ? payload.deltaText : `${latest}${payload.deltaText}`
          } else if (typeof payload.delta === 'string' && payload.delta.length > 0) {
            latest += payload.delta
          } else if (typeof payload.text === 'string' && payload.text.length > 0) {
            latest = payload.text
          }

          if (state === 'delta' || (frame.event === 'chat.stream' && !state)) {
            if (latest) {
              externalStreams.set(streamKey, latest)
              orca.panels.post('clawca.stream', {
                messageId: `ext-${streamKey}`,
                text: latest,
                external: true
              })
            }
            return
          }

          if (state === 'final' || state === 'done' || state === 'error' || state === 'aborted') {
            if (runId) rememberRun(runId)
            const finalText = latest
            externalStreams.delete(streamKey)
            orca.panels.post('clawca.stream', {
              messageId: `ext-${streamKey}`,
              text: '',
              external: true
            })
            if (state === 'final' && finalText && runId && payload.sessionKey === eventSession &&
                (!messageObj?.role || messageObj.role === 'assistant')) {
              void handleAssistantGodCommands(finalText, eventSession, 0).catch(() => {})
            }
            if (!historyRefreshPending) {
              historyRefreshPending = true
              void syncCloudSessionsAndHistory()
                .catch(() => {})
                .finally(() => {
                  historyRefreshPending = false
                })
            }
          }
        }
      },
      deps.WebSocketImpl
    )

    activeGatewayForDeactivate?.dispose()
    activeGatewayForDeactivate = gateway

    const buildSnapshot = async (): Promise<ClawcaSnapshot> => {
      const { view } = await readConfig(orca)
      const [messages, sessions, workspace, history, team, node] = await Promise.all([
        readMessages(orca, view),
        readSessions(orca, view),
        readCurrentWorkspace(orca),
        readHistoryMeta(orca, view),
        readTeamState(orca),
        readNodeState()
      ])
      activeSessionKey = view.sessionKey
      const connection = await readConnection(orca, view.serverUrl, gateway.isConnected())
      return { config: view, connection, messages, sessions, workspace, history, team, node }
    }

    const broadcastSnapshot = (targetOrca: OrcaWorkerApi, snapshot: ClawcaSnapshot): void => {
      targetOrca.panels.post('clawca.stateChanged', snapshot)
    }

    const buildClientOptions = async (signal?: AbortSignal, overrideTimeoutMs?: number) => {
      const { view, token, deviceToken, deviceScopes } = await readConfig(orca)
      activeSessionKey = view.sessionKey
      const deviceIdentity = await getOrCreateDeviceIdentity(orca)
      const prevConnection = await readConnection(orca, view.serverUrl, gateway.isConnected())
      return {
        view,
        prevConnection,
        options: {
          serverUrl: view.serverUrl,
          token,
          deviceToken,
          deviceScopes,
          deviceIdentity,
          protocol: view.protocol,
          preferredProtocol: prevConnection.activeProtocol,
          sessionKey: view.sessionKey,
          model: view.model,
          timeoutMs: overrideTimeoutMs ?? view.timeoutSeconds * 1000,
          signal,
          fetchImpl: deps.fetchImpl,
          WebSocketImpl: deps.WebSocketImpl,
          persistentClient: gateway
        }
      }
    }

    const warmPersistentConnection = async (): Promise<void> => {
      const { view, options } = await buildClientOptions(undefined, 20_000)
      if (!view.serverUrl || view.protocol === 'openai-http') return
      if (!view.hasDeviceToken && !view.hasToken) return
      try {
        await gateway.ensureConnected(buildGatewayConfig(options))
      } catch {
        // Background warm-up is best-effort; explicit user actions surface errors.
      }
    }

    const syncCloudSessionsAndHistory = async (
      signal?: AbortSignal,
      targetSessionKey?: string
    ): Promise<ClawcaSnapshot> => {
      const { view, prevConnection, options } = await buildClientOptions(signal, 25_000)
      if (!view.serverUrl || view.protocol === 'openai-http') {
        return await buildSnapshot()
      }

      const activeKey = targetSessionKey?.trim() || view.sessionKey
      activeSessionKey = activeKey
      if (targetSessionKey && activeKey !== view.sessionKey) {
        await orca.settings.set('sessionKey', activeKey)
      }

      const scope = { ...view, sessionKey: activeKey }

      try {
        const listed = await listOpenClawSessions(options, 30)
        await persistIssuedDeviceAuth(orca, listed.issuedDeviceToken, listed.issuedScopes)
        await saveSessions(orca, view, listed.sessions)
      } catch {
        // Some gateway setups restrict sessions.list; still attempt chat.history.
      }

      try {
        const history = await loadOpenClawHistory(options, activeKey, HISTORY_PAGE_SIZE, 0)
        await persistIssuedDeviceAuth(orca, history.issuedDeviceToken, history.issuedScopes)
        const messages = await saveMessages(orca, scope, history.messages)
        await saveHistoryMeta(orca, scope, {
          hasMore: history.hasMore,
          nextOffset: history.nextOffset,
          totalMessages: history.totalMessages
        })
        if (prevConnection.status !== 'connected') {
          await saveConnection(orca, {
            status: 'connected',
            activeProtocol: 'gateway-ws',
            liveConnected: gateway.isConnected(),
            latencyMs: prevConnection.latencyMs,
            detail: `已同步云端历史（${messages.length} 条消息）`,
            checkedAt: Date.now()
          })
        }
      } catch {
        // Keep existing cached messages if history RPC is unavailable on this server.
      }

      const snapshot = await buildSnapshot()
      broadcastSnapshot(orca, snapshot)
      return snapshot
    }

    const runConnectionCheck = async (signal?: AbortSignal): Promise<ConnectionState> => {
      const { view, prevConnection, options } = await buildClientOptions(signal, 30_000)
      if (!view.serverUrl) {
        gateway.disconnect(true)
        const next = defaultConnection('')
        await saveConnection(orca, next)
        broadcastSnapshot(orca, await buildSnapshot())
        return next
      }

      try {
        const result = await pingOpenClaw(options)
        await persistIssuedDeviceAuth(orca, result.issuedDeviceToken, result.issuedScopes)
        const next: ConnectionState = {
          status: 'connected',
          activeProtocol: result.protocol,
          liveConnected: result.protocol === 'gateway-ws' && gateway.isConnected(),
          latencyMs: result.latencyMs,
          detail: result.detail,
          checkedAt: Date.now()
        }
        await saveConnection(orca, next)
        if (result.protocol === 'gateway-ws') {
          await syncCloudSessionsAndHistory(signal)
        } else {
          broadcastSnapshot(orca, await buildSnapshot())
        }
        return next
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        const next: ConnectionState = {
          status: 'error',
          activeProtocol: prevConnection.activeProtocol,
          liveConnected: false,
          latencyMs: null,
          detail: message,
          checkedAt: Date.now()
        }
        await saveConnection(orca, next)
        broadcastSnapshot(orca, await buildSnapshot())
        return next
      }
    }

    orca.panels.handle('clawca.state', async () => {
      const snapshot = await buildSnapshot()
      await syncStatusBar(orca, snapshot.connection, nodeClient.isConnected())
      return snapshot
    })

    orca.panels.handle('clawca.saveConfig', async (patch: ClawcaConfigPatch) => {
      gateway.disconnect(true)
      const previous = await readConfig(orca)
      if (typeof patch.serverUrl === 'string') {
        if (previous.view.serverUrl !== patch.serverUrl.trim()) {
          teamEpoch++
          nodeClient.disconnect(true)
          await Promise.all([
            orca.secrets.delete(TOKEN_SECRET_KEY),
            orca.secrets.delete(DEVICE_TOKEN_SECRET_KEY),
            orca.secrets.delete(NODE_DEVICE_TOKEN_SECRET_KEY),
            orca.storage.delete(DEVICE_SCOPES_STORAGE_KEY)
          ])
        }
        await orca.settings.set('serverUrl', patch.serverUrl.trim())
      }
      if (patch.protocol) {
        await orca.settings.set('protocol', asProtocol(patch.protocol))
      }
      if (typeof patch.sessionKey === 'string') {
        await orca.settings.set('sessionKey', patch.sessionKey.trim() || 'agent:main:main')
      }
      if (typeof patch.model === 'string') {
        await orca.settings.set('model', patch.model.trim() || 'openclaw:main')
      }
      if (typeof patch.timeoutSeconds === 'number') {
        await orca.settings.set('timeoutSeconds', asTimeoutSeconds(patch.timeoutSeconds))
      }
      if (typeof patch.token === 'string' && patch.token.trim().length > 0) {
        await orca.secrets.set(TOKEN_SECRET_KEY, patch.token.trim())
      }

      const { view } = await readConfig(orca)
      await saveConnection(orca, defaultConnection(view.serverUrl))
      await syncNodeConnection()
      const snapshot = await buildSnapshot()
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle('clawca.connectWithSetupCode', async ({ setupCode }, { signal }) => {
      gateway.disconnect(true)
      let decoded
      try {
        decoded = decodeSetupCode(setupCode)
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        const { view } = await readConfig(orca)
        const failed: ConnectionState = {
          status: 'error',
          activeProtocol: null,
          liveConnected: false,
          latencyMs: null,
          detail,
          checkedAt: Date.now()
        }
        await saveConnection(orca, failed)
        const snapshot: ClawcaSnapshot = {
          config: view,
          connection: failed,
          messages: await readMessages(orca, view),
          sessions: await readSessions(orca, view),
          workspace: await readCurrentWorkspace(orca),
          history: await readHistoryMeta(orca, view),
          team: await readTeamState(orca),
          node: await readNodeState()
        }
        broadcastSnapshot(orca, snapshot)
        return snapshot
      }

      const deviceIdentity = await getOrCreateDeviceIdentity(orca)
      const { view: currentView } = await readConfig(orca)
      const candidates = Array.from(new Set([decoded.url, ...(decoded.urls ?? [])]))

      let lastError: unknown = null
      for (const candidateUrl of candidates) {
        try {
          const result = await pingOpenClaw({
            serverUrl: candidateUrl,
            bootstrapToken: decoded.bootstrapToken,
            deviceIdentity,
            protocol: 'gateway-ws',
            sessionKey: currentView.sessionKey,
            model: currentView.model,
            timeoutMs: Math.min(currentView.timeoutSeconds * 1000, 30_000),
            signal,
            fetchImpl: deps.fetchImpl,
            WebSocketImpl: deps.WebSocketImpl
          })

          teamEpoch++
          if (currentView.serverUrl !== candidateUrl) {
            nodeClient.disconnect(true)
            await orca.secrets.delete(NODE_DEVICE_TOKEN_SECRET_KEY)
          }
          await orca.secrets.delete(DEVICE_TOKEN_SECRET_KEY)
          await orca.storage.delete(DEVICE_SCOPES_STORAGE_KEY)
          await orca.settings.set('serverUrl', candidateUrl)
          await orca.settings.set('protocol', 'gateway-ws')
          await orca.secrets.delete(TOKEN_SECRET_KEY)
          await persistIssuedDeviceAuth(orca, result.issuedDeviceToken, result.issuedScopes)

          const next: ConnectionState = {
            status: 'connected',
            activeProtocol: 'gateway-ws',
            liveConnected: false,
            latencyMs: result.latencyMs,
            detail: result.issuedDeviceToken
              ? `设置码配对成功（${candidateUrl}，${result.latencyMs}ms），设备凭据已加密保存`
              : result.detail,
            checkedAt: Date.now()
          }
          await saveConnection(orca, next)
          return await syncCloudSessionsAndHistory(signal)
        } catch (err) {
          lastError = err
          if (err instanceof OpenClawError && err.code === 'auth') {
            break
          }
        }
      }

      const detail = lastError instanceof Error ? lastError.message : String(lastError ?? '配对失败')
      const failed: ConnectionState = {
        status: 'error',
        activeProtocol: null,
        liveConnected: false,
        latencyMs: null,
        detail,
        checkedAt: Date.now()
      }
      await saveConnection(orca, failed)
      const snapshot = await buildSnapshot()
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle('clawca.clearToken', async () => {
      gateway.disconnect(true)
      const { view } = await readConfig(orca)
      await Promise.all([
        orca.secrets.delete(TOKEN_SECRET_KEY),
        orca.secrets.delete(DEVICE_TOKEN_SECRET_KEY),
        orca.storage.delete(DEVICE_SCOPES_STORAGE_KEY),
        orca.storage.delete(scopedKey(SESSIONS_KEY, view))
      ])
      await saveConnection(orca, defaultConnection(view.serverUrl))
      const snapshot = await buildSnapshot()
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle('clawca.testConnection', async (_input, { signal }) => {
      return await runConnectionCheck(signal)
    })

    orca.panels.handle('clawca.listSessions', async (_input, { signal }) => {
      const { view, options } = await buildClientOptions(signal, 20_000)
      if (!view.serverUrl || view.protocol === 'openai-http') {
        return await buildSnapshot()
      }
      const listed = await listOpenClawSessions(options, 30)
      await persistIssuedDeviceAuth(orca, listed.issuedDeviceToken, listed.issuedScopes)
      await saveSessions(orca, view, listed.sessions)
      const snapshot = await buildSnapshot()
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle('clawca.editSession', async ({ create, title, pinned }) => {
      const { view } = await readConfig(orca)
      if (!view.serverUrl) throw new Error('请先配置服务器')
      const agent = /^agent:([^:]+):/.exec(view.sessionKey)?.[1] || 'main'
      const key = create ? `agent:${agent}:${makeMessageId('clawca')}` : view.sessionKey
      const sessions = await readSessions(orca, view)
      const fallback = (id: string) => ({
        key: id, title: id === 'agent:main:main' ? '主会话' : id, updatedAt: Date.now()
      })
      const current = sessions.find(item => item.key === key) || fallback(key)
      const updates: OpenClawSessionSummary[] = []
      if (create && !sessions.some(item => item.key === view.sessionKey)) {
        updates.push(fallback(view.sessionKey))
      }
      updates.push({
        ...current,
        ...(typeof title === 'string' ? { localTitle: title.trim().slice(0, 60) } : {}),
        ...(typeof pinned === 'boolean' ? { pinned } : {}),
        updatedAt: Date.now()
      })
      const saved = await saveSessions(orca, view, updates)
      if (!saved.some(item => item.key === key)) throw new Error('会话列表已满，请先取消部分置顶')
      if (create) {
        activeSessionKey = key
        await orca.settings.set('sessionKey', key)
      }
      const snapshot = await buildSnapshot()
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle('clawca.selectSession', async ({ sessionKey }, { signal }) => {
      const targetKey = sessionKey.trim() || 'agent:main:main'
      const { view } = await readConfig(orca)
      const sessions = await readSessions(orca, view)
      if (!sessions.some(item => item.key === view.sessionKey)) {
        await saveSessions(orca, view, [{ key: view.sessionKey, title: view.sessionKey, updatedAt: Date.now() }])
      }
      activeSessionKey = targetKey
      await orca.settings.set('sessionKey', targetKey)
      return await syncCloudSessionsAndHistory(signal, targetKey)
    })

    orca.panels.handle('clawca.syncHistory', async (_input, { signal }) => {
      return await syncCloudSessionsAndHistory(signal)
    })

    orca.panels.handle('clawca.loadMoreHistory', async (_input, { signal }) => {
      const { view, options } = await buildClientOptions(signal, 25_000)
      const meta = await readHistoryMeta(orca, view)
      if (!view.serverUrl || view.protocol === 'openai-http' || !meta.hasMore || meta.nextOffset === null) {
        return await buildSnapshot()
      }
      const existing = await readMessages(orca, view)
      const page = await loadOpenClawHistory(options, view.sessionKey, HISTORY_PAGE_SIZE, meta.nextOffset)
      await persistIssuedDeviceAuth(orca, page.issuedDeviceToken, page.issuedScopes)
      const seenIds = new Set(existing.map((m) => m.id))
      const older = page.messages.filter((m) => !seenIds.has(m.id))
      await saveMessages(orca, view, [...older, ...existing])
      await saveHistoryMeta(orca, view, {
        hasMore: page.hasMore && page.nextOffset !== null && page.nextOffset > meta.nextOffset,
        nextOffset: page.nextOffset,
        totalMessages: page.totalMessages ?? meta.totalMessages
      })
      const snapshot = await buildSnapshot()
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    const sendInternalTurnToOpenClaw = async (
      text: string,
      targetSessionKey: string,
      autoDepth: number,
      signal?: AbortSignal
    ): Promise<void> => {
      const { view, options } = await buildClientOptions(signal)
      if (!view.serverUrl) return
      const epoch = teamEpoch
      const sessionOptions = { ...options, sessionKey: targetSessionKey || view.sessionKey }
      const existing = await readMessages(orca, sessionOptions)
      const replyId = makeMessageId('assistant')

      sendsInFlight++
      try {
        if (!(await teamEnabled(epoch))) return
        const result = await sendOpenClawChat(sessionOptions, existing, text, undefined, {
          onRunId: rememberRun,
          onDelta: (partialText) => {
            if (sessionOptions.sessionKey !== activeSessionKey) return
            orca.panels.post('clawca.stream', { messageId: replyId, text: partialText })
          }
        })
        await persistIssuedDeviceAuth(orca, result.issuedDeviceToken, result.issuedScopes)

        const latestMessages = await readMessages(orca, sessionOptions)
        const assistantMessage: ChatMessage = {
          id: replyId,
          role: 'assistant',
          content: result.text,
          createdAt: Date.now(),
          protocol: result.protocol,
          latencyMs: result.latencyMs
        }
        await saveMessages(orca, sessionOptions, [...latestMessages, assistantMessage])
        broadcastSnapshot(orca, await buildSnapshot())
        if (epoch === teamEpoch) await handleAssistantGodCommands(result.text, sessionOptions.sessionKey, autoDepth)
      } finally {
        sendsInFlight--
      }
    }

    const formatChatSubscriptionReport = (
      target: {
        terminalId: string
        agent: string
        projectName: string | null
        workspaceName: string | null
        title?: string | null
      },
      nextState: string,
      replyText: string
    ): string =>
      [
        '[Clawca 订阅智能体消息]',
        `- agentId：${target.terminalId}`,
        `- 类型：chat`,
        `- 智能体：${target.agent}`,
        target.title ? `- 会话标题：${target.title}` : null,
        target.projectName ? `- 项目：${target.projectName}` : null,
        target.workspaceName ? `- 工作区：${target.workspaceName}` : null,
        `- 最新状态：${nextState}`,
        replyText ? `- 最新回复：\n${replyText}` : '- 最新回复：（暂无新回复）'
      ]
        .filter(Boolean)
        .join('\n')

    const pollSubscribedChatAgents = async (): Promise<void> => {
      if (chatPollInFlight) return
      chatPollInFlight = true
      try {
        const epoch = teamEpoch
        if (!(await teamEnabled(epoch))) return
        const { view } = await readConfig(orca)
        if (!view.serverUrl) return
        const agents = await readManagedAgents(orca)
        const watchedChats = agents.filter(
          (item) =>
            item.serverUrl === view.serverUrl &&
            item.state !== 'closed' &&
            item.subscribed &&
            resolveAgentKind(item) === 'chat'
        )
        if (watchedChats.length === 0) return

        const liveAgents = await orcaCli.listAgents().catch(() => null)
        if (!liveAgents || !(await teamEnabled(epoch))) return

        const liveBySession = new Map(
          liveAgents.map((item) => [stripOrcaSessionPrefix(item.orcaSessionId), item])
        )
        const liveByPane = new Map(
          liveAgents
            .filter((item): item is typeof item & { paneKey: string } => Boolean(item.paneKey))
            .map((item) => [item.paneKey, item])
        )

        const reportsToSend: Array<{
          sessionKey: string
          report: string
          eventPayload: Record<string, unknown>
        }> = []
        let changed = false
        const currentAgents = await readManagedAgents(orca)
        const nextAgents = [...currentAgents]

        for (let i = 0; i < nextAgents.length; i++) {
          const item = nextAgents[i]!
          if (
            item.serverUrl !== view.serverUrl ||
            item.state === 'closed' ||
            !item.subscribed ||
            resolveAgentKind(item) !== 'chat'
          ) {
            continue
          }
          const live =
            (item.orcaSessionId
              ? liveBySession.get(stripOrcaSessionPrefix(item.orcaSessionId))
              : undefined) ??
            (item.paneKey ? liveByPane.get(item.paneKey) : undefined)
          if (!live) continue

          const prevState = item.state
          const nextState = live.state
          const liveUpdatedAt = live.updatedAt ?? Date.now()
          const watchHit = item.watchStates.includes(
            nextState as 'done' | 'blocked' | 'waiting'
          )
          const stateChanged = prevState !== nextState
          const updatedAtChanged = live.updatedAt !== null && live.updatedAt !== item.lastReportedStateAt

          let updatedRecord = item
          if (stateChanged || (live.title && live.title !== item.title)) {
            updatedRecord = {
              ...updatedRecord,
              state: nextState,
              title: live.title ?? updatedRecord.title,
              updatedAt: Date.now()
            }
            changed = true
          }

          if (watchHit && (stateChanged || updatedAtChanged)) {
            const readRes = await readChatAgentLatestReply(
              orcaCli,
              item.orcaSessionId || item.terminalId,
              live.lastAssistantMessage
            )
            if (!(await teamEnabled(epoch))) return
            const digest = digestReportText(readRes.replyText)
            const duplicateDigest = Boolean(digest && digest === item.lastReportedDigest)
            if (!duplicateDigest || stateChanged) {
              updatedRecord = {
                ...updatedRecord,
                state: nextState,
                updatedAt: Date.now(),
                lastReportedStateAt: liveUpdatedAt,
                lastReportedDigest: digest ?? item.lastReportedDigest ?? null
              }
              changed = true
              reportsToSend.push({
                sessionKey: item.sessionKey,
                report: formatChatSubscriptionReport(updatedRecord, nextState, readRes.replyText),
                eventPayload: {
                  agentId: updatedRecord.terminalId,
                  kind: 'chat',
                  agent: updatedRecord.agent,
                  title: updatedRecord.title ?? null,
                  projectName: updatedRecord.projectName,
                  workspaceName: updatedRecord.workspaceName,
                  state: nextState,
                  output: readRes.replyText,
                  serverUrl: updatedRecord.serverUrl,
                  sessionKey: updatedRecord.sessionKey,
                  sentAtMs: Date.now()
                }
              })
            } else if (live.updatedAt !== null && live.updatedAt !== item.lastReportedStateAt) {
              updatedRecord = {
                ...updatedRecord,
                lastReportedStateAt: liveUpdatedAt
              }
              changed = true
            }
          }

          nextAgents[i] = updatedRecord
        }

        if (changed) {
          await saveManagedAgents(orca, nextAgents)
          broadcastSnapshot(orca, await buildSnapshot())
        }

        for (const pending of reportsToSend) {
          if (!(await teamEnabled(epoch))) return
          emitNodeEvent('orca.agent.status', pending.eventPayload)
          await sendInternalTurnToOpenClaw(pending.report, pending.sessionKey, 0).catch(() => {})
        }
      } finally {
        chatPollInFlight = false
      }
    }

    const refreshChatWatcher = async (): Promise<void> => {
      const [settings, agents] = await Promise.all([
        orca.settings.get(),
        readManagedAgents(orca)
      ])
      const serverUrl = asString(settings.serverUrl, '').trim()
      const needPoll =
        Boolean(serverUrl) &&
        asGodMode(settings.godMode) !== 'off' &&
        agents.some(
          (item) =>
            item.serverUrl === serverUrl &&
            item.state !== 'closed' &&
            item.subscribed &&
            resolveAgentKind(item) === 'chat'
        )

      if (!needPoll) {
        if (activeChatWatchTimer) {
          clearInterval(activeChatWatchTimer)
          activeChatWatchTimer = null
        }
        return
      }

      if (!activeChatWatchTimer) {
        activeChatWatchTimer = setInterval(() => {
          void pollSubscribedChatAgents()
        }, chatPollIntervalMs)
      }
    }

    const executeCommandsAndReport = async (
      commands: readonly GodCommand[],
      targetSessionKey: string,
      autoDepth: number,
      signal?: AbortSignal
    ): Promise<void> => {
      const epoch = teamEpoch
      const results: Array<{ summary: string; result: Record<string, unknown> }> = []
      for (const cmd of commands) {
        if (!(await teamEnabled(epoch)) || signal?.aborted) return
        const summary = describeGodCommand(cmd)
        try {
          const res = await executeGodCommand(orca, cmd, targetSessionKey, orcaCli)
          results.push({ summary, result: res })
        } catch (err) {
          results.push({
            summary,
            result: {
              ok: false,
              action: cmd.action,
              error: err instanceof Error ? err.message : String(err)
            }
          })
        }
      }
      await refreshChatWatcher()
      broadcastSnapshot(orca, await buildSnapshot())
      if (!(await teamEnabled(epoch))) return
      const feedback = formatGodExecutionFeedback(results)
      await sendInternalTurnToOpenClaw(feedback, targetSessionKey, autoDepth + 1, signal)
    }

    const handleAssistantGodCommands = async (
      assistantText: string,
      targetSessionKey: string,
      autoDepth: number,
      signal?: AbortSignal
    ): Promise<void> => {
      const commands = parseGodCommands(assistantText)
      if (commands.length === 0) return

      const team = await readTeamState(orca)
      if (team.godMode === 'off') return

      if (team.godMode === 'approve') {
        await queuePendingGodCommands(orca, commands, targetSessionKey)
        broadcastSnapshot(orca, await buildSnapshot())
        return
      }

      if (autoDepth >= MAX_AUTO_GOD_CHAIN) {
        return
      }
      await executeCommandsAndReport(commands, targetSessionKey, autoDepth, signal)
    }

    orca.panels.handle('clawca.setGodMode', async ({ mode }: { mode: GodMode }) => {
      teamEpoch++
      await orca.settings.set('godMode', asGodMode(mode))
      if (mode === 'off') {
        await savePendingActions(orca, [])
        nodeClient.disconnect(true)
        nodeStatus = 'disabled'
        nodeDetail = '已处于紧急停止状态，Node 远程直控已暂停'
      } else {
        await syncNodeConnection()
      }
      await refreshChatWatcher()
      const snapshot = await buildSnapshot()
      await syncStatusBar(orca, snapshot.connection, nodeClient.isConnected())
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle(
      'clawca.approveAction',
      async ({ actionId }: { actionId: string }, { signal }) => {
        const pending = await readPendingActions(orca)
        const target = pending.find((item) => item.id === actionId)
        const current = await readTeamState(orca)
        if (current.godMode !== 'approve' || approving.has(actionId) || !target || !current.pendingActions.some(item => item.id === actionId)) {
          return await buildSnapshot()
        }
        approving.add(actionId)
        try {
          await savePendingActions(orca, pending.filter(item => item.id !== actionId))
        } finally {
          approving.delete(actionId)
        }
        broadcastSnapshot(orca, await buildSnapshot())

        let cmd: GodCommand | null = null
        try {
          cmd = JSON.parse(target.commandJson) as GodCommand
        } catch {
          cmd = null
        }
        if (cmd && (await readTeamState(orca)).godMode === 'approve') {
          await executeCommandsAndReport([cmd], target.sessionKey, 0, signal)
        }
        return await buildSnapshot()
      }
    )

    orca.panels.handle('clawca.rejectAction', async ({ actionId }: { actionId: string }) => {
      const pending = await readPendingActions(orca)
      await savePendingActions(
        orca,
        pending.filter((item) => item.id !== actionId)
      )
      const snapshot = await buildSnapshot()
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle(
      'clawca.toggleAgentSubscription',
      async ({ terminalId, subscribed }: { terminalId: string; subscribed: boolean }) => {
        const { view } = await readConfig(orca)
        await executeGodCommand(
          orca,
          subscribed
            ? { action: 'subscribe_agent', terminalId }
            : { action: 'unsubscribe_agent', terminalId },
          view.sessionKey,
          orcaCli
        )
        await refreshChatWatcher()
        const snapshot = await buildSnapshot()
        broadcastSnapshot(orca, snapshot)
        return snapshot
      }
    )

    orca.panels.handle('clawca.closeAgent', async ({ terminalId }: { terminalId: string }) => {
      const { view } = await readConfig(orca)
      await executeGodCommand(orca, { action: 'close_agent', terminalId }, view.sessionKey, orcaCli)
      await refreshChatWatcher()
      const snapshot = await buildSnapshot()
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle('clawca.discoverAgents', async () => {
      return await discoverLocalAgents(orca, orcaCli)
    })

    orca.panels.handle(
      'clawca.adoptAgent',
      async ({ agentId, subscribe }: { agentId: string; subscribe?: boolean }) => {
        const { view } = await readConfig(orca)
        await adoptManagedAgent(orca, orcaCli, agentId, view.sessionKey, Boolean(subscribe))
        await refreshChatWatcher()
        const snapshot = await buildSnapshot()
        broadcastSnapshot(orca, snapshot)
        return snapshot
      }
    )

    orca.panels.handle('clawca.unadoptAgent', async ({ agentId }: { agentId: string }) => {
      const { view } = await readConfig(orca)
      await unadoptManagedAgent(orca, agentId, view.sessionKey)
      await refreshChatWatcher()
      const snapshot = await buildSnapshot()
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle(
      'clawca.sendToAgent',
      async ({ agentId, prompt, now }: { agentId: string; prompt: string; now?: boolean }) => {
        const { view } = await readConfig(orca)
        const agents = await readManagedAgents(orca)
        const target = agents.find(
          (item) =>
            item.serverUrl === view.serverUrl &&
            item.sessionKey === view.sessionKey &&
            item.state !== 'closed' &&
            matchesAgentTarget(item, agentId)
        )
        if (!target) {
          throw new Error('只能向本会话已创建或已授权接管的活跃智能体发送消息')
        }
        const res = await sendFollowUpToManagedAgent(orca, orcaCli, target, prompt, Boolean(now))
        const snapshot = await buildSnapshot()
        broadcastSnapshot(orca, snapshot)
        return {
          ok: true,
          detail: typeof res.detail === 'string' ? res.detail : '已发送指令',
          snapshot
        }
      }
    )

    orca.panels.handle('clawca.setNodeEnabled', async ({ enabled }: { enabled: boolean }) => {
      await orca.settings.set('nodeEnabled', Boolean(enabled))
      if (!enabled) {
        nodeClient.disconnect(true)
        nodeStatus = 'disabled'
        nodeDetail = '已关闭 OpenClaw Node 远程直控'
      } else {
        await syncNodeConnection()
      }
      const snapshot = await buildSnapshot()
      await syncStatusBar(orca, snapshot.connection, nodeClient.isConnected())
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle(
      'clawca.pairNodeWithSetupCode',
      async ({ setupCode }: { setupCode: string }, { signal }) => {
        let decoded
        try {
          decoded = decodeSetupCode(setupCode)
        } catch (err) {
          nodeStatus = 'error'
          nodeDetail = err instanceof Error ? err.message : String(err)
          const snapshot = await buildSnapshot()
          broadcastSnapshot(orca, snapshot)
          return snapshot
        }

        const deviceIdentity = await getOrCreateNodeDeviceIdentity(orca)
        const { view } = await readConfig(orca)
        const candidates = Array.from(new Set([decoded.url, ...(decoded.urls ?? [])]))
        if (view.serverUrl) {
          const currentWs = deriveWsUrl(view.serverUrl)
          if (!candidates.some((u) => deriveWsUrl(u) === currentWs)) {
            nodeStatus = 'error'
            nodeDetail = '设置码地址与当前 OpenClaw 服务器不一致，请先在「配置」切换到同一服务器'
            const snapshot = await buildSnapshot()
            broadcastSnapshot(orca, snapshot)
            return snapshot
          }
        }

        nodeClient.disconnect(true)
        let lastError: unknown = null
        for (const candidateUrl of candidates) {
          try {
            const info = await nodeClient.ensureConnected(
              {
                wsUrl: deriveWsUrl(candidateUrl),
                bootstrapToken: decoded.bootstrapToken,
                deviceIdentity,
                timeoutMs: Math.min(view.timeoutSeconds * 1000, 30_000)
              },
              signal
            )
            if (info.issuedDeviceToken) {
              await orca.secrets.set(NODE_DEVICE_TOKEN_SECRET_KEY, info.issuedDeviceToken)
            }
            if (!view.serverUrl) {
              await orca.settings.set('serverUrl', candidateUrl)
              await orca.settings.set('protocol', 'gateway-ws')
            }
            await orca.settings.set('nodeEnabled', true)
            nodeStatus = 'connected'
            nodeDetail = info.issuedDeviceToken
              ? `Node 设置码配对成功（${candidateUrl}，${info.latencyMs}ms），设备凭据已加密保存`
              : `Node 已连接（${candidateUrl}，${info.latencyMs}ms）`
            if (info.issuedDeviceToken) {
              nodeClient.disconnect(false)
              await nodeClient.ensureConnected(
                {
                  wsUrl: deriveWsUrl(candidateUrl),
                  deviceToken: info.issuedDeviceToken,
                  deviceIdentity,
                  timeoutMs: Math.min(view.timeoutSeconds * 1000, 30_000)
                },
                signal
              )
            }
            const snapshot = await buildSnapshot()
            await syncStatusBar(orca, snapshot.connection, nodeClient.isConnected())
            broadcastSnapshot(orca, snapshot)
            return snapshot
          } catch (err) {
            lastError = err
          }
        }

        nodeStatus = 'error'
        nodeDetail = lastError instanceof Error ? lastError.message : String(lastError ?? 'Node 配对失败')
        const snapshot = await buildSnapshot()
        broadcastSnapshot(orca, snapshot)
        return snapshot
      }
    )

    orca.panels.handle('clawca.clearNodeToken', async () => {
      nodeClient.disconnect(true)
      await orca.secrets.delete(NODE_DEVICE_TOKEN_SECRET_KEY)
      nodeStatus = 'disconnected'
      nodeDetail = '已清除 Node 设备凭据'
      const snapshot = await buildSnapshot()
      await syncStatusBar(orca, snapshot.connection, false)
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle('clawca.reconnectNode', async () => {
      nodeClient.disconnect(true)
      await syncNodeConnection()
      const snapshot = await buildSnapshot()
      await syncStatusBar(orca, snapshot.connection, nodeClient.isConnected())
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle('clawca.listAutomations', async () => {
      return await listOrcaAutomations(orca)
    })

    orca.panels.handle(
      'clawca.toggleAutomation',
      async ({ automationId, enabled }: { automationId: string; enabled: boolean }) => {
        if (!orca.host.has('automation.update')) {
          return {
            ok: false,
            reason: 'unavailable',
            automations: (await listOrcaAutomations(orca)).automations
          }
        }
        const res = await orca.host.call('automation.update', { automationId, enabled })
        const { automations } = await listOrcaAutomations(orca)
        return {
          ok: Boolean(res.updated),
          ...(res.reason ? { reason: res.reason } : {}),
          automations
        }
      }
    )

    orca.panels.handle(
      'clawca.deleteAutomation',
      async ({ automationId }: { automationId: string }) => {
        if (!orca.host.has('automation.delete')) {
          return {
            ok: false,
            reason: 'unavailable',
            automations: (await listOrcaAutomations(orca)).automations
          }
        }
        const res = await orca.host.call('automation.delete', { automationId })
        const { automations } = await listOrcaAutomations(orca)
        return {
          ok: Boolean(res.deleted),
          ...(res.reason ? { reason: res.reason } : {}),
          automations
        }
      }
    )

    orca.panels.handle('clawca.exportSkill', async () => {
      return {
        fileName: 'SKILL.md',
        content: buildOpenClawSkillMarkdown()
      }
    })

    orca.panels.handle('clawca.syncTeamProtocol', async (_input, { signal }) => {
      const { view } = await readConfig(orca)
      if (!view.serverUrl) return await buildSnapshot()
      const brief = await buildTeamBriefText(orca)
      await sendInternalTurnToOpenClaw(brief, view.sessionKey, 0, signal)
      return await buildSnapshot()
    })

    orca.panels.handle('clawca.refreshWorkspace', async () => {
      const workspace = await readCurrentWorkspace(orca)
      const snapshot = await buildSnapshot()
      broadcastSnapshot(orca, snapshot)
      return workspace
    })

    orca.panels.handle('clawca.abortChat', async (_input, { signal }) => {
      const { view, options } = await buildClientOptions(signal, 10_000)
      if (!view.serverUrl || view.protocol === 'openai-http') {
        return { ok: false }
      }
      try {
        await abortOpenClawChat(options, view.sessionKey)
        return { ok: true }
      } catch {
        return { ok: false }
      }
    })

    // Order reads after previous saves even when a user rapidly switches back.
    let draftQueue = Promise.resolve()
    orca.panels.handle('clawca.draft', (input) => {
      const result = draftQueue.then(async () => {
        const key = scopedKey('chat.draft', input)
        if (input.text === undefined) return { text: (await orca.secrets.get(key)) || '' }
        if (input.text) await orca.secrets.set(key, input.text)
        else await orca.secrets.delete(key)
        return { text: input.text }
      })
      draftQueue = result.then(() => {}, () => {})
      return result
    })

    orca.panels.handle('clawca.clearChat', async () => {
      const { view } = await readConfig(orca)
      await Promise.all([saveMessages(orca, view, []), saveHistoryMeta(orca, view, DEFAULT_HISTORY_META)])
      const snapshot = await buildSnapshot()
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle(
      'clawca.sendMessage',
      async (
        {
          text,
          attachments,
          includeWorkspaceContext,
          includeTerminalOutput,
          terminalId
        }: {
          text: string
          attachments?: ChatAttachmentInput[]
          includeWorkspaceContext?: boolean
          includeTerminalOutput?: boolean
          terminalId?: string
        },
        { signal }
      ) => {
        const epoch = teamEpoch
        const cleanText = text.trim()
        const attachmentList = Array.isArray(attachments) ? attachments : []
        const { view, prevConnection, options } = await buildClientOptions(signal)
        const [existing, sessions, workspace, history, team, node] = await Promise.all([
          readMessages(orca, view),
          readSessions(orca, view),
          readCurrentWorkspace(orca),
          readHistoryMeta(orca, view),
          readTeamState(orca),
          readNodeState()
        ])

        const terminalTail = includeTerminalOutput
          ? await readTerminalTail(orca, workspace, terminalId)
          : null

        if (!cleanText && attachmentList.length === 0 && !terminalTail) {
          return await buildSnapshot()
        }

        const attachWorkspace = Boolean(includeWorkspaceContext && workspace)
        const outgoingText =
          attachWorkspace || terminalTail
            ? formatWorkspaceContextPrefix(
                attachWorkspace ? workspace : null,
                terminalTail,
                cleanText
              )
            : cleanText
        const attachmentMeta = toAttachmentMeta(attachmentList)
        const userMessage: ChatMessage = {
          id: makeMessageId('user'),
          role: 'user',
          content: cleanText,
          createdAt: Date.now(),
          ...(attachmentMeta.length > 0 ? { attachments: attachmentMeta } : {}),
          ...(attachWorkspace && workspace ? { workspaceContext: toWorkspaceMeta(workspace) } : {}),
          ...(terminalTail ? { terminalOutput: toTerminalMeta(terminalTail) } : {})
        }
        const withUser = await saveMessages(orca, view, [...existing, userMessage])
        broadcastSnapshot(orca, {
          config: view,
          connection: prevConnection,
          messages: withUser,
          sessions,
          workspace,
          history,
          team,
          node
        })

        const replyId = makeMessageId('assistant')
        sendsInFlight++

        try {
          const result = await sendOpenClawChat(options, existing, outgoingText, attachmentList, {
            onRunId: rememberRun,
            onDelta: (partialText) => {
              if (view.sessionKey !== activeSessionKey) return
              orca.panels.post('clawca.stream', { messageId: replyId, text: partialText })
            }
          })

          await persistIssuedDeviceAuth(orca, result.issuedDeviceToken, result.issuedScopes)

          const assistantMessage: ChatMessage = {
            id: replyId,
            role: 'assistant',
            content: result.text,
            createdAt: Date.now(),
            protocol: result.protocol,
            latencyMs: result.latencyMs
          }
          await saveMessages(orca, view, [...await readMessages(orca, view), assistantMessage])
          const nextConnection: ConnectionState = {
            status: 'connected',
            activeProtocol: result.protocol,
            liveConnected: result.protocol === 'gateway-ws' && gateway.isConnected(),
            latencyMs: result.latencyMs,
            detail:
              result.protocol === 'gateway-ws'
                ? `Gateway 长连接在线（${result.latencyMs}ms）`
                : `OpenAI HTTP 在线（${result.latencyMs}ms）`,
            checkedAt: Date.now()
          }
          await saveConnection(orca, nextConnection)
          broadcastSnapshot(orca, await buildSnapshot())
          if (epoch === teamEpoch) {
            try {
              await handleAssistantGodCommands(result.text, view.sessionKey, 0, signal)
            } catch (err) {
              // The user turn succeeded. Never offer to repeat it on a reporting failure.
              const detail = err instanceof Error ? err.message : String(err)
              const latest = await readMessages(orca, view)
              await saveMessages(orca, view, [...latest, {
                id: makeMessageId('assistant'), role: 'assistant', createdAt: Date.now(), error: true,
                content: '消息已送达，军团操作或回传失败。请核对执行记录。' + detail
              }])
            }
          }
          const snapshot = await buildSnapshot()
          broadcastSnapshot(orca, snapshot)
          return snapshot
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err)
          const isConfig = err instanceof OpenClawError && err.code === 'config'
          const errorMessage: ChatMessage = {
            id: replyId,
            role: 'assistant',
            content: detail,
            createdAt: Date.now(),
            error: true
          }
          const current = await readMessages(orca, view)
          const failed = current.map(item => item.id === userMessage.id ? { ...item, failedSend: true } : item)
          await saveMessages(orca, view, [...failed, errorMessage])
          const nextConnection: ConnectionState = {
            status: isConfig ? 'unconfigured' : 'error',
            activeProtocol: (prevConnection.activeProtocol ?? null) as ActiveProtocol,
            liveConnected: gateway.isConnected(),
            latencyMs: null,
            detail,
            checkedAt: Date.now()
          }
          await saveConnection(orca, nextConnection)
          const snapshot = await buildSnapshot()
          broadcastSnapshot(orca, snapshot)
          return snapshot
        } finally {
          sendsInFlight--
        }
      }
    )

    orca.events.on('workspace.changed', () => {
      void buildSnapshot().then((snapshot) => {
        broadcastSnapshot(orca, snapshot)
      })
    })

    orca.events.on('agent.status.changed', (event) => {
      void (async () => {
        const epoch = teamEpoch
        const agents = await readManagedAgents(orca)
        const { view } = await readConfig(orca)
        const workspaceId = event.workspaceListId || event.workspaceId

        const matched = agents.filter((item) => {
          if (item.state === 'closed' || item.serverUrl !== view.serverUrl) return false
          if (resolveAgentKind(item) === 'chat') {
            const byPane = Boolean(event.paneKey && item.paneKey && item.paneKey === event.paneKey)
            const bySession = Boolean(
              event.sessionId &&
                item.orcaSessionId &&
                stripOrcaSessionPrefix(item.orcaSessionId) === stripOrcaSessionPrefix(event.sessionId)
            )
            return byPane || bySession
          }
          return Boolean(
            event.terminalId &&
              item.terminalId === event.terminalId &&
              workspaceId === item.workspaceId
          )
        })
        if (matched.length === 0) return

        const nextState = event.state
        const reportsToSend: Array<{
          sessionKey: string
          report: string
          eventPayload: Record<string, unknown>
        }> = []
        let updated = agents

        for (const target of matched) {
          const isChat = resolveAgentKind(target) === 'chat'
          const shouldNotify =
            target.subscribed &&
            (await teamEnabled(epoch)) &&
            target.watchStates.includes(nextState as 'done' | 'blocked' | 'waiting') &&
            target.lastReportedStateAt !== event.receivedAt

          let chatReplyText = ''
          let chatDigest: string | null = target.lastReportedDigest ?? null
          let skipDuplicateChat = false

          if (isChat && shouldNotify) {
            const readRes = await readChatAgentLatestReply(
              orcaCli,
              target.orcaSessionId || target.terminalId,
              null
            )
            if (!(await teamEnabled(epoch))) return
            chatReplyText = readRes.replyText
            const nextDigest = digestReportText(chatReplyText)
            if (nextDigest && nextDigest === target.lastReportedDigest && target.state === nextState) {
              skipDuplicateChat = true
            } else if (nextDigest) {
              chatDigest = nextDigest
            }
          }

          const willReport = shouldNotify && !skipDuplicateChat
          updated = updated.map((item) =>
            item.terminalId === target.terminalId &&
            item.serverUrl === target.serverUrl &&
            item.sessionKey === target.sessionKey
              ? {
                  ...item,
                  state: nextState,
                  updatedAt: Date.now(),
                  ...(willReport
                    ? {
                        lastReportedStateAt: event.receivedAt,
                        ...(isChat ? { lastReportedDigest: chatDigest } : {})
                      }
                    : {})
                }
              : item
          )

          if (willReport && (await teamEnabled(epoch))) {
            if (isChat) {
              reportsToSend.push({
                sessionKey: target.sessionKey,
                report: formatChatSubscriptionReport(target, nextState, chatReplyText),
                eventPayload: {
                  agentId: target.terminalId,
                  kind: 'chat',
                  agent: target.agent,
                  title: target.title ?? null,
                  projectName: target.projectName,
                  workspaceName: target.workspaceName,
                  state: nextState,
                  output: chatReplyText,
                  serverUrl: target.serverUrl,
                  sessionKey: target.sessionKey,
                  sentAtMs: Date.now()
                }
              })
            } else {
              const tail = await readTerminalOutputById(orca, target.terminalId, 45)
              const report = [
                '[Clawca 订阅智能体消息]',
                `- terminalId：${target.terminalId}`,
                `- 智能体：${target.agent}`,
                target.projectName ? `- 项目：${target.projectName}` : null,
                target.workspaceName ? `- 工作区：${target.workspaceName}` : null,
                `- 最新状态：${nextState}`,
                tail.output
                  ? `- 终端最后 ${tail.lineCount} 行输出：\n\`\`\`text\n${tail.output}\n\`\`\``
                  : '- 终端输出：（无新输出）'
              ]
                .filter(Boolean)
                .join('\n')
              reportsToSend.push({
                sessionKey: target.sessionKey,
                report,
                eventPayload: {
                  agentId: target.terminalId,
                  kind: 'terminal',
                  agent: target.agent,
                  title: target.title ?? null,
                  projectName: target.projectName,
                  workspaceName: target.workspaceName,
                  state: nextState,
                  output: tail.output,
                  lineCount: tail.lineCount,
                  serverUrl: target.serverUrl,
                  sessionKey: target.sessionKey,
                  sentAtMs: Date.now()
                }
              })
            }
          }
        }

        await saveManagedAgents(orca, updated)
        broadcastSnapshot(orca, await buildSnapshot())

        for (const pending of reportsToSend) {
          if (!(await teamEnabled(epoch))) return
          emitNodeEvent('orca.agent.status', pending.eventPayload)
          await sendInternalTurnToOpenClaw(pending.report, pending.sessionKey, 0).catch(() => {})
        }
      })()
    })

    orca.commands.register('clawca.ping', async () => {
      const state = await runConnectionCheck()
      return state.detail
    })

    orca.settings.onDidChange(() => {
      void refreshChatWatcher()
      void syncNodeConnection()
      void buildSnapshot().then((snapshot) => {
        void syncStatusBar(orca, snapshot.connection, nodeClient.isConnected())
        broadcastSnapshot(orca, snapshot)
      })
    })

    void buildSnapshot().then((snapshot) => {
      void syncStatusBar(orca, snapshot.connection, nodeClient.isConnected())
      void warmPersistentConnection()
      void syncNodeConnection()
      void refreshChatWatcher()
    })
  }
}

export default createWorkerActivator()
