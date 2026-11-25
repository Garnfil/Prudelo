import { createHash } from 'node:crypto';
import { and, eq, isNull, sql, desc, ilike, or } from 'drizzle-orm';
import { localDate, obligationSchema } from '@prudelo/contracts';
import type { ObligationInput, TransactionInput } from '@prudelo/contracts';
import type { Database } from '../../db/client.js';
import { obligations, obligationPayments, transactions, accounts, users } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import { ownerLock, audit } from '../transactions/service.js';
import type { Tx } from '../transactions/service.js';

type Reader = Database['db'] | Tx;
export const requestHash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export async function ownedObligation(db: Reader, userId: string, id: string) {
  const [row] = await db
    .select()
    .from(obligations)
    .where(and(eq(obligations.userId, userId), eq(obligations.id, id)));
  if (!row) throw new AppError(404, 'OBLIGATION_NOT_FOUND', 'Obligation not found.');
  return row;
}
async function paidAmount(db: Reader, userId: string, obligationId: string) {
  const [sum] = await db
    .select({ amount: sql<string>`coalesce(sum(${obligationPayments.amountCentavos}),0)::text` })
    .from(obligationPayments)
    .where(
      and(eq(obligationPayments.userId, userId), eq(obligationPayments.obligationId, obligationId)),
    );
  return Number(sum!.amount);
}
export async function validateObligationCorrection(
  tx: Tx,
  userId: string,
  id: string,
  expectedVersion: number,
  input: ObligationInput,
) {
  const before = await ownedObligation(tx, userId, id);
  if (before.version !== expectedVersion || before.cancelledAt)
    throw new AppError(
      409,
      'OBLIGATION_CONFLICT',
      'This obligation changed or was cancelled. Refresh before editing.',
    );
  if (input.amountDueCentavos < (await paidAmount(tx, userId, id)))
    throw new AppError(
      400,
      'DUE_BELOW_PAYMENTS',
      'The amount due cannot be less than linked payments.',
    );
  return before;
}
export async function saveObligationInTx(
  tx: Tx,
  userId: string,
  input: ObligationInput,
  clientRequestId: string | undefined,
  id?: string,
  expectedVersion?: number,
) {
  await ownerLock(tx, userId);
  if (!id) {
    const [replay] = await tx
      .select()
      .from(obligations)
      .where(
        and(eq(obligations.userId, userId), eq(obligations.clientRequestId, clientRequestId!)),
      );
    if (replay) {
      if (replay.requestHash !== requestHash(input))
        throw new AppError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'This request was used for different obligation details.',
        );
      return replay;
    }
  }
  const before = id
    ? await validateObligationCorrection(tx, userId, id, expectedVersion!, input)
    : null;
  const [after] = id
    ? await tx
        .update(obligations)
        .set({ ...input, version: before!.version + 1 })
        .where(and(eq(obligations.userId, userId), eq(obligations.id, id)))
        .returning()
    : await tx
        .insert(obligations)
        .values({
          ...input,
          userId,
          clientRequestId: clientRequestId!,
          requestHash: requestHash(input),
        })
        .returning();
  await audit(tx, userId, after!.id, 'obligation', before ? 'correct' : 'create', before, after);
  return after!;
}
export async function cancelObligation(
  tx: Tx,
  userId: string,
  id: string,
  expectedVersion: number,
) {
  await ownerLock(tx, userId);
  const before = await ownedObligation(tx, userId, id);
  if (before.version !== expectedVersion || before.cancelledAt)
    throw new AppError(
      409,
      'OBLIGATION_CONFLICT',
      'This obligation changed. Refresh before cancelling.',
    );
  if (await paidAmount(tx, userId, id))
    throw new AppError(
      409,
      'OBLIGATION_HAS_PAYMENTS',
      'Unlink payments before cancelling this obligation.',
    );
  const [after] = await tx
    .update(obligations)
    .set({ cancelledAt: new Date(), version: before.version + 1 })
    .where(and(eq(obligations.userId, userId), eq(obligations.id, id)))
    .returning();
  await audit(tx, userId, id, 'obligation', 'cancel', before, after);
  return after!;
}
export async function paymentCapacity(
  db: Reader,
  userId: string,
  input: Pick<TransactionInput, 'type' | 'accountId' | 'amountCentavos' | 'feeCentavos'>,
) {
  const [account] = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.id, input.accountId)));
  if (!account || account.type !== 'asset' || !['expense', 'loan_repayment'].includes(input.type))
    throw new AppError(
      400,
      'NOT_A_PAYMENT',
      'Choose an asset-account expense or debt repayment. A credit purchase or internal transfer is not a completed payment.',
    );
  return input.amountCentavos + input.feeCentavos;
}
export async function validateAllocation(
  tx: Tx,
  userId: string,
  allocation: { obligationId: string; expectedVersion: number; amountCentavos: number },
  input: Pick<TransactionInput, 'type' | 'accountId' | 'amountCentavos' | 'feeCentavos'>,
  transactionId?: string,
) {
  const obligation = await ownedObligation(tx, userId, allocation.obligationId);
  if (obligation.cancelledAt || obligation.version !== allocation.expectedVersion)
    throw new AppError(
      409,
      'OBLIGATION_CONFLICT',
      'The obligation changed. Refresh and review the payment link.',
    );
  const capacity = await paymentCapacity(tx, userId, input);
  if (transactionId) {
    const [pair] = await tx
      .select()
      .from(obligationPayments)
      .where(
        and(
          eq(obligationPayments.userId, userId),
          eq(obligationPayments.obligationId, allocation.obligationId),
          eq(obligationPayments.transactionId, transactionId),
        ),
      );
    if (pair)
      throw new AppError(
        409,
        'PAYMENT_ALREADY_LINKED',
        'This transaction is already linked. Unlink it before changing the allocation.',
      );
  }
  const [allocated] = transactionId
    ? await tx
        .select({
          amount: sql<string>`coalesce(sum(${obligationPayments.amountCentavos}),0)::text`,
        })
        .from(obligationPayments)
        .where(
          and(
            eq(obligationPayments.userId, userId),
            eq(obligationPayments.transactionId, transactionId),
          ),
        )
    : [{ amount: '0' }];
  if (BigInt(allocated!.amount) + BigInt(allocation.amountCentavos) > BigInt(capacity))
    throw new AppError(
      400,
      'PAYMENT_OVERALLOCATED',
      'The allocation exceeds the payment’s unallocated amount.',
    );
  if (
    BigInt(await paidAmount(tx, userId, allocation.obligationId)) +
      BigInt(allocation.amountCentavos) >
    BigInt(obligation.amountDueCentavos)
  )
    throw new AppError(
      400,
      'OBLIGATION_OVERPAID',
      'The allocation exceeds the remaining amount due.',
    );
  return obligation;
}
export async function linkPaymentInTx(
  tx: Tx,
  userId: string,
  obligationId: string,
  expectedVersion: number,
  transactionId: string,
  amountCentavos: number,
  clientRequestId: string,
) {
  await ownerLock(tx, userId);
  const hash = requestHash({ obligationId, transactionId, amountCentavos });
  const [replay] = await tx
    .select()
    .from(obligationPayments)
    .where(
      and(
        eq(obligationPayments.userId, userId),
        eq(obligationPayments.clientRequestId, clientRequestId),
      ),
    );
  if (replay) {
    if (replay.requestHash !== hash)
      throw new AppError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'This request was used for a different payment link.',
      );
    return replay;
  }
  const [payment] = await tx
    .select()
    .from(transactions)
    .where(and(eq(transactions.userId, userId), eq(transactions.id, transactionId)));
  if (!payment || payment.voidedAt)
    throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Posted payment not found.');
  const obligation = await validateAllocation(
    tx,
    userId,
    { obligationId, expectedVersion, amountCentavos },
    payment as TransactionInput,
    transactionId,
  );
  const [link] = await tx
    .insert(obligationPayments)
    .values({
      userId,
      obligationId,
      transactionId,
      amountCentavos,
      clientRequestId,
      requestHash: hash,
    })
    .returning();
  await tx
    .update(obligations)
    .set({ version: obligation.version + 1 })
    .where(and(eq(obligations.userId, userId), eq(obligations.id, obligationId)));
  await audit(tx, userId, obligationId, 'obligation', 'link_payment', null, link);
  return link!;
}
export async function unlinkPayment(
  tx: Tx,
  userId: string,
  obligationId: string,
  paymentId: string,
  expectedVersion: number,
) {
  await ownerLock(tx, userId);
  const obligation = await ownedObligation(tx, userId, obligationId);
  if (obligation.version !== expectedVersion)
    throw new AppError(
      409,
      'OBLIGATION_CONFLICT',
      'The obligation changed. Refresh before unlinking.',
    );
  const [before] = await tx
    .delete(obligationPayments)
    .where(
      and(
        eq(obligationPayments.userId, userId),
        eq(obligationPayments.obligationId, obligationId),
        eq(obligationPayments.id, paymentId),
      ),
    )
    .returning();
  if (!before) throw new AppError(404, 'PAYMENT_LINK_NOT_FOUND', 'Payment link not found.');
  await tx
    .update(obligations)
    .set({ version: obligation.version + 1 })
    .where(and(eq(obligations.userId, userId), eq(obligations.id, obligationId)));
  await audit(tx, userId, obligationId, 'obligation', 'unlink_payment', before, null);
}
export async function obligationList(database: Database, userId: string, status = 'all', page = 1) {
  return database.db.transaction(
    async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.id, userId));
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in again.');
      const today = localDate(user.timezone);
      const rows = await tx
        .select()
        .from(obligations)
        .where(eq(obligations.userId, userId))
        .orderBy(obligations.dueDate, obligations.id);
      const links = await tx
        .select({
          id: obligationPayments.id,
          obligationId: obligationPayments.obligationId,
          transactionId: obligationPayments.transactionId,
          amountCentavos: obligationPayments.amountCentavos,
          description: transactions.description,
          effectiveDate: transactions.effectiveDate,
        })
        .from(obligationPayments)
        .innerJoin(
          transactions,
          and(
            eq(transactions.userId, obligationPayments.userId),
            eq(transactions.id, obligationPayments.transactionId),
          ),
        )
        .where(eq(obligationPayments.userId, userId));
      const items = rows
        .map((row) => {
          const payments = links.filter((link) => link.obligationId === row.id);
          const paid = payments.reduce((sum, link) => sum + link.amountCentavos, 0);
          const remaining = row.amountDueCentavos - paid;
          return obligationSchema.parse({
            ...row,
            payments,
            paidCentavos: paid,
            remainingCentavos: remaining,
            status: row.cancelledAt
              ? 'cancelled'
              : remaining === 0
                ? 'paid'
                : row.dueDate < today
                  ? 'overdue'
                  : paid > 0
                    ? 'partial'
                    : 'unpaid',
          });
        })
        .filter((row) =>
          status === 'all' || status === 'upcoming'
            ? status === 'all' || !['cancelled', 'paid'].includes(row.status)
            : row.status === status,
        );
      return { items: items.slice((page - 1) * 50, page * 50), total: items.length, page };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
export async function paymentCandidates(database: Database, userId: string, q = '', page = 1) {
  const capacity = sql`${transactions.amountCentavos} + ${transactions.feeCentavos}`;
  const available = sql`${capacity} - coalesce(sum(${obligationPayments.amountCentavos}),0)`;
  const grouped = database.db
    .select({
      id: transactions.id,
      description: transactions.description,
      effectiveDate: transactions.effectiveDate,
      availableCentavos: sql<string>`(${available})::text`.as('available'),
      totalCentavos: sql<string>`(${capacity})::text`.as('capacity'),
    })
    .from(transactions)
    .innerJoin(
      accounts,
      and(eq(accounts.userId, transactions.userId), eq(accounts.id, transactions.accountId)),
    )
    .leftJoin(
      obligationPayments,
      and(
        eq(obligationPayments.userId, transactions.userId),
        eq(obligationPayments.transactionId, transactions.id),
      ),
    )
    .where(
      and(
        eq(transactions.userId, userId),
        isNull(transactions.voidedAt),
        eq(accounts.type, 'asset'),
        or(eq(transactions.type, 'expense'), eq(transactions.type, 'loan_repayment')),
        q ? ilike(transactions.description, `%${q.replace(/[\\%_]/g, '\\$&')}%`) : undefined,
      ),
    )
    .groupBy(transactions.id)
    .having(sql`${available} > 0`);
  const [count] = await database.db
    .select({ total: sql<string>`count(*)::text` })
    .from(grouped.as('eligible'));
  const rows = await grouped
    .orderBy(desc(transactions.effectiveDate), transactions.id)
    .limit(50)
    .offset((page - 1) * 50);
  return {
    items: rows.map((row) => ({
      ...row,
      availableCentavos: Number(row.availableCentavos),
      totalCentavos: Number(row.totalCentavos),
    })),
    total: Number(count!.total),
    page,
  };
}
