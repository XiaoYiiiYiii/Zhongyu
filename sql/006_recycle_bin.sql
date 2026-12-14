BEGIN;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE catalog_entries ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_name_key;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_phone_key;
ALTER TABLE vehicles DROP CONSTRAINT IF EXISTS vehicles_plate_key;
ALTER TABLE catalog_entries DROP CONSTRAINT IF EXISTS catalog_entries_kind_value_key;

CREATE UNIQUE INDEX IF NOT EXISTS organizations_name_live ON organizations(name) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_phone_live ON users(phone) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS vehicles_plate_live ON vehicles(plate) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS catalog_kind_value_live ON catalog_entries(kind,value) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS organizations_deleted_idx ON organizations(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS users_deleted_idx ON users(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS vehicles_deleted_idx ON vehicles(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS catalog_deleted_idx ON catalog_entries(deleted_at) WHERE deleted_at IS NOT NULL;
COMMIT;
