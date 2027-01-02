// Shared panel <-> worker contract and domain types for Clawca.

export const CLAWCA_VERSION = '1.3.0'

export type OpenClawProtocol = 'auto' | 'gateway-ws' | 'openai-http'
export type ActiveProtocol = 'gateway-ws' | 'openai-http' | null
export type GodMode = 'off' | 'approve' | 'auto'
export type AgentWatchState = 'done' | 'blocked' | 'waiting'
export type ManagedAgentState = 'working' | 'blocked' | 'waiting' | 'done' | 'closed'

export type ManagedAgentKind = 'terminal' | 'chat'

export type ManagedAgentRecord = {
  /** Canonical agent identifier: terminalId for terminal agents, or `orca_session_id:<id>` for chat agents. */
  terminalId: string
  kind?: ManagedAgentKind
  adopted?: boolean
  orcaSessionId?: string | null
  paneKey?: string | null
  title?: string | null
  workspaceId: string | null
  projectId: string | null
  projectName: string | null
  workspaceName: string | null
  agent: string
  promptPreview: string
  state: ManagedAgentState
  subscribed: boolean
  watchStates: AgentWatchState[]
  serverUrl: string
  sessionKey: string
  createdAt: number
  updatedAt: number
  /** Rotates on every change of subscription or ownership. */
  grantId?: string
  lastReportedStateAt?: number | null
  lastReportedDigest?: string | null
}

export type DiscoverableAgent = {
  agentId: string
  kind: ManagedAgentKind
  agent: string
  state: Exclude<ManagedAgentState, 'closed'>
  title: string | null
  projectName: string | null
  workspaceName: string | null
  workspaceId: string | null
  orcaSessionId: string | null
  paneKey: string | null
  terminalId: string | null
  preview: string | null
  updatedAt: number | null
  alreadyManaged: boolean
}

export type PendingGodAction = {
  id: string
  action: string
  summary: string
  commandJson: string
  serverUrl: string
  sessionKey: string
  createdAt: number
}

export type TeamState = {
  godMode: GodMode
  agents: ManagedAgentRecord[]
  pendingActions: PendingGodAction[]
}

export type NodeConnectionStatus = 'disabled' | 'disconnected' | 'connecting' | 'connected' | 'pairing' | 'error'

export type NodeInvokeLogEntry = {
  id: string
  command: string
  status: 'ok' | 'approval_required' | 'error'
  summary: string
  at: number
}

export type NodeState = {
  enabled: boolean
  status: NodeConnectionStatus
  detail: string
  nodeDeviceIdShort: string | null
  hasNodeDeviceToken: boolean
  commands: string[]
  recentInvokes: NodeInvokeLogEntry[]
  eventsSentCount: number
  lastEventSentAt: number | null
}

export type OrcaAutomationSummary = {
  id: string
  name: string
  agent: string
  promptPreview: string
  projectId: string | null
  workspaceId: string | null
  schedule: string | null
  timezone: string
  enabled: boolean
  nextRunAt: number | null
  lastRunAt: number | null
  createdByThisPlugin: boolean
}

export type ClawcaConfigView = {
  serverUrl: string
  protocol: OpenClawProtocol
  sessionKey: string
  model: string
  timeoutSeconds: number
  hasToken: boolean
  hasDeviceToken: boolean
  deviceIdShort: string | null
}

export type ClawcaConfigPatch = {
  serverUrl?: string
  protocol?: OpenClawProtocol
  sessionKey?: string
  model?: string
  timeoutSeconds?: number
  /** Omit or pass undefined to keep the existing token; pass a non-empty string to update it. */
  token?: string
}

export type ConnectionState = {
  status: 'unconfigured' | 'idle' | 'connected' | 'error'
  activeProtocol: ActiveProtocol
  liveConnected?: boolean
  latencyMs: number | null
  detail: string
  checkedAt: number | null
}

export type ClawcaDiagnostic = {
  id: string
  code: string
  message: string
  severity: 'warning' | 'error'
  retryable?: boolean
  at: number
}

export type ChatAttachmentInput = {
  fileName: string
  mimeType: string
  contentBase64: string
  sizeBytes: number
  origin: 'paste' | 'file'
  width?: number
  height?: number
}

export type ChatAttachmentMeta = {
  fileName: string
  mimeType: string
  sizeBytes: number
  isImage: boolean
}

export type OrcaTerminalSummary = {
  id: string
  title: string
}

export type OrcaWorkspaceContext = {
  workspaceId: string | null
  project: string | null
  displayName: string
  branch: string | null
  path: string | null
  hostId: string | null
  terminalTitles: string[]
  terminals: OrcaTerminalSummary[]
}

export type ChatWorkspaceMeta = {
  project: string | null
  displayName: string
  branch: string | null
}

export type ChatTerminalMeta = {
  title: string
  lineCount: number
}

export type HistoryMeta = {
  revision?: string
  hasMore: boolean
  nextOffset: number | null
  totalMessages: number | null
}

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  protocol?: Exclude<ActiveProtocol, null>
  attachments?: ChatAttachmentMeta[]
  workspaceContext?: ChatWorkspaceMeta
  terminalOutput?: ChatTerminalMeta
  error?: boolean
  failedSend?: boolean
  latencyMs?: number
}

export type OpenClawThinkingOption = {
  id: string
  label: string
}

export type OpenClawModelOption = {
  /** Canonical model identifier suitable for sessions.patch (e.g. `anthropic/claude-sonnet-4`). */
  id: string
  name: string
  provider: string
  alias?: string
  available?: boolean
  reasoning?: boolean
  thinkingLevels?: OpenClawThinkingOption[]
  thinkingDefault?: string
}

export type SessionRuntimeOptions = {
  model: string | null
  thinkingLevel: string | null
}

export type ActiveSendState = {
  active: boolean
  serverUrl: string
  sessionKey: string
  userMessageId?: string
  startedAt: number
}

export type CommandTemplate = {
  id: string
  title: string
  prompt: string
  autoSend?: boolean
  createdAt: number
}

export type BatchWorkspaceOption = {
  projectId: string
  projectName: string
  workspaceId: string
  workspaceName: string
  branch: string | null
}

export type BatchTaskItem = {
  projectId: string
  projectName: string
  workspaceId: string
  workspaceName: string
  agent: string
  terminalId: string | null
  status: 'launched' | 'failed'
  error?: string
}

export type BatchTaskRun = {
  id: string
  prompt: string
  agent: string
  newWorktree: boolean
  subscribe: boolean
  createdAt: number
  items: BatchTaskItem[]
}

export type OpenClawSessionSummary = {
  key: string
  title: string
  updatedAt: number | null
  preview?: string
  pinned?: boolean
  localTitle?: string
  model?: string | null
  thinkingLevel?: string | null
}

export type ClawcaSnapshot = {
  version?: string
  config: ClawcaConfigView
  connection: ConnectionState
  messages: ChatMessage[]
  sessions: OpenClawSessionSummary[]
  workspace: OrcaWorkspaceContext | null
  history: HistoryMeta
  team: TeamState
  node: NodeState
  models?: OpenClawModelOption[]
  sessionOptions?: SessionRuntimeOptions
  sending?: ActiveSendState | null
  templates?: CommandTemplate[]
  batchRuns?: BatchTaskRun[]
  diagnostics?: ClawcaDiagnostic[]
}

declare module 'orca' {
  interface PluginRequests {
    'clawca.state': { output: ClawcaSnapshot }
    'clawca.saveConfig': { input: ClawcaConfigPatch; output: ClawcaSnapshot }
    'clawca.connectWithSetupCode': { input: { setupCode: string }; output: ClawcaSnapshot }
    'clawca.clearToken': { output: ClawcaSnapshot }
    'clawca.testConnection': { output: ConnectionState }
    'clawca.listSessions': { output: ClawcaSnapshot }
    'clawca.editSession': {
      input: { create?: boolean; title?: string; pinned?: boolean }
      output: ClawcaSnapshot
    }
    'clawca.selectSession': { input: { sessionKey: string }; output: ClawcaSnapshot }
    'clawca.syncHistory': { output: ClawcaSnapshot }
    'clawca.loadMoreHistory': {
      input: { serverUrl: string; sessionKey: string; offset: number }
      output: { messages: ChatMessage[]; history: HistoryMeta }
    }
    'clawca.refreshWorkspace': { output: OrcaWorkspaceContext | null }
    'clawca.setGodMode': { input: { mode: GodMode }; output: ClawcaSnapshot }
    'clawca.approveAction': { input: { actionId: string }; output: ClawcaSnapshot }
    'clawca.rejectAction': { input: { actionId: string }; output: ClawcaSnapshot }
    'clawca.toggleAgentSubscription': {
      input: { terminalId: string; subscribed: boolean }
      output: ClawcaSnapshot
    }
    'clawca.closeAgent': { input: { terminalId: string }; output: ClawcaSnapshot }
    'clawca.discoverAgents': { output: { agents: DiscoverableAgent[]; error?: string } }
    'clawca.adoptAgent': {
      input: { agentId: string; subscribe?: boolean }
      output: ClawcaSnapshot
    }
    'clawca.unadoptAgent': { input: { agentId: string }; output: ClawcaSnapshot }
    'clawca.sendToAgent': {
      input: { agentId: string; prompt: string; now?: boolean }
      output: { ok: boolean; detail: string; snapshot: ClawcaSnapshot }
    }
    'clawca.setNodeEnabled': { input: { enabled: boolean }; output: ClawcaSnapshot }
    'clawca.pairNodeWithSetupCode': { input: { setupCode: string }; output: ClawcaSnapshot }
    'clawca.clearNodeToken': { output: ClawcaSnapshot }
    'clawca.reconnectNode': { output: ClawcaSnapshot }
    'clawca.listAutomations': { output: { automations: OrcaAutomationSummary[]; supported: boolean } }
    'clawca.toggleAutomation': {
      input: { automationId: string; enabled: boolean }
      output: { ok: boolean; reason?: string; automations: OrcaAutomationSummary[] }
    }
    'clawca.deleteAutomation': {
      input: { automationId: string }
      output: { ok: boolean; reason?: string; automations: OrcaAutomationSummary[] }
    }
    'clawca.exportSkill': { output: { fileName: string; content: string; setupPrompt: string } }
    'clawca.copyText': { input: { text: string }; output: { ok: boolean } }
    'clawca.syncTeamProtocol': { output: ClawcaSnapshot }
    'clawca.listModels': {
      input?: { refresh?: boolean }
      output: { models: OpenClawModelOption[]; snapshot: ClawcaSnapshot }
    }
    'clawca.setSessionOptions': {
      input: { model?: string | null; thinkingLevel?: string | null }
      output: { ok: boolean; warning?: string; snapshot: ClawcaSnapshot }
    }
    'clawca.saveTemplates': {
      input: { templates: CommandTemplate[] }
      output: ClawcaSnapshot
    }
    'clawca.listWorkspaces': {
      output: { workspaces: BatchWorkspaceOption[] }
    }
    'clawca.dispatchBatchTask': {
      input: {
        workspaceIds: string[]
        agent: string
        prompt: string
        newWorktree?: boolean
        subscribe?: boolean
      }
      output: { run: BatchTaskRun; snapshot: ClawcaSnapshot }
    }
    'clawca.sendMessage': {
      input: {
        text: string
        attachments?: ChatAttachmentInput[]
        includeWorkspaceContext?: boolean
        includeTerminalOutput?: boolean
        terminalId?: string
        /** When true, worker persists the user turn and runs the long task in the background to avoid Orca's 120s IPC limit. */
        async?: boolean
      }
      output: ClawcaSnapshot
    }
    'clawca.abortChat': { output: { ok: boolean } }
    'clawca.draft': {
      input: { serverUrl: string; sessionKey: string; text?: string }
      output: { text: string }
    }
    'clawca.clearChat': { output: ClawcaSnapshot }
  }

  interface PluginPanelEvents {
    'clawca.stateChanged': ClawcaSnapshot
    'clawca.stream': { messageId: string; text: string; external?: boolean }
  }
}
