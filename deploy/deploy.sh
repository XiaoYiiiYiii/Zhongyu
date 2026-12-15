#!/usr/bin/env bash
# 中宇物流调度系统 · 服务器一键更新
# 三步：git pull → 安装依赖 → 重启 zhongyu.service
# 用法：cd /opt/zhongyu && ./deploy/deploy.sh
# 注意：用 ubuntu 用户执行，不要整条加 sudo（脚本内部自己调 sudo systemctl）
#
# 回滚到上一版（单独执行，不经过本脚本）：
#   cd /opt/zhongyu && git reset --hard HEAD@{1} && npm ci --omit=dev && sudo systemctl restart zhongyu
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/zhongyu}"
REMOTE="${REMOTE:-gitee}"
BRANCH="${BRANCH:-main}"
SERVICE="${SERVICE:-zhongyu}"

cd "$APP_DIR"

[ -f .env ] || { echo "✗ 缺少 $APP_DIR/.env（参考 .env.example 创建）"; exit 1; }
set -a; . ./.env; set +a
PORT="${PORT:-8080}"
HEALTH="http://127.0.0.1:${PORT}/api/health"

log() { printf '\n== %s ==\n' "$*"; }

PREV="$(git rev-parse HEAD)"
log "更新前版本：${PREV:0:8}"

log "1/3 从 ${REMOTE}/${BRANCH} 拉取"
git pull --ff-only "$REMOTE" "$BRANCH"
NEW="$(git rev-parse --short HEAD)"
echo "   新版本：$NEW"

log "2/3 安装依赖"
if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi

log "3/3 重启 ${SERVICE}.service"
sudo systemctl restart "$SERVICE"

log "健康检查 $HEALTH"
ok=0
for i in $(seq 1 20); do
  sleep 1
  if curl -fsS --max-time 3 "$HEALTH" 2>/dev/null | grep -q '"ok":true'; then ok=1; break; fi
done

if [ "$ok" != 1 ]; then
  echo "✗ 健康检查失败，自动回滚到 ${PREV:0:8}"
  git reset --hard "$PREV"
  npm ci --omit=dev || npm install --omit=dev || true
  sudo systemctl restart "$SERVICE"
  exit 1
fi

echo "✓ 更新完成：$NEW（$(date '+%F %T')）"
echo "   回滚命令：cd $APP_DIR && git reset --hard ${PREV:0:8} && npm ci --omit=dev && sudo systemctl restart $SERVICE"
