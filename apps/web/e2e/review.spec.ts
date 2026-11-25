import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { transactionInputSchema, obligationInputSchema, postingFor } from '@prudelo/contracts';
import type { Proposal, ProposalAction, Finance, MeResponse, Obligation } from '@prudelo/contracts';

async function mockWorkspace(page: Page) {
  const cash = randomUUID(),
    credit = randomUUID();
  const me: MeResponse = {
    authenticated: true,
    user: {
      id: randomUUID(),
      email: 'owner@example.test',
      displayName: 'James',
      timezone: 'Asia/Manila',
      importStartDate: '2026-01-01',
      weeklyLimitCentavos: 300000,
      setupCompleted: true,
    },
    csrfToken: 'review-fixture-token',
    googleLoginAvailable: true,
    accounts: [
      {
        id: cash,
        name: 'BPI',
        type: 'asset',
        openingBalanceCentavos: 1000000,
        openingDate: '2026-01-01',
        currency: 'PHP',
      },
      {
        id: credit,
        name: 'Atome credit',
        type: 'liability',
        openingBalanceCentavos: -100000,
        openingDate: '2026-01-01',
        currency: 'PHP',
      },
    ],
  };
  const finance: Finance = {
    accounts: me.accounts.map((account) => ({
      ...account,
      balanceCentavos: account.openingBalanceCentavos,
    })),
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
  const state = {
    proposals: [] as Proposal[],
    obligations: [] as Obligation[],
    posted: 0,
    directPosts: 0,
    failBulkSource: '',
    stagedPayment: false,
  };
  const candidateId = randomUUID();
  function addProposal(
    sourceLabel: string,
    action: ProposalAction,
    issues: string[] = [],
    warnings: string[] = [],
  ) {
    const row: Proposal = {
      id: randomUUID(),
      origin: 'email',
      sourceLabel,
      sourceKey: randomUUID(),
      sourceExcerpt:
        'Receipt <img src="https://example.invalid/tracker">\nOnly extracted text is shown.',
      action,
      status: 'pending',
      version: 1,
      createdAt: '2026-11-22T03:00:00Z',
      issues,
      warnings,
      before: null,
      result: null,
    };
    state.proposals.push(row);
    return row;
  }
  function addObligation(provider = 'Atome', amountDueCentavos = 80000, dueDate = '2099-01-01') {
    const row: Obligation = {
      id: randomUUID(),
      provider,
      amountDueCentavos,
      dueDate,
      version: 1,
      paidCentavos: 0,
      remainingCentavos: amountDueCentavos,
      status: dueDate < '2026-11-22' ? 'overdue' : 'unpaid',
      payments: [],
    };
    state.obligations.push(row);
    return row;
  }
  function refreshStatus(row: Obligation) {
    if (row.status !== 'cancelled')
      row.status =
        row.remainingCentavos === 0
          ? 'paid'
          : row.dueDate < '2026-11-22'
            ? 'overdue'
            : row.paidCentavos
              ? 'partial'
              : 'unpaid';
  }
  function allocate(
    row: Obligation,
    transactionId: string,
    amountCentavos: number,
    description = 'Posted Atome repayment',
  ) {
    row.payments.push({
      id: randomUUID(),
      transactionId,
      amountCentavos,
      description,
      effectiveDate: '2026-11-22',
    });
    row.paidCentavos += amountCentavos;
    row.remainingCentavos -= amountCentavos;
    row.version++;
    refreshStatus(row);
  }
  function commit(row: Proposal) {
    if (row.status === 'approved') return row;
    if (row.action.kind === 'transaction.create') {
      const input = transactionInputSchema.parse(row.action.draft),
        posting = postingFor(input),
        id = randomUUID();
      state.posted++;
      posting.movements.forEach((movement) => {
        finance.accounts.find((account) => account.id === movement.accountId)!.balanceCentavos +=
          movement.amountCentavos;
      });
      finance.budget.spentCentavos += posting.expenseCentavos;
      finance.budget.incomeCentavos += posting.incomeCentavos;
      finance.budget.remainingCentavos =
        finance.budget.limitCentavos - finance.budget.spentCentavos;
      row.result = { transactionId: id };
      if (row.action.payment) {
        const allocation = row.action.payment;
        const due = state.obligations.find((item) => item.id === allocation.obligationId)!;
        allocate(due, id, allocation.amountCentavos, input.description);
        row.result.obligationId = due.id;
      }
    } else if (row.action.kind === 'obligation.create') {
      const input = obligationInputSchema.parse(row.action.draft);
      row.result = {
        obligationId: addObligation(input.provider, input.amountDueCentavos, input.dueDate).id,
      };
    } else throw new Error('Unexpected fixture action.');
    row.status = 'approved';
    row.version++;
    return row;
  }
  await page.route('**/api/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname.slice(4),
      method = request.method();
    if (method !== 'GET') expect(request.headers()['x-csrf-token']).toBe(me.csrfToken);
    const body = method === 'GET' ? null : request.postDataJSON();
    if (path === '/me') {
      await route.fulfill({ json: me });
      return;
    }
    if (path === '/finance') {
      await route.fulfill({ json: finance });
      return;
    }
    if (path === '/transactions' && method === 'GET') {
      await route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 50 } });
      return;
    }
    if (path.startsWith('/transactions') && method !== 'GET') {
      state.directPosts++;
      await route.fulfill({
        status: 500,
        json: {
          error: {
            code: 'UNEXPECTED',
            message: 'A review form must not post financial records directly.',
          },
        },
      });
      return;
    }
    if (path === '/proposals' && method === 'GET') {
      const items = state.proposals.filter(
        (row) => row.status === (url.searchParams.get('status') ?? 'pending'),
      );
      await route.fulfill({
        json: {
          items,
          total: items.length,
          page: 1,
          pendingCount: state.proposals.filter((row) => row.status === 'pending').length,
        },
      });
      return;
    }
    if (path === '/proposals' && method === 'POST') {
      const row = addProposal(body.sourceLabel, body.action);
      row.origin = 'manual';
      row.sourceExcerpt = '';
      state.stagedPayment ||= Boolean(body.action.payment);
      await route.fulfill({ status: 201, json: row });
      return;
    }
    if (path === '/proposals/bulk-approve') {
      const results = body.items.map((item: { id: string; expectedVersion: number }) => {
        const row = state.proposals.find((proposal) => proposal.id === item.id)!;
        expect(item.expectedVersion).toBe(row.version);
        if (row.sourceLabel === state.failBulkSource) {
          row.version++;
          return {
            id: row.id,
            ok: false,
            code: 'PROPOSAL_CONFLICT',
            message: 'Changed in another tab. Review it again.',
          };
        }
        return { id: row.id, ok: true, proposal: commit(row) };
      });
      await route.fulfill({ json: { results } });
      return;
    }
    if (path.startsWith('/proposals/')) {
      const row = state.proposals.find((item) => item.id === path.split('/')[2])!;
      expect(body.expectedVersion).toBe(row.version);
      if (method === 'PATCH') {
        row.action = body.action;
        row.version++;
        row.issues = [];
      } else if (path.endsWith('/approve')) {
        if (row.warnings.length) expect(body.acknowledgeWarnings).toBe(true);
        commit(row);
      } else if (path.endsWith('/reject')) {
        row.status = 'rejected';
        row.version++;
      } else if (path.endsWith('/reopen')) {
        row.status = 'pending';
        row.version++;
      }
      await route.fulfill({ json: row });
      return;
    }
    if (path === '/obligations' && method === 'GET') {
      const status = url.searchParams.get('status') ?? 'all';
      const items = state.obligations.filter((item) =>
        status === 'all' || status === 'upcoming'
          ? status === 'all' || !['paid', 'cancelled'].includes(item.status)
          : item.status === status,
      );
      await route.fulfill({ json: { items, total: items.length, page: 1 } });
      return;
    }
    if (path === '/obligations' && method === 'POST') {
      const row = addObligation(body.provider, body.amountDueCentavos, body.dueDate);
      await route.fulfill({ status: 201, json: { id: row.id } });
      return;
    }
    if (path === '/payment-candidates') {
      const allocated = state.obligations
        .flatMap((item) => item.payments)
        .filter((item) => item.transactionId === candidateId)
        .reduce((sum, item) => sum + item.amountCentavos, 0);
      await route.fulfill({
        json: {
          items: [
            {
              id: candidateId,
              description: 'Posted Atome repayment',
              effectiveDate: '2026-11-22',
              totalCentavos: 20000,
              availableCentavos: 20000 - allocated,
            },
          ],
          total: 1,
          page: 1,
        },
      });
      return;
    }
    if (path.startsWith('/obligations/')) {
      const row = state.obligations.find((item) => item.id === path.split('/')[2])!;
      expect(body.expectedVersion).toBe(row.version);
      if (path.endsWith('/unlink')) {
        const paymentId = path.split('/')[4];
        const link = row.payments.find((item) => item.id === paymentId)!;
        row.payments = row.payments.filter((item) => item.id !== paymentId);
        row.paidCentavos -= link.amountCentavos;
        row.remainingCentavos += link.amountCentavos;
        row.version++;
        refreshStatus(row);
        await route.fulfill({ status: 204 });
        return;
      }
      if (path.endsWith('/payments')) {
        allocate(row, body.transactionId, body.amountCentavos);
        await route.fulfill({ status: 201, json: { id: row.payments.at(-1)!.id } });
        return;
      }
      if (path.endsWith('/cancel')) {
        row.status = 'cancelled';
        row.version++;
      } else if (method === 'PATCH') {
        row.provider = body.provider;
        row.amountDueCentavos = body.amountDueCentavos;
        row.remainingCentavos = body.amountDueCentavos - row.paidCentavos;
        row.dueDate = body.dueDate;
        row.version++;
        refreshStatus(row);
      }
      await route.fulfill({ json: { id: row.id } });
      return;
    }
    throw new Error(`Unexpected fixture route ${method} ${path}`);
  });
  return { cash, credit, me, finance, state, addProposal, addObligation, candidateId };
}

test('review edits remain pending, stale selections clear, and mixed bulk results stay visible', async ({
  page,
}, testInfo) => {
  const fixture = await mockWorkspace(page);
  const { cash, addProposal, state, finance } = fixture;
  const draft = {
    type: 'expense' as const,
    effectiveDate: '2026-11-22',
    amountCentavos: 25000,
    description: 'Lunch receipt',
    accountId: null,
    feeCentavos: 0,
    counterAccountId: null,
    categoryId: null,
    refundOfId: null,
  };
  const incomplete = addProposal('GCash receipt', { kind: 'transaction.create', draft }, [
    'Account: choose an account.',
  ]);
  addProposal('Ready bank receipt', {
    kind: 'transaction.create',
    draft: { ...draft, accountId: cash, description: 'Ready purchase', amountCentavos: 10000 },
  });
  addProposal('Changed bank receipt', {
    kind: 'transaction.create',
    draft: { ...draft, accountId: cash, description: 'Changed purchase', amountCentavos: 11000 },
  });
  state.failBulkSource = 'Changed bank receipt';
  addProposal(
    'Duplicate receipt',
    {
      kind: 'transaction.create',
      draft: {
        ...draft,
        accountId: cash,
        description: 'Possible duplicate',
        amountCentavos: 12000,
      },
    },
    [],
    ['Possible duplicate. Confirm these are separate events.'],
  );
  await page.goto('/review');
  await expect(
    page.getByRole('checkbox', { name: 'Select GCash receipt', exact: true }),
  ).toBeDisabled();
  const row = page
    .getByRole('region', { name: 'Review queue' })
    .locator('article')
    .filter({ hasText: 'GCash receipt' });
  await row.getByRole('button', { name: 'Review details' }).click();
  await expect(page.getByRole('button', { name: 'Approve proposal', exact: true })).toBeDisabled();
  await expect(page.getByRole('region', { name: 'Proposal details' }).locator('img')).toHaveCount(
    0,
  );
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: testInfo.outputPath(`review-${width}.png`), fullPage: true });
  }
  await page.getByRole('button', { name: 'Edit proposal', exact: true }).click();
  await page.getByRole('combobox', { name: 'Account', exact: true }).selectOption(cash);
  await page.getByRole('button', { name: 'Save proposal', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Approve proposal', exact: true })).toBeEnabled();
  expect(state.posted).toBe(0);
  expect(state.directPosts).toBe(0);
  expect(finance.budget.spentCentavos).toBe(0);
  await page.getByRole('checkbox', { name: 'Select GCash receipt', exact: true }).check();
  await expect(
    page.getByRole('button', { name: 'Approve selected (1)', exact: true }),
  ).toBeEnabled();
  await page.getByRole('button', { name: 'Edit proposal', exact: true }).click();
  await page.getByLabel('Amount (₱)', { exact: true }).fill('300.00');
  await page.getByRole('button', { name: 'Save proposal', exact: true }).click();
  await expect(
    page.getByRole('checkbox', { name: 'Select GCash receipt', exact: true }),
  ).not.toBeChecked();
  await expect(
    page.getByRole('button', { name: 'Approve selected (0)', exact: true }),
  ).toBeDisabled();
  await page.getByRole('button', { name: 'Approve proposal', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Lunch receipt', exact: true })).toHaveCount(0);
  expect(incomplete.status).toBe('approved');
  expect(state.posted).toBe(1);
  await page.getByRole('checkbox', { name: 'Select Ready bank receipt', exact: true }).check();
  await page.getByRole('checkbox', { name: 'Select Changed bank receipt', exact: true }).check();
  await page.getByRole('button', { name: 'Approve selected (2)', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Bulk approval results' })).toContainText(
    'Ready bank receipt: Approved',
  );
  await expect(page.getByRole('status', { name: 'Bulk approval results' })).toContainText(
    'Changed in another tab',
  );
  const duplicate = page
    .getByRole('region', { name: 'Review queue' })
    .locator('article')
    .filter({ hasText: 'Duplicate receipt' });
  await expect(duplicate.getByRole('checkbox')).toBeDisabled();
  await duplicate.getByRole('button', { name: 'Review details' }).click();
  await expect(page.getByRole('button', { name: 'Approve proposal', exact: true })).toBeDisabled();
  await page.getByRole('checkbox', { name: 'I checked this warning', exact: false }).check();
  await expect(page.getByRole('button', { name: 'Approve proposal', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Reject proposal', exact: true }).click();
  await page.getByRole('button', { name: 'Rejected', exact: true }).click();
  await page
    .getByRole('region', { name: 'Review queue' })
    .getByRole('button', { name: 'Review details' })
    .click();
  await page.getByRole('button', { name: 'Reopen for review' }).click();
  expect(state.proposals.find((item) => item.sourceLabel === 'Duplicate receipt')!.status).toBe(
    'pending',
  );
  expect(state.directPosts).toBe(0);
});

test('obligation links change only allocations; a new payment stays pending until review approval', async ({
  page,
}, testInfo) => {
  const fixture = await mockWorkspace(page),
    { cash, credit, candidateId, state } = fixture;
  const due = fixture.addObligation();
  await page.goto('/obligations');
  await page.getByRole('button', { name: 'Add obligation', exact: true }).click();
  await page.getByLabel('Provider', { exact: true }).fill('Maya loan');
  await page.getByLabel('Amount due (₱)', { exact: true }).fill('500.00');
  await page.getByLabel('Due date', { exact: true }).fill('2020-01-01');
  await page.getByRole('button', { name: 'Save obligation', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Maya loan', exact: true })).toBeVisible();
  expect(state.posted).toBe(0);
  const atome = page
    .getByRole('region', { name: 'Obligations list' })
    .locator('article')
    .filter({ has: page.getByRole('heading', { name: 'Atome', exact: true }) });
  await atome.getByRole('button', { name: 'Link posted payment', exact: true }).click();
  await page
    .getByRole('combobox', { name: 'Posted payment', exact: true })
    .selectOption(candidateId);
  await page.getByLabel('Allocate amount (₱)', { exact: true }).fill('100.00');
  await page.getByRole('button', { name: 'Link payment', exact: true }).click();
  await expect(atome).toContainText('PARTIAL');
  await expect(atome).toContainText('₱700.00');
  expect(state.posted).toBe(0);
  await atome.getByText('Linked payments (1)', { exact: true }).click();
  await atome.getByRole('button', { name: 'Unlink payment', exact: true }).click();
  await atome.getByRole('button', { name: 'Confirm unlink', exact: true }).click();
  await expect(atome).toContainText('₱800.00');
  expect(due.version).toBe(3);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: testInfo.outputPath(`obligations-${width}.png`),
      fullPage: true,
    });
  }
  await atome.getByRole('button', { name: 'Propose new payment', exact: true }).click();
  await page
    .getByRole('combobox', { name: 'Transaction type', exact: true })
    .selectOption('loan_repayment');
  await page.getByRole('combobox', { name: 'From account', exact: true }).selectOption(cash);
  await page.getByRole('combobox', { name: 'To account', exact: true }).selectOption(credit);
  await page.getByLabel('Principal / transfer amount (₱)', { exact: true }).fill('200.00');
  await page.getByLabel('Allocate to Atome (₱)', { exact: true }).fill('200.00');
  await page.getByRole('button', { name: 'Save proposal', exact: true }).click();
  await expect(page.getByText('Payment staged.', { exact: false })).toBeVisible();
  expect(state.posted).toBe(0);
  expect(state.stagedPayment).toBe(true);
  expect(due.remainingCentavos).toBe(80000);
  await page.getByRole('link', { name: 'Open Review', exact: false }).click();
  await page
    .getByRole('region', { name: 'Review queue' })
    .getByRole('button', { name: 'Review details' })
    .click();
  await page.getByRole('button', { name: 'Approve proposal', exact: true }).click();
  await expect(page.getByText('No pending proposals.', { exact: true })).toBeVisible();
  expect(state.posted).toBe(1);
  expect(due.remainingCentavos).toBe(60000);
  expect(fixture.finance.budget.spentCentavos).toBe(0);
  expect(state.directPosts).toBe(0);
  await page.goto('/obligations');
  const maya = page
    .getByRole('region', { name: 'Obligations list' })
    .locator('article')
    .filter({ has: page.getByRole('heading', { name: 'Maya loan', exact: true }) });
  await maya.getByRole('button', { name: 'Cancel obligation', exact: true }).click();
  await maya.getByRole('button', { name: 'Confirm cancellation', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Maya loan', exact: true })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Obligation status', exact: true }).selectOption('all');
  await expect(page.getByRole('region', { name: 'Obligations list' })).toContainText('CANCELLED');
});
