import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { pesosToCentavos, localDate, accountMutationSchema } from '@prudelo/contracts';
import type { Finance, MeResponse, BalanceAccount } from '@prudelo/contracts';
import { saveAccount } from '../../lib/api';
import { money, pesos } from '../../lib/finance';
import styles from '../transactions/finance.module.css';

export function AccountsPage({ finance, me }: { finance: Finance; me: MeResponse }) {
  const [editor, setEditor] = useState<{ account: BalanceAccount | null } | null>(null);
  return (
    <>
      <div className={styles.title}>
        <div>
          <span className={styles.eyebrow}>YOUR RECORDED BALANCES</span>
          <h1>Your accounts.</h1>
          <p className={styles.muted}>
            Opening balances plus posted movements. These are not live bank balances.
          </p>
        </div>
        <button className={styles.primary} onClick={() => setEditor({ account: null })}>
          Add account
        </button>
      </div>
      {editor && (
        <AccountEditor
          key={editor.account?.id ?? 'new'}
          account={editor.account}
          me={me}
          onDone={() => setEditor(null)}
        />
      )}
      <section className={styles.list} aria-label="Saved accounts">
        {finance.accounts.map((account) => (
          <article className={styles.transaction} key={account.id}>
            <div className={styles.transactionHead}>
              <div>
                <span className={styles.meta}>
                  {account.type === 'asset'
                    ? 'Bank, wallet, or cash'
                    : account.balanceCentavos > 0
                      ? 'Credit balance'
                      : 'Amount owed'}
                </span>
                <h2>{account.name}</h2>
                <p className={styles.muted}>
                  Opening {money(account.openingBalanceCentavos)} · {account.openingDate}
                </p>
              </div>
              <strong className={styles.balance}>
                {money(
                  account.type === 'liability'
                    ? Math.abs(account.balanceCentavos)
                    : account.balanceCentavos,
                )}
              </strong>
            </div>
            <button className={styles.textButton} onClick={() => setEditor({ account })}>
              Edit opening details
            </button>
          </article>
        ))}
      </section>
    </>
  );
}
function AccountEditor({
  account,
  me,
  onDone,
}: {
  account: BalanceAccount | null;
  me: MeResponse;
  onDone: () => void;
}) {
  const [name, setName] = useState(account?.name ?? '');
  const [type, setType] = useState<'asset' | 'liability'>(account?.type ?? 'asset');
  const [openingDate, setDate] = useState(account?.openingDate ?? me.user!.importStartDate!);
  const [balance, setBalance] = useState(
    account
      ? pesos(
          account.type === 'liability'
            ? -account.openingBalanceCentavos
            : account.openingBalanceCentavos,
        )
      : '0.00',
  );
  const [error, setError] = useState('');
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: async () => {
      const cents = pesosToCentavos(balance);
      const input = accountMutationSchema.safeParse({
        name,
        type,
        openingDate,
        openingBalanceCentavos:
          cents === null ? null : type === 'liability' ? -Math.abs(cents) : cents,
      });
      if (!input.success)
        throw new Error(input.error.issues[0]?.message ?? 'Check the account details.');
      return saveAccount(input.data, me.csrfToken!, account?.id);
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['finance'] }),
        client.invalidateQueries({ queryKey: ['me'] }),
      ]);
      onDone();
    },
  });
  return (
    <section className={styles.panel} aria-label="Account editor">
      <h2>{account ? 'Correct opening details' : 'Add an account'}</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setError('');
          mutation.mutate();
        }}
      >
        <fieldset disabled={mutation.isPending} className={styles.form}>
          <legend className={styles.srOnly}>Account details</legend>
          <label>
            Account name
            <input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className={styles.row}>
            <label>
              Account type
              <select value={type} onChange={(e) => setType(e.target.value as typeof type)}>
                <option value="asset">Bank, wallet, or cash</option>
                <option value="liability">Credit or loan</option>
              </select>
            </label>
            <label>
              Opening date
              <input
                required
                type="date"
                min={me.user!.importStartDate!}
                max={localDate(me.user!.timezone)}
                value={openingDate}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
          </div>
          <label>
            {type === 'liability' ? 'Opening amount owed (₱)' : 'Opening balance (₱)'}
            <input
              required
              inputMode="decimal"
              value={balance}
              onChange={(e) => setBalance(e.target.value)}
            />
          </label>
          {account && (
            <label className={styles.confirm}>
              <input type="checkbox" required />I understand that correcting an opening balance
              changes the recorded balance. This correction will be audited.
            </label>
          )}
          {(error || mutation.error) && (
            <p role="alert" className={styles.error}>
              {error || mutation.error?.message}
            </p>
          )}
          <div className={styles.actions}>
            <button className={styles.primary}>
              {mutation.isPending ? 'Saving…' : 'Save account'}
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
