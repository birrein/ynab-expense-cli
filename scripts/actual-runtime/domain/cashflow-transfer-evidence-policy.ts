type Row = Record<string, unknown>;

interface Candidate extends Row {
  type: unknown;
  account: unknown;
  destination: unknown;
  date: unknown;
  amount: unknown;
  sourceIds: unknown[];
  driveFileIds?: unknown[] | null;
  distinctStatementTransfer?: unknown;
  distinctTransfer?: unknown;
}

interface Snapshot extends Row {
  transactions: Row[];
  payees: Row[];
}

export type DistinctTransferEvidenceValidation =
  | { action: 'review'; reason: string }
  | { action: 'valid' };

const review = (reason: string): DistinctTransferEvidenceValidation => ({ action: 'review', reason });
const valid = (): DistinctTransferEvidenceValidation => ({ action: 'valid' });

export function validateDistinctStatementTransfer(
  candidateInput: unknown,
  snapshotInput: unknown,
  isActiveAccount: (id: unknown) => boolean,
): DistinctTransferEvidenceValidation {
  const c = candidateInput as Candidate;
  const s = snapshotInput as Snapshot;
  const d = c.distinctStatementTransfer as Row;
  const allowed = ['existingOriginId', 'existingDestinationId', 'existingSourceId', 'existingStatementDate', 'statementFileId', 'evidence'];
  if (c.type !== 'transfer' || !d || typeof d !== 'object' || Array.isArray(d)
    || Object.keys(d).some(key => !allowed.includes(key))
    || typeof d.existingOriginId !== 'string' || !d.existingOriginId
    || typeof d.existingDestinationId !== 'string' || !d.existingDestinationId
    || typeof d.evidence !== 'string' || !d.evidence.trim()
    || typeof d.existingSourceId !== 'string' || !/^[a-f0-9]+$/.test(d.existingSourceId)
    || c.sourceIds.includes(d.existingSourceId)
    || !/^\d{4}-\d\d-\d\d$/.test(d.existingStatementDate as string)
    || (!Number.isFinite(Date.parse(d.existingStatementDate as string))
      || new Date((d.existingStatementDate as string) + 'T12:00:00Z').toISOString().slice(0, 10) !== d.existingStatementDate)
    || (c.driveFileIds ?? []).length < 2
    || !(c.driveFileIds ?? []).includes(d.statementFileId)) {
    return review('Invalid distinct statement transfer evidence');
  }

  const prior = s.transactions.find(transaction => transaction.id === d.existingOriginId);
  const leg = s.transactions.find(transaction => transaction.id === d.existingDestinationId);
  if (!prior || !leg || prior.id === leg.id || prior.account === c.account || prior.account === c.destination
    || !isActiveAccount(prior.account) || prior.date !== leg.date || prior.date === c.date
    || Math.abs(Date.parse(prior.date as string) - Date.parse(d.existingStatementDate as string)) > 86400000
    || d.existingStatementDate === c.date || prior.amount !== c.amount || leg.amount !== -(c.amount as number)
    || leg.account !== c.destination || prior.transfer_id !== leg.id || leg.transfer_id !== prior.id
    || s.payees.filter(payee => payee.transfer_acct === prior.account).length !== 1
    || leg.payee !== s.payees.find(payee => payee.transfer_acct === prior.account)?.id
    || prior.payee !== s.payees.find(payee => payee.transfer_acct === c.destination)?.id
    || prior.category || leg.category || prior.is_parent || prior.is_child || leg.is_parent || leg.is_child
    || !String(prior.notes ?? '').includes(d.existingSourceId)
    || !String(leg.notes ?? '').includes(d.existingSourceId)) {
    return review('Conflicting distinct statement transfer pair');
  }
  return valid();
}

export function validateDistinctTransfer(
  candidateInput: unknown,
  snapshotInput: unknown,
  isActiveAccount: (id: unknown) => boolean,
): DistinctTransferEvidenceValidation {
  const c = candidateInput as Candidate;
  const s = snapshotInput as Snapshot;
  const d = c.distinctTransfer as Row;
  const allowed = ['existingOriginId', 'existingDestinationId', 'existingSourceIds', 'statementFileId', 'evidence'];
  if (c.type !== 'transfer' || !d || typeof d !== 'object' || Array.isArray(d)
    || Object.keys(d).some(key => !allowed.includes(key))
    || typeof d.existingOriginId !== 'string' || !d.existingOriginId
    || typeof d.existingDestinationId !== 'string' || !d.existingDestinationId
    || typeof d.evidence !== 'string' || !d.evidence.trim()
    || !Array.isArray(d.existingSourceIds) || !d.existingSourceIds.length
    || new Set(d.existingSourceIds).size !== d.existingSourceIds.length
    || !d.existingSourceIds.every((id: unknown) => typeof id === 'string' && /^[a-f0-9]+$/.test(id)
      && !c.sourceIds.includes(id))
    || !c.sourceIds.length
    || !(c.driveFileIds ?? []).includes(d.statementFileId)) {
    return review('Invalid distinct transfer evidence');
  }

  const prior = s.transactions.find(transaction => transaction.id === d.existingOriginId);
  const leg = s.transactions.find(transaction => transaction.id === d.existingDestinationId);
  if (!prior || !leg || prior.id === leg.id || prior.account === c.account || prior.account === c.destination
    || !isActiveAccount(prior.account) || prior.date !== c.date || leg.date !== c.date
    || prior.amount !== c.amount || leg.amount !== -(c.amount as number) || leg.account !== c.destination
    || prior.transfer_id !== leg.id || leg.transfer_id !== prior.id || prior.category || leg.category
    || prior.is_parent || prior.is_child || leg.is_parent || leg.is_child) {
    return review('Conflicting distinct transfer pair');
  }
  return valid();
}
