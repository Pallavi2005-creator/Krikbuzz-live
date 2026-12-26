import { currentInnings } from '../lib/matchState.js';
import { plural, STATUS_TEXT } from '../lib/format.js';
import Crest from './Crest.jsx';

const LINK_TEXT = { live: 'Live', connecting: 'Connecting…', reconnecting: 'Reconnecting…', offline: 'Offline' };

/** The match header: both teams, the live score and what the chase needs. */
export default function Scoreboard({ match, scorecard, status }) {
  const now = currentInnings(scorecard);
  const first = scorecard.innings[0];
  const teams = first ? [first.battingTeam, first.bowlingTeam] : [match?.teamA, match?.teamB].filter(Boolean);
  const chasing = scorecard.currentInnings === 2 && scorecard.target;
  const playing = scorecard.status === 'live';

  let note = 'The first ball is on its way.';
  if (scorecard.result) note = scorecard.result;
  else if (chasing) note = playing ? `Need ${plural(scorecard.runsNeeded, 'run')} from ${plural(scorecard.ballsLeft, 'ball')}` : `${first.bowlingTeam} need ${scorecard.target} to win`;
  else if (now) note = `${now.battingTeam} are batting first`;

  return (
    <section className="hero" aria-label="Scoreboard">
      <div className="wrap">
        <p className="hero-top">
          <span className={`link ${status}`} role="status">{LINK_TEXT[status]}</span>
          <span>{STATUS_TEXT[scorecard.status] ?? 'Starting soon'}</span>
          <span>Match {scorecard.gameNo ?? 1}</span>
          <span>{scorecard.oversPerInnings} overs a side</span>
        </p>
        <h1 className="sr-only">{match?.title ?? teams.join(' vs ')}</h1>
        <div className="hero-main">
          <ul className="teams">
            {teams.map((team, i) => {
              const card = scorecard.innings[i];
              const batting = card && card === now;
              return (
                <li key={team} className={batting ? 'batting' : undefined}>
                  <Crest team={team} away={team === match?.teamB} />
                  <span className="team-name">{team}</span>
                  {card
                    ? <span className="team-score"><b data-testid={batting ? 'score' : undefined}>{card.runs}/{card.wickets}</b> <span className="team-overs">(<span>{card.overs}</span> ov)</span></span>
                    : <span className="team-score yet">Yet to bat</span>}
                </li>
              );
            })}
          </ul>
          {now && (
            <dl className="rates">
              <div><dt>Run rate</dt><dd>{now.runRate.toFixed(2)}</dd></div>
              {chasing && playing && scorecard.requiredRunRate !== null && <div><dt>Req. rate</dt><dd>{scorecard.requiredRunRate.toFixed(2)}</dd></div>}
              {chasing && <div><dt>Target</dt><dd>{scorecard.target}</dd></div>}
            </dl>
          )}
        </div>
        <p className="hero-note">{note}</p>
      </div>
    </section>
  );
}
