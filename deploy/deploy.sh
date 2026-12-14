#!/usr/bin/env bash
# 中宇物流调度系统 · 服务器一键更新
# 作用：备份数据库 → 从 Gitee 拉取 → 装依赖 → 跑未执行的 SQL → 重启 → 健康检查（失败自动回滚）
# 用法：cd /opt/zhongyu && ./deploy/deploy.sh
# 注意：用 ubuntu 用户执行，不要整条加 sudo（脚本内部自己调 sudo systemctl）
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/zhongyu}"
REMOTE="${REMOTE:-gitee}"      # 服务器只认 Gitee
BRANCH="${BRANCH:-main}"
SERVICE="${SERVICE:-zhongyu}"

cd "$APP_DIR"

[ -f .env ] || { echo "✗ 缺少 $APP_DIR/.env（参考 .env.example 创建）"; exit 1; }
set -a; . ./.env; set +a
: "${DATABASE_URL:? .env 里缺少 DATABASE_URL}"
PORT="${PORT:-8080}"
HEALTH="http://127.0.0.1:${PORT}/api/health"

log() { printf '\n== %s ==\n' "$*"; }

PREV="$(git rev-parse HEAD)"
log "更新前版本：${PREV:0:8}"

log "备份数据库 → backup/"
mkdir -p backup
BK="backup/db-$(date +%Y%m%d-%H%M%S).dump"
pg_dump "$DATABASE_URL" -Fc -f "$BK"
echo "   $BK"

log "从 ${REMOTE}/${BRANCH} 拉取"
git fetch --prune "$REMOTE"
git reset --hard "${REMOTE}/${BRANCH}"
NEW="$(git rev-parse --short HEAD)"
echo "   新版本：$NEW"

log "安装依赖"
if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi

log "数据库迁移（只跑没跑过的 sql/*.sql）"
# 用 .env 里的应用角色执行，建出来的表归应用角色所有，避免 permission denied
psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 -c \
  "CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
for f in sql/*.sql; do
  n="$(basename "$f")"
  if [ "$(psql "$DATABASE_URL" -tAc "SELECT 1 FROM schema_migrations WHERE name='$n'")" != "1" ]; then
    echo "   → $n"
    psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 -f "$f"
    psql "$DATABASE_URL" -q -c "INSERT INTO schema_migrations(name) VALUES('$n')"
  fi
done

log "重启服务"
sudo systemctl restart "$SERVICE"

log "健康检查 $HEALTH"
ok=0
for i in $(seq 1 20); do
  sleep 1
  if curl -fsS --max-time 3 "$HEALTH" 2>/dev/null | grep -q '"ok":true'; then ok=1; break; fi
done

if [ "$ok" != 1 ]; then
  echo "✗ 健康检查失败，自动回滚代码到 ${PREV:0:8}"
  git reset --hard "$PREV"
  npm ci --omit=dev || npm install --omit=dev || true
  sudo systemctl restart "$SERVICE"
  echo "   已回滚。数据库如需回滚："
  echo "   set -a; . $APP_DIR/.env; set +a"
  echo "   pg_restore -d \"\$DATABASE_URL\" --clean --if-exists $APP_DIR/$BK"
  exit 1
fi

echo "✓ 更新完成：$NEW（$(date '+%F %T')）"
