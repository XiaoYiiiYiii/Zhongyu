#!/usr/bin/env bash
# 服务器首次接入 Git：备份 → 生成 .env → 对齐 Gitee 基线
# 用法：curl -fsSL https://gitee.com/xiaoyiiiyiii/zhongyu/raw/main/deploy/server-init.sh -o /tmp/init.sh && bash /tmp/init.sh
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/zhongyu}"
REMOTE_URL="${REMOTE_URL:-https://gitee.com/xiaoyiiiyiii/zhongyu.git}"
BRANCH="${BRANCH:-main}"
TS=$(date +%F-%H%M)

echo "===== 0. 依赖检查 ====="
if ! command -v git >/dev/null; then
  echo "安装 git ..."
  sudo apt-get update -qq && sudo apt-get install -y git
fi
git --version

echo "===== 1. 备份代码目录 ====="
cd /opt
sudo tar czf "/opt/zhongyu-code-$TS.tar.gz" --exclude=node_modules -C /opt zhongyu
ls -lh "/opt/zhongyu-code-$TS.tar.gz"

echo "===== 2. 备份数据库 ====="
sudo -u postgres pg_dump -Fc zhongyu -f "/opt/zhongyu-db-$TS.dump"
ls -lh "/opt/zhongyu-db-$TS.dump"

echo "===== 3. 生成 .env（从 systemd 取值，不回显密码）====="
if [ ! -f "$APP_DIR/.env" ]; then
  sudo bash -c "umask 077; systemctl show zhongyu -p Environment --value | tr ' ' '\n' | grep -E '^(DATABASE_URL|HOST|PORT)=' > '$APP_DIR/.env'; printf 'PGSSL=false\nLOCAL_SETUP_ENABLED=0\n' >> '$APP_DIR/.env'"
  sudo chown ubuntu:ubuntu "$APP_DIR/.env"
  sudo chmod 600 "$APP_DIR/.env"
  echo ".env 已生成（600，仅 ubuntu 可读）"
else
  echo ".env 已存在，跳过"
fi

echo "===== 4. git init 并对齐 Gitee 基线 ====="
cd "$APP_DIR"
if [ ! -d .git ]; then
  git init -b main
  git remote add gitee "$REMOTE_URL"
fi
git fetch --prune gitee
# 只把索引对齐到远端，工作区稍后用 checkout 覆盖；.env / node_modules / backup 未被跟踪，不受影响
git reset gitee/"$BRANCH"
git checkout -- .
git branch --set-upstream-to=gitee/"$BRANCH" main >/dev/null 2>&1 || true
echo "--- 当前版本 ---"
git log --oneline -1

echo "===== 5. 校验 ====="
echo -n "跟踪文件数："; git ls-files | wc -l
if git ls-files | grep -qx ".env"; then echo "✗ 危险：.env 被跟踪"; else echo "✓ .env 未被跟踪"; fi
if [ -f .env ]; then echo "✓ .env 在工作区（600）"; else echo "✗ .env 丢失"; fi
echo -n "工作区差异："; git status --porcelain | wc -l
echo -n "服务状态："; systemctl is-active zhongyu
echo -n "健康检查："; curl -s http://127.0.0.1:8080/api/health; echo

echo "===== 6. 准备服务器拉取用 SSH 密钥 ====="
if [ ! -f ~/.ssh/id_ed25519 ]; then
  ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519 -q -C "zhongyu-server"
fi
ssh-keyscan -t ed25519 gitee.com >> ~/.ssh/known_hosts 2>/dev/null
echo "服务器公钥（请加到 Gitee 仓库 → 管理 → 部署公钥，勾选只读）："
cat ~/.ssh/id_ed25519.pub
