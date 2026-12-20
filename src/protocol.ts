// Shared panel <-> worker contract and domain types for Clawca.

export type OpenClawProtocol = 'auto' | 'gateway-ws' | 'openai-http'
export type ActiveProtocol = 'gateway-ws' | 'openai-http' | null
export type GodMode = 'off' | 'approve' | 'auto'
export type AgentWatchState = 'done' | 'blocked' | 'waiting'
export type ManagedAgentState = 'working' | 'blocked' | 'waiting' | 'done' | 'closed'

export interface ManagedAgentRecord {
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
  sessionKey: string
  createdAt: number
  updatedAt: number
  lastReportedStateAt?: number | null
}

export interface PendingGodAction {
  id: string
  action: string
  summary: string
  commandJson: string
  sessionKey: string
  createdAt: number
}

export interface TeamState {
  godMode: GodMode
  agents: ManagedAgentRecord[]
  pendingActions: PendingGodAction[]
}

export interface ClawcaConfigView {
  serverUrl: string
  protocol: OpenClawProtocol
  sessionKey: string
  model: string
  timeoutSeconds: number
  hasToken: boolean
  hasDeviceToken: boolean
  deviceIdShort: string | null
}

export interface ClawcaConfigPatch {
  serverUrl?: string
  protocol?: OpenClawProtocol
  sessionKey?: string
  model?: string
  timeoutSeconds?: number
  /** Omit or pass undefined to keep the existing token; pass a non-empty string to update it. */
  token?: string
}

export interface ConnectionState {
  status: 'unconfigured' | 'idle' | 'connected' | 'error'
  activeProtocol: ActiveProtocol
  liveConnected?: boolean
  latencyMs: number | null
  detail: string
  checkedAt: number | null
}

export interface ChatAttachmentInput {
  fileName: string
  mimeType: string
  contentBase64: string
  sizeBytes: number
  origin: 'paste' | 'file'
  width?: number
  height?: number
}

export interface ChatAttachmentMeta {
  fileName: string
  mimeType: string
  sizeBytes: number
  isImage: boolean
}

export interface OrcaTerminalSummary {
  id: string
  title: string
}

export interface OrcaWorkspaceContext {
  workspaceId: string | null
  project: string | null
  displayName: string
  branch: string | null
  path: string | null
  hostId: string | null
  terminalTitles: string[]
  terminals: OrcaTerminalSummary[]
}

export interface ChatWorkspaceMeta {
  project: string | null
  displayName: string
  branch: string | null
}

export interface ChatTerminalMeta {
  title: string
  lineCount: number
}

export interface HistoryMeta {
  hasMore: boolean
  nextOffset: number | null
  totalMessages: number | null
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  protocol?: Exclude<ActiveProtocol, null>
  attachments?: ChatAttachmentMeta[]
  workspaceContext?: ChatWorkspaceMeta
  terminalOutput?: ChatTerminalMeta
  error?: boolean
}

export interface OpenClawSessionSummary {
  key: string
  title: string
  updatedAt: number | null
  preview?: string
}

export interface ClawcaSnapshot {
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
    'clawca.clearChat': { output: ClawcaSnapshot }
  }

  interface PluginPanelEvents {
    'clawca.stateChanged': ClawcaSnapshot
    'clawca.stream': { messageId: string; text: string; external?: boolean }
  }
}
