# Actual TypeScript compatibility-module cleanup
Only the first batch: ten non-test `.mjs` compatibility or test-only modules, not the nine active JavaScript modules.
Delivery: local reviewable commits only; preserve test coverage and the existing working tree. No automation, production finance, deployment, or old verifier work.

## Specs

1. **S1** — “pta si, quiero que todo quede en typescript, ayúdame con esos 19 scripts si son realmente útiles para migrarlos, si no, los eliminamos”.
2. **S2** — “Solo la primera tanda” — “Recomendado para avanzar rápido: retirar hasta 10 archivos sin uso de producción en el repo, conservando sus pruebas útiles.”

## Tasks

- [x] T1 / S1–S2 / worker preparation + parent / compatibility retirement work-unit commit — Retarget the affected tests to the existing TypeScript implementations while keeping actual behavioral assertions. Remove only facade-identity assertions that become tautologies; don't replace a genuine oracle with an alias of the code under test. Retire the ten listed compatibility/test-only files when the affected suite proves there is no remaining dependence. If a file has distinct useful behavior not covered natively, retain it and report the exact blocker instead of broadening the batch.
- [x] T2 / S2 / inline / compatibility retirement work-unit commit — Verified 249 focused checks, ten absence cases, the full 1,544-test Node suite, and TypeScript. The nine active `.mjs` files and the previous historical dispositions were not changed.

## Log

- L1 — “pta si, quiero que todo quede en typescript, ayúdame con esos 19 scripts si son realmente útiles para migrarlos, si no, los eliminamos”.
- L2 — User chose “Solo la primera tanda”. Confirmed candidates under `scripts/`: `actual-historical-amount.mjs`, `actual-historical-income-date.mjs`, `actual-installment-date.mjs`, `actual-installment-lineage.mjs`, `actual-installment-series-date.mjs`, `actual-payment-transfer.mjs`, `actual-split-child-note.mjs`, `actual-transfer-date.mjs`, `actual-transfer-destination.mjs`, `actual-transfer-posting-dates.mjs`. Two had no tracked references; the other eight only had test references. Main CLI and backup stay out of scope.
- L3 — The absence contract produced ten expected REDs, then ten GREENs after exact deletion. Nineteen test files now call the existing TypeScript directly. Kept the six exact split-child rejection and precedence cases using baseline-derived literal expectations, as well as five complete historical-amount classifier error cases. Removed tests that only compared a reexport to the same implementation. No production implementation, pending-audit guard, or one of the nine active `.mjs` files was altered. The final combined focused and full test runs used an isolated snapshot without unrelated local changes.
- L4 — Final verification: 249 focused and 1,544 full-suite checks passed, with zero failures or skips; TypeScript and scoped whitespace checks passed. The suite has fewer entries because duplicate runs against legacy reexports were removed. No other compatibility or runtime paths were changed.
