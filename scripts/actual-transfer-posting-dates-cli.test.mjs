import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

test('pending historical posting-date audit blocks the CLI before Actual access or state changes', async t => {
 const root=await mkdtemp(join(tmpdir(),'actual-transfer-posting-cli-'));
 t.after(async()=>rm(root,{recursive:true,force:true}));
 const home=join(root,'home'),tmp=join(root,'tmp'),cache=join(root,'cache');
 await Promise.all([mkdir(home),mkdir(tmp),mkdir(cache)]);
 const state=join(root,'state.json'),candidateFile=join(root,'candidate.json');
 const stateBytes=JSON.stringify({activeRun:{id:'lease'},transferPostingDateCorrections:{o:{status:'pending'}}});
 await writeFile(state,stateBytes);
 await writeFile(candidateFile,JSON.stringify({historicalTransferPostingDates:true,currency:'NOT_A_BUDGET',oldOrigin:{id:'o'}}));
 const entry=fileURLToPath(new URL('./actual-runtime/actual-daily.ts',import.meta.url));
 const result=spawnSync(process.execPath,[entry,'apply','--file',candidateFile,'--run-id','lease','--commit'],{encoding:'utf8',timeout:10000,env:{PATH:process.env.PATH,HOME:home,TMPDIR:tmp,NODE_COMPILE_CACHE:cache,NO_UPDATE_NOTIFIER:'1',ACTUAL_DAILY_DIR:root}});
 assert.equal(result.status,1);
 assert.equal(result.stdout,'');
 assert.equal(result.stderr,'Pending transfer posting date correction requires investigation\n');
 assert.equal(await readFile(state,'utf8'),stateBytes);
 assert.deepEqual((await readdir(root)).sort(),['cache','candidate.json','home','state.json','tmp']);
});
