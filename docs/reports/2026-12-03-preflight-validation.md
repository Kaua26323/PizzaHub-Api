# DEP-DEF-01 deployment preflight validation — 2026-12-03

## Objective and verdict

Validate that deployment inputs fail preflight before image construction or API shutdown, and that a valid deployment can initialize, redeploy, preserve data, and recover. **DEP-DEF-01 is PARTIALLY RESOLVED.** All 25 requested scenarios passed, but a whitespace-only required migration reached image construction even though the migration runner rejects it as empty. Production implementation files were not changed.

## Implementation and Git state

Tested the working-tree implementation at `HEAD` `bf397b0089a5b2bebb7889d25c27cd7b8e148769`. The relevant source hashes were:

| File                                                                | SHA-256                                                            |
| ------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `scripts/deploy.sh`                                                 | `837c316fc986e546b893ed14633862a0f1468fcd3027931af3dbb92e87d52f43` |
| `compose.prod.yaml`                                                 | `d02b7760af912ea006170f2e4ee0d108e208bc94556ae358e5ae5f5e1f69daf1` |
| `Dockerfile`                                                        | `342de6c357054d4063767c551269eeb497b48013793f5a36f6e3307354f7b7a7` |
| `src/infrastructure/database/postgres/migrations/run-migrations.ts` | `e87bb8bc4466e4407318b42e2d058d1c9f18478c2bc7edea62978e4076af51da` |

The starting Git state contained staged/unstaged edits to `compose.prod.yaml`, `scripts/deploy.sh`, `src/infrastructure/config/database-env-schema.ts`, `src/infrastructure/config/database-env.ts`, `src/infrastructure/config/env-schema.ts`, and `src/main/scripts/migrate.ts`; an unstaged edit to `docs/reviews/security-review.md`; and untracked `docs/testing/deployment-validation.md`. These were left untouched. This run added only the two test scripts and this report. No commit was created.

The earlier DEP-DEF-01 finding in `docs/testing/deployment-validation.md` observed that a missing final initialization script on an existing volume still allowed exit 0. The current implementation adds explicit file, directory, mode, syntax, migration name, and PostgreSQL-user access checks before build and maintenance.

## Environment and method

Linux 7.0.0-44-generic x86_64; Bash 5.2.21; ShellCheck 0.9.0; Git 2.43.0; Node 24.14.0; Docker client and daemon 29.7.2; Docker Compose v5.4.0. Bats was unavailable, so the permanent tests use Bash. The local `postgres:17-alpine` image ID was `sha256:c7526c0f6c3f30260a563d7bcf8ad778effac59a44f8ffa86678c35418338609`.

The fixture suite copies deployment files into a temporary directory, generates test credentials, and replaces Docker with a command-recording wrapper. Valid fixtures stop at a build sentinel (exit 77), so they establish preflight success and ordering without building. Negative fixtures require a nonzero exit, the relevant diagnostic, and no recorded build, stop, up, or down command. The Docker mode delegates only the access probe and Compose configuration to real Docker, then stops at the build sentinel. The full deployment suite copies the repository to a temporary directory, creates a unique Compose project, generates separate credentials, and changes only the copied API host port and copied health URL because port 3000 was already occupied by a pre-existing container. It removes its own project, volumes, image, and copy on exit. Credentials were not printed. An initial Docker-probe harness run used uppercase Compose project names and stopped at Compose argument validation; this harness error was corrected before the reported probe results. The full deployment suite passed twice; the final run is counted once.

## Static validation and source review

| Check                                                                                            | Observed result     | Status |
| ------------------------------------------------------------------------------------------------ | ------------------- | ------ |
| `bash -n scripts/deploy.sh tests/deployment/preflight.sh tests/deployment/full-deployment.sh`    | Exit 0              | PASS   |
| `shellcheck scripts/deploy.sh tests/deployment/preflight.sh tests/deployment/full-deployment.sh` | Exit 0, no findings | PASS   |
| `git diff --check`                                                                               | Exit 0              | PASS   |
| `git diff --cached --check`                                                                      | Exit 0              | PASS   |
| Real `docker compose --profile tools config --quiet` on generated disposable environment         | Exit 0              | PASS   |

`main()` calls `validate_prerequisites()`, the deployment lock, Compose validation, and `verify_init_directory_access()` before `build_production_image()` and `stop_api()`. The negative fixtures observed this order. Paths and arrays are quoted in the reviewed preflight calls. `fail()` exits nonzero; the `EXIT` trap preserves the exit code and stops the API only after `MAINTENANCE_STARTED=true`, which occurs in `stop_api()`. The file checks use `-f`, `-r`, and `-s`; executable checks add `-x`; initialization shell scripts receive `sh -n`. The migration preflight regex `^[0-9]{3}_[a-zA-Z0-9][a-zA-Z0-9_-]*\.sql$` accepts the same names as the runner's case-insensitive `/^\d{3}_[a-z0-9][a-z0-9_-]*\.sql$/i`. Both scan `.sql` files. The content check differs: the runner trims whitespace; preflight checks byte size only.

`compose.prod.yaml` uses a read-only initialization bind mount and named data/image volumes. `Dockerfile` copies migration files into the production image. The required initialization scripts are mode 755, initialization SQL is 644, required migrations are readable, and security SQL is mode 600 for host-side administrative execution. The PostgreSQL-user probe checks the initialization mount in the actual image, while migration file availability in the built image was exercised by the full deployment.

## Functional matrix

All fixture failures below exited 1, except the confirmed defect PF-14W. For PF-01 and PF-16, exit 77 is the intentional build sentinel, not a deployment failure. PF-23 to PF-25 also used real isolated deployment. “Before build” means the wrapper observed no build, stop, up, or down command; PF-24 additionally checked real container IDs, health, and data.

| ID    | Scenario                                       | Observed result                                                                                                        | Status |
| ----- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------ |
| PF-01 | Valid required files                           | Preflight and probe advanced to build sentinel                                                                         | PASS   |
| PF-02 | Missing init directory                         | `Required directory is missing or inaccessible: database/init`; before build                                           | PASS   |
| PF-03 | Missing `001_create_roles.sh`                  | Required-file diagnostic named file; before build                                                                      | PASS   |
| PF-04 | Missing `002_configure_privileges.sql`         | Required-file diagnostic named file; before build                                                                      | PASS   |
| PF-05 | Missing `003_mark_initialization_complete.sh`  | Required-file diagnostic named file; before build                                                                      | PASS   |
| PF-06 | Zero-byte initialization shell script          | Required-file empty diagnostic; before build                                                                           | PASS   |
| PF-07 | Zero-byte initialization SQL file              | Required-file empty diagnostic; before build                                                                           | PASS   |
| PF-08 | Nonexecutable initialization script            | `Required file is not executable`; before build                                                                        | PASS   |
| PF-09 | Invalid initialization shell syntax            | `Invalid shell script syntax`; before build                                                                            | PASS   |
| PF-10 | Init directory inaccessible to PostgreSQL user | Real `postgres:17-alpine` probe failed with access-verification diagnostic; before build                               | PASS   |
| PF-11 | Required SQL unreadable to PostgreSQL user     | Real probe failed with file-access and access-verification diagnostics; before build                                   | PASS   |
| PF-12 | Missing migrations directory                   | Required-directory diagnostic; before build                                                                            | PASS   |
| PF-13 | Missing required migration                     | Required-file diagnostic named file; before build                                                                      | PASS   |
| PF-14 | Zero-byte required migration                   | Required-file empty diagnostic; before build                                                                           | PASS   |
| PF-15 | Invalid `.sql` migration filename              | `Invalid migration filename: 008_bad!.sql`; before build                                                               | PASS   |
| PF-16 | Additional valid migration                     | Advanced to build sentinel                                                                                             | PASS   |
| PF-17 | Missing provisioning verification SQL          | Required-file diagnostic named file; before build                                                                      | PASS   |
| PF-18 | Missing post-migrations SQL                    | Required-file diagnostic named file; before build                                                                      | PASS   |
| PF-19 | Missing Dockerfile                             | Required-file diagnostic named file; before build                                                                      | PASS   |
| PF-20 | Missing environment file                       | Required-file diagnostic named file; before build                                                                      | PASS   |
| PF-21 | Zero-byte environment file                     | Required-file empty diagnostic; before build                                                                           | PASS   |
| PF-22 | Invalid Compose configuration                  | Mocked command failed before build; separate real Compose parser rejected malformed YAML before probe/build            | PASS   |
| PF-23 | Repeated deployment                            | Exit 0, API HTTP 200, no pending migrations, prior data retained                                                       | PASS   |
| PF-24 | Failed preflight with API running              | Exit 1 with missing-file diagnostic; no build/stop/start logs; API and database IDs unchanged, HTTP 200, data retained | PASS   |
| PF-25 | Corrected fixture after failure                | Mocked fixture advanced to build; real corrected deployment exited 0, API HTTP 200 and data retained                   | PASS   |

Additional edge case: **PF-14W FAIL**. Replacing `001_create_users.sql` with whitespace and a newline produced no empty-file diagnostic and advanced to the build sentinel (exit 77). `run-migrations.ts` later rejects `migrationSql.trim().length === 0`. This is a confirmed preflight defect: image construction and API shutdown could occur before the content failure is reported.

The mocked negative scenarios did not create a database or volume. Their event logs showed no database `up`, API `stop`, image `build`, or volume `down`. PF-24 supplied the real existing-volume case: the database container ID and inserted data remained unchanged after failed preflight. No production resource was targeted.

## Container accessibility

**PASS.** The command captured from `verify_init_directory_access()` used `postgres:17-alpine`, `--user postgres`, `--network none`, a `readonly` bind mount of the disposable `database/init`, `--entrypoint sh`, and `--rm`. It carried no `--env`/`-e`, database or application credential argument, or persistent database volume mount. The entrypoint was a shell running tests and `sh -n`, not PostgreSQL. The valid real probe confirmed that the PostgreSQL user could read the required SQL files and read and execute the required shell scripts; it checked executable permission and syntax without running the scripts. PF-10 and PF-11 were denied as expected. The `--rm` flag and final Docker inventory support temporary-container cleanup; the tests did not inspect Docker daemon events for a separate removal acknowledgment.

## Full deployment regression

**PASS, 12/12 recorded assertions.** Disposable Compose configuration validated. The first deployment exited 0; PostgreSQL became healthy; provisioning, migrations, migration-history protection, runtime connection, API startup, and HTTP 200 health verification completed. A table row inserted after the first deployment survived repeated deployment. `schema_migrations` count stayed constant and the second log said `No pending migrations.` A deliberately missing init script then failed before build and maintenance while the API remained healthy and its container ID, the database container ID, and stored data remained unchanged. Restoring the script allowed a third deployment and retained the data.

The copied script's health URL and copied Compose host port were adjusted to a free local port. **PORT-3000 BLOCKED:** an exact unmodified port-3000 deployment was unavailable because a pre-existing API container already owned that port and was not disturbed. The deployment logic and preflight functions were otherwise copied from the hashes above. AWS deployment was excluded by instruction.

## Permanent tests and commands

| File                                  | Purpose                                                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `tests/deployment/preflight.sh`       | Disposable file fixtures and Docker command-order mocks (`--unit`); real PostgreSQL-user access and Compose parser (`--docker`) |
| `tests/deployment/full-deployment.sh` | Unique-project first, repeated, failed-preflight, and recovery deployments with data and health assertions                      |

Run from the repository root:

```bash
bash -n scripts/deploy.sh tests/deployment/*.sh
shellcheck scripts/deploy.sh tests/deployment/*.sh
git diff --check
git diff --cached --check
bash tests/deployment/preflight.sh --unit
bash tests/deployment/preflight.sh --docker
bash tests/deployment/full-deployment.sh
```

The `--unit` command intentionally exits 1 while PF-14W remains unfixed. The Docker commands require daemon access and may pull/build the PostgreSQL/Node images. The full test removes only its uniquely named project, volumes, image, and temporary copy.

## Defects, limitations, and cleanup

**Confirmed defect:** whitespace-only required migration passes preflight despite being rejected by the migration runner. The required content check should match the runner's effective empty-file rule before build. Production code was not modified.

The mock suite proves shell ordering and diagnostics, and the real deployment proves the running-API case; the mock results alone do not prove Docker Engine behavior. The full run used an isolated host port, so the production hard-coded port itself was not retested. PostgreSQL access verification concerns only initialization files; migration SQL was exercised through the production image in the full deployment. No AWS test was run, as required.

After both full runs, Docker inventory showed no `preflight-regression-*` containers, volumes, or images. The two pre-existing `pizzahub-deploy-test-02` containers still had their original IDs and the API still occupied port 3000. The Docker probe used `--rm`; the fixture directories were deleted by traps. No global Docker cleanup was executed.

## Results summary

There were **42 counted executed checks: 41 PASS and 1 FAIL; 1 additional check was BLOCKED and 0 were NOT RUN**. The executed checks are 38 permanent-suite assertions (21 PASS and 1 FAIL in `--unit`, 4 PASS in `--docker`, 12 PASS in the full deployment) plus 4 static checks. The full suite's Compose configuration assertion is counted once among its 12 assertions. PORT-3000 is the blocked check. Source review and cleanup inventory are supporting evidence, not additional counted checks.

**Final DEP-DEF-01 verdict: PARTIALLY RESOLVED.** The original missing-init-script failure is now caught before build, including with an existing API and volume. The whitespace-only migration path still violates the prerequisite-before-build requirement.
