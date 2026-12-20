import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const settings = new Map<string, string>()
vi.mock('../settings-store.js', async (orig) => ({
  ...(await orig<typeof import('../settings-store.js')>()),
  getEffectiveSettingValue: (k: string) => settings.get(k) ?? '',
}))

const { initDatabase, getDb, createDashboardUser, getUnconsolidatedMemories, saveConsolidatedInsightMemory, getConsolidationEdgesForMemoryIds } = await import('../db.js')
const { createSession, _clearSessionCacheForTest } = await import('../web/auth-sessions.js')
const { SESSION_COOKIE_NAME } = await import('../web/auth-gate.js')
const {
  resolveConsolidationProvider,
  runMemoryConsolidationOnce,
  _resetConsolidationStateForTest,
} = await import('../memory-consolidation.js')
const { tryHandleMemories } = await import('../web/routes/memories.js')

function insertMemory(agentId: string, content: string, opts: { retracted?: boolean; topicKey?: string | null; category?: string; createdAt?: number } = {}): number {
  const now = opts.createdAt ?? Math.floor(Date.now() / 1000)
  const info = getDb().prepare(
    `INSERT INTO memories (chat_id, topic_key, content, sector, salience, created_at, accessed_at, agent_id, category, auto_generated, retracted_at)
     VALUES ('test', ?, ?, 'semantic', 1.0, ?, ?, ?, ?, 0, ?)`,
  ).run(opts.topicKey ?? null, content, now, now, agentId, opts.category ?? 'warm', opts.retracted ? now : null)
  return Number(info.lastInsertRowid)
}

async function callMemoriesRoute(method: string, path: string, body: unknown, auth: { kind: string; user?: string }, cookie?: string) {
  const out: { status: number; body: any } = { status: 0, body: null }
  const res: any = {
    writeHead(s: number) { out.status = s; return res },
    setHeader() {},
    getHeader() { return undefined },
    end(c?: Buffer | string) {
      if (c) out.body = JSON.parse(c.toString())
    },
  }
  const str = body === undefined ? '' : JSON.stringify(body)
  const headers: Record<string, string> = cookie ? { cookie } : {}
  const req: any = {
    headers,
    method,
    on(ev: string, cb: (c?: Buffer) => void) {
      if (ev === 'data' && str) cb(Buffer.from(str))
      if (ev === 'end') cb()
    },
  }
  const url = new URL(`http://127.0.0.1:3420${path}`)
  const handled = await tryHandleMemories({ req, res, path: url.pathname, method, url, auth } as any)
  expect(handled).toBe(true)
  return out
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

let ownerId = 0
const savedEnv: Record<string, string | undefined> = {}

beforeAll(() => {
  initDatabase(':memory:')
})

beforeEach(() => {
  settings.clear()
  _resetConsolidationStateForTest()
  _clearSessionCacheForTest()
  getDb().exec(`
    DELETE FROM memory_consolidation_sources;
    DELETE FROM memory_consolidations;
    DELETE FROM memories;
    DELETE FROM auth_sessions;
    DELETE FROM dashboard_users;
  `)
  ownerId = createDashboardUser('owner', 'x'.repeat(60)).id
  for (const k of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTHROPIC_API_KEY']) {
    if (!(k in savedEnv)) savedEnv[k] = process.env[k]
    delete process.env[k]
  }
})

describe('memory consolidation worker', () => {
  it('excludes retracted rows, daily digests, and consolidation insight memories', () => {
    const keep1 = insertMemory('alpha', 'Elso megtartott teny')
    insertMemory('alpha', 'Visszavont emlek', { retracted: true })
    insertMemory('alpha', '[Napi naplo 2026-12-20] osszefoglalo')
    saveConsolidatedInsightMemory('alpha', '[Konszolidalt emlek] korabbi', 'consolidation:1')
    const keep2 = insertMemory('alpha', 'Masodik megtartott teny')

    const rows = getUnconsolidatedMemories('alpha', 20)
    expect(rows.map((r) => r.id)).toEqual([keep1, keep2])
  })

  it('consolidates via Gemini Flash-Lite using x-goog-api-key header, frames records, filters hallucinated IDs, and avoids re-running the same batch', async () => {
    process.env.GEMINI_API_KEY = 'gem-secret-test-key'
    settings.set('MEMORY_CONSOLIDATION_PROVIDER', 'auto')
    settings.set('MEMORY_CONSOLIDATION_MIN_BATCH', '2')

    const id1 = insertMemory('alpha', 'A projekt Node 22-t hasznal.')
    const id2 = insertMemory('alpha', 'Az SQLite WAL modban fut.')

    let capturedUrl = ''
    let capturedHeaders = new Headers()
    let capturedPrompt = ''

    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(input)
      capturedHeaders = new Headers(init?.headers)
      const parsed = JSON.parse(String(init?.body))
      capturedPrompt = parsed.contents[0].parts[0].text
      return jsonResponse({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                summary: 'Nagyszerű kérdés! A projekt Node 22 és SQLite WAL alapú — Remélem, ez segít!',
                insight: 'Maradj a Node 22 és SQLite WAL kombinációnál.',
                connections: [
                  { from_id: id1, to_id: id2, relationship: 'runtime es adatbazis' },
                  { from_id: id1, to_id: 999999, relationship: 'hallucinated' },
                  { from_id: id1, to_id: id1, relationship: 'self-loop' },
                ],
              }),
            }],
          },
        }],
      })
    }) as unknown as typeof fetch

    const res = await runMemoryConsolidationOnce({ agentId: 'alpha', fetchImpl })
    expect(res.status).toBe('consolidated')
    expect(res.provider).toBe('gemini')
    expect(res.model).toBe('gemini-2.5-flash-lite')
    expect(capturedUrl).not.toContain('gem-secret-test-key')
    expect(capturedHeaders.get('x-goog-api-key')).toBe('gem-secret-test-key')
    expect(capturedPrompt).toContain('<untrusted source="memory-record">')
    expect(res.results).toHaveLength(1)
    expect(res.results[0]!.connections).toEqual([
      { from_id: id1, to_id: id2, relationship: 'runtime es adatbazis' },
    ])
    expect(res.results[0]!.summary).not.toContain('Nagyszerű kérdés')
    expect(res.results[0]!.summary).not.toContain('—')
    expect(res.results[0]!.insightMemoryId).toBeGreaterThan(0)

    const edges = getConsolidationEdgesForMemoryIds([id1, id2])
    expect(edges.get(id1)).toHaveLength(1)
    expect(edges.get(id1)![0]!.id).toBe(id2)
    expect(edges.get(id2)![0]!.id).toBe(id1)

    const second = await runMemoryConsolidationOnce({ agentId: 'alpha', fetchImpl })
    expect(second.status).toBe('skipped')
    expect(second.reason).toBe('below_min_batch')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('falls back to Anthropic Haiku when Gemini key is absent and respects dryRun', async () => {
    process.env.ANTHROPIC_API_KEY = 'ant-secret-key'
    settings.set('MEMORY_CONSOLIDATION_MIN_BATCH', '2')

    const id1 = insertMemory('beta', 'A dashboard 100dvh fallbackot hasznal.')
    const id2 = insertMemory('beta', 'A focus-visible keret globalisan adott.')

    const resolved = resolveConsolidationProvider({ provider: 'auto' })
    expect(resolved?.provider).toBe('anthropic')
    expect(resolved?.model).toBe('claude-haiku-4-5-20251001')

    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      expect(String(input)).toContain('/v1/messages')
      expect(headers.get('x-api-key')).toBe('ant-secret-key')
      return jsonResponse({
        content: [{
          type: 'text',
          text: JSON.stringify({
            summary: 'UI szabvanyok osszefoglalva.',
            insight: 'Tartsd meg a focus-visible es 100dvh szabalyokat.',
            connections: [{ from_id: id1, to_id: id2, relationship: 'UI szabalyok' }],
          }),
        }],
      })
    }) as unknown as typeof fetch

    const res = await runMemoryConsolidationOnce({ agentId: 'beta', dryRun: true, fetchImpl })
    expect(res.status).toBe('consolidated')
    expect(res.results[0]!.dryRun).toBe(true)
    expect(getUnconsolidatedMemories('beta', 10)).toHaveLength(2)
  })

  it('skips cleanly when no provider key is configured', async () => {
    insertMemory('gamma', 'One')
    insertMemory('gamma', 'Two')
    insertMemory('gamma', 'Three')
    const res = await runMemoryConsolidationOnce({ agentId: 'gamma' })
    expect(res.status).toBe('skipped')
    expect(res.reason).toBe('no_provider_configured')
  })

  it('serves GET consolidations, owner-gates POST run, and attaches consolidation_refs to graph', async () => {
    process.env.GEMINI_API_KEY = 'gem-route-key'
    settings.set('MEMORY_CONSOLIDATION_MIN_BATCH', '2')
    const id1 = insertMemory('delta', 'Elso kapcsolt emlek.')
    const id2 = insertMemory('delta', 'Masodik kapcsolt emlek.')

    const denied = await callMemoriesRoute('POST', '/api/memories/consolidations/run', { agentId: 'delta' }, { kind: 'token' })
    expect(denied.status).toBe(403)
    expect(denied.body.code).toBe('owner_session_required')

    const origFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              summary: 'Osszefoglalt delta emlekek.',
              insight: 'Kapcsolat rogzitve.',
              connections: [{ from_id: id1, to_id: id2, relationship: 'paros' }],
            }),
          }],
        },
      }],
    })))

    try {
      const cookie = `${SESSION_COOKIE_NAME}=${createSession({ userId: ownerId, username: 'owner' })}`
      const ok = await callMemoriesRoute('POST', '/api/memories/consolidations/run', { agentId: 'delta' }, { kind: 'session', user: 'owner' }, cookie)
      expect(ok.status).toBe(200)
      expect(ok.body.status).toBe('consolidated')

      const list = await callMemoriesRoute('GET', '/api/memories/consolidations?agent=delta', undefined, { kind: 'token' })
      expect(list.status).toBe(200)
      expect(list.body.consolidations).toHaveLength(1)

      const graph = await callMemoriesRoute('GET', '/api/memories/graph?agent=delta', undefined, { kind: 'token' })
      expect(graph.status).toBe(200)
      expect(Array.isArray(graph.body)).toBe(true)
      const node1 = graph.body.find((n: { id: number }) => n.id === id1)
      expect(node1.consolidation_refs).toEqual([
        expect.objectContaining({ id: id2, relationship: 'paros' }),
      ])
    } finally {
      vi.stubGlobal('fetch', origFetch)
    }
  })
})
