const B='http://127.0.0.1:3100';
const j=async(p,o={})=>{const r=await fetch(B+p,{headers:{'content-type':'application/json',...(o.token?{authorization:'Bearer '+o.token}:{})},method:o.method||'GET',body:o.body?JSON.stringify(o.body):undefined});return{status:r.status,d:await r.json().catch(()=>null)}};
const {d:lg}=await j('/api/login',{method:'POST',body:{phone:'13900000001',password:'Demo12345678'}});
const tk=lg.token;
const before=(await j('/api/idle-vehicles',{token:tk})).d;
console.log('保存前闲置:',before.items.map(x=>x.plate).join(','));
const body={business_date:'2026-12-16',required_length_m:9.6,pickup_address:'杭州仓',delivery_address:'苏州仓',route_name:'杭州→苏州',
  planned_vehicle_id:3,items:[{shipper_id:2,cargo_name:'浮法玻璃',specification:'1830×2440',batch_no:'B20261202',pieces:100,frames:5,arrival_date:'2026-12-16',batch_note:''}]};
const r=await j('/api/waybills',{method:'POST',token:tk,body});
console.log('建单:',r.status,r.d?.waybill_no||JSON.stringify(r.d).slice(0,160));
const after=(await j('/api/idle-vehicles',{token:tk})).d;
console.log('保存后闲置:',after.items.map(x=>x.plate).join(','));
console.log('浙A33333 已消失:',!after.items.some(x=>x.plate==='浙A33333'));
const bills=(await j('/api/waybills?date=2026-12-16',{token:tk})).d;
const list=Array.isArray(bills)?bills:bills.items||bills.waybills||[];
console.log('台账票数:',list.length,'新单在台账:',list.some(b=>b.waybill_no===r.d?.waybill_no));
