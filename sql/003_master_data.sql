BEGIN;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;
CREATE TABLE IF NOT EXISTS catalog_entries (
 id bigserial PRIMARY KEY,
 kind text NOT NULL CHECK (kind IN ('cargo_name','specification','batch_no','pickup_address','delivery_address','route_name')),
 value text NOT NULL CHECK(length(trim(value))>0),
 active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(kind,value)
);
INSERT INTO catalog_entries(kind,value)
 SELECT kind,value FROM (
 SELECT 'cargo_name' AS kind,trim(cargo_name) AS value FROM waybills
 UNION SELECT 'specification',trim(specification) FROM waybills
 UNION SELECT 'batch_no',trim(batch_no) FROM waybills WHERE batch_no IS NOT NULL AND trim(batch_no)<>''
 UNION SELECT 'pickup_address',trim(pickup_address) FROM waybills
 UNION SELECT 'delivery_address',trim(delivery_address) FROM waybills
 UNION SELECT 'route_name',trim(route_name) FROM waybills
 ) src WHERE value<>'' ON CONFLICT(kind,value) DO NOTHING;
COMMIT;
