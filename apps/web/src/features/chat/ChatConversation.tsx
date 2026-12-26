import { useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import type { MeResponse } from '@prudelo/contracts';
import { ApiRequestError } from '../../lib/api';
import { NavLink } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getFinance } from '../../lib/api';
import { approveProposal, changeProposal, editProposal, getProposal } from '../../lib/review-api';
import { ProposalDetail } from '../review/ReviewPage';
import type { ProposalAction } from '@prudelo/contracts';
import { money } from '../../lib/finance';
import {
  ArrowDown,
  ArrowRightLeft,
  CalendarDays,
  ChartNoAxesCombined,
  Check,
  Clipboard,
  Clock3,
  Plus,
  Send,
  Wallet,
  X,
} from 'lucide-react';
import styles from './ChatConversation.module.css';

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

const starters = [
  { text: 'How much do I have left to spend this week?', Icon: ChartNoAxesCombined },
  { text: 'Record an expense', Icon: ArrowRightLeft },
  { text: 'Show my recent transactions', Icon: ArrowRightLeft },
  { text: 'What bills are coming up?', Icon: CalendarDays },
  { text: 'What are my account balances?', Icon: Wallet },
];

export function ChatConversation({ me }: { me: MeResponse }) {
  const [text, setText] = useState(''),
    [turns, setTurns] = useState<Turn[]>([]),
    [savedTurns, setSavedTurns] = useState<Turn[]>([]);
  const [view, setView] = useState<'conversation' | 'history'>('conversation'),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [pendingText, setPendingText] = useState(''),
    [copiedId, setCopiedId] = useState(''),
    [nearBottom, setNearBottom] = useState(true);
  const [history, setHistory] = useState<'loading' | 'ready' | 'disabled' | 'error'>('loading');
  const requestId = useRef<string | null>(null),
    composerRef = useRef<HTMLTextAreaElement>(null),
    historyDialogRef = useRef<HTMLDialogElement>(null),
    transcriptRef = useRef<HTMLDivElement>(null),
    scrollRef = useRef(true);
  const viewScroll = useRef({ conversation: 0, history: 0 }),
    priorView = useRef(view);
  const finance = useQuery({ queryKey: ['finance', 'current'], queryFn: () => getFinance() });
  const [activeProposal, setActiveProposal] = useState<string | null>(null);
  const [activeProposalTurnId, setActiveProposalTurnId] = useState<string | null>(null);
  const [copyFailureId, setCopyFailureId] = useState('');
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
  useEffect(() => {
    const node = transcriptRef.current;
    if (!node) return;
    if (priorView.current !== view) {
      node.scrollTop = viewScroll.current[view];
      priorView.current = view;
    } else if (scrollRef.current) node.scrollTop = node.scrollHeight;
  }, [turns, busy, pendingText, error, view, proposal.data, proposal.isPending]);
  useEffect(() => {
    const field = composerRef.current;
    if (field) {
      field.style.height = 'auto';
      field.style.height = `${Math.min(field.scrollHeight, 160)}px`;
    }
  }, [text]);
  useEffect(() => {
    const dialog = historyDialogRef.current;
    if (view === 'history' && dialog && !dialog.open) dialog.showModal();
    if (view !== 'history' && dialog?.open) dialog.close();
  }, [view]);

  function startNewChat() {
    if (busy || proposalMutation.isPending) return;
    setView('conversation');
    setTurns([]);
    setText('');
    setPendingText('');
    setError('');
    requestId.current = null;
    setActiveProposal(null);
    proposalMutation.reset();
    setNearBottom(true);
    scrollRef.current = true;
  }
  async function sendMessage(message = text) {
    if (!message.trim() || busy || history === 'disabled') return;
    const clean = message.trim();
    setBusy(true);
    setError('');
    setPendingText(clean);
    setText('');
    scrollRef.current = true;
    try {
      requestId.current ??= crypto.randomUUID();
      const response = await fetch('/api/chat/messages', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken! },
        body: JSON.stringify({
          clientRequestId: requestId.current,
          text: clean,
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
      setPendingText('');
      requestId.current = null;
      if (turn.proposalId) {
        proposalMutation.reset();
        setActiveProposal(turn.proposalId);
        setActiveProposalTurnId(turn.id);
        void client.invalidateQueries({ queryKey: ['review'] });
      }
    } catch (cause) {
      setText(clean);
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not send your message. Your draft is still here.',
      );
    } finally {
      setBusy(false);
      composerRef.current?.focus();
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    void sendMessage();
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void sendMessage();
    }
  }
  function openHistory() {
    if (busy) return;
    setView('history');
  }
  function closeHistory() {
    if (historyDialogRef.current?.open) historyDialogRef.current.close();
    setView('conversation');
    requestAnimationFrame(() => composerRef.current?.focus());
  }
  async function copyResponse(id: string, value: string) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable.');
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setCopyFailureId('');
      window.setTimeout(() => setCopiedId(''), 1500);
    } catch {
      setCopyFailureId(id);
      setCopiedId('');
    }
  }
  function selectProposal(turn: Turn) {
    proposalMutation.reset();
    setActiveProposal(turn.proposalId ?? null);
    setActiveProposalTurnId(turn.id);
  }
  const visibleTurns = view === 'history' ? savedTurns : turns;
  const last = turns.at(-1);
  const followups = last?.facts?.budget
    ? ['Show my recent transactions', 'What bills are coming up?']
    : last?.facts?.transactions
      ? ['How much have I spent this week?', 'What bills are coming up?']
      : last?.facts?.obligations
        ? ['How much is left in my weekly budget?', 'Show my account balances']
        : ['How much is left to spend this week?', 'Show my account balances'];
  const groupedHistory = groupTurns(savedTurns, me.user?.timezone ?? 'Asia/Manila');
  const current = proposal.data;
  function renderProposal() {
    return activeProposal && current && finance.data ? (
      <ProposalDetail
        key={`${current.id}-${current.version}`}
        proposal={current}
        finance={finance.data}
        me={me}
        busy={proposalMutation.isPending}
        onClose={() => {
          setActiveProposal(null);
          setActiveProposalTurnId(null);
        }}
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
    ) : activeProposal && (proposal.isError || finance.isError) ? (
      <p role="alert" className={styles.unavailable}>
        Could not load proposal details. <NavLink to="/review">Open Review</NavLink>
      </p>
    ) : activeProposal ? (
      <p role="status" className={styles.unavailable}>
        Loading the latest proposal…
      </p>
    ) : null;
  }

  return (
    <section className={styles.chat} aria-label="Prudelo chat">
      <div className={styles.toolbar}>
        <div className={styles.chatIdentity}>
          <span className={styles.brandMark}>p.</span>
          <div>
            <strong>Prudelo</strong>
          </div>
        </div>
        <div className={styles.toolbarActions}>
          {view === 'history' ? (
            <button
              type="button"
              className={styles.toolButton}
              onClick={closeHistory}
              aria-label="Return to chat"
            >
              <X size={16} /> Close history
            </button>
          ) : (
            <>
              <button
                type="button"
                className={styles.toolButton}
                onClick={startNewChat}
                disabled={busy || proposalMutation.isPending}
              >
                <Plus size={16} /> New chat
              </button>
              <button type="button" className={styles.toolButton} onClick={openHistory}>
                <Clock3 size={16} /> History
              </button>
            </>
          )}
        </div>
      </div>
      <div
        className={styles.transcript}
        ref={transcriptRef}
        onScroll={(event) => {
          const node = event.currentTarget;
          viewScroll.current[view] = node.scrollTop;
          const close = node.scrollHeight - node.scrollTop - node.clientHeight < 90;
          scrollRef.current = close;
          setNearBottom(close);
        }}
      >
        {view === 'history' ? (
          <dialog
            ref={historyDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="chat-history-title"
            tabIndex={-1}
            className={styles.historyPanel}
            onCancel={(event) => {
              event.preventDefault();
              closeHistory();
            }}
          >
            <div className={styles.historyHeading}>
              <div>
                <h2 id="chat-history-title">Recent conversations</h2>
                <p>Saved conversations</p>
              </div>
              <button type="button" className={styles.historyClose} onClick={closeHistory}>
                <X size={17} /> Close
              </button>
            </div>
            {history === 'loading' ? (
              <p role="status">Loading saved chats…</p>
            ) : history === 'error' ? (
              <div className={styles.historyEmpty}>
                <p>Saved conversations couldn’t load.</p>
                <button
                  type="button"
                  className={styles.textAction}
                  onClick={() => {
                    setHistory('loading');
                    void fetch('/api/chat/messages', { cache: 'no-store' })
                      .then(async (response) => {
                        if (!response.ok) throw new Error();
                        const payload = (await response.json()) as {
                          items: Turn[];
                          aiAvailable?: boolean;
                        };
                        setSavedTurns(payload.items);
                        setHistory(payload.aiAvailable === false ? 'disabled' : 'ready');
                      })
                      .catch(() => setHistory('error'));
                  }}
                >
                  Try loading again
                </button>
              </div>
            ) : groupedHistory.length ? (
              groupedHistory.map(([label, items]) => (
                <section className={styles.historyGroup} key={label}>
                  <h3>{label}</h3>
                  {items.map((turn) => (
                    <div key={turn.id}>
                      <TurnView
                        turn={turn}
                        timezone={me.user?.timezone ?? 'Asia/Manila'}
                        copiedId={copiedId}
                        copy={copyResponse}
                        copyFailed={copyFailureId === turn.id}
                        openProposal={() => selectProposal(turn)}
                      />
                      {activeProposalTurnId === turn.id && (
                        <>
                          {renderProposal()}
                          {proposalMutation.error && (
                            <p role="alert" className={styles.unavailable}>
                              {proposalMutation.error.message} Review the current version before
                              trying again.
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  ))}
                </section>
              ))
            ) : (
              <div className={styles.historyEmpty}>
                <p>No saved conversations yet.</p>
                <button
                  type="button"
                  className={styles.textAction}
                  onClick={() => setView('conversation')}
                >
                  Return to chat
                </button>
              </div>
            )}
          </dialog>
        ) : (
          <>
            {!visibleTurns.length && !pendingText ? (
              <div className={styles.welcome}>
                <p className={styles.welcomeGreeting}>
                  Hi, {me.user?.displayName?.split(' ')[0] ?? 'there'}!
                </p>
                <h1>What would you like to do today?</h1>
                <div className={styles.starters}>
                  {starters.map(({ text: prompt, Icon }) => (
                    <button
                      type="button"
                      key={prompt}
                      disabled={busy || Boolean(text.trim())}
                      onClick={() => {
                        setText(prompt);
                        composerRef.current?.focus();
                      }}
                    >
                      <Icon size={17} />
                      <span>{prompt}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className={styles.turnList}>
                {visibleTurns.map((turn) => (
                  <div key={turn.id}>
                    <TurnView
                      turn={turn}
                      timezone={me.user?.timezone ?? 'Asia/Manila'}
                      copiedId={copiedId}
                      copy={copyResponse}
                      copyFailed={copyFailureId === turn.id}
                      openProposal={() => selectProposal(turn)}
                    />
                    {activeProposalTurnId === turn.id && (
                      <>
                        {renderProposal()}
                        {proposalMutation.error && (
                          <p role="alert" className={styles.unavailable}>
                            {proposalMutation.error.message} Review the current version before
                            trying again.
                          </p>
                        )}
                      </>
                    )}
                  </div>
                ))}
                {view === 'conversation' && pendingText && (
                  <div className={styles.optimistic}>
                    <div className={styles.userBubble}>{pendingText}</div>
                    {busy ? (
                      <div className={styles.thinking}>
                        <span />
                        <span />
                        <span /> Prudelo is thinking
                      </div>
                    ) : (
                      <div className={styles.retry}>
                        <p role="alert">{error || 'Message not sent. Your draft is still here.'}</p>
                        <button type="button" onClick={() => void sendMessage(pendingText)}>
                          Retry
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setText(pendingText);
                            setPendingText('');
                            setError('');
                            composerRef.current?.focus();
                          }}
                        >
                          Edit draft
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {view === 'conversation' && last && !pendingText && (
                  <div className={styles.followups}>
                    {followups.map((prompt) => (
                      <button
                        type="button"
                        key={prompt}
                        disabled={busy || Boolean(text.trim())}
                        onClick={() => {
                          setText(prompt);
                          composerRef.current?.focus();
                        }}
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {history === 'disabled' && (
              <p className={styles.unavailable}>
                AI chat is unavailable.{' '}
                <NavLink to="/transactions">Open manual transactions</NavLink>
              </p>
            )}
          </>
        )}
        {!nearBottom && view === 'conversation' && (
          <button
            type="button"
            className={styles.jumpLatest}
            onClick={() => {
              scrollRef.current = true;
              transcriptRef.current?.scrollTo({
                top: transcriptRef.current.scrollHeight,
                behavior: 'smooth',
              });
            }}
          >
            <ArrowDown size={15} /> Latest
          </button>
        )}
      </div>
      {view === 'conversation' && (
        <div className={styles.composerArea}>
          <form className={styles.composer} onSubmit={submit}>
            <textarea
              ref={composerRef}
              aria-label="Message Prudelo"
              value={text}
              readOnly={busy}
              disabled={history === 'disabled'}
              onChange={(event) => {
                requestId.current = null;
                setText(event.target.value);
                if (pendingText) {
                  setPendingText('');
                  setError('');
                }
              }}
              onKeyDown={keyDown}
              maxLength={2000}
              rows={1}
              placeholder="Message Prudelo…"
            />
            <button
              type="submit"
              disabled={busy || history === 'disabled' || !text.trim()}
              aria-label="Send message"
            >
              <Send size={17} />
            </button>
          </form>
          <div className={styles.composerMeta}>
            {text.length >= 1800 && <span>{text.length}/2000</span>}
            <span className={styles.keyHint}>Enter to send · Shift+Enter for a new line</span>
          </div>
        </div>
      )}
    </section>
  );
}

function TurnView({
  turn,
  timezone,
  copiedId,
  copy,
  copyFailed,
  openProposal,
}: {
  turn: Turn;
  timezone?: string;
  copiedId: string;
  copy: (id: string, value: string) => void;
  copyFailed: boolean;
  openProposal: () => void;
}) {
  return (
    <article className={styles.turn}>
      <time className={styles.turnTime}>
        <Clock3 size={12} /> {dateTime(turn.createdAt, timezone)}
      </time>
      <div className={styles.userBubble}>{turn.userText}</div>
      <div className={styles.answer}>
        <span className={styles.answerMark}>p.</span>
        <div className={styles.answerBody}>
          <p>{turn.assistantText}</p>
          {turn.facts && <Facts facts={turn.facts} />}
          {turn.proposalId && (
            <div className={styles.proposalActions}>
              <button type="button" onClick={openProposal}>
                Review proposed change
              </button>
              <NavLink to="/review">Open Review</NavLink>
            </div>
          )}
          <button
            type="button"
            className={styles.copyButton}
            onClick={() => copy(turn.id, turn.assistantText)}
            aria-label="Copy Prudelo response"
          >
            {copiedId === turn.id ? <Check size={14} /> : <Clipboard size={14} />}
            {copiedId === turn.id ? 'Copied' : copyFailed ? 'Copy unavailable' : 'Copy'}
          </button>
        </div>
      </div>
    </article>
  );
}

function Facts({ facts }: { facts: NonNullable<Turn['facts']> }) {
  return (
    <div className={styles.facts} aria-label="Records used in this answer">
      {facts.budget && (
        <div className={styles.fact}>
          <strong>Weekly budget</strong>
          <span>
            {facts.budget.weekStart} – {facts.budget.weekEnd}
          </span>
          <span>
            {money(facts.budget.spentCentavos)} spent of {money(facts.budget.limitCentavos)}
          </span>
          <b>{money(facts.budget.remainingCentavos)} remaining</b>
        </div>
      )}
      {facts.spending && (
        <div className={styles.fact}>
          <strong>Spending summary</strong>
          <span>
            {facts.spending.from} – {facts.spending.to}
          </span>
          <span>Net spending {money(facts.spending.spentCentavos)}</span>
          <span>Income {money(facts.spending.incomeCentavos)}</span>
          <small>Refunds reduce spending. Recorded fees and interest count where applicable.</small>
        </div>
      )}
      {facts.transactions && (
        <div className={styles.fact}>
          <strong>Posted transactions · {facts.transactions.total} matches</strong>
          <span>
            {facts.transactions.from} – {facts.transactions.to}
          </span>
          {facts.transactions.items.map((item) => (
            <span key={item.id}>
              {item.effectiveDate} · {item.description} · {item.type} · {money(item.amountCentavos)}
            </span>
          ))}
        </div>
      )}
      {facts.accounts?.length ? (
        <div className={styles.fact}>
          <strong>Recorded account balances</strong>
          {facts.accounts.map((account) => (
            <span key={account.id}>
              {account.name} · {money(account.balanceCentavos)}
            </span>
          ))}
          <small>Balances include posted movements.</small>
        </div>
      ) : null}
      {facts.obligations && (
        <div className={styles.fact}>
          <strong>Outstanding obligations as of {facts.obligations.asOf}</strong>
          <span>{facts.obligations.total} open · separate from spending</span>
          {facts.obligations.items.map((item) => (
            <span key={item.id}>
              {item.provider} · due {item.dueDate} · {money(item.remainingCentavos)} remaining ·{' '}
              {item.status}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function dateTime(value: string, timezone?: string) {
  return new Intl.DateTimeFormat('en-PH', {
    timeZone: timezone || 'Asia/Manila',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}
function groupTurns(turns: Turn[], timezone: string): [string, Turn[]][] {
  const groups = new Map<string, Turn[]>();
  for (const turn of turns) {
    const label = new Intl.DateTimeFormat('en-PH', {
      timeZone: timezone,
      dateStyle: 'full',
    }).format(new Date(turn.createdAt));
    groups.set(label, [...(groups.get(label) ?? []), turn]);
  }
  return [...groups.entries()].reverse();
}
