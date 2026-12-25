/**
 * "Ask the match". The LLM never computes, recalls or even sees a chance to invent a stat:
 *   1. classify the question into a fixed list of tools (rules first, then the LLM);
 *   2. our code computes the facts and a correct sentence from the stored balls;
 *   3. the LLM may reword that sentence. It gets the facts, not the user's question, so a prompt
 *      injection never reaches it, and checkAgainstFacts() throws away any reply with a number,
 *      name or claim that is not in the facts. The template sentence is then the answer.
 */
import { checkAgainstFacts, cleanLine } from './factGuard.js';
import { classifyByLlm, classifyByRules } from './askIntents.js';
import { computeAnswer } from './askFacts.js';
import { getGameBalls } from '../services/matchService.js';
import { computeScorecard } from '../services/scorecard.js';
import { getLeaderboard } from '../services/predictionService.js';

const CLASSIFY_TIMEOUT_MS = 3500;
const PHRASE_TIMEOUT_MS = 3500;
const MAX_ANSWER = 320;
const TRY = 'Try asking for the score, the top scorer, a bowler\'s figures or the required rate.';

const PHRASE = `You reword one sentence about a live cricket match for a fan.
Rules:
- Keep every fact exactly as given. Use only the numbers and names in the input, with the same meaning.
- Never add facts, opinions, history, shot or player details. Never calculate.
- One or two short, friendly sentences. Plain text only.`;

export class AskService {
  constructor({ db, llm, logger }) {
    this.db = db;
    this.llm = llm;
    this.log = logger.child({ component: 'ask' });
    this.stats = { answered: 0, refused: 0, rejected: 0 };
  }

  async ask(match, question) {
    const plan = await this.#classify(question);
    if (plan.refuse) {
      this.stats.refused += 1;
      return { answer: refusal(plan), grounded: false, refused: true, facts: [], intent: null, source: 'template' };
    }
    const balls = match.game_no > 0 ? await getGameBalls(this.db, match.id, match.game_no) : [];
    const result = computeAnswer(plan, {
      balls,
      scorecard: computeScorecard(balls, { oversPerInnings: match.overs_per_innings, gameNo: match.game_no }),
      leaderboard: plan.intent === 'leaderboard' ? await getLeaderboard(this.db, match.id, match.game_no, 3) : [],
    });
    const worded = result.phrase ? await this.#phrase(result) : null;
    this.stats.answered += 1;
    return { answer: worded ?? result.answer, grounded: true, refused: false, facts: result.facts, intent: plan.intent, source: worded ? 'ai' : 'template' };
  }

  async #classify(question) {
    const plan = classifyByRules(question);
    if (plan) return plan;
    if (!this.llm.isAvailable()) return { refuse: 'unclear' };
    try {
      return await classifyByLlm(this.llm, question, CLASSIFY_TIMEOUT_MS);
    } catch (err) {
      this.log.warn({ reason: err.message }, 'question classification unavailable');
      return { refuse: 'unclear' };
    }
  }

  async #phrase({ answer, facts }) {
    if (!this.llm.isAvailable()) return null;
    let reply;
    try {
      reply = await this.llm.complete({
        feature: 'ask-phrase', system: PHRASE, user: JSON.stringify({ sentence: answer, facts }), maxTokens: 120, temperature: 0.5, timeoutMs: PHRASE_TIMEOUT_MS,
      });
    } catch {
      return null;
    }
    const text = cleanLine(reply, MAX_ANSWER);
    const check = text ? checkAgainstFacts(text, [answer, ...facts.map((f) => `${f.label} ${f.value}`)]) : { ok: false, reason: 'not a short plain answer' };
    if (check.ok) return text;
    this.stats.rejected += 1;
    this.log.info({ reason: check.reason }, 'AI answer rejected, template used');
    return null;
  }
}

function refusal({ refuse, topic }) {
  if (refuse === 'injection') return `I can only answer questions about this match from its ball-by-ball data. ${TRY}`;
  if (refuse === 'too_specific') return `Sorry, I only have a player's figures for the whole innings, not for part of it. ${TRY}`;
  if (refuse === 'unknown_player') return `I could not find that player in this match, so I cannot answer. ${TRY}`;
  if (refuse === 'unclear') return `Sorry, I could not match that to anything in this match's data, and I will not guess. ${TRY}`;
  return `Sorry, I can't answer that: I only have the ball-by-ball data of this match${topic ? `, not ${topic}` : ''}. ${TRY}`;
}
