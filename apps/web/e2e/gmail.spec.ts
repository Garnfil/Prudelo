import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import type { MeResponse, Finance, GmailStatus, Proposal } from '@prudelo/contracts';

test('Gmail label settings, manual sync, review outcomes, resume, and disconnect work on mobile', async ({
  page,
}, testInfo) => {
  const account = randomUUID(),
    jobId = randomUUID();
  const me: MeResponse = {
    authenticated: true,
    googleLoginAvailable: true,
    csrfToken: 'gmail-ui-fixture',
    user: {
      id: randomUUID(),
      email: 'owner@example.test',
      displayName: 'Owner',
      timezone: 'Asia/Manila',
      importStartDate: '2026-11-01',
      weeklyLimitCentavos: 300000,
      setupCompleted: true,
    },
    accounts: [
      {
        id: account,
        name: 'BPI',
        type: 'asset',
        currency: 'PHP',
        openingBalanceCentavos: 500000,
        openingDate: '2026-11-01',
      },
    ],
  };
  const finance: Finance = {
    accounts: me.accounts.map((row) => ({ ...row, balanceCentavos: row.openingBalanceCentavos })),
    categories: [],
    budget: {
      weekStart: '2026-11-16',
      weekEnd: '2026-11-22',
      limitCentavos: 300000,
      spentCentavos: 0,
      incomeCentavos: 0,
      remainingCentavos: 300000,
      categories: [],
    },
  };
  const state: GmailStatus = {
    available: true,
    status: 'connected',
    labelId: null,
    labelName: null,
    accountId: null,
    job: null,
  };
  const unsupportedProposal: Proposal = {
    id: randomUUID(),
    origin: 'email',
    sourceLabel: 'Receipt to review',
    sourceKey: 'gmail:fixture:fixture-message',
    sourceExcerpt: 'Unrecognized receipt <img src="https://tracker.invalid">',
    action: { kind: 'transaction.create', draft: { description: 'Receipt to review' } },
    status: 'pending',
    version: 1,
    createdAt: '2026-11-22T03:00:00Z',
    issues: ['Confirm the transaction type and amount.'],
    warnings: [],
    before: null,
    result: null,
  };
  let imports: unknown[] = [],
    posts = 0,
    syncCalls = 0,
    fail = true;
  await page.route('**/api/**', async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname.replace('/api', ''),
      body = req.postDataJSON();
    if (req.method() !== 'GET') expect(req.headers()['x-csrf-token']).toBe(me.csrfToken);
    if (path === '/me') return route.fulfill({ json: me });
    if (path === '/ai/usage')
      return route.fulfill({
        json: {
          enabled: false,
          capped: false,
          model: null,
          month: '2026-11-01',
          spentMicros: 0,
          allowanceMicros: 5_000_000,
          uncertainReservations: 0,
        },
      });
    if (path === '/finance') return route.fulfill({ json: finance });
    if (path === '/proposals') {
      const items = imports.length ? [unsupportedProposal] : [];
      return route.fulfill({
        json: { items, total: items.length, page: 1, pendingCount: items.length },
      });
    }
    if (path === '/obligations') return route.fulfill({ json: { items: [], total: 0, page: 1 } });
    if (path === '/gmail/status') return route.fulfill({ json: state });
    if (path === '/gmail/labels')
      return route.fulfill({ json: { labels: [{ id: 'Label_Prudelo', name: 'Prudelo' }] } });
    if (path === '/gmail/imports')
      return route.fulfill({ json: { items: imports, total: imports.length, page: 1 } });
    if (path === '/gmail/settings') {
      expect(body).toEqual({ labelId: 'Label_Prudelo', accountId: account });
      state.labelId = body.labelId;
      state.labelName = 'Prudelo';
      state.accountId = account;
      return route.fulfill({ status: 204 });
    }
    if (path === '/gmail/sync') {
      syncCalls++;
      if (fail) {
        fail = false;
        return route.fulfill({
          status: 503,
          json: {
            error: { code: 'GMAIL_UNAVAILABLE', message: 'Temporary Gmail problem. Try again.' },
          },
        });
      }
      state.job = {
        id: jobId,
        status: 'paused',
        scanned: 500,
        staged: 2,
        skipped: 498,
        failed: 0,
        errorCode: 'BATCH_LIMIT',
        createdAt: '2026-11-22T03:00:00Z',
      };
      imports = [
        {
          id: randomUUID(),
          gmailMessageId: 'fixture-message',
          status: 'manual_review',
          reason: 'ai_fallback_disabled',
          subject: unsupportedProposal.sourceLabel,
          excerpt: unsupportedProposal.sourceExcerpt,
          proposalId: unsupportedProposal.id,
          parserVersion: 'deterministic-v1',
        },
        {
          id: randomUUID(),
          gmailMessageId: 'fixture-bpi-message',
          status: 'staged',
          reason: 'parsed_provider_template',
          subject: 'Load Prepaid Phone Confirmation',
          excerpt: 'Amount\nPHP 50.00',
          proposalId: randomUUID(),
          parserVersion: 'deterministic-v1',
        },
      ];
      return route.fulfill({ status: 202, json: state.job });
    }
    if (path === `/sync-jobs/${jobId}/resume`) {
      state.job = { ...state.job!, status: 'completed', errorCode: null };
      return route.fulfill({ json: state.job });
    }
    if (path === '/gmail/disconnect') {
      state.status = 'disconnected';
      return route.fulfill({ json: { revoked: true } });
    }
    posts++;
    throw new Error(`Unexpected Gmail UI route: ${path}`);
  });
  await page.goto('/gmail');
  await expect(page.getByRole('heading', { name: 'Gmail imports.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sync emails', exact: true })).toBeDisabled();
  await page
    .getByRole('combobox', { name: 'Gmail label', exact: true })
    .selectOption('Label_Prudelo');
  await page
    .getByRole('combobox', { name: 'Default account for this label (optional)', exact: true })
    .selectOption(account);
  await page.getByRole('button', { name: 'Save import settings' }).click();
  await expect(page.getByRole('button', { name: 'Sync emails', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Sync emails', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Temporary Gmail problem');
  await page.getByRole('button', { name: 'Sync emails', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Import history' })).toContainText(
    'Receipt to review',
  );
  const unsupported = page.getByRole('article').filter({ hasText: 'Receipt to review' });
  await expect(unsupported).toContainText('Unsupported or incomplete email format.');
  await expect(unsupported).toContainText('AI fallback was off');
  await expect(page.getByRole('region', { name: 'Import history' })).toContainText(
    'Recognized bank notification. Confirm the details in Review.',
  );
  await expect(page.getByRole('region', { name: 'Manual email sync' })).toContainText(
    '500 messages checked',
  );
  expect(syncCalls).toBe(2);
  expect(posts).toBe(0);
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`gmail-${width}.png`), fullPage: true });
  }
  await page.getByRole('button', { name: 'Resume sync' }).click();
  await expect(page.getByRole('region', { name: 'Manual email sync' })).toContainText('COMPLETED');
  await page.getByRole('button', { name: 'Disconnect Gmail', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Confirm Gmail disconnect' })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm disconnect' }).click();
  await expect(page.getByRole('button', { name: 'Connect Gmail', exact: true })).toBeEnabled();
  await expect(page.getByRole('region', { name: 'Import history' })).toContainText(
    'Receipt to review',
  );
  await unsupported.getByRole('link', { name: 'Review imported details' }).press('Enter');
  const queue = page.getByRole('region', { name: 'Review queue' });
  await expect(queue).toContainText('Needs information');
  await queue.getByRole('button', { name: 'Review details' }).press('Enter');
  const details = page.getByRole('region', { name: 'Proposal details' });
  await details.getByRole('button', { name: 'Edit proposal' }).press('Enter');
  await expect(details.getByLabel('Amount (₱)')).toBeEditable();
  expect(posts).toBe(0);
  expect(finance.accounts[0]!.balanceCentavos).toBe(500000);
});
