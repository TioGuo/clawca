// Shared panel <-> worker contract and domain types for Clawca.

export type OpenClawProtocol = 'auto' | 'gateway-ws' | 'openai-http'
export type ActiveProtocol = 'gateway-ws' | 'openai-http' | null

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
  latencyMs: number | null
  detail: string
  checkedAt: number | null
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  protocol?: Exclude<ActiveProtocol, null>
  error?: boolean
}

export interface ClawcaSnapshot {
  config: ClawcaConfigView
  connection: ConnectionState
  messages: ChatMessage[]
}

declare module 'orca' {
  interface PluginRequests {
    'clawca.state': { output: ClawcaSnapshot }
    'clawca.saveConfig': { input: ClawcaConfigPatch; output: ClawcaSnapshot }
    'clawca.connectWithSetupCode': { input: { setupCode: string }; output: ClawcaSnapshot }
    'clawca.clearToken': { output: ClawcaSnapshot }
    'clawca.testConnection': { output: ConnectionState }
    'clawca.sendMessage': { input: { text: string }; output: ClawcaSnapshot }
    'clawca.clearChat': { output: ClawcaSnapshot }
  }

  interface PluginPanelEvents {
    'clawca.stateChanged': ClawcaSnapshot
    'clawca.stream': { messageId: string; text: string }
  }
}
