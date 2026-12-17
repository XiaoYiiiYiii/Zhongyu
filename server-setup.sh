#!/usr/bin/env bash
# 服务器：备份 → 生成 .env → git init 对齐 Gitee 基线
set -euo pipefail
TS=$(date +%F-%H%M)

echo "===== 1. 备份代码目录 ====="
cd /opt
sudo tar czf /opt/zhongyu-code-$TS.tar.gz --exclude=node_modules -C /opt zhongyu
ls -lh /opt/zhongyu-code-$TS.tar.gz

echo "===== 2. 备份数据库 ====="
sudo -u postgres pg_dump -Fc zhongyu -f /opt/zhongyu-db-$TS.dump
ls -lh /opt/zhongyu-db-$TS.dump

echo "===== 3. 生成 .env（从 systemd 现有配置取值，不打印密码）====="
if [ ! -f /opt/zhongyu/.env ]; then
  sudo bash -c 'umask 077; systemctl show zhongyu -p Environment --value | tr " " "\n" | grep -E "^(DATABASE_URL|HOST|PORT)=" > /opt/zhongyu/.env; printf "PGSSL=false\nLOCAL_SETUP_ENABLED=0\n" >> /opt/zhongyu/.env'
  sudo chown ubuntu:ubuntu /opt/zhongyu/.env
  sudo chmod 600 /opt/zhongyu/.env
  echo ".env 已生成（权限 600）"
else
  echo ".env 已存在，跳过"
fi

echo "===== 4. git init 并对齐 Gitee 基线 ====="
cd /opt/zhongyu
if [ ! -d .git ]; then
  git init -b main
  git remote add gitee https://gitee.com/xiaoyiiiyiii/zhongyu.git
fi
git fetch --prune gitee
# 先清掉未跟踪且不在仓库里的文件，避免 reset 冲突；被忽略的 .env / backup / node_modules 会保留
git clean -fd
git reset --hard gitee/main
echo "--- 当前版本 ---"
git log --oneline -1

echo "===== 5. 校验 ====="
echo -n "仓库跟踪文件数："; git ls-files | wc -l
if git ls-files | grep -qx ".env"; then echo "✗ 危险：.env 被跟踪"; else echo "✓ .env 未被跟踪"; fi
if [ -f .env ]; then echo "✓ .env 存在于工作区"; else echo "✗ .env 丢失"; fi
echo -n "服务状态："; systemctl is-active zhongyu
echo -n "健康检查："; curl -s http://127.0.0.1:8080/api/health; echo
