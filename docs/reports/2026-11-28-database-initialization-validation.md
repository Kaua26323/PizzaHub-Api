> **Historical report:** This document records the original
> database initialization review from 2026-11-28 and the
> subsequent remediation validation from 2026-11-29.
>
> For current finding dispositions, see
> [Security findings](../security/findings.md).
>
> For the latest deployment test results, see
> [Deployment validation](../testing/deployment-validation.md).

# Production Database Initialization — Validation and Security Review

## 1. Objective

Validate the proposed PostgreSQL 17 initialization, restricted migration and runtime roles, production API behavior, persistence, and failure handling before the first production deployment. **Overall verdict: FAIL.** Fresh initialization and the application flow work, but an initialization error can be followed by a healthy, incompletely provisioned database. The completion criterion requiring no unresolved high-severity finding is therefore unmet.

## 2. Scope

Reviewed `database/init/`, `database/security/post-migrations.sql`, all seven files in `database/migrations/`, the migration runner, administrator bootstrap, production Compose and Dockerfile, ignore rules, package scripts, environment schema, ADR-006, deployment security review, and API acceptance/integration contracts. Existing implementation was not edited. No commit, push, deployment script, or AWS action was performed.

## 3. Environment

- Date: 2026-11-28. Docker Engine 29.7.2; Docker Compose v5.4.0; `postgres:17-alpine`; production Node.js 24 image.
- Main disposable project: `pizzahub-db-validation`; separate projects: `pizzahub-db-validation-fault-init`, `pizzahub-db-validation-fault-migration`, and `pizzahub-db-validation-exec-init`. Names, volumes, and networks were checked unused before creation. Existing PizzaHub projects and volumes were not touched.
- Fresh named database and image volumes; private temporary Compose/environment files under `/tmp/pizzahub-db-validation`; generated credentials; API bound to a dynamically selected `127.0.0.1` port; no host PostgreSQL port.
- The validation Compose file was a temporary copy of `compose.prod.yaml` with only the project name, repository bind path, API environment-file path, and host API port adjusted. Fault projects used copied scripts/migrations under `/tmp`, never changes to version-controlled scripts.
- Docker resources and temporary credentials created for this review were removed after validation. No actual production credential was used or printed.

## 4. Initialization architecture

Compose supplies `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, and two custom passwords only to PostgreSQL. The official entrypoint initializes a fresh data directory, creates the application database, processes `/docker-entrypoint-initdb.d` in filename order, stops the temporary server, and starts the permanent server. The shell script creates the migrator and runtime roles in a transaction using `psql` `\getenv` plus quoted SQL literal substitution. The SQL script revokes `PUBLIC` access to the application database/schema, grants migrator and runtime access, and sets default table/sequence grants for objects created by the migrator. The separate post-migration script revokes runtime access to `schema_migrations`.

The current working-tree shell file has mode `764`. The entrypoint **sourced** that file in the main validation project because its container user could read but not execute it. A temporary `755` copy was **executed independently** in the executable-mode project and also succeeded. `git diff --no-index` predicts `new file mode 100755` if the present untracked file is added to Git; an actual checkout would therefore follow the independently executed path. This is a material mode distinction, even though both paths passed.

## 5. Static configuration review

| ID  | Description                                   | Expected result                                         | Actual result / sanitized evidence                                                                                                                                           | Status |
| --- | --------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| S01 | POSIX shell and SQL fail-fast review          | Alpine shell compatible; SQL errors stop initialization | `sh -n` passed; `set -eu`, `ON_ERROR_STOP`, and explicit transactions present; injected SQL error stopped entrypoint                                                         | PASS   |
| S02 | Required variable handling                    | Missing/empty values rejected                           | Compose `:?` and shell `:?` guards rejected both cases in controlled tests                                                                                                   | PASS   |
| S03 | Password interpolation and identifier quoting | No shell expansion or SQL injection through passwords   | Quoted heredoc, `\getenv`, and `:'variable'` SQL literals; database name uses `:"DBNAME"`; no direct password concatenation                                                  | PASS   |
| S04 | Init order and executable mode                | Both entrypoint modes work                              | `001` preceded `002`; mode `764` sourced, temporary `755` copy executed; both completed                                                                                      | PASS   |
| S05 | Compose interpolation and mounts              | Fail closed; init mount read-only                       | `docker compose config --quiet` succeeded with generated values; missing/empty values failed; inspect showed `/docker-entrypoint-initdb.d:ro`                                | PASS   |
| S06 | Network and health configuration              | API loopback only; database unpublished                 | API had a loopback host binding; database had no host port. Healthcheck uses `pg_isready` only, with the failure in F04                                                      | PASS   |
| S07 | Git/build secret exclusion                    | Secret files ignored and absent from image              | `.env.database`, `.env.migrations`, `.env.production` ignored and untracked; `.dockerignore` excludes `.env.*`; none, nor init/security scripts, present in production image | PASS   |
| S08 | API credential scope                          | Runtime credentials only                                | Container environment names contained `DATABASE_URL` and app settings, with no `DB_PASSWORD`, `DB_MIGRATOR_PASSWORD`, or `DB_RUNTIME_PASSWORD`; only `/app/uploads` mounted  | PASS   |

`001_create_roles.sh` is currently untracked, so Git has no committed mode to inspect. Its present executable bit would be represented as `100755` when added. The `set -u` option leaks into the entrypoint only in the sourced path; the PostgreSQL 17 initialization completed in that path. `002_configure_privileges.sql` and the post-migration script each have a single transaction. The latter is intentionally outside automatic database initialization and is not copied into the production image.

## 6. Validation procedures

The following table records database initialization and effective role checks. Queries used PostgreSQL catalogs and real network connections; `pg_isready` was not treated as proof of provisioning or authentication.

| ID  | Description                              | Expected result                                            | Actual result / sanitized evidence                                                                                                             | Status |
| --- | ---------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| I01 | Fresh database start                     | Database and permanent server start without manual SQL     | New volume initialized; entrypoint completion logged; permanent server ready and container healthy                                             | PASS   |
| I02 | Current script mode                      | Shell and SQL scripts both run                             | Logs: `sourcing ...001...`, `running ...002...`, two `CREATE ROLE`, both `COMMIT`                                                              | PASS   |
| I03 | Executable checkout mode                 | Independent shell execution succeeds                       | Separate fresh project logged `running ...001...` and `running ...002...`; both roles and grants present                                       | PASS   |
| I04 | Role attributes                          | Admin elevated; migrator/runtime restricted                | Catalog flags matched the role matrix below for all three roles                                                                                | PASS   |
| I05 | Database/schema privileges               | Only intended grants and no application `PUBLIC` access    | Application database ACL: admin `CTc`, migrator/runtime `c`; schema ACL: owner `UC`, migrator `UC`, runtime `U`; no `PUBLIC` entry             | PASS   |
| I06 | Default privileges                       | Runtime DML and needed sequence rights on migrator objects | `pg_default_acl` gave table `arwd`, sequence `rU`; rolled-back temporary table and sequence confirmed effective rights                         | PASS   |
| I07 | Membership, owners, authentication rules | No privilege inheritance; known HBA behavior               | No custom role memberships; database owned by admin, public schema by `pg_database_owner`; HBA local/loopback `trust`, network `scram-sha-256` | PASS   |
| I08 | TCP password authentication              | Correct network credentials work; wrong credentials fail   | Migrator/runtime network login succeeded; wrong network password rejected; wrong loopback password succeeded under `trust`                     | PASS   |
| I09 | Startup logs                             | No unexpected init error                                   | Locale and local-`trust` warnings were image initialization warnings; no error in successful project                                           | PASS   |

## 7. Role and privilege matrix

Observed in the successful disposable database after initialization and migration:

| Privilege                                   | `pizzahub_admin` | `pizzahub_migrator` | `pizzahub_runtime`          |
| ------------------------------------------- | ---------------- | ------------------- | --------------------------- |
| LOGIN                                       | Yes              | Yes                 | Yes                         |
| SUPERUSER                                   | Yes              | No                  | No                          |
| CREATEDB                                    | Yes              | No                  | No                          |
| CREATEROLE                                  | Yes              | No                  | No                          |
| REPLICATION                                 | Yes              | No                  | No                          |
| BYPASSRLS                                   | Yes              | No                  | No                          |
| CONNECT, application database               | Yes              | Yes                 | Yes                         |
| USAGE, `public` schema                      | Yes              | Yes                 | Yes                         |
| CREATE, `public` schema                     | Yes              | Yes                 | No                          |
| DML on application tables                   | Yes              | Owner               | SELECT/INSERT/UPDATE/DELETE |
| DML on `schema_migrations`, after hardening | Yes              | Owner               | None                        |

All three roles have `INHERIT`, but migrator and runtime have no memberships. The administrator is the database owner and a superuser. `public` is owned by `pg_database_owner`, which resolves to the database owner for this database. There are no application sequences in the current seven migrations; default sequence privileges were tested using a rolled-back sequence. `PUBLIC` has no application database CONNECT/TEMP or public-schema access after successful init, and no application table ACL entry. The runtime role can still connect to the default `postgres` and `template1` databases through their separate `PUBLIC` grants; see finding DB-04.

## 8. Migration validation

| ID  | Description                             | Expected result                                      | Actual result / sanitized evidence                                                                                                | Status |
| --- | --------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------ |
| M01 | Production compiled runner              | Seven migrations apply as restricted migrator        | `npm run migrate:prod` in built production image applied `001` through `007`; exit 0                                              | PASS   |
| M02 | Expected tables and columns             | Six application tables plus history; product version | Seven public tables and `products.version` present                                                                                | PASS   |
| M03 | Constraints and indexes                 | All migration-defined objects present                | All 23 explicitly named constraints and nine explicit indexes found; 34 total constraints and 20 indexes including generated ones | PASS   |
| M04 | Ownership                               | Migrator owns application/history tables             | All seven public tables owned by `pizzahub_migrator`                                                                              | PASS   |
| M05 | Exact migration history                 | Seven filenames, once each                           | History matched the seven migration files exactly; second and post-restart runs said `No pending migrations.`                     | PASS   |
| M06 | History inaccessible before app can run | Runtime cannot alter migration records               | Before the separate revoke, runtime could SELECT and had INSERT/UPDATE/DELETE grants on `schema_migrations`                       | FAIL   |
| M07 | Post-migration hardening                | Revoke works and is repeatable                       | Script executed twice; runtime lost all four DML rights; migrator and admin retained access                                       | PASS   |
| M08 | Further migration run                   | No history grant returns                             | After hardening, another migration run found no pending work; runtime history rights remained absent                              | PASS   |
| M09 | Migrator privilege level                | No superuser needed                                  | Migrator had all elevated role flags false and applied every migration                                                            | PASS   |

Each migration is transaction-wrapped with its history insert. `ensureMigrationsTable` currently runs separately, before migrations and before the post-migration revoke. Its table receives the same default grants as application tables. The post-migration script must therefore run before the API is exposed; doing so in a separate deployment step leaves an avoidable window and a skip risk.

## 9. Runtime permission tests

All connections in this table used the runtime password over the Compose network. Expected SQL errors were captured as security assertions. The CRUD test rolled back. Denied-object catalog checks found no residue.

| ID  | Description                             | Expected result        | Actual result / sanitized evidence                                                           | Status |
| --- | --------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------- | ------ |
| R01 | SELECT/INSERT/UPDATE/DELETE on category | All succeed            | All four operations completed in one rolled-back transaction                                 | PASS   |
| R02 | Rollback/no residue                     | Temporary row absent   | Count zero afterward                                                                         | PASS   |
| R03 | CREATE TABLE                            | Denied                 | Permission denied                                                                            | PASS   |
| R04 | ALTER TABLE                             | Denied                 | Must be owner                                                                                | PASS   |
| R05 | DROP TABLE                              | Denied                 | Must be owner                                                                                | PASS   |
| R06 | TRUNCATE TABLE                          | Denied                 | Permission denied                                                                            | PASS   |
| R07 | CREATE SCHEMA                           | Denied                 | Permission denied                                                                            | PASS   |
| R08 | CREATE DATABASE                         | Denied                 | Permission denied; no database created                                                       | PASS   |
| R09 | CREATE ROLE                             | Denied                 | Permission denied; no role created                                                           | PASS   |
| R10 | SET ROLE migrator                       | Denied                 | Permission denied                                                                            | PASS   |
| R11 | GRANT table SELECT to `PUBLIC`          | No effective grant     | PostgreSQL returned success with warning “no privileges were granted”; catalog ACL unchanged | PASS   |
| R12 | Change table owner                      | Denied                 | Must be owner                                                                                | PASS   |
| R13 | SELECT migration history                | Denied after hardening | Permission denied                                                                            | PASS   |
| R14 | INSERT migration history                | Denied                 | Permission denied                                                                            | PASS   |
| R15 | UPDATE migration history                | Denied                 | Permission denied                                                                            | PASS   |
| R16 | DELETE migration history                | Denied                 | Permission denied                                                                            | PASS   |

`GRANT` is a PostgreSQL no-op warning with exit status zero when the grantor has no grant option. The security assertion passed because `PUBLIC` gained no privilege; a test that checks only the SQL process exit code would be misleading.

## 10. Bootstrap and API smoke tests

An application ADMIN is a row in `users`; it does not grant PostgreSQL administration rights. The bootstrap and API used only the runtime database URL.

| ID  | Description                      | Expected result                            | Actual result / sanitized evidence                                                                             | Status |
| --- | -------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------- | ------ |
| B01 | Interactive production bootstrap | One ADMIN created without elevated DB role | Exit 0; one ADMIN row                                                                                          | PASS   |
| B02 | Password storage                 | Bcrypt hash, no plaintext output           | Stored hash has `$2b$` prefix and length 60; interactive transcript contained no password, URL, or secret      | PASS   |
| B03 | Duplicate bootstrap              | Conflict and no second ADMIN               | Nonzero exit; duplicate message; ADMIN count remained one                                                      | PASS   |
| B04 | Piped bootstrap input            | Secret not echoed; deterministic result    | Piping all answers caused exit 13 at the second prompt and echoed the disposable password into captured output | FAIL   |

The API checks below used the production image, runtime role, the documented request bodies and multipart image fixture, the configured Origin, and the required `X-CSRF-Protection: 1` header for refresh. The production `Secure`, `HttpOnly`, `SameSite=Strict`, `__Host-` cookie was retained; the native-client-style smoke client supplied that cookie explicitly over loopback HTTP without disabling server controls.

| ID  | Description                       | Expected result         | Actual result / sanitized evidence | Status |
| --- | --------------------------------- | ----------------------- | ---------------------------------- | ------ |
| A01 | Health                            | 200                     | 200                                | PASS   |
| A02 | ADMIN login                       | 200                     | 200                                | PASS   |
| A03 | STAFF registration                | 201                     | 201                                | PASS   |
| A04 | Registered role                   | STAFF                   | STAFF                              | PASS   |
| A05 | STAFF login                       | 200                     | 200                                | PASS   |
| A06 | ADMIN profile                     | 200                     | 200                                | PASS   |
| A07 | STAFF profile                     | 200                     | 200                                | PASS   |
| A08 | STAFF access to ADMIN users route | 403                     | 403                                | PASS   |
| A09 | STAFF category creation           | 403                     | 403                                | PASS   |
| A10 | ADMIN category creation           | 201                     | 201                                | PASS   |
| A11 | Category retrieval                | 200                     | 200, new category found            | PASS   |
| A12 | STAFF product creation            | 403                     | 403                                | PASS   |
| A13 | ADMIN multipart product creation  | 201                     | 201                                | PASS   |
| A14 | Product retrieval                 | 200                     | 200, new product found             | PASS   |
| A15 | Image delivery                    | 200                     | 200                                | PASS   |
| A16 | Delivered image bytes             | Exact uploaded PNG      | Equal                              | PASS   |
| A17 | Product update with `If-Match`    | 204                     | 204                                | PASS   |
| A18 | Product after update              | 200                     | 200                                | PASS   |
| A19 | Updated price                     | Persisted               | `32.00`                            | PASS   |
| A20 | Order creation                    | 201                     | 201                                | PASS   |
| A21 | Order retrieval                   | 200                     | 200, new order found               | PASS   |
| A22 | Order item creation               | 201                     | 201                                | PASS   |
| A23 | Order submit                      | 204                     | 204                                | PASS   |
| A24 | Order complete                    | 204                     | 204                                | PASS   |
| A25 | Delete referenced product         | 409                     | 409                                | PASS   |
| A26 | Second product creation           | 201                     | 201                                | PASS   |
| A27 | Second product retrieval          | 200                     | 200                                | PASS   |
| A28 | Second product deletion           | 204                     | 204                                | PASS   |
| A29 | Production refresh cookie flags   | Secure `__Host-` cookie | Present                            | PASS   |
| A30 | Refresh rotation with CSRF header | 200                     | 200                                | PASS   |
| A31 | New refresh cookie                | Value changes           | Changed                            | PASS   |
| A32 | Reuse of old refresh cookie       | 401                     | 401                                | PASS   |

The 32 API assertions passed. After recreation, API and PostgreSQL logs contained no unexpected diagnostic lines; expected SQL denials and wrong-password events were part of the controlled tests. The successful initialization logs had the normal Alpine locale warning and initdb local-trust warning, and no unexpected error.

## 11. Persistence and restart validation

Containers were recreated without removing their named volumes.

| ID  | Description               | Expected result                                            | Actual result / sanitized evidence                                                       | Status |
| --- | ------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------ |
| P01 | Data persistence          | Users, category, product, order, seven history rows remain | Counts before/after: migrations 7, users 2, categories 1, products 1, orders 1           | PASS   |
| P02 | Privilege persistence     | Roles and history revoke remain                            | Both custom roles retained restricted flags; runtime history SELECT remained false       | PASS   |
| P03 | Init execution on restart | Scripts skipped                                            | New database container logged “Skipping initialization”; no init script execution        | PASS   |
| P04 | App and image reconnect   | API, image, order work; no migration replay                | Health/login/product/image/order checks succeeded; runner reported no pending migrations | PASS   |

## 12. Failure scenarios

| ID  | Description                                 | Expected result                             | Actual result / sanitized evidence                                                                                                                                                   | Status |
| --- | ------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| F01 | Missing required initialization variable    | Fail before database creation               | Compose interpolation rejected missing runtime password; shell guard independently rejected it                                                                                       | PASS   |
| F02 | Empty required initialization variable      | Fail before database creation               | Compose interpolation rejected empty runtime password; shell guard independently rejected it                                                                                         | PASS   |
| F03 | Injected SQL error in copied init script    | Exit nonzero; transaction abort             | Division-by-zero in temporary copy of `002` aborted startup; privilege transaction was not committed                                                                                 | PASS   |
| F04 | Restart after incomplete init               | Remain unready until provisioning corrected | After one restart, same failed data volume skipped scripts and became **healthy**; default grants absent, migrator lacked schema CREATE, and `PUBLIC` retained database CONNECT/TEMP | FAIL   |
| F05 | Injected migration failure                  | Runner fails; failed file not recorded      | Temporary `008` failed with exit 1; seven earlier migrations remained, eighth absent from history                                                                                    | PASS   |
| F06 | Incorrect runtime password                  | Network authentication fails                | SQLSTATE `28P01`; no URL or password printed                                                                                                                                         | PASS   |
| X01 | Runtime access outside application database | Runtime confined to application database    | Network connection to `postgres` succeeded; `template1` CONNECT and `postgres` TEMP remained available through `PUBLIC`                                                              | FAIL   |

The F03/F04 project was separate from the successful one. Its initial SQL error was deliberate, but the later `healthy` state was an actual behavior of the present `restart: unless-stopped` plus `pg_isready` configuration. `pg_isready` checks server acceptance, not role existence, SQL transaction completion, or credentials. Initial data-directory creation is enough to make the next entrypoint start skip all initialization scripts.

An additional effective-privilege check found that runtime can connect to the default `postgres` and `template1` databases through `PUBLIC`, and has TEMP on `postgres`. This is recorded as failed test X01: expected runtime access confined to the application database; actual network connection to `postgres` succeeded.

## 13. Security findings

Severity order: Critical, High, Medium, Low, Informational. No Critical finding was observed.

### DB-01 — High — Incomplete initialization can become healthy

- **Affected files:** `compose.prod.yaml`, `database/init/002_configure_privileges.sql`; PostgreSQL entrypoint lifecycle.
- **Root cause:** `restart: unless-stopped` restarts after a failed init script. The existing data directory makes the entrypoint skip scripts. `pg_isready` tests only server readiness.
- **Impact:** Deployment can proceed against a database missing grants, revocations, or roles. In the reproduced case, `PUBLIC` still had database CONNECT/TEMP, the migrator could not create tables, and default grants were absent.
- **Reproduction:** In a separate fresh project, inject `SELECT 1/0` before the copied privilege script's `COMMIT`; observe SQL error, restart count one, “Skipping initialization,” `healthy`, and failed privilege invariants. No repository script was altered.
- **Recommended remediation:** Fail closed during first provisioning; do not automatically restart a failed first-init container. Add an authenticated provisioning invariant or final completion marker, checked before migrations/API startup, and require operator recovery with a fresh intended volume after a failed first init. Re-run fresh init, injected-error/restart, role/ACL, migrations, and API gating tests.

### DB-02 — Medium — Migration history is writable until a separate revoke

- **Affected files:** `database/init/002_configure_privileges.sql`, `database/security/post-migrations.sql`, `src/infrastructure/database/postgres/migrations/run-migrations.ts`.
- **Root cause:** Blanket default table DML grants apply to the migrator-created `schema_migrations` table; its revoke is a separate, manual-order step.
- **Impact:** If the API starts before the revoke or the step is skipped, runtime credentials can read or tamper with migration history.
- **Reproduction:** Run the first seven migrations, then connect as runtime before applying the post script; SELECT returned seven rows and catalog showed all four DML grants. Applying the script removed them.
- **Recommended remediation:** Create the history table and revoke runtime grants in the same transaction in the migration runner, or grant runtime access only to application tables. Keep the post script as defense in depth. Re-run first migration, pre/post-history checks, idempotent rerun, and future migration tests.

### DB-03 — Medium — Noninteractive bootstrap echoes input and exits early

- **Affected file:** `src/main/scripts/bootstrap-admin.ts`.
- **Root cause:** The CLI forces `readline` `terminal: true` for a non-TTY input stream; piped lines are echoed and the prompt's top-level await becomes unsettled.
- **Impact:** Deployment automation that pipes a password may put it in captured output and fail to create the administrator. Interactive TTY execution did not echo it and succeeded.
- **Reproduction:** Pipe three generated, disposable answers into `npm run bootstrap:admin:prod` in the isolated image; exit 13 at the second prompt and captured output contained the generated password. The report contains no value.
- **Recommended remediation:** Reject non-TTY use before accepting input, or implement a dedicated noninteractive secret-input path that never echoes. Re-run interactive, piped, duplicate, and output-confidentiality checks.

### DB-04 — Low — Runtime can access default PostgreSQL databases

- **Affected file:** `database/init/002_configure_privileges.sql` (scope of database-level revocation).
- **Root cause:** Only the application database has `PUBLIC` CONNECT/TEMP revoked; default databases retain their own `PUBLIC` grants.
- **Impact:** Runtime credentials can connect to `postgres` and `template1`, and create temporary objects in `postgres`, increasing available database surface and resource-use options.
- **Reproduction:** Catalog `has_database_privilege` was true for those connections, and a runtime TCP connection to `postgres` succeeded.
- **Recommended remediation:** If runtime must be confined to the application database, restrict its HBA database target or remove default database `PUBLIC` grants while explicitly preserving intended administrator access. Re-run cross-database connection and application connection tests.

### DB-05 — Low — Local and loopback authentication use `trust`

- **Affected file:** `compose.prod.yaml` (default PostgreSQL image/initdb authentication settings).
- **Root cause:** Default initdb HBA entries allow local socket and database-container loopback TCP authentication without a password; the later network rule uses SCRAM.
- **Impact:** A process with access inside the database container can impersonate any database role locally. The database is not published to the host; network connections from the API container required passwords, which bounds this exposure in the intended layout.
- **Reproduction:** `pg_hba_file_rules` showed local/loopback `trust`; a wrong loopback password connected, while a wrong Compose-network password was rejected.
- **Recommended remediation:** Keep database-container access tightly restricted. If the threat model requires authentication inside that container, set explicit initdb/HBA authentication and adapt init scripts to authenticate, then re-run both shell execution modes and all role/password tests.

### DB-06 — Informational — Working-tree and checkout shell modes differ

- **Affected file:** `database/init/001_create_roles.sh`.
- **Root cause:** Present mode `764` is executable for the host owner but not the container user; Git records only the executable bit and would check it out as `755`.
- **Impact:** Development validation of the sourced path alone would not validate the deployed independent-process path. Both paths succeeded here.
- **Reproduction:** Main logs showed `sourcing`; temporary `755` copy logs showed `running`; both produced correct roles and grants.
- **Recommended remediation:** Choose and document an unambiguous committed mode (`755` for independent execution or non-executable for sourcing) and include a fresh-init check from a clean checkout. Re-run initialization after staging or checkout mode is known.

## 14. Known limitations

- This was a representative production-image smoke test, not a rerun of every integration or acceptance case. No AWS, Nginx, TLS, ingress rate limit, S3, backup/restore, or external network policy was tested.
- The local smoke client explicitly supplied a production `Secure` refresh cookie over loopback HTTP as a native client can; browser delivery over HTTPS was not tested.
- Password interpolation was reviewed statically and exercised with generated URL-safe passwords. Arbitrary special-character passwords were not separately tested.
- The built image used cached layers. The Dockerfile, build context exclusions, compiled runner, and resulting production image were still exercised.
- The executable-bit representation was predicted by Git without staging or committing the untracked file. Both relevant container behaviors were tested with actual modes.
- The high-severity false-readiness result prevents a PASS verdict even though the successful-path smoke flow passed.

## 15. Recommendations

1. **High:** Make first-time initialization fail closed, and replace `pg_isready`-only deployment gating with authenticated checks for completed provisioning. Require explicit recovery after a failed first init.
2. **Medium:** Remove runtime grants on `schema_migrations` atomically with its creation; keep the post-migration revoke and require it before API startup.
3. **Medium:** Make administrator bootstrap safe for automation by rejecting piped input or adding a no-echo noninteractive interface.
4. **Low:** Decide whether runtime must be barred from default PostgreSQL databases and restrict their access if so.
5. **Low:** Decide whether database-container local `trust` is acceptable for the EC2 threat model; document or harden it without breaking init.
6. **Informational:** Set and verify the intended committed execute bit for `001_create_roles.sh` from a clean checkout.

## 16. Final conclusion

**FAIL — not ready to commit as a validated production initialization.** The successful path met the functional checks, and the isolated persistence and API smoke tests passed. The reproduced high-severity false-ready state, plus the medium-severity migration-history and bootstrap issues, require correction and targeted retesting. No production implementation was changed during this review.

**Test summary:** 89 recorded tests/checks executed; 85 PASS, 4 FAIL, 0 BLOCKED, 0 NOT RUN. The failed checks are M06, B04, F04, and X01. Controlled negative operations returning permission errors counted as PASS when they preserved the intended security boundary. Only this report was created in the repository; validation-only Compose files, scripts, credentials, images, containers, networks, and volumes were cleaned up.

## 17. Remediation validation — 2026-11-29

This section records a new validation pass. Sections 1–16 remain the historical
2026-11-28 review and its original FAIL verdict. **Current verdict: targeted
database and CLI remediation PASS; commit readiness FAIL; production deployment
NOT RUN.** The SQL and container checks below do not constitute a validated
deployment sequence.

### 17.1 Environment, scope, and change separation

- Docker Engine 29.7.2, Docker Compose v5.4.0, PostgreSQL 17 Alpine, and the
  Node.js 24 production image. Validation used fresh, uniquely named disposable
  Compose projects, networks, named volumes, generated credentials, and a
  dynamically assigned loopback API port. PostgreSQL had no published host port.
  Separate copies of init scripts under `/tmp` carried injected faults. The
  existing project databases and Docker volumes were not modified.
- The successful Compose project and both fault projects, their volumes and
  networks, the disposable regression test database, temporary credentials,
  and the validation image were removed after testing. No credential, URL, or
  token is included in this report.
- Staged: `compose.prod.yaml`, init scripts 001–003, both security SQL files,
  and the bootstrap CLI guard. Both shell scripts have filesystem mode 755 and
  Git index mode 100755. `verify-provisioning.sql` is also **unstaged**: its
  working-tree PUBLIC schema checks use `0::oid`; the staged version passes
  `'public'` as its first argument. Both versions succeeded on a correct
  PostgreSQL 17 database, and the staged version also rejected an injected
  PUBLIC schema grant. The requested explicit `0::oid` form exists only in the
  unstaged working tree.
- `.dockerignore` has unstaged init/security exclusions. The documentation
  updates, package/environment changes, and this report are also unstaged or
  untracked. The production image and application regressions were tested from
  the **current working tree**, not from a staged-only checkout. No tested
  functional dependency on the unstaged verifier correction was found for fresh
  provisioning, but the staged-only image and complete staged change set were
  not independently built and tested.

### 17.2 Targeted checks

The following table groups the 81 individually recorded Docker, SQL, and API
checks. Each PASS includes expected negative results such as a denied SQL
operation or a nonzero exit from an intentionally failed initialization.

| Checks       | Expected result                                                                                                                                   | Actual result / sanitized evidence                                                                                                                                                                                                                                                                                                                                                                                                  | Status |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| C01, I01–I04 | Compose config valid; fresh provisioning completes; both shell scripts execute independently; restricted roles exist                              | Config exit 0; database healthy with marker; entrypoint logged `running` for 001 and 003; both custom roles had all elevated attributes false                                                                                                                                                                                                                                                                                       | PASS   |
| V00–V01      | Staged and working-tree verifiers accept correctly provisioned PostgreSQL 17; staged PUBLIC test detects a grant                                  | Both clean runs exit 0; staged verifier exited nonzero after a transaction-local PUBLIC schema grant; working-tree `0::oid` version exited 0 on clean state                                                                                                                                                                                                                                                                         | PASS   |
| V02–V11      | Verifier rejects elevated role flags, membership, missing CONNECT, extra database/schema/PUBLIC/default-database rights, and invalid default ACLs | Nine transaction-local mutations each produced a nonzero `psql` exit and SQL error; rollback restored a passing verifier result                                                                                                                                                                                                                                                                                                     | PASS   |
| D01–D06      | Migrator/runtime lack CONNECT, TEMPORARY, CREATE on default databases; retain application access; admin retains intended access                   | Verifier checked all three rights for both roles; a separate catalog query confirmed CONNECT false for both and TEMPORARY/CREATE false for runtime on `postgres`, `template0`, `template1`; six network connection attempts were denied; both roles connected to application database; admin connected to `postgres` and `template1`; `template0.datallowconn=false`                                                                | PASS   |
| A01–A06      | Docker-network password authentication, local trust boundary, no database host port, API credential isolation                                     | Wrong network password rejected; database-container loopback connection without password succeeded; HBA showed local and loopback `trust`, Docker-network `scram-sha-256`; database port unpublished; API environment lacked admin/migrator secrets; init/security scripts absent from image                                                                                                                                        | PASS   |
| M01–M12      | Seven migrator migrations; history hardening, denial, repeatability, fail-safe checks                                                             | Seven history rows; pre-hardening runtime SELECT was possible, confirming the temporary window; post script twice exited 0; network SELECT/INSERT/UPDATE/DELETE/TRUNCATE attempts were denied; effective privileges including REFERENCES, TRIGGER, MAINTAIN were false; migrator SELECT worked; PUBLIC grant and missing-table fault caused nonzero exits; migration rerun found no pending work and did not restore runtime rights | PASS   |
| B01–B03      | Noninteractive bootstrap rejected before prompts or user writes                                                                                   | Piped and redirected stdin each exited nonzero with the terminal-required message; no name prompt or credential echo; user count remained zero                                                                                                                                                                                                                                                                                      | PASS   |
| A07–A12      | Representative production-image API behavior after hardening                                                                                      | Health 200, STAFF registration 201, login 200, STAFF category creation 403, product listing 200, order creation 201                                                                                                                                                                                                                                                                                                                 | PASS   |
| P01–P05      | Marker and health survive restart/recreation; absent marker stays unhealthy without restart loop; `up --wait` fails                               | Restart and forced recreation retained marker and health; removing the marker only in the disposable volume led to `unhealthy`, restart count stayed zero, and `up -d --wait database` exited nonzero                                                                                                                                                                                                                               | PASS   |
| PERSIST01–03 | Data and marker persist in a named volume across container recreation                                                                             | Separate fresh Compose project wrote a sentinel value, force-recreated PostgreSQL with the same volume, and read the original value and marker afterward                                                                                                                                                                                                                                                                            | PASS   |
| F001, F002   | 001/002 errors do not create marker; automatic restart remains unhealthy; API dependency blocks start                                             | Each isolated fault project had no marker, restarted once, then stayed unhealthy; Compose API startup and database `up -d --wait` exited nonzero; entrypoint logged skipped init after restart                                                                                                                                                                                                                                      | PASS   |

**Health, provisioning, and authentication are different assertions.** The
marker proves the final init script ran on that data volume, and the healthcheck
also proves PostgreSQL accepts TCP connections. Neither checks current role
privileges or authenticates the application. The verifier checks provisioning
invariants and must run as a separate deployment gate. Real network login
tests with correct and incorrect passwords checked authentication.

### 17.3 Regression and static review

| Check                                                            | Expected result                                                      | Actual result                                                                                                                                                                                                                                                                                     | Status  |
| ---------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| TypeScript typecheck and lint                                    | Both exit 0                                                          | `npm run typecheck` and `npm run lint` exited 0                                                                                                                                                                                                                                                   | PASS    |
| Unit tests                                                       | Existing unit behavior preserved                                     | 40 files, 444 tests passed                                                                                                                                                                                                                                                                        | PASS    |
| HTTP tests                                                       | Auth, authorization, catalog, order routes preserved                 | 46 files, 342 tests passed against a new, disposable PostgreSQL test container                                                                                                                                                                                                                    | PASS    |
| Integration tests                                                | Database, image storage, product and order behavior preserved        | 31 files, 290 tests passed against the same disposable test database; HTTP and integration suites ran sequentially                                                                                                                                                                                | PASS    |
| Build and bootstrap                                              | Production image and compiled CLI work                               | `npm run build` and production Docker build exited 0; seven migrations applied; TTY bootstrap created one ADMIN with a 60-character bcrypt hash; duplicate exited nonzero; piped input, redirected stdin, and noninteractive stdout exited nonzero without changing users or echoing the password | PASS    |
| Secret exclusion                                                 | Git and image exclude secret files; API lacks privileged credentials | `.env.database`, `.env.migrations`, `.env.production` are ignored and untracked; init/security scripts absent from production image; API received only runtime database connection settings                                                                                                       | PASS    |
| Shell executable modes                                           | 001/003 mode 755 in filesystem and 100755 in index                   | Both modes matched; PostgreSQL entrypoint logged independent `running` execution and completed both scripts                                                                                                                                                                                       | PASS    |
| Working-tree whitespace gate                                     | `git diff --check` clean                                             | Trailing whitespace in unstaged `verify-provisioning.sql` line 132                                                                                                                                                                                                                                | FAIL    |
| Staged whitespace gate                                           | `git diff --cached --check` clean                                    | Trailing whitespace in staged Compose line 51 and verifier line 66; extra blank EOF lines in staged 003 and verifier                                                                                                                                                                              | FAIL    |
| Deployment script, AWS, Nginx/TLS/S3, backups and public ingress | Implemented and validated before production claim                    | Not implemented or exercised in this review                                                                                                                                                                                                                                                       | NOT RUN |

The regression harness recorded 15 PASS checks; two represent the HTTP and
integration suite outcomes already counted as individual test cases. Counting
without that overlap gives **1,170 executed tests/assertions: 1,170 PASS, 0
FAIL, 0 BLOCKED** (81 targeted checks, 13 other harness checks, and 1,076
existing unit/HTTP/integration tests). The two failed whitespace gates are
reported separately as static commit checks. The historical 89 checks are not
included in this new count. Including those two static gates gives **1,172
recorded checks/test cases: 1,170 PASS, 2 FAIL, 0 BLOCKED**.

### 17.4 Finding dispositions and remaining risks

| Finding | Remediation status | Evidence and remaining condition                                                                                                                                                                                                                                                                                                             |
| ------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DB-01   | **RESOLVED**       | Marker appears after successful 001/002; both injected errors, automatic restart, missing marker, API dependency, and `up --wait` failed closed in disposable projects. A stale marker alone is not a provisioning audit; deployment must run the verifier.                                                                                  |
| DB-02   | **MITIGATED**      | Migrator applied all seven migrations, post script revoked runtime rights and detected effective unauthorized rights or a missing history table. The initial history privilege window was observed and remains. No deployment script yet enforces migration → hardening → verification → API start, including after host/container restarts. |
| DB-03   | **RESOLVED**       | Interactive bootstrap and duplicate behavior passed; all three noninteractive stream cases returned nonzero before prompts/user writes and did not echo input credentials.                                                                                                                                                                   |
| DB-04   | **RESOLVED**       | Catalog and network tests denied migrator/runtime access to all three default databases, preserved application access and admin access to `postgres`/`template1`, and confirmed the verifier detects an unauthorized default-database grant.                                                                                                 |
| DB-05   | **ACCEPTED RISK**  | PostgreSQL remains on local/loopback `trust`; Docker-network SCRAM and no published database port were verified. `docs/security/deployment-security.md` now states this risk and the single-EC2 access assumptions. Container/Docker access must remain restricted.                                                                          |
| DB-06   | **RESOLVED**       | Both shell scripts are 755 in the filesystem and 100755 in Git; PostgreSQL executed them independently on fresh init.                                                                                                                                                                                                                        |

No new functional or security failure was reproduced. Newly identified
commit-readiness issues are the whitespace gate failures, the explicit
`0::oid` correction and build-context exclusion remaining unstaged, and
documentation/report files not yet staged. The deployment security document
also previously described obsolete production port publishing; its current
working-tree text was corrected during this validation. These review changes
were not staged or committed.

The **temporary migration-history privilege window is not eliminated**.
On first deployment, public HTTP/HTTPS must stay blocked, PostgreSQL must
remain unpublished, and the API must stay stopped until migration hardening
and verification finish. Local `trust` is a separate accepted risk. No AWS,
Nginx, TLS, S3, backup/restore, host firewall, reboot orchestration, or
browser HTTPS behavior was validated.

### 17.5 Required deployment orchestration and commit decision

The current staged set is **not ready to commit as the validated result**:
stage/review the intended working-tree verifier and documentation changes,
resolve both whitespace gates, and review the final staged diff. This is a
change-selection and commit-hygiene conclusion; the targeted functional
remediation itself passed. Development of `deploy.sh` can begin, but no
production deployment may be claimed until its gates and infrastructure are
implemented and tested.

The deployment script must, at minimum:

1. Keep public ingress blocked and the API stopped through first
   initialization, migration, hardening, and verification. Preserve the
   unpublished PostgreSQL port and loopback-only API binding.
2. Fail on nonzero `docker compose up -d --wait database`; use an
   administrative connection to run `verify-provisioning.sql`. Do not treat
   the marker, health status, or `pg_isready` as authentication or as a
   substitute for that verifier.
3. Run all pending migrations as the migrator, then run
   `post-migrations.sql` and assert all effective runtime rights on
   `public.schema_migrations` are absent. Abort on any failure and leave
   the API stopped. Repeat the gate on subsequent deployments.
4. Gate automatic startup after a host reboot or container recreation too:
   `restart: unless-stopped` can restart a container outside a
   `docker compose up` dependency check. The final startup design must
   prevent the API from running before migration-history hardening and
   verification, even after reboot.
5. On a failed first init or missing marker in an existing volume, stop and
   require explicit operator investigation/recovery. Never create the marker
   to bypass a failure or automatically delete/replace a database volume.
6. Supply admin, migrator, runtime, and bootstrap secrets through separate,
   protected channels; keep privileged credentials out of the API container,
   command output, logs, and build artifacts. Bootstrap requires a real
   interactive terminal.
7. Only open public HTTP/HTTPS after all checks pass, then validate ingress,
   TLS, host firewall, backups/restore, monitoring, and the selected image
   storage design in the implemented infrastructure.
