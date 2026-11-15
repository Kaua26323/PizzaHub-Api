# Initial API Performance Baseline

## 1. Objective

Measure representative PizzaHub API operations under a controlled local workload.
NFR07 requires at least 95% of requests to finish in less than 2 seconds under normal operating conditions.
This report covers the selected workload only.

## 2. Environment

- **Execution date:** 2026-11-14
- **Host:** Linux 7.0.0-42-generic, x86_64; Intel Xeon E5-2620 v3 at 2.40 GHz (6 cores, 12 threads); 31 GiB RAM
- **Runtime:** Node.js 24.14.0, compiled `dist/server.js` built by `npm run build`; API bound to 127.0.0.1:4300 with `NODE_ENV=production`
- **Database:** PostgreSQL 17.9 Alpine in the dedicated `docker-compose.performance.yml` service, bound to 127.0.0.1:5434; database `pizzahub_performance_test`; PostgreSQL data on container tmpfs
- **Database size after the production-mode run:** 61 MB after order and session creation
- **Container limits:** No explicit CPU or memory limits (Docker `NanoCpus=0`, `Memory=0`)
- **Uploads:** Ignored `.performance-uploads/` directory dedicated to the benchmark
- **Starting dataset:** 2 users (ADMIN and STAFF), 5 categories, 50 active products with valid 1-pixel PNG files, 100 orders (25 per lifecycle status), and 200 order items (2 per order). The tiny PNG makes image throughput mainly file-open and HTTP streaming overhead.

The API and load generator ran on the same host.
The fixture is reset before each full benchmark invocation; it is not reset between scenario repetitions.
Login creates refresh sessions, and `POST /orders` creates draft orders during warm-up and measurement.
Read scenarios execute before the order-write scenario to keep their starting dataset stable.

## 3. Test Methodology

- **Tool:** Autocannon 9.0.0, called programmatically from `tests/performance/benchmark.ts`
- **Scenarios:** `GET /health`, `POST /auth/login`, `GET /products`, `GET /orders`, `GET /images/products/:imageKey`, and `POST /orders`
- **Authentication:** A seeded STAFF account logs in once to obtain a Bearer token for protected routes. Login load uses the same valid credentials and stores a fresh session for every successful request. No token, cookie, password, hash, or database credential is written to results.
- **Request validity:** Each scenario has an HTTP preflight with its expected status. Measured requests accept only that status (`200`, or `201` for order creation). Unexpected HTTP statuses and connection failures are counted separately.
- **Workload:** 10 seconds warm-up, 30 seconds measurement, 10 connections, 3 repetitions per scenario; no HTTP pipelining. `PERFORMANCE_WARMUP_SECONDS`, `PERFORMANCE_DURATION_SECONDS`, `PERFORMANCE_CONNECTIONS` (maximum 20), and `PERFORMANCE_REPETITIONS` can override the defaults.
- **Metrics:** Successful response latencies are collected individually in milliseconds. Each run reports nearest-rank P50, P95, P99, and maximum. Requests per second is successful requests divided by measured duration. The summary NFR07 check uses the **highest observed run P95**, not an average or pooled percentile. Any unexpected response, connection error, or timeout makes that scenario's NFR07 result invalid.

The one-time submit and complete transitions are excluded because a steady load would need resource rotation and could otherwise produce mostly conflicts. Repeatedly adding items to one draft order would also change the order size and contention throughout the test. The six selected scenarios cover HTTP overhead, bcrypt/session work, catalog and order reads, image delivery, and a database write.

## 4. Test Procedure

The dedicated Compose file contains no development or production volume mounts. Its database is disposable and local to the `pizzahub-performance` Compose project. Migration, seed, and benchmark commands require `NODE_ENV=production`, the dedicated localhost port/database/user, a database URL without override parameters, and the exact `.performance-uploads/` paths. The migration and seed commands verify the connected database name and user before modifying tables. The benchmark also verifies that identity before reading fixtures.

Create the ignored `.env.performance` manually from the commented **Performance benchmark** block in `.env.example`: copy that block into the new file, remove the leading `# ` from each setting, and replace `JWT_ACCESS_SECRET` and `PERFORMANCE_PASSWORD` with unique local values. Keep the dedicated database URL exactly as shown; its password matches `docker-compose.performance.yml`. Use the listed port, upload paths, and workload settings. Do not point this file at a development or production database.

The load generator uses Bearer authentication and sends no `Origin` header, so the API's production `Secure` refresh cookie and exact-origin CORS policy remain in effect. `WEB_ORIGIN` names the local browser origin allowed by CORS; it does not relax cookie security. This HTTP benchmark does not exercise browser storage of the refresh cookie.

```bash
npm ci
docker compose -f docker-compose.performance.yml -p pizzahub-performance up -d --wait database_performance
npm run migrate:performance
npm run seed:performance
npm run build
```

Start the compiled API in another terminal, bound to localhost:

```bash
./node_modules/.bin/dotenv -e .env.performance -- node --input-type=module -e "import { startServer, registerShutdownHandlers } from './dist/server.js'; registerShutdownHandlers(await startServer({ host: '127.0.0.1' }));"
```

Run the benchmark from the first terminal:

```bash
npm run test:performance
cat /tmp/pizzahub-performance-results.json
```

For a fresh full run, repeat `npm run seed:performance` before `npm run test:performance`. To stop, send `Ctrl+C` to the API terminal and run:

```bash
docker compose -f docker-compose.performance.yml -p pizzahub-performance down
```

The Compose service uses tmpfs, so stopping removes only its disposable database. The ignored image files are left in place for inspection; `npm run seed:performance` overwrites only its own fixture images. Do not use the ordinary development/test Compose project for this benchmark.

## 5. Tests Results

Measured on 2026-11-14 with the environment and workload above. The table uses the highest observed run P50/P95/P99 and maximum, the lowest observed successful req/s, and the sum of all three measured runs. These are conservative summaries of separate runs, not pooled percentiles. The JSON artifact at `/tmp/pizzahub-performance-results.json` contains each run's exact values and status-code counts.

| Endpoint                         | P50 (ms) | P95 (ms) | P99 (ms) | Max (ms) |    Req/s |    Successful / total | Errors (HTTP / connection / timeout) | NFR07 |
| -------------------------------- | -------: | -------: | -------: | -------: | -------: | --------------------: | -----------------------------------: | :---- |
| `GET /health`                    |     0.67 |     1.35 |     1.50 |     7.54 | 12,995.6 | 1,175,558 / 1,175,558 |                            0 / 0 / 0 | PASS  |
| `POST /auth/login`               |   668.48 | 1,318.06 | 1,332.68 | 1,774.10 |     11.8 |         1,076 / 1,076 |                            0 / 0 / 0 | PASS  |
| `GET /products`                  |     8.70 |    10.37 |    11.22 |    20.85 |  1,133.6 |     102,904 / 102,904 |                            0 / 0 / 0 | PASS  |
| `GET /orders`                    |    32.57 |    45.32 |    56.37 |   103.65 |    313.9 |       28,687 / 28,687 |                            0 / 0 / 0 | PASS  |
| `GET /images/products/:imageKey` |     4.54 |     6.06 |    12.63 |    47.27 |  2,068.2 |     188,170 / 188,170 |                            0 / 0 / 0 | PASS  |
| `POST /orders`                   |     3.80 |     4.61 |     6.20 |    16.14 |  2,583.9 |     233,906 / 233,906 |                            0 / 0 / 0 | PASS  |

**Per-run P95 (ms), in execution order:** health 1.35 / 1.35 / 1.34; login 1,318.06 / 1,267.33 / 1,232.42; products 10.37 / 10.20 / 10.19; orders 45.32 / 44.11 / 39.34; images 6.06 / 5.95 / 5.93; order creation 4.60 / 4.61 / 4.54. All 1,730,301 measured requests returned the expected status. The database held 318,780 orders and 1,468 auth sessions when checked after the run and one additional cookie/CORS verification login.

### Verification

| Check                                  | Result                                                                                                                                                                 |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Performance environment guard          | PASS — rejected test mode, development/production database URLs, wrong port/user, URL host override, development upload paths, and a wrong connected database identity |
| `npm run typecheck` and `npm run lint` | PASS                                                                                                                                                                   |
| `npm run build`                        | PASS                                                                                                                                                                   |
| Production cookie and CORS probe       | PASS — `__Host-` refresh cookie had `Secure`; trusted origin was allowed; untrusted preflight returned 403                                                             |
| Performance measurement                | PASS — 3 measured runs per scenario, expected statuses, no request failures                                                                                            |

## 6. Conclusion

**Production-mode result: PASS for the measured workload.** The highest observed run P95 was 1,318.06 ms for login, below the 2,000 ms NFR07 threshold. All six scenarios had zero failed requests. Login was the slowest operation; order listing was the slowest read operation after login.

The test used one local machine for the API and load generator, a small starting dataset, a tiny image, and separate steady workloads. Its order-write scenario grew the database throughout the three repetitions. The benchmark does not exercise browser storage of the production `Secure` refresh cookie. These results do not establish NFR07 compliance for every API route or a mixed production workload. No application optimization is justified by this baseline alone; login's tail latency is the first area to profile if later workloads show pressure near the threshold.
