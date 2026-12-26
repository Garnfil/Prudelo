import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import type { MeResponse, SetupInput } from '@prudelo/contracts';

const anonymous: MeResponse = {
  authenticated: false,
  user: null,
  accounts: [],
  csrfToken: null,
  googleLoginAvailable: false,
};

test('unconfigured login and owner-error states are readable at mobile widths', async ({
  page,
}, testInfo) => {
  await page.route('**/api/me', (route) => route.fulfill({ json: anonymous }));
  await page.route('**/api/proposals*', (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1, pendingCount: 0 } }),
  );
  await page.route('**/api/obligations*', (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1 } }),
  );
  await page.goto('/chat');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('button', { name: 'Google sign-in unavailable' })).toBeDisabled();
  await expect(page.getByText('Gmail access is separate', { exact: false })).toBeVisible();
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`login-${width}.png`), fullPage: true });
  }
  await page.goto('/login?error=owner_not_allowed');
  await expect(page.getByRole('alert')).toContainText('restricted to its configured owner');
  await page.goto('/login?error=sign_in_expired');
  await expect(page.getByRole('alert')).toContainText('expired or was already used');
});

test('chat setup validates, saves centavos, shows accounts, and signs out', async ({
  page,
}, testInfo) => {
  let state: MeResponse = {
    authenticated: true,
    googleLoginAvailable: true,
    csrfToken: 'fixture-csrf-token',
    user: {
      id: randomUUID(),
      email: 'owner@example.test',
      displayName: 'James',
      timezone: 'Asia/Manila',
      importStartDate: null,
      weeklyLimitCentavos: null,
      setupCompleted: false,
    },
    accounts: [],
  };
  let savedInput: SetupInput | undefined;
  await page.route('**/api/me', (route) => route.fulfill({ json: state }));
  await page.route('**/api/proposals*', (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1, pendingCount: 0 } }),
  );
  await page.route('**/api/obligations*', (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1 } }),
  );
  await page.route('**/api/finance*', (route) =>
    route.fulfill({
      json: {
        accounts: state.accounts.map((account) => ({
          ...account,
          balanceCentavos: account.openingBalanceCentavos,
        })),
        categories: [],
        budget: {
          weekStart: '2026-11-16',
          weekEnd: '2026-11-22',
          limitCentavos: state.user?.weeklyLimitCentavos ?? 0,
          spentCentavos: 0,
          incomeCentavos: 0,
          remainingCentavos: state.user?.weeklyLimitCentavos ?? 0,
          categories: [],
        },
      },
    }),
  );
  await page.route('**/api/setup', async (route) => {
    expect(route.request().headers()['x-csrf-token']).toBe(state.csrfToken);
    const input = route.request().postDataJSON() as SetupInput;
    savedInput = input;
    state = {
      ...state,
      user: {
        ...state.user!,
        timezone: input.timezone,
        importStartDate: input.importStartDate,
        weeklyLimitCentavos: input.weeklyLimitCentavos,
        setupCompleted: true,
      },
      accounts: input.accounts.map((account) => ({
        ...account,
        id: randomUUID(),
        currency: 'PHP',
        openingDate: input.importStartDate,
      })),
    };
    await route.fulfill({ status: 201, json: state });
  });
  await page.route('**/api/logout', async (route) => {
    expect(route.request().headers()['x-csrf-token']).toBe(state.csrfToken);
    state = { ...anonymous, googleLoginAvailable: true };
    await route.fulfill({ status: 204 });
  });
  await page.goto('/chat');
  await expect(page.getByRole('heading', { name: 'Make this space yours.' })).toBeVisible();
  await page.getByLabel('Account name', { exact: true }).fill('GCash');
  await page.getByLabel('Opening balance (₱)', { exact: true }).fill('0.29');
  await page.getByLabel('Start date', { exact: false }).fill('2026-11-01');
  await page.getByLabel('Weekly spending limit (₱)', { exact: false }).fill('3000.00');
  await page.getByRole('button', { name: 'Add another account' }).click();
  await page.getByLabel('Account name', { exact: true }).nth(1).fill('Atome');
  await page
    .getByRole('combobox', { name: 'Account type', exact: true })
    .nth(1)
    .selectOption('liability');
  await page.getByLabel('Amount owed (₱)', { exact: true }).fill('800.00');
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`chat-setup-${width}.png`), fullPage: true });
  }
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByRole('textbox', { name: 'Message Prudelo' })).toBeVisible();
  expect(savedInput!.accounts[0]!.openingBalanceCentavos).toBe(29);
  expect(savedInput!.accounts[1]!.openingBalanceCentavos).toBe(-80000);
  expect(savedInput!.weeklyLimitCentavos).toBe(300000);
  await page.getByText('More', { exact: true }).click();
  await page.getByRole('link', { name: 'Accounts', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'GCash', exact: true })).toBeVisible();
  await expect(page.getByText('₱0.29', { exact: true })).toBeVisible();
  await page.getByText('More', { exact: true }).click();
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toHaveAttribute(
    'href',
    '/api/auth/google',
  );
});
