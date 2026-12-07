import { Pool } from 'pg';
import { env } from '@/infrastructure/config/env';

const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: env.NODE_ENV === 'production' ? 20 : 5,

  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,

  statement_timeout: 5_000,
  query_timeout: 6_000,
});

pool.on('error', (error) => {
  console.log('Unexpected PostgresSQL pool error:', error.message);
});

export { pool };
