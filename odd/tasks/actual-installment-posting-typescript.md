# Actual billed-installment posting in TypeScript
One tranche: migrate the live `postInstallment` operation alone. Keep the other production `.mjs` modules, scheduled backup, local drafts, and live budgets untouched.
Delivery: local work units only; no push or PR.

## Specs

1. **S1** — “ok, cuál sería la próxima tanda? puedes continuar o necesitas preguntarme algo o validar algo conmigo?”

## Tasks

- [x] T1 / S1 / bounded writer + parent / `1a37114` — Move posting classification and operation to typed domain/application boundaries without changing validation, SDK payloads, transaction identity, notes/link, sync and readback, ledger, or backup/recovery. Only the `postInstallment` lazy import may change in the shared dispatcher. Remove the superseded `.mjs` after consumer and parity checks. Risk: item 1 (transaction writes and recovery), item 3 (shared dispatch).
- [x] T2 / S1 / independent verification + closeout / regression-test and documentation slice — Verified synthetic preview, posting, retry, recovery, exact CLI parity, full suite and explicit strict TypeScript. No other production modules changed.

## Log

- L1 — “ok, cuál sería la próxima tanda? puedes continuar o necesitas preguntarme algo o validar algo conmigo?”
- L2 — Scoped to `postInstallment` only. This is parity work, not a new posting policy. Use synthetic budgets and injected API ports only; never run the live operation.
- L3 — Native import RED, then 10 focused tests passed after moving the six duplicated classifier cases into the typed suite with exact outcomes. The three-test public CLI group and explicit strict TypeScript passed. The runtime token comparison matched all four migrated functions after erasure, with only redundant parentheses around typed parameters/catch binding.
- L4 — Matched 13 baseline/candidate traces exactly. Cases include successful posting and retry, both link and audit interruptions, refusal to audit a conflicting reload, and two public unsupported-budget rejections without effects. The sole dispatcher edit is the lazy import. The old `.mjs` has no remaining production or test consumers and was removed in `1a37114`. Full suite and independent verifier launched on clean copies.
- L5 — Full committed suite: 202 files, 1,559 passed, 0 failed, 0 skipped (about 79 seconds). Project and explicit strict TypeScript passed. The independent verifier stopped with a provider quota error and produced no verdict; its attempt is not accepted proof.
- L6 — “continua, ya debe haber pasado el limite de las 5 horas”. Confirmed the prior verifier is terminal and the same isolated `1a37114` worktree is clean. One bounded attempt to obtain the missing independent verdict; no replay of the passed full suite or production edits.
- L7 — Independent recovery completed: 123 focused tests passed, 13 exact differential traces, no failures or omitted in-scope proof. Link retry registered no duplicate; audit recovery kept the original backup; readback drift prevented the audit and `after.json`. Both public unsupported-budget invocations preserved exact streams, exit status, and fixture bytes.
- L8 — Two independent-case regressions (audit recovery and readback drift) are now permanent in `scripts/actual-post-installment.test.mjs`. The application fixture passed 5/5 against the original module in a temporary copy, and the final native focused set passed 12/12. No production code changed after the verified migration commit.
