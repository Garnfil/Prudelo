import { Router } from 'express';
import { z } from 'zod';
import {
  stageProposalSchema,
  proposalActionSchema,
  approveProposalSchema,
  bulkApprovalSchema,
} from '@prudelo/contracts';
import type { FoundationRuntime } from '../auth/runtime.js';
import { requireAuthentication, requireUserId, csrfProtection } from '../auth/security.js';
import {
  stageProposal,
  editProposal,
  approveProposal,
  proposalDetail,
  proposalList,
} from './service.js';
import { AppError } from '../../lib/errors.js';

export function proposalRoutes(runtime: FoundationRuntime) {
  const router = Router();
  router.use(requireAuthentication);
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const csrf = csrfProtection(runtime.config.webOrigin);
  router.get('/proposals', async (req, res) => {
    const input = z
      .object({
        status: z.enum(['pending', 'approved', 'rejected']).default('pending'),
        page: z.coerce.number().int().min(1).max(100000).default(1),
      })
      .strict()
      .parse(req.query);
    res.json(await proposalList(runtime.database, requireUserId(req), input.status, input.page));
  });
  router.get('/proposals/:id', async (req, res) => {
    res.json(
      await proposalDetail(runtime.database, requireUserId(req), z.uuid().parse(req.params.id)),
    );
  });
  router.post('/proposals', csrf, async (req, res) =>
    res
      .status(201)
      .json(
        await stageProposal(
          runtime.database,
          requireUserId(req),
          stageProposalSchema.parse(req.body),
        ),
      ),
  );
  router.patch('/proposals/:id', csrf, async (req, res) => {
    const input = z
      .object({ expectedVersion: z.number().int().positive(), action: proposalActionSchema })
      .strict()
      .parse(req.body);
    res.json(
      await editProposal(
        runtime.database,
        requireUserId(req),
        z.uuid().parse(req.params.id),
        input.expectedVersion,
        input.action,
      ),
    );
  });
  for (const change of ['reject', 'reopen'] as const)
    router.post(`/proposals/:id/${change}`, csrf, async (req, res) => {
      const input = z
        .object({ expectedVersion: z.number().int().positive() })
        .strict()
        .parse(req.body);
      res.json(
        await editProposal(
          runtime.database,
          requireUserId(req),
          z.uuid().parse(req.params.id),
          input.expectedVersion,
          change,
        ),
      );
    });
  router.post('/proposals/:id/approve', csrf, async (req, res) =>
    res.json(
      await approveProposal(
        runtime.database,
        requireUserId(req),
        z.uuid().parse(req.params.id),
        approveProposalSchema.parse(req.body),
      ),
    ),
  );
  router.post('/proposals/bulk-approve', csrf, async (req, res) => {
    const input = bulkApprovalSchema.parse(req.body),
      userId = requireUserId(req),
      results = [];
    for (const item of input.items) {
      try {
        results.push({
          id: item.id,
          ok: true,
          proposal: await approveProposal(runtime.database, userId, item.id, item),
        });
      } catch (error) {
        results.push({
          id: item.id,
          ok: false,
          code: error instanceof AppError ? error.code : 'INTERNAL_ERROR',
          message: error instanceof AppError ? error.message : 'Could not approve this proposal.',
        });
      }
    }
    res.json({ results });
  });
  return router;
}
