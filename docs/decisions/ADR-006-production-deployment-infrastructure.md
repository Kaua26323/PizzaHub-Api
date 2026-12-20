# ADR-006 — Production Deployment Infrastructure

## Status

Accepted (architecture selected, deployment pending)

## Context

PizzaHub needs to host its Node.js/TypeScript API, persist PostgreSQL data and
product images, serve HTTPS, and protect public authentication routes. The T126
security review identified SEC-03: login and registration have no ingress rate
limit. The infrastructure architecture is selected, but it has not been deployed
or verified.

The existing Docker image, development Compose configuration, and local image
storage adapter provide a starting point. The development Compose file publishes
the API and PostgreSQL ports on the host, so it cannot be used unchanged for the
intended production network boundary.

## Decision

### Hosting and ingress

- Amazon Web Services (AWS) is the production infrastructure provider.
- An Amazon EC2 instance running Ubuntu Server will host the deployment. Region,
  instance type, resource sizing, and detailed networking remain operational
  decisions.
- Docker Compose will define and manage the Node.js API and supporting
  containerized services, reusing the existing Docker configuration where
  appropriate.
- Nginx on EC2 will be the public HTTP/HTTPS entry point. It will terminate
  HTTPS with a valid TLS certificate and forward requests over an internal HTTP
  connection to the API. The API's internal port must not be publicly reachable.
- Nginx will apply separate ingress rate-limit policies to `POST /auth/login`
  and `POST /auth/register`. Exact rates and burst sizes require evaluation and
  testing. SEC-03 remains pending until the controls are deployed and verified.

### Database

- PostgreSQL will initially run in a Docker container on the same EC2 instance,
  with persistent storage and no direct public access to port 5432. Only the
  intended private application network may reach the database.
- Production operation must include backups, restoration testing, and a
  least-privilege database role for the application. The runtime role and
  migration role may require distinct privileges.
- Moving PostgreSQL to Amazon RDS is a possible future improvement, not part of
  this initial deployment decision.

### Product images

- A private Amazon S3 bucket is the intended production store for product image
  objects. PostgreSQL will retain image metadata and storage-neutral object
  keys, not image binaries.
- The EC2 instance will use an IAM role with only the S3 permissions required by
  the application, instead of static AWS credentials.
- Upload validation remains in the application before images are stored. An S3
  adapter must be implemented behind the existing `ImageStorage` contract. The
  current `LocalImageStorage` adapter remains available for development.
- The current image delivery route reads local files. Its behavior may need to
  be adapted for S3 while retaining the public API contract and access policy.
- PostgreSQL and S3 do not share an atomic transaction. Image replacement and
  deletion will continue to need compensation and a recovery strategy for
  interrupted operations.

## Consequences

The deployment can reuse the existing Docker image and parts of the Compose
configuration. Nginx provides direct control over TLS, routing, and ingress
rate limits. S3 separates permanent image storage from the EC2 filesystem and
provides a path for later infrastructure changes.

The team will operate Ubuntu, containers, Nginx, TLS certificates, monitoring,
and incident response. It must establish database backups and test restoration.
The deployment also provides practical experience operating these components.
EC2 and S3 incur costs. Hosting the API and PostgreSQL on one EC2 instance makes
that instance a single point of failure. S3 integration and potentially image
delivery require application work before this architecture can be deployed.
