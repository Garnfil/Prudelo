import { Router } from 'express';
import { z } from 'zod';
import {
  parseTransactionOperation,
  transactionTypeSchema,
  accountMutationSchema,
  categoryInputSchema,
  budgetInputSchema,
} from '@prudelo/contracts';
import type { FoundationRuntime } from '../auth/runtime.js';
import { csrfProtection, requireAuthentication, requireUserId } from '../auth/security.js';
import {
  financeSnapshot,
  transactionList,
  postTransaction,
  correctTransaction,
  deleteVoidedTransaction,
  saveAccount,
  saveCategory,
  saveBudget,
} from './service.js';

const querySchema = z
  .object({
    id: z.uuid().optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    accountId: z.uuid().optional(),
    categoryId: z.uuid().optional(),
    type: transactionTypeSchema.optional(),
    q: z.string().max(160).optional(),
    status: z.enum(['posted', 'voided', 'all']).default('posted'),
    page: z.coerce.number().int().min(1).max(100000).default(1),
  })
  .strict()
  .refine((v) => !v.from || !v.to || v.from <= v.to, 'The end date must be on or after the start.');

export function financeRoutes(runtime: FoundationRuntime) {
  const router = Router();
  router.use(requireAuthentication);
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const csrf = csrfProtection(runtime.config.webOrigin);
  router.get('/finance', async (req, res) => {
    const query = z.object({ date: z.iso.date().optional() }).strict().parse(req.query);
    res.json(await financeSnapshot(runtime.database, requireUserId(req), query.date));
  });
  router.get('/transactions', async (req, res) => {
    res.json(
      await transactionList(runtime.database, requireUserId(req), querySchema.parse(req.query)),
    );
  });
  router.post('/transactions', csrf, async (req, res) => {
    const input = parseTransactionOperation(req.body);
    const result = await postTransaction(
      runtime.database,
      requireUserId(req),
      input,
      z.uuid().parse(req.body.clientRequestId),
    );
    res.status(result.replayed ? 200 : 201).json(result.transaction);
  });
  router.patch('/transactions/:id', csrf, async (req, res) => {
    const input = parseTransactionOperation(req.body, true);
    res.json(
      await correctTransaction(
        runtime.database,
        requireUserId(req),
        z.uuid().parse(req.params.id),
        z.number().int().positive().parse(req.body.expectedVersion),
        input,
      ),
    );
  });
  router.post('/transactions/:id/void', csrf, async (req, res) => {
    const input = z
      .object({ expectedVersion: z.number().int().positive() })
      .strict()
      .parse(req.body);
    res.json(
      await correctTransaction(
        runtime.database,
        requireUserId(req),
        z.uuid().parse(req.params.id),
        input.expectedVersion,
        null,
      ),
    );
  });
  router.delete('/transactions/:id', csrf, async (req, res) => {
    const input = z
      .object({ expectedVersion: z.number().int().positive() })
      .strict()
      .parse(req.body);
    await deleteVoidedTransaction(
      runtime.database,
      requireUserId(req),
      z.uuid().parse(req.params.id),
      input.expectedVersion,
    );
    res.status(204).end();
  });
  router.post('/accounts', csrf, async (req, res) => {
    await saveAccount(runtime.database, requireUserId(req), accountMutationSchema.parse(req.body));
    res.status(201).json(await financeSnapshot(runtime.database, requireUserId(req)));
  });
  router.patch('/accounts/:id', csrf, async (req, res) => {
    await saveAccount(
      runtime.database,
      requireUserId(req),
      accountMutationSchema.parse(req.body),
      z.uuid().parse(req.params.id),
    );
    res.json(await financeSnapshot(runtime.database, requireUserId(req)));
  });
  router.post('/categories', csrf, async (req, res) => {
    res
      .status(201)
      .json(
        await saveCategory(
          runtime.database,
          requireUserId(req),
          categoryInputSchema.parse(req.body),
        ),
      );
  });
  router.patch('/categories/:id', csrf, async (req, res) => {
    res.json(
      await saveCategory(
        runtime.database,
        requireUserId(req),
        categoryInputSchema.parse(req.body),
        z.uuid().parse(req.params.id),
      ),
    );
  });
  router.patch('/budget', csrf, async (req, res) => {
    const input = budgetInputSchema.parse(req.body);
    res.json(
      await saveBudget(runtime.database, requireUserId(req), input.weekStart, input.limitCentavos),
    );
  });
  return router;
}
