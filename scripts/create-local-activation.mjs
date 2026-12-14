import {readFile,writeFile,chmod} from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cfg=JSON.parse(await readFile(path.join(root,'local-db','app-config.json'),'utf8'));
if(cfg.host!=='127.0.0.1'||cfg.database!=='zhongyu_test')throw Error('只允许本机测试库');
const c=new pg.Client(cfg);await c.connect();
try{
 await c.query('BEGIN');
 await c.query('UPDATE local_setup_tokens SET consumed_at=now() WHERE consumed_at IS NULL');
 const code=crypto.randomBytes(30).toString('base64url');
 await c.query("INSERT INTO local_setup_tokens(token_hash,expires_at) VALUES($1,now()+interval '24 hours')",[crypto.createHash('sha256').update(code).digest('hex')]);
 await c.query('COMMIT');
 const file=path.join(root,'local-db','activation-code.txt');
 await writeFile(file,'本机一次性激活码（24小时内有效，使用后作废）：\n'+code+'\n请勿截图、分享或上传。\n',{mode:0o600});
 await chmod(file,0o600);
 console.log('本机激活码已生成：local-db/activation-code.txt（不在终端输出内容）');
}catch(e){await c.query('ROLLBACK').catch(()=>{});throw e}finally{await c.end()}
