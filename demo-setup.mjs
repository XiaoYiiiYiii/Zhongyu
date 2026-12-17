import pg from 'pg';
import fs from 'node:fs';
import crypto from 'node:crypto';
const PG='F:/PostgreSQL/bin';
const client=(db='zhongyu_demo')=>new pg.Client({host:'127.0.0.1',port:55433,database:db,user:'postgres'});
// 1) 应用角色
const root=client('postgres');await root.connect();
const pw=crypto.randomBytes(18).toString('base64url');
const exists=await root.query("SELECT 1 FROM pg_roles WHERE rolname='zhongyu_app'");
if(!exists.rows.length)await root.query(`CREATE ROLE zhongyu_app LOGIN PASSWORD '${pw}'`);
else await root.query(`ALTER ROLE zhongyu_app PASSWORD '${pw}'`);
await root.end();
fs.writeFileSync('local-db/demo-app.json',JSON.stringify({host:'127.0.0.1',port:55433,database:'zhongyu_demo',user:'zhongyu_app',password:pw},null,2));
console.log('role ok, config written');
