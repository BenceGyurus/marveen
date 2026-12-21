export type AlternateUsageProvider = 'codex' | 'agy'

interface Usage {
  inputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  outputTokens: number
  thinkingTokens: number
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function codexUsage(value: Record<string, unknown>): Usage {
  const input = count(value.input_tokens)
  const cached = Math.min(input, count(value.cached_input_tokens))
  const written = Math.min(input - cached, count(value.cache_write_input_tokens))
  return {
    inputTokens: input - cached - written,
    cacheReadTokens: cached,
    cacheCreationTokens: written,
    outputTokens: count(value.output_tokens),
    thinkingTokens: count(value.reasoning_output_tokens),
  }
}

const EMPTY_CODEX_TOTAL = codexUsage({})

export function createAlternateUsageParser(provider: AlternateUsageProvider) {
  let total = EMPTY_CODEX_TOTAL
  let model: string | null = null
  return (entry: Record<string, unknown>): (Usage & { timestamp: number; model: string | null }) | null => {
    const rawTimestamp = provider === 'agy' ? entry.created_at : entry.timestamp
    const timestamp = typeof rawTimestamp === 'string' ? Date.parse(rawTimestamp) / 1000 : NaN

    if (provider === 'agy') {
      if (entry.type !== 'PLANNER_RESPONSE' || !Number.isFinite(timestamp)) return null
      const inputTokens = count(entry.input_tokens)
      const cacheReadTokens = count(entry.cache_read_tokens)
      const outputTokens = count(entry.output_tokens)
      if (inputTokens + cacheReadTokens + outputTokens === 0) return null
      return {
        inputTokens, cacheReadTokens, outputTokens, timestamp,
        cacheCreationTokens: 0,
        thinkingTokens: count(entry.reasoning_output_tokens),
        model: typeof entry.model === 'string' && entry.model ? entry.model : null,
      }
    }

    const payload = record(entry.payload)
    if (!payload) return null
    if (entry.type === 'turn_context' && typeof payload.model === 'string' && payload.model) {
      model = payload.model
    }
    if (!Number.isFinite(timestamp)) return null
    const totals = entry.type === 'token_usage_record' ? record(payload.thread_token_usage)
      : entry.type === 'event_msg' && payload.type === 'token_count'
        ? record(record(payload.info)?.total_token_usage)
        : null
    if (!totals) return null

    const next = codexUsage(totals)
    const delta = {
      inputTokens: next.inputTokens - total.inputTokens,
      cacheReadTokens: next.cacheReadTokens - total.cacheReadTokens,
      cacheCreationTokens: next.cacheCreationTokens - total.cacheCreationTokens,
      outputTokens: next.outputTokens - total.outputTokens,
      thinkingTokens: next.thinkingTokens - total.thinkingTokens,
    }
    // Both Codex record types report the same counters. A repeated or stale
    // snapshot must never become another billable model call.
    const fields = Object.values(delta)
    if (fields.some(value => value < 0) || fields.every(value => value === 0)) return null
    total = next
    return { ...delta, model, timestamp }
  }
}
