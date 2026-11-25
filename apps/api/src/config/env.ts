import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { z } from 'zod';

// Keep root .env resolution stable whether npm runs from the root or API workspace.
config({ path: fileURLToPath(new URL('../../../../.env', import.meta.url)), quiet: true });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.url().optional(),
  WEB_ORIGIN: z.url().default('http://localhost:5173'),
  SESSION_SECRET: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(32).optional(),
  ),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_REDIRECT_URI: z.url().default('http://localhost:3001/api/auth/google/callback'),
  GOOGLE_GMAIL_REDIRECT_URI: z.url().default('http://localhost:3001/api/gmail/callback'),
  TOKEN_ENCRYPTION_KEY: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .regex(/^[a-fA-F0-9]{64}$/)
      .optional(),
  ),
  OWNER_EMAIL: z.preprocess((value) => (value === '' ? undefined : value), z.email().optional()),
  OWNER_GOOGLE_SUB: z.string().optional(),
  TRUST_PROXY_COUNT: z.coerce.number().int().min(0).max(1).default(0),
});

const result = envSchema.safeParse(process.env);
if (!result.success) {
  // Report field names, never environment values or credentials.
  throw new Error(
    `Invalid environment fields: ${result.error.issues.map((i) => i.path.join('.')).join(', ')}`,
  );
}

export const env = result.data;

if (env.NODE_ENV === 'production' && !env.WEB_ORIGIN.startsWith('https://')) {
  throw new Error('WEB_ORIGIN must use HTTPS in production.');
}
