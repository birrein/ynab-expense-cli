import assert from 'node:assert/strict';
import test from 'node:test';
import { reconstructMarketplaceHeldRefund, type MarketplaceHeldRefundCandidate, type MarketplaceHeldRefundPorts } from './marketplace-held-refund-operations.ts';

test('rejects unsupported currency before reading state or connecting', async () => {
  let stateReads = 0;
  let connections = 0;
  const fail = (): never => { throw new Error('unexpected port use'); };
  const ports: MarketplaceHeldRefundPorts = {
    budgets: {},
    expectedPlan: null,
    policy: {
      classify: fail,
      hash: fail,
      equal: fail,
      heldNotes: fail,
      verify: fail,
      verifyUnrelated: fail,
    },
    budgetSyncId: () => { throw new Error('unexpected budget lookup'); },
    connect: async () => { connections++; throw new Error('unexpected connection'); },
    snapshot: fail,
    readDashboard: fail,
    updateWidget: fail,
    backup: fail,
    json: fail,
    readState: async () => { stateReads++; return {}; },
    requireRun: async () => { stateReads++; return {}; },
    save: fail,
  };
  const unsupported = { currency: 'XXX' } as unknown as MarketplaceHeldRefundCandidate;
  await assert.rejects(reconstructMarketplaceHeldRefund(unsupported, false, ports), /Unsupported currency/);
  assert.equal(stateReads, 0);
  assert.equal(connections, 0);
});
