/**
 * Starts an in-process Postgres (PGlite + pgvector) that speaks the wire
 * protocol, so the real `pg` code paths, migrations and RLS policies run
 * without Docker. Model providers are replaced by deterministic mocks.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

const port = 56000 + Math.floor(Math.random() * 1000);
const db = await PGlite.create({ extensions: { vector } });
const server = new PGLiteSocketServer({ db, port, host: '127.0.0.1', maxConnections: 50 } as never);
await server.start();

Object.assign(process.env, {
  NODE_ENV: 'test',
  PROVIDER: 'mock',
  DATABASE_URL: `postgres://doclens_app:app-password@127.0.0.1:${port}/postgres`,
  DATABASE_ADMIN_URL: `postgres://postgres:postgres@127.0.0.1:${port}/postgres`,
  JWT_SECRET: 'test-secret-test-secret-test-secret-123',
  UPLOAD_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'doclens-test-')),
});
