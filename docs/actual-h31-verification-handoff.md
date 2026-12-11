# H31 verification handoff (historical)

> H31 was retired in `123b8d7`, not verified as a migration. Do not resume this handoff. The prior findings and evidence below are kept for the record.

**T44 / H31 is deferred until after T45–T50 at the user's request.**
Do not change its temporary verification machinery now. Continue at T45 / H33,
keep T48 before T49, and return to H31 last. Global T6 remains a separate decision.

## Current status

| Area | Observed result |
|---|---|
| Native duplicate-expense candidate | Local checkpoint `c224fc7d324af3fdd1967d8752f97750f65dee5b`, not delivery |
| Original comparison baseline | `6e319c7bb02230941cf70093e44952cfb4279e72` |
| Accepted local source checks | 1,632 root tests; focused, strict, assertion-source and seam checks passed before the checkpoint |
| Temporary preservation guard | Passed: 1,277 tracked frames, 184 selected SDK files, 13,517 containing-tree entries including five symlinks |
| Temporary confinement readiness | Passed: six rejected and six accepted owned-root attempts |
| Original-error capture control | Passed: ten assertions; expected failing control retained |
| Independent financial / public / shared CLI proof | **Not executed: zero subject, application, API or CLI calls** |
| Full financial PREP, manifests and parent ACK | **Incomplete / not issued** |
| T44 completion / legacy retirement | **Not complete / not authorized** |

The owner-table H31 execution status remains `Sin ejecutar`. Keep
`scripts/actual-duplicate-expense.mjs` and its original bytes/mode intact.
No live financial data or installed Gentle/Pi runtime was changed by these probes.

## The two remaining preparation defects

These defects are in task-owned temporary verification programs, not demonstrated
product defects. They were retained without repair after the final allowed batch.

### Fixture decoder

- Temporary file: `probes/proof-c5/direct-case.mjs:5–6`.
- The non-special initialization path attempts V8 deserialization before the
  application branch reads the same fixture as JSON. The application codec probe
  fixture is JSON; different fixture kinds must use their declared formats.
- Observed error: `Unable to deserialize cloned data due to invalid or unsupported version.`
- Reproducer: `probes/proof-c5/preparation-codec-regression.test.mjs`.
- Actual result: exit 1; one test, zero passed, one failed. This exercised fixture
  initialization only; no product subject entry point was imported or called.

### Test-reporter expectation

- The terminal driver asserts `probe.stdout.includes('# tests 1')`.
- Node 24 emitted the spec reporter, including `ℹ tests 1`, rather than that TAP
  line. The driver also exited 1; the original codec failure remains retained.
- Evidence: `meta/canary-c5/terminal-report.json`, `secondaryReporterFailure`, and
  `captures/c5-terminal-driver.stderr` inside the retained packet below.
- A future repair must make the declared reporter and its reader agree. Do not
  alter product stdout/stderr or weaken test expectations to hide failures.

## Evidence kept in this checkout

The latest complete terminal packet is under:

```text
local-notes/t44-h31-6e319c7/retention-h31-prep-partial-HEZBGo/
```

Its sibling `retention-h31-prep-partial-HEZBGo.parent-receipt.json` records the
whole-root copy and source-before/source-after/destination-after inventories.

| Evidence | Binding |
|---|---|
| Entire retained root | 3,367 files; 1,211 directories; zero links; 66,177,877 file bytes |
| Whole-root inventory SHA-256 | `a75e9e097f5524a0c2b30805862c1466b499ef4a6b69cfe715da40460b2ceef9` |
| New partial seal | `meta/canary-c5/partial-inventory.json` |
| Partial-seal SHA-256 | `83b21d79d53ab4e48a8b414075216f6d93a95d3e879610ab4e9b3b2ec9ba75dc` |
| Parent full readback disposition | `local-notes/t44-h31-6e319c7/canary-c5-terminal-partial-parent-disposition.json` |
| Closed correction counter | `local-notes/t44-h31-6e319c7/verification-counter.json` |
| Last task record before deferral | `odd/tasks/actual-operational-typescript.md`, T44, S24–S29, L305 |

The parent reread every retained byte/mode, verified the new UID-rich seal against
actual retained filesystem records, and checked primary source, SDK trees, index,
protected files and deliberate I03 absence before changing the task log.
This is **terminal-partial retention, not financial PREP acceptance**.

`local-notes/` is local ignored evidence, not a portable committed dependency.
Keep this packet in the checkout when handing the work to another session. Do not
edit the sealed copy, overwrite failed captures, or assume the original OS temp
root will survive. This document is the tracked resumption entry point.

## Limits and historical qualifications

- T44 temporary correction cycle: **five of five used; closed**. Source correction
  allowances and old unused conditional slots are also closed/nontransferable.
- Deferral, another session, another executor, or later task budgets do not reset
  these counters. No additional H31 repair is authorized by this handoff.
- The initial missing automatic diagnostic log remains historically unverified
  under S25. The C4 original triggering canary exception, which its error writer
  did not separately retain, remains historically unverified under S29.
- Neither qualification is a passed historical check or a waiver for future
  financial evidence, index modes, raw bytes or error capture.

## Checklist when H31 is explicitly resumed

- [ ] Finish the requested T45–T50 order first, with T48 before T49.
- [ ] Reconcile T44, the closed counter, current native authority and explicit
      human-controlled continuation scope; do not assume another repair allowance.
- [ ] Preserve all old evidence. Use fresh strictly bound phase metadata where
      permitted; the primary HEAD, index and task-document version may have changed.
- [ ] Correct only an authorized scope. Preserve fixture formats, reporter
      contracts, raw errors, all source/SDK guards and confinement boundaries.
- [ ] Complete original-derived policy/application/public/shared expected models,
      exact argv/env/cwd/effect/artifact manifests and full PREP seal.
- [ ] Parent retains and rereads **the entire PREP**, then issues an actual ACK
      before any financial subject execution.
- [ ] Capture actual primary/baseline/candidate SOURCE index buffers and modes
      before and after execution; prepared index copies are not substitutes.
- [ ] Retain and reread the entire RESULTS or actual terminal partial before
      claiming delivery or changing the owner-table execution status.
- [ ] Obtain separate guarded original-retirement authority if verification passes.

H31 audit and `verifiedAt` are saved **after readback**. Do not import H30's pending
reservation choreography. Application currency-first validation, pure policy
flag-first validation, public shared guards, exact financial graph/ledger/API
order, counters, errors and artifact bytes/modes remain unchanged requirements.
