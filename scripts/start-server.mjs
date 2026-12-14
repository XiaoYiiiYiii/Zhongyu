// 服务端模式：监听 0.0.0.0，让同一局域网内的电脑/手机访问
// 用法：node scripts/start-server.mjs   （或双击 启动服务端.bat）
import {readFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT || 3000);

const cfg = JSON.parse(await readFile(path.join(root, 'local-db', 'app-config.json'), 'utf8'));
if (cfg.host !== '127.0.0.1' || cfg.port !== 55432) throw new Error('本机数据库配置不匹配，已拒绝启动');

const dbOk = await new Promise(resolve => {
  const s = net.connect(55432, '127.0.0.1');
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
  s.setTimeout(1500, () => { s.destroy(); resolve(false); });
});
if (!dbOk) {
  console.error('✗ 连不上本机 PostgreSQL（127.0.0.1:55432）。请先启动服务 zhongyu-postgres-17。');
  process.exit(1);
}

const url = new URL('postgresql://127.0.0.1:55432/zhongyu_test');
url.username = cfg.user; url.password = cfg.password;

const child = spawn(process.execPath, ['server.js'], {
  cwd: root,
  env: {...process.env, DATABASE_URL: url.toString(), HOST: '0.0.0.0', PORT: String(PORT)},
  stdio: ['ignore', 'inherit', 'inherit']
});

const ips = Object.values(os.networkInterfaces()).flat()
  .filter(i => i && i.family === 'IPv4' && !i.internal)
  .map(i => i.address);

setTimeout(() => {
  console.log('\n================ 中宇物流调度系统 · 服务端模式 ================');
  console.log(`本机访问：  http://127.0.0.1:${PORT}/`);
  for (const ip of ips) console.log(`局域网访问：http://${ip}:${PORT}/`);
  console.log('手机连同一个 Wi-Fi，用上面的“局域网访问”地址即可。');
  console.log('关闭本窗口 = 停止服务（数据库服务不受影响）。');
  console.log('==============================================================\n');
}, 1200);

child.on('exit', code => { console.log('服务已退出，代码', code); process.exitCode = code ?? 1; });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
