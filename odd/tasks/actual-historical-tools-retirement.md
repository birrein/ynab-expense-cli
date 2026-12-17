# Actual historical tools: retirement closeout
Historical retirement and reminder import cleanup. No production data, credentials, automation or harness changes.
Delivery: local reviewable work units; no push or PR. Deletions dominate the historical slice; keep dispatch, retained guards and public regression checks together.

## Specs

1. **S1** — “ok, mejor eliminemoslo y todo lo que quedó pendiente para dar por cerrada la refactorización de esta etapa.”
2. **S2** — “Retirar también el archivo de compatibilidad” — “Quitar solo el .mjs de dos líneas y verificar que el CLI de recordatorios siga funcionando.”

## Tasks

- [x] T1 / S1 / worker + parent integration + independent verification / `123b8d7` (independent verification passed) — Retire the seven explicitly scoped historical routes H31, H33–H38, their unused implementations and their dedicated tests. Risk: item 3 (shared dispatch and historical conflict guards used by retained flows). Check the public CLI rejects retired inputs without side effects and retained commands preserve their observable contract. See the inventory for human-facing status; keep historical records intact.
- [x] T2 / S2 / inline / `c03a62c` — Removed the old reminder import bridge only; the absence test went RED before removal, then 16 focused tests passed, including reminder CLI plan/apply/retry.
- [x] T3 / S1–S2 / inline / closeout documentation slice — Reconciled the decision table and plan after verification. The previous incomplete migration attempts are historical, not passed; the scoped retirement closes this stage.

## Log

- L1 — “ok, mejor eliminemoslo y todo lo que quedó pendiente para dar por cerrada la refactorización de esta etapa.”
- L2 — User selected “Retirar también el archivo de compatibilidad” after the scope was explained: “Además de retirar H31 y H33–H38, ¿retiramos la ruta de importación vieja de recordatorios? La función de recordatorios se conserva en ambas opciones.”
- L3 — Historical slice `123b8d7` removes 21 files, seven dispatch arms, and the corresponding runbook procedures. The changed-line count exceeds the advisory slice size because it includes the retired implementations and tests; the public rejection, retained guards and docs stay together. Baseline RED: seven route cases / 14 CLI rejections did not match. Candidate: 138 tests passed, typecheck passed, and eight retained CLI invocations matched baseline stdout, stderr and exit status. Independent verification launched against the committed slice.
- L4 — Reminder compatibility slice `c03a62c`: genuine absence RED, then 16 focused tests passed. The old URL is absent and still denied in the offline fixture. No product reminder code changed.
- L5 — The first independent check confirmed the structural retirement; runtime probes were blocked by an unrelated protected change in `transaction-notes-policy.ts`. One recovery was launched against a clean detached worktree of the exact historical slice, without reverting the protected file.
- L6 — Full committed-candidate Node suite: 198 test files, 1,574 tests passed, none skipped or failed (about 92 seconds), plus project TypeScript check. The H31 handoff and retired-operation OpenSpec files are kept as historical reference, not active instructions.
- L7 — Independent runtime verification passed from clean commit `123b8d7`: 138 tests, 0 failed, 0 skipped. All 14 public plan/apply invocations for the retired keys returned the exact diagnostic, byte-identical synthetic state, and no SDK, credentials, network, or financial calls. T5/T6 close for this stage; Go code, production data, reminder behavior, and unrelated local edits were not changed.
