import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';
import { runMigrations } from '../../src/infrastructure/database/postgres/migrations/run-migrations';

import {
  assertPerformanceEnvironment,
  assertPerformanceDatabaseIdentity,
} from './safety';

assertPerformanceEnvironment();

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const migrationsDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../database/migrations',
);
try {
  await assertPerformanceDatabaseIdentity(pool);
  await runMigrations(pool, { migrationsDirectory });
  console.log('Performance database migrations applied.');
} finally {
  await pool.end();
}
