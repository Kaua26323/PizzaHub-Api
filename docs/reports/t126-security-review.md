> **Historical report:** This document records the T126 security
> review and its remediation history.
>
> For current finding dispositions, see
> [Security and deployment findings](../security/findings.md).

# T126 — Security Review

## 1. Objective

Audit the existing PizzaHub API controls for authentication, authorization, SQL, uploads, path handling, logging, secrets, dependencies, and configuration.
The original Phase 1 audit recorded findings and recommendations. This report documents remediation and verification for SEC-01, SEC-02, SEC-04, SEC-05, and SEC-06, along with the pending SEC-03 deployment control and residual risks.

## 2. Scope and Methodology

Reviewed T126 and its completed dependencies T119/T124 in `docs/tasks.md`; FR01–FR26, BR01, NFR03–NFR06, NFR08, NFR11 in `docs/requirements.md`; the architecture and ADR-001–ADR-005; and `docs/testing/api-acceptance.md`, `docker-smoke.md`, `bootstrap-smoke.md`, and `performance-baseline.md`.
Inspected route registration, middleware, controllers, use cases, adapters, repositories, migrations, error handling, scripts, environment schema, Docker files, package manifests, and relevant unit/HTTP/integration tests.
Traced user input to SQL and filesystem operations, and reviewed PostgreSQL transaction and lock scopes.

Executed read-only TypeScript, lint, unit-test, dependency-advisory, and dependency-version checks.
No HTTP or database integration suite was run in the original Phase 1 audit: its setup migrates and truncates a database, and a dedicated disposable database had not been established for that run.
Existing T124 results and test source were evidence of previous runs at that stage. No production credentials or environment-file contents were read. SEC-02's subsequent controlled PostgreSQL tests and results are recorded below.

## 3. Security Controls Review

### 3.1 Authentication and sessions — PARTIAL

`RegisterUserUseCase` forces `STAFF` and hashes passwords; login compares bcrypt hashes with work factor 12. The production adapters issue 32 random bytes as a base64url refresh token, store only its SHA-256 hash, and issue JWTs with a default 15-minute lifetime. `JwtAccessTokenProvider` pins HS256 and validates `typ`, issuer, audience, subject, issued-at, expiry, JTI, and the role allowlist. The environment requires a signing secret of at least 32 characters. Refresh records preserve the original absolute expiry, and the cookie's `Max-Age` is reduced on rotation. The cookie is `HttpOnly`, `SameSite=Strict`, `Path=/`, has no `Domain`, and gains `Secure` and a `__Host-` name in production. Cookie-authenticated refresh/logout require the custom CSRF header and reject an untrusted `Origin`; exact-origin credentialed CORS blocks an untrusted browser preflight. Native clients may omit `Origin` by design. Logout and logout-all revoke refresh sessions; role changes update the role and revoke sessions in one transaction.

The presented refresh row is locked with `FOR UPDATE`, and revoke-plus-insert is atomic. The partial unique index permits only one active row per family. Thus two rotations of the **same** token cannot both succeed; the existing database test verifies this and the second request causes family revocation. Rotation and session revocation now serialize on the owning user row; see SEC-02. Authenticated requests now check the JWT role against the current database role, but do not check access-token session state; see SEC-01. Public authentication routes have no application-level throttling; see SEC-03. The configurable token lifetimes default to their enforced maxima of 15 minutes for access tokens and 7 days for refresh sessions (SEC-06).

Evidence:
`src/application/use-cases/identity/`,
`src/infrastructure/authentication/`,
`src/infrastructure/cryptography/`,
`src/infrastructure/database/postgres/repositories/postgres-auth-sessions-repository.ts`,
`postgres-users-repository.ts`,
`database/migrations/002_create_auth_sessions.sql`,
`src/presentation/http/validation/identity/refresh-token-transport.ts`,
`src/presentation/http/middlewares/require-csrf.ts`,
`browser-security.ts`.
Tests:
`tests/unit/application/identity/`,
`tests/integration/adapters/{bcrypt-password-hasher,jwt-access-token-provider,node-refresh-token-generator,node-refresh-token-hasher}.test.ts`,
`tests/integration/database/repositories/postgres-auth-sessions-repository.test.ts`,
`tests/http/middlewares/{identity-flow,require-csrf,browser-security}.test.ts`.
Existing tests cover same-token concurrency, ordinary reuse, expiration, cookie flags, invalid claims, and sequential revocation; the SEC-02 race tests are described below. SEC-01's stale-role regression tests are described below.

### 3.2 Authorization — PARTIAL

All registered private routes in `identity-routes.ts`, `categories-routes.ts`, `product-routes.ts`, `order-routes.ts`, and `image-router.ts` use Bearer authentication. User, category, and product administration routes also require `ADMIN` in middleware; their protected use cases check `actor.role` again. Registration's strict schema rejects a client-supplied role, and the use case forces `STAFF`. Role-change input accepts only `ADMIN`/`STAFF`, rejects self-change, and uses the authenticated actor. Order creation takes `createdByUserId` from that actor; order read/write routes are available to both roles by requirement, with no owner restriction specified. IDs are validated as UUIDs in controllers and passed as SQL values.

Evidence: route files above; `src/application/use-cases/{identity,catalog,orders}/`; `src/presentation/http/validation/identity/`; `tests/http/routes/`, `tests/http/middlewares/identity-flow.test.ts`, `tests/unit/application/{identity,catalog}/`, and the T124 acceptance matrix. A signed token with an outdated role now fails authentication after database demotion (SEC-01). No inconsistent current-route role gate or payload role escalation was found.

### 3.3 SQL and transactions — PARTIAL

Repository values flow through PostgreSQL `$n` parameters. Product/category/order filters and ID values are bound; ordering and table names in production queries are static. The migrations runner reads local, pattern-constrained SQL files and binds migration filenames; it does not interpolate HTTP input into SQL. Some integration fixtures compose SQL with locally generated identifiers, which is test-only controlled composition, not a production injection path. No concrete untrusted-input-to-SQL interpolation was found. Unknown database errors map to a generic 500 response.

Session rotation, role change, and session revocation use transactions and a common per-user lock order (SEC-02); order aggregate updates use transaction/row locking. The API pool uses the configured `DATABASE_URL`; the project does not enforce a distinct least-privilege runtime database role. Local Compose defaults to the PostgreSQL owner/superuser pattern, so production privilege separation is **NOT VERIFIED**, not a confirmed production misconfiguration.

Evidence: `src/infrastructure/database/postgres/{connection,repositories,migrations}/`, `database/migrations/`, `scripts/migrate.ts`, and repository integration tests.

### 3.4 File uploads — PARTIAL

The parser accepts only JPEG, PNG, and WebP MIME types and checks their leading signatures. It counts actual streamed bytes, permits exactly 5,242,880 image bytes, caps the full multipart body at image limit plus 128 KiB, limits text fields/parts, rejects duplicate fields and a second file, and uses UUID temporary names with exclusive `wx` creation. Request and file pipelines settle before partial-file cleanup. Controllers clean temporary files after validation or use-case failure. Storage finalization generates a new UUID key and atomically renames the temporary file; use cases compensate after database failure and remove old images after successful replacement. Authentication and ADMIN middleware run before multipart parsing; use cases also authorize before storage finalization.

Signature checks intentionally validate only the first 3/8/12 bytes, not complete image integrity; the stated ADR requires signature validation, so this is a residual content-quality risk rather than a bypass of that requirement. Product updates and deletions now condition their SQL mutation on the image key previously read (SEC-04). Stale operations report a conflict or missing product, and failed replacements remove their newly finalized image. Filesystem and database operations are not one transaction, so process termination between rename and DB write or between DB commit and displaced-image deletion can still leave an orphan; no reconciliation job is present. Tests cover 5 MiB minus one, exact 5 MiB, over limit, wrong MIME/signature, malformed/truncated input, disconnect cleanup, injected DB failures, and controlled overlapping product mutations. Stream write errors and process termination between filesystem and DB operations remain untested.

Evidence: `src/presentation/http/parsers/busboy-multipart-parse.ts`, product controllers, `src/application/use-cases/catalog/{create,update,delete}-product.ts`, `src/infrastructure/storage/local-image-storage.ts`; `tests/http/parsers/busboy-multipart-parser.test.ts`, `tests/integration/http/catalog/uploads/`, and `tests/unit/application/catalog/`.

### 3.5 Path handling — PASS for the HTTP-controlled path

The request URL parser rejects dot segments and malformed encoding. Image delivery accepts only a version-4 UUID plus `.png`, `.jpg`, or `.webp`; encoded separators and absolute paths fail this check. It opens with `O_NOFOLLOW` and verifies a regular file before streaming. The upload parser ignores the client filename; storage uses server-generated keys and `basename` checks for internal delete/finalize calls. Tests exercise invalid keys, dot segments, unsafe storage keys, and a final-component symlink. Parent-directory symlinks or malicious local replacement of configured directories were not tested; these require local filesystem control, not merely an HTTP request.

Evidence: `src/presentation/http/request/request-context.ts`, `src/presentation/http/controllers/catalog/get-product-image-controller.ts`, `src/infrastructure/storage/local-image-storage.ts`; `tests/http/request/request-context.test.ts`, `tests/http/controllers/catalog/get-product-image-controller.test.ts`, `tests/integration/adapters/local-image-storage.test.ts`.

### 3.6 Logging and secrets — PASS for inspected paths

Identity success responses expose an access token as required but no refresh token in JSON; refresh tokens appear only in `Set-Cookie`. User responses omit password hashes. Common authentication failures use generic messages, and unexpected HTTP/SQL errors map to generic 500 bodies without stack traces. Normal request handling does not log request bodies, Authorization headers, cookies, passwords, hashes, or JWT secrets. The bootstrap script suppresses password echo and uses generic output for unexpected errors. `.gitignore` and `.dockerignore` exclude `.env.*` except the example; `git ls-files` shows only `.env.example` tracked. The server logs startup/shutdown exceptions and secondary error-handler failures; no secret-bearing data flow to those logs was found, but arbitrary underlying error messages cannot be proven secret-free for every external driver failure.

Evidence: `src/presentation/http/errors/`, identity DTO/controllers, `src/main/server.ts`, `src/main/scripts/bootstrap-admin.ts`, `.gitignore`, `.dockerignore`, `docs/testing/bootstrap-smoke.md`, and error/identity HTTP tests. No actual secret values were copied into this report.

### 3.7 Dependencies and configuration — PARTIAL

`package.json` uses bcrypt, jose, busboy, pg, and Zod. Zod was updated from installed/locked 4.4.3 to 4.6.7 (SEC-05); `npm audit --omit=dev` now reports zero runtime advisories. The application request and environment Zod schemas use objects/scalars, not array schemas, and JSON bodies are capped at 64 KiB, so the reported array-validation exploit was not demonstrated before the update. The separate full audit reports 16 development-tree findings (12 moderate, 4 high); these were not changed as part of the scoped Zod remediation. Environment validation checks key fields, secret length, upload maximum, and URLs. The production Docker image runs as `node`; Compose mounts uploads and PostgreSQL data. The API sets exact-origin CORS but no explicit `X-Content-Type-Options` or HSTS header; TLS/proxy behavior and production database privileges were not verified. Do not infer a deployed weakness from the local Compose configuration.

Evidence: `package.json`, `package-lock.json`, `src/infrastructure/config/env-schema.ts`, `src/main/routes.ts`, `src/presentation/http/middlewares/browser-security.ts`, `Dockerfile`, Compose files, and dependency-check output.

## 4. Findings and Recommendations

| ID     | Severity      | Status                                  | Finding                                          |
| ------ | ------------- | --------------------------------------- | ------------------------------------------------ |
| SEC-01 | High          | Resolved                                | Stale ADMIN JWT authorization after demotion.    |
| SEC-02 | Medium        | Resolved                                | Refresh successor revocation race.               |
| SEC-03 | Medium        | Pending deployment implementation       | Public auth routes need ingress rate limits.     |
| SEC-04 | Low           | Resolved for concurrent image mutations | Conditional image mutations and compensation.    |
| SEC-05 | Informational | Resolved                                | Zod 4.6.7 removes the runtime advisory.          |
| SEC-06 | Informational | Resolved                                | Startup validation enforces token lifetime caps. |

### SEC-01 — Stale ADMIN access after demotion

- **Status: Resolved for the current-role authorization policy. Original mechanism:** A valid ADMIN JWT embedded its issuance-time role. Demotion committed the new database role and refresh-session revocation, but `authenticate` copied the old JWT role into the request actor. `authorizeRole` and protected use cases trusted that actor for the remaining token lifetime.
- **Correction:** `authenticate` first verifies the JWT with the unchanged provider, then calls `UsersRepository.findAuthorizationById` using its validated subject. The PostgreSQL query selects only `id, role` by primary key. A missing user or role mismatch returns the existing generic `INVALID_ACCESS_TOKEN` 401 response. Database lookup failures propagate to the existing generic `INTERNAL_ERROR` 500 response; the actor is never set. Matching requests receive an actor built from the database-confirmed role. Public routes do not perform this lookup, and role authorization does not repeat it. JWT claims, TTL, refresh rotation, transactional role-change revocation, and SEC-02 locking are unchanged.
- **Regression evidence:** HTTP tests verify a cryptographically valid old ADMIN token is rejected after demotion and a new STAFF token can access STAFF routes but receives 403 on ADMIN routes. Promotion rejects the old STAFF token and accepts a new ADMIN token. Middleware tests cover matching ADMIN and STAFF roles, missing users, role mismatches, database failure, and JWT rejection before lookup. Repository tests verify the minimal query returns the committed role and null for a missing ID. The existing missing-profile HTTP assertion now expects rejection at authentication.
- **Role-restoration limitation:** This check verifies the user's current PostgreSQL role, not the JWT's issuance generation. If an ADMIN token is issued, the user is demoted to STAFF, and then restored to ADMIN before that token expires, the original token may be accepted again because its role matches the database role. A role change still revokes previously issued refresh sessions, and the JWT's expiration bounds the original access token's lifetime. The current policy does not permanently invalidate every previously issued JWT after a role change. A token-version or authorization-version mechanism could provide that guarantee if it becomes a requirement; it is intentionally outside this review's implementation scope.
- **Verification:** The test configuration was checked as `NODE_ENV=test`, `localhost:5433/pizzahub_api_test`; setup also requires an `_test` database name. Focused HTTP: 7 files, 99 tests passed before the final invalid-JWT regression; its focused rerun passed 17 tests. User repository and SEC-02 concurrency integration: 3 files, 41 tests passed. Final full HTTP: 46 files, 339 tests passed. Full integration: 29 files, 265 tests passed. Unit: 40 files, 439 tests passed. Typecheck and ESLint passed. The full integration run initially exposed catalog fixtures whose signed tokens had no persisted user; the fixture now inserts matching ADMIN and STAFF users, and the rerun passed.
- **Performance and boundary:** Each authenticated request adds one uncached, primary-key PostgreSQL read. When the remaining T126 security issues are addressed, reuse the T125 benchmark methodology to measure authenticated endpoint latency and throughput after the security changes. Compare with the recorded T125 baseline where configuration and workloads are comparable, focusing on P95 and NFR07. Record the environment, concurrency, duration, and relevant configuration; account for the extra PostgreSQL read without attributing any change solely to SEC-01 without evidence. This verification is pending; no benchmark was run for this follow-up. New authorization checks after a role change commits observe the current role and reject stale-role tokens. A request that passed authentication before commit can finish. This check does not revoke access tokens after logout-all, password changes, or other session events unless the user's role also changes.

### SEC-02 — Cross-operation refresh revocation race

- **Status: Resolved.** The original rotation locked only the presented session row. Under PostgreSQL `READ COMMITTED`, an uncoordinated `UPDATE ... WHERE revoked_at IS NULL` could begin while rotation held that row, wait for rotation to revoke it and insert a successor, then skip the old row without seeing the successor in its original statement snapshot. A controlled SQL reproduction demonstrated this behavior; the uncoordinated SQL test was removed because it did not exercise the corrected repositories and contained contradictory final assertions.
- **Correction:** `rotate()` reads the token's owner as a lookup hint, locks that user's row with `FOR UPDATE`, then re-reads and validates the session with `FOR UPDATE`. It checks expiry and revocation after any wait, and revokes the active family on reuse. Logout-all, logout-current, and family revocation take the same user lock before changing session rows. Role change acquires its user row lock through `UPDATE users` before revoking sessions. The order is always user row, then session rows. Logout-current now revokes the presented token's family, so a successor committed during a concurrent refresh cannot survive a successful logout. The logout-all transaction is awaited before returning. Different users lock different user rows.
- **Invariants and evidence:** Rotation still revokes the old token and inserts one successor in one transaction, preserving its original `expires_at`; the partial unique index allows only one active row per family. Repository tests force rotation first against logout-all, role change, reuse detection, family revocation, and logout-current, and verify no active successor remains. Reverse-order tests force logout-all, role change, family revocation, and logout-current to hold the user lock first; rotation waits, re-reads the revoked state, returns `revoked`, and inserts no successor. The existing concurrent same-token test still expects one `rotated`, one `reuse-detected`, and no active family member. A separate-user test confirms an independent rotation completes while another user's session row is held. Lock waits are confirmed with `pg_stat_activity` and `pg_blocking_pids`.
- **Verification:** The connection was checked as `NODE_ENV=test`, `localhost:5433/pizzahub_api_test`; the integration setup also refuses database names without the `_test` suffix. Final repository run: 3 files, 39 tests passed. Full integration: 29 files, 263 tests passed. HTTP: 46 files, 331 tests passed. Unit: 40 files, 439 tests passed. Typecheck and ESLint passed. No HTTP-level forced concurrency interleaving or production deployment was tested. SEC-01's already issued access-token behavior remains a separate finding.

### SEC-03 — Unthrottled public authentication work

- **Status: Pending deployment implementation and verification.** The strategy is to enforce rate limits at the deployment ingress, before requests reach Node.js. AWS EC2 with Nginx has since been selected in ADR-006, but no production limits have been configured or verified, and the API is not currently known to be rate-limited. Configure and verify this control before exposing the API publicly. The deployment requirements and open decisions are in [`docs/security/deployment-security.md`](../security/deployment-security.md).
- **Locations / requirement:** `src/presentation/http/routes/identity-routes.ts:47-48`, `src/application/use-cases/identity/{authenticate-user,register-user}.ts`, `src/main/server.ts:20-34`; NFR03–NFR05, authentication abuse resistance.
- **Mechanism and conditions:** The public login and registration endpoints have no per-source, per-account, or global request budget in the application. An Internet-facing deployment without an upstream limiter permits repeated guesses and repeated bcrypt/registration work. Login distinguishes valid and invalid credentials correctly by response; it does not perform a dummy bcrypt comparison for an unknown email, so timing may reveal account existence under low-noise conditions. Registration already returns an explicit duplicate-email conflict, so it also reveals existence by design.
- **Impact / mitigation:** Online password guessing, account creation spam, and CPU/database resource consumption are possible. Password minimum length, bcrypt work factor 12, JSON size limits, and generic login error text reduce some impact; upstream gateway controls were not verified.
- **Deployment decision:** Use a trusted reverse proxy, API gateway, CDN, or equivalent ingress layer to apply separate login and registration policies as appropriate, returning HTTP 429 when a budget is exceeded. The control must handle bursts without permitting sustained abuse, use trustworthy client identity, prevent direct origin bypass, allow for legitimate shared-IP users, and provide rejection visibility and post-change verification. Exact settings remain open. Consider equalizing missing-user login timing only if enumeration remains a concern after accounting for registration's explicit duplicate response.
- **Tests / confidence:** Existing tests cover invalid credentials and duplicate registration, but no abuse budget. **High confidence** that no application limiter exists; external deployment controls are **not verified**.

### SEC-04 — Concurrent image replacement and deletion

- **Status: Resolved for stale product mutations.** The original unconditional full-row writes permitted concurrent image replacements to overwrite each other or an update after deletion to report success. The first SEC-04 fix guarded writes with `expectedImageKey`; this protected image changes, but edits to name, price, description, category, or status leave the image key unchanged. Two clients could therefore overwrite each other's non-image changes.
- **Correction:** Migration `007_add_product_version.sql` adds a positive `INTEGER` version, initially 1 for existing and new rows. The Application repository returns a `VersionedProduct` wrapper; the Domain `Product` remains free of persistence concurrency metadata. Every actual update uses one atomic PostgreSQL `UPDATE ... SET version = version + 1 WHERE id = ... AND version = ... RETURNING version`. Deletion uses `DELETE ... WHERE id = ... AND version = ...`. A stale condition changes no row. Use cases distinguish a deleted product (404) from a still-existing product at another version (`PRODUCT_CONFLICT`). No automatic retry or row lock is used.
- **Client contract:** `GET /products` includes `version` for each product. ADMIN clients send the version originally read as `If-Match: "product-vN"` on product PATCH, status PATCH, and DELETE, including multipart image replacement. The strong ETag uses a positive decimal `N`; missing `If-Match` returns 428 `PRECONDITION_REQUIRED`, malformed or weak tags return 400 `VALIDATION_ERROR`, and a stale tag returns 412 `PRODUCT_CONFLICT`. Order-history deletion remains 409. Reading the version again just before a write would defeat stale-client protection, so the caller supplies it.
- **Filesystem sequence:** Image replacement validates and finalizes the temporary file, conditionally changes the database row, and only then removes the displaced image. On a rejected write, it removes only the new image; the multipart controller also removes any remaining temporary upload. Deletion removes the image only after the version-conditional row deletion succeeds. Different products do not share a version or lock. A cleanup failure still surfaces without undoing a committed database change.
- **Limitations:** PostgreSQL and the filesystem do not share an atomic transaction. A crash after finalization but before the database update can orphan the new file; a crash after commit but before cleanup can orphan the displaced file. No orphan-recovery worker exists. Full-row writes remain, so independent edits to different fields based on the same version conflict and one client must explicitly re-read and reapply its change. A status request that already matches current state still consumes its expected version to enforce the same precondition.
- **Verification:** The migration test applies `007` to a populated isolated schema and checks the default for new rows. Repository and HTTP tests exercise concurrent same-version edits, stale status and deletion, image compensation, malformed and missing preconditions, and separate products. The test target was verified as `NODE_ENV=test` on `localhost/pizzahub_api_test`; the setup rejects names without `_test`. Final runs: unit 40 files/444 tests, HTTP 46 files/342 tests, integration 31 files/290 tests. Typecheck, ESLint, and Prettier checks passed.

### SEC-05 — Zod advisory with no identified reachable array schema

- **Status: Resolved.** Installed and locked `zod@4.4.3` was affected by [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), whose patched range starts at 4.6.6. Only Zod was updated: `package.json` now requests `^4.6.7`, and the lockfile and `npm ls zod` resolve 4.6.7. The reported Zod advisory no longer applies to the installed runtime dependency.
- **Exposure review:** All application request and environment Zod schemas were inspected; none defines an array/collection schema. JSON bodies are capped at 64 KiB. No memory-exhaustion proof of concept or unrelated schema restriction was added.
- **Verification:** Typecheck, ESLint, full unit/integration/HTTP suites, and `npm audit --omit=dev` passed; the runtime audit reports zero findings. The separate full `npm audit --json` exits 1 with 16 development-tree findings (12 moderate, 4 high), including ESLint/Vitest/Vite transitive paths. These remain outside the Zod-only dependency change; the entire dependency tree is not claimed advisory-free.

### SEC-06 — Configurable token lifetime limits

- **Status:** Resolved. The original schema accepted positive integer TTLs above the lifetimes documented in ADR-002, increasing the potential exposure of a stolen token or compromised session.
- **Correction:** `src/infrastructure/config/env-schema.ts` validates both TTLs as positive integers at startup. `ACCESS_TOKEN_TTL_SECONDS` has a maximum of 900 seconds (15 minutes), and `REFRESH_TOKEN_TTL_SECONDS` has a maximum of 604,800 seconds (7 days). The defaults still equal those maxima. Deployments can configure shorter lifetimes through either variable. This enforces the limits documented in ADR-002 and the architecture and supports the short-lived access tokens required by FR03 and BR19.
- **Verification:** `tests/unit/config/environment.spec.ts` accepts both maxima, applies them when the variables are unset, and accepts a shorter refresh TTL. It rejects 901 seconds for access tokens and 604,801 seconds for refresh tokens, as well as the tested zero access TTL and negative refresh TTL. `npm run test:unit -- tests/unit/config/environment.spec.ts` passed all 18 tests in the final documentation review.

## 5. Phase 1 Verification Results

| Check                                   | Result                                                                                                           |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`                     | PASS                                                                                                             |
| `npm run lint`                          | PASS                                                                                                             |
| `npm run test:unit`                     | PASS: 40 files, 439 tests                                                                                        |
| `npm audit --offline --omit=dev --json` | Reported zero; cache result was stale/incomplete and is superseded below.                                        |
| `npm audit --omit=dev --json`           | Exit 1: one high advisory, Zod GHSA-mrhx-c7xc-m3w5; no other production advisories returned.                     |
| `npm ls zod --depth=0`                  | Installed 4.4.3.                                                                                                 |
| `npm outdated --offline --json`         | ENOTCACHED; could not determine latest versions offline.                                                         |
| `npm outdated --json`                   | Newer compatible `jose`, `pg`, and `zod` available, among development packages; no automatic upgrade.            |
| HTTP/integration suites                 | NOT RUN in this audit: their setup migrates/truncates a database; T124's previous passing results were reviewed. |
| Credential tracking                     | `git ls-files '.env*'` lists only `.env.example`; runtime `.env.*` names are ignored.                            |

Inspected representative authentication/authorization unit and HTTP tests, JWT/crypto/storage adapter tests, session/user repository integration tests, multipart and image-delivery tests, upload compensation/interruption tests, and the T124 acceptance matrix. No test was changed. Some read-only shell commands initially failed because the local sandbox could not initialize; they were retried through the approved escalation path. No command mutated application data.

## 6. T126 Follow-up Verification

The database configuration was checked before migration/truncation tests: `NODE_ENV=test`, `localhost:5433/pizzahub_api_test`. The test setup also rejects database names without the `_test` suffix. Integration and HTTP suites were run sequentially. Race tests used their own temporary image directories.

| Check                                                              | Result                                                                                                                  |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| SEC-04 pre-fix race reproduction                                   | 1 file, 3 tests failed as expected: stale replacement, update after deletion, and stale deletion each returned success. |
| Product repository and corrected race tests                        | PASS: 2 files, 28 tests.                                                                                                |
| Product image/status and environment unit tests                    | PASS: 4 files, 40 tests.                                                                                                |
| Product update/delete, upload, and local storage integration tests | PASS: 7 files, 37 tests.                                                                                                |
| Full unit suite                                                    | PASS: 40 files, 439 tests.                                                                                              |
| Full integration suite                                             | PASS: 30 files, 272 tests.                                                                                              |
| Full HTTP suite                                                    | PASS: 46 files, 341 tests.                                                                                              |
| `npm run typecheck` and `npm run lint`                             | PASS.                                                                                                                   |
| `npm run format:check` and `git diff --check`                      | PASS.                                                                                                                   |
| `npm ls zod`                                                       | PASS: 4.6.7 installed.                                                                                                  |
| `npm audit --omit=dev`                                             | PASS: zero runtime findings.                                                                                            |
| Full `npm audit --json`                                            | Exit 1: 16 development-tree findings, 12 moderate and 4 high; separate from SEC-05.                                     |

## 7. Conclusion

The API has strong baseline controls: password hashing, fixed-algorithm JWT verification, hashed opaque refresh tokens, atomic same-token rotation, layered role checks, parameterized production SQL, bounded multipart parsing with signature checks and cleanup, constrained image keys, and generic HTTP errors. No SQL injection, HTTP path traversal, plaintext refresh-token storage, or normal-path secret logging was demonstrated.

**SEC-01, SEC-02, SEC-04 (concurrent image mutations), SEC-05, and SEC-06 are resolved. T126 remains open.** The post-change authenticated-endpoint performance check against the T125 baseline and NFR07 is pending. SEC-03 remains pending deployment implementation and verification. Production TLS, security headers, and database role privileges also remain unverified. Residual risks include full-row product updates, image crash recovery, SEC-01's access-token invalidation limits, and the separately reported development dependency advisories.
