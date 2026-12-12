// Rebuilds ONLY the explicitly named local test database from a restricted copy.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
const runtime=path.resolve('tmp/recovery-runtime'),require=createRequire(path.join(runtime,'package.json'));
export const {Client}=require('pg');
require('pg').types.setTypeParser(20,value=>Number(value));
export const localConfig={host:'127.0.0.1',port:54329,user:'postgres',password:'local-recovery-only',database:'recovery_baseline'};
if(process.argv[1]===new URL(import.meta.url).pathname){
 const source=JSON.parse(await fs.readFile(path.join(runtime,'live-copy.json'),'utf8'));
 const admin=new Client({...localConfig,database:'postgres'});await admin.connect();
 const exists=await admin.query("select 1 from pg_database where datname='recovery_baseline'");
 if(exists.rowCount)throw Error('Local baseline already exists; use a fresh named clone instead of replacing it.');
 await admin.query('create database recovery_baseline');await admin.end();
 const db=new Client(localConfig);await db.connect();
 await db.query(`create schema auth; create schema extensions;
 create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
 create table auth.users(id uuid primary key,email text);
 create function auth.uid() returns uuid language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;
 create function auth.role() returns text language sql stable as $$select nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role'$$;
 create function auth.jwt() returns jsonb language sql stable as $$select nullif(current_setting('request.jwt.claims',true),'')::jsonb$$;
 grant usage on schema public,auth to anon,authenticated,service_role;
 grant execute on all functions in schema auth to anon,authenticated,service_role;`);
 for(const e of source.enums)await db.query(`create type public."${e.name}" as enum (${e.labels.map(l=>"'"+l.replaceAll("'","''")+"'").join(',')})`);
 for(const sql of source.sequences||[])await db.query(sql);
 for(const table of source.tables)await db.query(table.ddl);
 // Identity counters are local metadata, not production rows.
 await db.query("alter table app_state_history alter column id set default nextval('app_state_history_id_seq'); alter table instruction_audit alter column id set default nextval('instruction_audit_id_seq');");
 for(const sql of source.constraints||[])await db.query(sql);
 for(const sql of source.indexes||[])await db.query(sql);
 // PL/pgSQL bodies may refer to functions defined later in the same snapshot.
 await db.query('set check_function_bodies=off');
 for(const f of source.functions)await db.query(f.definition);
 for(const p of source.profiles){await db.query('insert into auth.users(id) values($1)',[p.id]);await db.query('insert into profiles(id,username,role,status) values($1,$2,$3,$4)',[p.id,p.username,p.role,p.status]);}
 // Import committed records before attaching guards, then leave ALL live guards enabled.
 for(const row of source.state)await db.query('insert into app_state(key,value,version,updated_at,updated_by) values($1,$2,$3,$4,$5)',[row.key,JSON.stringify(row.value),row.version,row.updated_at,row.updated_by]);
 for(const sql of source.triggers||[])await db.query(sql);
 for(const t of source.tables)if(t.rls)await db.query(`alter table public."${t.name}" enable row level security`);
 for(const p of source.policies||[])await db.query(`create policy "${p.name.replaceAll('"','""')}" on public."${p.table}" for ${p.cmd} to ${p.roles.map(r=>'"'+r+'"').join(',')}${p.qual?' using ('+p.qual+')':''}${p.check?' with check ('+p.check+')':''}`);
 for(const g of source.grants||[])await db.query(`grant ${g.privilege} on public."${g.table}" to "${g.grantee}"`);
 await db.query('revoke execute on all functions in schema public from public');
 for(const sql of source.functionGrants||[])await db.query(sql);
 const counts=await db.query("select key,jsonb_array_length(value) records from app_state where jsonb_typeof(value)='array' order by key");
 console.log(JSON.stringify({database:localConfig.database,loaded:counts.rows,functions:source.functions.length,triggers:source.triggers.length,productionWrites:0}));await db.end();
}
