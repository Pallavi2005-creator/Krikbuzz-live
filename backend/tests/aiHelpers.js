/** Mocked LLM transport: tests never touch the network. */
import { LlmService } from '../src/llm/llmService.js';
import { logger } from '../src/logger.js';
import { applyDelivery } from '../src/sim/engine.js';
import { compactScorecard, computeScorecard } from '../src/services/scorecard.js';
import { ballContext } from '../src/ai/commentaryTemplates.js';
import { engineToApi, newGame } from './helpers.js';

export const provider = (over = {}) => ({ name: 'mock', baseUrl: 'http://mock', model: 'm', apiKey: 'sk-secret-key', rpm: 1000, rpd: 10_000, body: {}, jsonMode: true, ...over });
export const reply = (content, status = 200, headers = {}) => new Response(
  status === 200 ? JSON.stringify({ choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] }) : String(content), { status, headers });

/** @param {(req: { system: string, user: any }) => any} answer returns the reply content, or throws, or never resolves */
export function mockLlm(answer, over = {}) {
  const calls = [];
  const fetch = async (_url, init) => {
    const { messages } = JSON.parse(init.body);
    const req = { system: messages[0].content, user: JSON.parse(messages[1].content) };
    calls.push(req);
    const out = await answer(req);
    return out instanceof Response ? out : reply(out);
  };
  return Object.assign(new LlmService({ providers: [provider(over)], logger, fetch }), { mockCalls: calls });
}
export const noLlm = () => new LlmService({ providers: [], logger });
export const hang = () => new Promise(() => {});

export function playBalls(outcomes, oversPerInnings = 1) {
  let state = newGame({ oversPerInnings });
  const balls = [];
  for (const o of outcomes) {
    const res = applyDelivery(state, typeof o === 'number' ? { runsBat: o } : o);
    balls.push(engineToApi(res.ball, balls.length + 1));
    state = res.state;
  }
  return balls;
}
export function contexts(balls, oversPerInnings) {
  const card = computeScorecard(balls, { oversPerInnings });
  return balls.map((ball) => ballContext(ball, compactScorecard(ball, { oversPerInnings, target: ball.innings === 2 ? card.target : null }), balls));
}
export const WIDE = { extraType: 'wide', extras: 1 };
export const out = (wicketKind) => ({ isWicket: true, wicketKind });
/** Comets 18/1 (Arjun 1, Vikram 8*, Sameer 6*), then Hawks 16/1 after 4 balls: 3 needed from 2. */
export const MATCH = [1, WIDE, { extraType: 'noball', extras: 1, runsBat: 4 }, 4, { extraType: 'bye', extras: 1 }, out('bowled'), 6, 0, 6, 6, 4, out('caught')];
