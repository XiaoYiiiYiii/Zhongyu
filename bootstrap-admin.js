import pg from 'pg';
import bcrypt from 'bcryptjs';
import readline from 'node:readline/promises';
import {stdin as input,stdout as output} from 'node:process';
const rl=readline.createInterface({input,output});
let phone,name,password;
try{phone=(await rl.question('管理员手机号：')).trim();name=(await rl.question('管理员姓名（回车为“管理员”）：')).trim()||'管理员';password=process.env.BOOTSTRAP_ADMIN_PASSWORD||await rl.question('初始密码（至少12位；输入会显示，建议使用安全终端）：')}finally{rl.close()}
if(!/^1\d{10}$/.test(phone||'')||!password||password.length<12){console.error('手机号须为11位，密码至少12位');process.exit(1)}
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.PGSSL==='true'?{rejectUnauthorized:true}:undefined});
try{let c=await pool.connect();try{await c.query('BEGIN');let o=await c.query("INSERT INTO organizations(name,kind) VALUES('中宇物流','operator') ON CONFLICT(name) DO UPDATE SET name=EXCLUDED.name RETURNING id");let hash=await bcrypt.hash(password,12);let u=await c.query("INSERT INTO users(organization_id,phone,name,password_hash,role) VALUES($1,$2,$3,$4,'admin') ON CONFLICT(phone) DO NOTHING RETURNING id",[o.rows[0].id,phone,name,hash]);if(!u.rowCount)throw Error('该手机号已存在，未覆盖现有账号');await c.query('COMMIT');console.log('管理员账号已创建，ID:',u.rows[0].id)}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}catch(e){console.error(e.message);process.exitCode=1}finally{await pool.end()}
