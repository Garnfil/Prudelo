import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { localDate, pesosToCentavos } from '@prudelo/contracts';
import type { Budget, MeResponse, TransactionDraft, TransactionInput } from '@prudelo/contracts';
import { NavLink } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Plus, X } from 'lucide-react';
import { getFinance, getTransactions, saveBudget } from '../../lib/api';
import { money, pesos } from '../../lib/finance';
import { TransactionForm } from '../transactions/TransactionForm';
import styles from '../transactions/finance.module.css';

export function BudgetPage({ me }: { me: MeResponse }) {
  const [date, setDate] = useState(() => localDate(me.user!.timezone));
  const query = useQuery({ queryKey: ['finance', date], queryFn: () => getFinance(date) });
  const [entryType, setEntryType] = useState<TransactionInput['type'] | null>(null);
  const expenses = useQuery({
    queryKey: [
      'transactions',
      'budget-entry-expenses',
      query.data?.budget.weekStart,
      query.data?.budget.weekEnd,
    ],
    queryFn: () =>
      getTransactions({
        from: query.data!.budget.weekStart,
        to: query.data!.budget.weekEnd,
        status: 'posted',
        type: 'expense',
        page: '1',
      }),
    enabled: Boolean(entryType && query.data),
  });
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!entryType) return;
    dialogRef.current?.showModal();
  }, [entryType]);
  const advice = useQuery({
    queryKey: ['budget-advice', date],
    queryFn: async () => {
      const response = await fetch(`/api/budget/advice?date=${date}`, { cache: 'no-store' });
      if (!response.ok) throw new Error('Could not load saved budget advice.');
      return response.json() as Promise<{
        advice: string | null;
        generatedAt: string | null;
        stale: boolean;
        available: boolean;
        facts?: {
          outstandingObligations: number;
          outstandingItems: {
            id: string;
            provider: string;
            dueDate: string;
            remainingCentavos: number;
            status: string;
          }[];
        };
      }>;
    },
    staleTime: 0,
    refetchOnMount: 'always',
  });
  const [adviceBusy, setAdviceBusy] = useState(false),
    [adviceError, setAdviceError] = useState('');
  async function generateAdvice() {
    setAdviceBusy(true);
    setAdviceError('');
    try {
      const response = await fetch('/api/budget/advice', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken! },
        body: JSON.stringify({ date }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.error?.message ?? 'Could not generate budget advice.');
      }
      await advice.refetch();
    } catch (error) {
      setAdviceError(error instanceof Error ? error.message : 'Could not generate budget advice.');
    } finally {
      setAdviceBusy(false);
    }
  }
  function shiftWeek(direction: number) {
    const next = new Date(`${date}T12:00:00.000Z`);
    next.setUTCDate(next.getUTCDate() + direction * 7);
    const today = localDate(me.user!.timezone);
    setAdviceError('');
    setDate(next.toISOString().slice(0, 10) > today ? today : next.toISOString().slice(0, 10));
  }
  return (
    <>
      <div className={styles.title}>
        <div>
          <h1>Weekly budget</h1>
        </div>
        <div className={styles.budgetActions}>
          <button
            className={styles.secondary}
            disabled={query.isPending || Boolean(query.error)}
            onClick={() => setEntryType('income')}
          >
            <Plus size={16} /> Add income
          </button>
          <button
            className={styles.primary}
            disabled={query.isPending || Boolean(query.error)}
            onClick={() => setEntryType('expense')}
          >
            <Plus size={16} /> Add expense
          </button>
        </div>
      </div>
      <div className={styles.weekControls} aria-label="Choose budget week">
        <button
          className={styles.weekArrow}
          type="button"
          aria-label="Previous week"
          disabled={adviceBusy}
          onClick={() => shiftWeek(-1)}
        >
          <ArrowLeft size={17} />
        </button>
        <label className={styles.weekPicker}>
          <span>
            {query.data
              ? weekLabel(query.data.budget.weekStart, query.data.budget.weekEnd)
              : weekLabel(date, date)}
          </span>
          <input
            type="date"
            aria-label="Pick a date in the week"
            value={date}
            disabled={adviceBusy}
            onChange={(e) => {
              if (e.target.value) {
                setAdviceError('');
                setDate(e.target.value);
              }
            }}
          />
        </label>
        <button
          className={styles.weekArrow}
          type="button"
          aria-label="Next week"
          disabled={adviceBusy || date >= localDate(me.user!.timezone)}
          onClick={() => shiftWeek(1)}
        >
          <ArrowRight size={17} />
        </button>
      </div>
      {query.isPending ? (
        <p role="status">Loading the week…</p>
      ) : query.error ? (
        <p role="alert" className={styles.error}>
          {query.error.message}
        </p>
      ) : (
        <>
          <BudgetSummary budget={query.data.budget} />
          <section className={styles.categoryPanel} aria-label="Spending by category">
            <div className={styles.sectionHeading}>
              <div>
                <h2>Spending by category</h2>
                <p className={styles.muted}>Posted spending this week</p>
              </div>
              <NavLink to="/transactions">All transactions</NavLink>
            </div>
            {query.data.budget.categories.length ? (
              query.data.budget.categories.map((category) => {
                const maximum = Math.max(
                  ...query.data!.budget.categories.map((item) => item.expenseCentavos),
                  1,
                );
                return (
                  <div className={styles.budgetCategory} key={category.name}>
                    <div>
                      <span>{category.name}</span>
                      <strong>{money(category.expenseCentavos)}</strong>
                    </div>
                    <div className={styles.categoryTrack}>
                      <span
                        style={{
                          width: `${Math.max(0, (category.expenseCentavos / maximum) * 100)}%`,
                        }}
                      />
                    </div>
                  </div>
                );
              })
            ) : (
              <p className={styles.empty}>No posted expenses for this week.</p>
            )}
            <p className={styles.refundNote}>
              Refunds reduce spending in the week they are received. Outstanding obligations are
              shown separately.
            </p>
          </section>
          <BudgetEditor
            key={`${query.data.budget.weekStart}-${query.data.budget.limitCentavos}`}
            budget={query.data.budget}
            csrf={me.csrfToken!}
          />
          <section className={styles.panel}>
            <h2>Budget observations</h2>
            {advice.data?.facts?.outstandingItems.length ? (
              <div>
                <h3>Outstanding obligations</h3>
                {advice.data.facts.outstandingItems.map((item) => (
                  <p key={item.id}>
                    {item.provider} · due {item.dueDate} · {money(item.remainingCentavos)} remaining
                    ({item.status})
                  </p>
                ))}
                <p>
                  <NavLink to="/obligations">
                    View all {advice.data.facts.outstandingObligations} obligations →
                  </NavLink>
                </p>
              </div>
            ) : (
              advice.data?.facts && <p className={styles.muted}>No outstanding obligations.</p>
            )}
            {advice.data?.stale && <p role="status">Saved advice is out of date.</p>}
            {advice.data?.advice && <p>{advice.data.advice}</p>}
            {advice.data?.generatedAt && (
              <p className={styles.muted}>
                Generated {new Date(advice.data.generatedAt).toLocaleString()}
              </p>
            )}
            {advice.isPending && <p role="status">Loading budget observations…</p>}
            {advice.isError && (
              <p role="alert" className={styles.error}>
                {advice.error.message}
              </p>
            )}
            {advice.data?.available === false && (
              <p className={styles.muted}>
                AI is unavailable. Your recorded totals are shown above.
              </p>
            )}
            <button
              className={styles.primary}
              type="button"
              disabled={adviceBusy || !advice.data?.available}
              onClick={() => void generateAdvice()}
            >
              {adviceBusy
                ? 'Generating…'
                : advice.data?.advice
                  ? 'Refresh observations'
                  : 'Get observations'}
            </button>
            {adviceError && (
              <p role="alert" className={styles.error}>
                {adviceError}
              </p>
            )}
          </section>
        </>
      )}
      {entryType && query.data && (
        <dialog
          ref={dialogRef}
          className={styles.entryDialog}
          aria-label={entryType === 'income' ? 'Add income' : 'Add expense'}
          onClose={() => setEntryType(null)}
        >
          <button
            className={styles.dialogClose}
            type="button"
            aria-label="Close transaction form"
            onClick={() => dialogRef.current?.close()}
          >
            <X size={19} />
          </button>
          <TransactionForm
            key={`${entryType}-${date}`}
            finance={query.data}
            me={me}
            existing={null}
            expenses={(expenses.data?.items ?? []).filter(
              (item) => item.type === 'expense' && item.status === 'posted',
            )}
            initialDraft={
              {
                type: entryType,
                effectiveDate: date,
                accountId:
                  query.data.accounts.find(
                    (account) => entryType !== 'income' || account.type === 'asset',
                  )?.id ??
                  query.data.accounts[0]?.id ??
                  '',
              } as TransactionDraft
            }
            onDone={() => {
              dialogRef.current?.close();
              void advice.refetch();
            }}
            onCancel={() => dialogRef.current?.close()}
          />
        </dialog>
      )}
    </>
  );
}
export function BudgetSummary({ budget }: { budget: Budget }) {
  const used =
    budget.limitCentavos > 0
      ? Math.max(0, Math.min(100, (budget.spentCentavos / budget.limitCentavos) * 100))
      : budget.spentCentavos > 0
        ? 100
        : 0;
  return (
    <section
      className={`${styles.budgetHero} ${budget.remainingCentavos < 0 ? styles.overBudget : ''}`}
      aria-label="Weekly budget summary"
    >
      <div className={styles.heroWave} aria-hidden="true">
        <svg viewBox="0 0 520 260" preserveAspectRatio="none">
          <path d="M0 170C90 100 144 217 234 140S388 74 520 120" />
          <path d="M0 197C98 123 155 238 250 162S400 102 520 145" />
          <path d="M0 226C103 150 164 263 260 188S410 128 520 171" />
          <path d="M0 145C89 78 140 194 225 118S389 52 520 94" />
          <path d="M0 115C78 56 129 166 214 89S370 24 520 65" />
        </svg>
      </div>
      <div className={styles.heroTop}>
        <span>{budget.remainingCentavos < 0 ? 'Over budget' : 'Remaining this week'}</span>
        <strong>{money(budget.remainingCentavos)}</strong>
      </div>
      <div className={styles.heroProgress}>
        <span style={{ width: `${used}%` }} />
      </div>
      <p className={styles.heroFoot}>
        <span>
          {money(budget.spentCentavos)} spent of {money(budget.limitCentavos)}
        </span>
        <span>Income {money(budget.incomeCentavos)}</span>
      </p>
    </section>
  );
}
function weekLabel(start: string, end: string) {
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', timeZone: 'UTC' };
  const first = new Date(`${start}T12:00:00.000Z`);
  const last = new Date(`${end}T12:00:00.000Z`);
  const year = last.getUTCFullYear();
  return first.getUTCMonth() === last.getUTCMonth()
    ? `${new Intl.DateTimeFormat('en-US', options).format(first)} – ${new Intl.DateTimeFormat('en-US', { day: 'numeric', timeZone: 'UTC' }).format(last)}, ${year}`
    : `${new Intl.DateTimeFormat('en-US', options).format(first)} – ${new Intl.DateTimeFormat('en-US', { ...options, year: 'numeric' }).format(last)}`;
}
function BudgetEditor({ budget, csrf }: { budget: Budget; csrf: string }) {
  const [limit, setLimit] = useState(pesos(budget.limitCentavos));
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => {
      const cents = pesosToCentavos(limit);
      if (cents === null || cents < 0)
        throw new Error('Enter a limit of zero or more with up to two decimals.');
      return saveBudget(budget.weekStart, cents, csrf);
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['finance'] }),
        client.invalidateQueries({ queryKey: ['budget-advice'] }),
      ]);
    },
  });
  return (
    <section className={styles.panel}>
      <h2>Set this week’s limit</h2>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <label>
          Limit for {budget.weekStart} (₱)
          <input
            required
            inputMode="decimal"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
        </label>
        <p className={styles.muted}>
          This saves an override for this week only. Other weeks keep their own limits or your
          original setup limit.
        </p>
        <button className={styles.primary} disabled={mutation.isPending}>
          {mutation.isPending ? 'Saving…' : 'Save weekly limit'}
        </button>
        {mutation.error && (
          <p role="alert" className={styles.error}>
            {mutation.error.message}
          </p>
        )}
      </form>
    </section>
  );
}
