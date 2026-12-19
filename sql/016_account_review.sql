BEGIN;

-- 账号状态：pending 待审核 / approved 已通过 / rejected 已拒绝
ALTER TABLE users ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'approved';
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_status_chk;
ALTER TABLE users ADD CONSTRAINT users_status_chk CHECK(status IN('pending','approved','rejected'));

-- 自助注册信息
ALTER TABLE users ADD COLUMN IF NOT EXISTS applied_role text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS apply_note text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS applied_at timestamptz;

-- 审核结果
ALTER TABLE users ADD COLUMN IF NOT EXISTS reviewed_by bigint REFERENCES users(id);
ALTER TABLE users ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS reject_reason text;

-- 软删除：记录是谁删的
ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_by bigint REFERENCES users(id);

COMMENT ON COLUMN users.status IS '账号状态：pending 待审核 / approved 已通过 / rejected 已拒绝';
COMMENT ON COLUMN users.applied_role IS '自助注册时申请的角色（管理员审核时可调整）';
COMMENT ON COLUMN users.apply_note IS '自助注册备注：说明是谁、干什么用';
COMMENT ON COLUMN users.reject_reason IS '审核拒绝原因，登录时提示给本人';

CREATE INDEX IF NOT EXISTS users_status_idx ON users(status) WHERE deleted_at IS NULL;

-- 查看完整手机号的审计日志
CREATE TABLE IF NOT EXISTS phone_view_logs(
  id bigserial PRIMARY KEY,
  actor_id bigint REFERENCES users(id),
  target_user_id bigint REFERENCES users(id),
  viewed_at timestamptz NOT NULL DEFAULT now(),
  note text
);
CREATE INDEX IF NOT EXISTS phone_view_logs_time_idx ON phone_view_logs(viewed_at DESC);

-- 应用账号授权（角色不存在时跳过，便于在纯净库执行）
DO $do$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='zhongyu_app') THEN
    EXECUTE 'GRANT ALL ON phone_view_logs TO zhongyu_app';
    EXECUTE 'GRANT ALL ON SEQUENCE phone_view_logs_id_seq TO zhongyu_app';
  END IF;
END
$do$;

COMMIT;
