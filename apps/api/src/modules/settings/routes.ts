import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FoundationRuntime } from '../auth/runtime.js';
import { csrfProtection, requireAuthentication, requireUserId } from '../auth/security.js';
import { AppError } from '../../lib/errors.js';
import {
  accounts,
  accountMovements,
  aiUsage,
  auditEntries,
  budgetAdvice,
  categories,
  chatTurns,
  gmailConnections,
  importMessages,
  obligationPayments,
  obligations,
  proposals,
  transactions,
  users,
  weeklyBudgets,
} from '../../db/schema.js';
import { eq } from 'drizzle-orm';
import { logger } from '../../lib/logger.js';
import { evictMailbox } from '../gmail/service.js';

const settingsInput = z
  .object({
    chatRetentionDays: z.number().int().min(1).max(3650).nullable(),
    excerptRetentionDays: z.number().int().min(1).max(3650).nullable(),
  })
  .strict();

async function purgeExpired(database: FoundationRuntime['database']) {
  const owners = await database.db.select({ id: users.id }).from(users);
  for (const owner of owners)
    await database.db.transaction(async (tx) => {
      const [current] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, owner.id))
        .for('update');
      if (!current) return;
      await tx.execute(sql`insert into chat_request_tombstones (user_id, client_request_id, request_hash)
      select c.user_id, c.client_request_id, c.request_hash from chat_turns c join users u on u.id = c.user_id
      where c.user_id = ${owner.id}::uuid and u.chat_retention_days is not null and c.created_at < now() - make_interval(days => u.chat_retention_days)
      on conflict (user_id, client_request_id) do nothing`);
      await tx.execute(
        sql`delete from chat_turns c using users u where c.user_id = ${owner.id}::uuid and c.user_id = u.id and u.chat_retention_days is not null and c.created_at < now() - make_interval(days => u.chat_retention_days)`,
      );
      await tx.execute(
        sql`update proposals p set source_excerpt = '' from users u where p.user_id = ${owner.id}::uuid and p.user_id = u.id and u.excerpt_retention_days is not null and p.source_excerpt <> '' and p.created_at < now() - make_interval(days => u.excerpt_retention_days)`,
      );
      await tx.execute(
        sql`update import_messages i set excerpt = '' from users u where i.user_id = ${owner.id}::uuid and i.user_id = u.id and u.excerpt_retention_days is not null and i.excerpt <> '' and i.created_at < now() - make_interval(days => u.excerpt_retention_days)`,
      );
    });
}

export function startRetentionCleanup(database: FoundationRuntime['database']) {
  const run = () =>
    void purgeExpired(database).catch(() =>
      logger.error({ event: 'retention_cleanup_failed' }, 'Retention cleanup failed'),
    );
  run();
  const timer = setInterval(run, 60 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}

export function settingsRoutes(runtime: FoundationRuntime) {
  const router = Router();
  router.use('/settings', requireAuthentication, (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/settings', async (req, res) => {
    const result = await runtime.database.pool.query(
      'SELECT chat_retention_days AS "chatRetentionDays", excerpt_retention_days AS "excerptRetentionDays" FROM users WHERE id = $1',
      [requireUserId(req)],
    );
    if (!result.rows[0]) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in again to continue.');
    res.json(result.rows[0]);
  });
  router.get('/settings/export', async (req, res) => {
    const userId = requireUserId(req);
    const snapshot = await runtime.database.db.transaction(async (tx) => {
      await tx.execute(sql`set transaction isolation level repeatable read read only`);
      const [owner] = await tx
        .select({
          email: users.email,
          displayName: users.displayName,
          timezone: users.timezone,
          importStartDate: users.importStartDate,
          weeklyLimitCentavos: users.weeklyLimitCentavos,
          setupCompletedAt: users.setupCompletedAt,
          chatRetentionDays: users.chatRetentionDays,
          excerptRetentionDays: users.excerptRetentionDays,
        })
        .from(users)
        .where(eq(users.id, userId));
      if (!owner) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in again to continue.');
      const ownedAccounts = await tx.select().from(accounts).where(eq(accounts.userId, userId));
      const ownedCategories = await tx
        .select()
        .from(categories)
        .where(eq(categories.userId, userId));
      const ownedTransactions = await tx
        .select()
        .from(transactions)
        .where(eq(transactions.userId, userId));
      const movements = await tx
        .select()
        .from(accountMovements)
        .where(eq(accountMovements.userId, userId));
      const budgets = await tx.select().from(weeklyBudgets).where(eq(weeklyBudgets.userId, userId));
      const ownedProposals = await tx.select().from(proposals).where(eq(proposals.userId, userId));
      const ownedObligations = await tx
        .select()
        .from(obligations)
        .where(eq(obligations.userId, userId));
      const payments = await tx
        .select()
        .from(obligationPayments)
        .where(eq(obligationPayments.userId, userId));
      const chat = await tx.select().from(chatTurns).where(eq(chatTurns.userId, userId));
      const imports = await tx
        .select()
        .from(importMessages)
        .where(eq(importMessages.userId, userId));
      const advice = await tx.select().from(budgetAdvice).where(eq(budgetAdvice.userId, userId));
      const audit = await tx.select().from(auditEntries).where(eq(auditEntries.userId, userId));
      const usage = await tx.select().from(aiUsage).where(eq(aiUsage.userId, userId));
      return {
        owner,
        accounts: ownedAccounts,
        categories: ownedCategories,
        transactions: ownedTransactions,
        accountMovements: movements,
        weeklyBudgets: budgets,
        proposals: ownedProposals,
        obligations: ownedObligations,
        obligationPayments: payments,
        chatTurns: chat,
        imports,
        budgetAdvice: advice,
        auditEntries: audit,
        aiUsage: usage,
      };
    });
    const date = new Date().toISOString().slice(0, 10);
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="prudelo-export-${date}.json"`);
    res.json({
      format: 'prudelo-export',
      version: 1,
      exportedAt: new Date().toISOString(),
      data: snapshot,
    });
  });
  router.patch('/settings', csrfProtection(runtime.config.webOrigin), async (req, res) => {
    const userId = requireUserId(req);
    const value = settingsInput.parse(req.body);
    await runtime.database.db.transaction(async (tx) => {
      const [current] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
      if (!current) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in again to continue.');
      await tx
        .update(users)
        .set({
          chatRetentionDays: value.chatRetentionDays,
          excerptRetentionDays: value.excerptRetentionDays,
          chatGeneration: current.chatGeneration + 1,
        })
        .where(eq(users.id, userId));
      if (value.chatRetentionDays !== null) {
        await tx.execute(sql`insert into chat_request_tombstones (user_id, client_request_id, request_hash)
          select user_id, client_request_id, request_hash from chat_turns where user_id = ${userId}::uuid and created_at < now() - make_interval(days => ${value.chatRetentionDays})
          on conflict (user_id, client_request_id) do nothing`);
        await tx.execute(
          sql`delete from chat_turns where user_id = ${userId}::uuid and created_at < now() - make_interval(days => ${value.chatRetentionDays})`,
        );
      }
      if (value.excerptRetentionDays !== null) {
        await tx.execute(
          sql`update proposals set source_excerpt = '' where user_id = ${userId}::uuid and source_excerpt <> '' and created_at < now() - make_interval(days => ${value.excerptRetentionDays})`,
        );
        await tx.execute(
          sql`update import_messages set excerpt = '' where user_id = ${userId}::uuid and excerpt <> '' and created_at < now() - make_interval(days => ${value.excerptRetentionDays})`,
        );
      }
    });
    res.json(value);
  });
  router.delete('/settings/chat', csrfProtection(runtime.config.webOrigin), async (req, res) => {
    const userId = requireUserId(req);
    await runtime.database.db.transaction(async (tx) => {
      const [owner] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, userId))
        .for('update');
      if (!owner) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in again to continue.');
      await tx.execute(
        sql`insert into chat_request_tombstones (user_id, client_request_id, request_hash) select user_id, client_request_id, request_hash from chat_turns where user_id = ${userId}::uuid on conflict (user_id, client_request_id) do nothing`,
      );
      await tx.execute(sql`delete from chat_turns where user_id = ${userId}::uuid`);
      await tx.execute(
        sql`update users set chat_generation = chat_generation + 1 where id = ${userId}::uuid`,
      );
    });
    res.status(204).end();
  });
  router.delete(
    '/settings/workspace',
    csrfProtection(runtime.config.webOrigin),
    async (req, res) => {
      const userId = requireUserId(req);
      if (req.body?.confirmation !== 'DELETE WORKSPACE')
        throw new AppError(
          400,
          'CONFIRMATION_REQUIRED',
          'Type DELETE WORKSPACE to confirm this action.',
        );
      const disconnectedConnectionId = await runtime.database.db.transaction(async (tx) => {
        // Match login's bootstrap lock before the owner lock to serialize re-auth and reset.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('prudelo-personal-owner'))`);
        const [owner] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, userId))
          .for('update');
        if (!owner) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in again to continue.');
        const [gmail] = await tx
          .select({ id: gmailConnections.id })
          .from(gmailConnections)
          .where(eq(gmailConnections.userId, userId));
        await tx.execute(sql`delete from chat_turns where user_id = ${userId}::uuid`);
        await tx.execute(sql`delete from chat_request_tombstones where user_id = ${userId}::uuid`);
        await tx.execute(sql`delete from import_messages where user_id = ${userId}::uuid`);
        await tx.execute(sql`delete from sync_jobs where user_id = ${userId}::uuid`);
        await tx.execute(sql`delete from obligation_payments where user_id = ${userId}::uuid`);
        await tx.execute(sql`delete from audit_entries where user_id = ${userId}::uuid`);
        await tx.execute(sql`delete from budget_advice where user_id = ${userId}::uuid`);
        await tx.execute(sql`delete from proposals where user_id = ${userId}::uuid`);
        await tx.execute(sql`delete from obligations where user_id = ${userId}::uuid`);
        await tx.execute(sql`delete from transactions where user_id = ${userId}::uuid`);
        await tx.execute(sql`delete from weekly_budgets where user_id = ${userId}::uuid`);
        await tx.execute(sql`delete from categories where user_id = ${userId}::uuid`);
        await tx.execute(
          sql`update gmail_connections set encrypted_refresh_token = null, status = 'disconnected', generation = generation + 1, label_id = null, label_name = null, account_id = null, connected_at = null where user_id = ${userId}::uuid`,
        );
        await tx.execute(sql`delete from accounts where user_id = ${userId}::uuid`);
        await tx.execute(sql`delete from sessions where sess->>'userId' = ${userId}`);
        await tx.execute(
          sql`update users set id = ${randomUUID()}::uuid, timezone = 'Asia/Manila', import_start_date = null, weekly_limit_centavos = null, setup_completed_at = null, chat_retention_days = null, excerpt_retention_days = null where id = ${userId}::uuid`,
        );
        return gmail?.id;
      });
      if (disconnectedConnectionId) evictMailbox(disconnectedConnectionId);
      await new Promise<void>((resolve, reject) =>
        req.session.destroy((error) => (error ? reject(error) : resolve())),
      );
      res.clearCookie('prudelo.sid', {
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        secure: runtime.config.secureCookies,
      });
      res.status(204).end();
    },
  );
  return router;
}
