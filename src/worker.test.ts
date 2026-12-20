import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { createWorkerActivator } from './worker'

type Listener = (event: Record<string, unknown>) => void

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
            payload: { nonce: 'abc', ts: Date.now() }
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

test('saves config & secret token and chats via OpenClaw Gateway WebSocket', async () => {
  const FakeWS = createMockWebSocketClass((frame, emit) => {
    if (frame.method === 'connect') {
      emit({ type: 'res', id: frame.id, ok: true, payload: { protocol: 3 } })
      return
    }
    if (frame.method === 'chat.send') {
      emit({ type: 'res', id: frame.id, ok: true, payload: { runId: 'run-1' } })
      emit({
        type: 'event',
        event: 'chat',
        payload: { runId: 'run-1', state: 'delta', message: { content: '你好，' } }
      })
      emit({
        type: 'event',
        event: 'chat',
        payload: { runId: 'run-1', state: 'final', message: { content: '你好，我是云端 OpenClaw！' } }
      })
    }
  })

  const host = mockHost()
  const worker = await mountWorker(
    { default: createWorkerActivator({ WebSocketImpl: FakeWS }) },
    { host }
  )

  const saved = await worker.request('clawca.saveConfig', {
    serverUrl: 'https://cloud.openclaw.test',
    protocol: 'gateway-ws',
    token: 'secret-token-123'
  })
  assert.equal(saved.config.serverUrl, 'https://cloud.openclaw.test')
  assert.equal(saved.config.hasToken, true)
  assert.equal(host.data().secrets['openclaw.token'], 'secret-token-123')

  const conn = await worker.request('clawca.testConnection')
  assert.equal(conn.status, 'connected')
  assert.equal(conn.activeProtocol, 'gateway-ws')

  const afterSend = await worker.request('clawca.sendMessage', { text: '在吗？' })
  assert.equal(afterSend.messages.length, 2)
  assert.equal(afterSend.messages[0]?.role, 'user')
  assert.equal(afterSend.messages[1]?.content, '你好，我是云端 OpenClaw！')
  assert.equal(afterSend.messages[1]?.protocol, 'gateway-ws')

  const streamEvents = worker.posts.filter((p) => p.event === 'clawca.stream')
  assert.equal(streamEvents.length, 1)
  assert.equal((streamEvents[0]?.payload as { text: string }).text, '你好，')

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
