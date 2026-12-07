import path from 'node:path';

import { Pool } from 'pg';

import { databaseEnv } from '@/infrastructure/config/database-env';

import { runMigrations } from '@/infrastructure/database/postgres/migrations/run-migrations';

const migrationsDirectory = path.resolve(process.cwd(), 'database/migrations');

const pool = new Pool({
  connectionString: databaseEnv.DATABASE_URL,
});

try {
  await runMigrations(pool, {
    migrationsDirectory,
  });
} catch (error: unknown) {
  const message = error instanceof Error ? error.message : 'Unknown migration error.';

  console.error(`Migration execution failed: ${message}`);

  process.exitCode = 1;
} finally {
  await pool.end();
}
