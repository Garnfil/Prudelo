import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { localDate, pesosToCentavos } from '@prudelo/contracts';
import type { Budget, MeResponse } from '@prudelo/contracts';
import { NavLink } from 'react-router-dom';
import { getFinance, saveBudget } from '../../lib/api';
import { money, pesos } from '../../lib/finance';
import styles from '../transactions/finance.module.css';

export function BudgetPage({ me }: { me: MeResponse }) {
  const [date, setDate] = useState(() => localDate(me.user!.timezone));
  const query = useQuery({ queryKey: ['finance', date], queryFn: () => getFinance(date) });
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
  return (
    <>
      <div className={styles.title}>
        <div>
          <span className={styles.eyebrow}>A LITTLE ROOM TO PLAN</span>
          <h1>Your weekly budget.</h1>
          <p className={styles.muted}>
            Calculated from posted records. Transfers and loan principal are excluded.
          </p>
        </div>
      </div>
      <label className={styles.weekPicker}>
        A date in the week
        <input
          type="date"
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
      {query.isPending ? (
        <p role="status">Loading the week…</p>
      ) : query.error ? (
        <p role="alert" className={styles.error}>
          {query.error.message}
        </p>
      ) : (
        <>
          <BudgetSummary budget={query.data.budget} />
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
          <section className={styles.panel}>
            <h2>Spending by category</h2>
            <p className={styles.muted}>
              {query.data.budget.weekStart} – {query.data.budget.weekEnd} · {me.user!.timezone}
            </p>
            {query.data.budget.categories.length ? (
              query.data.budget.categories.map((category) => (
                <div className={styles.categoryRow} key={category.name}>
                  <span>{category.name}</span>
                  <strong>{money(category.expenseCentavos)}</strong>
                </div>
              ))
            ) : (
              <p className={styles.empty}>No posted expenses for this week.</p>
            )}
            <p className={styles.notice}>
              Refunds reduce spending in the week they are received. Negative spending can increase
              the remaining allowance. Outstanding obligations appear separately above.
            </p>
          </section>
        </>
      )}
    </>
  );
}
export function BudgetSummary({ budget }: { budget: Budget }) {
  return (
    <section className={styles.stats} aria-label="Weekly budget summary">
      <div>
        <span>Weekly limit</span>
        <strong>{money(budget.limitCentavos)}</strong>
      </div>
      <div>
        <span>Net spending</span>
        <strong>{money(budget.spentCentavos)}</strong>
      </div>
      <div>
        <span>{budget.remainingCentavos < 0 ? 'Over budget' : 'Remaining'}</span>
        <strong className={budget.remainingCentavos < 0 ? styles.error : undefined}>
          {money(budget.remainingCentavos)}
        </strong>
      </div>
      <p>
        {budget.weekStart} – {budget.weekEnd} · Income {money(budget.incomeCentavos)}
      </p>
    </section>
  );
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
