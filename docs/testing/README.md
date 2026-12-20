# Testing and Validation

This directory is the entry point for running PizzaHub tests and locating validation evidence. Automated test source defines the executable assertions; historical reports record observations from particular runs, not guarantees about the current revision.

## Automated tests

Run from the repository root. Install dependencies with `npm ci` and configure the dedicated `.env.test` using the repository's example. Verify that the database is disposable, uses `NODE_ENV=test`, and its name ends in `_test`. The database test setup migrates and cleans tables; never point it at development or production data.

```bash
npm run docker:test
npm run test:smoke &&
npm run test:unit &&
npm run test:http &&
npm run test:integration
```

Run HTTP and integration suites sequentially when they share a database. The T124 acceptance run observed interference between concurrent cleanup hooks.

| Suite       | Purpose                                                           |
| ----------- | ----------------------------------------------------------------- |
| Smoke       | Compiled application/build behavior                               |
| Unit        | Domain, application and isolated component behavior               |
| HTTP        | Routing, middleware and HTTP contracts                            |
| Integration | Real database, storage and adapter behavior                       |
| Deployment  | Preflight, locking, readiness, persistence, recovery and security |
| Performance | Controlled local workload and NFR07 baseline comparison           |

## Deployment regression

Use a local Docker daemon and a disposable test environment. The full deployment
and security suites create their own Compose projects, loopback ports,
credentials and volumes; cleanup targets only their own resources. The real
Docker modes require Docker access and a working build environment. The
security suite also requires Node.js and Python 3.

The updated harnesses use private temporary lock directories in their fixture
copies, including preflight and full deployment. The real production deploy
script retains `/run/lock/pizzahub`; see the
[deployment guide](../deployment/README.md) for host provisioning. Do not remove
or modify the production lock directory to run tests. Do not run these suites
with `sudo`.

Do not run the deployment tests against a production project or delete unrelated Docker resources.

```bash
bash tests/deployment/preflight.sh --unit &&
bash tests/deployment/preflight.sh --docker &&
bash tests/deployment/full-deployment.sh &&
bash tests/deployment/locking.sh &&
bash tests/deployment/readiness.sh &&
bash tests/deployment/security.sh
```

See [Deployment validation](deployment-validation.md) for the latest recorded results, test boundaries and remaining verification. The database outage scenario is part of `full-deployment.sh`; no separate suite is required. The security suite covers DEP-SEC-01 and
DEP-SEC-02 using isolated fixtures and generated credentials. Inspect the final
summary and expected scenario counts; an incomplete or blocked run is not
release evidence.

## Static checks

```bash
npm run typecheck && npm run lint && npm run format:check

(
  for script in scripts/deploy.sh tests/deployment/*.sh; do
    bash -n "$script" || exit 1
  done
)
shellcheck scripts/deploy.sh tests/deployment/*.sh
git diff --check
git diff --cached --check
```

## Test guides and evidence

| Document                                          | Purpose and evidence scope                                                                                                                                                                  |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [API acceptance](api-acceptance.md)               | T124 route matrix, test links and historical 28-route/124-scenario result from 2026-11-13; predates `/ready` and later contract changes.                                                    |
| [Bootstrap smoke](bootstrap-smoke.md)             | T123 manual initial ADMIN and duplicate-bootstrap checks. Use disposable data and a real interactive terminal.                                                                              |
| [Docker smoke](docker-smoke.md)                   | T122 development Compose persistence and exact image-byte comparison. Creates data; run only on a disposable environment. Do not remove persistent volumes to perform the recreation check. |
| [Performance baseline](performance-baseline.md)   | T125 reproducible benchmark and 2026-11-14 baseline. Follow its dedicated database and upload-directory guards.                                                                             |
| [Deployment validation](deployment-validation.md) | Latest reported local deployment regression and database-pool results.                                                                                                                      |

The T124 and T125 results remain historical. Recheck the acceptance matrix against current routes and contracts before claiming complete current coverage. Repeat the performance benchmark after the authentication and pool changes, comparing equivalent workloads and recording P95, throughput and errors. The recorded baseline is not evidence of EC2 performance.

## Historical reports

- [T126 security review](../reports/t126-security-review.md)
- [Database initialization review and remediation (2026-11-28/29)](../reports/2026-11-28-database-initialization-validation.md)
- [Deployment validation (2026-12-01)](../reports/2026-12-01-deployment-validation.md)
- [Preflight validation (2026-12-03)](../reports/2026-12-03-preflight-validation.md)

For current finding dispositions, see [Security and deployment findings](../security/findings.md). For production controls, see [Deployment security](../security/deployment-security.md).

## Recording results

Update the relevant current validation summary with the date, tested revision (or working-tree identity), environment, commands, observed outcomes and limitations. Keep old audit reports unchanged apart from navigational notes. Do not add counts from repeated or overlapping runs or mark unexecuted tests as passing. Record blocked and failed checks explicitly.
