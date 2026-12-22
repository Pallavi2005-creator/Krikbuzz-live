/**
 * Scaffold only: confirms the frontend can reach the API. The full match centre
 * (scoreboard, feed, predictions, chat, Ask the match) is built in Phase 4.
 */
import { useEffect, useState } from 'react';

export default function App() {
  const [state, setState] = useState({ loading: true, error: null, matches: [] });

  useEffect(() => {
    fetch('/api/matches')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => setState({ loading: false, error: null, matches: data.matches }))
      .catch((err) => setState({ loading: false, error: err.message, matches: [] }));
  }, []);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 16, maxWidth: 640, margin: '0 auto' }}>
      <h1>Krikbuzz Live</h1>
      {state.loading && <p>Loading matches...</p>}
      {state.error && <p role="alert">Could not reach the server ({state.error}).</p>}
      {!state.loading && !state.error && state.matches.length === 0 && <p>No matches yet.</p>}
      <ul>
        {state.matches.map((m) => (
          <li key={m.id}>
            <strong>{m.title}</strong>
            {m.score && ` - ${m.score.battingTeam} ${m.score.runs}/${m.score.wickets} (${m.score.overs})`}
          </li>
        ))}
      </ul>
    </main>
  );
}
