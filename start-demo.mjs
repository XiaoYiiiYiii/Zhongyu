import {spawn} from 'node:child_process';
import fs from 'node:fs';
const cfg=JSON.parse(fs.readFileSync('local-db/demo-app.json','utf8'));
const url=new URL('postgresql://127.0.0.1:55433/zhongyu_demo');
url.username=cfg.user;url.password=cfg.password;
const child=spawn(process.execPath,['server.js'],{cwd:process.cwd(),env:{...process.env,DATABASE_URL:url.toString(),HOST:'127.0.0.1',PORT:'3100',LOCAL_SETUP_ENABLED:'0'},stdio:'inherit'});
for(const s of ['SIGINT','SIGTERM'])process.on(s,()=>child.kill(s));
