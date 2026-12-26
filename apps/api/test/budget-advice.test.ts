import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createAiRuntime, type AiRuntime } from '../src/modules/ai/gateway.js';
import { obligations } from '../src/db/schema.js';
import { createFixture } from './fixture.js';

test('weekly advice uses approved facts, caches by week, and invalidates before publishing', async () => {
  const requests: Record<string, unknown>[] = [];
  let duringGeneration: (() => Promise<void>) | undefined;
  let text =
    'The remaining allowance reflects posted spending. Consider your outstanding commitments separately.';
  const fetcher: typeof fetch = async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    if (duringGeneration) await duringGeneration();
    return Response.json({
      status: 'completed',
      output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text }] }],
      usage: { input_tokens: 150, output_tokens: 30, total_tokens: 180 },
    });
  };
  let runtime: AiRuntime | undefined;
  const fixture = await createFixture(undefined, (database) => {
    runtime = createAiRuntime(database, 'fixture-key', 'gpt-5.4-mini', 5, 0.75, 4.5, fetcher);
    return runtime;
  });
  const { request, owned, other, database } = fixture;
  const date = '2026-11-20';
  const endpoint = '/budget/advice';
  const read = async () => (await request(`${endpoint}?date=${date}`)).json();
  const saveLimit = (limitCentavos: number) =>
    request('/budget', { weekStart: '2026-11-16', limitCentavos }, 'PATCH');
  const generate = () => request(endpoint, { date });
  try {
    assert.equal((await request(endpoint, undefined, 'GET', { Cookie: '' })).status, 401);
    assert.equal(
      (await request(endpoint, { date }, 'POST', { 'X-CSRF-Token': 'bad' })).status,
      403,
    );
    assert.equal(
      (
        await request('/transactions', {
          clientRequestId: randomUUID(),
          type: 'expense',
          description: 'Groceries',
          effectiveDate: date,
          amountCentavos: 12345,
          feeCentavos: 0,
          accountId: owned[0]!.id,
          counterAccountId: null,
          categoryId: null,
          refundOfId: null,
        })
      ).status,
      201,
    );
    const dueResponse = await request('/obligations', {
      provider: 'Atome',
      amountDueCentavos: 95000,
      dueDate: '2099-01-01',
      clientRequestId: randomUUID(),
    });
    assert.equal(dueResponse.status, 201);
    const due = await dueResponse.json();
    await database.db.insert(obligations).values({
      userId: other.id,
      provider: 'Foreign obligation',
      amountDueCentavos: 8866,
      dueDate: '2099-01-01',
      requestHash: 'fixture',
      clientRequestId: randomUUID(),
    });

    const readOnly = await request(`${endpoint}?date=${date}`);
    assert.equal(readOnly.headers.get('cache-control'), 'no-store');
    const state = await readOnly.json();
    assert.equal(state.advice, null);
    assert.equal(state.facts.budget.spentCentavos, 12345);
    assert.equal(state.facts.outstandingObligations, 1);
    assert.equal(state.facts.outstandingItems[0].remainingCentavos, 95000);
    assert.equal(requests.length, 0);

    const generated = await generate();
    assert.equal(generated.status, 200);
    const first = await generated.json();
    assert.equal(first.advice, text);
    assert.equal(first.stale, false);
    assert.ok(first.generatedAt);
    assert.equal(requests[0]!.store, false);
    assert.equal(requests[0]!.tool_choice, 'none');
    assert.match(JSON.stringify(requests[0]), /12345/);
    assert.doesNotMatch(
      JSON.stringify(requests[0]),
      /Groceries|Foreign obligation|8866|fixture-key/,
    );
    assert.equal(
      (await (await request(endpoint, { date: '2026-11-21' })).json()).generatedAt,
      first.generatedAt,
    );
    assert.equal((await (await request(`${endpoint}?date=2026-11-23`)).json()).advice, null);
    assert.equal(requests.length, 1);

    assert.equal(
      (await request(`/obligations/${due.id}/cancel`, { expectedVersion: 1 })).status,
      200,
    );
    const afterCancel = await read();
    assert.equal(afterCancel.facts.outstandingObligations, 0);
    assert.equal(afterCancel.stale, true);

    duringGeneration = async () => {
      assert.equal((await saveLimit(100000)).status, 200);
    };
    const raced = await generate();
    assert.equal(raced.status, 409);
    assert.equal((await raced.json()).error.code, 'ADVICE_INPUTS_CHANGED');
    duringGeneration = undefined;
    assert.equal((await read()).generatedAt, first.generatedAt);
    assert.equal((await read()).facts.budget.limitCentavos, 100000);

    text = 'Unsupported amount: ₱99.';
    const uncertain = await generate();
    assert.equal(uncertain.status, 503);
    assert.equal((await uncertain.json()).error.code, 'AI_UNCERTAIN');
    assert.equal((await read()).stale, true);

    assert.ok(runtime);
    runtime.budgetMicros = 0;
    const capped = await generate();
    assert.equal(capped.status, 429);
    assert.equal((await capped.json()).error.code, 'AI_SPENDING_CAP');
    assert.equal(requests.length, 3);
  } finally {
    await fixture.close();
  }
});
