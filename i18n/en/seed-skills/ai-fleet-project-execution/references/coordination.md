# Coordination in detail

## When to use

The user hands over a project with the instruction "take it through as a team, on your own". Triggers:
- "I'm leaving it to you, get it done"
- "Keep giving the agents tasks", 
- "I don't want to interfere, I only want the weekly report"

## KANBAN-FIRST workflow (MANDATORY default)

Every project and subtask MUST be managed through a kanban card. Ad-hoc delegation by inter-agent message only is for EMERGENCIES only (e.g. a broken-prod fix, time-critical pairing). Everything else:

1. **Subtask → new card**: with the project field, the assignee field (backend dev / marketing / video agent / etc.), priority + status='planned' or 'in_progress'.
2. **Delegation → inter-agent message + kanban reference**: refer to the card ID in the message (`See kanban card XXXX, status=in_progress`). The agent reports back on the card as well (writes a comment into the `kanban_comments` table).
3. **Sub-agent obligation**: built into the agent's CLAUDE.md, it MUST update the STATUS on every task (planned → in_progress → waiting/done). Not just an inter-agent reply.
4. **Orchestrator audit every 3-4 hours**: a scheduled task that, every 3 hours:
   - Cleans up done cards older than 7 days (archive)
   - Chases stuck tasks (>24h in_progress with no movement) with the assignee by inter-agent message
   - Flags new undelegated/unassigned cards to the orchestrator
5. **Weekly report**: the orchestrator summarizes the board state for the user on Telegram (every Friday).
6. **Meta-tasks do NOT go on the kanban**: anything that is a continuous monitor / scheduled task / permanent `/loop` cycle (e.g. "GitHub PR monitor", "Morning kickoff") must not be a kanban card, because the kanban audit will flag it as stuck. Keep these in a `~/.claude/scheduled-tasks/<name>/` folder or in `~/.claude/scheduled-tasks.json`. (Based on sub-agent feedback: PR watching is handled by its scheduled task, not by a kanban card.)

## Procedure

### 1. Kickoff (~30 min)

1. **Kanban parent card**: create one large hierarchy-tree parent card for the project. Description: scope, goals, rules.

2. **Sub-cards**: break the project into a per-agent sub-task list. Convention: `<projekt>m###` (orchestrator marketing coordination / DNS / weekly report), `<projekt>s###` (backend dev), `<projekt>n###` (urgent crash targets), etc. Every sub-card: assignee, priority, description, sort_order.

3. **Inter-agent kickoff**: send a detailed task list to the agents by inter-agent message. Separately for the marketing agent (business/marketing) and the backend dev agent (technical/development). Brief both sides, and warn them that there is NO auto-pull (they only work when you ping them).

4. **Weekly report scheduled task**: create `~/.claude/scheduled-tasks/<projekt>-weekly-report.md` with a cron-based report sender. Friday 17:00, kanban status + agent progress.

5. **HOT memory**: save the current state of the project (parent + sub-card IDs, scope, deadlines).

### 2. Ongoing coordination

- **Inter-agent msg = task delegation**, **kanban = state tracking**. Neither works without the other.
- **On every agent report**: 1) update the kanban card (status, comment), 2) inter-agent acknowledgement + next task, 3) Telegram update to the user ONLY if a decision is needed from them or it is an important milestone.
- **Parallel tasks**: if an agent has no blocked task, do NOT wait; give it a proactive "if you are bored" task (competitor analysis, README docs, etc.).
- **Brief revisions**: every review of yours must be concrete (a 1, 2, 3 point list of what to change). No general remarks ("I don't like it"); give concrete string replacements.

### 3. Handling stack pivots

The user often pivots the architecture based on an idea that comes up along the way. When reacting to pivots:

1. **Kanban update**: pivot info in a comment on the parent + affected sub-cards (what we switched to and why).
2. **Inter-agent msg**: re-brief the agents with the changed scope. Do NOT throw away work done BEFORE the pivot; port / reuse as much as possible (90% of the code usually survives).
3. **Decision log memory** (cold tier): record the pivots with timestamps.
4. **Time estimates**: do not estimate in human hours (the user explicitly corrected this). AI pace is ~5-10x faster than a human developer. 8 hours of work = 1 hour at AI-fleet pace.

### 4. Handling deploy blockers

The fleet cannot register Cloudflare/Netlify/Stripe accounts, because:
- computer-use Chrome tier=read (clicking blocked)
- There is usually no claude-in-chrome MCP
- Account creation is not supported through an API

So deploy blockers always wait on the user. Mitigation:
- **Bundle the requests into one Telegram msg** (CF token + Account ID + Netlify connect + DNS CNAME = one message; the user does it in 5-10 minutes).
- **Consider simplifying the stack**: if the architecture can be reduced to Supabase-only (Edge Functions = equivalent of a Worker proxy for an MVP), drop Cloudflare entirely. One vendor = one deploy blocker.
