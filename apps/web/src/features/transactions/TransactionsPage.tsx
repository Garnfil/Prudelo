import { useState } from 'react';
import { Ban, FilePenLine, Pencil, Trash2 } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { Finance, MeResponse, Transaction } from '@prudelo/contracts';
import { transactionTypes } from '@prudelo/contracts';
import {
  deleteVoidedTransaction,
  getTransactions,
  saveCategory,
  voidTransaction,
} from '../../lib/api';
import { TransactionForm } from './TransactionForm';
import { stageProposal } from '../../lib/review-api';
import { money, typeLabels } from '../../lib/finance';
import styles from './finance.module.css';

export function TransactionsPage({ finance, me }: { finance: Finance; me: MeResponse }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedRecord = searchParams.get('id');
  const [filters, setFilters] = useState({
    from: '',
    to: '',
    accountId: '',
    categoryId: '',
    type: '',
    q: '',
    status: 'posted',
    page: '1',
  });
  const [editor, setEditor] = useState<{
    transaction: Transaction | null;
    reviewKey?: string;
  } | null>(null);
  const [voiding, setVoiding] = useState<Transaction | null>(null);
  const [deleting, setDeleting] = useState<Transaction | null>(null);
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['transactions', filters, linkedRecord],
    queryFn: () => getTransactions(linkedRecord ? { id: linkedRecord, status: 'all' } : filters),
  });
  const voidMutation = useMutation({
    mutationFn: (record: Transaction) => voidTransaction(record.id, record.version, me.csrfToken!),
    onSuccess: async () => {
      setVoiding(null);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['transactions'] }),
        client.invalidateQueries({ queryKey: ['finance'] }),
      ]);
    },
  });
  const deleteMutation = useMutation({
    mutationFn: (record: Transaction) =>
      deleteVoidedTransaction(record.id, record.version, me.csrfToken!),
    onSuccess: async (_result, record) => {
      setDeleting(null);
      if (
        filters.status === 'voided' &&
        !linkedRecord &&
        query.data?.items.length === 1 &&
        query.data.items[0]?.id === record.id &&
        query.data.page > 1
      )
        change('page', String(query.data.page - 1));
      await Promise.all([
        client.invalidateQueries({ queryKey: ['transactions'] }),
        client.invalidateQueries({ queryKey: ['finance'] }),
      ]);
    },
  });
  const change = (key: keyof typeof filters, value: string) => {
    setDeleting(null);
    setFilters({ ...filters, [key]: value, ...(key === 'page' ? {} : { page: '1' }) });
  };
  return (
    <>
      <div className={styles.title}>
        <div>
          <span className={styles.eyebrow}>YOUR MONEY, RECORDED</span>
          <h1>Transactions.</h1>
          <p className={styles.muted}>Income, spending, and movements between your accounts.</p>
        </div>
        <button className={styles.primary} onClick={() => setEditor({ transaction: null })}>
          Add transaction
        </button>
      </div>
      {editor && (
        <TransactionForm
          key={`${editor.transaction?.id ?? 'new'}-${editor.reviewKey ?? 'manual'}`}
          finance={finance}
          me={me}
          existing={editor.reviewKey ? null : editor.transaction}
          initialDraft={editor.reviewKey && editor.transaction ? editor.transaction : undefined}
          onSaveDraft={
            editor.reviewKey && editor.transaction
              ? async (input) => {
                  await stageProposal(
                    {
                      clientRequestId: editor.reviewKey!,
                      origin: 'manual',
                      sourceLabel: `Correction: ${input.description}`.slice(0, 100),
                      sourceKey: null,
                      sourceExcerpt: '',
                      action: {
                        kind: 'transaction.correct',
                        transactionId: editor.transaction!.id,
                        expectedVersion: editor.transaction!.version,
                        draft: input,
                      },
                    },
                    me.csrfToken!,
                  );
                  await client.invalidateQueries({ queryKey: ['review'] });
                }
              : undefined
          }
          expenses={(query.data?.items ?? []).filter(
            (item) => item.type === 'expense' && item.status === 'posted',
          )}
          onDone={() => setEditor(null)}
        />
      )}
      {linkedRecord ? (
        <button
          className={styles.secondary}
          type="button"
          onClick={() => {
            setDeleting(null);
            setSearchParams({});
          }}
        >
          Show all transactions
        </button>
      ) : (
        <section className={styles.filters} aria-label="Transaction filters">
          <label>
            Search
            <input
              value={filters.q}
              onChange={(e) => change('q', e.target.value)}
              placeholder="Description"
            />
          </label>
          <label>
            From date
            <input
              type="date"
              value={filters.from}
              onChange={(e) => change('from', e.target.value)}
            />
          </label>
          <label>
            To date
            <input type="date" value={filters.to} onChange={(e) => change('to', e.target.value)} />
          </label>
          <label>
            Filter account
            <select value={filters.accountId} onChange={(e) => change('accountId', e.target.value)}>
              <option value="">All accounts</option>
              {finance.accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Filter type
            <select value={filters.type} onChange={(e) => change('type', e.target.value)}>
              <option value="">All types</option>
              {transactionTypes.map((type) => (
                <option key={type} value={type}>
                  {typeLabels[type]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Filter category
            <select
              value={filters.categoryId}
              onChange={(e) => change('categoryId', e.target.value)}
            >
              <option value="">All categories</option>
              {finance.categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Status
            <select value={filters.status} onChange={(e) => change('status', e.target.value)}>
              <option value="posted">Posted</option>
              <option value="voided">Voided</option>
              <option value="all">All records</option>
            </select>
          </label>
        </section>
      )}
      {query.isPending ? (
        <p role="status">Loading transactions…</p>
      ) : query.error ? (
        <p role="alert" className={styles.error}>
          {query.error.message}
        </p>
      ) : (
        <section className={`${styles.list} ${styles.history}`} aria-label="Transaction history">
          {!query.data.items.length && (
            <p className={styles.empty}>
              No matching transactions. Add a record or adjust the filters.
            </p>
          )}
          {query.data.items.map((record) => (
            <article className={`${styles.transaction} ${styles.historyRow}`} key={record.id}>
              <div className={styles.historyContent}>
                <div>
                  <span className={styles.meta}>
                    {record.effectiveDate} · {typeLabels[record.type]}
                    {record.status === 'voided' ? ' · Voided' : ''}
                    {record.status === 'posted' && (
                      <>
                        {' '}
                        · <span>Version {record.version}</span>
                      </>
                    )}
                  </span>
                  <h2>{record.description}</h2>
                  <p className={styles.muted}>
                    {finance.accounts.find((account) => account.id === record.accountId)?.name}
                    {record.counterAccountId
                      ? ` → ${finance.accounts.find((account) => account.id === record.counterAccountId)?.name}`
                      : ''}{' '}
                    ·{' '}
                    {finance.categories.find((category) => category.id === record.categoryId)
                      ?.name ?? 'Uncategorized'}
                  </p>
                </div>
                <div className={styles.amount}>
                  <strong>{money(record.amountCentavos)}</strong>
                  {record.feeCentavos > 0 && (
                    <span>Fees / interest {money(record.feeCentavos)}</span>
                  )}
                </div>
                {record.status === 'posted' && (
                  <div className={styles.recordActions}>
                    <button
                      aria-label="Edit record"
                      title="Edit record"
                      onClick={() => {
                        setEditor({ transaction: record });
                        window.scrollTo({ top: 0, behavior: 'instant' });
                      }}
                    >
                      <Pencil size={17} aria-hidden="true" />
                    </button>
                    <button
                      aria-label="Propose correction"
                      title="Propose correction"
                      onClick={() =>
                        setEditor({ transaction: record, reviewKey: crypto.randomUUID() })
                      }
                    >
                      <FilePenLine size={17} aria-hidden="true" />
                    </button>
                    <button
                      className={styles.voidAction}
                      aria-label="Void record"
                      title="Void record"
                      onClick={() => {
                        setVoiding(record);
                        voidMutation.reset();
                      }}
                    >
                      <Ban size={17} aria-hidden="true" />
                    </button>
                  </div>
                )}
                {record.status === 'voided' && filters.status === 'voided' && !linkedRecord && (
                  <div className={styles.recordActions}>
                    <button
                      className={styles.voidAction}
                      aria-label="Permanently delete record"
                      title="Permanently delete record"
                      disabled={deleteMutation.isPending}
                      onClick={() => {
                        setDeleting(record);
                        deleteMutation.reset();
                      }}
                    >
                      <Trash2 size={17} aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
              {voiding?.id === record.id && (
                <div className={styles.notice}>
                  <p>
                    Void this record? Its balance and budget effects will be removed; its history
                    stays available.
                  </p>
                  <div className={styles.actions}>
                    <button
                      className={styles.danger}
                      disabled={voidMutation.isPending}
                      onClick={() => voidMutation.mutate(record)}
                    >
                      Confirm void
                    </button>
                    <button className={styles.secondary} onClick={() => setVoiding(null)}>
                      Keep record
                    </button>
                  </div>
                  {voidMutation.error && (
                    <p role="alert" className={styles.error}>
                      {voidMutation.error.message}
                    </p>
                  )}
                </div>
              )}
              {deleting?.id === record.id && filters.status === 'voided' && !linkedRecord && (
                <div className={styles.notice}>
                  <p>
                    Permanently delete this voided record? This erases its transaction and audit
                    history. Separate review, email, and chat records are kept. This cannot be
                    undone.
                  </p>
                  <div className={styles.actions}>
                    <button
                      className={styles.danger}
                      disabled={deleteMutation.isPending}
                      onClick={() => deleteMutation.mutate(record)}
                    >
                      {deleteMutation.isPending ? 'Deleting…' : 'Confirm permanent delete'}
                    </button>
                    <button
                      className={styles.secondary}
                      disabled={deleteMutation.isPending}
                      onClick={() => {
                        setDeleting(null);
                        deleteMutation.reset();
                      }}
                    >
                      Keep record
                    </button>
                  </div>
                  {deleteMutation.error && (
                    <p role="alert" className={styles.error}>
                      {deleteMutation.error.message}
                    </p>
                  )}
                </div>
              )}
            </article>
          ))}
        </section>
      )}
      {query.data && (
        <div className={styles.pagination}>
          <span>
            {query.data.total} records · Page {query.data.page}
          </span>
          <button
            className={styles.secondary}
            disabled={query.data.page <= 1}
            onClick={() => change('page', String(query.data!.page - 1))}
          >
            Previous
          </button>
          <button
            className={styles.secondary}
            disabled={query.data.page * query.data.pageSize >= query.data.total}
            onClick={() => change('page', String(query.data!.page + 1))}
          >
            Next
          </button>
        </div>
      )}
      <CategoryManager finance={finance} csrf={me.csrfToken!} />
    </>
  );
}

function CategoryManager({ finance, csrf }: { finance: Finance; csrf: string }) {
  const [selected, setSelected] = useState('');
  const [name, setName] = useState('');
  const [type, setType] = useState<'income' | 'expense'>('expense');
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => saveCategory({ name, type }, csrf, selected || undefined),
    onSuccess: async () => {
      setName('');
      setSelected('');
      await client.invalidateQueries({ queryKey: ['finance'] });
    },
  });
  return (
    <details className={styles.categories}>
      <summary>Manage categories</summary>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <label>
          Existing category
          <select
            value={selected}
            onChange={(e) => {
              const item = finance.categories.find((category) => category.id === e.target.value);
              setSelected(item?.id ?? '');
              setName(item?.name ?? '');
              setType(item?.type ?? 'expense');
            }}
          >
            <option value="">New category</option>
            {finance.categories.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.type})
              </option>
            ))}
          </select>
        </label>
        <div className={styles.row}>
          <label>
            Category name
            <input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            Category type
            <select
              disabled={Boolean(selected)}
              value={type}
              onChange={(e) => setType(e.target.value as typeof type)}
            >
              <option value="expense">Expense</option>
              <option value="income">Income</option>
            </select>
          </label>
        </div>
        <button className={styles.secondary} disabled={mutation.isPending}>
          Save category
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
