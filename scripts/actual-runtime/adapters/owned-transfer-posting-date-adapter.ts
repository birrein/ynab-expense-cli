import assert from 'node:assert/strict';
import type { OwnedPostingDateCandidate, OwnedPostingDateLedger, OwnedPostingDateResult, OwnedPostingDateSnapshot } from '../domain/owned-transfer-posting-date-policy.ts';
import type { OwnedPostingDateApi, OwnedPostingDatePorts } from '../application/owned-transfer-posting-date-operations.ts';
import { classifyOwnedPostingDate, verifyTransferPostingDateAfter } from '../domain/owned-transfer-posting-date-policy.ts';

export interface OwnedPostingDateAdapterDependencies {
  budgets?: Record<string, { syncId: string }>;
  connect(syncId: string): Promise<{ api: OwnedPostingDateApi }>;
  snapshot(api: OwnedPostingDateApi): Promise<OwnedPostingDateSnapshot>;
  backup(api: OwnedPostingDateApi, currency: string, before: OwnedPostingDateSnapshot): Promise<string>;
  requireRun(): Promise<OwnedPostingDateLedger>;
  readState(): Promise<OwnedPostingDateLedger>;
  save(ledger: OwnedPostingDateLedger): Promise<void>;
  json(path: string, value: unknown): Promise<void>;
  expectedPlan: string | undefined;
  readDashboard?: (api: OwnedPostingDateApi) => Promise<unknown[]>;
  equal?(actual: unknown, expected: unknown, message?: string): void;
}
export function createOwnedPostingDateAdapter(d: OwnedPostingDateAdapterDependencies, equal: (actual: unknown, expected: unknown, message?: string) => void = d.equal ?? ((actual, expected, message) => assert.deepEqual(actual, expected, message)), budgets = d.budgets): OwnedPostingDatePorts {
  return new Proxy(d as OwnedPostingDatePorts, {
    get(target, key) {
      if (key === 'budgets') return budgets;
      if (key === 'classify') return (candidate: OwnedPostingDateCandidate, snapshot: OwnedPostingDateSnapshot, ledger: OwnedPostingDateLedger): OwnedPostingDateResult => classifyOwnedPostingDate(candidate, snapshot, ledger);
      if (key === 'verify') return (candidate: OwnedPostingDateCandidate, before: OwnedPostingDateSnapshot, after: OwnedPostingDateSnapshot): void => verifyTransferPostingDateAfter({ ...candidate, destinationDate: candidate.destinationDate ?? candidate.oldDestination.date }, before, after);
      if (key === 'equal') return equal;
      const value = Reflect.get(target, key, d) as unknown;
      return typeof value === 'function' ? value.bind(d) : value;
    },
  });
}
