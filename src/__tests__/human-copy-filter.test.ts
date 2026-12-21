import { describe, expect, it } from 'vitest'
import { humanizeOutboundCopy as humanizeTs, isHumanCopyFilterEnabled as isEnabledTs } from '../web/human-copy-filter.js'
import { humanizeOutboundCopy as humanizeMjs, isHumanCopyFilterEnabled as isEnabledMjs } from '../../scripts/lib/human-copy-filter.mjs'

describe('human-copy-filter (TS and ESM parity)', () => {
  it('defaults to enabled and respects opt-out env values', () => {
    for (const check of [isEnabledTs, isEnabledMjs]) {
      expect(check({})).toBe(true)
      expect(check({ MARVEEN_HUMAN_COPY_FILTER: '1' })).toBe(true)
      expect(check({ MARVEEN_HUMAN_COPY_FILTER: '0' })).toBe(false)
      expect(check({ MARVEEN_HUMAN_COPY_FILTER: 'false' })).toBe(false)
      expect(check({ MARVEEN_HUMAN_COPY_FILTER: 'off' })).toBe(false)
      expect(check({ MARVEEN_HUMAN_COPY_FILTER: 'NO' })).toBe(false)
    }
  })

  it('cleans em dashes, prose double hyphens, sycophantic openers/closers, and heading emojis', () => {
    const input = [
      'Remek kérdés! 🚀 # Állapot',
      '- 💡 Első pont — fontos részlet -- és még valami.',
      'Remélem, ez segít!',
    ].join('\n')

    const tsOut = humanizeTs(input, { enabled: true })
    const mjsOut = humanizeMjs(input, { enabled: true })

    expect(mjsOut).toEqual(tsOut)
    expect(tsOut.changed).toBe(true)
    expect(tsOut.text).not.toContain('—')
    expect(tsOut.text).not.toContain(' -- ')
    expect(tsOut.text).not.toContain('Remek kérdés!')
    expect(tsOut.text).not.toContain('Remélem, ez segít!')
    expect(tsOut.text).not.toContain('💡')
    expect(tsOut.text).toContain('Első pont, fontos részlet, és még valami.')
    expect(tsOut.rulesApplied).toEqual(
      expect.arrayContaining(['decorative-emoji', 'em-dash', 'double-hyphen', 'sycophantic-opener', 'sycophantic-closer']),
    )
  })

  it('protects fenced code blocks, inline code, URLs, and quoted lines verbatim', () => {
    const input = [
      'Great question!',
      'See https://example.com/a--b/c—d and run `foo -- bar — baz`.',
      '> Quoted — line -- stays verbatim',
      '```bash',
      'echo "keep — and -- intact"',
      '```',
      'I hope this helps!',
    ].join('\n')

    const tsOut = humanizeTs(input, { enabled: true })
    const mjsOut = humanizeMjs(input, { enabled: true })

    expect(mjsOut).toEqual(tsOut)
    expect(tsOut.text).toContain('https://example.com/a--b/c—d')
    expect(tsOut.text).toContain('`foo -- bar — baz`')
    expect(tsOut.text).toContain('> Quoted — line -- stays verbatim')
    expect(tsOut.text).toContain('echo "keep — and -- intact"')
    expect(tsOut.text).not.toContain('Great question!')
    expect(tsOut.text).not.toContain('I hope this helps!')
  })

  it('returns text unchanged when disabled via env', () => {
    const input = 'Of course! Done — ready. I hope this helps!'
    expect(humanizeTs(input, { env: { MARVEEN_HUMAN_COPY_FILTER: '0' } })).toEqual({
      text: input,
      changed: false,
      rulesApplied: [],
    })
    expect(humanizeMjs(input, { env: { MARVEEN_HUMAN_COPY_FILTER: '0' } })).toEqual({
      text: input,
      changed: false,
      rulesApplied: [],
    })
  })

  it('does not erase a message consisting solely of an opener or closer', () => {
    expect(humanizeTs('Természetesen!', { enabled: true }).text).toBe('Természetesen!')
    expect(humanizeMjs('I hope this helps!', { enabled: true }).text).toBe('I hope this helps!')
  })
})
