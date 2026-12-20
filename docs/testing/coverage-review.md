# Automated-Test Coverage Review (T127)

## 1. Scope and decision

**Review date:** 2026-12-06  
**Related requirement:** NFR09 — Core business rules and order workflows must be covered by automated tests.  
**Review outcome:** Quantitative coverage reviewed; existing test suite retained; additional coverage work deferred by the project owner.

This review evaluates the existing application test suite against the initial
PizzaHub scope described in [requirements](../requirements.md) and
[domain model](../domain-model.md). It focuses on business-critical behavior,
particularly order invariants, lifecycle transitions, authorization, monetary
calculations and persistence.

The current coverage baseline is considered sufficient to proceed with the
remaining local validation work. No additional tests are required solely to
increase coverage percentages. This is a scope decision, not a claim that every
requirement has been individually verified or that all remaining gaps are harmless.

## 2. Measurement method

- Tool: Vitest with the V8 coverage provider (the reviewed package manifest declares both at `^4.1.10`).
- Test projects: `smoke`, `unit`, `http` and `integration`.
- Coverage scope: `src/**/*.ts`, excluding declaration files (`src/**/*.d.ts`).
- Evidence: `coverage/coverage-summary.json` and `coverage/coverage-final.json` supplied by the developer.
- Revision: exact Git commit and working-tree state not recorded in the supplied coverage artifacts.

The coverage command is run against the isolated test environment:

```bash
npm run docker:test
npm run test:coverage
```

HTTP and integration tests must not run concurrently against the shared test
database. The coverage configuration uses separate project execution groups.
Generated coverage reports are local build artifacts and should not be committed.

The reports contain the same 178 source-file entries. Statement, function and
branch totals were cross-checked against the individual execution counters.
The coverage report does not include execution in separate deployment scripts,
container processes or performance benchmarks unless explicitly instrumented.

## 3. Coverage baseline

| Metric     | Covered | Total | Uncovered | Coverage | Enforced threshold |
| ---------- | ------: | ----: | --------: | -------: | -----------------: |
| Lines      |   1,869 | 1,968 |        99 |   94.96% |                94% |
| Statements |   1,900 | 2,001 |       101 |   94.95% |                94% |
| Functions  |     475 |   483 |         8 |   98.34% |                98% |
| Branches   |     840 |   911 |        71 |   92.20% |                92% |

Global percentages are reproduced from the supplied Vitest summary. The
thresholds are regression guards, not business requirements. The December 7
working-tree regression met all four. `vitest.config.ts` configures the V8
provider with global `thresholds` of 94% lines, 94% statements, 98% functions
and 92% branches; `npm run test:coverage` invokes `vitest run --coverage`.
Thus the current coverage command enforces these minimums. This does not
establish that a later committed tree has identical content.

### 3.1 Coverage by architectural layer

| Layer          |  Lines | Statements | Functions | Branches |
| -------------- | -----: | ---------: | --------: | -------: |
| Domain         | 99.71% |     99.72% |      100% |   99.58% |
| Application    | 98.56% |     98.58% |    98.63% |   96.99% |
| Infrastructure | 94.98% |     94.52% |    97.94% |   84.03% |
| Presentation   | 97.01% |     97.05% |      100% |   91.83% |
| Main           | 76.57% |     76.95% |    90.57% |   48.48% |

Layer percentages are calculated from summed covered and total counters,
rounded to two decimal places. They are not averages of file percentages.
Of the 178 entries, 21 have no instrumented statements and 34 have at least
one uncovered executable element. The two CLI entry points account for 44 of
the 99 uncovered lines.

## 4. Core business-rule coverage

All five domain entities (`User`, `Category`, `Product`, `Order` and `OrderItem`)
and the `Email` and `Quantity` value objects have 100% coverage in all four
metrics. `Money` has 95.83% line coverage and 92.85% branch coverage.
All nine order use cases have 100% coverage in all four metrics.

The following is a structural evidence map, based on the source-file coverage
and the supplied test inventory. It is not a completed assertion-level
traceability matrix.

| Requirement or rule group                                         | Existing evidence to retain                                                                                                                                           |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR01–FR15; BR16, BR19–BR25, BR30                                  | Identity use-case tests, identity HTTP flow, authentication middleware, JWT and refresh-token adapters, session repository and revocation-race tests, bootstrap smoke |
| FR16–FR26; BR01–BR03, BR15–BR15B, BR17, BR26–BR29                 | Catalog use cases, entity and money tests, category HTTP flow, product integration and repository tests, optimistic-concurrency and image-mutation race tests         |
| FR27–FR42; BR04–BR14 (including BR06A and BR06B), BR18, BR31–BR37 | Order and order-item entity tests, all order use cases, order lifecycle and item integration tests, PostgreSQL orders repository tests                                |
| NFR03–NFR06, NFR08, NFR10, NFR13                                  | Authentication, authorization, validation, error mapping, upload, hashing and PostgreSQL integration tests                                                            |
| NFR12                                                             | Bootstrap use-case tests and separately recorded bootstrap smoke evidence                                                                                             |
| NFR07, NFR11 and operational controls                             | Separate performance, security and deployment validation; not established by code coverage alone                                                                      |

For order lifecycle rules (BR07–BR13), the intended behavior remains: item
mutations are allowed only in `DRAFT`; submission requires a nonempty draft;
completion requires `IN_PREPARATION`; cancellation is allowed only from
`DRAFT` or `IN_PREPARATION`; terminal states are immutable. The measured domain
and use-case coverage is strong evidence of execution, but does not independently
prove that every allowed and rejected operation/state combination has a correct
assertion. That detailed review was deferred.

## 5. Known coverage gaps and deferred work

| Area                                  | Measured gap or location                                                                                          | Follow-up when relevant                                                                                 |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Monetary rules                        | `money.ts`, statement 52 / branch at 51                                                                           | Review the remaining monetary condition and its boundary cases.                                         |
| Refresh authentication                | `refresh-authentication.ts`, statements 17, 76, 82; 70% branches                                                  | Verify unexercised result and error paths; distinguish defensive code from reachable failures.          |
| Product mutations                     | `change-product-status.ts:50`, `delete-product.ts:51`                                                             | Review remaining conflict or error paths against existing concurrency tests.                            |
| Authentication infrastructure         | `jwt-access-token-provider.ts:92`, `postgres-auth-sessions-repository.ts` (77.77% branches), `authenticate.ts:34` | Review token validation, session state and authentication error paths before changing these components. |
| Database configuration and connection | `database-env-schema.ts` (16.66% lines), `database-env.ts` (0% lines), `pool.ts` (66.66% lines)                   | Review configuration parsing and pool error handling; retain external deployment checks.                |
| Database persistence                  | `run-migrations.ts` (66.66% branches), remaining repository branches                                              | Review uncommon failure, rollback and concurrency paths when these components change.                   |
| HTTP input handling                   | Multipart/JSON parsers, request context, browser security, router and `If-Match` validation                       | Review remaining malformed-input and error paths.                                                       |
| Controllers                           | One uncovered statement and branch in each of the nine order controllers and the image controller                 | Inspect whether the paths are defensive or reachable through normal routing.                            |
| Startup and CLI                       | `main/server.ts` (80% lines); bootstrap and migration entry points (0% lines)                                     | Retain lifecycle and external command validation; revisit CLI input and failure handling when needed.   |

Line references correspond to the reviewed coverage snapshot and may change.
These are measured gaps and follow-up candidates, not confirmed defects.
Their semantic reachability and risk were not fully reviewed at source level.
No uncovered code was removed or excluded solely to raise the reported metrics.

The project owner has elected to retain the current suite and defer additional
tests rather than delay deployment preparation for exhaustive coverage. Revisit
these gaps when changing affected behavior, investigating a defect, or finding
that an important requirement lacks a meaningful assertion.

## 6. Related evidence and regression policy

The December 7 working-tree regression passed 1,082 application tests in 119
files (4 smoke, 444 unit, 342 HTTP and 292 integration) with Vitest 4.1.10 in
119.78 seconds. The 86 deployment checks passed separately, for 1,168 passing
application tests and deployment checks with zero failures. See
[deployment validation](deployment-validation.md), [API acceptance](api-acceptance.md),
[bootstrap smoke](bootstrap-smoke.md) and [performance baseline](performance-baseline.md)
for their scope and limitations. The test invocation passed on the dirty working
tree; its final committed content has not yet been compared with that tree.

Retain the existing test suite and run coverage after changes that affect core
behavior. Keep the enforced global thresholds. Add
regression tests for defects and new business rules; do not lower thresholds or
exclude meaningful source files simply to make a run pass.

## 7. T127 disposition

| Original verification criterion                                       | Disposition                                                                            |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Every order invariant and lifecycle transition has automated coverage | Strong quantitative and structural evidence; complete assertion-level review deferred. |
| Coverage gaps are documented and fixed before completion              | Gaps documented; further remediation intentionally deferred.                           |

The owner-approved scope change is recorded in [tasks](../tasks.md), and T127
is complete under those current criteria. The original exhaustive assertion
review remains deferred. This review does not certify full NFR09 compliance or
public production readiness. The December 6 local post-security performance
recheck passed its measured workload; EC2 performance remains unverified.
