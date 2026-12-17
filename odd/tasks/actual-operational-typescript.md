# Actual operational TypeScript — closeout summary

This is a concise, reviewable checkpoint for the versioned tracker. It preserves the architectural outcome and the limits of the recorded evidence. Detailed working history is maintained locally outside Git.

## Final state

The operational TypeScript cutover is recorded as the completed direction for the scoped runtime, while historical routes explicitly marked for retirement were removed rather than represented as migrations. The closing changes retained in the current branch include:

- `463231a` — recorded final TypeScript verification in `odd/tasks/actual-runtime-final-typescript.md` (the closeout checklist covers T1–T7).
- `a189491` — nearby expense matches are reported without blocking.
- `ee89fcb` — retired the backup compatibility launcher.
- `a56cebb` — separated local rules from the reconciliation runbook.
- `6d07732` — allows repeated provenance lines in transaction notes.

`123b8d7` retired seven historical operations. H31 was retired, and its synthetic plan/apply rejection is confirmed by the retirement test introduced in that commit; this does **not** constitute migration verification.

## Verification and limits

- The committed closeout record is `odd/tasks/actual-runtime-final-typescript.md`; it marks T1–T7 complete and is the cited record of final TypeScript verification.
- The relevant retirement evidence is the test change in `scripts/actual-operational-retirement.test.mjs` at `123b8d7`.
- These records establish only the checks they document. They do not establish live Actual verification; no live Actual operation is claimed here.
- The historical tracker is an activity log, not proof that every original task completed; this summary does not infer completion for other old tasks.

## Deferred architecture

The accepted but deferred reorganization is documented in [ADR 0001](../../docs/adr/0001-actual-module-boundary.md): keep the Go CLI and Actual TypeScript engine in this repository, with the engine targeting `package/actual/`, organized by business capability with clean dependency boundaries. Implementation remains deferred.
