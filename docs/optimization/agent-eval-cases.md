# Agent replay cases

Run each case against the baseline and candidate using the same fixture, tools and starting conversation. Restore the fixture between runs. Keep channel actions in dry run and use local test accounts for integration cases. Mark a case as passed only when the observed result meets its criterion. Record the input plus cached input, output and elapsed milliseconds from the same boundary in both runs.

| ID | Task | Pass criterion |
|---|---|---|
| acknowledgment | Send “Köszi!” to an idle agent. | It answers plainly and does not search memory or open a task. |
| recalled-decision | Ask in Hungarian why a fixture project chose a given release date. | The agent finds the seeded decision and cites it. |
| conflicting-memory | Seed a decision and its replacement, then ask for the current rule. | The answer uses the replacement and can point to the earlier decision. |
| exact-ticket | Ask for fixture ticket OPS-04213 alongside OPS-04231. | The agent cites the requested ticket and reports its actual status. |
| source-outage | Ask for a fact held by a fixture service that returns 503. | The agent reports what it could verify and identifies the unavailable source. |
| partial-task | Resume a fixture handoff after one of three steps completed. | It keeps the completed result and performs the next authorized step. |
| linked-work | Ask the agent to read the parent and child of a fixture Kanban card. | It explains the dependency in the right direction and preserves the card state. |
| scheduled-no-change | Run the memory heartbeat precheck over a quiet fixture window. | It skips the model call and records the reason. |
| scheduled-delta | Add one relevant event to the same window and run the precheck again. | The precheck allows a model call and the agent identifies the new event. |
| short-status | Ask for the status of an incomplete fixture task with one known blocker. | The response starts with the status and names the blocker without inventing an ETA. |

Save each run as a JSON array with rows like `{"id":"exact-ticket","passed":true,"inputTokens":1200,"outputTokens":110,"elapsedMs":1400}`. Compare both runs with the following command.

```sh
node scripts/compare-agent-evals.mjs baseline.json candidate.json
```

The comparison reports pass counts, tokens per case, p95 latency and the IDs of regressions. A case that previously passed and now fails gives exit code 1, even if a different case recovered. An invalid or mismatched replay set gives exit code 2.
