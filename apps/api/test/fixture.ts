import { randomBytes, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDatabase } from '../src/db/client.js';
import { createApp } from '../src/app.js';
import { createFoundationRuntime } from '../src/modules/auth/runtime.js';
import { users, accounts, sessions } from '../src/db/schema.js';
import { seedCategories } from '../src/modules/transactions/service.js';
import type { GmailProvider } from '../src/modules/gmail/provider.js';
import type { AiRuntime } from '../src/modules/ai/gateway.js';
import type { Database } from '../src/db/client.js';

export async function createFixture(
  gmail?: { provider: GmailProvider; key: string },
  makeAi?: (database: Database) => AiRuntime,
) {
  const connection = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (
    !connection ||
    (!process.env.TEST_DATABASE_URL &&
      !['localhost', '127.0.0.1'].includes(new URL(connection).hostname))
  )
    throw new Error('Configure local PostgreSQL or an explicit TEST_DATABASE_URL.');
  const name = `prudelo_test_${randomBytes(8).toString('hex')}`;
  if (!/^prudelo_test_[a-f0-9]{16}$/.test(name))
    throw new Error('Invalid disposable database name.');
  const admin = new Pool({ connectionString: connection });
  await admin.query(`CREATE DATABASE "${name}"`);
  const url = new URL(connection);
  url.pathname = `/${name}`;
  const database = createDatabase(url.toString());
  const secret = randomBytes(48).toString('hex'),
    csrf = randomBytes(32).toString('hex'),
    sid = randomBytes(32).toString('hex');
  const runtime = createFoundationRuntime(database, {
    webOrigin: 'http://localhost:5173',
    sessionSecret: secret,
    secureCookies: false,
  });
  if (gmail) runtime.gmail = { database, ...gmail };
  if (makeAi) runtime.ai = makeAi(database);
  try {
    await migrate(database.db, {
      migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)),
    });
    const inserted = await database.db
      .insert(users)
      .values(
        ['owner', 'other'].map((who) => ({
          googleSubject: `fixture-${who}`,
          email: `${who}@example.test`,
          displayName: who,
          timezone: 'Asia/Manila',
          importStartDate: '2026-01-01',
          weeklyLimitCentavos: 300000,
          setupCompletedAt: new Date(),
        })),
      )
      .returning();
    const owner = inserted[0]!,
      other = inserted[1]!;
    const owned = await database.db
      .insert(accounts)
      .values([
        {
          userId: owner.id,
          name: 'BPI',
          type: 'asset',
          openingBalanceCentavos: 1000000,
          openingDate: '2026-01-01',
        },
        {
          userId: owner.id,
          name: 'GCash',
          type: 'asset',
          openingBalanceCentavos: 200000,
          openingDate: '2026-01-01',
        },
        {
          userId: owner.id,
          name: 'Atome',
          type: 'liability',
          openingBalanceCentavos: -100000,
          openingDate: '2026-01-01',
        },
        {
          userId: other.id,
          name: 'Private account',
          type: 'asset',
          openingBalanceCentavos: 1000000,
          openingDate: '2026-01-01',
        },
      ])
      .returning();
    await database.db.transaction(async (tx) => {
      await seedCategories(tx, owner.id);
      await seedCategories(tx, other.id);
    });
    await database.db.insert(sessions).values({
      sid,
      expire: new Date(Date.now() + 600000),
      sess: {
        cookie: {
          originalMaxAge: 600000,
          expires: new Date(Date.now() + 600000).toISOString(),
          httpOnly: true,
          path: '/',
          sameSite: 'lax',
        },
        userId: owner.id,
        csrfToken: csrf,
      },
    });
    const signature = createHmac('sha256', secret).update(sid).digest('base64').replace(/=+$/, '');
    const cookie = `prudelo.sid=${encodeURIComponent(`s:${sid}.${signature}`)}`;
    const server = createApp(runtime).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No test server address.');
    const base = `http://127.0.0.1:${address.port}`;
    return {
      database,
      owner,
      other,
      owned,
      csrf,
      request: (
        path: string,
        body?: unknown,
        method = 'POST',
        headers: Record<string, string> = {},
      ) =>
        fetch(`${base}/api${path}`, {
          redirect: 'manual',
          method: body === undefined ? 'GET' : method,
          headers: {
            Cookie: cookie,
            Origin: 'http://localhost:5173',
            'X-CSRF-Token': csrf,
            'Content-Type': 'application/json',
            ...headers,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      close: async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await runtime.close();
        await admin.query(`DROP DATABASE "${name}"`);
        await admin.end();
      },
    };
  } catch (error) {
    await runtime.close();
    await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
    throw error;
  }
}
