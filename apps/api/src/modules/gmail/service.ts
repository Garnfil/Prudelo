import { createHmac, randomUUID } from 'node:crypto';
import { and, eq, sql, desc, inArray } from 'drizzle-orm';
import { localDate } from '@prudelo/contracts';
import type { Database } from '../../db/client.js';
import { gmailConnections, syncJobs, importMessages, users, accounts } from '../../db/schema.js';
import { ownerLock } from '../transactions/service.js';
import type { Tx } from '../transactions/service.js';
import { stageProposalInTx } from '../proposals/service.js';
import { AppError } from '../../lib/errors.js';
import { encryptToken, decryptToken } from './crypto.js';
import type { GmailProvider, Mailbox } from './provider.js';
import { mailFault } from './provider.js';
import { normalizeMessage, minimize } from './normalize.js';
import { parseMail, PARSER_VERSION } from './parser.js';

export type GmailRuntime = { database: Database; provider: GmailProvider; key: string };
type Connection = typeof gmailConnections.$inferSelect;
type Job = typeof syncJobs.$inferSelect;
export async function connection(database: Database, userId: string) {
  return (
    await database.db.select().from(gmailConnections).where(eq(gmailConnections.userId, userId))
  )[0];
}
export const publicJob = (job: Job) => ({
  id: job.id,
  status: job.status,
  scanned: job.scanned,
  staged: job.staged,
  skipped: job.skipped,
  failed: job.failed,
  errorCode: job.errorCode,
  createdAt: job.createdAt.toISOString(),
});
export async function gmailStatus(database: Database, userId: string, available: boolean) {
  const row = await connection(database, userId);
  const [job] = await database.db
    .select()
    .from(syncJobs)
    .where(eq(syncJobs.userId, userId))
    .orderBy(desc(syncJobs.createdAt), syncJobs.id)
    .limit(1);
  return {
    available,
    status: row?.status ?? 'disconnected',
    labelId: row?.labelId ?? null,
    labelName: row?.labelName ?? null,
    accountId: row?.accountId ?? null,
    job: job ? publicJob(job) : null,
  };
}
async function cancelJobs(tx: Tx, userId: string) {
  await tx
    .update(syncJobs)
    .set({ status: 'cancelled', leaseId: null, leaseUntil: null, updatedAt: new Date() })
    .where(
      and(eq(syncJobs.userId, userId), inArray(syncJobs.status, ['queued', 'running', 'paused'])),
    );
}
export async function connectMailbox(
  runtime: GmailRuntime,
  userId: string,
  refreshToken: string,
  expectedGeneration?: number,
) {
  return runtime.database.db.transaction(async (tx) => {
    await ownerLock(tx, userId);
    const [before] = await tx
      .select()
      .from(gmailConnections)
      .where(eq(gmailConnections.userId, userId));
    if (expectedGeneration !== undefined && (before?.generation ?? 0) !== expectedGeneration)
      throw new AppError(
        409,
        'GMAIL_CHANGED',
        'Gmail connection changed. Start authorization again.',
      );
    const id = before?.id ?? randomUUID();
    const encrypted = encryptToken(refreshToken, runtime.key, `${userId}:${id}`);
    await cancelJobs(tx, userId);
    if (before)
      await tx
        .update(gmailConnections)
        .set({
          encryptedRefreshToken: encrypted,
          status: 'connected',
          generation: before.generation + 1,
          connectedAt: new Date(),
        })
        .where(eq(gmailConnections.id, id));
    else
      await tx.insert(gmailConnections).values({
        id,
        userId,
        encryptedRefreshToken: encrypted,
        status: 'connected',
        connectedAt: new Date(),
      });
  });
}
const cache = new Map<string, { generation: number; mailbox: Mailbox }>();
export function mailbox(runtime: GmailRuntime, row: Connection) {
  if (row.status !== 'connected' || !row.encryptedRefreshToken)
    throw new AppError(409, 'GMAIL_RECONNECT', 'Reconnect Gmail to continue.');
  const existing = cache.get(row.id);
  if (existing?.generation === row.generation) return existing.mailbox;
  let token: string;
  try {
    token = decryptToken(row.encryptedRefreshToken, runtime.key, `${row.userId}:${row.id}`);
  } catch {
    throw new AppError(
      503,
      'GMAIL_KEY_CHANGED',
      'Gmail credentials cannot be decrypted. Restore the encryption key or reconnect.',
    );
  }
  const value = runtime.provider.mailbox(token);
  cache.set(row.id, { generation: row.generation, mailbox: value });
  return value;
}
export async function labels(runtime: GmailRuntime, userId: string) {
  const row = await connection(runtime.database, userId);
  if (!row) throw new AppError(409, 'GMAIL_RECONNECT', 'Connect Gmail first.');
  try {
    return await mailbox(runtime, row).labels();
  } catch (error) {
    if (error instanceof AppError) throw error;
    const fault = mailFault(error);
    if (fault.kind === 'reconnect') await markReconnect(runtime, row);
    throw new AppError(
      409,
      'GMAIL_UNAVAILABLE',
      fault.kind === 'reconnect'
        ? 'Gmail access expired. Reconnect to continue.'
        : 'Could not load Gmail labels. Check Gmail API setup and retry.',
    );
  }
}
async function markReconnect(runtime: GmailRuntime, row: Connection) {
  await runtime.database.db
    .update(gmailConnections)
    .set({ status: 'reconnect_required' })
    .where(and(eq(gmailConnections.id, row.id), eq(gmailConnections.generation, row.generation)));
  cache.delete(row.id);
}
export async function saveSettings(
  runtime: GmailRuntime,
  userId: string,
  labelId: string,
  accountId: string | null,
) {
  const selected = (await labels(runtime, userId)).find((label) => label.id === labelId);
  if (!selected) throw new AppError(400, 'LABEL_NOT_FOUND', 'Choose a user-created Gmail label.');
  await runtime.database.db.transaction(async (tx) => {
    await ownerLock(tx, userId);
    if (accountId) {
      const [owned] = await tx
        .select()
        .from(accounts)
        .where(and(eq(accounts.userId, userId), eq(accounts.id, accountId)));
      if (!owned) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
    }
    const [row] = await tx
      .select()
      .from(gmailConnections)
      .where(eq(gmailConnections.userId, userId));
    if (!row || row.status !== 'connected')
      throw new AppError(409, 'GMAIL_RECONNECT', 'Reconnect Gmail first.');
    await cancelJobs(tx, userId);
    await tx
      .update(gmailConnections)
      .set({
        labelId: selected.id,
        labelName: selected.name,
        accountId,
        generation: row.generation + 1,
      })
      .where(eq(gmailConnections.id, row.id));
  });
}
export async function disconnect(runtime: GmailRuntime, userId: string) {
  const row = await connection(runtime.database, userId);
  let token: string | undefined;
  if (row?.encryptedRefreshToken) {
    try {
      token = decryptToken(row.encryptedRefreshToken, runtime.key, `${userId}:${row.id}`);
    } catch {
      /* Local credential removal still works after key loss. */
    }
  }
  await runtime.database.db.transaction(async (tx) => {
    await ownerLock(tx, userId);
    await cancelJobs(tx, userId);
    if (row)
      await tx
        .update(gmailConnections)
        .set({
          status: 'disconnected',
          encryptedRefreshToken: null,
          generation: sql`${gmailConnections.generation}+1`,
        })
        .where(and(eq(gmailConnections.userId, userId), eq(gmailConnections.id, row.id)));
    else
      await tx
        .insert(gmailConnections)
        .values({ userId, status: 'disconnected' })
        .onConflictDoNothing();
  });
  if (row) cache.delete(row.id);
  let revoked = true;
  if (token) {
    try {
      await runtime.provider.revoke(token);
    } catch {
      revoked = false;
    }
  }
  return { revoked };
}
export async function startSync(runtime: GmailRuntime, userId: string, clientRequestId: string) {
  // Validate label existence before creating work; do not silently widen the scan.
  const row = await connection(runtime.database, userId);
  if (!row?.labelId)
    throw new AppError(409, 'LABEL_REQUIRED', 'Select a Prudelo Gmail label first.');
  if (!(await labels(runtime, userId)).some((label) => label.id === row.labelId))
    throw new AppError(
      409,
      'LABEL_MISSING',
      'The selected Gmail label was removed. Choose it again.',
    );
  return runtime.database.db.transaction(async (tx) => {
    await ownerLock(tx, userId);
    const [existing] = await tx
      .select()
      .from(syncJobs)
      .where(and(eq(syncJobs.userId, userId), eq(syncJobs.clientRequestId, clientRequestId)));
    if (existing) return publicJob(existing);
    const [current] = await tx
      .select()
      .from(gmailConnections)
      .where(eq(gmailConnections.userId, userId));
    if (!current || current.generation !== row.generation || current.status !== 'connected')
      throw new AppError(409, 'GMAIL_CHANGED', 'Gmail settings changed. Retry sync.');
    const [active] = await tx
      .select()
      .from(syncJobs)
      .where(
        and(eq(syncJobs.userId, userId), inArray(syncJobs.status, ['queued', 'running', 'paused'])),
      );
    if (active) return publicJob(active);
    const [user] = await tx.select().from(users).where(eq(users.id, userId));
    if (!user?.setupCompletedAt || !user.importStartDate)
      throw new AppError(409, 'SETUP_REQUIRED', 'Complete account setup first.');
    const [job] = await tx
      .insert(syncJobs)
      .values({
        userId,
        connectionId: row.id,
        generation: row.generation,
        clientRequestId,
        startDate: user.importStartDate,
        timezone: user.timezone,
      })
      .returning();
    return publicJob(job!);
  });
}
export async function resumeSync(runtime: GmailRuntime, userId: string, id: string) {
  return runtime.database.db.transaction(async (tx) => {
    await ownerLock(tx, userId);
    const [job] = await tx
      .select()
      .from(syncJobs)
      .where(and(eq(syncJobs.userId, userId), eq(syncJobs.id, id)));
    if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Sync job not found.');
    const [row] = await tx
      .select()
      .from(gmailConnections)
      .where(eq(gmailConnections.userId, userId));
    if (!row || row.generation !== job.generation || row.status !== 'connected')
      throw new AppError(
        409,
        'GMAIL_CHANGED',
        'Start a new sync after reconnecting or changing settings.',
      );
    if (!['paused', 'failed'].includes(job.status)) return publicJob(job);
    const [active] = await tx
      .select()
      .from(syncJobs)
      .where(
        and(eq(syncJobs.userId, userId), inArray(syncJobs.status, ['queued', 'running', 'paused'])),
      );
    if (active && active.id !== id)
      throw new AppError(409, 'SYNC_ACTIVE', 'Another sync is active.');
    const [updated] = await tx
      .update(syncJobs)
      .set({
        status: 'queued',
        runScanned: 0,
        retries: 0,
        errorCode: null,
        nextAttemptAt: sql`now()`,
        leaseId: null,
        leaseUntil: null,
      })
      .where(eq(syncJobs.id, id))
      .returning();
    return publicJob(updated!);
  });
}
async function claim(runtime: GmailRuntime) {
  return runtime.database.db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(syncJobs)
      .where(
        sql`${syncJobs.status} IN ('queued','running') AND ${syncJobs.nextAttemptAt} <= now() AND (${syncJobs.leaseUntil} IS NULL OR ${syncJobs.leaseUntil} < now())`,
      )
      .orderBy(syncJobs.createdAt)
      .limit(1)
      .for('update', { skipLocked: true });
    if (!job) return null;
    const [claimed] = await tx
      .update(syncJobs)
      .set({
        status: 'running',
        leaseId: randomUUID(),
        leaseUntil: sql`now() + interval '90 seconds'`,
        updatedAt: new Date(),
      })
      .where(eq(syncJobs.id, job.id))
      .returning();
    return claimed!;
  });
}
async function checkpoint(
  runtime: GmailRuntime,
  job: Job,
  work: (tx: Tx, row: Connection) => Promise<Partial<typeof syncJobs.$inferInsert>>,
) {
  return runtime.database.db.transaction(async (tx) => {
    await ownerLock(tx, job.userId);
    const [current] = await tx
      .select()
      .from(syncJobs)
      .where(
        and(
          eq(syncJobs.id, job.id),
          eq(syncJobs.leaseId, job.leaseId!),
          eq(syncJobs.status, 'running'),
        ),
      );
    const [row] = await tx
      .select()
      .from(gmailConnections)
      .where(eq(gmailConnections.id, job.connectionId));
    if (!current || !row || row.status !== 'connected' || row.generation !== job.generation) return;
    const changes = await work(tx, row);
    await tx
      .update(syncJobs)
      .set({ ...changes, leaseId: null, leaseUntil: null, updatedAt: new Date() })
      .where(eq(syncJobs.id, job.id));
  });
}
export async function processSyncStep(runtime: GmailRuntime) {
  const job = await claim(runtime);
  if (!job) return false;
  const row = await connection(runtime.database, job.userId);
  if (!row || row.status !== 'connected' || row.generation !== job.generation) {
    await runtime.database.db
      .update(syncJobs)
      .set({ status: 'cancelled', leaseId: null, leaseUntil: null })
      .where(and(eq(syncJobs.id, job.id), eq(syncJobs.leaseId, job.leaseId!)));
    return true;
  }
  try {
    const box = mailbox(runtime, row);
    if (!job.pendingIds.length) {
      if (job.listingDone) {
        await checkpoint(runtime, job, async () => ({ status: 'completed', errorCode: null }));
        return true;
      }
      const available = await box.labels();
      if (!available.some((label) => label.id === row.labelId)) {
        await checkpoint(runtime, job, async () => ({
          status: 'failed',
          errorCode: 'LABEL_MISSING',
        }));
        return true;
      }
      const page = await box.list(
        row.labelId!,
        Math.floor(Date.parse(job.startDate + 'T00:00:00Z') / 1000) - 172800,
        job.pageToken,
      );
      if (page.ids.length > 50 || page.ids.some((id) => !id || id.length > 255))
        throw new AppError(502, 'GMAIL_RESPONSE', 'Invalid message list.');
      await checkpoint(runtime, job, async () => ({
        pendingIds: [...new Set(page.ids)],
        pageToken: page.next,
        listingDone: page.next ? 0 : 1,
        retries: 0,
        errorCode: null,
      }));
      return true;
    }
    const messageId = job.pendingIds[0]!;
    const [existing] = await runtime.database.db
      .select()
      .from(importMessages)
      .where(
        and(
          eq(importMessages.userId, job.userId),
          eq(importMessages.connectionId, row.id),
          eq(importMessages.gmailMessageId, messageId),
        ),
      );
    if (existing) {
      await checkpoint(runtime, job, async () => nextMessage(job, 'skipped'));
      return true;
    }
    const message = await box.get(messageId);
    const normalized = normalizeMessage(message),
      parsed = parseMail(
        normalized.subject,
        normalized.text,
        normalized.from,
        normalized.unsupported,
      );
    const sensitive = parsed.reason === 'sensitive_security_message';
    const receipt = Number(message.internalDate);
    if (message.labelIds && !message.labelIds.includes(row.labelId!)) {
      parsed.status = 'skipped';
      parsed.reason = 'label_removed';
      parsed.draft = null;
    } else if (!Number.isFinite(receipt) || receipt <= 0) {
      parsed.status = 'manual_review';
      parsed.reason = 'invalid_received_date';
    } else if (localDate(job.timezone, new Date(receipt)) < job.startDate) {
      parsed.status = 'skipped';
      parsed.reason = 'before_start';
      parsed.draft = null;
    }
    if (parsed.draft?.effectiveDate && parsed.draft.effectiveDate < job.startDate) {
      parsed.status = 'skipped';
      parsed.reason = 'event_before_start';
      parsed.draft = null;
    }
    if (normalized.unsupported && parsed.status !== 'skipped') {
      parsed.status = 'manual_review';
      parsed.reason = 'unsupported_mime';
    }
    await checkpoint(runtime, job, async (tx, current) => {
      let proposalId: string | null = null;
      const excerpt =
        sensitive || parsed.status === 'skipped' ? '' : minimize(normalized.text).slice(0, 2000);
      const subject = sensitive
        ? 'Security email omitted'
        : minimize(normalized.subject).slice(0, 200);
      if (parsed.draft) {
        // A label may contain multiple providers. Account selection is explicit, never inferred from a name.
        const draft = {
          ...parsed.draft,
          accountId: parsed.useDefaultAccount
            ? (parsed.draft.accountId ?? current.accountId)
            : parsed.draft.accountId,
        };
        const proposal = await stageProposalInTx(tx, job.userId, {
          clientRequestId: randomUUID(),
          origin: 'email',
          sourceLabel: subject.slice(0, 100) || 'Gmail import',
          sourceKey: `gmail:${current.id}:${messageId}`,
          sourceExcerpt: excerpt,
          action: { kind: 'transaction.create', draft },
        });
        proposalId = proposal.id;
      }
      await tx.insert(importMessages).values({
        userId: job.userId,
        connectionId: current.id,
        gmailMessageId: messageId,
        status: parsed.status,
        reason: parsed.reason,
        subject,
        excerpt,
        parserVersion: PARSER_VERSION,
        proposalId,
        referenceHash: parsed.referenceHash
          ? createHmac('sha256', runtime.key)
              .update(`${job.userId}:${parsed.referenceHash}`)
              .digest('hex')
          : null,
      });
      return nextMessage(job, parsed.draft ? 'staged' : 'skipped');
    });
  } catch (error) {
    const fault = mailFault(error);
    if (fault.kind === 'missing' && job.pendingIds.length) {
      await checkpoint(runtime, job, async (tx) => {
        await tx
          .insert(importMessages)
          .values({
            userId: job.userId,
            connectionId: row.id,
            gmailMessageId: job.pendingIds[0]!,
            status: 'skipped',
            reason: 'message_removed',
            parserVersion: PARSER_VERSION,
          })
          .onConflictDoNothing();
        return nextMessage(job, 'skipped');
      });
    } else if (fault.kind === 'reconnect') {
      await checkpoint(runtime, job, async () => ({
        status: 'failed',
        errorCode: 'GMAIL_RECONNECT',
      }));
      await markReconnect(runtime, row);
    } else
      await checkpoint(runtime, job, async () => ({
        retries: job.retries + 1,
        status:
          job.retries >= 2 || fault.kind === 'configuration' || error instanceof AppError
            ? 'failed'
            : 'queued',
        failed: job.failed + (job.retries >= 2 ? 1 : 0),
        errorCode:
          error instanceof AppError
            ? error.code
            : fault.kind === 'configuration'
              ? 'GMAIL_CONFIGURATION'
              : 'GMAIL_RETRY',
        nextAttemptAt: new Date(Date.now() + 1000 * 2 ** job.retries),
      }));
  }
  return true;
}
function nextMessage(job: Job, counter: 'staged' | 'skipped') {
  const runScanned = job.runScanned + 1;
  return {
    pendingIds: job.pendingIds.slice(1),
    scanned: job.scanned + 1,
    [counter]: job[counter] + 1,
    runScanned,
    retries: 0,
    errorCode: runScanned >= 500 ? 'BATCH_LIMIT' : null,
    status: runScanned >= 500 ? 'paused' : 'running',
  };
}
export function startSyncWorker(runtime: GmailRuntime) {
  let active = false,
    stopped = false;
  const tick = async () => {
    if (active || stopped) return;
    active = true;
    try {
      await processSyncStep(runtime);
    } catch {
      /* Durable leases recover; never log provider errors or email content. */
    } finally {
      active = false;
    }
  };
  const timer = setInterval(() => void tick(), 1000);
  timer.unref();
  void tick();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
