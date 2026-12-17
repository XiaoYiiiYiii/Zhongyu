// 演示库基础资料档案（提货/送货地址、线路、货名、规格、批号）
import pg from 'pg';
import fs from 'node:fs';

const cfg = JSON.parse(fs.readFileSync('local-db/demo-app.json', 'utf8'));
const c = new pg.Client({host: cfg.host, port: cfg.port, database: cfg.database, user: 'postgres'});
await c.connect();

const entries = [
  ['pickup_address', ['杭州仓', '杭州二仓']],
  ['delivery_address', ['上海仓', '宁波仓', '苏州仓', '嘉兴仓', '绍兴仓', '合肥仓', '南京仓']],
  ['route_name', ['杭州→上海', '杭州→宁波', '杭州→苏州', '杭州→嘉兴', '杭州→绍兴', '杭州→合肥', '杭州→南京']],
  ['cargo_name', ['浮法玻璃', '钢化玻璃', '中空玻璃']],
  ['specification', ['1830×2440', '2000×2500', '1650×2200']],
  ['batch_no', ['B20261201', 'B20261202', 'B20261203']]
];

for (const [kind, values] of entries) {
  for (const v of values) {
    await c.query(
      `INSERT INTO catalog_entries(kind,value,active)
       SELECT $1,$2,true
       WHERE NOT EXISTS (SELECT 1 FROM catalog_entries WHERE kind=$1 AND value=$2 AND deleted_at IS NULL)`,
      [kind, v]);
  }
}
await c.query("UPDATE organizations SET active=true WHERE kind='shipper'");

const rows = await c.query("SELECT kind, count(*)::int n FROM catalog_entries WHERE active GROUP BY kind ORDER BY kind");
console.log('档案:', rows.rows.map(r => r.kind + '=' + r.n).join(' '));
await c.end();
