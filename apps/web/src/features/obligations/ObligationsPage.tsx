import { useState } from 'react';
import { NavLink } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { localDate, pesosToCentavos } from '@prudelo/contracts';
import type { Finance, MeResponse, Obligation } from '@prudelo/contracts';
import {
  getObligations,
  getPaymentCandidates,
  saveObligation,
  cancelObligation,
  linkPayment,
  unlinkPayment,
  stageProposal,
} from '../../lib/review-api';
import { ObligationForm } from './ObligationForm';
import { TransactionForm } from '../transactions/TransactionForm';
import { money, pesos } from '../../lib/finance';
import styles from '../transactions/finance.module.css';

export function ObligationsPage({ finance, me }: { finance: Finance; me: MeResponse }) {
  const [status, setStatus] = useState('upcoming'),
    [page, setPage] = useState(1);
  const [editor, setEditor] = useState<{ obligation: Obligation | null; key: string } | null>(null);
  const [payment, setPayment] = useState<{
    obligation: Obligation;
    mode: 'existing' | 'proposal';
  } | null>(null);
  const [confirm, setConfirm] = useState<{ obligation: Obligation; paymentId?: string } | null>(
    null,
  );
  const [notice, setNotice] = useState('');
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['obligations', status, page],
    queryFn: () => getObligations(status, page),
  });
  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['obligations'] }),
      client.invalidateQueries({ queryKey: ['review'] }),
      client.invalidateQueries({ queryKey: ['payment-candidates'] }),
    ]);
  }
  const mutation = useMutation({
    mutationFn: async () => {
      if (!confirm) return;
      if (confirm.paymentId)
        await unlinkPayment(
          confirm.obligation.id,
          confirm.paymentId,
          confirm.obligation.version,
          me.csrfToken!,
        );
      else await cancelObligation(confirm.obligation.id, confirm.obligation.version, me.csrfToken!);
    },
    onSuccess: async () => {
      setConfirm(null);
      await refresh();
    },
  });
  return (
    <>
      <div className={styles.title}>
        <div>
          <span className={styles.eyebrow}>KNOW WHAT’S COMING</span>
          <h1>Obligations.</h1>
          <p className={styles.muted}>
            Amounts due and linked payments, kept separate from spending.
          </p>
        </div>
        <button
          className={styles.primary}
          onClick={() => setEditor({ obligation: null, key: crypto.randomUUID() })}
        >
          Add obligation
        </button>
      </div>
      {notice && (
        <p className={styles.notice} role="status">
          {notice} <NavLink to="/review">Open Review →</NavLink>
        </p>
      )}
      {editor && (
        <ObligationForm
          key={editor.key}
          timezone={me.user!.timezone}
          draft={editor.obligation ?? undefined}
          onSave={async (input) => {
            await saveObligation(
              input,
              me.csrfToken!,
              editor.obligation
                ? { id: editor.obligation.id, expectedVersion: editor.obligation.version }
                : { clientRequestId: editor.key },
            );
            await refresh();
          }}
          onDone={() => setEditor(null)}
        />
      )}
      {payment &&
        (payment.mode === 'existing' ? (
          <PaymentPicker
            key={`${payment.obligation.id}-${payment.obligation.version}`}
            obligation={payment.obligation}
            csrf={me.csrfToken!}
            onDone={() => setPayment(null)}
            onLinked={refresh}
          />
        ) : (
          <PaymentProposal
            key={`${payment.obligation.id}-${payment.obligation.version}`}
            obligation={payment.obligation}
            finance={finance}
            me={me}
            onDone={() => setPayment(null)}
            onStaged={async () => {
              await refresh();
              setNotice('Payment staged. It has no financial effect until you approve it.');
            }}
          />
        ))}
      <div className={styles.filters}>
        <label>
          Obligation status
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
          >
            <option value="upcoming">Outstanding (including overdue)</option>
            <option value="all">All obligations</option>
            <option value="overdue">Overdue</option>
            <option value="partial">Partially paid (not overdue)</option>
            <option value="paid">Paid</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </label>
      </div>
      {query.isPending ? (
        <p role="status">Loading obligations…</p>
      ) : query.error ? (
        <p role="alert" className={styles.error}>
          {query.error.message}
        </p>
      ) : (
        <section className={styles.list} aria-label="Obligations list">
          {!query.data.items.length && (
            <p className={styles.empty}>No obligations match this view.</p>
          )}
          {query.data.items.map((item) => (
            <article key={item.id} className={styles.transaction}>
              <div className={styles.transactionHead}>
                <div>
                  <span className={styles.meta}>
                    {item.status.toUpperCase()} · Due {item.dueDate}
                  </span>
                  <h2>{item.provider}</h2>
                  <p className={styles.muted}>
                    Due {money(item.amountDueCentavos)} · Paid {money(item.paidCentavos)}
                  </p>
                </div>
                <div className={styles.amount}>
                  <strong>{money(item.remainingCentavos)}</strong>
                  <span>remaining</span>
                </div>
              </div>
              {item.status !== 'cancelled' && (
                <div className={styles.actions}>
                  <button
                    className={styles.textButton}
                    onClick={() => setEditor({ obligation: item, key: crypto.randomUUID() })}
                  >
                    Edit obligation
                  </button>
                  {item.remainingCentavos > 0 && (
                    <>
                      <button
                        className={styles.textButton}
                        onClick={() => setPayment({ obligation: item, mode: 'existing' })}
                      >
                        Link posted payment
                      </button>
                      <button
                        className={styles.textButton}
                        onClick={() => setPayment({ obligation: item, mode: 'proposal' })}
                      >
                        Propose new payment
                      </button>
                    </>
                  )}
                  <button
                    className={styles.textButton}
                    disabled={item.payments.length > 0}
                    onClick={() => {
                      setConfirm({ obligation: item });
                      mutation.reset();
                    }}
                  >
                    Cancel obligation
                  </button>
                </div>
              )}
              {item.payments.length > 0 && (
                <details>
                  <summary>Linked payments ({item.payments.length})</summary>
                  {item.payments.map((link) => (
                    <div key={link.id} className={styles.categoryRow}>
                      <span>
                        {link.description} · {link.effectiveDate} · {money(link.amountCentavos)}
                      </span>
                      <button
                        className={styles.textButton}
                        onClick={() => {
                          setConfirm({ obligation: item, paymentId: link.id });
                          mutation.reset();
                        }}
                      >
                        Unlink payment
                      </button>
                    </div>
                  ))}
                </details>
              )}
              {confirm?.obligation.id === item.id && (
                <div className={styles.notice}>
                  <p>
                    {confirm.paymentId
                      ? 'Remove this allocation? The posted transaction remains unchanged.'
                      : 'Cancel this obligation? No transaction or balance will change.'}
                  </p>
                  <div className={styles.actions}>
                    <button
                      className={styles.danger}
                      disabled={mutation.isPending}
                      onClick={() => mutation.mutate()}
                    >
                      {confirm.paymentId ? 'Confirm unlink' : 'Confirm cancellation'}
                    </button>
                    <button className={styles.secondary} onClick={() => setConfirm(null)}>
                      Keep unchanged
                    </button>
                  </div>
                  {mutation.error && (
                    <p role="alert" className={styles.error}>
                      {mutation.error.message}
                    </p>
                  )}
                </div>
              )}
              <p className={styles.meta}>
                Version {item.version}
                {item.payments.length
                  ? ' · Unlink payments before materially correcting their transactions or cancelling the obligation.'
                  : ''}
              </p>
            </article>
          ))}
        </section>
      )}
      {query.data && (
        <div className={styles.pagination}>
          <span>
            {query.data.total} obligations · Page {page}
          </span>
          <button
            className={styles.secondary}
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            Previous
          </button>
          <button
            className={styles.secondary}
            disabled={page * 50 >= query.data.total}
            onClick={() => setPage(page + 1)}
          >
            Next
          </button>
        </div>
      )}
    </>
  );
}

function PaymentPicker({
  obligation,
  csrf,
  onDone,
  onLinked,
}: {
  obligation: Obligation;
  csrf: string;
  onDone: () => void;
  onLinked: () => Promise<void>;
}) {
  const [search, setSearch] = useState(''),
    [page, setPage] = useState(1),
    [selected, setSelected] = useState(''),
    [amount, setAmount] = useState(pesos(obligation.remainingCentavos));
  const [key] = useState(() => crypto.randomUUID());
  const query = useQuery({
    queryKey: ['payment-candidates', search, page],
    queryFn: () => getPaymentCandidates(search, page),
  });
  const mutation = useMutation({
    mutationFn: async () => {
      const cents = pesosToCentavos(amount);
      if (cents === null || cents <= 0) throw new Error('Enter a positive allocation.');
      await linkPayment(
        obligation.id,
        {
          transactionId: selected,
          amountCentavos: cents,
          expectedVersion: obligation.version,
          clientRequestId: key,
        },
        csrf,
      );
    },
    onSuccess: async () => {
      await onLinked();
      onDone();
    },
  });
  return (
    <section className={styles.panel} aria-label="Link payment">
      <h2>Link a posted payment to {obligation.provider}</h2>
      <p className={styles.muted}>
        This allocates an existing payment. It does not create another transaction or expense.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          mutation.mutate();
        }}
      >
        <fieldset className={styles.form} disabled={mutation.isPending}>
          <legend className={styles.srOnly}>Payment allocation</legend>
          <label>
            Search posted payments
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </label>
          <label>
            Posted payment
            <select
              required
              value={selected}
              onChange={(e) => {
                setSelected(e.target.value);
                const payment = query.data?.items.find((item) => item.id === e.target.value);
                if (payment)
                  setAmount(
                    pesos(Math.min(payment.availableCentavos, obligation.remainingCentavos)),
                  );
              }}
            >
              <option value="">Choose a payment</option>
              {query.data?.items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.description} · {item.effectiveDate} · {money(item.availableCentavos)}{' '}
                  available
                </option>
              ))}
            </select>
          </label>
          {query.isPending && <p role="status">Loading payment choices…</p>}
          {query.error && (
            <p role="alert" className={styles.error}>
              {query.error.message}
            </p>
          )}
          <label>
            Allocate amount (₱)
            <input
              required
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <div className={styles.actions}>
            <button className={styles.primary}>Link payment</button>
            <button type="button" className={styles.secondary} onClick={onDone}>
              Cancel
            </button>
            <button
              type="button"
              className={styles.secondary}
              disabled={page === 1}
              onClick={() => setPage(page - 1)}
            >
              Previous payments
            </button>
            <button
              type="button"
              className={styles.secondary}
              disabled={!query.data || page * 50 >= query.data.total}
              onClick={() => setPage(page + 1)}
            >
              Next payments
            </button>
          </div>
          {mutation.error && (
            <p role="alert" className={styles.error}>
              {mutation.error.message}
            </p>
          )}
        </fieldset>
      </form>
    </section>
  );
}
function PaymentProposal({
  obligation,
  finance,
  me,
  onDone,
  onStaged,
}: {
  obligation: Obligation;
  finance: Finance;
  me: MeResponse;
  onDone: () => void;
  onStaged: () => Promise<void>;
}) {
  const [key] = useState(() => crypto.randomUUID()),
    [amount, setAmount] = useState(pesos(obligation.remainingCentavos));
  return (
    <>
      <p className={styles.notice}>
        For a credit purchase already recorded, choose Debt repayment and its liability account.
        Only explicit fees count as new spending.
      </p>
      <TransactionForm
        finance={finance}
        me={me}
        existing={null}
        expenses={[]}
        initialDraft={{
          type: 'expense',
          description: `Payment to ${obligation.provider}`.slice(0, 160),
          accountId: null,
          amountCentavos: obligation.remainingCentavos,
          effectiveDate: localDate(me.user!.timezone),
        }}
        extra={
          <label>
            Allocate to {obligation.provider} (₱)
            <input
              required
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
        }
        onSaveDraft={async (input) => {
          const allocation = pesosToCentavos(amount);
          if (allocation === null || allocation <= 0)
            throw new Error('Enter a positive allocation.');
          await stageProposal(
            {
              clientRequestId: key,
              origin: 'manual',
              sourceKey: null,
              sourceLabel: `Payment to ${obligation.provider}`.slice(0, 100),
              sourceExcerpt: '',
              action: {
                kind: 'transaction.create',
                draft: input,
                payment: {
                  obligationId: obligation.id,
                  expectedVersion: obligation.version,
                  amountCentavos: allocation,
                },
              },
            },
            me.csrfToken!,
          );
          await onStaged();
        }}
        onDone={onDone}
      />
    </>
  );
}
