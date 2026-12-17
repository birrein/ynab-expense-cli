export type OwnedPostingDateClassification =
  | { action: 'existing'; changedId: string; changedIds?: string[] }
  | {
      action: 'correct';
      changedId?: string;
      changedIds?: string[];
      dailyImpact?: Array<{ account: unknown; date: string; delta: number }>;
      planHash?: string;
    };

export function classifyOwnedPostingDate(candidate: unknown, snapshot: unknown, ledger: unknown): OwnedPostingDateClassification;
