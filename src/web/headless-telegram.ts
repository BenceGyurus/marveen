import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildHandoffContent, resolveCoordinatorTelegramToken } from '../channel-coordinator.js'
import { cacheTelegramImages } from '../channel-coordinator/images.js'
import { closeIngestDb, commitIncomingBatch, getOffset, initIngestDb } from '../channel-coordinator/ingest.js'
import { getUpdates, mapUpdate, TelegramApiError, type NormalizedEvent } from '../channel-coordinator/telegram-client.js'
import { channelStateDir, getProvider } from '../channel-provider.js'
import { parseEnvContent } from '../env-parse.js'
import { logger } from '../logger.js'
import { atomicWriteFileSync } from './atomic-write.js'
import { getHeadlessAgentState, listHeadlessTelegramAgents } from './headless-runner.js'
import { humanizeOutboundCopy } from './human-copy-filter.js'

const POLL_MS = 5_000
const PAIRING_TTL_MS = 60 * 60_000
const getBotId = (token: string | null) => /^(\d+):[A-Za-z0-9_-]+$/.exec(token ?? '')?.[1]
function readToken(dir: string): string | null {
  try {
    return parseEnvContent(readFileSync(join(dir, '.env'), 'utf-8'), ['TELEGRAM_BOT_TOKEN']).TELEGRAM_BOT_TOKEN || null
  } catch {
    return null
  }
}

interface PairingRequest {
  senderId: string
  chatId: string
  createdAt: number
  expiresAt: number
}

interface Access {
  dmPolicy?: string
  allowFrom: (number | string)[]
  groups?: Record<string, { requireMention?: boolean; allowFrom?: (number | string)[] }>
  pending?: Record<string, PairingRequest>
}

class InvalidTelegramAccess extends Error {
  constructor() { super('invalid-access: check access.json') }
}

function readAccess(path: string): Access {
  try {
    const data = JSON.parse(readFileSync(path, 'utf-8'))
    if (!data || !Array.isArray(data.allowFrom)) throw new InvalidTelegramAccess()
    return data
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { dmPolicy: 'pairing', allowFrom: [], groups: {}, pending: {} }
    }
    throw new InvalidTelegramAccess()
  }
}

function isAllowed(event: NormalizedEvent, access: Access): boolean {
  if (event.chat_id == null || event.user_id == null) return false
  if (event.chat_id === event.user_id) {
    return access.dmPolicy !== 'disabled' && access.allowFrom.some(id => String(id) === String(event.user_id))
  }
  const group = access.groups?.[String(event.chat_id)]
  if (group?.requireMention !== false) return false
  return group.allowFrom == null || (Array.isArray(group.allowFrom) &&
    (group.allowFrom.length === 0 || group.allowFrom.some(id => String(id) === String(event.user_id))))
}

export async function pollHeadlessTelegram(
  name: string,
  stateDir: string,
  opts: {
    fetchUpdates?: typeof getUpdates
    sendPairingNotice?: (token: string, chatId: string, message: string) => Promise<unknown>
    isCurrent?: () => boolean
    mainBotId?: string
  } = {},
): Promise<void> {
  const token = readToken(stateDir)
  const botId = getBotId(token)
  const accessPath = join(stateDir, 'access.json')
  if (!token || !botId || botId === opts.mainBotId) return
  readAccess(accessPath)

  initIngestDb()
  const source = `telegram:${name}:${botId}`
  const offset = getOffset(source)
  const updates = await (opts.fetchUpdates ?? getUpdates)(token, offset ? offset + 1 : 0, 0, 100)
  if (updates.length === 0 || opts.isCurrent?.() === false || readToken(stateDir) !== token) return
  const access = readAccess(accessPath)

  const events: NormalizedEvent[] = []
  const pairings: { code: string; chatId: string }[] = []
  const now = Date.now()
  const pending = Object.fromEntries(Object.entries(access.pending ?? {})
    .filter(([, entry]) => entry?.expiresAt > now))
  let highWater = offset
  for (const raw of updates) {
    if (!Number.isSafeInteger(raw.update_id) || raw.update_id <= offset) continue
    highWater = Math.max(highWater, raw.update_id)
    const event = mapUpdate(raw)
    if (!event || event.kind === 'callback_query') continue
    if (isAllowed(event, access)) {
      events.push(event)
    } else if (access.dmPolicy === 'pairing' && event.kind === 'message' &&
      event.user_id != null && event.chat_id === event.user_id &&
      Object.keys(pending).length < 5 &&
      !Object.values(pending).some(entry => entry.senderId === String(event.user_id))) {
      const code = randomBytes(4).toString('hex').toUpperCase()
      const chatId = String(event.chat_id)
      pending[code] = { senderId: chatId, chatId, createdAt: now, expiresAt: now + PAIRING_TTL_MS }
      pairings.push({ code, chatId })
    }
  }
  if (pairings.length > 0) {
    atomicWriteFileSync(accessPath, JSON.stringify({ ...access, pending }, null, 2), { mode: 0o600 })
  }
  let handoffs = events
  if (events.some(event => event.meta.image)) {
    const cached = await cacheTelegramImages(events, token)
    if (opts.isCurrent?.() === false || readToken(stateDir) !== token) return
    const currentAccess = readAccess(accessPath)
    handoffs = events.filter(event => isAllowed(event, currentAccess))
    for (const event of handoffs) {
      const image = cached.get(event.update_id)
      if (image) event.meta.cached_image = image
    }
  }
  if (highWater > offset) {
    commitIncomingBatch(source, highWater, name, handoffs.map(event => ({ event, content: buildHandoffContent(event) })))
  }
  if (handoffs.length > 0) logger.info({ name, updates: handoffs.length }, 'Headless Telegram messages queued')

  const send = opts.sendPairingNotice ?? getProvider('telegram').sendMessage
  await Promise.all(pairings.map(async ({ code, chatId }) => {
    try {
      const pairingText = humanizeOutboundCopy(
        `Pairing code: ${code}. Approve it in the Marveen dashboard, then resend your message.`,
      ).text
      await send(token, chatId, pairingText)
    } catch {
      logger.warn({ name }, 'Headless Telegram pairing notice could not be sent')
    }
  }))
}

export function startHeadlessTelegramPolling(): () => void {
  let stopped = false
  const inFlight = new Set<string>()
  const retryAt = new Map<string, number>()
  const started = new WeakSet()
  const blocked = new WeakMap<object, string>()
  function reportBlocked(agent: { name: string }, kind: string): void {
    if (blocked.get(agent) === kind) return
    blocked.set(agent, kind)
    logger.warn({ name: agent.name, kind }, 'Headless Telegram polling blocked')
  }
  const timer = setInterval(() => {
    const agents = listHeadlessTelegramAgents()
    if (agents.length === 0) return
    let mainBotId: string | undefined
    try { mainBotId = getBotId(resolveCoordinatorTelegramToken()) } catch { /* main has no Telegram token */ }
    const nativeMainToken = readToken(channelStateDir('telegram'))
    const nativeMainBotId = getBotId(nativeMainToken)
    const targets = agents.flatMap(agent => {
      const dir = agent.telegramStateDir
      if (!dir) return []
      const botId = getBotId(readToken(dir))
      if (!botId) reportBlocked(agent, 'missing-or-invalid-token')
      return botId ? [{ agent, dir, botId }] : []
    })
    const counts = new Map<string, number>()
    for (const { botId } of targets) counts.set(botId, (counts.get(botId) ?? 0) + 1)
    for (const key of retryAt.keys()) {
      if (!counts.has(key)) retryAt.delete(key)
    }
    for (const { agent, dir, botId } of targets) {
      if (botId === mainBotId || botId === nativeMainBotId || counts.get(botId) !== 1) {
        reportBlocked(agent, 'duplicate-bot')
        continue
      }
      blocked.delete(agent)
      if (inFlight.has(botId) || (retryAt.get(botId) ?? 0) > Date.now()) continue
      inFlight.add(botId)
      void pollHeadlessTelegram(agent.name, dir, {
        mainBotId,
        isCurrent: () => !stopped && getHeadlessAgentState(agent.name) === agent,
      }).then(() => {
        retryAt.delete(botId)
        if (!started.has(agent)) {
          started.add(agent)
          logger.info({ name: agent.name }, 'Headless Telegram poll completed')
        }
      }).catch((error: unknown) => {
        const apiError = error instanceof TelegramApiError ? error : undefined
        const waitMs = apiError?.kind === 'rate_limit' ? (apiError.retryAfterSec ?? 30) * 1_000 : 60_000
        retryAt.set(botId, Date.now() + Math.max(POLL_MS, waitMs))
        const kind = error instanceof InvalidTelegramAccess ? 'invalid-access' : apiError?.kind ?? 'processing'
        logger.warn({ name: agent.name, kind }, 'Headless Telegram poll failed; will retry')
      }).finally(() => inFlight.delete(botId))
    }
  }, POLL_MS)
  timer.unref()
  return () => {
    stopped = true
    clearInterval(timer)
    closeIngestDb()
  }
}
