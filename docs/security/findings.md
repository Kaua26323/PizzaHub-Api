# Security and deployment findings

Last consolidated: 2026-12-07.

This register is the current source of truth for finding dispositions. It
consolidates application security (T126), database initialization and deployment
findings. Historical reports preserve their original observations, test counts
and conclusions; a historical PASS or FAIL is not a new verification.

## Status definitions

- **Resolved (tested scope):** remediation and supporting evidence exist for the
  stated scope; this is not a claim of production-wide verification.
- **Mitigated:** controls reduce the issue, but residual risk or required
  verification remains.
- **Accepted risk:** a documented residual risk is accepted under explicit
  assumptions.
- **Pending:** implementation or required verification remains outstanding.

## Current register

| ID         | Original severity | Finding                                      | Status                             |
| ---------- | ----------------- | -------------------------------------------- | ---------------------------------- |
| SEC-01     | High              | Stale-role JWT authorization                 | Resolved (tested scope)            |
| SEC-02     | Medium            | Cross-operation refresh revocation race      | Resolved (tested scope)            |
| SEC-03     | Medium            | Unthrottled public authentication work       | Pending                            |
| SEC-04     | Low               | Concurrent product/image mutations           | Resolved (tested scope)            |
| SEC-05     | Informational     | Zod advisory                                 | Resolved (reported advisory)       |
| SEC-06     | Informational     | Token lifetime caps                          | Resolved (tested scope)            |
| DB-01      | High              | Incomplete initialization can become healthy | Resolved (tested scope)            |
| DB-02      | Medium            | Temporary migration-history privileges       | Mitigated                          |
| DB-03      | Medium            | Noninteractive bootstrap behavior            | Resolved (tested scope)            |
| DB-04      | Low               | Access to default PostgreSQL databases       | Resolved (historical tested scope) |
| DB-05      | Low               | Local/loopback PostgreSQL trust              | Accepted risk                      |
| DB-06      | Informational     | Shell script executable modes                | Resolved (tested scope)            |
| DEP-SEC-01 | High              | Database target identity                     | Resolved (tested local scope)      |
| DEP-SEC-02 | Medium            | Maintenance credential isolation             | Resolved (tested local scope)      |
| DEP-DEF-01 | Medium            | Incomplete deployment preflight              | Resolved (tested scope)            |
| DEP-DEF-02 | Medium            | Checkout-local deployment lock               | Resolved (tested scope)            |
| DEP-LIM-01 | Informational     | API readiness                                | Resolved (tested local scope)      |
| DEP-LIM-02 | Informational     | Startup orchestration                        | Pending                            |

## Application security

Evidence and original details: [T126 security review](../reports/t126-security-review.md).

### SEC-01 — Stale-role JWT authorization

Authentication verifies the JWT and checks the current database role through
`UsersRepository.findAuthorizationById`. Missing users and mismatched roles are
rejected; lookup errors fail closed. HTTP and repository regression tests passed
in the T126 follow-up.

Residual boundary: role restoration before token expiry can make a previously
issued matching-role token acceptable again. Requests authenticated before a role
change commits can finish. Logout and session revocation do not immediately
invalidate all previously issued access JWTs. Authorization-version checks are
outside the current policy. The December 6 local post-security performance
recheck passed its measured NFR07 workload; EC2 performance remains unverified.

### SEC-02 — Cross-operation refresh revocation race

Rotation and revocation serialize on the owning user row before session rows.
Logout-current revokes the family; the existing unique active-family constraint
and transaction protect rotation. Controlled repository interleavings in both
orders and different-user independence passed in the T126 follow-up. Forced
HTTP-level interleavings and production execution were not verified there.

### SEC-03 — Unthrottled public authentication work

Login and registration require independent ingress request budgets. Application
validation and bcrypt do not replace abuse controls. Nginx enforcement, trusted
client IP, rejection monitoring, shared-IP behavior and origin isolation must be
implemented and verified before public exposure. See the
[deployment security checklist](deployment-security.md). Missing-user login
work differs from existing-user login; enumeration tradeoffs remain subject to
review, including registration's explicit duplicate response.

### SEC-04 — Concurrent product/image mutations

The final correction uses migration 007 and version-conditional updates and
deletes, rather than only comparing image keys. Clients supply `If-Match` based
on the version read; missing, malformed and stale preconditions are rejected.
Image compensation preserves the winning mutation. Migration, repository,
HTTP and image compensation tests passed in T126. Database and filesystem do
not share a transaction; process crashes can leave orphan images, and separate
edits based on one version conflict. Recovery/reconciliation remains pending.

### SEC-05 — Zod advisory

The T126 follow-up recorded locked Zod 4.6.7 and removal of the reported
GHSA-mrhx-c7xc-m3w5 runtime advisory. This is historical evidence for that
advisory, not a current dependency audit. Development-tree advisories remained
separate; rerun the audit before release.

### SEC-06 — Token lifetime caps

Startup schema enforces positive TTLs with maxima of 900 seconds for access
tokens and 604800 seconds for refresh tokens. T126 records boundary and default
validation tests. Shorter configured lifetimes remain permitted.

## Database initialization

Evidence: [database initialization validation](../reports/2026-11-28-database-initialization-validation.md),
including the 2026-11-29 remediation section.

### DB-01 — Initialization completeness

The completion marker and database healthcheck prevent incomplete fresh
initialization from appearing healthy in tested scenarios. The marker alone
cannot attest privileges or subsequent configuration; the provisioning verifier
is required before application startup.

### DB-02 — Temporary migration-history privileges

The deployment workflow now performs migration, history hardening and runtime
verification before starting the API. Local deployment tests confirm stage completion. ID-10 also verifies rejection
of table and column grants and SQLSTATE 42501 after revocation. The temporary privilege window remains; keep API and public ingress
unavailable until the gates pass. Target identity was verified in the local DEP-SEC-01 regression; controlled
host startup remains tracked under DEP-LIM-02.

### DB-03 — Noninteractive administrator bootstrap

The database validation follow-up records successful interactive bootstrap and
rejection of noninteractive streams before prompts or user writes, without
credential echo. Preserve the interactive-only contract.

### DB-04 — Default database access

The database validation follow-up records denial of migrator/runtime access to
default databases, with intended application access preserved. The December 7
combined local deployment regression passed; EC2 privilege verification remains
pending.

### DB-05 — Local PostgreSQL authentication

Local socket and database-container loopback trust remains an accepted risk
under the single-host assumptions in the
[deployment security checklist](deployment-security.md). Private network SCRAM,
restricted Docker/container access and no published database port are necessary
conditions; reassess if they change.

### DB-06 — Executable initialization scripts

The database follow-up verified executable shell modes both in the filesystem
and Git, and successful fresh initialization. Current preflight also checks
required shell modes and syntax. Preserve executable modes in subsequent commits.

## Deployment findings

Original evidence: [2026-12-01 deployment validation](../reports/2026-12-01-deployment-validation.md).

### DEP-SEC-01 — Database target identity

The deployment script resolves the intended database container address, uses it
for administrative SQL, validates migration/runtime URLs, and verifies current
and session roles, database, server address/port and runtime history privileges.

The 2026-12-06 local security regression (`tests/deployment/security.sh`)
reported 13/13 passing identity and privilege checks (ID-01–ID-13):

- Invalid migrator hostname, database, role, port, URL parameters and password
  were rejected; expected SQL state and stopped API were verified.
- Invalid runtime hostname and role were rejected; expected SQL state and
  stopped API were verified.
- The original verifier rejected a mismatched expected address and unexpected
  table/column grants. Revoked history access returned SQLSTATE 42501.
- The permanent API environment verified the expected target, and a real
  registration persisted in that database.
- Valid configuration restored service availability, applied the probe
  migration and retained business data.

Disposition: resolved within the tested local scope. Verification and subsequent
migration/API operations use separate connections; the test does not establish
protection against concurrent infrastructure changes by a privileged operator.
The mismatched-address check invokes the original verifier directly, rather
than reproducing a live server substitution. AWS validation remains pending.

### DEP-SEC-02 — Maintenance credential isolation

Dedicated maintenance services and explicit per-stage environment configuration
limit credential exposure. The 2026-12-06 local security regression reported
8/8 passing credential checks (CRED-01–CRED-08):

- Effective environment allowlists and expected values matched for `database`,
  `db-admin`, `migrate`, `db-runtime-check` and `api`.
- Rendered Compose service environments matched distinct generated credentials.
- No generated credential canaries or production dotenv file were found in
  the final image filesystem; no generated canaries were found in captured logs.

Disposition: resolved within the tested local scope. The tests use disposable
credentials; the image check covers the final filesystem, not all image layers,
build cache or arbitrary secrets. Log verification covers the collected logs and
known generated values. Authorized Docker operators and host secret-file access
remain trusted boundaries. Repeat these controls on the intended EC2 deployment.

Evidence for both findings: [deployment validation](../testing/deployment-validation.md).
The December 7 post-cleanup real-Docker security regression passed 21/21 and
ShellCheck passed. These remain local findings; EC2 verification is pending.

### DEP-DEF-01 — Deployment preflight

Required files, directories, shell modes and syntax, migration names/content,
Compose configuration and PostgreSQL-user access are checked before build or
maintenance. The original follow-up still recorded PF-14W as failed; the later
whitespace check and supplied regression output show PF-14W passing. Preflight
unit (22/22), real Docker checks (4/4) and running-API preservation (PF-24) passed.
These checks do not prove arbitrary SQL correctness or protect against changes
after preflight. Evidence: [historical preflight report](../reports/2026-12-03-preflight-validation.md)
and `tests/deployment/preflight.sh`, `tests/deployment/full-deployment.sh`.

### DEP-DEF-02 — Deployment lock

A project-scoped host lock under `/run/lock/pizzahub` serializes cooperating
scripts across checkout directories. The supplied locking regression passed
14/14, including contention, independent projects, release and SIGTERM.
Scope: one host, one Docker daemon and authorized deployment account. Direct
Docker commands and distributed deployments are not serialized by this lock.
The volatile lock directory must be provisioned again after a reboot.
Evidence: `tests/deployment/locking.sh`.

### DEP-LIM-01 — API readiness

`/health` is liveness; `/ready` checks database connectivity. Deployment requires
successful readiness inside the expected API container and via the published
host port, with bounded HTTP requests and retry attempts. The pool handles idle
connection errors and configures connection, statement and client query timeouts.
The supplied nine deployment readiness tests passed. Four additional real
Docker assertions passed: API remained running after database stop, health
returned 200, readiness returned 503 within the test's 15-second HTTP limit,
and readiness recovered without API restart. Two pool integration tests passed;
the earlier statement-timeout test took 5,027 ms. Evidence: `tests/deployment/readiness.sh`,
`tests/deployment/full-deployment.sh`, `tests/integration/database/pool.test.ts`.

Readiness is a connectivity check, not an attestation of every permission,
operation or service identity at the host port. No exhaustive network outage or
resource saturation test was supplied. The 2026-12-06 application regression passed 1,082 tests, including both pool
integration checks (statement-timeout test duration: 5,032 ms).

### DEP-LIM-02 — Startup orchestration

The deployment script is a controlled startup path, not an enforcement mechanism
for every direct Docker/Compose invocation. Host startup orchestration, reboot
and daemon failure recovery remain pending. Verify gate ordering, lock directory
provisioning and ingress behavior before relying on unattended startup.

## Release gates and evidence boundary

The December 6 sequence and its initial preflight failures remain historical
evidence in [deployment validation](../testing/deployment-validation.md).
On December 7, a distinct regression passed 1,082 application tests and 86
sequential deployment checks with zero failures. Coverage thresholds, typecheck,
lint, Bash syntax, ShellCheck and Git whitespace checks passed; Prettier and
the production build passed on subsequent recheck. The run covered a dirty
working tree. The verified Git revision, final inventory comparison and
resolved `locking.sh` formatting difference are recorded in the
[T129 audit](../reports/final-scope-audit.md).

The T126 local security review is complete under its listed criteria. SEC-03
and DEP-LIM-02 remain public-release work; EC2 performance and security/runtime
verification also remain pending. Before public exposure, complete the
[deployment security checklist](deployment-security.md), including SEC-03 and
DEP-LIM-02, and verify the accepted-risk assumptions. Public readiness remains
closed. No AWS infrastructure validation is claimed here.
