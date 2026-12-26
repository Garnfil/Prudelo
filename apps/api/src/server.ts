import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './lib/logger.js';
import { createDatabase } from './db/client.js';
import { createFoundationRuntime } from './modules/auth/runtime.js';
import { createGoogleProvider } from './modules/auth/google.js';
import { createGmailProvider } from './modules/gmail/provider.js';
import { startRetentionCleanup } from './modules/settings/routes.js';
import { startSyncWorker } from './modules/gmail/service.js';
import { createAiRuntime } from './modules/ai/gateway.js';

const google =
  env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
    ? createGoogleProvider(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, env.GOOGLE_REDIRECT_URI)
    : undefined;
const runtime =
  env.DATABASE_URL && env.SESSION_SECRET
    ? createFoundationRuntime(
        createDatabase(),
        {
          webOrigin: new URL(env.WEB_ORIGIN).origin,
          sessionSecret: env.SESSION_SECRET,
          secureCookies: env.NODE_ENV === 'production',
          ...(env.OWNER_EMAIL ? { ownerEmail: env.OWNER_EMAIL } : {}),
          ...(env.OWNER_GOOGLE_SUB ? { ownerGoogleSubject: env.OWNER_GOOGLE_SUB } : {}),
        },
        google,
      )
    : undefined;

if (runtime && env.AI_ENABLED === 'true' && env.OPENAI_API_KEY) {
  runtime.ai = createAiRuntime(
    runtime.database,
    env.OPENAI_API_KEY,
    env.OPENAI_MODEL,
    env.AI_MONTHLY_BUDGET_USD,
    env.AI_INPUT_RATE_USD_PER_MILLION,
    env.AI_OUTPUT_RATE_USD_PER_MILLION,
  );
}

if (runtime && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.TOKEN_ENCRYPTION_KEY) {
  runtime.gmail = {
    database: runtime.database,
    key: env.TOKEN_ENCRYPTION_KEY,
    provider: createGmailProvider(
      env.GOOGLE_CLIENT_ID,
      env.GOOGLE_CLIENT_SECRET,
      env.GOOGLE_GMAIL_REDIRECT_URI,
    ),
    ...(runtime.ai ? { ai: runtime.ai } : {}),
  };
}
const stopWorker = runtime?.gmail ? startSyncWorker(runtime.gmail) : () => {};
const stopRetentionCleanup = runtime ? startRetentionCleanup(runtime.database) : () => {};
const server = createApp(runtime).listen(env.API_PORT, env.API_HOST, () => {
  logger.info({ host: env.API_HOST, port: env.API_PORT }, 'Prudelo API listening');
});

server.on('error', () => {
  stopWorker();
  stopRetentionCleanup();
  logger.error('Could not start Prudelo API. Check the host and port.');
  void (runtime?.close() ?? Promise.resolve()).finally(() => {
    process.exitCode = 1;
  });
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stopWorker();
    server.close(() => {
      void (runtime?.close() ?? Promise.resolve()).then(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
