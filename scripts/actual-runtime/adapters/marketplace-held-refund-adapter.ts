import { createMarketplaceHeldRefundPolicy } from '../domain/marketplace-held-refund-policy.ts';
import type {
  MarketplaceHeldRefundApi,
  MarketplaceHeldRefundLedger,
  MarketplaceHeldRefundPolicy,
  MarketplaceHeldRefundPorts,
  MarketplaceHeldRefundSnapshot,
  MarketplaceHeldRefundWidget,
} from '../application/marketplace-held-refund-operations.ts';

export interface MarketplaceHeldRefundAdapterDependencies {
  budgets: Readonly<Record<string, { syncId: string }>>;
  expectedPlan?: string | null;
  connect(syncId: string): Promise<{ api: MarketplaceHeldRefundApi; rt: unknown }>;
  snapshot(api: MarketplaceHeldRefundApi): Promise<MarketplaceHeldRefundSnapshot>;
  readDashboard(api: MarketplaceHeldRefundApi): Promise<MarketplaceHeldRefundWidget[]>;
  updateWidget(runtime: unknown, widget: MarketplaceHeldRefundWidget): Promise<void>;
  backup(api: MarketplaceHeldRefundApi, currency: string, before: MarketplaceHeldRefundSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<MarketplaceHeldRefundLedger>;
  requireRun(): Promise<MarketplaceHeldRefundLedger>;
  save(ledger: MarketplaceHeldRefundLedger): Promise<void>;
}

export function createMarketplaceHeldRefundAdapter(
  dependencies: MarketplaceHeldRefundAdapterDependencies,
): MarketplaceHeldRefundPorts {
  return {
    ...dependencies,
    policy: createMarketplaceHeldRefundPolicy(Object.keys(dependencies.budgets)),
    budgetSyncId: currency => dependencies.budgets[currency].syncId,
  };
}
