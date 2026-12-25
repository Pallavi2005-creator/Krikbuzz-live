import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api.js';
import { clock, STATUS_TEXT } from '../lib/format.js';
import { offline } from '../lib/storage.js';
import { Alert, Skeleton } from '../components/ui.jsx';

const REFRESH_MS = 20_000;

export default function MatchList() {
  const [data, setData] = useState(null); // { matches, savedAt? }
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      const { matches } = await api('/matches');
      setData({ matches });
      setError(null);
      offline.set('matches', { matches, savedAt: Date.now() });
    } catch (err) {
      setError(err.message);
      const saved = await offline.get('matches');
      if (saved) setData((current) => current ?? saved);
    }
  }, []);

  useEffect(() => {
    document.title = 'Matches · Krikbuzz Live';
    load();
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), REFRESH_MS);
    window.addEventListener('online', load);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', load);
    };
  }, [load]);

  return (
    <>
      <h1>Matches</h1>
      <Alert>{error && `${error}${data?.savedAt ? ` Showing scores saved at ${clock(data.savedAt)}.` : ''}`}</Alert>
      {error && <button type="button" className="quiet" onClick={load}>Try again</button>}
      {!data && !error && <div className="card"><Skeleton label="Loading matches" /></div>}
      {data?.matches.length === 0 && <p className="empty">No matches yet. Check back soon.</p>}
      <ul className="match-list">
        {data?.matches.map((m) => (
          <li key={m.id}>
            <Link to={`/match/${encodeURIComponent(m.id)}`} className="board match-card">
              <span className="board-status">{STATUS_TEXT[m.status] ?? m.status} · Match {m.gameNo}</span>
              <strong>{m.title}</strong>
              {m.score && <span className="score-line">{m.score.battingTeam} <b>{m.score.runs}/{m.score.wickets}</b> ({m.score.overs} ov)</span>}
              <span className="board-note">{m.result ?? (m.target && m.score ? `Target ${m.target}` : `${m.oversPerInnings} overs a side`)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
