import assert from 'node:assert/strict';
import {BUDGETS} from './actual-daily-policy.mjs';
import {classifyHistoricalAmount} from './actual-runtime/domain/historical-amount-policy.ts';
export {classifyHistoricalAmount};

const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const equal=(a,b,message)=>assert.deepEqual(canonical(a),canonical(b),message);
const corrected=p=>({...structuredClone(p.oldTransaction),amount:p.newAmount});


export { correctHistoricalAmount } from './actual-runtime/application/historical-amount-operations.ts';
