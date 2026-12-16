// 闲置车辆判定（纯函数，不碰数据库，便于单测）
// 入参：
//   vehicles     车辆行（含 id/plate/length_m/status/usual_route/created_at/driver_name/driver_phone/external/capacity_t）
//   openRows     未取消运单的车次行（vehicle_id / trip_status / unloading_at / receipt_id）
//   plannedIds   已被预选占用的车辆 id 集合
//   lastDoneMap  vehicle_id -> 最近签收时间(ms)
//   lastTripMap  vehicle_id -> 最近车次状态
//   snoozeSet    当天已折叠的车辆 id
//   hours        在卸超时小时数
//   now          当前时间(ms)
// 规则：
//   1) 只有 status==='在用' 的车参与
//   2) 有未签收且未超时的进行中运单 → 忙，不出现
//   3) 被预选占用 → 不出现
//   4) 在卸超过 hours 小时仍无签收 → 视为空闲，但标 unload_overdue
//   5) 最近车次为“空车返回” → 标 returning（仍出现）
//   6) 按空闲时长倒序
export function idleCompute(vehicles,openRows,plannedIds,lastDoneMap,lastTripMap,snoozeSet,hours,now){
  const items=[];
  for(const v of vehicles){
    const vid=Number(v.id);
    if(v.status!=='在用')continue;
    let busy=0,overdue=0;
    for(const r of openRows){
      if(Number(r.vehicle_id)!==vid||r.receipt_id)continue;
      const late=r.trip_status==='在卸'&&r.unloading_at&&(now-new Date(r.unloading_at).getTime())>=hours*3600000;
      if(late)overdue++;else busy++;
    }
    if(busy>0||plannedIds.has(vid))continue;
    const base=lastDoneMap.get(vid)??new Date(v.created_at).getTime();
    items.push({
      id:vid,plate:v.plate,length_m:Number(v.length_m),capacity_t:v.capacity_t,
      status:v.status,usual_route:v.usual_route,external:v.external,
      driver_name:v.driver_name,driver_phone:v.driver_phone,
      idle_hours:Math.max(0,Math.floor((now-base)/3600000)),
      last_done_at:lastDoneMap.get(vid)?new Date(lastDoneMap.get(vid)).toISOString():null,
      returning:lastTripMap.get(vid)==='空车返回',
      unload_overdue:overdue>0,
      snoozed:snoozeSet.has(vid)
    });
  }
  items.sort((a,b)=>b.idle_hours-a.idle_hours||String(a.plate).localeCompare(String(b.plate)));
  return items;
}
