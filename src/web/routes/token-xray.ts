import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { MAIN_AGENT_ID, PROJECT_ROOT } from '../../config.js'
import { getCliTypeForModel } from '../../cli-detector.js'
import { getCliProvider } from '../../cli-providers.js'
import { agentConfigRoot, listAgentNames, readAgentModel } from '../agent-config.js'
import { readContextTokensFromProjectDir } from '../active-model.js'
import { readConfiguredMainModel } from '../channel-monitor.js'
import { json } from '../http-helpers.js'
import { configDirFor } from '../main-transcript-root.js'
import type { RouteContext } from './types.js'

const LONG_CONTEXT_CLIFF_WARNING = 160_000
const LONG_CONTEXT_CLIFF_TOKENS = 200_000
const ESTIMATED_TOKENS_PER_MCP_SERVER = 1_500
const MAX_JSON_READ_BYTES = 512 * 1024

export interface TokenXrayAgentRow {
  agent: string
  isMain: boolean
  model: string
  instructionBytes: number
  instructionTokens: number
  soulTokens: number
  mcpServers: number
  mcpEstimatedSchemaTokens: number
  skillCount: number
  skillFrontmatterTokens: number
  baseOverheadTokens: number
  activeContextTokens: number | null
  nearLongContextCliff: boolean
}

function estimateTokensFromText(text: string): number {
  return text ? Math.ceil(text.length / 4) : 0
}

function readFileTextSafe(path: string, maxBytes = MAX_JSON_READ_BYTES): string | null {
  try {
    const real = realpathSync(path)
    const st = statSync(real)
    if (!st.isFile() || st.size > maxBytes) return null
    return readFileSync(real, 'utf-8')
  } catch {
    return null
  }
}

function readFrontmatterTokens(skillsDir: string): { count: number; tokens: number } {
  if (!existsSync(skillsDir)) return { count: 0, tokens: 0 }
  let count = 0
  let chars = 0
  try {
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const text = readFileTextSafe(join(skillsDir, entry.name, 'SKILL.md'), 128 * 1024)
      if (!text) continue
      count++
      const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
      chars += fm ? fm[1].length : Math.min(text.length, 400)
    }
  } catch {
    return { count: 0, tokens: 0 }
  }
  return { count, tokens: Math.ceil(chars / 4) }
}

function inspectMcpServers(cwd: string): number {
  const raw = readFileTextSafe(join(cwd, '.mcp.json'))
  if (!raw) return 0
  try {
    const servers = JSON.parse(raw)?.mcpServers
    if (servers && typeof servers === 'object' && !Array.isArray(servers)) {
      return Object.keys(servers).length
    }
  } catch {
    return 0
  }
  return 0
}

function inspectAgent(agent: string, isMain: boolean): TokenXrayAgentRow {
  const cwd = agentConfigRoot(agent)
  const model = isMain ? readConfiguredMainModel() : readAgentModel(agent)

  const seenPaths = new Set<string>()
  let instructionBytes = 0
  let instructionChars = 0
  for (const fileName of getCliProvider(getCliTypeForModel(model)).instructionFiles) {
    try {
      const candidate = join(cwd, fileName)
      const real = realpathSync(candidate)
      if (seenPaths.has(real)) continue
      const st = statSync(real)
      if (!st.isFile() || st.size > MAX_JSON_READ_BYTES) continue
      seenPaths.add(real)
      instructionBytes += st.size
      instructionChars += readFileSync(real, 'utf-8').length
    } catch {
      // Missing instruction file adds zero overhead.
    }
  }

  const soulText = readFileTextSafe(join(cwd, 'SOUL.md'), 128 * 1024)
  const soulTokens = estimateTokensFromText(soulText ?? '')
  const instructionTokens = Math.ceil(instructionChars / 4)
  const mcpServers = inspectMcpServers(cwd)
  const mcpEstimatedSchemaTokens = mcpServers * ESTIMATED_TOKENS_PER_MCP_SERVER

  const localSkills = readFrontmatterTokens(join(cwd, '.claude', 'skills'))
  const fallbackSkills = isMain && localSkills.count === 0
    ? readFrontmatterTokens(join(PROJECT_ROOT, 'seed-skills'))
    : { count: 0, tokens: 0 }
  const skillCount = localSkills.count || fallbackSkills.count
  const skillFrontmatterTokens = localSkills.tokens || fallbackSkills.tokens

  const activeContextTokens = readContextTokensFromProjectDir(cwd, configDirFor(agent))
  const baseOverheadTokens = instructionTokens + soulTokens + mcpEstimatedSchemaTokens + skillFrontmatterTokens

  return {
    agent,
    isMain,
    model,
    instructionBytes,
    instructionTokens,
    soulTokens,
    mcpServers,
    mcpEstimatedSchemaTokens,
    skillCount,
    skillFrontmatterTokens,
    baseOverheadTokens,
    activeContextTokens,
    nearLongContextCliff: activeContextTokens !== null && activeContextTokens >= LONG_CONTEXT_CLIFF_WARNING,
  }
}

export function collectFleetTokenXray() {
  const names = [MAIN_AGENT_ID, ...listAgentNames().filter(name => name !== MAIN_AGENT_ID)]
  const agents = names.map((name, idx) => inspectAgent(name, idx === 0))
  return {
    generatedAt: Math.floor(Date.now() / 1000),
    cliffWarningTokens: LONG_CONTEXT_CLIFF_WARNING,
    cliffTokens: LONG_CONTEXT_CLIFF_TOKENS,
    mcpEstimatePerServerTokens: ESTIMATED_TOKENS_PER_MCP_SERVER,
    agents,
    totals: {
      agentCount: agents.length,
      baseOverheadTokens: agents.reduce((sum, row) => sum + row.baseOverheadTokens, 0),
      nearCliffCount: agents.filter(row => row.nearLongContextCliff).length,
    },
  }
}

export async function tryHandleTokenXray(ctx: RouteContext): Promise<boolean> {
  if (ctx.path === '/api/token-xray/fleet' && ctx.method === 'GET') {
    json(ctx.res, collectFleetTokenXray())
    return true
  }
  return false
}
