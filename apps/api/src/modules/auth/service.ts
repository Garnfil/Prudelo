import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { accountSchema, meResponseSchema } from '@prudelo/contracts';
import { users, accounts } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import type { FoundationRuntime } from './runtime.js';
import type { GoogleIdentity } from './google.js';

export const randomToken = () => randomBytes(32).toString('base64url');

export async function loginOwner(runtime: FoundationRuntime, identity: GoogleIdentity) {
  const { ownerEmail, ownerGoogleSubject } = runtime.config;
  const allowed =
    identity.emailVerified &&
    (ownerGoogleSubject
      ? identity.subject === ownerGoogleSubject
      : identity.email.toLowerCase() === ownerEmail?.toLowerCase());
  if (!allowed)
    throw new AppError(
      403,
      'OWNER_NOT_ALLOWED',
      'This personal workspace is restricted to its owner.',
    );
  return runtime.database.db.transaction(async (tx) => {
    // Prevent two simultaneous bootstrap logins from creating separate personal owners.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('prudelo-personal-owner'))`);
    const [existing] = await tx.select().from(users).limit(1);
    if (existing && existing.googleSubject !== identity.subject) {
      throw new AppError(
        403,
        'OWNER_NOT_ALLOWED',
        'This workspace is already linked to another Google identity.',
      );
    }
    const [user] = existing
      ? await tx
          .update(users)
          .set({ email: identity.email, displayName: identity.displayName })
          .where(eq(users.id, existing.id))
          .returning()
      : await tx
          .insert(users)
          .values({
            googleSubject: identity.subject,
            email: identity.email,
            displayName: identity.displayName,
          })
          .returning();
    return user!;
  });
}

export async function currentUser(runtime: FoundationRuntime, userId: string, csrfToken: string) {
  const [user] = await runtime.database.db
    .select()
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in again to continue.');
  const owned = await runtime.database.db
    .select()
    .from(accounts)
    .where(eq(accounts.userId, userId))
    .orderBy(accounts.createdAt, accounts.id);
  return meResponseSchema.parse({
    authenticated: true,
    user: {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      timezone: user.timezone,
      importStartDate: user.importStartDate,
      weeklyLimitCentavos: user.weeklyLimitCentavos,
      setupCompleted: Boolean(user.setupCompletedAt),
    },
    accounts: owned.map((account) => accountSchema.parse(account)),
    csrfToken,
    googleLoginAvailable: runtime.googleLoginAvailable,
  });
}
