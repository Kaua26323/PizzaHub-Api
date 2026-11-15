import autocannon from 'autocannon';
import { writeFile } from 'node:fs/promises';

import { Pool } from 'pg';

import {
  assertPerformanceEnvironment,
  assertPerformanceDatabaseIdentity,
} from './safety';

assertPerformanceEnvironment();

function positiveInteger(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);

  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer.`);
  }

  return value;
}

const warmup = positiveInteger('PERFORMANCE_WARMUP_SECONDS', 10);
const duration = positiveInteger('PERFORMANCE_DURATION_SECONDS', 30);
const connections = positiveInteger('PERFORMANCE_CONNECTIONS', 10);
const repetitions = positiveInteger('PERFORMANCE_REPETITIONS', 3);

if (connections > 20) {
  throw new Error('Limit PERFORMANCE_CONNECTIONS to 20 for this baseline.');
}

const baseUrl = process.env.PERFORMANCE_BASE_URL ?? 'http://127.0.0.1:4300';

if (baseUrl !== 'http://127.0.0.1:4300') {
  throw new Error('Performance API must use the dedicated localhost:4300 endpoint.');
}

const password = process.env.PERFORMANCE_PASSWORD;

if (!password) {
  throw new Error('PERFORMANCE_PASSWORD is required.');
}

type Scenario = {
  name: string;
  path: string;
  method: 'GET' | 'POST';
  expectedStatus: number;
  headers?: Record<string, string>;
  body?: string;
};

type Run = {
  repetition: number;
  total: number;
  successful: number;
  unexpected: number;
  connectionErrors: number;
  timeouts: number;
  requestsPerSecond: number;
  p50Ms: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  maxMs: number | null;
  statusCodes: Record<string, number>;
};

function percentile(sorted: number[], percent: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.ceil(sorted.length * percent) - 1] ?? null;
}

async function preflight(scenario: Scenario): Promise<void> {
  const response = await fetch(baseUrl + scenario.path, {
    method: scenario.method,
    ...(scenario.headers && { headers: scenario.headers }),
    ...(scenario.body && { body: scenario.body }),
    signal: AbortSignal.timeout(10_000),
  });

  await response.arrayBuffer();

  if (response.status !== scenario.expectedStatus) {
    throw new Error(
      `${scenario.name}: preflight returned HTTP ${response.status}, expected ${scenario.expectedStatus}.`,
    );
  }
}

function runLoad(
  scenario: Scenario,
  seconds: number,
  collect: boolean,
  repetition: number,
): Promise<Run> {
  return new Promise((resolve, reject) => {
    const latencies: number[] = [];
    const statusCodes: Record<string, number> = {};
    let successful = 0;
    let unexpected = 0;

    const instance = autocannon(
      {
        url: baseUrl + scenario.path,
        method: scenario.method,
        headers: scenario.headers,
        body: scenario.body,
        connections,
        duration: seconds,
        pipelining: 1,
        timeout: 10,
      },
      () => {},
    );

    instance.on('response', (_client, status, _bytes, elapsed) => {
      if (!collect) return;
      statusCodes[status] = (statusCodes[status] ?? 0) + 1;
      if (status === scenario.expectedStatus) {
        successful++;
        latencies.push(elapsed);
      } else unexpected++;
    });
    instance.on('error', reject);
    instance.on('done', (result) => {
      if (collect) latencies.sort((a, b) => a - b);
      const transportFailures = result.errors;
      resolve({
        repetition,
        total: successful + unexpected + transportFailures,
        successful,
        unexpected,
        connectionErrors: Math.max(0, transportFailures - result.timeouts),
        timeouts: result.timeouts,
        requestsPerSecond: collect ? successful / result.duration : 0,
        p50Ms: collect ? percentile(latencies, 0.5) : null,
        p95Ms: collect ? percentile(latencies, 0.95) : null,
        p99Ms: collect ? percentile(latencies, 0.99) : null,
        maxMs: collect ? (latencies.at(-1) ?? null) : null,
        statusCodes,
      });
    });
  });
}

let imageKey: string;
const database = new Pool({ connectionString: process.env.DATABASE_URL });

try {
  await assertPerformanceDatabaseIdentity(database);
  const image = await database.query<{ image_key: string }>(
    'SELECT image_key FROM products ORDER BY name LIMIT 1',
  );

  if (!image.rows[0]) {
    throw new Error('Performance fixtures are missing. Run setup first.');
  }

  imageKey = image.rows[0].image_key;
} finally {
  await database.end();
}

const loginBody = JSON.stringify({ email: 'staff@performance.invalid', password });
const loginResponse = await fetch(baseUrl + '/auth/login', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: loginBody,
  signal: AbortSignal.timeout(10_000),
});

if (loginResponse.status !== 200) {
  throw new Error(`Fixture login failed with HTTP ${loginResponse.status}.`);
}
const loginData = (await loginResponse.json()) as { data?: { accessToken?: string } };
const token = loginData.data?.accessToken;

if (!token) {
  throw new Error('Fixture login did not return an access token.');
}

const authorized = { authorization: `Bearer ${token}` };
const scenarios: Scenario[] = [
  { name: 'GET /health', path: '/health', method: 'GET', expectedStatus: 200 },
  {
    name: 'POST /auth/login',
    path: '/auth/login',
    method: 'POST',
    expectedStatus: 200,
    headers: { 'content-type': 'application/json' },
    body: loginBody,
  },
  {
    name: 'GET /products',
    path: '/products',
    method: 'GET',
    expectedStatus: 200,
    headers: authorized,
  },
  {
    name: 'GET /orders',
    path: '/orders',
    method: 'GET',
    expectedStatus: 200,
    headers: authorized,
  },
  {
    name: 'GET /images/products/:imageKey',
    path: `/images/products/${imageKey}`,
    method: 'GET',
    expectedStatus: 200,
    headers: authorized,
  },
  {
    name: 'POST /orders',
    path: '/orders',
    method: 'POST',
    expectedStatus: 201,
    headers: { ...authorized, 'content-type': 'application/json' },
    body: JSON.stringify({ tableNumber: 1, customerName: 'Performance Customer' }),
  },
];

const results: Array<{
  scenario: string;
  runs: Run[];
  worstP95Ms: number | null;
  nfr07: string;
}> = [];

for (const scenario of scenarios) {
  await preflight(scenario);
  const runs: Run[] = [];
  for (let repetition = 1; repetition <= repetitions; repetition++) {
    console.log(`${scenario.name}: warm-up ${repetition}/${repetitions}`);
    await runLoad(scenario, warmup, false, repetition);
    console.log(`${scenario.name}: measuring ${repetition}/${repetitions}`);
    const run = await runLoad(scenario, duration, true, repetition);
    runs.push(run);
    console.log(
      `${scenario.name} run ${repetition}: ${run.successful}/${run.total} successful, p95 ${run.p95Ms ?? 'N/A'} ms, ${run.requestsPerSecond.toFixed(1)} req/s`,
    );
  }
  const valid = runs.every(
    (run) =>
      run.total > 0 &&
      run.unexpected === 0 &&
      run.connectionErrors === 0 &&
      run.timeouts === 0 &&
      run.p95Ms !== null,
  );
  const worstP95Ms = valid ? Math.max(...runs.map((run) => run.p95Ms ?? 0)) : null;
  results.push({
    scenario: scenario.name,
    runs,
    worstP95Ms,
    nfr07: !valid
      ? 'INVALID'
      : worstP95Ms !== null && worstP95Ms < 2000
        ? 'PASS'
        : 'FAIL',
  });
}

const report = {
  date: new Date().toISOString(),
  tool: 'autocannon',
  settings: {
    warmupSeconds: warmup,
    durationSeconds: duration,
    connections,
    repetitions,
  },
  results,
};
const output =
  process.env.PERFORMANCE_RESULTS_FILE ?? '/tmp/pizzahub-performance-results.json';
await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'w' });
console.log(`Results saved to ${output}`);
