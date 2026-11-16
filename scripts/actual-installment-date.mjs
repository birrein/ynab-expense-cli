import assert from 'node:assert/strict';
import { BUDGETS } from './actual-daily-policy.mjs';
import {assertAuditedLineage} from './actual-runtime/domain/shared-installment-lineage-policy.ts';
import { classifyInstallmentDate } from './actual-runtime/domain/installment-date-policy.ts';
export { classifyInstallmentDate };

const canonical = x => Array.isArray(x) ? x.map(canonical) : x && typeof x === 'object' ?
  Object.fromEntries(Object.keys(x).sort().map(k => [k,canonical(x[k])])) : x;
const equal = (a,b,msg) => assert.deepEqual(canonical(a),canonical(b),msg);
export { amendInstallmentDate } from './actual-runtime/adapters/installment-date-adapter.ts';
