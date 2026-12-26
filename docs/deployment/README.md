# Production Deployment

This guide describes the implemented single-host Docker Compose deployment.
It is intended for local validation and the initial private EC2 deployment.
Public production exposure is not yet ready.

- Architecture decisions: [ADR-006](../decisions/ADR-006-production-deployment-infrastructure.md),
  [ADR-007](../decisions/ADR-007-s3-image-storage.md).
- Security requirements: [Deployment security](../security/deployment-security.md).
- Current finding dispositions: [Findings](../security/findings.md).
- Test evidence: [Deployment validation](../testing/deployment-validation.md).
- Operations and recovery: [Runbook](runbook.md).

The December 7 local regression passed 1,082 application tests and 86
deployment checks with zero failures; formatting and the production build also
passed on recheck. **Local validation: PASS** for that dirty working tree.
**Private EC2 deployment: READY WITH CONDITIONS**, pending controlled host
preparation and validation. The [T129 audit](../reports/final-scope-audit.md)
records the verified Git revision and final inventory comparison. **Public
release: NOT READY.**

## 1. Current deployment topology

`compose.prod.yaml` defines the following services:

| Service            | Purpose                                                     | Database credential              | Lifecycle                  |
| ------------------ | ----------------------------------------------------------- | -------------------------------- | -------------------------- |
| `database`         | PostgreSQL 17 Alpine; initialization and persistent storage | Admin and initial role passwords | `unless-stopped`           |
| `db-admin`         | Provisioning verification and migration-history hardening   | Admin                            | Temporary; `tools` profile |
| `migrate`          | Production migrations                                       | Migrator                         | Temporary; `tools` profile |
| `db-runtime-check` | Runtime connection and privilege checks                     | Runtime                          | Temporary; `tools` profile |
| `api`              | Node.js HTTP application                                    | Runtime                          | `no` automatic restart     |

The production Dockerfile uses Node.js 24, separate build and runtime
dependencies, compiled output, and a non-root `node` user. The API binds to
host `127.0.0.1:3000`. PostgreSQL and the one-shot `tools` services run
exclusively on the internal Compose network (`db_internal`, `internal: true`),
with no published database port and no access to IMDSv2 or external networks.
Only `api` connects to both `db_internal` and `api_egress` so it can reach
PostgreSQL and Amazon S3.

PostgreSQL data is stored in `postgres_prod_data`. Permanent product images can
use local storage (`IMAGE_STORAGE_PROVIDER=local`, default) or private Amazon
S3 (`IMAGE_STORAGE_PROVIDER=s3`, authenticated on EC2 via IAM Role / IMDSv2).
The `product_images_prod` volume remains mounted at `/app/uploads` so Busboy
can stage multipart uploads in `UPLOAD_TEMP_DIRECTORY` in both modes.

The API restart policy is intentional: controlled host startup is pending.
Nginx, HTTPS, ingress rate limits, backups/restoration, and monitoring are not
supplied by this Compose file.

## 2. Prerequisites

Use the intended checkout on a Linux host with Bash, Docker Engine, Docker
Compose (supporting `up --wait`), curl, flock, sh, grep, stat, and standard
GNU/Linux utilities. The deployment account must be authorized to access Docker.
Keep public HTTP/HTTPS ingress blocked during private validation.

From the repository root, confirm the tools and required script modes:

```bash
docker info
docker compose version
command -v bash curl flock sh grep stat
test -x scripts/deploy.sh
test -x database/init/001_create_roles.sh
test -x database/init/003_mark_initialization_complete.sh
```

Create the host-local lock directory as the intended deployment account:

```bash
sudo install -d -m 0700 -o "$(id -un)" -g "$(id -gn)" /run/lock/pizzahub
```

Use the same authorized deployment account for every checkout targeting this
Compose project. Do not run deployment with `sudo`. The lock directory may
disappear after reboot; recreate it before deploying. Persistent startup
orchestration is still pending (DEP-LIM-02). Never remove an active lock file.

## 3. Production environment

The current `.env.example` includes a commented production block with the
required configuration shape and placeholders. Copy only that block into the
protected production file and replace every placeholder. Do not copy its
development credentials or generic `DATABASE_URL` into production.

Create `.env.production` at the repository root, if it does not already exist:

```bash
(umask 077; set -C; : > .env.production)
chmod 600 .env.production
git check-ignore .env.production
```

The creation command deliberately refuses to overwrite an existing file.
If the file already exists, review it privately instead of recreating it.
Generate independent random values for the three database passwords and the
JWT signing secret (for example, `openssl rand -hex 32`, if OpenSSL is
installed). Store them directly in the protected file; do not share or commit
the values. Verify that `.env.production` is ignored and not tracked.

Use this template as the configuration shape, replacing every placeholder
before running deployment:

```dotenv
DB_NAME=pizzahub-api
DB_USER=pizzahub_admin
DB_PASSWORD=REPLACE_ADMIN_PASSWORD
DB_MIGRATOR_PASSWORD=REPLACE_MIGRATOR_PASSWORD
DB_RUNTIME_PASSWORD=REPLACE_RUNTIME_PASSWORD

MIGRATOR_DATABASE_URL=postgresql://pizzahub_migrator:REPLACE_MIGRATOR_PASSWORD@database:5432/pizzahub-api
RUNTIME_DATABASE_URL=postgresql://pizzahub_runtime:REPLACE_RUNTIME_PASSWORD@database:5432/pizzahub-api

PORT=3000
WEB_ORIGIN=http://localhost:5173
JWT_ISSUER=pizzahub-api
JWT_AUDIENCE=pizzahub-clients
JWT_ACCESS_SECRET=REPLACE_WITH_UNIQUE_RANDOM_SECRET
ACCESS_TOKEN_TTL_SECONDS=900
REFRESH_TOKEN_TTL_SECONDS=604800

IMAGE_STORAGE_PROVIDER=s3
AWS_REGION=us-east-2
S3_BUCKET_NAME=pizzahub-api-images-bucket
S3_OBJECT_PREFIX=products/
UPLOAD_DIRECTORY=uploads/products
UPLOAD_TEMP_DIRECTORY=uploads/tmp/products
MAX_UPLOAD_SIZE=5242880
```

For local deployment validation without AWS/S3, set
`IMAGE_STORAGE_PROVIDER=local` and omit (or leave blank) `AWS_REGION`,
`S3_BUCKET_NAME`, and `S3_OBJECT_PREFIX`. When `IMAGE_STORAGE_PROVIDER=s3` is
used on EC2, do not store static AWS credentials (`AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY`) in `.env.production`: the API authenticates using the
attached EC2 IAM Role via IMDSv2 (`hop limit = 2` for Docker containers).

`WEB_ORIGIN` above is an example for local browser development only. Replace it
with the actual allowed frontend origin for the target environment; use HTTPS
for public production. The refresh cookie is Secure in production, so plain
HTTP testing does not establish browser authentication compatibility.

Keep `PORT=3000`: the published container port and the script's internal and
host readiness probes are fixed to 3000. Use the exact database name, role
names, hostname `database`, and explicit port 5432. The deployment verifier
rejects URL query parameters and fragments. The password in each URL must
match its corresponding database password; hexadecimal generated passwords
avoid URI-escaping issues. `NODE_ENV=production` is set by Compose for the
application services. No separate generic `DATABASE_URL` is needed in this
host file.

Token TTLs can be shortened, not increased beyond the documented application
caps. Keep the upload paths under `/app/uploads` and the upload limit
consistent with application validation.

Run from a controlled shell without conflicting exported Compose or
application variables: Compose interpolation can use shell values in
preference to the env file. Do not print the rendered environment or inspect
secret values in shared terminals/logs.

Changing database initialization variables does not change passwords or
re-run initialization on an existing PostgreSQL volume. Credential rotation
requires a coordinated database and application procedure.

## 4. Deploy

Keep the same Compose project name across updates so the intended volumes
are reused. The default is `pizzahub-production`; `DEPLOY_PROJECT_NAME`
can select another project for deliberate isolated testing, but does not
automatically change host port 3000.

Validate the configuration without printing resolved secrets:

```bash
docker compose --project-name pizzahub-production \
  --env-file .env.production -f compose.prod.yaml \
  --profile tools config --quiet
```

Run the official deployment workflow:

```bash
bash scripts/deploy.sh
```

The script performs the following stages in order:

1. Validate prerequisites, required files, initialization scripts and migrations.
2. Acquire the project-scoped host lock and validate Compose configuration.
3. Verify initialization-file access as the PostgreSQL container user.
4. Build the production API image before stopping the existing API.
5. Stop the API and start PostgreSQL; wait for its healthcheck.
6. Resolve the expected database container identity and verify provisioning.
7. Verify migrator connection identity and run pending migrations.
8. Harden migration-history privileges and verify the runtime connection.
9. Recreate the API and verify `/ready` inside the expected container and
   through the host loopback port.

Successful completion prints `Deployment completed successfully.` and exits
zero. A failure before maintenance does not intentionally stop the running
API; a failure after maintenance starts triggers a best-effort API stop.
This is a maintenance-window deployment, not a zero-downtime or automatic
rollback system. The script does not delete database volumes.

## 5. Verify the deployment

```bash
docker compose --project-name pizzahub-production \
  --env-file .env.production -f compose.prod.yaml ps

curl --fail --silent --show-error --max-time 15 \
  --noproxy '*' http://127.0.0.1:3000/health

curl --fail --silent --show-error --max-time 15 \
  --noproxy '*' http://127.0.0.1:3000/ready
```

Both endpoints should return HTTP 200 on a healthy deployment. `/health`
indicates HTTP liveness; `/ready` checks database availability. Neither
replaces the authenticated provisioning and migration-history gates.
See the [runbook](runbook.md) for diagnosis and recovery.

For first deployment only, create the initial application ADMIN interactively
after successful deployment, using the existing bootstrap CLI:

```bash
docker compose --project-name pizzahub-production \
  --env-file .env.production -f compose.prod.yaml \
  exec api npm run bootstrap:admin:prod
```

Use an interactive terminal; do not pipe a password or log the transcript.
An application ADMIN is distinct from the PostgreSQL administrator. The
bootstrap command is documented in prior validation reports; confirm its
package script name against the current `package.json` before use.
For private remote validation, prefer an SSH tunnel to the loopback API
rather than publishing port 3000.

### Production S3 smoke checks (EC2)

When deploying with `IMAGE_STORAGE_PROVIDER=s3` on EC2, verify all five object
storage paths end-to-end against the real private S3 bucket after `/ready`
passes (authenticate first via `POST /auth/login` as an `ADMIN` to obtain
`ACCESS_TOKEN` and create or pick an existing `CATEGORY_ID`):

1. **Upload (`POST /products`)**: create a product with a valid PNG/JPG/WEBP
   image. Confirm HTTP `201`, fetch `GET /products` to inspect the stored
   `imageKey` and `etag`, verify the object exists at
   `s3://<S3_BUCKET_NAME>/<S3_OBJECT_PREFIX><imageKey>`, and verify
   `uploads/tmp/products` inside the container has no leftover temporary file.
2. **Authenticated retrieval (`GET /images/products/:imageKey`)**: request the
   uploaded image with `Authorization: Bearer <ACCESS_TOKEN>`. Confirm HTTP
   `200`, matching `Content-Type` / `Content-Length`, and identical image bytes.
3. **Replacement (`PATCH /products/:productId`)**: send a new image with
   `If-Match: "<etag>"`. Confirm HTTP `204`, fetch `GET /products` to get the
   new `imageKey` and updated `etag`, verify the new object exists in S3, and
   verify the previous object was deleted from S3.
4. **Deletion (`DELETE /products/:productId`)**: delete the test product with
   `If-Match: "<updated-etag>"`. Confirm HTTP `204`, confirm the product is
   gone from `GET /products`, and verify the object was deleted from S3.
5. **Missing key (`GET /images/products/00000000-0000-4000-8000-000000000000.png`)**:
   request a valid-format UUID key that does not exist in S3 with
   `Authorization: Bearer <ACCESS_TOKEN>`. Confirm HTTP `404` with
   `error.code === "IMAGE_NOT_FOUND"` (confirming `NoSuchKey` rather than
   `500` / `AccessDenied`).

Also check container logs (`"${COMPOSE[@]}" logs --tail=100 api`) to verify no
unexpected `PRODUCT_IMAGE_CLEANUP_FAILED` or AWS credential errors occurred.

## 6. Before private EC2 deployment

Final committed-content traceability is recorded in the
[T129 audit](../reports/final-scope-audit.md). Prepare the controlled EC2 host,
lock directory, private environment and persistent volumes, then verify
networking, database identity, credential isolation, readiness and recovery in
that environment. Keep the API bound to loopback, PostgreSQL unpublished and
public application ingress closed throughout the private phase.

## 7. Before public exposure

Follow the [deployment security checklist](../security/deployment-security.md)
and [findings register](../security/findings.md). At minimum, finish pending
EC2 database identity and credential-scope verification, secure startup
orchestration, EC2 network controls, Nginx/TLS, separate login and registration
rate limits with trusted client IP handling, EC2 S3 smoke validation and
bucket backup/lifecycle policies, database backups with a verified restore,
monitoring, browser HTTPS acceptance and EC2 runtime validation.

Do not infer public production readiness from a successful local deployment.
