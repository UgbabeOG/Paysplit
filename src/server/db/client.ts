import fs from 'node:fs';
import path from 'node:path';
import { Pool, type PoolClient, type QueryResult } from 'pg';
import { PGlite } from '@electric-sql/pglite';

export interface DbQueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbClient {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<DbQueryResult<T>>;
}

export interface Database {
  mode: 'postgres' | 'pglite';
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<DbQueryResult<T>>;
  transaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

class PgDatabase implements Database {
  public readonly mode = 'postgres' as const;
  private pool: Pool;

  constructor(connectionString: string) {
    const isLocal = connectionString.includes('localhost') || connectionString.includes('127.0.0.1');
    const caCert = process.env.DATABASE_SSL_CA?.trim();
    const allowInsecure = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'false';
    this.pool = new Pool({
      connectionString,
      max: 15,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ssl: isLocal
        ? undefined
        : {
            rejectUnauthorized: !allowInsecure,
            ...(caCert ? { ca: caCert } : {}),
          },
    });
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<DbQueryResult<T>> {
    const res: QueryResult = await this.pool.query(sql, params);
    return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
  }

  async transaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const wrapped: DbClient = {
        async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
          const res = await client.query(sql, params);
          return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
        },
      };
      const result = await fn(wrapped);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async ping(): Promise<boolean> {
    await this.pool.query('SELECT 1');
    return true;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

class PGliteDatabase implements Database {
  public readonly mode = 'pglite' as const;
  private db: PGlite;
  private txLock: Promise<void> = Promise.resolve();

  constructor(dataDir?: string) {
    if (dataDir && dataDir !== 'memory://') {
      fs.mkdirSync(dataDir, { recursive: true });
      const pidFile = path.join(dataDir, 'postmaster.pid');
      if (fs.existsSync(pidFile)) {
        try {
          fs.unlinkSync(pidFile);
        } catch {
          // ignore stale lock cleanup errors
        }
      }
      this.db = new PGlite(dataDir);
    } else {
      this.db = new PGlite();
    }
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<DbQueryResult<T>> {
    const res = await this.db.query<T>(sql, params);
    return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
  }

  async transaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
    // Serialize transactions for single-connection embedded PGlite instance
    let release!: () => void;
    const prev = this.txLock;
    this.txLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      await this.db.exec('BEGIN');
      const wrapped: DbClient = {
        query: async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
          const res = await this.db.query<R>(sql, params);
          return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
        },
      };
      const result = await fn(wrapped);
      await this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        await this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      release();
    }
  }

  async ping(): Promise<boolean> {
    await this.db.query('SELECT 1');
    return true;
  }

  async close(): Promise<void> {
    await this.db.close();
  }
}

export async function createDatabase(options?: {
  databaseUrl?: string;
  pgliteDir?: string;
}): Promise<Database> {
  const databaseUrl = options?.databaseUrl ?? process.env.DATABASE_URL;
  if ((!databaseUrl || databaseUrl.trim().length === 0) && process.env.NODE_ENV === 'production') {
    throw new Error('DATABASE_URL is required in production; local PGlite is development-only.');
  }

  if (databaseUrl && databaseUrl.trim().length > 0) {
    const db = new PgDatabase(databaseUrl.trim());
    await runMigrations(db);
    return db;
  }

  const pgliteDir = options?.pgliteDir ?? path.resolve(process.cwd(), '.paysplit-pgdata');
  let db = new PGliteDatabase(pgliteDir);
  try {
    await db.ping();
    await runMigrations(db);
    return db;
  } catch (err) {
    if (pgliteDir === 'memory://') {
      throw err;
    }
    console.warn(
      `[paysplit-db] Local PGlite data directory failed to initialize (${err instanceof Error ? err.message : 'unknown error'}); resetting ${pgliteDir}`,
    );
    try {
      await db.close();
    } catch {
      // ignore close error on uninitialized instance
    }
    fs.rmSync(pgliteDir, { recursive: true, force: true });
    db = new PGliteDatabase(pgliteDir);
    await db.ping();
    await runMigrations(db);
    return db;
  }
}

export async function runMigrations(db: Database): Promise<void> {
  const migrationsDir = path.resolve(process.cwd(), 'migrations');
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory not found at ${migrationsDir}`);
  }
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.up.sql'))
    .sort();

  for (const file of files) {
    const version = file.replace(/\.up\.sql$/, '');
    let alreadyApplied = false;
    try {
      const existing = await db.query<{ version: string }>(
        'SELECT version FROM schema_migrations WHERE version = $1',
        [version],
      );
      alreadyApplied = existing.rows.length > 0;
    } catch {
      // schema_migrations does not exist yet on first run
      alreadyApplied = false;
    }

    if (alreadyApplied) {
      continue;
    }

    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    await db.transaction(async (client) => {
      // Split SQL cleanly or execute statements sequentially for pg/pglite compatibility
      const statements = splitSqlStatements(sql);
      for (const stmt of statements) {
        await client.query(stmt);
      }
      await client.query(
        'INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING',
        [version],
      );
    });
  }
}

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let inSingleQuote = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (!inSingleQuote && ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') {
        i += 1;
      }
      continue;
    }
    if (ch === "'" && sql[i - 1] !== '\\') {
      inSingleQuote = !inSingleQuote;
    }
    if (!inSingleQuote && ch === ';') {
      const trimmed = current.trim();
      if (trimmed.length > 0) {
        statements.push(trimmed);
      }
      current = '';
      continue;
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail.length > 0) {
    statements.push(tail);
  }
  return statements;
}
