import { connect as tlsConnect } from 'node:tls'

const DEFAULT_TLS_CHECK_TIMEOUT_MS = 10_000

export function normalizeTlsFingerprint(value: string): string | null {
  const compact = value.trim().replace(/^sha-?256\s*[:=]\s*/i, '').replace(/[:\s-]/g, '')
  if (!/^[0-9a-f]{64}$/i.test(compact)) return null
  return compact.toLowerCase()
}

export function matchesTlsFingerprint(expected: string, actual: string | undefined): boolean {
  const normalizedExpected = normalizeTlsFingerprint(expected)
  const normalizedActual = actual ? normalizeTlsFingerprint(actual) : null
  return Boolean(normalizedExpected && normalizedActual && normalizedExpected === normalizedActual)
}

export function redactUrl(raw: string): string {
  const value = raw.trim()
  try {
    const url = new URL(value)
    const port = url.port ? `:${url.port}` : ''
    const path = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')
    return `${url.protocol}//${url.hostname}${port}${path || '/'}`
  } catch {
    return value
      .replace(/:\/\/[^/?#\s]+@/g, '://[redacted]@')
      .replace(/[?&](?:token|api[_-]?key|secret|password|authorization|auth)=[^&#\s]*/gi, '')
      .replace(/#.*$/, '')
  }
}

export function redactSensitiveText(raw: unknown, maxLength = 2_000): string {
  const text = raw instanceof Error ? raw.message : String(raw ?? '')
  const redacted = text
    .replace(/\b(?:https?|wss?):\/\/[^\s)\]}>,]+/gi, (url) => redactUrl(url))
    .replace(/((?:token|api[_-]?key|secret|password|authorization|auth)[^\s=:]*\s*[=:]\s*)[^\s,;]+/gi, '$1[redacted]')
  return redacted.length > maxLength ? `${redacted.slice(0, maxLength)}…` : redacted
}

export async function assertTlsFingerprint(
  rawUrl: string,
  expectedFingerprint: string | undefined,
  timeoutMs = DEFAULT_TLS_CHECK_TIMEOUT_MS
): Promise<void> {
  if (!expectedFingerprint) return
  const expected = normalizeTlsFingerprint(expectedFingerprint)
  if (!expected) throw new Error('TLS 指纹格式无效，必须是 SHA-256 指纹')

  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new Error('无法校验 TLS 指纹：服务器地址无效')
  }
  if (url.protocol !== 'wss:') {
    throw new Error('配置了 TLS 指纹时必须使用 wss:// 服务器地址')
  }

  const port = Number(url.port || 443)
  const timeout = Math.max(1_000, Math.min(timeoutMs, 30_000))
  await new Promise<void>((resolve, reject) => {
    let settled = false
    const socket = tlsConnect({
      host: url.hostname,
      port,
      servername: url.hostname,
      rejectUnauthorized: false,
      timeout
    })
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      socket.removeAllListeners()
      socket.destroy()
      if (error) reject(error)
      else resolve()
    }
    socket.once('secureConnect', () => {
      const certificate = socket.getPeerCertificate(true) as { fingerprint256?: string }
      const actual = certificate?.fingerprint256
      if (!matchesTlsFingerprint(expected, actual)) {
        finish(new Error(`TLS 证书指纹不匹配（${redactUrl(rawUrl)}）`))
        return
      }
      finish()
    })
    socket.once('error', (error) => {
      finish(new Error(`TLS 指纹校验失败（${redactUrl(rawUrl)}）：${redactSensitiveText(error)}`))
    })
    socket.once('timeout', () => {
      finish(new Error(`TLS 指纹校验超时（${redactUrl(rawUrl)}）`))
    })
  })
}
