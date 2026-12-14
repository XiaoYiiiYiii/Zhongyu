#!/usr/bin/env bash
# 每日数据库备份（给 cron 用）
# 用法：/opt/zhongyu/deploy/backup-db.sh
# 建议 crontab -e 加一行：0 3 * * * /opt/zhongyu/deploy/backup-db.sh >> /var/log/zhongyu-backup.log 2>&1
set -euo pipefail
cd "${APP_DIR:-/opt/zhongyu}"
set -a; . ./.env; set +a
mkdir -p backup
pg_dump "$DATABASE_URL" -Fc -f "backup/db-$(date +%Y%m%d-%H%M%S).dump"
# 只保留最近 14 天
find backup -name 'db-*.dump' -mtime +14 -delete
echo "$(date '+%F %T') 备份完成"
