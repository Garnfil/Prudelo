import {
  centavosSchema,
  pesosToCentavos,
  transactionInputSchema,
  transactionTypeSchema,
} from '@prudelo/contracts';
import type { ProposalAction, TransactionInput } from '@prudelo/contracts';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../../db/client.js';
import { accounts, categories, transactions } from '../../db/schema.js';
import type { ChatFacts } from './tools.js';

const createFields = {
  type: transactionTypeSchema,
  effectiveDate: z.iso.date(),
  description: z.string().trim().min(1).max(160),
  amountCentavos: centavosSchema.refine((amount) => amount > 0),
  feeCentavos: centavosSchema.refine((amount) => amount >= 0).nullish(),
  accountId: z.uuid(),
  counterAccountId: z.uuid().nullable(),
  categoryId: z.uuid().nullable(),
  refundOfId: z.uuid().nullish(),
};
const create = z.object(createFields).strict();
const update = z
  .object({
    transactionId: z.uuid(),
    expectedVersion: z.number().int().positive(),
    changes: z
      .object({
        type: createFields.type.nullish(),
        effectiveDate: createFields.effectiveDate.nullish(),
        description: createFields.description.nullish(),
        amountCentavos: createFields.amountCentavos.nullish(),
        feeCentavos: createFields.feeCentavos,
        accountId: createFields.accountId.nullish(),
        counterAccountId: createFields.counterAccountId.optional(),
        categoryId: createFields.categoryId.optional(),
        refundOfId: createFields.refundOfId,
      })
      .strict(),
  })
  .strict();

const classifications: Record<TransactionInput['type'], RegExp> = {
  expense: /\b(?:expense|spent|buy|bought|purchase)\b/i,
  income: /\b(?:income|earned|salary|wages|paid to me)\b/i,
  refund: /\brefund(?:ed)?\b/i,
  transfer: /\btransfer(?:red)?\b/i,
  loan_received: /\b(?:borrowed|loan proceeds|loan disbursement|received (?:a |the )?loan)\b/i,
  loan_repayment:
    /\b(?:repaid|repay(?:ment)?|(?:debt|loan|credit(?: card)?) (?:principal|payment))\b/i,
};
export const creationRequest =
  /(?:^|[.!?\n]\s*|\b(?:please|(?:can|could|would) you|(?:want|need) to)\s+)(?:add|record|log|track|enter)\b/i;
export const correctionRequest =
  /(?:^|[.!?\n]\s*|\b(?:please|(?:can|could|would) you|(?:want|need) to)\s+)(?:correct|change|update|fix|edit|adjust)\b/i;

type Condition = { today: string; yesterday: string; text: string };
type References = Awaited<ReturnType<typeof chatReferences>>;
type Result = { action: ProposalAction } | { clarification: string };
type Observed = Pick<NonNullable<ChatFacts['transactions']>, 'items' | 'total'>;
type EvidenceFields = z.infer<typeof update>['changes'];

function normalized(value: string) {
  return value.normalize('NFKC').trim().toLocaleLowerCase('en-PH');
}

function pattern(value: string) {
  return normalized(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentions(text: string, value: string) {
  return (
    Boolean(value.trim()) &&
    new RegExp(`(^|[^\\p{L}\\p{N}])${pattern(value)}($|[^\\p{L}\\p{N}])`, 'u').test(
      normalized(text),
    )
  );
}

export async function chatReferences(database: Database, userId: string) {
  return {
    accounts: await database.db
      .select({ id: accounts.id, name: accounts.name })
      .from(accounts)
      .where(eq(accounts.userId, userId))
      .orderBy(accounts.name, accounts.id),
    categories: await database.db
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .where(eq(categories.userId, userId))
      .orderBy(categories.name, categories.id),
  };
}

export function promptReferences(references: References, text: string) {
  return {
    accounts: references.accounts.filter((account) => mentions(text, account.name)).slice(0, 12),
    categories: references.categories
      .filter((category) => mentions(text, category.name))
      .slice(0, 12),
  };
}

function explicitAccount(references: References['accounts'], id: string, text: string) {
  const named = references.find((item) => item.id === id);
  if (!named) return false;
  let evidence = normalized(text);
  for (const other of references) {
    if (other.name.length > named.name.length && mentions(other.name, named.name)) {
      evidence = evidence.replaceAll(normalized(other.name), ' ');
    }
  }
  return mentions(evidence, named.name);
}

function dateIsExplicit(value: string, { today, yesterday, text }: Condition) {
  const candidates = new Set(text.match(/\b\d{4}-\d{2}-\d{2}\b/g));
  if (/\byesterday\b/i.test(text)) candidates.add(yesterday);
  if (/\btoday\b/i.test(text)) candidates.add(today);
  return candidates.size === 1 && candidates.has(value);
}

function statedAmounts(text: string) {
  return [
    ...text
      .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
      .matchAll(
        /(?:^|[^\p{L}\p{N}.,])(?:₱|PHP\s*)?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)(?=$|[^\p{L}\p{N}.,]|[.,](?!\d))/giu,
      ),
  ].flatMap((match) => {
    try {
      return [pesosToCentavos(match[1]!.replaceAll(',', ''))];
    } catch {
      return [];
    }
  });
}

function feeIsExplicit(amount: number, text: string) {
  return amount === 0
    ? /\b(?:no|remove|zero) (?:fee|interest)\b/i.test(text)
    : /\b(?:fee|interest)\b/i.test(text) && statedAmounts(text).includes(amount);
}

function transferDirection(
  source: string,
  destination: string,
  references: References,
  text: string,
) {
  const from = references.accounts.find((account) => account.id === source);
  const to = references.accounts.find((account) => account.id === destination);
  return Boolean(
    from &&
    to &&
    new RegExp(
      `\\bfrom\\s+${pattern(from.name)}\\s+to\\s+${pattern(to.name)}(?=$|[^\\p{L}\\p{N}])`,
      'u',
    ).test(normalized(text)),
  );
}

function missing(issues: string[]): Result {
  return { clarification: `Could you confirm ${issues.join(', ')}?` };
}

function identifies(item: Observed['items'][number], observed: Observed, text: string) {
  if (mentions(text, item.id)) return true;
  if (observed.total !== observed.items.length) return false;
  const matches = observed.items.filter((row) => mentions(text, row.description));
  return matches.length === 1 && matches[0]?.id === item.id;
}

function validateFields(
  input: EvidenceFields,
  evidence: Condition,
  references: References,
  observed: Observed | undefined,
) {
  const { text } = evidence;
  const issues: string[] = [];
  if (input.type && !classifications[input.type].test(text))
    issues.push('the transaction classification');
  if (input.amountCentavos && !statedAmounts(text).includes(input.amountCentavos))
    issues.push('the PHP amount');
  if (input.effectiveDate && !dateIsExplicit(input.effectiveDate, evidence))
    issues.push('the date using YYYY-MM-DD, today, or yesterday');
  if (input.accountId && !explicitAccount(references.accounts, input.accountId, text))
    issues.push('the exact account name');
  if (input.counterAccountId && !explicitAccount(references.accounts, input.counterAccountId, text))
    issues.push('the second account name');
  if (input.categoryId && !explicitAccount(references.categories, input.categoryId, text))
    issues.push('the category name');
  if (input.feeCentavos != null && !feeIsExplicit(input.feeCentavos, text))
    issues.push('the fee or interest amount');
  if (input.refundOfId) {
    const original = observed?.items.find((item) => item.id === input.refundOfId);
    if (!observed || !original || !identifies(original, observed, text)) {
      issues.push('the original purchase for the refund');
    }
  }
  return issues;
}

export async function proposeChatIntent(
  database: Database,
  userId: string,
  name: string,
  raw: unknown,
  evidence: Condition,
  references: References,
  observed: Observed | undefined,
): Promise<Result | null> {
  if (name === 'stage_transaction_proposal') {
    if (!creationRequest.test(evidence.text) || correctionRequest.test(evidence.text)) {
      return missing(['whether you want to add a new transaction']);
    }
    const input = create.safeParse(raw);
    if (!input.success)
      return missing([
        'the PHP amount',
        'the date',
        'the transaction classification',
        'the account',
      ]);
    const { feeCentavos, ...draft } = input.data;
    const problems = validateFields(
      { ...draft, feeCentavos: feeCentavos || null },
      evidence,
      references,
      observed,
    );
    if (
      ['transfer', 'loan_received', 'loan_repayment'].includes(draft.type) &&
      !draft.counterAccountId
    ) {
      problems.push('the second account name');
    }
    if (
      draft.type === 'transfer' &&
      draft.counterAccountId &&
      !transferDirection(draft.accountId, draft.counterAccountId, references, evidence.text)
    ) {
      problems.push(
        'the transfer direction using “from [source account] to [destination account]”',
      );
    }
    if (problems.length) return missing(problems);
    const parsed = transactionInputSchema.safeParse({
      ...draft,
      description: mentions(evidence.text, draft.description)
        ? draft.description
        : 'Chat transaction',
      feeCentavos: feeCentavos ?? 0,
      refundOfId: draft.refundOfId ?? null,
    });
    return parsed.success
      ? { action: { kind: 'transaction.create', draft: parsed.data } }
      : missing(['the transaction details']);
  }

  if (name !== 'propose_transaction_update') return null;
  if (!correctionRequest.test(evidence.text))
    return missing(['whether you want to correct an existing transaction']);
  const parsed = update.safeParse(raw);
  if (!parsed.success) return missing(['the existing transaction and the fields to change']);
  const { transactionId, expectedVersion, changes } = parsed.data;
  const item = observed?.items.find((row) => row.id === transactionId);
  if (
    !observed ||
    !item ||
    item.version !== expectedVersion ||
    !identifies(item, observed, evidence.text)
  ) {
    return missing(['which posted transaction to change, using its description and date']);
  }

  const [row] = await database.db
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.userId, userId),
        eq(transactions.id, transactionId),
        isNull(transactions.voidedAt),
      ),
    );
  if (!row || row.version !== expectedVersion)
    return missing(['the current transaction after refreshing its details']);

  const changesOnly = {
    type: changes.type ?? row.type,
    description: changes.description ?? row.description,
    effectiveDate: changes.effectiveDate ?? row.effectiveDate,
    amountCentavos: changes.amountCentavos ?? row.amountCentavos,
    feeCentavos: changes.feeCentavos ?? row.feeCentavos,
    accountId: changes.accountId ?? row.accountId,
    counterAccountId: changes.counterAccountId ?? row.counterAccountId,
    categoryId: changes.categoryId ?? row.categoryId,
    refundOfId: changes.refundOfId ?? row.refundOfId,
  };
  const problems = validateFields(changes, evidence, references, observed);
  if (changes.description && !mentions(evidence.text, changes.description))
    problems.push('the new description');
  if (problems.length) return missing(problems);
  if (
    Object.entries(changesOnly).every(
      ([field, value]) => row[field as keyof typeof changesOnly] === value,
    )
  ) {
    return missing(['what you want to change']);
  }
  const draft = transactionInputSchema.safeParse(changesOnly);
  return draft.success
    ? { action: { kind: 'transaction.correct', transactionId, expectedVersion, draft: draft.data } }
    : missing(['the corrected transaction details']);
}
