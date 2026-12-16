-- 014 闲置车辆面板：车辆三态、常跑线路、预派车辆、暂不派车、设置项
BEGIN;

-- 1) 车辆三态：在用 / 维修 / 停用（旧的 active 继续保留并与之同步）
ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT '在用';
ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS usual_route text;
UPDATE vehicles SET status = '停用' WHERE active = false AND status = '在用';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vehicles_status_check') THEN
    ALTER TABLE vehicles ADD CONSTRAINT vehicles_status_check CHECK (status IN ('在用','维修','停用'));
  END IF;
END $$;
COMMENT ON COLUMN vehicles.status IS '在用/维修/停用；只有“在用”的车进闲置列表';
COMMENT ON COLUMN vehicles.usual_route IS '常跑线路，建档手填；留空时按历史运单线路自动建议';

-- 2) 运单“预派车辆”：卡片点开建单时先占住这辆车，避免重复派车
ALTER TABLE waybills ADD COLUMN IF NOT EXISTS planned_vehicle_id bigint REFERENCES vehicles(id);
CREATE INDEX IF NOT EXISTS waybills_planned_vehicle_idx ON waybills(planned_vehicle_id);
COMMENT ON COLUMN waybills.planned_vehicle_id IS '从闲置卡片建单时预选的车辆；正式派车后清空';

-- 3) 暂不派车：按 车+当天 折叠，第二天自动失效（只留当天记录）
CREATE TABLE IF NOT EXISTS vehicle_snooze(
  vehicle_id bigint NOT NULL REFERENCES vehicles(id),
  day date NOT NULL,
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (vehicle_id, day)
);
COMMENT ON TABLE vehicle_snooze IS '暂不派车；按 车+当天 记录，跨天自动失效';

-- 4) 设置项：在卸超时小时数，默认 12
CREATE TABLE IF NOT EXISTS app_settings(
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO app_settings(key, value) VALUES ('unloading_timeout_hours', '12')
  ON CONFLICT (key) DO NOTHING;

COMMIT;
