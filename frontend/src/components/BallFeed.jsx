import { memo, useMemo, useState } from 'react';
import { plural } from '../lib/format.js';
import { BallChip } from './ui.jsx';

const OVERS_SHOWN = 3;

/** Newest first: [{ key, over, balls, whole }] with one entry per over. */
export function groupByOver(balls) {
  const groups = [];
  for (const ball of balls) {
    const key = `${ball.gameNo}-${ball.innings}-${ball.over}`;
    if (groups.at(-1)?.key !== key) groups.push({ key, over: ball.over, balls: [] });
    groups.at(-1).balls.push(ball);
  }
  // Only the oldest over can be cut off, by the length of the feed.
  return groups.map((g, i) => ({ ...g, whole: i < groups.length - 1 }));
}

const Ball = memo(function Ball({ ball }) {
  return (
    <li className={`feed-ball${ball.isWicket ? ' out' : ''}`}>
      <span className="feed-over">{ball.over - 1}.{ball.ballInOver}</span>
      <BallChip ball={ball} />
      <div>
        <p className="feed-who">{ball.bowler} to {ball.batter}{ball.commentarySource === 'ai' && <span className="ai-tag" title="Written by AI from this ball's data"> · AI commentary</span>}</p>
        <p className="commentary">{ball.commentary ?? '…'}</p>
      </div>
    </li>
  );
});

export default function BallFeed({ balls }) {
  const [all, setAll] = useState(false);
  const groups = useMemo(() => groupByOver(balls), [balls]);
  const shown = all ? groups : groups.slice(0, OVERS_SHOWN);
  return (
    <section className="block feed" aria-labelledby="feed-title">
      <h2 id="feed-title">Ball by ball</h2>
      {balls.length === 0 && <p className="empty">No balls yet. The feed fills up as soon as play starts.</p>}
      {shown.map(({ key, over, balls: list, whole }) => (
        <section key={key} aria-label={`Over ${over}`}>
          <h3 className="over-head">
            <span>Over {over}</span>
            {whole && <span className="over-runs">{plural(list.reduce((n, b) => n + b.runs, 0), 'run')}</span>}
            <span className="over-score">{list[0].battingTeam} {list[0].totalRuns}/{list[0].totalWickets}</span>
          </h3>
          <ol>{list.map((ball) => <Ball key={ball.seq} ball={ball} />)}</ol>
        </section>
      ))}
      {groups.length > OVERS_SHOWN && <button type="button" className="more" onClick={() => setAll(!all)}>{all ? 'Show fewer overs' : 'Show earlier overs'}</button>}
    </section>
  );
}
