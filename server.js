import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import {buildXlsx} from './lib/xlsx.js';
import {readXlsx,readCsv} from './lib/xlsx-read.js';
import {idleCompute} from './lib/idle.js';

const root=path.dirname(fileURLToPath(import.meta.url));
const PORT=Number(process.env.PORT||3000);
const HOST=process.env.HOST||'127.0.0.1';
const LOCAL_SETUP_ENABLED=process.env.LOCAL_SETUP_ENABLED==='1'&&HOST==='127.0.0.1';
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.PGSSL==='true'?{rejectUnauthorized:true}:undefined});
const lengthOptions=[6.8,9.6,13];
const catalogKinds=['cargo_name','specification','batch_no','pickup_address','delivery_address','route_name'];
const catalogLabelsServer={cargo_name:'货名',specification:'规格',batch_no:'批号',pickup_address:'提货地址',delivery_address:'送货地址',route_name:'线路'};
const tripStates=['待派车','等平台点单','在途','在卸','空车返回'];
const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data))};
const fail=(status,message)=>Object.assign(new Error(message),{status});
const assert=(condition,message,status=400)=>{if(!condition)throw fail(status,message)};
const parseId=x=>{const n=Number(x);assert(Number.isSafeInteger(n)&&n>0,'无效 ID');return n};
const maskPhone=p=>{const s=String(p||'');return s.length>=11?s.slice(0,3)+'****'+s.slice(7):s};
const strongPwd=pw=>typeof pw==='string'&&pw.length>=8&&pw.length<=128&&/[A-Za-z]/.test(pw)&&/[0-9]/.test(pw);
const APPLY_ROLES=['dispatcher','driver','customer'];
const hashToken=t=>crypto.createHash('sha256').update(t).digest('hex');
const cleanText=(x,max=250)=>{assert(typeof x==='string'&&x.trim()&&x.length<=max,'必填文本无效');return x.trim()};
const optional=(x,max=1000)=>x==null||x===''?null:cleanText(x,max);
const quantity=(n,positive=false)=>{assert(Number.isSafeInteger(n)&&(positive?n>0:n>=0),'数量须为有效整数');return n};
const db=async(q,args=[])=>pool.query(q,args);
async function body(req){let chunks=[],size=0;for await(const c of req){size+=c.length;if(size>4*1024*1024)throw fail(413,'请求体过大（上限 4MB）');chunks.push(c)}try{return JSON.parse(Buffer.concat(chunks).toString()||'{}')}catch{throw fail(400,'JSON 格式错误')}}
async function auth(req){let token=/^Bearer (.+)$/i.exec(req.headers.authorization||'')?.[1];assert(token,'请先登录',401);let r=await db(`SELECT u.id,u.name,u.phone,u.role,u.organization_id FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND u.active=true AND u.status='approved' AND u.deleted_at IS NULL`,[hashToken(token)]);assert(r.rowCount,'登录已失效',401);return r.rows[0]}
const allow=(u,roles)=>assert(roles.includes(u.role),'无操作权限',403);
async function tx(work){let c=await pool.connect();try{await c.query('BEGIN');let result=await work(c);await c.query('COMMIT');return result}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}
async function event(c,kind,id,action,oldv,newv,u,note=null){await c.query('INSERT INTO status_events(subject_type,subject_id,event_type,old_value,new_value,actor_id,note) VALUES($1,$2,$3,$4,$5,$6,$7)',[kind,id,action,oldv,newv,u.id,note]);await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,action,kind,id,note])}
async function createBill(u,b){allow(u,['admin','dispatcher']);let date=String(b.business_date||new Date().toISOString().slice(0,10));assert(/^\d{4}-\d{2}-\d{2}$/.test(date)&&!Number.isNaN(Date.parse(date)),'日期无效');let from=cleanText(b.pickup_address),to=cleanText(b.delivery_address),route=cleanText(b.route_name),len=Number(b.required_length_m);assert(lengthOptions.includes(len),'需求车型无效');
 const raw=Array.isArray(b.items)&&b.items.length?b.items:[{shipper_id:b.shipper_id,cargo_name:b.cargo_name,specification:b.specification,pieces:b.pieces,frames:b.frames,batch_no:b.batch_no,arrival_date:b.arrival_date,batch_note:b.batch_note}];assert(raw.length>=1&&raw.length<=50,'明细应为 1–50 行');
 const items=[];for(let i=0;i<raw.length;i++){const it=raw[i]||{},no=i+1;const shipper=parseId(it.shipper_id),name=cleanText(it.cargo_name),spec=cleanText(it.specification),pieces=quantity(it.pieces,true),frames=quantity(it.frames),batchNo=optional(it.batch_no,100),arrDate=optional(it.arrival_date,10),batchNote=optional(it.batch_note,1000);assert(!batchNo||arrDate,'第 '+no+' 行：选了批号必须填来货日期');if(arrDate)assert(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(arrDate),'第 '+no+' 行：来货日期格式应为 YYYY-MM-DD');items.push({no,shipper,name,spec,pieces,frames,batchNo,arrDate,batchNote})}
 return tx(async c=>{
  for(const [kind,value] of [['pickup_address',from],['delivery_address',to],['route_name',route]]){let found=await c.query('SELECT 1 FROM catalog_entries WHERE kind=$1 AND value=$2 AND active=true',[kind,value]);assert(found.rowCount,`${catalogLabelsServer[kind]} 请从启用的档案中选择`)}
  for(const it of items){let org=await c.query("SELECT id FROM organizations WHERE id=$1 AND kind='shipper' AND active=true",[it.shipper]);assert(org.rowCount,'第 '+it.no+' 行：货主不存在或已停用');for(const [kind,value] of [['cargo_name',it.name],['specification',it.spec]]){let found=await c.query('SELECT 1 FROM catalog_entries WHERE kind=$1 AND value=$2 AND active=true',[kind,value]);assert(found.rowCount,`第 ${it.no} 行：${catalogLabelsServer[kind]}请从启用的档案中选择`)}if(it.batchNo){let found=await c.query("SELECT 1 FROM catalog_entries WHERE kind='batch_no' AND value=$1 AND active=true",[it.batchNo]);assert(found.rowCount,'第 '+it.no+' 行：批号请从启用的档案中选择')}}
  const first=items[0];let seq=await c.query('INSERT INTO number_counters(day,current_value) VALUES($1,1) ON CONFLICT(day) DO UPDATE SET current_value=number_counters.current_value+1 RETURNING current_value',[date]);let no=`ZY${date.replaceAll('-','')}-${String(seq.rows[0].current_value).padStart(4,'0')}`;
  let r=await c.query(`INSERT INTO waybills(waybill_no,business_date,shipper_id,cargo_name,specification,pieces,frames,batch_no,pickup_address,delivery_address,route_name,required_length_m,special_requirements,notes,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *,to_char(business_date,'YYYY-MM-DD') AS business_date`,[no,date,first.shipper,first.name,first.spec,first.pieces,first.frames,first.batchNo,from,to,route,len,optional(b.special_requirements),optional(b.notes),u.id]);
  const wid=r.rows[0].id;let firstBackdated=false;
  for(const it of items){let backdated=false,baseDate=null;
   if(it.arrDate&&it.batchNo){await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',[it.batchNo]);const base=await c.query("SELECT to_char(arrival_date,'YYYY-MM-DD') AS d FROM cargo_arrivals WHERE batch_no=$1 AND deleted_at IS NULL AND arrival_date >= date_trunc('year',$2::date) AND arrival_date < date_trunc('year',$2::date)+interval '1 year' ORDER BY registered_at DESC LIMIT 1",[it.batchNo,it.arrDate]);if(base.rowCount){baseDate=base.rows[0].d;const diff=dayDiff(it.arrDate,baseDate);if(diff<0){assert(it.batchNote,'第 '+it.no+' 行 批号 '+it.batchNo+'：上次到货 '+baseDate+'，本次 '+it.arrDate+'，提前了 '+(-diff)+' 天，请填写备注说明原因');backdated=true}}}
   const ir=await c.query('INSERT INTO waybill_items(waybill_id,line_no,shipper_id,cargo_name,specification,batch_no,pieces,frames,arrival_date,batch_note,is_backdated,baseline_date) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id',[wid,it.no,it.shipper,it.name,it.spec,it.batchNo,it.pieces,it.frames,it.arrDate,it.batchNote,backdated,baseDate]);
   if(it.arrDate&&it.batchNo)await c.query('INSERT INTO cargo_arrivals(batch_no,shipper_id,cargo_name,specification,arrival_date,note,is_backdated,baseline_date,waybill_item_id,registered_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[it.batchNo,it.shipper,it.name,it.spec,it.arrDate,it.batchNote,backdated,baseDate,ir.rows[0].id,u.id]);
   if(it.no===1)firstBackdated=backdated}
  await c.query('UPDATE waybills SET arrival_date=$1,batch_note=$2,is_backdated=$3 WHERE id=$4',[first.arrDate,first.batchNote,firstBackdated,wid]);if(b.planned_vehicle_id){const pv=parseId(b.planned_vehicle_id);const chk=await c.query("SELECT 1 FROM vehicles WHERE id=$1 AND status='在用' AND deleted_at IS NULL",[pv]);assert(chk.rowCount,'预选车辆不可用');await c.query('UPDATE waybills SET planned_vehicle_id=$1 WHERE id=$2',[pv,wid])}
  await event(c,'waybill',wid,'建单',null,'已下单',u);return r.rows[0]})}
async function listBills(u,url){
 let date=url.searchParams.get('date')||new Date().toISOString().slice(0,10);
 assert(/^\d{4}-\d{2}-\d{2}$/.test(date),'日期无效');
 const {where,args,order}=billFilters(u,url,date);
 const r=await db(`SELECT w.*,to_char(w.business_date,'YYYY-MM-DD') AS business_date,o.name AS shipper_name,t.id AS trip_id,t.status AS trip_status,v.plate,v.length_m AS vehicle_length_m,rc.received_pieces,(SELECT COUNT(*)::int FROM waybill_items wi WHERE wi.waybill_id=w.id) AS item_count,(SELECT COUNT(DISTINCT wi.shipper_id)::int FROM waybill_items wi WHERE wi.waybill_id=w.id) AS shipper_count FROM waybills w JOIN organizations o ON o.id=w.shipper_id LEFT JOIN trip_waybills tw ON tw.waybill_id=w.id LEFT JOIN trips t ON t.id=tw.trip_id LEFT JOIN vehicles v ON v.id=t.vehicle_id LEFT JOIN receipts rc ON rc.waybill_id=w.id WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT 500`,args);
 return r.rows;
}
function billFilters(u,url,date){
 const todo=url.searchParams.get('todo');const where=todo?[]:['w.business_date=$1'],args=todo?[]:[date];
 if(todo){const H="COALESCE(NULLIF((SELECT value FROM app_settings WHERE key='unloading_timeout_hours'),'')::numeric,12)";const map={arrival_overdue:"w.order_status='已下单' AND EXISTS(SELECT 1 FROM waybill_items wi WHERE wi.waybill_id=w.id AND wi.arrival_date<=current_date)",arrival_soon:"w.order_status='已下单' AND EXISTS(SELECT 1 FROM waybill_items wi WHERE wi.waybill_id=w.id AND wi.arrival_date>current_date AND wi.arrival_date<=current_date+3)",unloading:`w.order_status<>'取消' AND t.status='在卸' AND t.unloading_at IS NOT NULL AND t.unloading_at<=now()-(${H}||' hours')::interval AND NOT EXISTS(SELECT 1 FROM receipts rc WHERE rc.waybill_id=w.id)`,unsigned:"w.order_status='已发' AND w.sent_at IS NOT NULL AND w.sent_at<=now()-interval '24 hours' AND NOT EXISTS(SELECT 1 FROM receipts rc WHERE rc.waybill_id=w.id)"};assert(map[todo],'待办筛选无效');where.push(map[todo])}
if(u.role==='customer')where.push(`w.shipper_id=$${args.push(u.organization_id)}`);
 if(u.role==='driver')where.push(`t.driver_user_id=$${args.push(u.id)}`);
 const shipper=url.searchParams.get('shipper_id');
 if(shipper){let id=parseId(shipper);if(u.role==='customer')assert(id===Number(u.organization_id),'无权查看其他货主',403);where.push(`w.shipper_id=$${args.push(id)}`)}
 const orderStatus=url.searchParams.get('status');if(orderStatus){assert(['已下单','已发','取消'].includes(orderStatus),'订单状态无效');where.push(`w.order_status=$${args.push(orderStatus)}`)}
 const vehicleStatus=url.searchParams.get('trip_status');if(vehicleStatus){assert(tripStates.includes(vehicleStatus)||vehicleStatus==='待派车','车辆状态无效');where.push(vehicleStatus==='待派车'?`(t.id IS NULL OR t.status=$${args.push(vehicleStatus)})`:`t.status=$${args.push(vehicleStatus)}`)}
 const plate=url.searchParams.get('plate');if(plate)where.push(`v.plate=$${args.push(cleanText(plate,30))}`);
 const route=url.searchParams.get('route');if(route)where.push(`w.route_name=$${args.push(cleanText(route,250))}`);
 const search=url.searchParams.get('q');if(search){const n=args.push('%'+search.slice(0,80)+'%');where.push(`(w.waybill_no ILIKE $${n} OR w.route_name ILIKE $${n} OR v.plate ILIKE $${n} OR o.name ILIKE $${n} OR w.cargo_name ILIKE $${n})`)}
 const sort=url.searchParams.get('sort')||'newest';const order={newest:'w.id DESC',oldest:'w.id ASC',shipper:'o.name ASC,w.id DESC',plate:'v.plate ASC NULLS LAST,w.id DESC',route:'w.route_name ASC,w.id DESC'}[sort];assert(order,'排序方式无效');
 return {where,args,order};
}
async function billDetail(u,id){let r=await db(`SELECT w.*,to_char(w.business_date,'YYYY-MM-DD') AS business_date,o.name AS shipper_name,tw.trip_id,t.status AS trip_status,v.plate,rc.signer,rc.received_pieces,rc.received_at,rc.exception_note FROM waybills w JOIN organizations o ON o.id=w.shipper_id LEFT JOIN trip_waybills tw ON tw.waybill_id=w.id LEFT JOIN trips t ON t.id=tw.trip_id LEFT JOIN vehicles v ON v.id=t.vehicle_id LEFT JOIN receipts rc ON rc.waybill_id=w.id WHERE w.id=$1`,[id]);assert(r.rowCount,'运单不存在',404);let b=r.rows[0];assert(u.role!=='customer'||Number(b.shipper_id)===Number(u.organization_id),'无权查看该运单',403);if(u.role==='driver'){let ok=await db('SELECT 1 FROM trip_waybills tw JOIN trips t ON t.id=tw.trip_id WHERE tw.waybill_id=$1 AND t.driver_user_id=$2',[id,u.id]);assert(ok.rowCount,'无权查看该运单',403)}let ev=await db('SELECT event_type,old_value,new_value,note,occurred_at FROM status_events WHERE subject_type=$1 AND subject_id=$2 ORDER BY id',['waybill',id]);const its=await db("SELECT wi.*,to_char(wi.arrival_date,'YYYY-MM-DD') AS arrival_date,to_char(wi.baseline_date,'YYYY-MM-DD') AS baseline_date,o.name AS shipper_name FROM waybill_items wi JOIN organizations o ON o.id=wi.shipper_id WHERE wi.waybill_id=$1 ORDER BY wi.line_no",[id]);return {...b,items:its.rows,events:ev.rows}}
async function createTrip(u,b){allow(u,['admin','dispatcher']);let vid=parseId(b.vehicle_id),eta=b.planned_return_at||null;return tx(async c=>{let v=await c.query('SELECT * FROM vehicles WHERE id=$1 AND active=true',[vid]);assert(v.rowCount,'车辆不存在');if(v.rows[0].driver_user_id){let driver=await c.query("SELECT 1 FROM users WHERE id=$1 AND role='driver' AND active=true",[v.rows[0].driver_user_id]);assert(driver.rowCount,'绑定司机已停用，请先更换司机')}let id=crypto.randomUUID().slice(0,8).toUpperCase();let r=await c.query('INSERT INTO trips(trip_no,vehicle_id,driver_user_id,planned_return_at) VALUES($1,$2,$3,$4) RETURNING *',['T-'+id,vid,v.rows[0].driver_user_id,eta]);await event(c,'trip',r.rows[0].id,'创建车次',null,'待派车',u);return r.rows[0]})}
async function assign(u,tripId,b){allow(u,['admin','dispatcher']);let wid=parseId(b.waybill_id);return tx(async c=>{let t=await c.query('SELECT t.*,v.length_m FROM trips t JOIN vehicles v ON v.id=t.vehicle_id WHERE t.id=$1 FOR UPDATE OF t',[tripId]);assert(t.rowCount,'车次不存在',404);let activeVehicle=await c.query('SELECT active,status FROM vehicles WHERE id=$1',[t.rows[0].vehicle_id]);assert(activeVehicle.rows[0]?.active,'该车辆已停用，不能再派车');assert(activeVehicle.rows[0]?.status==='在用','该车辆状态为'+(activeVehicle.rows[0]?.status||'未知')+'，不能派车');let w=await c.query('SELECT * FROM waybills WHERE id=$1 FOR UPDATE',[wid]);assert(w.rowCount,'运单不存在',404);let row=w.rows[0];assert(row.order_status!=='取消','取消单不可派车');assert(Number(row.required_length_m)===Number(t.rows[0].length_m),'需求车型与车次车型不匹配');let previous=await c.query('SELECT trip_id FROM trip_waybills WHERE waybill_id=$1',[wid]);const tot=await c.query('SELECT COALESCE(SUM(pieces),0)::int AS p,COALESCE(SUM(frames),0)::int AS f FROM waybill_items WHERE waybill_id=$1',[wid]);const lp=tot.rows[0].p||row.pieces,lf=tot.rows[0].f||row.frames;await c.query('INSERT INTO trip_waybills(waybill_id,trip_id,loaded_pieces,loaded_frames) VALUES($1,$2,$3,$4) ON CONFLICT(waybill_id) DO UPDATE SET trip_id=$2,loaded_pieces=$3,loaded_frames=$4,assigned_at=now()',[wid,tripId,lp,lf]);await c.query('UPDATE waybills SET planned_vehicle_id=NULL WHERE id=$1',[wid]);await event(c,'waybill',wid,'派车/改派',previous.rows[0]?.trip_id?.toString()||null,String(tripId),u,optional(b.reason));return {waybill_id:wid,trip_id:tripId}})}
async function changeBill(u,id,b){allow(u,['admin','dispatcher']);assert(['已发','取消'].includes(b.status),'订单状态无效');return tx(async c=>{let r=await c.query('SELECT * FROM waybills WHERE id=$1 FOR UPDATE',[id]);assert(r.rowCount,'运单不存在',404);let old=r.rows[0].order_status;assert(old!=='取消','取消单不能再改状态');assert(old!==b.status,'状态未变化');if(b.status==='已发')assert(old==='已下单','状态流转无效');await c.query(`UPDATE waybills SET order_status=$1,sent_at=CASE WHEN $1='已发' THEN now() ELSE sent_at END,cancelled_at=CASE WHEN $1='取消' THEN now() ELSE cancelled_at END,cancel_reason=$3,updated_at=now() WHERE id=$2`,[b.status,id,b.status==='取消'?optional(b.reason):null]);await event(c,'waybill',id,'订单状态',old,b.status,u,optional(b.reason));return {id,status:b.status}})}
async function changeTrip(u,id,b){allow(u,['admin','dispatcher','driver']);assert(tripStates.includes(b.status),'车辆状态无效');return tx(async c=>{let r=await c.query('SELECT * FROM trips WHERE id=$1 FOR UPDATE',[id]);assert(r.rowCount,'车次不存在',404);let t=r.rows[0];assert(u.role!=='driver'||Number(t.driver_user_id)===Number(u.id),'非本人车次',403);let old=tripStates.indexOf(t.status),next=tripStates.indexOf(b.status);assert(next===old+1,'请按节点顺序流转');let timeCol={在途:'departed_at',在卸:'unloading_at',空车返回:'returned_at'}[b.status];await c.query(`UPDATE trips SET status=$1,updated_at=now()${timeCol?`,${timeCol}=now()`:''} WHERE id=$2`,[b.status,id]);await event(c,'trip',id,'车辆状态',t.status,b.status,u);const linked=await c.query("SELECT w.id FROM trip_waybills tw JOIN waybills w ON w.id=tw.waybill_id WHERE tw.trip_id=$1 AND w.order_status<>'取消'",[id]);for(const row of linked.rows)await event(c,'waybill',row.id,'车辆状态',t.status,b.status,u,`车次 ${t.trip_no}`);return {id,status:b.status}})}
async function sign(u,id,b){allow(u,['admin','dispatcher','driver']);let signer=cleanText(b.signer,80),phone=cleanText(b.signer_phone,30),pieces=quantity(b.received_pieces),note=optional(b.exception_note);return tx(async c=>{let r=await c.query('SELECT * FROM waybills WHERE id=$1 FOR UPDATE',[id]);assert(r.rowCount,'运单不存在',404);let w=r.rows[0];assert(w.order_status!=='取消','取消单不可签收');if(u.role==='driver'){let ownership=await c.query('SELECT 1 FROM trip_waybills tw JOIN trips t ON t.id=tw.trip_id WHERE tw.waybill_id=$1 AND t.driver_user_id=$2',[id,u.id]);assert(ownership.rowCount,'非本人运单',403)}const tot=await c.query('SELECT COALESCE(SUM(pieces),0)::int AS n FROM waybill_items WHERE waybill_id=$1',[id]);assert(pieces===(tot.rows[0].n||w.pieces)||note,'签收数量不符须注明异常');let existing=await c.query('SELECT 1 FROM receipts WHERE waybill_id=$1',[id]);assert(!existing.rowCount,'此票已签收',409);let receipt=await c.query('INSERT INTO receipts(waybill_id,signer,signer_phone,received_pieces,exception_note,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',[id,signer,phone,pieces,note,u.id]);await event(c,'waybill',id,'逐票签收',null,String(pieces),u,note);return receipt.rows[0]})}
// ===== 待发计划 =====
const PLAN_STATUS=['待排车','已预派','已转正式运单','已取消'];
const PLAN_PRIORITY=['普通','重要','紧急'];
const planNo=()=>'PL-'+crypto.randomBytes(3).toString('hex').toUpperCase();
async function planConflict(c,date,plate,driver,excludeId=null){
  if(plate){const r=await c.query("SELECT plan_no FROM planned_waybills WHERE planned_date=$1 AND plate=$2 AND status<>'已取消' AND ($3::bigint IS NULL OR id<>$3) LIMIT 1",[date,plate,excludeId]);assert(!r.rowCount,`车牌 ${plate} 在 ${date} 已有待发计划（${r.rows[0]?.plan_no||''}），同一天不能重复排`,409)}
  if(driver){const r=await c.query("SELECT plan_no FROM planned_waybills WHERE planned_date=$1 AND planned_driver=$2 AND status<>'已取消' AND ($3::bigint IS NULL OR id<>$3) LIMIT 1",[date,driver,excludeId]);assert(!r.rowCount,`司机 ${driver} 在 ${date} 已有待发计划（${r.rows[0]?.plan_no||''}），同一天不能重复排`,409)}
}
function planDateStr(v){if(v instanceof Date)return `${v.getFullYear()}-${String(v.getMonth()+1).padStart(2,'0')}-${String(v.getDate()).padStart(2,'0')}`;return String(v||'').slice(0,10)}
function planPayload(b){
  const date=String(b.planned_date||'').trim();
  assert(/^\d{4}-\d{2}-\d{2}$/.test(date),'计划发车日期格式应为 YYYY-MM-DD');
  const priority=String(b.priority||'普通');
  assert(PLAN_PRIORITY.includes(priority),'优先级无效');
  const len=b.required_length_m==null||b.required_length_m===''?null:Number(b.required_length_m);
  assert(len===null||lengthOptions.includes(len),'需求车型须为 6.8 / 9.6 / 13');
  const pieces=b.pieces==null||b.pieces===''?null:Number(b.pieces);
  const frames=b.frames==null||b.frames===''?null:Number(b.frames);
  assert(pieces===null||(Number.isInteger(pieces)&&pieces>0),'件数须为正整数');
  assert(frames===null||(Number.isInteger(frames)&&frames>=0),'架数须为非负整数');
  return {
    planned_date:date,priority,
    shipper_id:parseId(b.shipper_id),
    cargo_name:cleanText(b.cargo_name,250),
    specification:optional(b.specification,250),pieces,frames,
    batch_no:optional(b.batch_no,100),
    pickup_address:optional(b.pickup_address,500),
    delivery_address:optional(b.delivery_address,500),
    route_name:optional(b.route_name,250),
    required_length_m:len,
    plate:optional(b.plate,30),planned_driver:optional(b.planned_driver,80),
    notes:optional(b.notes,1000),raw_text:optional(b.raw_text,1000),
    needs_review:b.needs_review===true
  };
}
async function insertPlan(c,p,u,sourceId=null){
  const r=await c.query(`INSERT INTO planned_waybills(plan_no,planned_date,priority,shipper_id,cargo_name,specification,pieces,frames,batch_no,pickup_address,delivery_address,route_name,required_length_m,plate,planned_driver,notes,raw_text,needs_review,source_waybill_id,created_by)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING *`,
    [planNo(),p.planned_date,p.priority,p.shipper_id,p.cargo_name,p.specification,p.pieces,p.frames,p.batch_no,p.pickup_address,p.delivery_address,p.route_name,p.required_length_m,p.plate,p.planned_driver,p.notes,p.raw_text,p.needs_review,sourceId,u.id]);
  return {...r.rows[0],planned_date:p.planned_date};
}
async function createPlanFromWaybill(u,b){
  allow(u,['admin','dispatcher']);
  const wid=parseId(b.waybill_id);
  const date=String(b.planned_date||'');
  assert(/^\d{4}-\d{2}-\d{2}$/.test(date),'计划发车日期格式应为 YYYY-MM-DD');
  const priority=String(b.priority||'普通');
  assert(PLAN_PRIORITY.includes(priority),'优先级无效');
  return tx(async c=>{
    const w=await c.query('SELECT * FROM waybills WHERE id=$1',[wid]);
    assert(w.rowCount,'运单不存在',404);
    const row=w.rows[0];
    const payload={
      planned_date:date,priority,shipper_id:row.shipper_id,
      cargo_name:row.cargo_name,specification:row.specification,
      pieces:row.pieces,frames:row.frames,batch_no:row.batch_no,
      pickup_address:row.pickup_address,delivery_address:row.delivery_address,
      route_name:row.route_name,required_length_m:Number(row.required_length_m),
      plate:optional(b.plate,30),planned_driver:optional(b.planned_driver,80),
      notes:optional(b.notes,1000)||row.notes,raw_text:null,needs_review:false
    };
    await planConflict(c,payload.planned_date,payload.plate,payload.planned_driver);
    const plan=await insertPlan(c,payload,u,wid);
    await event(c,'waybill',wid,'标记留/待发',row.order_status,plan.plan_no,u,payload.planned_date);
    return plan;
  });
}
async function createPlan(u,b){
  allow(u,['admin','dispatcher']);
  const p=planPayload(b);
  return tx(async c=>{
    const org=await c.query("SELECT 1 FROM organizations WHERE id=$1 AND kind='shipper' AND deleted_at IS NULL",[p.shipper_id]);
    assert(org.rowCount,'货主不存在');
    await planConflict(c,p.planned_date,p.plate,p.planned_driver);
    return insertPlan(c,p,u);
  });
}
async function listPlans(u,url){
  allow(u,['admin','dispatcher']);
  const from=url.searchParams.get('from')||new Date().toISOString().slice(0,10);
  const to=url.searchParams.get('to')||from;
  assert(/^\d{4}-\d{2}-\d{2}$/.test(from)&&/^\d{4}-\d{2}-\d{2}$/.test(to),'日期无效');
  const where=['pl.planned_date BETWEEN $1 AND $2'],args=[from,to];
  const st=url.searchParams.get('status');if(st){assert(PLAN_STATUS.includes(st),'状态无效');where.push(`pl.status=$${args.push(st)}`)}
  const r=await db(`SELECT pl.*,to_char(pl.planned_date,'YYYY-MM-DD') AS planned_date,o.name AS shipper_name,w.waybill_no AS converted_no
    FROM planned_waybills pl JOIN organizations o ON o.id=pl.shipper_id LEFT JOIN waybills w ON w.id=pl.converted_waybill_id
    WHERE ${where.join(' AND ')} ORDER BY pl.planned_date, CASE pl.priority WHEN '紧急' THEN 0 WHEN '重要' THEN 1 ELSE 2 END, pl.id` ,args);
  return r.rows;
}
async function updatePlan(u,id,b){
  allow(u,['admin','dispatcher']);
  return tx(async c=>{
    const cur=await c.query('SELECT * FROM planned_waybills WHERE id=$1 FOR UPDATE',[id]);
    assert(cur.rowCount,'计划不存在',404);
    const old=cur.rows[0];
    assert(old.status!=='已转正式运单','已转正式运单的计划不能再修改',409);
    const next={
      planned_date:b.planned_date!==undefined?String(b.planned_date):planDateStr(old.planned_date),
      priority:b.priority!==undefined?String(b.priority):old.priority,
      plate:b.plate!==undefined?(b.plate||null):old.plate,
      planned_driver:b.planned_driver!==undefined?(b.planned_driver||null):old.planned_driver,
      notes:b.notes!==undefined?(b.notes||null):old.notes,
      status:b.status!==undefined?String(b.status):old.status
    };
    assert(/^\d{4}-\d{2}-\d{2}$/.test(next.planned_date),'计划日期无效');
    assert(PLAN_PRIORITY.includes(next.priority),'优先级无效');
    assert(PLAN_STATUS.includes(next.status),'状态无效');
    if(next.status!==old.status)assert(['待排车','已预派','已取消'].includes(next.status),'状态流转无效');
    await planConflict(c,next.planned_date,next.plate,next.planned_driver,id);
    const r=await c.query('UPDATE planned_waybills SET planned_date=$1,priority=$2,plate=$3,planned_driver=$4,notes=$5,status=$6,updated_at=now() WHERE id=$7 RETURNING *',[next.planned_date,next.priority,next.plate,next.planned_driver,next.notes,next.status,id]);
    r.rows[0].planned_date=next.planned_date;
    await event(c,'waybill',id,'更新待发计划',old.status,next.status,u,`${old.plan_no} ${next.planned_date}`);
    return r.rows[0];
  });
}
async function convertPlan(u,id){
  allow(u,['admin','dispatcher']);
  return tx(async c=>{
    const q=await c.query('SELECT * FROM planned_waybills WHERE id=$1 FOR UPDATE',[id]);
    assert(q.rowCount,'计划不存在',404);
    const p=q.rows[0];
    const pdate=planDateStr(p.planned_date);
    assert(['待排车','已预派'].includes(p.status),'该计划已转换或已取消');
    await planConflict(c,pdate,p.plate,p.planned_driver,id);
    for(const [kind,value] of [['cargo_name',p.cargo_name],['specification',p.specification],['pickup_address',p.pickup_address],['delivery_address',p.delivery_address],['route_name',p.route_name],['batch_no',p.batch_no]]){
      if(value)await c.query('INSERT INTO catalog_entries(kind,value) VALUES($1,$2) ON CONFLICT DO NOTHING',[kind,value]);
    }
    const seq=await c.query('INSERT INTO number_counters(day,current_value) VALUES($1,1) ON CONFLICT(day) DO UPDATE SET current_value=number_counters.current_value+1 RETURNING current_value',[pdate]);
    const no=`ZY${pdate.replaceAll('-','')}-${String(seq.rows[0].current_value).padStart(4,'0')}`;
    const w=await c.query(`INSERT INTO waybills(waybill_no,business_date,shipper_id,cargo_name,specification,pieces,frames,batch_no,pickup_address,delivery_address,route_name,required_length_m,notes,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [no,pdate,p.shipper_id,p.cargo_name,p.specification||'未填',p.pieces??1,p.frames??0,p.batch_no,p.pickup_address||'待补充',p.delivery_address||'待补充',p.route_name||'待补充',p.required_length_m||13,p.notes,u.id]);
    const bill=w.rows[0];
    await c.query('INSERT INTO waybill_items(waybill_id,line_no,shipper_id,cargo_name,specification,batch_no,pieces,frames) VALUES($1,1,$2,$3,$4,$5,$6,$7)',[bill.id,p.shipper_id,p.cargo_name,p.specification||'未填',p.batch_no,p.pieces??1,p.frames??0]);
    await event(c,'waybill',bill.id,'待发计划转正式运单',null,'已下单',u,p.plan_no);
    if(p.plate){
      const v=await c.query('SELECT id,driver_user_id FROM vehicles WHERE plate=$1 AND active=true AND deleted_at IS NULL',[p.plate]);
      if(v.rowCount){
        const found=await c.query("SELECT id FROM trips WHERE vehicle_id=$1 AND status='待派车' AND created_at::date=$2 ORDER BY id DESC LIMIT 1",[v.rows[0].id,pdate]);
        let tripId=found.rowCount?found.rows[0].id:null;
        if(!tripId){const t=await c.query('INSERT INTO trips(trip_no,vehicle_id,driver_user_id) VALUES($1,$2,$3) RETURNING id',['T-'+crypto.randomUUID().slice(0,8).toUpperCase(),v.rows[0].id,v.rows[0].driver_user_id]);tripId=t.rows[0].id;await event(c,'trip',tripId,'计划转单创建车次',null,'待派车',u,p.plan_no)}
        await c.query('INSERT INTO trip_waybills(waybill_id,trip_id,loaded_pieces,loaded_frames) VALUES($1,$2,$3,$4) ON CONFLICT(waybill_id) DO NOTHING',[bill.id,tripId,bill.pieces,bill.frames]);
      }
    }
    const upd=await c.query("UPDATE planned_waybills SET status='已转正式运单',converted_waybill_id=$1,updated_at=now() WHERE id=$2 RETURNING *",[bill.id,id]);
    return {plan:upd.rows[0],waybill:bill};
  });
}
function parseLeaveDate(text,year){
  const m=/(\d{1,2})月(\d{1,2})日/.exec(text);
  if(m)return `${year}-${String(m[1]).padStart(2,'0')}-${String(m[2]).padStart(2,'0')}`;
  const d=/(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if(d)return `${d[1]}-${String(d[2]).padStart(2,'0')}-${String(d[3]).padStart(2,'0')}`;
  return null;
}
function parseLeaveContent(raw){
  let s=String(raw).replace(/\s+/g,' ').trim();
  const out={cargo_name:null,specification:null,pieces:null,frames:null,route_name:null,notes:null};
  const sm=/(\d{2,4}\s*\/\s*\d{2,4}[A-Za-z]{0,3})/.exec(s);
  if(sm){out.specification=sm[1].replace(/\s+/g,'');s=s.replace(sm[1],' ')}
  const fm=/(\d+)\s*架/.exec(s);
  if(fm){out.frames=Number(fm[1]);s=s.replace(fm[0],' ')}
  const pm=/(\d+)\s*件/.exec(s);
  if(pm){out.pieces=Number(pm[1]);s=s.replace(pm[0],' ')}
  if(/玻璃/.test(s)){out.cargo_name='玻璃';s=s.replace(/玻璃/g,' ')}
  if(/一车/.test(s)){out.notes='一车';s=s.replace(/一车/g,' ')}
  const rm=/([\u4e00-\u9fa5]{2,8})/.exec(s.replace(/[方平箱包块]/g,' '));
  if(rm)out.route_name=rm[1];
  return out;
}
async function importLeaveText(u,b){
  allow(u,['admin','dispatcher']);
  const lines=String(b.text||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  assert(lines.length>0,'没有可导入的内容');
  assert(lines.length<=500,'单次最多 500 行');
  const shipperId=b.shipper_id?parseId(b.shipper_id):null;
  const year=Number(b.year)||new Date().getFullYear();
  const results=[];
  for(const [i,line] of lines.entries()){
    const idx=line.indexOf('留：');
    const date=parseLeaveDate(line,year);
    if(idx<0||!date){results.push({line:i+1,text:line,ok:false,error:'未识别到“留：”或日期'});continue}
    const raw=line.slice(idx+2).trim();
    if(!raw){results.push({line:i+1,text:line,ok:false,error:'“留：”后没有货物信息'});continue}
    if(!shipperId){results.push({line:i+1,text:line,ok:false,error:'请先选择货主'});continue}
    try{
      const parsed=parseLeaveContent(raw);
      const plan=await tx(async c=>{
        const p=planPayload({planned_date:date,shipper_id:shipperId,cargo_name:parsed.cargo_name||raw,specification:parsed.specification,pieces:parsed.pieces,frames:parsed.frames,route_name:parsed.route_name,notes:parsed.notes,needs_review:!(parsed.specification&&(parsed.pieces||parsed.frames)),raw_text:line,priority:'普通'});
        await planConflict(c,p.planned_date,p.plate,p.planned_driver);
        return insertPlan(c,p,u);
      });
      results.push({line:i+1,text:line,ok:true,plan_no:plan.plan_no,planned_date:plan.planned_date,cargo_name:plan.cargo_name,specification:plan.specification,route_name:plan.route_name,pieces:plan.pieces,frames:plan.frames});
    }catch(e){results.push({line:i+1,text:line,ok:false,error:e.message})}
  }
  return {total:results.length,ok:results.filter(r=>r.ok).length,failed:results.filter(r=>!r.ok).length,results};
}

async function route(req,res){let url=new URL(req.url,'http://localhost'),method=req.method;let pathname=url.pathname;if(method==='GET'&&(pathname==='/'||pathname==='/app.js'||pathname==='/style.css')){let name=pathname==='/'?'index.html':pathname.slice(1);let data=await fs.readFile(path.join(root,'public',name));res.writeHead(200,{'Content-Type':name.endsWith('.js')?'text/javascript; charset=utf-8':name.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8','Cache-Control':'no-store'});res.end(data);return}
if(method==='GET'&&pathname==='/api/health'){await db('SELECT 1');return json(res,200,{ok:true})}
if(method==='GET'&&pathname==='/api/local-setup/status'){if(!LOCAL_SETUP_ENABLED)return json(res,200,{available:false});let r=await db('SELECT 1 FROM local_setup_tokens WHERE consumed_at IS NULL AND expires_at>now() LIMIT 1');return json(res,200,{available:!!r.rowCount})}
if(method==='POST'&&pathname==='/api/local-setup/activate'){
 assert(LOCAL_SETUP_ENABLED,'本机激活不可用',403);
 let b=await body(req),phone=String(b.phone||'').trim(),password=String(b.password||''),name=cleanText(b.name||'',80),code=String(b.code||'').trim();
 assert(/^1\d{10}$/.test(phone),'请输入11位手机号');assert(password.length>=8&&password.length<=128,'本机测试密码需为8到128位');assert(/^[A-Za-z0-9_-]{20,100}$/.test(code),'激活码格式无效');
 let result=await tx(async c=>{let t=await c.query('SELECT * FROM local_setup_tokens WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at>now() FOR UPDATE',[hashToken(code)]);assert(t.rowCount,'激活码无效或已使用',403);let existing=await c.query('SELECT id FROM users WHERE phone=$1',[phone]);assert(!existing.rowCount,'手机号已存在，请换一个手机号或使用原账号登录',409);let o=await c.query("SELECT id FROM organizations WHERE name='中宇物流' AND deleted_at IS NULL");if(!o.rowCount)o=await c.query("INSERT INTO organizations(name,kind) VALUES('中宇物流','operator') RETURNING id");let h=await bcrypt.hash(password,12);let u=await c.query("INSERT INTO users(organization_id,phone,name,password_hash,role) VALUES($1,$2,$3,$4,'admin') RETURNING id",[o.rows[0].id,phone,name,h]);await c.query('UPDATE local_setup_tokens SET consumed_at=now() WHERE id=$1',[t.rows[0].id]);await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.rows[0].id,'本机激活','user',u.rows[0].id,'一次性激活码']);return {id:u.rows[0].id}});return json(res,201,{ok:true,id:result.id})
}
if(method==='POST'&&pathname==='/api/login'){let b=await body(req);let r=await db('SELECT * FROM users WHERE phone=$1 AND deleted_at IS NULL',[b.phone||'']);assert(r.rowCount,'账号或密码错误',401);let user=r.rows[0];assert(await bcrypt.compare(String(b.password||''),user.password_hash),'账号或密码错误',401);if(user.status==='pending')throw fail(403,'账号正在审核中，请等待管理员审核后再登录');if(user.status==='rejected')throw fail(403,'审核未通过'+(user.reject_reason?'：'+user.reject_reason:''));assert(user.active,'账号已停用，请联系管理员',403);let token=crypto.randomBytes(32).toString('base64url');await db("INSERT INTO auth_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '12 hours')",[user.id,hashToken(token)]);return json(res,200,{token,user:{id:user.id,name:user.name,role:user.role,organization_id:user.organization_id}})}
if(method==='POST'&&pathname==='/api/register'){
 let b=await body(req);
 let name=cleanText(String(b.name||''),80),phone=String(b.phone||'').trim(),password=String(b.password||''),role=String(b.role||''),note=optional(b.note,500);
 assert(/^1[0-9]{10}$/.test(phone),'请输入11位手机号');
 assert(APPLY_ROLES.includes(role),'申请角色只能是调度员、司机或货主');
 assert(strongPwd(password),'密码至少8位，且需同时包含字母和数字');
 let dup=await db('SELECT 1 FROM users WHERE phone=$1 AND deleted_at IS NULL',[phone]);
 assert(!dup.rowCount,'该手机号已注册（含停用、待审核账号），请直接登录或联系管理员',409);
 let hash=await bcrypt.hash(password,12);
 let r=await db("INSERT INTO users(phone,name,password_hash,role,status,applied_role,apply_note,applied_at,active) VALUES($1,$2,$3,$4,'pending',$4,$5,now(),true) RETURNING id",[phone,name,hash,role,note]);
 await db('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES(NULL,$1,$2,$3,$4)',['自助注册申请','user',r.rows[0].id,role]);
 return json(res,201,{ok:true,message:'注册成功，等待管理员审核后才能登录'});
}
let u=await auth(req);if(method==='GET'&&pathname==='/api/me')return json(res,200,u);if(method==='POST'&&pathname==='/api/logout'){let token=req.headers.authorization.split(' ')[1];await db('UPDATE auth_sessions SET revoked_at=now() WHERE token_hash=$1',[hashToken(token)]);return json(res,200,{ok:true})}
if(method==='GET'&&pathname==='/api/shippers'){allow(u,['admin','dispatcher']);let r=await db("SELECT id,name,active,default_route FROM organizations WHERE kind='shipper' AND deleted_at IS NULL ORDER BY active DESC,name");return json(res,200,r.rows)}
if(method==='GET'&&pathname==='/api/frequent-shippers')return json(res,200,await frequentShippers(u));
if(method==='GET'&&pathname==='/api/idle-vehicles')return json(res,200,await idleVehicles(u));
if(method==='GET'&&pathname==='/api/todo')return json(res,200,await todoSummary(u));
if(method==='GET'&&pathname==='/api/calendar')return json(res,200,await calendarCounts(u,url));
if(method==='POST'&&pathname==='/api/idle-vehicles/snooze'){allow(u,['admin','dispatcher']);let b=await body(req),vid=parseId(b.vehicle_id),on=b.snoozed!==false;if(on)await db('INSERT INTO vehicle_snooze(vehicle_id,day,created_by) VALUES($1,current_date,$2) ON CONFLICT(vehicle_id,day) DO UPDATE SET created_by=$2,created_at=now()',[vid,u.id]);else await db('DELETE FROM vehicle_snooze WHERE vehicle_id=$1 AND day=current_date',[vid]);return json(res,200,{ok:true,snoozed:on})}
if(method==='GET'&&pathname==='/api/settings'){allow(u,['admin','dispatcher']);const f=await frequentConfig();return json(res,200,{unloading_timeout_hours:await unloadingTimeoutHours(),frequent_shipper_days:f.days,frequent_shipper_limit:f.limit})}
if(method==='PATCH'&&pathname==='/api/settings'){allow(u,['admin']);let b=await body(req),h=Number(b.unloading_timeout_hours);assert(Number.isFinite(h)&&h>0&&h<=168,'超时小时数须在 1-168 之间');await db("INSERT INTO app_settings(key,value,updated_at) VALUES('unloading_timeout_hours',$1,now()) ON CONFLICT(key) DO UPDATE SET value=$1,updated_at=now()",[String(h)]);if(b.frequent_shipper_days!==undefined){const v=Math.round(Number(b.frequent_shipper_days));assert(Number.isFinite(v)&&v>=1&&v<=365,'统计天数须在 1-365 之间');await db("INSERT INTO app_settings(key,value,updated_at) VALUES('frequent_shipper_days',$1,now()) ON CONFLICT(key) DO UPDATE SET value=$1,updated_at=now()",[String(v)])}if(b.frequent_shipper_limit!==undefined){const v=Math.round(Number(b.frequent_shipper_limit));assert(Number.isFinite(v)&&v>=1&&v<=20,'显示个数须在 1-20 之间');await db("INSERT INTO app_settings(key,value,updated_at) VALUES('frequent_shipper_limit',$1,now()) ON CONFLICT(key) DO UPDATE SET value=$1,updated_at=now()",[String(v)])}const f=await frequentConfig();return json(res,200,{unloading_timeout_hours:h,frequent_shipper_days:f.days,frequent_shipper_limit:f.limit})}
if(method==='GET'&&pathname==='/api/vehicles'){allow(u,['admin','dispatcher']);let r=await db("SELECT v.id,v.plate,v.length_m,v.capacity_t,v.driver_user_id,v.active,v.external,v.status,v.usual_route,u.name AS driver_name,u.phone AS driver_phone,(SELECT w.route_name FROM trip_waybills tw JOIN trips t2 ON t2.id=tw.trip_id JOIN waybills w ON w.id=tw.waybill_id WHERE t2.vehicle_id=v.id AND w.order_status<>'取消' GROUP BY w.route_name ORDER BY COUNT(*) DESC LIMIT 1) AS suggested_route FROM vehicles v LEFT JOIN users u ON u.id=v.driver_user_id WHERE v.deleted_at IS NULL ORDER BY CASE v.status WHEN '在用' THEN 0 WHEN '维修' THEN 1 ELSE 2 END,v.plate");return json(res,200,r.rows)}
function dayDiff(a,b){const A=Date.parse(a+'T00:00:00Z'),B=Date.parse(b+'T00:00:00Z');return Math.round((A-B)/86400000)}
async function saveArrival(u,b,id=null){
  allow(u,['admin','dispatcher']);
  const batch=cleanText(b.batch_no,100);
  const shipper=parseId(b.shipper_id);
  const cargo=cleanText(b.cargo_name,250);
  const spec=cleanText(b.specification,250);
  const date=String(b.arrival_date||'').trim();
  assert(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date),'来货日期格式应为 YYYY-MM-DD');
  const note=optional(b.note,1000);
  return tx(async c=>{
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',[batch]);
    const org=await c.query("SELECT 1 FROM organizations WHERE id=$1 AND kind='shipper' AND deleted_at IS NULL",[shipper]);
    assert(org.rowCount,'货主不存在');
    const base=await c.query("SELECT id,to_char(arrival_date,'YYYY-MM-DD') AS d FROM cargo_arrivals WHERE batch_no=$1 AND deleted_at IS NULL AND ($2::bigint IS NULL OR id<>$2) AND arrival_date >= date_trunc('year',$3::date) AND arrival_date < date_trunc('year',$3::date)+interval '1 year' ORDER BY registered_at DESC LIMIT 1",[batch,id,date]);
    let backdated=false,baseDate=null,baseId=null;
    if(base.rowCount){
      baseDate=base.rows[0].d;baseId=base.rows[0].id;
      const d=dayDiff(date,baseDate);
      if(d<0){assert(note,'上次到货日期 '+baseDate+'，本次日期 '+date+'，提前了 '+(-d)+' 天，请填写备注说明原因');backdated=true}
    }
    if(id){
      const r=await c.query("UPDATE cargo_arrivals SET batch_no=$1,shipper_id=$2,cargo_name=$3,specification=$4,arrival_date=$5,note=$6,is_backdated=$7,baseline_date=$8,baseline_id=$9,updated_by=$10,updated_at=now() WHERE id=$11 AND deleted_at IS NULL RETURNING id,to_char(arrival_date,'YYYY-MM-DD') AS arrival_date",[batch,shipper,cargo,spec,date,note,backdated,baseDate,baseId,u.id,id]);
      assert(r.rowCount,'记录不存在',404);
      await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'修改来货记录','arrival',id,batch]);
      return r.rows[0];
    }
    const r=await c.query("INSERT INTO cargo_arrivals(batch_no,shipper_id,cargo_name,specification,arrival_date,note,is_backdated,baseline_date,baseline_id,registered_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id,to_char(arrival_date,'YYYY-MM-DD') AS arrival_date,registered_at",[batch,shipper,cargo,spec,date,note,backdated,baseDate,baseId,u.id]);
    await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'登记来货','arrival',r.rows[0].id,batch]);
    return r.rows[0];
  });
}
async function listArrivals(url){
  const year=Number(url.searchParams.get('year'))||new Date().getFullYear();
  const args=[year],where=["a.deleted_at IS NULL","a.arrival_date >= make_date($1,1,1)","a.arrival_date < make_date($1+1,1,1)"];
  const batch=url.searchParams.get('batch');if(batch){where.push('a.batch_no ILIKE $'+(args.push('%'+batch+'%')))}
  const shipper=url.searchParams.get('shipper_id');if(shipper){where.push('a.shipper_id=$'+(args.push(Number(shipper))))}
  const bd=url.searchParams.get('backdated');if(bd==='1')where.push('a.is_backdated=true');if(bd==='0')where.push('a.is_backdated=false');const df=url.searchParams.get('date_from');if(df&&/^\d{4}-\d{2}-\d{2}$/.test(df))where.push('a.arrival_date >= $'+(args.push(df))+'::date');const dt=url.searchParams.get('date_to');if(dt&&/^\d{4}-\d{2}-\d{2}$/.test(dt))where.push('a.arrival_date <= $'+(args.push(dt))+'::date');
  const r=await db("SELECT a.id,a.batch_no,a.shipper_id,a.cargo_name,a.specification,to_char(a.arrival_date,'YYYY-MM-DD') AS arrival_date,a.note,a.is_backdated,to_char(a.baseline_date,'YYYY-MM-DD') AS baseline_date,a.registered_at,a.updated_at,o.name AS shipper_name,u.name AS registered_by_name,a.waybill_item_id,w.waybill_no FROM cargo_arrivals a JOIN organizations o ON o.id=a.shipper_id LEFT JOIN users u ON u.id=a.registered_by LEFT JOIN waybill_items wi ON wi.id=a.waybill_item_id LEFT JOIN waybills w ON w.id=wi.waybill_id WHERE "+where.join(' AND ')+" ORDER BY a.batch_no,a.registered_at DESC LIMIT 1000",args);
  return r.rows;
}
async function lastArrival(batch){
  const r=await db("SELECT to_char(arrival_date,'YYYY-MM-DD') AS d,is_backdated,registered_at FROM cargo_arrivals WHERE batch_no=$1 AND deleted_at IS NULL AND arrival_date >= date_trunc('year',now()) AND arrival_date < date_trunc('year',now())+interval '1 year' ORDER BY registered_at DESC",[batch]);
  const cnt=r.rows.filter(x=>x.is_backdated).length;
  return {batch_no:batch,last_arrival_date:r.rows[0]?r.rows[0].d:null,backdated_this_year:cnt>0,backdated_count:cnt};
}
if(method==='GET'&&pathname==='/api/arrivals')return json(res,200,await listArrivals(url));
if(method==='GET'&&pathname==='/api/arrivals/last')return json(res,200,await lastArrival(String(url.searchParams.get('batch_no')||'').trim()));
// ===== 账号体系：注册审核 / 手机号脱敏 / 软删除 =====
if(method==='GET'&&pathname==='/api/accounts'){
 allow(u,['admin']);
 let scope=url.searchParams.get('scope')||'live';
 assert(['live','pending','deleted','all'].includes(scope),'筛选范围无效');
 let where='deleted_at IS NULL';
 if(scope==='pending')where="deleted_at IS NULL AND status='pending'";
 else if(scope==='deleted')where='deleted_at IS NOT NULL';
 else if(scope==='all')where='true';
 let r=await db(`SELECT id,name,phone,role,active,status,applied_role,apply_note,applied_at,reject_reason,reviewed_at,created_at,deleted_at FROM users WHERE ${where} ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END,CASE role WHEN 'admin' THEN 0 WHEN 'dispatcher' THEN 1 WHEN 'driver' THEN 2 ELSE 3 END,id`);
 return json(res,200,r.rows.map(x=>({...x,phone:maskPhone(x.phone)})));
}
if(method==='POST'&&pathname==='/api/accounts'){
 allow(u,['admin']);
 let b=await body(req),name=cleanText(b.name,80),phone=String(b.phone||'').trim(),password=String(b.password||''),role=String(b.role||'');
 assert(/^1[0-9]{10}$/.test(phone),'手机号须为11位');
 assert(password.length>=8&&password.length<=128,'初始密码需8到128位');
 assert(['admin','dispatcher','driver','customer'].includes(role),'角色无效');
 let hash=await bcrypt.hash(password,12);
 try{
  let r=await tx(async c=>{
   let org=await c.query("SELECT id FROM organizations WHERE name='中宇物流' AND kind='operator'");
   assert(org.rowCount,'运营单位不存在');
   let row=await c.query("INSERT INTO users(organization_id,phone,name,password_hash,role,status) VALUES($1,$2,$3,$4,$5,'approved') RETURNING id,name,phone,role,active",[org.rows[0].id,phone,name,hash,role]);
   await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'新增账号','user',row.rows[0].id,role]);
   return row.rows[0];
  });
  return json(res,201,{...r,phone:maskPhone(r.phone)});
 }catch(e){if(e.code==='23505')throw fail(409,'手机号已存在');throw e}
}
const ACCP='/api/accounts/';
const VIEWPHONE=/^\/api\/accounts\/(\d+)\/phone$/;
if(method==='GET'&&VIEWPHONE.test(pathname)){
 allow(u,['admin']);
 let id=parseId(pathname.match(VIEWPHONE)[1]);
 let r=await db('SELECT id,name,phone FROM users WHERE id=$1',[id]);
 assert(r.rowCount,'账号不存在',404);
 await db('INSERT INTO phone_view_logs(actor_id,target_user_id,note) VALUES($1,$2,$3)',[u.id,id,'账号管理页查看完整手机号']);
 return json(res,200,{id,phone:r.rows[0].phone});
}
const REVIEWP=/^\/api\/accounts\/(\d+)\/review$/;
if(method==='POST'&&REVIEWP.test(pathname)){
 allow(u,['admin']);
 let id=parseId(pathname.match(REVIEWP)[1]),b=await body(req),action=String(b.action||'');
 assert(['approve','reject'].includes(action),'审核动作无效');
 let out=await tx(async c=>{
  let t=await c.query('SELECT * FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[id]);
  assert(t.rowCount,'账号不存在',404);
  let target=t.rows[0];
  assert(target.status==='pending'||(action==='approve'&&target.status==='rejected'),'该账号不在待审核状态',409);
  if(action==='approve'){
   let role=b.role||target.applied_role||target.role;
   assert(['admin','dispatcher','driver','customer'].includes(role),'角色无效');
   let r=await c.query("UPDATE users SET status='approved',active=true,role=$2,reviewed_by=$3,reviewed_at=now(),reject_reason=NULL WHERE id=$1 RETURNING id,name,role,status,active",[id,role,u.id]);
   await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'审核通过','user',id,role]);
   return r.rows[0];
  }
  let reason=cleanText(String(b.reason||''),300);
  let r=await c.query("UPDATE users SET status='rejected',active=false,reject_reason=$2,reviewed_by=$3,reviewed_at=now() WHERE id=$1 RETURNING id,name,role,status,active,reject_reason",[id,reason,u.id]);
  await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'审核拒绝','user',id,reason]);
  return r.rows[0];
 });
 return json(res,200,out);
}
const RESTOREP=/^\/api\/accounts\/(\d+)\/restore$/;
if(method==='POST'&&RESTOREP.test(pathname)){
 allow(u,['admin']);
 let id=parseId(pathname.match(RESTOREP)[1]);
 let out=await tx(async c=>{
  let t=await c.query('SELECT * FROM users WHERE id=$1 AND deleted_at IS NOT NULL FOR UPDATE',[id]);
  assert(t.rowCount,'已删除账号中找不到该记录',404);
  let phone=t.rows[0].phone;
  let dup=await c.query('SELECT 1 FROM users WHERE phone=$1 AND deleted_at IS NULL',[phone]);
  assert(!dup.rowCount,'该手机号已被其他在用账号占用，无法恢复',409);
  let r=await c.query('UPDATE users SET deleted_at=NULL,deleted_by=NULL,active=true WHERE id=$1 RETURNING id,name,phone,role,status,active',[id]);
  await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'恢复账号','user',id,phone.slice(-4)]);
  return r.rows[0];
 });
 return json(res,200,{...out,phone:maskPhone(out.phone)});
}
if(method==='DELETE'&&pathname.startsWith(ACCP)){
 allow(u,['admin']);
 let seg=pathname.slice(ACCP.length);
 assert(/^[0-9]+$/.test(seg),'无效 ID');
 let id=parseId(seg);
 assert(Number(id)!==Number(u.id),'不能删除自己的账号',400);
 let out=await tx(async c=>{
  let t=await c.query('SELECT * FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[id]);
  assert(t.rowCount,'账号不存在',404);
  let target=t.rows[0];
  if(target.role==='admin'){
   let n=await c.query("SELECT count(*)::int n FROM users WHERE role='admin' AND active=true AND status='approved' AND deleted_at IS NULL AND id<>$1",[id]);
   assert(n.rows[0].n>0,'系统至少要保留一个启用中的管理员，不能删除',409);
  }
  await c.query('UPDATE users SET deleted_at=now(),deleted_by=$2,active=false WHERE id=$1',[id,u.id]);
  await c.query('UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',[id]);
  await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'删除账号','user',id,target.role]);
  return {id};
 });
 return json(res,200,{ok:true,...out});
}
if(method==='PATCH'&&pathname.startsWith(ACCP)){
 allow(u,['admin']);
 let seg=pathname.slice(ACCP.length);
 assert(/^[0-9]+$/.test(seg),'无效 ID');
 let id=parseId(seg),b=await body(req);
 let out=await tx(async c=>{
  let t=await c.query('SELECT * FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[id]);
  assert(t.rowCount,'账号不存在',404);
  let target=t.rows[0];
  if(Number(target.id)===Number(u.id)){if(b.active===false)throw fail(400,'不能停用自己的账号');if(b.role&&b.role!=='admin')throw fail(400,'不能降低自己的管理员权限')}
  if(b.active===false&&target.role==='admin'){
   let n=await c.query("SELECT count(*)::int n FROM users WHERE role='admin' AND active=true AND deleted_at IS NULL AND id<>$1",[id]);
   assert(n.rows[0].n>0,'至少要保留一个启用中的管理员');
  }
  let sets=[],args=[];
  if(b.name!==undefined)sets.push('name=$'+args.push(cleanText(b.name,80)));
  if(b.role!==undefined){assert(['admin','dispatcher','driver','customer'].includes(b.role),'角色无效');sets.push('role=$'+args.push(b.role))}
  if(b.active!==undefined){assert(typeof b.active==='boolean','active 必须为布尔值');sets.push('active=$'+args.push(b.active))}
  if(b.password!==undefined){let pw=String(b.password);assert(pw.length>=8&&pw.length<=128,'密码需8到128位');sets.push('password_hash=$'+args.push(await bcrypt.hash(pw,12)))}
  assert(sets.length,'没有要修改的字段');
  let r=await c.query('UPDATE users SET '+sets.join(',')+' WHERE id=$'+args.push(id)+' RETURNING id,name,phone,role,active,status',args);
  await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'修改账号','user',id,Object.keys(b).join(',')]);
  return r.rows[0];
 });
 return json(res,200,{...out,phone:maskPhone(out.phone)});
}
if(method==='GET'&&pathname==='/api/drivers'){allow(u,['admin','dispatcher']);let r=await db("SELECT id,name,phone,id_card,active FROM users WHERE role='driver' AND deleted_at IS NULL ORDER BY id DESC LIMIT 500");return json(res,200,r.rows)}
if(method==='POST'&&pathname==='/api/shippers'){allow(u,['admin']);let b=await body(req),name=cleanText(b.name,100);try{let r=await db("INSERT INTO organizations(name,kind) VALUES($1,'shipper') RETURNING id,name",[name]);await db('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id) VALUES($1,$2,$3,$4)',[u.id,'新增货主','organization',r.rows[0].id]);return json(res,201,r.rows[0])}catch(e){if(e.code==='23505')throw fail(409,'货主名称已存在');throw e}}
if(method==='POST'&&pathname==='/api/drivers'){allow(u,['admin']);let b=await body(req),name=cleanText(b.name,80),phone=String(b.phone||'').trim(),password=String(b.password||'');assert(/^1\d{10}$/.test(phone),'司机手机号须为11位');assert(password.length>=8&&password.length<=128,'本机司机初始密码需为8到128位');let idCard=String(b.id_card||'').trim();assert(!idCard||/^[0-9]{17}[0-9Xx]$/.test(idCard),'身份证号须为18位（末位可为X）');let hash=await bcrypt.hash(password,12);try{let r=await tx(async c=>{let org=await c.query("SELECT id FROM organizations WHERE name='中宇物流' AND kind='operator'");assert(org.rowCount,'运营单位不存在');let row=await c.query("INSERT INTO users(organization_id,phone,name,password_hash,role,id_card) VALUES($1,$2,$3,$4,'driver',$5) RETURNING id,name,phone,id_card,active",[org.rows[0].id,phone,name,hash,idCard||null]);await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id) VALUES($1,$2,$3,$4)',[u.id,'新增司机','user',row.rows[0].id]);return row.rows[0]});return json(res,201,r)}catch(e){if(e.code==='23505')throw fail(409,'手机号已存在');throw e}}
if(method==='POST'&&pathname==='/api/vehicles'){allow(u,['admin']);let b=await body(req),plate=cleanText(b.plate,30),length=Number(b.length_m),driver=parseId(b.driver_user_id);assert(lengthOptions.includes(length),'车型须为6.8、9.6或13米');let capacity=b.capacity_t==null||b.capacity_t===''?null:Number(b.capacity_t);assert(capacity===null||(Number.isFinite(capacity)&&capacity>0&&capacity<=999999),'载重须为正数');const external=b.external===true;assert(b.external===undefined||typeof b.external==='boolean','外部车标记无效');const vstatus=b.status===undefined?'在用':String(b.status);assert(['在用','维修','停用'].includes(vstatus),'车辆状态须为 在用/维修/停用');const usual=b.usual_route==null||b.usual_route===''?null:cleanText(b.usual_route,250);try{let r=await tx(async c=>{let d=await c.query("SELECT id FROM users WHERE id=$1 AND role='driver' AND active=true",[driver]);assert(d.rowCount,'请选择有效司机');let row=await c.query('INSERT INTO vehicles(plate,length_m,capacity_t,driver_user_id,external,status,usual_route) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,plate,length_m,capacity_t,driver_user_id,external,status,usual_route',[plate,length,capacity,driver,external,vstatus,usual]);await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id) VALUES($1,$2,$3,$4)',[u.id,'新增车辆','vehicle',row.rows[0].id]);return row.rows[0]});return json(res,201,r)}catch(e){if(e.code==='23505')throw fail(409,'车牌已存在');throw e}}
if(method==='GET'&&pathname==='/api/catalog'){allow(u,['admin','dispatcher']);let r=await db('SELECT id,kind,value,active FROM catalog_entries WHERE deleted_at IS NULL ORDER BY kind,active DESC,value');return json(res,200,r.rows)}
if(method==='POST'&&pathname==='/api/catalog/pair'){allow(u,['admin']);let b=await body(req);const spec=cleanText(b.specification,250),batch=cleanText(b.batch_no,100);return tx(async c=>{const ex=await c.query("SELECT id FROM catalog_entries WHERE kind='specification' AND value=$1 AND deleted_at IS NULL",[spec]);if(ex.rowCount)await c.query('UPDATE catalog_entries SET pair_value=$1,updated_at=now() WHERE id=$2',[batch,ex.rows[0].id]);else await c.query("INSERT INTO catalog_entries(kind,value,pair_value) VALUES('specification',$1,$2)",[spec,batch]);const ex2=await c.query("SELECT 1 FROM catalog_entries WHERE kind='batch_no' AND value=$1 AND deleted_at IS NULL",[batch]);if(!ex2.rowCount)await c.query("INSERT INTO catalog_entries(kind,value) VALUES('batch_no',$1)",[batch]);await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'新增规格批号','catalog',null,spec+' / '+batch]);return json(res,201,{ok:true,specification:spec,batch_no:batch})})}
if(method==='POST'&&pathname==='/api/catalog'){allow(u,['admin']);let b=await body(req);assert(catalogKinds.includes(b.kind),'档案类型无效');let value=cleanText(b.value,250);try{let r=await tx(async c=>{let x=await c.query('INSERT INTO catalog_entries(kind,value) VALUES($1,$2) RETURNING id,kind,value,active',[b.kind,value]);await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'新增选项','catalog',x.rows[0].id,b.kind]);return x.rows[0]});return json(res,201,r)}catch(e){if(e.code==='23505')throw fail(409,'该选项已存在');throw e}}
let edit=pathname.match(/^\/api\/(shippers|drivers|vehicles|catalog)\/(\d+)$/);
if(method==='PATCH'&&edit){allow(u,['admin']);let kind=edit[1],id=parseId(edit[2]),b=await body(req);if(kind==='catalog'){assert(Object.keys(b).every(k=>['value','active'].includes(k)),'含不支持的字段');assert(Object.keys(b).length>0,'没有可保存的字段');let value=b.value===undefined?undefined:cleanText(b.value,250),active=b.active;assert(active===undefined||typeof active==='boolean','停用值无效');try{let r=await tx(async c=>{let old=await c.query('SELECT * FROM catalog_entries WHERE id=$1 FOR UPDATE',[id]);assert(old.rowCount,'档案不存在',404);let x=await c.query('UPDATE catalog_entries SET value=$1,active=$2,updated_at=now() WHERE id=$3 RETURNING id,kind,value,active',[value??old.rows[0].value,active??old.rows[0].active,id]);await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'编辑/停用选项','catalog',id,JSON.stringify({before:old.rows[0].value,after:x.rows[0].value,active:x.rows[0].active})]);return x.rows[0]});return json(res,200,r)}catch(e){if(e.code==='23505')throw fail(409,'该选项已存在');throw e}
 }
 if(kind==='shippers'){assert(Object.keys(b).every(k=>['name','active','default_route'].includes(k))&&Object.keys(b).length,'含不支持的字段');const dflt=b.default_route===undefined?undefined:(b.default_route?cleanText(b.default_route,250):null);let name=b.name===undefined?undefined:cleanText(b.name,100);assert(b.active===undefined||typeof b.active==='boolean','停用值无效');try{let r=await tx(async c=>{let old=await c.query("SELECT * FROM organizations WHERE id=$1 AND kind='shipper' FOR UPDATE",[id]);assert(old.rowCount,'货主不存在',404);let x=await c.query('UPDATE organizations SET name=$1,active=$2,default_route=$4 WHERE id=$3 RETURNING id,name,active,default_route',[name??old.rows[0].name,b.active??old.rows[0].active,id,dflt===undefined?old.rows[0].default_route:dflt]);await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'编辑/停用货主','organization',id,JSON.stringify({before:old.rows[0].name,after:x.rows[0].name,active:x.rows[0].active})]);return x.rows[0]});return json(res,200,r)}catch(e){if(e.code==='23505')throw fail(409,'货主名称已存在');throw e}
 }
 if(kind==='drivers'){assert(Object.keys(b).every(k=>['name','phone','id_card','active'].includes(k))&&Object.keys(b).length,'含不支持的字段');let name=b.name===undefined?undefined:cleanText(b.name,80),phone=b.phone===undefined?undefined:String(b.phone).trim();let idCard=b.id_card===undefined?undefined:String(b.id_card||'').trim();assert(idCard===undefined||!idCard||/^[0-9]{17}[0-9Xx]$/.test(idCard),'身份证号须为18位（末位可为X）');assert(phone===undefined||/^1\d{10}$/.test(phone),'手机号无效');assert(b.active===undefined||typeof b.active==='boolean','停用值无效');try{let r=await tx(async c=>{let old=await c.query("SELECT * FROM users WHERE id=$1 AND role='driver' FOR UPDATE",[id]);assert(old.rowCount,'司机不存在',404);let x=await c.query('UPDATE users SET name=$1,phone=$2,active=$3,id_card=$5 WHERE id=$4 RETURNING id,name,phone,id_card,active',[name??old.rows[0].name,phone??old.rows[0].phone,b.active??old.rows[0].active,id,idCard===undefined?old.rows[0].id_card:(idCard||null)]);if(!x.rows[0].active)await c.query('UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',[id]);await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'编辑/停用司机','user',id,JSON.stringify({before:old.rows[0].name,after:x.rows[0].name,active:x.rows[0].active})]);return x.rows[0]});return json(res,200,r)}catch(e){if(e.code==='23505')throw fail(409,'手机号已存在');throw e}
 }
 if(kind==='vehicles'){assert(Object.keys(b).every(k=>['plate','length_m','capacity_t','driver_user_id','active','external','status','usual_route'].includes(k))&&Object.keys(b).length,'含不支持的字段');let plate=b.plate===undefined?undefined:cleanText(b.plate,30),length=b.length_m===undefined?undefined:Number(b.length_m),driver=b.driver_user_id===undefined?undefined:parseId(b.driver_user_id),capacity=b.capacity_t===undefined?undefined:b.capacity_t==null||b.capacity_t===''?null:Number(b.capacity_t);assert(b.external===undefined||typeof b.external==='boolean','外部车标记无效');assert(length===undefined||lengthOptions.includes(length),'车型无效');assert(capacity===undefined||capacity===null||(Number.isFinite(capacity)&&capacity>0&&capacity<=999999),'载重无效');assert(b.active===undefined||typeof b.active==='boolean','停用值无效');assert(b.status===undefined||['在用','维修','停用'].includes(b.status),'车辆状态须为 在用/维修/停用');const vst=b.status===undefined?undefined:String(b.status);const urs=b.usual_route===undefined?undefined:(b.usual_route==null||b.usual_route===''?null:cleanText(b.usual_route,250));try{let r=await tx(async c=>{let old=await c.query('SELECT * FROM vehicles WHERE id=$1 FOR UPDATE',[id]);assert(old.rowCount,'车辆不存在',404);let target=driver??old.rows[0].driver_user_id;if(target&&(driver!==undefined||b.active===true)){let d=await c.query("SELECT 1 FROM users WHERE id=$1 AND role='driver' AND active=true",[target]);assert(d.rowCount,'请选择启用的司机')}let x=await c.query('UPDATE vehicles SET plate=$1,length_m=$2,capacity_t=$3,driver_user_id=$4,active=$5,external=$6,status=$7,usual_route=$8 WHERE id=$9 RETURNING id,plate,length_m,capacity_t,driver_user_id,active,external,status,usual_route',[plate??old.rows[0].plate,length??Number(old.rows[0].length_m),capacity===undefined?old.rows[0].capacity_t:capacity,target,b.active??old.rows[0].active,b.external??old.rows[0].external,vst??old.rows[0].status,urs===undefined?old.rows[0].usual_route:urs,id]);await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'编辑/停用车辆','vehicle',id,JSON.stringify({before:old.rows[0].plate,after:x.rows[0].plate,active:x.rows[0].active})]);return x.rows[0]});return json(res,200,r)}catch(e){if(e.code==='23505')throw fail(409,'车牌已存在');throw e}
 }
}
if(method==='DELETE'&&edit){
 allow(u,['admin']);
 const kind=edit[1],id=parseId(edit[2]);
 const soft=(table,label,oldQuery)=>{
  return tx(async c=>{
   const old=await c.query(oldQuery,[id]);
   assert(old.rowCount,'记录不存在',404);
   assert(!old.rows[0].deleted_at,'已在回收站',409);
   await c.query(`UPDATE ${table} SET deleted_at=now(),active=false WHERE id=$1`,[id]);
   await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'移入回收站',label,id,old.rows[0].name||old.rows[0].plate||old.rows[0].value]);
   return {id};
  });
 };
 if(kind==='catalog'){
  const r=await soft('catalog_entries','catalog','SELECT * FROM catalog_entries WHERE id=$1 AND deleted_at IS NULL');
  return json(res,200,{ok:true,...r,note:'已移入回收站，可在回收站恢复'});
 }
 if(kind==='shippers'){
  const r=await soft('organizations','shipper',"SELECT * FROM organizations WHERE id=$1 AND kind='shipper' AND deleted_at IS NULL");
  return json(res,200,{ok:true,...r,note:'已移入回收站，历史运单不受影响'});
 }
 if(kind==='drivers'){
  const r=await tx(async c=>{
   const old=await c.query("SELECT * FROM users WHERE id=$1 AND role='driver' AND deleted_at IS NULL FOR UPDATE",[id]);
   assert(old.rowCount,'司机不存在',404);
   await c.query('UPDATE users SET deleted_at=now(),active=false WHERE id=$1',[id]);
   await c.query('UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',[id]);
   await c.query('UPDATE vehicles SET driver_user_id=NULL WHERE driver_user_id=$1 AND deleted_at IS NULL',[id]);
   await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'移入回收站','driver',id,old.rows[0].name]);
   return {id};
  });
  return json(res,200,{ok:true,...r,note:'已移入回收站；原绑定车辆需重新指定司机'});
 }
 if(kind==='vehicles'){
  const r=await soft('vehicles','vehicle','SELECT * FROM vehicles WHERE id=$1 AND deleted_at IS NULL');
  return json(res,200,{ok:true,...r,note:'已移入回收站，历史车次保留'});
 }
}
if(method==='GET'&&pathname==='/api/recycle'){
 allow(u,['admin']);
 const [shippers,drivers,vehicles,catalog]=await Promise.all([
  db("SELECT id,'shippers' AS type,name AS label,deleted_at FROM organizations WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC"),
  db("SELECT id,'drivers' AS type,(name||' · '||phone) AS label,deleted_at FROM users WHERE role='driver' AND deleted_at IS NOT NULL ORDER BY deleted_at DESC"),
  db("SELECT id,'vehicles' AS type,(plate||' · '||length_m||'米') AS label,deleted_at FROM vehicles WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC"),
  db("SELECT id,'catalog' AS type,(kind||'：'||value) AS label,deleted_at FROM catalog_entries WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC")
 ]);
 return json(res,200,[...shippers.rows,...drivers.rows,...vehicles.rows,...catalog.rows]);
}
let rec=pathname.match(/^\/api\/recycle\/(shippers|drivers|vehicles|catalog)\/(\d+)(?:\/(restore))?$/);
if(rec){
 allow(u,['admin']);
 const kind=rec[1],id=parseId(rec[2]);
 const table={shippers:'organizations',drivers:'users',vehicles:'vehicles',catalog:'catalog_entries'}[kind];
 if(method==='POST'&&rec[3]==='restore'){
  const r=await tx(async c=>{
   const old=await c.query(`SELECT * FROM ${table} WHERE id=$1 AND deleted_at IS NOT NULL FOR UPDATE`,[id]);
   assert(old.rowCount,'回收站中没有该记录',404);
   if(kind==='shippers'){
    const conflict=await c.query("SELECT 1 FROM organizations WHERE name=$1 AND kind='shipper' AND deleted_at IS NULL AND id<>$2",[old.rows[0].name,id]);
    assert(!conflict.rowCount,'已有同名启用货主，请先重命名后再恢复',409);
   }
   if(kind==='drivers'){
    const conflict=await c.query('SELECT 1 FROM users WHERE phone=$1 AND deleted_at IS NULL AND id<>$2',[old.rows[0].phone,id]);
    assert(!conflict.rowCount,'已有同手机号账号，请先修改后再恢复',409);
   }
   if(kind==='vehicles'){
    const conflict=await c.query('SELECT 1 FROM vehicles WHERE plate=$1 AND deleted_at IS NULL AND id<>$2',[old.rows[0].plate,id]);
    assert(!conflict.rowCount,'已有同车牌车辆，请先修改后再恢复',409);
   }
   if(kind==='catalog'){
    const conflict=await c.query('SELECT 1 FROM catalog_entries WHERE kind=$1 AND value=$2 AND deleted_at IS NULL AND id<>$3',[old.rows[0].kind,old.rows[0].value,id]);
    assert(!conflict.rowCount,'该选项已存在，不能重复恢复',409);
   }
   await c.query(`UPDATE ${table} SET deleted_at=NULL,active=$2 WHERE id=$1`,[id,kind==='vehicles'?old.rows[0].active:true]);
   await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'从回收站恢复',kind,id,old.rows[0].name||old.rows[0].plate||old.rows[0].value]);
   return {id};
  });
  return json(res,200,{ok:true,...r});
 }
 if(method==='DELETE'&&!rec[3]){
  if(kind==='shippers'){
   const used=(await db('SELECT (SELECT COUNT(*)::int FROM waybills WHERE shipper_id=$1) AS bills,(SELECT COUNT(*)::int FROM users WHERE organization_id=$1 AND deleted_at IS NULL) AS users',[id])).rows[0];
   assert(!used.bills&&!used.users,`该货主仍被 ${used.bills} 票运单、${used.users} 个账号引用，不能彻底删除`,409);
  }
  if(kind==='drivers'){
   const used=(await db('SELECT (SELECT COUNT(*)::int FROM vehicles WHERE driver_user_id=$1) AS vehicles,(SELECT COUNT(*)::int FROM trips WHERE driver_user_id=$1) AS trips',[id])).rows[0];
   assert(!used.vehicles&&!used.trips,`该司机仍被 ${used.vehicles} 辆车、${used.trips} 个车次引用，不能彻底删除`,409);
  }
  if(kind==='vehicles'){
   const used=(await db('SELECT COUNT(*)::int AS trips FROM trips WHERE vehicle_id=$1',[id])).rows[0];
   assert(!used.trips,`该车辆仍有 ${used.trips} 个车次记录，不能彻底删除`,409);
  }
  const r=await tx(async c=>{
   const old=await c.query(`SELECT * FROM ${table} WHERE id=$1 AND deleted_at IS NOT NULL FOR UPDATE`,[id]);
   assert(old.rowCount,'回收站中没有该记录',404);
   if(kind==='drivers')await c.query('DELETE FROM auth_sessions WHERE user_id=$1',[id]);
   await c.query(`DELETE FROM ${table} WHERE id=$1`,[id]);
   await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'彻底删除',kind,id,old.rows[0].name||old.rows[0].plate||old.rows[0].value]);
   return {id};
  });
  return json(res,200,{ok:true,...r});
 }
}
if(method==='GET'&&pathname==='/api/stats'){
 allow(u,['admin','dispatcher']);
 const anchor=url.searchParams.get('date')||new Date().toISOString().slice(0,10);
 assert(/^\d{4}-\d{2}-\d{2}$/.test(anchor),'日期无效');
 const range=url.searchParams.get('range')||'today';
 let from=anchor,to=anchor;
 if(range==='7'||range==='30'){
  const n=Number(range);
  const d=new Date(anchor+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-(n-1));from=d.toISOString().slice(0,10);
 }else if(range==='custom'){
  from=url.searchParams.get('from')||anchor;to=url.searchParams.get('to')||anchor;
  assert(/^\d{4}-\d{2}-\d{2}$/.test(from)&&/^\d{4}-\d{2}-\d{2}$/.test(to),'自定义日期无效');
  assert(from<=to,'开始日期不能晚于结束日期');
 }else assert(range==='today','时间范围无效');
 const span=Math.round((Date.parse(to)-Date.parse(from))/86400000)+1;
 assert(span>=1&&span<=92,'统计区间需在 92 天以内');
 const prevTo=new Date(Date.parse(from)-86400000).toISOString().slice(0,10);
 const prevFrom=new Date(Date.parse(from)-span*86400000).toISOString().slice(0,10);
 const windowAgg=async(a,b)=>{
  const r=(await db(`SELECT COUNT(*)::int AS total,
   COUNT(*) FILTER(WHERE w.order_status='已下单')::int AS placed,
   COUNT(*) FILTER(WHERE w.order_status='已发')::int AS sent,
   COUNT(*) FILTER(WHERE w.order_status='取消')::int AS cancelled,
   COUNT(*) FILTER(WHERE t.status='在途')::int AS transit,
   COUNT(*) FILTER(WHERE t.status='在卸')::int AS unloading,
   COUNT(*) FILTER(WHERE t.status='空车返回')::int AS returned,
   COUNT(*) FILTER(WHERE w.order_status<>'取消' AND t.id IS NULL)::int AS unassigned,
   COUNT(*) FILTER(WHERE rc.id IS NOT NULL)::int AS signed,
   COALESCE(SUM(w.pieces) FILTER(WHERE w.order_status<>'取消'),0)::int AS pieces,
   COALESCE(SUM(w.frames) FILTER(WHERE w.order_status<>'取消'),0)::int AS frames,
   COUNT(DISTINCT t.vehicle_id)::int AS vehicles_used,
   ROUND(AVG(EXTRACT(EPOCH FROM (rc.received_at-w.sent_at))/3600)::numeric,1) AS avg_hours
   FROM waybills w LEFT JOIN trip_waybills tw ON tw.waybill_id=w.id LEFT JOIN trips t ON t.id=tw.trip_id LEFT JOIN receipts rc ON rc.waybill_id=w.id
   WHERE w.business_date BETWEEN $1 AND $2`,[a,b])).rows[0];
  const ext=(await db("SELECT COUNT(DISTINCT v.id)::int AS n FROM waybills w JOIN trip_waybills tw ON tw.waybill_id=w.id JOIN trips t ON t.id=tw.trip_id JOIN vehicles v ON v.id=t.vehicle_id WHERE w.business_date BETWEEN $1 AND $2 AND v.external=true AND w.order_status<>'取消'",[a,b])).rows[0].n;
  const active=(await db('SELECT COUNT(*)::int AS n, COUNT(*) FILTER(WHERE external)::int AS external FROM vehicles WHERE active=true AND deleted_at IS NULL')).rows[0];
  const internal=active.n-active.external;
  return {...r,internalActive:internal,externalUsed:ext,denominator:internal+ext,valid:r.total-r.cancelled};
 };
 const cur=await windowAgg(from,to),prev=await windowAgg(prevFrom,prevTo);
 const series=(await db(`SELECT to_char(d.day,'YYYY-MM-DD') AS date,
   COALESCE(COUNT(w.id) FILTER(WHERE w.order_status<>'取消'),0)::int AS bills,
   COALESCE(SUM(w.pieces) FILTER(WHERE w.order_status<>'取消'),0)::int AS pieces
   FROM generate_series($1::date,$2::date,'1 day') AS d(day)
   LEFT JOIN waybills w ON w.business_date=d.day
   GROUP BY d.day ORDER BY d.day`,[from,to])).rows;
 const byRoute=(await db(`SELECT w.route_name AS name,COALESCE(SUM(w.pieces) FILTER(WHERE w.order_status<>'取消'),0)::int AS pieces,COUNT(*) FILTER(WHERE w.order_status<>'取消')::int AS bills FROM waybills w WHERE w.business_date BETWEEN $1 AND $2 GROUP BY w.route_name ORDER BY pieces DESC LIMIT 10`,[from,to])).rows;
 const byShipper=(await db(`SELECT o.name,COALESCE(SUM(w.pieces) FILTER(WHERE w.order_status<>'取消'),0)::int AS pieces,COUNT(*) FILTER(WHERE w.order_status<>'取消')::int AS bills FROM waybills w JOIN organizations o ON o.id=w.shipper_id WHERE w.business_date BETWEEN $1 AND $2 GROUP BY o.name ORDER BY pieces DESC`,[from,to])).rows;
 const byVehicle=(await db(`SELECT v.plate AS name,COUNT(DISTINCT t.id)::int AS trips,COALESCE(SUM(w.pieces) FILTER(WHERE w.order_status<>'取消'),0)::int AS pieces FROM waybills w JOIN trip_waybills tw ON tw.waybill_id=w.id JOIN trips t ON t.id=tw.trip_id JOIN vehicles v ON v.id=t.vehicle_id WHERE w.business_date BETWEEN $1 AND $2 GROUP BY v.plate ORDER BY pieces DESC LIMIT 10`,[from,to])).rows;
 const byDriver=(await db(`SELECT COALESCE(u.name,'未绑定') AS name,COUNT(DISTINCT t.id)::int AS trips,COALESCE(SUM(w.pieces) FILTER(WHERE w.order_status<>'取消'),0)::int AS pieces FROM waybills w JOIN trip_waybills tw ON tw.waybill_id=w.id JOIN trips t ON t.id=tw.trip_id LEFT JOIN users u ON u.id=t.driver_user_id WHERE w.business_date BETWEEN $1 AND $2 GROUP BY u.name ORDER BY pieces DESC LIMIT 10`,[from,to])).rows;
 const pct=(a,b)=>b?Math.round(a/b*1000)/10:0;
 const shape=x=>({...x,utilization:pct(x.vehicles_used,x.denominator),completion:pct(x.signed,x.valid)});
 return json(res,200,{range,from,to,span,anchor,previous:{from:prevFrom,to:prevTo},
  counts:shape(cur),prev:shape(prev),series,byRoute,byShipper,byVehicle,byDriver,
  generatedAt:new Date().toISOString()});
}
// ===== 货主对账 =====
async function shipperStatement(u,sidRaw,from,to){
 allow(u,['admin','dispatcher','customer']);
 let sid=sidRaw;
 if(u.role==='customer')sid=String(u.organization_id);
 assert(sid,'请选择货主');
 const id=parseId(sid);
 assert(/^\d{4}-\d{2}-\d{2}$/.test(from)&&/^\d{4}-\d{2}-\d{2}$/.test(to),'日期无效');
 assert(from<=to,'开始日期不能晚于结束日期');
 const span=Math.round((Date.parse(to)-Date.parse(from))/86400000)+1;
 assert(span>=1&&span<=366,'对账区间需在 366 天以内');
 const s=await db('SELECT id,name FROM organizations WHERE id=$1 AND deleted_at IS NULL',[id]);
 assert(s.rowCount,'货主不存在',404);
 const raw=(await db(`WITH lines AS (
   SELECT wi.waybill_id,wi.line_no,wi.shipper_id,wi.cargo_name,wi.specification,wi.batch_no,wi.pieces,wi.frames
   FROM waybill_items wi
   UNION ALL
   SELECT w.id,1,w.shipper_id,w.cargo_name,w.specification,w.batch_no,w.pieces,w.frames
   FROM waybills w WHERE NOT EXISTS(SELECT 1 FROM waybill_items x WHERE x.waybill_id=w.id)
  )
  SELECT l.waybill_id,l.line_no,to_char(w.business_date,'YYYY-MM-DD') AS business_date,w.waybill_no,
   COALESCE(v.plate,'') AS plate,w.required_length_m::float AS required_length_m,
   COALESCE(du.name,'') AS driver_name,w.route_name,l.cargo_name,l.specification,COALESCE(l.batch_no,'') AS batch_no,
   l.pieces,l.frames,w.order_status,rc.received_pieces,
   (SELECT COUNT(*)::int FROM waybill_items x WHERE x.waybill_id=w.id) AS item_count,
   (SELECT COUNT(DISTINCT x.shipper_id)::int FROM waybill_items x WHERE x.waybill_id=w.id) AS shipper_count
  FROM lines l JOIN waybills w ON w.id=l.waybill_id
  LEFT JOIN trip_waybills tw ON tw.waybill_id=w.id LEFT JOIN trips t ON t.id=tw.trip_id
  LEFT JOIN vehicles v ON v.id=t.vehicle_id LEFT JOIN users du ON du.id=t.driver_user_id
  LEFT JOIN receipts rc ON rc.waybill_id=w.id
  WHERE l.shipper_id=$1 AND w.order_status<>'取消' AND w.business_date BETWEEN $2::date AND $3::date
  ORDER BY w.business_date DESC,w.id DESC,l.line_no`,[id,from,to])).rows;
 const rows=raw.map(r=>{const lines=Math.max(1,Number(r.item_count)||0),shs=Math.max(1,Number(r.shipper_count)||0);
  return {...r,carpool:lines>1?(shs>1?`拼车 · 共${lines}行 / ${shs}个货主`:`多批号 · 共${lines}行`):''}});
 const summary={bills:new Set(rows.map(r=>Number(r.waybill_id))).size,lines:rows.length,
  pieces:rows.reduce((a,r)=>a+(Number(r.pieces)||0),0),frames:rows.reduce((a,r)=>a+(Number(r.frames)||0),0)};
 const map=new Map();
 for(const r of rows){const k=r.cargo_name+'\u0001'+r.specification;
  const c=map.get(k)||{cargo_name:r.cargo_name,specification:r.specification,pieces:0,frames:0,lines:0};
  c.pieces+=Number(r.pieces)||0;c.frames+=Number(r.frames)||0;c.lines++;map.set(k,c)}
 const byCargo=[...map.values()].sort((a,b)=>b.pieces-a.pieces||String(a.cargo_name).localeCompare(String(b.cargo_name),'zh'));
 return {shipper:{id:Number(s.rows[0].id),name:s.rows[0].name},from,to,span,rows,summary,byCargo};
}
if(method==='GET'&&pathname==='/api/shipper-statement'){
 const d=await shipperStatement(u,url.searchParams.get('shipper_id'),url.searchParams.get('from')||'',url.searchParams.get('to')||'');
 return json(res,200,d);
}
if(method==='GET'&&pathname==='/api/export/shipper-statement'){
 const d=await shipperStatement(u,url.searchParams.get('shipper_id'),url.searchParams.get('from')||'',url.searchParams.get('to')||'');
 const out=[];
 for(const r of d.rows)out.push({__k:'d',...r});
 out.push({__k:'t',label:`共 ${d.summary.bills} 车 / ${d.summary.lines} 行`,pieces:d.summary.pieces,frames:d.summary.frames});
 out.push({__k:'gap'});
 out.push({__k:'h',label:'按货名 + 规格汇总'});
 for(const c of d.byCargo)out.push({__k:'c',cargo_name:c.cargo_name,specification:c.specification,pieces:c.pieces,frames:c.frames,lines:c.lines});
 const columns=[
  {header:'日期',width:12,value:r=>r.__k==='d'?r.business_date:r.__k==='t'?'合计':r.__k==='h'?r.label:''},
  {header:'运单号',width:20,value:r=>r.__k==='d'?r.waybill_no:r.__k==='t'?r.label:''},
  {header:'车牌',width:14,value:r=>r.__k==='d'?(r.plate||'待派车'):''},
  {header:'车型',width:10,value:r=>r.__k==='d'?`${r.required_length_m} 米`:''},
  {header:'司机',width:12,value:r=>r.__k==='d'?r.driver_name:''},
  {header:'送货线路',width:18,value:r=>r.__k==='d'?r.route_name:''},
  {header:'货名',width:16,value:r=>r.__k==='d'||r.__k==='c'?r.cargo_name:''},
  {header:'规格',width:14,value:r=>r.__k==='d'||r.__k==='c'?r.specification:''},
  {header:'批号',width:14,value:r=>r.__k==='d'?r.batch_no:''},
  {header:'件数',width:8,value:r=>r.__k==='d'||r.__k==='t'||r.__k==='c'?r.pieces:''},
  {header:'架数',width:8,value:r=>r.__k==='d'||r.__k==='t'||r.__k==='c'?r.frames:''},
  {header:'拼车说明',width:20,value:r=>r.__k==='d'?r.carpool:''},
  {header:'运单状态',width:10,value:r=>r.__k==='d'?r.order_status:''},
  {header:'签收情况',width:16,value:r=>r.__k==='d'?(r.received_pieces==null?'待签收':`已签收 ${r.received_pieces} 件`):''}
 ];
 const buf=buildXlsx({sheetName:'货主对账',title:`${d.shipper.name} 对账单 · ${d.from} 至 ${d.to}`,columns,rows:out});
 const name=encodeURIComponent(`货主对账单-${d.shipper.name}-${d.from}_${d.to}.xlsx`);
 res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':`attachment; filename="shipper-statement.xlsx"; filename*=UTF-8''${name}`,'Content-Length':buf.length,'Cache-Control':'no-store'});
 res.end(buf);return;
}
if(method==='GET'&&pathname==='/api/export/waybills'){
 allow(u,['admin','dispatcher']);
 const date=url.searchParams.get('date')||new Date().toISOString().slice(0,10);
 assert(/^\d{4}-\d{2}-\d{2}$/.test(date),'日期无效');
 const {where,args,order}=billFilters(u,url,date);
 const rows=(await db(`SELECT w.*,to_char(w.business_date,'YYYY-MM-DD') AS business_date,o.name AS shipper_name,t.status AS trip_status,v.plate,rc.received_pieces FROM waybills w JOIN organizations o ON o.id=w.shipper_id LEFT JOIN trip_waybills tw ON tw.waybill_id=w.id LEFT JOIN trips t ON t.id=tw.trip_id LEFT JOIN vehicles v ON v.id=t.vehicle_id LEFT JOIN receipts rc ON rc.waybill_id=w.id WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT 5000`,args)).rows;
 const columns=[
  {header:'日期',width:12,value:r=>r.business_date},
  {header:'运单号',width:20,value:r=>r.waybill_no},
  {header:'货主/厂家',width:18,value:r=>r.shipper_name},
  {header:'货名',width:12,value:r=>r.cargo_name},
  {header:'规格',width:12,value:r=>r.specification},
  {header:'件数',width:8,value:r=>r.pieces},
  {header:'架数',width:8,value:r=>r.frames},
  {header:'批号',width:14,value:r=>r.batch_no||''},
  {header:'提货地址',width:24,value:r=>r.pickup_address},
  {header:'送货地址',width:24,value:r=>r.delivery_address},
  {header:'线路',width:16,value:r=>r.route_name},
  {header:'需求车型',width:10,value:r=>`${Number(r.required_length_m)} 米`},
  {header:'订单状态',width:10,value:r=>r.order_status},
  {header:'车牌',width:14,value:r=>r.plate||'待派车'},
  {header:'车辆状态',width:12,value:r=>r.trip_status||'待派车'},
  {header:'签收件数',width:10,value:r=>r.received_pieces==null?'':r.received_pieces},
  {header:'备注',width:24,value:r=>r.notes||''}
 ];
 const buf=buildXlsx({sheetName:'调度台账',title:`中宇物流调度台账 ${date}（共 ${rows.length} 票）`,columns,rows});
 const name=encodeURIComponent(`中宇物流调度台账-${date}.xlsx`);
 res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':`attachment; filename="dispatch-${date}.xlsx"; filename*=UTF-8''${name}`,'Content-Length':buf.length,'Cache-Control':'no-store'});
 res.end(buf);return;
}
if(method==='GET'&&pathname.startsWith('/api/impact/')){
 allow(u,['admin']);
 const m=pathname.match(/^\/api\/impact\/(shippers|drivers|vehicles|catalog)\/(\d+)$/);
 assert(m,'类型无效');const kind=m[1],id=parseId(m[2]);
 if(kind==='shippers'){
  const r=(await db("SELECT COUNT(*)::int AS bills,COUNT(*) FILTER(WHERE order_status<>'取消')::int AS active_bills FROM waybills WHERE shipper_id=$1",[id])).rows[0];
  const users=(await db('SELECT COUNT(*)::int AS n FROM users WHERE organization_id=$1 AND deleted_at IS NULL',[id])).rows[0].n;
  return json(res,200,{label:'货主',items:[{name:'历史运单',count:r.bills},{name:'未取消运单',count:r.active_bills},{name:'关联账号',count:users}],canPurge:!r.bills&&!users});
 }
 if(kind==='drivers'){
  const v=(await db('SELECT COUNT(*)::int AS n FROM vehicles WHERE driver_user_id=$1 AND deleted_at IS NULL',[id])).rows[0].n;
  const t=(await db("SELECT COUNT(*)::int AS n,COUNT(*) FILTER(WHERE status<>'空车返回')::int AS active FROM trips WHERE driver_user_id=$1",[id])).rows[0];
  return json(res,200,{label:'司机',items:[{name:'绑定车辆',count:v},{name:'历史车次',count:t.n},{name:'未完成车次',count:t.active}],canPurge:!v&&!t.n});
 }
 if(kind==='vehicles'){
  const t=(await db("SELECT COUNT(*)::int AS n,COUNT(*) FILTER(WHERE status<>'空车返回')::int AS active FROM trips WHERE vehicle_id=$1",[id])).rows[0];
  return json(res,200,{label:'车辆',items:[{name:'历史车次',count:t.n},{name:'未完成车次',count:t.active}],canPurge:!t.n});
 }
 const c=(await db('SELECT kind,value FROM catalog_entries WHERE id=$1',[id])).rows[0];
 assert(c,'档案不存在',404);
 const col={cargo_name:'cargo_name',specification:'specification',batch_no:'batch_no',pickup_address:'pickup_address',delivery_address:'delivery_address',route_name:'route_name'}[c.kind];
 const used=(await db(`SELECT COUNT(*)::int AS n FROM waybills WHERE ${col}=$1`,[c.value])).rows[0].n;
 return json(res,200,{label:'档案选项',items:[{name:'引用运单',count:used}],canPurge:true,note:'删除后历史运单文字保留'});
}
if(method==='POST'&&pathname==='/api/waybills/batch/status'){
 allow(u,['admin','dispatcher']);
 const b=await body(req);
 assert(Array.isArray(b.ids)&&b.ids.length>0&&b.ids.length<=200,'请选择 1-200 票运单');
 assert(['已发','取消'].includes(b.status),'批量状态无效');
 const ids=[...new Set(b.ids.map(x=>parseId(x)))];
 const ok=[],failed=[];
 for(const id of ids){
  try{
   await tx(async c=>{
    const r=await c.query('SELECT * FROM waybills WHERE id=$1 FOR UPDATE',[id]);
    assert(r.rowCount,'运单不存在',404);
    const old=r.rows[0].order_status;
    assert(old!=='取消','已是取消状态');
    assert(old!==b.status,'状态未变化');
    if(b.status==='已发')assert(old==='已下单','仅已下单可标记已发');
    await c.query(`UPDATE waybills SET order_status=$1,sent_at=CASE WHEN $1='已发' THEN now() ELSE sent_at END,cancelled_at=CASE WHEN $1='取消' THEN now() ELSE cancelled_at END,cancel_reason=$3,updated_at=now() WHERE id=$2`,[b.status,id,b.status==='取消'?'批量取消':null]);
    await event(c,'waybill',id,'批量'+(b.status==='取消'?'取消':'标记已发'),old,b.status,u);
   });
   ok.push(id);
  }catch(e){failed.push({id,error:e.message})}
 }
 return json(res,200,{updated:ok.length,failed});
}
const IMPORT_SPEC={
 shippers:{label:'货主',headers:['名称'],sample:['三西厂']},
 drivers:{label:'司机',headers:['姓名','手机号','初始密码'],sample:['陈师傅','13800000001','test1234']},
 vehicles:{label:'车辆',headers:['车牌','车型(米)','载重(吨)','司机手机号','外部临时车(是/否)'],sample:['浙A1V517','13','30','13800000001','否']},
 catalog:{label:'档案选项',headers:['值'],sample:['玻璃']}
};
const cell=(r,i)=>String(r[i]??'').trim();
async function validateRows(type,kind,rows){
 const out=[];
 if(type==='catalog')assert(catalogKinds.includes(kind),'档案类型无效');
 const existing=new Set();
 if(type==='shippers'){(await db("SELECT name FROM organizations WHERE kind='shipper' AND deleted_at IS NULL")).rows.forEach(r=>existing.add(r.name))}
 if(type==='drivers'){(await db('SELECT phone FROM users WHERE deleted_at IS NULL')).rows.forEach(r=>existing.add(r.phone))}
 if(type==='vehicles'){(await db('SELECT plate FROM vehicles WHERE deleted_at IS NULL')).rows.forEach(r=>existing.add(r.plate))}
 if(type==='catalog'){(await db('SELECT value FROM catalog_entries WHERE kind=$1 AND deleted_at IS NULL',[kind])).rows.forEach(r=>existing.add(r.value))}
 const driverPhones=new Set((await db("SELECT phone FROM users WHERE role='driver' AND active=true AND deleted_at IS NULL")).rows.map(r=>r.phone));
 const seen=new Set();
 rows.forEach((r,idx)=>{
  const errors=[];const data={};const line=idx+2;
  if(type==='shippers'){
   const name=cell(r,0);if(!name)errors.push('名称不能为空');else if(name.length>100)errors.push('名称超过100字');
   else if(existing.has(name))errors.push('同名的启用货主已存在');
   else if(seen.has(name))errors.push('文件内名称重复');
   data.name=name;seen.add(name);
  }else if(type==='drivers'){
   const name=cell(r,0),phone=cell(r,1),pwd=cell(r,2);
   if(!name)errors.push('姓名不能为空');if(!/^1\d{10}$/.test(phone))errors.push('手机号须为11位数字');
   else if(existing.has(phone))errors.push('该手机号已存在');else if(seen.has(phone))errors.push('文件内手机号重复');
   if(pwd.length<8||pwd.length>128)errors.push('初始密码需8-128位');
   data.name=name;data.phone=phone;data.password=pwd;seen.add(phone);
  }else if(type==='vehicles'){
   const plate=cell(r,0),len=Number(cell(r,1)),cap=cell(r,2),dphone=cell(r,3),ext=cell(r,4)||'否';
   if(!plate)errors.push('车牌不能为空');else if(plate.length>30)errors.push('车牌过长');
   else if(existing.has(plate))errors.push('该车牌已存在');else if(seen.has(plate))errors.push('文件内车牌重复');
   if(![6.8,9.6,13].includes(len))errors.push('车型须为 6.8 / 9.6 / 13');
   if(cap&&!(Number(cap)>0))errors.push('载重须为正数');
   if(!driverPhones.has(dphone))errors.push('司机手机号不存在或司机未启用');
   if(!['是','否'].includes(ext))errors.push('外部临时车请填“是”或“否”');
   data.plate=plate;data.length_m=len;data.capacity_t=cap?Number(cap):null;data.driver_phone=dphone;data.external=ext==='是';seen.add(plate);
  }else{
   const value=cell(r,0);if(!value)errors.push('值不能为空');else if(value.length>250)errors.push('值超过250字');
   else if(existing.has(value))errors.push('该选项已存在');else if(seen.has(value))errors.push('文件内重复');
   data.value=value;seen.add(value);
  }
  out.push({line,data,errors,values:r});
 });
 return out;
}
if(method==='GET'&&pathname==='/api/import/template'){
 allow(u,['admin']);
 const type=url.searchParams.get('type'),kind=url.searchParams.get('kind')||'cargo_name';
 const spec=IMPORT_SPEC[type];assert(spec,'导入类型无效');
 if(type==='catalog')assert(catalogKinds.includes(kind),'档案类型无效');
 const name=type==='catalog'?`${catalogLabelsServer[kind]||kind}档案`:`${spec.label}档案`;
 const buf=buildXlsx({sheetName:name,title:`${name}批量导入模板（第1行为表头，请勿修改）`,columns:spec.headers.map(h=>({header:h,width:20,value:r=>r[h]})),rows:[Object.fromEntries(spec.headers.map((h,i)=>[h,spec.sample[i]]))]});
 res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':`attachment; filename="template-${type}.xlsx"; filename*=UTF-8''${encodeURIComponent(name+'导入模板.xlsx')}`,'Content-Length':buf.length,'Cache-Control':'no-store'});
 res.end(buf);return;
}
if(method==='POST'&&pathname==='/api/import/preview'){
 allow(u,['admin']);
 const b=await body(req);
 assert(IMPORT_SPEC[b.type],'导入类型无效');
 const buf=Buffer.from(String(b.content||''),'base64');
 assert(buf.length>0&&buf.length<=3*1024*1024,'文件为空或超过 3MB');
 let rows;
 try{rows=b.filename&&/\.csv$/i.test(b.filename)?readCsv(buf.toString('utf8')):readXlsx(buf)}
 catch(e){throw fail(400,'文件解析失败：'+e.message)}
 assert(rows.length>=1,'文件没有内容');
 const header=rows[0].map(x=>x.replace(/\s/g,'')),expected=IMPORT_SPEC[b.type].headers.map(x=>x.replace(/\s/g,''));
 const headerOk=expected.every((h,i)=>header[i]===h);
 const data=rows.slice(1);
 assert(data.length>0,'除表头外没有数据行');
 assert(data.length<=500,'单次最多导入 500 行，请拆分文件');
 const checked=await validateRows(b.type,b.kind,data);
 return json(res,200,{type:b.type,headerOk,expected,actual:header,rows:checked,summary:{total:checked.length,ok:checked.filter(x=>!x.errors.length).length,error:checked.filter(x=>x.errors.length).length}});
}
if(method==='POST'&&pathname==='/api/import/commit'){
 allow(u,['admin']);
 const b=await body(req);
 assert(IMPORT_SPEC[b.type],'导入类型无效');
 assert(Array.isArray(b.rows)&&b.rows.length>0&&b.rows.length<=500,'没有可导入的行');
 const checked=await validateRows(b.type,b.kind,b.rows.map(r=>r&&Array.isArray(r.values)?r.values:(Array.isArray(r)?r:Object.values(r))));
 const valid=checked.filter(x=>!x.errors.length);
 const failed=checked.filter(x=>x.errors.length).map(x=>({line:x.line,errors:x.errors}));
 let created=0;
 for(const row of valid){
  try{
   if(b.type==='shippers'){
    await tx(async c=>{const r=await c.query("INSERT INTO organizations(name,kind) VALUES($1,'shipper') RETURNING id",[row.data.name]);await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'批量导入货主','organization',r.rows[0].id,row.data.name])});
   }else if(b.type==='drivers'){
    const hash=await bcrypt.hash(row.data.password,12);
    await tx(async c=>{const org=await c.query("SELECT id FROM organizations WHERE name='中宇物流' AND kind='operator'");let oid=org.rowCount?org.rows[0].id:(await c.query("INSERT INTO organizations(name,kind) VALUES('中宇物流','operator') RETURNING id")).rows[0].id;const r=await c.query("INSERT INTO users(organization_id,phone,name,password_hash,role) VALUES($1,$2,$3,$4,'driver') RETURNING id",[oid,row.data.phone,row.data.name,hash]);await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'批量导入司机','user',r.rows[0].id,row.data.phone])});
   }else if(b.type==='vehicles'){
    await tx(async c=>{const d=await c.query("SELECT id FROM users WHERE phone=$1 AND role='driver' AND active=true AND deleted_at IS NULL",[row.data.driver_phone]);assert(d.rowCount,'司机不存在');const r=await c.query('INSERT INTO vehicles(plate,length_m,capacity_t,driver_user_id,external) VALUES($1,$2,$3,$4,$5) RETURNING id',[row.data.plate,row.data.length_m,row.data.capacity_t,d.rows[0].id,row.data.external]);await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'批量导入车辆','vehicle',r.rows[0].id,row.data.plate])});
   }else{
    await tx(async c=>{const r=await c.query('INSERT INTO catalog_entries(kind,value) VALUES($1,$2) RETURNING id',[b.kind,row.data.value]);await c.query('INSERT INTO audit_logs(actor_id,action,subject_type,subject_id,note) VALUES($1,$2,$3,$4,$5)',[u.id,'批量导入选项','catalog',r.rows[0].id,b.kind+':'+row.data.value])});
   }
   created++;
  }catch(e){failed.push({line:row.line,errors:[e.message]})}
 }
 return json(res,200,{created,failed});
}
const WAYBILL_HEADERS=['日期','货主','货名','规格','件数','架数','批号','提货地址','送货地址','线路','需求车型','车牌(可选)','备注'];
function normDate(s){
 const v=String(s||'').trim().replace(/\//g,'-').replace(/\./g,'-');
 let m=/^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
 if(!m)return null;
 const d=`${m[1]}-${String(m[2]).padStart(2,'0')}-${String(m[3]).padStart(2,'0')}`;
 return Number.isNaN(Date.parse(d))?null:d;
}
async function validateWaybillRows(rows){
 const shippers=new Map((await db("SELECT id,name FROM organizations WHERE kind='shipper' AND deleted_at IS NULL")).rows.map(r=>[r.name,r.id]));
 const catalog=new Map();
 (await db('SELECT kind,value FROM catalog_entries WHERE deleted_at IS NULL')).rows.forEach(r=>catalog.set(r.kind+'|'+r.value,true));
 const vehicles=new Map((await db('SELECT id,plate,length_m,driver_user_id FROM vehicles WHERE deleted_at IS NULL AND active=true')).rows.map(r=>[r.plate,r]));
 const out=[];const batchKeys=new Set();let seq=0;
 for(const [idx,r] of rows.entries()){
  const errors=[],warnings=[];let data={};const line=idx+2;
  const date=normDate(r[0]);if(!date)errors.push('日期格式应为 YYYY-MM-DD');
  const shipperName=cell(r,1);const shipperId=shippers.get(shipperName);
  if(!shipperName)errors.push('货主不能为空');else if(!shipperId)errors.push(`货主「${shipperName}」不存在，请先在基础资料建档`);
  const cargo=cell(r,2),spec=cell(r,3);
  if(!cargo)errors.push('货名不能为空');if(!spec)errors.push('规格不能为空');
  const pieces=Number(cell(r,4)),frames=cell(r,5)===''?0:Number(cell(r,5));
  if(!Number.isInteger(pieces)||pieces<=0)errors.push('件数须为正整数');
  if(!Number.isInteger(frames)||frames<0)errors.push('架数须为非负整数');
  const batch=cell(r,6),from=cell(r,7),to=cell(r,8),route=cell(r,9);
  if(!from)errors.push('提货地址不能为空');if(!to)errors.push('送货地址不能为空');if(!route)errors.push('线路不能为空');
  const lenRaw=String(cell(r,10)).replace(/[^\d.]/g,'');const len=Number(lenRaw);
  if(![6.8,9.6,13].includes(len))errors.push('需求车型须为 6.8 / 9.6 / 13');
  const plate=cell(r,11),notes=cell(r,12);
  let vehicle=null;
  if(plate){vehicle=vehicles.get(plate);if(!vehicle)errors.push(`车牌「${plate}」不存在或未启用`);else if(Number(vehicle.length_m)!==len)errors.push(`车牌车型 ${vehicle.length_m} 米与需求车型 ${len} 米不一致`)}
  for(const [kind,value,label] of [['cargo_name',cargo,'货名'],['specification',spec,'规格'],['pickup_address',from,'提货地址'],['delivery_address',to,'送货地址'],['route_name',route,'线路']]) if(value&&!catalog.has(kind+'|'+value))warnings.push(`${label}「${value}」不在档案中，导入后将自动新增`);
  if(batch&&!catalog.has('batch_no|'+batch))warnings.push(`批号「${batch}」不在档案中，导入后将自动新增`);
  if(date&&shipperId&&plate&&vehicle&&!errors.length){const k=date+'|'+plate;if(!batchKeys.has(k)){batchKeys.add(k);seq++}}
  data={business_date:date,shipper_id:shipperId,shipper_name:shipperName,cargo_name:cargo,specification:spec,pieces,frames,batch_no:batch||null,pickup_address:from,delivery_address:to,route_name:route,required_length_m:len,plate:plate||null,notes:notes||null};
  out.push({line,data,errors,warnings,values:r});
 }
 return out;
}
if(method==='GET'&&pathname==='/api/import/waybill-template'){
 allow(u,['admin','dispatcher']);
 const sample=['2026-12-12','三西厂','玻璃','138','42','2','BX-218','三西厂装货区','山西太原仓','山西220','13','','轻装轻放'];
 const buf=buildXlsx({sheetName:'运单',title:'运单批量导入模板（第1行为表头，请勿修改；车牌可留空，留空则不自动派车）',columns:WAYBILL_HEADERS.map((h,i)=>({header:h,width:i<2?14:16,value:r=>r[h]})),rows:[Object.fromEntries(WAYBILL_HEADERS.map((h,i)=>[h,sample[i]]))]});
 res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':`attachment; filename="template-waybills.xlsx"; filename*=UTF-8''${encodeURIComponent('运单导入模板.xlsx')}`,'Content-Length':buf.length,'Cache-Control':'no-store'});
 res.end(buf);return;
}
if(method==='POST'&&pathname==='/api/import/waybills/preview'){
 allow(u,['admin','dispatcher']);
 const b=await body(req);
 const buf=Buffer.from(String(b.content||''),'base64');
 assert(buf.length>0&&buf.length<=3*1024*1024,'文件为空或超过 3MB');
 let rows;try{rows=b.filename&&/\.csv$/i.test(b.filename)?readCsv(buf.toString('utf8')):readXlsx(buf)}catch(e){throw fail(400,'文件解析失败：'+e.message)}
 assert(rows.length>=2,'文件至少需要表头和一行数据');
 const header=rows[0].map(x=>String(x).replace(/\s/g,''));
 const headerOk=WAYBILL_HEADERS.map(x=>x.replace(/\s/g,'')).every((h,i)=>header[i]===h);
 assert(rows.slice(1).length<=500,'单次最多导入 500 行');
 const checked=await validateWaybillRows(rows.slice(1));
 return json(res,200,{headerOk,expected:WAYBILL_HEADERS,actual:rows[0],rows:checked,summary:{total:checked.length,ok:checked.filter(x=>!x.errors.length).length,error:checked.filter(x=>x.errors.length).length,warn:checked.filter(x=>x.warnings.length).length}});
}
if(method==='POST'&&pathname==='/api/import/waybills/commit'){
 allow(u,['admin','dispatcher']);
 const b=await body(req);
 const rows=Array.isArray(b.rows)?b.rows:[];
 assert(rows.length>0&&rows.length<=500,'没有可导入的行');
 const checked=await validateWaybillRows(rows);
 const valid=checked.filter(x=>!x.errors.length);
 const failed=checked.filter(x=>x.errors.length).map(x=>({line:x.line,errors:x.errors}));
 let created=0;const tripKeys=new Map();
 for(const row of valid){
  try{
   const d=row.data;
   await tx(async c=>{
    for(const [kind,value] of [['cargo_name',d.cargo_name],['specification',d.specification],['pickup_address',d.pickup_address],['delivery_address',d.delivery_address],['route_name',d.route_name],['batch_no',d.batch_no]]){
     if(value)await c.query('INSERT INTO catalog_entries(kind,value) VALUES($1,$2) ON CONFLICT DO NOTHING',[kind,value]);
    }
    const seq=await c.query('INSERT INTO number_counters(day,current_value) VALUES($1,1) ON CONFLICT(day) DO UPDATE SET current_value=number_counters.current_value+1 RETURNING current_value',[d.business_date]);
    const no=`ZY${d.business_date.replaceAll('-','')}-${String(seq.rows[0].current_value).padStart(4,'0')}`;
    const r=await c.query(`INSERT INTO waybills(waybill_no,business_date,shipper_id,cargo_name,specification,pieces,frames,batch_no,pickup_address,delivery_address,route_name,required_length_m,notes,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,[no,d.business_date,d.shipper_id,d.cargo_name,d.specification,d.pieces,d.frames,d.batch_no,d.pickup_address,d.delivery_address,d.route_name,d.required_length_m,d.notes,u.id]);
    await c.query('INSERT INTO waybill_items(waybill_id,line_no,shipper_id,cargo_name,specification,batch_no,pieces,frames) VALUES($1,1,$2,$3,$4,$5,$6,$7)',[r.rows[0].id,d.shipper_id,d.cargo_name,d.specification,d.batch_no,d.pieces,d.frames]);
    await event(c,'waybill',r.rows[0].id,'批量导入建单',null,'已下单',u,'Excel 导入');
    if(d.plate){
     let tripId=tripKeys.get(d.plate);
     if(!tripId){
      const v=await c.query('SELECT id,driver_user_id FROM vehicles WHERE plate=$1 AND active=true AND deleted_at IS NULL',[d.plate]);
      assert(v.rowCount,'车辆不存在');
      const found=await c.query("SELECT id FROM trips WHERE vehicle_id=$1 AND status='待派车' AND created_at::date=$2 ORDER BY id DESC LIMIT 1",[v.rows[0].id,d.business_date]);
      if(found.rowCount)tripId=found.rows[0].id;
      else{const t=await c.query('INSERT INTO trips(trip_no,vehicle_id,driver_user_id) VALUES($1,$2,$3) RETURNING id',['T-'+crypto.randomUUID().slice(0,8).toUpperCase(),v.rows[0].id,v.rows[0].driver_user_id]);tripId=t.rows[0].id;await event(c,'trip',tripId,'导入创建车次',null,'待派车',u,'Excel 导入')}
      tripKeys.set(d.plate,tripId);
     }
     await c.query('INSERT INTO trip_waybills(waybill_id,trip_id,loaded_pieces,loaded_frames) VALUES($1,$2,$3,$4) ON CONFLICT(waybill_id) DO NOTHING',[r.rows[0].id,tripId,d.pieces,d.frames]);
    }
   });
   created++;
  }catch(e){failed.push({line:row.line,errors:[e.message]})}
 }
 return json(res,200,{created,failed});
}
if(method==='GET'&&pathname==='/api/waybills')return json(res,200,await listBills(u,url));if(method==='POST'&&pathname==='/api/waybills')return json(res,201,await createBill(u,await body(req)));
let m=pathname.match(/^\/api\/waybills\/(\d+)(?:\/(status|receipt))?$/);if(m){let id=parseId(m[1]);if(method==='GET'&&!m[2])return json(res,200,await billDetail(u,id));if(method==='PATCH'&&m[2]==='status')return json(res,200,await changeBill(u,id,await body(req)));if(method==='POST'&&m[2]==='receipt')return json(res,201,await sign(u,id,await body(req)))}
if(method==='GET'&&pathname==='/api/trips'){let args=[],where='';if(u.role==='driver'){where='WHERE t.driver_user_id=$1';args=[u.id]}else if(u.role==='customer')throw fail(403,'无权查看车次汇总');let r=await db(`SELECT t.id,t.trip_no,t.status,t.platform_checked,t.planned_return_at,v.plate,v.length_m,u.name AS driver_name,COALESCE(COUNT(w.id),0)::int AS bill_count,COALESCE(SUM(w.pieces) FILTER(WHERE w.order_status!='取消'),0)::int AS pieces FROM trips t JOIN vehicles v ON v.id=t.vehicle_id LEFT JOIN users u ON u.id=t.driver_user_id LEFT JOIN trip_waybills tw ON tw.trip_id=t.id LEFT JOIN waybills w ON w.id=tw.waybill_id ${where} GROUP BY t.id,v.id,u.id ORDER BY t.id DESC LIMIT 100`,args);return json(res,200,r.rows)}
if(method==='POST'&&pathname==='/api/trips')return json(res,201,await createTrip(u,await body(req)));
m=pathname.match(/^\/api\/trips\/(\d+)\/(assign|status|platform)$/);if(m){let id=parseId(m[1]),b=await body(req);if(method==='POST'&&m[2]==='assign')return json(res,200,await assign(u,id,b));if(method==='PATCH'&&m[2]==='status')return json(res,200,await changeTrip(u,id,b));if(method==='PATCH'&&m[2]==='platform'){allow(u,['admin','dispatcher']);assert(typeof b.checked==='boolean','checked 必须为布尔值');let r=await tx(async c=>{let t=await c.query('SELECT * FROM trips WHERE id=$1 FOR UPDATE',[id]);assert(t.rowCount,'车次不存在',404);await c.query('UPDATE trips SET platform_checked=$1,platform_checked_at=CASE WHEN $1 THEN now() ELSE NULL END,updated_at=now() WHERE id=$2',[b.checked,id]);await event(c,'trip',id,'平台任务',String(t.rows[0].platform_checked),String(b.checked),u);return {id,checked:b.checked}});return json(res,200,r)}}
if(method==='GET'&&pathname==='/api/plans')return json(res,200,await listPlans(u,url));
if(method==='POST'&&pathname==='/api/plans')return json(res,201,await createPlan(u,await body(req)));
if(method==='POST'&&pathname==='/api/plans/from-waybill')return json(res,201,await createPlanFromWaybill(u,await body(req)));
if(method==='POST'&&pathname==='/api/plans/import-leave')return json(res,200,await importLeaveText(u,await body(req)));
let pm=pathname.match(/^\/api\/plans\/(\d+)(?:\/(convert))?$/);
if(pm){const id=parseId(pm[1]);
 if(method==='PATCH'&&!pm[2])return json(res,200,await updatePlan(u,id,await body(req)));
 if(method==='POST'&&pm[2]==='convert')return json(res,200,await convertPlan(u,id));
 if(method==='DELETE'&&!pm[2]){allow(u,['admin','dispatcher']);return json(res,200,await updatePlan(u,id,{status:'已取消'}))}
}
throw fail(404,'接口不存在')}
// ===== 闲置车辆接口层（函数声明提升，可在 route 内调用）=====
async function unloadingTimeoutHours(){
  const r=await db("SELECT value FROM app_settings WHERE key='unloading_timeout_hours'");
  const n=Number(r.rows[0]?.value);
  return Number.isFinite(n)&&n>0?n:12;
}

// 服务端：今日待办汇总 + 台账按待办筛选
// ===== 运单日历：按月统计每天票数与待发计划 =====
async function calendarCounts(u,url){
  allow(u,['admin','dispatcher']);
  const month=url.searchParams.get('month')||new Date().toISOString().slice(0,7);
  assert(/^\d{4}-\d{2}$/.test(month),'月份格式应为 YYYY-MM');
  const from=month+'-01';
  const bills=(await db(`SELECT to_char(business_date,'YYYY-MM-DD') AS d,COUNT(*)::int AS n
    FROM waybills WHERE order_status<>'取消'
      AND business_date>=$1::date AND business_date<$1::date+interval '1 month'
    GROUP BY 1`,[from])).rows;
  const plans=(await db(`SELECT to_char(planned_date,'YYYY-MM-DD') AS d,COUNT(*)::int AS n
    FROM planned_waybills WHERE status IN ('待排车','已预派')
      AND planned_date>=$1::date AND planned_date<$1::date+interval '1 month'
    GROUP BY 1`,[from])).rows;
  const days={};
  for(const r of bills)days[r.d]={bills:r.n,plans:0};
  for(const r of plans){(days[r.d]=days[r.d]||{bills:0,plans:0}).plans=r.n}
  return {month,days};
}

// ===== 常用货主快捷开单 =====
async function numSetting(key,dflt){
  const r=await db('SELECT value FROM app_settings WHERE key=$1',[key]);
  const n=Number(r.rows[0]?.value);
  return Number.isFinite(n)&&n>0?n:dflt;
}
async function frequentConfig(){
  const days=Math.min(365,Math.round(await numSetting('frequent_shipper_days',90)));
  const limit=Math.min(20,Math.round(await numSetting('frequent_shipper_limit',6)));
  return {days,limit};
}
// 近 N 天发货票数最多的 M 个货主；线路优先取档案手填 default_route，否则取历史出现最多的线路
async function frequentShippers(u){
  allow(u,['admin','dispatcher']);
  const {days,limit}=await frequentConfig();
  const r=await db(`SELECT o.id,o.name,COUNT(w.id)::int AS bills,
      COALESCE(NULLIF(o.default_route,''),
        (SELECT w2.route_name FROM waybills w2
          WHERE w2.shipper_id=o.id AND w2.order_status<>'取消' AND w2.route_name IS NOT NULL
          GROUP BY w2.route_name ORDER BY COUNT(*) DESC,w2.route_name LIMIT 1)) AS route
    FROM organizations o
    JOIN waybills w ON w.shipper_id=o.id AND w.order_status<>'取消'
      AND w.business_date >= current_date - ($1::int - 1)
    WHERE o.kind='shipper' AND o.deleted_at IS NULL AND o.active=true
    GROUP BY o.id,o.name,o.default_route
    ORDER BY bills DESC,o.name LIMIT $2`,[days,limit]);
  return {days,limit,items:r.rows.map(x=>({id:x.id,name:x.name,bills:x.bills,route:x.route||null}))};
}

async function todoSummary(u){
  allow(u,['admin','dispatcher']);
  const hours=await unloadingTimeoutHours();
  const h=String(hours);
  const r=await db(`SELECT
    (SELECT COUNT(*)::int FROM planned_waybills WHERE status IN ('待排车','已预派')) AS plans,
    (SELECT COUNT(DISTINCT w.id)::int FROM waybills w JOIN waybill_items wi ON wi.waybill_id=w.id
       WHERE w.order_status='已下单' AND wi.arrival_date<=current_date) AS arrival_overdue,
    (SELECT COUNT(DISTINCT w.id)::int FROM waybills w JOIN waybill_items wi ON wi.waybill_id=w.id
       WHERE w.order_status='已下单' AND wi.arrival_date>current_date AND wi.arrival_date<=current_date+3) AS arrival_soon,
    (SELECT COUNT(DISTINCT w.id)::int FROM waybills w JOIN trip_waybills tw ON tw.waybill_id=w.id JOIN trips t ON t.id=tw.trip_id
       WHERE w.order_status<>'取消' AND t.status='在卸' AND t.unloading_at IS NOT NULL
         AND t.unloading_at<=now()-($1||' hours')::interval
         AND NOT EXISTS(SELECT 1 FROM receipts rc WHERE rc.waybill_id=w.id)) AS unloading,
    (SELECT COUNT(*)::int FROM waybills w
       WHERE w.order_status='已发' AND w.sent_at IS NOT NULL AND w.sent_at<=now()-interval '24 hours'
         AND NOT EXISTS(SELECT 1 FROM receipts rc WHERE rc.waybill_id=w.id)) AS unsigned`,[h]);
  const o=r.rows[0];
  const unl=(await db(`SELECT DISTINCT w.id AS waybill_id,w.waybill_no,v.plate
     FROM waybills w JOIN trip_waybills tw ON tw.waybill_id=w.id JOIN trips t ON t.id=tw.trip_id
     JOIN vehicles v ON v.id=t.vehicle_id
     WHERE w.order_status<>'取消' AND t.status='在卸' AND t.unloading_at IS NOT NULL
       AND t.unloading_at<=now()-($1||' hours')::interval
       AND NOT EXISTS(SELECT 1 FROM receipts rc WHERE rc.waybill_id=w.id)
     ORDER BY w.id DESC LIMIT 20`,[h])).rows;
  return {hours,plans:o.plans,arrival:{overdue:o.arrival_overdue,soon:o.arrival_soon},
    unloading:{count:o.unloading,items:unl},unsigned:o.unsigned,docs:{count:0,ready:false}};
}

async function idleVehicles(u){
  allow(u,['admin','dispatcher']);
  const hours=await unloadingTimeoutHours();
  const vs=(await db("SELECT v.id,v.plate,v.length_m,v.capacity_t,v.status,v.usual_route,v.external,v.created_at,u.name AS driver_name,u.phone AS driver_phone FROM vehicles v LEFT JOIN users u ON u.id=v.driver_user_id WHERE v.deleted_at IS NULL")).rows;
  const openRows=(await db("SELECT t.vehicle_id,t.status AS trip_status,t.unloading_at,r.id AS receipt_id FROM trip_waybills tw JOIN trips t ON t.id=tw.trip_id JOIN waybills w ON w.id=tw.waybill_id LEFT JOIN receipts r ON r.waybill_id=tw.waybill_id WHERE w.order_status<>'取消'")).rows;
  const plannedIds=new Set((await db("SELECT DISTINCT planned_vehicle_id AS vid FROM waybills WHERE planned_vehicle_id IS NOT NULL AND order_status<>'取消'")).rows.map(x=>Number(x.vid)));
  const lastDoneMap=new Map((await db("SELECT t.vehicle_id,MAX(r.received_at) AS last_done FROM trip_waybills tw JOIN trips t ON t.id=tw.trip_id JOIN receipts r ON r.waybill_id=tw.waybill_id GROUP BY t.vehicle_id")).rows.map(x=>[Number(x.vehicle_id),x.last_done?new Date(x.last_done).getTime():null]));
  const lastTripMap=new Map((await db("SELECT DISTINCT ON (vehicle_id) vehicle_id,status FROM trips ORDER BY vehicle_id,id DESC")).rows.map(x=>[Number(x.vehicle_id),x.status]));
  const snoozeSet=new Set((await db('SELECT vehicle_id FROM vehicle_snooze WHERE day=current_date')).rows.map(x=>Number(x.vehicle_id)));
  const items=idleCompute(vs,openRows,plannedIds,lastDoneMap,lastTripMap,snoozeSet,hours,Date.now());
  return {hours,total:vs.filter(v=>v.status==='在用').length,items};
}


http.createServer((req,res)=>route(req,res).catch(e=>{console.error(e.status?e.message:e);json(res,e.status||500,{error:e.status?e.message:'服务器错误'})})).listen(PORT,HOST,()=>console.log(`中宇调度 API listening on ${HOST}:${PORT}`));
