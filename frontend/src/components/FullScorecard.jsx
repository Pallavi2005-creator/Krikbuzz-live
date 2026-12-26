export default function FullScorecard({ scorecard }) {
  if (!scorecard.innings.length) return <section className="block"><h2>Scorecard</h2><p className="empty">The scorecard appears after the first ball.</p></section>;
  return (
    <section className="block" aria-labelledby="card-title">
      <h2 id="card-title">Scorecard</h2>
      {[...scorecard.innings].reverse().map((i) => (
        <details key={`${scorecard.gameNo}-${i.innings}`} open={i.innings === scorecard.currentInnings}>
          <summary><span>{i.battingTeam}</span> <b>{i.runs}/{i.wickets}</b> <span className="muted">({i.overs} ov)</span></summary>
          <div className="table-scroll">
            <table>
              <caption className="sr-only">{i.battingTeam} batting</caption>
              <thead><tr><th scope="col">Batter</th><Num t="Runs">R</Num><Num t="Balls">B</Num><Num t="Fours">4s</Num><Num t="Sixes">6s</Num><Num t="Strike rate">SR</Num></tr></thead>
              <tbody>
                {i.batting.map((b) => (
                  <tr key={b.name}>
                    <th scope="row">{b.name}<small>{b.out ? b.howOut : 'not out'}</small></th>
                    <td><b>{b.runs}</b></td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td><td>{b.strikeRate ?? '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted small-text">Extras {i.extras.total} (wd {i.extras.wides}, nb {i.extras.noBalls}, b {i.extras.byes}, lb {i.extras.legByes})</p>
            <table>
              <caption className="sr-only">{i.bowlingTeam} bowling</caption>
              <thead><tr><th scope="col">Bowler</th><Num t="Overs">O</Num><Num t="Maidens">M</Num><Num t="Runs">R</Num><Num t="Wickets">W</Num><Num t="Economy">Econ</Num></tr></thead>
              <tbody>
                {i.bowling.map((b) => (
                  <tr key={b.name}><th scope="row">{b.name}</th><td>{b.overs}</td><td>{b.maidens}</td><td>{b.runs}</td><td><b>{b.wickets}</b></td><td>{b.economy ?? '–'}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          {i.fallOfWickets.length > 0 && <p className="small-text"><b>Fall of wickets</b> {i.fallOfWickets.map((w) => `${w.runs}/${w.wicket} (${w.batter}, ${w.overs})`).join(', ')}</p>}
        </details>
      ))}
    </section>
  );
}

const Num = ({ t, children }) => <th scope="col"><abbr title={t}>{children}</abbr></th>;
