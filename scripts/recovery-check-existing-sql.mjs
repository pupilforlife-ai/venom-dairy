// Existing business regressions, executed only on a new localhost database.
import assert from 'node:assert/strict';import fs from 'node:fs/promises';import {Client,localConfig} from './recovery-bootstrap.mjs';
const database='recovery_business_'+Date.now(),admin=new Client({...localConfig,database:'postgres'});await admin.connect();await admin.query('create database '+database+' template recovery_baseline');await admin.end();
const db=new Client({...localConfig,database});await db.connect();await db.query(await fs.readFile('supabase/migrations/20261212122308_production_save_recovery_v2.sql','utf8'));
const files=(await fs.readdir('supabase/tests')).filter(x=>x.endsWith('.sql')&&!['paneer_traceability.sql','save_performance.sql'].includes(x));
const results=[];for(const file of files){try{await db.query(await fs.readFile('supabase/tests/'+file,'utf8'));results.push({file,passed:true});}catch(error){await db.query('rollback');results.push({file,passed:false,code:error.code,message:error.message,context:error.where?.slice(0,900)});}}
console.log(JSON.stringify({results,productionWrites:0},null,2));await db.end();assert.ok(results.every(x=>x.passed),'Existing SQL regressions must all pass');
