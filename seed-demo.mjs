// 演示库种子数据：覆盖四项验收
import pg from 'pg';
import fs from 'node:fs';
import bcrypt from 'bcryptjs';

const cfg = JSON.parse(fs.readFileSync('local-db/demo-app.json', 'utf8'));
const c = new pg.Client({host: cfg.host, port: cfg.port, database: cfg.database, user: 'postgres'});
await c.connect();

// 清空（仅演示库）
await c.query(`TRUNCATE receipts,trip_waybills,trips,waybills,vehicle_snooze,status_events,audit_logs,auth_sessions,number_counters,catalog_entries,vehicles,users,organizations RESTART IDENTITY CASCADE`);

const org = (await c.query("INSERT INTO organizations(name,kind) VALUES('中宇物流','operator'),('玻璃厂甲','shipper') RETURNING id,name")).rows;
const opId = org[0].id, shId = org[1].id;
const hash = await bcrypt.hash('Demo12345678', 10);

const mkUser = async (phone, name, role, orgId) =>
  (await c.query("INSERT INTO users(organization_id,phone,name,password_hash,role) VALUES($1,$2,$3,$4,$5) RETURNING id", [orgId, phone, name, hash, role])).rows[0].id;

const admin = await mkUser('13900000001', '演示管理员', 'admin', opId);
const disp  = await mkUser('13900000002', '演示调度', 'dispatcher', opId);
const d1 = await mkUser('13900000011', '王建国', 'driver', opId);
const d2 = await mkUser('13900000012', '李海涛', 'driver', opId);
const d3 = await mkUser('13900000013', '赵明亮', 'driver', opId);
const d4 = await mkUser('13900000014', '孙志强', 'driver', opId);
const d5 = await mkUser('13900000015', '周文斌', 'driver', opId);
const cust = await mkUser('13900000021', '货主甲', 'customer', shId);

const mkVehicle = async (plate, len, driverId, status, route, active = true) =>
  (await c.query("INSERT INTO vehicles(plate,length_m,capacity_t,driver_user_id,status,usual_route,active) VALUES($1,$2,30,$3,$4,$5,$6) RETURNING id",
    [plate, len, driverId, status, route, active])).rows[0].id;

// 13米 ×3、9.6米 ×2、6.8米 ×1
const v1 = await mkVehicle('浙A11111', 13, d1, '在用', '杭州→上海');
const v2 = await mkVehicle('浙A22222', 13, d2, '在用', '杭州→宁波');
const v3 = await mkVehicle('浙A33333', 9.6, d3, '在用', '杭州→苏州');
const v4 = await mkVehicle('浙A44444', 9.6, d4, '维修', '杭州→合肥');
const v5 = await mkVehicle('浙A55555', 6.8, d5, '在用', '杭州→嘉兴');
const v6 = await mkVehicle('浙A66666', 13, d1, '停用', '杭州→南京', false);

const H = 3600000;
const now = Date.now();
const iso = ms => new Date(ms).toISOString();

const mkBill = async (no, date, veh, len, route) =>
  (await c.query(`INSERT INTO waybills(waybill_no,business_date,shipper_id,cargo_name,specification,pieces,frames,batch_no,
    pickup_address,delivery_address,route_name,required_length_m,order_status,created_by,arrival_date,planned_vehicle_id)
    VALUES($1,$2,$3,'浮法玻璃','1830×2440',120,6,'B20261201','杭州仓','上海仓',$4,$5,'已下单',$6,$2,$7) RETURNING id`,
    [no, date, shId, route, len, admin, veh])).rows[0].id;

// A: 13米 v1 —— 已派车、已发、在途（忙，不出现在闲置）
const bA = await mkBill('YD-DEMO-001', '2026-12-16', v1, 13, '杭州→上海');
const tripA = (await c.query("INSERT INTO trips(trip_no,vehicle_id,driver_user_id,status,departed_at) VALUES('CC-DEMO-001',$1,$2,'在途',$3) RETURNING id", [v1, d1, iso(now - 6 * H)])).rows[0].id;
await c.query("INSERT INTO trip_waybills(waybill_id,trip_id,loaded_pieces,loaded_frames) VALUES($1,$2,120,6)", [bA, tripA]);
await c.query("UPDATE waybills SET order_status='已发',sent_at=$2 WHERE id=$1", [bA, iso(now - 6 * H)]);

// B: 13米 v2 —— 在卸 13 小时仍无签收（应判闲置并标黄）
const bB = await mkBill('YD-DEMO-002', '2026-12-16', v2, 13, '杭州→宁波');
const tripB = (await c.query("INSERT INTO trips(trip_no,vehicle_id,driver_user_id,status,departed_at,arrived_at,unloading_at) VALUES('CC-DEMO-002',$1,$2,'在卸',$3,$4,$5) RETURNING id",
  [v2, d2, iso(now - 20 * H), iso(now - 14 * H), iso(now - 13 * H)])).rows[0].id;
await c.query("INSERT INTO trip_waybills(waybill_id,trip_id,loaded_pieces,loaded_frames) VALUES($1,$2,110,6)", [bB, tripB]);
await c.query("UPDATE waybills SET order_status='已发',sent_at=$2 WHERE id=$1", [bB, iso(now - 20 * H)]);

// C: 9.6米 v3 —— 已签收（receipts 有记录）→ 应回池，空闲 5 小时
const bC = await mkBill('YD-DEMO-003', '2026-12-16', v3, 9.6, '杭州→苏州');
const tripC = (await c.query("INSERT INTO trips(trip_no,vehicle_id,driver_user_id,status,departed_at,arrived_at,unloading_at,returned_at) VALUES('CC-DEMO-003',$1,$2,'空车返回',$3,$4,$5,$6) RETURNING id",
  [v3, d3, iso(now - 30 * H), iso(now - 12 * H), iso(now - 9 * H), iso(now - 5 * H)])).rows[0].id;
await c.query("INSERT INTO trip_waybills(waybill_id,trip_id,loaded_pieces,loaded_frames) VALUES($1,$2,90,5)", [bC, tripC]);
await c.query("UPDATE waybills SET order_status='已发',sent_at=$2 WHERE id=$1", [bC, iso(now - 30 * H)]);
await c.query("INSERT INTO receipts(waybill_id,signer,signer_phone,received_pieces,received_at,created_by) VALUES($1,'上海仓收货员','13700000001',90,$2,$3)", [bC, iso(now - 5 * H), admin]);

// D: 6.8米 v5 —— 从无运单，空闲时长按建档算（30 小时前建档）
await c.query("UPDATE vehicles SET created_at=$2 WHERE id=$1", [v5, iso(now - 30 * H)]);

// E: 13米 v1 之外，再造一辆"被预选占用"的车（开单未派车）→ 不应出现在闲置
const v7 = await mkVehicle('浙A77777', 9.6, d4, '在用', '杭州→绍兴');
await mkBill('YD-DEMO-004', '2026-12-16', v7, 9.6, '杭州→绍兴');

// 设置项
await c.query("UPDATE app_settings SET value='12' WHERE key='unloading_timeout_hours'");
// 只有 YD-DEMO-004 保留 planned_vehicle_id（预选占用），已派车的单清空
await c.query("UPDATE waybills SET planned_vehicle_id=NULL WHERE waybill_no IN ('YD-DEMO-001','YD-DEMO-002','YD-DEMO-003')");

const chk = await c.query(`SELECT
  (SELECT count(*) FROM vehicles) v,
  (SELECT count(*) FROM vehicles WHERE status='在用') active,
  (SELECT count(*) FROM waybills) b,
  (SELECT count(*) FROM trips) t,
  (SELECT count(*) FROM receipts) r`);
console.log('seed ok', chk.rows[0]);
console.log('账号：13900000001 演示管理员(admin) / 13900000002 演示调度(dispatcher)，密码统一 Demo12345678');
await c.end();
