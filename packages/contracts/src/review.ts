import { z } from 'zod';
import { centavosSchema } from './base.js';
import { transactionTypeSchema } from './finance.js';

export const obligationInputSchema = z
  .object({
    provider: z.string().trim().min(1, 'Enter a provider.').max(100),
    amountDueCentavos: centavosSchema.refine((value) => value > 0, 'Amount due must be positive.'),
    dueDate: z.iso.date(),
  })
  .strict();
export type ObligationInput = z.infer<typeof obligationInputSchema>;
export const obligationDraftSchema = z
  .object({
    provider: z.string().max(100).optional(),
    amountDueCentavos: centavosSchema.nullish(),
    dueDate: z.iso.date().nullish(),
  })
  .strict();
export type ObligationDraft = z.infer<typeof obligationDraftSchema>;
export const transactionDraftSchema = z
  .object({
    type: transactionTypeSchema.nullish(),
    description: z.string().max(160).optional(),
    effectiveDate: z.iso.date().nullish(),
    amountCentavos: centavosSchema.nullish(),
    feeCentavos: centavosSchema.nullish(),
    accountId: z.uuid().nullish(),
    counterAccountId: z.uuid().nullish(),
    categoryId: z.uuid().nullish(),
    refundOfId: z.uuid().nullish(),
  })
  .strict();
export type TransactionDraft = z.infer<typeof transactionDraftSchema>;
export const allocationSchema = z
  .object({
    obligationId: z.uuid(),
    expectedVersion: z.number().int().positive(),
    amountCentavos: centavosSchema.refine((value) => value > 0),
  })
  .strict();
export const proposalActionSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('transaction.create'),
      draft: transactionDraftSchema,
      payment: allocationSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('transaction.correct'),
      transactionId: z.uuid(),
      expectedVersion: z.number().int().positive(),
      draft: transactionDraftSchema,
    })
    .strict(),
  z.object({ kind: z.literal('obligation.create'), draft: obligationDraftSchema }).strict(),
  z
    .object({
      kind: z.literal('obligation.correct'),
      obligationId: z.uuid(),
      expectedVersion: z.number().int().positive(),
      draft: obligationDraftSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('payment.link'),
      transactionId: z.uuid(),
      expectedTransactionVersion: z.number().int().positive(),
      ...allocationSchema.shape,
    })
    .strict(),
]);
export type ProposalAction = z.infer<typeof proposalActionSchema>;
export const stageProposalSchema = z
  .object({
    clientRequestId: z.uuid(),
    origin: z.enum(['manual', 'email', 'chat']),
    sourceLabel: z.string().trim().min(1).max(100),
    sourceKey: z.string().min(1).max(255).nullable().default(null),
    sourceExcerpt: z.string().max(2000).default(''),
    action: proposalActionSchema,
  })
  .strict();
export type StageProposal = z.infer<typeof stageProposalSchema>;
export const approveProposalSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    clientRequestId: z.uuid(),
    acknowledgeWarnings: z.boolean().default(false),
  })
  .strict();
export const proposalSchema = z.object({
  id: z.uuid(),
  origin: z.enum(['manual', 'email', 'chat']),
  sourceLabel: z.string(),
  sourceKey: z.string().nullable(),
  sourceExcerpt: z.string(),
  action: proposalActionSchema,
  status: z.enum(['pending', 'approved', 'rejected']),
  version: z.number().int().positive(),
  createdAt: z.string(),
  issues: z.array(z.string()),
  warnings: z.array(z.string()),
  before: z.unknown().nullable(),
  result: z
    .object({
      transactionId: z.uuid().optional(),
      obligationId: z.uuid().optional(),
      paymentId: z.uuid().optional(),
    })
    .nullable(),
});
export type Proposal = z.infer<typeof proposalSchema>;
export const proposalListSchema = z.object({
  items: z.array(proposalSchema),
  total: z.number(),
  page: z.number(),
  pendingCount: z.number(),
});
export const obligationSchema = obligationInputSchema
  .extend({
    id: z.uuid(),
    version: z.number().int().positive(),
    paidCentavos: centavosSchema,
    remainingCentavos: centavosSchema,
    status: z.enum(['unpaid', 'partial', 'overdue', 'paid', 'cancelled']),
    payments: z.array(
      z.object({
        id: z.uuid(),
        transactionId: z.uuid(),
        amountCentavos: centavosSchema,
        description: z.string(),
        effectiveDate: z.iso.date(),
      }),
    ),
  })
  .strip();
export type Obligation = z.infer<typeof obligationSchema>;
export const obligationListSchema = z.object({
  items: z.array(obligationSchema),
  total: z.number(),
  page: z.number(),
});
export const paymentCandidatesSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      description: z.string(),
      effectiveDate: z.iso.date(),
      availableCentavos: centavosSchema,
      totalCentavos: centavosSchema,
    }),
  ),
  total: z.number(),
  page: z.number(),
});
export const bulkApprovalSchema = z
  .object({
    items: z
      .array(approveProposalSchema.extend({ id: z.uuid() }))
      .min(1)
      .max(50),
  })
  .strict()
  .refine(
    (value) => new Set(value.items.map((item) => item.id)).size === value.items.length,
    'Select each proposal only once.',
  );
export const bulkApprovalResponseSchema = z.object({
  results: z.array(
    z.object({
      id: z.uuid(),
      ok: z.boolean(),
      proposal: proposalSchema.optional(),
      code: z.string().optional(),
      message: z.string().optional(),
    }),
  ),
});
