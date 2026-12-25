/**
 * Step 2 of "Ask the match": our code computes the answer from the stored balls. Each tool returns
 *   answer  a complete, correct sentence (the template),
 *   facts   what it is based on, as { label, value },
 *   phrase  whether the LLM may reword it. Lists that pair several people with several numbers are
 *           never reworded, because swapping two true numbers would still pass a number check.
 */
import { oversText, runRate } from '../sim/rules.js';

const plural = (n, word) => `${n} ${n === 1 ? word : word === 'six' ? 'sixes' : word === 'boundary' ? 'boundaries' : `${word}s`}`;
const fact = (label, value) => ({ label, value });
const batLine = (b) => `${b.runs}${b.out ? '' : '*'} (${b.balls})`;
const bowlLine = (b) => `${b.wickets}/${b.runs} in ${b.overs} overs`;
const listNames = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const say = (answer, facts, phrase = true) => ({ answer, facts, phrase });

/** Innings a question is about. Teams bat once, so a team picks the innings it bats in. */
function selectInnings({ scorecard }, { scope, team }, fallback) {
  const { innings } = scorecard;
  if (team) return innings.filter((i) => i.battingTeam === team);
  if (scope === 'first') return innings.filter((i) => i.innings === 1);
  if (scope === 'second') return innings.filter((i) => i.innings === 2);
  if ((scope ?? fallback) === 'match') return innings;
  return innings.slice(-1);
}

const where = (selected, ctx) =>
  selected.length > 1 || ctx.scorecard.innings.length === 1 ? 'in the match so far' : `in the ${selected[0].innings === 1 ? 'first' : 'second'} innings`;

const TOOLS = {
  score(ctx, params) {
    const inns = selectInnings(ctx, params, 'current');
    if (!inns.length) return notYet(params);
    const sentences = inns.map((i) => `${i.battingTeam} ${i.complete ? 'finished on' : 'are'} ${i.runs}/${i.wickets} in ${i.overs} overs.`);
    const { target, runsNeeded, ballsLeft, result } = ctx.scorecard;
    const facts = inns.flatMap((i) => [fact(`${i.battingTeam} score`, `${i.runs}/${i.wickets}`), fact('overs', i.overs)]);
    if (result) {
      sentences.push(`${result}.`);
      facts.push(fact('result', result));
    } else if (target !== null && inns.at(-1).innings === 2) {
      sentences.push(`They need ${plural(runsNeeded, 'run')} from ${plural(ballsLeft, 'ball')} to win.`);
      facts.push(fact('target', target), fact('runs needed', runsNeeded), fact('balls left', ballsLeft));
    }
    return say(sentences.join(' '), facts, inns.length === 1);
  },

  run_rate(ctx, params) {
    const [inn] = selectInnings(ctx, params, 'current').slice(-1);
    if (!inn) return notYet(params);
    const verb = inn.complete ? 'scored' : 'are scoring';
    return say(`${inn.battingTeam} ${verb} at ${inn.runRate} runs per over (${inn.runs} runs in ${inn.overs} overs).`,
      [fact('team', inn.battingTeam), fact('run rate', inn.runRate), fact('runs', inn.runs), fact('overs', inn.overs)]);
  },

  required_rate(ctx) {
    const { target, runsNeeded, ballsLeft, requiredRunRate, result } = ctx.scorecard;
    if (target === null) return say('There is no required rate yet: the first innings is still going on.', [fact('current innings', 1)], false);
    if (result) return say(`The chase is over: ${result}.`, [fact('result', result)], false);
    return say(`The required rate is ${requiredRunRate} runs per over: ${plural(runsNeeded, 'run')} needed from ${plural(ballsLeft, 'ball')}.`,
      [fact('required run rate', requiredRunRate), fact('runs needed', runsNeeded), fact('balls left', ballsLeft), fact('target', target)]);
  },

  target(ctx) {
    const { target, runsNeeded, ballsLeft, result } = ctx.scorecard;
    if (target === null) return say('There is no target yet: the first innings is still going on.', [fact('current innings', 1)], false);
    if (result) return say(`The target was ${target}. ${result}.`, [fact('target', target), fact('result', result)]);
    const chasing = ctx.scorecard.innings[0].bowlingTeam;
    return say(`${chasing} are chasing ${target} and need ${plural(runsNeeded, 'run')} from ${plural(ballsLeft, 'ball')}.`,
      [fact('chasing team', chasing), fact('target', target), fact('runs needed', runsNeeded), fact('balls left', ballsLeft)]);
  },

  top_scorer(ctx, params) {
    const inns = selectInnings(ctx, params, 'match');
    const rows = inns.flatMap((i) => i.batting.map((b) => ({ ...b, team: i.battingTeam })));
    if (!rows.length) return notYet(params);
    const best = Math.max(...rows.map((b) => b.runs));
    if (best === 0) return say('Nobody has scored a run off the bat yet.', [fact('most runs', 0)], false);
    const top = rows.filter((b) => b.runs === best);
    const facts = top.flatMap((b) => [fact('batter', b.name), fact('team', b.team), fact('runs', b.runs), fact('balls', b.balls)]);
    if (top.length > 1) return say(`${listNames(top.map((b) => b.name))} are level as top scorers ${where(inns, ctx)} with ${plural(best, 'run')} each.`, facts, false);
    return say(`${top[0].name} (${top[0].team}) is the top scorer ${where(inns, ctx)} with ${plural(best, 'run')} off ${plural(top[0].balls, 'ball')}.`, facts);
  },

  top_wicket_taker(ctx, params) {
    // A team here means "best bowler for that team", which bowls in the other innings.
    const inns = params.team ? ctx.scorecard.innings.filter((i) => i.bowlingTeam === params.team) : selectInnings(ctx, params, 'match');
    const rows = inns.flatMap((i) => i.bowling.map((b) => ({ ...b, team: i.bowlingTeam })));
    if (!rows.length) return notYet(params);
    const most = Math.max(...rows.map((b) => b.wickets));
    if (most === 0) return say('No bowler has taken a wicket yet.', [fact('most wickets', 0)], false);
    const level = rows.filter((b) => b.wickets === most);
    const fewest = Math.min(...level.map((b) => b.runs));
    const top = level.filter((b) => b.runs === fewest);
    const facts = level.flatMap((b) => [fact('bowler', b.name), fact('wickets', b.wickets), fact('runs conceded', b.runs), fact('overs', b.overs)]);
    if (level.length > 1) {
      const lead = top.length === 1 ? ` ${top[0].name} has the best figures, ${bowlLine(top[0])}.` : '';
      return say(`${listNames(level.map((b) => b.name))} lead ${where(inns, ctx)} with ${plural(most, 'wicket')} each.${lead}`, facts, false);
    }
    return say(`${top[0].name} (${top[0].team}) has the most wickets ${where(inns, ctx)}: ${plural(most, 'wicket')} for ${plural(top[0].runs, 'run')} in ${top[0].overs} overs.`, facts);
  },

  batter(ctx, { player }) {
    const inn = ctx.scorecard.innings.find((i) => i.batting.some((b) => b.name === player.name));
    const b = inn?.batting.find((row) => row.name === player.name);
    if (!b) return say(`${player.name} has not batted in this match yet.`, [fact('batter', player.name), fact('batted', 'no')], false);
    const state = b.out ? `is out (${b.howOut})` : inn.complete ? 'finished not out' : 'is not out';
    return say(
      `${b.name} ${b.out || inn.complete ? 'made' : 'has'} ${plural(b.runs, 'run')} off ${plural(b.balls, 'ball')} with ${plural(b.fours, 'four')} and ${plural(b.sixes, 'six')}, a strike rate of ${b.strikeRate}, and ${state}.`,
      [fact('batter', b.name), fact('runs', b.runs), fact('balls', b.balls), fact('fours', b.fours), fact('sixes', b.sixes), fact('strike rate', b.strikeRate), fact('status', b.howOut)],
    );
  },

  bowler(ctx, { player }) {
    const b = ctx.scorecard.innings.flatMap((i) => i.bowling).find((row) => row.name === player.name);
    if (!b) return say(`${player.name} has not bowled in this match yet.`, [fact('bowler', player.name), fact('bowled', 'no')], false);
    return say(`${b.name} has bowled ${b.overs} overs for ${plural(b.runs, 'run')} and ${plural(b.wickets, 'wicket')}, an economy of ${b.economy}.`,
      [fact('bowler', b.name), fact('overs', b.overs), fact('runs conceded', b.runs), fact('wickets', b.wickets), fact('maidens', b.maidens), fact('economy', b.economy)]);
  },

  most_sixes: (ctx, params) => mostOf('sixes', 'six', ctx, params),
  most_fours: (ctx, params) => mostOf('fours', 'four', ctx, params),

  boundaries(ctx, params) {
    const inns = selectInnings(ctx, params, 'match');
    if (!inns.length) return notYet(params);
    const count = (key) => inns.reduce((s, i) => s + i.batting.reduce((t, b) => t + b[key], 0), 0);
    const [fours, sixes] = [count('fours'), count('sixes')];
    return say(`There have been ${plural(fours, 'four')} and ${plural(sixes, 'six')} ${where(inns, ctx)}, ${plural(fours + sixes, 'boundary')} in all.`,
      [fact('fours', fours), fact('sixes', sixes), fact('boundaries', fours + sixes)]);
  },

  extras(ctx, params) {
    const inns = selectInnings(ctx, params, 'match');
    if (!inns.length) return notYet(params);
    const sum = (key) => inns.reduce((s, i) => s + i.extras[key], 0);
    const parts = [['wides', 'wides'], ['no-balls', 'noBalls'], ['byes', 'byes'], ['leg byes', 'legByes']].map(([label, key]) => fact(label, sum(key)));
    return say(`There have been ${plural(sum('total'), 'extra')} ${where(inns, ctx)}: ${parts.map((p) => `${p.label} ${p.value}`).join(', ')}.`,
      [fact('extras', sum('total')), ...parts], false);
  },

  partnership(ctx) {
    const inn = ctx.scorecard.innings.at(-1);
    const balls = ctx.balls.filter((b) => b.innings === inn.innings);
    const lastOut = balls.findLastIndex((b) => b.isWicket);
    const stand = balls.slice(lastOut + 1);
    const runs = stand.reduce((s, b) => s + b.runs, 0);
    const legal = stand.filter((b) => b.legal).length;
    const facts = [fact('partnership runs', runs), fact('partnership balls', legal), fact('wickets down', inn.wickets)];
    if (inn.complete) return say(`The innings is over. The final stand added ${plural(runs, 'run')} off ${plural(legal, 'ball')}.`, facts);
    const pair = inn.atCrease.length === 2 ? listNames(inn.atCrease) : 'The new pair';
    return say(`${pair} have added ${plural(runs, 'run')} off ${plural(legal, 'ball')} for this partnership.`, [...inn.atCrease.map((n) => fact('batter', n)), ...facts]);
  },

  fall_of_wickets(ctx, params) {
    const inns = selectInnings(ctx, params, 'current');
    if (!inns.length) return notYet(params);
    const inn = inns.at(-1);
    if (!inn.fallOfWickets.length) return say(`${inn.battingTeam} have not lost a wicket.`, [fact('wickets', 0)], false);
    const list = inn.fallOfWickets.map((w) => `${w.runs}/${w.wicket} (${w.batter}, ${w.overs} overs)`);
    return say(`${inn.battingTeam} have lost ${plural(inn.wickets, 'wicket')}: ${list.join(', ')}.`, list.map((v, i) => fact(`wicket ${i + 1}`, v)), false);
  },

  last_balls(ctx, { count }) {
    const inn = ctx.scorecard.innings.at(-1);
    const balls = ctx.balls.filter((b) => b.innings === inn.innings).slice(-Math.max(1, count ?? 6));
    return describeBalls(balls, balls.length === 1 ? 'The last ball' : `The last ${balls.length} balls`, inn);
  },

  last_overs(ctx, { count }) {
    const inn = ctx.scorecard.innings.at(-1);
    const balls = ctx.balls.filter((b) => b.innings === inn.innings);
    const current = balls.at(-1).over;
    const currentDone = balls.filter((b) => b.over === current && b.legal).length === 6 || inn.complete;
    if (count === 0 || count === null || count === undefined) return describeBalls(balls.filter((b) => b.over === current), `Over ${current}`, inn);
    if (count === 1) {
      const over = currentDone || current === 1 ? current : current - 1;
      return describeBalls(balls.filter((b) => b.over === over), `Over ${over}`, inn);
    }
    const from = Math.max(1, current - count + 1);
    return describeBalls(balls.filter((b) => b.over >= from), from === current ? `Over ${current}` : `Overs ${from} to ${current}`, inn);
  },

  batting_now(ctx) {
    const inn = ctx.scorecard.innings.at(-1);
    if (inn.complete) return say(`Nobody is batting right now: the ${inn.battingTeam} innings is over.`, [fact('innings', 'over')], false);
    const rows = inn.atCrease.map((name) => inn.batting.find((b) => b.name === name));
    if (rows.length < 2) return say(`${rows[0].name} is on ${batLine(rows[0])} for ${inn.battingTeam}, and a new batter is coming in.`, [fact(rows[0].name, batLine(rows[0]))], false);
    return say(`${rows.map((b) => `${b.name} ${batLine(b)}`).join(' and ')} are batting for ${inn.battingTeam}.`, rows.map((b) => fact(b.name, batLine(b))), false);
  },

  bowling_now(ctx) {
    const inn = ctx.scorecard.innings.at(-1);
    const b = inn.bowling.find((row) => row.name === ctx.balls.at(-1).bowler);
    return say(`${b.name} bowled the latest ball for ${inn.bowlingTeam} and has ${bowlLine(b)}.`, [fact('bowler', b.name), fact('figures', bowlLine(b))], false);
  },

  result(ctx) {
    const { result, innings, target, runsNeeded, ballsLeft } = ctx.scorecard;
    const first = innings[0].battingTeam;
    if (result) return say(`${result}. ${first} batted first.`, [fact('result', result), fact('batted first', first)]);
    const now = target === null ? `${first} are batting first` : `${innings[0].bowlingTeam} need ${plural(runsNeeded, 'run')} from ${plural(ballsLeft, 'ball')}`;
    return say(`The match is still going on: ${now}.`, [fact('status', 'in progress'), fact('batted first', first)], false);
  },

  leaderboard(ctx) {
    const top = ctx.leaderboard.slice(0, 3);
    if (!top.length) return say('Nobody has made a prediction in this game yet.', [fact('predictions', 0)], false);
    return say(`Prediction leaderboard: ${top.map((r) => `${r.rank}. ${r.name} with ${plural(r.points, 'point')}`).join('; ')}.`, top.map((r) => fact(`${r.rank}. ${r.name}`, `${r.points} points`)), false);
  },
};

function mostOf(key, word, ctx, params) {
  const inns = selectInnings(ctx, params, 'match');
  const rows = inns.flatMap((i) => i.batting);
  if (!rows.length) return notYet(params);
  const most = Math.max(...rows.map((b) => b[key]));
  if (most === 0) return say(`Nobody has hit a ${word} yet.`, [fact(key, 0)], false);
  const top = rows.filter((b) => b[key] === most).map((b) => b.name);
  return say(`${listNames(top)} ${top.length > 1 ? 'have' : 'has'} hit the most ${key} ${where(inns, ctx)}: ${plural(most, word)}${top.length > 1 ? ' each' : ''}.`,
    [...top.map((name) => fact('batter', name)), fact(key, most)], top.length === 1);
}

function describeBalls(balls, subject, inn) {
  const runs = balls.reduce((s, b) => s + b.runs, 0);
  const wickets = balls.filter((b) => b.isWicket).length;
  const labels = balls.map((b) => b.label).join(' ');
  return say(`${subject}: ${labels}. That is ${plural(runs, 'run')} and ${plural(wickets, 'wicket')} for ${inn.battingTeam}.`,
    [fact('balls', labels), fact('runs', runs), fact('wickets', wickets), fact('run rate in this period', runRate(runs, balls.filter((b) => b.legal).length)), fact('up to', oversText(balls.at(-1).legalBalls))], false);
}

function notYet({ team, scope }) {
  const what = team ? `${team} have not batted yet` : scope === 'second' ? 'The second innings has not started yet' : 'There is no data for that yet';
  return say(`${what}.`, [fact('status', 'not started')], false);
}

/** @param {{ scorecard: object, balls: object[], leaderboard: object[] }} ctx current game */
export function computeAnswer({ intent, ...params }, ctx) {
  if (intent !== 'leaderboard' && !ctx.scorecard.innings.length) {
    return say('The match has not started yet, so there is nothing to report.', [fact('status', 'not started')], false);
  }
  return TOOLS[intent](ctx, params);
}
