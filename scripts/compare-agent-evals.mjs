#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

function indexResults(results) {
  if (!Array.isArray(results) || results.length === 0) throw new Error('Expected a non-empty array of replay results')
  const byId = new Map()
  for (const result of results) {
    const { id, passed, inputTokens, outputTokens, elapsedMs } = result ?? {}
    if (typeof id !== 'string' || !id.trim() || typeof passed !== 'boolean'
      || ![inputTokens, outputTokens, elapsedMs].every(n => Number.isSafeInteger(n) && n >= 0)) {
      throw new Error('Every result needs id, passed, inputTokens, outputTokens, and elapsedMs')
    }
    if (byId.has(id)) throw new Error(`Duplicate replay case: ${id}`)
    byId.set(id, result)
  }
  return byId
}

function summarize(results) {
  const durations = results.map(row => row.elapsedMs).sort((a, b) => a - b)
  const totalTokens = results.reduce((sum, row) => sum + row.inputTokens + row.outputTokens, 0)
  return {
    cases: results.length,
    passed: results.filter(row => row.passed).length,
    tokensPerCase: totalTokens / results.length,
    p95Ms: durations[Math.ceil(durations.length * 0.95) - 1],
  }
}

export function compareReplays(baseline, candidate) {
  const before = indexResults(baseline)
  const after = indexResults(candidate)
  const missing = [...before.keys()].filter(id => !after.has(id))
  const extra = [...after.keys()].filter(id => !before.has(id))
  if (missing.length || extra.length) {
    throw new Error(`Replay sets differ (missing: ${missing.join(', ') || 'none'}; extra: ${extra.join(', ') || 'none'})`)
  }
  const regressions = [...before.keys()].filter(id => before.get(id).passed && !after.get(id).passed)
  const recovered = [...before.keys()].filter(id => !before.get(id).passed && after.get(id).passed)
  return { baseline: summarize(baseline), candidate: summarize(candidate), regressions, recovered }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [baseline, candidate] = process.argv.slice(2)
    if (!baseline || !candidate) throw new Error('Usage: node scripts/compare-agent-evals.mjs baseline.json candidate.json')
    const report = compareReplays(
      JSON.parse(readFileSync(baseline, 'utf8')),
      JSON.parse(readFileSync(candidate, 'utf8')),
    )
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
    process.exitCode = report.regressions.length ? 1 : 0
  } catch (error) {
    process.stderr.write(error.message + '\n')
    process.exitCode = 2
  }
}
