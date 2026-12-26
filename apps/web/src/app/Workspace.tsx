import { useEffect, useState } from 'react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { Navigate, NavLink, useLocation } from 'react-router-dom';
import {
  MessagesSquare,
  Inbox,
  ArrowLeftRight,
  Wallet,
  CalendarDays,
  ChartNoAxesCombined,
  Settings2,
  LogOut,
  ShieldCheck,
  RefreshCw,
  Sprout,
  MoreHorizontal,
} from 'lucide-react';
import { getMe, logout, getFinance } from '../lib/api';
import { TransactionsPage } from '../features/transactions/TransactionsPage';
import { AccountsPage } from '../features/accounts/AccountsPage';
import { BudgetPage } from '../features/budgets/BudgetPage';
import { ReviewPage } from '../features/review/ReviewPage';
import { ObligationsPage } from '../features/obligations/ObligationsPage';
import { GmailPage } from '../features/gmail/GmailPage';
import { getProposals, getObligations } from '../lib/review-api';
import type { Finance, Obligation } from '@prudelo/contracts';
import { SetupCard } from '../features/accounts/SetupCard';
import type { MeResponse } from '@prudelo/contracts';
import styles from './Workspace.module.css';
import { ChatConversation } from '../features/chat/ChatConversation';
import { SettingsPage } from '../features/settings/SettingsPage';

const money = (value: number) =>
  new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(value / 100);

export function Workspace() {
  const query = useQuery({ queryKey: ['me'], queryFn: ({ signal }) => getMe(signal) });
  const finance = useQuery({
    queryKey: ['finance', 'current'],
    queryFn: () => getFinance(),
    enabled: Boolean(query.data?.user?.setupCompleted),
  });
  const review = useQuery({
    queryKey: ['review', 'pending', 1],
    queryFn: () => getProposals(),
    enabled: Boolean(query.data?.user?.setupCompleted),
  });
  const upcoming = useQuery({
    queryKey: ['obligations', 'upcoming', 1],
    queryFn: () => getObligations('upcoming'),
    enabled: Boolean(query.data?.user?.setupCompleted),
  });
  const client = useQueryClient();
  const location = useLocation();
  const signOut = useMutation({
    mutationFn: () => logout(query.data!.csrfToken!),
    onSuccess: () => {
      client.clear();
      window.location.assign('/login');
    },
  });
  if (query.isPending)
    return (
      <main className={styles.center} role="status">
        Opening your workspace…
      </main>
    );
  if (query.isError)
    return (
      <main className={styles.center}>
        <h1>Couldn’t open your workspace.</h1>
        <p>Check that the local backend and database are running.</p>
        <button onClick={() => void query.refetch()}>Try again</button>
      </main>
    );
  const me = query.data;
  if (!me.authenticated || !me.user) return <Navigate to="/login" replace />;
  const page =
    location.pathname === '/chat'
      ? 'Chat'
      : location.pathname === '/gmail'
        ? 'Gmail'
        : location.pathname === '/review'
          ? 'Review'
          : location.pathname === '/obligations'
            ? 'Obligations'
            : location.pathname === '/transactions'
              ? 'Transactions'
              : location.pathname === '/budget'
                ? 'Budget'
                : location.pathname === '/accounts'
                  ? 'Accounts'
                  : location.pathname === '/settings'
                    ? 'Settings'
                    : 'Budget';

  return (
    <div className={styles.shell}>
      <a href="#workspace-main" className={styles.skip}>
        Skip to content
      </a>
      <aside className={styles.sidebar} aria-label="Primary navigation">
        <NavLink to="/budget" className={styles.brand ?? ''}>
          <span className={styles.logo}>p.</span>prudelo.
        </NavLink>
        <div className={styles.workspaceLabel}>
          <span />
          Personal workspace
        </div>
        <p className={styles.navCaption}>YOUR FINANCES</p>
        <nav className={styles.nav}>
          <NavLink
            to="/budget"
            className={({ isActive }) => (isActive ? styles.active : styles.navItem)}
          >
            <ChartNoAxesCombined size={18} />
            Budget
          </NavLink>
          <NavLink
            to="/chat"
            className={({ isActive }) => (isActive ? styles.active : styles.navItem)}
          >
            <MessagesSquare size={18} />
            Chat
          </NavLink>
          <NavLink
            to="/review"
            className={({ isActive }) => (isActive ? styles.active : styles.navItem)}
          >
            <Inbox size={18} />
            Review
            {Boolean(review.data?.pendingCount) && (
              <span className={styles.navCount}>{review.data!.pendingCount}</span>
            )}
          </NavLink>
          <NavLink
            to="/transactions"
            className={({ isActive }) => (isActive ? styles.active : styles.navItem)}
          >
            <ArrowLeftRight size={18} />
            Transactions
          </NavLink>
          <NavLink
            to="/accounts"
            className={({ isActive }) => (isActive ? styles.active : styles.navItem)}
          >
            <Wallet size={18} />
            Accounts
          </NavLink>
          <NavLink
            to="/obligations"
            className={({ isActive }) => (isActive ? styles.active : styles.navItem)}
          >
            <CalendarDays size={18} />
            Obligations
          </NavLink>
        </nav>
        <div className={styles.sidebarBottom}>
          <p className={styles.private}>
            <ShieldCheck size={22} />
            <span>
              Your money.
              <br />
              Your decisions.
            </span>
          </p>
          <NavLink
            to="/settings"
            className={({ isActive }) => (isActive ? styles.active : styles.navItem)}
          >
            <Settings2 size={18} />
            Settings
          </NavLink>
          <div className={styles.profile}>
            <span className={styles.avatar}>{me.user.displayName.charAt(0).toUpperCase()}</span>
            <div>
              <strong>{me.user.displayName}</strong>
              <small>Personal account</small>
            </div>
          </div>
        </div>
      </aside>
      <div
        className={`${styles.app} ${page === 'Chat' && me.user.setupCompleted ? styles.chatShell : ''}`}
      >
        <header className={styles.header}>
          <div>
            <span className={styles.mobileBrand}>prudelo.</span>
            <span className={styles.breadcrumb}>
              Your workspace <span>/</span>
            </span>
            <strong>{page}</strong>
          </div>
          <NavLink className={styles.sync ?? ''} to="/gmail">
            <RefreshCw size={14} />
            Gmail imports
          </NavLink>
        </header>
        <div
          className={`${styles.body} ${page === 'Chat' && me.user.setupCompleted ? styles.chatBody : ''}`}
        >
          <main
            id="workspace-main"
            className={`${styles.main} ${page === 'Budget' ? styles.budgetMain : ''} ${page === 'Chat' && me.user.setupCompleted ? styles.chatMain : ''}`}
          >
            {page === 'Chat' ? (
              !me.user.setupCompleted ? (
                <SetupCard me={me} />
              ) : (
                <ChatConversation me={me} />
              )
            ) : ['Accounts', 'Transactions', 'Budget', 'Review', 'Obligations', 'Gmail'].includes(
                page,
              ) ? (
              !me.user.setupCompleted ? (
                page === 'Budget' ? (
                  <SetupCard me={me} />
                ) : (
                  <section className={styles.ready}>
                    <h1>Complete your setup first.</h1>
                    <p>Add your accounts and opening balances from Chat.</p>
                    <NavLink to="/chat">Complete setup →</NavLink>
                  </section>
                )
              ) : finance.isPending ? (
                <p role="status">Loading your finances…</p>
              ) : finance.error ? (
                <section className={styles.ready}>
                  <h1>Couldn’t load your finances.</h1>
                  <p>{finance.error.message}</p>
                  <button onClick={() => void finance.refetch()}>Try again</button>
                </section>
              ) : finance.data ? (
                page === 'Gmail' ? (
                  <GmailPage me={me} />
                ) : page === 'Review' ? (
                  <ReviewPage finance={finance.data} me={me} />
                ) : page === 'Obligations' ? (
                  <ObligationsPage finance={finance.data} me={me} />
                ) : page === 'Accounts' ? (
                  <AccountsPage finance={finance.data} me={me} />
                ) : page === 'Transactions' ? (
                  <TransactionsPage finance={finance.data} me={me} />
                ) : (
                  <BudgetPage me={me} />
                )
              ) : null
            ) : page === 'Settings' ? (
              <>
                <div className={styles.intro}>
                  <span className={styles.eyebrow}>YOUR WORKSPACE</span>
                  <h1>Settings.</h1>
                </div>
                <SettingsPage me={me} />
                <section className={styles.ready}>
                  <h2>Signed in with Google</h2>
                  <p>{me.user.email}</p>
                  <p>Timezone: {me.user.timezone}</p>
                  <NavLink to="/gmail">Manage Gmail connection and manual sync →</NavLink>
                  <button
                    className={styles.signout}
                    disabled={signOut.isPending}
                    onClick={() => signOut.mutate()}
                  >
                    <LogOut size={16} />
                    {signOut.isPending ? 'Signing out…' : 'Sign out'}
                  </button>
                  {signOut.error && <p role="alert">{signOut.error.message}</p>}
                </section>
              </>
            ) : (
              <>
                <div className={styles.intro}>
                  <span className={styles.eyebrow}>YOUR WORKSPACE</span>
                  <h1>Settings.</h1>
                </div>
                <section className={styles.ready}>
                  <h2>Signed in with Google</h2>
                  <p>{me.user.email}</p>
                  <p>Timezone: {me.user.timezone}</p>
                  <NavLink to="/gmail">Manage Gmail connection and manual sync →</NavLink>
                  <button
                    className={styles.signout}
                    disabled={signOut.isPending}
                    onClick={() => signOut.mutate()}
                  >
                    <LogOut size={16} />
                    {signOut.isPending ? 'Signing out…' : 'Sign out'}
                  </button>
                  {signOut.error && <p role="alert">{signOut.error.message}</p>}
                </section>
              </>
            )}
          </main>
          {page !== 'Budget' && (
            <ContextRail
              me={me}
              finance={finance.data}
              failed={finance.isError}
              upcoming={upcoming.data?.items}
              upcomingFailed={upcoming.isError}
              compactChat={page === 'Chat'}
            />
          )}
        </div>
        <nav className={styles.mobileNav} aria-label="Mobile navigation">
          <NavLink to="/budget">
            <ChartNoAxesCombined size={17} />
            <span>Budget</span>
          </NavLink>
          <NavLink to="/transactions">
            <ArrowLeftRight size={17} />
            <span>Activity</span>
          </NavLink>
          <NavLink to="/chat">
            <MessagesSquare size={17} />
            <span>Chat</span>
          </NavLink>
          <details className={styles.mobileMore}>
            <summary>
              <MoreHorizontal size={17} />
              <span>More</span>
            </summary>
            <div className={styles.mobileMoreMenu}>
              <NavLink
                to="/review"
                onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}
              >
                <Inbox size={16} />
                Review
              </NavLink>
              <NavLink
                to="/accounts"
                onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}
              >
                <Wallet size={16} />
                Accounts
              </NavLink>
              <NavLink
                to="/obligations"
                onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}
              >
                <CalendarDays size={16} />
                Obligations
              </NavLink>
              <NavLink
                to="/gmail"
                onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}
              >
                <RefreshCw size={16} />
                Gmail imports
              </NavLink>
              <NavLink
                to="/settings"
                onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}
              >
                <Settings2 size={16} />
                Settings
              </NavLink>
            </div>
          </details>
        </nav>
      </div>
    </div>
  );
}

function ContextRail({
  me,
  finance,
  failed,
  upcoming,
  upcomingFailed,
  compactChat,
}: {
  me: MeResponse;
  finance: Finance | undefined;
  failed: boolean;
  upcoming: Obligation[] | undefined;
  upcomingFailed: boolean;
  compactChat: boolean;
}) {
  const [wideLayout, setWideLayout] = useState(
    () => window.matchMedia('(min-width: 951px)').matches,
  );
  useEffect(() => {
    const query = window.matchMedia('(min-width: 951px)');
    const update = () => setWideLayout(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const budget = finance?.budget;
  const sections = (
    <>
      <section>
        <div className={styles.contextHeading}>
          <h2>Your week</h2>
          <CalendarDays size={16} />
        </div>
        <p className={styles.contextLabel}>{budget ? 'LEFT TO SPEND' : 'WEEKLY SPENDING LIMIT'}</p>
        <div className={styles.limit}>
          {budget
            ? money(budget.remainingCentavos)
            : me.user?.setupCompleted
              ? failed
                ? 'Unavailable'
                : 'Loading…'
              : 'Not set yet'}
        </div>
        {budget ? (
          <>
            <p>
              {budget.weekStart} – {budget.weekEnd}
            </p>
            <progress
              className={styles.budgetProgress}
              aria-label="Weekly spending"
              max="100"
              value={
                budget.limitCentavos
                  ? Math.min(100, Math.max(0, (budget.spentCentavos / budget.limitCentavos) * 100))
                  : budget.spentCentavos > 0
                    ? 100
                    : 0
              }
            />
            <p>
              {money(budget.spentCentavos)} spent of {money(budget.limitCentavos)}
              {budget.remainingCentavos < 0 ? ' · Over budget' : ''}
            </p>
            <NavLink to="/budget">View budget →</NavLink>
          </>
        ) : (
          <p>{me.user?.setupCompleted ? 'Posted records only.' : 'Set your limit during setup.'}</p>
        )}
      </section>
      <section>
        <h2>Coming up</h2>
        {upcoming?.length ? (
          upcoming.slice(0, 3).map((item) => (
            <p key={item.id}>
              <strong>{item.provider}</strong>
              <br />
              {item.dueDate} · {money(item.remainingCentavos)}
              {item.status === 'overdue' ? ' · Overdue' : ''}
            </p>
          ))
        ) : (
          <p>
            {upcoming
              ? 'No outstanding obligations.'
              : me.user?.setupCompleted
                ? upcomingFailed
                  ? 'Obligations unavailable. Open Obligations to retry.'
                  : 'Loading obligations…'
                : 'Add obligations after setup.'}
          </p>
        )}
        <NavLink to="/obligations">View obligations →</NavLink>
      </section>
      <section>
        <h2>Your accounts</h2>
        <p>
          {me.accounts.length
            ? `${me.accounts.length} saved ${me.accounts.length === 1 ? 'account' : 'accounts'}. Balances include posted movements.`
            : 'Add a bank account, wallet, or cash balance to get started.'}
        </p>
      </section>
      <p className={styles.contextFooter}>
        <Sprout size={25} />
        <span>
          Small steps.
          <br />A little more peace of mind.
        </span>
      </p>
    </>
  );
  return (
    <aside className={styles.context} aria-label="Financial context">
      {compactChat && !wideLayout ? (
        <details className={styles.contextDisclosure}>
          <summary>Financial context</summary>
          <div>{sections}</div>
        </details>
      ) : (
        sections
      )}
    </aside>
  );
}
