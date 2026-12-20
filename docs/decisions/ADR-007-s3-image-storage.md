# ADR-007: Amazon S3 for Production Product Image Storage

## Status

Accepted (Infrastructure validated; backend integration in progress)

## Context

Product image upload rules, validation, and database metadata persistence are defined in ADR-003. Currently, validated images are persisted in a local permanent directory (`uploads/products/`) backed by a Docker volume (`product_images_prod`).

In production (AWS EC2 with Docker), storing permanent media on a local volume couples image durability and backups to the EC2 instance lifecycle and prevents horizontal scaling. Additionally, `GetProductImageController` currently reads directly from `node:fs/promises`, coupling the presentation layer to the local filesystem.

## Decision

### 1. Storage Abstraction (`ImageStorage`)

- Extend the `ImageStorage` port (`src/application/services/image-storage.ts`) with `get(key: string): Promise<StoredImageStream | null>`, returning a Node.js `Readable` stream, `contentType`, and optional `contentLength`.
- `GetProductImageController` will depend on `ImageStorage` instead of `permanentDirectory` and `node:fs`.
- `null` represents a missing image (`HTTP 404 / IMAGE_NOT_FOUND`); thrown errors represent infrastructure failures (`HTTP 500`).
- Maintain two implementations selected at composition time via `IMAGE_STORAGE_PROVIDER` (`local` | `s3`, defaulting to `local`):
  - `LocalImageStorage`: used in development and test environments.
  - `S3ImageStorage`: used in production via `@aws-sdk/client-s3`, instantiated once and shared across controllers to reuse HTTP connection pooling and IMDSv2 credential caching.

### 2. S3 Infrastructure & Security

- Private bucket (`pizzahub-api-images-bucket` in `us-east-2`) with Block Public Access enabled, SSE-S3 encryption, and Object Ownership set to Bucket owner enforced.
- Object prefix `products/` is encapsulated inside `S3ImageStorage`; PostgreSQL and HTTP routes keep the infrastructure-agnostic `<uuid>.<ext>` key format.
- Authentication uses temporary credentials from the EC2 IAM Role (`PizzaHubEC2Role`) via IMDSv2 (`hop limit = 2`). No static AWS credentials (`AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`) are stored in `.env.production`.
- `database` and `tools` containers are isolated in a Docker network with `internal: true` (`db_internal`), preventing them from reaching IMDSv2 or external networks.
- IAM Policy (`PizzaHubS3ImageStoragePolicy`) grants `s3:GetObject`, `s3:PutObject`, and `s3:DeleteObject` on `products/*`, plus `s3:ListBucket` restricted via `Condition` (`s3:prefix: ["products/*"]`). Validated on EC2: missing keys under `products/` return `NoSuchKey` (404), root bucket listing returns `AccessDenied`, and real IAM errors remain distinguishable as `AccessDenied` (500).

### 3. Upload Staging, Failure Handling & Compensation

- Multipart uploads via Busboy continue staging files locally in `UPLOAD_TEMP_DIRECTORY` for size and magic-byte validation.
- `S3ImageStorage.finalize()` uploads the validated temporary file to S3 (`PutObjectCommand`) and removes the local temporary file only after upload confirmation.
- `S3ImageStorage.delete()` removes any matching local temporary file and, when deleting a permanent key, executes `DeleteObjectCommand` (idempotent).
- Compensation cleanup inside `catch` blocks in product use cases must not mask original domain/database errors (e.g., `409 PRODUCT_CONFLICT` or `404`). Cleanup failures are logged with the orphaned `imageKey`.
- Post-commit deletion of replaced or deleted product images (`UpdateProductUseCase`, `DeleteProductUseCase`) is treated as best-effort with structured error logging so an already-committed PostgreSQL transaction does not fail the HTTP response.

## Consequences

### Positive

- Product images are decoupled from the EC2 filesystem with S3 durability and private delivery through the authenticated API.
- Clean Architecture boundaries are preserved: `Application` and `Presentation` have zero dependency on `@aws-sdk/client-s3` or `node:fs`.
- Development and automated tests remain fast and offline using `LocalImageStorage` and `FakeImageStorage`.
- `NoSuchKey` vs `AccessDenied` distinction avoids extra PostgreSQL lookups on every `GET` image request.

### Negative / Trade-offs

- Images are streamed through the API container (`S3 -> Node.js -> Nginx -> Client`), consuming EC2 bandwidth and memory per concurrent download (acceptable for current scale; CloudFront or presigned URLs can be introduced later if needed).
- Failed post-commit deletes or failed rollback cleanups can leave orphaned objects in S3, requiring structured logging and eventual reconciliation/lifecycle policies.
