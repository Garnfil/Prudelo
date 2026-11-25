import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { obligationInputSchema, pesosToCentavos, localDate } from '@prudelo/contracts';
import type { ObligationInput, ObligationDraft } from '@prudelo/contracts';
import { pesos } from '../../lib/finance';
import styles from '../transactions/finance.module.css';

export function ObligationForm({
  draft,
  timezone,
  proposal = false,
  onSave,
  onDone,
}: {
  draft?: ObligationDraft | undefined;
  timezone: string;
  proposal?: boolean;
  onSave: (input: ObligationInput) => Promise<void>;
  onDone: () => void;
}) {
  const [provider, setProvider] = useState(draft?.provider ?? '');
  const [amount, setAmount] = useState(
    draft?.amountDueCentavos != null ? pesos(draft.amountDueCentavos) : '',
  );
  const [date, setDate] = useState(draft ? (draft.dueDate ?? '') : localDate(timezone));
  const mutation = useMutation({
    mutationFn: async () => {
      const parsed = obligationInputSchema.safeParse({
        provider,
        amountDueCentavos: pesosToCentavos(amount),
        dueDate: date,
      });
      if (!parsed.success)
        throw new Error(parsed.error.issues[0]?.message ?? 'Check the obligation details.');
      await onSave(parsed.data);
    },
    onSuccess: onDone,
  });
  return (
    <section className={styles.panel} aria-label="Obligation editor">
      <h2>{proposal ? 'Obligation proposal details' : 'Obligation details'}</h2>
      <p className={styles.muted}>
        {proposal
          ? 'Saving keeps this proposal pending. Approve separately to add it to obligations.'
          : 'Track an amount due. This does not create an expense, liability movement, or payment.'}
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          mutation.mutate();
        }}
      >
        <fieldset disabled={mutation.isPending} className={styles.form}>
          <legend className={styles.srOnly}>Obligation details</legend>
          <label>
            Provider
            <input
              required
              maxLength={100}
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
            />
          </label>
          <div className={styles.row}>
            <label>
              Amount due (₱)
              <input
                required
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
            <label>
              Due date
              <input required type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
          </div>
          {mutation.error && (
            <p role="alert" className={styles.error}>
              {mutation.error.message}
            </p>
          )}
          <div className={styles.actions}>
            <button type="submit" className={styles.primary}>
              {mutation.isPending ? 'Saving…' : proposal ? 'Save proposal' : 'Save obligation'}
            </button>
            <button type="button" className={styles.secondary} onClick={onDone}>
              Cancel
            </button>
          </div>
        </fieldset>
      </form>
    </section>
  );
}
