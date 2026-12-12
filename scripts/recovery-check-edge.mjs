// Actual Edge request handler, with auth and Data API adapters backed by local SQL.
import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import {pathToFileURL} from 'node:url';import {build} from 'esbuild';
import {Client,localConfig} from './recovery-bootstrap.mjs';
const database='recovery_edge_'+Date.now(),admin=new Client({...localConfig,database:'postgres'});await admin.connect();await admin.query('create database '+database+' template recovery_baseline');await admin.end();
const db=new Client({...localConfig,database});await db.connect();await db.query(await fs.readFile('supabase/migrations/20261212122308_production_save_recovery_v2.sql','utf8'));
const actor=(await db.query("select id,username,role,status from profiles where role='owner' and status='approved' limit 1")).rows[0];
let handler,authAllowed=true,profileStatus='approved',commitCalls=0,readAfterCommit=false,failCompatibilityRead=false,requestCommitted=false;
const query=(table)=>{let keys,id,limit,columns;const q={select(value){columns=value;return q},eq(k,v){id=v;return q},in(k,v){keys=v;return q},limit(v){limit=v;return q},single(){return run(true)},maybeSingle(){return run(true)},then(resolve,reject){return run(false).then(resolve,reject)}};
 async function run(single){
  if(table==='profiles')return {data:{...actor,status:profileStatus},error:null};
  if(table==='paneer_traceability_commands'){const rows=(await db.query('select id from paneer_traceability_commands where ($1::text is null or id=$1) limit $2',[id??null,limit??1])).rows;return {data:single?rows[0]??null:rows,error:null};}
  if(table==='app_state'){
   if(requestCommitted){readAfterCommit=true;if(failCompatibilityRead)return {data:null,error:{code:'PGRST003',message:'Simulated post-commit compatibility read timeout'}};}
   return {data:(await db.query('select key,value,version::int from app_state where key=any($1)',[keys])).rows,error:null};
  }
  throw Error('Unexpected test table '+table);
 }return q;};
const api={auth:{getUser:async()=>({data:{user:authAllowed?{id:actor.id}:null},error:authAllowed?null:Error('No session')})},from:query,
 async rpc(name,args){assert.equal(name,'commit_paneer_traceability_v2');commitCalls++;await db.query("select set_config('request.jwt.claims','{\"role\":\"service_role\"}',false)");
  try{const data=(await db.query('select commit_paneer_traceability_v2($1,$2,$3,$4,$5) result',[args.actor_id,args.command,JSON.stringify(args.expected),JSON.stringify(args.changes),JSON.stringify(args.command_result)])).rows[0].result;requestCommitted=true;return {data,error:null};}catch(error){return {data:null,error:{code:error.code,message:error.message}};}
 }};
// Only the local adapter is imported; no network access or real token is used.
 globalThis.__edgeClient=()=>api;globalThis.Deno={env:{get:()=> 'local-only'},serve:fn=>{handler=fn}};
const file=path.resolve('tmp/recovery-runtime/edge-under-test.mjs');await build({entryPoints:['supabase/functions/paneer-traceability/index.ts'],bundle:true,platform:'node',format:'esm',outfile:file,plugins:[{name:'local-only-client',setup(b){b.onResolve({filter:/^https:\/\/esm\.sh\//},args=>({path:args.path,namespace:'local-only'}));b.onLoad({filter:/.*/,namespace:'local-only'},()=>({contents:'export const createClient=()=>globalThis.__edgeClient();',loader:'js'}));}}],logLevel:'silent'});await import(pathToFileURL(file));
const preflight=await handler(new Request('http://localhost/functions/v1/paneer-traceability',{method:'OPTIONS',headers:{Origin:'https://vejoy-dairy.vercel.app','Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'authorization,apikey,content-type,x-client-info,x-region'}}));
assert.equal(preflight.status,200);assert.ok(preflight.headers.get('Access-Control-Allow-Headers').split(',').map(x=>x.trim()).includes('x-region'),'Regional browser requests require the x-region preflight permission');
async function send(body,authorization=true){requestCommitted=false;return handler(new Request('http://localhost/functions/v1/paneer-traceability',{method:'POST',headers:{'Content-Type':'application/json',...(authorization?{Authorization:'Bearer local-only'}:{})},body:JSON.stringify(body)}));}
const target=(await db.query("select value from app_state where key='vejoy_productionRounds'")).rows[0].value.find(r=>['D','C/S'].includes(r.type)&&!r.locked);
const command=id=>({id,kind:'activity',payload:{roundId:target.id,expectedRound:target,updates:{notes:'Edge protocol test'},event:{type:'recovery_test',stage:target.status,source:'correction',details:'Isolated Edge test'}}});
let response=await send({...command('edge-v2'),replyMode:'record_patch_v2'}),data=await response.json();assert.equal(response.status,200);assert.equal(data.ok,true);assert.ok(data.patches.length);assert.equal(readAfterCommit,false,'Compact client must not reread every collection after commit');
const beforeReplayCalls=commitCalls;response=await send({...command('edge-v2'),replyMode:'record_patch_v2'});data=await response.json();assert.equal(data.replayed,true);assert.equal(commitCalls,beforeReplayCalls+1);
response=await send(command('edge-v2'));data=await response.json();assert.equal(response.status,200);assert.equal(data.rows.length,6);assert.equal(readAfterCommit,true);
failCompatibilityRead=true;response=await send(command('edge-v2'));data=await response.json();assert.equal(data.uncertain,true,'A failed read after commit must not pretend the mutation rolled back');failCompatibilityRead=false;
response=await send({...command('edge-v2'),replyMode:'record_patch_v2'});data=await response.json();assert.equal(data.replayed,true);
const beforeDenied=commitCalls;response=await send(command('edge-denied'),false);assert.equal(response.status,401);authAllowed=false;response=await send(command('edge-denied'));assert.equal(response.status,401);authAllowed=true;profileStatus='pending';response=await send(command('edge-denied'));assert.equal(response.status,403);assert.equal(commitCalls,beforeDenied);
assert.equal((await db.query("select count(*)::int n from paneer_traceability_commands where id='edge-v2'")).rows[0].n,1);
// Actual client transport → actual handler → SQL: lose the first region's
// committed response, then reroute. No second source/audit effect is permitted.
profileStatus='approved';authAllowed=true;globalThis.window=new EventTarget();const regionalCalls=[];
globalThis.__regionalInvoke=async(name,options)=>{regionalCalls.push(options);const response=await send(options.body);const data=await response.json();assert.equal(response.status,200);
 return regionalCalls.length===1?{data:null,error:{message:'Simulated region response lost',context:{status:503}}}:{data,error:null};};
const transportFile=path.resolve('tmp/recovery-runtime/regional-transport-under-test.mjs');
await build({entryPoints:['src/traceability/transport.ts'],bundle:true,platform:'node',format:'esm',packages:'external',outfile:transportFile,plugins:[{name:'local-invocation',setup(b){b.onLoad({filter:/[/\\]lib[/\\]supabase\.ts$/},()=>({contents:'export const supabase={functions:{invoke:(...args)=>globalThis.__regionalInvoke(...args)}};',loader:'js'}));}}],logLevel:'silent'});
const {runTraceCommand}=await import(pathToFileURL(transportFile));
const current=(await db.query("select value from app_state where key='vejoy_productionRounds'")).rows[0].value.find(x=>x.id===target.id);
const beforeHistory=(await db.query('select count(*)::int n from app_state_history')).rows[0].n,beforeReceipts=(await db.query('select count(*)::int n from paneer_traceability_commands')).rows[0].n;
await runTraceCommand('activity',{roundId:current.id,expectedRound:current,updates:{notes:'Local regional fallback test'},event:{type:'recovery_test',stage:current.status,source:'correction',details:'Local regional fallback test'}});
assert.equal(regionalCalls.length,2);assert.equal(regionalCalls[0].region,'ap-south-1');assert.equal(regionalCalls[1].region,undefined);assert.deepEqual(regionalCalls[1].body,regionalCalls[0].body);
assert.equal((await db.query('select count(*)::int n from app_state_history')).rows[0].n,beforeHistory+1);assert.equal((await db.query('select count(*)::int n from paneer_traceability_commands')).rows[0].n,beforeReceipts+1);
console.log(JSON.stringify({actualEdgeHandler:true,compactClientNoFullPostCommitRead:true,legacyResponseCompatible:true,replayExactlyOnce:true,postCommitReadFailureUncertain:true,signInAndApprovalNotBypassed:true,regionalBrowserPreflightAllowed:true,regionalClientFallbackExactlyOnce:true,productionRequests:0}));await db.end();
