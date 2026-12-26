import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../auth.jsx';
import { ballsUntilLock, currentInnings } from '../lib/matchState.js';
import { bucketText, plural } from '../lib/format.js';
import { Alert, LoginPrompt } from './ui.jsx';

const BUCKETS = ['0-5', '6-10', '11+'];
const sameOver = (a, b) => a && b && a.gameNo === b.gameNo && a.innings === b.innings && a.over === b.over;

export default function PredictionCard({ matchId, state, disabled }) {
  const { user, api } = useAuth();
  const { window: open, scorecard, scoredCount } = state;
  const [mine, setMine] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const isOpen = open?.status === 'open';

  const load = useCallback(() => api(`/matches/${encodeURIComponent(matchId)}/predictions/me`).then(({ predictions }) => setMine(predictions), (err) => setError(err.message)), [api, matchId]);
  useEffect(() => {
    if (user && !disabled) load();
    else if (!user) setMine(null);
  }, [user, disabled, load, scoredCount, scorecard?.gameNo, scorecard?.currentInnings]);
  useEffect(() => setError(null), [open?.gameNo, open?.innings, open?.over]);

  async function pick(bucket) {
    setBusy(true);
    setError(null);
    try {
      const { prediction } = await api(`/matches/${encodeURIComponent(matchId)}/predictions`, { method: 'POST', body: { innings: open.innings, over: open.over, bucket } });
      setMine((list) => [...(list ?? []), prediction]);
    } catch (err) {
      setError(err.status === 423 ? 'Too late: that over has just started. Try the next one.' : err.message);
      if (err.status === 409) load();
    } finally {
      setBusy(false);
    }
  }

  const chosen = mine?.find((p) => sameOver(p, open));
  const past = (mine ?? []).filter((p) => p !== chosen).reverse();
  return (
    <section className="block predict" aria-labelledby="predict-title">
      <h2 id="predict-title">Predict the over</h2>
      {isOpen ? (
        <>
          <p>How many runs in <b>over {open.over}</b>{open.gameNo !== scorecard.gameNo ? ' of the next match' : open.innings !== scorecard.currentInnings ? ' of the second innings' : ''}?</p>
          <div className="buckets" role="group" aria-label={`Runs in over ${open.over}`}>
            {BUCKETS.map((b) => (
              <button key={b} type="button" aria-pressed={chosen?.bucket === b} disabled={!user || busy || disabled || Boolean(chosen)} onClick={() => pick(b)}>
                <b>{b}</b><span className="sr-only">{bucketText(b)}</span><small aria-hidden="true">runs</small>
              </button>
            ))}
          </div>
          <Countdown key={`${open.gameNo}-${open.innings}-${open.over}`} state={state} locked={Boolean(chosen)} />
        </>
      ) : <p className="empty">Predictions are locked. They open again with the next innings or match.</p>}
      {!user && <LoginPrompt>to make a prediction.</LoginPrompt>}
      <Alert>{error}</Alert>
      {user && (
        <>
          <h3>Your predictions</h3>
          {mine?.length === 0 && <p className="empty">None yet. Exact range: 10 points, one range off: 3.</p>}
          <ul className="results">{past.map((p) => <Result key={p.id} p={p} scorecard={scorecard} />)}</ul>
        </>
      )}
    </section>
  );
}

function Countdown({ state, locked }) {
  const balls = ballsUntilLock(state.window, state.scorecard);
  const seconds = balls && state.match ? Math.round((balls * state.match.simulator.msPerBall) / 1000) : null;
  const paused = state.match?.simulator.state === 'paused';
  return (
    <p className="countdown">
      {locked && <b>Prediction saved. </b>}
      {balls === null ? 'Locks when the innings starts.' : `Locks in ${plural(balls, 'ball')}${paused ? ' (play is paused)' : seconds ? `, about ${seconds} s` : ''}.`}
      {balls !== null && <progress max={7} value={Math.min(balls, 7)} aria-hidden="true" />}
    </p>
  );
}

function Result({ p, scorecard }) {
  const innings = currentInnings(scorecard);
  const inPlay = p.status === 'pending' && p.gameNo === scorecard.gameNo && innings?.innings === p.innings && Math.ceil(innings.legalBalls / 6) === p.over;
  const outcome = {
    scored: `${plural(p.actualRuns ?? 0, 'run')}`,
    void: 'Over not completed',
    pending: inPlay ? 'Over in play, locked' : 'Waiting for the over',
  }[p.status];
  return (
    <li className={p.points === 10 ? 'exact' : p.points === 3 ? 'near' : ''}>
      <span>Innings {p.innings}, over {p.over}: <b>{p.bucket}</b></span>
      <span>{outcome}{p.status === 'scored' && <b> +{p.points}</b>}</span>
    </li>
  );
}
