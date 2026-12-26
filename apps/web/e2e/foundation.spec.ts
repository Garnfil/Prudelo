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

test('unconfigured login offers local setup instead of callback errors', async ({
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
  await expect(page.getByRole('status')).toContainText('one-time setup');
  await page.goto('/login?error=owner_not_allowed');
  await page.getByText('How to set up Google sign-in').click();
  await expect(page.getByText('http://localhost:3001/api/auth/google/callback')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toHaveCount(0);
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`login-${width}.png`), fullPage: true });
  }
});

test('login keeps Google sign-in and Gmail guidance visible on short screens', async ({ page }) => {
  await page.route('**/api/me', (route) =>
    route.fulfill({ json: { ...anonymous, googleLoginAvailable: true } }),
  );
  await page.goto('/login');
  const link = page.getByRole('link', { name: 'Continue with Google', exact: true });
  await expect(link).toHaveAttribute('href', '/api/auth/google');
  await expect(page.getByText('Use the workspace owner’s Google account.')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 390, 651]) {
    await page.setViewportSize({ width, height: 568 });
    await expect(link).toBeInViewport({ ratio: 1 });
    await expect(page.getByText(/access to Gmail/)).toBeInViewport({ ratio: 1 });
    expect(
      await link.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getClientRects().length;
      }),
    ).toBe(1);
  }
});

test('login displays only known callback errors when Google is available', async ({ page }) => {
  await page.route('**/api/me', (route) =>
    route.fulfill({ json: { ...anonymous, googleLoginAvailable: true } }),
  );
  for (const [error, message] of Object.entries({
    owner_not_allowed: 'Choose the workspace owner',
    sign_in_expired: 'expired or was already used',
    access_denied: 'Sign-in was cancelled',
    login_failed: 'Couldn’t complete Google sign-in',
  })) {
    await page.goto('/login?error=' + error);
    await expect(page.getByRole('alert')).toContainText(message);
  }
  for (const error of ['__proto__', 'constructor', 'unknown']) {
    await page.goto('/login?error=' + error);
    await expect(page.getByRole('link', { name: 'Continue with Google' })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
  }
});

test('login offers one reachable retry when the workspace cannot be reached', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  let offline = true;
  await page.route('**/api/me', (route) =>
    offline ? route.abort() : route.fulfill({ json: { ...anonymous, googleLoginAvailable: true } }),
  );
  await page.goto('/login?error=login_failed');
  await expect(page.getByRole('status')).toHaveText('Checking sign-in…');
  await expect(page.getByRole('alert')).toContainText('couldn’t connect');
  const retry = page.getByRole('button', { name: 'Try again' });
  await expect(retry).toBeInViewport({ ratio: 1 });
  expect((await retry.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  offline = false;
  await retry.click();
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Couldn’t complete Google sign-in');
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
