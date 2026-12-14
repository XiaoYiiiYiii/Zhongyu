BEGIN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS id_card text;
COMMENT ON COLUMN users.id_card IS '司机身份证号，仅司机档案使用，可空';
COMMIT;
