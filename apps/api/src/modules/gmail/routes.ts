import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { and, eq, sql, desc } from 'drizzle-orm';
import { gmailSettingsSchema } from '@prudelo/contracts';
import { users, importMessages, syncJobs, aiUsage } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import { env } from '../../config/env.js';
import type { FoundationRuntime } from '../auth/runtime.js';
import {
  requireAuthentication,
  requireUserId,
  csrfProtection,
  tokenMatches,
} from '../auth/security.js';
import { randomToken } from '../auth/service.js';
import { GMAIL_SCOPE } from './provider.js';
import {
  gmailStatus,
  labels,
  saveSettings,
  startSync,
  resumeSync,
  connectMailbox,
  disconnect,
  connection,
  publicJob,
  retryAiImport,
} from './service.js';
const save = (req: Request) =>
  new Promise<void>((resolve, reject) =>
    req.session.save((error) => (error ? reject(error) : resolve())),
  );
export function gmailRoutes(runtime: FoundationRuntime) {
  const router = Router();
  router.use(requireAuthentication);
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const csrf = csrfProtection(runtime.config.webOrigin);
  const configured = () => {
    if (!runtime.gmail)
      throw new AppError(
        503,
        'GMAIL_NOT_CONFIGURED',
        'Gmail needs its redirect URI and token encryption key configured.',
      );
    return runtime.gmail;
  };
  router.get('/gmail/status', async (req, res) =>
    res.json(await gmailStatus(runtime.database, requireUserId(req), !!runtime.gmail)),
  );
  router.get('/ai/usage', async (req, res) => {
    const month = new Date().toISOString().slice(0, 7) + '-01',
      userId = requireUserId(req);
    const [row] = await runtime.database.db
      .select({
        spentMicros: sql<string>`coalesce(sum(coalesce(${aiUsage.actualMicros}, ${aiUsage.reservedMicros})),0)::text`,
        uncertain: sql<number>`count(*) filter (where ${aiUsage.actualMicros} is null)::int`,
      })
      .from(aiUsage)
      .where(and(eq(aiUsage.month, month), eq(aiUsage.userId, userId)));
    const spentMicros = Number(row?.spentMicros ?? 0),
      allowanceMicros = runtime.ai?.budgetMicros ?? env.AI_MONTHLY_BUDGET_USD * 1_000_000;
    res.json({
      enabled: Boolean(runtime.ai),
      capped: spentMicros >= allowanceMicros,
      model: runtime.ai?.model ?? null,
      month,
      spentMicros,
      allowanceMicros,
      uncertainReservations: row?.uncertain ?? 0,
    });
  });
  router.post('/gmail/connect', csrf, async (req, res) => {
    const gmail = configured(),
      userId = requireUserId(req);
    const row = await connection(runtime.database, userId);
    req.session.gmailOAuth = {
      state: randomToken(),
      nonce: randomToken(),
      codeVerifier: randomToken(),
      expiresAt: Date.now() + 600000,
      userId,
      generation: row?.generation ?? 0,
    };
    await save(req);
    res.json({ url: gmail.provider.authorizationUrl(req.session.gmailOAuth) });
  });
  router.get('/gmail/callback', async (req, res) => {
    const attempt = req.session.gmailOAuth,
      userId = requireUserId(req);
    delete req.session.gmailOAuth;
    await save(req);
    const failure = (reason: string) =>
      res.redirect(`${runtime.config.webOrigin}/gmail?error=${reason}`);
    if (
      !attempt ||
      attempt.userId !== userId ||
      attempt.expiresAt < Date.now() ||
      !tokenMatches(req.query.state, attempt.state)
    )
      return failure('expired');
    if (req.query.error) return failure('cancelled');
    const code = z.string().min(1).max(4096).safeParse(req.query.code);
    if (!code.success) return failure('failed');
    try {
      const gmail = configured(),
        identity = await gmail.provider.exchange(code.data, attempt);
      const [user] = await runtime.database.db.select().from(users).where(eq(users.id, userId));
      if (
        !user ||
        identity.subject !== user.googleSubject ||
        !tokenMatches(identity.nonce, attempt.nonce) ||
        !identity.scopes.includes(GMAIL_SCOPE)
      )
        return failure('wrong_account_or_scope');
      await connectMailbox(gmail, userId, identity.refreshToken, attempt.generation);
      return res.redirect(`${runtime.config.webOrigin}/gmail?connected=1`);
    } catch {
      return failure('failed');
    }
  });
  router.get('/gmail/labels', async (req, res) =>
    res.json({ labels: await labels(configured(), requireUserId(req)) }),
  );
  router.patch('/gmail/settings', csrf, async (req, res) => {
    const input = gmailSettingsSchema.parse(req.body);
    await saveSettings(configured(), requireUserId(req), input.labelId, input.accountId);
    res.status(204).end();
  });
  router.post('/gmail/disconnect', csrf, async (req, res) => {
    delete req.session.gmailOAuth;
    await save(req);
    res.json(await disconnect(configured(), requireUserId(req)));
  });
  router.post('/gmail/sync', csrf, async (req, res) => {
    const input = z.object({ clientRequestId: z.uuid() }).strict().parse(req.body);
    res.status(202).json(await startSync(configured(), requireUserId(req), input.clientRequestId));
  });
  router.get('/sync-jobs/:id', async (req, res) => {
    const [job] = await runtime.database.db
      .select()
      .from(syncJobs)
      .where(
        and(
          eq(syncJobs.userId, requireUserId(req)),
          eq(syncJobs.id, z.uuid().parse(req.params.id)),
        ),
      );
    if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Sync job not found.');
    res.json(publicJob(job));
  });
  router.post('/sync-jobs/:id/resume', csrf, async (req, res) =>
    res.json(await resumeSync(configured(), requireUserId(req), z.uuid().parse(req.params.id))),
  );
  router.get('/gmail/imports', async (req, res) => {
    const input = z
        .object({ page: z.coerce.number().int().min(1).max(100000).default(1) })
        .strict()
        .parse(req.query),
      userId = requireUserId(req);
    const [count] = await runtime.database.db
      .select({ total: sql<string>`count(*)::text` })
      .from(importMessages)
      .where(eq(importMessages.userId, userId));
    const rows = await runtime.database.db
      .select({
        id: importMessages.id,
        gmailMessageId: importMessages.gmailMessageId,
        status: importMessages.status,
        reason: importMessages.reason,
        subject: importMessages.subject,
        excerpt: importMessages.excerpt,
        proposalId: importMessages.proposalId,
        parserVersion: importMessages.parserVersion,
      })
      .from(importMessages)
      .where(eq(importMessages.userId, userId))
      .orderBy(desc(importMessages.createdAt), importMessages.id)
      .limit(50)
      .offset((input.page - 1) * 50);
    res.json({ items: rows, total: Number(count!.total), page: input.page });
  });
  router.post('/gmail/imports/:id/ai-retry', csrf, async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    res.status(202).json(await retryAiImport(configured(), requireUserId(req), id));
  });
  return router;
}
