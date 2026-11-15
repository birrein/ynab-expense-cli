import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

test('owned posting CLI preserves unsupported-budget failure before Actual access or state changes', async t => {
 const root=await mkdtemp(join(tmpdir(),'actual-owned-posting-cli-'));
 t.after(async()=>rm(root,{recursive:true,force:true}));
 const home=join(root,'home'),tmp=join(root,'tmp'),cache=join(root,'cache');
 await Promise.all([mkdir(home),mkdir(tmp),mkdir(cache)]);
 const state=join(root,'state.json'),candidateFile=join(root,'candidate.json');
 await writeFile(state,'{}');
 await writeFile(candidateFile,JSON.stringify({ownedTransferPostingDate:true,currency:'INVALID',oldOrigin:{id:'origin'}}));
 const entry=fileURLToPath(new URL('./actual-runtime/actual-daily.ts',import.meta.url));
 const result=spawnSync(process.execPath,[entry,'plan','--file',candidateFile],{encoding:'utf8',timeout:4000,env:{PATH:process.env.PATH,HOME:home,TMPDIR:tmp,NODE_COMPILE_CACHE:cache,NO_UPDATE_NOTIFIER:'1',ACTUAL_DAILY_DIR:root}});
 assert.equal(result.status,1);
 assert.equal(result.stdout,'');
 assert.equal(result.stderr,"Cannot read properties of undefined (reading 'syncId')\n");
 assert.equal(await readFile(state,'utf8'),'{}');
 assert.deepEqual((await readdir(root)).sort(),['cache','candidate.json','home','state.json','tmp']);
});
