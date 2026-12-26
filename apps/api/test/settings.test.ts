import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import {
  aiUsage,
  chatTurns,
  gmailConnections,
  importMessages,
  proposals,
} from '../src/db/schema.js';
import { createFixture } from './fixture.js';
import type { GmailProvider } from '../src/modules/gmail/provider.js';
import { encryptToken } from '../src/modules/gmail/crypto.js';
import { evictMailbox, mailbox } from '../src/modules/gmail/service.js';

test('settings are authenticated and CSRF protected, and retention clears only expired content', async (t) => {
  const fixture = await createFixture();
  t.after(() => fixture.close());
  assert.equal((await fixture.request('/settings', undefined, 'GET', { Cookie: '' })).status, 401);
  assert.equal(
    (
      await fixture.request(
        '/settings',
        { chatRetentionDays: 30, excerptRetentionDays: null },
        'PATCH',
        { 'X-CSRF-Token': 'bad' },
      )
    ).status,
    403,
  );
  const expiredRequestId = randomUUID();
  const expiredText = 'old conversation';
  await fixture.database.db.insert(chatTurns).values({
    userId: fixture.owner.id,
    clientRequestId: expiredRequestId,
    requestHash: createHash('sha256').update(expiredText).digest('hex'),
    userText: expiredText,
    assistantText: 'old reply',
    createdAt: new Date(Date.now() - 40 * 86400000),
  });
  const userId = fixture.owner.id;
  const connectionId = randomUUID();
  await fixture.database.db.insert(gmailConnections).values({ id: connectionId, userId });
  const emailSamples = [
    { messageId: 'old-message', createdAt: new Date(Date.now() - 100 * 86400000), expected: '' },
    { messageId: 'recent-message', createdAt: new Date(), expected: 'Receipt excerpt' },
  ];
  const linkedProposals = emailSamples.map(({ messageId, createdAt }) => ({
    id: randomUUID(),
    userId,
    origin: 'email',
    sourceLabel: messageId,
    sourceExcerpt: 'Receipt excerpt',
    action: { kind: 'transaction.create', draft: {} },
    clientRequestId: randomUUID(),
    requestHash: 'fixture',
    createdAt,
  }));
  await fixture.database.db.insert(proposals).values(linkedProposals);
  await fixture.database.db.insert(importMessages).values(
    linkedProposals.map(({ id, sourceLabel, createdAt }) => ({
      userId,
      connectionId,
      gmailMessageId: sourceLabel,
      status: 'manual_review',
      reason: 'unsupported_format',
      parserVersion: 'fixture',
      excerpt: 'Receipt excerpt',
      proposalId: id,
      referenceHash: `reference-${sourceLabel}`,
      createdAt,
    })),
  );
  const saved = await fixture.request(
    '/settings',
    { chatRetentionDays: 30, excerptRetentionDays: 90 },
    'PATCH',
  );
  assert.equal(saved.status, 200);
  assert.equal((await fixture.database.db.select().from(chatTurns)).length, 0);
  const retainedImports = await fixture.database.db.select().from(importMessages);
  const retainedProposals = await fixture.database.db.select().from(proposals);
  for (const { messageId, expected } of emailSamples) {
    const entry = retainedImports.find((row) => row.gmailMessageId === messageId);
    assert.ok(entry);
    assert.equal(entry.excerpt, expected);
    assert.equal(entry.referenceHash, `reference-${messageId}`);
    assert.equal(
      retainedProposals.find((row) => row.id === entry.proposalId)?.sourceExcerpt,
      expected,
    );
  }
  assert.equal(
    (
      await fixture.request('/chat/messages', {
        clientRequestId: expiredRequestId,
        text: expiredText,
      })
    ).status,
    410,
  );
  assert.deepEqual(await (await fixture.request('/settings', undefined, 'GET')).json(), {
    chatRetentionDays: 30,
    excerptRetentionDays: 90,
  });
});

test('workspace deletion scrubs financial data, rotates owner identity, and preserves shared AI usage', async (t) => {
  let mailboxCreations = 0;
  const key = 'e'.repeat(64);
  const provider: GmailProvider = {
    authorizationUrl: () => 'https://example.test',
    exchange: async () => ({
      subject: 'fixture-owner',
      nonce: 'nonce',
      refreshToken: 'token',
      scopes: [],
    }),
    revoke: async () => {},
    mailbox: () => {
      mailboxCreations++;
      return {
        labels: async () => [],
        list: async () => ({ ids: [], next: null }),
        get: async () => ({}),
      };
    },
  };
  const fixture = await createFixture({ provider, key });
  t.after(() => fixture.close());
  const beforeId = fixture.owner.id;
  const connectionId = randomUUID();
  const [gmail] = await fixture.database.db
    .insert(gmailConnections)
    .values({
      id: connectionId,
      userId: beforeId,
      status: 'connected',
      encryptedRefreshToken: encryptToken('fixture-token', key, `${beforeId}:${connectionId}`),
    })
    .returning();
  const gmailRuntime = { database: fixture.database, provider, key };
  mailbox(gmailRuntime, gmail!);
  assert.equal(mailboxCreations, 1);
  await fixture.database.db.insert(aiUsage).values({
    requestId: randomUUID(),
    userId: beforeId,
    purpose: 'chat',
    model: 'fixture',
    month: '2026-12-01',
    reservedMicros: 100,
    actualMicros: 40,
    inputTokens: 10,
    outputTokens: 4,
    status: 'settled',
  });
  await fixture.database.db.insert(chatTurns).values({
    userId: beforeId,
    clientRequestId: randomUUID(),
    requestHash: 'a'.repeat(64),
    userText: 'hello',
    assistantText: 'hi',
  });
  assert.equal(
    (await fixture.request('/settings/workspace', { confirmation: 'wrong' }, 'DELETE')).status,
    400,
  );
  const response = await fixture.request(
    '/settings/workspace',
    { confirmation: 'DELETE WORKSPACE' },
    'DELETE',
  );
  assert.equal(response.status, 204);
  const users = await fixture.database.pool.query(
    'SELECT id, google_subject, setup_completed_at FROM users',
  );
  assert.equal(users.rows.length, 2);
  const owner = users.rows.find((row) => row.google_subject === 'fixture-owner');
  assert.ok(owner);
  assert.notEqual(owner.id, beforeId);
  assert.equal(owner.setup_completed_at, null);
  mailbox(gmailRuntime, gmail!);
  assert.equal(mailboxCreations, 2, 'workspace reset evicts the decrypted mailbox cache');
  evictMailbox(gmail!.id);
  assert.equal((await fixture.database.db.select().from(aiUsage)).length, 1);
  assert.equal((await fixture.database.db.select().from(chatTurns)).length, 0);
  assert.equal(
    (
      await fixture.database.pool.query("SELECT sid FROM sessions WHERE sess->>'userId' = $1", [
        beforeId,
      ])
    ).rows.length,
    0,
  );
  assert.equal(
    (await fixture.database.pool.query('SELECT id FROM accounts WHERE user_id = $1', [owner.id]))
      .rows.length,
    0,
  );
  assert.equal((await fixture.request('/settings', undefined, 'GET')).status, 401);
});

test('deliberate chat deletion keeps an idempotency tombstone', async (t) => {
  const fixture = await createFixture();
  t.after(() => fixture.close());
  const text = 'already handled';
  const clientRequestId = randomUUID();
  await fixture.database.db.insert(chatTurns).values({
    userId: fixture.owner.id,
    clientRequestId,
    requestHash: createHash('sha256').update(text).digest('hex'),
    userText: text,
    assistantText: 'saved response',
  });
  assert.equal((await fixture.request('/settings/chat', {}, 'DELETE')).status, 204);
  assert.equal((await fixture.request('/chat/messages', { clientRequestId, text })).status, 410);
});

test('workspace export is downloadable, owner-scoped, and excludes authentication material', async (t) => {
  const fixture = await createFixture();
  t.after(() => fixture.close());
  const response = await fixture.request('/settings/export', undefined, 'GET');
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get('content-disposition') ?? '',
    /attachment; filename="prudelo-export-/,
  );
  const body = await response.json();
  assert.equal(body.format, 'prudelo-export');
  assert.equal(body.version, 1);
  assert.equal(body.data.accounts.length, 3);
  assert.equal(body.data.owner.email, 'owner@example.test');
  assert.equal(JSON.stringify(body).includes('googleSubject'), false);
  assert.equal(JSON.stringify(body).includes('encryptedRefreshToken'), false);
  assert.equal(
    (await fixture.request('/settings/export', undefined, 'GET', { Cookie: '' })).status,
    401,
  );
});
