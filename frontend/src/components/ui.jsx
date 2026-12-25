import { Link, useLocation } from 'react-router-dom';

export function Alert({ children }) {
  return <div role="alert">{children && <p className="alert">{children}</p>}</div>;
}

export function LoginPrompt({ children }) {
  const { pathname } = useLocation();
  return (
    <p className="login-prompt">
      <Link to={`/login?next=${encodeURIComponent(pathname)}`} className="button small">Log in</Link> {children}
    </p>
  );
}

export function Skeleton({ lines = 3, label }) {
  return (
    <div className="skeleton" role="status">
      <span className="sr-only">{label}</span>
      {Array.from({ length: lines }, (_, i) => <span key={i} className="bone" />)}
    </div>
  );
}

const BALL_WORDS = { W: 'wicket', 0: 'dot ball', 4: 'four', 6: 'six' };
const kind = (ball) => {
  if (ball.isWicket) return 'wicket';
  if (/^[46]$/.test(ball.label)) return ball.label === '4' ? 'four' : 'six';
  return ball.label === '0' ? 'dot' : /^\d$/.test(ball.label) ? 'run' : 'extra';
};

/** The ball's outcome as a chip: always text, so colour is never the only clue. */
export function BallChip({ ball }) {
  return (
    <span className={`ball ${kind(ball)}`}>
      <span aria-hidden="true">{ball.label}</span>
      <span className="sr-only">{BALL_WORDS[ball.label] ?? ball.label}</span>
    </span>
  );
}
