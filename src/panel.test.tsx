import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { ClawcaSnapshot } from './protocol'

test('renders settings when unconfigured, then sends chat after configuring', async () => {
  let state: ClawcaSnapshot = {
    config: {
      serverUrl: '',
      protocol: 'auto',
      sessionKey: 'agent:main:main',
      model: 'openclaw:main',
      timeoutSeconds: 60,
      hasToken: false
    },
    connection: {
      status: 'unconfigured',
      activeProtocol: null,
      latencyMs: null,
      detail: '尚未配置云端 OpenClaw 地址',
      checkedAt: null
    },
    messages: []
  }

  const host = mockHost({
    requests: {
      'clawca.state': () => state,
      'clawca.saveConfig': (patch) => {
        state = {
          ...state,
          config: {
            ...state.config,
            serverUrl: patch.serverUrl ?? state.config.serverUrl,
            hasToken: Boolean(patch.token) || state.config.hasToken
          },
          connection: {
            status: 'idle',
            activeProtocol: null,
            latencyMs: null,
            detail: '已保存地址',
            checkedAt: null
          }
        }
        return state
      },
      'clawca.testConnection': () => {
        state = {
          ...state,
          connection: {
            status: 'connected',
            activeProtocol: 'gateway-ws',
            latencyMs: 25,
            detail: 'Gateway WebSocket 在线（25ms）',
            checkedAt: Date.now()
          }
        }
        return state.connection
      },
      'clawca.sendMessage': ({ text }) => {
        state = {
          ...state,
          messages: [
            ...state.messages,
            { id: 'u1', role: 'user', content: text, createdAt: Date.now() },
            {
              id: 'a1',
              role: 'assistant',
              content: `收到：${text}`,
              createdAt: Date.now(),
              protocol: 'gateway-ws'
            }
          ]
        }
        return state
      },
      'clawca.clearChat': () => {
        state = { ...state, messages: [] }
        return state
      }
    }
  })

  const view = await mount(panel, { host })
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])

  await view.type({ label: 'OpenClaw 地址' }, 'https://cloud.openclaw.test')
  await view.press({ text: '保存并测试连接' })
  assert.equal(state.connection.status, 'connected')

  await view.select({ label: 'Clawca 视图' }, 'chat')
  await view.type({ label: '发送给云端 OpenClaw' }, '你好爪卡')
  await view.press({ text: '发送' })

  assert.equal(state.messages.length, 2)
  assert.equal(view.warnings.length, 0)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
