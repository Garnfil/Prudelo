import { useEffect, useRef, useState } from 'react';
import type { MeResponse } from '@prudelo/contracts';
import { ApiRequestError } from '../../lib/api';
import { NavLink } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getFinance } from '../../lib/api';
import { approveProposal, changeProposal, editProposal, getProposal } from '../../lib/review-api';
import { ProposalDetail } from '../review/ReviewPage';
import type { ProposalAction } from '@prudelo/contracts';
import { money } from '../../lib/finance';
import styles from '../../app/Workspace.module.css';

type Turn = {
  id: string;
  createdAt: string;
  userText: string;
  assistantText: string;
  proposalId?: string | null;
  facts?: {
    budget?: {
      weekStart: string;
      weekEnd: string;
      spentCentavos: number;
      limitCentavos: number;
      remainingCentavos: number;
    };
    spending?: { from: string; to: string; spentCentavos: number; incomeCentavos: number };
    accounts?: { id: string; name: string; balanceCentavos: number }[];
    transactions?: {
      from: string;
      to: string;
      total: number;
      items: {
        id: string;
        description: string;
        type: string;
        effectiveDate: string;
        amountCentavos: number;
      }[];
    };
    obligations?: {
      asOf: string;
      total: number;
      items: {
        id: string;
        provider: string;
        dueDate: string;
        remainingCentavos: number;
        status: string;
      }[];
    };
  };
};
export function ChatConversation({ me }: { me: MeResponse }) {
  const [text, setText] = useState(''),
    [turns, setTurns] = useState<Turn[]>([]),
    [savedTurns, setSavedTurns] = useState<Turn[]>([]),
    [view, setView] = useState<'conversation' | 'history'>('conversation'),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<'loading' | 'ready' | 'disabled' | 'error'>('loading');
  const requestId = useRef<string | null>(null);
  const finance = useQuery({ queryKey: ['finance', 'current'], queryFn: () => getFinance() });
  const [activeProposal, setActiveProposal] = useState<string | null>(null);
  const proposal = useQuery({
    queryKey: ['proposal', activeProposal],
    queryFn: () => getProposal(activeProposal!),
    enabled: Boolean(activeProposal),
    staleTime: 0,
  });
  const client = useQueryClient();
  const proposalMutation = useMutation({
    mutationFn: (operation: () => ReturnType<typeof approveProposal>) => operation(),
    onSuccess: async (current) => {
      client.setQueryData(['proposal', current.id], current);
      await Promise.all(
        ['review', 'finance', 'transactions', 'obligations', 'budget-advice'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      );
    },
    onError: async () => {
      if (activeProposal)
        await client.invalidateQueries({ queryKey: ['proposal', activeProposal] });
    },
  });
  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/chat/messages', { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const payload = (await response.json()) as { items: Turn[]; aiAvailable?: boolean };
        if (controller.signal.aborted) return;
        setSavedTurns((current) => {
          const byId = new Map(payload.items.map((turn) => [turn.id, turn]));
          current.forEach((turn) => byId.set(turn.id, turn));
          return [...byId.values()]
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
            .slice(-30);
        });
        setHistory(payload.aiAvailable === false ? 'disabled' : 'ready');
      })
      .catch(() => {
        if (!controller.signal.aborted) setHistory('error');
      });
    return () => controller.abort();
  }, []);
  function startNewChat() {
    if (busy || proposalMutation.isPending) return;
    setView('conversation');
    setTurns([]);
    setText('');
    setError('');
    requestId.current = null;
    setActiveProposal(null);
    proposalMutation.reset();
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!text.trim() || busy || history === 'disabled') return;
    setBusy(true);
    setError('');
    try {
      requestId.current ??= crypto.randomUUID();
      const response = await fetch('/api/chat/messages', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken! },
        body: JSON.stringify({
          clientRequestId: requestId.current,
          text: text.trim(),
          contextTurnIds: turns.slice(-4).map((turn) => turn.id),
        }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new ApiRequestError(
          payload?.error?.message ?? 'Could not send your message.',
          payload?.error?.code ?? 'REQUEST_FAILED',
        );
      }
      const turn = (await response.json()) as Turn;
      setTurns((prior) => (prior.some((row) => row.id === turn.id) ? prior : [...prior, turn]));
      setSavedTurns((prior) => {
        const byId = new Map(prior.map((row) => [row.id, row]));
        byId.set(turn.id, turn);
        return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-30);
      });
      setText('');
      requestId.current = null;
      if (turn.proposalId) {
        proposalMutation.reset();
        setActiveProposal(turn.proposalId);
        void client.invalidateQueries({ queryKey: ['review'] });
      }
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not send your message. Your draft is still here.',
      );
    } finally {
      setBusy(false);
    }
  }
  const current = proposal.data;
  const visibleTurns = view === 'history' ? savedTurns : turns;
  return (
    <>
      <section className={styles.ready} aria-label="Conversation">
        <nav className={styles.chatViews} aria-label="Chat views">
          {view === 'history' ? (
            <button type="button" onClick={() => setView('conversation')}>
              Return to chat
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={startNewChat}
                disabled={busy || proposalMutation.isPending}
              >
                New chat
              </button>{' '}
              <button type="button" onClick={() => setView('history')}>
                History
              </button>
            </>
          )}
        </nav>
        {visibleTurns.length ? (
          visibleTurns.map((turn) => (
            <article key={turn.id}>
              <p>
                <strong>You</strong>
                <br />
                {turn.userText}
              </p>
              <p>
                <strong>Prudelo</strong>
                <br />
                {turn.assistantText}
              </p>
              {turn.facts?.budget && (
                <p>
                  <small>
                    Recorded week {turn.facts.budget.weekStart}–{turn.facts.budget.weekEnd} ·{' '}
                    {money(turn.facts.budget.spentCentavos)} spent of{' '}
                    {money(turn.facts.budget.limitCentavos)} ·{' '}
                    {money(turn.facts.budget.remainingCentavos)} remaining
                  </small>
                </p>
              )}
              {turn.facts?.spending && (
                <p>
                  <small>
                    {turn.facts.spending.from}–{turn.facts.spending.to} · Net spending{' '}
                    {money(turn.facts.spending.spentCentavos)} · Income{' '}
                    {money(turn.facts.spending.incomeCentavos)}. Refunds reduce spending. Recorded
                    fees and interest count where applicable.
                  </small>
                </p>
              )}
              {turn.facts?.transactions && (
                <div>
                  <small>
                    Posted transactions {turn.facts.transactions.from}–{turn.facts.transactions.to}{' '}
                    · {turn.facts.transactions.total} matches
                  </small>
                  {turn.facts.transactions.items.map((item) => (
                    <p key={item.id}>
                      <small>
                        {item.effectiveDate} · {item.description} · {item.type} ·{' '}
                        {money(item.amountCentavos)}
                      </small>
                    </p>
                  ))}
                </div>
              )}
              {turn.facts?.accounts?.map((account) => (
                <p key={account.id}>
                  <small>
                    {account.name} recorded balance · {money(account.balanceCentavos)}
                  </small>
                </p>
              ))}
              {turn.facts?.obligations && (
                <div>
                  <small>
                    Outstanding obligations as of {turn.facts.obligations.asOf} ·{' '}
                    {turn.facts.obligations.total} open, separate from spending
                  </small>
                  {turn.facts.obligations.items.map((item) => (
                    <p key={item.id}>
                      <small>
                        {item.provider} · due {item.dueDate} · {money(item.remainingCentavos)}{' '}
                        remaining · {item.status}
                      </small>
                    </p>
                  ))}
                </div>
              )}
              {turn.proposalId && (
                <p>
                  <button
                    type="button"
                    onClick={() => {
                      proposalMutation.reset();
                      setView('conversation');
                      setActiveProposal(turn.proposalId!);
                    }}
                  >
                    Review proposed change →
                  </button>{' '}
                  <NavLink to="/review">Open Review</NavLink>
                </p>
              )}
            </article>
          ))
        ) : view === 'history' ? (
          <p>No saved conversations yet.</p>
        ) : (
          <>
            <h2>Your money, in context.</h2>
            <p>
              Ask about your recorded spending or weekly budget. Answers use your saved records.
            </p>
          </>
        )}
        {view === 'conversation' && error && (
          <p role="alert">{error} Your message remains in the composer.</p>
        )}
        {history === 'loading' && <p role="status">Loading conversation…</p>}
        {history === 'error' && (
          <p>Saved conversation is unavailable. You can still send a message.</p>
        )}
        {history === 'disabled' && (
          <p>
            AI chat is unavailable. <NavLink to="/transactions">Open manual transactions</NavLink>
          </p>
        )}
      </section>
      {view === 'conversation' &&
        activeProposal &&
        (current && finance.data ? (
          <ProposalDetail
            key={`${current.id}-${current.version}`}
            proposal={current}
            finance={finance.data}
            me={me}
            busy={proposalMutation.isPending}
            onClose={() => setActiveProposal(null)}
            onApprove={(ack) =>
              proposalMutation.mutate(() =>
                approveProposal(
                  {
                    id: current.id,
                    expectedVersion: current.version,
                    clientRequestId: crypto.randomUUID(),
                    acknowledgeWarnings: ack,
                  },
                  me.csrfToken!,
                ),
              )
            }
            onChange={(change) =>
              proposalMutation.mutate(() =>
                changeProposal(current.id, current.version, change, me.csrfToken!),
              )
            }
            onEdit={(action: ProposalAction) =>
              proposalMutation
                .mutateAsync(() => editProposal(current.id, current.version, action, me.csrfToken!))
                .then(() => undefined)
            }
          />
        ) : proposal.isError || finance.isError ? (
          <p role="alert">
            Could not load proposal details. <NavLink to="/review">Open Review</NavLink>
          </p>
        ) : (
          <p role="status">Loading the latest proposal…</p>
        ))}
      {activeProposal && proposalMutation.error && (
        <p role="alert">
          {proposalMutation.error.message} Review the current version before trying again.
        </p>
      )}
      {view === 'conversation' && (
        <form className={styles.composer} onSubmit={(event) => void submit(event)}>
          <input
            aria-label="Message Prudelo"
            value={text}
            disabled={busy}
            onChange={(event) => {
              requestId.current = null;
              setText(event.target.value);
            }}
            maxLength={2000}
            placeholder="Ask about your recorded finances…"
          />
          <button
            disabled={busy || history === 'disabled' || !text.trim()}
            aria-label="Send message"
          >
            ↑
          </button>
        </form>
      )}
      {view === 'conversation' && busy && (
        <p role="status" className={styles.composerNote}>
          Waiting for Prudelo…
        </p>
      )}
      {view === 'conversation' && (
        <p className={styles.composerNote}>
          You’re in control. Review every suggestion before acting.
        </p>
      )}
    </>
  );
}
