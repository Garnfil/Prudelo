import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  localDate,
  pesosToCentavos,
  transactionInputSchema,
  transactionTypes,
} from '@prudelo/contracts';
import type {
  Finance,
  MeResponse,
  Transaction,
  TransactionInput,
  TransactionDraft,
} from '@prudelo/contracts';
import { saveTransaction } from '../../lib/api';
import styles from './finance.module.css';

import { money, pesos, typeLabels } from '../../lib/finance';

export function TransactionForm({
  finance,
  me,
  existing,
  expenses,
  onDone,
  onCancel,
  initialDraft,
  onSaveDraft,
  extra,
}: {
  finance: Finance;
  me: MeResponse;
  existing: Transaction | null;
  expenses: Transaction[];
  onDone: () => void;
  onCancel?: (() => void) | undefined;
  initialDraft?: TransactionDraft | undefined;
  onSaveDraft?: ((input: TransactionInput) => Promise<void>) | undefined;
  extra?: ReactNode;
}) {
  const [draft, setDraft] = useState<
    Omit<TransactionInput, 'type'> & { type: TransactionInput['type'] | '' }
  >(
    existing
      ? transactionInputSchema.strip().parse(existing)
      : {
          type: initialDraft ? (initialDraft.type ?? '') : 'expense',
          description: initialDraft?.description ?? '',
          effectiveDate: initialDraft
            ? (initialDraft.effectiveDate ?? '')
            : localDate(me.user!.timezone),
          accountId: initialDraft ? (initialDraft.accountId ?? '') : finance.accounts[0]!.id,
          counterAccountId: initialDraft?.counterAccountId ?? null,
          categoryId: initialDraft?.categoryId ?? null,
          refundOfId: initialDraft?.refundOfId ?? null,
          amountCentavos: initialDraft?.amountCentavos ?? 0,
          feeCentavos: initialDraft?.feeCentavos ?? 0,
        },
  );
  const [amount, setAmount] = useState(
    existing
      ? pesos(existing.amountCentavos)
      : initialDraft?.amountCentavos != null
        ? pesos(initialDraft.amountCentavos)
        : '',
  );
  const [fee, setFee] = useState(
    existing ? pesos(existing.feeCentavos) : pesos(initialDraft?.feeCentavos ?? 0),
  );
  const [clientRequestId] = useState(() => crypto.randomUUID());
  const [error, setError] = useState('');
  const client = useQueryClient();
  const paired = ['transfer', 'loan_received', 'loan_repayment'].includes(draft.type);
  const primaryType =
    draft.type === 'loan_received'
      ? 'liability'
      : ['income', 'transfer', 'loan_repayment'].includes(draft.type)
        ? 'asset'
        : null;
  const primary = finance.accounts.filter(
    (account) => !primaryType || account.type === primaryType,
  );
  const counters = finance.accounts.filter(
    (account) =>
      account.id !== draft.accountId &&
      account.type === (draft.type === 'loan_repayment' ? 'liability' : 'asset'),
  );
  const mutation = useMutation({
    mutationFn: async (input: TransactionInput) => {
      if (onSaveDraft) await onSaveDraft(input);
      else
        await saveTransaction(
          input,
          me.csrfToken!,
          existing ? { id: existing.id, expectedVersion: existing.version } : { clientRequestId },
        );
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['finance'] }),
        client.invalidateQueries({ queryKey: ['transactions'] }),
      ]);
      onDone();
    },
  });
  function changeType(type: TransactionInput['type'] | '') {
    const required =
      type === 'loan_received'
        ? 'liability'
        : ['income', 'transfer', 'loan_repayment'].includes(type)
          ? 'asset'
          : null;
    const account =
      finance.accounts.find(
        (item) => (!required || item.type === required) && item.id === draft.accountId,
      ) ?? finance.accounts.find((item) => !required || item.type === required);
    setDraft({
      ...draft,
      type,
      accountId: account?.id ?? '',
      counterAccountId: null,
      categoryId: null,
      refundOfId: null,
    });
    setFee('0.00');
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    const cents = pesosToCentavos(amount),
      fees = paired ? pesosToCentavos(fee) : 0;
    const parsed = transactionInputSchema.safeParse({
      ...draft,
      amountCentavos: cents,
      feeCentavos: fees,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the transaction details.');
      return;
    }
    mutation.mutate(parsed.data);
  }
  return (
    <section
      className={styles.panel}
      aria-label={existing ? 'Correct transaction' : 'New transaction'}
    >
      <h2>
        {onSaveDraft
          ? 'Review transaction details'
          : existing
            ? 'Correct this record'
            : 'Record a transaction'}
      </h2>
      <p className={styles.muted}>
        {onSaveDraft
          ? 'Saving these details leaves the proposal pending. Approval is a separate action.'
          : existing
            ? 'Saving replaces its balance effects and preserves the previous version in the audit trail.'
            : 'Manual records affect your balances when you save.'}
      </p>
      <form onSubmit={submit}>
        <fieldset disabled={mutation.isPending} className={styles.form}>
          <legend className={styles.srOnly}>Transaction details</legend>
          <div className={styles.row}>
            <label>
              Transaction type
              <select
                required
                value={draft.type}
                onChange={(e) => changeType(e.target.value as TransactionInput['type'])}
              >
                <option value="">Choose a type</option>
                {transactionTypes.map((type) => (
                  <option key={type} value={type}>
                    {typeLabels[type]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Date
              <input
                type="date"
                required
                min={me.user!.importStartDate!}
                max={localDate(me.user!.timezone)}
                value={draft.effectiveDate}
                onChange={(e) => setDraft({ ...draft, effectiveDate: e.target.value })}
              />
            </label>
          </div>
          <label>
            Description
            <input
              required
              maxLength={160}
              placeholder="e.g. Groceries, salary, or a payment"
              value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            />
          </label>
          <div className={styles.row}>
            <label>
              {draft.type === 'loan_received'
                ? 'Loan account'
                : paired
                  ? 'From account'
                  : 'Account'}
              <select
                required
                value={draft.accountId}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    accountId: e.target.value,
                    counterAccountId: null,
                    refundOfId: null,
                  })
                }
              >
                <option value="">Choose an account</option>
                {primary.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </select>
            </label>
            {paired && (
              <label>
                {draft.type === 'loan_received' ? 'Receive into' : 'To account'}
                <select
                  required
                  value={draft.counterAccountId ?? ''}
                  onChange={(e) => setDraft({ ...draft, counterAccountId: e.target.value })}
                >
                  <option value="">Choose an account</option>
                  {counters.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className={styles.row}>
            <label>
              {paired ? 'Principal / transfer amount (₱)' : 'Amount (₱)'}
              <input
                required
                inputMode="decimal"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
            {paired && (
              <label>
                {draft.type === 'loan_received' ? 'Fee withheld (₱)' : 'Fees / interest (₱)'}
                <input
                  required
                  inputMode="decimal"
                  value={fee}
                  onChange={(e) => setFee(e.target.value)}
                />
              </label>
            )}
          </div>
          <label>
            {paired ? 'Fee category' : 'Category'}
            <select
              value={draft.categoryId ?? ''}
              onChange={(e) => setDraft({ ...draft, categoryId: e.target.value || null })}
            >
              <option value="">Uncategorized</option>
              {finance.categories
                .filter(
                  (category) => category.type === (draft.type === 'income' ? 'income' : 'expense'),
                )
                .map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
            </select>
          </label>
          {draft.type === 'refund' && (
            <label>
              Original expense (optional)
              <select
                value={draft.refundOfId ?? ''}
                onChange={(e) => {
                  const original = expenses.find((item) => item.id === e.target.value);
                  setDraft({
                    ...draft,
                    refundOfId: original?.id ?? null,
                    accountId: original?.accountId ?? draft.accountId,
                    categoryId: original?.categoryId ?? null,
                  });
                }}
              >
                <option value="">Unlinked refund</option>
                {draft.refundOfId && !expenses.some((item) => item.id === draft.refundOfId) && (
                  <option value={draft.refundOfId}>Previously linked expense</option>
                )}
                {expenses.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.effectiveDate} · {item.description} · {money(item.amountCentavos)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {paired && (
            <p className={styles.notice}>
              Transfers and principal do not count as income or spending. Explicit fees and interest
              count as expenses.
              {draft.type === 'loan_received' ? ' The fee is deducted from the cash received.' : ''}
            </p>
          )}
          {extra}
          {(error || mutation.error) && (
            <p role="alert" className={styles.error}>
              {error || mutation.error?.message}
            </p>
          )}
          <div className={styles.actions}>
            <button className={styles.primary} type="submit">
              {mutation.isPending
                ? 'Saving…'
                : onSaveDraft
                  ? 'Save proposal'
                  : existing
                    ? 'Save correction'
                    : 'Save transaction'}
            </button>
            <button className={styles.secondary} type="button" onClick={onCancel ?? onDone}>
              Cancel
            </button>
          </div>
        </fieldset>
      </form>
    </section>
  );
}
