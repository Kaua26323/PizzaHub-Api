import { describe, expect, it } from 'vitest';

import { pool } from '@/infrastructure/database/postgres/connection/pool';

describe('PostgreSQL connection pool', () => {
  it('should execute a simple database query', async () => {
    const result = await pool.query('SELECT 1 AS value');

    expect(result.rows).toEqual([{ value: 1 }]);
  });

  it('should cancel queries exceeding the statement timeout', async () => {
    await expect(pool.query('SELECT pg_sleep(10)')).rejects.toMatchObject({
      code: '57014',
    });
  }, 15_000);
});
