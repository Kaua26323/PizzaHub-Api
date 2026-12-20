import path from 'node:path';
import type { Pool } from 'pg';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  assertPerformanceDatabaseIdentity,
  assertPerformanceEnvironment,
  uploadRoot,
} from '../../performance/safety';

describe('performance environment safety', () => {
  afterEach(() => vi.unstubAllEnvs());

  function validEnvironment(): void {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv(
      'DATABASE_URL',
      'postgresql://pizzahub_performance:local-performance-only@127.0.0.1:5434/pizzahub_performance_test',
    );
    vi.stubEnv('UPLOAD_DIRECTORY', path.join(uploadRoot, 'products'));
    vi.stubEnv('UPLOAD_TEMP_DIRECTORY', path.join(uploadRoot, 'tmp', 'products'));
  }

  it('accepts only the dedicated production-mode benchmark environment', () => {
    validEnvironment();

    expect(assertPerformanceEnvironment).not.toThrow();
  });

  it.each([
    ['test mode', 'NODE_ENV', 'test'],
    [
      'development database',
      'DATABASE_URL',
      'postgresql://postgres:postgres@127.0.0.1:5432/pizzahub',
    ],
    [
      'production database',
      'DATABASE_URL',
      'postgresql://postgres:postgres@db.example.com:5432/pizzahub',
    ],
    [
      'wrong local port',
      'DATABASE_URL',
      'postgresql://pizzahub_performance:local-performance-only@127.0.0.1:5432/pizzahub_performance_test',
    ],
    [
      'wrong database user',
      'DATABASE_URL',
      'postgresql://postgres:local-performance-only@127.0.0.1:5434/pizzahub_performance_test',
    ],
    [
      'overridden database host',
      'DATABASE_URL',
      'postgresql://pizzahub_performance:local-performance-only@127.0.0.1:5434/pizzahub_performance_test?host=db.example.com',
    ],
    ['development uploads', 'UPLOAD_DIRECTORY', 'uploads/products'],
    ['development temporary uploads', 'UPLOAD_TEMP_DIRECTORY', 'uploads/tmp/products'],
  ])('rejects %s before database access', (_reason, key, value) => {
    validEnvironment();
    vi.stubEnv(key, value);

    expect(assertPerformanceEnvironment).toThrow(
      'Refusing performance database operation',
    );
  });

  it('rejects a connected database with the wrong identity', async () => {
    const pool = {
      query: vi.fn().mockResolvedValue({
        rows: [{ current_database: 'pizzahub', current_user: 'pizzahub_performance' }],
      }),
    } as unknown as Pool;

    await expect(assertPerformanceDatabaseIdentity(pool)).rejects.toThrow(
      'Connected PostgreSQL identity does not match',
    );
  });
});
