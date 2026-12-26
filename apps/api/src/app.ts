import express from 'express';
import { fileURLToPath } from 'node:url';
import type { ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { ApiError, HealthResponse } from '@prudelo/contracts';
import { logger } from './lib/logger.js';
import { AppError } from './lib/errors.js';
import { authRoutes } from './modules/auth/routes.js';
import { setupRoutes } from './modules/accounts/routes.js';
import type { FoundationRuntime } from './modules/auth/runtime.js';
import { env } from './config/env.js';
import { ZodError } from 'zod';
import { financeRoutes } from './modules/transactions/routes.js';
import { proposalRoutes } from './modules/proposals/routes.js';
import { obligationRoutes } from './modules/obligations/routes.js';
import { gmailRoutes } from './modules/gmail/routes.js';
import { chatRoutes } from './modules/chat/routes.js';
import { settingsRoutes } from './modules/settings/routes.js';

export function createApp(runtime?: FoundationRuntime) {
  const app = express();
  app.disable('x-powered-by');
  if (env.TRUST_PROXY_COUNT) app.set('trust proxy', env.TRUST_PROXY_COUNT);
  app.use(helmet());
  app.use(
    pinoHttp({
      logger,
      // Avoid logging URLs, headers, bodies, or OAuth query parameters.
      serializers: {
        req: (req) => ({ id: req.id, method: req.method }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    }),
  );
  app.use(express.json({ limit: '32kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'prudelo-api' } satisfies HealthResponse);
  });

  app.get('/api/ready', async (_req, res) => {
    try {
      if (!runtime) throw new Error('Database/session configuration missing.');
      const result = await runtime.database.pool.query(
        "SELECT to_regclass('users') AS users, to_regclass('accounts') AS accounts, to_regclass('sessions') AS sessions, to_regclass('transactions') AS transactions, to_regclass('account_movements') AS movements, to_regclass('categories') AS categories, to_regclass('weekly_budgets') AS budgets, to_regclass('audit_entries') AS audit, to_regclass('proposals') AS proposals, to_regclass('obligations') AS obligations, to_regclass('obligation_payments') AS payments, to_regclass('gmail_connections') AS gmail, to_regclass('sync_jobs') AS sync_jobs, to_regclass('import_messages') AS imports, to_regclass('ai_usage') AS ai_usage, to_regclass('chat_turns') AS chat_turns, to_regclass('chat_request_tombstones') AS chat_tombstones, to_regclass('budget_advice') AS budget_advice, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'sync_jobs' AND column_name = 'retry_import_id') AS retry_import_id",
      );
      if (!result.rows[0] || Object.values(result.rows[0]).some((table) => !table))
        throw new Error('Migrations required.');
      res.json({ status: 'ready' });
    } catch {
      res.status(503).json({
        error: {
          code: 'NOT_READY',
          message: 'Start PostgreSQL, configure sessions, and apply migrations.',
        },
      });
    }
  });

  if (runtime) {
    app.use('/api', runtime.sessionMiddleware);
    app.use('/api', authRoutes(runtime));
    app.use('/api', setupRoutes(runtime));
    app.use('/api', financeRoutes(runtime));
    app.use('/api', proposalRoutes(runtime));
    app.use('/api', obligationRoutes(runtime));
    app.use('/api', gmailRoutes(runtime));
    app.use('/api', chatRoutes(runtime));
    app.use('/api', settingsRoutes(runtime));
  } else {
    app.get('/api/me', (_req, res) =>
      res.set('Cache-Control', 'no-store').json({
        authenticated: false,
        user: null,
        accounts: [],
        csrfToken: null,
        googleLoginAvailable: false,
      }),
    );
    app.use(['/api/auth', '/api/setup', '/api/logout'], () => {
      throw new AppError(
        503,
        'AUTH_NOT_CONFIGURED',
        'Run local setup, start PostgreSQL, and apply migrations first.',
      );
    });
  }

  if (env.NODE_ENV === 'production') {
    const webDirectory = fileURLToPath(new URL('../../web/dist/', import.meta.url));
    const webEntry = fileURLToPath(new URL('../../web/dist/index.html', import.meta.url));
    app.use(express.static(webDirectory));
    app.get(/^(?!\/api(?:\/|$)).*/, (req, res, next) => {
      if (!req.accepts('html') || req.path.includes('.')) return next();
      res.sendFile(webEntry);
    });
  }

  app.use((_req, res) => {
    res
      .status(404)
      .json({ error: { code: 'NOT_FOUND', message: 'Route not found.' } } satisfies ApiError);
  });

  const errorHandler: ErrorRequestHandler = (error: unknown, req, res, _next) => {
    if (error instanceof ZodError) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: error.issues[0]?.message ?? 'Check the submitted details.',
        },
      });
      return;
    }
    const status =
      typeof error === 'object' && error !== null && 'status' in error ? Number(error.status) : 500;
    const isClientError = Number.isInteger(status) && status >= 400 && status < 500;
    if (!isClientError) req.log.error({ event: 'request_failed' }, 'Request failed');
    res.status(error instanceof AppError ? error.status : isClientError ? status : 500).json({
      error: {
        code:
          error instanceof AppError
            ? error.code
            : isClientError
              ? 'INVALID_REQUEST'
              : 'INTERNAL_ERROR',
        message:
          error instanceof AppError
            ? error.message
            : isClientError
              ? 'Invalid request.'
              : 'An unexpected error occurred.',
      },
    } satisfies ApiError);
  };
  app.use(errorHandler);
  return app;
}
