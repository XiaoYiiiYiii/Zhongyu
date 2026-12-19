#!/usr/bin/env bash
# 通过 SSH 部署闲置车辆面板到线上服务器
# 用法：bash deploy-remote.sh
set -euo pipefail

HOST="42.192.111.176"
USER="ubuntu"
KEY="$HOME/.ssh/id_ed25519"
APP="/opt/zhongyu"
STAMP="$(date +%F-%H%M)"
SSH="ssh -i $KEY -o StrictHostKeyChecking=no -o ConnectTimeout=15"

echo "== 0) 连通性 =="
$SSH "$USER@$HOST" 'echo OK; hostname; sudo -n true && echo SUDO_OK || echo SUDO_NEEDS_PASSWORD'

echo "== 1) 备份目录 + 数据库 =="
$SSH "$USER@$HOST" "sudo cp -a $APP ${APP}.bak.${STAMP} && echo BACKUP_DIR_OK"
$SSH "$USER@$HOST" "sudo -u postgres pg_dump zhongyu > /tmp/zhongyu.${STAMP}.sql && ls -lh /tmp/zhongyu.${STAMP}.sql"

echo "== 2) 取最新代码 =="
$SSH "$USER@$HOST" "cd /tmp && rm -rf zy && mkdir zy && cd zy && \
  curl -fsSL -o zy.zip https://gitee.com/xiaoyiiiyiii/zhongyu/repository/archive/main.zip && \
  unzip -oq zy.zip && ls -d zhongyu-main"

echo "== 3) 覆盖改动文件 =="
$SSH "$USER@$HOST" "cd /tmp/zy/zhongyu-main && \
  sudo cp server.js $APP/ && \
  sudo cp public/app.js public/style.css public/index.html $APP/public/ && \
  sudo mkdir -p $APP/lib && sudo cp lib/idle.js $APP/lib/ && \
  sudo cp sql/014_idle_vehicles.sql sql/015_frequent_shippers.sql sql/016_account_review.sql $APP/sql/ && \
  echo COPY_OK"

echo "== 4) 014 + 015 + 016 迁移 + 补授权 =="
$SSH "$USER@$HOST" "sudo -u postgres psql -d zhongyu -v ON_ERROR_STOP=1 -f $APP/sql/014_idle_vehicles.sql"
$SSH "$USER@$HOST" "sudo -u postgres psql -d zhongyu -v ON_ERROR_STOP=1 -f $APP/sql/015_frequent_shippers.sql"
$SSH "$USER@$HOST" "sudo -u postgres psql -d zhongyu -v ON_ERROR_STOP=1 -f $APP/sql/016_account_review.sql"
$SSH "$USER@$HOST" "sudo -u postgres psql -d zhongyu \
  -c 'GRANT ALL ON ALL TABLES IN SCHEMA public TO zhongyu_app' \
  -c 'GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO zhongyu_app'"

echo "== 5) 重启服务 =="
$SSH "$USER@$HOST" "sudo systemctl restart zhongyu && sleep 3 && systemctl is-active zhongyu"

echo "== 6) 验收 =="
$SSH "$USER@$HOST" "curl -s localhost:8080/api/health; echo; \
  echo -n 'idle-vehicles HTTP: '; curl -s -o /dev/null -w '%{http_code}\n' localhost:8080/api/idle-vehicles; \
  echo -n 'settings HTTP: '; curl -s -o /dev/null -w '%{http_code}\n' localhost:8080/api/settings"

echo "== 完成。回滚命令 =="
echo "sudo cp -a ${APP}.bak.${STAMP}/. $APP/ && sudo systemctl restart zhongyu"
