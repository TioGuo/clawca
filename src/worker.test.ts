import type { OrcaWorkerApi } from 'orca/worker'
import type { HostResult } from 'orca/host'
import { resolveOrcaCommand, type OrcaCliAdapter, type OrcaCliAgentInfo } from './orca-cli'
import {
  normalizeBaseUrl,
  sendOpenClawChat,
  validateChatAttachments
} from './openclaw-client'
import { ORCA_NODE_COMMANDS } from './node-session'
import { CLAWCA_VERSION } from './protocol'
import { executeGodCommand } from './team-runtime'
import crypto from 'node:crypto'
import { plugin } from 'orca'
import { assert, mockHost, mount, mountWorker, test } from 'orca/testing'
import { buildDeviceAuthPayload, decodeSetupCode } from './setup-code'
import { assertTlsFingerprint, matchesTlsFingerprint, redactSensitiveText } from './security'
import { MAX_GOD_COMMANDS, parseGodCommands } from './god-protocol'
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

  const page = await worker.request('clawca.loadMoreHistory', {
    serverUrl: synced.config.serverUrl, sessionKey: synced.config.sessionKey, offset: synced.history.nextOffset!
  })
  const { historyView, prependHistory } = await loadPanelHistory()
  prependHistory(synced, historyView(synced).pages, page)
  const loadedMore = historyView(synced)
  assert.deepEqual(historyOffsets, [0, 2])
  assert.equal(loadedMore.messages.length, 4)
  assert.equal(loadedMore.messages[0]?.content, '更早的问题')
  assert.equal(loadedMore.messages[2]?.content, '最新问题')
  assert.equal(loadedMore.history.hasMore, false)

  const sent = await worker.request('clawca.sendMessage', {
    text: '帮我看下报错',
    includeTerminalOutput: true
  })
  const visible = historyView(sent)
  assert.equal(visible.messages[4]?.terminalOutput?.title, 'npm test')
  assert.equal(visible.messages[4]?.terminalOutput?.lineCount, 2)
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

test('panel draft reads omit text and draft clears send an empty string through Orca', async () => {
  // Direct worker.request calls skip the panel bridge's JSON validation.
  const { readFileSync } = await import('node:fs')
  const { compileFunction } = await import('node:vm')
  const html = readFileSync('src/panel.html', 'utf8')
  const source = html.match(/function draftRequest\([^)]*\) \{[\s\S]*?\n      \}/)
  assert.ok(source)
  const request = compileFunction(`return ${source[0]}`, ['orca'])({ plugin })
  const scope = { serverUrl: 'https://one.test', sessionKey: 'main' }
  const key = JSON.stringify([scope.serverUrl, scope.sessionKey])
  const seen: unknown[] = []
  const host = mockHost({ requests: {
    'clawca.draft': (input) => {
      seen.push(input)
      return { text: input.text ?? '已保存' }
    }
  } })
  const panel = await mount(() => null, { host })
  try {
    assert.equal((await request(key)).text, '已保存')
    await request(key, '新草稿')
    await request(key, '')
    assert.deepEqual(seen, [scope, { ...scope, text: '新草稿' }, { ...scope, text: '' }])
    assert.deepEqual(host.refusals, [])
  } finally {
    panel.unmount()
  }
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

test('per-agent adoption keeps other Orca chats private, supports send_agent/read_agent, and blocks remote close', async () => {
  const sentChatCalls: Array<{ id: string; text: string; now?: boolean }> = []
  const sentTerminalCalls: Array<{ terminalId: string; text: string; enter?: boolean }> = []
  let closeCalls = 0

  const cliAgents: OrcaCliAgentInfo[] = [
    {
      orcaSessionId: 'chat-secret',
      kind: 'chat',
      agent: 'antigravity',
      state: 'done',
      worktreeId: 'wt-secret',
      workspace: 'main',
      repo: 'PrivateRepo',
      hostId: 'local',
      paneKey: 'pane-secret',
      terminalId: null,
      title: '私密对话',
      lastAssistantMessage: '机密内容',
      updatedAt: 1000
    },
    {
      orcaSessionId: 'chat-work',
      kind: 'chat',
      agent: 'codex',
      state: 'done',
      worktreeId: 'wt-clawca',
      workspace: 'main',
      repo: 'Clawca',
      hostId: 'local',
      paneKey: 'pane-work',
      terminalId: null,
      title: '前端重构对话',
      lastAssistantMessage: '已完成初版布局',
      updatedAt: 2000
    }
  ]

  const orcaCli: OrcaCliAdapter = {
    async listAgents() {
      return cliAgents
    },
    async readAgent(id) {
      return {
        orcaSessionId: id.replace(/^orca_session_id:/, ''),
        kind: 'chat',
        agent: 'codex',
        state: 'done',
        entries: [
          { kind: 'message', role: 'user', text: '帮我补齐单元测试' },
          { kind: 'message', role: 'assistant', text: '已补齐 6 条单元测试并全部通过。' }
        ],
        limited: false
      }
    },
    async sendChatAgent(id, text, options) {
      sentChatCalls.push({ id, text, now: options?.now })
      return {
        accepted: true,
        queued: !options?.now,
        requestId: `req-${sentChatCalls.length}`,
        state: options?.now ? 'working' : 'queued'
      }
    }
  }

  let api!: OrcaWorkerApi
  const host = mockHost({
    settings: {
      serverUrl: 'https://adopt.test',
      protocol: 'openai-http',
      sessionKey: 'agent:main:main',
      godMode: 'auto'
    },
    results: {
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-clawca',
            kind: 'worktree',
            name: 'main',
            project: 'Clawca',
            projectId: 'proj-1',
            path: '/Clawca',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'agents.list': () => ({
        agents: [
          {
            terminalId: 'term-existing',
            title: 'claude',
            agent: 'claude',
            state: 'working',
            stateStartedAt: 3000,
            sessionId: null,
            task: { title: '修复样式' }
          }
        ]
      }),
      'terminal.sendText': (params: { terminalId: string; text: string; enter?: boolean }) => {
        sentTerminalCalls.push(params)
        return { accepted: true }
      },
      'terminal.close': () => {
        closeCalls++
        return { closed: true }
      }
    }
  })

  const activator = createWorkerActivator({ orcaCli })
  const worker = await mountWorker(
    {
      default(orca) {
        api = orca
        activator(orca)
      },
      deactivate
    },
    { host }
  )

  // Before adoption, OpenClaw sees ZERO local agents.
  const beforeList = await executeGodCommand(api, { action: 'list_agents' }, 'agent:main:main', orcaCli)
  assert.deepEqual(beforeList.agents, [])

  // Local panel discovery sees both chat agents + existing terminal agent.
  const discovered = await worker.request('clawca.discoverAgents')
  assert.equal(discovered.agents.length, 3)
  assert.equal(discovered.agents.every((a) => a.alreadyManaged === false), true)

  // User explicitly adopts chat-work and term-existing (NOT chat-secret).
  await worker.request('clawca.adoptAgent', { agentId: 'orca_session_id:chat-work' })
  await worker.request('clawca.adoptAgent', { agentId: 'term-existing' })

  const afterList = (await executeGodCommand(
    api,
    { action: 'list_agents' },
    'agent:main:main',
    orcaCli
  )) as { agents: Array<Record<string, unknown>> }
  assert.equal(afterList.agents.length, 2)
  assert.equal(afterList.agents.some((a) => String(a.agentId).includes('chat-secret')), false)
  assert.equal(afterList.agents.every((a) => a.adopted === true && a.subscribed === false), true)

  // OpenClaw cannot access non-adopted chat-secret.
  await assert.rejects(
    executeGodCommand(
      api,
      { action: 'read_agent', terminalId: 'orca_session_id:chat-secret' },
      'agent:main:main',
      orcaCli
    ),
    /本会话/
  )

  // send_agent to adopted chat supports both default queue and --now steering.
  const chatSendQueued = await executeGodCommand(
    api,
    { action: 'send_agent', terminalId: 'orca_session_id:chat-work', prompt: '跑完记得检查类型' },
    'agent:main:main',
    orcaCli
  )
  assert.equal(chatSendQueued.ok, true)
  assert.equal(chatSendQueued.queued, true)

  const chatSendNow = await worker.request('clawca.sendToAgent', {
    agentId: 'orca_session_id:chat-work',
    prompt: '先停一下，优先修 build',
    now: true
  })
  assert.equal(chatSendNow.ok, true)
  assert.deepEqual(sentChatCalls, [
    { id: 'orca_session_id:chat-work', text: '跑完记得检查类型', now: false },
    { id: 'orca_session_id:chat-work', text: '先停一下，优先修 build', now: true }
  ])

  // send_agent to adopted terminal sends text + enter via terminal.sendText.
  const termSend = await executeGodCommand(
    api,
    { action: 'send_agent', terminalId: 'term-existing', prompt: 'npm test' },
    'agent:main:main',
    orcaCli
  )
  assert.equal(termSend.ok, true)
  assert.deepEqual(sentTerminalCalls, [{ terminalId: 'term-existing', text: 'npm test', enter: true }])

  // read_agent reads chat transcript cleanly.
  const readChat = await executeGodCommand(
    api,
    { action: 'read_agent', terminalId: 'orca_session_id:chat-work', maxLines: 10 },
    'agent:main:main',
    orcaCli
  )
  assert.equal(readChat.kind, 'chat')
  assert.ok(String(readChat.output).includes('已补齐 6 条单元测试并全部通过'))

  // Adopted agents cannot be closed remotely by OpenClaw.
  await assert.rejects(
    executeGodCommand(
      api,
      { action: 'close_agent', terminalId: 'orca_session_id:chat-work' },
      'agent:main:main',
      orcaCli
    ),
    /接管/
  )
  await assert.rejects(
    executeGodCommand(
      api,
      { action: 'close_agent', terminalId: 'term-existing' },
      'agent:main:main',
      orcaCli
    ),
    /接管/
  )
  assert.equal(closeCalls, 0)

  // Unadopting removes from Clawca without closing the user's session.
  const afterUnadopt = await worker.request('clawca.unadoptAgent', {
    agentId: 'orca_session_id:chat-work'
  })
  assert.equal(afterUnadopt.team.agents.length, 1)
  assert.equal(closeCalls, 0)
  await worker.deactivate()
})

test('subscribed chat agents report new replies via polling and status events without duplicates', async () => {
  const sentToOpenClaw: string[] = []
  let liveState: 'working' | 'done' = 'working'
  let liveUpdatedAt = 5000
  let latestReply = '初始回复'

  const orcaCli: OrcaCliAdapter = {
    async listAgents() {
      return [
        {
          orcaSessionId: 'chat-live',
          kind: 'chat',
          agent: 'antigravity',
          state: liveState,
          worktreeId: 'wt-live',
          workspace: 'main',
          repo: 'Clawca',
          hostId: 'local',
          paneKey: 'pane-chat-live',
          terminalId: null,
          title: '实时联调任务',
          lastAssistantMessage: latestReply,
          updatedAt: liveUpdatedAt
        }
      ]
    },
    async readAgent() {
      return {
        orcaSessionId: 'chat-live',
        kind: 'chat',
        agent: 'antigravity',
        state: liveState,
        entries: [{ kind: 'message', role: 'assistant', text: latestReply }],
        limited: false
      }
    },
    async sendChatAgent() {
      liveState = 'working'
      return { accepted: true, queued: false, requestId: 'req-live', state: 'working' }
    }
  }

  const fakeFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body || '{}')) as {
      messages?: Array<{ role: string; content: string }>
    }
    const last = body.messages?.[body.messages.length - 1]?.content || ''
    sentToOpenClaw.push(last)
    return Response.json({ choices: [{ message: { content: '收到汇报。' } }] })
  }

  const host = mockHost({
    settings: {
      serverUrl: 'https://watch.test',
      protocol: 'openai-http',
      sessionKey: 'agent:main:main',
      godMode: 'auto'
    }
  })

  const worker = await mountWorker(
    {
      default: createWorkerActivator({
        fetchImpl: fakeFetch,
        orcaCli,
        chatPollIntervalMs: 25
      }),
      deactivate
    },
    { host }
  )

  // Adopt while silent -> finishing must NOT notify OpenClaw.
  await worker.request('clawca.adoptAgent', { agentId: 'orca_session_id:chat-live' })
  liveState = 'done'
  liveUpdatedAt = 5100
  latestReply = '静默阶段的回复'
  await new Promise((r) => setTimeout(r, 70))
  assert.equal(sentToOpenClaw.length, 0)

  // Enable subscription, start a new turn, then finish -> poll pushes reply once!
  await worker.request('clawca.toggleAgentSubscription', {
    terminalId: 'orca_session_id:chat-live',
    subscribed: true
  })
  await worker.request('clawca.sendToAgent', {
    agentId: 'orca_session_id:chat-live',
    prompt: '请输出最终结果'
  })
  liveState = 'done'
  liveUpdatedAt = 6000
  latestReply = '已完成全部回归测试！'
  await new Promise((r) => setTimeout(r, 90))
  assert.equal(sentToOpenClaw.length, 1)
  assert.ok(sentToOpenClaw[0]?.includes('[Clawca 订阅智能体消息]'))
  assert.ok(sentToOpenClaw[0]?.includes('已完成全部回归测试！'))

  // Extra poll ticks with unchanged state/digest must NOT duplicate-report.
  await new Promise((r) => setTimeout(r, 90))
  assert.equal(sentToOpenClaw.length, 1)

  // Direct agent.status.changed matched by paneKey with a fresh reply reports once.
  latestReply = '第二轮验证也通过了。'
  await worker.emit('agent.status.changed', {
    workspaceId: 'wt-live',
    paneKey: 'pane-chat-live',
    state: 'done',
    receivedAt: 7000
  })
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(sentToOpenClaw.length, 2)
  assert.ok(sentToOpenClaw[1]?.includes('第二轮验证也通过了。'))

  // Emergency stop halts reporting immediately.
  await worker.request('clawca.setGodMode', { mode: 'off' })
  latestReply = '停机后的消息不应发送'
  liveUpdatedAt = 8000
  await worker.emit('agent.status.changed', {
    workspaceId: 'wt-live',
    paneKey: 'pane-chat-live',
    state: 'done',
    receivedAt: 8000
  })
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(sentToOpenClaw.length, 2)

  await worker.deactivate()
})

test('OpenClaw node role pairs with Ed25519 signature, handles headless invokes, and respects godMode & privacy', async () => {
  const nodeSockets: MockSocketHandle[] = []
  const invokeResults = new Map<string, Record<string, unknown>>()
  const sentTerminals: Array<{ terminalId: string; text: string; enter?: boolean }> = []
  const closedTerminals: string[] = []
  const seenNodeAuths: Record<string, unknown>[] = []

  const { WebSocketImpl } = createMockWebSocketClass(
    (frame, emit) => {
      if (frame.method === 'connect') {
        const params = frame.params as {
          client: { id: string; mode: string }
          role: string
          scopes: string[]
          caps?: string[]
          commands?: string[]
          auth?: Record<string, string>
          device: { id: string; publicKey: string; signature: string; signedAt: number; nonce: string }
        }
        if (params.role === 'node') {
          assert.equal(params.client.id, 'node-host')
          assert.equal(params.client.mode, 'node')
          assert.deepEqual(params.scopes, [])
          assert.ok(Array.isArray(params.caps) && params.caps.includes('orca'))
          assert.ok(Array.isArray(params.commands) && params.commands.includes('orca.spawn_agent'))
          assert.ok(params.commands.includes('orca.send_agent'))
          seenNodeAuths.push(params.auth ?? {})

          const sigToken =
            params.auth?.bootstrapToken ?? params.auth?.deviceToken ?? params.auth?.token ?? ''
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

          if (params.auth?.bootstrapToken === 'node-boot-1') {
            emit({
              type: 'res',
              id: frame.id,
              ok: true,
              payload: { protocol: 4, auth: { deviceToken: 'node-dev-tok-1' } }
            })
            return
          }
          if (params.auth?.deviceToken === 'node-dev-tok-1') {
            emit({ type: 'res', id: frame.id, ok: true, payload: { protocol: 4 } })
            return
          }
          emit({ type: 'res', id: frame.id, ok: false, error: { message: 'unauthorized' } })
          return
        }
        emit({ type: 'res', id: frame.id, ok: true, payload: { protocol: 3 } })
        return
      }

      if (frame.method === 'node.invoke.result') {
        const p = frame.params as Record<string, unknown>
        if (typeof p.id === 'string') {
          invokeResults.set(p.id, p)
        }
        emit({ type: 'res', id: frame.id, ok: true, payload: { ok: true } })
      }
    },
    (handle) => {
      nodeSockets.push(handle)
    }
  )

  const orcaCli: OrcaCliAdapter = {
    async listAgents() {
      return [
        {
          orcaSessionId: 'chat-hidden',
          kind: 'chat',
          agent: 'antigravity',
          state: 'done',
          worktreeId: 'wt-1',
          workspace: 'main',
          repo: 'Secret',
          hostId: 'local',
          paneKey: 'pane-hidden',
          terminalId: null,
          title: '未授权对话',
          lastAssistantMessage: '绝密',
          updatedAt: 1000
        }
      ]
    },
    async readAgent() {
      return {
        orcaSessionId: 'chat-hidden',
        kind: 'chat',
        agent: 'antigravity',
        state: 'done',
        entries: [],
        limited: false
      }
    },
    async sendChatAgent() {
      return { accepted: true, queued: false }
    }
  }

  const host = mockHost({
    settings: {
      godMode: 'approve'
    },
    results: {
      'project.list': () => ({
        projects: [{ id: 'proj-1', name: 'Clawca', kind: 'git', hostId: 'local', path: '/Clawca' }],
        truncated: false
      }),
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'main',
            project: 'Clawca',
            projectId: 'proj-1',
            path: '/Clawca',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'workspace.readContext': () => ({
        workspaceId: 'ws-1',
        branch: 'main',
        displayName: 'Clawca',
        terminals: []
      }),
      'agent.launch': () => ({ terminalId: 'term-node-1' }),
      'terminal.sendText': (params: { terminalId: string; text: string; enter?: boolean }) => {
        sentTerminals.push(params)
        return { accepted: true }
      },
      'terminal.read': () => ({ lines: ['ALL TESTS PASS'], truncated: false }),
      'terminal.close': (params: { terminalId: string }) => {
        closedTerminals.push(params.terminalId)
        return { closed: true }
      }
    }
  })

  const worker = await mountWorker(
    { default: createWorkerActivator({ WebSocketImpl, orcaCli }), deactivate },
    { host }
  )

  const nodeSetupCode = Buffer.from(
    JSON.stringify({
      url: 'wss://node.openclaw.test',
      bootstrapToken: 'node-boot-1',
      expiresAtMs: Date.now() + 60_000
    }),
    'utf8'
  ).toString('base64url')

  const paired = await worker.request('clawca.pairNodeWithSetupCode', { setupCode: nodeSetupCode })
  assert.equal(paired.node.enabled, true)
  assert.equal(paired.node.status, 'connected')
  assert.equal(paired.node.hasNodeDeviceToken, true)
  assert.deepEqual(seenNodeAuths, [{ bootstrapToken: 'node-boot-1' }, { deviceToken: 'node-dev-tok-1' }])

  const activeNodeSocket = nodeSockets[nodeSockets.length - 1]!
  const waitInvoke = async (
    id: string,
    command: string,
    params: Record<string, unknown> = {}
  ): Promise<Record<string, unknown>> => {
    activeNodeSocket.pushEvent('node.invoke.request', {
      id,
      nodeId: 'node-1',
      command,
      paramsJSON: JSON.stringify(params)
    })
    for (let i = 0; i < 40; i++) {
      const res = invokeResults.get(id)
      if (res) return res
      await new Promise((r) => setTimeout(r, 10))
    }
    throw new Error(`Timed out waiting for node.invoke.result ${id}`)
  }

  // 1. Read-only status & list_agents work in approve mode and never expose unadopted chats.
  const statusRes = await waitInvoke('inv-status', 'orca.status')
  assert.equal(statusRes.ok, true)
  assert.equal(JSON.parse(String(statusRes.payloadJSON)).godMode, 'approve')

  const agentsRes = await waitInvoke('inv-agents', 'orca.list_agents')
  assert.equal(agentsRes.ok, true)
  assert.deepEqual(JSON.parse(String(agentsRes.payloadJSON)).agents, [])

  // 2. Mutating command in approve mode queues for local approval and returns APPROVAL_REQUIRED.
  const blockedSpawn = await waitInvoke('inv-spawn-approve', 'orca.spawn_agent', {
    projectName: 'Clawca',
    agent: 'codex',
    prompt: '检查构建'
  })
  assert.equal(blockedSpawn.ok, false)
  assert.equal((blockedSpawn.error as { code: string }).code, 'APPROVAL_REQUIRED')
  assert.equal((await worker.request('clawca.state')).team.pendingActions.length, 1)

  // 3. Switch to full-auto God mode -> headless remote spawn, send, read, close all succeed!
  await worker.request('clawca.setGodMode', { mode: 'auto' })
  const spawnRes = await waitInvoke('inv-spawn-auto', 'orca.spawn_agent', {
    projectName: 'Clawca',
    agent: 'codex',
    prompt: '跑测试'
  })
  assert.equal(spawnRes.ok, true)
  assert.equal(JSON.parse(String(spawnRes.payloadJSON)).terminalId, 'term-node-1')

  const sendRes = await waitInvoke('inv-send', 'orca.send_agent', {
    agentId: 'term-node-1',
    prompt: '再跑一次 lint'
  })
  assert.equal(sendRes.ok, true)
  assert.deepEqual(sentTerminals, [
    { terminalId: 'term-node-1', text: '再跑一次 lint', enter: true }
  ])

  const readRes = await waitInvoke('inv-read', 'orca.read_agent', { agentId: 'term-node-1' })
  assert.equal(readRes.ok, true)
  assert.ok(String(JSON.parse(String(readRes.payloadJSON)).output).includes('ALL TESTS PASS'))

  const closeRes = await waitInvoke('inv-close', 'orca.close_agent', { agentId: 'term-node-1' })
  assert.equal(closeRes.ok, true)
  assert.deepEqual(closedTerminals, ['term-node-1'])

  // 4. Unknown/disallowed commands like system.run are rejected.
  const unknownRes = await waitInvoke('inv-unknown', 'system.run', { cmd: 'whoami' })
  assert.equal(unknownRes.ok, false)
  assert.equal((unknownRes.error as { code: string }).code, 'UNKNOWN_COMMAND')

  const stateWithLog = await worker.request('clawca.state')
  assert.ok(stateWithLog.node.recentInvokes.length >= 6)

  // 5. Emergency stop disconnects Node immediately.
  const stopped = await worker.request('clawca.setGodMode', { mode: 'off' })
  assert.equal(stopped.node.status, 'disabled')

  await worker.deactivate()
})

test('OpenClaw node rejects mismatched setup code server and surfaces pairing_required status', async () => {
  const { WebSocketImpl } = createMockWebSocketClass((frame, emit) => {
    if (frame.method === 'connect') {
      const params = frame.params as { role?: string }
      if (params.role === 'node') {
        emit({ type: 'res', id: frame.id, ok: false, error: { message: 'pairing_required' } })
        return
      }
      emit({ type: 'res', id: frame.id, ok: true, payload: { protocol: 3 } })
    }
  })

  const host = mockHost({
    settings: {
      serverUrl: 'wss://alpha.openclaw.test',
      protocol: 'gateway-ws',
      godMode: 'auto'
    }
  })
  const worker = await mountWorker(
    { default: createWorkerActivator({ WebSocketImpl }), deactivate },
    { host }
  )

  const wrongServerCode = Buffer.from(
    JSON.stringify({
      url: 'wss://beta.openclaw.test',
      bootstrapToken: 'boot-beta',
      expiresAtMs: Date.now() + 60_000
    }),
    'utf8'
  ).toString('base64url')
  const mismatch = await worker.request('clawca.pairNodeWithSetupCode', { setupCode: wrongServerCode })
  assert.equal(mismatch.node.status, 'error')
  assert.ok(mismatch.node.detail.includes('不一致'))
  assert.equal(mismatch.config.serverUrl, 'wss://alpha.openclaw.test')

  const pairing = await worker.request('clawca.setNodeEnabled', { enabled: true })
  assert.equal(pairing.node.status, 'pairing')
  assert.ok(pairing.node.detail.includes('openclaw devices approve'))

  await worker.deactivate()
})

test('OpenClaw node emits orca.node.ready and orca.agent.status via node.event only for subscribed agents', async () => {
  const nodeEvents: Array<{ event: string; payload: Record<string, unknown> }> = []
  const reportKeys: string[] = []
  const socketsByIndex = new Map<number, MockSocketHandle>()
  let nodeSocketIdx = -1
  const invokeResults = new Map<string, Record<string, unknown>>()

  const { WebSocketImpl } = createMockWebSocketClass(
    (frame, emit, socketIndex) => {
      if (frame.method === 'connect') {
        const params = frame.params as { role?: string }
        if (params.role === 'node') nodeSocketIdx = socketIndex
        emit({ type: 'res', id: frame.id, ok: true, payload: { protocol: 4 } })
        return
      }
      if (frame.method === 'node.event') {
        const p = frame.params as { event: string; payloadJSON?: string }
        nodeEvents.push({
          event: p.event,
          payload: p.payloadJSON ? (JSON.parse(p.payloadJSON) as Record<string, unknown>) : {}
        })
        emit({ type: 'res', id: frame.id, ok: true, payload: { ok: true } })
        return
      }
      if (frame.method === 'node.invoke.result') {
        const p = frame.params as Record<string, unknown>
        if (typeof p.id === 'string') invokeResults.set(p.id, p)
        emit({ type: 'res', id: frame.id, ok: true, payload: { ok: true } })
        return
      }
      if (frame.method === 'chat.send') {
        reportKeys.push((frame.params as { idempotencyKey: string }).idempotencyKey)
        if (reportKeys.length === 1) {
          emit({ type: 'res', id: frame.id, ok: false, error: { message: 'unavailable' } })
          return
        }
        emit({ type: 'res', id: frame.id, ok: true, payload: { runId: 'evt-chat-1' } })
        emit({
          type: 'event',
          event: 'chat',
          payload: {
            runId: 'evt-chat-1',
            sessionKey: 'agent:main:main',
            state: 'final',
            message: { content: 'ok' }
          }
        })
      }
    },
    (handle, idx) => {
      socketsByIndex.set(idx, handle)
    }
  )

  const host = mockHost({
    settings: {
      serverUrl: 'wss://events.openclaw.test',
      protocol: 'gateway-ws',
      sessionKey: 'agent:main:main',
      godMode: 'auto'
    },
    secrets: { 'openclaw.token': 'tok-evt' },
    results: {
      'project.list': () => ({
        projects: [{ id: 'proj-1', name: 'Clawca', kind: 'git', hostId: 'local', path: '/Clawca' }],
        truncated: false
      }),
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'main',
            project: 'Clawca',
            projectId: 'proj-1',
            path: '/Clawca',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'workspace.readContext': () => ({
        workspaceId: 'ws-1',
        branch: 'main',
        displayName: 'Clawca',
        terminals: []
      }),
      'agent.launch': () => ({ terminalId: 'term-evt-1' }),
      'terminal.read': () => ({ lines: ['BUILD GREEN 100%'], truncated: false })
    }
  })

  const worker = await mountWorker(
    { default: createWorkerActivator({ WebSocketImpl }), deactivate },
    { host }
  )

  const enabled = await worker.request('clawca.setNodeEnabled', { enabled: true })
  assert.equal(enabled.node.status, 'connected')
  await new Promise((r) => setTimeout(r, 30))
  assert.ok(nodeEvents.some((e) => e.event === 'orca.node.ready'))

  const nodeSocket = socketsByIndex.get(nodeSocketIdx)!
  nodeSocket.pushEvent('node.invoke.request', {
    id: 'inv-evt-spawn',
    nodeId: 'node-evt',
    command: 'orca.spawn_agent',
    paramsJSON: JSON.stringify({ projectName: 'Clawca', agent: 'codex', prompt: 'build' })
  })
  for (let i = 0; i < 30 && !invokeResults.has('inv-evt-spawn'); i++) {
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.equal(invokeResults.get('inv-evt-spawn')?.ok, true)

  // Unsubscribed agent finishes -> NO orca.agent.status event emitted.
  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-1',
    paneKey: 'pane-evt',
    terminalId: 'term-evt-1',
    state: 'done',
    receivedAt: 1000
  })
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(nodeEvents.filter((e) => e.event === 'orca.agent.status').length, 0)

  // Subscribe agent -> next watched transition emits orca.agent.status via node.event.
  await worker.request('clawca.toggleAgentSubscription', {
    terminalId: 'term-evt-1',
    subscribed: true
  })
  const event = {
    workspaceId: 'ws-1', paneKey: 'pane-evt', terminalId: 'term-evt-1',
    state: 'done' as const, receivedAt: 2000
  }
  // Gateway rejects the first report. A replay retries chat only, and a third copy is ignored.
  for (let i = 0; i < 3; i++) {
    await worker.emit('agent.status.changed', event)
    await pause(40)
  }
  assert.equal(reportKeys.length, 2)
  assert.ok(reportKeys[0])
  assert.equal(reportKeys[1], reportKeys[0])

  const statusEvents = nodeEvents.filter((e) => e.event === 'orca.agent.status')
  assert.equal(statusEvents.length, 1)
  assert.equal(statusEvents[0]?.payload.agentId, 'term-evt-1')
  assert.equal(statusEvents[0]?.payload.kind, 'terminal')
  assert.ok(String(statusEvents[0]?.payload.output).includes('BUILD GREEN 100%'))

  const snap = await worker.request('clawca.state')
  assert.ok(snap.node.eventsSentCount >= 2)
  assert.ok(typeof snap.node.lastEventSentAt === 'number')
  await worker.deactivate()
})

test('Orca automation commands support CRUD and protect non-Clawca automations from remote edits', async () => {
  const socketsByIndex = new Map<number, MockSocketHandle>()
  let nodeSocketIdx = -1
  const invokeResults = new Map<string, Record<string, unknown>>()
  const store: HostResult<'automation.list'>['automations'] = [
    {
      id: 'auto-user-1',
      name: '用户自建巡检',
      agent: 'claude',
      prompt: '检查依赖',
      promptTruncated: false,
      projectId: 'proj-1',
      hostId: 'local',
      workspaceId: null,
      workspaceMode: 'existing',
      schedule: '0 9 * * 1',
      timezone: 'Asia/Shanghai',
      enabled: true,
      nextRunAt: 9000,
      lastRunAt: null,
      createdByThisPlugin: false
    }
  ]

  const { WebSocketImpl } = createMockWebSocketClass(
    (frame, emit, socketIndex) => {
      if (frame.method === 'connect') {
        const params = frame.params as { role?: string }
        if (params.role === 'node') nodeSocketIdx = socketIndex
        emit({ type: 'res', id: frame.id, ok: true, payload: { protocol: 4 } })
        return
      }
      if (frame.method === 'node.event') {
        emit({ type: 'res', id: frame.id, ok: true, payload: { ok: true } })
        return
      }
      if (frame.method === 'node.invoke.result') {
        const p = frame.params as Record<string, unknown>
        if (typeof p.id === 'string') invokeResults.set(p.id, p)
        emit({ type: 'res', id: frame.id, ok: true, payload: { ok: true } })
      }
    },
    (handle, idx) => {
      socketsByIndex.set(idx, handle)
    }
  )

  const host = mockHost({
    settings: {
      serverUrl: 'wss://auto.openclaw.test',
      protocol: 'gateway-ws',
      sessionKey: 'agent:main:main',
      godMode: 'approve'
    },
    secrets: { 'openclaw.token': 'tok-auto' },
    results: {
      'project.list': () => ({
        projects: [{ id: 'proj-1', name: 'Clawca', kind: 'git', hostId: 'local', path: '/Clawca' }],
        truncated: false
      }),
      'workspace.list': () => ({ workspaces: [], truncated: false }),
      'automation.list': () => ({ automations: store.map((a) => ({ ...a })), truncated: false }),
      'automation.create': (params: {
        name: string
        prompt: string
        agent: string
        schedule: string
        projectId?: string
        timezone?: string
        enabled?: boolean
      }) => {
        const id = `auto-clawca-${store.length}`
        store.push({
          id,
          name: params.name,
          agent: params.agent,
          prompt: params.prompt,
          promptTruncated: false,
          projectId: params.projectId ?? null,
          hostId: 'local',
          workspaceId: null,
          workspaceMode: 'existing',
          schedule: params.schedule,
          timezone: params.timezone ?? 'Asia/Shanghai',
          enabled: params.enabled ?? true,
          nextRunAt: 10000,
          lastRunAt: null,
          createdByThisPlugin: true
        })
        return { automationId: id }
      },
      'automation.update': (params: { automationId: string; enabled?: boolean; name?: string }) => {
        const item = store.find((a) => a.id === params.automationId)
        if (!item) return { updated: false, reason: 'changed' as const }
        if (typeof params.enabled === 'boolean') item.enabled = params.enabled
        if (typeof params.name === 'string') item.name = params.name
        return { updated: true }
      },
      'automation.delete': (params: { automationId: string }) => {
        const idx = store.findIndex((a) => a.id === params.automationId)
        if (idx < 0) return { deleted: false, reason: 'changed' as const }
        store.splice(idx, 1)
        return { deleted: true }
      }
    }
  })

  const worker = await mountWorker(
    { default: createWorkerActivator({ WebSocketImpl }), deactivate },
    { host }
  )

  await worker.request('clawca.setNodeEnabled', { enabled: true })
  const nodeSocket = socketsByIndex.get(nodeSocketIdx)!
  const invoke = async (id: string, command: string, params: Record<string, unknown> = {}) => {
    nodeSocket.pushEvent('node.invoke.request', {
      id,
      nodeId: 'node-auto',
      command,
      paramsJSON: JSON.stringify(params)
    })
    for (let i = 0; i < 30; i++) {
      const res = invokeResults.get(id)
      if (res) return res
      await new Promise((r) => setTimeout(r, 10))
    }
    throw new Error(`timeout ${id}`)
  }

  // Read-only list works in approve mode.
  const listed = await invoke('inv-auto-list', 'orca.list_automations')
  assert.equal(listed.ok, true)
  assert.equal(JSON.parse(String(listed.payloadJSON)).automations.length, 1)

  // Mutating create in approve mode queues approval.
  const blockedCreate = await invoke('inv-auto-create-approve', 'orca.create_automation', {
    name: '每日构建',
    projectName: 'Clawca',
    agent: 'codex',
    schedule: '0 8 * * *',
    prompt: '运行全部测试'
  })
  assert.equal(blockedCreate.ok, false)
  assert.equal((blockedCreate.error as { code: string }).code, 'APPROVAL_REQUIRED')

  // Switch to auto -> create, update, delete Clawca automation succeed; non-Clawca protected!
  await worker.request('clawca.setGodMode', { mode: 'auto' })
  const created = await invoke('inv-auto-create', 'orca.create_automation', {
    name: '每日构建',
    projectName: 'Clawca',
    agent: 'codex',
    schedule: '0 8 * * *',
    prompt: '运行全部测试'
  })
  assert.equal(created.ok, true)
  const createdId = JSON.parse(String(created.payloadJSON)).automationId as string
  assert.equal(createdId, 'auto-clawca-1')

  // Protect user-created automation from remote update & delete.
  const deniedUpdate = await invoke('inv-auto-upd-user', 'orca.update_automation', {
    automationId: 'auto-user-1',
    enabled: false
  })
  assert.equal(deniedUpdate.ok, false)
  assert.ok((deniedUpdate.error as { message: string }).message.includes('Clawca 创建'))

  const deniedDelete = await invoke('inv-auto-del-user', 'orca.delete_automation', {
    automationId: 'auto-user-1'
  })
  assert.equal(deniedDelete.ok, false)

  // Update & delete Clawca-created automation succeed.
  const okUpdate = await invoke('inv-auto-upd-own', 'orca.update_automation', {
    automationId: createdId,
    enabled: false
  })
  assert.equal(okUpdate.ok, true)

  const panelList = await worker.request('clawca.listAutomations')
  assert.equal(panelList.supported, true)
  assert.equal(panelList.automations.length, 2)
  assert.equal(panelList.automations[0]?.id, createdId)
  assert.equal(panelList.automations[0]?.enabled, false)

  const toggled = await worker.request('clawca.toggleAutomation', {
    automationId: createdId,
    enabled: true
  })
  assert.equal(toggled.ok, true)
  assert.equal(toggled.automations.find((a) => a.id === createdId)?.enabled, true)

  const okDelete = await invoke('inv-auto-del-own', 'orca.delete_automation', {
    automationId: createdId
  })
  assert.equal(okDelete.ok, true)
  assert.equal((await worker.request('clawca.listAutomations')).automations.length, 1)

  await worker.deactivate()
})

test('exports clawca-orca OpenClaw Skill covering all registered Node commands and matches manifest version', async () => {
  const { readFileSync } = await import('node:fs')
  const manifest = JSON.parse(readFileSync('orca-plugin.json', 'utf8')) as { version: string }
  assert.equal(CLAWCA_VERSION, manifest.version)

  const worker = await mountWorker({ default: createWorkerActivator(), deactivate }, { host: mockHost() })
  const exported = await worker.request('clawca.exportSkill')
  assert.equal(exported.fileName, 'SKILL.md')
  assert.ok(exported.content.includes('name: clawca-orca'))
  assert.ok(exported.setupPrompt.includes('skills/clawca-orca/SKILL.md'))
  assert.ok(exported.setupPrompt.includes('gateway.nodes.commands.allow'))
  assert.ok(!exported.setupPrompt.includes('setup code'))
  for (const cmd of ORCA_NODE_COMMANDS) {
    assert.ok(exported.content.includes(cmd), `Skill missing command ${cmd}`)
    assert.ok(exported.setupPrompt.includes(cmd), `Setup prompt missing command ${cmd}`)
  }
  await worker.deactivate()
})

const statusEvent = { workspaceId: 'wt', paneKey: 'watch-pane', state: 'done' as const, receivedAt: 42 }
const watchId = 'orca_session_id:watched'
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

async function watchFixture(fetchImpl: typeof fetch, beforeRead = async () => {}, poll = false) {
  let finished = false
  const orcaCli: OrcaCliAdapter = {
    async listAgents() {
      return [{ orcaSessionId: 'watched', kind: 'chat', agent: 'codex',
        state: finished ? 'done' : 'working', worktreeId: 'wt', workspace: 'main', repo: 'demo',
        hostId: 'local', paneKey: 'watch-pane', terminalId: null, title: 'test',
        lastAssistantMessage: null, updatedAt: finished ? 42 : 1 }]
    },
    async readAgent() {
      await beforeRead()
      return { orcaSessionId: 'watched', kind: 'chat', agent: 'codex', state: 'done',
        entries: [{ kind: 'message', role: 'assistant', text: 'private reply' }], limited: false }
    },
    async sendChatAgent() { throw new Error('unexpected call') }
  }
  const host = mockHost({ settings: { serverUrl: 'https://watch.test', protocol: 'openai-http', godMode: 'auto' } })
  const worker = await mountWorker({ default: createWorkerActivator({
    fetchImpl, orcaCli, chatPollIntervalMs: poll ? 10 : 60_000
  }), deactivate }, { host })
  await worker.request('clawca.adoptAgent', { agentId: watchId, subscribe: true })
  finished = true
  return worker
}

test('revoking adoption invalidates pending event and polling reads', async () => {
  for (const poll of [false, true]) {
    let started!: () => void
    let release!: () => void
    const entered = new Promise<void>(resolve => { started = resolve })
    const blocked = new Promise<void>(resolve => { release = resolve })
    let reports = 0
    const worker = await watchFixture(async () => {
      reports++
      return Response.json({ choices: [{ message: { content: 'ok' } }] })
    }, async () => { started(); await blocked }, poll)
    try {
      const event = poll ? null : worker.emit('agent.status.changed', statusEvent)
      await Promise.race([entered, pause(500).then(() => { throw new Error('read never started') })])
      await worker.request('clawca.unadoptAgent', { agentId: watchId })
      release()
      await event
      await pause(35)
      assert.equal((await worker.request('clawca.state')).team.agents.length, 0)
      assert.equal(reports, 0)
    } finally {
      release()
      await worker.deactivate()
    }
  }
})

test('direct server changes never forward previously saved credentials', async () => {
  let api!: OrcaWorkerApi
  const headers: Array<string | null> = []
  const host = mockHost({ settings: { protocol: 'openai-http', serverUrl: 'https://a.test' } })
  const activate = createWorkerActivator({ fetchImpl: async (_, init) => {
    headers.push(new Headers(init?.headers).get('authorization'))
    return Response.json({ choices: [{ message: { content: 'ok' } }] })
  } })
  const worker = await mountWorker({ default(orca) { api = orca; activate(orca) }, deactivate }, { host })
  try {
    await worker.request('clawca.saveConfig', { token: 'fixture-a' })
    await worker.request('clawca.sendMessage', { text: 'A' })
    await api.settings.set('serverUrl', 'https://b.test')
    await worker.request('clawca.sendMessage', { text: 'B' })
    assert.deepEqual(headers, ['Bearer fixture-a', null])
    assert.equal((await worker.request('clawca.state')).config.hasToken, false)
  } finally {
    await worker.deactivate()
  }
})

test('legacy credentials stay unbound and a changed host sees no device grants after restart', async () => {
  const host = mockHost({
    settings: { serverUrl: 'wss://a.test', protocol: 'gateway-ws' },
    secrets: { 'openclaw.token': 'legacy', 'openclaw.deviceToken': 'legacy-device',
      'openclaw.nodeDeviceToken': 'legacy-node' }
  })
  const { WebSocketImpl } = createMockWebSocketClass((frame, emit) => {
    if (frame.method !== 'connect') {
      emit({ type: 'res', id: frame.id, ok: true, payload: { sessions: [], messages: [] } })
      return
    }
    const { role } = frame.params as { role: string }
    emit({ type: 'res', id: frame.id, ok: true, payload: {
      protocol: 3, auth: { deviceToken: role + '-fixture', scopes: ['operator.read'] }
    } })
  })
  let api!: OrcaWorkerApi
  const activate = createWorkerActivator({ WebSocketImpl })
  const start = () => mountWorker({ default(orca) { api = orca; activate(orca) }, deactivate }, { host })
  let worker = await start()
  try {
    const initial = await worker.request('clawca.state')
    assert.equal(initial.config.hasToken || initial.config.hasDeviceToken || initial.node.hasNodeDeviceToken, false)
    await worker.request('clawca.saveConfig', { token: 'fixture-a' })
    await worker.request('clawca.testConnection')
    const ready = await worker.request('clawca.setNodeEnabled', { enabled: true })
    assert.ok(ready.config.hasDeviceToken && ready.node.hasNodeDeviceToken)
    await worker.request('clawca.setNodeEnabled', { enabled: false })
    await api.settings.set('serverUrl', 'wss://b.test')
    await worker.deactivate()
    worker = await start()
    const other = await worker.request('clawca.state')
    assert.equal(other.config.hasToken || other.config.hasDeviceToken || other.node.hasNodeDeviceToken, false)
  } finally {
    await worker.deactivate()
  }
})

test('chat waits for the acknowledged run and matching session on both socket paths', async () => {
  const { PersistentGatewayClient } = await import('./gateway-session')
  for (const persistent of [false, true]) {
    const { WebSocketImpl } = createMockWebSocketClass((frame, emit) => {
      if (frame.method === 'connect') emit({ type: 'res', id: frame.id, ok: true, payload: { protocol: 3 } })
      if (frame.method !== 'chat.send') return
      const chat = (runId: string, sessionKey: string, text: string, state = 'final') =>
        emit({ type: 'event', event: 'chat', payload: { runId, sessionKey, text, state } })
      chat('wrong', 'main', 'foreign')
      chat('correct', 'main', 'partial', 'delta')
      emit({ type: 'res', id: frame.id, ok: true, payload: { runId: 'correct' } })
      chat('correct', 'other', 'wrong session')
      chat('', 'main', 'unknown')
      chat('correct', 'main', 'right')
    })
    const client = persistent ? new PersistentGatewayClient({}, WebSocketImpl) : undefined
    const deltas: string[] = []
    try {
      const result = await sendOpenClawChat({ serverUrl: 'wss://ws.test', sessionKey: 'main',
        model: 'test', protocol: 'gateway-ws', WebSocketImpl, persistentClient: client, timeoutMs: 500 },
        [], 'hello', undefined, { onDelta: text => deltas.push(text) })
      assert.equal(result.text, 'right')
      assert.deepEqual(deltas, ['partial'])
    } finally {
      client?.dispose()
    }
  }
})

test('concurrent approval queue operations preserve independent commands', async () => {
  const { queuePendingGodCommands, readPendingActions, takePendingAction, clearPendingActions } = await import('./team-runtime')
  let api!: OrcaWorkerApi
  const worker = await mountWorker({ default(orca) { api = orca } }, {
    host: mockHost({ settings: { serverUrl: 'https://queue.test', godMode: 'approve', sessionKey: 'one' } })
  })
  try {
    await Promise.all(['one', 'two'].map(key =>
      queuePendingGodCommands(api, [{ action: 'list_projects' }], key)))
    assert.deepEqual((await readPendingActions(api)).map(item => item.sessionKey), ['one', 'two'])
    const [first, second] = await readPendingActions(api)
    assert.equal(await takePendingAction(api, second.id), undefined)
    const claimed = await Promise.all([takePendingAction(api, first.id), takePendingAction(api, first.id),
      queuePendingGodCommands(api, [{ action: 'list_agents' }], 'three')])
    assert.equal(claimed.slice(0, 2).filter(Boolean).length, 1)
    assert.deepEqual((await readPendingActions(api)).map(item => item.sessionKey), ['two', 'three'])
    await Promise.all([queuePendingGodCommands(api, [{ action: 'list_projects' }], 'four'), clearPendingActions(api)])
    assert.deepEqual(await readPendingActions(api), [])
  } finally {
    await worker.deactivate()
  }
})

test('a failed notification can be retried and a delivered notification stays deduplicated', async () => {
  const keys: Array<string | null> = []
  const worker = await watchFixture(async (_, init) => {
    keys.push(new Headers(init?.headers).get('idempotency-key'))
    if (keys.length === 1) return new Response('unavailable', { status: 503 })
    return Response.json({ choices: [{ message: { content: 'ok' } }] })
  })
  try {
    for (let i = 0; i < 3; i++) {
      await worker.emit('agent.status.changed', statusEvent)
      await pause(25)
      const [agent] = (await worker.request('clawca.state')).team.agents
      assert.equal(agent.lastReportedStateAt, i === 0 ? 1 : statusEvent.receivedAt)
    }
    assert.equal(keys.length, 2)
    assert.ok(keys[0])
    assert.equal(keys[1], keys[0])
  } finally {
    await worker.deactivate()
  }
})

test('polling retries failed reports and concurrent events do not duplicate delivery', async () => {
  const keys: Array<string | null> = []
  const worker = await watchFixture(async (_, init) => {
    keys.push(new Headers(init?.headers).get('idempotency-key'))
    if (keys.length === 1) throw new Error('offline')
    await pause(25)
    return Response.json({ choices: [{ message: { content: 'ok' } }] })
  }, undefined, true)
  try {
    await Promise.all([worker.emit('agent.status.changed', statusEvent),
      worker.emit('agent.status.changed', { ...statusEvent, receivedAt: 43 })])
    await pause(110)
    assert.equal(keys.length, 2)
    assert.ok(keys[0])
    assert.equal(keys[1], keys[0])
  } finally {
    await worker.deactivate()
  }
})

test('pre-cancelled chat never opens a gateway socket', async () => {
  const { WebSocketImpl, getCreatedCount } = createMockWebSocketClass(() => {})
  await assert.rejects(sendOpenClawChat({
    serverUrl: 'wss://cancel.test', sessionKey: 'main', model: 'test', timeoutMs: 500,
    protocol: 'gateway-ws', signal: AbortSignal.abort(), WebSocketImpl
  }, [], 'cancelled'), /请求已取消/)
  assert.equal(getCreatedCount(), 0)
})

test('HTTP timeout and cancellation cover slow success and error response bodies', async () => {
  for (const status of [200, 503]) {
    for (const cancel of [false, true]) {
      const user = new AbortController()
      let aborted = false
      const fetchImpl: typeof fetch = async (_, init) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const fallback = setTimeout(() => controller.close(), 250)
            init?.signal?.addEventListener('abort', () => {
              clearTimeout(fallback)
              aborted = true
              controller.error(new Error('aborted stream'))
            }, { once: true })
          }
        })
        if (cancel) setTimeout(() => user.abort(), 5)
        return new Response(stream, { status })
      }
      await assert.rejects(sendOpenClawChat({
        serverUrl: 'https://slow.test', sessionKey: 'main', model: 'test', protocol: 'openai-http',
        timeoutMs: cancel ? 500 : 25, signal: user.signal, fetchImpl
      }, [], 'hello'), cancel ? /请求已取消/ : /HTTP 请求超时/)
      assert.equal(aborted, true)
    }
  }
})

async function loadPanelHistory() {
  const { readFileSync } = await import('node:fs')
  const { compileFunction } = await import('node:vm')
  const source = readFileSync('src/panel.html', 'utf8').match(/let olderPages[\s\S]*?(?=      function renderMessages\()/)
  assert.ok(source)
  return compileFunction(source[0] + '\nreturn { historyView, prependHistory }')() as {
    historyView(snapshot: import('./protocol').ClawcaSnapshot): {
      pages: object; messages: import('./protocol').ChatMessage[]; history: import('./protocol').HistoryMeta
    }
    prependHistory(snapshot: import('./protocol').ClawcaSnapshot, pages: object,
      page: Pick<import('./protocol').ClawcaSnapshot, 'messages' | 'history'>): boolean
  }
}

test('pagination returns all 600 messages in order instead of skipping pages at 500', async () => {
  const rows = Array.from({ length: 600 }, (_, i) => ({
    id: 'row-' + i, role: 'assistant', content: 'reply '.repeat(120) + i, timestamp: i
  }))
  const { WebSocketImpl } = createMockWebSocketClass((frame, emit) => {
    const { offset = 0, limit = 60 } = frame.params as { offset?: number; limit?: number }
    const end = rows.length - offset
    const payload = frame.method === 'chat.history'
      ? { messages: rows.slice(Math.max(0, end - limit), end), hasMore: end > limit,
          nextOffset: offset + limit, totalMessages: rows.length }
      : { protocol: 3, sessions: [] }
    emit({ type: 'res', id: frame.id, ok: true, payload })
  })
  const host = mockHost({ settings: { serverUrl: 'wss://pages.test', protocol: 'gateway-ws' } })
  const worker = await mountWorker({ default: createWorkerActivator({ WebSocketImpl }), deactivate }, { host })
  try {
    const { historyView, prependHistory } = await loadPanelHistory()
    const synced = await worker.request('clawca.syncHistory')
    const { serverUrl, sessionKey } = synced.config
    let snapshot = historyView(synced)
    for (let i = 0; i < 9; i++) {
      const offset = snapshot.history.nextOffset!
      const page = await worker.request('clawca.loadMoreHistory', { serverUrl, sessionKey, offset })
      assert.equal(page.messages.length, 60)
      assert.ok(prependHistory(synced, snapshot.pages, page))
      snapshot = historyView(await worker.request('clawca.state'))
    }
    assert.equal(snapshot.messages.length, 600)
    assert.deepEqual(snapshot.messages.map(m => m.id), rows.map(m => m.id))
    assert.equal(snapshot.history.hasMore, false)
    const cached = await worker.request('clawca.state')
    assert.equal(cached.messages.length, 60)
    assert.equal(cached.history.nextOffset, 60)
    const refreshed = await worker.request('clawca.syncHistory')
    assert.equal(prependHistory(refreshed, snapshot.pages, cached), false)
    assert.equal(historyView(refreshed).messages.length, 60)
    await assert.rejects(worker.request('clawca.loadMoreHistory', { serverUrl, sessionKey: 'other', offset: 60 }))
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('resolveOrcaCommand prefers bundled CLI over Electron Orca.exe on Windows', () => {
  const cliPath = 'C:\\Users\\Demo\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
  const guiPath = 'C:\\Users\\Demo\\AppData\\Local\\Programs\\orca\\Orca.exe'
  const existing = new Set([cliPath.toLowerCase(), guiPath.toLowerCase()])
  const existsSync = (p: string) => existing.has(p.toLowerCase())

  // Explicit env var wins.
  assert.equal(
    resolveOrcaCommand({
      env: { ORCA_CLI_COMMAND: 'C:\\custom\\orca.exe' },
      execPath: guiPath,
      platform: 'win32',
      existsSync
    }),
    'C:\\custom\\orca.exe'
  )

  // Trusted-worker hosted by Orca.exe resolves resources\bin\orca.exe instead of bare "orca" (which hits cwd\Orca.exe).
  assert.equal(
    resolveOrcaCommand({
      env: { PATH: 'C:\\Users\\Demo\\AppData\\Local\\Programs\\orca' },
      execPath: guiPath,
      platform: 'win32',
      existsSync
    }),
    cliPath
  )

  // PATH containing the Orca install root redirects to resources\bin\orca.exe instead of Orca.exe.
  assert.equal(
    resolveOrcaCommand({
      env: { PATH: 'C:\\Users\\Demo\\AppData\\Local\\Programs\\orca' },
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      platform: 'win32',
      existsSync
    }),
    cliPath
  )

  // macOS app bundle resolves Contents/Resources/bin/orca.
  const macCli = '/Applications/Orca.app/Contents/Resources/bin/orca'
  assert.equal(
    resolveOrcaCommand({
      env: {},
      execPath: '/Applications/Orca.app/Contents/MacOS/Orca',
      platform: 'darwin',
      existsSync: (p) => p === macCli
    }),
    macCli
  )
})

test('panel Markdown renders GFM tables, extended syntax, and unclosed streaming fences safely', async () => {
  const fs = await import('node:fs/promises')
  const html = await fs.readFile(new URL('./panel.html', import.meta.url), 'utf8')
  const start = html.indexOf('function escapeHtml(str)')
  const end = html.indexOf('function execCommandCopy(text)')
  assert.ok(start > 0 && end > start)
  const { renderMarkdown, parseLearnedNotice } = new Function(
    `${html.slice(start, end)}; return { renderMarkdown, parseLearnedNotice }`
  )() as {
    renderMarkdown: (md: string) => string
    parseLearnedNotice: (
      text: string
    ) => { action: string; skill: string; detail: string; canUndo: boolean } | null
  }

  const tableMd = [
    '| 平台 | 开户费 | 个人免执照 |',
    '|---|---:|:---:|',
    '| [EpayFun](https://epayfun.com) | **0 元（官网宣称）** | ✅ |',
    '| `a|b` \\| c | ~~100 元~~ | <script>alert(1)</script> |'
  ].join('\n')
  const out = renderMarkdown(tableMd)
  assert.ok(out.includes('<div class="md-table-wrap"'))
  assert.ok(out.includes('<table><thead><tr>'))
  assert.ok(out.includes('style="text-align:right"'))
  assert.ok(out.includes('style="text-align:center"'))
  assert.ok(out.includes('data-ext-url="https://epayfun.com"'))
  assert.ok(out.includes('<strong>0 元（官网宣称）</strong>'))
  assert.ok(out.includes('<code>a|b</code> | c'))
  assert.ok(out.includes('<del>100 元</del>'))
  assert.ok(!out.includes('<script>'))
  assert.ok(out.includes('data-copy-table="1"'))

  const rich = renderMarkdown(
    [
      '#### 四级标题',
      '',
      '---',
      '',
      '> 第一行引用',
      '> 第二行引用',
      '',
      '- [x] 已完成任务',
      '- [ ] 待办任务',
      '',
      '访问 https://example.com/docs 查看详情',
      '',
      '```ts',
      'const live = 1'
    ].join('\n')
  )
  assert.ok(rich.includes('<h4>四级标题</h4>'))
  assert.ok(rich.includes('<hr />'))
  assert.ok(rich.includes('<blockquote>第一行引用<br />第二行引用</blockquote>'))
  assert.ok(rich.includes('class="md-task"'))
  assert.ok(rich.includes('data-ext-url="https://example.com/docs"'))
  assert.ok(rich.includes('<div class="code-wrap">') && rich.includes('const live = 1'))

  const learned = parseLearnedNotice(
    '💾 Learned: updated `compare-payable-plans` (补充收款渠道核验：免月费不等于免开户费，能下单也不代表易支付完整兼容。). Say "undo" to revert this skill change.'
  )
  assert.deepEqual(learned, {
    action: '更新',
    skill: 'compare-payable-plans',
    detail: '补充收款渠道核验：免月费不等于免开户费，能下单也不代表易支付完整兼容。',
    canUndo: true
  })
  assert.equal(parseLearnedNotice('普通回复里提到了 Learned: updated foo'), null)
  assert.equal(parseLearnedNotice('Learned: updated `a`.\n\n第二段正文'), null)
})

test('clawca.copyText writes to host clipboard and reports failure cleanly', async () => {
  const copied: string[] = []
  let failNext = false
  const host = mockHost({ settings: {} })
  const worker = await mountWorker(
    {
      default: createWorkerActivator({
        writeClipboard: async (text) => {
          if (failNext) throw new Error('clipboard unavailable')
          copied.push(text)
        }
      }),
      deactivate
    },
    { host }
  )
  try {
    const okRes = await worker.request('clawca.copyText', { text: '你好 Clawca\n| a | b |' })
    assert.deepEqual(okRes, { ok: true })
    assert.deepEqual(copied, ['你好 Clawca\n| a | b |'])

    failNext = true
    const errRes = await worker.request('clawca.copyText', { text: 'fail' })
    assert.deepEqual(errRes, { ok: false })
  } finally {
    await worker.deactivate()
  }
})

test('long-running WS chat resets idle timeout on agent/status/delta activity', async () => {
  const { WebSocketImpl } = createMockWebSocketClass((frame, emit) => {
    if (frame.method === 'connect') {
      emit({ type: 'res', id: frame.id, ok: true, payload: { protocol: 3 } })
      return
    }
    if (frame.method === 'chat.send') {
      const sessionKey = (frame.params as { sessionKey: string }).sessionKey
      emit({ type: 'res', id: frame.id, ok: true, payload: { runId: 'long-run-1' } })
      setTimeout(() => emit({ type: 'event', event: 'chat', payload: { sessionKey, runId: 'long-run-1', state: 'status', phase: 'waiting_for_model' } }), 35)
      setTimeout(() => emit({ type: 'event', event: 'agent', payload: { sessionKey, runId: 'long-run-1', phase: 'tool' } }), 70)
      setTimeout(() => emit({ type: 'event', event: 'chat', payload: { sessionKey, runId: 'long-run-1', state: 'delta', deltaText: 'working...' } }), 105)
      setTimeout(() => emit({ type: 'event', event: 'chat', payload: { sessionKey, runId: 'long-run-1', state: 'final', message: { content: 'long task done' } } }), 140)
    }
  })

  const result = await sendOpenClawChat(
    {
      serverUrl: 'wss://long.test',
      protocol: 'gateway-ws',
      sessionKey: 'agent:main:main',
      model: 'openclaw:main',
      timeoutMs: 80,
      WebSocketImpl
    },
    [],
    'run long task'
  )
  assert.equal(result.text, 'long task done')
})

test('async sendMessage returns immediately and finishes via stateChanged without hitting IPC timeout', async () => {
  let finishTurn: (() => void) | null = null
  const { WebSocketImpl } = createMockWebSocketClass((frame, emit) => {
    if (frame.method === 'connect') {
      emit({ type: 'res', id: frame.id, ok: true, payload: { protocol: 3 } })
      return
    }
    if (frame.method === 'chat.send') {
      const sessionKey = (frame.params as { sessionKey: string }).sessionKey
      emit({ type: 'res', id: frame.id, ok: true, payload: { runId: 'async-run-1' } })
      finishTurn = () => {
        emit({ type: 'event', event: 'chat', payload: { sessionKey, runId: 'async-run-1', state: 'final', message: { content: 'background complete' } } })
      }
    }
  })
  const host = mockHost({ settings: { serverUrl: 'wss://async.test', protocol: 'gateway-ws' } })
  const worker = await mountWorker({ default: createWorkerActivator({ WebSocketImpl }), deactivate }, { host })
  try {
    const immediate = await worker.request('clawca.sendMessage', { text: 'heavy job', async: true })
    assert.equal(immediate.sending?.active, true)
    assert.equal(immediate.messages.at(-1)?.content, 'heavy job')

    for (let i = 0; i < 30 && !finishTurn; i++) await pause(10)
    assert.ok(finishTurn, 'chat.send should have dispatched')
    finishTurn!()

    let finalState = await worker.request('clawca.state')
    for (let i = 0; i < 30 && finalState.sending?.active; i++) {
      await pause(10)
      finalState = await worker.request('clawca.state')
    }
    assert.equal(finalState.sending, null)
    assert.equal(finalState.messages.at(-1)?.content, 'background complete')
  } finally {
    await worker.deactivate()
  }
})

test('listModels and setSessionOptions patch Gateway session and pass thinking on chat.send', async () => {
  const seenPatches: Array<Record<string, unknown>> = []
  const seenChatSends: Array<Record<string, unknown>> = []
  const { WebSocketImpl } = createMockWebSocketClass((frame, emit) => {
    if (frame.method === 'connect') {
      emit({ type: 'res', id: frame.id, ok: true, payload: { protocol: 3 } })
      return
    }
    if (frame.method === 'models.list') {
      emit({
        type: 'res',
        id: frame.id,
        ok: true,
        payload: {
          models: [
            {
              id: 'claude-sonnet-4',
              name: 'Claude Sonnet 4',
              provider: 'anthropic',
              available: true,
              reasoning: true,
              thinkingLevels: [
                { id: 'off', label: 'Off' },
                { id: 'high', label: 'High' }
              ]
            }
          ]
        }
      })
      return
    }
    if (frame.method === 'sessions.patch') {
      seenPatches.push((frame.params as Record<string, unknown>) || {})
      emit({ type: 'res', id: frame.id, ok: true, payload: { ok: true } })
      return
    }
    if (frame.method === 'chat.send') {
      const params = (frame.params as Record<string, unknown>) || {}
      seenChatSends.push(params)
      emit({ type: 'res', id: frame.id, ok: true, payload: { runId: 'think-run-1' } })
      emit({
        type: 'event',
        event: 'chat',
        payload: {
          sessionKey: params.sessionKey,
          runId: 'think-run-1',
          state: 'final',
          message: { content: 'reasoned reply' }
        }
      })
    }
  })

  const host = mockHost({ settings: { serverUrl: 'wss://models.test', protocol: 'gateway-ws' } })
  const worker = await mountWorker({ default: createWorkerActivator({ WebSocketImpl }), deactivate }, { host })
  try {
    const listed = await worker.request('clawca.listModels', { refresh: true })
    assert.equal(listed.models.length, 1)
    assert.equal(listed.models[0]?.id, 'anthropic/claude-sonnet-4')
    assert.equal(listed.models[0]?.thinkingLevels?.length, 2)

    const patched = await worker.request('clawca.setSessionOptions', {
      model: 'anthropic/claude-sonnet-4',
      thinkingLevel: 'high'
    })
    assert.equal(patched.ok, true)
    assert.equal(patched.warning, undefined)
    assert.deepEqual(seenPatches[0], {
      key: 'agent:main:main',
      model: 'anthropic/claude-sonnet-4',
      thinkingLevel: 'high'
    })
    assert.deepEqual(patched.snapshot.sessionOptions, {
      model: 'anthropic/claude-sonnet-4',
      thinkingLevel: 'high'
    })

    const sent = await worker.request('clawca.sendMessage', { text: 'think hard' })
    assert.equal(sent.messages.at(-1)?.content, 'reasoned reply')
    assert.equal(seenChatSends[0]?.thinking, 'high')
  } finally {
    await worker.deactivate()
  }
})

test('custom command templates load defaults, persist updates, and allow clearing', async () => {
  const host = mockHost({ settings: { serverUrl: 'wss://tpl.test' } })
  const worker = await mountWorker({ default: createWorkerActivator(), deactivate }, { host })
  try {
    const initial = await worker.request('clawca.state')
    assert.ok(Array.isArray(initial.templates) && initial.templates.length === 4)

    const updated = await worker.request('clawca.saveTemplates', {
      templates: [
        { id: 'custom-1', title: '巡检日志', prompt: '查看最近错误日志', autoSend: true, createdAt: 100 },
        { id: 'empty-ignored', title: '   ', prompt: 'ignored', createdAt: 101 }
      ]
    })
    assert.equal(updated.templates?.length, 1)
    assert.equal(updated.templates?.[0]?.id, 'custom-1')
    assert.equal(updated.templates?.[0]?.autoSend, true)

    const cleared = await worker.request('clawca.saveTemplates', { templates: [] })
    assert.deepEqual(cleared.templates, [])
  } finally {
    await worker.deactivate()
  }
})

test('multi-workspace batch tasks list workspaces, dispatch in parallel, and respect emergency stop', async () => {
  let spawnCount = 0
  const host = mockHost({
    settings: { serverUrl: 'wss://batch.test', godMode: 'auto' },
    results: {
      'project.list': () => ({
        projects: [
          { id: 'proj-a', name: 'Alpha', kind: 'git', path: '/a', hidden: false, hostId: 'local' },
          { id: 'proj-b', name: 'Beta', kind: 'git', path: '/b', hidden: false, hostId: 'local' },
          { id: 'proj-h', name: 'Hidden', kind: 'git', path: '/h', hidden: true, hostId: 'local' }
        ],
        truncated: false
      }),
      'workspace.list': () => ({
        workspaces: [
          { id: 'ws-a', name: 'main', projectId: 'proj-a', project: 'Alpha', branch: 'main', kind: 'worktree', hostId: 'local', path: '/a' },
          { id: 'ws-b', name: 'dev', projectId: 'proj-b', project: 'Beta', branch: 'dev', kind: 'worktree', hostId: 'local', path: '/b' },
          { id: 'ws-h', name: 'secret', projectId: 'proj-h', project: 'Hidden', branch: 'main', kind: 'worktree', hostId: 'local', path: '/h' }
        ],
        truncated: false
      }),
      'agent.launch': (params: { workspaceId?: string }) => {
        spawnCount++
        return {
          terminalId: `term-batch-${spawnCount}`,
          workspaceId: params.workspaceId
        }
      }
    }
  })
  const worker = await mountWorker({ default: createWorkerActivator(), deactivate }, { host })
  try {
    const listed = await worker.request('clawca.listWorkspaces')
    assert.deepEqual(
      listed.workspaces.map((w) => w.workspaceId),
      ['ws-a', 'ws-b']
    )

    const dispatched = await worker.request('clawca.dispatchBatchTask', {
      workspaceIds: ['ws-a', 'ws-b', 'ws-missing'],
      agent: 'codex',
      prompt: '运行测试并汇报',
      subscribe: true
    })
    assert.equal(dispatched.run.items.length, 3)
    assert.equal(dispatched.run.items.filter((i) => i.status === 'launched').length, 2)
    assert.equal(dispatched.run.items.filter((i) => i.status === 'failed').length, 1)
    assert.equal(dispatched.snapshot.batchRuns?.length, 1)
    assert.equal(dispatched.snapshot.team.agents.length, 2)

    await worker.request('clawca.setGodMode', { mode: 'off' })
    await assert.rejects(
      worker.request('clawca.dispatchBatchTask', {
        workspaceIds: ['ws-a'],
        agent: 'codex',
        prompt: 'blocked while stopped'
      })
    )
  } finally {
    await worker.deactivate()
  }
})

test('security boundaries pin TLS fingerprints, redact URLs, and bound God commands', async () => {
  const fingerprint = 'aa'.repeat(32)
  assert.equal(matchesTlsFingerprint(fingerprint, 'AA:'.concat('AA:'.repeat(31))), true)
  await assert.rejects(
    assertTlsFingerprint('ws://openclaw.test', fingerprint),
    /必须使用 wss/,
    'a pinned connection must fail closed when it is not TLS'
  )

  assert.throws(() => normalizeBaseUrl('https://user:password@example.test'), /不能包含用户名或密码/)
  assert.throws(() => normalizeBaseUrl('https://example.test/?token=secret'), /不能包含查询参数或片段/)
  assert.equal(
    redactSensitiveText('连接失败 https://user:secret@example.test/api?token=abc#frag'),
    '连接失败 https://example.test/api'
  )

  const commands = Array.from({ length: MAX_GOD_COMMANDS + 1 }, () => ({ action: 'list_projects' }))
  assert.throws(
    () => parseGodCommands(`\`\`\`clawca\n${JSON.stringify(commands)}\n\`\`\``),
    /最多执行/
  )
  assert.throws(
    () => parseGodCommands(`\`\`\`clawca\n${'x'.repeat(128 * 1024 + 1)}\n\`\`\``),
    /总大小不能超过/
  )

  assert.throws(
    () => validateChatAttachments(Array.from({ length: 9 }, () => ({
      fileName: 'a.txt',
      mimeType: 'text/plain',
      contentBase64: 'YQ==',
      sizeBytes: 1,
      origin: 'file' as const
    }))),
    /附件数量不能超过/
  )
  assert.throws(
    () => validateChatAttachments([{
      fileName: 'a.txt',
      mimeType: 'text/plain',
      contentBase64: 'x'.repeat(8 * 1024 * 1024 + 1),
      sizeBytes: 1,
      origin: 'file'
    }]),
    /附件编码内容不能超过/
  )

  const decoded = decodeSetupCode(JSON.stringify({
    url: 'wss://openclaw.test',
    bootstrapToken: 'boot',
    tlsFingerprint: 'AA:'.concat('AA:'.repeat(31))
  }))
  assert.equal(decoded.tlsFingerprint, fingerprint)
  assert.throws(
    () => decodeSetupCode(JSON.stringify({
      url: 'wss://openclaw.test/?token=secret',
      bootstrapToken: 'boot'
    })),
    /缺少有效的 OpenClaw Gateway 地址/
  )
})

test('worker rejects oversized attachments before dispatching a request', async () => {
  const worker = await mountWorker(
    { default: createWorkerActivator(), deactivate },
    { host: mockHost({ settings: { serverUrl: 'https://attachments.test', protocol: 'openai-http' } }) }
  )
  try {
    await assert.rejects(
      worker.request('clawca.sendMessage', {
        text: 'blocked attachment batch',
        attachments: Array.from({ length: 9 }, () => ({
          fileName: 'a.txt',
          mimeType: 'text/plain',
          contentBase64: 'YQ==',
          sizeBytes: 1,
          origin: 'file' as const
        }))
      }),
      /附件数量不能超过/
    )
  } finally {
    await worker.deactivate()
  }
})

test('background failures are exposed as structured diagnostics', async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(JSON.stringify({ error: 'https://user:secret@example.test/?token=abc' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' }
    })
  const worker = await mountWorker(
    { default: createWorkerActivator({ fetchImpl }), deactivate },
    { host: mockHost({ settings: { serverUrl: 'https://diagnostics.test', protocol: 'openai-http' } }) }
  )
  try {
    const result = await worker.request('clawca.listModels', { refresh: true })
    const diagnostic = result.snapshot.diagnostics?.at(-1)
    assert.equal(diagnostic?.code, 'models.refresh_failed')
    assert.equal(diagnostic?.message.includes('secret'), false)
    assert.equal(diagnostic?.message.includes('token=abc'), false)
  } finally {
    await worker.deactivate()
  }
})

test('clawca.state includes current plugin version for the About view', async () => {
  const worker = await mountWorker(
    { default: createWorkerActivator(), deactivate },
    { host: mockHost() }
  )
  try {
    const snapshot = await worker.request('clawca.state')
    assert.equal(snapshot.version, CLAWCA_VERSION)
  } finally {
    await worker.deactivate()
  }
})
