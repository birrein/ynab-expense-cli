import assert from 'node:assert/strict';
import test from 'node:test';
import { createMarketplaceHeldRefundPolicy } from './marketplace-held-refund-policy.ts';

test('native held-refund policy exposes classification and readback verification', () => {
  const policy = createMarketplaceHeldRefundPolicy(['CLP']);
  assert.equal(typeof policy.classify, 'function');
  assert.equal(typeof policy.hash, 'function');
  assert.equal(typeof policy.equal, 'function');
  assert.equal(typeof policy.heldNotes, 'function');
  assert.equal(typeof policy.verify, 'function');
  assert.equal(typeof policy.verifyUnrelated, 'function');
});
