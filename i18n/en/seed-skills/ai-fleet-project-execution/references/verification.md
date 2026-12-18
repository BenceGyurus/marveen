# Interface, verification and earlier projects

## Pitfall: the shape contract in parallel backend+frontend delegation

**Problem**: two agents (backend dev + marketing/frontend) worked in parallel on a new feature (an admin page with aggregate stats endpoints and a chart). The backend dev wrote the RPC response in the `{ts: ISO, calls: number}[]` shape, the frontend expected `{label: string, count: number}[]`. Result: an empty chart (every field `undefined`); the user reported it with a screenshot. A separate PR was needed for the mapping.

**Fix**: when backend + frontend go in parallel to two different agents, the orchestrator-coordinator delegation prompt must give an EXPLICIT JSON shape contract to BOTH sides. E.g.:

> Backend response shape: `{ts: ISO-8601 string, calls: integer}[]`. The frontend accepts EXACTLY this shape, do not map it to something else; if the renderer expects different field names, the renderer must be adapted to the shape defined in the backend, not the other way round.

As a pattern: the last paragraph of the orchestrator prompt has a "**Wire contract** (both agents must use this):" section, and lists the key endpoints + their JSON shapes. Written once, it takes 30 sec and saves 1-2 fix PRs.

## Pitfall: hardcoded Chart.js colors on a light theme

**Problem**: the chart config tick + grid colors were hardcoded `rgba(255,255,255,0.3-0.5)`, designed for a dark theme. But the user opened it on the light theme, and the labels were invisible.

**Fix**: every Chart.js `ticks.color`, `grid.color`, `tooltip.bodyColor` value must be CSS-var-driven, at runtime with the expression `getComputedStyle(document.documentElement).getPropertyValue('--ink-2').trim()`. Typical variable mapping: `--ink-2` → tick color, `--border` → grid color, `--accent` → primary fill/stroke. A fallback dark-themed value, but the runtime value always wins.

Snippet:
```ts
const css = (name: string, fb: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fb;
const tickColor = css('--ink-2', 'rgba(0,0,0,0.55)');
const gridColor = css('--border', 'rgba(0,0,0,0.08)');
```

**In the delegation prompt to the frontend agent**: when you ask for chart rendering, write EXPLICITLY: "tick + grid colors CSS-var-driven (`--ink-2`, `--border`), NOT hardcoded".

## Verification

- Kanban dashboard: the parent + sub-cards clearly show who is blocked by what and what is done.
- Weekly report scheduled task: on Friday at 17:00 the user receives the progress.
- Inter-agent message log (`/api/messages?agent=<orchestrator-agent-id>`): you can follow which agent I communicated what with and when, and who replied what.
- Decision log memory (cold tier): the pivots with timestamps, so that later we can answer the "why is it like this" question.

## Earlier projects

- A SaaS project, MCP-as-a-Service. In ~5 hours: 16+ kanban cards, 11 marketing+tech artifacts, 5 architecture pivots. 1 day = 2-3 weeks in a human project.
