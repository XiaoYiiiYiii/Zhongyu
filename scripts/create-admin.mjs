// 在服务器上创建第一个管理员账号
// 用法：node scripts/create-admin.mjs 13800000000 你的密码 张三
import pg from 'pg';
import bcrypt from 'bcryptjs';

const [phone, password, name = '管理员'] = process.argv.slice(2);
if (!/^1\d{10}$/.test(phone || '') || !password || password.length < 6) {
  console.error('用法：node scripts/create-admin.mjs <11位手机号> <至少6位密码> [姓名]');
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error('缺少 DATABASE_URL（systemd 服务里已配置，请用 root 执行或先 export）');
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  let org = await pool.query("SELECT id FROM organizations WHERE name='中宇物流' AND deleted_at IS NULL");
  if (!org.rowCount) org = await pool.query("INSERT INTO organizations(name,kind) VALUES('中宇物流','operator') RETURNING id");
  const orgId = org.rows[0].id;
  const exists = await pool.query('SELECT 1 FROM users WHERE phone=$1 AND deleted_at IS NULL', [phone]);
  if (exists.rowCount) {
    await pool.query("UPDATE users SET password_hash=$1,role='admin',active=true,name=$2 WHERE phone=$3", [
      await bcrypt.hash(password, 12), name, phone
    ]);
    console.log(`✓ 已重置管理员密码：${phone}`);
  } else {
    await pool.query(
      "INSERT INTO users(organization_id,phone,name,password_hash,role) VALUES($1,$2,$3,$4,'admin')",
      [orgId, phone, name, await bcrypt.hash(password, 12)]
    );
    console.log(`✓ 管理员已创建：${phone}`);
  }
  const count = await pool.query("SELECT count(*)::int n FROM users WHERE role='admin' AND deleted_at IS NULL");
  console.log(`  当前管理员数量：${count.rows[0].n}`);
} catch (e) {
  console.error('✗ 失败：', e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
