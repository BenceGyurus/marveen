import { describe, expect, it } from 'vitest'
import { createAlternateUsageParser } from '../web/alternate-token-usage.js'

describe('non-Claude transcript usage', () => {
  it('uses the delta from Codex cumulative usage and ignores its mirror event', () => {
    const parse = createAlternateUsageParser('codex')
    parse({ type: 'turn_context', payload: { model: 'gpt-test' } })
    const first = { input_tokens: 90, cached_input_tokens: 50, output_tokens: 20, reasoning_output_tokens: 6 }
    const total = { input_tokens: 220, cached_input_tokens: 130, output_tokens: 37, reasoning_output_tokens: 12 }
    const timestamp = '2026-12-17T10:00:00Z'
    expect(parse({ type: 'token_usage_record', timestamp, payload: { thread_token_usage: first } })).toMatchObject({
      inputTokens: 40, cacheReadTokens: 50, outputTokens: 20, thinkingTokens: 6, model: 'gpt-test',
    })
    const count = (usage: Record<string, number>) => ({
      type: 'event_msg', timestamp, payload: { type: 'token_count', info: { total_token_usage: usage } },
    })
    expect(parse(count(first))).toBeNull()
    expect(parse(count(total))).toMatchObject({
      inputTokens: 50, cacheReadTokens: 80, outputTokens: 17, thinkingTokens: 6, model: 'gpt-test',
    })
  })

  it('counts completed Antigravity responses using separate input and cache counters', () => {
    const parse = createAlternateUsageParser('agy')
    const response = {
      created_at: '2026-12-17T10:00:00Z', type: 'PLANNER_RESPONSE', model: 'gemini-test',
      input_tokens: 70, cache_read_tokens: 30, output_tokens: 9,
    }
    expect(parse({ ...response, type: 'USER_INPUT' })).toBeNull()
    expect(parse(response)).toMatchObject({
      inputTokens: 70, cacheReadTokens: 30, outputTokens: 9, model: 'gemini-test',
    })
  })
})
