# Deployment Runbook

Operational procedures for the currently implemented single-host deployment.
Use the [deployment guide](README.md) for configuration and first deployment,
the [security checklist](../security/deployment-security.md) for mandatory
production controls, and the [findings register](../security/findings.md)
for unresolved issues.

## 1. Operator context

Run the following examples from the intended repository checkout as the
authorized deployment account. They target the default production Compose
project. Confirm the project and host before issuing any state-changing
command. For a deliberately isolated test project, use its actual name instead.

```bash
COMPOSE=(
  docker compose
  --project-name pizzahub-production
  --env-file .env.production
  -f compose.prod.yaml
)
```

Keep this array in the current Bash session. Do not mix development and
production Compose files or project names. Do not run maintenance concurrently
with `scripts/deploy.sh`; the deployment lock is cooperative, not a Docker
access-control mechanism.

## 2. Routine checks

```bash
"${COMPOSE[@]}" ps -a
"${COMPOSE[@]}" logs --tail=100 api database
```

Inspect logs locally and redact credentials, tokens, URLs containing passwords,
and other sensitive values before sharing diagnostics.

```bash
for endpoint in health ready; do
  printf '%s: ' "$endpoint"
  curl --silent --show-error --noproxy '*' --max-time 15 \
    --output /dev/null --write-out '%{http_code}\n' \
    "http://127.0.0.1:3000/$endpoint" || break
done
```

| Observation                        | Interpretation / next step                                                                                     |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `/health` 200, `/ready` 200        | HTTP process and database probe available; not a full business or security audit.                              |
| `/health` 200, `/ready` 503        | API alive; database dependency unavailable or failing. Inspect database status and API errors.                 |
| HTTP connection failure or timeout | No successful probe. Inspect container status, logs, network and port binding.                                 |
| PostgreSQL healthy                 | Initialization marker exists and TCP is accepting connections; authenticated provisioning is a separate check. |
| PostgreSQL unhealthy               | Inspect initialization and health logs; do not bypass the provisioning gate.                                   |

The pool is configured with a 30-second idle timeout, 5-second connection
timeout, 5-second PostgreSQL statement timeout and 6-second client query
timeout, according to the supplied implementation and local validation.
The 15-second operator HTTP deadline is not a guaranteed response time.
The deploy script uses shorter HTTP probe deadlines (2.5 seconds inside the
container, 3 seconds on the host) and up to 30 attempts with 2-second sleeps.
These are per-operation limits, not a global Docker/deployment deadline.

The controlled database-outage test verified that liveness remained available,
readiness returned 503, and readiness recovered after database restoration
without an API container restart. See [deployment validation](../testing/deployment-validation.md).
Do not reproduce this outage against a live environment.

## 3. Deployment and planned shutdown

For changes to the application, configuration or database schema, plan a
maintenance window, verify a usable backup when data matters, and run:

```bash
bash scripts/deploy.sh
```

Do not replace this workflow with `docker compose up api`, `docker start`,
or a direct API restart: those paths do not execute all database gates.

To intentionally stop only the API (after coordinating with other operators
and closing public ingress if present):

```bash
"${COMPOSE[@]}" stop api
```

For a planned complete shutdown, stop the API before the database:

```bash
"${COMPOSE[@]}" stop api
"${COMPOSE[@]}" stop database
```

Resume using the official deployment script. These commands do not remove
named volumes. Do not use `down --volumes`, volume removal or system-wide
pruning as recovery operations.

## 4. Deployment failure

The script returns nonzero on failure. Its cleanup attempts to stop the API
only after maintenance has begun. Inspect the actual container state rather
than assuming cleanup succeeded.

| Failed stage                             | Operator action                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Prerequisites / Compose config           | Correct file, environment, tool or permission errors. The existing API should not have been intentionally stopped. |
| Lock acquisition                         | Determine whether another deployment is active. Wait for it to finish; never delete the lock file to force entry.  |
| Image build                              | Review build errors and host resources; the build precedes API shutdown.                                           |
| Database startup / provisioning          | Keep API stopped and ingress blocked. Inspect health, initialization marker and provisioning diagnostics.          |
| Migrator / migration                     | Inspect migration error and database state. Fix the cause; do not manually mark a migration as applied.            |
| History hardening / runtime verification | Keep API stopped. Correct role, database identity or privilege configuration and rerun all gates.                  |
| API startup / readiness                  | Inspect API and database logs, port binding, runtime configuration and connectivity; verify cleanup.               |

Once the cause is understood and corrected, rerun the official deployment
workflow. Do not continue from an arbitrary failed stage or start the API
manually to skip a failed gate. Successful earlier migrations may remain
committed; rollback is not automatic. If a schema change is incompatible with
an earlier image, returning to that image alone is not a safe rollback.

## 5. PostgreSQL unavailable during operation

If the API remains running but `/ready` returns 503:

- Inspect `database` and `api` state and recent logs.
- Check host disk capacity, memory and container health.
- Restore the intended database service only after confirming the volume
  and understanding the cause. For a managed recovery after configuration
  changes or database recreation, use the deployment workflow with ingress
  blocked.
- Verify that `/health` and `/ready` return 200 and that representative
  authorized application operations work again.

The pool can replace broken idle connections; do not assume recovery for
every failure mode. If database identity or provisioning is uncertain, stop
the API and rerun the full deployment workflow before restoring traffic.

### Incomplete first initialization

The PostgreSQL image runs initialization scripts only for a new data
directory. A failed initialization may leave an existing directory on which
the scripts will not run again. The completion marker and provisioning
verifier are required gates.

Never manually create the completion marker, grant broad privileges as a
workaround, or delete an unknown database volume. Keep the API stopped,
identify the exact volume, preserve any existing data, and investigate
initialization logs. Fresh provisioning is only appropriate for a confirmed
disposable or explicitly approved empty environment.

## 6. Lock directory and host reboot

The lock directory `/run/lock/pizzahub` is host-local and may not survive
reboot. Recreate it as the intended deployment account when necessary:

```bash
sudo install -d -m 0700 -o "$(id -un)" -g "$(id -gn)" /run/lock/pizzahub
```

The project lock file may remain after a successful deployment; the file's
existence is not proof of an active lock. Bash/flock release the lock when
its open descriptors are closed. Do not remove it to resolve contention.

PostgreSQL uses `restart: unless-stopped`; the API uses `restart: 'no'`.
After reboot, do not assume the API has started or that the security gates
have been enforced. Restore the lock directory, keep public ingress blocked,
and run the official deployment script. Systemd or equivalent controlled
startup and host-reboot validation remain pending.

## 7. Data, storage and incident handling

The named database and upload volumes survive ordinary container recreation.
They are not backups. The current deployment script neither creates backups
nor implements automated restoration. Do not publish production data until
a backup procedure, protected backup storage and a successful restore test
have been established.

Product images currently reside in the local uploads volume. S3 integration
and reconciliation of interrupted image operations remain pending. Preserve
database and image consistency when planning backup or recovery.

For an incident, restrict ingress as appropriate, record the affected host,
project, timestamps, deployed revision, sanitized errors and observed HTTP
statuses. Preserve relevant evidence; do not destroy volumes or logs while
diagnosing. Escalate unresolved credential, identity or data-integrity
problems before resuming public traffic.

## 8. Operational scope

This runbook describes the current local deployment implementation, not a
validated AWS recovery or disaster-recovery plan. Nginx/TLS operations,
systemd startup, credential rotation, backup/restore and S3 operations need
implementation-specific procedures and validation before public production.
Keep their current status in the linked security and testing documents.
