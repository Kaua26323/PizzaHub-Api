# Deployment Security Checklist

## SEC-03 — Authentication rate limiting

**Status: Pending deployment implementation and verification.** AWS EC2 and Nginx
are selected in [ADR-006](decisions/ADR-006-production-deployment-infrastructure.md).
The controls below must be implemented and verified before public exposure. See
the [security review](reviews/security-review.md#sec-03--unthrottled-public-authentication-work)
for the finding.

### Deployment architecture

The planned deployment uses AWS EC2 with Nginx as the public HTTPS reverse proxy,
Docker Compose for the Node.js API and PostgreSQL services, persistent PostgreSQL
storage, and a private Amazon S3 bucket for product images. `compose.prod.yaml`
binds the API to host loopback and does not publish PostgreSQL. The application
still stores images locally; S3 integration and production infrastructure remain
implementation work.

### Database initialization and accepted local-authentication risk

The PostgreSQL 17 image currently uses `trust` for Unix-socket and database-
container loopback connections, including `127.0.0.1` and `::1`. Connections
from the API container across the private Compose network use SCRAM-SHA-256.
For the initial single-EC2 deployment, local `trust` is an **accepted residual
risk**, assuming the database container and Docker control plane are accessible
only to authorized operators, PostgreSQL has no host-published port, the API
container receives only the runtime database credential, and untrusted processes
cannot execute inside the database container. Access inside that container can
impersonate database roles without a password. Reassess this decision if these
assumptions change.

The initialization marker and database healthcheck indicate that the init
scripts reached their final step and PostgreSQL accepts TCP connections. They
do not authenticate a role or prove every privilege invariant. Deployment must
run the provisioning verifier using an administrative connection, migrate with
the migrator role, run `database/security/post-migrations.sql`, and verify the
runtime cannot access `public.schema_migrations` before starting the API or
opening public HTTP/HTTPS. A failed check must stop deployment and leave the
API stopped. The temporary history-table privilege window before hardening
remains an accepted residual risk while the API is stopped and public ingress
is blocked.

### Authentication rate limiting

- [ ] Configure Nginx with separate policies for `POST /auth/login` and
      `POST /auth/register`, before requests reach the API. Return HTTP 429 when
      either request budget is exceeded. Allow controlled bursts without sustained
      abusive traffic.
- [ ] Identify clients by a trustworthy IP address. Do not trust arbitrary
      client-supplied forwarding headers. If a CDN or other proxy is added, declare
      its trusted addresses explicitly and verify Nginx real-client-IP handling.
- [ ] Prevent direct public access to the Node.js API and confirm no alternate
      public entry point bypasses Nginx.
- [ ] Log and monitor rate-limit rejections without credentials, request bodies,
      tokens, or other sensitive data.
- [ ] Test normal traffic, repeated login attempts, and legitimate users sharing
      a public IP. Evaluate additional account-level protections if needed.

### AWS and host security

- [ ] Configure EC2 Security Groups and the host firewall to allow public TCP
      443 for HTTPS. Allow public TCP 80 only if needed for redirects or certificate
      validation. Restrict SSH to authorized access.
- [ ] Block public access to the API's internal port and PostgreSQL port 5432.
      Limit PostgreSQL connectivity to the intended private application network.
- [ ] Provision a valid TLS certificate and establish renewal and failure
      monitoring for Nginx.
- [ ] Manage production environment variables and secrets securely, including
      database credentials and JWT signing keys. Give the application a
      least-privilege PostgreSQL role.
- [ ] Attach a least-privilege EC2 IAM role for required S3 operations. Keep the
      bucket private and enable S3 Block Public Access.
- [ ] Persist PostgreSQL data, perform backups, and verify restoration from a
      backup.
- [ ] Monitor Nginx, the API, PostgreSQL, storage, and rate-limit rejections for
      failures and security events.

### Verification before resolving SEC-03

- [ ] Deploy and validate the effective Nginx configuration.
- [ ] Demonstrate that login and registration limits operate independently,
      excessive requests receive HTTP 429, legitimate requests succeed, and burst
      behavior matches the approved policy.
- [ ] Verify the client IP source, including trusted proxies if any, and test
      shared-public-IP traffic.
- [ ] Confirm direct API access is blocked and that no other public entry point
      bypasses the production ingress.
- [ ] Record the effective configuration, test method, results, and monitoring
      observations. Repeat verification after ingress changes.

### Decisions pending deployment design

- Exact request rates and burst sizes for login and registration.
- Any account-level protection and its behavior for shared public IP addresses.
- EC2 region, instance type, sizing, detailed networking, and Nginx placement
  on the host or in Compose.
- Client-IP configuration if another proxy is introduced.
- TLS certificate provisioning method, secret management, backup schedule,
  monitoring tools, and restore procedure.
- S3 image delivery design and recovery for interrupted image operations.
