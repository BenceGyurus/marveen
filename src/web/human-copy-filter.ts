export interface HumanCopyFilterResult {
  text: string
  changed: boolean
  rulesApplied: string[]
}

const DISABLED_VALUES = new Set(['0', 'false', 'off', 'no'])

const PROTECTED_SPAN_RX = /```[\s\S]*?```|`[^`\n]*`|https?:\/\/[^\s<>()]+/g

const SYCOPHANTIC_OPENERS: RegExp[] = [
  /^\s*(?:Nagyszerű kérdés|Remek kérdés|Kiváló kérdés|Nagyon jó kérdés)!\s*/iu,
  /^\s*(?:Természetesen,\s*szívesen segítek|Természetesen|Abszolút|Örömmel segítek|Szívesen segítek)!\s*/iu,
  /^\s*(?:Great question|Excellent question|Certainly|Of course|Absolutely|I'd be happy to help|I would be happy to help|Let's dive in)!\s*/i,
]

const SYCOPHANTIC_CLOSERS: RegExp[] = [
  /\s*(?:Remélem,\s*ez segít|Remélem\s+segítettem|Szólj,\s*ha bármiben segíthetek még|Ha bármi kérdésed van,\s*szólj nyugodtan)[!.…]*\s*$/iu,
  /\s*(?:I hope this helps|Hope this helps|Let me know if you have any (?:other )?questions|Feel free to ask if you need anything else)[!.…]*\s*$/i,
]

const DECORATIVE_HEADING_EMOJI_RX = /^(\s*(?:#{1,6}\s+|[-*]\s+))(?:[\u{1F680}\u{1F4A1}\u{2728}\u{1F525}\u{1F3AF}]\uFE0F?\s+)/gmu

export function isHumanCopyFilterEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.MARVEEN_HUMAN_COPY_FILTER ?? '').trim().toLowerCase()
  return !DISABLED_VALUES.has(raw)
}

function cleanSegment(segment: string, isLineStart: boolean, rules: Set<string>): string {
  let out = segment

  if (isLineStart) {
    const emojiCleaned = out.replace(DECORATIVE_HEADING_EMOJI_RX, '$1')
    if (emojiCleaned !== out) {
      out = emojiCleaned
      rules.add('decorative-emoji')
    }
  }

  const dashSpaced = out.replace(/ +[—] +/g, ', ')
  if (dashSpaced !== out) {
    out = dashSpaced
    rules.add('em-dash')
  }

  const dashInline = out.replace(/[—]/g, ', ')
  if (dashInline !== out) {
    out = dashInline
    rules.add('em-dash')
  }

  const doubleHyphen = out.replace(/([^\s-]) +-- +([^\s-])/g, '$1, $2')
  if (doubleHyphen !== out) {
    out = doubleHyphen
    rules.add('double-hyphen')
  }

  return out
}

function cleanUnprotectedLine(line: string, rules: Set<string>): string {
  if (/^\s*>/.test(line)) return line

  let out = ''
  let last = 0
  let match: RegExpExecArray | null
  PROTECTED_SPAN_RX.lastIndex = 0
  while ((match = PROTECTED_SPAN_RX.exec(line)) !== null) {
    if (match.index > last) {
      out += cleanSegment(line.slice(last, match.index), last === 0, rules)
    }
    out += match[0]
    last = match.index + match[0].length
  }
  if (last < line.length) {
    out += cleanSegment(line.slice(last), last === 0, rules)
  }
  return out
}

function transformOutsideFences(text: string, rules: Set<string>): string {
  const out: string[] = []
  let last = 0
  const fenceRx = /```[\s\S]*?```/g
  let match: RegExpExecArray | null
  while ((match = fenceRx.exec(text)) !== null) {
    if (match.index > last) {
      out.push(
        text
          .slice(last, match.index)
          .split('\n')
          .map(line => cleanUnprotectedLine(line, rules))
          .join('\n'),
      )
    }
    out.push(match[0])
    last = match.index + match[0].length
  }
  if (last < text.length) {
    out.push(
      text
        .slice(last)
        .split('\n')
        .map(line => cleanUnprotectedLine(line, rules))
        .join('\n'),
    )
  }
  return out.join('')
}

export function humanizeOutboundCopy(
  text: string,
  opts: { enabled?: boolean; env?: NodeJS.ProcessEnv } = {},
): HumanCopyFilterResult {
  const enabled = opts.enabled ?? isHumanCopyFilterEnabled(opts.env)
  if (!enabled || !text) {
    return { text, changed: false, rulesApplied: [] }
  }

  const rules = new Set<string>()
  let result = transformOutsideFences(text, rules)

  for (const opener of SYCOPHANTIC_OPENERS) {
    if (opener.test(result)) {
      const stripped = result.replace(opener, '')
      if (stripped.trim().length > 0) {
        result = stripped
        rules.add('sycophantic-opener')
      }
      break
    }
  }

  for (const closer of SYCOPHANTIC_CLOSERS) {
    if (closer.test(result)) {
      const stripped = result.replace(closer, '')
      if (stripped.trim().length > 0) {
        result = stripped
        rules.add('sycophantic-closer')
      }
      break
    }
  }

  if (rules.has('em-dash') || rules.has('double-hyphen')) {
    result = result.replace(/, +,/g, ',')
  }

  const rulesApplied = [...rules]
  return {
    text: result,
    changed: result !== text,
    rulesApplied,
  }
}
