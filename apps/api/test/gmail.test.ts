import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { createFixture } from './fixture.js';
import type { GmailProvider, MailMessage } from '../src/modules/gmail/provider.js';
import { GmailFault, GMAIL_SCOPE } from '../src/modules/gmail/provider.js';
import type { OAuthAttempt } from '../src/modules/auth/google.js';
import { encryptToken, decryptToken } from '../src/modules/gmail/crypto.js';
import { normalizeMessage } from '../src/modules/gmail/normalize.js';
import { parseMail } from '../src/modules/gmail/parser.js';
import {
  connectMailbox,
  saveSettings,
  startSync,
  processSyncStep,
  disconnect,
  resumeSync,
} from '../src/modules/gmail/service.js';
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
  assert.equal(
    parseMail('Transaction receipt', 'Payment notice. Never share your OTP.').status,
    'manual_review',
  );
  const unknown = parseMail('Unrecognized receipt', 'PHP 99.00 paid yesterday');
  assert.equal(unknown.status, 'manual_review');
  assert.equal(unknown.draft?.amountCentavos, null);
  assert.equal(unknown.draft?.effectiveDate, null);
});

test('durable Gmail jobs stage only reviewed proposals and preserve deduplication across retries', async (t) => {
  let attempt: OAuthAttempt | undefined,
    identitySubject = 'fixture-owner',
    fault: GmailFault | undefined,
    labelExists = true;
  let pages: string[][] = [['unknown', 'otp', 'old', 'deleted'], ['html']],
    getCount = 0,
    listCalls = 0;
  const bodies = new Map<string, MailMessage>();
  function message(subject: string, text: string, date = '2026-11-01T12:00:00Z'): MailMessage {
    return {
      internalDate: String(Date.parse(date)),
      labelIds: ['Label_Prudelo'],
      payload: {
        mimeType: 'text/plain',
        headers: [{ name: 'Subject', value: subject }],
        body: { data: Buffer.from(text).toString('base64url') },
      },
    };
  }
  bodies.set(
    'unknown',
    message(
      'Receipt',
      'Unrecognized provider. Account: 123456789012 Ref: REF1234567890 PHP 120.50 https://tracking.invalid',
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
  const runtime = { database, provider, key };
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
        assert.equal(completed.scanned, 5);
        assert.equal(completed.staged, 2);
        assert.equal(completed.skipped, 3);
        assert.equal(listCalls, 2);
        const imports = await json(await request('/gmail/imports'));
        assert.equal(imports.total, 5);
        const security = imports.items.find(
          (row: { reason: string }) => row.reason === 'sensitive_security_message',
        );
        assert.equal(security.excerpt, '');
        const imported = imports.items.find(
          (row: { gmailMessageId: string }) => row.gmailMessageId === 'unknown',
        );
        assert.doesNotMatch(imported.excerpt, /123456789012|REF1234567890|tracking.invalid/);
        const pending = await json(await request('/proposals'));
        assert.equal(pending.total, 2);
        assert.equal(pending.items[0].action.draft.amountCentavos, null);
        assert.ok(pending.items[0].issues.length);
        assert.equal((await database.db.select().from(transactions)).length, 0);
        await json(
          await request(`/proposals/${imported.proposalId}/reject`, { expectedVersion: 1 }),
        );
        const fetched = getCount;
        await startSync(runtime, owner.id, randomUUID());
        await drain();
        assert.equal(getCount, fetched);
        assert.equal((await database.db.select().from(proposals)).length, 2);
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
    await t.test('import checkpoint rollback cannot leave an orphan proposal; a bounded batch resumes',async()=>{
      pages=[['atomic']];bodies.set('atomic',message('Atomic receipt','Unrecognized notice'));
      const job=await startSync(runtime,owner.id,randomUUID());await processSyncStep(runtime);
      const baseline=(await database.db.select().from(proposals)).length;
      await database.pool.query("CREATE FUNCTION reject_import_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture'; END $$");
      await database.pool.query('CREATE TRIGGER reject_import BEFORE INSERT ON import_messages FOR EACH ROW EXECUTE FUNCTION reject_import_fixture()');
      await processSyncStep(runtime);
      assert.equal((await database.db.select().from(proposals)).length,baseline);
      assert.ok(!(await json(await request('/gmail/imports'))).items.some((item:{gmailMessageId:string})=>item.gmailMessageId==='atomic'));
      await database.pool.query('DROP TRIGGER reject_import ON import_messages');await database.pool.query('DROP FUNCTION reject_import_fixture()');
      await database.db.update(syncJobs).set({nextAttemptAt:new Date(0),runScanned:499}).where(eq(syncJobs.id,job.id));
      await processSyncStep(runtime);assert.equal((await json(await request(`/sync-jobs/${job.id}`))).status,'paused');
      assert.equal((await database.db.select().from(proposals)).length,baseline+1);
      await resumeSync(runtime,owner.id,job.id);await drain();assert.equal((await json(await request(`/sync-jobs/${job.id}`))).status,'completed');
    });
    await t.test('revoked access requires reconnect and preserves the connection identity for deduplication',async()=>{
      pages=[['revoked']];bodies.set('revoked',message('Revoked access receipt','Unrecognized notice'));
      const [before]=await database.db.select().from(gmailConnections).where(eq(gmailConnections.userId,owner.id));
      const job=await startSync(runtime,owner.id,randomUUID());await processSyncStep(runtime);fault=new GmailFault('reconnect');await processSyncStep(runtime);
      assert.equal((await json(await request('/gmail/status'))).status,'reconnect_required');fault=undefined;
      await connectMailbox(runtime,owner.id,'fixture-refresh-only');
      const [after]=await database.db.select().from(gmailConnections).where(eq(gmailConnections.userId,owner.id));assert.equal(after!.id,before!.id);
      await startSync(runtime,owner.id,randomUUID());await drain();assert.equal((await json(await request(`/sync-jobs/${job.id}`))).status,'failed');
    });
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
