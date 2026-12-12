// Repeated production-size and doubled-size local SQL/command-path load.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {Client,localConfig} from './recovery-bootstrap.mjs';
import {prepareTraceCommand,prepareTraceCommit,traceKeys,traceReadKeysV2} from '../supabase/functions/_shared/paneerCommands.js';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const reports=[];
const historyMode=process.argv.includes('--history');
for(const factor of historyMode?[1]:[1,2]){
 const database='recovery_load_'+factor+'_'+Date.now(),admin=new Client({...localConfig,database:'postgres'});
 await admin.connect();await admin.query('create database '+database+' template recovery_baseline');await admin.end();
 const cfg={...localConfig,database},db=new Client(cfg);await db.connect();await db.query(await fs.readFile('supabase/migrations/20261212122308_production_save_recovery_v2.sql','utf8'));
 let historyBytes=0,historyRows=0;
 if(historyMode){
  const distribution=JSON.parse(await fs.readFile('tmp/recovery-runtime/live-history-distribution.json','utf8')).rows;
  for(const entry of distribution){await db.query("insert into app_state_history(key,operation,old_value,new_value,old_version,new_version,changed_at) select key,'UPDATE',value,value,g,g+1,now()-g*interval '1 minute' from app_state cross join generate_series(1,$2::int) g where key=$1",[entry.key,Number(entry.rows)]);console.log(JSON.stringify({seededHistoryCollection:entry.key,rows:Number(entry.rows)}));}
  const measured=(await db.query("select count(*)::int n,pg_total_relation_size('app_state_history'::regclass)::bigint bytes from app_state_history")).rows[0];historyBytes=Number(measured.bytes);historyRows=measured.n;assert.ok(historyBytes>=1_080_000_000,'History test must reach at least the live history size');
 }
 let original=(await db.query('select key,value from app_state order by key')).rows;
 const source=original.find(x=>x.key==='vejoy_productionRounds').value,paneer=source.filter(x=>['D','C/S'].includes(x.type));
 if(factor===2){const added=Array.from({length:source.length},(_,i)=>({...paneer[i%paneer.length],id:'load-added-'+i}));await db.query("update app_state set value=value||$1::jsonb where key='vejoy_productionRounds'",[JSON.stringify(added)]);}
 original=(await db.query('select key,value from app_state order by key')).rows;
 const targets=original.find(x=>x.key==='vejoy_productionRounds').value.filter(x=>['D','C/S'].includes(x.type)&&!x.locked).slice(0,10);
 const actor=(await db.query("select id,username from profiles where role='owner' and status='approved' limit 1")).rows[0];
 const clients=await Promise.all(targets.map(async()=>{const c=new Client(cfg);await c.connect();await c.query("select set_config('request.jwt.claims','{\"role\":\"service_role\"}',false)");return c;}));
 const times=[],sizes=[];
 for(let wave=0;wave<10;wave++)await Promise.all(clients.map(async(c,i)=>{
  const start=performance.now(),id=targets[i].id;
  const rows=(await c.query("select key,value,version::int from app_state where key='vejoy_productionRounds'")).rows;
  const round=rows[0].value.find(r=>r.id===id);
  const command={id:`load-${wave}-${i}`,kind:'activity',_role:'owner',payload:{roundId:id,expectedRound:round,updates:{notes:`local wave ${wave}`},event:{type:'recovery_test',stage:round.status,source:'correction',details:'Local repeated load'}}};
  assert.deepEqual(traceReadKeysV2(command),['vejoy_productionRounds']);
  const docs=Object.fromEntries(traceKeys.map(k=>[k,rows.find(r=>r.key===k)?.value||(k==='vejoy_traceability'?{schema:1,lots:{},rounds:{},prefixes:{}}:[])]));
  const p=prepareTraceCommand(docs,command,actor.username,'owner',new Date().toISOString()),edit=prepareTraceCommit(docs,p.documents,command,rows);
  const reply=(await c.query('select commit_paneer_traceability_v2($1,$2,$3,$4,$5) result',[actor.id,command,JSON.stringify(edit.expected),JSON.stringify(edit.changes),JSON.stringify(p.result??null)])).rows[0].result;
  times.push(performance.now()-start);sizes.push(Buffer.byteLength(JSON.stringify(reply)));
 }));
 await Promise.all(clients.map(c=>c.end()));times.sort((a,b)=>a-b);
 const final=(await db.query('select key,value from app_state order by key')).rows;
 for(const row of original){const actual=final.find(x=>x.key===row.key).value;if(row.key!=='vejoy_productionRounds')assert.equal(hash(actual),hash(row.value),'Unrelated collection '+row.key);else{assert.equal(actual.length,row.value.length);for(const record of row.value)if(!targets.some(t=>t.id===record.id))assert.equal(hash(actual.find(x=>x.id===record.id)),hash(record),'Untouched round');}}
 const report={rounds:source.length*factor,samples:times.length,concurrency:10,p50ms:Math.round(times[49]),p95ms:Math.round(times[94]),p99ms:Math.round(times[98]),maxMs:Math.round(times.at(-1)),maxReplyBytes:Math.max(...sizes),...(historyMode?{historyBytesBeforeLoad:historyBytes,historyRowsBeforeLoad:historyRows}:{}),unrelatedRecordsUnchanged:true,productionWrites:0};reports.push(report);console.log(JSON.stringify(report));await db.end();
}
await fs.writeFile(historyMode?'tmp/recovery-runtime/history-load-results.json':'tmp/recovery-runtime/repeated-load-results.json',JSON.stringify(reports,null,2),{mode:0o600});
