import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { config } from './config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(here, '../migrations');

/**
 * Applies pending SQL migrations as the admin role, then makes sure the
 * restricted app role exists and has exactly the grants it needs.
 */
export async function migrate(log = console.log) {
  const client = new pg.Client({ connectionString: config.DATABASE_ADMIN_URL });
  await client.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set(
      (await client.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name),
    );
    const files = (await fs.readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
      log(`[migrate] applying ${file}`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
    await ensureAppRole(client);
  } finally {
    await client.end();
  }
}

async function ensureAppRole(client: pg.Client) {
  const url = new URL(config.DATABASE_URL);
  const role = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password) || config.APP_DB_PASSWORD;
  if (!role) throw new Error('DATABASE_URL must include a username for the app role');
  const admin = new URL(config.DATABASE_ADMIN_URL);
  if (decodeURIComponent(admin.username) === role) {
    throw new Error('DATABASE_URL and DATABASE_ADMIN_URL must use different roles (RLS needs a non-owner app role)');
  }
  const ident = client.escapeIdentifier(role);
  const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
  if (exists.rowCount === 0) {
    const pw = password ? ` PASSWORD ${client.escapeLiteral(password)}` : '';
    await client.query(`CREATE ROLE ${ident} LOGIN NOSUPERUSER NOBYPASSRLS${pw}`);
  }
  await client.query(`GRANT USAGE ON SCHEMA public TO ${ident}`);
  await client.query(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON users, documents, document_versions, chunks,
       conversations, messages, message_sources TO ${ident}`,
  );
  await client.query(`GRANT EXECUTE ON FUNCTION auth_lookup(text) TO ${ident}`);
}

// Allow `node dist/migrate.js`
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  migrate()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
