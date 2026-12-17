-- 015 常用货主快捷开单：货主档案默认线路 + 可配置统计窗口
BEGIN;

-- 货主档案：手填默认线路（优先于按历史自动带出）
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS default_route text;
COMMENT ON COLUMN organizations.default_route IS '货主默认线路（手填）；为空时按历史运单出现最多的线路自动带出';

-- 设置项：近 N 天、显示 M 个
INSERT INTO app_settings(key,value) VALUES ('frequent_shipper_days','90')
  ON CONFLICT (key) DO NOTHING;
INSERT INTO app_settings(key,value) VALUES ('frequent_shipper_limit','6')
  ON CONFLICT (key) DO NOTHING;

COMMIT;
