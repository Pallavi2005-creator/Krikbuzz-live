import { plural } from '../lib/format.js';
import { currentInnings } from '../lib/matchState.js';
import { BallChip } from './ui.jsx';

/** Who is batting and bowling right now, and the over so far. */
export default function AtTheCrease({ scorecard, lastBall }) {
  const innings = currentInnings(scorecard);
  if (!innings) return null;
  const batters = innings.batting.filter((b) => innings.atCrease.includes(b.name));
  const bowler = innings.bowling.find((b) => b.name === lastBall?.bowler);
  return (
    <section className="block crease" aria-label="In the middle">
      <div className="crease-tables">
        <table>
          <caption className="sr-only">At the crease</caption>
          <thead><tr><th scope="col">Batting</th><th scope="col">R</th><th scope="col">B</th><th scope="col">4s</th><th scope="col">6s</th><th scope="col">SR</th></tr></thead>
          <tbody>
            {batters.map((b) => <tr key={b.name}><th scope="row">{b.name}</th><td><b>{b.runs}</b></td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td><td>{b.strikeRate.toFixed(1)}</td></tr>)}
            {batters.length < 2 && <tr className="waiting"><th scope="row">{innings.complete ? 'Innings over' : 'New batter coming in'}</th><td colSpan={5} /></tr>}
          </tbody>
        </table>
        <table>
          <caption className="sr-only">Bowling</caption>
          <thead><tr><th scope="col">Bowling</th><th scope="col">O</th><th scope="col">M</th><th scope="col">R</th><th scope="col">W</th><th scope="col">Econ</th></tr></thead>
          <tbody>{bowler && <tr><th scope="row">{bowler.name}</th><td>{bowler.overs}</td><td>{bowler.maidens}</td><td>{bowler.runs}</td><td><b>{bowler.wickets}</b></td><td>{bowler.economy.toFixed(1)}</td></tr>}</tbody>
        </table>
      </div>
      <div className="this-over">
        <span id="this-over">This over</span>
        <ol aria-labelledby="this-over">{innings.lastOver.map((b) => <li key={b.seq}><BallChip ball={b} /></li>)}</ol>
        <span className="this-over-total">{plural(innings.lastOver.reduce((n, b) => n + b.runs, 0), 'run')}</span>
      </div>
    </section>
  );
}
