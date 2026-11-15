import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {BUDGETS} from './actual-daily-policy.mjs';
import {classifyOwnedPostingDate, verifyTransferPostingDateAfter} from './actual-runtime/domain/owned-transfer-posting-date-policy.ts';
import {correctOwnedPostingDate as runOwnedPostingDate} from './actual-runtime/application/owned-transfer-posting-date-operations.ts';
import {createOwnedPostingDateAdapter} from './actual-runtime/adapters/owned-transfer-posting-date-adapter.ts';
import {classifyPostingDates} from './actual-runtime/domain/transfer-posting-date-policy.ts';
import {correctPostingDates} from './actual-runtime/adapters/transfer-posting-date-adapter.ts';
export {classifyOwnedPostingDate, classifyPostingDates};

const canon=v=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon(v[k])])):v;
const eq=(a,b,m)=>assert.deepEqual(canon(a),canon(b),m);
const validDate=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d+'T12:00:00Z').toISOString().slice(0,10)===d;
const expectedLegs=p=>[{...p.oldOrigin,date:p.originDate},{...p.oldDestination,date:p.destinationDate}];


const verifyAfter=verifyTransferPostingDateAfter;
export {verifyAfter};

export function correctOwnedPostingDate(p,commit,d){return runOwnedPostingDate(p,commit,createOwnedPostingDateAdapter(d,eq,BUDGETS));}

export {correctPostingDates};
