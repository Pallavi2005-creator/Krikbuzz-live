import { currentInnings } from '../lib/matchState.js';
import { plural, STATUS_TEXT } from '../lib/format.js';
import { BallChip } from './ui.jsx';

const LINK_TEXT = { live: 'Live', connecting: 'Connecting…', reconnecting: 'Reconnecting…', offline: 'Offline' };

export default function Scoreboard({ match, scorecard, status, lastBall }) {
  const innings = currentInnings(scorecard);
  const first = scorecard.innings[0];
  const chasing = scorecard.currentInnings === 2 && scorecard.target;
  const bowler = innings?.bowling.find((b) => b.name === lastBall?.bowler) ?? null;
  return (
    <section className="board" aria-label="Scoreboard">
      <div className="board-top">
        <span className={`link ${status}`} role="status"><span className="dot" aria-hidden="true" />{LINK_TEXT[status]}</span>
        <span>{STATUS_TEXT[scorecard.status] ?? 'Starting soon'} · Match {scorecard.gameNo}</span>
      </div>
      <h1 className="board-title">{match?.title ?? innings?.battingTeam}</h1>
      {innings ? (
        <>
          <div className="board-score">
            <div>
              <span className="team">{innings.battingTeam}</span>
              <span className="score" data-testid="score">{innings.runs}<i>/</i>{innings.wickets}</span>
            </div>
            <dl>
              <div><dt>Overs</dt><dd>{innings.overs}</dd></div>
              <div><dt>Run rate</dt><dd>{innings.runRate.toFixed(2)}</dd></div>
              {chasing && <div><dt>Target</dt><dd>{scorecard.target}</dd></div>}
              {chasing && scorecard.requiredRunRate !== null && scorecard.status === 'live' && <div><dt>Req. rate</dt><dd>{scorecard.requiredRunRate.toFixed(2)}</dd></div>}
            </dl>
          </div>
          <p className="board-note">
            {scorecard.result
              ?? (chasing
                ? scorecard.status === 'live' && scorecard.runsNeeded !== null
                  ? `Need ${plural(scorecard.runsNeeded, 'run')} from ${plural(scorecard.ballsLeft, 'ball')}. ${first.battingTeam} made ${first.runs}/${first.wickets}.`
                  : `${first.battingTeam} made ${first.runs}/${first.wickets}. Target ${scorecard.target}.`
                : `${innings.battingTeam} batting first, ${scorecard.oversPerInnings} overs a side.`)}
          </p>
          <div className="board-players">
            <ul aria-label="At the crease">
              {innings.batting.filter((b) => innings.atCrease.includes(b.name)).map((b) => (
                <li key={b.name}><span>{b.name}</span><b>{b.runs} <small>({b.balls})</small></b></li>
              ))}
            </ul>
            {bowler && (
              <ul aria-label="Bowling">
                <li><span>{bowler.name}</span><b>{bowler.wickets}/{bowler.runs} <small>({bowler.overs} ov)</small></b></li>
              </ul>
            )}
          </div>
          <div className="this-over">
            <span id="this-over">This over</span>
            <ol aria-labelledby="this-over">{innings.lastOver.map((b) => <li key={b.seq}><BallChip ball={b} /></li>)}</ol>
          </div>
        </>
      ) : <p className="board-note">The first ball is on its way.</p>}
    </section>
  );
}
