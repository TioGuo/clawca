import {
  type GatewayConnectionConfig,
  type GatewayFrame,
  type PersistentGatewayClient
} from './gateway-session'
import {
  CLAWCA_VERSION,
  type ChatAttachmentInput,
  type ChatAttachmentMeta,
  type ChatMessage,
  type OpenClawModelOption,
  type OpenClawProtocol,
  type OpenClawSessionSummary,
  type OpenClawThinkingOption
} from './protocol'
import {
  buildDeviceAuthPayload,
  signDeviceAuthPayload,
  type DeviceIdentity
} from './setup-code'
import { assertTlsFingerprint, redactSensitiveText, redactUrl } from './security'

export interface OpenClawClientOptions {
  serverUrl: string
  token?: string | null
  bootstrapToken?: string | null
  deviceToken?: string | null
  deviceScopes?: readonly string[] | null
  deviceIdentity?: DeviceIdentity | null
  tlsFingerprint?: string
  protocol: OpenClawProtocol
  preferredProtocol?: 'gateway-ws' | 'openai-http' | null
  sessionKey: string
  model: string
  thinkingLevel?: string | null
  timeoutMs: number
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  WebSocketImpl?: typeof WebSocket
  persistentClient?: PersistentGatewayClient
  beforeDispatch?: () => Promise<void>
  idempotencyKey?: string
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

export interface ModelsListResult {
  models: OpenClawModelOption[]
  issuedDeviceToken?: string
  issuedScopes?: string[]
}

export interface SendChatCallbacks {
  onDispatch?: () => void
  onDelta?: (partialText: string) => void
  onRunId?: (runId: string) => void
  onActivity?: () => void
}

export class OpenClawError extends Error {
  readonly code: 'config' | 'auth' | 'network' | 'timeout' | 'protocol' | 'server'

  constructor(
    code: 'config' | 'auth' | 'network' | 'timeout' | 'protocol' | 'server',
    message: string
  ) {
    super(redactSensitiveText(message))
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
    throw new OpenClawError('config', `服务地址格式无效：${redactUrl(trimmed)}`)
  }
  if (url.username || url.password) {
    throw new OpenClawError('config', '服务地址不能包含用户名或密码，请将凭据单独保存在配置中')
  }
  if (url.search || url.hash) {
    throw new OpenClawError('config', '服务地址不能包含查询参数或片段，请将凭据单独保存在配置中')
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

export const MAX_ATTACHMENT_COUNT = 8
export const MAX_ATTACHMENT_BYTES = 6 * 1024 * 1024
export const MAX_ATTACHMENT_BASE64_BYTES = 8 * 1024 * 1024
const MAX_ATTACHMENT_NAME_LENGTH = 256
const MAX_ATTACHMENT_MIME_LENGTH = 128

export function validateChatAttachments(attachments: readonly ChatAttachmentInput[] | undefined): ChatAttachmentInput[] {
  if (!attachments || attachments.length === 0) return []
  if (attachments.length > MAX_ATTACHMENT_COUNT) {
    throw new OpenClawError('config', `附件数量不能超过 ${MAX_ATTACHMENT_COUNT} 个`)
  }
  let encodedBytes = 0
  return attachments.map((item) => {
    if (!item || typeof item !== 'object') {
      throw new OpenClawError('config', '附件格式无效')
    }
    if (typeof item.contentBase64 !== 'string' || item.contentBase64.length > MAX_ATTACHMENT_BASE64_BYTES) {
      throw new OpenClawError('config', `附件编码内容不能超过 ${MAX_ATTACHMENT_BASE64_BYTES} 字节`)
    }
    encodedBytes += item.contentBase64.length
    if (encodedBytes > MAX_ATTACHMENT_BASE64_BYTES) {
      throw new OpenClawError('config', `附件编码总大小不能超过 ${MAX_ATTACHMENT_BASE64_BYTES} 字节`)
    }
    if (
      typeof item.sizeBytes !== 'number' ||
      !Number.isFinite(item.sizeBytes) ||
      item.sizeBytes < 0 ||
      item.sizeBytes > MAX_ATTACHMENT_BYTES
    ) {
      throw new OpenClawError('config', `单个附件大小不能超过 ${MAX_ATTACHMENT_BYTES} 字节`)
    }
    if (typeof item.fileName !== 'string' || item.fileName.length > MAX_ATTACHMENT_NAME_LENGTH) {
      throw new OpenClawError('config', '附件文件名过长或格式无效')
    }
    if (typeof item.mimeType !== 'string' || item.mimeType.length > MAX_ATTACHMENT_MIME_LENGTH) {
      throw new OpenClawError('config', '附件 MIME 类型过长或格式无效')
    }
    return item
  })
}

export function toAttachmentMeta(attachments: readonly ChatAttachmentInput[] | undefined): ChatAttachmentMeta[] {
  return validateChatAttachments(attachments).map((item) => ({
    fileName: item.fileName || 'attachment',
    mimeType: item.mimeType || 'application/octet-stream',
    sizeBytes: item.sizeBytes,
    isImage: item.mimeType.startsWith('image/')
  }))
}

export function formatRpcAttachments(attachments: readonly ChatAttachmentInput[] | undefined) {
  const clean = validateChatAttachments(attachments)
  if (clean.length === 0) return undefined
  return clean.map((item) => ({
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
  raw = redactSensitiveText(raw)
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
  return redactSensitiveText(err)
}

export function buildGatewayConfig(options: OpenClawClientOptions): GatewayConnectionConfig {
  return {
    serverUrl: options.serverUrl,
    wsUrl: deriveWsUrl(options.serverUrl),
    token: options.token,
    bootstrapToken: options.bootstrapToken,
    deviceToken: options.deviceToken,
    deviceScopes: options.deviceScopes,
    deviceIdentity: options.deviceIdentity,
    tlsFingerprint: options.tlsFingerprint,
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
      resetTimeout: () => void
    }
  ) => void
): Promise<T> {
  const WsCtor = options.WebSocketImpl ?? globalThis.WebSocket
  if (typeof WsCtor !== 'function') {
    throw new OpenClawError('protocol', '当前运行时不支持 WebSocket，请切换为 OpenAI HTTP 模式')
  }

  if (options.signal?.aborted) throw new OpenClawError('timeout', '请求已取消')
  await assertTlsFingerprint(options.serverUrl, options.tlsFingerprint, options.timeoutMs)
  const wsUrl = deriveWsUrl(options.serverUrl)
  const connectId = randomId('connect')

  return await new Promise<T>((resolvePromise, rejectPromise) => {
    let settled = false
    let connected = false
    let connectSent = false
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined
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

    const armTimeout = () => {
      if (timeoutTimer !== null) clearTimeout(timeoutTimer)
      timeoutTimer = setTimeout(() => {
        reject(
          new OpenClawError(
            'timeout',
            connected
              ? `等待 OpenClaw 响应超时（无新进展已超过 ${Math.round(options.timeoutMs / 1000)}s，可在配置中调大超时时间）`
              : `连接 OpenClaw Gateway 超时（${Math.round(options.timeoutMs / 1000)}s）`
          )
        )
      }, options.timeoutMs)
    }
    armTimeout()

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
            version: CLAWCA_VERSION,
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
            armTimeout()
            onConnected(ws, frame.payload, {
              setMessageHandler: (fn) => {
                extraHandler = fn
              },
              resolve,
              reject,
              resetTimeout: armTimeout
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

// A chat event can beat the chat.send acknowledgement (including in the same JS tick).
function createChatReceiver(
  sessionKey: string, startedAt: number, issued: Pick<ChatResult, 'issuedDeviceToken' | 'issuedScopes'>,
  callbacks: SendChatCallbacks, resolve: (result: ChatResult) => void, reject: (err: Error) => void
) {
  let runId = ''
  let latestText = ''
  let finished = false
  const early: GatewayFrame[] = []
  let earlySize = 0

  const fail = (error: Error) => {
    finished = true
    early.length = 0
    reject(error)
  }
  const receive = (frame: GatewayFrame) => {
    if (finished || frame.type !== 'event') return
    const p = frame.payload
    if (!p || typeof p !== 'object') return

    // Any agent / tool / thinking progress event for this session/run keeps the long-task watchdog alive.
    if (frame.event !== 'chat' && frame.event !== 'chat.stream') {
      const ev = String(frame.event || '')
      if (ev === 'agent' || ev === 'tool' || ev.startsWith('agent.') || ev.startsWith('chat.')) {
        const matchesRun = Boolean(runId && typeof p.runId === 'string' && p.runId === runId)
        const matchesSession = p.sessionKey === sessionKey
        if (matchesRun || (matchesSession && (!runId || !p.runId || p.runId === runId))) {
          callbacks.onActivity?.()
        }
      }
      return
    }

    if (p.sessionKey !== sessionKey || typeof p.runId !== 'string' || !p.runId.trim()) return
    if (!runId) {
      callbacks.onActivity?.()
      earlySize += JSON.stringify(frame).length
      if (early.length >= 128 || earlySize > 1024 * 1024) {
        fail(new OpenClawError('protocol', '确认运行前收到过多事件，请核对云端历史'))
      } else {
        early.push(frame)
      }
      return
    }
    if (p.runId !== runId) return
    callbacks.onActivity?.()
    const message = p.message && typeof p.message === 'object' ? p.message as Record<string, unknown> : null
    const content = message ? extractTextFromContent(message.content) : ''
    if (content) latestText = content
    else if (typeof p.deltaText === 'string' && p.deltaText) latestText = p.replace ? p.deltaText : latestText + p.deltaText
    else if (typeof p.delta === 'string' && p.delta) latestText += p.delta
    else if (typeof p.text === 'string' && p.text) latestText = p.text

    if (p.state === 'error' || p.state === 'aborted') {
      const message = typeof p.errorMessage === 'string' ? p.errorMessage :
        typeof p.error === 'string' ? p.error : p.state === 'aborted' ? '已停止生成' : 'OpenClaw 回复中断'
      fail(new OpenClawError('server', message))
    } else if (p.state === 'final' || p.state === 'done') {
      finished = true
      resolve({
        text: latestText.trim() || '（OpenClaw 返回了空回复）',
        protocol: 'gateway-ws', latencyMs: Date.now() - startedAt,
        ...(issued.issuedDeviceToken ? { issuedDeviceToken: issued.issuedDeviceToken } : {}),
        ...(issued.issuedScopes ? { issuedScopes: issued.issuedScopes } : {})
      })
    } else if (latestText && (p.state === 'delta' || frame.event === 'chat.stream')) {
      callbacks.onDelta?.(latestText)
    }
  }

  const acknowledge = (id: unknown) => {
    if (finished || runId) return
    if (typeof id !== 'string' || !id.trim()) {
      fail(new OpenClawError('protocol', 'chat.send 未返回 runId，请核对云端历史'))
      return
    }
    runId = id
    callbacks.onActivity?.()
    callbacks.onRunId?.(id)
    for (const frame of early) receive(frame)
    early.length = 0
  }
  return { receive, acknowledge }
}

async function chatGatewayWs(
  options: OpenClawClientOptions,
  text: string,
  attachments: readonly ChatAttachmentInput[] | undefined,
  callbacks: SendChatCallbacks = {}
): Promise<ChatResult> {
  const startedAt = Date.now()
  const idempotencyKey = options.idempotencyKey ?? randomId('idem')
  const sessionKey = options.sessionKey.trim() || 'agent:main:main'
  const thinking = options.thinkingLevel?.trim() || undefined
  const rpcAttachments = formatRpcAttachments(attachments)

  if (options.persistentClient && !options.bootstrapToken) {
    const client = options.persistentClient
    const cfg = buildGatewayConfig(options)
    const hello = await client.ensureConnected(cfg, options.signal)

    return await new Promise<ChatResult>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | null = null

      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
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

      const armIdleTimer = () => {
        if (settled) return
        if (timer !== null) clearTimeout(timer)
        timer = setTimeout(() => {
          fail(
            new OpenClawError(
              'timeout',
              `等待 OpenClaw 响应超时（无新进展已超过 ${Math.round(options.timeoutMs / 1000)}s，可在配置中调大超时时间）`
            )
          )
        }, options.timeoutMs)
      }

      const onAbort = () => fail(new OpenClawError('timeout', '请求已取消'))
      if (options.signal?.aborted) {
        reject(new OpenClawError('timeout', '请求已取消'))
        return
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      armIdleTimer()

      const receiver = createChatReceiver(
        sessionKey,
        startedAt,
        hello,
        {
          ...callbacks,
          onActivity: () => {
            armIdleTimer()
            callbacks.onActivity?.()
          }
        },
        done,
        fail
      )
      const unsub = client.addEventListener(receiver.receive)

      callbacks.onDispatch?.()
      void client
        .request(
          cfg,
          'chat.send',
          {
            sessionKey,
            message: text,
            ...(thinking ? { thinking } : {}),
            ...(rpcAttachments ? { attachments: rpcAttachments } : {}),
            idempotencyKey
          },
          { timeoutMs: Math.min(options.timeoutMs, 30_000), signal: options.signal,
            beforeDispatch: options.beforeDispatch }
        )
        .then(({ payload }) => {
          if (!settled) receiver.acknowledge(payload?.runId)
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
    (ws, helloPayload, { setMessageHandler, resolve, reject, resetTimeout }) => {
      const issued = extractIssuedAuth(helloPayload)
      const receiver = createChatReceiver(
        sessionKey,
        startedAt,
        issued,
        {
          ...callbacks,
          onActivity: () => {
            resetTimeout()
            callbacks.onActivity?.()
          }
        },
        resolve,
        reject
      )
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
          receiver.acknowledge(frame.payload?.runId)
          return
        }
        receiver.receive(frame)
      })

      const sendFrame = {
        type: 'req',
        id: chatReqId,
        method: 'chat.send',
        params: {
          sessionKey,
          message: text,
          ...(thinking ? { thinking } : {}),
          ...(rpcAttachments ? { attachments: rpcAttachments } : {}),
          idempotencyKey
        }
      }
      try {
        callbacks.onDispatch?.()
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

    const rawModel =
      typeof rec.modelOverride === 'string' && rec.modelOverride.trim()
        ? rec.modelOverride.trim()
        : typeof rec.model === 'string' && rec.model.trim()
          ? rec.model.trim()
          : null
    const rawProvider =
      typeof rec.providerOverride === 'string' && rec.providerOverride.trim()
        ? rec.providerOverride.trim()
        : typeof rec.modelProvider === 'string' && rec.modelProvider.trim()
          ? rec.modelProvider.trim()
          : null
    const sessionModel =
      rawModel && rawProvider && !rawModel.includes('/') ? `${rawProvider}/${rawModel}` : rawModel
    const sessionThinking =
      typeof rec.thinkingLevel === 'string' && rec.thinkingLevel.trim()
        ? rec.thinkingLevel.trim()
        : null

    sessions.push({
      key,
      title,
      updatedAt,
      ...(preview ? { preview } : {}),
      ...(sessionModel ? { model: sessionModel } : {}),
      ...(sessionThinking ? { thinkingLevel: sessionThinking } : {})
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
          : 0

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

function parseThinkingLevels(raw: unknown): OpenClawThinkingOption[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: OpenClawThinkingOption[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      out.push({ id: item.trim(), label: item.trim() })
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>
      const id = typeof rec.id === 'string' ? rec.id.trim() : ''
      if (!id) continue
      const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : id
      out.push({ id, label })
    }
  }
  return out.length > 0 ? out : undefined
}

export async function listOpenClawModels(
  options: OpenClawClientOptions,
  refresh = false
): Promise<ModelsListResult> {
  normalizeBaseUrl(options.serverUrl)
  const useHttp =
    options.protocol === 'openai-http' ||
    (options.protocol === 'auto' &&
      (options.preferredProtocol === 'openai-http' || isExplicitHttpChatUrl(options.serverUrl)))

  if (useHttp) {
    const fetchImpl = options.fetchImpl ?? globalThis.fetch
    const { modelsUrl } = deriveHttpEndpoints(options.serverUrl)
    const headers = buildAuthHeaders(options.token)
    const res = await fetchWithTimeout(
      fetchImpl,
      modelsUrl,
      { method: 'GET', headers },
      Math.min(options.timeoutMs, 20_000),
      options.signal
    )
    if (!res.ok) {
      throw new OpenClawError(
        res.status === 401 || res.status === 403 ? 'auth' : 'server',
        `读取模型列表失败（HTTP ${res.status}）`
      )
    }
    let json: Record<string, unknown> = {}
    try {
      json = JSON.parse(res.bodyText || '{}') as Record<string, unknown>
    } catch {
      json = {}
    }
    const rawList = Array.isArray(json.data)
      ? json.data
      : Array.isArray(json.models)
        ? json.models
        : []
    const models: OpenClawModelOption[] = []
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const id = typeof rec.id === 'string' ? rec.id.trim() : ''
      if (!id) continue
      const provider =
        typeof rec.owned_by === 'string' && rec.owned_by.trim()
          ? rec.owned_by.trim()
          : id.includes('/')
            ? id.split('/')[0]!
            : 'openai'
      models.push({
        id,
        name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : id,
        provider,
        available: true
      })
    }
    return { models }
  }

  const params: Record<string, unknown> = {}
  const sessionKey = options.sessionKey.trim()
  if (sessionKey) params.sessionKey = sessionKey
  if (refresh) params.refresh = true

  const { payload, issuedDeviceToken, issuedScopes } = await callGatewayRpc(
    options,
    'models.list',
    params
  )

  const rawModels = Array.isArray(payload?.models) ? payload.models : []
  const seen = new Set<string>()
  const models: OpenClawModelOption[] = []
  for (const item of rawModels) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const rawId = typeof rec.id === 'string' ? rec.id.trim() : ''
    if (!rawId) continue
    const provider = typeof rec.provider === 'string' ? rec.provider.trim() : ''
    const fullId = provider && !rawId.includes('/') ? `${provider}/${rawId}` : rawId
    if (seen.has(fullId)) continue
    seen.add(fullId)
    const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : rawId
    const alias = typeof rec.alias === 'string' && rec.alias.trim() ? rec.alias.trim() : undefined
    const thinkingLevels = parseThinkingLevels(rec.thinkingLevels)
    const thinkingDefault =
      typeof rec.thinkingDefault === 'string' && rec.thinkingDefault.trim()
        ? rec.thinkingDefault.trim()
        : undefined
    models.push({
      id: fullId,
      name,
      provider: provider || (fullId.includes('/') ? fullId.split('/')[0]! : 'openclaw'),
      ...(alias ? { alias } : {}),
      ...(typeof rec.available === 'boolean' ? { available: rec.available } : {}),
      ...(typeof rec.reasoning === 'boolean' ? { reasoning: rec.reasoning } : {}),
      ...(thinkingLevels ? { thinkingLevels } : {}),
      ...(thinkingDefault ? { thinkingDefault } : {})
    })
  }

  return {
    models,
    ...(issuedDeviceToken ? { issuedDeviceToken } : {}),
    ...(issuedScopes ? { issuedScopes } : {})
  }
}

export async function patchOpenClawSession(
  options: OpenClawClientOptions,
  patch: { model?: string | null; thinkingLevel?: string | null }
): Promise<{
  issuedDeviceToken?: string
  issuedScopes?: string[]
}> {
  normalizeBaseUrl(options.serverUrl)
  const params: Record<string, unknown> = {
    key: options.sessionKey.trim() || 'agent:main:main'
  }
  if (patch.model !== undefined) {
    params.model = patch.model && patch.model.trim() ? patch.model.trim() : null
  }
  if (patch.thinkingLevel !== undefined) {
    params.thinkingLevel =
      patch.thinkingLevel && patch.thinkingLevel.trim() ? patch.thinkingLevel.trim() : null
  }
  const { issuedDeviceToken, issuedScopes } = await callGatewayRpc(
    options,
    'sessions.patch',
    params
  )
  return {
    ...(issuedDeviceToken ? { issuedDeviceToken } : {}),
    ...(issuedScopes ? { issuedScopes } : {})
  }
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
): Promise<{ ok: boolean; status: number; bodyText: string }> {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (externalSignal?.aborted) {
    throw new OpenClawError('timeout', '请求已取消')
  }
  externalSignal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    // fetch resolves at headers. Keep both abort sources active until the body is consumed.
    const response = await fetchImpl(url, { ...init, signal: controller.signal })
    const { ok, status } = response
    let bodyText = ''
    if (init.method === 'POST' && ![401, 403, 404, 405].includes(status)) {
      // A custom fetch adapter may return a stream detached from the request signal.
      controller.signal.throwIfAborted()
      const aborted = new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
      })
      bodyText = await Promise.race([response.text(), aborted])
    } else {
      void response.body?.cancel().catch(() => {})
    }
    controller.signal.throwIfAborted()
    return { ok, status, bodyText }
  } catch (err) {
    if (externalSignal?.aborted) throw new OpenClawError('timeout', '请求已取消')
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
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey
  const startedAt = Date.now()

  const recentMessages: Array<{ role: string; content: unknown }> = history
    .filter((m) => !m.error && !m.failedSend && m.content.trim().length > 0)
    .slice(-24)
    .map((m) => ({ role: m.role, content: m.content }))

  const userContent = buildHttpUserContent(text, attachments)
  recentMessages.push({ role: 'user', content: userContent })

  const rawThinking = options.thinkingLevel?.trim().toLowerCase()
  const httpReasoningEffort =
    rawThinking === 'minimal' ||
    rawThinking === 'low' ||
    rawThinking === 'medium' ||
    rawThinking === 'high' ||
    rawThinking === 'xhigh'
      ? rawThinking
      : rawThinking === 'max'
        ? 'high'
        : undefined

  if (options.beforeDispatch) await options.beforeDispatch()
  const res = await fetchWithTimeout(
    fetchImpl,
    chatUrl,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: options.model.trim() || 'openclaw:main',
        messages: recentMessages,
        stream: false,
        ...(httpReasoningEffort ? { reasoning_effort: httpReasoningEffort } : {})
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
    const bodyText = res.bodyText.slice(0, 240)
    throw new OpenClawError(
      'server',
      `OpenClaw HTTP 返回 ${res.status}${bodyText ? `：${bodyText}` : ''}`
    )
  }

  let json: Record<string, unknown>
  try {
    json = JSON.parse(res.bodyText) as Record<string, unknown>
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
  if (options.signal?.aborted) throw new OpenClawError('timeout', '请求已取消')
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
    if (options.signal?.aborted || (firstErr instanceof OpenClawError && firstErr.code === 'auth')) {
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
  if (options.signal?.aborted) throw new OpenClawError('timeout', '请求已取消')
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
  // Once dispatch starts the server may have accepted the turn, even without a runId.
  if (httpFirst) return await chatOpenAiHttp(options, history, cleanText, attachments)
  let dispatched = false
  try {
    return await chatGatewayWs(options, cleanText, attachments, {
      ...callbacks,
      onDispatch: () => {
        dispatched = true
        callbacks.onDispatch?.()
      }
    })
  } catch (err) {
    if (
      dispatched || options.signal?.aborted ||
      (err instanceof OpenClawError && (err.code === 'auth' || err.code === 'server'))
    ) throw err
    return await chatOpenAiHttp(options, history, cleanText, attachments)
  }
}
