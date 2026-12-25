/**
 * Keeps the full scorecard up to date from live balls, which carry only a compact score line.
 * Same rules as the server's computeScorecard(); tests/scorecard.test.js checks them against it.
 */
const oversText = (legal) => `${Math.floor(legal / 6)}.${legal % 6}`;
const runRate = (runs, legal) => (legal ? Math.round((runs * 600) / legal) / 100 : 0);
const EXTRAS = { wide: 'wides', noball: 'noBalls', bye: 'byes', legbye: 'legByes' };
const HOW_OUT = { bowled: (b) => `b ${b}`, caught: (b) => `c fielder b ${b}`, lbw: (b) => `lbw b ${b}`, runout: () => 'run out' };

const newInnings = (ball) => ({
  innings: ball.innings, battingTeam: ball.battingTeam, bowlingTeam: ball.bowlingTeam, runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: 0,
  extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 }, complete: false, batting: [], bowling: [], fallOfWickets: [], atCrease: [], lastOver: [],
});

function row(list, name, blank) {
  let found = list.find((r) => r.name === name);
  if (!found) list.push(found = { name, ...blank });
  return found;
}
const batterRow = (card, name) => row(card.batting, name, { runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, out: false, howOut: 'not out' });

/** @returns the scorecard after `ball`; `line` is the compact scorecard sent with it */
export function applyBall(scorecard, ball, line) {
  const next = scorecard?.gameNo === ball.gameNo ? structuredClone(scorecard) : { gameNo: ball.gameNo, innings: [] };
  let card = next.innings.find((i) => i.innings === ball.innings);
  if (!card) next.innings.push(card = newInnings(ball));

  // An over starts when the last one had its six legal balls. Wides and no-balls ("wd", "nb+1") are not legal.
  if (card.lastOver.filter((b) => !/wd|nb/.test(b.label)).length === 6) card.lastOver = [];
  card.lastOver.push({ seq: ball.seq, label: ball.label, runs: ball.runs, isWicket: ball.isWicket });

  const bat = batterRow(card, ball.batter);
  batterRow(card, ball.nonStriker);
  const bowl = row(card.bowling, ball.bowler, { legalBalls: 0, overs: '0.0', maidens: 0, runs: 0, wickets: 0, economy: 0, wides: 0, noBalls: 0 });
  card.runs += ball.runsBat + ball.extras;
  if (ball.legal) card.legalBalls += 1;

  bat.runs += ball.runsBat;
  if (ball.extraType !== 'wide') bat.balls += 1;
  if (ball.runsBat === 4) bat.fours += 1;
  if (ball.runsBat === 6) bat.sixes += 1;
  bat.strikeRate = bat.balls ? Math.round((bat.runs * 1000) / bat.balls) / 10 : 0;

  const extra = EXTRAS[ball.extraType];
  if (extra) {
    card.extras[extra] += ball.extras;
    card.extras.total += ball.extras;
  }
  const charged = extra === 'wides' || extra === 'noBalls';
  if (charged) bowl[extra] += ball.extras;
  bowl.runs += ball.runsBat + (charged ? ball.extras : 0);
  if (ball.legal) bowl.legalBalls += 1;
  bowl.overs = oversText(bowl.legalBalls);
  bowl.economy = runRate(bowl.runs, bowl.legalBalls);
  // Byes and leg byes ("1b", "4lb") do not spoil a maiden.
  if (ball.legal && card.legalBalls % 6 === 0 && card.lastOver.every((b) => b.runs === 0 || /^\d+l?b$/.test(b.label))) bowl.maidens += 1;

  if (ball.isWicket) {
    card.wickets += 1;
    Object.assign(batterRow(card, ball.dismissed), { out: true, howOut: HOW_OUT[ball.wicketKind]?.(ball.bowler) ?? 'out' });
    if (ball.wicketKind !== 'runout') bowl.wickets += 1;
    card.fallOfWickets.push({ wicket: card.wickets, runs: card.runs, overs: oversText(card.legalBalls), batter: ball.dismissed });
  }
  card.overs = oversText(card.legalBalls);
  card.runRate = runRate(card.runs, card.legalBalls);
  card.complete = line.status !== 'live';
  card.atCrease = card.complete ? [] : [ball.batter, ball.nonStriker].filter((name) => name !== ball.dismissed);

  const { battingTeam, runs, wickets, overs, runRate: rate } = card;
  const { oversPerInnings, status, target, runsNeeded, ballsLeft, requiredRunRate, result } = line;
  return {
    ...next, oversPerInnings, status, target, runsNeeded, ballsLeft, requiredRunRate, result, lastSeq: ball.seq,
    currentInnings: status === 'innings_break' ? 2 : ball.innings,
    summary: { battingTeam, runs, wickets, overs, runRate: rate },
  };
}

/** False if our sums ever differ from the server's line: time to load the full scorecard again. */
export function agrees(scorecard, line) {
  const card = scorecard.innings.find((i) => i.innings === line.innings);
  return Boolean(card) && card.runs === line.runs && card.wickets === line.wickets && card.overs === line.overs;
}
