import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { ManagedAgentState } from './protocol'

const execFileAsync = promisify(execFile)

export type OrcaCliAgentInfo = {
  orcaSessionId: string
  kind: 'chat' | 'terminal'
  agent: string
  state: Exclude<ManagedAgentState, 'closed'>
  worktreeId: string | null
  workspace: string | null
  repo: string | null
  hostId: string | null
  paneKey: string | null
  terminalId: string | null
  title: string | null
  lastAssistantMessage: string | null
  updatedAt: number | null
}

export type OrcaCliTranscriptEntry = {
  kind: string
  role: string
  text: string
}

export type OrcaCliReadResult = {
  orcaSessionId: string
  kind: 'chat' | 'terminal'
  agent: string
  state: string | null
  entries: OrcaCliTranscriptEntry[]
  limited: boolean
}

export type OrcaCliSendResult = {
  accepted: boolean
  queued?: boolean
  requestId?: string | null
  state?: string | null
  detail?: string | null
}

export interface OrcaCliAdapter {
  listAgents(): Promise<OrcaCliAgentInfo[]>
  readAgent(orcaSessionId: string, limit?: number): Promise<OrcaCliReadResult>
  sendChatAgent(
    orcaSessionId: string,
    text: string,
    options?: { now?: boolean }
  ): Promise<OrcaCliSendResult>
}

export function normalizeOrcaSessionId(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  return trimmed.startsWith('orca_session_id:') ? trimmed : `orca_session_id:${trimmed}`
}

export function stripOrcaSessionPrefix(raw: string): string {
  const trimmed = raw.trim()
  return trimmed.startsWith('orca_session_id:')
    ? trimmed.slice('orca_session_id:'.length)
    : trimmed
}

function asAgentState(value: unknown): Exclude<ManagedAgentState, 'closed'> {
  if (value === 'working' || value === 'blocked' || value === 'waiting' || value === 'done') {
    return value
  }
  return 'done'
}

function asOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function resolveOrcaCommand(): string {
  const envCmd = process.env.ORCA_CLI_COMMAND?.trim()
  return envCmd || 'orca'
}

async function runOrcaJson(args: string[], timeoutMs = 15_000): Promise<Record<string, unknown>> {
  const command = resolveOrcaCommand()
  try {
    const { stdout } = await execFileAsync(command, [...args, '--json', '--environment', 'local'], {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true
    })
    const parsed = JSON.parse(String(stdout || '{}')) as Record<string, unknown>
    if (parsed.ok === false) {
      const errObj = parsed.error as Record<string, unknown> | string | undefined
      const msg =
        typeof errObj === 'string'
          ? errObj
          : typeof errObj?.message === 'string'
            ? errObj.message
            : 'Orca CLI 返回错误'
      throw new Error(msg)
    }
    const result = parsed.result
    return result && typeof result === 'object' ? (result as Record<string, unknown>) : parsed
  } catch (err) {
    if (err instanceof Error && 'stdout' in err) {
      const out = String((err as { stdout?: unknown }).stdout || '').trim()
      if (out.startsWith('{')) {
        try {
          const parsed = JSON.parse(out) as Record<string, unknown>
          const errObj = parsed.error as Record<string, unknown> | string | undefined
          const msg =
            typeof errObj === 'string'
              ? errObj
              : typeof errObj?.message === 'string'
                ? errObj.message
                : null
          if (msg) throw new Error(msg)
        } catch (inner) {
          if (inner instanceof Error && inner.message && !inner.message.includes('JSON')) {
            throw inner
          }
        }
      }
    }
    throw err instanceof Error ? err : new Error(String(err))
  }
}

export function createOrcaCliAdapter(): OrcaCliAdapter {
  return {
    async listAgents(): Promise<OrcaCliAgentInfo[]> {
      const result = await runOrcaJson(['agent', 'list'], 12_000)
      const rawAgents = Array.isArray(result.agents) ? result.agents : []
      const items: OrcaCliAgentInfo[] = []
      for (const entry of rawAgents) {
        if (!entry || typeof entry !== 'object') continue
        const rec = entry as Record<string, unknown>
        const rawId = asOptionalString(rec.orcaSessionId)
        if (!rawId) continue
        const kind = rec.kind === 'terminal' ? 'terminal' : 'chat'
        items.push({
          orcaSessionId: rawId,
          kind,
          agent: asOptionalString(rec.agent) ?? 'agent',
          state: asAgentState(rec.state),
          worktreeId: asOptionalString(rec.worktreeId),
          workspace: asOptionalString(rec.workspace),
          repo: asOptionalString(rec.repo),
          hostId: asOptionalString(rec.hostId),
          paneKey: asOptionalString(rec.paneKey),
          terminalId: asOptionalString(rec.terminalId),
          title: asOptionalString(rec.title),
          lastAssistantMessage:
            typeof rec.lastAssistantMessage === 'string' && rec.lastAssistantMessage.trim()
              ? rec.lastAssistantMessage.trim()
              : null,
          updatedAt:
            typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt)
              ? rec.updatedAt
              : null
        })
      }
      return items
    },

    async readAgent(orcaSessionId: string, limit = 16): Promise<OrcaCliReadResult> {
      const safeLimit = Math.min(100, Math.max(1, Math.round(limit)))
      const idArg = normalizeOrcaSessionId(orcaSessionId)
      const result = await runOrcaJson(
        ['agent', 'read', idArg, '--limit', String(safeLimit)],
        15_000
      )
      const rawEntries = Array.isArray(result.entries) ? result.entries : []
      const entries: OrcaCliTranscriptEntry[] = []
      for (const item of rawEntries) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        const text = typeof rec.text === 'string' ? rec.text.trim() : ''
        if (!text) continue
        entries.push({
          kind: asOptionalString(rec.kind) ?? 'message',
          role: asOptionalString(rec.role) ?? 'assistant',
          text
        })
      }
      return {
        orcaSessionId: asOptionalString(result.orcaSessionId) ?? stripOrcaSessionPrefix(idArg),
        kind: result.kind === 'terminal' ? 'terminal' : 'chat',
        agent: asOptionalString(result.agent) ?? 'agent',
        state: asOptionalString(result.state),
        entries,
        limited: Boolean(result.limited)
      }
    },

    async sendChatAgent(
      orcaSessionId: string,
      text: string,
      options?: { now?: boolean }
    ): Promise<OrcaCliSendResult> {
      const idArg = normalizeOrcaSessionId(orcaSessionId)
      const args = ['agent', 'send', idArg, text]
      if (options?.now) {
        args.push('--now')
      }
      const result = await runOrcaJson(args, 20_000)
      const requestId =
        asOptionalString(result.requestId) ??
        asOptionalString(result.id) ??
        asOptionalString((result.receipt as Record<string, unknown> | undefined)?.requestId)
      const state = asOptionalString(result.state) ?? asOptionalString(result.status)
      const detail = asOptionalString(result.detail) ?? asOptionalString(result.message)
      return {
        accepted: result.accepted !== false,
        queued:
          typeof result.queued === 'boolean'
            ? result.queued
            : state === 'queued'
              ? true
              : undefined,
        requestId,
        state,
        detail
      }
    }
  }
}
