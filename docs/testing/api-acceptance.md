# API Acceptance Test

## 1. Objective

Verify that every registered PizzaHub API route meets its expected HTTP contract, including successful requests and applicable validation, authentication, authorization, missing-resource, and business-conflict scenarios.

This acceptance review reuses existing Vitest and Supertest coverage and adds focused tests only where gaps were identified.
It does not replace the project's unit or integration suites.

## 2. Environment

- **Execution date:** 2026-11-13
- **Platform:** Linux
- **Runtime:** Node.js
- **Test frameworks:** Vitest 4.1.10 and Supertest
- **Database:** PostgreSQL 17 via `docker-compose.test.yml`
- **Environment:** `.env.test` (`NODE_ENV=test`)
- **Test database safety:** `tests/setup/postgres.ts` requires a database name ending in `_test` and cleans that database between tests
- **Uploads:** Isolated temporary directories for integration tests

Development and production data were not used for this verification.

## 3. Scope

The inventory was derived from `src/main/routes.ts` and its five route-registration functions.
It contains **28 explicitly registered method/path combinations**.

- **Success:** Expected HTTP status, response envelope, and relevant persisted effects
- **Validation:** Invalid body, query, parameters, or uploaded files, where applicable
- **Authentication:** Missing or invalid credentials on protected routes
- **Authorization:** Role restrictions, where applicable
- **Resource handling:** Missing entities and important business conflicts, where applicable

Shared behavior is covered by the:
[authentication middleware tests](../../tests/http/middlewares/authenticate.test.ts)
[browser-security tests](../../tests/http/middlewares/browser-security.test.ts)
[router tests](../../tests/http/routes/router.test.ts).
CORS `OPTIONS` preflight is handled globally rather than registered as a separate route.
Unsupported method/path combinations return `404 ROUTE_NOT_FOUND`.

Successful JSON responses follow `{ success: true, data, error: null }`; errors follow `{ success: false, data: null, error: { code, message } }`.
Responses with status `204` have no body.

**Note:** `FR15` concerns the bootstrap-admin CLI command, not an HTTP endpoint; it is covered by [bootstrap-smoke.md](bootstrap-smoke.md).

## 4. Test Procedure

For each route group below, the `Scenarios verified` column summarizes the acceptance checks.
The `Evidence` column links to the relevant test files.
All listed results were recorded as passing in the original T124 execution report.

### 4.1 Health, authentication, and users

| Endpoint                    | Scenarios verified (HTTP status)                                                                                                                                  | Evidence                                                                                                                                                                                                                              | Status |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `GET /health`               | Health response (`200`)                                                                                                                                           | [Application server](../../tests/http/server/application-server.test.ts)                                                                                                                                                              | PASS   |
| `POST /auth/register`       | STAFF registration (`201`); invalid input / client-supplied role (`400`); duplicate email (`409`)                                                                 | [Identity flow](../../tests/http/middlewares/identity-flow.test.ts)                                                                                                                                                                   | PASS   |
| `POST /auth/login`          | Access token and refresh cookie (`200`); invalid body (`400`); invalid credentials (`401`)                                                                        | [Identity flow](../../tests/http/middlewares/identity-flow.test.ts), [Login controller](../../tests/http/controllers/identity/authenticate-user-controller.test.ts)                                                                   | PASS   |
| `POST /auth/refresh`        | Cookie rotation and expiry (`200`); missing, invalid, expired, revoked, or reused cookie (`401`); CSRF/origin rejection (`403`); concurrent reuse (`200` / `401`) | [Identity flow](../../tests/http/middlewares/identity-flow.test.ts), [CSRF](../../tests/http/middlewares/require-csrf.test.ts)                                                                                                        | PASS   |
| `POST /auth/logout`         | Session revocation, cookie removal, repeat logout (`204`); missing cookie (`401`); CSRF/origin rejection (`403`)                                                  | [Identity flow](../../tests/http/middlewares/identity-flow.test.ts), [CSRF](../../tests/http/middlewares/require-csrf.test.ts)                                                                                                        | PASS   |
| `POST /auth/logout-all`     | Revoke current user's sessions (`204`); missing/invalid Bearer token (`401`)                                                                                      | [Identity flow](../../tests/http/middlewares/identity-flow.test.ts), [Identity routes](../../tests/http/routes/identity-routes.test.ts)                                                                                               | PASS   |
| `GET /users/me`             | Public profile (`200`); unauthenticated or missing token subject (`401`)                                                                                          | [Identity flow](../../tests/http/middlewares/identity-flow.test.ts), [Identity routes](../../tests/http/routes/identity-routes.test.ts)                                                                                               | PASS   |
| `GET /users`                | ADMIN list and empty list (`200`); unauthenticated (`401`); STAFF denied (`403`)                                                                                  | [Identity flow](../../tests/http/middlewares/identity-flow.test.ts), [Identity routes](../../tests/http/routes/identity-routes.test.ts), [List users controller](../../tests/http/controllers/identity/list-users-controller.test.ts) | PASS   |
| `PATCH /users/:userId/role` | Role change and session revocation (`204`); invalid input (`400`); unauthenticated (`401`); STAFF/self-change denied (`403`); missing user (`404`)                | [Identity flow](../../tests/http/middlewares/identity-flow.test.ts), [Role controller](../../tests/http/controllers/identity/change-user-role-controller.test.ts), [Identity routes](../../tests/http/routes/identity-routes.test.ts) | PASS   |

### 4.2 Categories

| Endpoint                         | Scenarios verified (HTTP status)                                                                                                                         | Evidence                                                                                                                                                                                                                                                        | Status |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `GET /categories`                | List and empty list (`200`); unauthenticated (`401`)                                                                                                     | [Category flow](../../tests/http/middlewares/categories-flow.test.ts), [List controller](../../tests/http/controllers/catalog/categories/list-categories-controller.test.ts), [Category routes](../../tests/http/routes/categories-routes.test.ts)              | PASS   |
| `POST /categories`               | Normalized creation (`201`); invalid input (`400`); unauthenticated (`401`); STAFF denied (`403`); duplicate name (`409`)                                | [Category flow](../../tests/http/middlewares/categories-flow.test.ts), [Category routes](../../tests/http/routes/categories-routes.test.ts)                                                                                                                     | PASS   |
| `PATCH /categories/:categoryId`  | Rename (`204`); invalid ID/body (`400`); unauthenticated (`401`); STAFF denied (`403`); missing category (`404`); duplicate name (`409`)                 | [Category flow](../../tests/http/middlewares/categories-flow.test.ts), [Update controller](../../tests/http/controllers/catalog/categories/update-category-controller.test.ts), [Update use case](../../tests/unit/application/catalog/update-category.spec.ts) | PASS   |
| `DELETE /categories/:categoryId` | Delete unused category (`204`); invalid ID (`400`); unauthenticated (`401`); STAFF denied (`403`); missing category (`404`); referenced category (`409`) | [Category flow](../../tests/http/middlewares/categories-flow.test.ts), [Category routes](../../tests/http/routes/categories-routes.test.ts)                                                                                                                     | PASS   |

### 4.3 Products and images

| Endpoint                            | Scenarios verified (HTTP status)                                                                                                                                                                                          | Evidence                                                                                                                                                                                                                                                                                      | Status |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `GET /products`                     | List, empty list, and category filter (`200`); invalid query (`400`); unauthenticated (`401`)                                                                                                                             | [List products](../../tests/integration/http/catalog/products/list-products.test.ts), [List controller](../../tests/http/controllers/catalog/products/list-products-controller.test.ts), [Product routes](../../tests/http/routes/product-routes.test.ts)                                     | PASS   |
| `POST /products`                    | Multipart creation (`201`); invalid/missing/extra fields or images (`400`); unauthenticated (`401`); STAFF denied (`403`); missing category and cleanup (`404`); oversized image (`413`); MIME/signature mismatch (`415`) | [Create product](../../tests/integration/http/catalog/products/create-product.test.ts), [Upload validation](../../tests/integration/http/catalog/uploads/image-validation.test.ts), [Product routes](../../tests/http/routes/product-routes.test.ts)                                          | PASS   |
| `PATCH /products/:productId`        | Text/image/both updates and old-image cleanup (`204`); invalid/empty update (`400`); unauthenticated (`401`); STAFF denied (`403`); missing product/category and rollback/cleanup (`404`)                                 | [Update product](../../tests/integration/http/catalog/products/update-product.test.ts), [Update controller](../../tests/http/controllers/catalog/products/update-product-controller.test.ts), [Product routes](../../tests/http/routes/product-routes.test.ts)                                | PASS   |
| `PATCH /products/:productId/status` | Activate, deactivate, and repeat request (`204`); invalid input (`400`); unauthenticated (`401`); STAFF denied (`403`); missing product (`404`)                                                                           | [Change status](../../tests/integration/http/catalog/products/change-product-status.test.ts), [Status controller](../../tests/http/controllers/catalog/products/change-product-status-controller.test.ts), [Route errors](../../tests/integration/http/catalog/products/route-errors.test.ts) | PASS   |
| `DELETE /products/:productId`       | Delete product and image (`204`); invalid ID (`400`); unauthenticated (`401`); STAFF denied (`403`); missing product (`404`); order-history conflict (`409`)                                                              | [Delete product](../../tests/integration/http/catalog/products/delete-product.test.ts), [Delete controller](../../tests/http/controllers/catalog/products/delete-product-controller.test.ts), [Route errors](../../tests/integration/http/catalog/products/route-errors.test.ts)              | PASS   |
| `GET /images/products/:imageKey`    | Return original bytes and MIME (`200`); invalid/traversal key (`400`); unauthenticated (`401`); missing image (`404`)                                                                                                     | [Image delivery](../../tests/integration/http/catalog/uploads/image-delivery.test.ts), [Image routes](../../tests/http/routes/image-router.test.ts)                                                                                                                                           | PASS   |

### 4.4 Orders and order items

Both STAFF and ADMIN can access the order routes. The shared per-route authentication and role-dispatch checks are in [order route tests](../../tests/http/routes/order-routes.test.ts).

| Endpoint                                | Scenarios verified (HTTP status)                                                                                                                                                      | Evidence                                                                                                                                                                                                                                                                                                                                           | Status |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `POST /orders`                          | Create DRAFT with creator and optional name (`201`); invalid table number (`400`); unauthenticated (`401`)                                                                            | [Create order](../../tests/integration/http/orders/orders/create-order.test.ts), [Create controller](../../tests/http/controllers/orders/create-order-controller.test.ts), [Create use case](../../tests/unit/application/orders/create-order.spec.ts)                                                                                             | PASS   |
| `GET /orders`                           | List and status filter (`200`); invalid filter (`400`); unauthenticated (`401`)                                                                                                       | [List orders](../../tests/integration/http/orders/orders/list-orders.test.ts), [List controller](../../tests/http/controllers/orders/list-orders-controller.test.ts)                                                                                                                                                                               | PASS   |
| `GET /orders/:orderId`                  | Details, item snapshots, totals, timestamps (`200`); invalid ID (`400`); unauthenticated (`401`); missing order (`404`)                                                               | [Get order](../../tests/integration/http/orders/orders/get-order.test.ts), [Route errors](../../tests/integration/http/orders/orders/route-errors.test.ts)                                                                                                                                                                                         | PASS   |
| `POST /orders/:orderId/items`           | Add distinct item with price snapshot (`201`); invalid quantity/notes/ID (`400`); unauthenticated (`401`); missing order/product (`404`); inactive product or non-DRAFT order (`409`) | [Order items](../../tests/integration/http/orders/items/order-items.test.ts), [Route errors](../../tests/integration/http/orders/orders/route-errors.test.ts), [Lifecycle](../../tests/integration/http/orders/orders/order-lifecycle.test.ts), [Add item controller](../../tests/http/controllers/orders/add-order-item-controller.test.ts)       | PASS   |
| `PATCH /orders/:orderId/items/:itemId`  | Update quantity/notes and total (`204`); invalid/empty update (`400`); unauthenticated (`401`); missing order/item (`404`); non-DRAFT order (`409`)                                   | [Order items](../../tests/integration/http/orders/items/order-items.test.ts), [Route errors](../../tests/integration/http/orders/orders/route-errors.test.ts), [Lifecycle](../../tests/integration/http/orders/orders/order-lifecycle.test.ts), [Update item controller](../../tests/http/controllers/orders/update-order-item-controller.test.ts) | PASS   |
| `DELETE /orders/:orderId/items/:itemId` | Remove item, recalculate total (`204`); invalid ID (`400`); unauthenticated (`401`); missing order/item (`404`); non-DRAFT order (`409`)                                              | [Order items](../../tests/integration/http/orders/items/order-items.test.ts), [Route errors](../../tests/integration/http/orders/orders/route-errors.test.ts), [Lifecycle](../../tests/integration/http/orders/orders/order-lifecycle.test.ts)                                                                                                     | PASS   |
| `PATCH /orders/:orderId/submit`         | Submit nonempty DRAFT, set timestamp (`204`); invalid ID (`400`); unauthenticated (`401`); missing order (`404`); empty/already-transitioned order (`409`)                            | [Lifecycle](../../tests/integration/http/orders/orders/order-lifecycle.test.ts), [Route errors](../../tests/integration/http/orders/orders/route-errors.test.ts)                                                                                                                                                                                   | PASS   |
| `PATCH /orders/:orderId/complete`       | Complete IN_PREPARATION, set timestamp (`204`); invalid ID (`400`); unauthenticated (`401`); missing order (`404`); invalid transition (`409`)                                        | [Lifecycle](../../tests/integration/http/orders/orders/order-lifecycle.test.ts), [Route errors](../../tests/integration/http/orders/orders/route-errors.test.ts)                                                                                                                                                                                   | PASS   |
| `PATCH /orders/:orderId/cancel`         | Cancel DRAFT/IN_PREPARATION, set timestamp (`204`); invalid ID (`400`); unauthenticated (`401`); missing order (`404`); terminal-state conflict (`409`)                               | [Lifecycle](../../tests/integration/http/orders/orders/order-lifecycle.test.ts), [Route errors](../../tests/integration/http/orders/orders/route-errors.test.ts)                                                                                                                                                                                   | PASS   |

## 5. Test Results

### Acceptance summary

| Verification                           | Recorded result    |
| -------------------------------------- | ------------------ |
| Registered routes covered              | **28 / 28**        |
| Acceptance scenario groups             | **124 / 124 PASS** |
| Previously covered scenarios           | 102                |
| Scenarios completed in T124            | 22                 |
| New focused Vitest cases or assertions | 24                 |
| Failed / not covered / not run         | 0 / 0 / 0          |

### Verification commands

| Command                    | Recorded result                                 |
| -------------------------- | ----------------------------------------------- |
| `npm run docker:test`      | PASS — isolated PostgreSQL 17 container healthy |
| `npm run typecheck`        | PASS                                            |
| `npm run lint`             | PASS                                            |
| `npm run test:unit`        | PASS — 39 files, 429 tests                      |
| `npm run test:http`        | PASS — 46 files, 331 tests                      |
| `npm run test:integration` | PASS — 28 files, 254 tests                      |

**Execution note:** The initial HTTP and integration test runs were started concurrently against the same isolated database; their cleanup hooks interfered.
Those transient failures were excluded from the acceptance results. The suites were rerun sequentially and passed. Continue running the two suites sequentially unless their databases and cleanup mechanisms are isolated.

## 6. Conclusion

**Result: PASS**

All 28 registered routes and the 124 documented acceptance scenario groups were marked as verified by the T124 test execution.
Existing automated coverage was reused, and targeted tests were added for missing cases. No production defect or remaining acceptance gap was reported.

This completes **T124 — API Acceptance Matrix**.
