import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler, Request } from 'express';
import { eq, and } from 'drizzle-orm';
import { accounts } from '../../db/schema.js';
import type { Database } from '../../db/client.js';
import { AppError } from '../../lib/errors.js';

export function tokenMatches(actual: unknown, expected: string) {
  return (
    typeof actual === 'string' &&
    Buffer.byteLength(actual) === Buffer.byteLength(expected) &&
    timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
  );
}

export function requireUserId(req: Request) {
  if (!req.session?.userId) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
  return req.session.userId;
}

export const requireAuthentication: RequestHandler = (req, _res, next) => {
  try {
    requireUserId(req);
    next();
  } catch (error) {
    next(error);
  }
};

export function csrfProtection(webOrigin: string): RequestHandler {
  return (req, _res, next) => {
    if (
      req.get('origin') !== webOrigin ||
      !req.session?.csrfToken ||
      !tokenMatches(req.get('x-csrf-token'), req.session.csrfToken)
    ) {
      next(new AppError(403, 'CSRF_INVALID', 'Your session changed. Refresh and try again.'));
      return;
    }
    next();
  };
}

export function ownedAccount(database: Database, userId: string, accountId: string) {
  return database.db
    .select()
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.id, accountId)))
    .limit(1);
}
