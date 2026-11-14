export interface MarketplaceHeldRefundPolicyCandidate {
  sale: { sourceId: string };
  hold: { sourceId: string; releaseSourceId: string };
  settlements: Array<{ sourceId: string }>;
}

export interface MarketplaceHeldRefundAudit {
  status?: string;
  candidate?: MarketplaceHeldRefundPolicyCandidate & { wallet?: string };
}

export interface MarketplaceHeldRefundSourceLedger {
  marketplaceHeldRefunds?: Record<string, MarketplaceHeldRefundAudit | undefined>;
}

function sourceIds(candidate: MarketplaceHeldRefundPolicyCandidate): string[] {
  return [candidate.sale.sourceId, candidate.hold.sourceId, candidate.hold.releaseSourceId,
    ...candidate.settlements.map(settlement => settlement.sourceId)];
}

export function heldRefundSourceConflict(candidate: unknown, ledger: MarketplaceHeldRefundSourceLedger): boolean {
  const encoded = JSON.stringify(candidate) as string;
  return Object.values(ledger.marketplaceHeldRefunds ?? {}).some(audit =>
    ['pending', 'complete'].includes(audit?.status ?? '')
    && audit?.candidate
    && ((audit.status === 'pending' && encoded.includes(audit.candidate.wallet as string))
      || sourceIds(audit.candidate).some(sourceId => encoded.includes(sourceId))));
}
