import type { OrcaWorkerApi } from 'orca/worker'
import {
  type GatewayFrame,
  PersistentGatewayClient
} from './gateway-session'
import {
  abortOpenClawChat,
  buildGatewayConfig,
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
  ClawcaConfigPatch,
  ClawcaConfigView,
  ClawcaSnapshot,
  ConnectionState,
  OpenClawProtocol,
  OpenClawSessionSummary
} from './protocol'
import {
  decodeSetupCode,
  generateDeviceIdentity,
  isDeviceIdentity,
  type DeviceIdentity
} from './setup-code'

const MESSAGES_KEY = 'chat.messages'
const SESSIONS_KEY = 'chat.sessions'
const CONNECTION_KEY = 'connection.state'
const TOKEN_SECRET_KEY = 'openclaw.token'
const DEVICE_TOKEN_SECRET_KEY = 'openclaw.deviceToken'
const DEVICE_SCOPES_STORAGE_KEY = 'device.scopes'
const DEVICE_IDENTITY_SECRET_KEY = 'openclaw.deviceIdentity'
const MAX_STORED_MESSAGES = 120

export interface WorkerRuntimeDeps {
  fetchImpl?: typeof fetch
  WebSocketImpl?: typeof WebSocket
}

let activeGatewayForDeactivate: PersistentGatewayClient | null = null

export function deactivate(): void {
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

async function readMessages(orca: OrcaWorkerApi): Promise<ChatMessage[]> {
  const stored = await orca.storage.get(MESSAGES_KEY)
  if (!Array.isArray(stored)) return []
  return stored.filter(isChatMessage)
}

async function saveMessages(orca: OrcaWorkerApi, messages: ChatMessage[]): Promise<ChatMessage[]> {
  const trimmed = messages.slice(-MAX_STORED_MESSAGES)
  await orca.storage.set(MESSAGES_KEY, trimmed)
  return trimmed
}

async function readSessions(orca: OrcaWorkerApi): Promise<OpenClawSessionSummary[]> {
  const stored = await orca.storage.get(SESSIONS_KEY)
  if (!Array.isArray(stored)) return []
  return stored.filter(isSessionSummary)
}

async function saveSessions(
  orca: OrcaWorkerApi,
  sessions: OpenClawSessionSummary[]
): Promise<OpenClawSessionSummary[]> {
  const trimmed = sessions.slice(0, 50)
  await orca.storage.set(SESSIONS_KEY, trimmed)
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

async function syncStatusBar(orca: OrcaWorkerApi, state: ConnectionState): Promise<void> {
  if (!orca.host.has('statusBar.update')) return
  const tone =
    state.status === 'connected'
      ? 'success'
      : state.status === 'error'
        ? 'danger'
        : state.status === 'idle'
          ? 'accent'
          : 'neutral'
  const text =
    state.status === 'connected'
      ? state.liveConnected
        ? 'Clawca · 长连接'
        : 'Clawca · 在线'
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
      tooltip: state.detail
    })
  } catch {
    // Status bar updates are desktop-only; ignore when unsupported in headless environments.
  }
}

export function createWorkerActivator(deps: WorkerRuntimeDeps = {}) {
  return function activate(orca: OrcaWorkerApi): void {
    const activeLocalRunIds = new Set<string>()
    const externalStreams = new Map<string, string>()
    let localSendInFlight = false
    let activeSessionKey = 'agent:main:main'
    let historyRefreshPending = false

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
          if (localSendInFlight) return

          const payload = frame.payload ?? {}
          const runId = typeof payload.runId === 'string' ? payload.runId : ''
          if (runId && activeLocalRunIds.has(runId)) return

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

          if (state === 'delta' || frame.event === 'chat.stream') {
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
            externalStreams.delete(streamKey)
            orca.panels.post('clawca.stream', {
              messageId: `ext-${streamKey}`,
              text: '',
              external: true
            })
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
      const [{ view }, messages, sessions] = await Promise.all([
        readConfig(orca),
        readMessages(orca),
        readSessions(orca)
      ])
      activeSessionKey = view.sessionKey
      const connection = await readConnection(orca, view.serverUrl, gateway.isConnected())
      return { config: view, connection, messages, sessions }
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

      let messages = await readMessages(orca)

      try {
        const listed = await listOpenClawSessions(options, 30)
        await persistIssuedDeviceAuth(orca, listed.issuedDeviceToken, listed.issuedScopes)
        await saveSessions(orca, listed.sessions)
      } catch {
        // Some gateway setups restrict sessions.list; still attempt chat.history.
      }

      try {
        const history = await loadOpenClawHistory(options, activeKey, 100)
        await persistIssuedDeviceAuth(orca, history.issuedDeviceToken, history.issuedScopes)
        messages = await saveMessages(orca, history.messages)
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
      await syncStatusBar(orca, snapshot.connection)
      return snapshot
    })

    orca.panels.handle('clawca.saveConfig', async (patch: ClawcaConfigPatch) => {
      gateway.disconnect(true)
      if (typeof patch.serverUrl === 'string') {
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
          messages: await readMessages(orca),
          sessions: await readSessions(orca)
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

      await orca.settings.set('serverUrl', decoded.url)
      await orca.settings.set('protocol', 'gateway-ws')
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
      await Promise.all([
        orca.secrets.delete(TOKEN_SECRET_KEY),
        orca.secrets.delete(DEVICE_TOKEN_SECRET_KEY),
        orca.storage.delete(DEVICE_SCOPES_STORAGE_KEY),
        orca.storage.delete(SESSIONS_KEY)
      ])
      const { view } = await readConfig(orca)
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
      await saveSessions(orca, listed.sessions)
      const snapshot = await buildSnapshot()
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle('clawca.selectSession', async ({ sessionKey }, { signal }) => {
      const targetKey = sessionKey.trim() || 'agent:main:main'
      activeSessionKey = targetKey
      await orca.settings.set('sessionKey', targetKey)
      await saveMessages(orca, [])
      return await syncCloudSessionsAndHistory(signal, targetKey)
    })

    orca.panels.handle('clawca.syncHistory', async (_input, { signal }) => {
      return await syncCloudSessionsAndHistory(signal)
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

    orca.panels.handle('clawca.clearChat', async () => {
      await saveMessages(orca, [])
      const snapshot = await buildSnapshot()
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle(
      'clawca.sendMessage',
      async ({ text, attachments }: { text: string; attachments?: ChatAttachmentInput[] }, { signal }) => {
        const cleanText = text.trim()
        const attachmentList = Array.isArray(attachments) ? attachments : []
        if (!cleanText && attachmentList.length === 0) {
          return await buildSnapshot()
        }

        const { view, prevConnection, options } = await buildClientOptions(signal)
        const existing = await readMessages(orca)
        const sessions = await readSessions(orca)
        const attachmentMeta = toAttachmentMeta(attachmentList)
        const userMessage: ChatMessage = {
          id: makeMessageId('user'),
          role: 'user',
          content: cleanText,
          createdAt: Date.now(),
          ...(attachmentMeta.length > 0 ? { attachments: attachmentMeta } : {})
        }
        const withUser = await saveMessages(orca, [...existing, userMessage])
        broadcastSnapshot(orca, {
          config: view,
          connection: prevConnection,
          messages: withUser,
          sessions
        })

        const replyId = makeMessageId('assistant')
        localSendInFlight = true
        let trackedRunId: string | null = null

        try {
          const result = await sendOpenClawChat(options, withUser, cleanText, attachmentList, {
            onRunId: (runId) => {
              trackedRunId = runId
              activeLocalRunIds.add(runId)
            },
            onDelta: (partialText) => {
              orca.panels.post('clawca.stream', { messageId: replyId, text: partialText })
            }
          })

          await persistIssuedDeviceAuth(orca, result.issuedDeviceToken, result.issuedScopes)

          const assistantMessage: ChatMessage = {
            id: replyId,
            role: 'assistant',
            content: result.text,
            createdAt: Date.now(),
            protocol: result.protocol
          }
          const updatedMessages = await saveMessages(orca, [...withUser, assistantMessage])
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
          const updatedMessages = await saveMessages(orca, [...withUser, errorMessage])
          const nextConnection: ConnectionState = {
            status: isConfig ? 'unconfigured' : 'error',
            activeProtocol: (prevConnection.activeProtocol ?? null) as ActiveProtocol,
            liveConnected: gateway.isConnected(),
            latencyMs: null,
            detail,
            checkedAt: Date.now()
          }
          await saveConnection(orca, nextConnection)
          const snapshot: ClawcaSnapshot = {
            config: view,
            connection: nextConnection,
            messages: updatedMessages,
            sessions
          }
          broadcastSnapshot(orca, snapshot)
          return snapshot
        } finally {
          localSendInFlight = false
          if (trackedRunId) {
            const idToClear = trackedRunId
            const cleanupTimer = setTimeout(() => activeLocalRunIds.delete(idToClear), 5000)
            if (typeof cleanupTimer === 'object' && cleanupTimer && 'unref' in cleanupTimer) {
              ;(cleanupTimer as { unref: () => void }).unref()
            }
          }
        }
      }
    )

    orca.commands.register('clawca.ping', async () => {
      const state = await runConnectionCheck()
      return state.detail
    })

    orca.settings.onDidChange(() => {
      void buildSnapshot().then((snapshot) => {
        void syncStatusBar(orca, snapshot.connection)
        broadcastSnapshot(orca, snapshot)
      })
    })

    void buildSnapshot().then((snapshot) => {
      void syncStatusBar(orca, snapshot.connection)
      void warmPersistentConnection()
    })
  }
}

export default createWorkerActivator()
