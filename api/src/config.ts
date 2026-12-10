import { z } from 'zod';

const bool = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(4000),
  // App connection: a NON-superuser role, so Postgres row-level security applies.
  DATABASE_URL: z.string().min(1),
  // Admin connection: used only for migrations and for finding unfinished jobs at boot.
  DATABASE_ADMIN_URL: z.string().min(1),
  APP_DB_PASSWORD: z.string().min(8).optional(),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  COOKIE_SECURE: bool,
  UPLOAD_DIR: z.string().default('./data/uploads'),
  MAX_UPLOAD_MB: z.coerce.number().default(25),
  MAX_DOCUMENTS_PER_USER: z.coerce.number().default(200),
  MAX_PDF_PAGES: z.coerce.number().default(1000),

  // Providers. "mock" exists only for automated tests; it needs no network.
  PROVIDER: z.enum(['live', 'mock']).default('live'),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().default('claude-sonnet-5-5'),
  ANTHROPIC_FAST_MODEL: z.string().default('claude-haiku-5-5'),
  OPENAI_API_KEY: z.string().optional(),
  EMBEDDING_MODEL: z.string().default('text-embedding-3-small'),

  // Retrieval tuning
  RETRIEVAL_TOP_K: z.coerce.number().default(8),
  // Below this best cosine similarity we refuse without asking the LLM at all.
  RETRIEVAL_MIN_SIMILARITY: z.coerce.number().default(0.2),
});

export type Config = z.infer<typeof schema>;

function load(): Config {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${msg}`);
  }
  const cfg = parsed.data;
  if (cfg.PROVIDER === 'live') {
    const missing = [];
    if (!cfg.ANTHROPIC_API_KEY) missing.push('ANTHROPIC_API_KEY');
    if (!cfg.OPENAI_API_KEY) missing.push('OPENAI_API_KEY');
    if (missing.length) throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
  return cfg;
}

export const config = load();
