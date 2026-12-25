/** Innings summary: 3 highlights computed from the balls, optionally reworded by the LLM under the same guard. */
import { checkAgainstFacts, cleanLine } from './factGuard.js';
import { parseJsonObject } from '../llm/llmService.js';
import { getGameBalls, getMatchRow } from '../services/matchService.js';
import { computeScorecard } from '../services/scorecard.js';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const COLLAPSE_BALLS = 18;

const SYSTEM = `You reword the summary of a cricket innings for fans.
Rules:
- You get one summary sentence and exactly 3 highlights. Return the same facts, reworded in a lively way: highlight 1 stays highlight 1, and so on.
- Use only the names and numbers in each sentence, with the same meaning. Never add facts, never calculate.
- One sentence each, at most 30 words, plain text.
Reply with JSON only: {"summary":"...","highlights":["...","...","..."]}`;

/** Most wickets inside any 18 legal balls: 3 or more is a collapse. */
function findCollapse(balls) {
  const wickets = balls.filter((b) => b.isWicket);
  let best = null;
  for (let i = 0; i < wickets.length; i += 1) {
    let j = i;
    while (j + 1 < wickets.length && wickets[j + 1].legalBalls - wickets[i].legalBalls < COLLAPSE_BALLS) j += 1;
    const count = j - i + 1;
    if (count >= 3 && (!best || count > best.count)) best = { count, balls: wickets[j].legalBalls - wickets[i].legalBalls + 1, from: wickets[i], to: wickets[j] };
  }
  return best;
}

function biggestOver(balls) {
  const overs = new Map();
  for (const b of balls) {
    const o = overs.get(b.over) || { over: b.over, bowler: b.bowler, runs: 0 };
    o.runs += b.runs;
    overs.set(b.over, o);
  }
  return [...overs.values()].reduce((best, o) => (o.runs > best.runs ? o : best));
}

/** @returns {{ summary: string, highlights: [string, string, string] }} */
export function templateSummary(balls, scorecard, inningsNo) {
  const inn = scorecard.innings.find((i) => i.innings === inningsNo);
  const own = balls.filter((b) => b.innings === inningsNo);
  const top = inn.batting.reduce((best, b) => (b.runs > best.runs ? b : best));
  const bowler = inn.bowling.reduce((best, b) => (b.wickets > best.wickets || (b.wickets === best.wickets && b.economy < best.economy) ? b : best));
  const collapse = findCollapse(own);
  const over = biggestOver(own);

  const score = `${inn.battingTeam} finished on ${inn.runs}/${inn.wickets} in ${inn.overs} overs`;
  return {
    summary: inningsNo === 1 ? `${score}, so ${inn.bowlingTeam} need ${inn.runs + 1} to win.` : `${score}. ${scorecard.result}.`,
    highlights: [
      `${top.name} top-scored with ${plural(top.runs, 'run')} off ${plural(top.balls, 'ball')}.`,
      `${bowler.name} was the pick of the bowlers with ${plural(bowler.wickets, 'wicket')} for ${plural(bowler.runs, 'run')} in ${bowler.overs} overs.`,
      collapse && collapse.from.dismissed !== collapse.to.dismissed
        ? `${inn.battingTeam} lost ${plural(collapse.count, 'wicket')} in ${plural(collapse.balls, 'ball')}, from ${collapse.from.dismissed} to ${collapse.to.dismissed}.`
        : `The biggest over was over ${over.over}, bowled by ${over.bowler}: it went for ${plural(over.runs, 'run')}.`,
    ],
  };
}

export class SummaryService {
  constructor({ db, llm, logger }) {
    this.db = db;
    this.llm = llm;
    this.log = logger.child({ component: 'summary' });
  }

  /** Instant template version, stored. */
  async create(matchId, gameNo, innings) {
    const match = await getMatchRow(this.db, matchId);
    const balls = await getGameBalls(this.db, matchId, gameNo);
    const scorecard = computeScorecard(balls, { oversPerInnings: match.overs_per_innings, gameNo });
    const result = { ...templateSummary(balls, scorecard, innings), source: 'template' };
    await this.#save(matchId, gameNo, innings, result);
    return result;
  }

  /** AI wording of a template summary, stored. Null if there is no usable one. */
  async improve(matchId, gameNo, innings, template) {
    if (!this.llm.isAvailable()) return null;
    let reply;
    try {
      const { summary, highlights } = template;
      reply = parseJsonObject(await this.llm.complete({
        feature: 'summary', json: true, system: SYSTEM, user: JSON.stringify({ summary, highlights }), maxTokens: 260, timeoutMs: 8000,
      }));
    } catch (err) {
      this.log.warn({ reason: err.message }, 'AI summary unavailable, template stays');
      return null;
    }
    if (!Array.isArray(reply?.highlights) || reply.highlights.length !== 3) return null;
    // Sentence by sentence: a bad one goes back to its template, against its own facts only.
    let used = 0;
    const checked = (text, source) => {
      const line = cleanLine(text, 260);
      const verdict = line ? checkAgainstFacts(line, [source]) : { ok: false, reason: 'not one short line' };
      if (verdict.ok) used += 1;
      else this.log.info({ reason: verdict.reason }, 'AI summary line rejected');
      return verdict.ok ? line : source;
    };
    const result = {
      summary: checked(reply.summary, template.summary),
      highlights: template.highlights.map((h, i) => checked(reply.highlights[i], h)),
      source: 'ai',
    };
    if (!used) return null;
    await this.#save(matchId, gameNo, innings, result);
    return result;
  }

  async #save(matchId, gameNo, innings, { summary, highlights, source }) {
    await this.db.query(
      `INSERT INTO innings_summaries (match_id, game_no, innings, summary, highlights, source) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (match_id, game_no, innings) DO UPDATE SET summary = EXCLUDED.summary, highlights = EXCLUDED.highlights, source = EXCLUDED.source`,
      [matchId, gameNo, innings, summary, JSON.stringify(highlights), source],
    );
  }
}

/** Newest first: the given game, or the last few innings. */
export async function getSummaries(db, matchId, gameNo = null, limit = 4) {
  const { rows } = await db.query(
    `SELECT * FROM innings_summaries WHERE match_id = $1 AND ($2::int IS NULL OR game_no = $2) ORDER BY game_no DESC, innings DESC LIMIT $3`,
    [matchId, gameNo, limit],
  );
  return rows.map((r) => ({ gameNo: r.game_no, innings: r.innings, summary: r.summary, highlights: r.highlights, source: r.source, createdAt: r.created_at.toISOString() }));
}
