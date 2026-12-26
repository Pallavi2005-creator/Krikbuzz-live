import { useEffect, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { Alert } from '../components/ui.jsx';

/** Only paths on this site, so a crafted link cannot send people elsewhere after login. */
export const safeNext = (next) => (next && /^\/(?![/\\])/.test(next) ? next : '/match/demo');

export default function AuthPage({ mode }) {
  const { user, enter } = useAuth();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const signup = mode === 'signup';
  useEffect(() => { document.title = `${signup ? 'Sign up' : 'Log in'} · Krikbuzz Live`; }, [signup]);

  if (user) return <Navigate to={next} replace />;

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await enter(mode, Object.fromEntries(new FormData(event.target)));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <section className="block auth">
      <h1>{signup ? 'Create your account' : 'Log in'}</h1>
      <p className="muted">Predict overs, join the chat and climb the leaderboard. Watching needs no account.</p>
      <form onSubmit={submit}>
        {signup && (
          <label>Name <span className="muted">(shown in chat)</span>
            <input name="name" autoComplete="nickname" required maxLength={60} />
          </label>
        )}
        <label>Email
          <input name="email" type="email" autoComplete="email" required />
        </label>
        <label>Password {signup && <span className="muted">(at least 8 characters)</span>}
          <input name="password" type="password" autoComplete={signup ? 'new-password' : 'current-password'} required minLength={signup ? 8 : undefined} maxLength={128} />
        </label>
        <Alert>{error}</Alert>
        <button type="submit" disabled={busy}>{busy ? 'One moment…' : signup ? 'Sign up' : 'Log in'}</button>
      </form>
      <p>
        {signup ? 'Already have an account? ' : 'New here? '}
        <Link to={`/${signup ? 'login' : 'signup'}?next=${encodeURIComponent(next)}`}>{signup ? 'Log in' : 'Sign up'}</Link>
      </p>
    </section>
  );
}
