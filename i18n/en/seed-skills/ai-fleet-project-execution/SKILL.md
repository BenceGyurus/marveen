---
name: ai-fleet-project-execution
description: AI fleet project execution (orchestrator=PM, marketing agent, backend dev agent, video agent). Fast-iteration architecture pivots and inter-agent task delegation across multi-hour sessions. Use when a user assigns a multi-agent project with "take it as a team" instruction.
---

# AI Fleet Project Execution

## Kickoff

Use this skill when the owner hands a project to the fleet to run independently. Put the goal, constraints and acceptance criteria on a parent Kanban card. Give each independent task a card, assignee and status. In the delegation message, name the card, expected result and verification.

## Coordination

- Give each agent a clear editing area. For dependencies, say what the agent needs from others and what they can do while waiting.
- Record status on the card. A status message needs only the finished step or the specific blocker. Send another task when there is a concrete next step to start.
- When the architecture changes, update the cards, stop work that no longer applies, and keep reusable work. Record the decision and its reason.
- When an external decision or access is missing, name what is blocked and continue independent work.

## Completion

Verify the combined code through its normal entry points. Tell the owner what shipped, what you checked and what remains blocked. Use schedules for recurring monitoring.

## References

- Detailed planning, delegation and architecture changes → [coordination](references/coordination.md)
- Recurring failures and recovery → [past incidents](references/incidents.md). Search for the symptom and read the matching entry.
- Backend and frontend handoffs, Chart.js and verification → [verification](references/verification.md)
