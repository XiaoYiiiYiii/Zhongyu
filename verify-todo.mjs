const B='http://127.0.0.1:3100';
const j=async(p,o={})=>{const r=await fetch(B+p,{headers:{'content-type':'application/json',...(o.token?{authorization:'Bearer '+o.token}:{})},method:o.method||'GET',body:o.body?JSON.stringify(o.body):undefined});return{status:r.status,d:await r.json().catch(()=>null)}};
const {status:ls,d:lg}=await j('/api/login',{method:'POST',body:{phone:'13900000001',password:'Demo12345678'}});
console.log('login',ls,lg?.user?.role);
const tk=lg?.token; if(!tk){console.log('login failed');process.exit(1)}
const t=await j('/api/todo',{token:tk});
console.log('todo status',t.status);
console.log(JSON.stringify(t.d,null,1));
for(const k of ['arrival_overdue','arrival_soon','unloading','unsigned']){
  const r=await j('/api/waybills?todo='+k,{token:tk});
  console.log(k,'->',r.status,Array.isArray(r.d)?('票数 '+r.d.length+' : '+r.d.map(b=>b.waybill_no).join(',')):JSON.stringify(r.d).slice(0,120));
}
