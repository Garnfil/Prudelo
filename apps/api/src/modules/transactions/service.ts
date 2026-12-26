import { createHash } from 'node:crypto';
import { and, eq, isNull, gte, lte, ne, or, ilike, desc, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import {
  localDate,
  weekRange,
  postingFor,
  transactionSchema,
  balanceAccountSchema,
  budgetSchema,
} from '@prudelo/contracts';
import type { TransactionInput, AccountMutation } from '@prudelo/contracts';
import type { Database } from '../../db/client.js';
import {
  users,
  accounts,
  categories,
  transactions,
  accountMovements,
  weeklyBudgets,
  auditEntries,
  obligationPayments,
} from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';

export type Tx = Parameters<Parameters<Database['db']['transaction']>[0]>[0];
type Reader = Database['db'] | Tx;
const ownerTransaction = (userId: string, id: string) =>
  and(eq(transactions.userId, userId), eq(transactions.id, id));
const snapshot = (row: unknown) => JSON.parse(JSON.stringify(row));
const publicTransaction = (row: typeof transactions.$inferSelect) =>
  transactionSchema.parse({ ...row, status: row.voidedAt ? 'voided' : 'posted' });
function safeAmount(value: string | number | bigint) {
  const exact = BigInt(value);
  if (exact > BigInt(Number.MAX_SAFE_INTEGER) || exact < BigInt(Number.MIN_SAFE_INTEGER))
    throw new AppError(400, 'AMOUNT_RANGE', 'The financial total is outside the supported range.');
  return Number(exact);
}
export async function ownerLock(tx: Tx, userId: string) {
  const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
  if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in again.');
  if (!user.setupCompletedAt)
    throw new AppError(409, 'SETUP_REQUIRED', 'Complete account setup first.');
  return user;
}
export function audit(
  tx: Tx,
  userId: string,
  entityId: string,
  entityType: string,
  action: string,
  before: unknown,
  after: unknown,
) {
  return tx.insert(auditEntries).values({
    userId,
    entityId,
    entityType,
    action,
    before: snapshot(before),
    after: snapshot(after),
  });
}

export const defaultCategories = [
  { name: 'Salary', type: 'income' },
  { name: 'Other income', type: 'income' },
  ...[
    'Food & dining',
    'Transport',
    'Bills',
    'Shopping',
    'Health',
    'Fees & interest',
    'Other expense',
  ].map((name) => ({ name, type: 'expense' })),
];
export async function seedCategories(tx: Pick<Tx, 'insert'>, userId: string) {
  await tx
    .insert(categories)
    .values(defaultCategories.map((category) => ({ ...category, userId })))
    .onConflictDoNothing();
}

export async function accountBalances(db: Reader, userId: string) {
  const rows = await db
    .select({
      account: accounts,
      movementTotal: sql<string>`coalesce(sum(${accountMovements.amountCentavos}), 0)::text`,
    })
    .from(accounts)
    .leftJoin(
      accountMovements,
      and(
        eq(accountMovements.userId, accounts.userId),
        eq(accountMovements.accountId, accounts.id),
      ),
    )
    .where(eq(accounts.userId, userId))
    .groupBy(accounts.id)
    .orderBy(accounts.createdAt, accounts.id);
  return rows.map(({ account, movementTotal }) =>
    balanceAccountSchema.parse({
      ...account,
      balanceCentavos: safeAmount(BigInt(account.openingBalanceCentavos) + BigInt(movementTotal)),
    }),
  );
}

export async function spendingFor(db: Reader, userId: string, from: string, to: string) {
  const scope = and(
    eq(transactions.userId, userId),
    isNull(transactions.voidedAt),
    gte(transactions.effectiveDate, from),
    lte(transactions.effectiveDate, to),
  );
  const [totals] = await db
    .select({
      spent: sql<string>`coalesce(sum(${transactions.expenseCentavos}), 0)::text`,
      income: sql<string>`coalesce(sum(${transactions.incomeCentavos}), 0)::text`,
    })
    .from(transactions)
    .where(scope);
  const grouped = await db
    .select({
      name: sql<string>`coalesce(${categories.name}, 'Uncategorized')`,
      expenseCentavos: sql<string>`sum(${transactions.expenseCentavos})::text`,
    })
    .from(transactions)
    .leftJoin(
      categories,
      and(eq(transactions.categoryId, categories.id), eq(transactions.userId, categories.userId)),
    )
    .where(and(scope, ne(transactions.expenseCentavos, 0)))
    .groupBy(categories.name)
    .orderBy(categories.name);
  return {
    spentCentavos: safeAmount(totals!.spent),
    incomeCentavos: safeAmount(totals!.income),
    categories: grouped.map((row) => ({
      name: row.name,
      expenseCentavos: safeAmount(row.expenseCentavos),
    })),
  };
}

export async function budgetFor(db: Reader, userId: string, date?: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in again.');
  const range = weekRange(date ?? localDate(user.timezone));
  const [override] = await db
    .select()
    .from(weeklyBudgets)
    .where(and(eq(weeklyBudgets.userId, userId), eq(weeklyBudgets.weekStart, range.weekStart)));
  const spending = await spendingFor(db, userId, range.weekStart, range.weekEnd);
  const limit = override?.limitCentavos ?? user.weeklyLimitCentavos ?? 0;
  return budgetSchema.parse({
    ...range,
    ...spending,
    limitCentavos: limit,
    remainingCentavos: safeAmount(BigInt(limit) - BigInt(spending.spentCentavos)),
  });
}

export async function financeSnapshot(database: Database, userId: string, date?: string) {
  return database.db.transaction(
    async (tx) => ({
      accounts: await accountBalances(tx, userId),
      categories: await tx
        .select({ id: categories.id, name: categories.name, type: categories.type })
        .from(categories)
        .where(eq(categories.userId, userId))
        .orderBy(categories.name),
      budget: await budgetFor(tx, userId, date),
    }),
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

export async function validatePosting(
  tx: Tx,
  userId: string,
  input: TransactionInput,
  existingId?: string,
) {
  const [user] = await tx.select().from(users).where(eq(users.id, userId));
  if (
    input.effectiveDate < user!.importStartDate! ||
    input.effectiveDate > localDate(user!.timezone)
  )
    throw new AppError(
      400,
      'DATE_OUTSIDE_RECORDS',
      'Use a date from your record start date through today.',
    );
  const owned = await tx.select().from(accounts).where(eq(accounts.userId, userId));
  const primary = owned.find((account) => account.id === input.accountId),
    counter = owned.find((account) => account.id === input.counterAccountId);
  if (!primary || (input.counterAccountId && !counter))
    throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
  if ([primary, counter].some((account) => account && input.effectiveDate < account.openingDate))
    throw new AppError(
      400,
      'BEFORE_ACCOUNT_OPENING',
      'The transaction precedes an account’s opening balance.',
    );
  if (
    (input.type === 'income' && primary.type !== 'asset') ||
    (input.type === 'transfer' && (primary.type !== 'asset' || counter?.type !== 'asset')) ||
    (input.type === 'loan_received' &&
      (primary.type !== 'liability' || counter?.type !== 'asset')) ||
    (input.type === 'loan_repayment' && (primary.type !== 'asset' || counter?.type !== 'liability'))
  )
    throw new AppError(
      400,
      'ACCOUNT_TYPE_MISMATCH',
      'Choose accounts that match the transaction type.',
    );
  if (input.categoryId) {
    const [category] = await tx
      .select()
      .from(categories)
      .where(and(eq(categories.userId, userId), eq(categories.id, input.categoryId)));
    if (!category) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Category not found.');
    if (category.type !== (input.type === 'income' ? 'income' : 'expense'))
      throw new AppError(
        400,
        'CATEGORY_TYPE_MISMATCH',
        'Choose a matching income or expense category.',
      );
  }
  if (input.refundOfId) {
    if (input.refundOfId === existingId)
      throw new AppError(400, 'REFUND_SOURCE_INVALID', 'A transaction cannot refund itself.');
    const [original] = await tx
      .select()
      .from(transactions)
      .where(ownerTransaction(userId, input.refundOfId));
    if (!original || original.type !== 'expense' || original.voidedAt)
      throw new AppError(404, 'REFUND_SOURCE_INVALID', 'Choose an active expense to refund.');
    if (
      original.accountId !== input.accountId ||
      original.effectiveDate > input.effectiveDate ||
      original.categoryId !== input.categoryId
    )
      throw new AppError(
        400,
        'REFUND_MISMATCH',
        'A linked refund must use its original account/category and occur on or after the expense.',
      );
    const [refunded] = await tx
      .select({ total: sql<string>`coalesce(sum(${transactions.amountCentavos}), 0)::text` })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          eq(transactions.refundOfId, original.id),
          isNull(transactions.voidedAt),
          existingId ? ne(transactions.id, existingId) : undefined,
        ),
      );
    if (BigInt(refunded!.total) + BigInt(input.amountCentavos) > BigInt(original.amountCentavos))
      throw new AppError(
        400,
        'REFUND_EXCEEDS_EXPENSE',
        'Refunds cannot exceed the original expense.',
      );
  }
}

async function assertBalances(tx: Tx, userId: string) {
  const balances = await accountBalances(tx, userId);
  if (balances.some((account) => Math.abs(account.balanceCentavos) > 9_000_000_000_000))
    throw new AppError(
      400,
      'BALANCE_RANGE',
      'An account balance would exceed the supported range.',
    );
}

export async function postTransaction(
  database: Database,
  userId: string,
  input: TransactionInput,
  clientRequestId: string,
) {
  return database.db.transaction((tx) => postTransactionInTx(tx, userId, input, clientRequestId));
}
export async function postTransactionInTx(
  tx: Tx,
  userId: string,
  input: TransactionInput,
  clientRequestId: string,
) {
  await ownerLock(tx, userId);
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const [replay] = await tx
    .select()
    .from(transactions)
    .where(and(eq(transactions.userId, userId), eq(transactions.clientRequestId, clientRequestId)));
  if (replay) {
    if (replay.requestHash !== hash)
      throw new AppError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'This request was already used for different transaction details.',
      );
    return { transaction: publicTransaction(replay), replayed: true };
  }
  await validatePosting(tx, userId, input);
  const { movements, ...totals } = postingFor(input);
  const [row] = await tx
    .insert(transactions)
    .values({ ...input, ...totals, userId, clientRequestId, requestHash: hash })
    .returning();
  await tx
    .insert(accountMovements)
    .values(movements.map((movement) => ({ ...movement, userId, transactionId: row!.id })));
  await assertBalances(tx, userId);
  await audit(tx, userId, row!.id, 'transaction', 'create', null, row);
  return { transaction: publicTransaction(row!), replayed: false };
}

export async function validateCorrection(
  tx: Tx,
  userId: string,
  id: string,
  version: number,
  input: TransactionInput | null,
) {
  const [before] = await tx.select().from(transactions).where(ownerTransaction(userId, id));
  if (!before) throw new AppError(404, 'TRANSACTION_NOT_FOUND', 'Transaction not found.');
  if (before.version !== version || before.voidedAt)
    throw new AppError(
      409,
      'TRANSACTION_CONFLICT',
      'This transaction changed. Refresh before correcting it.',
    );
  if (input?.refundOfId === id)
    throw new AppError(400, 'REFUND_SOURCE_INVALID', 'A transaction cannot refund itself.');
  const linked = await tx
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.userId, userId),
        eq(transactions.refundOfId, id),
        isNull(transactions.voidedAt),
      ),
    );
  if (
    linked.length &&
    (!input ||
      ['type', 'amountCentavos', 'accountId', 'categoryId', 'effectiveDate'].some(
        (field) => input[field as keyof TransactionInput] !== before[field as keyof typeof before],
      ))
  )
    throw new AppError(409, 'LINKED_REFUNDS', 'Correct or void the linked refunds first.');
  if (input) await validatePosting(tx, userId, input, id);
  const allocations = await tx
    .select({ id: obligationPayments.id })
    .from(obligationPayments)
    .where(and(eq(obligationPayments.userId, userId), eq(obligationPayments.transactionId, id)))
    .limit(1);
  if (
    allocations.length &&
    (!input ||
      [
        'type',
        'amountCentavos',
        'feeCentavos',
        'accountId',
        'counterAccountId',
        'categoryId',
        'effectiveDate',
        'refundOfId',
      ].some(
        (field) => input[field as keyof TransactionInput] !== before[field as keyof typeof before],
      ))
  )
    throw new AppError(
      409,
      'LINKED_PAYMENTS',
      'Unlink obligation payments before changing or voiding this financial record.',
    );
  return before;
}
export async function correctTransaction(
  database: Database,
  userId: string,
  id: string,
  version: number,
  input: TransactionInput | null,
) {
  return database.db.transaction((tx) => correctTransactionInTx(tx, userId, id, version, input));
}
export async function correctTransactionInTx(
  tx: Tx,
  userId: string,
  id: string,
  version: number,
  input: TransactionInput | null,
) {
  await ownerLock(tx, userId);
  const before = await validateCorrection(tx, userId, id, version, input);
  await tx
    .delete(accountMovements)
    .where(and(eq(accountMovements.userId, userId), eq(accountMovements.transactionId, id)));
  const posting = input ? postingFor(input) : null;
  const [after] = await tx
    .update(transactions)
    .set({
      ...(input ?? {}),
      ...(posting
        ? { expenseCentavos: posting.expenseCentavos, incomeCentavos: posting.incomeCentavos }
        : {}),
      version: before.version + 1,
      updatedAt: new Date(),
      ...(input ? {} : { voidedAt: new Date() }),
    })
    .where(ownerTransaction(userId, id))
    .returning();
  if (posting)
    await tx
      .insert(accountMovements)
      .values(posting.movements.map((movement) => ({ ...movement, userId, transactionId: id })));
  await assertBalances(tx, userId);
  await audit(tx, userId, id, 'transaction', input ? 'correct' : 'void', before, after);
  return publicTransaction(after!);
}

export async function deleteVoidedTransaction(
  database: Database,
  userId: string,
  id: string,
  version: number,
) {
  return database.db.transaction(async (tx) => {
    await ownerLock(tx, userId);
    const [record] = await tx.select().from(transactions).where(ownerTransaction(userId, id));
    if (!record) throw new AppError(404, 'TRANSACTION_NOT_FOUND', 'Transaction not found.');
    if (record.version !== version || !record.voidedAt)
      throw new AppError(
        409,
        'TRANSACTION_CONFLICT',
        'This transaction changed. Refresh the voided transaction list before deleting it.',
      );
    const [refund] = await tx
      .select({ id: transactions.id })
      .from(transactions)
      .where(and(eq(transactions.userId, userId), eq(transactions.refundOfId, id)))
      .limit(1);
    if (refund)
      throw new AppError(
        409,
        'LINKED_REFUNDS',
        'Void and delete the linked refunds first, then delete this record.',
      );
    const [payment] = await tx
      .select({ id: obligationPayments.id })
      .from(obligationPayments)
      .where(and(eq(obligationPayments.userId, userId), eq(obligationPayments.transactionId, id)))
      .limit(1);
    if (payment)
      throw new AppError(
        409,
        'LINKED_PAYMENTS',
        'Unlink obligation payments before permanently deleting this record.',
      );
    await tx
      .delete(accountMovements)
      .where(and(eq(accountMovements.userId, userId), eq(accountMovements.transactionId, id)));
    await tx
      .delete(auditEntries)
      .where(
        and(
          eq(auditEntries.userId, userId),
          eq(auditEntries.entityId, id),
          eq(auditEntries.entityType, 'transaction'),
        ),
      );
    await tx.delete(transactions).where(ownerTransaction(userId, id));
  });
}

export type TransactionFilters = {
  id?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  accountId?: string | undefined;
  categoryId?: string | undefined;
  type?: TransactionInput['type'] | undefined;
  q?: string | undefined;
  status: 'posted' | 'voided' | 'all';
  page: number;
};
export async function transactionList(
  database: Database,
  userId: string,
  filters: TransactionFilters,
) {
  const clauses: SQL[] = [eq(transactions.userId, userId)];
  if (filters.id) clauses.push(eq(transactions.id, filters.id));
  if (filters.from) clauses.push(gte(transactions.effectiveDate, filters.from));
  if (filters.to) clauses.push(lte(transactions.effectiveDate, filters.to));
  if (filters.accountId)
    clauses.push(
      or(
        eq(transactions.accountId, filters.accountId),
        eq(transactions.counterAccountId, filters.accountId),
      )!,
    );
  if (filters.categoryId) clauses.push(eq(transactions.categoryId, filters.categoryId));
  if (filters.type) clauses.push(eq(transactions.type, filters.type));
  if (filters.q)
    clauses.push(ilike(transactions.description, `%${filters.q.replace(/[\\%_]/g, '\\$&')}%`));
  if (filters.status === 'posted') clauses.push(isNull(transactions.voidedAt));
  if (filters.status === 'voided') clauses.push(sql`${transactions.voidedAt} IS NOT NULL`);
  return database.db.transaction(
    async (tx) => {
      const [count] = await tx
        .select({ total: sql<string>`count(*)::text` })
        .from(transactions)
        .where(and(...clauses));
      const rows = await tx
        .select()
        .from(transactions)
        .where(and(...clauses))
        .orderBy(desc(transactions.effectiveDate), desc(transactions.createdAt), transactions.id)
        .limit(50)
        .offset((filters.page - 1) * 50);
      return {
        items: rows.map(publicTransaction),
        total: Number(count!.total),
        page: filters.page,
        pageSize: 50,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

export async function saveAccount(
  database: Database,
  userId: string,
  input: AccountMutation,
  id?: string,
) {
  return database.db.transaction(async (tx) => {
    const user = await ownerLock(tx, userId);
    if (input.openingDate < user.importStartDate! || input.openingDate > localDate(user.timezone))
      throw new AppError(
        400,
        'OPENING_DATE_INVALID',
        'Use an opening date between the record start and today.',
      );
    const [duplicate] = await tx
      .select()
      .from(accounts)
      .where(
        and(
          eq(accounts.userId, userId),
          sql`lower(${accounts.name}) = lower(${input.name})`,
          id ? ne(accounts.id, id) : undefined,
        ),
      );
    if (duplicate)
      throw new AppError(409, 'ACCOUNT_NAME_EXISTS', 'An account already uses that name.');
    const [before] = id
      ? await tx
          .select()
          .from(accounts)
          .where(and(eq(accounts.userId, userId), eq(accounts.id, id)))
      : [];
    if (id && !before) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
    if (before) {
      const [earliest] = await tx
        .select({ date: sql<string>`min(${transactions.effectiveDate})` })
        .from(transactions)
        .where(
          and(
            eq(transactions.userId, userId),
            isNull(transactions.voidedAt),
            or(eq(transactions.accountId, before.id), eq(transactions.counterAccountId, before.id)),
          ),
        );
      if (earliest?.date && (input.openingDate > earliest.date || input.type !== before.type))
        throw new AppError(
          409,
          'ACCOUNT_HAS_RECORDS',
          'Keep the account type and an opening date on or before its existing transactions.',
        );
    }
    const [after] = id
      ? await tx
          .update(accounts)
          .set(input)
          .where(and(eq(accounts.userId, userId), eq(accounts.id, id)))
          .returning()
      : await tx
          .insert(accounts)
          .values({ ...input, userId })
          .returning();
    await assertBalances(tx, userId);
    await audit(
      tx,
      userId,
      after!.id,
      'account',
      before ? 'correct' : 'create',
      before ?? null,
      after,
    );
    return after!;
  });
}

export async function saveCategory(
  database: Database,
  userId: string,
  input: { name: string; type: 'income' | 'expense' },
  id?: string,
) {
  return database.db.transaction(async (tx) => {
    await ownerLock(tx, userId);
    const [before] = id
      ? await tx
          .select()
          .from(categories)
          .where(and(eq(categories.userId, userId), eq(categories.id, id)))
      : [];
    if (id && !before) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Category not found.');
    if (before && before.type !== input.type)
      throw new AppError(400, 'CATEGORY_TYPE_IMMUTABLE', 'Keep the existing category type.');
    const [duplicate] = await tx
      .select()
      .from(categories)
      .where(
        and(
          eq(categories.userId, userId),
          eq(categories.type, input.type),
          sql`lower(${categories.name}) = lower(${input.name})`,
          id ? ne(categories.id, id) : undefined,
        ),
      );
    if (duplicate) throw new AppError(409, 'CATEGORY_EXISTS', 'That category already exists.');
    const [after] = id
      ? await tx
          .update(categories)
          .set(input)
          .where(and(eq(categories.userId, userId), eq(categories.id, id)))
          .returning()
      : await tx
          .insert(categories)
          .values({ ...input, userId })
          .returning();
    await audit(
      tx,
      userId,
      after!.id,
      'category',
      before ? 'correct' : 'create',
      before ?? null,
      after,
    );
    return after!;
  });
}

export async function saveBudget(
  database: Database,
  userId: string,
  weekStart: string,
  limitCentavos: number,
) {
  if (weekRange(weekStart).weekStart !== weekStart)
    throw new AppError(400, 'WEEK_START_INVALID', 'A budget week starts on Monday.');
  return database.db.transaction(async (tx) => {
    await ownerLock(tx, userId);
    const [before] = await tx
      .select()
      .from(weeklyBudgets)
      .where(and(eq(weeklyBudgets.userId, userId), eq(weeklyBudgets.weekStart, weekStart)));
    const [after] = await tx
      .insert(weeklyBudgets)
      .values({ userId, weekStart, limitCentavos })
      .onConflictDoUpdate({
        target: [weeklyBudgets.userId, weeklyBudgets.weekStart],
        set: { limitCentavos },
      })
      .returning();
    await audit(
      tx,
      userId,
      after!.id,
      'budget',
      before ? 'correct' : 'create',
      before ?? null,
      after,
    );
    return budgetFor(tx, userId, weekStart);
  });
}
