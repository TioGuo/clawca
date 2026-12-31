import { CLAWCA_VERSION } from './protocol'
import {
  buildDeviceAuthPayload,
  signDeviceAuthPayload,
  type DeviceIdentity
} from './setup-code'
import { assertTlsFingerprint, redactSensitiveText, redactUrl } from './security'

export interface GatewayConnectionConfig {
  serverUrl: string
  wsUrl: string
  token?: string | null
  bootstrapToken?: string | null
  deviceToken?: string | null
  deviceScopes?: readonly string[] | null
  deviceIdentity?: DeviceIdentity | null
  tlsFingerprint?: string
  timeoutMs: number
}

export interface GatewayFrame {
  type?: string
  id?: string
  ok?: boolean
  event?: string
  payload?: Record<string, unknown>
  error?: { message?: string; code?: string | number } | string
}

export interface GatewayHelloInfo {
  latencyMs: number
  protocol?: number
  issuedDeviceToken?: string
  issuedScopes?: string[]
}

export interface PersistentGatewayCallbacks {
  onStatus?: (state: 'connecting' | 'connected' | 'disconnected', detail?: string) => void
  onHello?: (info: GatewayHelloInfo, serverUrl: string) => void
  onEvent?: (frame: GatewayFrame) => void
}

const DEFAULT_OPERATOR_SCOPES = ['operator.read', 'operator.write'] as const
const CLAWCA_CLIENT_ID = 'gateway-client'
const CLAWCA_CLIENT_MODE = 'backend'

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

export function configSignature(cfg: GatewayConnectionConfig): string {
  return JSON.stringify([
    cfg.serverUrl,
    cfg.wsUrl,
    cfg.token ?? '',
    cfg.bootstrapToken ?? '',
    cfg.deviceToken ?? '',
    cfg.deviceIdentity?.deviceId ?? '',
    cfg.tlsFingerprint ?? ''
  ])
}

export class PersistentGatewayClient {
  private ws: WebSocket | null = null
  private connected = false
  private disposed = false
  private currentConfig: GatewayConnectionConfig | null = null
  private currentSig = ''
  private connectPromise: Promise<GatewayHelloInfo> | null = null
  private lastHello: GatewayHelloInfo | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectAttempts = 0
  private stopReconnect = false

  private pending = new Map<
    string,
    {
      resolve: (payload: Record<string, unknown> | undefined) => void
      reject: (err: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()

  private eventListeners = new Set<(frame: GatewayFrame) => void>()

  constructor(
    private readonly callbacks: PersistentGatewayCallbacks = {},
    private readonly WebSocketImpl?: typeof WebSocket
  ) {}

  isConnected(): boolean {
    const WsCtor = this.WebSocketImpl ?? globalThis.WebSocket
    return Boolean(this.ws && this.connected && this.ws.readyState === WsCtor.OPEN)
  }

  addEventListener(listener: (frame: GatewayFrame) => void): () => void {
    this.eventListeners.add(listener)
    return () => {
      this.eventListeners.delete(listener)
    }
  }

  async ensureConnected(
    cfg: GatewayConnectionConfig,
    signal?: AbortSignal
  ): Promise<GatewayHelloInfo> {
    if (this.disposed) {
      throw new Error('Gateway client已释放')
    }

    const nextSig = configSignature(cfg)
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

    return await new Promise<GatewayHelloInfo>((resolve, reject) => {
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

  async request(
    cfg: GatewayConnectionConfig,
    method: string,
    params: Record<string, unknown>,
    options: { timeoutMs?: number; signal?: AbortSignal; beforeDispatch?: () => Promise<void> } = {}
  ): Promise<{ payload: Record<string, unknown> | undefined; hello: GatewayHelloInfo }> {
    const hello = await this.ensureConnected(cfg, options.signal)
    const ws = this.ws
    if (options.beforeDispatch) await options.beforeDispatch()
    if (ws !== this.ws) throw new Error('Gateway 连接已切换')
    if (!ws || !this.isConnected()) {
      throw new Error('Gateway 长连接已断开')
    }

    const reqId = randomId('rpc')
    const timeoutMs = options.timeoutMs ?? cfg.timeoutMs

    const payload = await new Promise<Record<string, unknown> | undefined>((resolve, reject) => {
      const onAbort = () => {
        const entry = this.pending.get(reqId)
        if (!entry) return
        clearTimeout(entry.timer)
        this.pending.delete(reqId)
        reject(new Error('请求已取消'))
      }

      if (options.signal?.aborted) {
        reject(new Error('请求已取消'))
        return
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })

      const timer = setTimeout(() => {
        this.pending.delete(reqId)
        options.signal?.removeEventListener('abort', onAbort)
        reject(new Error(`调用 ${method} 超时（${Math.round(timeoutMs / 1000)}s）`))
      }, timeoutMs)

      this.pending.set(reqId, {
        resolve: (resPayload) => {
          clearTimeout(timer)
          options.signal?.removeEventListener('abort', onAbort)
          resolve(resPayload)
        },
        reject: (err) => {
          clearTimeout(timer)
          options.signal?.removeEventListener('abort', onAbort)
          reject(err)
        },
        timer
      })

      try {
        ws.send(JSON.stringify({ type: 'req', id: reqId, method, params }))
      } catch (err) {
        const entry = this.pending.get(reqId)
        if (entry) {
          clearTimeout(entry.timer)
          this.pending.delete(reqId)
        }
        options.signal?.removeEventListener('abort', onAbort)
        reject(new Error(`发送 ${method} 失败：${redactSensitiveText(err)}`))
      }
    })

    return { payload, hello }
  }

  disconnect(preventReconnect = true): void {
    if (preventReconnect) {
      this.stopReconnect = true
    }
    this.clearReconnectTimer()
    this.connected = false
    this.lastHello = null
    this.rejectAllPending(new Error('Gateway 连接已断开'))

    this.connectPromise = null
    const oldWs = this.ws
    this.ws = null
    if (oldWs) {
      try {
        oldWs.close(1000, 'client-disconnect')
      } catch {
        // Ignore teardown errors.
      }
    }
  }

  dispose(): void {
    this.disposed = true
    this.disconnect(true)
    this.eventListeners.clear()
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(err)
    }
    this.pending.clear()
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
        // Reconnect errors will trigger the next backoff via close/error handler.
      })
    }, delayMs)
  }

  private async openAndHandshake(cfg: GatewayConnectionConfig): Promise<GatewayHelloInfo> {
    const WsCtor = this.WebSocketImpl ?? globalThis.WebSocket
    if (typeof WsCtor !== 'function') {
      throw new Error('当前运行时不支持 WebSocket')
    }

    try {
      await assertTlsFingerprint(cfg.wsUrl, cfg.tlsFingerprint, cfg.timeoutMs)
    } catch (err) {
      const detail = redactSensitiveText(err)
      this.callbacks.onStatus?.('disconnected', detail)
      throw new Error(detail)
    }

    const startedAt = Date.now()
    const connectId = randomId('connect')
    this.callbacks.onStatus?.('connecting')

    return new Promise<GatewayHelloInfo>((resolve, reject) => {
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

      const failHandshake = (err: Error, authFailure = false) => {
        if (handshakeSettled) return
        handshakeSettled = true
        clearTimers()
        if (this.ws !== ws) {
          reject(err)
          return
        }
        if (authFailure) {
          this.stopReconnect = true
        }
        if (this.ws === ws) {
          this.connected = false
          this.ws = null
        }
        try {
          ws.close(1000, 'handshake-failed')
        } catch {
          // Ignore close errors.
        }
        this.callbacks.onStatus?.('disconnected', err.message)
        reject(err)
      }

      const handshakeTimer = setTimeout(() => {
        failHandshake(
          new Error(`连接 OpenClaw Gateway 超时（${Math.round(cfg.timeoutMs / 1000)}s）`)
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
        const explicitToken = cfg.token?.trim() || undefined
        const deviceToken = cfg.deviceToken?.trim() || undefined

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
          !bootstrapToken && cfg.deviceScopes && cfg.deviceScopes.length > 0
            ? [...cfg.deviceScopes]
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

        if (cfg.deviceIdentity) {
          const signedAt =
            typeof challengeTs === 'number' && Number.isFinite(challengeTs)
              ? challengeTs
              : Date.now()
          const payload = buildDeviceAuthPayload({
            deviceId: cfg.deviceIdentity.deviceId,
            clientId: CLAWCA_CLIENT_ID,
            clientMode: CLAWCA_CLIENT_MODE,
            role: 'operator',
            scopes,
            signedAtMs: signedAt,
            token: signatureToken,
            nonce: challengeNonce
          })
          const signature = signDeviceAuthPayload(cfg.deviceIdentity.privateKeyPem, payload)
          device = {
            id: cfg.deviceIdentity.deviceId,
            publicKey: cfg.deviceIdentity.publicKey,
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
          failHandshake(
            new Error(`发送 Gateway 握手失败：${redactSensitiveText(err)}`)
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
              const issued = extractIssuedAuth(frame.payload)
              const info: GatewayHelloInfo = {
                latencyMs: Date.now() - startedAt,
                protocol:
                  frame.payload && typeof frame.payload.protocol === 'number'
                    ? frame.payload.protocol
                    : undefined,
                ...issued
              }
              this.lastHello = info
              this.callbacks.onHello?.(info, cfg.serverUrl)
              this.callbacks.onStatus?.('connected')
              resolve(info)
            } else {
              const errText =
                typeof frame.error === 'string'
                  ? frame.error
                  : frame.error?.message || 'Gateway 握手被拒绝'
              failHandshake(
                new Error(formatHandshakeError(redactSensitiveText(errText))),
                looksLikeAuthFailure(errText)
              )
            }
          }
          return
        }

        if (frame.type === 'res' && frame.id && this.pending.has(frame.id)) {
          const entry = this.pending.get(frame.id)!
          this.pending.delete(frame.id)
          if (frame.ok) {
            entry.resolve(frame.payload)
          } else {
            const errText =
              typeof frame.error === 'string'
                ? frame.error
                : frame.error?.message || 'Gateway RPC 调用失败'
            entry.reject(new Error(redactSensitiveText(errText)))
          }
          return
        }

        if (frame.type === 'event') {
          this.callbacks.onEvent?.(frame)
          for (const listener of this.eventListeners) {
            try {
              listener(frame)
            } catch {
              // Isolate listener errors.
            }
          }
        }
      })

      ws.addEventListener('error', () => {
        if (!handshakeSettled) {
          failHandshake(
            new Error(
              `无法建立 WebSocket 连接到 ${redactUrl(cfg.wsUrl)}（请检查地址、端口、HTTPS/WSS 反代或防火墙）`
            )
          )
        }
      })

      ws.addEventListener('close', (event) => {
        const reason = event.reason ? `：${redactSensitiveText(event.reason)}` : ''
        const msg = `Gateway 长连接已关闭（code ${event.code}${reason}）`
        if (!handshakeSettled) {
          failHandshake(new Error(msg), looksLikeAuthFailure(msg))
          return
        }
        if (this.ws === ws) {
          this.connected = false
          this.ws = null
          this.lastHello = null
          this.rejectAllPending(new Error(msg))
          this.callbacks.onStatus?.('disconnected', msg)
          this.scheduleReconnect()
        }
      })
    })
  }
}
