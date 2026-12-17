import assert from 'node:assert/strict';
import type { JsonFileReader } from './application/finish-run.ts';
import type { ExclusiveLock } from './application/begin-run.ts';

export const COMMAND_USAGE =
  'Commands: inventory, adopt-budgets --commit, snapshot --currency CLP|USD, status, begin-run, plan --file JSON, apply --file JSON --run-id ID --commit, remove --file JSON [--run-id ID --commit], finish-run --file JSON --run-id ID';

export type CommandHandler = (args: readonly string[]) => Promise<unknown>;
export type CommandHandlers = Readonly<Record<string, CommandHandler>>;

export interface FinancialCommandOperations {
  plan(args: readonly string[], candidate: unknown): Promise<unknown>;
  apply(args: readonly string[], candidate: unknown): Promise<unknown>;
  remove(args: readonly string[], candidate: unknown, commit: boolean): Promise<unknown>;
}

export interface FinancialCommandPorts {
  candidateReader: JsonFileReader;
  lock: ExclusiveLock;
  operations: FinancialCommandOperations;
}

function option(args: readonly string[], name: string): string | null | undefined {
  const index = args.indexOf(name);
  return index < 0 ? null : args[index + 1];
}

export function createFinancialCommandHandlers({ candidateReader, lock, operations }: FinancialCommandPorts): CommandHandlers {
  return {
    plan: async args => {
      const candidate = await candidateReader.read(option(args, '--file'));
      return operations.plan(args, candidate);
    },
    apply: async args => {
      const candidate = await candidateReader.read(option(args, '--file'));
      assert(args.includes('--commit'), '--commit required');
      return lock.runExclusive(() => operations.apply(args, candidate));
    },
    remove: async args => {
      const candidate = await candidateReader.read(option(args, '--file'));
      const commit = args.includes('--commit');
      if (commit) {
        assert(option(args, '--run-id'), '--run-id required');
        return lock.runExclusive(() => operations.remove(args, candidate, true));
      }
      return operations.remove(args, candidate, false);
    },
  };
}

export interface AdministrativeCommandOperations {
  inventory(args: readonly string[]): Promise<unknown>;
  snapshot(args: readonly string[], currency: string | null | undefined): Promise<unknown>;
  adoptBudgets(args: readonly string[]): Promise<unknown>;
}

export interface AdministrativeCommandPorts {
  lock: ExclusiveLock;
  operations: AdministrativeCommandOperations;
}

export function createAdministrativeCommandHandlers({ lock, operations }: AdministrativeCommandPorts): CommandHandlers {
  return {
    inventory: args => operations.inventory(args),
    snapshot: args => operations.snapshot(args, option(args, '--currency')),
    'adopt-budgets': args => lock.runExclusive(() => operations.adoptBudgets(args)),
  };
}

export async function dispatchCommand(
  argv: readonly string[],
  handlers: CommandHandlers,
): Promise<unknown> {
  const [command, ...args] = argv;
  const handler = command && Object.hasOwn(handlers, command) ? handlers[command] : undefined;
  if (!handler) throw new Error(COMMAND_USAGE);
  return handler(args);
}
