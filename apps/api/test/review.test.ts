import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { eq, and } from 'drizzle-orm';
import {
  localDate,
  transactionInputSchema,
  proposalSchema,
  financeResponseSchema,
  obligationListSchema,
} from '@prudelo/contracts';
import type { ProposalAction, Proposal, TransactionInput, Obligation } from '@prudelo/contracts';
import { createFixture } from './fixture.js';
import { transactions, proposals, obligationPayments, auditEntries } from '../src/db/schema.js';
import { postTransaction } from '../src/modules/transactions/service.js';
import { saveObligationInTx } from '../src/modules/obligations/service.js';
import { logger } from '../src/lib/logger.js';

logger.level = 'silent';
test('review and obligations preserve financial and ownership invariants', async (t) => {
  const fixture = await createFixture();
  const { request, database, owned, owner, other } = fixture;
  const bpi = owned[0]!.id,
    wallet = owned[1]!.id,
    credit = owned[2]!.id,
    foreign = owned[3]!.id;
  const today = localDate('Asia/Manila');
  const input = (
    amountCentavos: number,
    description: string,
    extra: Partial<TransactionInput> = {},
  ) =>
    transactionInputSchema.parse({
      type: 'expense',
      description,
      effectiveDate: today,
      amountCentavos,
      feeCentavos: 0,
      accountId: bpi,
      counterAccountId: null,
      categoryId: null,
      refundOfId: null,
      ...extra,
    });
  async function json(response: Response, expected = 200) {
    const value = await response.json();
    assert.equal(response.status, expected, JSON.stringify(value));
    return value;
  }
  async function finance() {
    return financeResponseSchema.parse(await json(await request('/finance')));
  }
  async function obligations() {
    return obligationListSchema.parse(await json(await request('/obligations'))).items;
  }
  async function obligation(id: string) {
    const row = (await obligations()).find((item) => item.id === id);
    assert.ok(row);
    return row;
  }
  async function createObligation(amount = 10000, provider = 'Atome', dueDate = '2099-01-01') {
    const result = await json(
      await request('/obligations', {
        provider,
        amountDueCentavos: amount,
        dueDate,
        clientRequestId: randomUUID(),
      }),
      201,
    );
    return obligation(result.id);
  }
  async function stage(action: ProposalAction, sourceKey?: string, clientRequestId = randomUUID()) {
    return proposalSchema.parse(
      await json(
        await request('/proposals', {
          clientRequestId,
          origin: 'email',
          sourceLabel: 'Fixture financial notice',
          sourceKey: sourceKey ?? null,
          sourceExcerpt: 'Sanitized fixture text.',
          action,
        }),
        201,
      ),
    );
  }
  const approval = (
    row: Proposal,
    clientRequestId = randomUUID(),
    acknowledgeWarnings = false,
  ) => ({ expectedVersion: row.version, clientRequestId, acknowledgeWarnings });
  async function approve(row: Proposal, ack = false) {
    return proposalSchema.parse(
      await json(await request(`/proposals/${row.id}/approve`, approval(row, undefined, ack))),
    );
  }
  async function pending(id: string) {
    return (await json(await request('/proposals'))).items.find(
      (row: Proposal) => row.id === id,
    ) as Proposal;
  }
  async function pay(
    target: Obligation,
    transactionId: string,
    amountCentavos: number,
    key = randomUUID(),
  ) {
    return request(`/obligations/${target.id}/payments`, {
      expectedVersion: target.version,
      transactionId,
      amountCentavos,
      clientRequestId: key,
    });
  }
  try {
    await t.test(
      'pending incomplete proposals have no financial effect; edited versions approve exactly once',
      async () => {
        const before = await finance();
        let row = await stage({
          kind: 'transaction.create',
          draft: { description: 'Unclassified receipt', amountCentavos: 5000 },
        });
        assert.ok(row.issues.length);
        assert.deepEqual((await finance()).accounts, before.accounts);
        assert.equal((await request(`/proposals/${row.id}/approve`, approval(row))).status, 422);
        const old = row;
        row = proposalSchema.parse(
          await json(
            await request(
              `/proposals/${row.id}`,
              {
                expectedVersion: row.version,
                action: { kind: 'transaction.create', draft: input(5000, 'Reviewed receipt') },
              },
              'PATCH',
            ),
          ),
        );
        assert.equal(row.version, 2);
        assert.equal(row.issues.length, 0);
        assert.equal((await request(`/proposals/${row.id}/approve`, approval(old))).status, 409);
        const operation = approval(row);
        const responses = await Promise.all([
          request(`/proposals/${row.id}/approve`, operation),
          request(`/proposals/${row.id}/approve`, operation),
        ]);
        assert.deepEqual(
          responses.map((response) => response.status),
          [200, 200],
        );
        const approved = proposalSchema.parse(await responses[0]!.json());
        assert.equal(approved.status, 'approved');
        assert.ok(approved.result?.transactionId);
        assert.equal(
          (
            await database.db
              .select()
              .from(transactions)
              .where(eq(transactions.id, approved.result!.transactionId!))
          ).length,
          1,
        );
        assert.equal((await request(`/proposals/${row.id}/approve`, approval(row))).status, 409);
        const after = await finance();
        assert.equal(after.budget.spentCentavos, before.budget.spentCentavos + 5000);
        assert.equal(
          after.accounts.find((account) => account.id === bpi)!.balanceCentavos,
          before.accounts.find((account) => account.id === bpi)!.balanceCentavos - 5000,
        );
        const trail = await database.db
          .select()
          .from(auditEntries)
          .where(and(eq(auditEntries.userId, owner.id), eq(auditEntries.entityId, row.id)));
        assert.deepEqual(trail.map((entry) => entry.action).sort(), ['approve', 'edit', 'stage']);
      },
    );
    await t.test(
      'source deduplication preserves rejected proposals until explicit reopen',
      async () => {
        const action: ProposalAction = {
            kind: 'transaction.create',
            draft: input(1001, 'Rejected fixture'),
          },
          key = randomUUID();
        let row = await stage(action, key);
        row = proposalSchema.parse(
          await json(await request(`/proposals/${row.id}/reject`, { expectedVersion: 1 })),
        );
        const replay = await stage(action, key);
        assert.equal(replay.id, row.id);
        assert.equal(replay.status, 'rejected');
        const changed = await request('/proposals', {
          clientRequestId: randomUUID(),
          origin: 'email',
          sourceLabel: 'Fixture financial notice',
          sourceKey: key,
          sourceExcerpt: 'Sanitized fixture text.',
          action: { kind: 'transaction.create', draft: input(1002, 'Changed source') },
        });
        assert.equal(changed.status, 409);
        row = proposalSchema.parse(
          await json(
            await request(`/proposals/${row.id}/reopen`, { expectedVersion: row.version }),
          ),
        );
        assert.equal(row.status, 'pending');
        assert.equal(row.version, 3);
        await json(await request(`/proposals/${row.id}/reject`, { expectedVersion: row.version }));
        assert.equal((await request(`/proposals/${row.id}/approve`, approval(row))).status, 409);
      },
    );
    await t.test(
      'duplicate warnings require acknowledgement and bulk results remain per item',
      async () => {
        await postTransaction(database, owner.id, input(1234, 'Already recorded'), randomUUID());
        const duplicate = await stage({
          kind: 'transaction.create',
          draft: input(1234, 'Possible repeat'),
        });
        assert.ok(duplicate.warnings.length);
        assert.equal(
          (await request(`/proposals/${duplicate.id}/approve`, approval(duplicate))).status,
          409,
        );
        await approve(duplicate, true);
        const valid = await stage({ kind: 'transaction.create', draft: input(2222, 'Bulk valid') });
        const invalid = await stage({
          kind: 'obligation.create',
          draft: { provider: 'Missing due date' },
        });
        const stale = await stage({ kind: 'transaction.create', draft: input(3333, 'Bulk stale') });
        await json(
          await request(
            `/proposals/${stale.id}`,
            {
              expectedVersion: 1,
              action: { kind: 'transaction.create', draft: input(3334, 'Bulk edited') },
            },
            'PATCH',
          ),
        );
        const items = [valid, invalid, stale].map((row) => ({ id: row.id, ...approval(row) }));
        const before = await finance();
        const result = await json(await request('/proposals/bulk-approve', { items }));
        assert.deepEqual(
          result.results.map((item: { ok: boolean }) => item.ok),
          [true, false, false],
        );
        assert.equal((await finance()).budget.spentCentavos, before.budget.spentCentavos + 2222);
        const replay = await json(await request('/proposals/bulk-approve', { items }));
        assert.deepEqual(
          replay.results.map((item: { ok: boolean }) => item.ok),
          [true, false, false],
        );
        assert.equal((await finance()).budget.spentCentavos, before.budget.spentCentavos + 2222);
      },
    );
    await t.test(
      'correction approval uses the displayed target version and retains audit history',
      async () => {
        const original = (
          await postTransaction(database, owner.id, input(1000, 'Correction target'), randomUUID())
        ).transaction;
        let proposal = await stage({
          kind: 'transaction.correct',
          transactionId: original.id,
          expectedVersion: original.version,
          draft: input(3000, 'Proposal correction'),
        });
        await json(
          await request(
            `/transactions/${original.id}`,
            { ...input(2000, 'Manual correction'), expectedVersion: 1 },
            'PATCH',
          ),
        );
        assert.ok((await pending(proposal.id)).issues.length);
        assert.equal(
          (await request(`/proposals/${proposal.id}/approve`, approval(proposal))).status,
          422,
        );
        proposal = proposalSchema.parse(
          await json(
            await request(
              `/proposals/${proposal.id}`,
              {
                expectedVersion: proposal.version,
                action: { ...proposal.action, expectedVersion: 2 },
              },
              'PATCH',
            ),
          ),
        );
        const approved = await approve(proposal);
        assert.equal(approved.result?.transactionId, original.id);
        const [row] = await database.db
          .select()
          .from(transactions)
          .where(eq(transactions.id, original.id));
        assert.equal(row!.version, 3);
        assert.equal(row!.amountCentavos, 3000);
      },
    );
    await t.test(
      'obligations do not post money; payment links reconcile partial amounts and global capacity',
      async () => {
        const before = await finance(),
          due = await createObligation();
        assert.deepEqual((await finance()).accounts, before.accounts);
        const payment = (
          await postTransaction(
            database,
            owner.id,
            input(4000, 'Atome principal', {
              type: 'loan_repayment',
              counterAccountId: credit,
              feeCentavos: 100,
            }),
            randomUUID(),
          )
        ).transaction;
        const key = randomUUID(),
          linked = await json(await pay(due, payment.id, 4000, key), 201);
        assert.equal((await json(await pay(due, payment.id, 4000, key), 201)).id, linked.id);
        let current = await obligation(due.id);
        assert.equal(current.paidCentavos, 4000);
        assert.equal(current.remainingCentavos, 6000);
        assert.equal(current.status, 'partial');
        const feeDue = await createObligation(100, 'Fee');
        await json(await pay(feeDue, payment.id, 100), 201);
        const extra = await createObligation(1000, 'Extra');
        assert.equal((await pay(extra, payment.id, 1)).status, 400);
        assert.equal(
          (
            await request(
              `/obligations/${due.id}`,
              {
                provider: due.provider,
                amountDueCentavos: 3000,
                dueDate: due.dueDate,
                expectedVersion: current.version,
              },
              'PATCH',
            )
          ).status,
          400,
        );
        assert.equal(
          (await request(`/transactions/${payment.id}/void`, { expectedVersion: 1 })).status,
          409,
        );
        assert.equal(
          (
            await request(
              `/transactions/${payment.id}`,
              {
                ...input(5000, 'Invalid allocated correction', {
                  type: 'loan_repayment',
                  counterAccountId: credit,
                  feeCentavos: 100,
                }),
                expectedVersion: 1,
              },
              'PATCH',
            )
          ).status,
          409,
        );
        assert.equal(
          (await request(`/obligations/${due.id}/cancel`, { expectedVersion: current.version }))
            .status,
          409,
        );
        await json(
          await request(
            `/transactions/${payment.id}`,
            {
              ...input(4000, 'Renamed payment', {
                type: 'loan_repayment',
                counterAccountId: credit,
                feeCentavos: 100,
              }),
              expectedVersion: 1,
            },
            'PATCH',
          ),
        );
        const balances = (await finance()).accounts;
        const unlinked = await request(`/obligations/${due.id}/payments/${linked.id}/unlink`, {
          expectedVersion: current.version,
        });
        assert.equal(unlinked.status, 204);
        current = await obligation(due.id);
        assert.equal(current.paidCentavos, 0);
        assert.equal(current.version, 3);
        assert.deepEqual((await finance()).accounts, balances);
        const feeCurrent = await obligation(feeDue.id);
        assert.equal(
          (
            await request(
              `/obligations/${feeDue.id}/payments/${feeCurrent.payments[0]!.id}/unlink`,
              { expectedVersion: feeCurrent.version },
            )
          ).status,
          204,
        );
        await json(await request(`/transactions/${payment.id}/void`, { expectedVersion: 2 }));
      },
    );
    await t.test(
      'ownership, overpayment, credit purchases, and internal transfers cannot create invalid links',
      async () => {
        const due = await createObligation(10, 'Small due');
        const payment = (
          await postTransaction(database, owner.id, input(100, 'Cash payment'), randomUUID())
        ).transaction;
        assert.equal((await pay(due, payment.id, 20)).status, 400);
        const bigDue = await createObligation(1000, 'Larger due');
        assert.equal((await pay(bigDue, payment.id, 101)).status, 400);
        const creditPurchase = (
          await postTransaction(
            database,
            owner.id,
            input(100, 'Credit purchase', { accountId: credit }),
            randomUUID(),
          )
        ).transaction;
        const transfer = (
          await postTransaction(
            database,
            owner.id,
            input(100, 'Internal transfer', { type: 'transfer', counterAccountId: wallet }),
            randomUUID(),
          )
        ).transaction;
        assert.equal((await pay(bigDue, creditPurchase.id, 100)).status, 400);
        assert.equal((await pay(bigDue, transfer.id, 100)).status, 400);
        const otherDue = await database.db.transaction((tx) =>
          saveObligationInTx(
            tx,
            other.id,
            { provider: 'Private due', amountDueCentavos: 1000, dueDate: '2099-01-01' },
            randomUUID(),
          ),
        );
        const otherPayment = (
          await postTransaction(
            database,
            other.id,
            input(100, 'Private payment', { accountId: foreign }),
            randomUUID(),
          )
        ).transaction;
        assert.equal((await pay({ ...due, id: otherDue.id }, payment.id, 1)).status, 404);
        assert.equal((await pay(bigDue, otherPayment.id, 1)).status, 404);
        assert.equal(
          (
            await request('/proposals', {
              clientRequestId: randomUUID(),
              origin: 'chat',
              sourceLabel: 'Foreign account',
              action: {
                kind: 'transaction.create',
                draft: input(10, 'Forbidden', { accountId: foreign }),
              },
            })
          ).status,
          404,
        );
        await assert.rejects(
          database.db.insert(obligationPayments).values({
            userId: owner.id,
            obligationId: due.id,
            transactionId: otherPayment.id,
            amountCentavos: 1,
            clientRequestId: randomUUID(),
            requestHash: 'fixture',
          }),
        );
        const candidates = await json(await request('/payment-candidates'));
        assert.ok(candidates.items.some((row: { id: string }) => row.id === payment.id));
        assert.ok(
          !candidates.items.some((row: { id: string }) =>
            [creditPurchase.id, transfer.id, otherPayment.id].includes(row.id),
          ),
        );
        assert.ok(!(await obligations()).some((row) => row.id === otherDue.id));
      },
    );
    await t.test(
      'new payment plus allocation rolls back together on a mid-approval database failure',
      async () => {
        let due = await createObligation(10000, 'Atomic payment due');
        const first = await stage({
          kind: 'transaction.create',
          draft: input(5000, 'Atomic first payment', {
            type: 'loan_repayment',
            counterAccountId: credit,
          }),
          payment: { obligationId: due.id, expectedVersion: due.version, amountCentavos: 5000 },
        });
        await approve(first);
        due = await obligation(due.id);
        assert.equal(due.paidCentavos, 5000);
        const row = await stage({
          kind: 'transaction.create',
          draft: input(3000, 'Atomic retry payment', {
            type: 'loan_repayment',
            counterAccountId: credit,
          }),
          payment: { obligationId: due.id, expectedVersion: due.version, amountCentavos: 3000 },
        });
        const operation = approval(row),
          before = await finance(),
          count = (await database.db.select().from(transactions)).length;
        await database.pool.query(
          `CREATE FUNCTION fail_fixture_link() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.obligation_id = '${due.id}'::uuid THEN RAISE EXCEPTION 'fixture allocation failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_fixture_link BEFORE INSERT ON obligation_payments FOR EACH ROW EXECUTE FUNCTION fail_fixture_link();`,
        );
        const failed = await request(`/proposals/${row.id}/approve`, operation);
        assert.equal(failed.status, 500);
        assert.deepEqual((await finance()).accounts, before.accounts);
        assert.equal((await database.db.select().from(transactions)).length, count);
        assert.equal((await pending(row.id)).version, 1);
        assert.equal((await obligation(due.id)).paidCentavos, 5000);
        await database.pool.query(
          'DROP TRIGGER fail_fixture_link ON obligation_payments; DROP FUNCTION fail_fixture_link();',
        );
        const responses = await Promise.all([
          request(`/proposals/${row.id}/approve`, operation),
          request(`/proposals/${row.id}/approve`, operation),
        ]);
        assert.deepEqual(
          responses.map((response) => response.status),
          [200, 200],
        );
        assert.equal((await obligation(due.id)).paidCentavos, 8000);
        assert.equal((await database.db.select().from(transactions)).length, count + 1);
      },
    );
    await t.test(
      'obligation proposals, overdue states, stale edits, cancellation, and concurrent links are versioned',
      async () => {
        const before = await finance();
        let proposal = await stage({
          kind: 'obligation.create',
          draft: { provider: 'Reminder only', amountDueCentavos: 10000, dueDate: '2020-01-01' },
        });
        const approved = await approve(proposal);
        const id = approved.result!.obligationId!;
        let due = await obligation(id);
        assert.equal(due.status, 'overdue');
        assert.deepEqual((await finance()).accounts, before.accounts);
        proposal = await stage({
          kind: 'obligation.correct',
          obligationId: id,
          expectedVersion: due.version,
          draft: { provider: 'Corrected reminder', amountDueCentavos: 12000, dueDate: today },
        });
        await json(
          await request(
            `/obligations/${id}`,
            {
              provider: 'Manual reminder',
              amountDueCentavos: 11000,
              dueDate: today,
              expectedVersion: due.version,
            },
            'PATCH',
          ),
        );
        assert.equal(
          (await request(`/proposals/${proposal.id}/approve`, approval(proposal))).status,
          422,
        );
        proposal = proposalSchema.parse(
          await json(
            await request(
              `/proposals/${proposal.id}`,
              {
                expectedVersion: proposal.version,
                action: { ...proposal.action, expectedVersion: 2 },
              },
              'PATCH',
            ),
          ),
        );
        await approve(proposal);
        due = await obligation(id);
        assert.equal(due.status, 'unpaid');
        assert.equal(due.version, 3);
        await json(await request(`/obligations/${id}/cancel`, { expectedVersion: due.version }));
        assert.equal((await obligation(id)).status, 'cancelled');
        const parallelDue = await createObligation(10000, 'Concurrent partials');
        const payments = await Promise.all([
          postTransaction(database, owner.id, input(5000, 'Parallel one'), randomUUID()),
          postTransaction(database, owner.id, input(5000, 'Parallel two'), randomUUID()),
        ]);
        const responses = await Promise.all(
          payments.map((payment) => pay(parallelDue, payment.transaction.id, 5000)),
        );
        assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409]);
        const current = await obligation(parallelDue.id);
        assert.equal(current.paidCentavos, 5000);
        assert.equal(current.version, 2);
        const remainingPayment = payments.find(
          (payment) => payment.transaction.id !== current.payments[0]!.transactionId,
        )!;
        await json(await pay(current, remainingPayment.transaction.id, 5000), 201);
        assert.equal((await obligation(parallelDue.id)).status, 'paid');
        const badCsrf = await request('/proposals', {}, 'POST', { 'X-CSRF-Token': 'wrong' });
        assert.equal(badCsrf.status, 403);
        assert.ok((await database.db.select().from(proposals)).length > 0);
      },
    );
    await t.test(
      'payment-link proposals bind both versions and never post money twice',
      async () => {
        const due = await createObligation(9000, 'Reviewed payment');
        const draft = input(8000, 'Reviewed posted payment');
        const payment = (await postTransaction(database, owner.id, draft, randomUUID()))
          .transaction;
        let proposal = await stage({
          kind: 'payment.link',
          transactionId: payment.id,
          expectedTransactionVersion: payment.version,
          obligationId: due.id,
          expectedVersion: due.version,
          amountCentavos: 4000,
        });
        const baseline = await finance();
        assert.equal((await obligation(due.id)).paidCentavos, 0);
        await json(
          await request(
            `/transactions/${payment.id}`,
            {
              ...draft,
              description: 'Corrected payment description',
              expectedVersion: payment.version,
            },
            'PATCH',
          ),
        );
        assert.equal(
          (await request(`/proposals/${proposal.id}/approve`, approval(proposal))).status,
          422,
        );
        const stale = await pending(proposal.id);
        assert.ok(stale.issues.some((issue) => issue.includes('payment changed')));
        assert.equal((stale.before as { paymentVersion: number }).paymentVersion, 2);
        proposal = proposalSchema.parse(
          await json(
            await request(
              `/proposals/${proposal.id}`,
              {
                expectedVersion: proposal.version,
                action: { ...proposal.action, expectedTransactionVersion: 2 },
              },
              'PATCH',
            ),
          ),
        );
        const key = approval(proposal);
        const results = await Promise.all(
          [1, 2].map(() => request(`/proposals/${proposal.id}/approve`, key)),
        );
        for (const result of results) await json(result);
        assert.equal((await obligation(due.id)).paidCentavos, 4000);
        assert.equal((await obligation(due.id)).payments.length, 1);
        assert.deepEqual(await finance(), baseline);
        const foreignProposal = await database.db
          .insert(proposals)
          .values({
            userId: other.id,
            origin: 'manual',
            sourceLabel: 'Private proposal',
            action: { kind: 'obligation.create', draft: {} },
            clientRequestId: randomUUID(),
            requestHash: 'fixture',
          })
          .returning();
        assert.equal(
          (
            await request(`/proposals/${foreignProposal[0]!.id}/approve`, {
              expectedVersion: 1,
              clientRequestId: randomUUID(),
              acknowledgeWarnings: false,
            })
          ).status,
          404,
        );
        assert.equal(
          (await request(`/proposals/${foreignProposal[0]!.id}/reject`, { expectedVersion: 1 }))
            .status,
          404,
        );
      },
    );
  } finally {
    await fixture.close();
  }
});
