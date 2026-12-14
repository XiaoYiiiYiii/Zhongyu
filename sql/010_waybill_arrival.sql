BEGIN;
ALTER TABLE waybills ADD COLUMN IF NOT EXISTS arrival_date date;
ALTER TABLE waybills ADD COLUMN IF NOT EXISTS batch_note text;
ALTER TABLE waybills ADD COLUMN IF NOT EXISTS is_backdated boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN waybills.arrival_date IS '来货日期，对应货物标签日期';
COMMENT ON COLUMN waybills.batch_note IS '批号备注；日期倒推时必填原因';
COMMIT;
