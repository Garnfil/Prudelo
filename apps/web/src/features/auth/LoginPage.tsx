import { useQuery } from '@tanstack/react-query';
import { Navigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, ShieldCheck, Sprout } from 'lucide-react';
import { getMe } from '../../lib/api';
import styles from './LoginPage.module.css';

const errors: Record<string, string> = {
  sign_in_expired:
    'This sign-in attempt expired or was already used. Continue with Google to start again.',
  access_denied: 'Sign-in was cancelled. You can try again when you’re ready.',
  owner_not_allowed:
    'This workspace is restricted to its configured owner. Choose the owner’s Google account.',
  login_failed: 'Couldn’t complete Google sign-in. Please try again.',
};

export function LoginPage() {
  const [params] = useSearchParams();
  const query = useQuery({ queryKey: ['me'], queryFn: ({ signal }) => getMe(signal) });
  if (query.data?.authenticated) return <Navigate to="/budget" replace />;
  const loginError = errors[params.get('error') ?? ''];
  return (
    <main className={styles.page}>
      <header>
        <span className={styles.brand}>prudelo.</span>
        <span className={styles.personal}>Your personal money space</span>
      </header>
      <div className={styles.layout}>
        <section className={styles.story}>
          <span className={styles.eyebrow}>
            <Sprout size={18} />A LITTLE CLARITY, EVERY DAY
          </span>
          <h1>
            A calmer place
            <br />
            for your money.
          </h1>
          <p>Know what’s coming in, what’s going out, and what you have room for.</p>
          <div className={styles.rule} />
          <p className={styles.promise}>
            <ShieldCheck size={22} />
            <span>
              Your money. Your decisions.
              <br />
              Nothing changes without your say.
            </span>
          </p>
        </section>
        <section className={styles.card} aria-labelledby="login-title">
          <span className={styles.mark}>p.</span>
          <h2 id="login-title">Welcome to Prudelo.</h2>
          <p>
            A little less guesswork.
            <br />A little more peace of mind.
          </p>
          {query.data?.googleLoginAvailable ? (
            <a className={styles.signin} href="/api/auth/google">
              <span className={styles.google}>G</span>Continue with Google
              <ArrowRight size={17} />
            </a>
          ) : (
            <button className={styles.signin} disabled>
              {query.isPending ? 'Checking sign-in…' : 'Google sign-in unavailable'}
            </button>
          )}
          {query.isError ? (
            <div role="alert" className={styles.error}>
              <p>Couldn’t reach your workspace. Check the local backend and database.</p>
              <button onClick={() => void query.refetch()}>Try again</button>
            </div>
          ) : !query.isPending && !query.data?.googleLoginAvailable ? (
            <p className={styles.notice}>
              Sign-in needs a one-time local configuration. Follow the Google login steps in the
              project README.
            </p>
          ) : null}
          {loginError && (
            <p role="alert" className={styles.error}>
              {loginError}
            </p>
          )}
          <div className={styles.dataNote}>
            <ShieldCheck size={16} />
            <span>
              Sign in only. Gmail access is separate and stays disconnected until you choose to
              connect it.
            </span>
          </div>
        </section>
      </div>
      <footer>Built around your everyday finances.</footer>
    </main>
  );
}
