import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const uploadRoot = path.join(root, '.performance-uploads');

export function assertPerformanceEnvironment(): void {
  const databaseUrl = new URL(process.env.DATABASE_URL ?? 'postgres://invalid/invalid');
  const uploadDirectory = path.resolve(process.env.UPLOAD_DIRECTORY ?? '');
  const temporaryDirectory = path.resolve(process.env.UPLOAD_TEMP_DIRECTORY ?? '');

  if (
    process.env.NODE_ENV !== 'production' ||
    databaseUrl.protocol !== 'postgresql:' ||
    databaseUrl.search !== '' ||
    databaseUrl.hash !== '' ||
    !['localhost', '127.0.0.1'].includes(databaseUrl.hostname) ||
    databaseUrl.port !== '5434' ||
    databaseUrl.pathname !== '/pizzahub_performance_test' ||
    decodeURIComponent(databaseUrl.username) !== 'pizzahub_performance' ||
    uploadDirectory !== path.join(uploadRoot, 'products') ||
    temporaryDirectory !== path.join(uploadRoot, 'tmp', 'products')
  ) {
    throw new Error(
      'Refusing performance database operation: use the dedicated localhost:5434 database and upload directories.',
    );
  }
}

export async function assertPerformanceDatabaseIdentity(pool: Pool): Promise<void> {
  const target = await pool.query<{ current_database: string; current_user: string }>(
    'SELECT current_database(), current_user',
  );
  if (
    target.rows[0]?.current_database !== 'pizzahub_performance_test' ||
    target.rows[0]?.current_user !== 'pizzahub_performance'
  ) {
    throw new Error(
      'Connected PostgreSQL identity does not match the dedicated performance database.',
    );
  }
}
