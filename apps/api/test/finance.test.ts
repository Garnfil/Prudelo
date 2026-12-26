import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes, randomUUID, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { eq, and } from 'drizzle-orm';
import {
  financeResponseSchema,
  transactionSchema,
  weekRange,
  localDate,
  transactionInputSchema,
  postingFor,
} from '@prudelo/contracts';
import type { TransactionInput, Transaction } from '@prudelo/contracts';
import { createApp } from '../src/app.js';
import { createDatabase } from '../src/db/client.js';
import { createFoundationRuntime } from '../src/modules/auth/runtime.js';
import {
  accounts,
  users,
  sessions,
  auditEntries,
  transactions,
  accountMovements,
  categories,
} from '../src/db/schema.js';
import { seedCategories } from '../src/modules/transactions/service.js';
import { logger } from '../src/lib/logger.js';

logger.level = 'silent';
test('week boundaries and deterministic posting semantics', () => {
  assert.deepEqual(weekRange('2026-11-22'), { weekStart: '2026-11-16', weekEnd: '2026-11-22' });
  assert.equal(
    weekRange(localDate('Asia/Manila', new Date('2026-11-22T16:00:00Z'))).weekStart,
    '2026-11-23',
  );
  assert.equal(
    weekRange(localDate('America/New_York', new Date('2026-11-23T00:00:00Z'))).weekStart,
    '2026-11-16',
  );
  const base = {
    description: 'Fixture',
    effectiveDate: '2026-11-16',
    amountCentavos: 1000,
    feeCentavos: 0,
    accountId: randomUUID(),
    counterAccountId: null,
    categoryId: null,
    refundOfId: null,
  };
  assert.equal(
    postingFor(transactionInputSchema.parse({ ...base, type: 'refund' })).expenseCentavos,
    -1000,
  );
  const debt = postingFor(
    transactionInputSchema.parse({
      ...base,
      type: 'loan_repayment',
      counterAccountId: randomUUID(),
      feeCentavos: 29,
    }),
  );
  assert.equal(debt.incomeCentavos, 0);
  assert.equal(debt.expenseCentavos, 29);
  assert.deepEqual(
    debt.movements.map((m) => m.amountCentavos),
    [-1029, 1000],
  );
});

test('manual finance reconciles on real PostgreSQL without Google or AI', async (t) => {
  const connection = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  assert.ok(connection);
  if (!process.env.TEST_DATABASE_URL)
    assert.ok(['localhost', '127.0.0.1'].includes(new URL(connection).hostname));
  const name = `prudelo_test_${randomBytes(8).toString('hex')}`;
  assert.match(name, /^prudelo_test_[a-f0-9]{16}$/);
  const admin = new Pool({ connectionString: connection });
  await admin.query(`CREATE DATABASE "${name}"`);
  const url = new URL(connection);
  url.pathname = `/${name}`;
  const database = createDatabase(url.toString());
  const secret = randomBytes(48).toString('hex'),
    csrf = randomBytes(32).toString('hex'),
    sid = randomBytes(32).toString('hex');
  const runtime = createFoundationRuntime(database, {
    webOrigin: 'http://localhost:5173',
    sessionSecret: secret,
    secureCookies: false,
    ownerEmail: 'owner@example.test',
  });
  const server = createApp(runtime).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const signature = createHmac('sha256', secret).update(sid).digest('base64').replace(/=+$/, '');
  const cookie = `prudelo.sid=${encodeURIComponent(`s:${sid}.${signature}`)}`;
  async function request(path: string, body?: unknown, method = 'POST', authenticated = true) {
    return fetch(baseUrl + '/api' + path, {
      method: body === undefined ? 'GET' : method,
      headers: {
        ...(authenticated ? { Cookie: cookie } : {}),
        Origin: 'http://localhost:5173',
        'X-CSRF-Token': csrf,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function finance(date = '2026-11-18') {
    const response = await request(`/finance?date=${date}`);
    assert.equal(response.status, 200);
    return financeResponseSchema.parse(await response.json());
  }
  let ownerId = '',
    bpi = '',
    gcash = '',
    credit = '',
    loan = '',
    food = '',
    feeCategory = '',
    salary = '';
  let purchase: Transaction, transfer: Transaction, repayment: Transaction, refund: Transaction;
  const inputs = new Map<string, TransactionInput>();
  const keys = new Map<string, string>();
  async function post(label: string, values: Partial<TransactionInput>, key = randomUUID()) {
    const input = transactionInputSchema.parse({
      type: 'expense',
      description: label,
      effectiveDate: '2026-11-16',
      amountCentavos: 100,
      feeCentavos: 0,
      accountId: bpi,
      counterAccountId: null,
      categoryId: food,
      refundOfId: null,
      ...values,
    });
    inputs.set(label, input);
    keys.set(label, key);
    const response = await request('/transactions', { ...input, clientRequestId: key });
    assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
    return transactionSchema.parse(await response.json());
  }
  try {
    await migrate(database.db, {
      migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)),
    });
    const [owner] = await database.db
      .insert(users)
      .values({
        googleSubject: 'finance-fixture',
        email: 'owner@example.test',
        displayName: 'Owner',
        timezone: 'Asia/Manila',
        importStartDate: '2026-11-01',
        weeklyLimitCentavos: 300000,
        setupCompletedAt: new Date(),
      })
      .returning();
    ownerId = owner!.id;
    const created = await database.db
      .insert(accounts)
      .values([
        {
          userId: ownerId,
          name: 'BPI',
          type: 'asset',
          openingBalanceCentavos: 1000000,
          openingDate: '2026-11-01',
        },
        {
          userId: ownerId,
          name: 'GCash',
          type: 'asset',
          openingBalanceCentavos: 200000,
          openingDate: '2026-11-01',
        },
        {
          userId: ownerId,
          name: 'Atome',
          type: 'liability',
          openingBalanceCentavos: 0,
          openingDate: '2026-11-01',
        },
        {
          userId: ownerId,
          name: 'Loan',
          type: 'liability',
          openingBalanceCentavos: 0,
          openingDate: '2026-11-01',
        },
      ])
      .returning();
    [bpi, gcash, credit, loan] = created.map((a) => a.id) as [string, string, string, string];
    await database.db.transaction((tx) => seedCategories(tx, ownerId));
    const seeded = await database.db
      .select()
      .from(categories)
      .where(eq(categories.userId, ownerId));
    food = seeded.find((c) => c.name === 'Food & dining')!.id;
    feeCategory = seeded.find((c) => c.name === 'Fees & interest')!.id;
    salary = seeded.find((c) => c.name === 'Salary')!.id;
    await database.db.insert(sessions).values({
      sid,
      expire: new Date(Date.now() + 600000),
      sess: {
        cookie: {
          originalMaxAge: 600000,
          expires: new Date(Date.now() + 600000).toISOString(),
          httpOnly: true,
          path: '/',
          sameSite: 'lax',
        },
        userId: ownerId,
        csrfToken: csrf,
      },
    });

    await t.test('unauthenticated and cross-site financial writes are rejected', async () => {
      assert.equal((await request('/finance', undefined, 'GET', false)).status, 401);
      const response = await fetch(baseUrl + '/api/transactions', {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: 'https://evil.example',
          'X-CSRF-Token': csrf,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      assert.equal(response.status, 403);
    });
    await t.test('known fixture balances, income, and expenses reconcile exactly', async () => {
      await post('Salary', { type: 'income', amountCentavos: 500000, categoryId: salary });
      purchase = await post('Cash lunch', { amountCentavos: 10000 });
      await post('Credit purchase', { accountId: credit, amountCentavos: 40000 });
      transfer = await post('Wallet top-up', {
        type: 'transfer',
        amountCentavos: 100000,
        feeCentavos: 1000,
        counterAccountId: gcash,
        categoryId: feeCategory,
      });
      await post('Loan proceeds', {
        type: 'loan_received',
        accountId: loan,
        counterAccountId: bpi,
        amountCentavos: 300000,
        feeCentavos: 2000,
        categoryId: feeCategory,
      });
      repayment = await post('Loan principal payment', {
        type: 'loan_repayment',
        counterAccountId: loan,
        amountCentavos: 50000,
        feeCentavos: 500,
        categoryId: feeCategory,
      });
      await post('Atome settlement', {
        type: 'loan_repayment',
        counterAccountId: credit,
        amountCentavos: 40000,
        categoryId: null,
      });
      refund = await post('Partial lunch refund', {
        type: 'refund',
        amountCentavos: 5000,
        refundOfId: purchase.id,
      });
      const result = await finance();
      assert.deepEqual(
        ['BPI', 'GCash', 'Atome', 'Loan'].map(
          (name) => result.accounts.find((a) => a.name === name)!.balanceCentavos,
        ),
        [1601500, 300000, 0, -250000],
      );
      assert.equal(result.budget.incomeCentavos, 500000);
      assert.equal(result.budget.spentCentavos, 48500);
      assert.equal(result.budget.remainingCentavos, 251500);
      assert.equal(
        result.accounts.reduce((sum, a) => sum + a.balanceCentavos, 0),
        1200000 + 500000 - 48500,
      );
    });
    await t.test('idempotent retries do not double-post and cannot change payload', async () => {
      const input = inputs.get('Wallet top-up')!,
        key = keys.get('Wallet top-up')!;
      const replay = await request('/transactions', { ...input, clientRequestId: key });
      assert.equal(replay.status, 200);
      assert.equal((await replay.json()).id, transfer.id);
      assert.equal(
        (await request('/transactions', { ...input, description: 'Changed', clientRequestId: key }))
          .status,
        409,
      );
      const small = {
        ...input,
        type: 'expense',
        amountCentavos: 29,
        feeCentavos: 0,
        counterAccountId: null,
        categoryId: food,
        description: 'Coffee 100% _ discount',
        clientRequestId: randomUUID(),
      };
      const results = await Promise.all([
        request('/transactions', small),
        request('/transactions', small),
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 201]);
      assert.equal((await finance()).budget.spentCentavos, 48529);
    });
    await t.test(
      'corrections replace movements, reject stale versions, and retain audit snapshots',
      async () => {
        const input = {
          ...inputs.get('Wallet top-up')!,
          amountCentavos: 120000,
          feeCentavos: 1500,
        };
        const response = await request(
          `/transactions/${transfer.id}`,
          { ...input, expectedVersion: 1 },
          'PATCH',
        );
        assert.equal(response.status, 200);
        transfer = transactionSchema.parse(await response.json());
        assert.equal(transfer.version, 2);
        assert.equal(
          (await request(`/transactions/${transfer.id}`, { ...input, expectedVersion: 1 }, 'PATCH'))
            .status,
          409,
        );
        const result = await finance();
        assert.equal(result.accounts.find((a) => a.id === bpi)!.balanceCentavos, 1580971);
        assert.equal(result.accounts.find((a) => a.id === gcash)!.balanceCentavos, 320000);
        assert.equal(result.budget.spentCentavos, 49029);
        const trail = await database.db
          .select()
          .from(auditEntries)
          .where(and(eq(auditEntries.userId, ownerId), eq(auditEntries.entityId, transfer.id)));
        assert.equal(trail.length, 2);
        assert.ok(trail.some((entry) => entry.action === 'correct' && entry.before && entry.after));
        assert.equal(
          (
            await database.db
              .select()
              .from(accountMovements)
              .where(eq(accountMovements.transactionId, transfer.id))
          ).length,
          2,
        );
      },
    );
    await t.test(
      'refund limits, self-links, linked corrections, and voiding stay consistent',
      async () => {
        const tooMuch = {
          ...inputs.get('Partial lunch refund')!,
          amountCentavos: 6000,
          clientRequestId: randomUUID(),
        };
        assert.equal((await request('/transactions', tooMuch)).status, 400);
        assert.equal(
          (
            await request(
              `/transactions/${purchase.id}`,
              {
                ...inputs.get('Cash lunch')!,
                type: 'refund',
                refundOfId: purchase.id,
                expectedVersion: 1,
              },
              'PATCH',
            )
          ).status,
          400,
        );
        assert.equal(
          (await request(`/transactions/${purchase.id}/void`, { expectedVersion: 1 })).status,
          409,
        );
        const previous = await finance();
        assert.equal(
          (await request(`/transactions/${repayment.id}/void`, { expectedVersion: 1 })).status,
          200,
        );
        const next = await finance();
        assert.equal(next.budget.spentCentavos, previous.budget.spentCentavos - 500);
        assert.equal(
          next.accounts.find((a) => a.id === bpi)!.balanceCentavos,
          previous.accounts.find((a) => a.id === bpi)!.balanceCentavos + 50500,
        );
        assert.equal(
          (
            await database.db
              .select()
              .from(accountMovements)
              .where(eq(accountMovements.transactionId, repayment.id))
          ).length,
          0,
        );
        assert.equal(
          (await request(`/transactions/${refund.id}/void`, { expectedVersion: 1 })).status,
          200,
        );
        assert.equal(
          (await request(`/transactions/${purchase.id}/void`, { expectedVersion: 1 })).status,
          200,
        );
        assert.equal(
          (await request(`/transactions/${purchase.id}`, { expectedVersion: 2 }, 'DELETE')).status,
          409,
        );
        assert.equal(
          (await request(`/transactions/${refund.id}`, { expectedVersion: 2 }, 'DELETE')).status,
          204,
        );
        assert.equal(
          (await request(`/transactions/${purchase.id}`, { expectedVersion: 2 }, 'DELETE')).status,
          204,
        );
      },
    );
    await t.test(
      'permanent deletion requires a voided owned record and erases its audit trail',
      async () => {
        const record = await post('Permanent delete fixture', { amountCentavos: 333 });
        assert.equal(
          (
            await request(
              `/transactions/${record.id}`,
              { expectedVersion: record.version },
              'DELETE',
            )
          ).status,
          409,
        );
        const voidedResponse = await request(`/transactions/${record.id}/void`, {
          expectedVersion: record.version,
        });
        assert.equal(voidedResponse.status, 200);
        const voided = transactionSchema.parse(await voidedResponse.json());
        assert.equal(
          (
            await request(
              `/transactions/${record.id}`,
              { expectedVersion: record.version },
              'DELETE',
            )
          ).status,
          409,
        );
        const [otherOwner] = await database.db
          .insert(users)
          .values({
            googleSubject: `foreign-${randomUUID()}`,
            email: 'foreign@example.test',
            displayName: 'Foreign',
          })
          .returning();
        const [foreignAccount] = await database.db
          .insert(accounts)
          .values({
            userId: otherOwner!.id,
            name: 'Foreign account',
            type: 'asset',
            openingDate: '2026-11-01',
            openingBalanceCentavos: 1000,
          })
          .returning();
        const [foreignRecord] = await database.db
          .insert(transactions)
          .values({
            userId: otherOwner!.id,
            type: 'expense',
            description: 'Foreign voided record',
            effectiveDate: '2026-11-16',
            amountCentavos: 100,
            feeCentavos: 0,
            accountId: foreignAccount!.id,
            counterAccountId: null,
            categoryId: null,
            refundOfId: null,
            expenseCentavos: 100,
            incomeCentavos: 0,
            version: 2,
            clientRequestId: randomUUID(),
            requestHash: 'f'.repeat(64),
            voidedAt: new Date(),
          })
          .returning();
        assert.equal(
          (await request(`/transactions/${foreignRecord!.id}`, { expectedVersion: 2 }, 'DELETE'))
            .status,
          404,
        );
        const missingCsrf = await fetch(`${baseUrl}/api/transactions/${record.id}`, {
          method: 'DELETE',
          headers: {
            Cookie: cookie,
            Origin: 'http://localhost:5173',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ expectedVersion: voided.version }),
        });
        assert.equal(missingCsrf.status, 403);
        assert.equal(
          (
            await request(
              `/transactions/${record.id}`,
              { expectedVersion: voided.version },
              'DELETE',
            )
          ).status,
          204,
        );
        assert.equal(
          (
            await database.db
              .select()
              .from(auditEntries)
              .where(
                and(
                  eq(auditEntries.userId, ownerId),
                  eq(auditEntries.entityId, record.id),
                  eq(auditEntries.entityType, 'transaction'),
                ),
              )
          ).length,
          0,
        );
        assert.equal(
          (
            await request(`/transactions?id=${record.id}&status=all`).then(
              (response) => response.json() as Promise<{ total: number }>,
            )
          ).total,
          0,
        );
      },
    );
    await t.test(
      'cross-week refunds apply to their own week and zero limits show overspending',
      async () => {
        const before = await finance();
        const earlier = await post('Previous Sunday purchase', {
          effectiveDate: '2026-11-15',
          accountId: gcash,
          amountCentavos: 2000,
        });
        await post('Monday refund', {
          type: 'refund',
          accountId: gcash,
          amountCentavos: 2000,
          refundOfId: earlier.id,
        });
        assert.equal((await finance()).budget.spentCentavos, before.budget.spentCentavos - 2000);
        assert.equal((await finance('2026-11-15')).budget.spentCentavos, 2000);
        assert.equal(
          (await request('/budget', { weekStart: '2026-11-16', limitCentavos: 0 }, 'PATCH')).status,
          200,
        );
        const result = await finance();
        assert.equal(result.budget.remainingCentavos, -result.budget.spentCentavos);
        assert.equal((await finance('2026-11-23')).budget.limitCentavos, 300000);
        assert.equal(
          (await request('/budget', { weekStart: '2026-11-22', limitCentavos: 100 }, 'PATCH'))
            .status,
          400,
        );
      },
    );
    await t.test('opening corrections preserve boundaries and are auditable', async () => {
      const response = await request(
        `/accounts/${bpi}`,
        {
          name: 'BPI savings',
          type: 'asset',
          openingBalanceCentavos: 1000029,
          openingDate: '2026-11-01',
        },
        'PATCH',
      );
      assert.equal(response.status, 200);
      assert.equal(
        (await finance()).accounts.find((a) => a.id === bpi)!.openingBalanceCentavos,
        1000029,
      );
      assert.equal(
        (
          await request(
            `/accounts/${bpi}`,
            {
              name: 'BPI',
              type: 'asset',
              openingBalanceCentavos: 1000000,
              openingDate: '2026-11-17',
            },
            'PATCH',
          )
        ).status,
        409,
      );
      const later = await request('/accounts', {
        name: 'New wallet',
        type: 'asset',
        openingBalanceCentavos: 0,
        openingDate: '2026-11-17',
      });
      assert.equal(later.status, 201);
      const wallet = financeResponseSchema
        .parse(await later.json())
        .accounts.find((a) => a.name === 'New wallet')!;
      assert.equal(
        (
          await request('/transactions', {
            ...inputs.get('Wallet top-up')!,
            counterAccountId: wallet.id,
            clientRequestId: randomUUID(),
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await request('/accounts', {
            name: 'New wallet',
            type: 'asset',
            openingBalanceCentavos: 0,
            openingDate: '2026-11-17',
          })
        ).status,
        409,
      );
    });
    await t.test(
      'ownership, malformed money, categories, dates, and account types are enforced',
      async () => {
        const [other] = await database.db
          .insert(users)
          .values({
            googleSubject: 'other-fixture',
            email: 'other@example.test',
            displayName: 'Other',
          })
          .returning();
        const [privateAccount] = await database.db
          .insert(accounts)
          .values({
            userId: other!.id,
            name: 'Private',
            type: 'asset',
            openingDate: '2026-11-01',
            openingBalanceCentavos: 999,
          })
          .returning();
        for (const override of [
          { accountId: privateAccount!.id },
          { categoryId: salary },
          { amountCentavos: 0.29 },
          { effectiveDate: '2026-10-31' },
          { effectiveDate: '2099-01-01' },
          { userId: other!.id },
          { type: 'income', accountId: credit },
          { type: 'transfer', accountId: credit, counterAccountId: bpi },
        ]) {
          const response = await request('/transactions', {
            ...inputs.get('Cash lunch')!,
            ...override,
            clientRequestId: randomUUID(),
          });
          assert.ok([400, 404].includes(response.status));
        }
        const data = await finance();
        assert.ok(!data.accounts.some((a) => a.id === privateAccount!.id));
        assert.equal(
          (
            await request(
              `/accounts/${privateAccount!.id}`,
              {
                name: 'Stolen',
                type: 'asset',
                openingBalanceCentavos: 0,
                openingDate: '2026-11-01',
              },
              'PATCH',
            )
          ).status,
          404,
        );
        await assert.rejects(
          database.db.insert(accountMovements).values({
            userId: ownerId,
            transactionId: transfer.id,
            accountId: privateAccount!.id,
            amountCentavos: 1,
          }),
        );
      },
    );
    await t.test('unsupported balance totals roll back the complete posting', async () => {
      const created = await request('/accounts', {
        name: 'Boundary account',
        type: 'asset',
        openingBalanceCentavos: 9000000000000,
        openingDate: '2026-11-01',
      });
      assert.equal(created.status, 201);
      const account = financeResponseSchema
        .parse(await created.json())
        .accounts.find((a) => a.name === 'Boundary account')!;
      const before = await database.db.select().from(transactions);
      const response = await request('/transactions', {
        ...inputs.get('Salary')!,
        accountId: account.id,
        amountCentavos: 1,
        clientRequestId: randomUUID(),
      });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.code, 'BALANCE_RANGE');
      assert.equal((await database.db.select().from(transactions)).length, before.length);
      assert.equal(
        (await finance()).accounts.find((a) => a.id === account.id)!.balanceCentavos,
        9000000000000,
      );
    });
    await t.test('history filters, voided records, and editable categories work', async () => {
      const found = await (await request('/transactions?q=100%25')).json();
      assert.equal(found.total, 1);
      assert.equal(found.items[0].amountCentavos, 29);
      const transfers = await (
        await request(`/transactions?accountId=${gcash}&type=transfer`)
      ).json();
      assert.equal(transfers.total, 1);
      const voided = await (await request('/transactions?status=voided')).json();
      assert.equal(voided.total, 1);
      assert.equal((await (await request('/transactions?page=2')).json()).items.length, 0);
      const response = await request('/categories', { name: 'Projects', type: 'expense' });
      assert.equal(response.status, 201);
      const category = await response.json();
      assert.equal(
        (
          await request(
            `/categories/${category.id}`,
            { name: 'Personal projects', type: 'expense' },
            'PATCH',
          )
        ).status,
        200,
      );
      assert.equal(
        (
          await request(
            `/categories/${category.id}`,
            { name: 'Personal projects', type: 'income' },
            'PATCH',
          )
        ).status,
        400,
      );
      assert.equal(
        (await request('/categories', { name: 'personal projects', type: 'expense' })).status,
        409,
      );
      assert.ok((await database.db.select().from(transactions)).length > 0);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await runtime.close();
    await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
  }
});
