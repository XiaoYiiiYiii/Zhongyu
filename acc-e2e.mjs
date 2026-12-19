// 账号体系端到端验收：注册→待审核不能登录→通过→登录→脱敏→查看→停用→删除→恢复
const BASE=process.env.BASE||'http://127.0.0.1:8081';
const out=[];
let fails=0;
const ok=(cond,label,detail='')=>{if(!cond)fails++;out.push(`${cond?'PASS':'FAIL'} ${label}${detail?' | '+detail:''}`)};
async function req(path,{method='GET',token,body}={}){
 const r=await fetch(BASE+path,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
 let data=null;try{data=await r.json()}catch{}
 return {status:r.status,data};
}
const P2='19900000002',P3='19900000003',PWD='Abcd1234';
const run=async()=>{
 // 0 清理
 // 1 注册
 let r=await req('/api/register',{method:'POST',body:{name:'测试调度',phone:P2,password:PWD,role:'dispatcher',note:'测试用 调度 张三'}});
 ok(r.status===201,'1 注册成功',`status=${r.status} ${r.data?.message||r.data?.error||''}`);
 // 2 弱密码
 r=await req('/api/register',{method:'POST',body:{name:'弱密码',phone:'19900000009',password:'abcdefgh',role:'dispatcher'}});
 ok(r.status===400&&/字母和数字/.test(r.data?.error||''),'2 弱密码被拒',r.data?.error||'');
 // 3 重复注册
 r=await req('/api/register',{method:'POST',body:{name:'重复',phone:P2,password:PWD,role:'driver'}});
 ok(r.status===409,'3 重复手机号被拒',`status=${r.status} ${r.data?.error||''}`);
 // 4 待审核登录被拒
 r=await req('/api/login',{method:'POST',body:{phone:P2,password:PWD}});
 ok(r.status===403&&/审核中/.test(r.data?.error||''),'4 待审核不能登录',`${r.status} ${r.data?.error||''}`);
 // 5 管理员登录
 r=await req('/api/login',{method:'POST',body:{phone:'19900000001',password:'Admin1234'}});
 ok(r.status===200&&r.data?.token,'5 管理员登录',`status=${r.status}`);
 const admin=r.data?.token;
 // 6 待审核列表 + 脱敏
 r=await req('/api/accounts?scope=pending',{token:admin});
 const pend=(r.data||[]).find(x=>x.phone&&x.phone.includes('****'));
 const row=(r.data||[])[0];
 ok(r.status===200&&row&&/\*\*\*\*/.test(row.phone),'6 列表手机号已脱敏',`phone=${row?.phone}`);
 ok(row&&row.status==='pending','7 待审核状态',`status=${row?.status}`);
 const pendId=row?.id;
 // 8 通过审核（调整角色为 driver）
 r=await req(`/api/accounts/${pendId}/review`,{method:'POST',token:admin,body:{action:'approve',role:'driver'}});
 ok(r.status===200&&r.data?.status==='approved'&&r.data?.role==='driver','8 审核通过并可改角色',`${r.status} role=${r.data?.role}`);
 // 9 通过后可登录
 r=await req('/api/login',{method:'POST',body:{phone:P2,password:PWD}});
 ok(r.status===200&&r.data?.token,'9 通过后可登录',`status=${r.status} ${r.data?.error||''}`);
 const tok2=r.data?.token;
 // 10 查看完整手机号 + 日志
 r=await req(`/api/accounts/${pendId}/phone`,{token:admin});
 ok(r.status===200&&r.data?.phone===P2,'10 管理员查看完整手机号',`phone=${r.data?.phone}`);
 r=await req('/api/accounts?scope=all',{token:admin});
 const after=(r.data||[]).find(x=>x.id===pendId);
 ok(/\*\*\*\*/.test(after?.phone||''),'11 普通列表仍为脱敏',`phone=${after?.phone}`);
 // 12 非管理员不能审核/查看
 r=await req(`/api/accounts/${pendId}/phone`,{token:tok2});
 ok(r.status===403,'12 非管理员不能看完整号',`status=${r.status}`);
 // 13 拒绝流程
 await req('/api/register',{method:'POST',body:{name:'测试货主',phone:P3,password:PWD,role:'customer',note:'测试货主'}});
 r=await req('/api/accounts?scope=pending',{token:admin});
 const p3=(r.data||[]).find(x=>x.applied_role==='customer');
 r=await req(`/api/accounts/${p3.id}/review`,{method:'POST',token:admin,body:{action:'reject',reason:'资料不全，请补充单位名称'}});
 ok(r.status===200&&r.data?.status==='rejected','13 拒绝并记录原因',`status=${r.data?.status}`);
 r=await req('/api/login',{method:'POST',body:{phone:P3,password:PWD}});
 ok(r.status===403&&/审核未通过/.test(r.data?.error||''),'14 被拒登录提示原因',`${r.status} ${r.data?.error||''}`);
 // 15 停用
 r=await req(`/api/accounts/${pendId}`,{method:'PATCH',token:admin,body:{active:false}});
 ok(r.status===200,'15 停用账号',`status=${r.status}`);
 r=await req('/api/login',{method:'POST',body:{phone:P2,password:PWD}});
 ok(r.status===403&&/停用/.test(r.data?.error||''),'16 停用后不能登录',`${r.status} ${r.data?.error||''}`);
 // 17 不能删除自己
 const me=await req('/api/me',{token:admin});
 const myId=me.data?.id;
 r=await req(`/api/accounts/${myId}`,{method:'DELETE',token:admin});
 ok(r.status===400,'17 不能删除自己',`${r.status} ${r.data?.error||''}`);
 // 18 删除
 r=await req(`/api/accounts/${pendId}`,{method:'DELETE',token:admin});
 ok(r.status===200,'18 删除账号（软删除）',`status=${r.status}`);
 r=await req('/api/accounts?scope=live',{token:admin});
 ok(!(r.data||[]).some(x=>x.id===pendId),'19 已删除不在在用列表');
 r=await req('/api/accounts?scope=deleted',{token:admin});
 ok((r.data||[]).some(x=>x.id===pendId),'20 已删除里能找到');
 r=await req('/api/login',{method:'POST',body:{phone:P2,password:PWD}});
 ok(r.status===401||r.status===403,'21 删除后不能登录',`status=${r.status} ${r.data?.error||''}`);
 // 22 恢复（此时手机号仍空着）
 r=await req(`/api/accounts/${pendId}/restore`,{method:'POST',token:admin});
 ok(r.status===200,'22 恢复账号',`${r.status} ${r.data?.error||''}`);
 r=await req('/api/login',{method:'POST',body:{phone:P2,password:PWD}});
 ok(r.status===200,'23 恢复后可登录',`${r.status} ${r.data?.error||''}`);
 // 24 再删一次，验证删除后手机号可重新注册
 r=await req(`/api/accounts/${pendId}`,{method:'DELETE',token:admin});
 ok(r.status===200,'24 再次删除',`${r.status}`);
 r=await req('/api/register',{method:'POST',body:{name:'重新注册',phone:P2,password:PWD,role:'dispatcher'}});
 ok(r.status===201,'25 删除后手机号可重新注册',`${r.status} ${r.data?.error||''}`);
 console.log(out.join('\n'));
 console.log(`\n${fails?`FAILED ${fails} 项`:'ALL PASS'} (${out.length} 项)`);
 process.exitCode=fails?1:0;
};
run().catch(e=>{console.log(out.join('\n'));console.log('EXCEPTION',e.message);process.exitCode=1});
