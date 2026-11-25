import { Router } from 'express';
import { z } from 'zod';
import { obligationInputSchema, allocationSchema, centavosSchema } from '@prudelo/contracts';
import type { FoundationRuntime } from '../auth/runtime.js';
import { requireAuthentication, requireUserId, csrfProtection } from '../auth/security.js';
import {
  obligationList,
  paymentCandidates,
  saveObligationInTx,
  cancelObligation,
  linkPaymentInTx,
  unlinkPayment,
} from './service.js';

export function obligationRoutes(runtime: FoundationRuntime) {
  const router = Router();
  router.use(requireAuthentication);
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const csrf = csrfProtection(runtime.config.webOrigin);
  router.get('/obligations', async (req, res) => {
    const input = z
      .object({
        status: z
          .enum(['all', 'upcoming', 'unpaid', 'partial', 'overdue', 'paid', 'cancelled'])
          .default('all'),
        page: z.coerce.number().int().min(1).max(100000).default(1),
      })
      .strict()
      .parse(req.query);
    res.json(await obligationList(runtime.database, requireUserId(req), input.status, input.page));
  });
  router.get('/payment-candidates', async (req, res) => {
    const input = z
      .object({
        q: z.string().max(160).default(''),
        page: z.coerce.number().int().min(1).max(100000).default(1),
      })
      .strict()
      .parse(req.query);
    res.json(await paymentCandidates(runtime.database, requireUserId(req), input.q, input.page));
  });
  router.post('/obligations', csrf, async (req, res) => {
    const input = obligationInputSchema
      .extend({ clientRequestId: z.uuid() })
      .strict()
      .parse(req.body);
    const values = obligationInputSchema.parse({
      provider: input.provider,
      amountDueCentavos: input.amountDueCentavos,
      dueDate: input.dueDate,
    });
    const result = await runtime.database.db.transaction((tx) =>
      saveObligationInTx(tx, requireUserId(req), values, input.clientRequestId),
    );
    res.status(201).json({ id: result.id });
  });
  router.patch('/obligations/:id', csrf, async (req, res) => {
    const input = obligationInputSchema
      .extend({ expectedVersion: z.number().int().positive() })
      .strict()
      .parse(req.body);
    const values = obligationInputSchema.parse({
      provider: input.provider,
      amountDueCentavos: input.amountDueCentavos,
      dueDate: input.dueDate,
    });
    const result = await runtime.database.db.transaction((tx) =>
      saveObligationInTx(
        tx,
        requireUserId(req),
        values,
        undefined,
        z.uuid().parse(req.params.id),
        input.expectedVersion,
      ),
    );
    res.json({ id: result.id });
  });
  router.post('/obligations/:id/cancel', csrf, async (req, res) => {
    const input = z
      .object({ expectedVersion: z.number().int().positive() })
      .strict()
      .parse(req.body);
    const result = await runtime.database.db.transaction((tx) =>
      cancelObligation(
        tx,
        requireUserId(req),
        z.uuid().parse(req.params.id),
        input.expectedVersion,
      ),
    );
    res.json({ id: result.id });
  });
  router.post('/obligations/:id/payments', csrf, async (req, res) => {
    const input = z
      .object({
        transactionId: z.uuid(),
        expectedVersion: z.number().int().positive(),
        amountCentavos: centavosSchema.refine((value) => value > 0),
        clientRequestId: z.uuid(),
      })
      .strict()
      .parse(req.body);
    const result = await runtime.database.db.transaction((tx) =>
      linkPaymentInTx(
        tx,
        requireUserId(req),
        z.uuid().parse(req.params.id),
        input.expectedVersion,
        input.transactionId,
        input.amountCentavos,
        input.clientRequestId,
      ),
    );
    res.status(201).json({ id: result.id });
  });
  router.post('/obligations/:id/payments/:paymentId/unlink', csrf, async (req, res) => {
    const input = allocationSchema.pick({ expectedVersion: true }).strict().parse(req.body);
    await runtime.database.db.transaction((tx) =>
      unlinkPayment(
        tx,
        requireUserId(req),
        z.uuid().parse(req.params.id),
        z.uuid().parse(req.params.paymentId),
        input.expectedVersion,
      ),
    );
    res.status(204).end();
  });
  return router;
}
