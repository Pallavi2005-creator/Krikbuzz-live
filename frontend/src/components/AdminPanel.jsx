import { useState } from 'react';
import { useAuth } from '../auth.jsx';
import { Alert } from './ui.jsx';

const SPEEDS = [500, 1000, 1500, 2000, 2500, 3000];

export default function AdminPanel({ matchId, match, onChange }) {
  const { api } = useAuth();
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  if (!match) return null;
  const { state, msPerBall } = match.simulator;

  async function control(body) {
    setBusy(true);
    setError(null);
    try {
      onChange((await api(`/matches/${encodeURIComponent(matchId)}/simulate`, { method: 'POST', body })).match);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="admin" aria-labelledby="admin-title">
      <div className="wrap">
      <h2 id="admin-title">Simulator <span className="muted">{state}</span></h2>
      <div className="admin-controls">
        {state === 'running'
          ? <button type="button" disabled={busy} onClick={() => control({ action: 'pause' })}>Pause</button>
          : <button type="button" disabled={busy} onClick={() => control({ action: 'start' })}>Start</button>}
        <label>Speed{' '}
          <select value={msPerBall} disabled={busy} onChange={(e) => control({ action: 'speed', msPerBall: Number(e.target.value) })}>
            {[...new Set([...SPEEDS, msPerBall])].sort((a, b) => a - b).map((ms) => <option key={ms} value={ms}>{ms / 1000} s a ball</option>)}
          </select>
        </label>
        <button type="button" className="quiet" disabled={busy} onClick={() => window.confirm('Abandon this match and start a new one for everyone?') && control({ action: 'reset' })}>Start a new match</button>
      </div>
      <Alert>{error}</Alert>
      </div>
    </section>
  );
}
