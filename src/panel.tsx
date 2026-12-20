import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  Input,
  Markdown,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  Textarea,
  type PanelContext
} from 'orca'
import type {
  ClawcaConfigView,
  ClawcaSnapshot,
  ConnectionState,
  OpenClawProtocol
} from './protocol'

const DEFAULT_CONFIG: ClawcaConfigView = {
  serverUrl: '',
  protocol: 'auto',
  sessionKey: 'agent:main:main',
  model: 'openclaw:main',
  timeoutSeconds: 60,
  hasToken: false,
  hasDeviceToken: false,
  deviceIdShort: null
}

const DEFAULT_CONNECTION: ConnectionState = {
  status: 'unconfigured',
  activeProtocol: null,
  latencyMs: null,
  detail: '尚未配置云端 OpenClaw 地址（可直接粘贴设置码一键配对）',
  checkedAt: null
}

const snapshotAtom = atom<ClawcaSnapshot>({
  config: DEFAULT_CONFIG,
  connection: DEFAULT_CONNECTION,
  messages: []
})

const activeTabAtom = atom<'chat' | 'settings'>('clawca.tab', 'chat')
const draftAtom = atom('clawca.draft', '')
const setupCodeDraftAtom = atom('')
const streamingTextAtom = atom<string | null>(null)
const sendingAtom = atom(false)
const testingAtom = atom(false)
const pairingAtom = atom(false)
const savingAtom = atom(false)
const noticeAtom = atom<{ tone: 'success' | 'danger' | 'neutral'; text: string } | null>(null)

// Manual settings form draft atoms.
const formUrlAtom = atom('clawca.form.url', '')
const formTokenAtom = atom('')
const formProtocolAtom = atom<OpenClawProtocol>('clawca.form.protocol', 'auto')
const formSessionKeyAtom = atom('clawca.form.sessionKey', 'agent:main:main')
const formModelAtom = atom('clawca.form.model', 'openclaw:main')

const PROTOCOL_OPTIONS = [
  { value: 'auto', label: '自动检测（WS 优先 / HTTP 回退）' },
  { value: 'gateway-ws', label: 'OpenClaw Gateway WebSocket' },
  { value: 'openai-http', label: 'OpenAI 兼容 HTTP (/v1/chat/completions)' }
] as const

function hydrateFormFromConfig(config: ClawcaConfigView): void {
  set(formUrlAtom, config.serverUrl)
  set(formProtocolAtom, config.protocol)
  set(formSessionKeyAtom, config.sessionKey)
  set(formModelAtom, config.model)
}

function applySnapshot(next: ClawcaSnapshot, syncForm = false): void {
  set(snapshotAtom, next)
  if (syncForm) {
    hydrateFormFromConfig(next.config)
  }
}

function statusBadgeMeta(connection: ConnectionState): {
  tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
  label: string
} {
  if (read(pairingAtom)) return { tone: 'accent', label: '配对中' }
  if (read(sendingAtom)) return { tone: 'accent', label: '回复中' }
  if (read(testingAtom)) return { tone: 'accent', label: '测试中' }
  switch (connection.status) {
    case 'connected':
      return {
        tone: 'success',
        label: connection.activeProtocol === 'openai-http' ? 'HTTP 在线' : 'WS 在线'
      }
    case 'error':
      return { tone: 'danger', label: '连接失败' }
    case 'idle':
      return { tone: 'warning', label: '待测试' }
    default:
      return { tone: 'neutral', label: '未配置' }
  }
}

async function refreshState(): Promise<void> {
  const next = await plugin.request('clawca.state')
  applySnapshot(next, true)
  if (!next.config.serverUrl) {
    set(activeTabAtom, 'settings')
  }
}

async function connectWithSetupCode(): Promise<void> {
  const code = read(setupCodeDraftAtom).trim()
  if (!code || read(pairingAtom)) return
  set(pairingAtom, true)
  set(noticeAtom, null)
  try {
    const next = await plugin.request(
      'clawca.connectWithSetupCode',
      { setupCode: code },
      { timeoutMs: 45_000 }
    )
    applySnapshot(next, true)
    if (next.connection.status === 'connected') {
      set(setupCodeDraftAtom, '')
      set(noticeAtom, { tone: 'success', text: next.connection.detail })
    } else {
      set(noticeAtom, { tone: 'danger', text: next.connection.detail })
    }
  } catch (err) {
    set(noticeAtom, {
      tone: 'danger',
      text: err instanceof Error ? err.message : String(err)
    })
  } finally {
    set(pairingAtom, false)
  }
}

async function testConnection(): Promise<void> {
  if (read(testingAtom)) return
  set(testingAtom, true)
  set(noticeAtom, null)
  try {
    const connection = await plugin.request('clawca.testConnection')
    const current = read(snapshotAtom)
    set(snapshotAtom, { ...current, connection })
    set(noticeAtom, {
      tone: connection.status === 'connected' ? 'success' : 'danger',
      text: connection.detail
    })
  } catch (err) {
    set(noticeAtom, {
      tone: 'danger',
      text: err instanceof Error ? err.message : String(err)
    })
  } finally {
    set(testingAtom, false)
  }
}

async function saveSettings(alsoTest: boolean): Promise<void> {
  if (read(savingAtom)) return
  set(savingAtom, true)
  set(noticeAtom, null)
  try {
    const tokenInput = read(formTokenAtom).trim()
    const next = await plugin.request('clawca.saveConfig', {
      serverUrl: read(formUrlAtom).trim(),
      protocol: read(formProtocolAtom),
      sessionKey: read(formSessionKeyAtom).trim() || 'agent:main:main',
      model: read(formModelAtom).trim() || 'openclaw:main',
      ...(tokenInput ? { token: tokenInput } : {})
    })
    set(formTokenAtom, '')
    applySnapshot(next, true)
    if (alsoTest && next.config.serverUrl) {
      await testConnection()
    } else {
      set(noticeAtom, { tone: 'success', text: '连接配置已保存' })
    }
  } catch (err) {
    set(noticeAtom, {
      tone: 'danger',
      text: err instanceof Error ? err.message : String(err)
    })
  } finally {
    set(savingAtom, false)
  }
}

async function clearSavedToken(): Promise<void> {
  set(savingAtom, true)
  try {
    const next = await plugin.request('clawca.clearToken')
    set(formTokenAtom, '')
    applySnapshot(next, true)
    set(noticeAtom, { tone: 'neutral', text: '已从系统钥匙串清除 Token 与设备配对凭据' })
  } finally {
    set(savingAtom, false)
  }
}

async function sendMessage(): Promise<void> {
  const text = read(draftAtom).trim()
  if (!text || read(sendingAtom)) return
  set(sendingAtom, true)
  set(draftAtom, '')
  set(streamingTextAtom, '')
  set(noticeAtom, null)
  try {
    const next = await plugin.request('clawca.sendMessage', { text }, { timeoutMs: 120_000 })
    applySnapshot(next, false)
  } catch (err) {
    set(noticeAtom, {
      tone: 'danger',
      text: err instanceof Error ? err.message : String(err)
    })
  } finally {
    set(streamingTextAtom, null)
    set(sendingAtom, false)
  }
}

async function clearChat(): Promise<void> {
  const next = await plugin.request('clawca.clearChat')
  applySnapshot(next, false)
  set(noticeAtom, null)
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('clawca.stateChanged', (next) => {
      applySnapshot(next, false)
    }),
    plugin.on('clawca.stream', ({ text }) => {
      if (read(sendingAtom)) {
        set(streamingTextAtom, text)
      }
    })
  )
  void refreshState()
}

function ChatTabView(snapshot: ClawcaSnapshot) {
  const draft = read(draftAtom)
  const sending = read(sendingAtom)
  const streamingText = read(streamingTextAtom)
  const notice = read(noticeAtom)

  if (!snapshot.config.serverUrl) {
    return (
      <EmptyState
        icon="cloud"
        title="连接你的云端 OpenClaw"
        description="粘贴 OpenClaw「连接设备」里的设置码，或手动填地址和 Token 即可开聊。"
      >
        <Button icon="link" onPress={() => set(activeTabAtom, 'settings')}>
          去配对 / 配置
        </Button>
      </EmptyState>
    )
  }

  return (
    <Stack gap="sm">
      {notice && notice.tone === 'danger' ? (
        <Callout tone="danger" title="请求异常" icon="error">
          <Text size="xs">{notice.text}</Text>
        </Callout>
      ) : null}

      {snapshot.messages.length === 0 && !sending ? (
        <EmptyState
          icon="bot"
          title="开始和 OpenClaw 对话"
          description={`目标：${snapshot.config.serverUrl}`}
        />
      ) : (
        <Box maxHeight={420} scroll="y" gap="sm" padding="xs">
          {snapshot.messages.map((msg) => (
            <Box
              key={msg.id}
              padding="sm"
              radius="md"
              border={msg.error ? 'danger' : true}
              background={msg.role === 'user' ? 'muted' : 'card'}
              gap="xs"
            >
              <Row justify="between" align="center">
                <Badge tone={msg.error ? 'danger' : msg.role === 'user' ? 'neutral' : 'accent'}>
                  {msg.role === 'user' ? '你' : msg.error ? '错误' : 'OpenClaw'}
                </Badge>
                <RelativeTime at={msg.createdAt} muted />
              </Row>
              {msg.error ? (
                <Text tone="danger" size="sm">
                  {msg.content}
                </Text>
              ) : msg.role === 'assistant' ? (
                <Markdown content={msg.content} />
              ) : (
                <Text size="sm">{msg.content}</Text>
              )}
            </Box>
          ))}

          {sending ? (
            <Box padding="sm" radius="md" border="accent" background="card" gap="xs">
              <Row justify="between" align="center">
                <Badge tone="accent">OpenClaw</Badge>
                <Spinner label="等待云端 OpenClaw 回复" labelHidden />
              </Row>
              {streamingText ? (
                <Markdown content={streamingText} />
              ) : (
                <Text muted size="xs">
                  正在等待云端 OpenClaw 回复...
                </Text>
              )}
            </Box>
          ) : null}
        </Box>
      )}

      <Separator />

      <Stack gap="xs">
        <Textarea
          label="发送给云端 OpenClaw"
          labelHidden
          placeholder="输入消息，直接和云端 OpenClaw 对话..."
          rows={3}
          value={draft}
          disabled={sending}
          onChange={(v) => set(draftAtom, v)}
          onSubmit={() => void sendMessage()}
        />
        <Row justify="between" align="center">
          <Button
            variant="ghost"
            size="sm"
            icon="delete"
            disabled={sending || snapshot.messages.length === 0}
            onPress={() => void clearChat()}
          >
            清空对话
          </Button>
          <Button
            tone="accent"
            size="sm"
            icon="play"
            disabled={sending || draft.trim().length === 0}
            onPress={() => void sendMessage()}
          >
            {sending ? '发送中...' : '发送'}
          </Button>
        </Row>
      </Stack>
    </Stack>
  )
}

function SettingsTabView(snapshot: ClawcaSnapshot) {
  const setupCode = read(setupCodeDraftAtom)
  const pairing = read(pairingAtom)
  const serverUrl = read(formUrlAtom)
  const tokenDraft = read(formTokenAtom)
  const protocol = read(formProtocolAtom)
  const sessionKey = read(formSessionKeyAtom)
  const model = read(formModelAtom)
  const saving = read(savingAtom)
  const testing = read(testingAtom)
  const notice = read(noticeAtom)

  return (
    <Stack gap="md">
      <Card
        title="设置码一键连接（推荐）"
        description="在 OpenClaw「设置 → 设备 → 连接设备」点「复制设置码」，粘贴到下方即可自动配对并加密保存设备凭据。"
      >
        <Stack gap="sm">
          {snapshot.config.hasDeviceToken ? (
            <Row justify="between" align="center">
              <Badge tone="success">
                已配对设备{snapshot.config.deviceIdShort ? ` · ${snapshot.config.deviceIdShort}` : ''}
              </Badge>
              <Button
                variant="ghost"
                tone="danger"
                size="xs"
                disabled={saving || pairing}
                onPress={() => void clearSavedToken()}
              >
                解除配对
              </Button>
            </Row>
          ) : null}

          <Textarea
            label="OpenClaw 设置码"
            placeholder="粘贴 eyJ1cmwi... 或 oc-pair://..."
            rows={3}
            value={setupCode}
            disabled={pairing}
            onChange={(v) => set(setupCodeDraftAtom, v)}
            onSubmit={() => void connectWithSetupCode()}
          />

          <Row gap="xs" wrap>
            <Button
              tone="accent"
              size="sm"
              icon="link"
              disabled={pairing || setupCode.trim().length === 0}
              onPress={() => void connectWithSetupCode()}
            >
              {pairing ? '配对连接中...' : '使用设置码连接'}
            </Button>
          </Row>
        </Stack>
      </Card>

      {notice ? (
        <Callout
          tone={notice.tone === 'success' ? 'success' : notice.tone === 'danger' ? 'danger' : 'neutral'}
          title={notice.tone === 'success' ? '连接成功' : notice.tone === 'danger' ? '连接状态' : '提示'}
        >
          <Stack gap="xs">
            <Text size="xs">{notice.text}</Text>
            {notice.tone === 'success' ? (
              <Row>
                <Button size="xs" tone="accent" icon="bot" onPress={() => set(activeTabAtom, 'chat')}>
                  开始对话
                </Button>
              </Row>
            ) : null}
          </Stack>
        </Callout>
      ) : (
        <Callout
          tone={
            snapshot.connection.status === 'connected'
              ? 'success'
              : snapshot.connection.status === 'error'
                ? 'danger'
                : 'neutral'
          }
          title="当前状态"
        >
          <Text size="xs">{snapshot.connection.detail}</Text>
        </Callout>
      )}

      <Collapsible
        title="手动填写地址 / Token / 协议"
        description="高级选项：直接配置 Gateway 地址、Token、会话 Key 或 HTTP 模型名"
        defaultOpen={false}
      >
        <Stack gap="sm">
          <Input
            label="OpenClaw 地址"
            placeholder="https://openclaw.example.com 或 wss://..."
            value={serverUrl}
            disabled={saving}
            onChange={(v) => set(formUrlAtom, v)}
          />

          <Input
            label={
              snapshot.config.hasToken
                ? 'Gateway Token（已保存，留空保持不变）'
                : 'Gateway Token'
            }
            type="password"
            placeholder={snapshot.config.hasToken ? '已加密保存，输入新值可覆盖' : '可选：粘贴固定 Gateway Token'}
            value={tokenDraft}
            disabled={saving}
            onChange={(v) => set(formTokenAtom, v)}
          />

          <Select
            label="连接协议"
            value={protocol}
            options={PROTOCOL_OPTIONS}
            disabled={saving}
            onChange={(v) => set(formProtocolAtom, v as OpenClawProtocol)}
          />

          {protocol !== 'openai-http' ? (
            <Input
              label="Gateway 会话 Key"
              placeholder="agent:main:main"
              value={sessionKey}
              disabled={saving}
              onChange={(v) => set(formSessionKeyAtom, v)}
            />
          ) : null}

          {protocol !== 'gateway-ws' ? (
            <Input
              label="HTTP 模型名"
              placeholder="openclaw:main"
              value={model}
              disabled={saving}
              onChange={(v) => set(formModelAtom, v)}
            />
          ) : null}

          <Row gap="xs" wrap>
            <Button
              tone="accent"
              size="sm"
              icon="check"
              disabled={saving || testing || serverUrl.trim().length === 0}
              onPress={() => void saveSettings(true)}
            >
              {testing ? '测试中...' : '保存并测试连接'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={saving || testing}
              onPress={() => void saveSettings(false)}
            >
              仅保存
            </Button>
            {snapshot.config.hasToken || snapshot.config.hasDeviceToken ? (
              <Button
                variant="ghost"
                tone="danger"
                size="sm"
                disabled={saving}
                onPress={() => void clearSavedToken()}
              >
                清除凭据
              </Button>
            ) : null}
          </Row>
        </Stack>
      </Collapsible>
    </Stack>
  )
}

export default function ClawcaPanel() {
  const snapshot = read(snapshotAtom)
  const activeTab = read(activeTabAtom)
  const badge = statusBadgeMeta(snapshot.connection)

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <Heading level={2}>Clawca</Heading>
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </Row>
        <IconButton
          icon="refresh"
          label="测试云端连接"
          tooltip="测试云端 OpenClaw 连接"
          size="sm"
          variant="ghost"
          disabled={!snapshot.config.serverUrl || read(testingAtom) || read(pairingAtom)}
          onPress={() => void testConnection()}
        />
      </Row>

      <Tabs
        label="Clawca 视图"
        value={activeTab}
        onChange={(v) => set(activeTabAtom, v as 'chat' | 'settings')}
      >
        <Tab value="chat" label="对话" icon="bot" />
        <Tab value="settings" label="连接配置" icon="settings" />
      </Tabs>

      {activeTab === 'chat' ? ChatTabView(snapshot) : SettingsTabView(snapshot)}

      <Text muted size="xs">
        Clawca by youtiaostudio · Where claws meet fins.
      </Text>
    </Stack>
  )
}
