/**
 * Pure cricket match engine. No I/O: given a state and a delivery outcome it returns the
 * stored ball fields and the next state. generateDelivery() picks a random outcome;
 * applyDelivery() applies any outcome (random or replayed from the database), so the
 * simulator can rebuild its exact state after a restart.
 *
 * Rules: wides and no-balls are not legal balls (they add runs and the over continues);
 * a no-ball gives a free hit (only a run out can dismiss); byes and leg byes are legal;
 * strike rotates on an odd number of runs run and at the end of each over; a new batter
 * replaces the dismissed one; bowlers rotate through five players, never two overs in a row.
 */
import { BOWLER_SLOTS } from './teams.js';
import { resultText } from './rules.js';
import { weightedPick } from './rng.js';

function freshInnings(battingTeam, bowlingTeam) {
  return {
    battingTeam,
    bowlingTeam,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overNo: 1,
    ballsInOver: 0,
    striker: 0,
    nonStriker: 1,
    nextBatter: 2,
    freeHit: false,
  };
}

/**
 * @param {{ gameNo: number, teamA: string, teamB: string, battingFirst: string,
 *           oversPerInnings: number, squads: Record<string, string[]> }} init
 */
export function createGame({ gameNo, teamA, teamB, battingFirst, oversPerInnings, squads }) {
  if (battingFirst !== teamA && battingFirst !== teamB) throw new Error('battingFirst must be one of the teams');
  const bowlingFirst = battingFirst === teamA ? teamB : teamA;
  return {
    gameNo,
    teamA,
    teamB,
    oversPerInnings,
    squads,
    innings: 1,
    target: null,
    firstInnings: null,
    matchOver: false,
    result: null,
    ...freshInnings(battingFirst, bowlingFirst),
  };
}

export function currentBowler(state) {
  const xi = state.squads[state.bowlingTeam];
  return xi[BOWLER_SLOTS[(state.overNo - 1) % BOWLER_SLOTS.length]];
}

/**
 * Apply one delivery outcome.
 * @param {object} state
 * @param {{ extraType?: null|'wide'|'noball'|'bye'|'legbye', runsBat?: number, extras?: number,
 *           isWicket?: boolean, wicketKind?: string, dismissedEnd?: 'striker'|'non' }} outcome
 * @returns {{ ball: object, state: object, events: string[] }}
 */
export function applyDelivery(state, outcome) {
  if (state.matchOver) throw new Error('The match is over');
  const extraType = outcome.extraType ?? null;
  const runsBat = outcome.runsBat ?? 0;
  const extras = outcome.extras ?? 0;
  const isWicket = Boolean(outcome.isWicket);
  if (isWicket && state.freeHit && outcome.wicketKind !== 'runout') {
    throw new Error('Only a run out can dismiss a batter on a free hit');
  }

  const xi = state.squads[state.battingTeam];
  const batter = xi[state.striker];
  const nonStriker = xi[state.nonStriker];
  const bowler = currentBowler(state);
  const legal = extraType !== 'wide' && extraType !== 'noball';

  const n = { ...state };
  n.runs += runsBat + extras;
  if (legal) {
    n.legalBalls += 1;
    n.ballsInOver += 1;
  }

  // Runs physically run decide the strike: wides carry a 1-run penalty, no-balls a 1-run penalty.
  let ran = runsBat;
  if (extraType === 'wide') ran = extras - 1;
  else if (extraType === 'noball') ran = runsBat;
  else if (extraType === 'bye' || extraType === 'legbye') ran = extras;
  if (ran % 2 === 1) [n.striker, n.nonStriker] = [n.nonStriker, n.striker];

  let dismissed = null;
  if (isWicket) {
    n.wickets += 1;
    const atStriker = outcome.dismissedEnd !== 'non';
    dismissed = xi[atStriker ? n.striker : n.nonStriker];
    if (n.wickets < 10) {
      if (atStriker) n.striker = n.nextBatter;
      else n.nonStriker = n.nextBatter;
      n.nextBatter += 1;
    }
  }
  n.freeHit = extraType === 'noball';

  const ball = {
    gameNo: state.gameNo,
    innings: state.innings,
    battingTeam: state.battingTeam,
    bowlingTeam: state.bowlingTeam,
    overNo: state.overNo,
    ballInOver: n.ballsInOver,
    legal,
    batter,
    nonStriker,
    bowler,
    runsBat,
    extras,
    extraType,
    isWicket,
    wicketKind: isWicket ? outcome.wicketKind : null,
    dismissed,
    freeHit: state.freeHit,
    totalRuns: n.runs,
    totalWickets: n.wickets,
    legalBalls: n.legalBalls,
  };

  const events = [];
  if (legal && n.ballsInOver === 6) {
    events.push('over_end');
    [n.striker, n.nonStriker] = [n.nonStriker, n.striker];
    n.overNo += 1;
    n.ballsInOver = 0;
  }

  const inningsOver =
    n.wickets >= 10 ||
    n.legalBalls >= state.oversPerInnings * 6 ||
    (state.innings === 2 && n.runs >= state.target);

  let next = n;
  if (inningsOver) {
    events.push('innings_end');
    if (state.innings === 1) {
      next = {
        ...n,
        ...freshInnings(state.bowlingTeam, state.battingTeam),
        innings: 2,
        target: n.runs + 1,
        firstInnings: { battingTeam: state.battingTeam, runs: n.runs, wickets: n.wickets, legalBalls: n.legalBalls },
      };
    } else {
      next = {
        ...n,
        matchOver: true,
        result: resultText({
          target: state.target,
          runs: n.runs,
          wickets: n.wickets,
          chasing: state.battingTeam,
          defending: state.bowlingTeam,
        }),
      };
      events.push('match_end');
    }
  }
  return { ball, state: next, events };
}

const WICKET_KINDS = [['caught', 50], ['bowled', 22], ['lbw', 18], ['runout', 10]];

/** Random outcome for the next delivery, weighted by match phase and chase pressure. */
export function generateDelivery(state, rng = Math.random) {
  const r = rng();
  if (r < 0.03) {
    const extras = rng() < 0.06 ? 5 : rng() < 0.1 ? 2 : 1;
    return { extraType: 'wide', runsBat: 0, extras, isWicket: false };
  }
  if (r < 0.04) {
    const runsBat = weightedPick(rng, [[0, 40], [1, 30], [2, 8], [4, 15], [6, 7]]);
    return { extraType: 'noball', runsBat, extras: 1, isWicket: false };
  }

  const maxBalls = state.oversPerInnings * 6;
  const w = { 0: 34, 1: 33, 2: 8, 3: 1, 4: 10, 6: 4, W: 5, bye: 2, legbye: 2 };
  if (state.legalBalls < Math.min(36, maxBalls * 0.3)) {
    w[4] += 2;
    w[0] -= 2;
  }
  if (state.legalBalls >= maxBalls * 0.75) {
    w[4] += 3;
    w[6] += 3;
    w.W += 2;
    w[0] -= 6;
  }
  if (state.innings === 2 && state.target) {
    const ballsLeft = maxBalls - state.legalBalls;
    const required = ballsLeft ? ((state.target - state.runs) * 6) / ballsLeft : 99;
    if (required > 10) {
      w[6] += 3;
      w[4] += 2;
      w.W += 2;
      w[0] -= 5;
    } else if (required < 6) {
      w[6] -= 2;
      w.W -= 2;
      w[1] += 4;
    }
  }

  const pick = weightedPick(rng, Object.entries(w));
  if (pick === 'W') {
    const kind = weightedPick(rng, WICKET_KINDS);
    if (state.freeHit && kind !== 'runout') return { extraType: null, runsBat: 0, extras: 0, isWicket: false };
    const dismissedEnd = kind === 'runout' && rng() < 0.4 ? 'non' : 'striker';
    return { extraType: null, runsBat: 0, extras: 0, isWicket: true, wicketKind: kind, dismissedEnd };
  }
  if (pick === 'bye' || pick === 'legbye') {
    return { extraType: pick, runsBat: 0, extras: rng() < 0.1 ? 4 : 1, isWicket: false };
  }
  return { extraType: null, runsBat: Number(pick), extras: 0, isWicket: false };
}

/** Outcome stored in a balls row (snake_case DB row or camelCase API ball). */
export function outcomeFromBall(b) {
  const batter = b.batter;
  const dismissed = b.dismissed;
  return {
    extraType: b.extra_type ?? b.extraType ?? null,
    runsBat: b.runs_bat ?? b.runsBat ?? 0,
    extras: b.extras ?? 0,
    isWicket: Boolean(b.is_wicket ?? b.isWicket),
    wicketKind: b.wicket_kind ?? b.wicketKind ?? null,
    dismissedEnd: dismissed && dismissed !== batter ? 'non' : 'striker',
  };
}

/** Rebuild the engine state of a game from its stored balls, in seq order. */
export function replayGame(init, balls) {
  let state = createGame(init);
  for (const b of balls) {
    const { ball, state: next } = applyDelivery(state, outcomeFromBall(b));
    if (ball.batter !== b.batter || ball.bowler !== b.bowler || ball.totalRuns !== (b.total_runs ?? b.totalRuns)) {
      throw new Error(`Replay diverged from stored ball seq ${b.seq}`);
    }
    state = next;
  }
  return state;
}
