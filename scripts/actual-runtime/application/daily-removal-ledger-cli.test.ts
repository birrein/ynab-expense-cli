import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../actual-daily.ts', import.meta.url));
const initial = ' {"activeRun":{"id":"lease"},"records":{"alpha":1,"beta":2,"other":3}}\n';
const sdkMock = `
import assert from 'node:assert/strict';
import {appendFileSync, readFileSync, existsSync} from 'node:fs';
const p=process.env.ACTUAL_DAILY_DIR, mode=process.env.REMOVAL_CASE;
const tx={id:'target',account:'a',date:'2025-01-02',amount:-125,payee:'p',imported_id:'gmail:alpha',
  notes:mode==='bad source'?'': 'https://mail.google.com/mail/u/0/#all/beta'};
const other={id:'other',account:'b',amount:-200,notes:'unchanged'};
let cycle=0, deleted=false;
const mark=s=>appendFileSync(p+'/events',s+'\\n');
export async function init(){mark('open:'+ ++cycle);}
export async function downloadBudget(){mark('download');}
export async function getAccounts(){return [{id:'a'},{id:'b'}];}
export async function getTransactions(id){return id==='a'?deleted?[]:[tx]:[{...other,notes:cycle===2&&mode==='drift'?'changed':other.notes}];}
export async function getAccountBalance(id){return id==='b'?-200:deleted?0:-125;}
export async function getCategories(){return [];}
export async function getRules(){return [];}
export async function getPayees(){return [{id:'p',name:'Payee'}];}
export async function getSchedules(){
  assert.equal(readFileSync(p+'/state.json','utf8'),${JSON.stringify(initial)});
  mark('snapshot');return [];
}
export async function exportBudget(){mark('export');return Buffer.from('offline export');}
export async function deleteTransaction(id){
  assert.equal(id,'target');
  for(const f of ['budget.zip','before.json'])assert(existsSync(p+'/backups/1700000000000-CLP/'+f));
  mark('delete');deleted=true;
}
export async function sync(){mark('sync');}
export async function shutdown(){mark('shutdown');}
`;
const data = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`;
const hook = data(`import cp from 'node:child_process';
import net from 'node:net';
import {registerHooks,syncBuiltinESMExports} from 'node:module';
cp.execFileSync=()=> 'offline-token';
net.connect=net.createConnection=globalThis.fetch=()=>{throw Error('Unexpected external I/O');};
syncBuiltinESMExports();Date.now=()=>1700000000000;
registerHooks({resolve(s,c,next){return s.includes('@actual-app/api')?
  {url:${JSON.stringify(data(sdkMock))},shortCircuit:true}:next(s,c);}});`);
const driftError = "Unrelated transaction changed\n+ actual - expected\n\n  {\n    account: 'b',\n    amount: -200,\n    id: 'other',\n+   notes: 'changed'\n-   notes: 'unchanged'\n  }\n\n";
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';

for (const mode of ['valid', 'bad source', 'drift']) test(`ordinary remove persists source ownership safely: ${mode}`, async t => {
  const root = await mkdtemp(join(tmpdir(), 'remove-ledger-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const candidate = { currency: 'CLP', account: 'a', date: '2025-01-02', amount: -125, payeeName: 'Payee',
    transactionId: 'target', sourceId: 'alpha', sourceIds: ['alpha', 'beta'], evidence: 'synthetic', notes: 'synthetic' };
  const file = join(root, 'candidate.json'), state = join(root, 'state.json');
  const before = JSON.stringify(candidate);
  await writeFile(file, before);
  await writeFile(state, initial);
  const r = spawnSync(process.execPath, ['--import', hook, entry,
    'remove', '--file', file, '--run-id', 'lease', '--commit'], {
    encoding: 'utf8', env: { HOME: root, ACTUAL_DAILY_DIR: root, REMOVAL_CASE: mode }, timeout: 5000,
  });
  assert.equal(r.error, undefined);
  assert.equal(r.signal, null);
  const dir = join(root, 'backups', '1700000000000-CLP');
  assert.deepEqual([r.status, r.stdout, r.stderr], mode === 'valid' ?
    [0, json({ action: 'delete', label: 'Actual/Ignore', id: 'target', verified: true, backup: dir }), ''] :
    [1, '', mode === 'drift' ? driftError : 'Removal source mismatch beta\n']);
  assert.equal(await readFile(file, 'utf8'), before);
  assert.equal(await readFile(state, 'utf8'), mode === 'valid' ?
    json({ activeRun: { id: 'lease' }, records: { other: 3 } }) : initial);
  const middle = mode === 'bad source' ? '' : 'export\ndelete\nsync\nshutdown\nopen:2\ndownload\nsnapshot\n';
  assert.equal(await readFile(join(root, 'events'), 'utf8'), 'open:1\ndownload\nsnapshot\n' + middle + 'shutdown\n');
  const files = await readdir(root);
  assert(!files.includes('write.lock'));
  if (mode === 'bad source') assert(!files.includes('backups'));
  else assert.deepEqual((await readdir(dir)).sort(), mode === 'valid' ?
    ['after.json', 'before.json', 'budget.zip'] : ['before.json', 'budget.zip']);
});
