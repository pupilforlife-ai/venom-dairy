import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {Client,localConfig} from './recovery-bootstrap.mjs';
const admin=new Client({...localConfig,database:'postgres'});await admin.connect();
const database='recovery_repro_'+Date.now();await admin.query('create database '+database+' template recovery_baseline');await admin.end();
const config={...localConfig,database};
const a=new Client(config),b=new Client(config),monitor=new Client(config);await Promise.all([a.connect(),b.connect(),monitor.connect()]);
const keys=['vejoy_distributionHandovers','vejoy_finishedStock','vejoy_intermediateLots','vejoy_milkLots','vejoy_productionRounds','vejoy_traceability'];
const snapshot=async c=>(await c.query('select key,value,version from app_state where key=any($1) order by key',[keys])).rows;
const before=await snapshot(a),expected=before.map(({key,version})=>({key,version}));
const actor=(await a.query("select id from profiles where role='owner' and status='approved' limit 1")).rows[0].id;
const command={id:'isolated-deadlock-reproduction',kind:'activity',_role:'owner',payload:{}};
const bpid=(await b.query('select pg_backend_pid() pid')).rows[0].pid;
await a.query('begin');await b.query('begin');
await a.query("select 1 from app_state where key='vejoy_productionRounds' for update");
await b.query("select set_config('request.jwt.claims','{\"role\":\"service_role\"}',true)");
const pending=b.query('select commit_paneer_traceability($1,$2,$3,$4,$5) reply',[actor,command,JSON.stringify(expected),'{}',null]).then(r=>({ok:true,r}),error=>({ok:false,code:error.code,message:error.message}));
let blocked=false;
for(let i=0;i<80;i++){const r=await monitor.query('select wait_event_type from pg_stat_activity where pid=$1',[bpid]);if(r.rows[0]?.wait_event_type==='Lock'){blocked=true;break;}await new Promise(r=>setTimeout(r,10));}
assert.ok(blocked,'The competing paneer commit must wait for the rounds lock');
// This is the same round -> Halloumi-trigger -> milk-lot lock edge in live logs.
const resultA=await a.query("update app_state set value=jsonb_set(value,'{0,notes}',to_jsonb('isolated lock reproduction'::text)) where key='vejoy_productionRounds'").then(()=>({ok:true}),error=>({ok:false,code:error.code,message:error.message}));
// A deadlock victim releases transaction locks after the error. Roll back the survivor too.
await a.query('rollback');const resultB=await pending;await b.query('rollback');
assert.ok([resultA.code,resultB.code].includes('40P01'),JSON.stringify({resultA,resultB}));
await a.query('begin');await a.query("update app_state set value=jsonb_set(value,'{0,notes}',to_jsonb('unrelated edit'::text)) where key='vejoy_productionRounds'");
await a.query("select set_config('request.jwt.claims','{\"role\":\"service_role\"}',true)");
const stale=await a.query('select commit_paneer_traceability($1,$2,$3,$4,$5)',[actor,{...command,id:'isolated-unrelated-conflict'},JSON.stringify(expected),'{}',null]).then(()=>({ok:true}),error=>({code:error.code,message:error.message}));
assert.equal(stale.code,'40001');await a.query('rollback');
await a.query('begin');await a.query("select set_config('request.jwt.claims','{\"role\":\"service_role\"}',true)");
const start=performance.now();const response=await a.query('select commit_paneer_traceability($1,$2,$3,$4,$5) reply',[actor,{...command,id:'isolated-full-response'},JSON.stringify(expected),'{}',null]);
const responseMs=performance.now()-start,responseBytes=Buffer.byteLength(JSON.stringify(response.rows[0].reply));await a.query('rollback');
assert.ok(responseBytes>1_500_000);
assert.deepEqual(await snapshot(a),before,'All baseline source records and versions must remain unchanged after reproduction');
const report={database:config.database,postgres:(await a.query('select version() version')).rows[0].version,deadlock:{reproduced:true,resultA:{ok:resultA.ok,code:resultA.code},resultB:{ok:resultB.ok,code:resultB.code}},unrelatedChangeRejected:stale.code,fullResponse:{bytes:responseBytes,localMilliseconds:Math.round(responseMs)},baselineSourcesUnchanged:true,productionWrites:0};
await fs.writeFile('tmp/recovery-runtime/before-results.json',JSON.stringify(report,null,2),{mode:0o600});console.log(JSON.stringify(report));
await Promise.all([a.end(),b.end(),monitor.end()]);
