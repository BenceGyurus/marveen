import { describe, expect, it } from 'vitest'
import { collectFleetTokenXray, tryHandleTokenXray } from '../web/routes/token-xray.js'
import type { RouteContext } from '../web/routes/types.js'

describe('token-xray route', () => {
  it('returns fleet overhead totals and cliff thresholds', () => {
    const data = collectFleetTokenXray()
    expect(data.cliffWarningTokens).toBe(160_000)
    expect(data.cliffTokens).toBe(200_000)
    expect(Array.isArray(data.agents)).toBe(true)
    expect(data.agents.length).toBeGreaterThanOrEqual(1)
    expect(data.agents[0]?.isMain).toBe(true)
    expect(data.totals.agentCount).toBe(data.agents.length)
    for (const row of data.agents) {
      expect(row.baseOverheadTokens).toBe(
        row.instructionTokens + row.soulTokens + row.mcpEstimatedSchemaTokens + row.skillFrontmatterTokens,
      )
      expect(typeof row.nearLongContextCliff).toBe('boolean')
    }
  })

  it('serves GET /api/token-xray/fleet and ignores unrelated paths', async () => {
    let status = 0
    let body = ''
    const res = {
      writeHead(code: number) { status = code; return res },
      setHeader() {},
      end(chunk?: string) { if (chunk) body += chunk },
    }
    const ctx = {
      req: {},
      res,
      path: '/api/token-xray/fleet',
      method: 'GET',
      url: new URL('http://127.0.0.1:3420/api/token-xray/fleet'),
    } as unknown as RouteContext

    expect(await tryHandleTokenXray(ctx)).toBe(true)
    expect(status).toBe(200)
    const parsed = JSON.parse(body)
    expect(parsed.totals.agentCount).toBe(parsed.agents.length)

    const other = { ...ctx, path: '/api/other' } as RouteContext
    expect(await tryHandleTokenXray(other)).toBe(false)
  })
})
