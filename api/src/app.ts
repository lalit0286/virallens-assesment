import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import multer from 'multer';
import { ZodError } from 'zod';
import { authRouter } from './auth.js';
import { config } from './config.js';
import { HttpError } from './errors.js';
import { conversationsRouter } from './routes/conversations.js';
import { chunksRouter, documentsRouter } from './routes/documents.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  // CSRF defence: cookies are SameSite=Lax, and every state-changing request must
  // carry a custom header, which a cross-site form or image cannot send.
  app.use((req, _res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('x-doclens') !== '1') {
      throw new HttpError(403, 'Missing request header.');
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });
  app.use('/api/auth', authRouter());
  app.use('/api/documents', documentsRouter());
  app.use('/api/chunks', chunksRouter());
  app.use('/api/conversations', conversationsRouter());
  app.use('/api', (_req, _res) => {
    throw new HttpError(404, 'Not found.');
  });

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message, code: err.code, ...err.details });
      return;
    }
    if (err instanceof ZodError) {
      res.status(400).json({ error: err.issues[0]?.message ?? 'Invalid request.' });
      return;
    }
    if (err instanceof multer.MulterError) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? `Files can be at most ${config.MAX_UPLOAD_MB} MB.` : 'Upload failed.';
      res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: msg });
      return;
    }
    if ((err as { type?: string })?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON.' });
      return;
    }
    console.error('[api] unhandled error', err);
    res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
  });
  return app;
}
