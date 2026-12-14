BEGIN;
ALTER TABLE catalog_entries ADD COLUMN IF NOT EXISTS pair_value text;
COMMENT ON COLUMN catalog_entries.pair_value IS '规格行对应的批号；规格与批号成对维护';
COMMIT;
