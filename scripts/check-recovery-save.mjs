// Exercises the actual React hook against the actual recovery SQL on localhost.
import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import {build} from 'esbuild';import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';
import {Client,localConfig} from './recovery-bootstrap.mjs';
const require=createRequire(path.resolve('package.json')),React=require('react'),{create,act}=require('react-test-renderer');
const database='recovery_hook_'+Date.now(),admin=new Client({...localConfig,database:'postgres'});await admin.connect();await admin.query('create database '+database+' template recovery_baseline');await admin.end();
const db=new Client({...localConfig,database});await db.connect();await db.query(await fs.readFile('supabase/migrations/20261212122308_production_save_recovery_v2.sql','utf8'));
const actor=(await db.query("select id from profiles where role='owner' and status='approved' limit 1")).rows[0].id;
await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({role:'authenticated',sub:actor})]);
const key='vejoy_utilityLogs',original=(await db.query('select value from app_state where key=$1',[key])).rows[0].value;
let observer,setValue,value,live,reads=0,writes=0,cacheWrites=0,lost=0,reject=false,hold,readHold;
const wait=async()=>{for(let i=0;i<40;i++)await new Promise(r=>setTimeout(r,2));};
globalThis.window=Object.assign(new EventTarget(),{localStorage:{getItem:()=>null,setItem:()=>cacheWrites++}});
globalThis.__recoveryClient={from:()=>{let k;const q={select(){return q},eq(name,v){if(name==='key')k=v;return q},abortSignal(){return q},async maybeSingle(){reads++;if(readHold)await new Promise(resolve=>{readHold=resolve});return {data:(await db.query('select key,value,version::int from app_state where key=$1',[k])).rows[0],error:null}}};return q;},
 rpc(name,{request}){return {async abortSignal(){writes++;if(reject)return {data:null,error:{code:'23514',message:'Intentional guard rejection'}};
 const result=await db.query('select commit_app_state_records($1) reply',[request]);
 if(hold)await new Promise(r=>{hold=r});
 if(lost>0){lost--;return {data:null,error:{code:'',message:'Simulated lost response'}};}
 return {data:result.rows[0].reply,error:null};}};},
 channel:()=>({on(type,filter,cb){live=cb;return this},subscribe(){return this}}),removeChannel:async()=>{}};
const file=path.resolve('tmp/recovery-runtime/hook-under-test.mjs');
await build({entryPoints:['src/hooks/useSupabaseState.ts'],bundle:true,platform:'node',format:'esm',outfile:file,external:['react'],plugins:[{name:'local-sql-adapter',setup(b){b.onLoad({filter:/[/\\]lib[/\\]supabase\.ts$/},()=>({contents:'export const supabase=globalThis.__recoveryClient;',loader:'js'}))}}],logLevel:'silent'});
const {useSupabaseState}=await import(pathToFileURL(file));
function Probe(){[value,setValue]=useSupabaseState(key,[]);return React.createElement('span',null,value.length);}
await act(async()=>{observer=create(React.createElement(Probe));await wait();});assert.deepEqual(value,original);
let acknowledged=false;hold=true;let pending;
await act(async()=>{pending=setValue(v=>[...v,{id:'recovery-hook-a',date:'2026-12-12',notes:'test'}]).then(()=>{acknowledged=true});await wait();});
assert.equal(acknowledged,false,'The form cannot claim success before the server reply');assert.equal(typeof hold,'function');
await act(async()=>{const release=hold;hold=null;release();await pending;});assert.equal(acknowledged,true);
const count=async()=>(await db.query("select count(*)::int n from paneer_traceability_commands where id like 'state:%'")).rows[0].n;
const beforeLost=await count();lost=1;
await act(async()=>{await setValue(v=>[...v,{id:'recovery-hook-lost',date:'2026-12-12',notes:'lost reply'}]);});
assert.equal(await count(),beforeLost+1,'Lost response must replay exactly one operation');
assert.equal(value.filter(x=>x.id==='recovery-hook-lost').length,1);
const beforeRejected=structuredClone(value);reject=true;const oldError=console.error;console.error=()=>{};
try{await act(async()=>{await assert.rejects(setValue(v=>v.map(x=>x.id==='recovery-hook-a'?{...x,notes:'must not save'}:x)),/Intentional guard rejection/);});}finally{reject=false;console.error=oldError;}
assert.deepEqual(value,beforeRejected,'Rejected optimistic data must restore authoritative state');
const current=(await db.query('select version::int,value from app_state where key=$1',[key])).rows[0];
await db.query('select commit_app_state_records($1)',[{id:'hook-other-device',key,records:[{id:'recovery-other-device',before:null,after:{id:'recovery-other-device',notes:'Other staff'}}]}]);
readHold=true;
await act(async()=>{let timeout;try{await Promise.race([setValue(v=>v.map(x=>x.id==='recovery-hook-a'?{...x,notes:'confirmed local edit'}:x)),new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('Confirmed save waited on background collection refresh')),1000);})]);}finally{clearTimeout(timeout);}});
assert.equal(typeof readHold,'function','Version gap schedules a separate refresh');
await act(async()=>{const release=readHold;readHold=null;release();await wait();});
assert.ok(value.some(x=>x.id==='recovery-other-device'),'A version gap must recover the other device’s entry');
const real=(await db.query('select key,version::int,value from app_state where key=$1',[key])).rows[0];
const beforeReads=reads;await act(async()=>{live({new:{key,version:real.version+1}});await wait();});assert.ok(reads>beforeReads);
assert.equal(cacheWrites,0,'Production state must not be serialized into localStorage during saves');
for(const record of original)assert.deepEqual(value.find(x=>x.id===record.id),record);
console.log(JSON.stringify({acknowledgementWaitsForServer:true,rejectionReachesForm:true,lostResponseExactlyOnce:true,missedStaffUpdateRecovered:true,incompleteRealtimeSafe:true,confirmationDoesNotWaitForGapRefresh:true,cacheWrites,reads,writes,productionRequests:0}));
act(()=>observer.unmount());await db.end();
