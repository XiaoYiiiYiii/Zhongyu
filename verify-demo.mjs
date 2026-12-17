const B='http://127.0.0.1:3100';
const j=async(p,o={})=>{const r=await fetch(B+p,{headers:{'content-type':'application/json',...(o.token?{authorization:'Bearer '+o.token}:{})},method:o.method||'GET',body:o.body?JSON.stringify(o.body):undefined});const t=await r.text();let d;try{d=JSON.parse(t)}catch{d=t.slice(0,200)}return{status:r.status,d}};
const login=await j('/api/login',{method:'POST',body:{phone:'13900000001',password:'Demo12345678'}});
console.log('login',login.status,login.d?.user?.role);
const tk=login.d?.token;if(!tk){console.log(login);process.exit(1)}
const idle=await j('/api/idle-vehicles',{token:tk});
console.log('idle status',idle.status,'hours',idle.d?.hours,'total',idle.d?.total);
console.log(idle.d.items.map(x=>`${x.plate} ${x.length_m}米 ${x.driver_name} ${x.driver_phone} ${x.idle_hours}h returning=${x.returning} overdue=${x.unload_overdue} route=${x.usual_route}`).join('\n'));
const settings=await j('/api/settings',{token:tk});
console.log('settings',settings.status,JSON.stringify(settings.d));
