const B='http://127.0.0.1:3100';
const login=async(p)=>{const r=await fetch(B+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({phone:p,password:'Demo12345678'})});return (await r.json()).token};
for(const [label,phone] of [['调度员','13900000002'],['司机','13900000011']]){
  const tk=await login(phone);
  if(!tk){console.log(label,'登录失败');continue}
  const r=await fetch(B+'/api/todo',{headers:{authorization:'Bearer '+tk}});
  console.log(label,'GET /api/todo ->',r.status);
}
