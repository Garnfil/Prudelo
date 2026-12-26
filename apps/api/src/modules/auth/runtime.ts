import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import type { Database } from '../../db/client.js';
import type { GoogleProvider, OAuthAttempt } from './google.js';
import { logger } from '../../lib/logger.js';
import type { GmailRuntime } from '../gmail/service.js';
import type { AiRuntime } from '../ai/gateway.js';

declare module 'express-session' {
  interface SessionData {
    userId?: string;
    csrfToken?: string;
    oauth?: OAuthAttempt;
    gmailOAuth?: OAuthAttempt & { userId: string; generation: number };
  }
}

export type FoundationConfig = {
  webOrigin: string;
  sessionSecret: string;
  secureCookies: boolean;
  ownerEmail?: string;
  ownerGoogleSubject?: string;
};

export function createFoundationRuntime(
  database: Database,
  config: FoundationConfig,
  google?: GoogleProvider,
  schemaName = 'public',
) {
  const Store = connectPgSimple(session);
  const store = new Store({
    pool: database.pool,
    tableName: 'sessions',
    schemaName,
    createTableIfMissing: false,
    pruneSessionInterval: 15 * 60,
    errorLog: () => logger.error({ event: 'session_store_failed' }, 'Session storage unavailable'),
  });
  store.on('error', () =>
    logger.error({ event: 'session_store_failed' }, 'Session storage unavailable'),
  );
  return {
    database,
    config,
    google,
    gmail: undefined as GmailRuntime | undefined,
    ai: undefined as AiRuntime | undefined,
    sessionMiddleware: session({
      store,
      secret: config.sessionSecret,
      name: 'prudelo.sid',
      resave: false,
      saveUninitialized: false,
      unset: 'destroy',
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: config.secureCookies,
        maxAge: 7 * 24 * 60 * 60 * 1000,
        path: '/',
      },
    }),
    googleLoginAvailable: Boolean(google && (config.ownerEmail || config.ownerGoogleSubject)),
    close: async () => {
      store.close();
      await database.close();
    },
  };
}
export type FoundationRuntime = ReturnType<typeof createFoundationRuntime>;
