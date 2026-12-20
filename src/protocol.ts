// Shared panel <-> worker contract and domain types for Clawca.

export type OpenClawProtocol = 'auto' | 'gateway-ws' | 'openai-http'
export type ActiveProtocol = 'gateway-ws' | 'openai-http' | null
export type GodMode = 'off' | 'approve' | 'auto'
export type AgentWatchState = 'done' | 'blocked' | 'waiting'
export type ManagedAgentState = 'working' | 'blocked' | 'waiting' | 'done' | 'closed'

export type ManagedAgentRecord = {
  terminalId: string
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
  lastReportedStateAt?: number | null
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

export type OpenClawSessionSummary = {
  key: string
  title: string
  updatedAt: number | null
  preview?: string
  pinned?: boolean
  localTitle?: string
}

export type ClawcaSnapshot = {
  config: ClawcaConfigView
  connection: ConnectionState
  messages: ChatMessage[]
  sessions: OpenClawSessionSummary[]
  workspace: OrcaWorkspaceContext | null
  history: HistoryMeta
  team: TeamState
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
    'clawca.loadMoreHistory': { output: ClawcaSnapshot }
    'clawca.refreshWorkspace': { output: OrcaWorkspaceContext | null }
    'clawca.setGodMode': { input: { mode: GodMode }; output: ClawcaSnapshot }
    'clawca.approveAction': { input: { actionId: string }; output: ClawcaSnapshot }
    'clawca.rejectAction': { input: { actionId: string }; output: ClawcaSnapshot }
    'clawca.toggleAgentSubscription': {
      input: { terminalId: string; subscribed: boolean }
      output: ClawcaSnapshot
    }
    'clawca.closeAgent': { input: { terminalId: string }; output: ClawcaSnapshot }
    'clawca.syncTeamProtocol': { output: ClawcaSnapshot }
    'clawca.sendMessage': {
      input: {
        text: string
        attachments?: ChatAttachmentInput[]
        includeWorkspaceContext?: boolean
        includeTerminalOutput?: boolean
        terminalId?: string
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
