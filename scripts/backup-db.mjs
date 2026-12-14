// 每日备份：pg_dump 到 backup/，保留最近 14 份
// 用法：node scripts/backup-db.mjs
import {readFile, mkdir, readdir, stat, unlink} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const run = promisify(execFile);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pgBin = process.env.PG_BIN || 'F:/PostgreSQL/bin';
const cfg = JSON.parse(await readFile(path.join(root, 'local-db', 'app-config.json'), 'utf8'));
const dir = path.join(root, 'backup');
await mkdir(dir, {recursive: true});

const stamp = new Date().toLocaleString('sv-SE').replace(/[: ]/g, '-').slice(0, 16);
const file = path.join(dir, `zhongyu-${stamp}.sql`);

await run(path.join(pgBin, 'pg_dump.exe'), [
  '-h', '127.0.0.1', '-p', '55432', '-U', cfg.user, '-d', 'zhongyu_test',
  '--no-owner', '--no-privileges', '-f', file
], {env: {...process.env, PGPASSWORD: cfg.password}});

const s = await stat(file);
console.log(`✓ 备份完成：${file}（${(s.size / 1024).toFixed(0)} KB）`);

const keep = Number(process.env.KEEP || 14);
const files = (await readdir(dir)).filter(f => f.startsWith('zhongyu-') && f.endsWith('.sql')).sort();
for (const old of files.slice(0, Math.max(0, files.length - keep))) {
  await unlink(path.join(dir, old));
  console.log(`- 已清理旧备份：${old}`);
}
console.log(`当前保留 ${Math.min(files.length, keep)} 份备份。`);
