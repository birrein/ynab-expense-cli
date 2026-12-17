import assert from 'node:assert/strict';

interface SnapshotApi {
  getAccounts(): Promise<(Record<string, unknown> & { id: string })[]>;
  getTransactions(accountId: string, from: string, to: string): Promise<Record<string, unknown>[]>;
  getAccountBalance(accountId: string, date: string): Promise<number>;
  getCategories(): Promise<unknown[]>;
  getPayees(): Promise<unknown[]>;
  getRules(): Promise<unknown[]>;
  getSchedules(): Promise<unknown[]>;
}

export async function snapshot(api: SnapshotApi) {
 const accounts=await api.getAccounts(),transactions: Record<string, unknown>[]=[];
 for(const a of accounts)transactions.push(...await api.getTransactions(a.id,'1900-01-01','2100-01-01'));
 const balances: Record<string, number>={};for(const a of accounts)balances[a.id]=await api.getAccountBalance(a.id,'2100-01-01');
 return {accounts,transactions,categories:await api.getCategories(),payees:await api.getPayees(),rules:await api.getRules(),schedules:await api.getSchedules(),balances};
}

function canonical(v: unknown): unknown{if(Array.isArray(v))return v.map(canonical);if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical((v as Record<string, unknown>)[k])]));return v;}
export const equal=(a: unknown,b: unknown,msg?: string | Error)=>assert.deepEqual(canonical(a),canonical(b),msg);
