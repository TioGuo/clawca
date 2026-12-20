import crypto from 'node:crypto'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { buildDeviceAuthPayload } from './setup-code'
import { createWorkerActivator } from './worker'

type Listener = (event: Record<string, unknown>) => void

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

function verifyEd25519(publicKeyBase64Url: string, payload: string, signatureBase64Url: string): boolean {
  const pubKey = crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(publicKeyBase64Url, 'base64url')]),
    type: 'spki',
    format: 'der'
  })
  return crypto.verify(
    null,
    Buffer.from(payload, 'utf8'),
    pubKey,
    Buffer.from(signatureBase64Url, 'base64url')
  )
}

function createMockWebSocketClass(
  responder: (frame: Record<string, unknown>, emit: (obj: unknown) => void) => void
) {
  return class FakeWebSocket {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSING = 2
    static readonly CLOSED = 3

    readonly CONNECTING = 0
    readonly OPEN = 1
    readonly CLOSING = 2
    readonly CLOSED = 3

    readyState = 0
    private listeners = new Map<string, Listener[]>()

    constructor(_url: string) {
      queueMicrotask(() => {
        this.readyState = 1
        this.emit('open', {})
        this.emit('message', {
          data: JSON.stringify({
            type: 'event',
            event: 'connect.challenge',
            payload: { nonce: 'nonce-123', ts: 1766193600000 }
          })
        })
      })
    }

    addEventListener(type: string, listener: Listener): void {
      const list = this.listeners.get(type) ?? []
      list.push(listener)
      this.listeners.set(type, list)
    }

    removeEventListener(type: string, listener: Listener): void {
      const list = this.listeners.get(type) ?? []
      this.listeners.set(
        type,
        list.filter((fn) => fn !== listener)
      )
    }

    send(data: string): void {
      const parsed = JSON.parse(data) as Record<string, unknown>
      queueMicrotask(() => {
        responder(parsed, (obj) => {
          if (this.readyState !== 1) return
          this.emit('message', { data: JSON.stringify(obj) })
        })
      })
    }

    close(code = 1000, reason = ''): void {
      if (this.readyState === 3) return
      this.readyState = 3
      this.emit('close', { code, reason })
    }

    private emit(type: string, event: Record<string, unknown>): void {
      for (const listener of this.listeners.get(type) ?? []) {
        listener(event)
      }
    }
  } as unknown as typeof WebSocket
}

test('pairs via OpenClaw setup code with verified Ed25519 signature and chats using deviceToken', async () => {
  const seenAuths: Record<string, unknown>[] = []
  const FakeWS = createMockWebSocketClass((frame, emit) => {
    if (frame.method === 'connect') {
      const params = frame.params as {
        client: { id: string; mode: string }
        role: string
        scopes: string[]
        auth?: Record<string, string>
        device: { id: string; publicKey: string; signature: string; signedAt: number; nonce: string }
      }
      assert.equal(params.client.id, 'gateway-client')
      assert.equal(params.client.mode, 'backend')
      seenAuths.push(params.auth ?? {})

      const sigToken = params.auth?.bootstrapToken ?? params.auth?.deviceToken ?? params.auth?.token ?? ''
      const expectedPayload = buildDeviceAuthPayload({
        deviceId: params.device.id,
        clientId: params.client.id,
        clientMode: params.client.mode,
        role: params.role,
        scopes: params.scopes,
        signedAtMs: params.device.signedAt,
        token: sigToken,
        nonce: params.device.nonce
      })
      assert.equal(
        verifyEd25519(params.device.publicKey, expectedPayload, params.device.signature),
        true
      )

      if (params.auth?.bootstrapToken === 'boot-xyz') {
        emit({
          type: 'res',
          id: frame.id,
          ok: true,
          payload: {
            protocol: 3,
            auth: {
              deviceToken: 'dev-tok-999',
              scopes: ['operator.read', 'operator.write']
            }
          }
        })
        return
      }
      if (params.auth?.deviceToken === 'dev-tok-999') {
        emit({ type: 'res', id: frame.id, ok: true, payload: { protocol: 3 } })
        return
      }
      emit({ type: 'res', id: frame.id, ok: false, error: { message: 'unauthorized' } })
      return
    }
    if (frame.method === 'sessions.list') {
      emit({
        type: 'res',
        id: frame.id,
        ok: true,
        payload: {
          sessions: [
            { key: 'agent:main:main', derivedTitle: '主对话', updatedAt: 2000 },
            { key: 'agent:main:work', label: '工作流规划', updatedAt: 1000 }
          ]
        }
      })
      return
    }
    if (frame.method === 'chat.history') {
      const p = frame.params as { sessionKey: string }
      const hist =
        p.sessionKey === 'agent:main:work'
          ? [
              { id: 'h1', role: 'user', content: '昨天做到哪了？', timestamp: 1000 },
              {
                id: 'h2',
                role: 'assistant',
                content: [{ type: 'text', text: '昨天完成了部署。' }],
                timestamp: 1001
              }
            ]
          : []
      emit({ type: 'res', id: frame.id, ok: true, payload: { messages: hist } })
      return
    }
    if (frame.method === 'chat.abort') {
      emit({ type: 'res', id: frame.id, ok: true, payload: { ok: true } })
      return
    }
    if (frame.method === 'chat.send') {
      emit({ type: 'res', id: frame.id, ok: true, payload: { runId: 'run-pair' } })
      emit({
        type: 'event',
        event: 'chat',
        payload: { runId: 'run-pair', state: 'delta', deltaText: '配对' }
      })
      emit({
        type: 'event',
        event: 'chat',
        payload: { runId: 'run-pair', state: 'delta', deltaText: '成功' }
      })
      emit({
        type: 'event',
        event: 'chat',
        payload: { runId: 'run-pair', state: 'final', message: { content: '配对成功，云端 OpenClaw 已就绪！' } }
      })
    }
  })

  const setupCode = Buffer.from(
    JSON.stringify({
      url: 'wss://cloud.openclaw.test',
      bootstrapToken: 'boot-xyz',
      expiresAtMs: Date.now() + 60_000
    }),
    'utf8'
  ).toString('base64url')

  const host = mockHost()
  const worker = await mountWorker(
    { default: createWorkerActivator({ WebSocketImpl: FakeWS }) },
    { host }
  )

  const paired = await worker.request('clawca.connectWithSetupCode', { setupCode })
  assert.equal(paired.connection.status, 'connected')
  assert.equal(paired.config.serverUrl, 'wss://cloud.openclaw.test')
  assert.equal(paired.config.hasDeviceToken, true)
  assert.equal(paired.sessions.length, 2)
  assert.equal(paired.sessions[0]?.title, '主对话')
  assert.equal(host.data().secrets['openclaw.deviceToken'], 'dev-tok-999')

  const switched = await worker.request('clawca.selectSession', {
    sessionKey: 'agent:main:work'
  })
  assert.equal(switched.config.sessionKey, 'agent:main:work')
  assert.equal(switched.messages.length, 2)
  assert.equal(switched.messages[1]?.content, '昨天完成了部署。')

  const afterSend = await worker.request('clawca.sendMessage', { text: '测试设置码配对' })
  assert.equal(afterSend.messages.length, 4)
  assert.equal(afterSend.messages[3]?.content, '配对成功，云端 OpenClaw 已就绪！')
  assert.equal(seenAuths[0]?.bootstrapToken, 'boot-xyz')
  assert.equal(seenAuths[seenAuths.length - 1]?.deviceToken, 'dev-tok-999')

  const streamEvents = worker.posts.filter((p) => p.event === 'clawca.stream')
  assert.equal(streamEvents.length, 2)
  assert.equal((streamEvents[1]?.payload as { text: string }).text, '配对成功')

  const abortRes = await worker.request('clawca.abortChat')
  assert.equal(abortRes.ok, true)

  const cleared = await worker.request('clawca.clearChat')
  assert.equal(cleared.messages.length, 0)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('auto protocol falls back to OpenAI-compatible HTTP when WebSocket fails', async () => {
  const FailingWS = class {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSING = 2
    static readonly CLOSED = 3
    readyState = 0
    private listeners = new Map<string, Listener[]>()
    constructor() {
      queueMicrotask(() => {
        for (const fn of this.listeners.get('error') ?? []) fn({})
      })
    }
    addEventListener(type: string, fn: Listener): void {
      const list = this.listeners.get(type) ?? []
      list.push(fn)
      this.listeners.set(type, list)
    }
    close(): void {
      this.readyState = 3
    }
  } as unknown as typeof WebSocket

  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input)
    if (url.endsWith('/v1/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'openclaw:main' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'HTTP 回退连接成功！' } }]
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  }

  const host = mockHost()
  const worker = await mountWorker(
    { default: createWorkerActivator({ WebSocketImpl: FailingWS, fetchImpl: fakeFetch }) },
    { host }
  )

  await worker.request('clawca.saveConfig', {
    serverUrl: 'https://http-only.openclaw.test',
    protocol: 'auto',
    token: 'tok-http'
  })

  const ping = await worker.request('clawca.testConnection')
  assert.equal(ping.status, 'connected')
  assert.equal(ping.activeProtocol, 'openai-http')

  const reply = await worker.request('clawca.sendMessage', { text: '测试 HTTP' })
  assert.equal(reply.messages[1]?.content, 'HTTP 回退连接成功！')
  assert.equal(reply.messages[1]?.protocol, 'openai-http')
  await worker.deactivate()
})
