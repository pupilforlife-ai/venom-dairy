// Compare old and optimized trigger decisions, including malformed/hostile inputs.
import assert from 'node:assert/strict';import fs from 'node:fs/promises';
import {Client,localConfig} from './recovery-bootstrap.mjs';
const source=JSON.parse(await fs.readFile('tmp/recovery-runtime/live-copy.json','utf8'));
const admin=new Client({...localConfig,database:'postgres'});await admin.connect();const database='recovery_guards_'+Date.now();await admin.query('create database '+database+' template recovery_baseline');await admin.end();
const db=new Client({...localConfig,database});await db.connect();await db.query(await fs.readFile('supabase/migrations/20261212122308_production_save_recovery_v2.sql','utf8'));
const actor=(await db.query("select id from profiles where status='approved' and role='owner' limit 1")).rows[0].id;
await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({role:'authenticated',sub:actor})]);
const pan={id:'p',type:'D',status:'cut',plannedInput:500,outputWeight:72};
const butter={id:'b',type:'Butter',blendedPoolId:'blend',batchCode:'PSBBB-test',milkLotId:'milk',butterOutput:63,outputWeight:63,remainingBalance:3.5,packedButterWeight:59.5,butterLossHistory:{loss:{weightKg:1,reason:'moisture'}}};
const ghee={id:'g',type:'Ghee',status:'scheduled',gheeInputVersion:1,butterInput:92.5,actualInput:92.5,plannedInput:92.5,afOilInput:12.5,expectedYield:73.5,butterOverdrawKg:0,butterSourceAllocations:[],afOilConfirmationRequired:true};
const confirmed={...ghee,id:'g-confirmed',afOilRecord:{actualKg:12.5},afOilAuditHistory:[]};
const clone=x=>structuredClone(x),field=(base,id,name,value)=>base.map(x=>x.id===id?{...x,[name]:value}:x);
let checked=0;const names=['guard_butter_loss_state','guard_ghee_numeric_state','guard_ghee_af_oil_state'];
for(const name of names){
 const old=source.functions.find(f=>f.name===name).definition;
 const current=(await db.query('select pg_get_functiondef($1::regprocedure) definition',[`public.${name}()`])).rows[0].definition;
 await db.query(old.replace(`public.${name}()`,`pg_temp.original_guard()`));await db.query(current.replace(`public.${name}()`,`pg_temp.candidate_guard()`));
 await db.query('create temporary table original_state(key text,value jsonb);create temporary table candidate_state(key text,value jsonb); create trigger check_old before update on original_state for each row execute function pg_temp.original_guard();create trigger check_new before update on candidate_state for each row execute function pg_temp.candidate_guard();');
 const base=[pan,butter,ghee,confirmed],cases=[
  ['unchanged',base,base],['paneer note',base,field(base,'p','notes','cutting recorded')],
  ['loss change',base,field(base,'b','butterLossHistory',{})],['loss source removed',base,base.filter(x=>x.id!=='b')],
  ['loss source recoded',base,field(base,'b','batchCode','OTHER')],['loss pool unbalanced',base,field(base,'b','remainingBalance',2)],
  ['loss pool valid packing',base,base.map(x=>x.id==='b'?{...x,remainingBalance:3,packedButterWeight:60}:x)],
  ['loss pool unrelated join',base,[...base,{id:'other',type:'D',blendedPoolId:'blend',remainingBalance:0}]],
  ['forged paneer loss',base,field(base,'p','butterLossHistory',{forged:{weightKg:1}})],
  ['invalid butter amount',base,field(base,'b','remainingBalance',-1)],['invalid butter string',base,field(base,'b','butterOutput','bad')],
  ['ghee source change',base,field(base,'g','butterInput',1)],['ghee type change',base,field(base,'g','type','D')],
  ['forged AF audit',base,field(base,'p','afOilAuditHistory',[{kg:1}])],['forged AF confirmation',base,field(base,'p','afOilRecord',{kg:1})],
  ['AF required flag on paneer',base,field(base,'p','afOilConfirmationRequired',true)],
  ['remove confirmation requirement',base,field(base,'g','afOilConfirmationRequired',false)],
  ['confirmed AF overwrite',[confirmed],field([confirmed],'g-confirmed','afOilInput',0)],
  ['AF stage without confirmation',[ghee],field([ghee],'g','status','heating')],
  ['new unaudited ghee',[],[ghee]],['invalid unchanged loss',[{...butter,remainingBalance:-1}],[{...butter,remainingBalance:-1}]],['invalid unchanged AF requirement',[{...ghee,status:'heating'}],[{...ghee,status:'heating'}]],['empty array',[],[]],['malformed value',base,{}],
 ];
 for(const [label,before,after] of cases){
  await db.query('truncate original_state,candidate_state');await db.query('insert into original_state values($1,$2);',['vejoy_productionRounds',JSON.stringify(before)]);await db.query('insert into candidate_state values($1,$2);',['vejoy_productionRounds',JSON.stringify(before)]);
  const outcomes=[];
  for(const table of ['original_state','candidate_state']){try{const r=await db.query('update '+table+' set value=$1 returning value',[JSON.stringify(after)]);outcomes.push({ok:true,value:r.rows[0].value});}catch(e){outcomes.push({ok:false,code:e.code,message:e.message});}}
  assert.deepEqual(outcomes[1],outcomes[0],`${name}: ${label}`);checked++;
 }
 await db.query('drop table original_state,candidate_state');
}
console.log(JSON.stringify({guardDecisionComparisons:checked,matching:true,productionWrites:0}));await db.end();
