import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {Client,localConfig} from './recovery-bootstrap.mjs';
import {prepareTraceCommand,traceReadKeysV2,prepareTraceCommit,traceKeys} from '../supabase/functions/_shared/paneerCommands.js';
const database='recovery_candidate_'+Date.now(),client=()=>new Client({...localConfig,database});
const admin=new Client({...localConfig,database:'postgres'});await admin.connect();await admin.query('create database '+database+' template recovery_baseline');await admin.end();
const root=client();await root.connect();await root.query(await fs.readFile('supabase/migrations/20261212122308_production_save_recovery_v2.sql','utf8'));
const actor=(await root.query("select id,username from profiles where role='owner' and status='approved' limit 1")).rows[0];
const state=async db=>(await db.query('select key,value,version from app_state order by key')).rows;
const original=await state(root),docs=rows=>Object.fromEntries(traceKeys.map(k=>[k,rows.find(x=>x.key===k)?.value||(k==='vejoy_traceability'?{schema:1,lots:{},rounds:{},prefixes:{}}:[])]));
const origin=docs(original),targets=origin.vejoy_productionRounds.filter(r=>['D','C/S'].includes(r.type)&&!r.locked).slice(0,12);
assert.ok(targets.length>=10);
const at=new Date().toISOString();
function prepare(rows,round,id,note){
 const command={id,kind:'activity',_role:'owner',payload:{roundId:round.id,expectedRound:round,updates:{notes:note},event:{type:'recovery_test',stage:round.status,source:'correction',details:'Isolated recovery test'}}};
 const before=docs(rows),prepared=prepareTraceCommand(before,command,actor.username,'owner',at);
 return {command,...prepareTraceCommit(before,prepared.documents,command,rows),result:prepared.result};
}
async function commit(db,p){await db.query("select set_config('request.jwt.claims','{\"role\":\"service_role\"}',false)");return (await db.query('select commit_paneer_traceability_v2($1,$2,$3,$4,$5) reply',[actor.id,p.command,JSON.stringify(p.expected),JSON.stringify(p.changes),JSON.stringify(p.result)])).rows[0].reply;}
const report={database,productionWrites:0,checks:[],loads:[]};
// Same deliberate lock interleaving as the baseline: a paneer-only update
// cannot acquire the Halloumi milk-lot row anymore.
const a=client(),b=client();await Promise.all([a.connect(),b.connect()]);
await a.query('begin');await b.query('begin');await a.query("select 1 from app_state where key='vejoy_productionRounds' for update");
const e=original.filter(x=>traceKeys.includes(x.key)).map(({key,version})=>({key,version}));
await b.query("select set_config('request.jwt.claims','{\"role\":\"service_role\"}',true)");
const pending=b.query('select commit_paneer_traceability($1,$2,$3,$4,$5)',[actor.id,{id:'lock-replay-v1',kind:'activity',_role:'owner'},JSON.stringify(e),'{}',null]);
await new Promise(r=>setTimeout(r,30));
await a.query("update app_state set value=jsonb_set(value,'{0,notes}',to_jsonb('isolated lock'::text)) where key='vejoy_productionRounds'");
await a.query('rollback');await pending;await b.query('rollback');
await Promise.all([a.end(),b.end()]);report.checks.push('logged deadlock interleaving eliminated, including v1 commit');
// Ten distinct records prepared from one collection version must all save.
for(const concurrency of [1,5,10]){
 const rows=await state(root),rounds=docs(rows).vejoy_productionRounds;
 const prepared=targets.slice(0,concurrency).map((r,i)=>prepare(rows,rounds.find(x=>x.id===r.id),`local-load-${concurrency}-${i}`,`isolated ${concurrency}/${i}`));
 const timings=await Promise.all(prepared.map(async p=>{const db=client();await db.connect();const start=performance.now();try{const reply=await commit(db,p);assert.equal(reply.protocol,'record_patch_v2');assert.equal(reply.patches.length,1);assert.equal(reply.patches[0].records.length,1);return {ms:performance.now()-start,bytes:Buffer.byteLength(JSON.stringify(reply))};}finally{await db.end();}}));
 const sorted=timings.map(x=>x.ms).sort((a,b)=>a-b);report.loads.push({clients:concurrency,p95ms:Math.round(sorted[Math.ceil(sorted.length*.95)-1]),maxReplyBytes:Math.max(...timings.map(x=>x.bytes))});
}
report.checks.push('unrelated rounds save concurrently without collection-version retries');
const rows=await state(root),round=docs(rows).vejoy_productionRounds.find(x=>x.id===targets[0].id);
const one=prepare(rows,round,'local-same-round-a','isolated same A'),two=prepare(rows,round,'local-same-round-b','isolated same B');
await commit(root,one);await assert.rejects(()=>commit(root,two),e=>e.code==='40001');report.checks.push('competing same-round edit rejected safely');
const beforeReplay=await state(root),countBefore=(await root.query('select count(*) n from app_state_history')).rows[0].n;
const replay=await commit(root,one);assert.equal(replay.replayed,true);assert.deepEqual(await state(root),beforeReplay);assert.equal((await root.query('select count(*) n from app_state_history')).rows[0].n,countBefore);
await assert.rejects(()=>commit(root,{...one,command:{...one.command,payload:{...one.command.payload,updates:{notes:'changed request'}}}}),/different request/);report.checks.push('lost-response replay has no second source or audit effect; reused ID rejected');
await root.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({role:'authenticated',sub:actor.id})]);
// Generic form: change a single field without fetching/replacing 430 rounds.
let current=docs(await state(root)).vejoy_productionRounds.find(x=>x.id===targets[1].id);
const patch={id:'local-generic-save',key:'vejoy_productionRounds',records:[{id:current.id,before:current,after:{...current,notes:'isolated generic'}}]};
const generic=(await root.query('select commit_app_state_records($1) reply',[patch])).rows[0].reply;assert.equal(generic.ok,true);assert.equal(generic.patches[0].records.length,1);
const genericReplay=(await root.query('select commit_app_state_records($1) reply',[patch])).rows[0].reply;assert.equal(genericReplay.replayed,true);report.checks.push('generic record save acknowledged and idempotent');
// An old direct writer may still edit unrelated paneer but cannot bypass the
// ordered source path when changing genuine Halloumi/HCP accounting fields.
const hall=docs(await state(root)).vejoy_productionRounds.find(x=>x.type==='Halloumi');assert.ok(hall);
await assert.rejects(()=>root.query("update app_state set value=(select jsonb_agg(case when r->>'id'=$1 then r||jsonb_build_object('outputWeight',coalesce((r->>'outputWeight')::numeric,0)+1) else r end order by ord) from jsonb_array_elements(value) with ordinality t(r,ord)) where key='vejoy_productionRounds'",[hall.id]),/current shared save action/);
report.checks.push('legacy cross-source Halloumi writer rejected; guards retained');
const after=await state(root),changedIds=new Set(targets.slice(0,10).map(x=>x.id));
for(const old of original){const saved=after.find(x=>x.key===old.key);if(old.key!=='vejoy_productionRounds'){assert.deepEqual(saved,old,`Unrelated ${old.key} changed`);continue;}
 assert.equal(saved.value.length,old.value.length);
 for(const r of old.value)if(!changedIds.has(r.id))assert.deepEqual(saved.value.find(x=>x.id===r.id),r,`Unrelated round ${r.id} changed`);
}
report.checks.push('all unrelated source records, collection counts and lot balances unchanged');
report.beforeFullReplyBytes=JSON.parse(await fs.readFile('tmp/recovery-runtime/before-results.json','utf8')).fullResponse.bytes;
report.replyReductionPercent=Math.round((1-report.loads.at(-1).maxReplyBytes/report.beforeFullReplyBytes)*10000)/100;
await fs.writeFile('tmp/recovery-runtime/candidate-results.json',JSON.stringify(report,null,2),{mode:0o600});console.log(JSON.stringify(report,null,2));await root.end();
