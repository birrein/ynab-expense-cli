# ADR 0001: Keep Actual as a modular TypeScript package in the Go repository

**Status:** Accepted architectural direction; implementation deferred.

Keep the Go CLI and the Actual TypeScript engine in the same repository. The target location for the engine is `package/actual/`, organized by business capability with clean dependency boundaries.

> This ADR describes a future target, not the current directory layout or an instruction to start reorganizing code. Continue authorized work under [the current operational TypeScript plan](../../odd/tasks/actual-operational-typescript.md). This ADR does not expand that work's scope, authorize file moves or deletions, reopen accepted verification, or reset correction budgets.

## Context

The Go CLI is the product entry point and invokes the TypeScript engine for Actual operations. The current engine lives under `scripts/actual-runtime/`, alongside legacy operational scripts. Its global `domain/`, `application/` and `adapters/` directories separate layers but scatter related capabilities across the tree.

The active refactoring still has functional scope decisions, migrations and planned deletions pending. Moving files at the same time would mix behavior changes with changes to import resolution, launch paths and test isolation. Existing fixtures and the Go launcher depend on current paths; the scheduled backup path also requires separate operational coordination.

The number of files alone is not a reason to merge modules or introduce abstractions. The goal is cohesive capabilities, explicit dependencies and a clear boundary between application code and auxiliary scripts.

## Decision

### One product, one repository

- Keep Go as the user-facing CLI entry point.
- Keep Actual as an internal TypeScript package in this repository, not a separately published application or repository.
- Give the TypeScript package its own dependency manifest, compiler configuration and tests without introducing a new framework, build step or package manager as part of this decision.
- Keep `scripts/` for auxiliary or explicitly retained historical tools, not as the permanent home of the operational engine.

### Target structure

```text
cmd/                          # Go executable entry points
internal/cli/                 # Go commands and engine invocation
package/actual/
  package.json
  tsconfig.json
  src/
    modules/
      daily/
      cashflow/
        domain/
        application/
      transfers/
        domain/
        application/
      installments/
      debt-reminders/
      backup/
    infrastructure/
      actual-sdk/
      persistence/
      locking/
    interfaces/
      cli/
    bootstrap.ts
```

The capability names are a starting map, not a requirement to move every current file one-to-one. Add internal `domain/` and `application/` directories only where they clarify a module; do not create empty layers or one package per operation. Keep unit tests close to the code they exercise and integration fixtures within the TypeScript package.

### Dependency rules for the future implementation

| Area | Responsibility and dependencies |
| --- | --- |
| Module domain | Business rules and policy; no SDK, filesystem, credentials, CLI or infrastructure dependencies. |
| Module application | Use cases and the ports they need; depends on domain and explicit contracts, not concrete SDK or storage implementations. |
| Infrastructure | Implements application ports using Actual SDK, persistence and locking mechanisms; does not own business decisions. |
| CLI interface | Parses the engine invocation, calls use cases and presents results; does not implement financial policy. |
| Composition (`bootstrap.ts`) | Wires concrete adapters to use cases; keeps construction separate from business behavior. |

Modules must not reach into one another's internal implementations. Necessary collaboration uses explicit public contracts; shared code is extracted only for demonstrated consumers, not accumulated in an unrestricted `shared/` directory.

### Go–TypeScript boundary

Go invokes the engine through a defined execution interface: arguments, any supported input, stdout, stderr and exit status. Go must not depend on TypeScript module internals. Moving the engine must preserve the existing user-facing CLI and operational behavior; this ADR does not introduce a new protocol or deployment model.

## Implementation timing and activation

1. Continue the active functional refactoring and resolve which operations are retained or deleted under its existing authorizations. Do not move tools selected for deletion merely to reorganize them first.
2. After the retained functional scope is stable, explicitly authorize and plan a separate structural phase for modular organization and relocation. Acceptance of this ADR alone does not activate that phase.
3. Separate structural work units from behavior changes. Update imports, Go launcher paths, SDK resolution, fixture preparation, test discovery and type-check coverage together where necessary. Coordinate the scheduled backup path before removing its consumed entry point.
4. Verify the resulting paths and boundaries with isolated checks. Prior accepted behavior evidence remains historical evidence, not proof of the new layout; do not reopen completed migrations or reset their budgets.

Do not add target-layout mandates to `AGENTS.md` during the current phase. If agent guidance is introduced before activation, it must explicitly distinguish this deferred target from current authorized work and prohibit advancing the relocation on its own. Future guidance can activate the structural rules when that phase is authorized.

## Alternatives considered

| Alternative | Reason not selected |
| --- | --- |
| Keep the engine permanently in `scripts/` | Does not distinguish application source from auxiliary tooling. |
| Use `apps/actual/` | Suggests an independently operated application, whereas Actual currently serves the Go CLI. |
| Split into a separate repository | Adds versioning, distribution and compatibility coordination without an established independent consumer or lifecycle. |
| Keep only global layer directories | Preserves technical grouping but leaves related capabilities dispersed. |
| Move everything immediately | Mixes unresolved behavior scope with structural changes and can relocate code already selected for deletion. |

## Consequences and reconsideration

The package gains an explicit boundary and cohesive feature modules while remaining part of one product. The later move still requires coordinated changes to launchers, imports and tests; directory names alone do not establish clean architecture.

Reconsider repository separation if Actual gains independent consumers, independent installation/versioning needs, or a distinct ownership and release lifecycle. Those conditions are not assumed by this decision.
