import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('chat preserves recoverable drafts and opens staged proposals in the confirmation editor', async ({
  page,
}) => {
  const accountId = randomUUID(),
    proposalId = randomUUID();
  const me = {
    authenticated: true,
    googleLoginAvailable: true,
    csrfToken: 'chat-csrf',
    user: {
      id: randomUUID(),
      email: 'owner@example.test',
      displayName: 'James',
      timezone: 'Asia/Manila',
      importStartDate: '2026-11-01',
      weeklyLimitCentavos: 300000,
      setupCompleted: true,
    },
    accounts: [
      {
        id: accountId,
        name: 'GCash',
        type: 'asset',
        currency: 'PHP',
        openingDate: '2026-11-01',
        openingBalanceCentavos: 100000,
        balanceCentavos: 100000,
      },
    ],
  };
  const budget = {
    weekStart: '2026-11-16',
    weekEnd: '2026-11-22',
    limitCentavos: 300000,
    spentCentavos: 0,
    incomeCentavos: 0,
    remainingCentavos: 300000,
    categories: [],
  };
  let proposal = {
    id: proposalId,
    origin: 'chat',
    sourceLabel: 'Chat request',
    sourceKey: `chat:${randomUUID()}`,
    sourceExcerpt: 'I spent ₱100 today from GCash',
    action: {
      kind: 'transaction.create',
      draft: {
        type: 'expense',
        description: 'Chat transaction',
        effectiveDate: '2026-11-20',
        amountCentavos: 10000,
        feeCentavos: 0,
        accountId,
        counterAccountId: null,
        categoryId: null,
        refundOfId: null,
      },
    },
    status: 'pending',
    version: 1,
    createdAt: new Date().toISOString(),
    issues: [],
    warnings: [],
    before: null,
    result: null as { transactionId: string } | null,
  };
  let failOnce = true;
  let savedTurns: Array<Record<string, unknown>> = [];
  let submittedContext: string[] | undefined;
  const submittedRequestIds: string[] = [];
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname.replace('/api', ''),
      method = route.request().method();
    if (path === '/me') return route.fulfill({ json: me });
    if (path === '/finance')
      return route.fulfill({ json: { accounts: me.accounts, categories: [], budget } });
    if (path === '/transactions')
      return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 50 } });
    if (path === '/obligations') return route.fulfill({ json: { items: [], total: 0, page: 1 } });
    if (path === '/proposals')
      return route.fulfill({
        json: {
          items: [proposal],
          total: 1,
          page: 1,
          pendingCount: proposal.status === 'pending' ? 1 : 0,
        },
      });
    if (path === `/proposals/${proposalId}/approve`) {
      proposal = { ...proposal, status: 'approved', result: { transactionId: randomUUID() } };
      return route.fulfill({ json: proposal });
    }
    if (path === `/proposals/${proposalId}`) return route.fulfill({ json: proposal });
    if (path === '/chat/messages' && method === 'GET')
      return route.fulfill({ json: { items: savedTurns } });
    if (path === '/chat/messages' && method === 'POST') {
      const body = route.request().postDataJSON() as {
        contextTurnIds?: string[];
        clientRequestId: string;
      };
      submittedContext = body.contextTurnIds;
      submittedRequestIds.push(body.clientRequestId);
      if (failOnce) {
        failOnce = false;
        return route.fulfill({
          status: 503,
          json: { error: { code: 'AI_UNAVAILABLE', message: 'AI is temporarily unavailable.' } },
        });
      }
      const turn = {
        id: randomUUID(),
        userText: 'I spent ₱100 today from GCash',
        assistantText:
          'I staged a proposal for your review. It has no effect on your finances until you approve it.',
        proposalId,
        facts: { budget },
        createdAt: new Date().toISOString(),
      };
      savedTurns = [turn];
      return route.fulfill({
        status: 201,
        json: turn,
      });
    }
    return route.fulfill({ status: 200, json: {} });
  });
  await page.goto('/chat');
  await expect(
    page.getByRole('heading', { name: 'What would you like to do today?' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Record an expense' })).toBeVisible();
  const composer = page.getByRole('textbox', { name: 'Message Prudelo' });
  await composer.fill('First line');
  await composer.press('Shift+Enter');
  await composer.type('second line');
  await expect(composer).toHaveValue('First line\nsecond line');
  await composer.fill('I spent ₱100 today from GCash');
  await composer.press('Enter');
  await expect(page.getByRole('alert')).toContainText('AI is temporarily unavailable.');
  await expect(composer).toHaveValue('I spent ₱100 today from GCash');
  await expect(composer).toBeFocused();
  const retryRequestId = submittedRequestIds[0];
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(composer).toBeFocused();
  expect(submittedRequestIds[1]).toBe(retryRequestId);
  await page.getByRole('button', { name: 'Review proposed change' }).click();
  await expect(page.getByRole('heading', { name: 'Proposed change' })).toBeVisible();
  await expect(page.getByText(/Expense · GCash · 2026-11-20/)).toBeVisible();
  await page.getByRole('button', { name: 'Approve proposal' }).click();
  await page.getByRole('button', { name: 'Review proposed change' }).click();
  await expect(page.getByRole('status')).toContainText('Approved.');
  await expect(page.getByRole('link', { name: 'Open transactions →' })).toBeVisible();
  expect(submittedContext).toEqual([]);
  await page.getByRole('button', { name: 'New chat' }).click();
  await expect(
    page.getByRole('heading', { name: 'What would you like to do today?' }),
  ).toBeVisible();
  await composer.fill('Keep this draft while I check history.');
  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.getByText('I spent ₱100 today from GCash')).toBeVisible();
  await expect(page.getByText(/I staged a proposal for your review/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review proposed change' })).toBeVisible();
  await page.getByRole('button', { name: 'Review proposed change' }).click();
  await expect(page.getByRole('heading', { name: 'Proposed change' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Recent conversations' })).not.toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'What would you like to do today?' }),
  ).toBeVisible();
  await expect(composer).toHaveValue('Keep this draft while I check history.');
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'What would you like to do today?' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.getByText('I spent ₱100 today from GCash')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 430 });
  const historyDialog = page.getByRole('dialog', { name: 'Recent conversations' });
  await expect(historyDialog).toBeVisible();
  await historyDialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'What would you like to do today?' }),
  ).toBeVisible();
  await expect(page.getByText('Financial context')).toBeVisible();
  await composer.fill('line one\nline two\nline three\nline four\nline five\nline six\nline seven');
  const composerBox = await composer.boundingBox();
  const mobileNavBox = await page
    .getByRole('navigation', { name: 'Mobile navigation' })
    .boundingBox();
  expect(composerBox).not.toBeNull();
  expect(mobileNavBox).not.toBeNull();
  expect(composerBox!.y + composerBox!.height).toBeLessThanOrEqual(mobileNavBox!.y);
  await page.getByText('Financial context').click();
  await expect(page.getByRole('heading', { name: 'Your week' })).toBeVisible();
  await page.setViewportSize({ width: 1366, height: 900 });
  await expect(page.getByRole('heading', { name: 'Your week' })).toBeVisible();
});
