# PizzaHub Documentation

Use this index to find the current design, development and operational
instructions, and historical evidence. The [project README](../README.md)
is the entry point for new developers.

## Design and planning

| Document                        | Purpose                                                     |
| ------------------------------- | ----------------------------------------------------------- |
| [Requirements](requirements.md) | Functional requirements, business rules and HTTP routes     |
| [Domain model](domain-model.md) | Entities, value objects and invariants                      |
| [Architecture](architecture.md) | Current software boundaries and high-level infrastructure   |
| [Roadmap](tasks.md)             | Remaining implementation, verification and deployment tasks |

## Architecture decisions

| ADR                                                                  | Subject                   |
| -------------------------------------------------------------------- | ------------------------- |
| [ADR-001](decisions/ADR-001-jwt.md)                                  | JWT library and algorithm |
| [ADR-002](decisions/ADR-002-auth-session.md)                         | Authentication sessions   |
| [ADR-003](decisions/ADR-003-product-image.md)                        | Image upload policy       |
| [ADR-004](decisions/ADR-004-concurrency.md)                          | Concurrency               |
| [ADR-005](decisions/ADR-005-http-contract.md)                        | HTTP contract             |
| [ADR-006](decisions/ADR-006-production-deployment-infrastructure.md) | Production infrastructure |

## Deployment and security

- [Deployment guide](deployment/README.md): configuration and deployment.
- [Runbook](deployment/runbook.md): operation, diagnosis and recovery.
- [Findings register](security/findings.md): current finding dispositions and risks.
- [Deployment security](security/deployment-security.md): required production controls.

## Testing

- [Testing guide](testing/README.md): commands and environment isolation.
- [Deployment validation](testing/deployment-validation.md): latest recorded local results.
- [API acceptance](testing/api-acceptance.md): T124 route matrix and historical evidence.
- [Bootstrap smoke](testing/bootstrap-smoke.md): initial ADMIN procedure.
- [Docker smoke](testing/docker-smoke.md): data and image persistence procedure.
- [Performance baseline](testing/performance-baseline.md): T125 benchmark methodology and historical measurements.

## Historical records

- [Current task plan](tasks.md)
- [Final scope audit](reports/final-scope-audit.md)
- [T126 security review](reports/t126-security-review.md)
- [2026-11-28 database initialization review and follow-up](reports/2026-11-28-database-initialization-validation.md)
- [2026-12-01 deployment validation](reports/2026-12-01-deployment-validation.md)
- [2026-12-03 preflight validation](reports/2026-12-03-preflight-validation.md)

These records preserve the state and observations of their original execution
or planning period. Old paths, statuses and test totals in historical records
may differ from current documentation.

## Maintenance rules

Keep one primary source for each kind of information: requirements for
behavior, architecture for technical structure, ADRs for decisions, findings
for issue status, testing for evidence, deployment for operations, and tasks
for next actions. Link to the primary source rather than copying it.

Update historical results only by recording a separate dated follow-up.
Never declare an unexecuted test passed or treat local verification as
production certification. Preserve original requirement and task identifiers.
