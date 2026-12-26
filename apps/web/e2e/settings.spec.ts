import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('settings stage retention for an explicit save and retry export without downloading errors', async ({
  page,
}) => {
  let patchCount = 0;
  let exportCount = 0;
  await page.route('**/api/me', (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        googleLoginAvailable: true,
        csrfToken: 'settings-csrf',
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
      },
    }),
  );
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() === 'PATCH') {
      patchCount++;
      expect(route.request().headers()['x-csrf-token']).toBe('settings-csrf');
      if (patchCount === 1)
        return route.fulfill({
          status: 500,
          json: { error: { message: 'Could not save settings.' } },
        });
      return route.fulfill({ json: route.request().postDataJSON() });
    }
    return route.fulfill({ json: { chatRetentionDays: null, excerptRetentionDays: 45 } });
  });
  await page.route('**/api/settings/export', async (route) => {
    exportCount++;
    if (exportCount === 1)
      return route.fulfill({
        status: 500,
        json: { error: { message: 'Export failed. Try again.' } },
      });
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'Content-Disposition': 'attachment; filename="prudelo-export-2026-12-26.json"' },
      body: JSON.stringify({ format: 'prudelo-export', version: 1, data: {} }),
    });
  });
  await page.route('**/api/settings/chat', async (route) => {
    expect(route.request().headers()['x-csrf-token']).toBe('settings-csrf');
    await route.fulfill({
      status: 500,
      json: { error: { message: 'Could not delete chat right now.' } },
    });
  });
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Privacy and retention' })).toBeVisible();
  await expect(page.getByLabel('Email excerpts')).toHaveValue('45');
  const chatRetention = page.getByLabel('Chat history');
  await chatRetention.focus();
  await chatRetention.press('ArrowDown');
  await expect(chatRetention).toHaveValue('30');
  await expect(page.getByRole('button', { name: 'Save retention settings' })).toBeEnabled();
  expect(patchCount).toBe(0);
  await page.getByRole('button', { name: 'Save retention settings' }).click();
  await expect(page.getByRole('alert')).toContainText('Could not save settings.');
  await expect(chatRetention).toHaveValue('30');
  expect(patchCount).toBe(1);
  await page.getByRole('button', { name: 'Save retention settings' }).click();
  await expect(page.getByRole('status')).toContainText('Retention settings saved.');
  expect(patchCount).toBe(2);

  await page.getByRole('button', { name: 'Download workspace export' }).click();
  await expect(page.getByRole('alert')).toContainText('Export failed. Try again.');
  expect(exportCount).toBe(1);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Retry export' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('prudelo-export-2026-12-26.json');
  expect(exportCount).toBe(2);

  await expect(page.getByRole('button', { name: 'Delete workspace data' })).toBeDisabled();
  await page.getByLabel('Type DELETE WORKSPACE to confirm').fill('DELETE WORKSPACE');
  await expect(page.getByRole('button', { name: 'Delete workspace data' })).toBeEnabled();
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Delete chat history' }).click();
  await expect(page.getByRole('alert')).toContainText('Could not delete chat right now.');
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
});
