import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NavLink, useSearchParams } from 'react-router-dom';
import { gmailStatusSchema, gmailLabelsSchema, importListSchema } from '@prudelo/contracts';
import type { MeResponse } from '@prudelo/contracts';
import { request } from '../../lib/review-api';
import styles from '../transactions/finance.module.css';

const reasons: Record<string, string> = {
  parsed_provider_template: 'Recognized bank notification. Confirm the details in Review.',
  unclassified_provider_activity: 'Confirm the transaction type and accounts in Review.',
  malformed_fields: 'Some transaction details need confirmation in Review.',
  unsupported_currency: 'A PHP transaction amount is needed in Review.',
  unsupported_format: 'Format not supported yet — enter details in Review.',
  unsupported_mime: 'Email content could not be fully decoded — check the original.',
  ai_fallback_pending_review:
    'AI filled only source-supported details. Confirm every field in Review.',
  ai_fallback_disabled: 'AI fallback was off; this proposal remains available for manual review.',
  ai_fallback_capped:
    'AI fallback paused at the application allowance; this proposal remains available for manual review.',
  ai_fallback_uncertain:
    'AI request outcome or cost is uncertain; its reservation is retained. Review manually or retry later.',
  ai_fallback_unresolved:
    'AI could not confirm additional source-supported details. Review manually.',
  before_start: 'Received before your record start date.',
  event_before_start: 'Transaction occurred before your record start date.',
  sensitive_security_message: 'Security message omitted; no content retained.',
  unrelated_promotion: 'Promotion skipped.',
  message_removed: 'Message was deleted or became unavailable.',
  label_removed: 'Message no longer has the selected label.',
  invalid_received_date: 'Received date missing — check the original.',
};
const errors: Record<string, string> = {
  expired: 'Gmail connection attempt expired. Start again.',
  cancelled: 'Gmail authorization was cancelled.',
  wrong_account_or_scope: 'Use your signed-in Google account and allow read-only Gmail access.',
  failed: 'Could not connect Gmail. Check the callback URI and Gmail API setup, then retry.',
};
export function GmailPage({ me }: { me: MeResponse }) {
  const client = useQueryClient(),
    [params] = useSearchParams();
  const status = useQuery({
    queryKey: ['gmail-status'],
    queryFn: async () => gmailStatusSchema.parse(await request('/gmail/status')),
    refetchInterval: (query) =>
      ['queued', 'running'].includes(query.state.data?.job?.status ?? '') ? 1000 : false,
  });
  const labels = useQuery({
    queryKey: ['gmail-labels'],
    queryFn: async () => gmailLabelsSchema.parse(await request('/gmail/labels')),
    enabled: status.data?.status === 'connected',
  });
  const [label, setLabel] = useState<string | null>(null),
    [account, setAccount] = useState<string | null>(null),
    [page, setPage] = useState(1),
    [disconnecting, setDisconnecting] = useState(false),
    [notice, setNotice] = useState('');
  const history = useQuery({
    queryKey: ['gmail-imports', page],
    queryFn: async () => importListSchema.parse(await request(`/gmail/imports?page=${page}`)),
  });
  const aiUsage = useQuery({
    queryKey: ['ai-usage'],
    queryFn: async () =>
      request('/ai/usage') as Promise<{
        enabled: boolean;
        capped: boolean;
        model: string | null;
        month: string;
        spentMicros: number;
        allowanceMicros: number;
        uncertainReservations: number;
      }>,
  });
  const job = status.data?.job;
  useEffect(() => {
    void client.invalidateQueries({ queryKey: ['gmail-imports'] });
    void client.invalidateQueries({ queryKey: ['review'] });
  }, [client, job?.scanned, job?.status]);
  async function refresh() {
    await Promise.all(
      ['gmail-status', 'gmail-labels', 'gmail-imports', 'review'].map((key) =>
        client.invalidateQueries({ queryKey: [key] }),
      ),
    );
  }
  const mutation = useMutation({
    mutationFn: async (action: 'connect' | 'save' | 'sync' | 'resume' | 'disconnect') => {
      setNotice('');
      if (action === 'connect') {
        const result = await request('/gmail/connect', me.csrfToken!, {});
        const url = new URL(result.url);
        if (url.origin !== 'https://accounts.google.com')
          throw new Error('Invalid authorization destination.');
        window.location.assign(url.toString());
        return;
      }
      if (action === 'save') {
        await request(
          '/gmail/settings',
          me.csrfToken!,
          {
            labelId: label ?? status.data?.labelId ?? '',
            accountId: (account ?? status.data?.accountId) || null,
          },
          'PATCH',
        );
        setLabel(null);
        setAccount(null);
        setNotice('Import settings saved. Active work was cancelled; start a new sync.');
      }
      if (action === 'sync')
        await request('/gmail/sync', me.csrfToken!, { clientRequestId: crypto.randomUUID() });
      if (action === 'resume' && job)
        await request(`/sync-jobs/${job.id}/resume`, me.csrfToken!, {});
      if (action === 'disconnect') {
        const result = await request('/gmail/disconnect', me.csrfToken!, {});
        setDisconnecting(false);
        setNotice(
          result.revoked
            ? 'Gmail disconnected. Existing proposals and financial records are preserved.'
            : 'Local credentials removed. Google revocation could not be confirmed; remove Prudelo access in your Google account settings.',
        );
      }
      await refresh();
    },
  });
  const busy = mutation.isPending,
    active = job && ['queued', 'running'].includes(job.status);
  return (
    <>
      <div className={styles.title}>
        <div>
          <span className={styles.eyebrow}>YOUR LABEL. YOUR CHOICE.</span>
          <h1>Gmail imports.</h1>
          <p className={styles.muted}>
            Sync when you choose. Review every change before it affects your money.
          </p>
        </div>
        <NavLink to="/review">Open Review →</NavLink>
      </div>
      {params.get('error') && (
        <p role="alert" className={styles.error}>
          {errors[params.get('error')!] ?? 'Could not complete Gmail authorization.'}
        </p>
      )}
      {status.isPending ? (
        <p role="status">Checking Gmail connection…</p>
      ) : status.error ? (
        <p role="alert">{status.error.message}</p>
      ) : (
        <section className={styles.panel} aria-label="Gmail connection">
          <h2>
            {status.data.status === 'connected'
              ? 'Gmail connected'
              : status.data.status === 'reconnect_required'
                ? 'Reconnect Gmail'
                : 'Connect your Gmail'}
          </h2>
          <p className={styles.muted}>
            Read-only permission covers your mailbox. Prudelo processes only the user-created label
            you select. It never sends email, changes labels, or marks messages as read.
          </p>
          {!status.data.available && (
            <p className={styles.notice}>
              One-time backend setup needed: token encryption key, Gmail callback URI, and Gmail API
              access. See the project README.
            </p>
          )}
          <div className={styles.actions}>
            <button
              className={styles.primary}
              disabled={busy || !status.data.available}
              onClick={() => mutation.mutate('connect')}
            >
              {status.data.status === 'disconnected' ? 'Connect Gmail' : 'Reconnect Gmail'}
            </button>
            {status.data.status !== 'disconnected' && (
              <button
                className={styles.textButton}
                disabled={busy}
                onClick={() => setDisconnecting(true)}
              >
                Disconnect Gmail
              </button>
            )}
          </div>
          {disconnecting && (
            <div className={styles.notice} role="group" aria-label="Confirm Gmail disconnect">
              <p>
                Remove stored Gmail credentials and stop active sync? Imported proposals and
                approved records remain.
              </p>
              <div className={styles.actions}>
                <button
                  className={styles.primary}
                  disabled={busy}
                  onClick={() => mutation.mutate('disconnect')}
                >
                  Confirm disconnect
                </button>
                <button
                  className={styles.secondary}
                  disabled={busy}
                  onClick={() => setDisconnecting(false)}
                >
                  Keep connected
                </button>
              </div>
            </div>
          )}
          {status.data.status === 'connected' && (
            <form
              className={styles.form}
              onSubmit={(e) => {
                e.preventDefault();
                mutation.mutate('save');
              }}
            >
              <p className={styles.muted}>
                Create a dedicated label such as Prudelo in Gmail, then manage the sender filters
                there. Already received emails can be labeled later and found on the next sync.
              </p>
              <label>
                Gmail label
                <select
                  required
                  value={label ?? status.data.labelId ?? ''}
                  onChange={(e) => setLabel(e.target.value)}
                >
                  <option value="">Choose a label</option>
                  {labels.data?.labels.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              {labels.error && (
                <p role="alert">
                  {labels.error.message}{' '}
                  <button
                    type="button"
                    className={styles.textButton}
                    onClick={() => void labels.refetch()}
                  >
                    Retry labels
                  </button>
                </p>
              )}
              {labels.data && !labels.data.labels.length && (
                <p className={styles.notice}>
                  No user-created labels found. Create Prudelo in Gmail and refresh labels.
                </p>
              )}
              <button
                type="button"
                className={styles.textButton}
                onClick={() => void labels.refetch()}
              >
                Refresh labels
              </button>
              <label>
                Default account for this label (optional)
                <select
                  value={account ?? status.data.accountId ?? ''}
                  onChange={(e) => setAccount(e.target.value)}
                >
                  <option value="">Choose per transaction in Review</option>
                  {me.accounts.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <p className={styles.muted}>
                This default applies to emails with unrecognized formats. Choose the account for
                recognized notifications in Review. Records start on {me.user!.importStartDate} in{' '}
                {me.user!.timezone}. Use the transaction date from the original notice.
              </p>
              <button className={styles.secondary} disabled={busy || !labels.data}>
                Save import settings
              </button>
            </form>
          )}
        </section>
      )}
      <section className={styles.panel} aria-label="Manual email sync">
        <h2>A little catch-up.</h2>
        <p className={styles.muted}>
          No scheduled sync. Missing details and unsupported formats stay pending for your review.
        </p>
        <p className={styles.muted}>
          AI fallback:{' '}
          {aiUsage.data?.capped
            ? 'paused at the application allowance'
            : aiUsage.data?.enabled
              ? `on (${aiUsage.data.model})`
              : 'off'}
          .
          {aiUsage.data &&
            ` This month: $${(aiUsage.data.spentMicros / 1_000_000).toFixed(3)} of $${(aiUsage.data.allowanceMicros / 1_000_000).toFixed(2)} reserved or used.`}
          {aiUsage.data?.uncertainReservations
            ? ` ${aiUsage.data.uncertainReservations} request(s) have unknown usage and remain fully reserved.`
            : ''}{' '}
          When enabled, only canonical amount, date, and event cues from eligible labeled messages
          are sent to OpenAI; sender and headers are excluded. Requests disable storage and tools.
          Uncertain costs remain reserved. Provider abuse monitoring may still apply.{' '}
          <a
            href="https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform"
            target="_blank"
            rel="noreferrer"
          >
            Set an enforced OpenAI project limit below US$10
          </a>
          .
        </p>
        <div className={styles.actions}>
          <button
            className={styles.primary}
            disabled={
              busy ||
              !!active ||
              status.data?.status !== 'connected' ||
              !status.data.labelId ||
              label !== null ||
              account !== null
            }
            onClick={() => mutation.mutate('sync')}
          >
            {active ? 'Syncing emails…' : 'Sync emails'}
          </button>
          {job && ['paused', 'failed'].includes(job.status) && (
            <button
              className={styles.secondary}
              disabled={busy || status.data?.status !== 'connected'}
              onClick={() => mutation.mutate('resume')}
            >
              Resume sync
            </button>
          )}
        </div>
        {job && (
          <div role="status">
            <p className={styles.meta}>{job.status.toUpperCase()}</p>
            <p className={styles.muted}>
              {job.scanned} checked · {job.staged} proposals · {job.skipped} skipped / already
              processed · {job.failed} failed steps
            </p>
            {job.errorCode && (
              <p>
                {job.errorCode === 'BATCH_LIMIT'
                  ? '500 messages checked. Resume when ready to scan the next batch.'
                  : `Sync needs attention: ${job.errorCode}. Check connection/settings, then resume or start a new sync.`}
              </p>
            )}
          </div>
        )}
      </section>
      {(mutation.error || notice) && (
        <p
          role={mutation.error ? 'alert' : 'status'}
          className={mutation.error ? styles.error : styles.notice}
        >
          {mutation.error?.message ?? notice}
        </p>
      )}
      <section className={styles.list} aria-label="Import history">
        <h2>Email outcomes.</h2>
        {history.isPending ? (
          <p role="status">Loading imports…</p>
        ) : history.error ? (
          <p role="alert">{history.error.message}</p>
        ) : (
          <>
            {!history.data.items.length && <p className={styles.empty}>No emails processed yet.</p>}
            {history.data.items.map((item) => (
              <article key={item.id} className={styles.transaction}>
                <span className={styles.meta}>
                  {item.status.replaceAll('_', ' ').toUpperCase()}
                </span>
                <h3>{item.subject || 'Email omitted'}</h3>
                <p className={styles.muted}>
                  {item.reason.startsWith('ai_fallback_') &&
                    'Unsupported or incomplete email format. '}
                  {reasons[item.reason] ?? item.reason}
                </p>
                {item.proposalId && <NavLink to="/review">Review imported details →</NavLink>}
                {item.proposalId &&
                  [
                    'unsupported_format',
                    'malformed_fields',
                    'unclassified_provider_activity',
                    'ai_fallback_disabled',
                    'ai_fallback_capped',
                    'ai_fallback_uncertain',
                    'ai_fallback_unresolved',
                  ].includes(item.reason) && (
                    <button
                      className={styles.textButton}
                      disabled={!aiUsage.data?.enabled || aiUsage.data.capped || !!active || busy}
                      onClick={async () => {
                        try {
                          await request(`/gmail/imports/${item.id}/ai-retry`, me.csrfToken!, {});
                          setNotice(
                            'AI retry queued. The existing pending proposal will be updated for Review.',
                          );
                          await refresh();
                        } catch (error) {
                          setNotice(
                            error instanceof Error ? error.message : 'Could not queue AI retry.',
                          );
                        }
                      }}
                    >
                      Retry missing details with AI
                    </button>
                  )}
                <details>
                  <summary>Source excerpt</summary>
                  <p className={styles.muted} style={{ whiteSpace: 'pre-wrap' }}>
                    {item.excerpt || 'No email content retained.'}
                  </p>
                </details>
              </article>
            ))}
            <div className={styles.actions}>
              <button
                className={styles.secondary}
                disabled={page === 1}
                onClick={() => setPage(page - 1)}
              >
                Previous
              </button>
              <span>
                Page {page} · {history.data.total} emails
              </span>
              <button
                className={styles.secondary}
                disabled={page * 50 >= history.data.total}
                onClick={() => setPage(page + 1)}
              >
                Next
              </button>
            </div>
          </>
        )}
      </section>
    </>
  );
}
