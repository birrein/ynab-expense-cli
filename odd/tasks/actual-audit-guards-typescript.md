# Actual audit guards in TypeScript
Second scoped batch: migrate the two live safeguards left by the H36/H37 retirements. No changes to the other active JavaScript modules, backup, credentials, automation, or real budgets.
Delivery: local work-unit commit, no push or PR.

## Specs

1. **S1** — “ok, puedes continuar con otra tanda o necesitas algo de mi? aprovecha de preguntar si necesitas algo”

## Tasks

- [x] T1 / S1 / bounded worker + parent / `1abfad1` — Move `hasPendingPartialMigration` and `pendingPartialIncomeConflict` from two `.mjs` modules to a TypeScript domain module. Preserve predicate behavior (including error and short-circuit semantics), exact CLI results, and guard order. Remove the two superseded modules only after proving callers changed and both guards still work. Risk: item 3 (shared guard paths used by plan, apply, remove and adopt-budgets).
- [x] T2 / S1 / independent verification + closeout / this documentation slice — Verified exact public CLI parity on temporary state, project and explicit strict TypeScript, the full suite, and independent guard behavior. Preserved pre-existing local edits. No changes beyond this tranche.

## Log

- L1 — “ok, puedes continuar con otra tanda o necesitas algo de mi? aprovecha de preguntar si necesitas algo”
- L2 — Scoped to `scripts/actual-partial-account-migration.mjs` and `scripts/actual-partial-income-dedup.mjs`. Both operations are already retired; only their guards move. No path outside the repository needs changing.
- L3 — Test-first: missing-module RED, then both predicate tests passed. Focused suite: 150 tests passed. Project and explicit strict TypeScript checks passed. The dispatcher's only changes are the four import paths; both original modules had no remaining consumers before deletion. Five synthetic public CLI cases matched the retired-module baseline exactly on exit status, stdout and stderr; isolated state and fixture bytes remained unchanged.
- L4 — Both guards, their tests, and import rewiring were committed in `1abfad1`. The full suite and independent verification use clean copies of that commit, excluding pre-existing worktree modifications.
- L5 — Full Node suite on the committed candidate: 199 files, 1,546 passed, 0 failed, 0 skipped (about 75 seconds). The project and explicit strict TypeScript checks passed.
- L6 — Independent verification of `1abfad1`: 150 focused tests passed, 7 predicate and 6 CLI probes passed on both baseline and candidate, and the baseline income reservation test passed. Confirmed unchanged outcomes/error strings, predicate coercion and short-circuit behavior, and unchanged temporary state with no external calls. Seven non-test `.mjs` modules remain unchanged by this tranche.
