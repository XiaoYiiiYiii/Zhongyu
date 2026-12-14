BEGIN;
CREATE TABLE IF NOT EXISTS local_setup_tokens (
  id bigserial PRIMARY KEY,
  token_hash char(64) NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
