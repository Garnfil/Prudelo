import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { transactionInputSchema } from '@prudelo/contracts';
import type { Finance, MeResponse, Transaction } from '@prudelo/contracts';

test('manual transfer, retry, correction, void, categories, and weekly limit work on mobile', async ({
  page,
}, testInfo) => {
  const bpi = randomUUID(),
    gcash = randomUUID(),
    food = randomUUID();
  const initialAccounts = [
    {
      id: bpi,
      name: 'BPI',
      type: 'asset' as const,
      currency: 'PHP' as const,
      openingDate: '2026-11-01',
      openingBalanceCentavos: 1000000,
    },
    {
      id: gcash,
      name: 'GCash',
      type: 'asset' as const,
      currency: 'PHP' as const,
      openingDate: '2026-11-01',
      openingBalanceCentavos: 200000,
    },
  ];
  const me: MeResponse = {
    authenticated: true,
    googleLoginAvailable: true,
    csrfToken: 'finance-fixture-token',
    user: {
      id: randomUUID(),
      email: 'owner@example.test',
      displayName: 'James',
      timezone: 'Asia/Manila',
      importStartDate: '2026-11-01',
      weeklyLimitCentavos: 300000,
      setupCompleted: true,
    },
    accounts: initialAccounts,
  };
  const state: Finance = {
    accounts: initialAccounts.map((account) => ({
      ...account,
      balanceCentavos: account.openingBalanceCentavos,
    })),
    categories: [{ id: food, name: 'Fees & interest', type: 'expense' }],
    budget: {
      weekStart: '2026-11-16',
      weekEnd: '2026-11-22',
      limitCentavos: 300000,
      spentCentavos: 0,
      remainingCentavos: 300000,
      incomeCentavos: 0,
      categories: [],
    },
  };
  let record: Transaction | null = null,
    rejectFirst = true,
    requestId = '',
    rejectDeleteFirst = true,
    deleteCalls = 0;
  function updateDisplay() {
    const posted = record?.status === 'posted' ? record : null;
    state.accounts[0]!.balanceCentavos =
      1000000 - (posted ? posted.amountCentavos + posted.feeCentavos : 0);
    state.accounts[1]!.balanceCentavos = 200000 + (posted?.amountCentavos ?? 0);
    state.budget.spentCentavos = posted?.feeCentavos ?? 0;
    state.budget.remainingCentavos = state.budget.limitCentavos - state.budget.spentCentavos;
    state.budget.categories = posted
      ? [{ name: 'Fees & interest', expenseCentavos: posted.feeCentavos }]
      : [];
  }
  await page.route('**/api/me', (route) => route.fulfill({ json: me }));
  await page.route('**/api/proposals*', (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1, pendingCount: 0 } }),
  );
  await page.route('**/api/obligations*', (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1 } }),
  );
  await page.route('**/api/finance*', (route) => route.fulfill({ json: state }));
  await page.route('**/api/categories', async (route) => {
    const category = { id: randomUUID(), ...route.request().postDataJSON() };
    state.categories.push(category);
    await route.fulfill({ status: 201, json: category });
  });
  await page.route('**/api/budget', async (route) => {
    expect(route.request().headers()['x-csrf-token']).toBe(me.csrfToken);
    state.budget.limitCentavos = route.request().postDataJSON().limitCentavos;
    updateDisplay();
    await route.fulfill({ json: state.budget });
  });
  await page.route('**/api/transactions**', async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (request.method() === 'GET') {
      const showVoided = new URL(request.url()).searchParams.get('status') === 'voided';
      await route.fulfill({
        json: {
          items:
            record && (showVoided ? record.status === 'voided' : record.status === 'posted')
              ? [record]
              : [],
          total:
            record && (showVoided ? record.status === 'voided' : record.status === 'posted')
              ? 1
              : 0,
          page: 1,
          pageSize: 50,
        },
      });
      return;
    }
    expect(request.headers()['x-csrf-token']).toBe(me.csrfToken);
    const body = request.postDataJSON();
    if (request.method() === 'DELETE') {
      expect(body.expectedVersion).toBe(record!.version);
      deleteCalls += 1;
      if (rejectDeleteFirst) {
        rejectDeleteFirst = false;
        await route.fulfill({
          status: 409,
          json: { error: { code: 'TRANSACTION_CONFLICT', message: 'Refresh the voided list.' } },
        });
        return;
      }
      record = null;
      await route.fulfill({ status: 204 });
      return;
    }
    if (path.endsWith('/void')) {
      record = { ...record!, status: 'voided', version: record!.version + 1 };
      updateDisplay();
      await route.fulfill({ json: record });
      return;
    }
    if (request.method() === 'POST') {
      if (rejectFirst) {
        requestId = body.clientRequestId;
        rejectFirst = false;
        await route.fulfill({
          status: 503,
          json: {
            error: {
              code: 'TEMPORARY',
              message: 'Temporary failure. Your details are preserved; retry saving.',
            },
          },
        });
        return;
      }
      expect(body.clientRequestId).toBe(requestId);
    } else expect(body.expectedVersion).toBe(record!.version);
    const input = { ...body };
    delete input.clientRequestId;
    delete input.expectedVersion;
    const parsed = transactionInputSchema.parse(input);
    expect(parsed.type).toBe('transfer');
    expect(parsed.accountId).toBe(bpi);
    expect(parsed.counterAccountId).toBe(gcash);
    record = {
      ...parsed,
      id: record?.id ?? randomUUID(),
      version: record ? record.version + 1 : 1,
      status: 'posted',
      expenseCentavos: parsed.feeCentavos,
      incomeCentavos: 0,
    };
    updateDisplay();
    await route.fulfill({ status: request.method() === 'POST' ? 201 : 200, json: record });
  });
  await page.goto('/transactions');
  await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
  await page
    .getByRole('combobox', { name: 'Transaction type', exact: true })
    .selectOption('transfer');
  await page.getByLabel('Description', { exact: true }).fill('Move money to GCash');
  await page.getByRole('combobox', { name: 'From account', exact: true }).selectOption(bpi);
  await page.getByRole('combobox', { name: 'To account', exact: true }).selectOption(gcash);
  await page.getByLabel('Principal / transfer amount (₱)', { exact: true }).fill('1000.00');
  await page.getByLabel('Fees / interest (₱)', { exact: true }).fill('10.00');
  await page.getByRole('combobox', { name: 'Fee category', exact: true }).selectOption(food);
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`manual-transfer-${width}.png`),
      fullPage: true,
    });
  }
  await page.getByRole('button', { name: 'Save transaction', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Your details are preserved');
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue('Move money to GCash');
  await page.getByRole('button', { name: 'Save transaction', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Move money to GCash', exact: true }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Budget', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Weekly budget summary' })).toContainText('₱10.00');
  await page.getByLabel('Limit for 2026-11-16 (₱)', { exact: true }).fill('0.00');
  await page.getByRole('button', { name: 'Save weekly limit' }).click();
  await expect(page.getByRole('region', { name: 'Weekly budget summary' })).toContainText(
    'Over budget',
  );
  await expect(page.getByRole('region', { name: 'Weekly budget summary' })).toContainText(
    '-₱10.00',
  );
  await page.getByRole('link', { name: 'Activity', exact: true }).click();
  await page.getByRole('button', { name: 'Edit record', exact: true }).click();
  await page.getByLabel('Principal / transfer amount (₱)', { exact: true }).fill('1200.00');
  await page.getByLabel('Fees / interest (₱)', { exact: true }).fill('15.00');
  await page.getByRole('button', { name: 'Save correction', exact: true }).click();
  await expect(page.getByText('Version 2', { exact: true })).toBeVisible();
  await page.getByText('More', { exact: true }).click();
  await page.getByRole('link', { name: 'Accounts', exact: true }).click();
  await expect(page.getByText('₱8,785.00', { exact: true })).toBeVisible();
  await expect(page.getByText('₱3,200.00', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Activity', exact: true }).click();
  await page.getByRole('button', { name: 'Void record', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm void', exact: true }).click();
  await expect(page.getByText('No matching transactions.', { exact: false })).toBeVisible();
  await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption('voided');
  await expect(
    page.getByRole('heading', { name: 'Move money to GCash', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Permanently delete record', exact: true }).click();
  await expect(page.getByText(/erases its transaction and audit history/)).toBeVisible();
  await page.getByRole('button', { name: 'Keep record', exact: true }).click();
  expect(deleteCalls).toBe(0);
  await page.getByRole('button', { name: 'Permanently delete record', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm permanent delete', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Refresh the voided list.');
  await page.getByRole('button', { name: 'Confirm permanent delete', exact: true }).click();
  await expect(page.getByText('No matching transactions.', { exact: false })).toBeVisible();
  expect(deleteCalls).toBe(2);
  await page.getByText('Manage categories', { exact: true }).click();
  await page.getByLabel('Category name', { exact: true }).fill('Personal projects');
  await page.getByRole('button', { name: 'Save category', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Filter category', exact: true })).toContainText(
    'Personal projects',
  );
});
