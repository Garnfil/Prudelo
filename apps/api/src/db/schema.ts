import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  date,
  index,
  integer,
  foreignKey,
  jsonb,
  json,
  pgTable,
  timestamp,
  text,
  uniqueIndex,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    googleSubject: varchar('google_subject', { length: 255 }).notNull().unique(),
    email: varchar('email', { length: 320 }).notNull(),
    displayName: varchar('display_name', { length: 120 }).notNull(),
    timezone: varchar('timezone', { length: 100 }).notNull().default('Asia/Manila'),
    importStartDate: date('import_start_date'),
    weeklyLimitCentavos: bigint('weekly_limit_centavos', { mode: 'number' }),
    setupCompletedAt: timestamp('setup_completed_at', { withTimezone: true }),
    chatRetentionDays: integer('chat_retention_days'),
    excerptRetentionDays: integer('excerpt_retention_days'),
    chatGeneration: integer('chat_generation').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('weekly_limit_valid', sql`${table.weeklyLimitCentavos} BETWEEN 0 AND 9000000000000`),
    check(
      'chat_retention_valid',
      sql`${table.chatRetentionDays} IS NULL OR ${table.chatRetentionDays} BETWEEN 1 AND 3650`,
    ),
    check(
      'excerpt_retention_valid',
      sql`${table.excerptRetentionDays} IS NULL OR ${table.excerptRetentionDays} BETWEEN 1 AND 3650`,
    ),
  ],
);

export const accounts = pgTable(
  'accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 80 }).notNull(),
    type: varchar('type', { length: 20 }).notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('PHP'),
    openingBalanceCentavos: bigint('opening_balance_centavos', { mode: 'number' }).notNull(),
    openingDate: date('opening_date').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('accounts_owner_name_unique').on(table.userId, sql`lower(${table.name})`),
    uniqueIndex('accounts_owner_id_unique').on(table.userId, table.id),
    check('account_type_valid', sql`${table.type} IN ('asset', 'liability')`),
    check('account_currency_php', sql`${table.currency} = 'PHP'`),
    check(
      'opening_balance_safe',
      sql`${table.openingBalanceCentavos} BETWEEN -9000000000000 AND 9000000000000`,
    ),
    check(
      'liability_not_positive',
      sql`${table.type} <> 'liability' OR ${table.openingBalanceCentavos} <= 0`,
    ),
  ],
);

// Shape required by connect-pg-simple. Created through migrations, never at request time.
export const sessions = pgTable(
  'sessions',
  {
    sid: varchar('sid').primaryKey(),
    sess: json('sess').notNull(),
    expire: timestamp('expire', { precision: 6 }).notNull(),
  },
  (table) => [index('sessions_expire_idx').on(table.expire)],
);

export const categories = pgTable(
  'categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 60 }).notNull(),
    type: varchar('type', { length: 12 }).notNull(),
  },
  (t) => [
    unique('categories_owner_id').on(t.userId, t.id),
    uniqueIndex('categories_owner_name').on(t.userId, sql`lower(${t.name})`, t.type),
    check('category_type', sql`${t.type} IN ('income','expense')`),
  ],
);

export const transactions = pgTable(
  'transactions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: varchar('type', { length: 20 }).notNull(),
    description: varchar('description', { length: 160 }).notNull(),
    effectiveDate: date('effective_date').notNull(),
    amountCentavos: bigint('amount_centavos', { mode: 'number' }).notNull(),
    feeCentavos: bigint('fee_centavos', { mode: 'number' }).notNull().default(0),
    accountId: uuid('account_id').notNull(),
    counterAccountId: uuid('counter_account_id'),
    categoryId: uuid('category_id'),
    refundOfId: uuid('refund_of_id'),
    expenseCentavos: bigint('expense_centavos', { mode: 'number' }).notNull(),
    incomeCentavos: bigint('income_centavos', { mode: 'number' }).notNull(),
    version: integer('version').notNull().default(1),
    clientRequestId: uuid('client_request_id').notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
  },
  (t) => [
    unique('transactions_owner_id').on(t.userId, t.id),
    uniqueIndex('transactions_request').on(t.userId, t.clientRequestId),
    index('transactions_owner_date').on(t.userId, t.effectiveDate),
    foreignKey({
      columns: [t.userId, t.accountId],
      foreignColumns: [accounts.userId, accounts.id],
    }),
    foreignKey({
      columns: [t.userId, t.counterAccountId],
      foreignColumns: [accounts.userId, accounts.id],
    }),
    foreignKey({
      columns: [t.userId, t.categoryId],
      foreignColumns: [categories.userId, categories.id],
    }),
    foreignKey({ columns: [t.userId, t.refundOfId], foreignColumns: [t.userId, t.id] }),
    check(
      'transaction_amount',
      sql`${t.amountCentavos} > 0 AND ${t.amountCentavos} + ${t.feeCentavos} <= 9000000000000 AND ${t.feeCentavos} >= 0`,
    ),
    check(
      'transaction_type',
      sql`${t.type} IN ('income','expense','refund','transfer','loan_received','loan_repayment')`,
    ),
  ],
);

export const accountMovements = pgTable(
  'account_movements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    transactionId: uuid('transaction_id').notNull(),
    accountId: uuid('account_id').notNull(),
    amountCentavos: bigint('amount_centavos', { mode: 'number' }).notNull(),
  },
  (t) => [
    uniqueIndex('movement_transaction_account').on(t.userId, t.transactionId, t.accountId),
    index('movements_owner_account').on(t.userId, t.accountId),
    foreignKey({
      columns: [t.userId, t.transactionId],
      foreignColumns: [transactions.userId, transactions.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.userId, t.accountId],
      foreignColumns: [accounts.userId, accounts.id],
    }),
  ],
);

export const weeklyBudgets = pgTable(
  'weekly_budgets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    weekStart: date('week_start').notNull(),
    limitCentavos: bigint('limit_centavos', { mode: 'number' }).notNull(),
  },
  (t) => [
    uniqueIndex('weekly_budget_owner_week').on(t.userId, t.weekStart),
    check('budget_limit', sql`${t.limitCentavos} BETWEEN 0 AND 9000000000000`),
  ],
);

export const auditEntries = pgTable(
  'audit_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    entityId: uuid('entity_id').notNull(),
    entityType: varchar('entity_type', { length: 20 }).notNull(),
    action: varchar('action', { length: 20 }).notNull(),
    before: jsonb('before'),
    after: jsonb('after'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('audit_owner_entity').on(t.userId, t.entityId)],
);

export const obligations = pgTable(
  'obligations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: varchar('provider', { length: 100 }).notNull(),
    amountDueCentavos: bigint('amount_due_centavos', { mode: 'number' }).notNull(),
    dueDate: date('due_date').notNull(),
    version: integer('version').default(1).notNull(),
    clientRequestId: uuid('client_request_id').notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    unique('obligations_owner_id').on(t.userId, t.id),
    uniqueIndex('obligations_request').on(t.userId, t.clientRequestId),
    index('obligations_owner_due').on(t.userId, t.dueDate),
    check(
      'obligation_amount',
      sql`${t.amountDueCentavos} > 0 AND ${t.amountDueCentavos} <= 9000000000000`,
    ),
  ],
);

export const obligationPayments = pgTable(
  'obligation_payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    obligationId: uuid('obligation_id').notNull(),
    transactionId: uuid('transaction_id').notNull(),
    amountCentavos: bigint('amount_centavos', { mode: 'number' }).notNull(),
    clientRequestId: uuid('client_request_id').notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('payment_request').on(t.userId, t.clientRequestId),
    uniqueIndex('payment_obligation_transaction').on(t.userId, t.obligationId, t.transactionId),
    foreignKey({
      columns: [t.userId, t.obligationId],
      foreignColumns: [obligations.userId, obligations.id],
    }),
    foreignKey({
      columns: [t.userId, t.transactionId],
      foreignColumns: [transactions.userId, transactions.id],
    }),
    check(
      'payment_positive',
      sql`${t.amountCentavos} > 0 AND ${t.amountCentavos} <= 9000000000000`,
    ),
  ],
);

export const proposals = pgTable(
  'proposals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    origin: varchar('origin', { length: 12 }).notNull(),
    sourceLabel: varchar('source_label', { length: 100 }).notNull(),
    sourceKey: varchar('source_key', { length: 255 }),
    sourceExcerpt: varchar('source_excerpt', { length: 2000 }).notNull().default(''),
    action: jsonb('action').notNull(),
    status: varchar('status', { length: 12 }).notNull().default('pending'),
    version: integer('version').default(1).notNull(),
    clientRequestId: uuid('client_request_id').notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    executionKey: uuid('execution_key').defaultRandom().notNull(),
    approvalKey: uuid('approval_key'),
    approvedFromVersion: integer('approved_from_version'),
    result: jsonb('result'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('proposals_request').on(t.userId, t.clientRequestId),
    unique('proposals_owner_id').on(t.userId, t.id),
    uniqueIndex('proposals_source').on(t.userId, t.origin, t.sourceKey),
    index('proposals_owner_status').on(t.userId, t.status),
    check('proposal_status', sql`${t.status} IN ('pending','approved','rejected')`),
    check('proposal_origin', sql`${t.origin} IN ('manual','email','chat')`),
  ],
);

export const gmailConnections = pgTable(
  'gmail_connections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    encryptedRefreshToken: text('encrypted_refresh_token'),
    status: varchar('status', { length: 20 }).notNull().default('disconnected'),
    generation: integer('generation').notNull().default(1),
    labelId: varchar('label_id', { length: 255 }),
    labelName: varchar('label_name', { length: 255 }),
    accountId: uuid('account_id'),
    connectedAt: timestamp('connected_at', { withTimezone: true }),
  },
  (t) => [
    unique('gmail_owner').on(t.userId),
    unique('gmail_owner_id').on(t.userId, t.id),
    foreignKey({
      columns: [t.userId, t.accountId],
      foreignColumns: [accounts.userId, accounts.id],
    }),
  ],
);

export const syncJobs = pgTable(
  'sync_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    connectionId: uuid('connection_id').notNull(),
    generation: integer('generation').notNull(),
    clientRequestId: uuid('client_request_id').notNull(),
    status: varchar('status', { length: 20 }).notNull().default('queued'),
    startDate: date('start_date').notNull(),
    timezone: varchar('timezone', { length: 80 }).notNull(),
    pageToken: text('page_token'),
    pendingIds: jsonb('pending_ids').$type<string[]>().notNull().default([]),
    listingDone: integer('listing_done').notNull().default(0),
    scanned: integer('scanned').notNull().default(0),
    staged: integer('staged').notNull().default(0),
    skipped: integer('skipped').notNull().default(0),
    failed: integer('failed').notNull().default(0),
    runScanned: integer('run_scanned').notNull().default(0),
    retries: integer('retries').notNull().default(0),
    retryImportId: uuid('retry_import_id'),
    errorCode: varchar('error_code', { length: 40 }),
    leaseId: uuid('lease_id'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    unique('sync_owner_id').on(t.userId, t.id),
    uniqueIndex('sync_request').on(t.userId, t.clientRequestId),
    uniqueIndex('sync_active_connection')
      .on(t.connectionId)
      .where(sql`${t.status} IN ('queued','running','paused')`),
    index('sync_runnable').on(t.status, t.nextAttemptAt),
    foreignKey({
      columns: [t.userId, t.connectionId],
      foreignColumns: [gmailConnections.userId, gmailConnections.id],
    }),
  ],
);

export const importMessages = pgTable(
  'import_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    connectionId: uuid('connection_id').notNull(),
    gmailMessageId: varchar('gmail_message_id', { length: 255 }).notNull(),
    status: varchar('status', { length: 24 }).notNull(),
    reason: varchar('reason', { length: 80 }).notNull(),
    subject: varchar('subject', { length: 200 }).notNull().default(''),
    excerpt: varchar('excerpt', { length: 2000 }).notNull().default(''),
    parserVersion: varchar('parser_version', { length: 40 }).notNull(),
    proposalId: uuid('proposal_id'),
    referenceHash: varchar('reference_hash', { length: 64 }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('import_gmail_id').on(t.userId, t.connectionId, t.gmailMessageId),
    index('import_owner_created').on(t.userId, t.createdAt),
    foreignKey({
      columns: [t.userId, t.connectionId],
      foreignColumns: [gmailConnections.userId, gmailConnections.id],
    }),
    foreignKey({
      columns: [t.userId, t.proposalId],
      foreignColumns: [proposals.userId, proposals.id],
    }),
  ],
);

// Application-wide monthly reservations. Null usage means the result or cost is unknown;
// those reservations continue to consume the full amount reserved.
export const aiUsage = pgTable(
  'ai_usage',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    requestId: uuid('request_id').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    purpose: varchar('purpose', { length: 24 }).notNull(),
    model: varchar('model', { length: 80 }).notNull(),
    month: date('month').notNull(),
    reservedMicros: bigint('reserved_micros', { mode: 'number' }).notNull(),
    actualMicros: bigint('actual_micros', { mode: 'number' }),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    status: varchar('status', { length: 24 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('ai_usage_month').on(t.month), index('ai_usage_owner_month').on(t.userId, t.month)],
);

export const chatTurns = pgTable(
  'chat_turns',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    clientRequestId: uuid('client_request_id').notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    userText: varchar('user_text', { length: 2000 }).notNull(),
    assistantText: varchar('assistant_text', { length: 4000 }).notNull(),
    facts: jsonb('facts'),
    proposalId: uuid('proposal_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('chat_turn_request').on(t.userId, t.clientRequestId),
    index('chat_turn_owner_created').on(t.userId, t.createdAt),
    foreignKey({
      columns: [t.userId, t.proposalId],
      foreignColumns: [proposals.userId, proposals.id],
    }),
  ],
);

export const chatRequestTombstones = pgTable(
  'chat_request_tombstones',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    clientRequestId: uuid('client_request_id').notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('chat_request_tombstone_owner_request').on(t.userId, t.clientRequestId)],
);

export const budgetAdvice = pgTable(
  'budget_advice',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    weekStart: date('week_start').notNull(),
    fingerprint: varchar('fingerprint', { length: 64 }).notNull(),
    model: varchar('model', { length: 80 }).notNull(),
    promptVersion: varchar('prompt_version', { length: 20 }).notNull(),
    advice: varchar('advice', { length: 3000 }).notNull(),
    generatedAt: timestamp('generated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('budget_advice_owner_week').on(t.userId, t.weekStart)],
);
