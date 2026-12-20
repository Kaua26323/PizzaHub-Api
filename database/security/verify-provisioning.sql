
\set ON_ERROR_STOP on

DO $$
DECLARE
  role_name TEXT;
  database_name TEXT;
  migrator_oid OID;
  runtime_oid OID;
  public_schema_oid OID;
  granted_privileges TEXT[];

BEGIN

  -- ----------------------------------------------
  -- 1. Role existence and attributes
  -- ----------------------------------------------

  FOREACH role_name IN ARRAY ARRAY[
    'pizzahub_migrator',
    'pizzahub_runtime'
  ]
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_roles
      WHERE rolname = role_name
    ) THEN
      RAISE EXCEPTION 'Required role does not exist: %', role_name;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM pg_roles
      WHERE rolname = role_name
        AND (
          NOT rolcanlogin
          OR rolsuper
          OR rolcreatedb
          OR rolcreaterole
          OR rolreplication
          OR rolbypassrls
        )
    ) THEN
      RAISE EXCEPTION 'Invalid role attributes: %', role_name;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM pg_auth_members
      WHERE member = (
        SELECT oid
        FROM pg_roles
        WHERE rolname = role_name
      )
    ) THEN
      RAISE EXCEPTION 'Unexpected role membership: %', role_name;
    END IF;

    RAISE NOTICE 'Role attributes verified: %', role_name;
  END LOOP;

  -- ----------------------------------------------
  -- 2. Database privileges
  -- ----------------------------------------------

  IF has_database_privilege(
    0::oid, current_database(), 'CONNECT'
  ) OR has_database_privilege(
    0::oid, current_database(), 'TEMPORARY'
  ) THEN
    RAISE EXCEPTION 'PUBLIC has unexpected database privileges';
  END IF;

  FOREACH role_name IN ARRAY ARRAY[
    'pizzahub_migrator',
    'pizzahub_runtime'
  ]
  LOOP
    IF NOT has_database_privilege(
      role_name, current_database(), 'CONNECT'
    ) THEN
      RAISE EXCEPTION 'Missing CONNECT privilege: %', role_name;
    END IF;

    IF has_database_privilege(
      role_name, current_database(), 'CREATE'
    ) OR has_database_privilege(
      role_name, current_database(), 'TEMPORARY'
    ) THEN
      RAISE EXCEPTION 'Unexpected database privileges: %', role_name;
    END IF;
  END LOOP;

  RAISE NOTICE 'Application database privileges verified';

  -- ----------------------------------------------
  -- 2.1. Default database privileges
  -- ----------------------------------------------

  FOREACH database_name IN ARRAY ARRAY[
    'postgres',
    'template0',
    'template1'
  ]
  LOOP
    FOREACH role_name IN ARRAY ARRAY[
      'pizzahub_migrator',
      'pizzahub_runtime'
    ]
    LOOP
      IF has_database_privilege(
        role_name, database_name, 'CONNECT'
      ) OR has_database_privilege(
        role_name, database_name, 'TEMPORARY'
      ) OR has_database_privilege(
        role_name, database_name, 'CREATE'
      ) THEN
        RAISE EXCEPTION
          'Unexpected privileges: role % on database %',
          role_name,
          database_name;
      END IF;
    END LOOP;
  END LOOP;

  RAISE NOTICE 'Default database privileges verified';

  -- ----------------------------------------------
  -- 3. Schema privileges
  -- ----------------------------------------------

  IF has_schema_privilege(0::oid, 'public', 'CREATE')
    OR has_schema_privilege(0::oid, 'public', 'USAGE')
  THEN
    RAISE EXCEPTION 'PUBLIC has unexpected schema privileges';
  END IF;

  IF NOT has_schema_privilege(
    'pizzahub_migrator', 'public', 'USAGE'
  ) OR NOT has_schema_privilege(
    'pizzahub_migrator', 'public', 'CREATE'
  ) THEN
    RAISE EXCEPTION 'Migrator is missing required schema privileges';
  END IF;

  IF NOT has_schema_privilege(
    'pizzahub_runtime', 'public', 'USAGE'
  ) THEN
    RAISE EXCEPTION 'Runtime is missing schema USAGE privilege';
  END IF;

  IF has_schema_privilege(
    'pizzahub_runtime', 'public', 'CREATE'
  ) THEN
    RAISE EXCEPTION 'Runtime must not have schema CREATE privilege';
  END IF;

  RAISE NOTICE 'Schema privileges verified';

  -- ----------------------------------------------
  -- 4. Resolve object identifiers
  -- ----------------------------------------------

  SELECT oid INTO STRICT migrator_oid
  FROM pg_roles
  WHERE rolname = 'pizzahub_migrator';

  SELECT oid INTO STRICT runtime_oid
  FROM pg_roles
  WHERE rolname = 'pizzahub_runtime';

  SELECT oid INTO STRICT public_schema_oid
  FROM pg_namespace
  WHERE nspname = 'public';

  -- ----------------------------------------------
  -- 5. Default table privileges
  -- ----------------------------------------------

  SELECT array_agg(
    DISTINCT acl.privilege_type
    ORDER BY acl.privilege_type
  )
  INTO granted_privileges
  FROM pg_default_acl AS defaults
  CROSS JOIN LATERAL aclexplode(defaults.defaclacl) AS acl
  WHERE defaults.defaclrole = migrator_oid
    AND defaults.defaclnamespace = public_schema_oid
    AND defaults.defaclobjtype = 'r'
    AND acl.grantee = runtime_oid;

  IF granted_privileges IS DISTINCT FROM
    ARRAY['DELETE', 'INSERT', 'SELECT', 'UPDATE']::TEXT[]
  THEN
    RAISE EXCEPTION
      'Invalid default table privileges: %',
      granted_privileges;
  END IF;

  RAISE NOTICE 'Default table privileges verified';

  -- ----------------------------------------------
  -- 6. Default sequence privileges
  -- ----------------------------------------------

  SELECT array_agg(
    DISTINCT acl.privilege_type
    ORDER BY acl.privilege_type
  )
  INTO granted_privileges
  FROM pg_default_acl AS defaults
  CROSS JOIN LATERAL aclexplode(defaults.defaclacl) AS acl
  WHERE defaults.defaclrole = migrator_oid
    AND defaults.defaclnamespace = public_schema_oid
    AND defaults.defaclobjtype = 'S'
    AND acl.grantee = runtime_oid;

  IF granted_privileges IS DISTINCT FROM
    ARRAY['SELECT', 'USAGE']::TEXT[]
  THEN
    RAISE EXCEPTION
      'Invalid default sequence privileges: %',
      granted_privileges;
  END IF;

  RAISE NOTICE 'Default sequence privileges verified';

  -- ----------------------------------------------
  -- 7. Unexpected default grants
  -- ----------------------------------------------

  IF EXISTS (
    SELECT 1
    FROM pg_default_acl AS defaults
    CROSS JOIN LATERAL aclexplode(defaults.defaclacl) AS acl
    WHERE defaults.defaclrole = migrator_oid
      AND defaults.defaclnamespace IN (0, public_schema_oid)
      AND defaults.defaclobjtype IN ('r', 'S')
      AND (
        acl.grantee = 0
        OR (
          acl.grantee = runtime_oid
          AND (
            acl.is_grantable
            OR defaults.defaclnamespace = 0
          )
        )
      )
  ) THEN
    RAISE EXCEPTION 'Unexpected default privilege grants';
  END IF;

  -- ----------------------------------------------
  -- 8. Verification complete
  -- ----------------------------------------------

  RAISE NOTICE 'Database provisioning verified successfully';

END;
$$;
