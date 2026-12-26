import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { createFixture } from './fixture.js';
import type { GmailProvider, MailMessage } from '../src/modules/gmail/provider.js';
import { GmailFault, GMAIL_SCOPE } from '../src/modules/gmail/provider.js';
import type { OAuthAttempt } from '../src/modules/auth/google.js';
import { encryptToken, decryptToken } from '../src/modules/gmail/crypto.js';
import { evidence } from '../src/modules/gmail/ai.js';
import { minimize, normalizeMessage } from '../src/modules/gmail/normalize.js';
import { parseMail } from '../src/modules/gmail/parser.js';
import {
  connectMailbox,
  saveSettings,
  startSync,
  processSyncStep,
  disconnect,
  resumeSync,
  retryAiImport,
} from '../src/modules/gmail/service.js';
import { createAiRuntime } from '../src/modules/gmail/ai.js';
import type { GmailRuntime } from '../src/modules/gmail/service.js';
import {
  gmailConnections,
  syncJobs,
  importMessages,
  proposals,
  transactions,
} from '../src/db/schema.js';

const key = randomBytes(32).toString('hex');
test('Gmail encryption binds ciphertext to its owner and normalization never renders external content', () => {
  const encrypted = encryptToken('private-refresh', key, 'owner:connection');
  assert.ok(!encrypted.includes('private-refresh'));
  assert.equal(decryptToken(encrypted, key, 'owner:connection'), 'private-refresh');
  assert.throws(() => decryptToken(encrypted, key, 'other:connection'));
  assert.throws(() => decryptToken(encrypted, randomBytes(32).toString('hex'), 'owner:connection'));
  const html =
    '<head>private style</head><p>PHP 123.45</p><script>steal()</script><img src="https://tracker.invalid"><p>Account: 1234567890</p>';
  const normalized = normalizeMessage({
    payload: {
      mimeType: 'multipart/mixed',
      parts: [
        { mimeType: 'text/html', body: { data: Buffer.from(html).toString('base64url') } },
        {
          mimeType: 'text/plain',
          filename: 'secret.txt',
          body: { data: Buffer.from('attachment-secret').toString('base64url') },
        },
      ],
    },
  });
  assert.match(normalized.text, /PHP 123.45/);
  assert.doesNotMatch(normalized.text, /steal|tracker|attachment-secret|private style/);
  assert.equal(parseMail('One-time password', 'OTP 123456').status, 'skipped');
  const card = parseMail(
    'Successful Credit Card Transaction',
    [
      'Your MariCard Credit transaction was successful:',
      'Transaction Amount: PHP 123.45',
      'Transaction Time: 01 Nov 2026 12:34',
      'Merchant: Cafe',
      'Reference No: MARI-123456789',
    ].join('\n'),
    'MariBank Alerts <alerts@maribank.com.ph>',
  );
  assert.equal(card.status, 'staged');
  assert.equal(card.draft?.type, 'expense');
  assert.equal(card.draft?.amountCentavos, 12345);
  assert.equal(card.draft?.accountId, null);
  assert.match(card.referenceHash ?? '', /^[a-f0-9]{64}$/);
  assert.equal(
    minimize('Successful Credit Card Transaction'),
    'Successful Credit Card Transaction',
  );
  const masked = minimize(
    [
      'Reference No: MARI-123456789',
      'Instruction ID',
      'BPI-987654321',
      'Transfer To',
      'Example Person',
      'Merchant username',
      'mari_private_user',
    ].join('\n'),
  );
  assert.doesNotMatch(masked, /MARI-123456789|BPI-987654321|Example Person|mari_private_user/);
  assert.equal(
    parseMail(
      'Successful Credit Card Transaction',
      [
        'Your MariCard Credit transaction was successful:',
        'Transaction Amount: USD 12.34',
        'Transaction Time: 01 Nov 2026 12:34',
        'Merchant: Cafe',
      ].join('\n'),
      'alerts@maribank.com.ph',
    ).reason,
    'unsupported_currency',
  );
  assert.equal(
    parseMail(
      'Successful Credit Card Transaction',
      [
        'Your MariCard Credit transaction was successful:',
        'Transaction Amount: PHP 12,34',
        'Transaction Time: 31 Feb 2026 12:34',
        'Merchant: Cafe',
      ].join('\n'),
      'alerts@maribank.com.ph',
    ).reason,
    'malformed_fields',
  );
  const shopee = parseMail(
    'Successful Shopee Payment',
    [
      'Your payment was successfully completed.',
      'Transaction Time: 01 Nov 2026 12:34',
      'Paid to: Shopee',
      'Amount: PHP 250.00',
      'Payment fee: PHP 0.00',
      'Reference No: SHP-2345',
    ].join('\n'),
    'alerts@maribank.com.ph',
  );
  assert.equal(shopee.draft?.type, 'expense');
  assert.equal(shopee.draft?.feeCentavos, 0);
  const referencePriority = parseMail(
    'Successful Shopee Payment',
    [
      'Your payment was successfully completed.',
      'Transaction Time: 01 Nov 2026 12:34',
      'Paid to: Shopee',
      'Amount: PHP 250.00',
      'Confirmation Number: LOW-PRIORITY',
      'Reference Number: HIGH-PRIORITY',
      'Reference No: LATER-PRIORITY',
      'Transaction Ref No.: TOP-PRIORITY',
    ].join('\n'),
    'alerts@maribank.com.ph',
  );
  assert.equal(
    referencePriority.referenceHash,
    parseMail(
      'Successful Shopee Payment',
      [
        'Your payment was successfully completed.',
        'Transaction Time: 01 Nov 2026 12:34',
        'Paid to: Shopee',
        'Amount: PHP 250.00',
        'Transaction Ref No.: TOP-PRIORITY',
      ].join('\n'),
      'alerts@maribank.com.ph',
    ).referenceHash,
  );
  const refund = parseMail(
    'Successful Refund',
    [
      'Your refund of ₱ 80.00 was successful. Transaction amount has been returned back to your account on 01 Nov 2026 12:34.',
      'Refund Details:',
      'From: ShopeePay - buyer',
      'To: Owner',
      'Amount: ₱ 80.00,',
      'Reference No: REF-2345',
    ].join('\n'),
    'alerts@maribank.com.ph',
  );
  assert.equal(refund.draft?.type, 'refund');
  assert.equal(refund.draft?.amountCentavos, 8000);
  const walletTransfer = parseMail(
    'Successful Transaction via ShopeePay',
    [
      'You have successfully completed a MariBank Transaction via ShopeePay.',
      'Transaction Time: 01 Nov 2026 12:34',
      'Transfer from: MariBank - Account ending in 1234',
      'Merchant name: ShopeePay',
      'Merchant username',
      'buyer@example.test',
      'Transfer amount: ₱ 120.00',
      'Transfer fee: ₱ 5.00',
      'Reference No: SHP-REF-1',
    ].join('\n'),
    'alerts@maribank.com.ph',
  );
  assert.equal(walletTransfer.draft?.type, null);
  assert.equal(walletTransfer.draft?.amountCentavos, 12000);
  assert.equal(walletTransfer.draft?.feeCentavos, 500);
  assert.equal(walletTransfer.useDefaultAccount, false);
  const transfer = parseMail(
    'Interbank Funds Transfer Confirmation',
    [
      'Interbank Funds Transfer Transaction Details',
      'Confirmation Number',
      'BPI-12345',
      'Transaction Date and Time',
      'Sunday, Nov 01 2026; 12:34:00 PM (GMT +8)',
      'Transfer Amount',
      'PHP 1,234.56',
      'Service Fee',
      'PHP 10.00',
    ].join('\n'),
    'BPI <onlinebanking@bpi.com.ph>',
  );
  assert.equal(transfer.status, 'staged');
  assert.equal(transfer.draft?.type, null);
  assert.equal(transfer.draft?.amountCentavos, 123456);
  assert.equal(transfer.draft?.feeCentavos, 1000);
  assert.equal(
    parseMail(
      'Pay NETBANKBILLEASE via QR',
      [
        'Pay via QR Details',
        'Confirmation Number',
        'QR-1234',
        'Date and Time',
        'Sunday, Nov 01 2026; 12:34:00 PM (GMT +8)',
        'Pay From',
        'Main account',
        'Pay To',
        'NETBANKBILLEASE',
        'Amount',
        'PHP 250.00',
        'Transaction Ref No.',
        'QR-REF-1',
      ].join('\n'),
      'onlinebanking@bpi.com.ph',
    ).draft?.type,
    null,
  );
  assert.equal(
    parseMail(
      'Load Prepaid Phone Confirmation',
      [
        'Load Prepaid Phone Details',
        'Confirmation Number',
        'LOAD-123',
        'Transaction Date and Time',
        'Sunday, Nov 01 2026; 12:34:00 PM (GMT +8)',
        'Load From',
        'Main account',
        'Mobile Number',
        '09123456789',
        'Amount',
        'PHP 50.00',
      ].join('\n'),
      'onlinebanking@bpi.com.ph',
    ).draft?.type,
    'expense',
  );
  const cashIn = parseMail(
    'MariBank Philippines Cash-in Confirmation',
    [
      'Cash-in Transaction Details',
      'Confirmation Number',
      'CASH-1234',
      'Transaction Date and Time',
      'Sunday, Nov 01 2026; 12:34:00 PM (GMT +8)',
      'Source Account Number',
      '1234567890',
      'Transaction Amount',
      'P 900.00',
      'Service Fee',
      'P 10.00',
      'Instruction ID',
      'INST-1234',
    ].join('\n'),
    'onlinebanking@bpi.com.ph',
  );
  assert.equal(cashIn.draft?.type, null);
  assert.equal(cashIn.draft?.amountCentavos, 90000);
  assert.equal(cashIn.draft?.feeCentavos, 1000);
  assert.equal(
    parseMail('Successful Debit Card Transaction', '', 'other@bpi.com.ph').draft?.type,
    null,
  );
  assert.equal(
    parseMail('Transaction receipt', 'Payment notice. Never share your OTP.').status,
    'manual_review',
  );
  const unknown = parseMail('Unrecognized receipt', 'PHP 99.00 paid yesterday');
  assert.equal(unknown.status, 'manual_review');
  assert.equal(unknown.draft?.amountCentavos, null);
  assert.equal(unknown.draft?.effectiveDate, null);
});

test('AI evidence reduces actual MariBank and BPI date formats to canonical values only', () => {
  const mari = evidence(
    [
      'Your MariCard Credit transaction was successful:',
      'Transaction Amount: PHP 123.45',
      'Transaction Time: 01 Nov 2026 12:34',
      'Merchant: Cafe',
      'Reference No: MARI-123456789',
    ].join('\n'),
  );
  assert.deepEqual(mari.amounts, ['123.45']);
  assert.deepEqual(mari.dates, ['2026-11-01']);
  assert.deepEqual(mari.cues, ['expense']);
  const bpi = evidence(
    [
      'Load Prepaid Phone Details',
      'Transaction Date and Time',
      'Sunday, Nov 01 2026; 12:34:00 PM (GMT +8)',
      'Amount',
      'PHP 50.00',
      'Mobile Number',
      '09123456789',
    ].join('\n'),
  );
  assert.deepEqual(bpi.amounts, ['50.00']);
  assert.deepEqual(bpi.dates, ['2026-11-01']);
  assert.deepEqual(bpi.cues, ['expense']);
  assert.doesNotMatch(JSON.stringify({ mari, bpi }), /Cafe|MARI-|Sunday|GMT|091234/);
});

test('durable Gmail jobs stage only reviewed proposals and preserve deduplication across retries', async (t) => {
  let attempt: OAuthAttempt | undefined,
    identitySubject = 'fixture-owner',
    fault: GmailFault | undefined,
    labelExists = true;
  let pages: string[][] = [
      ['known', 'known-duplicate', 'event-old', 'unknown', 'otp', 'old', 'deleted'],
      ['html'],
    ],
    getCount = 0,
    listCalls = 0;
  const bodies = new Map<string, MailMessage>();
  function message(
    subject: string,
    text: string,
    date = '2026-11-01T12:00:00Z',
    from = '',
  ): MailMessage {
    return {
      internalDate: String(Date.parse(date)),
      labelIds: ['Label_Prudelo'],
      payload: {
        mimeType: 'text/plain',
        headers: [
          { name: 'Subject', value: subject },
          ...(from ? [{ name: 'From', value: from }] : []),
        ],
        body: { data: Buffer.from(text).toString('base64url') },
      },
    };
  }
  bodies.set(
    'known',
    message(
      'Successful Credit Card Transaction',
      [
        'Your MariCard Credit transaction was successful:',
        'Transaction Amount: PHP 123.45',
        'Transaction Time: 01 Nov 2026 12:34',
        'Merchant: Cafe',
        'Reference No: MARI-123456789',
      ].join(String.fromCharCode(10)),
      '2026-11-01T12:00:00Z',
      'MariBank Alerts <alerts@maribank.com.ph>',
    ),
  );
  bodies.set(
    'known-duplicate',
    message(
      'Successful Credit Card Transaction',
      [
        'Your MariCard Credit transaction was successful:',
        'Transaction Amount: PHP 123.45',
        'Transaction Time: 01 Nov 2026 12:34',
        'Merchant: Cafe',
        'Reference No: MARI-123456789',
      ].join('\n'),
      '2026-11-01T12:00:00Z',
      'MariBank Alerts <alerts@maribank.com.ph>',
    ),
  );
  bodies.set(
    'event-old',
    message(
      'Successful Debit Card Transaction',
      [
        'Your MariCard Debit transaction was successful:',
        'Transaction Amount: PHP 55.00',
        'Transaction Time: 31 Dec 2025 12:34',
        'Merchant: Cafe',
        'Reference No: OLD-123456789',
      ].join('\n'),
      '2026-11-01T12:00:00Z',
      'MariBank Alerts <alerts@maribank.com.ph>',
    ),
  );
  bodies.set(
    'unknown',
    message(
      'Receipt',
      'Unrecognized provider.\nAmount: PHP 120.50\nDate: 2026-11-02\nTransaction Type: expense\nAccount: 123456789012 Ref: REF1234567890 https://tracking.invalid',
    ),
  );
  bodies.set('otp', message('OTP security code', 'OTP 123456'));
  bodies.set('old', message('Old receipt', 'PHP 2.00', '2025-01-01T00:00:00Z'));
  bodies.set('html', {
    ...message('HTML receipt', ''),
    payload: {
      mimeType: 'text/html',
      headers: [{ name: 'Subject', value: 'HTML receipt' }],
      body: {
        data: Buffer.from('<p>Payment notice</p><img src="https://tracker.invalid">').toString(
          'base64url',
        ),
      },
    },
  });
  const provider: GmailProvider = {
    authorizationUrl(input) {
      attempt = input;
      return `https://accounts.google.com/o/oauth2/v2/auth?state=${input.state}`;
    },
    async exchange() {
      assert.ok(attempt);
      return {
        subject: identitySubject,
        nonce: attempt.nonce,
        refreshToken: 'fixture-refresh-only',
        scopes: [GMAIL_SCOPE],
      };
    },
    mailbox(token) {
      assert.equal(token, 'fixture-refresh-only');
      return {
        async labels() {
          if (fault) throw fault;
          return labelExists ? [{ id: 'Label_Prudelo', name: 'Prudelo' }] : [];
        },
        async list(label, after, page) {
          assert.equal(label, 'Label_Prudelo');
          assert.ok(after <= Date.parse('2026-01-01T00:00:00Z') / 1000);
          listCalls++;
          const index = page ? Number(page) : 0;
          return {
            ids: pages[index] ?? [],
            next: index + 1 < pages.length ? String(index + 1) : null,
          };
        },
        async get(id) {
          getCount++;
          if (fault) throw fault;
          const result = bodies.get(id);
          if (!result) throw new GmailFault('missing');
          return result;
        },
      };
    },
    async revoke() {},
  };
  const fixture = await createFixture({ provider, key }),
    { database, owner, other, owned, request } = fixture;
  const runtime: GmailRuntime = { database, provider, key };
  async function json(response: Response, status = 200) {
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  }
  async function drain() {
    for (let i = 0; i < 30; i++) if (!(await processSyncStep(runtime))) return;
    throw new Error('Sync did not finish');
  }
  try {
    await t.test(
      'separate Gmail consent validates session, subject, scope, and stores only encrypted refresh credentials',
      async () => {
        assert.equal(
          (await request('/gmail/connect', {}, 'POST', { 'X-CSRF-Token': 'bad' })).status,
          403,
        );
        const begin = await json(await request('/gmail/connect', {}));
        assert.match(begin.url, /accounts.google.com/);
        identitySubject = 'fixture-other';
        let callback = await request(`/gmail/callback?state=${attempt!.state}&code=fixture`);
        assert.ok(callback.headers.get('location')?.includes('wrong_account_or_scope'));
        assert.equal((await database.db.select().from(gmailConnections)).length, 0);
        identitySubject = 'fixture-owner';
        await json(await request('/gmail/connect', {}));
        callback = await request(`/gmail/callback?state=${attempt!.state}&code=fixture`);
        assert.ok(callback.headers.get('location')?.includes('connected=1'));
        const [row] = await database.db.select().from(gmailConnections);
        assert.ok(row?.encryptedRefreshToken);
        assert.ok(!row.encryptedRefreshToken.includes('fixture-refresh-only'));
        const status = await json(await request('/gmail/status'));
        assert.equal(status.status, 'connected');
        assert.ok(!JSON.stringify(status).includes('refresh'));
        assert.ok(
          (await request(`/gmail/callback?state=${attempt!.state}&code=fixture`)).headers
            .get('location')
            ?.includes('expired'),
        );
      },
    );
    await t.test(
      'labels are explicit; account references and read endpoints are owner-scoped',
      async () => {
        assert.equal(
          (await request('/gmail/settings', { labelId: 'INBOX', accountId: null }, 'PATCH')).status,
          400,
        );
        assert.equal(
          (
            await request(
              '/gmail/settings',
              { labelId: 'Label_Prudelo', accountId: owned[3]!.id },
              'PATCH',
            )
          ).status,
          404,
        );
        await saveSettings(runtime, owner.id, 'Label_Prudelo', null);
        const otherRuntime = { ...runtime };
        await connectMailbox(otherRuntime, other.id, 'fixture-refresh-only');
        await saveSettings(otherRuntime, other.id, 'Label_Prudelo', owned[3]!.id);
        const foreign = await startSync(otherRuntime, other.id, randomUUID());
        assert.equal((await request(`/sync-jobs/${foreign.id}`)).status, 404);
        await disconnect(otherRuntime, other.id);
      },
    );
    await t.test(
      'pagination, manual review, sensitive mail, pre-start events, deleted messages, and zero ledger effect',
      async () => {
        const id = randomUUID(),
          job = await startSync(runtime, owner.id, id);
        assert.equal((await startSync(runtime, owner.id, id)).id, job.id);
        await drain();
        const completed = await json(await request(`/sync-jobs/${job.id}`));
        assert.equal(completed.status, 'completed');
        assert.equal(completed.scanned, 8);
        assert.equal(completed.staged, 4);
        assert.equal(completed.skipped, 4);
        assert.equal(listCalls, 2);
        const imports = await json(await request('/gmail/imports'));
        assert.equal(imports.total, 8);
        const eventBeforeStart = imports.items.find(
          (row: { gmailMessageId: string }) => row.gmailMessageId === 'event-old',
        );
        assert.equal(eventBeforeStart.reason, 'event_before_start');
        assert.equal(eventBeforeStart.proposalId, null);
        const security = imports.items.find(
          (row: { reason: string }) => row.reason === 'sensitive_security_message',
        );
        assert.equal(security.excerpt, '');
        const imported = imports.items.find(
          (row: { gmailMessageId: string }) => row.gmailMessageId === 'unknown',
        );
        assert.doesNotMatch(imported.excerpt, /123456789012|REF1234567890|tracking.invalid/);
        const pending = await json(await request('/proposals'));
        assert.equal(pending.total, 4);
        const knownImport = imports.items.find(
          (row: { gmailMessageId: string }) => row.gmailMessageId === 'known',
        );
        const duplicateImport = imports.items.find(
          (row: { gmailMessageId: string }) => row.gmailMessageId === 'known-duplicate',
        );
        assert.ok(knownImport?.proposalId, 'Known MariBank email should stage a proposal.');
        assert.ok(duplicateImport?.proposalId, 'Matching MariBank email should stage a proposal.');
        const known = pending.items.find(
          (item: { id: string }) => item.id === knownImport.proposalId,
        );
        assert.ok(known, 'Known proposal should appear in Review by its source proposal ID.');
        assert.equal(known.action.draft.type, 'expense');
        assert.equal(known.action.draft.amountCentavos, 12345);
        assert.equal(known.action.draft.accountId, null);
        const duplicate = pending.items.find(
          (item: { id: string }) => item.id === duplicateImport.proposalId,
        );
        assert.ok(duplicate, 'Duplicate-reference proposal should appear in Review.');
        assert.ok(
          duplicate.warnings.some((warning: string) => warning.includes('same bank reference')),
          'Matching references should produce a Review warning.',
        );
        assert.equal((await database.db.select().from(transactions)).length, 0);
        const action = {
          ...duplicate.action,
          draft: { ...duplicate.action.draft, accountId: owned[0]!.id },
        };
        const edited = await json(
          await request(
            `/proposals/${duplicate.id}`,
            { expectedVersion: duplicate.version, action },
            'PATCH',
          ),
        );
        const approval = {
          expectedVersion: edited.version,
          clientRequestId: randomUUID(),
          acknowledgeWarnings: false,
        };
        assert.equal((await request(`/proposals/${duplicate.id}/approve`, approval)).status, 409);
        assert.equal(
          (
            await request(`/proposals/${duplicate.id}/approve`, {
              ...approval,
              acknowledgeWarnings: true,
            })
          ).status,
          200,
          'Acknowledging the matching-reference warning should allow approval.',
        );
        assert.equal(
          pending.items.find((item: { sourceLabel: string }) => item.sourceLabel === 'Receipt')
            ?.action.draft.amountCentavos,
          null,
        );
        assert.ok(pending.items[0].issues.length);
        assert.equal((await database.db.select().from(transactions)).length, 1);
        const reply = JSON.stringify({ type: 'expense', amount: '120.50', date: '2026-11-02' });
        runtime.ai = createAiRuntime(
          database,
          'test-key',
          'gpt-5.4-mini',
          5,
          0.75,
          4.5,
          async () =>
            new Response(
              JSON.stringify({
                id: 'resp_retry',
                object: 'response',
                created_at: 1,
                status: 'completed',
                model: 'gpt-5.4-mini',
                output: [
                  {
                    type: 'message',
                    id: 'msg_retry',
                    status: 'completed',
                    role: 'assistant',
                    content: [{ type: 'output_text', text: reply }],
                  },
                ],
                usage: { input_tokens: 40, output_tokens: 18, total_tokens: 58 },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
        );
        const retry = await retryAiImport(runtime, owner.id, imported.id);
        await processSyncStep(runtime);
        await drain();
        assert.equal((await json(await request(`/sync-jobs/${retry.id}`))).status, 'completed');
        const enriched = (await json(await request('/proposals'))).items.find(
          (item: { id: string }) => item.id === imported.proposalId,
        );
        assert.equal(enriched.id, imported.proposalId, 'retry updates the same proposal');
        assert.equal(enriched.version, 2);
        assert.equal(enriched.action.draft.amountCentavos, 12050);
        assert.equal(enriched.action.draft.effectiveDate, '2026-11-02');
        await json(
          await request(`/proposals/${imported.proposalId}/reject`, { expectedVersion: 2 }),
        );
        const fetched = getCount;
        await startSync(runtime, owner.id, randomUUID());
        await drain();
        assert.equal(getCount, fetched);
        assert.equal((await database.db.select().from(proposals)).length, 4);
        const [rejected] = await database.db
          .select()
          .from(proposals)
          .where(eq(proposals.id, imported.proposalId));
        assert.equal(rejected!.status, 'rejected');
      },
    );
    await t.test(
      'newly labeled older mail is found on a fresh scan and expired leases resume from a durable cursor',
      async () => {
        bodies.set(
          'late',
          message('Labeled later', 'A transaction notice', '2026-02-01T12:00:00Z'),
        );
        pages = [['unknown', 'late'], ['html']];
        const job = await startSync(runtime, owner.id, randomUUID());
        await processSyncStep(runtime);
        await database.db
          .update(syncJobs)
          .set({ status: 'running', leaseId: randomUUID(), leaseUntil: new Date(0) })
          .where(eq(syncJobs.id, job.id));
        await drain();
        const imports = await json(await request('/gmail/imports'));
        assert.ok(
          imports.items.some((row: { gmailMessageId: string }) => row.gmailMessageId === 'late'),
          JSON.stringify(await json(await request('/sync-jobs/' + job.id))),
        );
        assert.equal((await json(await request(`/sync-jobs/${job.id}`))).status, 'completed');
      },
    );
    await t.test(
      'transient failures are bounded, restart-safe, and explicitly resumable',
      async () => {
        fault = new GmailFault('retry'); // Create first, then fail retrieval on the next checkpoint.
        fault = undefined;
        pages = [['retry']];
        bodies.set('retry', message('Retry notice', 'Unknown format'));
        const job = await startSync(runtime, owner.id, randomUUID());
        await processSyncStep(runtime);
        fault = new GmailFault('retry');
        for (let i = 0; i < 3; i++) {
          await processSyncStep(runtime);
          await database.db
            .update(syncJobs)
            .set({ nextAttemptAt: new Date(0) })
            .where(eq(syncJobs.id, job.id));
        }
        assert.equal((await json(await request(`/sync-jobs/${job.id}`))).status, 'failed');
        fault = undefined;
        await resumeSync(runtime, owner.id, job.id);
        await drain();
        assert.equal((await json(await request(`/sync-jobs/${job.id}`))).status, 'completed');
      },
    );
    await t.test(
      'import checkpoint rollback cannot leave an orphan proposal; a bounded batch resumes',
      async () => {
        pages = [['atomic']];
        bodies.set('atomic', message('Atomic receipt', 'Unrecognized notice'));
        const job = await startSync(runtime, owner.id, randomUUID());
        await processSyncStep(runtime);
        const baseline = (await database.db.select().from(proposals)).length;
        await database.pool.query(
          "CREATE FUNCTION reject_import_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture'; END $$",
        );
        await database.pool.query(
          'CREATE TRIGGER reject_import BEFORE INSERT ON import_messages FOR EACH ROW EXECUTE FUNCTION reject_import_fixture()',
        );
        await processSyncStep(runtime);
        assert.equal((await database.db.select().from(proposals)).length, baseline);
        assert.ok(
          !(await json(await request('/gmail/imports'))).items.some(
            (item: { gmailMessageId: string }) => item.gmailMessageId === 'atomic',
          ),
        );
        await database.pool.query('DROP TRIGGER reject_import ON import_messages');
        await database.pool.query('DROP FUNCTION reject_import_fixture()');
        await database.db
          .update(syncJobs)
          .set({ nextAttemptAt: new Date(0), runScanned: 499 })
          .where(eq(syncJobs.id, job.id));
        await processSyncStep(runtime);
        assert.equal((await json(await request(`/sync-jobs/${job.id}`))).status, 'paused');
        assert.equal((await database.db.select().from(proposals)).length, baseline + 1);
        await resumeSync(runtime, owner.id, job.id);
        await drain();
        assert.equal((await json(await request(`/sync-jobs/${job.id}`))).status, 'completed');
      },
    );
    await t.test(
      'revoked access requires reconnect and preserves the connection identity for deduplication',
      async () => {
        pages = [['revoked']];
        bodies.set('revoked', message('Revoked access receipt', 'Unrecognized notice'));
        const [before] = await database.db
          .select()
          .from(gmailConnections)
          .where(eq(gmailConnections.userId, owner.id));
        const job = await startSync(runtime, owner.id, randomUUID());
        await processSyncStep(runtime);
        fault = new GmailFault('reconnect');
        await processSyncStep(runtime);
        assert.equal((await json(await request('/gmail/status'))).status, 'reconnect_required');
        fault = undefined;
        await connectMailbox(runtime, owner.id, 'fixture-refresh-only');
        const [after] = await database.db
          .select()
          .from(gmailConnections)
          .where(eq(gmailConnections.userId, owner.id));
        assert.equal(after!.id, before!.id);
        await startSync(runtime, owner.id, randomUUID());
        await drain();
        assert.equal((await json(await request(`/sync-jobs/${job.id}`))).status, 'failed');
      },
    );
    await t.test(
      'deleted labels never widen the mailbox scan and disconnect cancels work while preserving reviews',
      async () => {
        const count = (await database.db.select().from(proposals)).length;
        const job = await startSync(runtime, owner.id, randomUUID());
        labelExists = false;
        await processSyncStep(runtime);
        assert.equal(
          (await json(await request(`/sync-jobs/${job.id}`))).errorCode,
          'LABEL_MISSING',
        );
        labelExists = true;
        const active = await startSync(runtime, owner.id, randomUUID());
        await disconnect(runtime, owner.id);
        assert.equal((await json(await request(`/sync-jobs/${active.id}`))).status, 'cancelled');
        const [row] = await database.db
          .select()
          .from(gmailConnections)
          .where(eq(gmailConnections.userId, owner.id));
        assert.equal(row!.encryptedRefreshToken, null);
        assert.equal((await database.db.select().from(proposals)).length, count);
        assert.equal(
          (
            await database.db
              .select()
              .from(importMessages)
              .where(eq(importMessages.userId, other.id))
          ).length,
          0,
        );
        await assert.rejects(
          database.db.insert(importMessages).values({
            userId: other.id,
            connectionId: row!.id,
            gmailMessageId: 'forbidden',
            status: 'skipped',
            reason: 'fixture',
            parserVersion: 'test',
          }),
        );
      },
    );
  } finally {
    await fixture.close();
  }
});
