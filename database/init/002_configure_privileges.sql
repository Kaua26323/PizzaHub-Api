BEGIN;

-- ----------------------------------------------
-- Database privileges
-- ----------------------------------------------

REVOKE CONNECT, TEMPORARY
ON DATABASE :"DBNAME"
FROM PUBLIC;

GRANT CONNECT
ON DATABASE :"DBNAME"
TO pizzahub_migrator, pizzahub_runtime;

-- ----------------------------------------------
-- Schema privileges
-- ----------------------------------------------

REVOKE ALL PRIVILEGES
ON SCHEMA public
FROM PUBLIC;

GRANT USAGE, CREATE
ON SCHEMA public
TO pizzahub_migrator;

GRANT USAGE
ON SCHEMA public
TO pizzahub_runtime;

-- ----------------------------------------------
-- Default table privileges
-- ----------------------------------------------
ALTER DEFAULT PRIVILEGES
FOR ROLE pizzahub_migrator
IN SCHEMA public
GRANT SELECT, INSERT, UPDATE, DELETE
ON TABLES
TO pizzahub_runtime;

ALTER DEFAULT PRIVILEGES
FOR ROLE pizzahub_migrator
IN SCHEMA public
GRANT USAGE, SELECT
ON SEQUENCES
TO pizzahub_runtime;

-- ----------------------------------------------
-- Restrict access to default databases
-- ----------------------------------------------

REVOKE CONNECT, TEMPORARY
ON DATABASE postgres
FROM PUBLIC;

REVOKE CONNECT, TEMPORARY
ON DATABASE template1
FROM PUBLIC;

REVOKE CONNECT, TEMPORARY
ON DATABASE template0
FROM PUBLIC;

COMMIT;
