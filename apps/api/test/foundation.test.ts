import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import type { Server } from 'node:http';
import { Pool } from 'pg';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import {
  defaultImportStartDate,
  localDate,
  meResponseSchema,
  pesosToCentavos,
  setupSchema,
} from '@prudelo/contracts';
import { createApp } from '../src/app.js';
import { createDatabase } from '../src/db/client.js';
import { accounts, users } from '../src/db/schema.js';
import { createFoundationRuntime } from '../src/modules/auth/runtime.js';
import { createGoogleProvider } from '../src/modules/auth/google.js';
import type { GoogleProvider, OAuthAttempt } from '../src/modules/auth/google.js';
import { ownedAccount } from '../src/modules/auth/security.js';

test('centavos, local month boundaries, and setup validation', () => {
  assert.equal(pesosToCentavos('0.29'), 29);
  assert.equal(pesosToCentavos('-1200.05'), -120005);
  for (const invalid of ['1.001', '1e3', 'NaN', '', '90000000001.00'])
    assert.equal(pesosToCentavos(invalid), null);
  assert.equal(localDate('Asia/Manila', new Date('2026-01-31T17:00:00Z')), '2026-02-01');
  assert.equal(
    defaultImportStartDate('Asia/Manila', new Date('2026-01-31T17:00:00Z')),
    '2026-02-01',
  );
  const valid = {
    timezone: 'Asia/Manila',
    importStartDate: '2026-02-01',
    weeklyLimitCentavos: 300000,
    accounts: [{ name: 'BPI', type: 'asset', openingBalanceCentavos: 500000 }],
  };
  assert.equal(setupSchema.safeParse(valid).success, true);
  assert.equal(setupSchema.safeParse({ ...valid, timezone: 'Fake/Zone' }).success, false);
  assert.equal(setupSchema.safeParse({ ...valid, importStartDate: '2026-02-30' }).success, false);
  assert.equal(setupSchema.safeParse({ ...valid, userId: 'spoofed' }).success, false);
  assert.equal(
    setupSchema.safeParse({
      ...valid,
      accounts: [...valid.accounts, { ...valid.accounts[0], name: 'bpi' }],
    }).success,
    false,
  );
});

test('Phase 1 against PostgreSQL with a mocked Google exchange', async (t) => {
  const connection = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  assert.ok(connection, 'Set TEST_DATABASE_URL in .env and start PostgreSQL before npm test.');
  if (!process.env.TEST_DATABASE_URL)
    assert.ok(
      ['localhost', '127.0.0.1'].includes(new URL(connection).hostname),
      'Use an explicit TEST_DATABASE_URL for a non-local database.',
    );
  const testDatabase = `prudelo_test_${randomBytes(8).toString('hex')}`;
  assert.match(testDatabase, /^prudelo_test_[a-f0-9]{16}$/);
  const admin = new Pool({ connectionString: connection, connectionTimeoutMillis: 3000 });
  await admin.query(`CREATE DATABASE "${testDatabase}"`);
  const testUrl = new URL(connection);
  testUrl.pathname = `/${testDatabase}`;
  const database = createDatabase(testUrl.toString());
  const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));
  let attempt: OAuthAttempt | undefined;
  const generated = createGoogleProvider(
    'fixture-client',
    'fixture-secret',
    'http://localhost:3001/api/auth/google/callback',
  );
  const provider: GoogleProvider = {
    authorizationUrl(input) {
      attempt = input;
      return generated.authorizationUrl(input);
    },
    async exchange(code, verifier) {
      assert.ok(attempt);
      assert.equal(verifier, attempt.codeVerifier);
      return {
        subject:
          code === 'other'
            ? 'other-subject'
            : code === 'changed-subject'
              ? 'replacement-subject'
              : 'owner-subject',
        email: code === 'other' ? 'other@example.test' : 'owner@example.test',
        emailVerified: code !== 'unverified',
        displayName: 'Owner',
        nonce: code === 'wrong-nonce' ? 'invalid-nonce' : attempt.nonce,
      };
    },
  };
  const config = {
    webOrigin: 'http://localhost:5173',
    sessionSecret: randomBytes(48).toString('hex'),
    secureCookies: false,
    ownerEmail: 'owner@example.test',
  };
  const runtime = createFoundationRuntime(database, config, provider);
  let server: Server | undefined;
  let secondRuntime: ReturnType<typeof createFoundationRuntime> | undefined;
  let base = '';
  let cookie = '';
  let csrf = '';
  let ownerId = '';
  async function start() {
    server = createApp(runtime).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    base = `http://127.0.0.1:${address.port}`;
  }
  async function request(path: string, init: RequestInit = {}, jar = cookie) {
    const response = await fetch(base + path, {
      ...init,
      redirect: 'manual',
      headers: { ...(jar ? { Cookie: jar } : {}), ...init.headers },
    });
    return response;
  }
  function applyCookie(response: Response) {
    const line = response.headers.getSetCookie().find((item) => item.startsWith('prudelo.sid='));
    if (line) cookie = line.split(';')[0]!;
  }
  async function login(code = 'owner') {
    const begin = await request('/api/auth/google');
    assert.equal(begin.status, 302);
    applyCookie(begin);
    const before = cookie;
    const url = new URL(begin.headers.get('location')!);
    assert.equal(url.searchParams.get('scope'), 'openid email profile');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(url.searchParams.get('nonce'));
    assert.ok(url.searchParams.get('code_challenge'));
    const callback = await request(
      `/api/auth/google/callback?state=${url.searchParams.get('state')}&code=${code}`,
    );
    applyCookie(callback);
    return { callback, before };
  }
  const post = (body: unknown, token = csrf, origin = config.webOrigin): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token, Origin: origin },
    body: JSON.stringify(body),
  });
  const setup = {
    timezone: 'Asia/Manila',
    importStartDate: '2026-01-01',
    weeklyLimitCentavos: 300000,
    accounts: [
      { name: 'BPI', type: 'asset', openingBalanceCentavos: 500000 },
      { name: 'Atome', type: 'liability', openingBalanceCentavos: -80000 },
    ],
  };
  try {
    await t.test('migrations apply twice safely to an empty isolated database', async () => {
      await migrate(database.db, { migrationsFolder });
      await migrate(database.db, { migrationsFolder });
      await start();
      assert.equal((await request('/api/ready')).status, 200);
    });
    await t.test('anonymous access is rejected without creating financial data', async () => {
      const response = await request('/api/me');
      const me = meResponseSchema.parse(await response.json());
      assert.equal(me.authenticated, false);
      assert.equal(response.headers.getSetCookie().length, 0);
      assert.equal((await request('/api/setup', post(setup))).status, 401);
      assert.equal((await database.db.select().from(accounts)).length, 0);
    });
    await t.test('state, nonce, verified email and owner allowlist are enforced', async () => {
      await request('/api/auth/google').then(applyCookie);
      const invalid = await request('/api/auth/google/callback?state=wrong&code=owner');
      assert.equal(invalid.status, 302);
      assert.equal(
        invalid.headers.get('location'),
        config.webOrigin + '/login?error=sign_in_expired',
      );
      for (const code of ['other', 'unverified', 'wrong-nonce']) {
        const { callback } = await login(code);
        assert.equal(callback.status, 302);
        assert.ok(callback.headers.get('location')?.includes('/login?error='));
        assert.equal((await database.db.select().from(users)).length, 0);
      }
    });
    await t.test('expired sign-in attempts cannot create a user', async () => {
      await request('/api/auth/google').then(applyCookie);
      assert.ok(attempt);
      await database.pool.query(
        "UPDATE sessions SET sess = jsonb_set(sess::jsonb, '{oauth,expiresAt}', '0')::json WHERE sess::jsonb->'oauth'->>'state' = $1",
        [attempt.state],
      );
      assert.equal(
        (await request(`/api/auth/google/callback?state=${attempt.state}&code=owner`)).headers.get(
          'location',
        ),
        config.webOrigin + '/login?error=sign_in_expired',
      );
      assert.equal((await database.db.select().from(users)).length, 0);
    });
    await t.test(
      'owner login rotates the cookie, strips the OAuth attempt, and prevents replay',
      async () => {
        const { callback, before } = await login();
        assert.equal(callback.headers.get('location'), config.webOrigin + '/budget');
        assert.notEqual(cookie, before);
        assert.match(callback.headers.getSetCookie().join(';'), /HttpOnly/);
        assert.match(callback.headers.getSetCookie().join(';'), /SameSite=Lax/);
        const me = meResponseSchema.parse(await (await request('/api/me')).json());
        assert.equal(me.authenticated, true);
        ownerId = me.user!.id;
        csrf = me.csrfToken!;
        assert.equal((await (await request('/api/me', {}, before)).json()).authenticated, false);
        assert.equal(
          (
            await request(`/api/auth/google/callback?state=${attempt!.state}&code=owner`)
          ).headers.get('location'),
          config.webOrigin + '/login?error=sign_in_expired',
        );
        const stored = await database.pool.query(
          "SELECT sess FROM sessions WHERE sess::jsonb->>'userId' = $1",
          [ownerId],
        );
        assert.ok(stored.rows.length);
        assert.equal(stored.rows[0].sess.oauth, undefined);
        assert.equal(stored.rows[0].sess.access_token, undefined);
      },
    );
    await t.test('CSRF, spoofed ownership, dates, and precision are validated', async () => {
      assert.equal((await request('/api/setup', post(setup, 'wrong'))).status, 403);
      assert.equal(
        (await request('/api/setup', post(setup, csrf, 'https://evil.example'))).status,
        403,
      );
      for (const input of [
        { ...setup, userId: 'spoofed' },
        { ...setup, importStartDate: '2099-01-01' },
        { ...setup, timezone: 'Fake/Zone' },
        { ...setup, weeklyLimitCentavos: 0.5 },
      ]) {
        assert.equal((await request('/api/setup', post(input))).status, 400);
      }
      assert.equal((await database.db.select().from(accounts)).length, 0);
    });
    await t.test('concurrent setup commits once and persists account ownership', async () => {
      const results = await Promise.all([
        request('/api/setup', post(setup)),
        request('/api/setup', post(setup)),
      ]);
      assert.deepEqual(results.map((result) => result.status).sort(), [201, 409]);
      const me = meResponseSchema.parse(await (await request('/api/me')).json());
      assert.equal(me.user?.setupCompleted, true);
      assert.equal(me.user?.timezone, 'Asia/Manila');
      assert.equal(me.accounts.length, 2);
      assert.equal(
        me.accounts.find((account) => account.name === 'Atome')?.openingBalanceCentavos,
        -80000,
      );
      const owned = await database.db.select().from(accounts);
      assert.ok(owned.every((account) => account.userId === ownerId));
    });
    await t.test('a new application instance can restore the PostgreSQL session', async () => {
      secondRuntime = createFoundationRuntime(createDatabase(testUrl.toString()), config, provider);
      const secondServer = createApp(secondRuntime).listen(0, '127.0.0.1');
      await once(secondServer, 'listening');
      try {
        const address = secondServer.address();
        assert.ok(address && typeof address !== 'string');
        const me = await (
          await fetch(`http://127.0.0.1:${address.port}/api/me`, { headers: { Cookie: cookie } })
        ).json();
        assert.equal(me.authenticated, true);
        assert.equal(me.accounts.length, 2);
      } finally {
        await new Promise<void>((resolve) => secondServer.close(() => resolve()));
      }
    });
    await t.test('expired PostgreSQL sessions require a new sign-in', async () => {
      await database.pool.query(
        "UPDATE sessions SET expire = NOW() - interval '1 minute' WHERE sess::jsonb->>'userId' = $1",
        [ownerId],
      );
      assert.equal((await (await request('/api/me')).json()).authenticated, false);
      await login();
      const me = meResponseSchema.parse(await (await request('/api/me')).json());
      assert.equal(me.authenticated, true);
      csrf = me.csrfToken!;
    });
    await t.test('owner queries cannot read another user’s account', async () => {
      const [other] = await database.db
        .insert(users)
        .values({
          googleSubject: 'fixture-other-owner',
          email: 'fixture@example.test',
          displayName: 'Fixture',
        })
        .returning();
      const [account] = await database.db
        .insert(accounts)
        .values({
          userId: other!.id,
          name: 'Private fixture',
          type: 'asset',
          openingBalanceCentavos: 123,
          openingDate: '2026-01-01',
        })
        .returning();
      assert.deepEqual(await ownedAccount(database, ownerId, account!.id), []);
      const me = meResponseSchema.parse(await (await request('/api/me')).json());
      assert.equal(me.accounts.length, 2);
    });
    await t.test('logout requires CSRF and invalidates the server-side session', async () => {
      assert.equal((await request('/api/logout', post({}, 'wrong'))).status, 403);
      const response = await request('/api/logout', post({}));
      assert.equal(response.status, 204);
      assert.equal((await (await request('/api/me')).json()).authenticated, false);
    });
    await t.test(
      'readiness requires the AI usage table and durable Gmail retry column',
      async () => {
        await database.pool.query('ALTER TABLE sync_jobs DROP COLUMN retry_import_id');
        assert.equal((await request('/api/ready')).status, 503);
        await database.pool.query('ALTER TABLE sync_jobs ADD COLUMN retry_import_id uuid');
        await database.pool.query('DROP TABLE ai_usage');
        assert.equal((await request('/api/ready')).status, 503);
      },
    );
    await t.test('a different Google subject cannot replace the bootstrapped owner', async () => {
      const result = await login('changed-subject');
      assert.match(result.callback.headers.get('location')!, /owner_not_allowed/);
      assert.equal((await (await request('/api/me')).json()).authenticated, false);
    });
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await secondRuntime?.close();
    await runtime.close();
    await admin.query(`DROP DATABASE "${testDatabase}"`);
    await admin.end();
  }
});
