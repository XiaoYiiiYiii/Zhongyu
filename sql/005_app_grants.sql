BEGIN;
GRANT SELECT,INSERT,UPDATE,DELETE ON catalog_entries TO zhongyu_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON organizations,users,vehicles TO zhongyu_app;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO zhongyu_app;
COMMIT;
