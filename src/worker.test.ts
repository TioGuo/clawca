import type { OrcaWorkerApi } from 'orca/worker'
import { sendOpenClawChat } from './openclaw-client'
import { executeGodCommand } from './team-runtime'
import crypto from 'node:crypto'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { buildDeviceAuthPayload } from './setup-code'
import { createWorkerActivator, deactivate } from './worker'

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

interface MockSocketHandle {
  pushEvent: (event: string, payload: Record<string, unknown>) => void
}

function createMockWebSocketClass(
  responder: (
    frame: Record<string, unknown>,
    emit: (obj: unknown) => void,
    socketIndex: number
  ) => void,
  onCreated?: (handle: MockSocketHandle, socketIndex: number) => void
) {
  let createdCount = 0
  const Klass = class FakeWebSocket {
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
    private readonly idx: number

    constructor(_url: string) {
      createdCount += 1
      this.idx = createdCount
      onCreated?.(
        {
          pushEvent: (event, payload) => {
            if (this.readyState !== 1) return
            this.emit('message', {
              data: JSON.stringify({ type: 'event', event, payload })
            })
          }
        },
        this.idx
      )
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
        responder(
          parsed,
          (obj) => {
            if (this.readyState !== 1) return
            this.emit('message', { data: JSON.stringify(obj) })
          },
          this.idx
        )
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
  }

  return {
    WebSocketImpl: Klass as unknown as typeof WebSocket,
    getCreatedCount: () => createdCount
  }
}

test('pairs via setup code, reuses one persistent WS, sends image attachments, and receives live push', async () => {
  const seenAuths: Record<string, unknown>[] = []
  let lastChatAttachments: unknown = null
  const socket: { current?: MockSocketHandle } = {}
  let workHistory = [
    { id: 'h1', role: 'user', content: '昨天做到哪了？', timestamp: 1000 },
    {
      id: 'h2',
      role: 'assistant',
      content: [{ type: 'text', text: '昨天完成了部署。' }],
      timestamp: 1001
    }
  ]

  const { WebSocketImpl, getCreatedCount } = createMockWebSocketClass(
    (frame, emit) => {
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
        emit({
          type: 'res',
          id: frame.id,
          ok: true,
          payload: { messages: p.sessionKey === 'agent:main:work' ? workHistory : [] }
        })
        return
      }
      if (frame.method === 'chat.abort') {
        emit({ type: 'res', id: frame.id, ok: true, payload: { ok: true } })
        return
      }
      if (frame.method === 'chat.send') {
        const p = frame.params as { attachments?: unknown }
        lastChatAttachments = p.attachments ?? null
        emit({ type: 'res', id: frame.id, ok: true, payload: { runId: 'run-pair' } })
        emit({
          type: 'event',
          event: 'chat',
          payload: { runId: 'run-pair', sessionKey: 'agent:main:work', state: 'delta', deltaText: '已收到' }
        })
        emit({
          type: 'event',
          event: 'chat',
          payload: { runId: 'run-pair', sessionKey: 'agent:main:work', state: 'delta', deltaText: '截图' }
        })
        emit({
          type: 'event',
          event: 'chat',
          payload: {
            runId: 'run-pair',
            sessionKey: 'agent:main:work',
            state: 'final',
            message: { content: '已收到截图，正在帮你分析！' }
          }
        })
      }
    },
    (handle, idx) => {
      if (idx === 2) {
        socket.current = handle
      }
    }
  )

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
    { default: createWorkerActivator({ WebSocketImpl }), deactivate },
    { host }
  )

  const paired = await worker.request('clawca.connectWithSetupCode', { setupCode })
  assert.equal(paired.connection.status, 'connected')
  assert.equal(paired.connection.liveConnected, true)
  assert.equal(paired.config.hasDeviceToken, true)
  assert.equal(paired.sessions.length, 2)

  const switched = await worker.request('clawca.selectSession', {
    sessionKey: 'agent:main:work'
  })
  assert.equal(switched.messages.length, 2)

  const fakePngBase64 = Buffer.from('fake-png-bytes').toString('base64')
  const afterSend = await worker.request('clawca.sendMessage', {
    text: '帮我看下这张截图',
    attachments: [
      {
        fileName: 'shot.png',
        mimeType: 'image/png',
        contentBase64: `data:image/png;base64,${fakePngBase64}`,
        sizeBytes: 14,
        origin: 'paste',
        width: 800,
        height: 600
      }
    ]
  })
  assert.equal(afterSend.messages.length, 4)
  assert.equal(afterSend.messages[2]?.attachments?.[0]?.fileName, 'shot.png')
  assert.equal(afterSend.messages[2]?.attachments?.[0]?.isImage, true)
  assert.equal(afterSend.messages[3]?.content, '已收到截图，正在帮你分析！')
  assert.deepEqual(lastChatAttachments, [
    {
      type: 'image',
      mimeType: 'image/png',
      fileName: 'shot.png',
      origin: 'paste',
      content: fakePngBase64,
      sizeBytes: 14,
      width: 800,
      height: 600
    }
  ])

  const abortRes = await worker.request('clawca.abortChat')
  assert.equal(abortRes.ok, true)

  // Only 2 WebSockets total: #1 ephemeral bootstrap pairing, #2 persistent socket reused for all RPCs!
  assert.equal(getCreatedCount(), 2)
  assert.deepEqual(seenAuths, [{ bootstrapToken: 'boot-xyz' }, { deviceToken: 'dev-tok-999' }])

  // Simulate an external live message pushed from phone/web on the persistent socket!
  const persistentHandle = socket.current
  assert.ok(persistentHandle)
  workHistory = [
    ...workHistory,
    { id: 'h3', role: 'user', content: '手机端发的消息', timestamp: 2000 },
    { id: 'h4', role: 'assistant', content: [{ type: 'text', text: '手机端实时推送回复' }], timestamp: 2001 }
  ]
  persistentHandle!.pushEvent('chat', {
    runId: 'ext-run-1',
    sessionKey: 'agent:main:work',
    state: 'delta',
    deltaText: '手机端实时'
  })
  persistentHandle!.pushEvent('chat', {
    runId: 'ext-run-1',
    sessionKey: 'agent:main:work',
    state: 'final',
    message: { content: '手机端实时推送回复' }
  })
  await new Promise((r) => setTimeout(r, 30))

  const extStreams = worker.posts.filter(
    (p) => p.event === 'clawca.stream' && (p.payload as { external?: boolean }).external === true
  )
  assert.ok(extStreams.length >= 1)
  assert.equal((extStreams[0]?.payload as { text: string }).text, '手机端实时')

  const latest = await worker.request('clawca.state')
  assert.equal(latest.messages[latest.messages.length - 1]?.content, '手机端实时推送回复')
  const externalCommand = {
    runId: 'external-command', sessionKey: 'agent:main:work', state: 'final',
    message: { role: 'assistant', content: '```clawca\n{"action":"list_projects"}\n```' }
  }
  persistentHandle.pushEvent('chat', externalCommand)
  await new Promise(r => setTimeout(r, 30))
  persistentHandle.pushEvent('chat', externalCommand)
  persistentHandle.pushEvent('chat', { ...externalCommand, runId: 'user', message: {
    ...externalCommand.message, role: 'user'
  } })
  await new Promise(r => setTimeout(r, 30))
  assert.equal((await worker.request('clawca.state')).team.pendingActions.length, 1)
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
    { default: createWorkerActivator({ WebSocketImpl: FailingWS, fetchImpl: fakeFetch }), deactivate },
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

test('reads Orca workspace context, reacts to workspace.changed, and injects context when enabled', async () => {
  const sentMessages: string[] = []
  const { WebSocketImpl } = createMockWebSocketClass((frame, emit) => {
    if (frame.method === 'connect') {
      emit({ type: 'res', id: frame.id, ok: true, payload: { protocol: 3 } })
      return
    }
    if (frame.method === 'chat.send') {
      const p = frame.params as { message: string }
      sentMessages.push(p.message)
      emit({ type: 'res', id: frame.id, ok: true, payload: { runId: `run-${sentMessages.length}` } })
      emit({
        type: 'event',
        event: 'chat',
        payload: {
          runId: `run-${sentMessages.length}`,
          sessionKey: 'agent:main:main',
          state: 'final',
          message: { content: '收到上下文！' }
        }
      })
    }
  })

  let activeBranch = 'main'
  const host = mockHost({
    settings: {
      serverUrl: 'wss://cloud.openclaw.test',
      protocol: 'gateway-ws',
      sessionKey: 'agent:main:main'
    },
    secrets: {
      'openclaw.token': 'tok-ctx'
    },
    results: {
      'workspace.readContext': () => ({
        workspaceId: 'ws-clawca',
        branch: activeBranch,
        displayName: 'Clawca',
        terminals: [{ id: 't1', title: 'dev-server' }]
      }),
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-clawca',
            kind: 'worktree',
            name: 'Clawca',
            project: 'Clawca',
            path: 'C:\\Users\\Administrator\\orca\\projects\\Clawca',
            branch: activeBranch,
            hostId: 'local'
          }
        ],
        truncated: false
      })
    }
  })

  const worker = await mountWorker(
    { default: createWorkerActivator({ WebSocketImpl }), deactivate },
    { host }
  )

  const initial = await worker.request('clawca.state')
  assert.equal(initial.workspace?.project, 'Clawca')
  assert.equal(initial.workspace?.branch, 'main')
  assert.equal(initial.workspace?.path, 'C:\\Users\\Administrator\\orca\\projects\\Clawca')
  assert.deepEqual(initial.workspace?.terminalTitles, ['dev-server'])

  activeBranch = 'feat/context'
  await worker.emit('workspace.changed', {
    context: {
      workspaceId: 'ws-clawca',
      branch: 'feat/context',
      displayName: 'Clawca',
      terminals: [{ id: 't1', title: 'dev-server' }]
    }
  })
  await new Promise((r) => setTimeout(r, 20))

  const afterCtxSend = await worker.request('clawca.sendMessage', {
    text: '帮我 review 一下当前分支',
    includeWorkspaceContext: true
  })
  assert.equal(afterCtxSend.messages[0]?.content, '帮我 review 一下当前分支')
  assert.equal(afterCtxSend.messages[0]?.workspaceContext?.branch, 'feat/context')
  assert.ok(sentMessages[0]?.includes('[Orca 当前工作区上下文]'))
  assert.ok(sentMessages[0]?.includes('- 项目：Clawca'))
  assert.ok(sentMessages[0]?.includes('- 分支：feat/context'))
  assert.ok(sentMessages[0]?.includes('- 终端：dev-server'))
  assert.ok(sentMessages[0]?.endsWith('帮我 review 一下当前分支'))

  await worker.request('clawca.sendMessage', {
    text: '普通消息不带上下文',
    includeWorkspaceContext: false
  })
  assert.equal(sentMessages[1], '普通消息不带上下文')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('reads terminal tail with ANSI stripped and paginates older cloud history', async () => {
  const sentMessages: string[] = []
  const historyOffsets: number[] = []
  const { WebSocketImpl } = createMockWebSocketClass((frame, emit) => {
    if (frame.method === 'connect') {
      emit({ type: 'res', id: frame.id, ok: true, payload: { protocol: 3 } })
      return
    }
    if (frame.method === 'sessions.list') {
      emit({
        type: 'res',
        id: frame.id,
        ok: true,
        payload: { sessions: [{ key: 'agent:main:main', title: '主对话', updatedAt: 2000 }] }
      })
      return
    }
    if (frame.method === 'chat.history') {
      const p = frame.params as { offset?: number }
      const offset = typeof p.offset === 'number' ? p.offset : 0
      historyOffsets.push(offset)
      if (offset === 0) {
        emit({
          type: 'res',
          id: frame.id,
          ok: true,
          payload: {
            messages: [
              { id: 'm3', role: 'user', content: '最新问题', timestamp: 3000 },
              { id: 'm4', role: 'assistant', content: '最新回答', timestamp: 3001 }
            ],
            hasMore: true,
            nextOffset: 2,
            totalMessages: 4
          }
        })
      } else {
        emit({
          type: 'res',
          id: frame.id,
          ok: true,
          payload: {
            messages: [
              { id: 'm1', role: 'user', content: '更早的问题', timestamp: 1000 },
              { id: 'm2', role: 'assistant', content: '更早的回答', timestamp: 1001 }
            ],
            hasMore: false,
            nextOffset: 4,
            totalMessages: 4
          }
        })
      }
      return
    }
    if (frame.method === 'chat.send') {
      const p = frame.params as { message: string }
      sentMessages.push(p.message)
      emit({ type: 'res', id: frame.id, ok: true, payload: { runId: 'run-term' } })
      emit({
        type: 'event',
        event: 'chat',
        payload: {
          runId: 'run-term',
          sessionKey: 'agent:main:main',
          state: 'final',
          message: { content: '报错是因为缺少分号。' }
        }
      })
    }
  })

  const host = mockHost({
    settings: {
      serverUrl: 'wss://cloud.openclaw.test',
      protocol: 'gateway-ws',
      sessionKey: 'agent:main:main'
    },
    secrets: { 'openclaw.token': 'tok-term' },
    results: {
      'workspace.readContext': () => ({
        workspaceId: 'ws-clawca',
        branch: 'main',
        displayName: 'Clawca',
        terminals: [{ id: 't1', title: 'npm test' }]
      }),
      'workspace.list': () => ({ workspaces: [], truncated: false }),
      'terminal.read': () => ({
        lines: ['', '\u001b[31mError: TS1005\u001b[0m', '  at src/app.ts:12', ''],
        truncated: false
      })
    }
  })

  const worker = await mountWorker(
    { default: createWorkerActivator({ WebSocketImpl }), deactivate },
    { host }
  )

  const synced = await worker.request('clawca.syncHistory')
  assert.equal(synced.messages.length, 2)
  assert.equal(synced.history.hasMore, true)
  assert.equal(synced.history.nextOffset, 2)

  const loadedMore = await worker.request('clawca.loadMoreHistory')
  assert.deepEqual(historyOffsets, [0, 2])
  assert.equal(loadedMore.messages.length, 4)
  assert.equal(loadedMore.messages[0]?.content, '更早的问题')
  assert.equal(loadedMore.messages[2]?.content, '最新问题')
  assert.equal(loadedMore.history.hasMore, false)

  const sent = await worker.request('clawca.sendMessage', {
    text: '帮我看下报错',
    includeTerminalOutput: true
  })
  assert.equal(sent.messages[4]?.terminalOutput?.title, 'npm test')
  assert.equal(sent.messages[4]?.terminalOutput?.lineCount, 2)
  assert.ok(sentMessages[0]?.includes('[Orca 终端最近输出：npm test（最后 2 行）]'))
  assert.ok(sentMessages[0]?.includes('Error: TS1005'))
  assert.ok(!sentMessages[0]?.includes('\u001b['))
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('OpenClaw God mode spawns/closes agents in projects, stays silent by default, and reports only when subscribed', async () => {
  const sentToOpenClaw: string[] = []
  const launchedCalls: unknown[] = []
  const closedTerminals: string[] = []
  let openClawTurn = 0

  const { WebSocketImpl } = createMockWebSocketClass((frame, emit) => {
    if (frame.method === 'connect') {
      emit({ type: 'res', id: frame.id, ok: true, payload: { protocol: 3 } })
      return
    }
    if (frame.method === 'chat.send') {
      openClawTurn += 1
      const p = frame.params as { message: string }
      sentToOpenClaw.push(p.message)
      const runId = `god-run-${openClawTurn}`
      emit({ type: 'res', id: frame.id, ok: true, payload: { runId } })

      let reply = '收到，继续待命。'
      if (openClawTurn === 1) {
        // Turn 1: OpenClaw spawns an agent in project Clawca (default silent: subscribe omitted -> false)
        reply =
          '好的，我在 Clawca 项目里启动一个 codex 智能体：\n```clawca\n{"action":"spawn_agent","projectName":"Clawca","agent":"codex","prompt":"跑一遍测试"}\n```'
      } else if (openClawTurn === 2) {
        // Turn 2: After receiving spawn result, OpenClaw acknowledges without extra command
        reply = '已启动 term_silent_1（默认静默，不会自动回报）。'
      } else if (openClawTurn === 3) {
        // Turn 3: User asks OpenClaw to subscribe and later close
        reply =
          '好的，我订阅 term_silent_1 的完成消息：\n```clawca\n{"action":"subscribe_agent","terminalId":"term_silent_1"}\n```'
      } else if (openClawTurn === 4) {
        reply = '订阅已生效。'
      } else if (openClawTurn === 5) {
        // Turn 5: Triggered automatically by subscribed agent completion -> OpenClaw closes it!
        reply =
          '任务完成，关闭该智能体：\n```clawca\n{"action":"close_agent","terminalId":"term_silent_1"}\n```'
      } else {
        reply = '已关闭 term_silent_1。'
      }

      emit({
        type: 'event',
        event: 'chat',
        payload: {
          runId,
          sessionKey: 'agent:main:main',
          state: 'final',
          message: { content: reply }
        }
      })
    }
  })

  const host = mockHost({
    settings: {
      serverUrl: 'wss://cloud.openclaw.test',
      protocol: 'gateway-ws',
      sessionKey: 'agent:main:main',
      godMode: 'auto'
    },
    secrets: { 'openclaw.token': 'tok-god' },
    results: {
      'project.list': () => ({
        projects: [{ id: 'proj-clawca', name: 'Clawca', kind: 'git', hostId: 'local', path: 'C:\\Clawca' }],
        truncated: false
      }),
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-clawca-main',
            kind: 'worktree',
            name: 'main',
            project: 'Clawca',
            projectId: 'proj-clawca',
            path: 'C:\\Clawca',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'workspace.readContext': () => ({
        workspaceId: 'ws-clawca-main',
        branch: 'main',
        displayName: 'Clawca',
        terminals: []
      }),
      'agent.launch': (params: unknown) => {
        launchedCalls.push(params)
        return { terminalId: 'term_silent_1' }
      },
      'terminal.read': () => ({
        lines: ['PASS 4/4 tests'],
        truncated: false
      }),
      'terminal.close': (params: { terminalId: string }) => {
        closedTerminals.push(params.terminalId)
        return { closed: true }
      }
    }
  })

  const worker = await mountWorker(
    { default: createWorkerActivator({ WebSocketImpl }), deactivate },
    { host }
  )

  // 1. OpenClaw spawns an agent (default NOT subscribed!)
  const afterSpawn = await worker.request('clawca.sendMessage', {
    text: '在 Clawca 里开个 codex 跑测试'
  })
  assert.equal(launchedCalls.length, 1)
  assert.equal(afterSpawn.team.agents.length, 1)
  assert.equal(afterSpawn.team.agents[0]?.terminalId, 'term_silent_1')
  assert.equal(afterSpawn.team.agents[0]?.subscribed, false)
  const countAfterSpawn = sentToOpenClaw.length
  assert.equal(countAfterSpawn, 2) // user prompt + execution feedback

  // 2. Agent finishes while UNSUBSCRIBED -> MUST NOT send any message to OpenClaw!
  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-clawca-main',
    paneKey: 'pane-1',
    terminalId: 'term_silent_1',
    state: 'done',
    receivedAt: 1000
  })
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(sentToOpenClaw.length, countAfterSpawn)
  const stateSilent = await worker.request('clawca.state')
  assert.equal(stateSilent.team.agents[0]?.state, 'done')

  // 3. OpenClaw explicitly subscribes to term_silent_1
  const afterSub = await worker.request('clawca.sendMessage', {
    text: '订阅一下 term_silent_1'
  })
  assert.equal(afterSub.team.agents[0]?.subscribed, true)

  await worker.request('clawca.setGodMode', { mode: 'off' })
  const beforeStop = sentToOpenClaw.length
  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-clawca-main', paneKey: 'pane-1', terminalId: 'term_silent_1',
    state: 'blocked', receivedAt: 1500
  })
  await new Promise(r => setTimeout(r, 40))
  assert.equal(sentToOpenClaw.length, beforeStop)
  assert.deepEqual(closedTerminals, [])
  await worker.request('clawca.setGodMode', { mode: 'auto' })

  // The list id is authoritative when the event carries both workspace formats.
  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-clawca-main', workspaceListId: 'other',
    paneKey: 'pane-1', terminalId: 'term_silent_1', state: 'done', receivedAt: 1900
  })
  await new Promise(r => setTimeout(r, 30))
  assert.equal(sentToOpenClaw.length, beforeStop)
  await worker.emit('agent.status.changed', {
    workspaceId: 'legacy-workspace-id',
    workspaceListId: 'ws-clawca-main',
    paneKey: 'pane-1',
    terminalId: 'term_silent_1',
    state: 'done',
    receivedAt: 2000
  })
  await new Promise((r) => setTimeout(r, 60))

  assert.ok(sentToOpenClaw.some((msg) => msg.includes('[Clawca 订阅智能体消息]') && msg.includes('PASS 4/4 tests')))
  assert.deepEqual(closedTerminals, ['term_silent_1'])
  const finalState = await worker.request('clawca.state')
  assert.equal(finalState.team.agents[0]?.state, 'closed')
  assert.equal(finalState.team.agents[0]?.subscribed, false)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('explicit spawn targets must be exact and unambiguous', async () => {
  let api!: OrcaWorkerApi
  let launches = 0
  const worker = await mountWorker({ default(orca) { api = orca } }, {
    host: mockHost({ results: {
      'project.list': () => ({ projects: [{ id: 'p', name: 'Clawca', kind: 'git', hostId: 'local', path: '/p' }], truncated: false }),
      'workspace.list': () => ({ truncated: false, workspaces: [
        { id: 'w1', projectId: 'p', name: 'main' },
        { id: 'w2', projectId: 'p', name: 'dev' },
        { id: 'w3', projectId: 'other', name: 'other' }
      ].map(ws => ({ ...ws, project: ws.projectId, branch: ws.name, kind: 'worktree', hostId: 'local', path: '/' + ws.id })) }),
      'workspace.readContext': () => ({ workspaceId: 'w3', displayName: 'other', terminals: [] }),
      'agent.launch': () => { launches++; return { terminalId: 't' } }
    } })
  })
  const spawn = (target: { projectName?: string; projectId?: string; workspaceId?: string }) =>
    executeGodCommand(api, { action: 'spawn_agent', agent: 'codex', ...target }, 'main')
  await assert.rejects(spawn({ projectName: 'Claw' }), /项目/)
  await assert.rejects(spawn({ projectId: 'missing' }), /项目/)
  await assert.rejects(spawn({ projectId: 'p' }), /唯一/)
  await assert.rejects(spawn({ projectId: 'p', workspaceId: 'w3' }), /不属于/)
  await assert.rejects(spawn({ workspaceId: 'bad' }), /工作区/)
  assert.equal(launches, 0)
  await spawn({ projectId: 'p', workspaceId: 'w1' })
  assert.equal(launches, 1)
  for (const action of ['subscribe_agent', 'read_agent', 'close_agent', 'unsubscribe_agent'] as const) {
    await assert.rejects(executeGodCommand(api, { action, terminalId: 'foreign' }, 'main'), /本会话/)
    await assert.rejects(executeGodCommand(api, { action, terminalId: 't' }, 'other'), /本会话/)
  }
  const list = await executeGodCommand(api, { action: 'list_agents' }, 'other')
  assert.deepEqual(list.agents, [])
  await worker.deactivate()
})

test('emergency stop invalidates outstanding approvals and skips subsequent reports', async () => {
  let calls = 0
  const worker = await mountWorker({
    default: createWorkerActivator({ fetchImpl: async () => {
      calls++
      return Response.json({ choices: [{ message: { content:
        '```clawca\n{"action":"list_projects"}\n```' } }] })
    } }), deactivate
  }, { host: mockHost({ settings: { protocol: 'openai-http', serverUrl: 'https://example.test' } }) })
  const pending = await worker.request('clawca.sendMessage', { text: 'list' })
  const actionId = pending.team.pendingActions[0].id
  const stopped = await worker.request('clawca.setGodMode', { mode: 'off' })
  assert.deepEqual(stopped.team.pendingActions, [])
  await worker.request('clawca.approveAction', { actionId })
  await worker.request('clawca.setGodMode', { mode: 'approve' })
  await worker.request('clawca.approveAction', { actionId })
  assert.equal(calls, 1)
  await worker.deactivate()
})

test('HTTP history survives switching and never crosses sessions or servers', async () => {
  const sent: string[] = []
  const worker = await mountWorker({ default: createWorkerActivator({ fetchImpl: async (_, init) => {
    sent.push(String(init?.body))
    return Response.json({ choices: [{ message: { content: 'received' } }] })
  } }), deactivate }, { host: mockHost() })
  const a = 'https://one.test'
  await worker.request('clawca.saveConfig', { serverUrl: a, protocol: 'openai-http', token: 'fixture' })
  await worker.request('clawca.sendMessage', { text: 'only-main' })
  const other = await worker.request('clawca.selectSession', { sessionKey: 'other' })
  assert.deepEqual(other.messages, [])
  await worker.request('clawca.sendMessage', { text: 'only-other' })
  assert.ok(!sent[1].includes('only-main'))
  const back = await worker.request('clawca.selectSession', { sessionKey: 'agent:main:main' })
  assert.equal(back.messages[0].content, 'only-main')
  const changed = await worker.request('clawca.saveConfig', { serverUrl: 'https://two.test' })
  assert.deepEqual(changed.messages, [])
  assert.equal(changed.config.hasToken, false)
  const restored = await worker.request('clawca.saveConfig', { serverUrl: a })
  assert.equal(restored.messages[0].content, 'only-main')
  await worker.deactivate()
})

test('auto mode never resends an accepted or uncertain turn via another protocol', async () => {
  let httpCount = 0
  let wsCount = 0
  const { WebSocketImpl } = createMockWebSocketClass((frame, emit) => {
    if (frame.method === 'connect') {
      emit({ type: 'res', id: frame.id, ok: true, payload: { protocol: 3 } })
    } else if (frame.method === 'chat.send') {
      wsCount++
      emit({ type: 'res', id: frame.id, ok: true, payload: { runId: 'no-final' } })
    }
  })
  const opts = {
    serverUrl: 'https://example.test', protocol: 'auto' as const, sessionKey: 'main', model: 'test',
    timeoutMs: 100, WebSocketImpl, fetchImpl: async () => {
      httpCount++
      throw new Error('connection lost')
    }
  }
  await assert.rejects(sendOpenClawChat(opts, [], 'once'))
  assert.equal(wsCount, 1)
  assert.equal(httpCount, 0)
  await assert.rejects(sendOpenClawChat({ ...opts, preferredProtocol: 'openai-http' }, [], 'twice'))
  assert.equal(httpCount, 1)
  assert.equal(wsCount, 1)
})

test('new sessions retain local names and pins without sending a chat turn', async () => {
  const worker = await mountWorker({ default: createWorkerActivator(), deactivate }, {
    host: mockHost({ settings: { protocol: 'openai-http', serverUrl: 'https://one.test',
      sessionKey: 'agent:dev:main' } })
  })
  const created = await worker.request('clawca.editSession', { create: true, title: 'New' })
  assert.match(created.config.sessionKey, /^agent:dev:clawca-/)
  assert.deepEqual(created.messages, [])
  const edited = await worker.request('clawca.editSession', { title: 'Dev', pinned: true })
  assert.equal(edited.sessions[0].localTitle, 'Dev')
  assert.equal(edited.sessions[0].pinned, true)
  const back = await worker.request('clawca.selectSession', { sessionKey: 'agent:dev:main' })
  assert.equal(back.sessions[0].key, created.config.sessionKey)
  const other = await worker.request('clawca.saveConfig', { serverUrl: 'https://two.test' })
  assert.deepEqual(other.sessions, [])
  await worker.deactivate()
})

test('failed HTTP turns and error details stay out of retry context', async () => {
  const bodies: string[] = []
  const worker = await mountWorker({
    default: createWorkerActivator({ fetchImpl: async (_, init) => {
      bodies.push(String(init?.body))
      if (bodies.length === 1) throw new Error('offline')
      return Response.json({ choices: [{ message: { content: 'ok' } }] })
    } }), deactivate
  }, { host: mockHost({ settings: { serverUrl: 'https://retry.test', protocol: 'openai-http' } }) })
  const failed = await worker.request('clawca.sendMessage', { text: 'draft' })
  assert.equal(failed.messages[0].failedSend, true)
  await worker.request('clawca.sendMessage', { text: 'edited' })
  assert.deepEqual(JSON.parse(bodies[1]).messages, [{ role: 'user', content: 'edited' }])
  await worker.deactivate()
})

test('encrypted text drafts survive worker reload and clear only the requested conversation', async () => {
  const host = mockHost()
  const mount = () => mountWorker({ default: createWorkerActivator(), deactivate }, { host })
  let worker = await mount()
  const a = { serverUrl: 'https://one.test', sessionKey: 'main' }
  const b = { ...a, sessionKey: 'other' }
  await worker.request('clawca.draft', { ...a, text: '第一条' })
  await worker.request('clawca.draft', { ...b, text: '第二条' })
  await worker.deactivate()
  worker = await mount()
  assert.equal((await worker.request('clawca.draft', a)).text, '第一条')
  assert.equal((await worker.request('clawca.draft', { ...a, serverUrl: 'https://two.test' })).text, '')
  await worker.request('clawca.draft', { ...a, text: '' })
  assert.equal((await worker.request('clawca.draft', a)).text, '')
  assert.equal((await worker.request('clawca.draft', b)).text, '第二条')
  await worker.deactivate()
})
