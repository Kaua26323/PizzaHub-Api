# T129 — Final scope and architecture audit

Status: **complete**. The December 7, 2026 local validation ran on a working
tree with staged, unstaged and untracked changes. The final comparison verified
Git revision `21e084eb189cc20daf4f56c0b780db69ddb212a7`, which is the
permanent reference for the validated implementation. One formatting difference
was resolved as described below. Historical reports retain their original scope
and results.

## Confirmed compliance and scope

- Domain and Application remain independent of Presentation and Infrastructure.
  Business SQL and repository implementations reside in Infrastructure.
- The defined user roles are `ADMIN` and `STAFF`. Both can perform every order
  operation in the domain permission table. Order routes require authentication;
  category, product and user administration have differentiated role checks.
- No password-change flow, user deactivation, administrative cross-user session
  revocation, global logout, structured ingredients or cloud storage was added
  to the initial backend scope. The planned S3 integration is not present.
- Main's observed SQL is limited to startup and `/ready` connectivity probes;
  the migration entry point composes a `pg` pool and delegates execution to the
  Infrastructure migration runner.

## T129 finding dispositions

| Finding                                | Disposition                                                                                    | Evidence and remaining work                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T129-01 — final revision validation    | **Complete; committed-content traceability verified with one resolved formatting discrepancy** | The original 354-file inventory has 353 exact matches in the verified revision. The sole difference, `tests/deployment/locking.sh`, contains only whitespace changes; Bash syntax, ShellCheck and all 14 isolated locking cases passed on the committed version. See the comparison record below.                                                      |
| T129-02 — controller filesystem access | **Owner-accepted temporary architectural exception for private local-volume deployment**       | `GetProductImageController` opens and streams a file under the configured permanent directory. The parser removes failed partial uploads, create/update controllers remove remaining successfully parsed temporary files, and `LocalImageStorage` finalizes or compensates stored files. Revisit delivery and cleanup ownership during S3 integration. |
| T129-03 — discarded order actors       | **Owner-accepted narrow trusted-actor contract**                                               | `ADMIN` and `STAFF` have identical order permissions. Authentication verifies JWT claims against the current database role, then sets the actor. An extra role branch in each order use case would reject no valid actor. Keep the actor parameter contract; reconsider if a new role or order-specific permission is introduced.                      |
| T129-04 — Main operational SQL         | **Owner-accepted narrow architectural exception**                                              | Keep `SELECT 1` in `src/main/server.ts` and `src/main/routes.ts`. Main may probe database connectivity for startup and readiness only. Business queries, repositories, transactions and persistence logic remain forbidden there. `src/main/scripts/migrate.ts` may import `pg` solely to compose the migration pool.                                  |
| T129-05 — documentation consistency    | **Corrected in current documentation**                                                         | Removed nonexistent implementation-plan links, corrected `.env.example` production-block description and local versus EC2 identity/credential status, refreshed lock-order descriptions, and narrowed PostgreSQL/SQL boundary wording. Historical reports retain their original observations.                                                          |

### T129-02 limits

The delivery controller validates a generated UUID image key and opens with
`O_NOFOLLOW`; it does not use the `ImageStorage` contract. Parser and controller
cleanup depend on the process reaching their cleanup blocks. PostgreSQL and
the local filesystem do not share a transaction, so a crash can leave an
orphaned new or displaced image. There is no orphan-recovery worker. Local
volume persistence supports the first private deployment, while S3 storage,
delivery design and cleanup responsibilities remain public-release work.

### T129-03 authorization evidence

`AuthenticatedActor.role` is `UserRole`, currently `ADMIN | STAFF`. The domain
permission table grants both roles create, read, update, submit, complete and
cancel order access; the order requirements specify no owner-only rule.
`authenticate` verifies the token, loads the current user's authorization row,
rejects missing users and role mismatches, and creates the request actor from
the database-confirmed role. Every registered order route uses this middleware.
`CreateOrderUseCase` uses `actor.id` for `createdByUserId`; the remaining order
use cases accept but do not branch on the actor. Their existing unit tests
exercise both valid roles across the order workflow, and route/middleware
tests cover authentication. Fabricating a third role or malformed actor would
test a state excluded by the current contract. No application-level role guard
is justified while both valid roles have identical order permissions.

## December 7 local validation event

Vitest 4.1.10 passed 119/119 files and 1,082/1,082 application tests (4 smoke,
444 unit, 342 HTTP, 292 integration) in 119.78 seconds. Coverage met the
configured, enforced minimums: statements 94.95% ≥ 94%, branches 92.20% ≥ 92%,
functions 98.34% ≥ 98%, and lines 94.96% ≥ 94%. All six deployment suites
passed sequentially: preflight unit 22, preflight Docker 4, full deployment 16,
locking 14, readiness 9 and security 21. The combined result is 1,168 passing
application tests and deployment checks with zero failures. TypeScript, ESLint,
Bash syntax and ShellCheck passed. The initial Prettier check failed only on
`docs/testing/coverage-review.md`; after formatting, `npm run format:check` and
`npm run build` passed separately. Both Git whitespace checks passed. See
[deployment validation](../testing/deployment-validation.md) for limits.

These results apply to the dirty working tree. The committed revision was
compared separately below.

## Final committed-revision comparison — December 7, 2026

The original SHA-256 inventory was a temporary local audit artifact. It is not
tracked, distributed with the repository or required for deployment. Its 354
paths exactly match the implementation, configuration, dependency, script and
test inventory in Git revision `21e084eb189cc20daf4f56c0b780db69ddb212a7`;
no path was missing or added within that scope. The remaining tracked files
were documentation and ancillary repository files, reviewed separately.

**353 of the 354 inventoried files matched exactly** in both the committed
revision and working tree. The sole difference was
`tests/deployment/locking.sh`: a whitespace-only line and trailing whitespace
were removed. No executable statement changed. The committed file passed
`bash -n`, ShellCheck 0.9.0 and the isolated locking suite (14 passed, 0 failed).
This resolves T129-01; the comparison does not claim that all 354 files were
byte-identical to the original inventory.

The committed revision also retained executable modes for the deployment and
database initialization scripts. The tracked-file review found no real
environment file, private key, credential file or generated build, coverage or
dependency artifact. The tracked-content marker scan found no private-key,
AWS access-key, GitHub token or live Stripe key marker.

## Task closure review

| Task | Disposition                                                                                                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T125 | Complete: the baseline and December 6 post-security local NFR07 recheck are recorded in the [performance baseline](../testing/performance-baseline.md). EC2 performance remains unverified. |
| T126 | Complete for its listed local security-review criteria. Public ingress remediation and EC2 security validation remain separate release work.                                                |
| T127 | Complete under the recorded owner-approved scope: quantitative review and gaps are documented; detailed assertion-level work was deferred.                                                  |
| T128 | Complete: README and linked guides cover the listed setup and operational topics.                                                                                                           |
| T129 | Complete: architecture audit and final committed-content traceability are recorded, including the resolved `locking.sh` formatting discrepancy.                                             |
| T130 | Open: final release checkpoint and required final revision decision are pending.                                                                                                            |

## Readiness

**Local validation: PASS** for the December 7 working tree, including the
successful formatting and build rechecks.

**First private EC2 deployment: READY WITH CONDITIONS.** Prepare the controlled EC2 environment.
Keep the API bound to loopback, PostgreSQL unpublished and public application
ingress closed. Validate host networking, identity, credentials and operation
on EC2 before declaring the deployment successful.

**Public release: NOT READY.** Nginx, HTTPS/TLS, login and registration rate
limits, trusted client IP handling, persistent startup orchestration, S3,
backup and verified restoration, monitoring, and EC2 security/runtime
validation remain. See the [deployment security requirements](../security/deployment-security.md)
and [current findings](../security/findings.md).
