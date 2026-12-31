import type { GatewayFrame } from './gateway-session'
import { CLAWCA_VERSION } from './protocol'
import {
  buildDeviceAuthPayload,
  signDeviceAuthPayload,
  type DeviceIdentity
} from './setup-code'
import { assertTlsFingerprint, redactSensitiveText, redactUrl } from './security'

export const ORCA_NODE_CAPS = ['orca'] as const

export const ORCA_NODE_COMMANDS = [
  'orca.status',
  'orca.list_projects',
  'orca.list_agents',
  'orca.spawn_agent',
  'orca.send_agent',
  'orca.read_agent',
  'orca.subscribe_agent',
  'orca.unsubscribe_agent',
  'orca.close_agent',
  'orca.list_automations',
  'orca.create_automation',
  'orca.update_automation',
  'orca.delete_automation'
] as const

export type OrcaNodeCommand = (typeof ORCA_NODE_COMMANDS)[number]

export interface NodeConnectionConfig {
  serverUrl: string
  wsUrl: string
  token?: string | null
  bootstrapToken?: string | null
  deviceToken?: string | null
  deviceIdentity: DeviceIdentity
  tlsFingerprint?: string
  timeoutMs: number
  displayName?: string
  version?: string
}

export interface NodeHelloInfo {
  latencyMs: number
  protocol?: number
  issuedDeviceToken?: string
}

export interface NodeInvokeRequest {
  id: string
  nodeId: string
  command: string
  params: Record<string, unknown>
  timeoutMs?: number
}

export interface NodeInvokeResponse {
  ok: boolean
  payload?: Record<string, unknown>
  error?: { code: string; message: string }
}

export type NodeLifecycleStatus = 'disconnected' | 'connecting' | 'connected' | 'pairing' | 'error'

export interface OpenClawNodeCallbacks {
  onStatus?: (state: NodeLifecycleStatus, detail?: string) => void
  onHello?: (info: NodeHelloInfo, serverUrl: string) => void
  onInvoke: (request: NodeInvokeRequest) => Promise<NodeInvokeResponse>
}

const NODE_CLIENT_ID = 'node-host'
const NODE_CLIENT_MODE = 'node'

function randomId(prefix: string): string {
  const suffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`
  return `${prefix}-${suffix}`
}

function looksLikePairingRequired(message: string): boolean {
  return /not.?paired|pairing.?required|pending.?approval|device.?not.?approved/i.test(message)
}

function looksLikeAuthFailure(message: string): boolean {
  return /unauthoriz|forbidden|invalid.?token|auth|token|not.?paired|pairing|401|403/i.test(message)
}

function formatNodeHandshakeError(raw: string): string {
  if (looksLikePairingRequired(raw)) {
    return `等待云端配对审批（${raw}）：请在云端 OpenClaw 执行 openclaw devices approve 或在「设置 → 设备」同意「Clawca Node (Orca)」`
  }
  if (/bootstrap|expired/i.test(raw)) {
    return `Node 设置码无效或已过期（${raw}）：请在 OpenClaw 重新生成设置码`
  }
  return `OpenClaw Node 握手失败：${raw}`
}

function extractIssuedDeviceToken(helloPayload: Record<string, unknown> | undefined): string | undefined {
  if (!helloPayload || typeof helloPayload.auth !== 'object' || !helloPayload.auth) {
    return undefined
  }
  const auth = helloPayload.auth as Record<string, unknown>
  return typeof auth.deviceToken === 'string' && auth.deviceToken.trim()
    ? auth.deviceToken.trim()
    : undefined
}

function parseInvokeParams(payload: Record<string, unknown>): Record<string, unknown> {
  if (typeof payload.paramsJSON === 'string' && payload.paramsJSON.trim()) {
    try {
      const parsed = JSON.parse(payload.paramsJSON) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      return {}
    }
  }
  if (payload.params && typeof payload.params === 'object' && !Array.isArray(payload.params)) {
    return payload.params as Record<string, unknown>
  }
  return {}
}

function nodeConfigSignature(cfg: NodeConnectionConfig): string {
  return JSON.stringify([
    cfg.serverUrl,
    cfg.wsUrl,
    cfg.token ?? '',
    cfg.bootstrapToken ?? '',
    cfg.deviceToken ?? '',
    cfg.deviceIdentity.deviceId,
    cfg.tlsFingerprint ?? ''
  ])
}

export class OpenClawNodeClient {
  private ws: WebSocket | null = null
  private connected = false
  private disposed = false
  private currentConfig: NodeConnectionConfig | null = null
  private currentSig = ''
  private connectPromise: Promise<NodeHelloInfo> | null = null
  private lastHello: NodeHelloInfo | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectAttempts = 0
  private stopReconnect = false

  constructor(
    private readonly callbacks: OpenClawNodeCallbacks,
    private readonly WebSocketImpl?: typeof WebSocket
  ) {}

  isConnected(): boolean {
    const WsCtor = this.WebSocketImpl ?? globalThis.WebSocket
    return Boolean(this.ws && this.connected && this.ws.readyState === WsCtor.OPEN)
  }

  sendEvent(event: string, payload: Record<string, unknown>): boolean {
    const ws = this.ws
    const WsCtor = this.WebSocketImpl ?? globalThis.WebSocket
    if (!ws || !this.connected || ws.readyState !== WsCtor.OPEN) return false
    const cleanEvent = event.trim()
    if (!cleanEvent) return false
    try {
      ws.send(
        JSON.stringify({
          type: 'req',
          id: randomId('node-evt'),
          method: 'node.event',
          params: {
            event: cleanEvent,
            payloadJSON: JSON.stringify(payload)
          }
        })
      )
      return true
    } catch {
      return false
    }
  }

  async ensureConnected(
    cfg: NodeConnectionConfig,
    signal?: AbortSignal
  ): Promise<NodeHelloInfo> {
    if (this.disposed) {
      throw new Error('Node client 已释放')
    }

    const nextSig = nodeConfigSignature(cfg)
    if (this.currentSig && this.currentSig !== nextSig) {
      this.disconnect(false)
    }
    this.currentConfig = cfg
    this.currentSig = nextSig
    this.stopReconnect = false

    if (this.isConnected() && this.lastHello) {
      return this.lastHello
    }

    if (!this.connectPromise) {
      this.clearReconnectTimer()
      const connecting = this.openAndHandshake(cfg).finally(() => {
        if (this.connectPromise === connecting) this.connectPromise = null
      })
      this.connectPromise = connecting
    }

    if (!signal) {
      return await this.connectPromise
    }
    if (signal.aborted) {
      throw new Error('请求已取消')
    }

    return await new Promise<NodeHelloInfo>((resolve, reject) => {
      const onAbort = () => reject(new Error('请求已取消'))
      signal.addEventListener('abort', onAbort, { once: true })
      this.connectPromise!.then(
        (info) => {
          signal.removeEventListener('abort', onAbort)
          resolve(info)
        },
        (err) => {
          signal.removeEventListener('abort', onAbort)
          reject(err)
        }
      )
    })
  }

  disconnect(preventReconnect = true): void {
    if (preventReconnect) {
      this.stopReconnect = true
    }
    this.clearReconnectTimer()
    this.connected = false
    this.lastHello = null

    this.connectPromise = null
    const oldWs = this.ws
    this.ws = null
    if (oldWs) {
      try {
        oldWs.close(1000, 'node-disconnect')
      } catch {
        // Ignore teardown errors.
      }
    }
    if (preventReconnect) {
      this.callbacks.onStatus?.('disconnected')
    }
  }

  dispose(): void {
    this.disposed = true
    this.disconnect(true)
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.stopReconnect || !this.currentConfig) return
    if (this.currentConfig.bootstrapToken) return
    if (this.reconnectTimer !== null) return

    const delays = [2000, 4000, 8000, 15000, 30000]
    const delayMs = delays[Math.min(this.reconnectAttempts, delays.length - 1)]
    this.reconnectAttempts += 1

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.disposed || this.stopReconnect || !this.currentConfig || this.isConnected()) return
      void this.ensureConnected(this.currentConfig).catch(() => {
        // Reconnect failures schedule the next attempt via error/close handlers.
      })
    }, delayMs)
  }

  private sendInvokeResult(
    ws: WebSocket,
    req: NodeInvokeRequest,
    response: NodeInvokeResponse
  ): void {
    const WsCtor = this.WebSocketImpl ?? globalThis.WebSocket
    if (ws !== this.ws || ws.readyState !== WsCtor.OPEN) return

    const params: Record<string, unknown> = {
      id: req.id,
      nodeId: req.nodeId,
      ok: response.ok
    }
    if (response.ok) {
      params.payloadJSON = JSON.stringify(response.payload ?? { ok: true })
    } else {
      params.error = response.error ?? { code: 'ACTION_FAILED', message: '命令执行失败' }
    }

    try {
      ws.send(
        JSON.stringify({
          type: 'req',
          id: randomId('node-res'),
          method: 'node.invoke.result',
          params
        })
      )
    } catch {
      // Socket closed mid-flight.
    }
  }

  private handleInvokeFrame(ws: WebSocket, cfg: NodeConnectionConfig, frame: GatewayFrame): void {
    const payload = frame.payload ?? {}
    const id = typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : ''
    const command =
      typeof payload.command === 'string' && payload.command.trim() ? payload.command.trim() : ''
    if (!id || !command) return

    const nodeId =
      typeof payload.nodeId === 'string' && payload.nodeId.trim()
        ? payload.nodeId.trim()
        : cfg.deviceIdentity.deviceId
    const timeoutMs =
      typeof payload.timeoutMs === 'number' && Number.isFinite(payload.timeoutMs)
        ? payload.timeoutMs
        : undefined

    const req: NodeInvokeRequest = {
      id,
      nodeId,
      command,
      params: parseInvokeParams(payload),
      ...(timeoutMs !== undefined ? { timeoutMs } : {})
    }

    void this.callbacks
      .onInvoke(req)
      .then((res) => {
        this.sendInvokeResult(ws, req, res)
      })
      .catch((err) => {
        this.sendInvokeResult(ws, req, {
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: err instanceof Error ? err.message : String(err)
          }
        })
      })
  }

  private async openAndHandshake(cfg: NodeConnectionConfig): Promise<NodeHelloInfo> {
    const WsCtor = this.WebSocketImpl ?? globalThis.WebSocket
    if (typeof WsCtor !== 'function') {
      throw new Error('当前运行时不支持 WebSocket')
    }

    try {
      await assertTlsFingerprint(cfg.wsUrl, cfg.tlsFingerprint, cfg.timeoutMs)
    } catch (err) {
      const detail = redactSensitiveText(err)
      this.callbacks.onStatus?.('error', detail)
      throw new Error(detail)
    }

    const startedAt = Date.now()
    const connectId = randomId('node-connect')
    this.callbacks.onStatus?.('connecting', '正在建立 OpenClaw Node 长连接...')

    return new Promise<NodeHelloInfo>((resolve, reject) => {
      let handshakeSettled = false
      let connectSent = false
      let challengeTimer: ReturnType<typeof setTimeout> | null = null

      const ws = new WsCtor(cfg.wsUrl)
      this.ws = ws

      const clearTimers = () => {
        if (challengeTimer !== null) {
          clearTimeout(challengeTimer)
          challengeTimer = null
        }
        clearTimeout(handshakeTimer)
      }

      const failHandshake = (err: Error, status: NodeLifecycleStatus = 'error', stopRetry = false) => {
        if (handshakeSettled) return
        handshakeSettled = true
        clearTimers()
        if (this.ws !== ws) {
          reject(err)
          return
        }
        if (stopRetry) {
          this.stopReconnect = true
        }
        if (this.ws === ws) {
          this.connected = false
          this.ws = null
        }
        try {
          ws.close(1000, 'node-handshake-failed')
        } catch {
          // Ignore close errors.
        }
        this.callbacks.onStatus?.(status, err.message)
        reject(err)
      }

      const handshakeTimer = setTimeout(() => {
        failHandshake(
          new Error(`连接 OpenClaw Node 超时（${Math.round(cfg.timeoutMs / 1000)}s）`)
        )
      }, Math.min(cfg.timeoutMs, 30_000))

      const sendConnect = (challengeNonce = '', challengeTs?: number) => {
        if (connectSent || handshakeSettled) return
        connectSent = true
        if (challengeTimer !== null) {
          clearTimeout(challengeTimer)
          challengeTimer = null
        }

        const bootstrapToken = cfg.bootstrapToken?.trim() || undefined
        const deviceToken = cfg.deviceToken?.trim() || undefined
        const explicitToken = cfg.token?.trim() || undefined

        const auth: Record<string, string> = {}
        let signatureToken = ''
        if (bootstrapToken) {
          auth.bootstrapToken = bootstrapToken
          signatureToken = bootstrapToken
        } else if (deviceToken) {
          auth.deviceToken = deviceToken
          signatureToken = deviceToken
        } else if (explicitToken) {
          auth.token = explicitToken
          signatureToken = explicitToken
        }

        const signedAt =
          typeof challengeTs === 'number' && Number.isFinite(challengeTs)
            ? challengeTs
            : Date.now()

        const scopes: string[] = []
        const payload = buildDeviceAuthPayload({
          deviceId: cfg.deviceIdentity.deviceId,
          clientId: NODE_CLIENT_ID,
          clientMode: NODE_CLIENT_MODE,
          role: 'node',
          scopes,
          signedAtMs: signedAt,
          token: signatureToken,
          nonce: challengeNonce
        })
        const signature = signDeviceAuthPayload(cfg.deviceIdentity.privateKeyPem, payload)

        const frame = {
          type: 'req',
          id: connectId,
          method: 'connect',
          params: {
            minProtocol: 3,
            maxProtocol: 4,
            client: {
              id: NODE_CLIENT_ID,
              displayName: cfg.displayName || 'Clawca Node (Orca)',
              version: cfg.version || CLAWCA_VERSION,
              platform: typeof process !== 'undefined' && process.platform ? process.platform : 'node',
              mode: NODE_CLIENT_MODE
            },
            role: 'node',
            scopes,
            caps: [...ORCA_NODE_CAPS],
            commands: [...ORCA_NODE_COMMANDS],
            device: {
              id: cfg.deviceIdentity.deviceId,
              publicKey: cfg.deviceIdentity.publicKey,
              signature,
              signedAt,
              nonce: challengeNonce
            },
            ...(Object.keys(auth).length > 0 ? { auth } : {})
          }
        }

        try {
          ws.send(JSON.stringify(frame))
        } catch (err) {
          failHandshake(
            new Error(`发送 Node 握手失败：${redactSensitiveText(err)}`)
          )
        }
      }

      ws.addEventListener('open', () => {
        challengeTimer = setTimeout(() => sendConnect('', Date.now()), 500)
      })

      ws.addEventListener('message', (event) => {
        if (this.ws !== ws) return
        const raw = typeof event.data === 'string' ? event.data : String(event.data ?? '')
        let frame: GatewayFrame
        try {
          frame = JSON.parse(raw) as GatewayFrame
        } catch {
          return
        }

        if (!handshakeSettled) {
          if (frame.type === 'event' && frame.event === 'connect.challenge') {
            const payload = frame.payload ?? {}
            const nonce = typeof payload.nonce === 'string' ? payload.nonce : ''
            const ts = typeof payload.ts === 'number' ? payload.ts : undefined
            sendConnect(nonce, ts)
            return
          }
          if (frame.type === 'res' && frame.id === connectId) {
            if (frame.ok) {
              handshakeSettled = true
              clearTimers()
              this.connected = true
              this.reconnectAttempts = 0
              const issuedDeviceToken = extractIssuedDeviceToken(frame.payload)
              const info: NodeHelloInfo = {
                latencyMs: Date.now() - startedAt,
                protocol:
                  frame.payload && typeof frame.payload.protocol === 'number'
                    ? frame.payload.protocol
                    : undefined,
                ...(issuedDeviceToken ? { issuedDeviceToken } : {})
              }
              this.lastHello = info
              this.callbacks.onHello?.(info, cfg.serverUrl)
              this.callbacks.onStatus?.('connected', `OpenClaw Node 已在线（${info.latencyMs}ms）`)
              resolve(info)
            } else {
              const errText =
                typeof frame.error === 'string'
                  ? frame.error
                  : frame.error?.message || 'Node 握手被拒绝'
              const pairing = looksLikePairingRequired(errText)
              failHandshake(
                new Error(formatNodeHandshakeError(redactSensitiveText(errText))),
                pairing ? 'pairing' : 'error',
                looksLikeAuthFailure(errText)
              )
            }
          }
          return
        }

        if (frame.type === 'event' && frame.event === 'node.invoke.request') {
          this.handleInvokeFrame(ws, cfg, frame)
        }
      })

      ws.addEventListener('error', () => {
        if (!handshakeSettled) {
          failHandshake(new Error(`无法建立 OpenClaw Node WebSocket 连接到 ${redactUrl(cfg.wsUrl)}`))
        }
      })

      ws.addEventListener('close', (event) => {
        const reason = event.reason ? `：${redactSensitiveText(event.reason)}` : ''
        const msg = `OpenClaw Node 连接已关闭（code ${event.code}${reason}）`
        if (!handshakeSettled) {
          const pairing = looksLikePairingRequired(msg)
          failHandshake(
            new Error(pairing ? formatNodeHandshakeError(msg) : msg),
            pairing ? 'pairing' : 'error',
            looksLikeAuthFailure(msg)
          )
          return
        }
        if (this.ws === ws) {
          this.connected = false
          this.ws = null
          this.lastHello = null
          this.callbacks.onStatus?.('disconnected', msg)
          this.scheduleReconnect()
        }
      })
    })
  }
}
