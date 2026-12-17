import { lstatSync } from 'node:fs'
import { join } from 'node:path'

interface HeadlessRotation {
  directory: string
  now: number
  lastTurnAt: number | null
  contextTokens: number | null
  tokenLimit: number
  idleMinutes: number
}

export function prepareHeadlessHandoff(input: HeadlessRotation): string | null {
  const { directory, now, lastTurnAt, contextTokens, tokenLimit, idleMinutes } = input
  if (lastTurnAt === null || idleMinutes <= 0 || tokenLimit <= 0 || contextTokens === null
    || contextTokens < tokenLimit || now - lastTurnAt < idleMinutes * 60_000) return null
  try {
    const checkpoint = lstatSync(join(directory, 'HANDOFF.md'))
    // Let a checkpoint written in the final minute of the previous turn
    // qualify. A stale or linked checkpoint cannot authorize rotation.
    if (!checkpoint.isFile() || !checkpoint.size || checkpoint.mtimeMs < lastTurnAt - 60_000
      || checkpoint.mtimeMs > now) return null
  } catch {
    return null
  }
  return 'Fresh session. Read HANDOFF.md for the previous work and verify the pending items before taking action. Continue with the new request below.'
}
