# Implement categorized split resolution for Actual transactions
Objective: implement the authorized categorized-split change on branch `fix/actual-categorized-split` from `bde48d4`.
Delivery: ask on risk; 360 authored changed lines; Node 24.22.3 runner.

## Specs

1. **S1** — “haz los ajustes necesarios para que podamos commitear y pusherar este cambio”
2. **S2** — “Exige indicar la categoría original y dividir el cargo en dos partidas, una de ellas en esa misma categoría. También impide que una resolución cree un gasto nuevo si no encuentra el movimiento por su fuente.”

## Tasks

- [x] T1 / S1-S2 / gentle-ai-worker + independent verifier / `b5c958d` — Implement categorized split resolution and its regression checks; preserve the existing compatible resolution behavior and document the new workflow. Risk: item 1 (existing financial data rewrite).

## Log

- L1 — “haz los ajustes necesarios para que podamos commitear y pusherar este cambio”
- L2 — Acceptance and technical evidence: categorized split keeps the original ID, amount, balance, category part, and exact source/merchant; reject malformed note, stale identity, or linked refund before write; verify complete fresh parent/child structure and unrelated state before ledger; preserve prior compatible resolution behavior and document the new workflow. Exercise all checks via isolated synthetic regressions. Live Actual/Gmail and publication are out of scope. No personal or actual transaction data.
- L3 — `b5c958d` (`fix(actual): verify categorized expense splits`): original-candidate and preservation-behavior tests observed RED; final focused tests 53/53, TypeScript and diff green, unchanged baseline 30/30. Independent final check: 9/9 blocker comparisons and 1/1 actual offline SDK 26.10.0 simple-to-split, same ID and balance with close/reload. S1/S2 met. No live Actual/Gmail check or publication. Post-sync mismatch recovery remains documented; no automatic rollback.
