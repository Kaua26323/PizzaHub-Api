# Deployment Validation

## Scope and verdict

**December 7 local validation: PASS for the tested dirty working tree. Private
EC2 deployment: READY WITH CONDITIONS. Public release: NOT READY.**

On 2026-12-07, the project owner reported a sequential full local regression
after T129 remediation. The verified pre-commit HEAD was
`bf397b0089a5b2bebb7889d25c27cd7b8e148769`; staged, unstaged and untracked
changes were present, so this hash is not the exact tested commit. Final
committed-content comparison remains pending. This summary does not replace the
historical reports or the [finding register](../security/findings.md).

## Test strategy and latest results

| Suite                           | Test source                              | Passed | Failed | Method                                                          |
| ------------------------------- | ---------------------------------------- | -----: | -----: | --------------------------------------------------------------- |
| Preflight unit                  | `tests/deployment/preflight.sh --unit`   |     22 |      0 | Disposable fixtures and Docker mocks                            |
| Preflight Docker                | `tests/deployment/preflight.sh --docker` |      4 |      0 | Real Compose parser and PostgreSQL-user access probe            |
| Full deployment                 | `tests/deployment/full-deployment.sh`    |     16 |      0 | Isolated real Docker project and PostgreSQL                     |
| Locking                         | `tests/deployment/locking.sh`            |     14 |      0 | Real flock and simulated Docker commands                        |
| Readiness                       | `tests/deployment/readiness.sh`          |      9 |      0 | Simulated Docker and curl failures, retries and cleanup         |
| Security                        | `tests/deployment/security.sh`           |     21 |      0 | Isolated real Docker identity, privileges and credential checks |
| **December 7 deployment total** |                                          | **86** |  **0** |                                                                 |

### Application regression and static checks

| Suite                                |    Passed | Failed |
| ------------------------------------ | --------: | -----: |
| Smoke                                |         4 |      0 |
| Unit                                 |       444 |      0 |
| HTTP                                 |       342 |      0 |
| Integration                          |       292 |      0 |
| **Application total**                | **1,082** |  **0** |
| **Application and deployment total** | **1,168** |  **0** |

Vitest 4.1.10 passed 119/119 files and 1,082/1,082 tests in 119.78 seconds.
The two pool integration tests are included in the 292 integration passes;
do not count them again. Coverage met the configured minimums: statements
94.95% ≥ 94%, branches 92.20% ≥ 92%, functions 98.34% ≥ 98% and lines
94.96% ≥ 94%. `vitest.config.ts` sets these thresholds and the coverage script
invokes `vitest run --coverage`, so they are enforced by the current command.
TypeScript, ESLint, Bash syntax, ShellCheck and both Git whitespace checks
passed. The first Prettier check failed solely on formatting in
`docs/testing/coverage-review.md`, which was corrected. The subsequently run
`npm run format:check` and `npm run build` passed. No full regression was
repeated for these documentation changes.

### Environmental failure and test-harness isolation

The first 2026-12-06 deployment run reported 18 preflight unit passes and four
failures (PF-01, PF-16, PF-22 and PF-25). `/run/lock/pizzahub` was absent.
After the operator provisioned it with mode 700 and correct ownership, all five
existing deployment modes passed sequentially (65/65). The security suite later
passed 21/21 separately. These are successful rerun counts, not a claim that the
initial attempt had no failures.

Subsequent harness changes make preflight and full-deployment fixtures use a
private temporary lock directory, without changing production locking. The
December 7 sequential run verified the updated harnesses with real Docker and
the corrected security script with ShellCheck. Do not remove the production
lock directory merely to test isolation.

## Confirmed local behavior

### Preflight and locking

- Missing, empty or whitespace-only required inputs, invalid initialization modes or syntax, malformed Compose configuration and inaccessible initialization files are rejected in the tested scenarios before build/maintenance.
- `PF-14W`, which failed in the historical preflight report, now passes.
- Failed preflight preserves the running API, database container, endpoint availability and stored data in the real Docker regression.
- Deployments using the same project lock are serialized across checkouts on the same host; separate project names acquire independent locks. The locking suite exercises release after success, failure and SIGTERM with mocked Docker operations.

### Deployment lifecycle and readiness

The real Docker run exercised initial deployment, repeated deployment, migration-history hardening, runtime connection verification, persistence and recovery from failed preflight. Both `/health` and `/ready` returned HTTP 200 on successful deployment.

The readiness mock suite (`RDY-01`–`RDY-09`) covers success, missing or ambiguous API containers, failed internal and host probes, rejection of a host-only success when the internal probe fails, retries, cleanup on exhaustion and curl returning HTTP 200 with a nonzero exit status. These checks do not prove that every possible host responder or database target mismatch is excluded.

### Real PostgreSQL outage and recovery

The full deployment test stops only the disposable PostgreSQL service, checks both endpoints and starts the same database service again.

| ID         | Observed result                                                 | Status |
| ---------- | --------------------------------------------------------------- | ------ |
| RDY-INT-01 | API remained running after database shutdown                    | PASS   |
| RDY-INT-02 | `/health` returned HTTP 200 during outage                       | PASS   |
| RDY-INT-03 | `/ready` returned HTTP 503 within the 15-second HTTP test limit | PASS   |
| RDY-INT-04 | `/ready` recovered to HTTP 200 without restarting the API       | PASS   |

The test compares API container ID, running state, start time and restart count before and after the interruption. This supports recovery from a controlled database stop/start, not all network failures, overloads or crash scenarios.

### Database pool and endpoint semantics

The previously reviewed pool configuration uses `connectionTimeoutMillis: 5000`,
`idleTimeoutMillis: 30000`, `statement_timeout: 5000`, `query_timeout: 6000`,
and an idle-pool error listener. The latest statement cancellation and controlled
database outage checks passed, as did the full application regression. The exact
current pool size has not been reconfirmed from the final source; consult the
application configuration for effective limits. Workload-specific tuning remains
pending. Statement cancellation does not independently verify every client or
connection timeout.

`/health` is liveness; `/ready` additionally tests database connectivity. The deploy script probes the selected API container and then the published loopback port. A successful `SELECT 1` is not proof of every schema/privilege invariant or business operation. The HTTP probe timeouts (2.5 seconds internally and 3 seconds on the host) are shorter than the pool timeouts; a probe may fail before receiving a 503. The deployment retry count bounds the number of attempts, not the total execution time of every Docker operation.

## Security regression (2026-12-06)

### DEP-SEC-01 — Database target identity

| IDs                              | Observed result                                                                                                                | Status |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------ |
| ID-01                            | Valid deployment; health and readiness returned 200                                                                            | PASS   |
| ID-02, ID-04, ID-05, ID-07–ID-09 | Invalid migrator host, database, role, port, URL parameters and password rejected; expected SQL state and stopped API verified | PASS   |
| ID-03, ID-06                     | Invalid runtime host and role rejected; expected SQL state and stopped API verified                                            | PASS   |
| ID-10                            | Table/column grants rejected; revoked access returned SQLSTATE 42501                                                           | PASS   |
| ID-11                            | Original verifier rejected mismatched expected address                                                                         | PASS   |
| ID-12                            | Permanent API environment verified expected database; registration persisted there                                             | PASS   |
| ID-13                            | Valid configuration restored; probe migration and business data retained                                                       | PASS   |

Total: 13/13. The probe migration is confined to the disposable fixture. Migrator
failure and runtime failure occur at different gates; runtime rejection does not
imply previously completed migrations were rolled back. ID-11 exercises the
verifier directly, not a live replacement of the database server. Separate
verification and operational connections retain a trusted-infrastructure
assumption.

### DEP-SEC-02 — Credential isolation

| IDs             | Observed result                                                                      | Status |
| --------------- | ------------------------------------------------------------------------------------ | ------ |
| CRED-01–CRED-05 | Effective environments and values matched allowlists for all five services           | PASS   |
| CRED-06         | No generated credential canaries or production dotenv file in final image filesystem | PASS   |
| CRED-07         | No generated credential canaries in captured logs                                    | PASS   |
| CRED-08         | Rendered service values matched distinct expected credentials                        | PASS   |

Total: 8/8. The image test does not inspect every image layer or build cache;
the log test covers collected logs and generated canaries, not arbitrary secret
material. Both findings are resolved in the tested local scope. See the
[finding register](../security/findings.md) for residual boundaries.

## Remaining verification

- Compare the final committed implementation, configuration and tests against
  the December 7 validated working tree, including previously untracked files.
  Record the resulting commit hash and equivalence; rerun affected checks if
  relevant content changed. Keep T129 traceability pending until then.
- Complete the T130 release checkpoint after final traceability.
- Keep the startup orchestration requirement (DEP-LIM-02) open until host/daemon restart behavior and controlled startup have been validated.
- Verify performance on EC2 before public release; the December 6 local
  post-security recheck passed for its measured workload against the
  [baseline](performance-baseline.md).
- Prepare and validate controlled EC2 networking, credentials and runtime
  behavior for the first private deployment, keeping API loopback-only,
  PostgreSQL unpublished and public application ingress closed.
- Validate Nginx/TLS, rate limiting and trusted client IPs, browser behavior,
  S3, backup/restore and monitoring before public release.

Accepted residual risks, including local PostgreSQL trust and the temporary migration-history privilege window, are maintained in the [finding register](../security/findings.md) and [deployment security checklist](../security/deployment-security.md). Historical blocked and unexecuted checks are not automatically closed by the latest regression.

## Reproduction and historical evidence

See the [testing guide](README.md) for commands, isolation requirements and static checks. The reports below preserve their original verdicts and counts:

- [2026-11-28/29 database initialization validation](../reports/2026-11-28-database-initialization-validation.md)
- [2026-12-01 deployment validation](../reports/2026-12-01-deployment-validation.md)
- [2026-12-03 preflight validation](../reports/2026-12-03-preflight-validation.md)

The December 7 event above is separate from these historical records.
