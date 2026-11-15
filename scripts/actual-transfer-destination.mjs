import assert from 'node:assert/strict';
import { classifyTransferDestination } from './actual-runtime/domain/transfer-destination-policy.ts';
import { correctTransferDestination } from './actual-runtime/adapters/transfer-destination-adapter.ts';
import { classifyTransferRetirement } from './actual-runtime/domain/transfer-retirement-policy.ts';
import { retireHistoricalTransfer } from './actual-runtime/adapters/transfer-retirement-adapter.ts';
export { classifyTransferDestination, correctTransferDestination };
export { classifyTransferRetirement, retireHistoricalTransfer };
const canon=v=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon(v[k])])):v;
const equal=(a,b,m)=>assert.deepEqual(canon(a),canon(b),m);
