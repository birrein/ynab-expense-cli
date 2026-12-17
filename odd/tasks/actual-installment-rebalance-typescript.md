# Actual installment rebalance in TypeScript
One scoped tranche: migrate the live `seriesRebalance` operation, not billed-installment posting or any other active JavaScript module.
Delivery: local reviewable work-unit commit. No push, production Actual, scheduled config, or historical-verifier changes.

## Specs

1. **S1** — “ok, continua entonces con otra tanda, si tienes dudas me las preguntas”

## Tasks

- [x] T1 / S1 / bounded writer + parent / `b49241b` — Migrate `classifyRebalance` to a TypeScript domain policy and `rebalanceSeries` to a typed application boundary. Preserve CLI inputs/outcomes, evidence, validation/order, schedules, rules, totals, operation ordering, exact recovery, backup/audit and unrelated records. Wire only `seriesRebalance` and retire `actual-rebalance-series.mjs` after checks. Risk: item 1 (financial schedule and rule mutation) and item 3 (shared CLI dispatch).
- [x] T2 / S1 / independent verification + closeout / regression-test and documentation slice — Verified native and original behavior on synthetic snapshots, exact public CLI parity, the full suite, and explicit strict TypeScript. Preserved the independent regression tests; other `.mjs` files remain out of scope.

## Log

- L1 — “ok, continua entonces con otra tanda, si tienes dudas me las preguntas”
- L2 — Continue only the installment rounding rebalance operation (`seriesRebalance`); leave `postInstallment`, other runtime `.mjs` files, and backup scheduling unchanged.
- L3 — Native policy import RED, then seven focused tests and the three-test CLI group passed. Explicit strict check initially exposed an inferred source record type; the directly typed ledger/record, API port and snapshot fix passed the same check. The first static token check flagged parentheses retained by erasing the narrow `catch` cast; the constrained follow-up proved this was the only token difference between the two legacy functions and their native counterparts after type erasure.
- L4 — All 11 baseline/candidate synthetic cases matched exactly: six policy cases, preview/apply/interruption plus exact matching-backup recovery with full effect traces and artifact contents, and public plan/apply invalid-budget cases. The dispatcher change is only the `seriesRebalance` import. The superseded `.mjs` was removed in `b49241b` with no remaining consumers. Full suite and independent verification launched from clean copies.
- L5 — Full suite on committed `b49241b`: 200 test files, 1,550 passed, 0 failed, 0 skipped (around 74 seconds). Project and explicit strict TypeScript checks both passed.
- L6 — Independent verification of `b49241b`: 117 focused tests and ten baseline/candidate probes passed, including competing validation, exact write order, unchanged totals and unrelated records, partial-write recovery, and refusing to save an audit on a conflicting reload. The first scratch cwd and two incomplete assertion-diff expectations were corrected before the passing runs; no product changes were needed.
- L7 — Preserved the five independently tested invariant probes as `scripts/actual-runtime/application/installment-rebalance-invariants.test.mjs`; all five were rerun with the seven existing focused tests (12 passed). No application code changed after the full suite and independent verification.
