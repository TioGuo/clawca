import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { ClawcaSnapshot } from './protocol'

test('pairs via setup code and chats with cloud OpenClaw', async () => {
  let state: ClawcaSnapshot = {
    config: {
      serverUrl: '',
      protocol: 'auto',
      sessionKey: 'agent:main:main',
      model: 'openclaw:main',
      timeoutSeconds: 60,
      hasToken: false,
      hasDeviceToken: false,
      deviceIdShort: null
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
      'clawca.connectWithSetupCode': ({ setupCode }) => {
        assert.equal(setupCode, 'eyJ1cmwiOiJ3c3M6Ly9jbG91ZC50ZXN0In0')
        state = {
          ...state,
          config: {
            ...state.config,
            serverUrl: 'wss://cloud.test',
            protocol: 'gateway-ws',
            hasDeviceToken: true,
            deviceIdShort: 'abcdef123456'
          },
          connection: {
            status: 'connected',
            activeProtocol: 'gateway-ws',
            latencyMs: 28,
            detail: '设置码配对成功（wss://cloud.test，28ms）',
            checkedAt: Date.now()
          }
        }
        return state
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

  await view.type({ label: 'OpenClaw 设置码' }, 'eyJ1cmwiOiJ3c3M6Ly9jbG91ZC50ZXN0In0')
  await view.press({ text: '使用设置码连接' })
  assert.equal(state.connection.status, 'connected')
  assert.equal(state.config.hasDeviceToken, true)

  await view.press({ text: '开始对话' })
  await view.type({ label: '发送给云端 OpenClaw' }, '你好爪卡')
  await view.press({ text: '发送' })

  assert.equal(state.messages.length, 2)
  assert.equal(view.warnings.length, 0)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
