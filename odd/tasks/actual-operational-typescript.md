# Actual operational TypeScript migration
Objective: migrate cuts 1 and 2 and retain and migrate backup in the current checkout. Branch: refactor/actual-operational-typescript (from 0ed13be).
Delivery: ask-on-risk; forecast well over 400 authored lines; chain: stacked-to-main. Runners: Node 24.22.3 node --test, tsc --noEmit, go test ./....

## Specs

1. **S1 — Daily workflow.** “para esta pasada entonces refactoricemos los cortes 1 y 2.” Migrate the daily policy and orchestration to native ESM TypeScript with application use cases, pure policy, and I/O adapters. Preserve CLI arguments, stdout, stderr, exit codes, lock and lease timing, atomic state replacement, cleanup, and migration guards. Prove parity with isolated state and differential CLI runs.
2. **S2 — Financial operations.** “refactoricemos los cortes 1 y 2.” Migrate the in-scope financial operation families, their tests, and their callers; preserve plans, write ordering and verification using offline fixtures. No live Actual runs and no build or permanent .mjs bridge for the scoped code.
3. **S3 — Exclusions and checkout.** “el 3 después verificamos si esas herramientas ya no se usan y se podrían eliminar, ya que lo de Financisto fue para una migración/reconciliación inicial”. Migrate the debt-reminder implementation under S7. Additional cut 3 changes are limited to S5–S6. Do not remove historical tools on an assumption. “no hagas worktree, sigue desde el directorio actual” applies to all implementation.

4. **S4 — Cut 3 inventory only.** “también quiero inventariar las utilidades y herramientas del corte 3 ahora”. Record entry points, observed consumers, and unknowns without executing the tools. S5–S6 specify follow-on changes.

5. **S5 — Retain and migrate backup.** “para corte 3 conservar y migrar a la nueva arquitectura el script de backup.” Migrate the backup use case and adapters to native TypeScript; preserve CLI and backup semantics, shared locking, exclusive destination creation, and the existing schedule. Verify with isolated fixtures; coordinate the active LaunchAgent entry separately before removing the old path.
6. **S6 — Retire identified Financisto scripts.** “eliminar” (pilot verifier) and “scripts/financisto-actual-import.mjs este lo eliminamos”. Retire the verifier and importer with its dedicated test. Also retire the pilot setup tool and transfer review: “si, eliminemos estos entonces”. Remove all four entry points and the dedicated importer test together; leave previous migration artifacts and budgets intact.

7. **S7 — Migrate debt reminders.** “este entonces hay que incluirlo en la refactorización”. Preserve the daily dispatch, non-posting schedules, lease checks, audit trail and idempotency. Prove parity offline.

### Cut map

| Cut | Scope | This pass |
|---|---|---|
| 1 | Daily command lifecycle, shared policy, and adapter boundaries. | Implement in T1–T2. |
| 2 | Financial operations invoked by the daily workflow and their contract tests, including debt reminders. | Implement in T3–T5; migrate debt reminders in T10; verify cuts 1–2 in T6. |
| 3 | Backup, debt reminders, and Financisto migration/reconciliation tooling. | T7 inventory complete; T8 backup migration; T9 scoped Financisto retirement. |

### Cut 3 inventory

| Tracked script | Evidence and disposition |
|---|---|
| `scripts/actual-backup.mjs` (+ test) | Local `cl.birrein.actual-backup` LaunchAgent plist points to this script; the runbook documents the scheduled job. Retain and migrate (T8); loaded state and last successful run were not checked. |
| `scripts/actual-debt-reminders.mjs` (+ test) | The daily dispatcher imports it for `debtReminderSeries`; it imports `BUDGETS` from the daily policy. Retain and migrate with the daily workflow (T10). |
| `scripts/financisto-actual-import.mjs` (+ test) | CSV importer and shared parsing/planning code consumed by the pilot verifier and transfer review. Retired with its consumers (T9). |
| `scripts/actual-prepare-financisto-pilot.mjs` | Creates or reuses isolated CLP/USD pilot budgets from the originals, exports backups, and removes rules from the copies. Retired (T9); no tracked caller was found. |
| `scripts/actual-verify-financisto-pilot.mjs` | Pilot verifier; retired with the CSV importer (T9). |
| `scripts/financisto-transfer-review.mjs` | Pairs incoming/outgoing rows from the historical CSV, flags exceptions, and writes a local JSON report. Retired with the CSV importer (T9). |

## Tasks

- [ ] T1 / S1, S3 / inline + independent verification (risk 4: run lock and lease) — extract the shared window policy and begin-run use case with state and clock adapters; prove parity at the real CLI.
- [ ] T2 / S1 / inline + independent verification (risks 3 and 4) — migrate remaining daily lifecycle and separate plan/apply/remove boundaries without changing command contracts.
- [ ] T3 / S2 / inline initially, reassess disjoint units / cashflow, categories, statements and refunds; preserve plan and write contracts.
- [ ] T4 / S2 / inline initially, reassess disjoint units / transfers, debt and refinancing; preserve links and write order.
- [x] T5 / S2, S13–S15 / historical scope closed — Earlier completed dispositions stand. H31 and H33–H38 were retired, not migrated, in `123b8d7`. See the [retirement closeout](actual-historical-tools-retirement.md) for verification and evidence.
- [x] T6 / S1–S3, S5, S7, S10–S12 / stage closeout — Final historical retirements and removal of the unused reminder reexport (`c03a62c`) verified. The TypeScript reminder feature, prior closed exceptions, and historical audit protections remain. This does not claim removal of unrelated legacy code.

- [x] T7 / S4 / inline / tracked inventory, CodeGraph and caller references, local backup plist readback; no tools executed.

- [ ] T8 / S5 / inline + independent verification (risks 3, 4, and 5) / migrate backup with isolated parity checks; operational path cutover pending separate coordination.
- [ ] T9 / S6 / inline / retire importer, verifier, pilot setup, transfer review, and dedicated importer test as one unit.

- [ ] T10 / S7 / inline + independent verification (risk 1: persisted schedules and audit state) / migrate debt reminder classification and orchestration with isolated fixtures.

## Log

- L1 — “ok, sigamos con ODD, para esta pasada entonces refactoricemos los cortes 1 y 2. el 3 después verificamos si esas herramientas ya no se usan y se podrían eliminar, ya que lo de Financisto fue para una migración/reconciliación inicial”
- L2 — “no hagas worktree, sigue desde el directorio actual, y limpie el proyecto, ahora la instalación de gentle-ai/ODD está de forma global”
- The checkout is clean before the logbook. Global RDD is enabled, with no clone override. The prior migration is on main and the checked-out scripts/internal tree matches local main. No scheduler change, push, PR, or merge is authorized.
- CodeGraph confirmed both status and the legacy daily handlers call nextWindows; T1 must keep a single implementation. Capture the baseline before any source write. Delivery exceeds the review budget.
- L3 — “si, usemos stacked-to-main, pero revisando el plan veo uqe habla de los cortes 1 y 2, pero dónde está documentado eso? seria idea que quede en el mismo archivo o no? ya que también quiero inventariar las utilidades y herramientas del corte 3 ahora”
- Delivery choice: stacked-to-main. Each slice must pass parity checks before delivery; publication is not authorized. No commits or PR boundaries exist yet.
- L4 — “para corte 3 conservar y migrar a la nueva arquitectura el script de backup.” “revisemos el scripts/actual-debt-reminders.mjs, para qué se usa?” “scripts/financisto-actual-import.mjs este lo eliminamos”. Annotations: “qué utilidad tiene esto?” (pilot setup); “eliminar” (pilot verifier); “para qué es este?” (transfer review).
- Static references confirm transfer review imports `parseFinancistoCsv` and `parseFinancistoAmount` from the importer. Do not delete the importer until transfer review is retired or its parser dependency is preserved. No scripts were executed.

- L5 — “si, eliminemos estos entonces” (pilot setup and transfer review); “este entonces hay que incluirlo en la refactorización” (debt reminders). The Financisto dependency group was removed from the current checkout; no tracked live consumers remained in the index.
