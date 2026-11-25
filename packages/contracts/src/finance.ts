import { z } from 'zod';
import { accountSchema, centavosSchema } from './base.js';

export const transactionTypes = [
  'income',
  'expense',
  'refund',
  'transfer',
  'loan_received',
  'loan_repayment',
] as const;
export const transactionTypeSchema = z.enum(transactionTypes);
const nullableId = z.uuid().nullable().default(null);
const transactionFields = z
  .object({
    type: transactionTypeSchema,
    description: z.string().trim().min(1).max(160),
    effectiveDate: z.iso.date(),
    amountCentavos: centavosSchema.refine((v) => v > 0, 'Enter an amount greater than zero.'),
    feeCentavos: centavosSchema.refine((v) => v >= 0).default(0),
    accountId: z.uuid(),
    counterAccountId: nullableId,
    categoryId: nullableId,
    refundOfId: nullableId,
  })
  .strict();
export const transactionInputSchema = transactionFields.superRefine((v, ctx) => {
  const paired = ['transfer', 'loan_received', 'loan_repayment'].includes(v.type);
  if (paired !== Boolean(v.counterAccountId) || v.accountId === v.counterAccountId)
    ctx.addIssue({
      code: 'custom',
      message: 'Choose two different accounts for a transfer or financing event.',
      path: ['counterAccountId'],
    });
  if (!paired && v.feeCentavos)
    ctx.addIssue({
      code: 'custom',
      message: 'Record fees separately for this transaction type.',
      path: ['feeCentavos'],
    });
  if (v.amountCentavos + v.feeCentavos > 9_000_000_000_000)
    ctx.addIssue({
      code: 'custom',
      message: 'The combined amount is too large.',
      path: ['amountCentavos'],
    });
  if (v.type === 'loan_received' && v.feeCentavos > v.amountCentavos)
    ctx.addIssue({
      code: 'custom',
      message: 'A disbursement fee cannot exceed the principal.',
      path: ['feeCentavos'],
    });
  if (v.refundOfId && v.type !== 'refund')
    ctx.addIssue({
      code: 'custom',
      message: 'Only refunds can link to an original expense.',
      path: ['refundOfId'],
    });
});
export type TransactionInput = z.infer<typeof transactionInputSchema>;
// Strict parsing occurs on the financial fields separately from operation metadata.
export function parseTransactionOperation(value: unknown, correction = false) {
  const operation = z
    .object({
      ...transactionFields.shape,
      ...(correction
        ? { expectedVersion: z.number().int().positive() }
        : { clientRequestId: z.uuid() }),
    })
    .strict()
    .parse(value);
  return transactionInputSchema.parse(transactionFields.strip().parse(operation));
}
export const transactionSchema = transactionFields
  .extend({
    id: z.uuid(),
    version: z.number().int().positive(),
    status: z.enum(['posted', 'voided']),
    expenseCentavos: z.number().int().safe(),
    incomeCentavos: z.number().int().safe(),
  })
  .strip();
export type Transaction = z.infer<typeof transactionSchema>;
export const categorySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  type: z.enum(['income', 'expense']),
});
export const categoryInputSchema = categorySchema
  .omit({ id: true })
  .extend({ name: z.string().trim().min(1).max(60) })
  .strict();
export type Category = z.infer<typeof categorySchema>;
export const accountMutationSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    type: z.enum(['asset', 'liability']),
    openingBalanceCentavos: centavosSchema,
    openingDate: z.iso.date(),
  })
  .strict()
  .refine((v) => v.type !== 'liability' || v.openingBalanceCentavos <= 0, {
    message: 'Amounts owed must be stored as a negative balance.',
  });
export type AccountMutation = z.infer<typeof accountMutationSchema>;
export const balanceAccountSchema = accountSchema.extend({
  balanceCentavos: z.number().int().safe(),
});
export type BalanceAccount = z.infer<typeof balanceAccountSchema>;
export const budgetSchema = z.object({
  weekStart: z.iso.date(),
  weekEnd: z.iso.date(),
  limitCentavos: centavosSchema,
  spentCentavos: z.number().int().safe(),
  incomeCentavos: z.number().int().safe(),
  remainingCentavos: z.number().int().safe(),
  categories: z.array(z.object({ name: z.string(), expenseCentavos: z.number().int().safe() })),
});
export type Budget = z.infer<typeof budgetSchema>;
export const budgetInputSchema = z
  .object({ weekStart: z.iso.date(), limitCentavos: centavosSchema.refine((v) => v >= 0) })
  .strict();
export const financeResponseSchema = z.object({
  accounts: z.array(balanceAccountSchema),
  categories: z.array(categorySchema),
  budget: budgetSchema,
});
export type Finance = z.infer<typeof financeResponseSchema>;
export const transactionListSchema = z.object({
  items: z.array(transactionSchema),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
});

export function weekRange(date: string) {
  const start = new Date(`${date}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  return { weekStart: start.toISOString().slice(0, 10), weekEnd: end.toISOString().slice(0, 10) };
}

export function postingFor(input: TransactionInput) {
  const amount = input.amountCentavos,
    fee = input.feeCentavos;
  let incomeCentavos = 0,
    expenseCentavos = 0;
  let movements: { accountId: string; amountCentavos: number }[];
  switch (input.type) {
    case 'income':
      incomeCentavos = amount;
      movements = [{ accountId: input.accountId, amountCentavos: amount }];
      break;
    case 'expense':
      expenseCentavos = amount;
      movements = [{ accountId: input.accountId, amountCentavos: -amount }];
      break;
    case 'refund':
      expenseCentavos = -amount;
      movements = [{ accountId: input.accountId, amountCentavos: amount }];
      break;
    case 'loan_received':
      expenseCentavos = fee;
      movements = [
        { accountId: input.accountId, amountCentavos: -amount },
        { accountId: input.counterAccountId!, amountCentavos: amount - fee },
      ];
      break;
    default:
      expenseCentavos = fee;
      movements = [
        { accountId: input.accountId, amountCentavos: -(amount + fee) },
        { accountId: input.counterAccountId!, amountCentavos: amount },
      ];
  }
  return {
    incomeCentavos,
    expenseCentavos,
    movements: movements.filter((item) => item.amountCentavos !== 0),
  };
}
