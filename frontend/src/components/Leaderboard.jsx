import { useAuth } from '../auth.jsx';

export default function Leaderboard({ state }) {
  const { user } = useAuth();
  const { leaderboard } = state;
  const listed = leaderboard.some((r) => r.userId === user?.id);
  return (
    <section className="block" aria-labelledby="board-title">
      <h2 id="board-title">Leaderboard <span className="muted">this match</span></h2>
      {leaderboard.length === 0 ? <p className="empty">Nobody has predicted in this match yet. Be the first.</p> : (
        <table className="leaderboard">
          <thead><tr><th scope="col">Rank</th><th scope="col">Fan</th><th scope="col">Exact</th><th scope="col">Points</th></tr></thead>
          <tbody>
            {leaderboard.map((r) => (
              <tr key={r.userId} className={r.userId === user?.id ? 'me' : undefined}>
                <td>{r.rank}</td><th scope="row">{r.name}{r.userId === user?.id && ' (you)'}</th><td>{r.correct}/{r.predictions}</td><td><b>{r.points}</b></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {user && leaderboard.length > 0 && !listed && <p className="muted small-text">You join the table after your first predicted over is scored.</p>}
    </section>
  );
}
