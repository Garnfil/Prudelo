import { and, eq, ne, or, desc, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  proposalActionSchema,
  proposalSchema,
  transactionInputSchema,
  transactionSchema,
  obligationInputSchema,
} from '@prudelo/contracts';
import type { StageProposal, ProposalAction } from '@prudelo/contracts';
import type { Database } from '../../db/client.js';
import {
  proposals,
  transactions,
  accounts,
  categories,
  importMessages,
  obligations,
  obligationPayments,
} from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import {
  audit,
  ownerLock,
  postTransactionInTx,
  correctTransactionInTx,
  validatePosting,
  validateCorrection,
} from '../transactions/service.js';
import type { Tx } from '../transactions/service.js';
import {
  ownedObligation,
  requestHash,
  saveObligationInTx,
  validateObligationCorrection,
  validateAllocation,
  linkPaymentInTx,
} from '../obligations/service.js';

type ProposalRow = typeof proposals.$inferSelect;
const scope = (userId: string, id: string) =>
  and(eq(proposals.userId, userId), eq(proposals.id, id));
async function publicBeforeObligation(tx: Tx, userId: string, id: string) {
  const row = await ownedObligation(tx, userId, id);
  const [sum] = await tx
    .select({ amount: sql<string>`coalesce(sum(${obligationPayments.amountCentavos}),0)::text` })
    .from(obligationPayments)
    .where(and(eq(obligationPayments.userId, userId), eq(obligationPayments.obligationId, id)));
  const paidCentavos = Number(sum!.amount);
  return {
    id: row.id,
    provider: row.provider,
    amountDueCentavos: row.amountDueCentavos,
    dueDate: row.dueDate,
    version: row.version,
    paidCentavos,
    remainingCentavos: row.amountDueCentavos - paidCentavos,
  };
}
async function ownedTransaction(tx: Tx, userId: string, id: string) {
  const [row] = await tx
    .select()
    .from(transactions)
    .where(and(eq(transactions.userId, userId), eq(transactions.id, id)));
  if (!row) throw new AppError(404, 'TRANSACTION_NOT_FOUND', 'Transaction not found.');
  return row;
}
async function checkOwnedReferences(tx: Tx, userId: string, action: ProposalAction) {
  if ('draft' in action && action.kind.startsWith('transaction.')) {
    const draft = action.draft as {
      accountId?: string | null;
      counterAccountId?: string | null;
      categoryId?: string | null;
      refundOfId?: string | null;
    };
    for (const id of [draft.accountId, draft.counterAccountId].filter(Boolean)) {
      const [account] = await tx
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(eq(accounts.userId, userId), eq(accounts.id, id!)));
      if (!account) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
    }
    if (draft.categoryId) {
      const [category] = await tx
        .select()
        .from(categories)
        .where(and(eq(categories.userId, userId), eq(categories.id, draft.categoryId)));
      if (!category) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Category not found.');
    }
    if (draft.refundOfId) await ownedTransaction(tx, userId, draft.refundOfId);
  }
  if (action.kind === 'transaction.correct' || action.kind === 'payment.link')
    await ownedTransaction(tx, userId, action.transactionId);
  if (action.kind === 'obligation.correct' || action.kind === 'payment.link')
    await ownedObligation(tx, userId, action.obligationId);
  if (action.kind === 'transaction.create' && action.payment)
    await ownedObligation(tx, userId, action.payment.obligationId);
}
const labels: Record<string, string> = {
  amountCentavos: 'Amount',
  accountId: 'Account',
  effectiveDate: 'Date',
  counterAccountId: 'Second account',
  description: 'Description',
  type: 'Transaction type',
  provider: 'Provider',
  amountDueCentavos: 'Amount due',
  dueDate: 'Due date',
};
export async function inspectProposal(
  tx: Tx,
  userId: string,
  action: ProposalAction,
  emailProposalId?: string,
) {
  const issues: string[] = [],
    warnings: string[] = [];
  let before: unknown = null;
  if (emailProposalId) {
    const other = alias(importMessages, 'other_import');
    const [match] = await tx
      .select({ id: other.id })
      .from(importMessages)
      .innerJoin(
        other,
        and(
          eq(other.userId, importMessages.userId),
          eq(other.referenceHash, importMessages.referenceHash),
          ne(other.proposalId, emailProposalId),
        ),
      )
      .where(and(eq(importMessages.userId, userId), eq(importMessages.proposalId, emailProposalId)))
      .limit(1);
    if (match)
      warnings.push(
        'Another Gmail notification has the same bank reference. Check both sources before approving.',
      );
  }
  try {
    if (action.kind === 'transaction.correct') {
      const row = await ownedTransaction(tx, userId, action.transactionId);
      before = transactionSchema.parse({ ...row, status: row.voidedAt ? 'voided' : 'posted' });
    }
    if (action.kind === 'obligation.correct' || action.kind === 'payment.link')
      before = await publicBeforeObligation(tx, userId, action.obligationId);
    if (action.kind === 'transaction.create' && action.payment)
      before = await publicBeforeObligation(tx, userId, action.payment.obligationId);
    if (action.kind === 'transaction.create' || action.kind === 'transaction.correct') {
      const input = transactionInputSchema.safeParse(action.draft);
      if (!input.success)
        issues.push(
          ...input.error.issues.map(
            (issue) => `${labels[String(issue.path[0])] ?? 'Details'}: ${issue.message}`,
          ),
        );
      else {
        if (action.kind === 'transaction.correct')
          await validateCorrection(
            tx,
            userId,
            action.transactionId,
            action.expectedVersion,
            input.data,
          );
        else {
          await validatePosting(tx, userId, input.data);
          const [duplicate] = await tx
            .select({ description: transactions.description })
            .from(transactions)
            .where(
              and(
                eq(transactions.userId, userId),
                isNull(transactions.voidedAt),
                eq(transactions.type, input.data.type),
                eq(transactions.accountId, input.data.accountId),
                eq(transactions.effectiveDate, input.data.effectiveDate),
                eq(transactions.amountCentavos, input.data.amountCentavos),
              ),
            )
            .limit(1);
          if (duplicate)
            warnings.push(
              `Possible duplicate of “${duplicate.description}”. Confirm these are separate events before approval.`,
            );
          if (action.payment) await validateAllocation(tx, userId, action.payment, input.data);
          if (['income', 'expense', 'transfer'].includes(input.data.type)) {
            const [transfer] = await tx
              .select({ description: transactions.description })
              .from(transactions)
              .where(
                and(
                  eq(transactions.userId, userId),
                  isNull(transactions.voidedAt),
                  eq(transactions.amountCentavos, input.data.amountCentavos),
                  eq(transactions.effectiveDate, input.data.effectiveDate),
                  sql`(${transactions.accountId} <> ${input.data.accountId} OR (${transactions.type} = 'transfer' AND ${transactions.counterAccountId} = ${input.data.accountId}))`,
                  sql`${transactions.type} IN ('income','expense','transfer')`,
                ),
              )
              .limit(1);
            if (transfer)
              warnings.push(
                `Possible other side of a transfer: “${transfer.description}”. Check both sources and record your own-account transfer once, not as income and spending.`,
              );
          }
        }
      }
    } else if (action.kind === 'obligation.create' || action.kind === 'obligation.correct') {
      const input = obligationInputSchema.safeParse(action.draft);
      if (!input.success)
        issues.push(
          ...input.error.issues.map(
            (issue) => `${labels[String(issue.path[0])] ?? 'Details'}: ${issue.message}`,
          ),
        );
      else if (action.kind === 'obligation.correct')
        await validateObligationCorrection(
          tx,
          userId,
          action.obligationId,
          action.expectedVersion,
          input.data,
        );
      else {
        // Reminders with the same provider/date/amount may describe the same obligation.
        const [duplicate] = await tx
          .select({ id: obligations.id })
          .from(obligations)
          .where(
            and(
              eq(obligations.userId, userId),
              eq(obligations.provider, input.data.provider),
              eq(obligations.dueDate, input.data.dueDate),
              eq(obligations.amountDueCentavos, input.data.amountDueCentavos),
              isNull(obligations.cancelledAt),
            ),
          )
          .limit(1);
        if (duplicate)
          warnings.push(
            'A matching obligation already exists. Confirm this is a separate amount due.',
          );
      }
    } else {
      const payment = await ownedTransaction(tx, userId, action.transactionId);
      before = {
        ...(before as Record<string, unknown>),
        paymentDescription: payment.description,
        paymentVersion: payment.version,
        paymentAmountCentavos: payment.amountCentavos + payment.feeCentavos,
      };
      if (payment.version !== action.expectedTransactionVersion)
        throw new AppError(
          409,
          'PAYMENT_CONFLICT',
          'The payment changed. Refresh and review its latest version.',
        );
      if (payment.voidedAt)
        throw new AppError(409, 'PAYMENT_VOIDED', 'The selected payment was voided.');
      await validateAllocation(
        tx,
        userId,
        action,
        payment as Parameters<typeof validateAllocation>[3],
        payment.id,
      );
    }
  } catch (error) {
    if (error instanceof AppError) issues.push(error.message);
    else throw error;
  }
  return { issues, warnings, before };
}
async function dto(tx: Tx, userId: string, row: ProposalRow) {
  const action = proposalActionSchema.parse(row.action);
  const inspection =
    row.status === 'pending'
      ? await inspectProposal(tx, userId, action, row.origin === 'email' ? row.id : undefined)
      : { issues: [], warnings: [], before: null };
  return proposalSchema.parse({
    ...row,
    action,
    createdAt: row.createdAt.toISOString(),
    ...inspection,
  });
}
export async function stageProposal(database: Database, userId: string, input: StageProposal) {
  return database.db.transaction((tx) => stageProposalInTx(tx, userId, input));
}
export async function stageProposalInTx(tx: Tx, userId: string, input: StageProposal) {
  await ownerLock(tx, userId);
  const { clientRequestId, ...details } = input;
  const hash = requestHash(details);
  const [replay] = await tx
    .select()
    .from(proposals)
    .where(
      and(
        eq(proposals.userId, userId),
        or(
          eq(proposals.clientRequestId, clientRequestId),
          input.sourceKey
            ? and(eq(proposals.origin, input.origin), eq(proposals.sourceKey, input.sourceKey))
            : undefined,
        ),
      ),
    );
  if (replay) {
    if (replay.requestHash !== hash)
      throw new AppError(
        409,
        'SOURCE_CONFLICT',
        'This source was already staged with different details. Open its existing proposal.',
      );
    return dto(tx, userId, replay);
  }
  await checkOwnedReferences(tx, userId, input.action);
  const [row] = await tx
    .insert(proposals)
    .values({ ...input, userId, requestHash: hash })
    .returning();
  await audit(tx, userId, row!.id, 'proposal', 'stage', null, row);
  return dto(tx, userId, row!);
}
export async function editProposal(
  database: Database,
  userId: string,
  id: string,
  expectedVersion: number,
  change: ProposalAction | 'reject' | 'reopen',
) {
  return database.db.transaction(async (tx) => {
    await ownerLock(tx, userId);
    const [before] = await tx.select().from(proposals).where(scope(userId, id));
    if (!before) throw new AppError(404, 'PROPOSAL_NOT_FOUND', 'Proposal not found.');
    if (
      before.version !== expectedVersion ||
      before.status !== (change === 'reopen' ? 'rejected' : 'pending')
    )
      throw new AppError(
        409,
        'PROPOSAL_CONFLICT',
        'The proposal changed. Refresh and review its latest version.',
      );
    if (typeof change !== 'string') await checkOwnedReferences(tx, userId, change);
    const [after] = await tx
      .update(proposals)
      .set({
        version: before.version + 1,
        ...(typeof change === 'string'
          ? { status: change === 'reject' ? 'rejected' : 'pending' }
          : { action: change }),
      })
      .where(scope(userId, id))
      .returning();
    await audit(
      tx,
      userId,
      id,
      'proposal',
      typeof change === 'string' ? change : 'edit',
      before,
      after,
    );
    return dto(tx, userId, after!);
  });
}
export async function approveProposal(
  database: Database,
  userId: string,
  id: string,
  input: { expectedVersion: number; clientRequestId: string; acknowledgeWarnings: boolean },
) {
  return database.db.transaction(async (tx) => {
    await ownerLock(tx, userId);
    const [before] = await tx.select().from(proposals).where(scope(userId, id));
    if (!before) throw new AppError(404, 'PROPOSAL_NOT_FOUND', 'Proposal not found.');
    if (
      before.status === 'approved' &&
      before.approvalKey === input.clientRequestId &&
      before.approvedFromVersion === input.expectedVersion
    )
      return dto(tx, userId, before);
    if (before.status !== 'pending' || before.version !== input.expectedVersion)
      throw new AppError(
        409,
        'PROPOSAL_CONFLICT',
        'The proposal changed. Refresh and review its latest version.',
      );
    const action = proposalActionSchema.parse(before.action),
      inspection = await inspectProposal(
        tx,
        userId,
        action,
        before.origin === 'email' ? before.id : undefined,
      );
    if (inspection.issues.length)
      throw new AppError(422, 'PROPOSAL_INVALID', inspection.issues[0]!);
    if (inspection.warnings.length && !input.acknowledgeWarnings)
      throw new AppError(
        409,
        'WARNING_ACK_REQUIRED',
        'Review and acknowledge the duplicate warning before approval.',
      );
    const result: { transactionId?: string; obligationId?: string; paymentId?: string } = {};
    if (action.kind === 'transaction.create') {
      result.transactionId = (
        await postTransactionInTx(
          tx,
          userId,
          transactionInputSchema.parse(action.draft),
          before.executionKey,
        )
      ).transaction.id;
      if (action.payment) {
        result.paymentId = (
          await linkPaymentInTx(
            tx,
            userId,
            action.payment.obligationId,
            action.payment.expectedVersion,
            result.transactionId,
            action.payment.amountCentavos,
            before.executionKey,
          )
        ).id;
        result.obligationId = action.payment.obligationId;
      }
    } else if (action.kind === 'transaction.correct')
      result.transactionId = (
        await correctTransactionInTx(
          tx,
          userId,
          action.transactionId,
          action.expectedVersion,
          transactionInputSchema.parse(action.draft),
        )
      ).id;
    else if (action.kind === 'obligation.create' || action.kind === 'obligation.correct')
      result.obligationId = (
        await saveObligationInTx(
          tx,
          userId,
          obligationInputSchema.parse(action.draft),
          before.executionKey,
          action.kind === 'obligation.correct' ? action.obligationId : undefined,
          action.kind === 'obligation.correct' ? action.expectedVersion : undefined,
        )
      ).id;
    else {
      result.paymentId = (
        await linkPaymentInTx(
          tx,
          userId,
          action.obligationId,
          action.expectedVersion,
          action.transactionId,
          action.amountCentavos,
          before.executionKey,
        )
      ).id;
      result.obligationId = action.obligationId;
      result.transactionId = action.transactionId;
    }
    const [after] = await tx
      .update(proposals)
      .set({
        status: 'approved',
        version: before.version + 1,
        approvalKey: input.clientRequestId,
        approvedFromVersion: input.expectedVersion,
        result,
      })
      .where(scope(userId, id))
      .returning();
    await audit(tx, userId, id, 'proposal', 'approve', before, after);
    return dto(tx, userId, after!);
  });
}
export async function proposalDetail(database: Database, userId: string, id: string) {
  return database.db.transaction(
    async (tx) => {
      const [row] = await tx.select().from(proposals).where(scope(userId, id));
      if (!row) throw new AppError(404, 'PROPOSAL_NOT_FOUND', 'Proposal not found.');
      return dto(tx, userId, row);
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

export async function proposalList(
  database: Database,
  userId: string,
  status: string,
  page: number,
) {
  return database.db.transaction(
    async (tx) => {
      const [count] = await tx
        .select({ total: sql<string>`count(*)::text` })
        .from(proposals)
        .where(and(eq(proposals.userId, userId), eq(proposals.status, status)));
      const [pending] = await tx
        .select({ total: sql<string>`count(*)::text` })
        .from(proposals)
        .where(and(eq(proposals.userId, userId), eq(proposals.status, 'pending')));
      const rows = await tx
        .select()
        .from(proposals)
        .where(and(eq(proposals.userId, userId), eq(proposals.status, status)))
        .orderBy(desc(proposals.createdAt), proposals.id)
        .limit(50)
        .offset((page - 1) * 50);
      const items = [];
      for (const row of rows) items.push(await dto(tx, userId, row));
      return { items, total: Number(count!.total), pendingCount: Number(pending!.total), page };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
