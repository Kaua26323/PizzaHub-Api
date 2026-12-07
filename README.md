# PizzaHub API

PizzaHub is a REST API for managing a pizzeria's product catalog and order
workflow. It is built with TypeScript, native Node.js HTTP and PostgreSQL,
without an HTTP framework or ORM.

The initial backend is implemented. A production-mode Docker deployment has
been exercised locally; public cloud deployment and final release validation
remain in progress.

## Features

- Registration, JWT access tokens, rotating opaque refresh tokens and logout.
- ADMIN and STAFF roles, current-role authorization and controlled initial
  administrator bootstrap.
- Category and product management, image uploads and optimistic product
  concurrency using ETags.
- Order management with historical prices, distinct order items, preparation
  notes and guarded lifecycle transitions.
- Versioned SQL migrations, persistent Docker volumes and operational health
  and readiness endpoints.

```text
DRAFT -> IN_PREPARATION -> COMPLETED
  |            |
  +------------+----------> CANCELLED
```

## Technology

| Area                    | Technology                                                |
| ----------------------- | --------------------------------------------------------- |
| Runtime and language    | Node.js 24, TypeScript                                    |
| HTTP                    | Native `node:http`                                        |
| Persistence             | PostgreSQL 17, `pg`, parameterized SQL                    |
| Security and validation | jose, bcrypt, Zod                                         |
| Uploads                 | Busboy, local filesystem                                  |
| Tests                   | Vitest, Supertest, Bash deployment regression, Autocannon |
| Tooling                 | Docker Compose, ESLint, Prettier, tsdown                  |

## Architecture

Clean Architecture separates business rules from transport and persistence.

```text
Presentation -> Application -> Domain
                     ^
Infrastructure ------+
```

Concrete adapters are assembled in `src/main/`. Domain entities and use cases
are independently testable. PostgreSQL transactions and constraints reinforce
business invariants. Monetary values are represented as exact USD amounts.

See [Architecture](docs/architecture.md) and [Domain model](docs/domain-model.md).

## Local development

Prerequisites: Node.js 24, npm, Docker Engine, Docker Compose and a shell.
Run commands from the repository root. Check the current package scripts with
`npm run` if a script name has changed.

### 1. Install and configure

```bash
npm ci
test -e .env.development || cp .env.example .env.development
```

Use a new `.env.development` only if you do not already have one. Review the
active development values in `.env.example`, replace the JWT signing secret
with a unique random value of at least 32 characters, and keep the PostgreSQL
credentials consistent with the development Compose service. Keep real
environment files out of Git. The development database uses `localhost` when
the API runs directly on the host.

### 2. Start PostgreSQL and migrate

```bash
npm run docker:dev
npm run migrate
```

### 3. Create the first administrator

Run once against the intended development database in an interactive terminal:

```bash
npm run bootstrap:admin
```

Enter the name, email and password when prompted. Public registration creates
STAFF accounts; the bootstrap CLI creates the first ADMIN. Do not pipe
passwords to the command.

### 4. Start the API

```bash
npm run dev
```

With the default development port:

```bash
curl -i http://localhost:3000/health
curl -i http://localhost:3000/ready
```

Both endpoints should return HTTP 200 when the API and database are available.
`/health` checks HTTP liveness; `/ready` checks database availability.

### Alternative: run the API in Docker

Create `.env.docker` from the active development settings, setting the
database URL to use the service hostname `database` instead of `localhost`.
Match the database credentials to `.env.development`. Apply migrations to
the intended development database before starting the API.

```bash
docker compose --env-file .env.development up -d --build
```

Use the development Compose file only for local development. Do not remove
named volumes to troubleshoot ordinary startup errors. See the
[Docker smoke procedure](docs/testing/docker-smoke.md) for persistence checks.

## API usage

| Area           | Representative endpoints                                                                  |
| -------------- | ----------------------------------------------------------------------------------------- |
| Health         | `GET /health`, `GET /ready`                                                               |
| Authentication | `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/logout-all` |
| Users          | `GET /users/me`, `GET /users`, `PATCH /users/:userId/role`                                |
| Catalog        | `GET /categories`, `GET /products` and ADMIN mutations                                    |
| Images         | `GET /images/products/:imageKey`                                                          |
| Orders         | `POST /orders`, `GET /orders`, order-item mutations and lifecycle transitions             |

Login returns an access token and a refresh cookie. Protected routes use
`Authorization: Bearer <access-token>`. Browser refresh/logout requests use
the refresh cookie and `X-CSRF-Protection: 1`; credentialed CORS permits the
configured `WEB_ORIGIN`. Production refresh cookies require HTTPS. Keep
access tokens in browser memory and do not store refresh tokens in browser
local storage.

Product creation and image replacement use multipart data. Uploads accept
JPEG, PNG and WebP up to 5 MiB. Product PATCH, status PATCH and DELETE require
the original product ETag in `If-Match`.

JSON responses use a consistent success/error envelope. HTTP 204 responses
have no body, and successful image delivery returns binary content.

See [Requirements and routes](docs/requirements.md) and
[HTTP contract](docs/decisions/ADR-005-http-contract.md).

## Testing and quality

Create a dedicated `.env.test` matching `docker-compose.test.yml` with
`NODE_ENV=test` and a database name ending in `_test`. Test setup migrates
and cleans the database. Never use development or production data.

```bash
npm run docker:test
npm run test:smoke &&
npm run test:unit &&
npm run test:http &&
npm run test:integration
```

Run the database-dependent suites sequentially when they share a database.

```bash
npm run typecheck &&
npm run lint &&
npm run format:check
```

See the [testing guide](docs/testing/README.md) for deployment regression,
manual smoke checks and benchmark instructions.

## Deployment

The production configuration uses a separate Compose file, restricted
database roles, project-scoped locking, provisioning and migration checks,
and API readiness verification. The API binds to host loopback only.

Use the [deployment guide](docs/deployment/README.md) and
[runbook](docs/deployment/runbook.md), not the development Compose workflow,
for private production-mode deployment. Nginx, TLS, ingress rate limits,
S3, backup restoration and controlled host startup remain pending. The
local test results do not establish public production readiness.

## Documentation

Start with the [documentation index](docs/README.md). It links to
requirements, architecture decisions, the current roadmap, test results
and security findings.

## Scope

The initial backend excludes password changes, account activation and
deactivation, administrator revocation of another user's sessions, global
logout and structured product customizations. Cloud storage is a planned
infrastructure extension, not an implemented feature of the initial backend.
