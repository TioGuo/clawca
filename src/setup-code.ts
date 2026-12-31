import crypto from 'node:crypto'
import { normalizeTlsFingerprint } from './security'

export interface DecodedSetupCode {
  url: string
  urls?: string[]
  bootstrapToken: string
  expiresAtMs?: number
  tlsFingerprint?: string
}

export interface DeviceIdentity {
  deviceId: string
  publicKey: string
  privateKeyPem: string
}

export interface DeviceAuthPayloadInput {
  deviceId: string
  clientId: string
  clientMode: string
  role: string
  scopes: readonly string[]
  signedAtMs: number
  token?: string | null
  nonce: string
}

const PAIRING_SETUP_PREFIX = 'oc-pair://'
const ED25519_RAW_KEY_LENGTH = 32
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

function decodeBase64Flexible(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/')
  const padLen = (4 - (normalized.length % 4)) % 4
  const padded = normalized + '='.repeat(padLen)
  return Buffer.from(padded, 'base64').toString('utf8')
}

function normalizeGatewayWsUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.username || parsed.password) return null
    if (parsed.search || parsed.hash) return null
    if (parsed.protocol === 'http:') parsed.protocol = 'ws:'
    if (parsed.protocol === 'https:') parsed.protocol = 'wss:'
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return null
    if (!parsed.hostname) return null
    const port = parsed.port ? `:${parsed.port}` : ''
    const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '')
    return `${parsed.protocol}//${parsed.hostname}${port}${path}`
  } catch {
    return null
  }
}

export function decodeSetupCode(
  input: string,
  options: { nowMs?: number; allowExpired?: boolean } = {}
): DecodedSetupCode {
  const compact = input.trim().replace(/\s+/g, '')
  if (!compact) {
    throw new Error('请粘贴 OpenClaw 设置码')
  }

  let parsed: unknown
  if (compact.startsWith('{')) {
    try {
      parsed = JSON.parse(compact)
    } catch {
      throw new Error('设置码 JSON 格式无效，请重新从 OpenClaw 复制设置码')
    }
  } else {
    const stripped = compact.toLowerCase().startsWith(PAIRING_SETUP_PREFIX)
      ? compact.slice(PAIRING_SETUP_PREFIX.length)
      : compact
    if (!/^[A-Za-z0-9+/_=-]+$/.test(stripped)) {
      throw new Error('设置码包含非法字符，请点击 OpenClaw 中的「复制设置码」重新粘贴')
    }
    try {
      parsed = JSON.parse(decodeBase64Flexible(stripped))
    } catch {
      throw new Error('无法解码设置码，请确认粘贴的是完整的 OpenClaw 设置码')
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('设置码内容无效（不是对象）')
  }

  const record = parsed as Record<string, unknown>
  const rawUrl = typeof record.url === 'string' ? record.url.trim() : ''
  const url = normalizeGatewayWsUrl(rawUrl)
  if (!url) {
    throw new Error('设置码中缺少有效的 OpenClaw Gateway 地址')
  }

  const bootstrapToken =
    typeof record.bootstrapToken === 'string' ? record.bootstrapToken.trim() : ''
  if (!bootstrapToken) {
    throw new Error('设置码中缺少 bootstrapToken，请在 OpenClaw 的「连接设备」弹窗中复制设置码')
  }

  let urls: string[] | undefined
  if (Array.isArray(record.urls) && record.urls.length > 0) {
    const validUrls = record.urls
      .filter((item): item is string => typeof item === 'string')
      .map((item) => normalizeGatewayWsUrl(item))
      .filter((item): item is string => Boolean(item))
    if (validUrls.length > 0) {
      urls = validUrls
    }
  }

  let expiresAtMs: number | undefined
  if (typeof record.expiresAtMs === 'number' && Number.isSafeInteger(record.expiresAtMs)) {
    expiresAtMs = record.expiresAtMs
    if (!options.allowExpired && expiresAtMs <= (options.nowMs ?? Date.now())) {
      throw new Error('该设置码已过期，请在 OpenClaw 点「新码」重新复制')
    }
  }

  let tlsFingerprint: string | undefined
  if (typeof record.tlsFingerprint === 'string' && record.tlsFingerprint.trim()) {
    tlsFingerprint = normalizeTlsFingerprint(record.tlsFingerprint)
    if (!tlsFingerprint) {
      throw new Error('设置码中的 TLS 指纹格式无效')
    }
  }

  return {
    url,
    ...(urls ? { urls } : {}),
    bootstrapToken,
    ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
    ...(tlsFingerprint ? { tlsFingerprint } : {})
  }
}

export function generateDeviceIdentity(): DeviceIdentity {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  if (
    spki.length !== ED25519_SPKI_PREFIX.length + ED25519_RAW_KEY_LENGTH ||
    !spki.subarray(0, ED25519_SPKI_PREFIX.length).equals(ED25519_SPKI_PREFIX)
  ) {
    throw new Error('生成 Ed25519 设备公钥失败')
  }
  const rawPub = spki.subarray(ED25519_SPKI_PREFIX.length)
  const publicKeyBase64Url = rawPub.toString('base64url')
  const deviceId = crypto.createHash('sha256').update(rawPub).digest('hex')
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  return {
    deviceId,
    publicKey: publicKeyBase64Url,
    privateKeyPem
  }
}

export function isDeviceIdentity(value: unknown): value is DeviceIdentity {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.deviceId === 'string' &&
    rec.deviceId.length >= 32 &&
    typeof rec.publicKey === 'string' &&
    rec.publicKey.length >= 32 &&
    typeof rec.privateKeyPem === 'string' &&
    rec.privateKeyPem.includes('BEGIN PRIVATE KEY')
  )
}

export function buildDeviceAuthPayload(params: DeviceAuthPayloadInput): string {
  return [
    'v2',
    params.deviceId,
    params.clientId,
    params.clientMode,
    params.role,
    params.scopes.join(','),
    String(params.signedAtMs),
    params.token ?? '',
    params.nonce
  ].join('|')
}

export function signDeviceAuthPayload(privateKeyPem: string, payload: string): string {
  const key = crypto.createPrivateKey(privateKeyPem)
  return crypto.sign(null, Buffer.from(payload, 'utf8'), key).toString('base64url')
}
