import pg from 'pg';
import { config } from './config.js';

/**
 * Two pools, on purpose:
 *  - `appPool` connects as a NON-superuser role. Every table holding user data has
 *    row-level security keyed on `app.user_id`, so even a query that forgets its
 *    `WHERE user_id = ...` cannot read another user's rows.
 *  - `adminPool` is used only for migrations and the boot-time scan for unfinished jobs.
 */
export const appPool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 });

// Belt and braces: every transaction also switches to the restricted role, so
// RLS applies even if DATABASE_URL were misconfigured with a privileged user.
// SET LOCAL keeps it transaction-scoped: nothing leaks between pooled sessions.
const appRole = decodeURIComponent(new URL(config.DATABASE_URL).username);
export async function begin(client: pg.PoolClient) {
  await client.query('BEGIN');
  await client.query(`SET LOCAL ROLE ${client.escapeIdentifier(appRole)}`);
}
export const adminPool = new pg.Pool({ connectionString: config.DATABASE_ADMIN_URL, max: 2 });

export type Db = pg.PoolClient;

/** Run `fn` in a transaction scoped to one user. RLS policies read `app.user_id`. */
export async function withUser<T>(userId: string, fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await appPool.connect();
  try {
    await begin(client);
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [userId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Queries that legitimately happen before we know who the user is (sign-up, login). */
export async function anonymous<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await appPool.connect();
  try {
    await begin(client);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** pgvector accepts the JSON array literal form: '[0.1,0.2,...]'. */
export function toVector(v: number[]): string {
  return `[${v.join(',')}]`;
}

export async function closePools() {
  await Promise.all([appPool.end(), adminPool.end()]);
}
