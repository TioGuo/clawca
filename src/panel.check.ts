import { defineCheck } from 'orca/testing'

export default defineCheck({
  unconfigured: {},
  connected_empty: {
    settings: {
      serverUrl: 'https://openclaw.example.com',
      protocol: 'auto',
      sessionKey: 'agent:main:main',
      model: 'openclaw:main'
    },
    storage: {
      'connection.state': {
        status: 'connected',
        activeProtocol: 'gateway-ws',
        latencyMs: 42,
        detail: '已通过 OpenClaw Gateway WebSocket 连接（42ms）',
        checkedAt: 1766193600000
      }
    }
  },
  chatting: {
    settings: {
      serverUrl: 'https://openclaw.example.com',
      protocol: 'auto',
      sessionKey: 'agent:main:main',
      model: 'openclaw:main'
    },
    storage: {
      'connection.state': {
        status: 'connected',
        activeProtocol: 'gateway-ws',
        latencyMs: 38,
        detail: 'Gateway WebSocket 在线（38ms）',
        checkedAt: 1766193600000
      },
      'chat.messages': [
        {
          id: 'u-1',
          role: 'user',
          content: '你好云端 OpenClaw，汇报下今天的状态',
          createdAt: 1766193500000
        },
        {
          id: 'a-1',
          role: 'assistant',
          content: '收到！云端 OpenClaw 运行正常，随时可以开始协作。',
          createdAt: 1766193520000,
          protocol: 'gateway-ws'
        }
      ]
    }
  }
})
