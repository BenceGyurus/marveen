import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { resolveCliBinary, resolveHeadroomWrap, SAFE_MODEL_ID_RX, type CliType } from '../cli-providers.js'
import { stripCliModelPrefix } from '../cli-detector.js'
import { MAIN_AGENT_ID, STORE_DIR } from '../config.js'
import { logger } from '../logger.js'
import { atomicWriteFileSync } from './atomic-write.js'
import { fleetGovernor, type TurnPriority } from './fleet-governor.js'
import { prepareHeadlessHandoff } from './headless-context.js'
import { readContextTokensFromProjectDir } from './active-model.js'
import { readEnvFile } from '../env.js'
import { detectsAlternateUsageLimit } from '../model-fallback.js'

export interface HeadlessAgentConfig {
  name: string
  session: string
  cliType: 'codex' | 'agy'
  model: string
  dir: string
  skipPermissions: boolean
  env?: Record<string, string>
  telegramStateDir?: string
  fresh?: boolean
}

export interface HeadlessAgentState {
  name: string
  session: string
  cliType: 'codex' | 'agy'
  model: string
  cleanModel: string
  dir: string
  skipPermissions: boolean
  env: Record<string, string>
  telegramStateDir?: string
  startedAt: number
  lastTurnAt: number | null
  turnStartedAt: number | null
  status: 'idle' | 'working' | 'stopped'
  turnCount: number
  threadId: string | null
  hasPriorTurn: boolean
  logLines: string[]
  lastError: string | null
  quotaReached?: boolean
}

const MAX_LOG_LINES = 200
const DEFAULT_TURN_TIMEOUT_MS = 15 * 60 * 1000
const SESSIONS_FILE = join(STORE_DIR, 'headless-sessions.json')

const byName = new Map<string, HeadlessAgentState>()
const sessionToName = new Map<string, string>()

export function shouldUseHeadlessMode(
  cliType: CliType,
  opts: { host?: string | null; executionMode?: string | null; env?: NodeJS.ProcessEnv } = {},
): boolean {
  if (opts.host) return false
  if (cliType !== 'codex' && cliType !== 'agy') return false
  const env = opts.env ?? process.env
  if (env.MARVEEN_NON_CLAUDE_TMUX === '1') return false
  if (opts.executionMode === 'tmux') return false
  return true
}

function loadPersistedSessions(): Record<string, { threadId?: string; hasPriorTurn?: boolean }> {
  if (process.env.VITEST) return {}
  try {
    if (!existsSync(SESSIONS_FILE)) return {}
    const parsed = JSON.parse(readFileSync(SESSIONS_FILE, 'utf-8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function savePersistedSession(name: string, threadId: string | null, hasPriorTurn: boolean): void {
  if (process.env.VITEST) return
  try {
    mkdirSync(dirname(SESSIONS_FILE), { recursive: true, mode: 0o700 })
    const all = loadPersistedSessions()
    all[name] = { ...(threadId ? { threadId } : {}), hasPriorTurn }
    atomicWriteFileSync(SESSIONS_FILE, JSON.stringify(all, null, 2) + '\n', { mode: 0o600 })
  } catch (err) {
    logger.debug({ err, name }, 'headless-runner: failed to persist session state')
  }
}

function appendLog(state: HeadlessAgentState, line: string): void {
  const clean = line.replace(/\r/g, '').trimEnd()
  if (!clean) return
  for (const part of clean.split('\n')) {
    state.logLines.push(part.length > 500 ? part.slice(0, 500) + '…' : part)
  }
  if (state.logLines.length > MAX_LOG_LINES) {
    state.logLines.splice(0, state.logLines.length - MAX_LOG_LINES)
  }
}

export function buildHeadlessChildEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  overrides: Record<string, string> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv, ...overrides }
  delete env.CLAUDE_CODE_OAUTH_TOKEN
  delete env.ANTHROPIC_API_KEY
  delete env.TELEGRAM_BOT_TOKEN
  env.MARVEEN_HEADLESS_TELEGRAM = '1'
  delete env.BASH_EGRESS_AGENT_VENDOR_HOSTS
  if (!overrides.TELEGRAM_STATE_DIR) delete env.TELEGRAM_STATE_DIR
  env.NO_COLOR = '1'
  env.TERM = 'dumb'
  env.CI = '1'
  const existingNodeOpts = env.NODE_OPTIONS ?? ''
  if (!/--max-old-space-size\b/.test(existingNodeOpts)) {
    env.NODE_OPTIONS = `${existingNodeOpts} --max-old-space-size=1536`.trim()
  }
  return env
}

export interface HeadlessTurnSpec {
  bin: string
  args: string[]
  stdinText: string | null
  tempPromptFile: string | null
}

export function buildHeadlessTurnSpec(opts: {
  cliType: 'codex' | 'agy'
  bin: string
  cleanModel: string
  prompt: string
  skipPermissions: boolean
  threadId: string | null
  hasPriorTurn: boolean
  telegramStateDir?: string
  disableTelegram?: boolean
}): HeadlessTurnSpec {
  const safeModel = opts.cleanModel && SAFE_MODEL_ID_RX.test(opts.cleanModel) ? opts.cleanModel : ''

  if (opts.cliType === 'codex') {
    const args: string[] = []
    if (opts.telegramStateDir) {
      args.push('-c', 'mcp_servers.marveen_telegram.env_vars=["MARVEEN_HEADLESS_TELEGRAM","TELEGRAM_STATE_DIR"]')
    } else if (opts.disableTelegram) {
      args.push('-c', 'mcp_servers.marveen_telegram.enabled=false')
    }
    args.push('exec')
    if (opts.threadId) {
      args.push('resume', opts.threadId)
    } else if (opts.hasPriorTurn) {
      args.push('resume', '--last')
    }
    args.push('--json')
    if (opts.skipPermissions) {
      args.push('--dangerously-bypass-approvals-and-sandbox')
    } else {
      args.push('--sandbox', 'workspace-write')
    }
    if (safeModel) {
      args.push('-m', safeModel)
    }
    args.push('-')
    return { bin: opts.bin, args, stdinText: opts.prompt, tempPromptFile: null }
  }

  // Google Antigravity CLI (`agy`) headless `-p` mode
  const args: string[] = []
  if (opts.hasPriorTurn) {
    args.push('--continue')
  }
  if (opts.skipPermissions) {
    args.push('--dangerously-skip-permissions')
  }
  if (safeModel) {
    args.push('--model', safeModel)
  }

  const needsFile = opts.prompt.length > 16_000 || opts.prompt.includes('\0')
  if (needsFile) {
    const tmpFile = join(tmpdir(), `marveen-agy-prompt-${randomBytes(8).toString('hex')}.txt`)
    writeFileSync(tmpFile, opts.prompt.replace(/\0/g, ''), { mode: 0o600 })
    args.push('-p', `Read and execute the full instructions in ${tmpFile}`)
    return { bin: opts.bin, args, stdinText: null, tempPromptFile: tmpFile }
  }

  args.push('-p', opts.prompt)
  return { bin: opts.bin, args, stdinText: null, tempPromptFile: null }
}

function signalProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.pid) return
  try {
    if (process.platform === 'win32') child.kill(signal)
    else process.kill(-child.pid, signal)
  } catch { /* already dead */ }
}

export function registerHeadlessAgent(cfg: HeadlessAgentConfig): HeadlessAgentState {
  const existing = byName.get(cfg.name)
  if (existing) unregisterHeadlessAgent(cfg.name)

  const persisted = cfg.fresh ? {} : (loadPersistedSessions()[cfg.name] ?? {})
  const cleanModel = stripCliModelPrefix(cfg.model)

  const state: HeadlessAgentState = {
    name: cfg.name,
    session: cfg.session,
    cliType: cfg.cliType,
    model: cfg.model,
    cleanModel,
    dir: cfg.dir,
    skipPermissions: cfg.skipPermissions,
    env: {
      ...cfg.env,
      MARVEEN_HEADLESS_TELEGRAM: '1',
      ...(cfg.telegramStateDir ? { TELEGRAM_STATE_DIR: cfg.telegramStateDir } : {}),
    },
    telegramStateDir: cfg.telegramStateDir,
    startedAt: Math.floor(Date.now() / 1000),
    lastTurnAt: null,
    turnStartedAt: null,
    status: 'idle',
    turnCount: 0,
    threadId: cfg.fresh ? null : (persisted.threadId ?? null),
    hasPriorTurn: cfg.fresh ? false : Boolean(persisted.hasPriorTurn),
    logLines: [
      `[${new Date().toISOString()}] Headless ${cfg.cliType} agent ready (model: ${cleanModel || cfg.model}, dir: ${cfg.dir})`,
    ],
    lastError: null,
  }

  if (cfg.fresh) {
    savePersistedSession(cfg.name, null, false)
  }

  byName.set(cfg.name, state)
  sessionToName.set(cfg.session, cfg.name)
  logger.info({ name: cfg.name, session: cfg.session, cliType: cfg.cliType, model: cleanModel || cfg.model }, 'Headless agent registered (no tmux)')
  return state
}

export function unregisterHeadlessAgent(name: string): boolean {
  const state = byName.get(name)
  if (!state) return false
  fleetGovernor.cancelAgent(name)
  state.status = 'stopped'
  sessionToName.delete(state.session)
  byName.delete(name)
  logger.info({ name, session: state.session, cliType: state.cliType }, 'Headless agent stopped')
  return true
}

export function isHeadlessAgent(name: string): boolean {
  const st = byName.get(name)
  return Boolean(st && st.status !== 'stopped')
}

export function listHeadlessTelegramAgents(): HeadlessAgentState[] {
  return [...byName.values()].filter(state => state.telegramStateDir && state.status !== 'stopped')
}

export function isHeadlessSession(session: string): boolean {
  const name = sessionToName.get(session)
  return name ? isHeadlessAgent(name) : false
}

export function getHeadlessAgentState(nameOrSession: string): HeadlessAgentState | null {
  const byN = byName.get(nameOrSession)
  if (byN && byN.status !== 'stopped') return byN
  const resolved = sessionToName.get(nameOrSession)
  if (resolved) {
    const st = byName.get(resolved)
    if (st && st.status !== 'stopped') return st
  }
  return null
}

export function getHeadlessRunningSince(session: string): number | null {
  return getHeadlessAgentState(session)?.startedAt ?? null
}

export function captureHeadlessPane(session: string): string | null {
  const st = getHeadlessAgentState(session)
  if (!st) return null

  const isBusy = st.status === 'working' || fleetGovernor.isAgentActiveOrQueued(st.name)
  const queuePos = fleetGovernor.getAgentQueuePosition(st.name)
  const elapsed = st.turnStartedAt ? `${Math.round((Date.now() - st.turnStartedAt) / 1000)}s` : null
  const stateLabel = st.status === 'working'
    ? `running ${elapsed ?? '0s'}`
    : queuePos > 0
      ? `queued #${queuePos}`
      : 'idle'

  const header = `[headless · ${st.cliType} · ${st.cleanModel || st.model} · turns: ${st.turnCount} · ${stateLabel}]`
  const tail = st.logLines.slice(-60).join('\n')
  const footer = isBusy ? '[marveen-headless:busy]' : '[marveen-headless:idle]'
  return `${header}\n${tail}\n${footer}`
}

function parseCodexJsonlLine(line: string, state: HeadlessAgentState, textOut: string[]): void {
  try {
    const ev = JSON.parse(line) as Record<string, unknown>
    if (ev.type === 'thread.started' && typeof ev.thread_id === 'string' && ev.thread_id.trim()) {
      state.threadId = ev.thread_id.trim()
      return
    }
    if (ev.type === 'item.completed' && ev.item && typeof ev.item === 'object') {
      const item = ev.item as Record<string, unknown>
      if (item.type === 'agent_message' && typeof item.text === 'string') {
        textOut.push(item.text)
        appendLog(state, item.text)
      } else if (item.type === 'command_execution' && typeof item.command === 'string') {
        appendLog(state, `$ ${item.command}`)
      }
      return
    }
    if (ev.type === 'error' && typeof ev.message === 'string') {
      if (detectsAlternateUsageLimit(ev.message)) state.quotaReached = true
      appendLog(state, `[error] ${ev.message}`)
    }
  } catch {
    appendLog(state, line)
  }
}

export async function runOneHeadlessTurn(
  state: HeadlessAgentState,
  prompt: string,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ ok: boolean; text: string; error?: string }> {
  if (opts.signal?.aborted || state.status === 'stopped') {
    return { ok: false, text: '', error: 'Turn aborted' }
  }
  const bin = resolveCliBinary(state.cliType)
  if (!bin) {
    state.status = 'idle'
    const err = `${state.cliType} binary not found on PATH`
    state.lastError = err
    appendLog(state, `[error] ${err}`)
    return { ok: false, text: '', error: err }
  }

  const env = buildHeadlessChildEnv(process.env, state.env)
  let handoff: string | null = null
  if (state.hasPriorTurn && state.lastTurnAt !== null && byName.get(state.name) === state) {
    const settings = readEnvFile(['MARVEEN_HEADLESS_IDLE_ROTATE_MINUTES', 'MARVEEN_HEADLESS_ROTATE_TOKENS'])
    const idleMinutes = Number(env.MARVEEN_HEADLESS_IDLE_ROTATE_MINUTES ?? settings.MARVEEN_HEADLESS_IDLE_ROTATE_MINUTES)
    const tokenLimit = Number(env.MARVEEN_HEADLESS_ROTATE_TOKENS ?? settings.MARVEEN_HEADLESS_ROTATE_TOKENS)
    const now = Date.now()
    if (Number.isFinite(idleMinutes) && idleMinutes > 0 && Number.isSafeInteger(tokenLimit) && tokenLimit > 0
      && now - state.lastTurnAt >= idleMinutes * 60_000) {
      handoff = prepareHeadlessHandoff({
        directory: state.dir, now, lastTurnAt: state.lastTurnAt, tokenLimit, idleMinutes,
        contextTokens: readContextTokensFromProjectDir(state.dir),
      })
    }
  }
  const spec = buildHeadlessTurnSpec({
    cliType: state.cliType,
    bin,
    cleanModel: state.cleanModel,
    prompt: handoff ? `${handoff}\n\n${prompt}` : prompt,
    skipPermissions: state.skipPermissions,
    threadId: handoff ? null : state.threadId,
    hasPriorTurn: !handoff && state.hasPriorTurn,
    telegramStateDir: state.telegramStateDir,
    disableTelegram: !state.telegramStateDir,
  })

  const timeoutMs = opts.timeoutMs ?? (Number(process.env.MARVEEN_HEADLESS_TURN_TIMEOUT_MS) || DEFAULT_TURN_TIMEOUT_MS)
  const wrapper = resolveHeadroomWrap(state.cliType, {
    env,
    hasCustomBaseUrl: Boolean(state.cliType === 'codex' ? env.OPENAI_BASE_URL : env.GEMINI_API_BASE),
  })
  let executable = spec.bin
  let args = spec.args
  if (wrapper) {
    env.PATH = `${dirname(spec.bin)}${delimiter}${env.PATH ?? ''}`
    executable = wrapper.bin
    args = ['wrap', wrapper.target, '--', ...args]
  }

  state.status = 'working'
  state.turnStartedAt = Date.now()
  state.lastError = null
  state.quotaReached = false
  appendLog(state, `> ${prompt.split('\n')[0]?.slice(0, 140) ?? '(prompt)'}`)

  return new Promise((resolve) => {
    let failure: string | undefined
    let forceTimer: ReturnType<typeof setTimeout> | undefined
    const previousThreadId = state.threadId
    if (handoff) {
      state.threadId = null
      appendLog(state, '[context] Started a fresh session with HANDOFF.md')
    }
    const textChunks: string[] = []
    let stdoutBuf = ''

    const child = spawn(executable, args, {
      cwd: state.dir,
      env,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const cleanup = () => {
      if (spec.tempPromptFile) {
        try { rmSync(spec.tempPromptFile, { force: true }) } catch { /* ignore */ }
      }
      state.turnStartedAt = null
      state.lastTurnAt = Date.now()
      if (state.status !== 'stopped') {
        state.status = 'idle'
      }
    }

    const terminate = (reason: string) => {
      if (forceTimer) return
      failure = reason
      signalProcessGroup(child, 'SIGTERM')
      forceTimer = setTimeout(() => signalProcessGroup(child, 'SIGKILL'), 3000)
      forceTimer.unref()
    }
    const timer = setTimeout(() => terminate(`Headless turn timed out after ${Math.round(timeoutMs / 1000)}s`), timeoutMs)
    timer.unref()
    const onAbort = () => terminate('Turn aborted')
    opts.signal?.addEventListener('abort', onAbort, { once: true })

    child.stdout?.setEncoding('utf8').on('data', (str: string) => {
      if (state.cliType === 'codex') {
        stdoutBuf += str
        let nl = stdoutBuf.indexOf('\n')
        while (nl !== -1) {
          const line = stdoutBuf.slice(0, nl).trim()
          stdoutBuf = stdoutBuf.slice(nl + 1)
          if (line) parseCodexJsonlLine(line, state, textChunks)
          nl = stdoutBuf.indexOf('\n')
        }
      } else {
        textChunks.push(str)
        appendLog(state, str)
      }
    })

    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      const str = chunk.trim()
      if (str.split('\n').some(detectsAlternateUsageLimit)) state.quotaReached = true
      if (str) appendLog(state, `[stderr] ${str}`)
    })

    child.on('error', (err) => { failure ??= err.message })
    child.stdin?.on('error', (err) => { failure ??= err.message })
    child.once('close', (code) => {
      clearTimeout(timer)
      if (forceTimer) {
        clearTimeout(forceTimer)
        signalProcessGroup(child, 'SIGKILL')
      }
      opts.signal?.removeEventListener('abort', onAbort)
      if (state.cliType === 'codex' && stdoutBuf.trim()) {
        parseCodexJsonlLine(stdoutBuf.trim(), state, textChunks)
      }
      if (code !== 0) failure ??= `Exited with code ${code}`
      state.turnCount++
      if (failure) {
        state.threadId = previousThreadId
        state.lastError = failure
        appendLog(state, `[error] ${failure}`)
      } else {
        state.quotaReached = false
        state.hasPriorTurn = true
        if (byName.get(state.name) === state) savePersistedSession(state.name, state.threadId, true)
        appendLog(state, `[done] turn #${state.turnCount} complete`)
      }
      cleanup()
      resolve({
        ok: failure === undefined,
        text: textChunks.join(state.cliType === 'codex' ? '\n' : '').trim(),
        ...(failure ? { error: failure } : {}),
      })
    })
    child.stdin?.end(spec.stdinText ?? undefined)
  })
}

export function enqueueHeadlessPrompt(
  session: string,
  prompt: string,
  opts: { priority?: TurnPriority; timeoutMs?: number } = {},
): Promise<{ ok: boolean; text: string; error?: string }> {
  const st = getHeadlessAgentState(session)
  if (!st) {
    return Promise.resolve({ ok: false, text: '', error: `Headless session not found: ${session}` })
  }
  const priority = opts.priority ?? (st.name === MAIN_AGENT_ID ? 'critical' : 'high')
  return fleetGovernor.enqueue({
    agentKey: st.name,
    priority,
    run: (signal) => runOneHeadlessTurn(st, prompt, { timeoutMs: opts.timeoutMs, signal }),
  })
}

/**
 * Run a one-shot background worker turn for `codex` or `agy` without keeping
 * a persistent tmux worker session alive.
 */
export async function runHeadlessWorkerTurn(opts: {
  cliType: 'codex' | 'agy'
  model: string
  dir: string
  prompt: string
  timeoutMs: number
  priority?: TurnPriority
}): Promise<{ ok: boolean; text: string; error?: string }> {
  const cleanModel = stripCliModelPrefix(opts.model)
  const tempState: HeadlessAgentState = {
    name: `worker-${opts.cliType}`,
    session: `worker-${opts.cliType}`,
    cliType: opts.cliType,
    model: opts.model,
    cleanModel,
    dir: opts.dir,
    skipPermissions: false,
    env: {},
    startedAt: Math.floor(Date.now() / 1000),
    lastTurnAt: null,
    turnStartedAt: null,
    status: 'idle',
    turnCount: 0,
    threadId: null,
    hasPriorTurn: false,
    logLines: [],
    lastError: null,
  }
  return fleetGovernor.enqueue({
    agentKey: `worker:${opts.cliType}`,
    priority: opts.priority ?? 'low',
    run: (signal) => runOneHeadlessTurn(tempState, opts.prompt, { timeoutMs: opts.timeoutMs, signal }),
  })
}
