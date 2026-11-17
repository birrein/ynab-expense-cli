// Historical reservations remain binding after the reconciliation writers retire.
// Structural types describe the reads only; persisted values are not normalized here.
interface RequestedSources {
  sourceId?: unknown;
  sourceIds?: unknown;
}
interface HistoricalCandidate {
  funding?: { sourceIds?: unknown[] | null } | null;
  rides?: { sourceId?: unknown }[] | null;
  reference?: unknown;
  receipt?: string | null;
  cardTransaction?: {
    id?: string | null;
    subtransactions?: { id?: string | null }[] | null;
  } | null;
}
interface HistoricalAudit {
  status?: string | null;
  candidate?: HistoricalCandidate | null;
  id?: string | null;
  childIds?: (string | null)[] | null;
}
interface HistoricalLedger {
  uberCashReconstructions?: Record<string, HistoricalAudit | null> | null;
  mixedUberCashComponents?: Record<string, HistoricalAudit | null> | null;
  mixedUberCashNoteAmendments?: Record<string, HistoricalAudit | null> | null;
  mixedUberCashSplits?: Record<string, HistoricalAudit | null> | null;
}
const fundingSource = (p: HistoricalCandidate) => `bank:uber-cash:${p.reference}:refund`;

export function uberCashReservedSourceConflict(c: RequestedSources, l: HistoricalLedger): boolean {
  const requested = new Set([c.sourceId, ...(Array.isArray(c.sourceIds) ? c.sourceIds : [])].filter(Boolean));
  return Object.values(l.uberCashReconstructions ?? {}).filter(a => ['pending', 'complete'].includes(a?.status as string)).some(a => [
    ...(a!.candidate?.funding?.sourceIds ?? []),
    ...(a!.candidate?.rides ?? []).map(r => r.sourceId),
    ...(a!.candidate?.reference ? [fundingSource(a!.candidate)] : []),
  ].some(id => requested.has(id)));
}

export const hasPendingMixedComponent = (l: HistoricalLedger): boolean => [
  ...Object.values(l.mixedUberCashComponents ?? {}),
  ...Object.values(l.mixedUberCashNoteAmendments ?? {}),
].some(a => a?.status === 'pending');

export function mixedComponentSourceConflict(c: unknown, l: HistoricalLedger): boolean {
  const serialized = JSON.stringify(c);
  return Object.values(l.mixedUberCashComponents ?? {}).some(a => ['pending', 'complete'].includes(a?.status as string) && [
    a!.candidate?.receipt, a!.id, a!.candidate?.cardTransaction?.id,
  ].filter(Boolean).some(id => serialized!.includes(id as string)));
}

export const hasPendingMixedSplit = (l: HistoricalLedger): boolean => Object.values(l.mixedUberCashSplits ?? {}).some(a => a?.status === 'pending');

export function mixedSplitSourceConflict(c: unknown, l: HistoricalLedger): boolean {
  const text = JSON.stringify(c);
  return Object.values(l.mixedUberCashSplits ?? {}).some(a => ['pending', 'complete'].includes(a?.status as string) && [
    a!.candidate?.receipt,
    a!.candidate?.cardTransaction?.id,
    ...(a!.candidate?.cardTransaction?.subtransactions ?? []).map(t => t.id),
    a!.id,
    ...(a!.childIds ?? []),
  ].filter(Boolean).some(id => text!.includes(id as string)));
}
