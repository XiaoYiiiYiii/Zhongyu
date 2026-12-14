BEGIN;
ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS external boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN vehicles.external IS '外部临时调用车；利用率分母按当日实际使用数计入';
COMMIT;
