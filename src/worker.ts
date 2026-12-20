import type { OrcaWorkerApi } from 'orca/worker'
import { OpenClawError, pingOpenClaw, sendOpenClawChat } from './openclaw-client'
import type {
  ActiveProtocol,
  ChatMessage,
  ClawcaConfigPatch,
  ClawcaConfigView,
  ClawcaSnapshot,
  ConnectionState,
  OpenClawProtocol
} from './protocol'
import {
  decodeSetupCode,
  generateDeviceIdentity,
  isDeviceIdentity,
  type DeviceIdentity
} from './setup-code'

const MESSAGES_KEY = 'chat.messages'
const CONNECTION_KEY = 'connection.state'
const TOKEN_SECRET_KEY = 'openclaw.token'
const DEVICE_TOKEN_SECRET_KEY = 'openclaw.deviceToken'
const DEVICE_SCOPES_STORAGE_KEY = 'device.scopes'
const DEVICE_IDENTITY_SECRET_KEY = 'openclaw.deviceIdentity'
const MAX_STORED_MESSAGES = 100

export interface WorkerRuntimeDeps {
  fetchImpl?: typeof fetch
  WebSocketImpl?: typeof WebSocket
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
      latencyMs: null,
      detail: '尚未配置云端 OpenClaw 地址（可直接粘贴设置码一键配对）',
      checkedAt: null
    }
  }
  return {
    status: 'idle',
    activeProtocol: null,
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

async function readConnection(
  orca: OrcaWorkerApi,
  serverUrl: string
): Promise<ConnectionState> {
  if (!serverUrl.trim()) return defaultConnection('')
  const stored = await orca.storage.get(CONNECTION_KEY)
  if (isConnectionState(stored)) return stored
  return defaultConnection(serverUrl)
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
      ? 'Clawca · 在线'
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

async function buildSnapshot(orca: OrcaWorkerApi): Promise<ClawcaSnapshot> {
  const [{ view }, messages] = await Promise.all([readConfig(orca), readMessages(orca)])
  const connection = await readConnection(orca, view.serverUrl)
  return { config: view, connection, messages }
}

function broadcastSnapshot(orca: OrcaWorkerApi, snapshot: ClawcaSnapshot): void {
  orca.panels.post('clawca.stateChanged', snapshot)
}

export function createWorkerActivator(deps: WorkerRuntimeDeps = {}) {
  return function activate(orca: OrcaWorkerApi): void {
    const runConnectionCheck = async (signal?: AbortSignal): Promise<ConnectionState> => {
      const { view, token, deviceToken, deviceScopes } = await readConfig(orca)
      if (!view.serverUrl) {
        const next = defaultConnection('')
        await saveConnection(orca, next)
        broadcastSnapshot(orca, await buildSnapshot(orca))
        return next
      }

      const deviceIdentity = await getOrCreateDeviceIdentity(orca)
      const prev = await readConnection(orca, view.serverUrl)
      try {
        const result = await pingOpenClaw({
          serverUrl: view.serverUrl,
          token,
          deviceToken,
          deviceScopes,
          deviceIdentity,
          protocol: view.protocol,
          preferredProtocol: prev.activeProtocol,
          sessionKey: view.sessionKey,
          model: view.model,
          timeoutMs: Math.min(view.timeoutSeconds * 1000, 30_000),
          signal,
          fetchImpl: deps.fetchImpl,
          WebSocketImpl: deps.WebSocketImpl
        })
        await persistIssuedDeviceAuth(orca, result.issuedDeviceToken, result.issuedScopes)
        const next: ConnectionState = {
          status: 'connected',
          activeProtocol: result.protocol,
          latencyMs: result.latencyMs,
          detail: result.detail,
          checkedAt: Date.now()
        }
        await saveConnection(orca, next)
        broadcastSnapshot(orca, await buildSnapshot(orca))
        return next
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        const next: ConnectionState = {
          status: 'error',
          activeProtocol: prev.activeProtocol,
          latencyMs: null,
          detail: message,
          checkedAt: Date.now()
        }
        await saveConnection(orca, next)
        broadcastSnapshot(orca, await buildSnapshot(orca))
        return next
      }
    }

    orca.panels.handle('clawca.state', async () => {
      const snapshot = await buildSnapshot(orca)
      await syncStatusBar(orca, snapshot.connection)
      return snapshot
    })

    orca.panels.handle('clawca.saveConfig', async (patch: ClawcaConfigPatch) => {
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
      const snapshot = await buildSnapshot(orca)
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle(
      'clawca.connectWithSetupCode',
      async ({ setupCode }, { signal }) => {
        let decoded
        try {
          decoded = decodeSetupCode(setupCode)
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err)
          const { view } = await readConfig(orca)
          const failed: ConnectionState = {
            status: 'error',
            activeProtocol: null,
            latencyMs: null,
            detail,
            checkedAt: Date.now()
          }
          await saveConnection(orca, failed)
          const snapshot = {
            config: view,
            connection: failed,
            messages: await readMessages(orca)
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
              latencyMs: result.latencyMs,
              detail: result.issuedDeviceToken
                ? `设置码配对成功（${candidateUrl}，${result.latencyMs}ms），设备凭据已加密保存`
                : result.detail,
              checkedAt: Date.now()
            }
            await saveConnection(orca, next)
            const snapshot = await buildSnapshot(orca)
            broadcastSnapshot(orca, snapshot)
            return snapshot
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
          latencyMs: null,
          detail,
          checkedAt: Date.now()
        }
        await saveConnection(orca, failed)
        const snapshot = await buildSnapshot(orca)
        broadcastSnapshot(orca, snapshot)
        return snapshot
      }
    )

    orca.panels.handle('clawca.clearToken', async () => {
      await Promise.all([
        orca.secrets.delete(TOKEN_SECRET_KEY),
        orca.secrets.delete(DEVICE_TOKEN_SECRET_KEY),
        orca.storage.delete(DEVICE_SCOPES_STORAGE_KEY)
      ])
      const { view } = await readConfig(orca)
      await saveConnection(orca, defaultConnection(view.serverUrl))
      const snapshot = await buildSnapshot(orca)
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle('clawca.testConnection', async (_input, { signal }) => {
      return await runConnectionCheck(signal)
    })

    orca.panels.handle('clawca.clearChat', async () => {
      await saveMessages(orca, [])
      const snapshot = await buildSnapshot(orca)
      broadcastSnapshot(orca, snapshot)
      return snapshot
    })

    orca.panels.handle('clawca.sendMessage', async ({ text }, { signal }) => {
      const cleanText = text.trim()
      if (!cleanText) {
        return await buildSnapshot(orca)
      }

      const { view, token, deviceToken, deviceScopes } = await readConfig(orca)
      const deviceIdentity = await getOrCreateDeviceIdentity(orca)
      const existing = await readMessages(orca)
      const userMessage: ChatMessage = {
        id: makeMessageId('user'),
        role: 'user',
        content: cleanText,
        createdAt: Date.now()
      }
      const withUser = await saveMessages(orca, [...existing, userMessage])
      const prevConnection = await readConnection(orca, view.serverUrl)
      broadcastSnapshot(orca, {
        config: view,
        connection: prevConnection,
        messages: withUser
      })

      const replyId = makeMessageId('assistant')

      try {
        const result = await sendOpenClawChat(
          {
            serverUrl: view.serverUrl,
            token,
            deviceToken,
            deviceScopes,
            deviceIdentity,
            protocol: view.protocol,
            preferredProtocol: prevConnection.activeProtocol,
            sessionKey: view.sessionKey,
            model: view.model,
            timeoutMs: view.timeoutSeconds * 1000,
            signal,
            fetchImpl: deps.fetchImpl,
            WebSocketImpl: deps.WebSocketImpl
          },
          withUser,
          cleanText,
          (partialText) => {
            orca.panels.post('clawca.stream', { messageId: replyId, text: partialText })
          }
        )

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
          latencyMs: result.latencyMs,
          detail:
            result.protocol === 'gateway-ws'
              ? `Gateway WebSocket 在线（${result.latencyMs}ms）`
              : `OpenAI HTTP 在线（${result.latencyMs}ms）`,
          checkedAt: Date.now()
        }
        await saveConnection(orca, nextConnection)
        const latestConfig = (await readConfig(orca)).view
        const snapshot: ClawcaSnapshot = {
          config: latestConfig,
          connection: nextConnection,
          messages: updatedMessages
        }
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
          latencyMs: null,
          detail,
          checkedAt: Date.now()
        }
        await saveConnection(orca, nextConnection)
        const snapshot: ClawcaSnapshot = {
          config: view,
          connection: nextConnection,
          messages: updatedMessages
        }
        broadcastSnapshot(orca, snapshot)
        return snapshot
      }
    })

    orca.commands.register('clawca.ping', async () => {
      const state = await runConnectionCheck()
      return state.detail
    })

    orca.settings.onDidChange(() => {
      void buildSnapshot(orca).then((snapshot) => {
        void syncStatusBar(orca, snapshot.connection)
        broadcastSnapshot(orca, snapshot)
      })
    })

    void buildSnapshot(orca).then((snapshot) => syncStatusBar(orca, snapshot.connection))
  }
}

export default createWorkerActivator()
