// Test infrastructure only. Never accepts a remote database URL.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
const runtime=path.resolve('tmp/recovery-runtime');
const require=createRequire(path.join(runtime,'package.json'));
const EmbeddedPostgres=require('embedded-postgres').default;
const pg=new EmbeddedPostgres({databaseDir:path.join(runtime,'pgdata'),user:'postgres',password:'local-recovery-only',
 port:54329,persistent:true,autoRehydrateSymlinks:true,
 postgresFlags:['-h','127.0.0.1','-k','/private/tmp','-c','deadlock_timeout=100ms'],
 onLog:message=>console.log(String(message).trim()),onError:message=>console.error(String(message))});
if(!await fs.stat(path.join(runtime,'pgdata','PG_VERSION')).catch(()=>null))await pg.initialise();
await pg.start();
console.log('Isolated PostgreSQL 17.11 ready on 127.0.0.1:54329. No production connection.');
process.on('SIGTERM',async()=>{await pg.stop();process.exit()});
process.on('SIGINT',async()=>{await pg.stop();process.exit()});
await new Promise(()=>{});
