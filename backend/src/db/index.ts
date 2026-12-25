import { Pool as PgPool, PoolClient } from 'pg';
import { config } from '../config';

let pool: any = null;
let memDbInstance: any | null = null;

export function getPool(): any {
  if (pool) return pool;

  // Use in-memory pg-mem database for Vitest unit tests if no live DATABASE_URL is configured
  if (config.isTest && !process.env.DATABASE_URL) {
    // Dynamic import so esbuild does NOT bundle pg-mem into production artifacts
    const { newDb } = require('pg-mem');
    // noAstCoverageCheck: don't treat "AST parts not read by planner" (e.g. an
    // inline PRIMARY KEY on a CREATE TABLE IF NOT EXISTS that already exists) as
    // a fatal error — real Postgres accepts these fine.
    memDbInstance = newDb({ noAstCoverageCheck: true });

    memDbInstance.public.registerFunction({
      name: 'now',
      returns: memDbInstance.public.getType('timestamp' as any),
      implementation: () => new Date(),
    });

    const { Pool: MemPool } = memDbInstance.adapters.createPg();
    pool = new MemPool();
    return pool;
  }

  const connectionString = config.databaseUrl || 'postgresql://floq:floq_dev_password_2026@localhost:5432/floq_db';
  // Verify the DB certificate when its CA is supplied (DATABASE_CA_CERT = PEM text).
  // ponytail: without it TLS still encrypts but doesn't verify the server; set the CA to close that.
  const ca = process.env.DATABASE_CA_CERT;
  const ssl = !config.isProduction ? false : ca ? { ca, rejectUnauthorized: true } : { rejectUnauthorized: false };

  pool = new PgPool({
    connectionString,
    ssl,
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });

  return pool;
}

export async function query<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const p = getPool();
  const res = await p.query(sql, params);
  return res.rows as T[];
}

export async function queryOne<T = any>(sql: string, params: any[] = []): Promise<T | null> {
  const rows = await query<T>(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

export async function execute(sql: string, params: any[] = []): Promise<number> {
  const p = getPool();
  const res = await p.query(sql, params);
  return res.rowCount || 0;
}

/** "$2, $3, $4" for an IN list. (pg-mem finds nothing for `id = ANY(array)` on a primary key.) */
export const placeholders = (count: number, from: number): string => Array.from({ length: count }, (_, i) => `$${from + i}`).join(', ');

export async function transaction<T>(callback: (client: PoolClient | any) => Promise<T>): Promise<T> {
  const p = getPool();
  const client = await p.connect();

  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch {}
    throw err;
  } finally {
    if (client.release) client.release();
  }
}

export function getDatabase() {
  return {
    query,
    queryOne,
    execute,
    transaction,
  };
}
