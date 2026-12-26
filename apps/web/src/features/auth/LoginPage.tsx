import { useQuery } from '@tanstack/react-query';
import { Navigate, useSearchParams } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { getMe } from '../../lib/api';
import styles from './LoginPage.module.css';

const errors: Record<string, string> = {
  sign_in_expired: 'This sign-in attempt expired or was already used. Please try again.',
  access_denied: 'Sign-in was cancelled. Try again when you’re ready.',
  owner_not_allowed: 'This account can’t sign in. Choose the workspace owner’s Google account.',
  login_failed: 'Couldn’t complete Google sign-in. Please try again.',
};

export function LoginPage() {
  const [params] = useSearchParams();
  const query = useQuery({ queryKey: ['me'], queryFn: ({ signal }) => getMe(signal) });
  if (query.data?.authenticated) return <Navigate to="/budget" replace />;

  const error = params.get('error') ?? '';
  const loginError = Object.hasOwn(errors, error) ? errors[error] : undefined;
  return (
    <main className={styles.page}>
      <header className={styles.brand}>prudelo.</header>
      <div className={styles.layout}>
        <div className={styles.story}>
          <p className={styles.headline}>A calmer place for your money.</p>
          <p>See what’s left in your weekly budget.</p>
        </div>
        <section className={styles.card} aria-labelledby="login-title">
          <h1 id="login-title">Sign in to Prudelo</h1>
          {query.isPaused ? (
            <p role="status">You’re offline. We’ll check sign-in again when you reconnect.</p>
          ) : query.isError ? (
            <>
              <p role="alert" className={styles.error}>
                We couldn’t connect to your workspace. Check your connection and try again.
              </p>
              <button className={styles.signin} onClick={() => void query.refetch()}>
                Try again
              </button>
            </>
          ) : query.isPending ? (
            <p role="status">Checking sign-in…</p>
          ) : !query.data.googleLoginAvailable ? (
            <>
              <p role="status">Google sign-in needs a one-time setup.</p>
              <details className={styles.setup}>
                <summary>How to set up Google sign-in</summary>
                <ol>
                  <li>
                    In Google Cloud, configure the OAuth consent screen. If the app is in testing,
                    add the owner as a test user.
                  </li>
                  <li>
                    Create a Web application OAuth client. Register this local redirect URI{' '}
                    <code>http://localhost:3001/api/auth/google/callback</code>
                  </li>
                  <li>
                    Set <code>GOOGLE_CLIENT_ID</code>, <code>GOOGLE_CLIENT_SECRET</code> and{' '}
                    <code>OWNER_EMAIL</code> in your local <code>.env</code>. Keep the generated{' '}
                    <code>SESSION_SECRET</code>.
                  </li>
                  <li>
                    Restart the backend and open <a href="http://localhost:5173">Prudelo locally</a>
                    . Sign in with the owner’s Google account.
                  </li>
                </ol>
              </details>
            </>
          ) : (
            <>
              {loginError ? (
                <p role="alert" className={styles.error}>
                  {loginError}
                </p>
              ) : (
                <p>Use the workspace owner’s Google account.</p>
              )}
              <a className={styles.signin} href="/api/auth/google">
                Continue with Google
              </a>
              <p className={styles.dataNote}>
                <ShieldCheck size={16} aria-hidden="true" />
                Signing in doesn’t give Prudelo access to Gmail. You can connect it separately.
              </p>
            </>
          )}
        </section>
      </div>
    </main>
  );
}
