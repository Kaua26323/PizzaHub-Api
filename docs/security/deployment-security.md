# Deployment security checklist

This document defines security controls and verification requirements for the
initial single-EC2 deployment. Finding status is maintained in the
[findings register](findings.md), not duplicated here. Architecture decisions
are recorded in [ADR-006](../decisions/ADR-006-production-deployment-infrastructure.md).

## Deployment boundary

The selected architecture uses AWS EC2, Nginx as the public HTTPS reverse
proxy, Docker Compose for Node.js and PostgreSQL, persistent database storage,
and a private S3 bucket for product images. The API currently stores images
locally. S3 integration and public infrastructure remain pending verification.

### Local deployment controls

- Bind the API to host loopback and do not publish PostgreSQL.
- Restrict database/container and Docker control-plane access to authorized
  operators. Run the application with only the runtime database credential.
- Scope temporary maintenance service environments to their required credentials.
  Verify effective environment key allowlists without exposing values.
- Run deployments through the project-scoped host lock and prerequisite checks.
  Provision the restricted lock directory on host startup.
- Require the initialization completion marker and database health check, then
  verify provisioning as admin, migrate as migrator, harden migration history
  and verify runtime identity and history privilege denial before API startup.
- Bind the administrative, migration and runtime stages to the intended
  PostgreSQL target; verify the permanent API uses that target as well.
- Require readiness in the expected API container and via the published port
  before declaring deployment successful. Keep ingress blocked until all gates
  succeed. A failed gate must stop progression; a failure after maintenance
  begins must attempt to leave the API stopped without deleting volumes.

The local tests are documented separately from these requirements. A database
healthcheck or an HTTP 200 alone does not attest role identity, all permissions
or all business operations.

The December 7 local regression passed 1,082 application tests and 86
deployment checks with zero failures, including database identity, credential
isolation, migration privileges, persistence, locking and recovery. This
supports **local validation: PASS** for the dirty working tree. The first
private EC2 deployment is **READY WITH CONDITIONS**. The final committed
comparison is recorded in the [T129 audit](../reports/final-scope-audit.md);
prepare and verify the controlled EC2 environment.
Keep the API restricted to loopback, PostgreSQL unpublished and public
application ingress closed. **Public release: NOT READY** until the controls
below are implemented and verified.

### Accepted residual risks

**DB-05 — local authentication:** PostgreSQL 17 uses `trust` for Unix sockets
and database-container loopback connections (127.0.0.1 and ::1); private
Docker-network connections use SCRAM-SHA-256. The single-host acceptance assumes
only authorized operators have Docker/container access, no database host port
is published, the API receives only runtime credentials and untrusted processes
cannot execute in the database container. Inside that container, local trust
allows role impersonation without a password. Reassess if assumptions change.

**DB-02 — migration history:** a temporary privilege window exists before
post-migration hardening. Keep the API stopped and public ingress blocked until
hardening and runtime denial verification finish. Do not treat the marker or
successful migration alone as proof of privilege correctness.

## Public ingress and authentication (SEC-03)

- [ ] Configure independent Nginx policies for `POST /auth/login` and
      `POST /auth/register`, with HTTP 429 on budget exhaustion and controlled
      bursts without sustained abuse.
- [ ] Use trustworthy client IPs; never trust arbitrary client forwarding headers.
      Explicitly configure and verify trusted proxy addresses if a CDN or proxy
      is introduced.
- [ ] Prevent direct public access to Node.js and alternate origin paths.
- [ ] Monitor rate-limit rejections without logging credentials, tokens, request
      bodies or other sensitive values.
- [ ] Evaluate account-level protections and legitimate shared-IP traffic.
- [ ] Verify effective Nginx configuration, independent limits, legitimate
      requests, HTTP 429, burst behavior, client IP handling, shared-IP traffic
      and origin isolation. Record evidence and repeat after ingress changes.

## AWS, host and operational controls

- [ ] Restrict SSH to authorized access. Allow public 443, and public 80 only
      when needed for redirects or certificate validation. Verify Security
      Groups and host firewall together.
- [ ] Verify internal API and PostgreSQL ports are not publicly reachable;
      limit database connectivity to the intended private network.
- [ ] Provision TLS, certificate renewal and failure monitoring; verify
      browser secure-cookie/CORS behavior and production response headers.
- [ ] Manage database and JWT secrets securely and verify least privilege.
- [ ] Implement controlled startup orchestration and validate restart, reboot
      and failure handling without bypassing deployment gates (DEP-LIM-02).
- [ ] Use a least-privilege EC2 IAM role for S3, a private bucket and S3 Block
      Public Access. Validate image delivery and interrupted-operation recovery.
- [ ] Back up persistent PostgreSQL data and verify restoration from backup.
- [ ] Monitor Nginx, API, database, storage and rejection/error events; define
      operational recovery and incident handling.

## Decisions and verification still needed

- Exact login/registration request rates, burst budgets and account-level policy.
- Final EC2 sizing, region/networking and Nginx placement/configuration.
- Trusted proxy configuration if another proxy is introduced.
- TLS provisioning, secret management, backup schedule, restoration and
  monitoring procedures.
- S3 image delivery and interrupted-operation recovery.

The checklist is not evidence that these controls have been implemented on AWS.
Do not expose the API publicly until the applicable gates have been verified.
