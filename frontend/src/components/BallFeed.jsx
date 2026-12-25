import { memo } from 'react';
import { BallChip } from './ui.jsx';

const Ball = memo(function Ball({ ball }) {
  return (
    <li className="feed-ball">
      <span className="feed-over">{ball.overs}</span>
      <BallChip ball={ball} />
      <div>
        <p className="commentary">{ball.commentary ?? `${ball.bowler} to ${ball.batter}.`}</p>
        <p className="muted small-text">
          {ball.bowler} to {ball.batter}
          {ball.commentarySource === 'ai' && <span className="ai-tag" title="Worded by AI from the ball's data">AI</span>}
        </p>
      </div>
    </li>
  );
});

export default function BallFeed({ balls }) {
  return (
    <section className="card" aria-labelledby="feed-title">
      <h2 id="feed-title">Ball by ball</h2>
      {balls.length === 0 && <p className="empty">No balls yet. The feed fills up as soon as play starts.</p>}
      <ol className="feed" tabIndex={0} aria-label="Latest balls, newest first">
        {balls.map((ball, i) => {
          const below = balls[i + 1];
          const newInnings = below && (below.innings !== ball.innings || below.gameNo !== ball.gameNo);
          return [
            <Ball key={ball.seq} ball={ball} />,
            newInnings && <li key={`i${ball.seq}`} className="feed-divider">{ball.gameNo !== below.gameNo ? `Match ${ball.gameNo}: ` : 'Second innings: '}{ball.battingTeam} batting</li>,
          ];
        })}
      </ol>
    </section>
  );
}
