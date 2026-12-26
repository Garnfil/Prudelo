import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import type { Finance, MeResponse, Transaction } from '@prudelo/contracts';

test('home opens the budget and records income from the budget screen', async ({ page }) => {
  const accountId = randomUUID();
  const me: MeResponse = {
    authenticated: true,
    googleLoginAvailable: true,
    csrfToken: 'budget-home-token',
    user: {
      id: randomUUID(),
      email: 'owner@example.test',
      displayName: 'James',
      timezone: 'Asia/Manila',
      importStartDate: '2026-01-01',
      weeklyLimitCentavos: 500000,
      setupCompleted: true,
    },
    accounts: [
      {
        id: accountId,
        name: 'Cash',
        type: 'asset',
        currency: 'PHP',
        openingDate: '2026-01-01',
        openingBalanceCentavos: 100000,
      },
    ],
  };
  const finance: Finance = {
    accounts: [{ ...me.accounts[0]!, balanceCentavos: 100000 }],
    categories: [],
    budget: {
      weekStart: '2026-12-21',
      weekEnd: '2026-12-27',
      limitCentavos: 500000,
      spentCentavos: 0,
      remainingCentavos: 500000,
      incomeCentavos: 0,
      categories: [],
    },
  };
  const saved: Transaction[] = [];
  await page.route('**/api/me', (route) => route.fulfill({ json: me }));
  await page.route('**/api/proposals*', (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1, pendingCount: 0 } }),
  );
  await page.route('**/api/obligations*', (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1 } }),
  );
  await page.route('**/api/finance*', (route) => route.fulfill({ json: finance }));
  await page.route('**/api/budget/advice*', (route) =>
    route.fulfill({
      json: {
        advice: null,
        generatedAt: null,
        stale: false,
        available: true,
        facts: { outstandingObligations: 0, outstandingItems: [] },
      },
    }),
  );
  await page.route('**/api/transactions*', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({
        json: { items: saved, total: saved.length, page: 1, pageSize: 50 },
      });
      return;
    }
    const body = route.request().postDataJSON();
    expect(route.request().headers()['x-csrf-token']).toBe(me.csrfToken);
    expect(body.accountId).toBe(accountId);
    expect(body.type).toBe(saved.length === 0 ? 'income' : 'expense');
    const transaction: Transaction = {
      ...body,
      id: randomUUID(),
      version: 1,
      status: 'posted',
      expenseCentavos: body.type === 'expense' ? body.amountCentavos : 0,
      incomeCentavos: body.type === 'income' ? body.amountCentavos : 0,
    };
    saved.push(transaction);
    if (body.type === 'income') finance.budget.incomeCentavos = body.amountCentavos;
    else {
      finance.budget.spentCentavos = body.amountCentavos;
      finance.budget.remainingCentavos = finance.budget.limitCentavos - body.amountCentavos;
    }
    await route.fulfill({ status: 201, json: transaction });
  });
  await page.goto('/');
  await expect(page).toHaveURL(/\/budget$/);
  await expect(page.getByRole('heading', { name: 'Weekly budget' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Chat', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add income' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add income' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Description', { exact: true }).fill('Payday');
  await dialog.getByLabel('Amount (₱)', { exact: true }).fill('2500.00');
  await dialog.getByRole('button', { name: 'Save transaction' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('region', { name: 'Weekly budget summary' })).toContainText(
    '₱2,500.00',
  );
  await expect(page.getByRole('region', { name: 'Weekly budget summary' })).toContainText(
    '₱5,000.00',
  );
  await page.getByRole('button', { name: 'Add expense' }).click();
  const expenseDialog = page.getByRole('dialog', { name: 'Add expense' });
  await expenseDialog.getByLabel('Description', { exact: true }).fill('Groceries');
  await expenseDialog.getByLabel('Amount (₱)', { exact: true }).fill('100.00');
  await expenseDialog.getByRole('button', { name: 'Save transaction' }).click();
  await expect(expenseDialog).toBeHidden();
  await expect(page.getByRole('region', { name: 'Weekly budget summary' })).toContainText(
    '₱4,900.00',
  );
  expect(saved.map((record) => record.type)).toEqual(['income', 'expense']);
});
