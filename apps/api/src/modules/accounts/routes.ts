import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { localDate, setupSchema } from '@prudelo/contracts';
import { accounts, users } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import type { FoundationRuntime } from '../auth/runtime.js';
import { csrfProtection, requireAuthentication, requireUserId } from '../auth/security.js';
import { currentUser } from '../auth/service.js';
import { seedCategories } from '../transactions/service.js';

export function setupRoutes(runtime: FoundationRuntime) {
  const router = Router();
  router.post(
    '/setup',
    requireAuthentication,
    csrfProtection(runtime.config.webOrigin),
    async (req, res) => {
      const parsed = setupSchema.safeParse(req.body);
      if (!parsed.success)
        throw new AppError(
          400,
          'SETUP_INVALID',
          parsed.error.issues[0]?.message ?? 'Check your setup details.',
        );
      const input = parsed.data;
      if (input.importStartDate > localDate(input.timezone))
        throw new AppError(400, 'START_DATE_FUTURE', 'The start date cannot be in the future.');
      const userId = requireUserId(req);
      await runtime.database.db.transaction(async (tx) => {
        const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
        if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in again to continue.');
        if (user.setupCompletedAt)
          throw new AppError(
            409,
            'SETUP_ALREADY_COMPLETED',
            'Setup is already saved. Refresh to see your accounts.',
          );
        await tx.insert(accounts).values(
          input.accounts.map((account) => ({
            ...account,
            userId,
            openingDate: input.importStartDate,
            currency: 'PHP',
          })),
        );
        await tx
          .update(users)
          .set({
            timezone: input.timezone,
            importStartDate: input.importStartDate,
            weeklyLimitCentavos: input.weeklyLimitCentavos,
            setupCompletedAt: new Date(),
          })
          .where(eq(users.id, userId));
        await seedCategories(tx, userId);
      });
      res.status(201).json(await currentUser(runtime, userId, req.session.csrfToken!));
    },
  );
  return router;
}
