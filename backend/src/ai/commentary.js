/**
 * Commentary for every ball, always in the background: the simulator and the hub never wait for it.
 *   1. As soon as a ball is out, its template line is stored and sent.
 *   2. When the over ends, one LLM call rewrites that over's lines. Each line is checked against
 *      its own ball; good ones replace the template (same "commentary" message, source "ai").
 * One call per over, only while a fan is connected, and only within the low-priority quota.
 */
import { cleanLine, checkAgainstFacts } from './factGuard.js';
import { firstUnknownWord } from './commentaryWords.js';
import { ballContext, templateCommentary } from './commentaryTemplates.js';
import { parseJsonObject, settleSoon } from '../llm/llmService.js';
import { getGameBalls, getMatchRow, withScorecards } from '../services/matchService.js';

const MAX_CHARS = 200;
const LLM_TIMEOUT_MS = 9000;

const SYSTEM = `You are a lively, warm TV cricket commentator. You get the balls of one over and write one spoken line for each ball.
How it should sound:
- React to the moment: excited for a four, a six or a wicket, calm and dry for a dot or a single.
- Never list the data. Do not start with "<bowler> bowls". Leave out the score and other numbers unless the ball's "mention" field gives them, and then work them in naturally.
- Name one player in most lines, both only when it helps. Vary the openings and the shape of the sentences. 6 to 22 words, plain text.
Strict rules:
- Talk only about the RESULT of the ball and the MOOD. Never describe how it was bowled or hit, where it went, what a player did with the bat, body or face, the crowd, partnerships, the run rate or history: you cannot see any of that. Never calculate.
- Plain, everyday words. A line is thrown away if it uses colourful verbs or details you cannot know: nudges, taps, sneaks, blasts, smashes, clips, watches, smiles, feels, celebrates, line, length, rhythm, partnership, run rate, off the mark.
- "bowler" bowled the ball and "batter" faced it: never swap them. Byes, leg byes and wides are not the batter's runs.
- Say what happened, with the right word (dot, single, two, four, six, wide, no-ball, bye, leg bye, or how the batter got out) and name at least one of the players given.
Examples of the style:
{"what":"dot ball","bowler":"A. Khan","batter":"B. Lal"} -> "Nothing doing for Lal, Khan wins that little battle. Dot ball."
{"what":"four runs","bowler":"A. Khan","batter":"B. Lal"} -> "Four! Lal has been waiting for one like that from Khan."
{"what":"wicket, caught","bowler":"A. Khan","batter":"B. Lal","out":"B. Lal"} -> "Gone! Caught, and it is a big moment for Khan. Lal has to go."
Write two different versions for each ball, the second one simpler. Reply with JSON only, one entry per ball, with the ball's own seq: {"lines":[{"seq":12,"text":"...","simple":"..."},{"seq":13,"text":"...","simple":"..."}]}`;

/** The facts one ball's line may use. */
export function ballFacts({ ball, scorecard, batterRuns, batterBalls, milestone, bowlerWickets, dismissedRuns, dismissedBalls }) {
  const facts = { what: describe(ball), bowler: ball.bowler, batter: ball.batter };
  if (ball.isWicket) facts.out = ball.dismissed;
  // Totals only on the balls where a commentator would bring them up; otherwise the AI recites them.
  const mention = [];
  if (ball.isWicket) mention.push(`${ball.dismissed} made ${dismissedRuns} runs off ${dismissedBalls} balls`, `${ball.battingTeam} are ${scorecard.runs}/${scorecard.wickets}`);
  if (ball.isWicket && ball.wicketKind !== 'runout' && bowlerWickets > 1) mention.push(`${bowlerWickets} wickets for ${ball.bowler}`);
  if (milestone) mention.push(`${milestone === 100 ? 'century (100)' : 'fifty, a half-century (50)'} for ${ball.batter}, ${batterRuns} runs off ${batterBalls} balls`);
  if (ball.freeHit) mention.push('this was a free hit');
  if (scorecard.result) mention.push(scorecard.result);
  else if (scorecard.status === 'innings_break') mention.push(`the innings is over and the target is ${scorecard.target}`);
  else if (ball.innings === 2 && scorecard.ballsLeft <= 24) mention.push(`${scorecard.runsNeeded} runs needed from ${scorecard.ballsLeft} balls`);
  if (mention.length) facts.mention = mention.join('; ');
  return facts;
}

function describe(ball) {
  if (ball.isWicket) return { bowled: 'wicket, bowled', caught: 'wicket, caught', lbw: 'wicket, lbw', runout: 'wicket, run out' }[ball.wicketKind];
  if (ball.extraType === 'wide') return `wide, ${ball.extras} extra ${ball.extras === 1 ? 'run' : 'runs'}`;
  if (ball.extraType === 'noball') return `no-ball, 1 extra run${ball.runsBat ? ` and ${ball.runsBat} runs off the bat` : ''}, free hit next`;
  if (ball.extraType === 'bye') return `${ball.extras} bye`;
  if (ball.extraType === 'legbye') return `${ball.extras} leg bye`;
  return { 0: 'dot ball, no run, 0 runs', 1: 'a single, 1 run', 4: 'four, a boundary, 4 runs', 6: 'six, a maximum, 6 runs' }[ball.runsBat] ?? `${ball.runsBat} runs`;
}

/** What the line says happened must match what happened. */
const EVENTS = [
  [/\b(six|sixer|maximum)\b/i, (b) => b.runsBat === 6],
  [/\b(four|boundary)\b/i, (b) => b.runsBat >= 4 || b.extras === 4],
  [/\b(single)\b/i, (b) => b.runsBat === 1],
  [/\b(dot|no run|scoreless)\b/i, (b) => b.runsBat + b.extras === 0 && !b.isWicket],
  [/\b(wide)\b/i, (b) => b.extraType === 'wide'],
  [/\b(no[- ]ball|oversteps?|overstepped)\b/i, (b) => b.extraType === 'noball'],
  [/\b(leg[- ]?byes?)\b/i, (b) => b.extraType === 'legbye'],
  [/(?<!leg[- ]?)\bbyes?\b/i, (b) => b.extraType === 'bye'],
  [/\b(clean bowled|bowled him|bowled!|timber)\b/i, (b) => b.wicketKind === 'bowled'],
  [/\b(caught)\b/i, (b) => b.wicketKind === 'caught'],
  [/\b(lbw)\b/i, (b) => b.wicketKind === 'lbw'],
  [/\b(run[- ]out)\b/i, (b) => b.wicketKind === 'runout'],
  [/\b(dismiss(?:ed|es|al)|departs|falls|is out|is gone)\b/i, (b) => b.isWicket],
];

/** "<bowler> adds two" or "<batter> gives a wide": true words, wrong person. */
function swapsRoles(line, ball) {
  const did = (name, verbs) => name.split(' ').some((part) => new RegExp(`\\b${part}\\b (?:just |then |also |quickly )?(?:${verbs})\\b`, 'i').test(line));
  return did(ball.bowler, 'adds?|scores?|hits?|finds?|collects?|picks?|runs?|rotates?|bats?|makes?|reach(?:es)?|faces?|gets? (?:one|two|three|four|six|a single|a run)')
    || did(ball.batter, 'gives?|concedes?|bowls?|strays?|oversteps?|strikes');
}

/** @returns {{ ok: boolean, text?: string, reason?: string }} */
export function validateCommentary(text, context) {
  const line = cleanLine(text, MAX_CHARS);
  if (!line) return { ok: false, reason: 'not one short line' };
  const { ball } = context;
  if (!line.includes(ball.batter.split(' ')[0]) && !line.includes(ball.batter.split(' ')[1]) &&
      ![ball.bowler, ball.dismissed ?? ball.bowler].some((n) => n.split(' ').some((part) => line.includes(part)))) {
    return { ok: false, reason: 'names nobody' };
  }
  const facts = Object.values(ballFacts(context));
  const unknown = firstUnknownWord(line, facts);
  if (unknown) return { ok: false, reason: `"${unknown}" may be an invented detail` };
  for (const [pattern, isTrue] of EVENTS) {
    const word = line.match(pattern)?.[0];
    if (word && !isTrue(ball)) return { ok: false, reason: `"${word}" did not happen` };
  }
  if (swapsRoles(line, ball)) return { ok: false, reason: 'mixes up batter and bowler' };
  if (ball.isWicket && !/\b(wicket|out|bowled|caught|lbw|gone|dismissed|departs|falls|strikes)\b/i.test(line)) return { ok: false, reason: 'misses the wicket' };
  const check = checkAgainstFacts(line, ball.innings === 2 ? [...facts, 'chase to win'] : facts);
  return check.ok ? { ok: true, text: line } : check;
}

/** One LLM call for the balls of an over. */
export function commentaryRequest(contexts) {
  return {
    feature: 'commentary',
    priority: 'low',
    prefer: 'gemini', // follows the wording rules best, and spares Groq's quota for Ask and moderation
    json: true,
    system: SYSTEM,
    user: JSON.stringify({ balls: contexts.map((c) => ({ seq: c.ball.seq, ...ballFacts(c) })) }),
    maxTokens: 130 * contexts.length,
    timeoutMs: LLM_TIMEOUT_MS,
    temperature: 0.8,
  };
}

/**
 * seq -> [versions], from the reply shapes models actually use: {"lines":[{seq,text}]}, a bare array, or
 * plain strings in ball order. Reading is tolerant, validateCommentary() is not: every line is
 * still checked against the ball it is matched to.
 */
export function readLines(reply, contexts) {
  let lines = parseJsonObject(reply)?.lines;
  if (!Array.isArray(lines)) {
    try {
      lines = JSON.parse(reply.slice(reply.indexOf('['), reply.lastIndexOf(']') + 1));
    } catch {
      return null;
    }
  }
  if (!Array.isArray(lines)) return null;
  if (lines.length === contexts.length && lines.every((l) => typeof l === 'string')) {
    return new Map(contexts.map((c, i) => [c.ball.seq, [lines[i]]]));
  }
  return new Map(lines.map((l) => [Number(l?.seq), [l?.text, l?.simple]]));
}

/** The first version that passes, or the reason the first one failed. */
export function firstValid(versions, context) {
  const verdicts = (versions?.length ? versions : [undefined]).map((text) => validateCommentary(text, context));
  return verdicts.find((v) => v.ok) ?? verdicts[0];
}

export class CommentaryService {
  /** @param {{ db: any, bus: any, broadcaster: any, llm: any, logger: any, hasViewers?: (matchId: string) => boolean }} opts */
  constructor({ db, bus, broadcaster, llm, logger, hasViewers = () => true }) {
    this.db = db;
    this.bus = bus;
    this.broadcaster = broadcaster;
    this.llm = llm;
    this.log = logger.child({ component: 'commentary' });
    this.hasViewers = hasViewers;
    this.games = new Map(); // matchId -> { gameNo, balls, pending contexts of the current over }
    this.queue = Promise.resolve();
    this.aiCall = null;
    this.stats = { template: 0, ai: 0, rejected: 0 };
    this.onBall = (e) => this.#enqueue(() => this.#comment(e));
    this.onOverDone = (e) => this.#enqueue(() => this.#startRewrite(e.matchId));
  }

  start() {
    this.bus.on('ball', this.onBall);
    this.bus.on('over_end', this.onOverDone);
    this.bus.on('innings_end', this.onOverDone);
  }

  async stop() {
    this.bus.off('ball', this.onBall);
    this.bus.off('over_end', this.onOverDone);
    this.bus.off('innings_end', this.onOverDone);
    await this.queue;
    await settleSoon(this.aiCall);
  }

  /** Writes template lines for balls of the current game that have none (after a crash or an upgrade). */
  async recover(matchId) {
    const match = await getMatchRow(this.db, matchId);
    if (!match?.game_no) return;
    const balls = await getGameBalls(this.db, matchId, match.game_no);
    for (const { ball, scorecard } of await withScorecards(this.db, match, balls)) {
      if (!ball.commentary) await this.#store(ball, templateCommentary(ballContext(ball, scorecard, balls)), 'template');
    }
  }

  #enqueue(job) {
    this.queue = this.queue.then(job).catch((err) => this.log.error({ err }, 'commentary failed'));
  }

  async #comment({ matchId, ball, scorecard }) {
    let game = this.games.get(matchId);
    if (game?.gameNo !== ball.gameNo || game.balls.at(-1)?.seq !== ball.seq - 1) {
      game = { gameNo: ball.gameNo, balls: (await getGameBalls(this.db, matchId, ball.gameNo)).filter((b) => b.seq < ball.seq), pending: [] };
      this.games.set(matchId, game);
    }
    game.balls.push(ball);
    const context = ballContext(ball, scorecard, game.balls);
    game.pending.push(context);
    await this.#store(ball, templateCommentary(context), 'template');
    this.stats.template += 1;
  }

  /** Stored before it is sent, so a fan who is replaying gets it from the row or from the message. */
  async #store(ball, text, source) {
    await this.db.query('UPDATE balls SET commentary = $3, commentary_source = $4 WHERE match_id = $1 AND seq = $2', [ball.matchId, ball.seq, text, source]);
    this.broadcaster.publish(ball.matchId, { type: 'commentary', matchId: ball.matchId, seq: ball.seq, text, source });
  }

  #startRewrite(matchId) {
    const game = this.games.get(matchId);
    const contexts = game?.pending.splice(0) ?? [];
    if (!contexts.length || this.aiCall || !this.hasViewers(matchId) || !this.llm.isAvailable('low')) return;
    this.aiCall = this.#rewrite(contexts) // not awaited: later balls must not queue behind the LLM
      .catch((err) => this.log.warn({ reason: err.message }, 'AI commentary unavailable, templates stay'))
      .finally(() => {
        this.aiCall = null;
      });
  }

  async #rewrite(contexts) {
    const reply = await this.llm.complete(commentaryRequest(contexts));
    const bySeq = readLines(reply, contexts);
    if (!bySeq) throw new Error('unusable reply');
    for (const context of contexts) {
      const verdict = firstValid(bySeq.get(context.ball.seq), context);
      if (verdict.ok) {
        await this.#store(context.ball, verdict.text, 'ai');
        this.stats.ai += 1;
      } else {
        this.stats.rejected += 1;
        this.log.info({ seq: context.ball.seq, reason: verdict.reason }, 'AI line rejected, template stays');
      }
    }
  }
}
