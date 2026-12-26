import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { createFixture } from './fixture.js';
import { createAiRuntime } from '../src/modules/ai/gateway.js';
import { proposals, transactions, chatTurns } from '../src/db/schema.js';
import { localDate } from '@prudelo/contracts';
import { logger } from '../src/lib/logger.js';

logger.level = 'silent';
function response(output: unknown[]) {
  return {
    status: 'completed',
    output,
    usage: { input_tokens: 200, output_tokens: 40, total_tokens: 240 },
  };
}
function call(name: string, args: Record<string, unknown>) {
  return {
    type: 'function_call',
    id: `fc_${randomUUID()}`,
    call_id: `call_${randomUUID()}`,
    name,
    arguments: JSON.stringify(args),
    status: 'completed',
  };
}
const say = (text: string) => ({
  type: 'message',
  status: 'completed',
  content: [{ type: 'output_text', text }],
});

test('chat owns bounded history, asks for missing facts, and stages idempotent pending proposals only', async (t) => {
  let bpiId = '',
    callCount = 0;
  const fetcher: typeof fetch = async () => {
    callCount++;
    const next = response([
      call('stage_transaction_proposal', {
        type: 'expense',
        amountCentavos: 12500,
        effectiveDate: '2026-11-20',
        accountId: bpiId,
        description: 'lunch',
        categoryId: null,
        counterAccountId: null,
        feeCentavos: 0,
        refundOfId: null,
      }),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 15));
    return Response.json(next);
  };
  const fixture = await createFixture(undefined, (database) =>
    createAiRuntime(database, 'fixture-key', 'gpt-5.4-mini', 5, 0.75, 4.5, fetcher),
  );
  t.after(() => fixture.close());
  const { request, owned, database } = fixture;
  const bpi = owned[0]!;
  bpiId = bpi.id;
  const clientRequestId = randomUUID(),
    text = 'Record an expense of PHP 125 for lunch on 2026-11-20 in BPI.';
  const body = { clientRequestId, text };
  const [first, retry] = await Promise.all([
    request('/chat/messages', body),
    request('/chat/messages', body),
  ]);
  assert.deepEqual([first.status, retry.status].sort(), [200, 201]);
  const created = (await first.json()) as {
    id: string;
    proposalId: string;
    facts: unknown;
    createdAt: string;
  };
  const replay = (await retry.json()) as { id: string };
  assert.equal(created.id, replay.id);
  assert.ok(created.proposalId);
  assert.ok(created.createdAt);
  assert.equal((await database.db.select().from(proposals)).length, 1);
  assert.equal(
    (await database.db.select().from(transactions)).length,
    0,
    'chat never posts the pending action',
  );
  const conflict = await request('/chat/messages', { clientRequestId, text: `${text} different` });
  assert.equal(conflict.status, 409);

  const missing = await request('/chat/messages', {
    clientRequestId: randomUUID(),
    text: 'Record an expense of PHP 125 for lunch in BPI.',
  });
  assert.equal(missing.status, 201);
  const clarification = (await missing.json()) as {
    proposalId: string | null;
    facts: { needsDetails?: boolean };
    assistantText: string;
  };
  assert.equal(clarification.proposalId, null);
  assert.equal(clarification.facts.needsDetails, true, JSON.stringify(clarification));
  assert.match(clarification.assistantText, /date/i);
  for (const [incomplete, field] of [
    ['Record an expense of PHP 125 for lunch on 2026-11-20.', /account/i],
    ['Record PHP 125 for lunch on 2026-11-20 in BPI.', /classification/i],
  ] as const) {
    const reply = await request('/chat/messages', {
      clientRequestId: randomUUID(),
      text: incomplete,
    });
    assert.equal(reply.status, 201);
    const turn = await reply.json();
    assert.equal(turn.proposalId, null);
    assert.match(turn.assistantText, field);
  }
  assert.equal((await database.db.select().from(proposals)).length, 1);
  const informational = await request('/chat/messages', {
    clientRequestId: randomUUID(),
    text: 'I spent PHP 125 for lunch on 2026-11-20 in BPI. Did I exceed my weekly budget?',
  });
  assert.equal(informational.status, 201);
  assert.equal((await informational.json()).proposalId, null);
  assert.equal((await database.db.select().from(proposals)).length, 1);
  assert.equal(callCount, 5, 'the concurrent submission shares one provider call');
  const history = await request('/chat/messages', undefined, 'GET');
  const saved = (await history.json()) as {
    items: { proposalId: string | null; facts: unknown; createdAt: string }[];
  };
  assert.equal(saved.items.length, 5);
  assert.ok(saved.items[0]?.facts);
  assert.ok(saved.items[0]?.createdAt);
  assert.equal((await database.db.select().from(chatTurns)).length, 5);
});

test('chat requires authentication and CSRF and returns the shared AI cap as a recoverable error', async (t) => {
  const fixture = await createFixture(undefined, (database) =>
    createAiRuntime(database, 'fixture-key', 'gpt-5.4-mini', 0, 0.75, 4.5, async () => {
      throw new Error('provider must not be called');
    }),
  );
  t.after(() => fixture.close());
  assert.equal(
    (await fixture.request('/chat/messages', undefined, 'GET', { Cookie: '' })).status,
    401,
  );
  assert.equal(
    (
      await fixture.request(
        '/chat/messages',
        { clientRequestId: randomUUID(), text: 'Explain spending' },
        'POST',
        { 'X-CSRF-Token': 'wrong' },
      )
    ).status,
    403,
  );
  const capped = await fixture.request('/chat/messages', {
    clientRequestId: randomUUID(),
    text: 'How much did I spend last week?',
  });
  assert.equal(capped.status, 429);
});

test('chat uses explicit active turn context, keeps legacy context, and binds retries to context', async (t) => {
  const inputs: string[] = [];
  const fixture = await createFixture(undefined, (database) =>
    createAiRuntime(database, 'fixture-key', 'gpt-5.4-mini', 10, 0.75, 4.5, async (_url, init) => {
      inputs.push(String(init?.body));
      return Response.json(response([say('I can help with that.')]));
    }),
  );
  t.after(() => fixture.close());
  const { request } = fixture;
  const first = await request('/chat/messages', {
    clientRequestId: randomUUID(),
    text: 'First saved message',
  });
  const firstId = ((await first.json()) as { id: string }).id;
  assert.equal(first.status, 201);

  const freshId = randomUUID();
  const fresh = await request('/chat/messages', {
    clientRequestId: freshId,
    text: 'A fresh question',
    contextTurnIds: [],
  });
  assert.equal(fresh.status, 201);
  assert.equal(inputs.at(-1)!.includes('First saved message'), false);

  const legacy = await request('/chat/messages', {
    clientRequestId: randomUUID(),
    text: 'A legacy followup',
  });
  assert.equal(legacy.status, 201);
  assert.equal(inputs.at(-1)!.includes('First saved message'), true);

  const selectedId = randomUUID();
  const selectedBody = {
    clientRequestId: selectedId,
    text: 'Continue that topic',
    contextTurnIds: [firstId],
  };
  const selected = await request('/chat/messages', selectedBody);
  assert.equal(selected.status, 201);
  assert.equal(inputs.at(-1)!.includes('First saved message'), true);
  assert.equal(inputs.at(-1)!.includes('A legacy followup'), false);
  assert.equal((await request('/chat/messages', selectedBody)).status, 200);
  assert.equal(
    (await request('/chat/messages', { ...selectedBody, contextTurnIds: [] })).status,
    409,
  );

  const invalid = await request('/chat/messages', {
    clientRequestId: randomUUID(),
    text: 'Invalid context',
    contextTurnIds: [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()],
  });
  assert.equal(invalid.status, 400);
});

test('chat reads deterministic window totals, stages versioned corrections, and approval retries post once', async (t) => {
  const date = localDate('Asia/Manila');
  let requestIndex = 0;
  const modelInputs: string[] = [];
  const fetcher: typeof fetch = async (_url, init) => {
    requestIndex++;
    const payload = JSON.parse(String(init?.body)) as { input: unknown[] };
    const question = JSON.stringify(payload.input);
    modelInputs.push(question);
    if (requestIndex === 1) {
      return Response.json(response([call('get_spending_summary', { from: date, to: date })]));
    }
    if (requestIndex === 3 && /Correct dinner/.test(question)) {
      return Response.json(
        response([
          call('list_transactions', { from: date, to: date, type: null, query: 'Dinner' }),
        ]),
      );
    }
    if (requestIndex === 4) {
      return Response.json(
        response([
          call('propose_transaction_update', {
            transactionId: dinnerId,
            expectedVersion: 1,
            changes: {
              type: null,
              description: null,
              effectiveDate: null,
              amountCentavos: 13500,
              feeCentavos: null,
              accountId: null,
              counterAccountId: null,
              categoryId: null,
              refundOfId: null,
            },
          }),
        ]),
      );
    }
    return Response.json(response([say('The recorded results are shown below.')]));
  };
  const fixture = await createFixture(undefined, (database) =>
    createAiRuntime(database, 'fixture-key', 'gpt-5.4-mini', 5, 0.75, 4.5, fetcher),
  );
  t.after(() => fixture.close());
  const { request, owned, database } = fixture;
  const accountId = owned[0]!.id;
  const post = (input: Record<string, unknown>) =>
    request('/transactions', {
      feeCentavos: 0,
      counterAccountId: null,
      categoryId: null,
      refundOfId: null,
      ...input,
      clientRequestId: randomUUID(),
    });
  const posted = await post({
    type: 'expense',
    description: 'Lunch',
    effectiveDate: date,
    amountCentavos: 12500,
    accountId,
  });
  assert.equal(posted.status, 201);
  const lunchId = ((await posted.json()) as { id: string }).id;
  const dinner = await post({
    type: 'expense',
    description: 'Dinner',
    effectiveDate: date,
    amountCentavos: 10000,
    accountId,
  });
  const dinnerId = ((await dinner.json()) as { id: string }).id;
  assert.equal(
    (
      await post({
        type: 'refund',
        description: 'Refund',
        effectiveDate: date,
        amountCentavos: 2000,
        accountId,
        refundOfId: lunchId,
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await post({
        type: 'transfer',
        description: 'Move funds',
        effectiveDate: date,
        amountCentavos: 20000,
        feeCentavos: 1000,
        accountId,
        counterAccountId: owned[1]!.id,
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await post({
        type: 'loan_repayment',
        description: 'Loan payment',
        effectiveDate: date,
        amountCentavos: 5000,
        feeCentavos: 300,
        accountId,
        counterAccountId: owned[2]!.id,
      })
    ).status,
    201,
  );

  const spending = await request('/chat/messages', {
    clientRequestId: randomUUID(),
    text: `Show me my spending from ${date} to ${date}.`,
  });
  assert.equal(spending.status, 201);
  const spendingTurn = (await spending.json()) as {
    facts: { spending?: { from: string; to: string; spentCentavos: number } };
  };
  assert.equal(spendingTurn.facts.spending?.from, date);
  assert.equal(spendingTurn.facts.spending?.spentCentavos, 21800);

  // Mock the model using request content to respond to the transaction lookup then correction call.
  const before = requestIndex;
  const correction = await request('/chat/messages', {
    clientRequestId: randomUUID(),
    text: 'Correct dinner to PHP 135 today.',
  });
  assert.equal(correction.status, 201);
  const corrected = (await correction.json()) as { proposalId: string | null };
  assert.ok(corrected.proposalId, `${JSON.stringify(corrected)} ${modelInputs.join('\n---\n')}`);
  const [pending] = await database.db
    .select()
    .from(proposals)
    .where(eq(proposals.id, corrected.proposalId!));
  assert.equal((pending!.action as { kind: string }).kind, 'transaction.correct');
  const unchanged = (await database.db.select().from(transactions)).find(
    (row) => row.id === dinnerId,
  );
  assert.equal(unchanged!.amountCentavos, 10000);
  assert.ok(requestIndex > before);
  const approvalKey = {
    expectedVersion: pending!.version,
    clientRequestId: randomUUID(),
    acknowledgeWarnings: false,
  };
  const approved = await request(`/proposals/${pending!.id}/approve`, approvalKey);
  assert.equal(approved.status, 200);
  assert.equal((await request(`/proposals/${pending!.id}/approve`, approvalKey)).status, 200);
  const rows = await database.db.select().from(transactions);
  assert.equal(rows.length, 5);
  assert.equal(rows.find((row) => row.id === lunchId)!.amountCentavos, 12500);
  assert.equal(rows.find((row) => row.id === dinnerId)!.amountCentavos, 13500);
});

test('chat asks which purchase to link when a refund matches multiple posted records', async (t) => {
  const date = '2026-11-20';
  let calls = 0;
  const fetcher: typeof fetch = async () =>
    Response.json(
      response(
        ++calls === 1
          ? [
              call('list_transactions', {
                from: date,
                to: date,
                type: 'expense',
                query: 'Subscription',
              }),
            ]
          : [
              call('stage_transaction_proposal', {
                ...references,
                type: 'refund',
                amountCentavos: 1000,
                effectiveDate: date,
                description: 'Subscription',
                categoryId: null,
                counterAccountId: null,
              }),
            ],
      ),
    );
  const { request, close, owned, database } = await createFixture(undefined, (db) =>
    createAiRuntime(db, 'fixture-key', 'gpt-5.4-mini', 5, 0.75, 4.5, fetcher),
  );
  t.after(close);
  const accountId = owned[0]!.id;
  const expenses: string[] = [];
  for (const amountCentavos of [2500, 5000]) {
    const posted = await request('/transactions', {
      clientRequestId: randomUUID(),
      type: 'expense',
      description: 'Subscription',
      effectiveDate: date,
      amountCentavos,
      accountId,
      counterAccountId: null,
      categoryId: null,
      refundOfId: null,
      feeCentavos: 0,
    });
    assert.equal(posted.status, 201);
    expenses.push(((await posted.json()) as { id: string }).id);
  }
  const references = { accountId, refundOfId: expenses[0]! };
  const proposed = await request('/chat/messages', {
    clientRequestId: randomUUID(),
    text: 'Record a refund of PHP 10 on 2026-11-20 in BPI for Subscription.',
  });
  assert.equal(proposed.status, 201);
  const turn = await proposed.json();
  assert.equal(turn.proposalId, null);
  assert.match(turn.assistantText, /original purchase/i);
  assert.equal((await database.db.select().from(proposals)).length, 0);
});
