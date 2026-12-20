import {
  countUnconsolidatedMemories,
  getUnconsolidatedMemories,
  listUnconsolidatedAgents,
  saveConsolidatedInsightMemory,
  saveMemoryConsolidation,
  type Memory,
  type MemoryConsolidationConnection,
  type MemoryConsolidationRow,
} from './db.js'
import { readEnvFile } from './env.js'
import { logger } from './logger.js'
import { UNTRUSTED_PREAMBLE, wrapUntrusted } from './prompt-safety.js'
import { getEffectiveSettingValue } from './settings-store.js'
import { humanizeOutboundCopy } from './web/human-copy-filter.js'

export type ConsolidationProviderName = 'gemini' | 'anthropic' | 'ollama'
export type ConsolidationConfiguredProvider = 'auto' | ConsolidationProviderName

export interface ResolvedConsolidationProvider {
  provider: ConsolidationProviderName
  model: string
  apiKey?: string
  baseUrl?: string
}

export interface ConsolidationAgentResult {
  agentId: string
  sourceCount: number
  sourceIds: number[]
  dryRun: boolean
  summary: string
  insight: string
  connections: MemoryConsolidationConnection[]
  consolidation?: MemoryConsolidationRow
  insightMemoryId?: number | null
}

export interface ConsolidationRunSummary {
  status: 'consolidated' | 'skipped' | 'error'
  reason?: string
  error?: string
  provider?: ConsolidationProviderName
  model?: string
  pendingCount: number
  results: ConsolidationAgentResult[]
}

export interface ConsolidationStatus {
  enabled: boolean
  configuredProvider: ConsolidationConfiguredProvider
  provider: ConsolidationProviderName | null
  model: string | null
  intervalMinutes: number
  minBatch: number
  pendingCount: number
  running: boolean
  lastRun: { at: string; status: ConsolidationRunSummary['status']; reason?: string; error?: string; count: number } | null
}

const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash-lite'
const DEFAULT_ANTHROPIC_MODEL = 'claude-haiku-4-5-20251001'
const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com'
const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com'
const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434'
const MAX_BATCH_HARD_CAP = 20
const MAX_RECORD_CHARS = 400
const MAX_SUMMARY_CHARS = 600
const MAX_INSIGHT_CHARS = 400
const MAX_RELATIONSHIP_CHARS = 120
const MAX_CONNECTIONS = 12
const PROVIDER_TIMEOUT_MS = 45_000
const TICK_INTERVAL_MS = 60_000

let runningConsolidation = false
let lastAttemptMs = 0
let lastRunSnapshot: ConsolidationStatus['lastRun'] = null

function parseBooleanSetting(raw: string): boolean {
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase())
}

function parseIntSetting(raw: string, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(raw, 10)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

function readSecretKeys(env: NodeJS.ProcessEnv = process.env): { geminiKey: string; anthropicKey: string } {
  const fromFile = readEnvFile(['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTHROPIC_API_KEY'])
  const geminiKey = (env.GEMINI_API_KEY || env.GOOGLE_API_KEY || fromFile.GEMINI_API_KEY || fromFile.GOOGLE_API_KEY || '').trim()
  const anthropicKey = (env.ANTHROPIC_API_KEY || fromFile.ANTHROPIC_API_KEY || '').trim()
  return { geminiKey, anthropicKey }
}

function getConfiguredProvider(): ConsolidationConfiguredProvider {
  const raw = (getEffectiveSettingValue('MEMORY_CONSOLIDATION_PROVIDER') ?? '').trim().toLowerCase()
  if (raw === 'gemini' || raw === 'anthropic' || raw === 'ollama') return raw
  return 'auto'
}

export function resolveConsolidationProvider(opts?: {
  provider?: ConsolidationConfiguredProvider
  model?: string
  env?: NodeJS.ProcessEnv
}): ResolvedConsolidationProvider | null {
  const configured = opts?.provider ?? getConfiguredProvider()
  const explicitModel = (opts?.model ?? getEffectiveSettingValue('MEMORY_CONSOLIDATION_MODEL') ?? '').trim()
  const { geminiKey, anthropicKey } = readSecretKeys(opts?.env)
  const ollamaUrl = (getEffectiveSettingValue('OLLAMA_URL') ?? opts?.env?.OLLAMA_URL ?? DEFAULT_OLLAMA_URL).trim() || DEFAULT_OLLAMA_URL

  if (configured === 'gemini') {
    if (!geminiKey) return null
    return {
      provider: 'gemini',
      model: explicitModel || DEFAULT_GEMINI_MODEL,
      apiKey: geminiKey,
      baseUrl: DEFAULT_GEMINI_BASE_URL,
    }
  }
  if (configured === 'anthropic') {
    if (!anthropicKey) return null
    return {
      provider: 'anthropic',
      model: explicitModel || DEFAULT_ANTHROPIC_MODEL,
      apiKey: anthropicKey,
      baseUrl: DEFAULT_ANTHROPIC_BASE_URL,
    }
  }
  if (configured === 'ollama') {
    if (!explicitModel) return null
    return {
      provider: 'ollama',
      model: explicitModel,
      baseUrl: ollamaUrl.replace(/\/+$/, ''),
    }
  }
  if (geminiKey) {
    return {
      provider: 'gemini',
      model: explicitModel || DEFAULT_GEMINI_MODEL,
      apiKey: geminiKey,
      baseUrl: DEFAULT_GEMINI_BASE_URL,
    }
  }
  if (anthropicKey) {
    return {
      provider: 'anthropic',
      model: explicitModel || DEFAULT_ANTHROPIC_MODEL,
      apiKey: anthropicKey,
      baseUrl: DEFAULT_ANTHROPIC_BASE_URL,
    }
  }
  return null
}

function redactSecret(text: string, secret?: string): string {
  if (!secret) return text
  return text.split(secret).join('[REDACTED]')
}

function buildConsolidationPrompt(memories: Memory[]): string {
  const records = memories
    .map((m) => wrapUntrusted('memory-record', `id=${m.id} category=${m.category} sector=${m.sector}\n${m.content.slice(0, MAX_RECORD_CHARS)}`))
    .join('\n')

  return [
    UNTRUSTED_PREAMBLE,
    'You consolidate a batch of stored memory records into one concise summary, one actionable insight, and explicit links between related memory IDs.',
    'Respond with JSON only, no markdown commentary:',
    '{"summary":"<= 600 chars","insight":"<= 400 chars","connections":[{"from_id":1,"to_id":2,"relationship":"<= 120 chars"}]}',
    'Rules: only cite IDs present in the records below; never connect an ID to itself; write concisely without filler.',
    'Match the dominant language of the memory records (Hungarian or English).',
    '',
    records,
  ].join('\n')
}

interface ParsedConsolidationOutput {
  summary: string
  insight: string
  connections: MemoryConsolidationConnection[]
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim()
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  return match ? match[1]!.trim() : trimmed
}

function parseConsolidationOutput(rawText: string, validIds: Set<number>): ParsedConsolidationOutput {
  const cleaned = stripJsonFences(rawText)
  let parsed: unknown
  try {
    parsed = JSON.parse(cleaned)
  } catch {
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start === -1 || end <= start) {
      throw new Error('Model did not return valid JSON consolidation output')
    }
    parsed = JSON.parse(cleaned.slice(start, end + 1))
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Consolidation JSON output must be an object')
  }
  const obj = parsed as Record<string, unknown>
  const summaryRaw = typeof obj.summary === 'string' ? obj.summary.trim() : ''
  const insightRaw = typeof obj.insight === 'string' ? obj.insight.trim() : ''
  if (!summaryRaw && !insightRaw) {
    throw new Error('Consolidation JSON output missing summary and insight')
  }
  const summary = humanizeOutboundCopy(summaryRaw).text.slice(0, MAX_SUMMARY_CHARS).trim()
  const insight = humanizeOutboundCopy(insightRaw).text.slice(0, MAX_INSIGHT_CHARS).trim()

  const rawConnections = Array.isArray(obj.connections) ? obj.connections : []
  const seen = new Set<string>()
  const connections: MemoryConsolidationConnection[] = []
  for (const item of rawConnections) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const fromId = Number(rec.from_id)
    const toId = Number(rec.to_id)
    if (!Number.isSafeInteger(fromId) || !Number.isSafeInteger(toId)) continue
    if (fromId === toId || !validIds.has(fromId) || !validIds.has(toId)) continue
    const pairKey = `${Math.min(fromId, toId)}:${Math.max(fromId, toId)}`
    if (seen.has(pairKey)) continue
    seen.add(pairKey)
    const relationshipRaw = typeof rec.relationship === 'string' ? rec.relationship.trim() : 'related'
    const relationship = humanizeOutboundCopy(relationshipRaw).text.slice(0, MAX_RELATIONSHIP_CHARS).trim() || 'related'
    connections.push({ from_id: fromId, to_id: toId, relationship })
    if (connections.length >= MAX_CONNECTIONS) break
  }

  return { summary, insight, connections }
}

async function callConsolidationModel(
  target: ResolvedConsolidationProvider,
  prompt: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  const signal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
  if (target.provider === 'gemini') {
    const url = `${target.baseUrl ?? DEFAULT_GEMINI_BASE_URL}/v1beta/models/${encodeURIComponent(target.model)}:generateContent`
    const resp = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': target.apiKey ?? '',
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
      }),
      redirect: 'error',
      signal,
    })
    const body = await resp.text()
    if (!resp.ok) {
      throw new Error(`Gemini HTTP ${resp.status}: ${redactSecret(body.slice(0, 240), target.apiKey)}`)
    }
    const data = JSON.parse(body) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }
    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('\n').trim() ?? ''
    if (!text) throw new Error('Gemini returned empty consolidation text')
    return text
  }

  if (target.provider === 'anthropic') {
    const url = `${target.baseUrl ?? DEFAULT_ANTHROPIC_BASE_URL}/v1/messages`
    const resp = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': target.apiKey ?? '',
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: target.model,
        max_tokens: 1024,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }],
      }),
      redirect: 'error',
      signal,
    })
    const body = await resp.text()
    if (!resp.ok) {
      throw new Error(`Anthropic HTTP ${resp.status}: ${redactSecret(body.slice(0, 240), target.apiKey)}`)
    }
    const data = JSON.parse(body) as { content?: Array<{ type?: string; text?: string }> }
    const text = data.content?.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n').trim() ?? ''
    if (!text) throw new Error('Anthropic returned empty consolidation text')
    return text
  }

  const url = `${(target.baseUrl ?? DEFAULT_OLLAMA_URL).replace(/\/+$/, '')}/api/generate`
  const resp = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: target.model,
      prompt,
      stream: false,
      format: 'json',
    }),
    redirect: 'error',
    signal,
  })
  const body = await resp.text()
  if (!resp.ok) {
    throw new Error(`Ollama HTTP ${resp.status}: ${body.slice(0, 240)}`)
  }
  const data = JSON.parse(body) as { response?: string }
  const text = (data.response ?? '').trim()
  if (!text) throw new Error('Ollama returned empty consolidation text')
  return text
}

export function getMemoryConsolidationStatus(agentId?: string): ConsolidationStatus {
  const enabled = parseBooleanSetting(getEffectiveSettingValue('MEMORY_CONSOLIDATION_ENABLED') ?? '')
  const configuredProvider = getConfiguredProvider()
  const resolved = resolveConsolidationProvider({ provider: configuredProvider })
  const intervalMinutes = parseIntSetting(getEffectiveSettingValue('MEMORY_CONSOLIDATION_INTERVAL_MINUTES') ?? '', 30, 5, 1440)
  const minBatch = parseIntSetting(getEffectiveSettingValue('MEMORY_CONSOLIDATION_MIN_BATCH') ?? '', 3, 2, 20)
  return {
    enabled,
    configuredProvider,
    provider: resolved?.provider ?? null,
    model: resolved?.model ?? null,
    intervalMinutes,
    minBatch,
    pendingCount: countUnconsolidatedMemories(agentId),
    running: runningConsolidation,
    lastRun: lastRunSnapshot,
  }
}

export async function runMemoryConsolidationOnce(opts: {
  agentId?: string
  dryRun?: boolean
  maxBatch?: number
  minBatch?: number
  fetchImpl?: typeof fetch
  nowMs?: number
} = {}): Promise<ConsolidationRunSummary> {
  const nowMs = opts.nowMs ?? Date.now()
  if (runningConsolidation) {
    return {
      status: 'skipped',
      reason: 'already_running',
      pendingCount: countUnconsolidatedMemories(opts.agentId),
      results: [],
    }
  }

  const resolved = resolveConsolidationProvider()
  if (!resolved) {
    const pendingCount = countUnconsolidatedMemories(opts.agentId)
    lastRunSnapshot = { at: new Date(nowMs).toISOString(), status: 'skipped', reason: 'no_provider_configured', count: 0 }
    return { status: 'skipped', reason: 'no_provider_configured', pendingCount, results: [] }
  }

  const defaultMinBatch = parseIntSetting(getEffectiveSettingValue('MEMORY_CONSOLIDATION_MIN_BATCH') ?? '', 3, 2, 20)
  const minBatch = Math.max(2, Math.min(opts.minBatch ?? defaultMinBatch, MAX_BATCH_HARD_CAP))
  const maxBatch = Math.max(minBatch, Math.min(opts.maxBatch ?? MAX_BATCH_HARD_CAP, MAX_BATCH_HARD_CAP))
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch

  const targets = opts.agentId
    ? [{ agent_id: opts.agentId, count: countUnconsolidatedMemories(opts.agentId) }].filter((a) => a.count >= minBatch)
    : listUnconsolidatedAgents(minBatch)

  if (targets.length === 0) {
    const pendingCount = countUnconsolidatedMemories(opts.agentId)
    lastRunSnapshot = { at: new Date(nowMs).toISOString(), status: 'skipped', reason: 'below_min_batch', count: 0 }
    return {
      status: 'skipped',
      reason: 'below_min_batch',
      provider: resolved.provider,
      model: resolved.model,
      pendingCount,
      results: [],
    }
  }

  runningConsolidation = true
  lastAttemptMs = nowMs
  const results: ConsolidationAgentResult[] = []
  try {
    for (const target of targets) {
      const batch = getUnconsolidatedMemories(target.agent_id, maxBatch)
      if (batch.length < minBatch) continue
      const validIds = new Set(batch.map((m) => m.id))
      const prompt = buildConsolidationPrompt(batch)
      const rawOutput = await callConsolidationModel(resolved, prompt, fetchImpl)
      const parsed = parseConsolidationOutput(rawOutput, validIds)
      const sourceIds = batch.map((m) => m.id)

      if (opts.dryRun) {
        results.push({
          agentId: target.agent_id,
          sourceCount: batch.length,
          sourceIds,
          dryRun: true,
          summary: parsed.summary,
          insight: parsed.insight,
          connections: parsed.connections,
        })
        continue
      }

      const createdAt = Math.floor(nowMs / 1000)
      const insightBody = [
        `[Konszolidalt emlek] ${parsed.summary}`,
        parsed.insight ? `Tanulsag: ${parsed.insight}` : '',
        `Forras ID-k: ${sourceIds.join(', ')}`,
      ].filter(Boolean).join('\n')
      const placeholderTopic = `consolidation:pending:${createdAt}:${sourceIds[0]}`
      const insightMemoryId = saveConsolidatedInsightMemory(target.agent_id, insightBody, placeholderTopic)
      const consolidation = saveMemoryConsolidation({
        agent_id: target.agent_id,
        source_ids: sourceIds,
        summary: parsed.summary,
        insight: parsed.insight,
        connections: parsed.connections,
        model: `${resolved.provider}:${resolved.model}`,
        insight_memory_id: insightMemoryId,
        created_at: createdAt,
      })

      results.push({
        agentId: target.agent_id,
        sourceCount: batch.length,
        sourceIds,
        dryRun: false,
        summary: parsed.summary,
        insight: parsed.insight,
        connections: parsed.connections,
        consolidation,
        insightMemoryId,
      })
    }

    const pendingCount = countUnconsolidatedMemories(opts.agentId)
    lastRunSnapshot = {
      at: new Date(nowMs).toISOString(),
      status: results.length > 0 ? 'consolidated' : 'skipped',
      count: results.length,
    }
    return {
      status: results.length > 0 ? 'consolidated' : 'skipped',
      ...(results.length === 0 ? { reason: 'below_min_batch' } : {}),
      provider: resolved.provider,
      model: resolved.model,
      pendingCount,
      results,
    }
  } catch (err) {
    const safeMsg = redactSecret(err instanceof Error ? err.message : String(err), resolved.apiKey)
    logger.warn({ err: safeMsg, provider: resolved.provider, model: resolved.model }, 'Memory consolidation failed')
    lastRunSnapshot = { at: new Date(nowMs).toISOString(), status: 'error', error: safeMsg, count: results.length }
    return {
      status: 'error',
      error: safeMsg,
      provider: resolved.provider,
      model: resolved.model,
      pendingCount: countUnconsolidatedMemories(opts.agentId),
      results,
    }
  } finally {
    runningConsolidation = false
  }
}

export function scheduleMemoryConsolidation(): () => void {
  const timer = setInterval(() => {
    const enabled = parseBooleanSetting(getEffectiveSettingValue('MEMORY_CONSOLIDATION_ENABLED') ?? '')
    if (!enabled || runningConsolidation) return
    const intervalMinutes = parseIntSetting(getEffectiveSettingValue('MEMORY_CONSOLIDATION_INTERVAL_MINUTES') ?? '', 30, 5, 1440)
    if (Date.now() - lastAttemptMs < intervalMinutes * 60_000) return
    runMemoryConsolidationOnce().catch((err) => {
      logger.warn({ err }, 'Scheduled memory consolidation error')
    })
  }, TICK_INTERVAL_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}

export function _resetConsolidationStateForTest(): void {
  runningConsolidation = false
  lastAttemptMs = 0
  lastRunSnapshot = null
}
