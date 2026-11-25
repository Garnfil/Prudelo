import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { env } from '../config/env.js';
import * as schema from './schema.js';
import { logger } from '../lib/logger.js';

// Explicit initialization keeps health/startup usable before the database is configured.
export function createDatabase(connectionString = env.DATABASE_URL, options?: string) {
  if (!connectionString) throw new Error('DATABASE_URL is required for database operations.');
  const pool = new Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 3000,
    ...(options ? { options } : {}),
  });
  pool.on('error', () =>
    logger.error({ event: 'database_connection_failed' }, 'Database connection interrupted'),
  );
  return { pool, db: drizzle(pool, { schema }), close: () => pool.end() };
}

export type Database = ReturnType<typeof createDatabase>;
