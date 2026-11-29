\set ON_ERROR_STOP on

BEGIN;

REVOKE ALL PRIVILEGES
ON TABLE public.schema_migrations
FROM pizzahub_runtime;

DO $$
BEGIN
  IF has_table_privilege(
    'pizzahub_runtime',
    'public.schema_migrations',
    'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN'
  ) THEN
    RAISE EXCEPTION
      'Runtime has unexpected privileges on schema_migrations';
  END IF;

  RAISE NOTICE
    'Migration history privileges verified successfully';
END;
$$;

COMMIT;
