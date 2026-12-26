import { useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NavLink } from 'react-router-dom';
import type { Finance, MeResponse, Proposal, ProposalAction } from '@prudelo/contracts';
import { pesosToCentavos } from '@prudelo/contracts';
import {
  getProposals,
  stageProposal,
  editProposal,
  changeProposal,
  approveProposal,
  bulkApprove,
} from '../../lib/review-api';
import type { Approval } from '../../lib/review-api';
import { TransactionForm } from '../transactions/TransactionForm';
import { ObligationForm } from '../obligations/ObligationForm';
import { money, pesos, typeLabels } from '../../lib/finance';
import { getTransactions } from '../../lib/api';
import styles from '../transactions/finance.module.css';
import reviewStyles from './review.module.css';

export function ReviewPage({ finance, me }: { finance: Finance; me: MeResponse }) {
  const location = useLocation();
  const [status, setStatus] = useState('pending'),
    [page, setPage] = useState(1),
    [selected, setSelected] = useState<Record<string, number>>({}),
    [detailId, setDetail] = useState<string | null>(null);
  const [newProposal, setNew] = useState<{
    kind: 'transaction' | 'obligation';
    key: string;
  } | null>(null);
  const [bulkResults, setResults] = useState<
    { id: string; ok: boolean; message?: string | undefined; label: string }[]
  >([]);
  const keys = useRef<Record<string, { version: number; key: string }>>({});
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['review', status, page],
    queryFn: () => getProposals(status, page),
  });
  async function refresh() {
    await Promise.all(
      ['review', 'finance', 'transactions', 'obligations', 'payment-candidates'].map((key) =>
        client.invalidateQueries({ queryKey: [key] }),
      ),
    );
  }
  const mutation = useMutation({
    mutationFn: (work: () => Promise<unknown>) => work(),
    onSuccess: refresh,
  });
  function approval(row: Proposal, acknowledgeWarnings = false): Approval {
    const previous = keys.current[row.id];
    if (!previous || previous.version !== row.version)
      keys.current[row.id] = { version: row.version, key: crypto.randomUUID() };
    return {
      id: row.id,
      expectedVersion: row.version,
      clientRequestId: keys.current[row.id]!.key,
      acknowledgeWarnings,
    };
  }
  const selectedRows =
    query.data?.items.filter(
      (row) =>
        selected[row.id] === row.version &&
        row.status === 'pending' &&
        !row.issues.length &&
        !row.warnings.length,
    ) ?? [];
  const bulk = useMutation({
    mutationFn: () =>
      bulkApprove(
        selectedRows.map((row) => approval(row)),
        me.csrfToken!,
      ),
    onSuccess: async (data) => {
      setResults(
        data.results.map((result) => ({
          ...result,
          label:
            result.proposal?.sourceLabel ??
            query.data?.items.find((row) => row.id === result.id)?.sourceLabel ??
            'Proposal',
        })),
      );
      setSelected({});
      await refresh();
    },
  });
  const linkedProposal = new URLSearchParams(location.search).get('proposal');
  const detail = query.data?.items.find((row) => row.id === (detailId ?? linkedProposal));
  return (
    <>
      <div className={styles.title}>
        <div>
          <span className={styles.eyebrow}>YOUR SAY, BEFORE IT’S SAVED</span>
          <h1>Review.</h1>
          <p className={styles.muted}>
            Check the details. Nothing here changes your finances until approved.
          </p>
        </div>
        <div className={styles.actions}>
          <button
            className={styles.secondary}
            onClick={() => setNew({ kind: 'transaction', key: crypto.randomUUID() })}
          >
            New transaction proposal
          </button>
          <button
            className={styles.secondary}
            onClick={() => setNew({ kind: 'obligation', key: crypto.randomUUID() })}
          >
            New obligation proposal
          </button>
        </div>
      </div>
      {newProposal?.kind === 'transaction' && (
        <TransactionForm
          key={newProposal.key}
          finance={finance}
          me={me}
          existing={null}
          expenses={[]}
          onSaveDraft={async (input) => {
            await stageProposal(
              {
                clientRequestId: newProposal.key,
                origin: 'manual',
                sourceLabel: input.description.slice(0, 100),
                sourceKey: null,
                sourceExcerpt: '',
                action: { kind: 'transaction.create', draft: input },
              },
              me.csrfToken!,
            );
            await refresh();
          }}
          onDone={() => setNew(null)}
        />
      )}
      {newProposal?.kind === 'obligation' && (
        <ObligationForm
          key={newProposal.key}
          timezone={me.user!.timezone}
          proposal
          onSave={async (input) => {
            await stageProposal(
              {
                clientRequestId: newProposal.key,
                origin: 'manual',
                sourceLabel: input.provider.slice(0, 100),
                sourceKey: null,
                sourceExcerpt: '',
                action: { kind: 'obligation.create', draft: input },
              },
              me.csrfToken!,
            );
            await refresh();
          }}
          onDone={() => setNew(null)}
        />
      )}
      <div className={styles.actions} aria-label="Review status">
        {['pending', 'approved', 'rejected'].map((tab) => (
          <button
            className={status === tab ? styles.primary : styles.secondary}
            key={tab}
            aria-pressed={status === tab}
            onClick={() => {
              setStatus(tab);
              setPage(1);
              setSelected({});
              setDetail(null);
            }}
          >
            {tab === 'pending'
              ? `Pending (${query.data?.pendingCount ?? '…'})`
              : tab[0]!.toUpperCase() + tab.slice(1)}
          </button>
        ))}
      </div>
      {mutation.error && (
        <p role="alert" className={styles.error}>
          {mutation.error.message}{' '}
          <button className={styles.textButton} onClick={() => void refresh()}>
            Refresh review
          </button>
        </p>
      )}
      {bulk.error && (
        <p role="alert" className={styles.error}>
          {bulk.error.message}
        </p>
      )}
      {bulkResults.length > 0 && (
        <section className={styles.notice} aria-label="Bulk approval results" role="status">
          {bulkResults.map((result) => (
            <p key={result.id}>
              {result.label}: {result.ok ? 'Approved' : result.message}
            </p>
          ))}
        </section>
      )}
      {status === 'pending' && (
        <div className={reviewStyles.selectionBar}>
          <label>
            <input
              type="checkbox"
              checked={
                Boolean(
                  query.data?.items.some((row) => !row.issues.length && !row.warnings.length),
                ) &&
                query
                  .data!.items.filter((row) => !row.issues.length && !row.warnings.length)
                  .every((row) => selected[row.id] === row.version)
              }
              onChange={(e) => {
                const ready =
                  query.data?.items.filter((row) => !row.issues.length && !row.warnings.length) ??
                  [];
                ready.forEach((row) => approval(row));
                setSelected(
                  e.target.checked
                    ? Object.fromEntries(ready.map((row) => [row.id, row.version]))
                    : {},
                );
              }}
            />
            Select ready items on this page
          </label>
          <button
            className={styles.primary}
            disabled={!selectedRows.length || bulk.isPending || mutation.isPending}
            onClick={() => bulk.mutate()}
          >
            {bulk.isPending ? 'Approving…' : `Approve selected (${selectedRows.length})`}
          </button>
          <p>Warnings need individual acknowledgement. Each item is approved separately.</p>
        </div>
      )}
      {query.isPending ? (
        <p role="status">Loading review queue…</p>
      ) : query.error ? (
        <p role="alert" className={styles.error}>
          {query.error.message}
        </p>
      ) : (
        <section className={styles.list} aria-label="Review queue">
          {!query.data.items.length && <p className={styles.empty}>No {status} proposals.</p>}
          {query.data.items.map((row) => (
            <article key={row.id} className={reviewStyles.reviewRow}>
              {status === 'pending' && (
                <input
                  type="checkbox"
                  aria-label={`Select ${row.sourceLabel}`}
                  disabled={Boolean(row.issues.length || row.warnings.length || bulk.isPending)}
                  checked={selected[row.id] === row.version}
                  onChange={(e) => {
                    if (e.target.checked) approval(row);
                    setSelected({ ...selected, [row.id]: e.target.checked ? row.version : 0 });
                  }}
                />
              )}
              {status !== 'pending' && <span aria-hidden="true" />}
              <div>
                <span className={styles.meta}>
                  {row.origin.toUpperCase()} · {row.sourceLabel} · Version {row.version}
                </span>
                <h2>{actionTitle(row.action)}</h2>
                <p className={styles.muted}>
                  {row.issues.length
                    ? 'Needs information'
                    : row.warnings.length
                      ? 'Check possible duplicate'
                      : row.status === 'pending'
                        ? 'Ready for review'
                        : row.status}
                </p>
              </div>
              <strong>{actionAmount(row.action)}</strong>
              <button
                className={styles.secondary}
                onClick={() => {
                  setDetail(row.id);
                  mutation.reset();
                }}
              >
                Review details
              </button>
            </article>
          ))}
        </section>
      )}
      {detail && (
        <ProposalDetail
          key={`${detail.id}-${detail.version}-${detail.warnings.join('|')}`}
          proposal={detail}
          finance={finance}
          me={me}
          busy={mutation.isPending || bulk.isPending}
          onClose={() => setDetail(null)}
          onApprove={(ack) =>
            mutation.mutate(() => approveProposal(approval(detail, ack), me.csrfToken!))
          }
          onChange={(change) =>
            mutation.mutate(() => changeProposal(detail.id, detail.version, change, me.csrfToken!))
          }
          onEdit={async (action) => {
            await editProposal(detail.id, detail.version, action, me.csrfToken!);
            await refresh();
          }}
        />
      )}
      {query.data && (
        <div className={styles.pagination}>
          <span>
            {query.data.total} proposals · Page {page}
          </span>
          <button
            className={styles.secondary}
            disabled={page === 1}
            onClick={() => {
              setPage(page - 1);
              setSelected({});
              setDetail(null);
            }}
          >
            Previous
          </button>
          <button
            className={styles.secondary}
            disabled={page * 50 >= query.data.total}
            onClick={() => {
              setPage(page + 1);
              setSelected({});
              setDetail(null);
            }}
          >
            Next
          </button>
        </div>
      )}
    </>
  );
}

function actionTitle(action: ProposalAction) {
  if (action.kind === 'transaction.create' || action.kind === 'transaction.correct')
    return `${action.kind.endsWith('correct') ? 'Correct: ' : ''}${action.draft.description || 'Transaction needing details'}`;
  if (action.kind === 'obligation.create' || action.kind === 'obligation.correct')
    return `${action.kind.endsWith('correct') ? 'Correct: ' : 'Amount due: '}${action.draft.provider || 'Unknown provider'}`;
  return 'Link an existing payment';
}
function actionAmount(action: ProposalAction) {
  const amount =
    action.kind === 'payment.link'
      ? action.amountCentavos
      : action.kind.startsWith('transaction.')
        ? 'amountCentavos' in action.draft
          ? action.draft.amountCentavos
          : null
        : 'amountDueCentavos' in action.draft
          ? action.draft.amountDueCentavos
          : null;
  return typeof amount === 'number' ? money(amount) : 'Amount missing';
}
export function ProposalDetail({
  proposal,
  finance,
  me,
  busy,
  onApprove,
  onChange,
  onEdit,
  onClose,
}: {
  proposal: Proposal;
  finance: Finance;
  me: MeResponse;
  busy: boolean;
  onApprove: (ack: boolean) => void;
  onChange: (change: 'reject' | 'reopen') => void;
  onEdit: (action: ProposalAction) => Promise<void>;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false),
    [ack, setAck] = useState(false);
  const action = proposal.action,
    current =
      proposal.before && typeof proposal.before === 'object'
        ? (proposal.before as Record<string, unknown>)
        : null;
  const refundOf =
    action.kind === 'transaction.create' || action.kind === 'transaction.correct'
      ? action.draft.refundOfId
      : null;
  const refundSource = useQuery({
    queryKey: ['transactions', { id: refundOf }],
    queryFn: () => getTransactions({ id: refundOf!, status: 'all' }),
    enabled: Boolean(refundOf),
  });
  const originalPurchase = refundSource.data?.items[0];
  const refreshVersion = useMutation({
    mutationFn: async () => {
      if (typeof current?.version !== 'number') return;
      if (
        action.kind === 'transaction.correct' ||
        action.kind === 'obligation.correct' ||
        action.kind === 'payment.link'
      )
        await onEdit({
          ...action,
          expectedVersion: current.version,
          ...(action.kind === 'payment.link' && typeof current.paymentVersion === 'number'
            ? { expectedTransactionVersion: current.paymentVersion }
            : {}),
        });
      else if (action.kind === 'transaction.create' && action.payment)
        await onEdit({
          ...action,
          payment: { ...action.payment, expectedVersion: current.version },
        });
    },
  });
  return (
    <section className={`${styles.panel} ${reviewStyles.detail}`} aria-label="Proposal details">
      <div className={styles.title}>
        <div>
          <span className={styles.eyebrow}>{proposal.sourceLabel}</span>
          <h2>{actionTitle(action)}</h2>
          <p className={styles.muted}>
            {proposal.status} · Version {proposal.version}
          </p>
        </div>
        <button className={styles.secondary} onClick={onClose}>
          Close details
        </button>
      </div>
      {proposal.sourceExcerpt && (
        <blockquote className={reviewStyles.source}>{proposal.sourceExcerpt}</blockquote>
      )}
      {proposal.origin === 'email' && proposal.sourceKey?.startsWith('gmail:') && (
        <p>
          <a
            href={`https://mail.google.com/mail/u/?authuser=${encodeURIComponent(me.user!.email)}#all/${encodeURIComponent(proposal.sourceKey.split(':').at(-1)!)}`}
            target="_blank"
            rel="noreferrer"
          >
            Open original in Gmail ↗
          </a>
        </p>
      )}
      {current && (
        <section aria-label="Current record" className={reviewStyles.preview}>
          <h3>Current record</h3>
          <p>{String(current.description ?? current.provider ?? '')}</p>
          <p>
            {typeof current.amountCentavos === 'number'
              ? money(current.amountCentavos)
              : typeof current.amountDueCentavos === 'number'
                ? money(current.amountDueCentavos)
                : ''}{' '}
            · {String(current.effectiveDate ?? current.dueDate ?? '')} · Version{' '}
            {String(current.version ?? '')}
          </p>
          {typeof current.remainingCentavos === 'number' && (
            <p>
              Paid {money(Number(current.paidCentavos))} · Remaining{' '}
              {money(current.remainingCentavos)}
            </p>
          )}
          {typeof current.paymentDescription === 'string' && (
            <p>
              Payment: {current.paymentDescription} ·{' '}
              {typeof current.paymentAmountCentavos === 'number'
                ? money(current.paymentAmountCentavos)
                : ''}{' '}
              · Version {String(current.paymentVersion ?? '')}
            </p>
          )}
        </section>
      )}
      <section aria-label="Proposed record" className={reviewStyles.preview}>
        <h3>Proposed change</h3>
        <p>
          {actionTitle(action)} · {actionAmount(action)}
        </p>
        {(action.kind === 'transaction.create' || action.kind === 'transaction.correct') && (
          <p>
            {action.draft.type ? typeLabels[action.draft.type] : 'Type missing'} ·{' '}
            {finance.accounts.find((account) => account.id === action.draft.accountId)?.name ??
              'Account missing'}
            {action.draft.counterAccountId
              ? ` → ${finance.accounts.find((account) => account.id === action.draft.counterAccountId)?.name ?? 'Unknown account'}`
              : ''}{' '}
            · {action.draft.effectiveDate ?? 'Date missing'} ·{' '}
            {action.draft.categoryId
              ? (finance.categories.find((category) => category.id === action.draft.categoryId)
                  ?.name ?? 'Category missing')
              : 'Uncategorized'}
            {action.draft.feeCentavos ? ` · Fees ${money(action.draft.feeCentavos)}` : ''}
          </p>
        )}
        {refundOf && (
          <p>
            {originalPurchase ? (
              <>
                Refund for {originalPurchase.description} · {originalPurchase.effectiveDate} ·{' '}
                {money(originalPurchase.amountCentavos)}.{' '}
              </>
            ) : (
              'Original purchase details are loading or unavailable. '
            )}
            <NavLink to={`/transactions?id=${refundOf}`}>Open original purchase →</NavLink>
          </p>
        )}
        {(action.kind === 'obligation.create' || action.kind === 'obligation.correct') && (
          <p>Due {action.draft.dueDate ?? 'Date missing'} · No balance or expense posting.</p>
        )}
        {action.kind === 'transaction.create' && action.payment && (
          <p>
            Also allocate {money(action.payment.amountCentavos)} to the existing obligation. Both
            changes are committed together.
          </p>
        )}
        {action.kind === 'payment.link' && (
          <p>This links a posted payment; it does not create another expense.</p>
        )}
      </section>
      {proposal.issues.length > 0 && (
        <div className={styles.notice}>
          <strong>Resolve before approval</strong>
          <ul>
            {proposal.issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </div>
      )}
      {proposal.warnings.length > 0 && (
        <div className={styles.notice}>
          <ul>
            {proposal.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
          <label className={reviewStyles.check}>
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />I
            checked this warning and confirm this is a separate event.
          </label>
        </div>
      )}
      {proposal.status === 'pending' && (
        <div className={styles.actions}>
          <button
            className={styles.primary}
            disabled={
              busy ||
              proposal.issues.length > 0 ||
              Boolean(proposal.origin === 'chat' && refundOf && !originalPurchase) ||
              Boolean(proposal.warnings.length && !ack)
            }
            onClick={() => onApprove(ack)}
          >
            Approve proposal
          </button>
          <button className={styles.secondary} disabled={busy} onClick={() => setEditing(!editing)}>
            Edit proposal
          </button>
          <button className={styles.textButton} disabled={busy} onClick={() => onChange('reject')}>
            Reject proposal
          </button>
          {current && typeof current.version === 'number' && (
            <button
              className={styles.textButton}
              disabled={refreshVersion.isPending || busy}
              onClick={() => refreshVersion.mutate()}
            >
              Use current record version
            </button>
          )}
        </div>
      )}
      {refreshVersion.error && (
        <p role="alert" className={styles.error}>
          {refreshVersion.error.message}
        </p>
      )}
      {proposal.status === 'rejected' && (
        <button className={styles.secondary} disabled={busy} onClick={() => onChange('reopen')}>
          Reopen for review
        </button>
      )}
      {proposal.status === 'approved' && (
        <p role="status">
          Approved.{' '}
          {proposal.result?.transactionId && (
            <NavLink to={`/transactions?id=${proposal.result.transactionId}`}>
              Open transactions →
            </NavLink>
          )}{' '}
          {proposal.result?.obligationId && <NavLink to="/obligations">Open obligations →</NavLink>}
        </p>
      )}
      {editing &&
        (action.kind === 'transaction.create' || action.kind === 'transaction.correct') && (
          <TransactionForm
            finance={finance}
            me={me}
            existing={null}
            initialDraft={action.draft}
            expenses={[]}
            onSaveDraft={async (draft) => {
              await onEdit({ ...action, draft });
            }}
            onDone={() => setEditing(false)}
          />
        )}
      {editing && (action.kind === 'obligation.create' || action.kind === 'obligation.correct') && (
        <ObligationForm
          proposal
          timezone={me.user!.timezone}
          draft={action.draft}
          onSave={async (draft) => {
            await onEdit({ ...action, draft });
          }}
          onDone={() => setEditing(false)}
        />
      )}
      {proposal.status === 'pending' &&
        (action.kind === 'payment.link' ||
          (action.kind === 'transaction.create' && action.payment)) && (
          <AllocationEditor action={action} onSave={onEdit} />
        )}
    </section>
  );
}
function AllocationEditor({
  action,
  onSave,
}: {
  action: Extract<ProposalAction, { kind: 'payment.link' | 'transaction.create' }>;
  onSave: (action: ProposalAction) => Promise<void>;
}) {
  const payment = action.kind === 'payment.link' ? action : action.payment!;
  const [amount, setAmount] = useState(pesos(payment.amountCentavos));
  const mutation = useMutation({
    mutationFn: async () => {
      const cents = pesosToCentavos(amount);
      if (cents === null || cents <= 0) throw new Error('Enter a positive allocation.');
      await onSave(
        action.kind === 'payment.link'
          ? { ...action, amountCentavos: cents }
          : { ...action, payment: { ...payment, amountCentavos: cents } },
      );
    },
  });
  return (
    <details className={styles.categories}>
      <summary>Edit payment allocation</summary>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <label>
          Allocation (₱)
          <input
            required
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <button className={styles.secondary} disabled={mutation.isPending}>
          Save allocation proposal
        </button>
        {mutation.error && (
          <p role="alert" className={styles.error}>
            {mutation.error.message}
          </p>
        )}
      </form>
    </details>
  );
}
