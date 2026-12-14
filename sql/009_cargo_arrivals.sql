BEGIN;
CREATE TABLE IF NOT EXISTS cargo_arrivals (
  id bigserial PRIMARY KEY,
  batch_no text NOT NULL,
  spec_entry_id bigint,
  shipper_id bigint NOT NULL REFERENCES organizations(id),
  cargo_name text NOT NULL,
  specification text NOT NULL,
  arrival_date date NOT NULL,
  note text,
  is_backdated boolean NOT NULL DEFAULT false,
  baseline_date date,
  baseline_id bigint,
  registered_by bigint REFERENCES users(id),
  registered_at timestamptz NOT NULL DEFAULT now(),
  updated_by bigint REFERENCES users(id),
  updated_at timestamptz,
  deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS arrivals_batch_date ON cargo_arrivals(batch_no, arrival_date);
CREATE INDEX IF NOT EXISTS arrivals_batch_reg ON cargo_arrivals(batch_no, registered_at DESC);
CREATE INDEX IF NOT EXISTS arrivals_shipper_date ON cargo_arrivals(shipper_id, arrival_date);
CREATE INDEX IF NOT EXISTS arrivals_backdated ON cargo_arrivals(is_backdated) WHERE is_backdated;
COMMIT;
