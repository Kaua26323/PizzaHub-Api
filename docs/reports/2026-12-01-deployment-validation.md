# PizzaHub production deployment validation — 2026-12-01

## 1. Objective

Validate the current working-tree deployment script, production Compose configuration, database security gates, production image, API behavior, persistence, recovery, and commit readiness before systemd and AWS work. This is a validation report. No production source, original deployment configuration, SQL, or environment file was changed.

The expected contracts came from `docs/requirements.md`, `docs/tasks.md`, `docs/architecture.md`, ADR-006, `docs/deployment-security.md`, `docs/reviews/security-review.md`, `docs/testing/database-initialization-validation.md`, `docs/testing/api-acceptance.md`, the other smoke documents, route registration, and current tests. The untracked report already present on arrival was dated 2026-11-30. Its results are **historical context only** and are excluded from this run's counts.

## 2. Executive summary

**Overall: FAIL for commit readiness. Production readiness is unverified.** Fresh, repeated, running-API, pending-migration, and recovery deployments passed in a new isolated project. A second disposable PostgreSQL server reproduced **DEP-SEC-01 (High)**: admin verification and history hardening inspected the intended server, while migration and runtime URLs targeted a second server with the same role and database names. Deployment exited zero, started the API against that second server, and the runtime role could read its migration history. **DEP-SEC-02 (Medium)** confirms avoidable credentials in temporary maintenance containers. Missing initialization scripts were not detected by preflight, and directory-based locking did not serialize different checkout directories.

The deployed image passed 67 direct HTTP assertions, including a request to each of 28 registered routes, but full success and negative scenario coverage was **not** achieved. Four existing Vitest projects passed 1,060 cases. An API health response alone cannot prove database readiness; the handler is constant, and in this run the API exited when its disposable database was stopped.

### Count convention and current-run ledger

The current run executed **1,166 checks: 1,162 PASS and 4 FAIL**. This is 1,060 individual Vitest cases, 67 valid direct HTTP assertions, and 39 distinct controls in the ledger below. Suite summaries, the route matrix, repeated observations, and the historical November 30 draft are not counted again. There are **3 BLOCKED and 15 NOT RUN** planned areas in section 18; they are outside the executed count. A control marked FAIL means the expected safety property failed, even when the fault-injection command exited as the test expected.

| ID     | Description                      | Expected Result                             | Actual Result                                                                                    | Status |
| ------ | -------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------ |
| ST-01  | Git baseline                     | Tested tree identified                      | HEAD `bf397b0`; no staged changes; untracked script/report and unstaged Compose edit             | PASS   |
| ST-02  | Bash syntax                      | Valid                                       | `bash -n scripts/deploy.sh` exit 0                                                               | PASS   |
| ST-03  | ShellCheck                       | No diagnostics                              | ShellCheck 0.9.0 exit 0                                                                          | PASS   |
| ST-04  | Git whitespace                   | Both diffs clean                            | Working and cached `--check` exit 0                                                              | PASS   |
| ST-05  | Compose syntax                   | Valid without printing secrets              | Disposable `config --quiet` exit 0                                                               | PASS   |
| ST-06  | Script modes                     | Executable scripts                          | Deploy and init shell files mode 755; tracked init files mode 100755                             | PASS   |
| ST-07  | Image contents                   | No env/admin SQL; non-root                  | UID 1000; env and admin SQL absent                                                               | PASS   |
| ST-08  | Git secret exclusions            | Secret env names ignored                    | All three production env filenames matched `.gitignore`                                          | PASS   |
| DEP-01 | Fresh deployment                 | All gates pass and API starts               | Exit 0; marker, seven unique migrations, API 200                                                 | PASS   |
| DEP-02 | Repeated deployment              | No reinitialization or duplicated migration | Exit 0; no pending migrations; API recreated                                                     | PASS   |
| DEP-03 | Running-API sequence             | Build before stop; checks before start      | Log order matched; no live maintenance-request probe in this run                                 | PASS   |
| DEP-04 | Pending migration                | Apply only new file once                    | Disposable 008 applied; eight distinct history rows                                              | PASS   |
| DEP-05 | Same-server identity             | Wrong server rejected                       | Second same-name server passed gates; API used it                                                | FAIL   |
| DB-01  | Init marker/history              | Marker and unique rows                      | Marker present; seven then eight unique rows                                                     | PASS   |
| DB-02  | Runtime authenticated identity   | Runtime role on intended DB                 | `current_user=pizzahub_runtime`; intended network server observed                                | PASS   |
| DB-03  | Runtime DDL restrictions         | Elevated operations denied                  | Table/schema/role/database creation and `SET ROLE` returned 42501                                | PASS   |
| DB-04  | New-table privileges             | CRUD allowed; TRUNCATE denied               | CRUD passed; TRUNCATE returned 42501                                                             | PASS   |
| DB-05  | Intended-server history          | Runtime cannot read/write                   | SELECT and INSERT returned 42501 before and after redeploy                                       | PASS   |
| SEC-01 | Permanent API secret scope       | Runtime credential only                     | API keys held runtime URL/JWT; no admin/migrator password key                                    | PASS   |
| SEC-02 | Temporary secret scope           | Stage-required values only                  | `db-admin` has both other role passwords; migrator inherits JWT secret                           | FAIL   |
| SEC-03 | Container network/mounts         | Loopback API, private DB, read-only init    | Effective bind `127.0.0.1:58409`; DB unpublished; init mount read-only                           | PASS   |
| SEC-04 | Exact-secret log scan            | No generated secret in container logs       | No exact match in API/database logs inspected                                                    | PASS   |
| API-01 | Interactive bootstrap            | Create ADMIN without exposing password      | PTY prompts completed; exit 0; no password piped or printed                                      | PASS   |
| API-02 | Health semantics                 | Establish what health proves                | Constant handler; with DB stopped, API exited 1 and HTTP was unavailable                         | PASS   |
| P-01   | Redeploy persistence             | Data and image unchanged                    | Category, product, completed order/item, SHA-256 matched                                         | PASS   |
| P-02   | Container recreation persistence | Named-volume data retained                  | Same four assertions passed after PostgreSQL recreation                                          | PASS   |
| FI-01  | Missing env file                 | Reject before build                         | Exit 1; no build or maintenance                                                                  | PASS   |
| FI-02  | Empty env file                   | Reject before build                         | Exit 1; no build or maintenance                                                                  | PASS   |
| FI-03  | Missing security SQL             | Reject before build                         | Exit 1; no build or maintenance                                                                  | PASS   |
| FI-04  | Missing init marker script       | Reject before build                         | Existing DB deployment built, maintained, and exited 0                                           | FAIL   |
| FI-05  | Build failure                    | Preserve running API                        | Exit 1 before maintenance; old API returned 200                                                  | PASS   |
| FI-06  | Migration failure                | Roll back and leave API stopped             | Exit 1; API exited; no failed table/history row                                                  | PASS   |
| FI-07  | Fault recovery                   | Reapply gates and start API                 | Corrected disposable copy redeployed successfully                                                | PASS   |
| CON-01 | Cross-directory lock             | Same project serialized across copies       | Both distinct directory inodes acquired exclusive locks                                          | FAIL   |
| RST-01 | Effective restart policies       | API cannot auto-restart past gates          | API `no`; PostgreSQL `unless-stopped`                                                            | PASS   |
| REG-01 | TypeScript                       | No errors                                   | `npm run typecheck` exit 0                                                                       | PASS   |
| REG-02 | ESLint                           | No errors                                   | `npm run lint` exit 0                                                                            | PASS   |
| REG-03 | Formatting                       | Clean final report/tree                     | Initial inherited draft failed; final `npm run format:check` passed after formatting this report | PASS   |
| REG-04 | Runtime dependency audit         | No high advisory                            | `npm audit --omit=dev --audit-level=high`: zero vulnerabilities                                  | PASS   |

## 3. Validation environment

Read-only inventory before testing found existing PizzaHub projects `pizzahub-production`, `pizzahub-prod-test`, `pizzahub-prod-init-test`, `pizzahub-deploy-test`, and `pizzahub-deploy-test-02`, plus other unrelated containers, networks, and volumes. None was targeted. Existing listeners included loopback ports 41641, 631, 3306, and 33060; the validation port was selected from an unused loopback socket.

The separate snapshot was `/tmp/pizzahub-validation-95f8ac84`, Compose project `pizzahub-validation-95f8ac84`, private project network, fresh PostgreSQL and image volumes, generated mode-600 credentials, API bind `127.0.0.1:58409`, and no database host port. A uniquely named second PostgreSQL container and volume on that private network tested identity. The separate regression project `pizzahub-validation-95f8ac84-reg` used a fresh tmpfs database named `pizzahub_validation_test` and loopback port 41289. Its integration setup was reviewed before execution: it truncates tables and refuses a database name that does not end `_test`.

Versions observed: Docker Engine 29.7.2; Compose 5.4.0; GNU Bash 5.2.21; ShellCheck 0.9.0; PostgreSQL 17.9; host Node.js 24.14.0. `package-lock.json` is lockfile version 3, contains 367 package entries, and was consumed by `npm ci` during image build.

Differences from the original implementation existed **only in the disposable copy**: Compose host bind 3000 became 58409; the script's fixed health URL used 58409; regression Compose port 5433 became `127.0.0.1:41289`; generated env files, disposable migration 008 and temporary failure migration 009, transient Dockerfile/init-file faults, and a temporary `node_modules` symlink were added there. Migration/runtime URL hostnames were temporarily changed to `rogue` for the two-server test and restored. No original environment file was read or edited.

## 4. Git state and implementation tested

`HEAD` was `bf397b0`; relevant earlier commits were `5528e9d` (deployment ADR/security documentation) and `d0a0b63` (product concurrency). At start the index had no changes; `compose.prod.yaml` was modified and `scripts/deploy.sh` and this report were untracked. The deployment tested was a snapshot of the **current working tree**, including the unstaged Compose edit and untracked script. Neither the Git index nor committed HEAD contains that tested script. The deploy script's filesystem mode is 755; it has no Git index mode until added. Tracked init scripts 001 and 003 have Git mode 100755.

## 5. Deployment architecture and workflow

`scripts/deploy.sh` checks commands/files, acquires a nonblocking `flock` on the repository directory inode, validates Compose, builds the production image, stops the API, starts PostgreSQL with `--wait`, runs administrative provisioning SQL, checks the migrator role/database and applies migrations, hardens migration-history privileges as admin, checks runtime role/database, force-recreates the API, and curls a fixed loopback health URL. Its EXIT trap tries to stop the API on failure after maintenance begins; INT/TERM traps map to 130/143. No script path removes volumes.

The PostgreSQL marker proves the final initialization script ran on that volume; `pg_isready` proves TCP readiness. The admin verifier checks declared role/ACL invariants. The production health route returns `{ "success": true, "data": { "status": "ok" }, "error": null }` without a database query. This run stopped its disposable DB; the API exited and health was unavailable. The route still provides no database attestation while it does answer 200. A prior November 30 draft reported a transient 200 with DB stopped; that observation was **not reproduced here** and is not counted.

## 6. Static analysis results

Bash syntax, ShellCheck, Compose `config --quiet`, both Git diff whitespace gates, typecheck, lint, and runtime audit passed. The two `SC2016` suppressions are adjacent to container-side shell strings whose expansion is intentionally deferred; no broad suppression was present. Array-based Compose invocation and quoted variables protect ordinary path/project arguments; SQL files enter `psql` on stdin. The inline identity JavaScript is passed as an argument but contains no credential value. `curl` captures only an HTTP status and retries at most 30 times with two-second sleeps and a three-second request cap. A failed curl inside the conditional does not abort the loop.

Static weaknesses confirmed or inferred: required init files and executable modes are absent from preflight; directory-inode locking is not project-wide; admin SQL uses Compose DNS while migrator/runtime use independent URLs; the health loop checks only a host-port HTTP 200, not container identity; failure handling does not emit sanitized container diagnostics. The image build precedes API stop. The permanent API restart policy is `no`.

## 7. Deployment lifecycle results

| ID     | Description                 | Expected Result                                                                    | Actual Result                                                                               | Status |
| ------ | --------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------ |
| DEP-01 | Fresh volume deployment     | Init order, marker, admin gate, seven migrations, hardening, runtime gate, API 200 | All stages logged in order; marker and seven distinct rows queried; exit 0                  | PASS   |
| DEP-02 | Same-copy redeployment      | No init rerun or duplicate migration                                               | No pending migrations; same named volumes; API recreated; exit 0                            | PASS   |
| DEP-03 | Deployment with running API | Image built before stop; security gates before start                               | Stage ordering observed in output; detailed downtime and unsafe-stage request probe not run | PASS   |
| DEP-04 | Pending migration           | Only disposable 008 once; default grants                                           | Eight distinct rows; new table CRUD allowed, TRUNCATE denied; later no pending work         | PASS   |
| DEP-05 | Wrong-server target         | Gate rejects server mismatch                                                       | Exit 0 and API start on second server; runtime read history there                           | FAIL   |

Fresh database initialization logs showed numeric init file order and the marker was subsequently checked. The migrator ran 001–007 as the production image's migration runner. After adding disposable 008, only that file ran. Later redeployments and a PostgreSQL container recreation retained eight unique history rows. Image construction was before API stop in each observed running-API deployment; request availability during the maintenance interval and a fresh downtime measurement were not performed in this run.

## 8. Database security validation

The current run authenticated through the API container's Docker network as `pizzahub_runtime` on `pizzahub-api`; the migrator's network identity check and administrative verifier also passed during deployment. Direct runtime network SQL returned PostgreSQL 42501 for history SELECT/INSERT, table and schema creation, role/database creation, `SET ROLE pizzahub_migrator`, and TRUNCATE of the disposable new table. INSERT/SELECT/UPDATE/DELETE on that table succeeded. The new table was created by the migrator; the post-migration admin hardening ran on the intended database. The authenticated history denial was rechecked there after redeployment. The earlier database-initialization report documents broader role/ACL tests, but those historical cases are not current-run results.

**DEP-SEC-01 reproducer:** the second disposable PostgreSQL server had the same `pizzahub-api` name, `pizzahub_migrator` and `pizzahub_runtime` roles, and valid generated credentials. Only the snapshot's migration/runtime URL hostnames changed to `rogue`. Admin SQL still targeted Compose service `database`. Deployment reported “Database identity verified” twice, hardening success, API health success, and exit 0. A network query from the resulting permanent API container showed `current_user=pizzahub_runtime`, the second server address, and a successful SELECT count of eight from `public.schema_migrations`. The intended server's history remained protected. This proves the checks do not bind all stages to one server and can leave runtime history readable on the actual API target.

The current run did not repeat every negative SQL privilege, grant-option, column-level ACL, default-database network, or separate wrong-password permutation. Those are listed in section 18 and must be rerun on the final implementation.

## 9. Secrets and container security

Effective inspection found the permanent API running as `node` (UID 1000), with `DATABASE_URL`, JWT settings, origin, and upload settings. It had no admin or migrator password variable. Its port published only on `127.0.0.1:58409`; PostgreSQL published no host port. The API mounted only its uploads volume; the database mounted its data volume read-write and init directory read-only. The production image had no `.env.database`, `.env.migrations`, `.env.production`, `database/init`, or `database/security` path. Git ignored all three secret env filenames. No exact generated secret value matched the inspected API/database container logs.

Effective Compose configuration showed `db-admin` receiving `DB_PASSWORD`, `DB_MIGRATOR_PASSWORD`, and `DB_RUNTIME_PASSWORD`; it needs only the admin connection for its SQL task. The one-off migrator reuses the API service, so it inherits the JWT signing secret and web/upload variables in addition to its migration URL. This is **DEP-SEC-02**, an avoidable exposure scope, not a confirmed leak. PostgreSQL retains all database passwords in its environment. Docker inspect access must be restricted to operators.

The documented DB-05 residual risk remains: local and database-container loopback PostgreSQL authentication use `trust`, while private Docker-network connections use SCRAM-SHA-256. The accepted single-host assumption depends on restricted Docker and container access, no published database port, and no untrusted process in that container. No authentication configuration change was made or claimed. Browser HTTPS cookie acceptance and future EC2 operator controls were not tested.

## 10. Complete API route coverage matrix

All **28/28 registered method/path combinations** received a direct request against the deployed image. For protected routes, the common missing-authentication probe returned 401. A route is PASS below only where the current run also exercised the listed success scenario; otherwise its full route contract is NOT RUN despite the successful authentication gate. Historical `docs/testing/api-acceptance.md` and the November 30 draft are not substituted for these current direct results. All successful JSON envelopes inspected used `success/data/error`; 204 responses are empty and image delivery is binary.

| Method | Route                            | Authentication / roles | Successful scenario in this run | Negative scenario in this run           | Expected Result      | Actual Result                          | Status  |
| ------ | -------------------------------- | ---------------------- | ------------------------------- | --------------------------------------- | -------------------- | -------------------------------------- | ------- |
| GET    | `/health`                        | None                   | Status envelope                 | DB outage response                      | 200; outage observed | 200 normally; API exited during outage | PASS    |
| POST   | `/auth/register`                 | Public                 | STAFF registration              | Invalid body, duplicate, role injection | 201; 400/409         | Matched                                | PASS    |
| POST   | `/auth/login`                    | Public                 | ADMIN/STAFF login               | Invalid body                            | 200; 400             | Matched                                | PASS    |
| POST   | `/auth/refresh`                  | Cookie + CSRF          | Rotation                        | Missing CSRF, bad Origin, old token     | 200; 403/401         | Matched                                | PASS    |
| POST   | `/auth/logout`                   | Cookie + CSRF          | Not run                         | Missing CSRF                            | 204; 403             | 403 only                               | NOT RUN |
| POST   | `/auth/logout-all`               | Bearer; ADMIN/STAFF    | Not run                         | Missing auth                            | 204; 401             | 401 only                               | NOT RUN |
| GET    | `/users/me`                      | Bearer; ADMIN/STAFF    | ADMIN profile                   | Missing auth                            | 200; 401             | Matched                                | PASS    |
| GET    | `/users`                         | Bearer; ADMIN          | ADMIN list                      | Missing auth; STAFF denied              | 200; 401/403         | Matched                                | PASS    |
| PATCH  | `/users/:userId/role`            | Bearer; ADMIN          | Not run                         | Missing auth                            | 204; 401             | 401 only                               | NOT RUN |
| GET    | `/categories`                    | Bearer; ADMIN/STAFF    | ADMIN list                      | Missing auth                            | 200; 401             | Matched                                | PASS    |
| POST   | `/categories`                    | Bearer; ADMIN          | Create                          | Missing auth; STAFF denied              | 201; 401/403         | Matched                                | PASS    |
| PATCH  | `/categories/:categoryId`        | Bearer; ADMIN          | Not run                         | Missing auth                            | 204; 401             | 401 only                               | NOT RUN |
| DELETE | `/categories/:categoryId`        | Bearer; ADMIN          | Not run                         | Missing auth                            | 204; 401             | 401 only                               | NOT RUN |
| GET    | `/products`                      | Bearer; ADMIN/STAFF    | List created product            | Missing auth                            | 200; 401             | Matched                                | PASS    |
| POST   | `/products`                      | Bearer; ADMIN          | Multipart PNG create            | Missing auth                            | 201; 401             | Matched                                | PASS    |
| PATCH  | `/products/:productId`           | Bearer; ADMIN          | Not run                         | Missing auth                            | 204; 401             | 401 only                               | NOT RUN |
| PATCH  | `/products/:productId/status`    | Bearer; ADMIN          | Not run                         | Missing auth                            | 204; 401             | 401 only                               | NOT RUN |
| DELETE | `/products/:productId`           | Bearer; ADMIN          | Not run                         | Missing auth                            | 204; 401             | 401 only                               | NOT RUN |
| GET    | `/images/products/:imageKey`     | Bearer; ADMIN/STAFF    | Exact PNG bytes                 | Missing auth                            | 200; 401             | Matched                                | PASS    |
| POST   | `/orders`                        | Bearer; ADMIN/STAFF    | Draft creation                  | Missing auth                            | 201; 401             | Matched                                | PASS    |
| GET    | `/orders`                        | Bearer; ADMIN/STAFF    | List                            | Missing auth                            | 200; 401             | Matched                                | PASS    |
| GET    | `/orders/:orderId`               | Bearer; ADMIN/STAFF    | Details/total                   | Missing auth                            | 200; 401             | Matched                                | PASS    |
| POST   | `/orders/:orderId/items`         | Bearer; ADMIN/STAFF    | Add item                        | Missing auth                            | 201; 401             | Matched                                | PASS    |
| PATCH  | `/orders/:orderId/items/:itemId` | Bearer; ADMIN/STAFF    | Not run                         | Missing auth                            | 204; 401             | 401 only                               | NOT RUN |
| DELETE | `/orders/:orderId/items/:itemId` | Bearer; ADMIN/STAFF    | Not run                         | Missing auth                            | 204; 401             | 401 only                               | NOT RUN |
| PATCH  | `/orders/:orderId/submit`        | Bearer; ADMIN/STAFF    | Submit                          | Missing auth                            | 204; 401             | Matched                                | PASS    |
| PATCH  | `/orders/:orderId/complete`      | Bearer; ADMIN/STAFF    | Complete                        | Missing auth                            | 204; 401             | Matched                                | PASS    |
| PATCH  | `/orders/:orderId/cancel`        | Bearer; ADMIN/STAFF    | Not run                         | Missing auth                            | 204; 401             | 401 only                               | NOT RUN |

## 11. API acceptance results

The production administrator bootstrap ran with a real PTY; no password was piped or printed. ADMIN login produced a Bearer token and a refresh cookie with `__Host-`, `HttpOnly`, `Secure`, `SameSite=Strict`, and `Path=/`. Native HTTP requests explicitly returned that secure cookie over loopback HTTP; this **does not** validate a real browser over HTTPS. STAFF registration forced the STAFF role; duplicate registration returned 409; a supplied ADMIN role returned 400. STAFF was denied user listing and category creation with 403. Refresh with missing CSRF or a disallowed Origin returned 403, an allowed Origin rotated successfully, and reuse of the old cookie returned 401. Unknown route returned 404.

The current run also created a category, multipart PNG product, draft order and item, submitted and completed the order, observed total `90.00`, and verified exact image bytes. The 67 direct assertions comprise 46 route/auth/session assertions, 13 data-creation assertions, four post-redeploy persistence assertions, and four post-recreation assertions. The route matrix records the 11 routes lacking a direct success case in this run. The existing 342 HTTP and 273 integration cases passed in a separate test environment but are not equivalent to complete production-image acceptance. In particular, direct token-expiry, logout, role-change, ETag/concurrent image replacement, upload size/signature edge, finalized-order mutation, malformed JSON, SQL-injection probe, and internal-error redaction scenarios were not rerun here.

## 12. Data and image persistence results

The deployed API created a disposable ADMIN, STAFF user, category, product with a PNG image, and a completed order containing one item. The image SHA-256, generated resource IDs, and expected values were recorded in a mode-600 temporary state file outside the build context. After normal redeployment, ADMIN login, category ID, product ID and `30.00` price, completed order with one item and `90.00` total, and exact image checksum passed. After forced recreation of only the disposable PostgreSQL container with its named volume retained, the same four assertions passed again. Migration history remained eight rows with eight distinct filenames and the marker remained present. No user or production data volume was targeted.

## 13. Failure injection and recovery results

| ID    | Description                                              | Expected Result                | Actual Result                                        | Status |
| ----- | -------------------------------------------------------- | ------------------------------ | ---------------------------------------------------- | ------ |
| FI-01 | Missing migration env                                    | Fail before build              | Exit 1; no build or maintenance                      | PASS   |
| FI-02 | Empty migration env                                      | Fail before build              | Exit 1; no build or maintenance                      | PASS   |
| FI-03 | Missing provisioning SQL                                 | Fail before build              | Exit 1; no build or maintenance                      | PASS   |
| FI-04 | Missing init marker script on existing volume            | Fail preflight                 | Exit 0 and API restarted                             | FAIL   |
| FI-05 | Dockerfile `RUN false` with API running                  | Build fails; old API available | Exit 1 before stop; old health 200                   | PASS   |
| FI-06 | 009 migration creates table then references absent table | Fail, roll back, API stopped   | Exit 1; API exited; failed table absent; history 8/8 | PASS   |
| FI-07 | Remove injected migration and redeploy                   | Recover without volume reset   | Exit 0; API 200; history still 8/8                   | PASS   |

All changes in this table were to the disposable copy. The missing init file test used an already initialized volume, so it proves a **preflight gap**, not that a fresh volume would initialize successfully without that file. The failing migration left prior migrations and named volumes intact. The two-server identity test is in section 8. No generated credential was printed in these test summaries.

A prior November 30 draft reported additional fresh-init, provisioning, hardening, port-conflict, API-health-timeout, and signal tests. They were **not rerun in this validation** and are not counted as current PASS results. The previously reported `EAI_AGAIN database` incident was not reproduced; the current script's `--force-recreate` did successfully attach a fresh API container to the intended network after ordinary redeployments, but no Docker Engine defect is claimed.

## 14. Concurrency and signal-handling results

The script opens and locks `PROJECT_ROOT`, so its lock key is a checkout directory inode, not the Compose project. A current disposable two-directory `flock` test acquired exclusive locks on both different inodes at once. That reproduces **DEP-DEF-02** as a lock-scope defect; actual concurrent migrations from two checkouts were not launched. Same-directory concurrent deployment, SIGINT, and SIGTERM were tested in the November 30 draft only and are NOT RUN in this current validation. The source traps indicate intended exit 130/143 and EXIT cleanup, but signal behavior is not claimed as freshly verified. SIGKILL, host crashes, and Docker daemon loss cannot run shell cleanup traps and require recovery procedures.

## 15. Restart and startup policy review

Effective Docker inspect showed API `restart=no` and PostgreSQL `restart=unless-stopped`. The API therefore has no automatic restart policy that bypasses deployment gates. Direct `docker start` or `docker compose up api` can still start it without invoking the script; the current configuration does not enforce a single startup path. A container restart preserves its old image/configuration; force recreation changes the container/network attachment while retaining named volumes. This run force-recreated the API during deployment and separately recreated PostgreSQL, then ran gates again. Host reboot and Docker daemon restart were not attempted. Future systemd orchestration must serialize by project, run database provisioning, migration, hardening, and exact-target runtime denial before API or public ingress, fail closed, and define restart/partial-failure behavior.

## 16. Full regression test results

The copy's `.env.test` pointed only to `pizzahub_validation_test` on its newly created tmpfs PostgreSQL container at loopback port 41289. `tests/setup/postgres.ts` was inspected: it migrates and truncates tables and refuses a database name outside `_test`. The four suites ran sequentially. No existing development or integration database was used.

| Command                     | Test files | Passed cases | Failed cases | Skipped cases | Status   |
| --------------------------- | ---------: | -----------: | -----------: | ------------: | -------- |
| `npm run test:smoke`        |          1 |            1 |            0 |             0 | PASS     |
| `npm run test:unit`         |         40 |          444 |            0 |             0 | PASS     |
| `npm run test:http`         |         46 |          342 |            0 |             0 | PASS     |
| `npm run test:integration`  |         27 |          273 |            0 |             0 | PASS     |
| **Unique individual cases** |    **114** |    **1,060** |        **0** |         **0** | **PASS** |

`npm run typecheck`, `npm run lint`, Bash syntax, ShellCheck, Compose `config --quiet`, both Git diff checks, and `npm audit --omit=dev --audit-level=high` passed. The audit found zero runtime vulnerabilities at the time of this run. The production Docker image build completed with `npm ci`, TypeScript typecheck, and `tsdown`. Its build-dependency install printed 17 advisories, including five High/Critical, while the runtime-only audit found zero; development dependency advisories should be triaged separately. The initial `npm run format:check` flagged the inherited untracked draft of this report; after this report alone was formatted, the final formatting check passed. Historical test totals are not included.

## 17. Security findings

### DEP-SEC-01 — High — Migration/runtime identity checks do not bind to the admin-verified PostgreSQL server

- **Classification:** Confirmed security defect, independently reproduced this run.
- **Affected files/functions:** `scripts/deploy.sh` `execute_admin_sql`, `ROLE_CHECK_JS`, `run_migrations`, `verify_runtime_connection`, `harden_migration_history`; `compose.prod.yaml` service DNS; `database/init/002_configure_privileges.sql` default table grants.
- **Root cause:** Admin SQL uses fixed hostname `database`; migration and runtime use independent `DATABASE_URL` values. Their identity query checks only role and database name. Hardening does not verify permissions on the actual runtime target.
- **Preconditions:** Another reachable PostgreSQL has the same database/role names and valid credentials; a migration/runtime URL is misconfigured or altered. Both servers here were disposable and private; no external database was contacted.
- **Actual impact:** Deployment exited 0 and started the API on the wrong server. Runtime SELECT of eight migration-history rows succeeded there, violating the intended history boundary and risking operations on wrong data. No user data was affected in this test.
- **Reproduction:** Provision two disposable servers with matching names/roles. Keep admin SQL on Compose `database`, set only temporary migration/runtime URL hosts to the second server, deploy, then query `schema_migrations` using the resulting API runtime environment.
- **Sanitized evidence:** Logs showed two “Database identity verified” messages, hardening success, health success, and exit 0. Authenticated runtime query on the second server returned eight history rows; on the intended server it returned 42501.
- **Remediation:** Bind admin, migrator, runtime verification, and permanent API to one verified server identity. Assert history denial through the exact runtime URL immediately before API startup. Fail before maintenance or API start on a host mismatch.
- **Regression tests:** Same-name/same-role second-server test; migrator-only and runtime-only wrong-host tests; exact-target history denial after every deployment.
- **Relation:** Extends the earlier DB-02 migration-history concern. DB-05 local trust and SEC-03 ingress rate limiting are separate.

### DEP-SEC-02 — Medium — Temporary maintenance containers receive avoidable secrets

- **Classification:** Confirmed least-privilege secret-scope defect; no value disclosure observed.
- **Affected files/functions:** `compose.prod.yaml` `db-admin` and `api` environments; `scripts/deploy.sh` `run_migrations` and `execute_admin_sql`.
- **Root cause:** `db-admin` loads all database env keys, including migrator/runtime passwords. The one-off migrator reuses the API service and inherits JWT and web/upload configuration.
- **Preconditions:** Docker-inspect access or compromise of a temporary maintenance container during its lifetime.
- **Actual impact:** Unneeded secrets are present in those containers, increasing compromise impact. The permanent API still lacked admin/migrator credentials, and no secret value was observed in logs.
- **Reproduction:** Inspect only environment **key names** from effective Compose configuration with the tools profile enabled; compare to each stage's actual credential need.
- **Sanitized evidence:** `db-admin`: `DB_PASSWORD`, `DB_MIGRATOR_PASSWORD`, `DB_RUNTIME_PASSWORD`; migrator's reused `api`: `DATABASE_URL`, `JWT_ACCESS_SECRET`, and web/upload settings.
- **Remediation:** Define narrowly scoped one-off service environments and pass only the credential each stage needs; avoid secret values in arguments and logs.
- **Regression tests:** Assert effective environment key allowlists for permanent API and each temporary maintenance service.
- **Relation:** Complements prior secrets review; does not resolve SEC-03.

### Confirmed deployment defects and limitations

| ID         | Severity      | Classification              | Evidence                                                                            | Recommended correction                                                                                                                       |
| ---------- | ------------- | --------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| DEP-DEF-01 | Medium        | Confirmed preflight defect  | Missing final init script on existing volume still exited 0                         | Check required init/migration files, directory accessibility, and executable modes before build/maintenance; test fresh and existing volumes |
| DEP-DEF-02 | Medium        | Confirmed lock-scope defect | Two checkout directory inodes both accepted exclusive locks                         | Use a normalized project-scoped host lock shared across checkouts; test two copies targeting one project                                     |
| DEP-LIM-01 | Informational | Architectural limitation    | Health handler is constant and does not query DB; actual DB-stop test made API exit | Define separate readiness semantics and verify container identity/DB target at deployment completion                                         |
| DEP-LIM-02 | Informational | Future startup requirement  | Direct Docker/Compose start bypasses script                                         | Enforce gates and controlled startup ordering through future orchestration                                                                   |

No data loss, automatic volume deletion, or credential value in inspected logs was confirmed. An expected nonzero exit from a controlled build/migration fault is not labeled a vulnerability. Local PostgreSQL trust remains an accepted residual risk under its documented assumptions; SEC-03 remains unresolved until ingress controls are deployed and verified.

## 18. Known limitations and unexecuted checks

The following are **3 BLOCKED and 15 NOT RUN planned areas**, excluded from current execution counts. The prior November 30 untracked report asserted additional results, but they were not independently repeated here. Its broader 28-route success/negative and failure-injection claims must not be interpreted as this run's observations.

| ID    | Description                                                                      | Expected Result                         | Actual Result                                                          | Status  |
| ----- | -------------------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------- | ------- |
| NR-01 | Full success/negative scenario matrix on all 28 deployed routes                  | Every route fully exercised             | 28 touched, 17 had direct success; 11 lacked direct success            | NOT RUN |
| NR-02 | Expired access/refresh sessions, logout, logout-all, role-change stale token     | Correct production-image session policy | Existing suites ran; direct deployed-image cases omitted               | NOT RUN |
| NR-03 | ETag, concurrent product/image mutation, compensation                            | Preconditions and cleanup hold          | Existing suites ran; direct deployed-image cases omitted               | NOT RUN |
| NR-04 | Upload size/format/path boundaries and temporary-file cleanup                    | Rejection and cleanup                   | Existing suites ran; direct deployed-image cases omitted               | NOT RUN |
| NR-05 | Full orders/category/product conflict and authorization cases                    | All business rules hold                 | Only representative direct flows tested                                | NOT RUN |
| NR-06 | Wrong-password/role URL permutations and default DB network denial               | Each invalid identity denied            | Same-name wrong-server case reproduced; remaining permutations omitted | NOT RUN |
| NR-07 | All runtime DDL, grants, column-level ACL, and default privilege variants        | Least privilege holds                   | Representative network restrictions tested; full matrix omitted        | NOT RUN |
| NR-08 | Fresh initialization fault and provisioning/hardening fault injection            | Fail closed and preserve volumes        | Not repeated in current run                                            | NOT RUN |
| NR-09 | Inaccessible init directory, wrong mode, malformed Compose preflight             | Reject before build                     | Not repeated in current run                                            | NOT RUN |
| NR-10 | Host port conflict and unrelated-listener health false positive                  | Fail safely, then recover               | Not repeated in current run                                            | NOT RUN |
| NR-11 | Actual simultaneous same-root/two-copy deployments                               | One maintenance owner                   | Directory lock scope tested; Docker concurrency omitted                | NOT RUN |
| NR-12 | SIGINT/SIGTERM during deployment stages                                          | Exit, cleanup, lock release             | Static trap review only in this run                                    | NOT RUN |
| NR-13 | Direct-start bypass experiment and failed-start network recovery                 | Gates enforced or limitation recorded   | Source reviewed; exact manual EAI_AGAIN sequence not reproduced        | NOT RUN |
| NR-14 | SQL injection, malformed JSON, unsupported types, size, internal error redaction | Safe HTTP contracts                     | Existing suites ran; complete direct-image probes omitted              | NOT RUN |
| NR-15 | Detailed downtime and unsafe-stage request probe                                 | No responses during maintenance         | Log ordering observed; live probe omitted                              | NOT RUN |
| BL-01 | Real browser Secure-cookie/CORS behavior over HTTPS                              | Browser policy verified                 | No local HTTPS/browser deployment                                      | BLOCKED |
| BL-02 | Host reboot, Docker daemon loss, SIGKILL crash recovery                          | Startup gates survive host failure      | Unsafe to disturb user host/daemon                                     | BLOCKED |
| BL-03 | AWS, Nginx, TLS, firewall, S3, backup/restore                                    | Production controls verified            | Infrastructure is outside current local implementation                 | BLOCKED |

## 19. Recommended remediation

1. Fix **DEP-SEC-01** before committing this deployment scope. Bind every stage to the same PostgreSQL server and verify migration-history denial through the exact permanent API runtime connection. Add the two-server regression.
2. Narrow temporary admin/migrator environments (**DEP-SEC-02**) and recheck effective environments without printing values.
3. Make preflight require the complete initialization/migration input set and intended modes (**DEP-DEF-01**).
4. Lock by normalized Compose project across checkout directories (**DEP-DEF-02**), then test actual concurrent attempts and signals.
5. Add sanitized failure diagnostics and a readiness/identity check tied to the deployed container, not only host-port 200.
6. Complete the NOT RUN local fault and direct API acceptance matrix; rerun all gates on the final staged implementation. Keep corrections in separate atomic commits.

## 20. Remaining production deployment requirements

Systemd or equivalent secure startup ordering; EC2 security group and host firewall; Nginx HTTPS and trusted client-IP handling; independent ingress rate limits for login and registration; no direct public API ingress; S3 storage/delivery and interrupted-operation recovery; production secret management and Docker operator access control; backup schedule and restoration test; monitoring and incident response; host/daemon restart and resource-sizing validation. SEC-03 remains pending. Local route success does not establish these controls.

## 21. Cleanup verification

Cleanup completed for this run. Both disposable Compose projects were taken down with only their own containers, networks, and volumes; the uniquely named second PostgreSQL container and volume were removed; the uniquely tagged `pizzahub-validation-95f8ac84-api:latest` image was removed. Exact temporary credential/state files, test scripts, the repository snapshot, and its auxiliary directory were deleted. Final Docker inventory showed no `pizzahub-validation-95f8ac84` container, network, volume, or image. All pre-existing container IDs, networks, and volumes from the opening inventory remained; the older `pizzahub-validation-2bbea616` images were pre-existing and deliberately left untouched. Final Git status still showed only the starting unstaged `compose.prod.yaml`, untracked `scripts/deploy.sh`, and this untracked report. Both Git whitespace gates and `npm run format:check` passed.

## 22. Final conclusion

| Verdict area             | Result                      | Basis                                                                                                      |
| ------------------------ | --------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Static validation        | PASS with scope gaps        | Syntax, ShellCheck, Compose, diff, typecheck, lint, audit passed; preflight completeness fails dynamically |
| Deployment functionality | PARTIAL / FAIL              | Core lifecycle passed; wrong target and missing init file allowed success                                  |
| API acceptance           | PARTIAL                     | 28/28 routes touched; 17/28 direct success; 67 assertions passed; exhaustive scenarios not run             |
| Database security        | FAIL                        | Reproduced DEP-SEC-01 wrong-server history access                                                          |
| Secrets management       | PARTIAL                     | Permanent API isolation passed; DEP-SEC-02 temporary scope                                                 |
| Failure recovery         | PARTIAL                     | Build/migration faults and recovery passed; other faults/signals not rerun                                 |
| Data persistence         | PASS for tested local cases | Data and exact image checksum survived redeploy and DB container recreation                                |
| Commit readiness         | **NO**                      | Unresolved High finding plus required coverage gaps                                                        |
| Production readiness     | **UNVERIFIED**              | Infrastructure and secure host startup unimplemented/untested                                              |

The current working-tree deployment must not be committed as a validated production workflow. Review and implement corrections in separate atomic commits, then repeat validation on the final staged result.
