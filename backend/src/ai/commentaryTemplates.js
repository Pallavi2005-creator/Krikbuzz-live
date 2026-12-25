/**
 * Template commentary: instant, deterministic (the ball's seq picks the wording) and built only
 * from the stored data, so no shot, field position or crowd noise is ever made up.
 */
const pick = (options, seed) => options[((seed % options.length) + options.length) % options.length];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What the AI and the templates may talk about: this ball plus the totals it changed. */
export function ballContext(ball, scorecard, gameBalls) {
  const innings = gameBalls.filter((b) => b.innings === ball.innings && b.seq <= ball.seq);
  const faced = innings.filter((b) => b.batter === ball.batter);
  const batterRuns = faced.reduce((s, b) => s + b.runsBat, 0);
  const before = batterRuns - ball.runsBat;
  const outFaced = innings.filter((b) => b.batter === ball.dismissed);
  return {
    ball,
    scorecard,
    batterRuns,
    batterBalls: faced.filter((b) => b.extraType !== 'wide').length,
    milestone: before < 100 && batterRuns >= 100 ? 100 : before < 50 && batterRuns >= 50 ? 50 : null,
    bowlerWickets: innings.filter((b) => b.bowler === ball.bowler && b.isWicket && b.wicketKind !== 'runout').length,
    dismissedRuns: outFaced.reduce((s, b) => s + b.runsBat, 0),
    dismissedBalls: outFaced.filter((b) => b.extraType !== 'wide').length,
  };
}

const WICKETS = {
  bowled: ['Bowled! {bowler} gets through {out} and hits the stumps.', 'Timber! {out} is bowled by {bowler}.', '{bowler} strikes, {out} is bowled!'],
  caught: ['Caught! {out} has to go and {bowler} has the wicket.', 'In the air and taken! {out} is caught off {bowler}.', '{bowler} gets {out}, caught!'],
  lbw: ['LBW! {bowler} traps {out} in front.', 'Up goes the finger! {out} is lbw to {bowler}.', '{out} is given out lbw, and {bowler} has the wicket.'],
  runout: ['Run out! {out} is short of the crease.', 'Mix-up and a run out! {out} has to walk back.', '{out} is run out, a wicket out of nothing.'],
};

const RUNS = {
  0: ['{bowler} to {batter}, no run.', 'Dot ball. {bowler} keeps {batter} quiet.', 'No run, good from {bowler}.', '{batter} cannot get {bowler} away. Dot.',
    'Nothing off that one for {batter}.', '{bowler} gives nothing away.'],
  1: ['{batter} takes a single off {bowler}.', 'Just the single to {batter}.', '{batter} rotates the strike with a single.', 'A quick single for {batter}.', 'One more to the total, {batter} gets a single.'],
  2: ['{batter} comes back for two.', 'Two runs to {batter} off {bowler}.', 'Good running, {batter} picks up two.'],
  3: ['Three runs! {batter} pushes hard between the wickets.', '{batter} gets three off {bowler}.'],
  4: ['FOUR! {batter} finds the boundary off {bowler}.', 'Four runs! {batter} puts {bowler} away.', 'That races away for FOUR to {batter}!', '{batter} beats the field for four.'],
  6: ['SIX! {batter} sends {bowler} all the way!', 'Maximum! {batter} launches {bowler} for six.', '{batter} clears the rope, SIX runs!', 'Huge! Six to {batter} off {bowler}.'],
};

function mainLine({ ball, dismissedRuns, dismissedBalls }) {
  const { seq } = ball;
  if (ball.isWicket) {
    const score = dismissedRuns === 0 && dismissedBalls > 0 ? 'Gone for a duck.' : `${ball.dismissed} made ${dismissedRuns} (${dismissedBalls}).`;
    return `${pick(WICKETS[ball.wicketKind], seq)} ${score}`;
  }
  if (ball.extraType === 'wide') {
    return ball.extras > 1
      ? pick([`Wide from {bowler}, and ${ball.extras} runs come from it.`, `{bowler} sprays it wide, ${ball.extras} extras to the total.`], seq)
      : pick(['Wide from {bowler}, an extra run.', '{bowler} strays, wide called.', 'Too wide from {bowler}. Extra run and an extra ball.'], seq);
  }
  if (ball.extraType === 'noball') {
    const hit = ball.runsBat ? `, and {batter} adds ${plural(ball.runsBat, 'run')} off the bat` : '';
    return pick([`No-ball from {bowler}${hit}. Free hit coming up!`, `{bowler} oversteps${hit}. It is a no-ball and a free hit next.`], seq);
  }
  if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
    const kind = ball.extraType === 'bye' ? 'bye' : 'leg bye';
    return pick([`${plural(ball.extras, kind)} added to the total.`, `No bat on it, but they collect ${plural(ball.extras, kind)}.`], seq);
  }
  return pick(RUNS[ball.runsBat] ?? [`${plural(ball.runsBat, 'run')} to {batter}.`], seq);
}

function followUp({ ball, scorecard, milestone, batterRuns, batterBalls, bowlerWickets }) {
  const { seq } = ball;
  if (scorecard.result) return `${scorecard.result}!`;
  if (scorecard.status === 'innings_break') return `The innings ends on ${scorecard.runs}/${scorecard.wickets}, so the target is ${scorecard.target}.`;
  if (milestone) return milestone === 100 ? `That is a century for {batter}, ${batterRuns} off ${batterBalls} balls!` : `Fifty up for {batter}, ${batterRuns} off ${batterBalls} balls!`;
  if (ball.isWicket && ball.wicketKind !== 'runout' && bowlerWickets >= 3) return `That is ${bowlerWickets} wickets for {bowler}.`;
  if (ball.isWicket) return `{team} are ${scorecard.runs}/${scorecard.wickets}.`;
  if (ball.freeHit && ball.legal) return ball.runsBat >= 4 ? 'The free hit is punished.' : 'The free hit goes by without damage.';
  const { runsNeeded, ballsLeft } = scorecard;
  if (ball.innings === 2 && runsNeeded > 0 && ballsLeft > 0 && ballsLeft <= 24) return `{team} need ${plural(runsNeeded, 'run')} from ${plural(ballsLeft, 'ball')}.`;
  if (ball.innings === 2 && scorecard.requiredRunRate >= 10 && seq % 3 === 0) return `The required rate is ${scorecard.requiredRunRate}.`;
  if (ball.legal && ball.ballInOver === 6) return `End of over ${ball.over}, {team} are ${scorecard.runs}/${scorecard.wickets}.`;
  return '';
}

export function templateCommentary(context) {
  const { ball } = context;
  const names = { bowler: ball.bowler, batter: ball.batter, out: ball.dismissed, team: ball.battingTeam };
  return `${mainLine(context)} ${followUp(context)}`.trim().replace(/\{(\w+)\}/g, (_m, key) => names[key]);
}
