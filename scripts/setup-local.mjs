import {readFile,writeFile,mkdir,chmod} from 'node:fs/promises';
import {createInterface} from 'node:readline/promises';
import {stdin,stdout} from 'node:process';
import crypto from 'node:crypto';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const configPath=path.join(root,'local-db','app-config.json');
const rl=createInterface({input:stdin,output:stdout});
let password,phone,adminPassword,adminName;
try{
  password=(await rl.question('本机 PostgreSQL postgres 密码（只在此终端输入，不会回显到聊天；当前终端可能显示输入）：')).trim();
  phone=(await rl.question('新管理员手机号（11位，以1开头）：')).trim();
  adminName=(await rl.question('管理员姓名（回车使用“管理员”）：')).trim()||'管理员';
  adminPassword=(await rl.question('新管理员登录密码（至少12位；当前终端可能显示输入）：')).trim();
}finally{rl.close()}
if(!password||!/^1\d{10}$/.test(phone)||adminPassword.length<12){console.error('输入不符合要求，未创建账号');process.exit(1)}
const admin=new pg.Client({host:'127.0.0.1',port:55432,user:'postgres',password,database:'zhongyu_test'});
let appPassword=crypto.randomBytes(36).toString('base64url');
try{
  await admin.connect();
  await admin.query('BEGIN');
  const role='zhongyu_app';
  const exists=await admin.query('SELECT 1 FROM pg_roles WHERE rolname=$1',[role]);
  if(!exists.rowCount)await admin.query(`CREATE ROLE ${role} LOGIN`);
  await admin.query(`ALTER ROLE ${role} WITH PASSWORD '${appPassword}'`);
  await admin.query(`GRANT CONNECT ON DATABASE zhongyu_test TO ${role}`);
  await admin.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
  await admin.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ${role}`);
  await admin.query(`GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role}`);
  const org=await admin.query("INSERT INTO organizations(name,kind) VALUES('中宇物流','operator') ON CONFLICT(name) DO UPDATE SET name=EXCLUDED.name RETURNING id");
  const hash=await bcrypt.hash(adminPassword,12);
  const existing=await admin.query('SELECT id FROM users WHERE phone=$1',[phone]);
  if(existing.rowCount)throw Error('手机号已存在；不会覆盖现有账号');
  const user=await admin.query("INSERT INTO users(organization_id,phone,name,password_hash,role) VALUES($1,$2,$3,$4,'admin') RETURNING id",[org.rows[0].id,phone,adminName,hash]);
  await mkdir(path.dirname(configPath),{recursive:true});
  const config={host:'127.0.0.1',port:55432,database:'zhongyu_test',user:role,password:appPassword};
  await writeFile(configPath,JSON.stringify(config,null,2)+'\n',{flag:'wx',mode:0o600});
  await chmod(configPath,0o600);
  await admin.query('COMMIT');
  const app=new pg.Client(config);await app.connect();try{await app.query('SELECT 1')}finally{await app.end()}
  console.log('本机应用账号与管理员已创建；管理员 ID:',user.rows[0].id,'。连接文件保存在 local-db/app-config.json（勿分享）。');
}catch(e){try{await admin.query('ROLLBACK')}catch{}console.error('初始化失败：',e.message);process.exitCode=1}finally{await admin.end().catch(()=>{})}
