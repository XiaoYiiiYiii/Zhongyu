-- 013 补齐应用角色授权
-- 背景：迁移脚本若以 postgres 超级用户执行，新建的表/序列归 postgres 所有，
-- 应用连接角色（zhongyu_app）没有权限，查询会报 permission denied 并返回 500。
-- 本脚本可重复执行；正常安装（以应用角色执行 sql/）时是幂等的空操作。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zhongyu_app') THEN
    EXECUTE 'GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO zhongyu_app';
    EXECUTE 'GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO zhongyu_app';
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT,INSERT,UPDATE,DELETE ON TABLES TO zhongyu_app';
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT USAGE,SELECT ON SEQUENCES TO zhongyu_app';
  END IF;
END $$;
COMMIT;
