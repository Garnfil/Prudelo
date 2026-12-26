import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { z } from 'zod';

// Keep root .env resolution stable whether npm runs from the root or API workspace.
config({ path: fileURLToPath(new URL('../../../../.env', import.meta.url)), quiet: true });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().default(process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1'),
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
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z
    .preprocess((value) => (value === '' ? 'gpt-5.4-mini' : value), z.literal('gpt-5.4-mini'))
    .default('gpt-5.4-mini'),
  AI_ENABLED: z.enum(['true', 'false']).default('false'),
  AI_MONTHLY_BUDGET_USD: z.coerce.number().int().min(1).max(9).default(5),
  AI_INPUT_RATE_USD_PER_MILLION: z.coerce.number().positive().max(100).default(0.75),
  AI_OUTPUT_RATE_USD_PER_MILLION: z.coerce.number().positive().max(100).default(4.5),
});

const envInput = { ...process.env };
if (process.env.NODE_ENV === 'production' && process.env.PORT !== undefined)
  envInput.API_PORT = process.env.PORT;
else if (process.env.API_PORT === undefined && process.env.PORT !== undefined)
  envInput.API_PORT = process.env.PORT;

const result = envSchema.safeParse(envInput);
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
