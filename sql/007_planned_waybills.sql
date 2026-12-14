BEGIN;
CREATE TABLE IF NOT EXISTS planned_waybills (
  id bigserial PRIMARY KEY,
  plan_no text NOT NULL UNIQUE,
  planned_date date NOT NULL,
  status text NOT NULL DEFAULT '待排车' CHECK (status IN ('待排车','已预派','已转正式运单','已取消')),
  priority text NOT NULL DEFAULT '普通' CHECK (priority IN ('普通','重要','紧急')),
  shipper_id bigint NOT NULL REFERENCES organizations(id),
  cargo_name text NOT NULL,
  specification text,
  pieces integer CHECK (pieces IS NULL OR pieces > 0),
  frames integer CHECK (frames IS NULL OR frames >= 0),
  batch_no text,
  pickup_address text,
  delivery_address text,
  route_name text,
  required_length_m numeric(3,1) CHECK (required_length_m IS NULL OR required_length_m IN (6.8,9.6,13.0)),
  plate text,
  planned_driver text,
  notes text,
  raw_text text,
  needs_review boolean NOT NULL DEFAULT false,
  source_waybill_id bigint REFERENCES waybills(id),
  converted_waybill_id bigint REFERENCES waybills(id),
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS planned_date_idx ON planned_waybills(planned_date);
CREATE INDEX IF NOT EXISTS planned_status_idx ON planned_waybills(status);
CREATE UNIQUE INDEX IF NOT EXISTS planned_plate_day_uniq
  ON planned_waybills(planned_date, plate)
  WHERE plate IS NOT NULL AND status <> '已取消' AND plate <> '';
CREATE UNIQUE INDEX IF NOT EXISTS planned_driver_day_uniq
  ON planned_waybills(planned_date, planned_driver)
  WHERE planned_driver IS NOT NULL AND status <> '已取消' AND planned_driver <> '';
COMMIT;
