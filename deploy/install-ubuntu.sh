#!/usr/bin/env bash
# 中宇物流调度系统 · Ubuntu 22.04 / 24.04 一键部署
# 用法：sudo bash deploy/install-ubuntu.sh
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DB_NAME="zhongyu"
DB_USER="zhongyu_app"
DB_PASS="$(openssl rand -hex 10)"
PORT="${PORT:-3000}"

echo "=============================================="
echo " 中宇物流调度系统 · 服务器安装"
echo " 目录：$APP_DIR"
echo "=============================================="

echo "== 1/6 安装 Node.js 20 与 PostgreSQL =="
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl ca-certificates gnupg postgresql postgresql-contrib
if ! command -v node >/dev/null || [ "$(node -v | cut -c2- | cut -d. -f1)" -lt 18 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi
echo "   Node $(node -v) / PostgreSQL $(psql --version | awk '{print $3}')"

echo "== 2/6 创建数据库账号与库 =="
systemctl enable --now postgresql
sudo -u postgres psql -v ON_ERROR_STOP=1 <<SQL >/dev/null
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${DB_USER}') THEN
    CREATE ROLE ${DB_USER} LOGIN PASSWORD '${DB_PASS}';
  ELSE
    ALTER ROLE ${DB_USER} PASSWORD '${DB_PASS}';
  END IF;
END
\$\$;
SQL
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" | grep -q 1; then
  sudo -u postgres createdb -O "${DB_USER}" "${DB_NAME}"
fi
echo "   库 ${DB_NAME} / 账号 ${DB_USER} 就绪"

echo "== 3/6 建表（7 个脚本，可重复执行）=="
export PGPASSWORD="$DB_PASS"
for f in 001_init 002_local_setup 003_master_data 004_vehicle_external 005_app_grants 006_recycle_bin 007_planned_waybills; do
  printf '   -> %s.sql\n' "$f"
  psql -h 127.0.0.1 -U "${DB_USER}" -d "${DB_NAME}" -v ON_ERROR_STOP=1 -q -f "$APP_DIR/sql/$f.sql"
done

echo "== 4/6 安装 Node 依赖 =="
cd "$APP_DIR"
npm install --omit=dev --no-audit --no-fund --loglevel=error

echo "== 5/6 配置开机自启（systemd）=="
cat > /etc/systemd/system/zhongyu.service <<UNIT
[Unit]
Description=Zhongyu Dispatch System
After=network.target postgresql.service

[Service]
Type=simple
WorkingDirectory=$APP_DIR
Environment=DATABASE_URL=postgresql://${DB_USER}:${DB_PASS}@127.0.0.1:5432/${DB_NAME}
Environment=HOST=0.0.0.0
Environment=PORT=${PORT}
Environment=NODE_ENV=production
ExecStart=$(command -v node) server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable zhongyu >/dev/null 2>&1
systemctl restart zhongyu
sleep 3

echo "== 6/6 放通端口 =="
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow "${PORT}/tcp" >/dev/null || true
  echo "   已放通 ${PORT}/tcp"
else
  echo "   ufw 未启用，请到云控制台安全组放通 ${PORT}/tcp"
fi

IP="$(curl -s --max-time 5 ifconfig.me || echo '服务器公网IP')"
echo
echo "=============================================="
if systemctl is-active --quiet zhongyu; then
  echo " ✓ 部署成功"
  echo " 访问地址：http://${IP}:${PORT}/"
  echo
  echo " 下一步：创建管理员账号（只需执行一次）"
  echo "   cd $APP_DIR"
  echo "   DATABASE_URL='postgresql://${DB_USER}:${DB_PASS}@127.0.0.1:5432/${DB_NAME}' \\"
  echo "     node scripts/create-admin.mjs 13800000000 你的密码 你的姓名"
  echo
  echo " 数据库密码（请抄下来，不要外发）："
  echo "   ${DB_PASS}"
else
  echo " ✗ 服务未启动，查看日志： journalctl -u zhongyu -n 50 --no-pager"
fi
echo "=============================================="
