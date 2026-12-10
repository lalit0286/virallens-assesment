import bcrypt from 'bcryptjs';
import type { NextFunction, Request, Response } from 'express';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from './config.js';
import { anonymous, withUser } from './db.js';
import { HttpError } from './errors.js';
import { removeUserDir } from './storage.js';

const COOKIE = 'doclens_session';
const SESSION_DAYS = 7;

declare module 'express-serve-static-core' {
  interface Request {
    userId?: string;
  }
}

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
});

function setSession(res: Response, userId: string) {
  const token = jwt.sign({ sub: userId }, config.JWT_SECRET, { algorithm: 'HS256', expiresIn: `${SESSION_DAYS}d` });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.COOKIE_SECURE,
    maxAge: SESSION_DAYS * 24 * 3600 * 1000,
    path: '/',
  });
}

/**
 * Verifies the session cookie and that the account still exists, so a deleted
 * account's cookie stops working immediately even though JWTs are stateless.
 */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = req.cookies?.[COOKIE];
  if (!token) throw new HttpError(401, 'Please sign in.');
  let sub: string;
  try {
    sub = (jwt.verify(token, config.JWT_SECRET, { algorithms: ['HS256'] }) as { sub: string }).sub;
  } catch {
    throw new HttpError(401, 'Your session has expired. Please sign in again.');
  }
  const exists = await withUser(sub, (db) => db.query('SELECT 1 FROM users WHERE id = $1', [sub]));
  if (!exists.rowCount) throw new HttpError(401, 'Please sign in.');
  req.userId = sub;
  next();
}

// Same cost for unknown emails as for wrong passwords, so login timing does not reveal accounts.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

export function authRouter() {
  const r = Router();
  const limiter = rateLimit({ windowMs: 15 * 60_000, limit: config.NODE_ENV === 'test' ? 1000 : 20, standardHeaders: true, legacyHeaders: false });

  r.post('/signup', limiter, async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    const hash = await bcrypt.hash(password, 12);
    const user = await anonymous(async (db) => {
      try {
        // RLS lets anyone insert a user row but not read it back, so the id is generated here.
        const id = crypto.randomUUID();
        await db.query('INSERT INTO users (id, email, password_hash) VALUES ($1, $2, $3)', [id, email, hash]);
        return { id };
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw new HttpError(409, 'An account with this email already exists.');
        }
        throw err;
      }
    });
    setSession(res, user.id);
    res.status(201).json({ user: { id: user.id, email } });
  });

  r.post('/login', limiter, async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    const row = await anonymous(async (db) => (await db.query('SELECT id, password_hash FROM auth_lookup($1)', [email])).rows[0]);
    const ok = await bcrypt.compare(password, row?.password_hash ?? DUMMY_HASH);
    if (!row || !ok) throw new HttpError(401, 'Incorrect email or password.');
    setSession(res, row.id);
    res.json({ user: { id: row.id, email } });
  });

  r.post('/logout', (_req, res) => {
    res.clearCookie(COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  r.get('/me', requireAuth, async (req, res) => {
    const user = await withUser(req.userId!, async (db) => (await db.query('SELECT id, email FROM users WHERE id = $1', [req.userId])).rows[0]);
    res.json({ user });
  });

  /** Deletes the account and everything derived from it: files, chunks, embeddings, chats. */
  r.delete('/account', requireAuth, async (req, res) => {
    const { password } = z.object({ password: z.string() }).parse(req.body);
    const userId = req.userId!;
    await withUser(userId, async (db) => {
      const { rows } = await db.query('SELECT password_hash FROM users WHERE id = $1', [userId]);
      if (!rows[0] || !(await bcrypt.compare(password, rows[0].password_hash))) {
        throw new HttpError(403, 'Incorrect password.');
      }
      await db.query('DELETE FROM users WHERE id = $1', [userId]); // cascades to every table
    });
    await removeUserDir(userId);
    res.clearCookie(COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  return r;
}
