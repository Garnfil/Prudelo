import {
  budgetFor,
  spendingFor,
  accountBalances,
  transactionList,
} from '../transactions/service.js';
import { obligationList } from '../obligations/service.js';
import type { Database } from '../../db/client.js';
import { transactionTypeSchema } from '@prudelo/contracts';
import { z } from 'zod';

const date = z.iso.date();
const spanFields = { from: date, to: date };
const span = z.object(spanFields).strict();
const list = span.extend({
  type: transactionTypeSchema.nullable(),
  query: z.string().trim().max(80).nullable().optional(),
});
const noArgs = z.object({}).strict();

export function functionTool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
) {
  return {
    type: 'function' as const,
    name,
    description,
    strict: true,
    parameters: {
      type: 'object',
      properties,
      additionalProperties: false,
      required: Object.keys(properties),
    },
  };
}

export const string = { type: 'string' } as const;
export const nullableString = { type: ['string', 'null'] } as const;
export const nullableInteger = { type: ['integer', 'null'] } as const;
const rangeProperties = { from: string, to: string };
const transactionType = { type: 'string', enum: transactionTypeSchema.options };

export const chatTools = [
  functionTool(
    'get_spending_summary',
    'Read posted net spending and income between two inclusive ISO dates, up to 90 days.',
    rangeProperties,
  ),
  functionTool(
    'list_transactions',
    'Find posted transactions between two inclusive ISO dates, up to 90 days. Filter by optional type and description query. Use this to identify a unique correction target.',
    {
      ...rangeProperties,
      type: { type: ['string', 'null'], enum: [...transactionTypeSchema.options, null] },
      query: nullableString,
    },
  ),
  functionTool('get_account_balances', 'Read current recorded balances for owned accounts.', {}),
  functionTool(
    'get_upcoming_obligations',
    'Read open and overdue obligations with remaining amounts, separate from spending.',
    {},
  ),
  functionTool(
    'get_weekly_budget',
    'Read the weekly budget for the week containing this ISO date.',
    { date: string },
  ),
  functionTool(
    'stage_transaction_proposal',
    'Request a pending proposal for one new transaction. User must give the amount, account, date, and classification. Date must be ISO or an explicitly stated today or yesterday. Use the supplied owned reference IDs, null for unused fields, and 0 for no explicit fee.',
    {
      type: transactionType,
      amountCentavos: { type: 'integer' },
      effectiveDate: string,
      accountId: string,
      description: string,
      categoryId: nullableString,
      counterAccountId: nullableString,
      feeCentavos: nullableInteger,
      refundOfId: nullableString,
    },
  ),
  functionTool(
    'propose_transaction_update',
    'Request a pending correction to an identified posted transaction. Get its ID and version from an earlier list_transactions result. Set fields to null to retain their current values. Include only explicitly requested changes.',
    {
      transactionId: string,
      expectedVersion: { type: 'integer' },
      changes: {
        type: 'object',
        additionalProperties: false,
        properties: {
          type: { type: ['string', 'null'], enum: [...transactionTypeSchema.options, null] },
          description: nullableString,
          effectiveDate: nullableString,
          amountCentavos: nullableInteger,
          feeCentavos: nullableInteger,
          accountId: nullableString,
          counterAccountId: nullableString,
          categoryId: nullableString,
          refundOfId: nullableString,
        },
        required: [
          'type',
          'description',
          'effectiveDate',
          'amountCentavos',
          'feeCentavos',
          'accountId',
          'counterAccountId',
          'categoryId',
          'refundOfId',
        ],
      },
    },
  ),
];

const listItem = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  description: z.string(),
  type: transactionTypeSchema,
  effectiveDate: date,
  amountCentavos: z.number().int(),
  feeCentavos: z.number().int(),
  expenseCentavos: z.number().int(),
  incomeCentavos: z.number().int(),
});
const previousResults = z.object({
  transactions: z.object({
    items: z.array(listItem).max(12),
    total: z.number().int().nonnegative(),
  }),
});
export function previousTransactions(value: unknown) {
  const parsed = previousResults.safeParse(value);
  return parsed.success ? parsed.data.transactions : undefined;
}

type TransactionFacts = z.infer<typeof listItem>;
type Span = z.infer<typeof span>;
type Budget = Awaited<ReturnType<typeof budgetFor>>;
type Balance = Awaited<ReturnType<typeof accountBalances>>[number];
type Obligation = Awaited<ReturnType<typeof obligationList>>['items'][number];
export type ChatFacts = {
  spending?: Span & Awaited<ReturnType<typeof spendingFor>>;
  transactions?: Span & { total: number; items: TransactionFacts[] };
  budget?: Budget;
  accounts?: Pick<Balance, 'id' | 'name' | 'type' | 'balanceCentavos'>[];
  obligations?: {
    asOf: string;
    total: number;
    items: Pick<Obligation, 'id' | 'provider' | 'dueDate' | 'remainingCentavos' | 'status'>[];
  };
};

const maxSpanDays = 90;
function bounded({ from, to }: Span) {
  return to >= from && Date.parse(to) - Date.parse(from) < maxSpanDays * 86400000;
}

export async function readChatTool(
  database: Database,
  userId: string,
  today: string,
  name: string,
  args: unknown,
): Promise<ChatFacts | null> {
  const db = database.db;
  switch (name) {
    case 'get_spending_summary': {
      const dates = span.parse(args);
      if (!bounded(dates)) return null;
      const totals = await db.transaction((tx) => spendingFor(tx, userId, dates.from, dates.to), {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
      return { spending: { ...dates, ...totals, categories: totals.categories.slice(0, 15) } };
    }
    case 'list_transactions': {
      const { from, to, type, query } = list.parse(args);
      if (!bounded({ from, to })) return null;
      const { total, items } = await transactionList(database, userId, {
        from,
        to,
        q: query ?? undefined,
        type: type ?? undefined,
        status: 'posted',
        page: 1,
      });
      return {
        transactions: {
          from,
          to,
          total,
          items: items.slice(0, 12).map((item) => listItem.parse(item)),
        },
      };
    }
    case 'get_account_balances': {
      noArgs.parse(args);
      const rows = await accountBalances(db, userId);
      return {
        accounts: rows
          .slice(0, 25)
          .map(({ id, name, type, balanceCentavos }) => ({ id, name, type, balanceCentavos })),
      };
    }
    case 'get_upcoming_obligations': {
      noArgs.parse(args);
      const { items, total } = await obligationList(database, userId, 'upcoming');
      return {
        obligations: {
          asOf: today,
          total,
          items: items.slice(0, 12).map(({ id, provider, dueDate, remainingCentavos, status }) => ({
            id,
            provider,
            dueDate,
            remainingCentavos,
            status,
          })),
        },
      };
    }
    case 'get_weekly_budget': {
      const input = z.object({ date }).strict().parse(args);
      const budget = await db.transaction((tx) => budgetFor(tx, userId, input.date), {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
      return { budget: { ...budget, categories: budget.categories.slice(0, 15) } };
    }
    default:
      return null;
  }
}
