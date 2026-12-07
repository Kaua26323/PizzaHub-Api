# T129 — Final scope and architecture audit

Status: **architecture audit complete; final committed-content traceability
pending**. This report describes the dirty working tree validated on 2026-12-07,
including pre-existing staged, unstaged and untracked changes. HEAD before the
final commits was verified as `bf397b0089a5b2bebb7889d25c27cd7b8e148769`;
it is not the exact tested commit. Historical reports retain their original
scope and results.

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

| Finding                                | Disposition                                                                              | Evidence and remaining work                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T129-01 — final revision validation    | **Working-tree regression passed; committed-content comparison pending**                 | On December 7, 1,082 application tests and 86 deployment checks passed with zero failures. Coverage, TypeScript, ESLint, Bash syntax and ShellCheck passed. Prettier and the production build passed on recheck. Compare final committed implementation, configuration and tests with the validated tree before closure.                               |
| T129-02 — controller filesystem access | **Owner-accepted temporary architectural exception for private local-volume deployment** | `GetProductImageController` opens and streams a file under the configured permanent directory. The parser removes failed partial uploads, create/update controllers remove remaining successfully parsed temporary files, and `LocalImageStorage` finalizes or compensates stored files. Revisit delivery and cleanup ownership during S3 integration. |
| T129-03 — discarded order actors       | **Owner-accepted narrow trusted-actor contract**                                         | `ADMIN` and `STAFF` have identical order permissions. Authentication verifies JWT claims against the current database role, then sets the actor. An extra role branch in each order use case would reject no valid actor. Keep the actor parameter contract; reconsider if a new role or order-specific permission is introduced.                      |
| T129-04 — Main operational SQL         | **Owner-accepted narrow architectural exception**                                        | Keep `SELECT 1` in `src/main/server.ts` and `src/main/routes.ts`. Main may probe database connectivity for startup and readiness only. Business queries, repositories, transactions and persistence logic remain forbidden there. `src/main/scripts/migrate.ts` may import `pg` solely to compose the migration pool.                                  |
| T129-05 — documentation consistency    | **Corrected in current documentation**                                                   | Removed nonexistent implementation-plan links, corrected `.env.example` production-block description and local versus EC2 identity/credential status, refreshed lock-order descriptions, and narrowed PostgreSQL/SQL boundary wording. Historical reports retain their original observations.                                                          |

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

These results apply to the dirty working tree. For final traceability, capture
the validated tree's implementation, configuration and test file inventory and
content hashes, then compare them after the final commits with the committed
tree. Include staged, unstaged and untracked files in the comparison. Exclude
documentation-only changes from this content equivalence check, but review
their final diff separately. Record the final commit hash and the comparison
result in a later validation record; do not embed a commit's own hash in that
commit. If any relevant content differs, run the checks affected by the change.

## Task closure review

| Task | Disposition                                                                                                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T125 | Complete: the baseline and December 6 post-security local NFR07 recheck are recorded in the [performance baseline](../testing/performance-baseline.md). EC2 performance remains unverified. |
| T126 | Complete for its listed local security-review criteria. Public ingress remediation and EC2 security validation remain separate release work.                                                |
| T127 | Complete under the recorded owner-approved scope: quantitative review and gaps are documented; detailed assertion-level work was deferred.                                                  |
| T128 | Complete: README and linked guides cover the listed setup and operational topics.                                                                                                           |
| T129 | Architecture audit complete; task remains open until final committed-content traceability is established.                                                                                   |
| T130 | Open: final release checkpoint and required final revision decision are pending.                                                                                                            |

## Readiness

**Local validation: PASS** for the December 7 working tree, including the
successful formatting and build rechecks.

**First private EC2 deployment: READY WITH CONDITIONS.** Verify final
committed-content equivalence and prepare the controlled EC2 environment.
Keep the API bound to loopback, PostgreSQL unpublished and public application
ingress closed. Validate host networking, identity, credentials and operation
on EC2 before declaring the deployment successful.

**Public release: NOT READY.** Nginx, HTTPS/TLS, login and registration rate
limits, trusted client IP handling, persistent startup orchestration, S3,
backup and verified restoration, monitoring, and EC2 security/runtime
validation remain. See the [deployment security requirements](../security/deployment-security.md)
and [current findings](../security/findings.md).
