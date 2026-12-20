import {
  type GatewayConnectionConfig,
  type GatewayFrame,
  type PersistentGatewayClient
} from './gateway-session'
import type {
  ChatAttachmentInput,
  ChatAttachmentMeta,
  ChatMessage,
  OpenClawProtocol,
  OpenClawSessionSummary
} from './protocol'
import {
  buildDeviceAuthPayload,
  signDeviceAuthPayload,
  type DeviceIdentity
} from './setup-code'

export interface OpenClawClientOptions {
  serverUrl: string
  token?: string | null
  bootstrapToken?: string | null
  deviceToken?: string | null
  deviceScopes?: readonly string[] | null
  deviceIdentity?: DeviceIdentity | null
  protocol: OpenClawProtocol
  preferredProtocol?: 'gateway-ws' | 'openai-http' | null
  sessionKey: string
  model: string
  timeoutMs: number
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  WebSocketImpl?: typeof WebSocket
  persistentClient?: PersistentGatewayClient
}

export interface PingResult {
  ok: true
  protocol: 'gateway-ws' | 'openai-http'
  latencyMs: number
  detail: string
  issuedDeviceToken?: string
  issuedScopes?: string[]
}

export interface ChatResult {
  text: string
  protocol: 'gateway-ws' | 'openai-http'
  latencyMs: number
  issuedDeviceToken?: string
  issuedScopes?: string[]
}

export interface SessionsListResult {
  sessions: OpenClawSessionSummary[]
  issuedDeviceToken?: string
  issuedScopes?: string[]
}

export interface ChatHistoryLoadResult {
  messages: ChatMessage[]
  sessionKey: string
  hasMore: boolean
  nextOffset: number | null
  totalMessages: number | null
  issuedDeviceToken?: string
  issuedScopes?: string[]
}

export interface SendChatCallbacks {
  onDelta?: (partialText: string) => void
  onRunId?: (runId: string) => void
}

export class OpenClawError extends Error {
  readonly code: 'config' | 'auth' | 'network' | 'timeout' | 'protocol' | 'server'

  constructor(
    code: 'config' | 'auth' | 'network' | 'timeout' | 'protocol' | 'server',
    message: string
  ) {
    super(message)
    this.name = 'OpenClawError'
    this.code = code
  }
}

export function normalizeBaseUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    throw new OpenClawError('config', '请先填写云端 OpenClaw 服务地址')
  }
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `https://${trimmed}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    throw new OpenClawError('config', `服务地址格式无效：${trimmed}`)
  }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) {
    throw new OpenClawError('config', `不支持的协议：${url.protocol}（仅支持 http/https/ws/wss）`)
  }
  return url
}

export function deriveWsUrl(rawUrl: string): string {
  const url = normalizeBaseUrl(rawUrl)
  if (url.protocol === 'http:') url.protocol = 'ws:'
  if (url.protocol === 'https:') url.protocol = 'wss:'
  url.pathname =
    url.pathname
      .replace(/\/v1\/chat\/completions\/?$/i, '')
      .replace(/\/v1\/responses\/?$/i, '')
      .replace(/\/v1\/models\/?$/i, '')
      .replace(/\/health\/?$/i, '')
      .replace(/\/+$/, '') || '/'
  return url.toString()
}

export function deriveHttpEndpoints(rawUrl: string): {
  chatUrl: string
  modelsUrl: string
  healthUrl: string
} {
  const url = normalizeBaseUrl(rawUrl)
  if (url.protocol === 'ws:') url.protocol = 'http:'
  if (url.protocol === 'wss:') url.protocol = 'https:'

  const cleanPath = url.pathname.replace(/\/+$/, '')
  if (/\/v1\/chat\/completions$/i.test(cleanPath)) {
    const base = new URL(url.toString())
    base.pathname = cleanPath.replace(/\/v1\/chat\/completions$/i, '') || '/'
    const prefix = base.toString().replace(/\/+$/, '')
    return {
      chatUrl: url.toString().replace(/\/+$/, ''),
      modelsUrl: `${prefix}/v1/models`,
      healthUrl: `${prefix}/health`
    }
  }

  if (/\/v1$/i.test(cleanPath)) {
    const base = new URL(url.toString())
    base.pathname = cleanPath.replace(/\/v1$/i, '') || '/'
    const prefix = base.toString().replace(/\/+$/, '')
    return {
      chatUrl: `${prefix}/v1/chat/completions`,
      modelsUrl: `${prefix}/v1/models`,
      healthUrl: `${prefix}/health`
    }
  }

  const prefix = `${url.origin}${cleanPath}`
  return {
    chatUrl: `${prefix}/v1/chat/completions`,
    modelsUrl: `${prefix}/v1/models`,
    healthUrl: `${prefix}/health`
  }
}

export function stripDataUrlPrefix(content: string): string {
  const trimmed = content.trim()
  const match = /^data:[^;,]*(?:;[^,]*)?;base64,/i.exec(trimmed)
  return match ? trimmed.slice(match[0].length) : trimmed
}

export function toAttachmentMeta(attachments: readonly ChatAttachmentInput[] | undefined): ChatAttachmentMeta[] {
  if (!attachments || attachments.length === 0) return []
  return attachments.map((item) => ({
    fileName: item.fileName || 'attachment',
    mimeType: item.mimeType || 'application/octet-stream',
    sizeBytes: item.sizeBytes,
    isImage: item.mimeType.startsWith('image/')
  }))
}

export function formatRpcAttachments(attachments: readonly ChatAttachmentInput[] | undefined) {
  if (!attachments || attachments.length === 0) return undefined
  return attachments.map((item) => ({
    type: item.mimeType.startsWith('image/') ? 'image' : 'file',
    mimeType: item.mimeType || 'application/octet-stream',
    fileName: item.fileName || (item.mimeType.startsWith('image/') ? 'image.png' : 'file'),
    origin: item.origin,
    content: stripDataUrlPrefix(item.contentBase64),
    sizeBytes: item.sizeBytes,
    ...(typeof item.width === 'number' && item.width > 0 ? { width: item.width } : {}),
    ...(typeof item.height === 'number' && item.height > 0 ? { height: item.height } : {})
  }))
}

export function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part
        if (part && typeof part === 'object') {
          const record = part as Record<string, unknown>
          const type = typeof record.type === 'string' ? record.type : ''
          if (
            type === 'thinking' ||
            type === 'tool_use' ||
            type === 'tool_result' ||
            type === 'toolCall'
          ) {
            return ''
          }
          if (typeof record.text === 'string') return record.text
          if (typeof record.content === 'string') return record.content
        }
        return ''
      })
      .filter((chunk) => chunk.length > 0)
      .join('\n')
  }
  return ''
}

function randomId(prefix: string): string {
  const suffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`
  return `${prefix}-${suffix}`
}

function looksLikeAuthFailure(message: string): boolean {
  return /unauthoriz|forbidden|invalid.?token|auth|token|not.?paired|pairing|401|403/i.test(message)
}

function formatHandshakeError(raw: string): string {
  if (/not.?paired|pairing.?required/i.test(raw)) {
    return `需要设备配对确认（${raw}）：请在云端 OpenClaw 的「设置 → 设备」同意「Clawca (Orca)」后重试`
  }
  if (/bootstrap|expired/i.test(raw)) {
    return `设置码无效或已过期（${raw}）：请在 OpenClaw 点「新码」重新复制设置码`
  }
  return `OpenClaw Gateway 握手失败：${raw}`
}

function extractIssuedAuth(helloPayload: Record<string, unknown> | undefined): {
  issuedDeviceToken?: string
  issuedScopes?: string[]
} {
  if (!helloPayload || typeof helloPayload.auth !== 'object' || !helloPayload.auth) {
    return {}
  }
  const auth = helloPayload.auth as Record<string, unknown>
  const issuedDeviceToken =
    typeof auth.deviceToken === 'string' && auth.deviceToken.trim()
      ? auth.deviceToken.trim()
      : undefined
  const issuedScopes = Array.isArray(auth.scopes)
    ? auth.scopes.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : undefined
  return {
    ...(issuedDeviceToken ? { issuedDeviceToken } : {}),
    ...(issuedScopes && issuedScopes.length > 0 ? { issuedScopes } : {})
  }
}

const DEFAULT_OPERATOR_SCOPES = ['operator.read', 'operator.write'] as const
const CLAWCA_CLIENT_ID = 'gateway-client'
const CLAWCA_CLIENT_MODE = 'backend'

function isExplicitHttpChatUrl(rawUrl: string): boolean {
  return /\/v1\/(chat\/completions|models|responses)\/?$/i.test(rawUrl.trim())
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}

export function buildGatewayConfig(options: OpenClawClientOptions): GatewayConnectionConfig {
  return {
    wsUrl: deriveWsUrl(options.serverUrl),
    token: options.token,
    bootstrapToken: options.bootstrapToken,
    deviceToken: options.deviceToken,
    deviceScopes: options.deviceScopes,
    deviceIdentity: options.deviceIdentity,
    timeoutMs: options.timeoutMs
  }
}

async function runEphemeralGatewaySession<T>(
  options: OpenClawClientOptions,
  onConnected: (
    ws: WebSocket,
    helloPayload: Record<string, unknown> | undefined,
    handlers: {
      setMessageHandler: (fn: (frame: GatewayFrame) => void) => void
      resolve: (value: T) => void
      reject: (err: Error) => void
    }
  ) => void
): Promise<T> {
  const WsCtor = options.WebSocketImpl ?? globalThis.WebSocket
  if (typeof WsCtor !== 'function') {
    throw new OpenClawError('protocol', '当前运行时不支持 WebSocket，请切换为 OpenAI HTTP 模式')
  }

  const wsUrl = deriveWsUrl(options.serverUrl)
  const connectId = randomId('connect')

  return await new Promise<T>((resolvePromise, rejectPromise) => {
    let settled = false
    let connected = false
    let connectSent = false
    let challengeTimer: ReturnType<typeof setTimeout> | null = null
    let extraHandler: ((frame: GatewayFrame) => void) | null = null

    const ws = new WsCtor(wsUrl)

    const cleanup = () => {
      if (challengeTimer !== null) {
        clearTimeout(challengeTimer)
        challengeTimer = null
      }
      clearTimeout(timeoutTimer)
      options.signal?.removeEventListener('abort', onAbort)
      try {
        if (ws.readyState === WsCtor.OPEN || ws.readyState === WsCtor.CONNECTING) {
          ws.close(1000, 'done')
        }
      } catch {
        // Ignore close errors.
      }
    }

    const resolve = (value: T) => {
      if (settled) return
      settled = true
      cleanup()
      resolvePromise(value)
    }

    const reject = (err: Error) => {
      if (settled) return
      settled = true
      cleanup()
      rejectPromise(err)
    }

    const onAbort = () => reject(new OpenClawError('timeout', '请求已取消'))
    if (options.signal?.aborted) {
      onAbort()
      return
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })

    const timeoutTimer = setTimeout(() => {
      reject(
        new OpenClawError(
          'timeout',
          connected
            ? `等待 OpenClaw 回复超时（${Math.round(options.timeoutMs / 1000)}s）`
            : `连接 OpenClaw Gateway 超时（${Math.round(options.timeoutMs / 1000)}s）`
        )
      )
    }, options.timeoutMs)

    const sendConnect = (challengeNonce = '', challengeTs?: number) => {
      if (connectSent || settled) return
      connectSent = true
      if (challengeTimer !== null) {
        clearTimeout(challengeTimer)
        challengeTimer = null
      }

      const bootstrapToken = options.bootstrapToken?.trim() || undefined
      const explicitToken = options.token?.trim() || undefined
      const deviceToken = options.deviceToken?.trim() || undefined

      const auth: Record<string, string> = {}
      let signatureToken = ''
      if (bootstrapToken) {
        auth.bootstrapToken = bootstrapToken
        signatureToken = bootstrapToken
      } else if (explicitToken) {
        auth.token = explicitToken
        signatureToken = explicitToken
      } else if (deviceToken) {
        auth.deviceToken = deviceToken
        signatureToken = deviceToken
      }

      const scopes =
        !bootstrapToken && options.deviceScopes && options.deviceScopes.length > 0
          ? [...options.deviceScopes]
          : [...DEFAULT_OPERATOR_SCOPES]

      let device:
        | {
            id: string
            publicKey: string
            signature: string
            signedAt: number
            nonce: string
          }
        | undefined

      if (options.deviceIdentity) {
        const signedAt =
          typeof challengeTs === 'number' && Number.isFinite(challengeTs)
            ? challengeTs
            : Date.now()
        const payload = buildDeviceAuthPayload({
          deviceId: options.deviceIdentity.deviceId,
          clientId: CLAWCA_CLIENT_ID,
          clientMode: CLAWCA_CLIENT_MODE,
          role: 'operator',
          scopes,
          signedAtMs: signedAt,
          token: signatureToken,
          nonce: challengeNonce
        })
        const signature = signDeviceAuthPayload(options.deviceIdentity.privateKeyPem, payload)
        device = {
          id: options.deviceIdentity.deviceId,
          publicKey: options.deviceIdentity.publicKey,
          signature,
          signedAt,
          nonce: challengeNonce
        }
      }

      const frame = {
        type: 'req',
        id: connectId,
        method: 'connect',
        params: {
          minProtocol: 3,
          maxProtocol: 4,
          client: {
            id: CLAWCA_CLIENT_ID,
            displayName: 'Clawca (Orca)',
            version: '0.4.0',
            platform: 'node',
            mode: CLAWCA_CLIENT_MODE
          },
          role: 'operator',
          scopes,
          ...(device ? { device } : {}),
          ...(Object.keys(auth).length > 0 ? { auth } : {})
        }
      }
      try {
        ws.send(JSON.stringify(frame))
      } catch (err) {
        reject(new OpenClawError('network', `发送 Gateway 握手失败：${formatErrorMessage(err)}`))
      }
    }

    ws.addEventListener('open', () => {
      challengeTimer = setTimeout(() => sendConnect('', Date.now()), 500)
    })

    ws.addEventListener('message', (event) => {
      if (settled) return
      const raw = typeof event.data === 'string' ? event.data : String(event.data ?? '')
      let frame: GatewayFrame
      try {
        frame = JSON.parse(raw) as GatewayFrame
      } catch {
        return
      }

      if (!connected) {
        if (frame.type === 'event' && frame.event === 'connect.challenge') {
          const payload = frame.payload ?? {}
          const nonce = typeof payload.nonce === 'string' ? payload.nonce : ''
          const ts = typeof payload.ts === 'number' ? payload.ts : undefined
          sendConnect(nonce, ts)
          return
        }
        if (frame.type === 'res' && frame.id === connectId) {
          if (frame.ok) {
            connected = true
            onConnected(ws, frame.payload, {
              setMessageHandler: (fn) => {
                extraHandler = fn
              },
              resolve,
              reject
            })
          } else {
            const errText =
              typeof frame.error === 'string'
                ? frame.error
                : frame.error?.message || 'Gateway 握手被拒绝'
            reject(
              new OpenClawError(
                looksLikeAuthFailure(errText) ? 'auth' : 'protocol',
                formatHandshakeError(errText)
              )
            )
          }
          return
        }
        return
      }

      extraHandler?.(frame)
    })

    ws.addEventListener('error', () => {
      reject(
        new OpenClawError(
          'network',
          `无法建立 WebSocket 连接到 ${wsUrl}（请检查地址、端口、HTTPS/WSS 反代或防火墙）`
        )
      )
    })

    ws.addEventListener('close', (event) => {
      if (settled) return
      const reason = event.reason ? `：${event.reason}` : ''
      const msg = `Gateway 连接意外关闭（code ${event.code}${reason}）`
      reject(new OpenClawError(looksLikeAuthFailure(msg) ? 'auth' : 'network', msg))
    })
  })
}

async function pingGatewayWs(options: OpenClawClientOptions): Promise<PingResult> {
  if (options.persistentClient && !options.bootstrapToken) {
    try {
      const hello = await options.persistentClient.ensureConnected(
        buildGatewayConfig(options),
        options.signal
      )
      const proto = typeof hello.protocol === 'number' ? `protocol v${hello.protocol}` : 'Gateway WS'
      const pairedHint = hello.issuedDeviceToken ? '，已配对并保存设备凭据' : ''
      return {
        ok: true,
        protocol: 'gateway-ws',
        latencyMs: hello.latencyMs,
        detail: `已建立 OpenClaw 常驻 WebSocket 长连接（${proto}，${hello.latencyMs}ms${pairedHint}）`,
        ...(hello.issuedDeviceToken ? { issuedDeviceToken: hello.issuedDeviceToken } : {}),
        ...(hello.issuedScopes ? { issuedScopes: hello.issuedScopes } : {})
      }
    } catch (err) {
      const msg = formatErrorMessage(err)
      throw new OpenClawError(looksLikeAuthFailure(msg) ? 'auth' : 'network', msg)
    }
  }

  const startedAt = Date.now()
  return await runEphemeralGatewaySession<PingResult>(options, (_ws, helloPayload, { resolve }) => {
    const latencyMs = Date.now() - startedAt
    const issued = extractIssuedAuth(helloPayload)
    const proto =
      helloPayload && typeof helloPayload.protocol === 'number'
        ? `protocol v${helloPayload.protocol}`
        : 'Gateway WS'
    const pairedHint = issued.issuedDeviceToken ? '，已配对并保存设备凭据' : ''
    resolve({
      ok: true,
      protocol: 'gateway-ws',
      latencyMs,
      detail: `已通过 OpenClaw Gateway WebSocket 连接（${proto}，${latencyMs}ms${pairedHint}）`,
      ...issued
    })
  })
}

async function callGatewayRpc(
  options: OpenClawClientOptions,
  method: string,
  params: Record<string, unknown>
): Promise<{
  payload: Record<string, unknown> | undefined
  issuedDeviceToken?: string
  issuedScopes?: string[]
}> {
  if (options.persistentClient && !options.bootstrapToken) {
    try {
      const { payload, hello } = await options.persistentClient.request(
        buildGatewayConfig(options),
        method,
        params,
        { timeoutMs: options.timeoutMs, signal: options.signal }
      )
      return {
        payload,
        ...(hello.issuedDeviceToken ? { issuedDeviceToken: hello.issuedDeviceToken } : {}),
        ...(hello.issuedScopes ? { issuedScopes: hello.issuedScopes } : {})
      }
    } catch (err) {
      const msg = formatErrorMessage(err)
      throw new OpenClawError(looksLikeAuthFailure(msg) ? 'auth' : 'server', `${method} 失败：${msg}`)
    }
  }

  const reqId = randomId('rpc')
  return await runEphemeralGatewaySession(
    options,
    (ws, helloPayload, { setMessageHandler, resolve, reject }) => {
      const issued = extractIssuedAuth(helloPayload)
      setMessageHandler((frame) => {
        if (frame.type === 'res' && frame.id === reqId) {
          if (!frame.ok) {
            const errText =
              typeof frame.error === 'string'
                ? frame.error
                : frame.error?.message || `${method} 调用失败`
            reject(
              new OpenClawError(
                looksLikeAuthFailure(errText) ? 'auth' : 'server',
                `${method} 失败：${errText}`
              )
            )
            return
          }
          resolve({ payload: frame.payload, ...issued })
        }
      })

      try {
        ws.send(JSON.stringify({ type: 'req', id: reqId, method, params }))
      } catch (err) {
        reject(new OpenClawError('network', `发送 ${method} 失败：${formatErrorMessage(err)}`))
      }
    }
  )
}

async function chatGatewayWs(
  options: OpenClawClientOptions,
  text: string,
  attachments: readonly ChatAttachmentInput[] | undefined,
  callbacks: SendChatCallbacks = {}
): Promise<ChatResult> {
  const startedAt = Date.now()
  const idempotencyKey = randomId('idem')
  const sessionKey = options.sessionKey.trim() || 'agent:main:main'
  const rpcAttachments = formatRpcAttachments(attachments)

  if (options.persistentClient && !options.bootstrapToken) {
    const client = options.persistentClient
    const cfg = buildGatewayConfig(options)
    const hello = await client.ensureConnected(cfg, options.signal)

    return await new Promise<ChatResult>((resolve, reject) => {
      let settled = false
      let activeRunId: string | null = null
      let latestText = ''

      const cleanup = () => {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        unsub()
      }

      const done = (result: ChatResult) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(result)
      }

      const fail = (err: Error) => {
        if (settled) return
        settled = true
        cleanup()
        reject(err)
      }

      const onAbort = () => fail(new OpenClawError('timeout', '请求已取消'))
      if (options.signal?.aborted) {
        onAbort()
        return
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })

      const timer = setTimeout(() => {
        fail(
          new OpenClawError(
            'timeout',
            `等待 OpenClaw 回复超时（${Math.round(options.timeoutMs / 1000)}s）`
          )
        )
      }, options.timeoutMs)

      const unsub = client.addEventListener((frame) => {
        if (settled || frame.type !== 'event') return
        if (frame.event !== 'chat' && frame.event !== 'chat.stream') return

        const payload = frame.payload ?? {}
        const eventRunId = typeof payload.runId === 'string' ? payload.runId : null
        const eventSession = typeof payload.sessionKey === 'string' ? payload.sessionKey : null
        if (activeRunId && eventRunId && eventRunId !== activeRunId) return
        if (!activeRunId && eventSession && eventSession !== sessionKey) return

        const state = typeof payload.state === 'string' ? payload.state : ''
        const messageObj =
          payload.message && typeof payload.message === 'object'
            ? (payload.message as Record<string, unknown>)
            : null
        const messageText = messageObj ? extractTextFromContent(messageObj.content) : ''

        if (messageText) {
          latestText = messageText
        } else if (typeof payload.deltaText === 'string' && payload.deltaText.length > 0) {
          latestText = payload.replace ? payload.deltaText : `${latestText}${payload.deltaText}`
        } else if (typeof payload.delta === 'string' && payload.delta.length > 0) {
          latestText += payload.delta
        } else if (typeof payload.text === 'string' && payload.text.length > 0) {
          latestText = payload.text
        }

        if (state === 'delta' || frame.event === 'chat.stream') {
          if (latestText) callbacks.onDelta?.(latestText)
          return
        }

        if (state === 'final' || state === 'done') {
          done({
            text: latestText.trim() || '（OpenClaw 返回了空回复）',
            protocol: 'gateway-ws',
            latencyMs: Date.now() - startedAt,
            ...(hello.issuedDeviceToken ? { issuedDeviceToken: hello.issuedDeviceToken } : {}),
            ...(hello.issuedScopes ? { issuedScopes: hello.issuedScopes } : {})
          })
          return
        }

        if (state === 'error' || state === 'aborted') {
          const errText =
            typeof payload.errorMessage === 'string'
              ? payload.errorMessage
              : typeof payload.error === 'string'
                ? payload.error
                : state === 'aborted'
                  ? '已停止生成'
                  : `OpenClaw 回复中断（${state}）`
          fail(new OpenClawError('server', errText))
        }
      })

      void client
        .request(
          cfg,
          'chat.send',
          {
            sessionKey,
            message: text,
            ...(rpcAttachments ? { attachments: rpcAttachments } : {}),
            idempotencyKey
          },
          { timeoutMs: Math.min(options.timeoutMs, 30_000), signal: options.signal }
        )
        .then(({ payload }) => {
          if (payload && typeof payload.runId === 'string') {
            activeRunId = payload.runId
            callbacks.onRunId?.(payload.runId)
          }
        })
        .catch((err) => {
          const msg = formatErrorMessage(err)
          fail(new OpenClawError(looksLikeAuthFailure(msg) ? 'auth' : 'server', `OpenClaw 拒绝消息：${msg}`))
        })
    })
  }

  const chatReqId = randomId('chat')
  return await runEphemeralGatewaySession<ChatResult>(
    options,
    (ws, helloPayload, { setMessageHandler, resolve, reject }) => {
      const issued = extractIssuedAuth(helloPayload)
      let activeRunId: string | null = null
      let latestText = ''

      setMessageHandler((frame) => {
        if (frame.type === 'res' && frame.id === chatReqId) {
          if (!frame.ok) {
            const errText =
              typeof frame.error === 'string'
                ? frame.error
                : frame.error?.message || 'chat.send 调用失败'
            reject(
              new OpenClawError(
                looksLikeAuthFailure(errText) ? 'auth' : 'server',
                `OpenClaw 拒绝消息：${errText}`
              )
            )
            return
          }
          if (frame.payload && typeof frame.payload.runId === 'string') {
            activeRunId = frame.payload.runId
            callbacks.onRunId?.(frame.payload.runId)
          }
          return
        }

        if (frame.type !== 'event') return
        if (frame.event !== 'chat' && frame.event !== 'chat.stream') return

        const payload = frame.payload ?? {}
        const eventRunId = typeof payload.runId === 'string' ? payload.runId : null
        if (activeRunId && eventRunId && eventRunId !== activeRunId) return

        const state = typeof payload.state === 'string' ? payload.state : ''
        const messageObj =
          payload.message && typeof payload.message === 'object'
            ? (payload.message as Record<string, unknown>)
            : null
        const messageText = messageObj ? extractTextFromContent(messageObj.content) : ''

        if (messageText) {
          latestText = messageText
        } else if (typeof payload.deltaText === 'string' && payload.deltaText.length > 0) {
          latestText = payload.replace ? payload.deltaText : `${latestText}${payload.deltaText}`
        } else if (typeof payload.delta === 'string' && payload.delta.length > 0) {
          latestText += payload.delta
        } else if (typeof payload.text === 'string' && payload.text.length > 0) {
          latestText = payload.text
        }

        if (state === 'delta' || frame.event === 'chat.stream') {
          if (latestText) callbacks.onDelta?.(latestText)
          return
        }

        if (state === 'final' || state === 'done') {
          resolve({
            text: latestText.trim() || '（OpenClaw 返回了空回复）',
            protocol: 'gateway-ws',
            latencyMs: Date.now() - startedAt,
            ...issued
          })
          return
        }

        if (state === 'error' || state === 'aborted') {
          const errText =
            typeof payload.errorMessage === 'string'
              ? payload.errorMessage
              : typeof payload.error === 'string'
                ? payload.error
                : `OpenClaw 回复中断（${state}）`
          reject(new OpenClawError('server', errText))
        }
      })

      const sendFrame = {
        type: 'req',
        id: chatReqId,
        method: 'chat.send',
        params: {
          sessionKey,
          message: text,
          ...(rpcAttachments ? { attachments: rpcAttachments } : {}),
          idempotencyKey
        }
      }
      try {
        ws.send(JSON.stringify(sendFrame))
      } catch (err) {
        reject(new OpenClawError('network', `发送 chat.send 失败：${formatErrorMessage(err)}`))
      }
    }
  )
}

export async function listOpenClawSessions(
  options: OpenClawClientOptions,
  limit = 30
): Promise<SessionsListResult> {
  normalizeBaseUrl(options.serverUrl)
  const { payload, issuedDeviceToken, issuedScopes } = await callGatewayRpc(
    options,
    'sessions.list',
    {
      limit,
      includeDerivedTitles: true,
      includeLastMessage: true
    }
  )

  const rawList = Array.isArray(payload?.sessions)
    ? payload.sessions
    : Array.isArray(payload?.rows)
      ? payload.rows
      : Array.isArray(payload?.items)
        ? payload.items
        : []

  const sessions: OpenClawSessionSummary[] = []
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const key =
      typeof rec.key === 'string' && rec.key.trim()
        ? rec.key.trim()
        : typeof rec.sessionKey === 'string' && rec.sessionKey.trim()
          ? rec.sessionKey.trim()
          : ''
    if (!key) continue

    const title =
      (typeof rec.label === 'string' && rec.label.trim()) ||
      (typeof rec.title === 'string' && rec.title.trim()) ||
      (typeof rec.derivedTitle === 'string' && rec.derivedTitle.trim()) ||
      (typeof rec.displayName === 'string' && rec.displayName.trim()) ||
      key

    const updatedAt =
      typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt)
        ? rec.updatedAt
        : typeof rec.lastInteractionAt === 'number' && Number.isFinite(rec.lastInteractionAt)
          ? rec.lastInteractionAt
          : null

    const preview =
      typeof rec.lastMessagePreview === 'string'
        ? rec.lastMessagePreview.trim()
        : typeof rec.lastMessage === 'string'
          ? rec.lastMessage.trim()
          : ''

    sessions.push({
      key,
      title,
      updatedAt,
      ...(preview ? { preview } : {})
    })
  }

  sessions.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  return {
    sessions,
    ...(issuedDeviceToken ? { issuedDeviceToken } : {}),
    ...(issuedScopes ? { issuedScopes } : {})
  }
}

export async function loadOpenClawHistory(
  options: OpenClawClientOptions,
  sessionKey: string,
  limit = 60,
  offset = 0
): Promise<ChatHistoryLoadResult> {
  normalizeBaseUrl(options.serverUrl)
  const targetKey = sessionKey.trim() || 'agent:main:main'
  const { payload, issuedDeviceToken, issuedScopes } = await callGatewayRpc(
    options,
    'chat.history',
    {
      sessionKey: targetKey,
      limit,
      ...(offset > 0 ? { offset } : {})
    }
  )

  const rawMessages = Array.isArray(payload?.messages) ? payload.messages : []
  const messages: ChatMessage[] = []
  let index = 0
  for (const row of rawMessages) {
    index += 1
    if (!row || typeof row !== 'object') continue
    const rec = row as Record<string, unknown>
    const role = rec.role === 'user' || rec.role === 'assistant' ? rec.role : null
    if (!role) continue

    const text = extractTextFromContent(rec.content).trim()
    if (!text) continue

    const id =
      (typeof rec.id === 'string' && rec.id.trim()) ||
      (typeof rec.messageId === 'string' && rec.messageId.trim()) ||
      `hist-${offset}-${index}`

    const createdAt =
      typeof rec.timestamp === 'number' && Number.isFinite(rec.timestamp)
        ? rec.timestamp
        : typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
          ? rec.createdAt
          : Date.now()

    messages.push({
      id,
      role,
      content: text,
      createdAt,
      protocol: 'gateway-ws'
    })
  }

  const hasMore = Boolean(payload?.hasMore)
  const nextOffset =
    typeof payload?.nextOffset === 'number' && Number.isFinite(payload.nextOffset)
      ? payload.nextOffset
      : hasMore
        ? offset + rawMessages.length
        : null
  const totalMessages =
    typeof payload?.totalMessages === 'number' && Number.isFinite(payload.totalMessages)
      ? payload.totalMessages
      : null

  return {
    messages,
    sessionKey: targetKey,
    hasMore,
    nextOffset,
    totalMessages,
    ...(issuedDeviceToken ? { issuedDeviceToken } : {}),
    ...(issuedScopes ? { issuedScopes } : {})
  }
}

export async function abortOpenClawChat(
  options: OpenClawClientOptions,
  sessionKey: string
): Promise<void> {
  normalizeBaseUrl(options.serverUrl)
  await callGatewayRpc(options, 'chat.abort', {
    sessionKey: sessionKey.trim() || 'agent:main:main'
  })
}

function buildAuthHeaders(token?: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  }
  const clean = token?.trim()
  if (clean) {
    headers.Authorization = `Bearer ${clean}`
  }
  return headers
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (externalSignal?.aborted) {
    throw new OpenClawError('timeout', '请求已取消')
  }
  externalSignal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal })
  } catch (err) {
    if (controller.signal.aborted) {
      throw new OpenClawError('timeout', `HTTP 请求超时（${Math.round(timeoutMs / 1000)}s）`)
    }
    throw new OpenClawError('network', `无法连接 ${url}：${formatErrorMessage(err)}`)
  } finally {
    clearTimeout(timer)
    externalSignal?.removeEventListener('abort', onAbort)
  }
}

async function pingOpenAiHttp(options: OpenClawClientOptions): Promise<PingResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const { modelsUrl, healthUrl, chatUrl } = deriveHttpEndpoints(options.serverUrl)
  const headers = buildAuthHeaders(options.token)
  const startedAt = Date.now()

  const res = await fetchWithTimeout(
    fetchImpl,
    modelsUrl,
    { method: 'GET', headers },
    options.timeoutMs,
    options.signal
  )
  const latencyMs = Date.now() - startedAt

  if (res.ok) {
    return {
      ok: true,
      protocol: 'openai-http',
      latencyMs,
      detail: `已通过 OpenAI HTTP 接口连接（${latencyMs}ms）`
    }
  }
  if (res.status === 401 || res.status === 403) {
    throw new OpenClawError('auth', `HTTP 鉴权失败（${res.status}），请检查 Gateway Token 是否正确`)
  }

  const healthRes = await fetchWithTimeout(
    fetchImpl,
    healthUrl,
    { method: 'GET', headers },
    options.timeoutMs,
    options.signal
  )
  const totalLatency = Date.now() - startedAt
  if (healthRes.ok) {
    return {
      ok: true,
      protocol: 'openai-http',
      latencyMs: totalLatency,
      detail: `已连通 OpenClaw HTTP 服务（/health OK，对话端点 ${chatUrl}，${totalLatency}ms）`
    }
  }
  if (healthRes.status === 401 || healthRes.status === 403) {
    throw new OpenClawError(
      'auth',
      `HTTP 鉴权失败（${healthRes.status}），请检查 Gateway Token 是否正确`
    )
  }
  throw new OpenClawError(
    'protocol',
    `HTTP 探测返回 ${res.status} / ${healthRes.status}；若使用 HTTP 对话，请确认云端 OpenClaw 已开启 gateway.http.endpoints.chatCompletions.enabled`
  )
}

function buildHttpUserContent(
  text: string,
  attachments: readonly ChatAttachmentInput[] | undefined
): string | Array<Record<string, unknown>> {
  if (!attachments || attachments.length === 0) return text

  const parts: Array<Record<string, unknown>> = []
  let textBuffer = text
  for (const item of attachments) {
    const rawBase64 = stripDataUrlPrefix(item.contentBase64)
    if (item.mimeType.startsWith('image/')) {
      parts.push({
        type: 'image_url',
        image_url: { url: `data:${item.mimeType};base64,${rawBase64}` }
      })
    } else if (/^text\/|json|xml|javascript|typescript|yaml|markdown/i.test(item.mimeType)) {
      const decoded = Buffer.from(rawBase64, 'base64').toString('utf8').slice(0, 32_000)
      textBuffer = `${textBuffer ? `${textBuffer}\n\n` : ''}[附件：${item.fileName}]\n\`\`\`\n${decoded}\n\`\`\``
    } else {
      textBuffer = `${textBuffer ? `${textBuffer}\n\n` : ''}[附件：${item.fileName} (${item.mimeType})]`
    }
  }
  if (textBuffer.trim()) {
    parts.unshift({ type: 'text', text: textBuffer.trim() })
  }
  if (parts.length === 1 && parts[0]?.type === 'text') {
    return String(parts[0].text)
  }
  return parts
}

async function chatOpenAiHttp(
  options: OpenClawClientOptions,
  history: readonly ChatMessage[],
  text: string,
  attachments?: readonly ChatAttachmentInput[]
): Promise<ChatResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const { chatUrl } = deriveHttpEndpoints(options.serverUrl)
  const headers = buildAuthHeaders(options.token)
  const startedAt = Date.now()

  const recentMessages: Array<{ role: string; content: unknown }> = history
    .filter((m) => !m.error && m.content.trim().length > 0)
    .slice(-24)
    .map((m) => ({ role: m.role, content: m.content }))

  const userContent = buildHttpUserContent(text, attachments)
  if (
    recentMessages.length > 0 &&
    recentMessages[recentMessages.length - 1]?.role === 'user' &&
    recentMessages[recentMessages.length - 1]?.content === text
  ) {
    recentMessages[recentMessages.length - 1] = { role: 'user', content: userContent }
  } else {
    recentMessages.push({ role: 'user', content: userContent })
  }

  const res = await fetchWithTimeout(
    fetchImpl,
    chatUrl,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: options.model.trim() || 'openclaw:main',
        messages: recentMessages,
        stream: false
      })
    },
    options.timeoutMs,
    options.signal
  )

  if (res.status === 401 || res.status === 403) {
    throw new OpenClawError('auth', `OpenClaw HTTP 鉴权失败（${res.status}），请检查 Token`)
  }
  if (res.status === 404 || res.status === 405) {
    throw new OpenClawError(
      'protocol',
      `端点 ${chatUrl} 返回 ${res.status}：请在云端 OpenClaw 开启 gateway.http.endpoints.chatCompletions.enabled，或改用 Gateway WebSocket 模式`
    )
  }
  if (!res.ok) {
    const bodyText = (await res.text().catch(() => '')).slice(0, 240)
    throw new OpenClawError(
      'server',
      `OpenClaw HTTP 返回 ${res.status}${bodyText ? `：${bodyText}` : ''}`
    )
  }

  let json: Record<string, unknown>
  try {
    json = (await res.json()) as Record<string, unknown>
  } catch {
    throw new OpenClawError('protocol', 'OpenClaw HTTP 返回了非 JSON 响应')
  }

  const choices = Array.isArray(json.choices) ? json.choices : []
  const first = choices[0] as Record<string, unknown> | undefined
  const message =
    first && typeof first.message === 'object' && first.message
      ? (first.message as Record<string, unknown>)
      : null
  const reply =
    extractTextFromContent(message?.content) ||
    (typeof json.output_text === 'string' ? json.output_text : '')

  return {
    text: reply.trim() || '（OpenClaw 返回了空回复）',
    protocol: 'openai-http',
    latencyMs: Date.now() - startedAt
  }
}

export async function pingOpenClaw(options: OpenClawClientOptions): Promise<PingResult> {
  normalizeBaseUrl(options.serverUrl)
  if (options.protocol === 'gateway-ws') {
    return await pingGatewayWs(options)
  }
  if (options.protocol === 'openai-http') {
    return await pingOpenAiHttp(options)
  }

  const httpFirst =
    options.preferredProtocol === 'openai-http' || isExplicitHttpChatUrl(options.serverUrl)
  const first = httpFirst ? pingOpenAiHttp : pingGatewayWs
  const second = httpFirst ? pingGatewayWs : pingOpenAiHttp

  try {
    return await first(options)
  } catch (firstErr) {
    if (firstErr instanceof OpenClawError && firstErr.code === 'auth') {
      throw firstErr
    }
    try {
      return await second(options)
    } catch (secondErr) {
      if (secondErr instanceof OpenClawError && secondErr.code === 'auth') {
        throw secondErr
      }
      throw new OpenClawError(
        'network',
        `自动探测失败：WS 与 HTTP 均未连通（首选错误：${formatErrorMessage(firstErr)}；回退错误：${formatErrorMessage(secondErr)}）`
      )
    }
  }
}

export async function sendOpenClawChat(
  options: OpenClawClientOptions,
  history: readonly ChatMessage[],
  text: string,
  attachments?: readonly ChatAttachmentInput[],
  callbacks: SendChatCallbacks = {}
): Promise<ChatResult> {
  normalizeBaseUrl(options.serverUrl)
  const cleanText = text.trim()
  const hasAttachments = Boolean(attachments && attachments.length > 0)
  if (!cleanText && !hasAttachments) {
    throw new OpenClawError('config', '消息内容或附件不能为空')
  }

  if (options.protocol === 'gateway-ws') {
    return await chatGatewayWs(options, cleanText, attachments, callbacks)
  }
  if (options.protocol === 'openai-http') {
    return await chatOpenAiHttp(options, history, cleanText, attachments)
  }

  const httpFirst =
    options.preferredProtocol === 'openai-http' || isExplicitHttpChatUrl(options.serverUrl)
  if (httpFirst) {
    try {
      return await chatOpenAiHttp(options, history, cleanText, attachments)
    } catch (err) {
      if (err instanceof OpenClawError && (err.code === 'auth' || err.code === 'server')) {
        throw err
      }
      return await chatGatewayWs(options, cleanText, attachments, callbacks)
    }
  }

  let receivedDelta = false
  try {
    return await chatGatewayWs(options, cleanText, attachments, {
      onRunId: callbacks.onRunId,
      onDelta: (partial) => {
        receivedDelta = true
        callbacks.onDelta?.(partial)
      }
    })
  } catch (err) {
    if (
      receivedDelta ||
      (err instanceof OpenClawError && (err.code === 'auth' || err.code === 'server'))
    ) {
      throw err
    }
    return await chatOpenAiHttp(options, history, cleanText, attachments)
  }
}
