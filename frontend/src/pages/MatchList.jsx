import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api.js';
import { clock, STATUS_TEXT } from '../lib/format.js';
import { offline } from '../lib/storage.js';
import Crest from '../components/Crest.jsx';
import { Alert, Skeleton } from '../components/ui.jsx';

const REFRESH_MS = 20_000;

export default function MatchList() {
  const [data, setData] = useState(null); // { matches, reports, savedAt? }
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      const { matches } = await api('/matches');
      const { summaries: reports = [] } = matches[0] ? await api(`/matches/${encodeURIComponent(matches[0].id)}/summary`).catch(() => ({})) : {};
      setData({ matches, reports });
      setError(null);
      offline.set('matches', { matches, reports, savedAt: Date.now() });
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
    <div className="wrap page home">
      <h1>Matches</h1>
      <Alert>{error && `${error}${data?.savedAt ? ` Showing scores saved at ${clock(data.savedAt)}.` : ''}`}</Alert>
      {error && <button type="button" className="quiet" onClick={load}>Try again</button>}
      {!data && !error && <div className="block"><Skeleton label="Loading matches" /></div>}
      {data?.matches.length === 0 && <p className="empty">No matches yet. Check back soon.</p>}
      <ul className="match-list">
        {data?.matches.map((m) => <li key={m.id}><MatchRow match={m} /></li>)}
      </ul>
      {data?.reports?.length > 0 && (
        <section className="reports" aria-labelledby="reports-title">
          <h2 id="reports-title">Latest innings reports</h2>
          <ul>
            {data.reports.map((r) => (
              <li key={`${r.gameNo}-${r.innings}`}>
                <p className="muted small-text">Match {r.gameNo}, {r.innings === 1 ? 'first' : 'second'} innings</p>
                <p className="report-lead">{r.summary}</p>
                <p>{r.highlights?.[0]}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function MatchRow({ match: m }) {
  return (
    <Link to={`/match/${encodeURIComponent(m.id)}`} className="match-row" aria-label={`${m.title}, ${STATUS_TEXT[m.status] ?? m.status}`}>
      <span className="match-meta"><b>{STATUS_TEXT[m.status] ?? m.status}</b> Match {m.gameNo}, {m.oversPerInnings} overs</span>
      {[m.teamA, m.teamB].map((team) => (
        <span key={team} className={`match-team${m.score?.battingTeam === team ? ' batting' : ''}`}>
          <Crest team={team} away={team === m.teamB} />
          <span>{team}</span>
          {m.score?.battingTeam === team && <b>{m.score.runs}/{m.score.wickets} <small>({m.score.overs})</small></b>}
        </span>
      ))}
      <span className="match-note">{m.result ?? (m.target ? `Target ${m.target}` : 'First innings')}<span className="go">Match centre</span></span>
    </Link>
  );
}
