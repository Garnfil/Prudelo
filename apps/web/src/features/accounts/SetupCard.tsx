import { useFieldArray, useForm, useWatch } from 'react-hook-form';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  defaultImportStartDate,
  pesosToCentavos,
  setupSchema,
  timezoneSchema,
} from '@prudelo/contracts';
import type { MeResponse } from '@prudelo/contracts';
import { Plus, Trash2, ArrowRight, LockKeyhole } from 'lucide-react';
import { saveSetup } from '../../lib/api';
import styles from './SetupCard.module.css';

type FormValues = {
  timezone: string;
  importStartDate: string;
  weeklyLimit: string;
  accounts: { name: string; type: 'asset' | 'liability'; openingBalance: string }[];
};
const validMoney = (value: string) =>
  pesosToCentavos(value) !== null || 'Use a valid peso amount with up to two decimals.';

export function SetupCard({ me }: { me: MeResponse }) {
  const queryClient = useQueryClient();
  const form = useForm<FormValues>({
    defaultValues: {
      timezone: me.user?.timezone ?? 'Asia/Manila',
      importStartDate: defaultImportStartDate(me.user?.timezone ?? 'Asia/Manila'),
      weeklyLimit: '',
      accounts: [{ name: '', type: 'asset', openingBalance: '0.00' }],
    },
  });
  const { fields, append, remove } = useFieldArray({ control: form.control, name: 'accounts' });
  const watchedAccounts = useWatch({ control: form.control, name: 'accounts' });
  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const input = setupSchema.parse({
        timezone: values.timezone,
        importStartDate: values.importStartDate,
        weeklyLimitCentavos: pesosToCentavos(values.weeklyLimit),
        accounts: values.accounts.map((account) => ({
          name: account.name,
          type: account.type,
          openingBalanceCentavos:
            account.type === 'liability'
              ? -Math.abs(pesosToCentavos(account.openingBalance)!)
              : pesosToCentavos(account.openingBalance),
        })),
      });
      return saveSetup(input, me.csrfToken!);
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['me'], data);
    },
  });
  const errors = form.formState.errors;

  return (
    <section className={styles.card} aria-labelledby="setup-title">
      <span className={styles.step}>LET’S START WITH THE BASICS</span>
      <h2 id="setup-title">Make this space yours.</h2>
      <p className={styles.description}>
        Choose where your records begin, then add the accounts you want to track. You can connect
        Gmail later.
      </p>
      <form onSubmit={form.handleSubmit((values) => mutation.mutate(values))}>
        <fieldset disabled={mutation.isPending} className={styles.fields}>
          <legend className={styles.srOnly}>Workspace setup</legend>
          <div className={styles.row}>
            <label>
              Timezone
              <input
                list="timezone-options"
                {...form.register('timezone', {
                  validate: (value) =>
                    timezoneSchema.safeParse(value).success || 'Enter a valid timezone.',
                })}
                aria-invalid={Boolean(errors.timezone)}
              />
              {errors.timezone && <span className={styles.error}>{errors.timezone.message}</span>}
            </label>
            <datalist id="timezone-options">
              <option value="Asia/Manila" />
              <option value="UTC" />
              <option value="Asia/Singapore" />
            </datalist>
            <label>
              Start date
              <input
                type="date"
                {...form.register('importStartDate', { required: 'Choose a start date.' })}
                aria-invalid={Boolean(errors.importStartDate)}
              />
              <small>Balances are for the beginning of this date.</small>
              {errors.importStartDate && (
                <span className={styles.error}>{errors.importStartDate.message}</span>
              )}
            </label>
          </div>
          <div className={styles.accountsHeading}>
            <h3>Your accounts</h3>
            <span>PHP only</span>
          </div>
          {fields.map((field, index) => (
            <fieldset key={field.id} className={styles.account}>
              <legend>Account {index + 1}</legend>
              <div className={styles.accountTop}>
                <label>
                  Account name
                  <input
                    placeholder="e.g. BPI, GCash, or Cash"
                    maxLength={80}
                    {...form.register(`accounts.${index}.name`, {
                      required: 'Enter an account name.',
                      validate: (value) => value.trim().length > 0 || 'Enter an account name.',
                    })}
                    aria-invalid={Boolean(errors.accounts?.[index]?.name)}
                  />
                  {errors.accounts?.[index]?.name && (
                    <span className={styles.error}>{errors.accounts[index]?.name?.message}</span>
                  )}
                </label>
                {fields.length > 1 && (
                  <button
                    type="button"
                    className={styles.remove}
                    aria-label={`Remove account ${index + 1}`}
                    onClick={() => remove(index)}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                )}
              </div>
              <div className={styles.row}>
                <label>
                  Account type
                  <select {...form.register(`accounts.${index}.type`)}>
                    <option value="asset">Bank, wallet, or cash</option>
                    <option value="liability">Credit or loan</option>
                  </select>
                </label>
                <label>
                  {watchedAccounts[index]?.type === 'liability'
                    ? 'Amount owed (₱)'
                    : 'Opening balance (₱)'}
                  <input
                    inputMode="decimal"
                    {...form.register(`accounts.${index}.openingBalance`, { validate: validMoney })}
                    aria-invalid={Boolean(errors.accounts?.[index]?.openingBalance)}
                  />
                  {errors.accounts?.[index]?.openingBalance && (
                    <span className={styles.error}>
                      {errors.accounts[index]?.openingBalance?.message}
                    </span>
                  )}
                </label>
              </div>
            </fieldset>
          ))}
          <button
            type="button"
            className={styles.addAccount}
            disabled={fields.length >= 20}
            onClick={() => append({ name: '', type: 'asset', openingBalance: '0.00' })}
          >
            <Plus size={16} aria-hidden="true" />
            Add another account
          </button>
          <label className={styles.weekly}>
            Weekly spending limit (₱)
            <input
              placeholder="e.g. 3000.00"
              inputMode="decimal"
              {...form.register('weeklyLimit', {
                validate: (value) =>
                  (validMoney(value) === true && pesosToCentavos(value)! >= 0) ||
                  'Enter a weekly limit of zero or more.',
              })}
              aria-invalid={Boolean(errors.weeklyLimit)}
            />
            <small>Your limit applies to Monday–Sunday. It won’t change automatically.</small>
            {errors.weeklyLimit && (
              <span className={styles.error}>{errors.weeklyLimit.message}</span>
            )}
          </label>
          {mutation.error && (
            <p role="alert" className={styles.error}>
              {mutation.error instanceof Error && mutation.error.name !== 'ZodError'
                ? mutation.error.message
                : 'Check your account names and amounts. Each account needs a unique name.'}
            </p>
          )}
          <button type="submit" className={styles.submit}>
            {mutation.isPending ? 'Saving your workspace…' : 'Save and continue'}
            <ArrowRight size={17} aria-hidden="true" />
          </button>
          <p className={styles.privacy}>
            <LockKeyhole size={12} aria-hidden="true" />
            This saves your setup only. No emails are imported.
          </p>
        </fieldset>
      </form>
    </section>
  );
}
