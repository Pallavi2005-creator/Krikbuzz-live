/**
 * computeScorecard(balls, meta): the single source of truth for scores, used by the REST API,
 * the WebSocket hub and (Phase 3) the AI. Pure function over the API-shaped balls of ONE game,
 * in seq order.
 *
 * Overs and run rates use legal balls only. Batters: balls faced include no-balls, not wides.
 * Bowlers concede runs off the bat plus wides and no-balls, never byes or leg byes; run outs
 * are not credited to the bowler.
 */
import { BOWLER_WICKET_KINDS, oversText, resultText, runRate } from '../sim/rules.js';

const round1 = (x) => Math.round(x * 10) / 10;

function howOut(ball) {
  switch (ball.wicketKind) {
    case 'bowled': return `b ${ball.bowler}`;
    case 'caught': return `c fielder b ${ball.bowler}`;
    case 'lbw': return `lbw b ${ball.bowler}`;
    case 'runout': return 'run out';
    default: return 'out';
  }
}

function inningsCard(balls, oversPerInnings, innings, target) {
  const batting = new Map();
  const bowling = new Map();
  const overRuns = new Map(); // `${bowler}|${over}` -> { runs, legal }
  const extras = { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 };
  const fallOfWickets = [];
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  const batterRow = (name) => {
    if (!batting.has(name)) {
      batting.set(name, { name, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, out: false, howOut: 'not out' });
    }
    return batting.get(name);
  };
  const bowlerRow = (name) => {
    if (!bowling.has(name)) {
      bowling.set(name, { name, legalBalls: 0, overs: '0.0', maidens: 0, runs: 0, wickets: 0, economy: 0, wides: 0, noBalls: 0 });
    }
    return bowling.get(name);
  };

  for (const b of balls) {
    const bat = batterRow(b.batter);
    batterRow(b.nonStriker);
    const bowl = bowlerRow(b.bowler);

    runs += b.runsBat + b.extras;
    if (b.legal) legalBalls += 1;

    bat.runs += b.runsBat;
    if (b.extraType !== 'wide') bat.balls += 1;
    if (b.runsBat === 4) bat.fours += 1;
    if (b.runsBat === 6) bat.sixes += 1;

    let conceded = b.runsBat;
    if (b.extraType === 'wide') {
      extras.wides += b.extras;
      bowl.wides += b.extras;
      conceded += b.extras;
    } else if (b.extraType === 'noball') {
      extras.noBalls += b.extras;
      bowl.noBalls += b.extras;
      conceded += b.extras;
    } else if (b.extraType === 'bye') {
      extras.byes += b.extras;
    } else if (b.extraType === 'legbye') {
      extras.legByes += b.extras;
    }
    bowl.runs += conceded;
    if (b.legal) bowl.legalBalls += 1;

    const key = `${b.bowler}|${b.over}`;
    const o = overRuns.get(key) || { bowler: b.bowler, runs: 0, legal: 0 };
    o.runs += conceded;
    if (b.legal) o.legal += 1;
    overRuns.set(key, o);

    if (b.isWicket) {
      wickets += 1;
      const out = batterRow(b.dismissed);
      out.out = true;
      out.howOut = howOut(b);
      if (BOWLER_WICKET_KINDS.has(b.wicketKind)) bowl.wickets += 1;
      fallOfWickets.push({ wicket: wickets, runs, overs: oversText(legalBalls), batter: b.dismissed });
    }
  }
  extras.total = extras.wides + extras.noBalls + extras.byes + extras.legByes;

  for (const o of overRuns.values()) {
    if (o.legal === 6 && o.runs === 0) bowling.get(o.bowler).maidens += 1;
  }
  for (const bat of batting.values()) bat.strikeRate = bat.balls ? round1((bat.runs * 100) / bat.balls) : 0;
  for (const bowl of bowling.values()) {
    bowl.overs = oversText(bowl.legalBalls);
    bowl.economy = runRate(bowl.runs, bowl.legalBalls);
  }

  const complete =
    wickets >= 10 || legalBalls >= oversPerInnings * 6 || (innings === 2 && target != null && runs >= target);
  const last = balls[balls.length - 1];
  const lastOver = last ? balls.filter((b) => b.over === last.over) : [];
  const atCrease = complete || !last
    ? []
    : [last.batter, last.nonStriker].filter((name) => name !== last.dismissed);

  return {
    innings,
    battingTeam: balls[0].battingTeam,
    bowlingTeam: balls[0].bowlingTeam,
    runs,
    wickets,
    legalBalls,
    overs: oversText(legalBalls),
    runRate: runRate(runs, legalBalls),
    extras,
    complete,
    batting: [...batting.values()],
    bowling: [...bowling.values()],
    fallOfWickets,
    atCrease,
    lastOver: lastOver.map((b) => ({ seq: b.seq, label: b.label, runs: b.runs, isWicket: b.isWicket })),
  };
}

/**
 * Score line right after one delivery, sent with every "ball" WebSocket message. It needs only
 * that ball (which stores the innings totals) and, in the second innings, the target; the
 * numbers always equal computeScorecard() over the same balls (tested).
 * @param {object} ball API-shaped ball
 * @param {{ oversPerInnings: number, target?: number|null }} meta target of the chase (innings 2)
 */
export function compactScorecard(ball, { oversPerInnings, target = null }) {
  const maxBalls = oversPerInnings * 6;
  const allDone = ball.totalWickets >= 10 || ball.legalBalls >= maxBalls;
  const firstDone = ball.innings === 1 && allDone;
  const matchDone = ball.innings === 2 && (allDone || ball.totalRuns >= target);
  const chaseTarget = ball.innings === 2 ? target : firstDone ? ball.totalRuns + 1 : null;

  let runsNeeded = null;
  let ballsLeft = null;
  let requiredRunRate = null;
  if (chaseTarget != null) {
    runsNeeded = Math.max(0, chaseTarget - (ball.innings === 2 ? ball.totalRuns : 0));
    ballsLeft = Math.max(0, maxBalls - (ball.innings === 2 ? ball.legalBalls : 0));
    requiredRunRate = ballsLeft > 0 ? Math.round((runsNeeded * 600) / ballsLeft) / 100 : null;
  }
  return {
    gameNo: ball.gameNo,
    innings: ball.innings,
    oversPerInnings,
    status: matchDone ? 'completed' : firstDone ? 'innings_break' : 'live',
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    runs: ball.totalRuns,
    wickets: ball.totalWickets,
    overs: oversText(ball.legalBalls),
    runRate: runRate(ball.totalRuns, ball.legalBalls),
    target: chaseTarget,
    runsNeeded,
    ballsLeft,
    requiredRunRate,
    result: matchDone
      ? resultText({ target, runs: ball.totalRuns, wickets: ball.totalWickets, chasing: ball.battingTeam, defending: ball.bowlingTeam })
      : null,
  };
}

/**
 * @param {object[]} balls API-shaped balls of one game, seq ascending.
 * @param {{ oversPerInnings: number, gameNo?: number }} meta
 */
export function computeScorecard(balls, { oversPerInnings, gameNo = null }) {
  const first = balls.filter((b) => b.innings === 1);
  const second = balls.filter((b) => b.innings === 2);
  const innings = [];
  if (first.length) innings.push(inningsCard(first, oversPerInnings, 1, null));
  const inn1 = innings[0];
  const target = inn1 && (inn1.complete || second.length) ? inn1.runs + 1 : null;
  if (second.length) innings.push(inningsCard(second, oversPerInnings, 2, target));
  const inn2 = innings[1] || null;

  let currentInnings = innings.length ? innings[innings.length - 1].innings : 1;
  if (inn1?.complete && !inn2) currentInnings = 2;

  let chase = null;
  if (target != null) {
    const runs = inn2 ? inn2.runs : 0;
    const legal = inn2 ? inn2.legalBalls : 0;
    const runsNeeded = Math.max(0, target - runs);
    const ballsLeft = Math.max(0, oversPerInnings * 6 - legal);
    chase = {
      target,
      runsNeeded,
      ballsLeft,
      requiredRunRate: ballsLeft > 0 ? Math.round((runsNeeded * 600) / ballsLeft) / 100 : null,
    };
  }

  let result = null;
  if (inn2?.complete) {
    result = resultText({
      target,
      runs: inn2.runs,
      wickets: inn2.wickets,
      chasing: inn2.battingTeam,
      defending: inn2.bowlingTeam,
    });
  }

  const current = innings.find((i) => i.innings === currentInnings) || innings[innings.length - 1] || null;
  return {
    gameNo,
    oversPerInnings,
    currentInnings,
    status: result ? 'completed' : inn1?.complete && !inn2 ? 'innings_break' : balls.length ? 'live' : 'scheduled',
    summary: current
      ? { battingTeam: current.battingTeam, runs: current.runs, wickets: current.wickets, overs: current.overs, runRate: current.runRate }
      : null,
    target,
    runsNeeded: chase?.runsNeeded ?? null,
    ballsLeft: chase?.ballsLeft ?? null,
    requiredRunRate: chase?.requiredRunRate ?? null,
    result,
    lastSeq: balls.length ? balls[balls.length - 1].seq : null,
    innings,
  };
}
