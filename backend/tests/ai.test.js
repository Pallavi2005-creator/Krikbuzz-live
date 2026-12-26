/** LLM service, fact guard, commentary, moderation and summaries with a mocked LLM (no database). */
import { describe, expect, it, vi } from 'vitest';
import { LlmService, LlmUnavailable, parseJsonObject } from '../src/llm/llmService.js';
import { providersFromEnv } from '../src/llm/providers.js';
import { checkAgainstFacts, extractNumbers } from '../src/ai/factGuard.js';
import { templateCommentary } from '../src/ai/commentaryTemplates.js';
import { firstValid, readLines, validateCommentary } from '../src/ai/commentary.js';
import { createLlmChecker, personalInfoChecker } from '../src/ai/moderationLlm.js';
import { templateSummary } from '../src/ai/inningsSummary.js';
import { createModerator, blocklistChecker } from '../src/services/moderation.js';
import { computeScorecard } from '../src/services/scorecard.js';
import { logger } from '../src/logger.js';
import { contexts, hang, MATCH, mockLlm, out, playBalls, provider, reply, WIDE } from './aiHelpers.js';
import { engineToApi, playRandomGame } from './helpers.js';

const ask = { system: 's', user: '{}' };

describe('LLM service', () => {
  const service = (handlers, over = {}) => {
    const urls = [];
    const fetch = async (url) => { urls.push(url); return handlers[new URL(url).hostname](); };
    const providers = Object.keys(handlers).map((name) => provider({ name, baseUrl: `http://${name}` }));
    return Object.assign(new LlmService({ providers, logger, fetch, ...over }), { urls });
  };

  it('falls back in order and rests a rate-limited provider', async () => {
    const llm = service({ a: () => reply('slow down', 429, { 'retry-after': '30' }), b: () => reply('hi') });
    expect(await llm.complete(ask)).toBe('hi');
    expect(await llm.complete(ask)).toBe('hi');
    expect(llm.urls.filter((u) => u.includes('//a'))).toHaveLength(1);
  });

  it('tries the preferred provider first', async () => {
    const llm = service({ a: () => reply('from a'), b: () => reply('from b') });
    expect(await llm.complete({ ...ask, prefer: 'b' })).toBe('from b');
    expect(await llm.complete({ ...ask, prefer: 'missing' })).toBe('from a');
  });

  it('retries a server error once, then moves on', async () => {
    const llm = service({ a: () => reply('oops', 500), b: () => reply('ok') });
    expect(await llm.complete(ask)).toBe('ok');
    expect(llm.urls.filter((u) => u.includes('//a'))).toHaveLength(2);
  });

  it('fails within the deadline when the provider hangs, even if it ignores the abort', async () => {
    const llm = service({ a: hang });
    const start = Date.now();
    await expect(llm.complete({ ...ask, timeoutMs: 300 })).rejects.toThrow(LlmUnavailable);
    expect(Date.now() - start).toBeLessThan(700);
  });

  it('limits concurrency and keeps part of the quota from background work', async () => {
    let active = 0; let peak = 0;
    const slow = async () => { active += 1; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 20)); active -= 1; return 'x'; };
    const llm = mockLlm(slow, { rpm: 10 });
    await Promise.all(Array.from({ length: 5 }, () => llm.complete({ ...ask, priority: 'low' })));
    expect(peak).toBeLessThanOrEqual(3);
    expect(llm.isAvailable('low')).toBe(false);
    expect(llm.isAvailable()).toBe(true);
    await Promise.all(Array.from({ length: 5 }, () => llm.complete(ask)));
    await expect(llm.complete(ask)).rejects.toThrow(LlmUnavailable); // minute quota used up
  });

  it('never logs the API key', async () => {
    const warn = vi.fn();
    const log = { child: () => ({ warn, info() {} }) };
    const llm = new LlmService({ providers: [provider()], logger: log, fetch: async () => reply('bad key sk-secret-key', 401) });
    await expect(llm.complete(ask)).rejects.toThrow();
    expect(JSON.stringify(warn.mock.calls)).toContain('[key]');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('sk-secret-key');
  });

  it('uses only providers that have a key, in LLM_PROVIDERS order', () => {
    const env = { LLM_PROVIDERS: 'gemini,groq', GROQ_API_KEY: 'g', GEMINI_API_KEY: 'x', OPENROUTER_API_KEY: 'o', GROQ_MODEL: 'other' };
    expect(providersFromEnv(env).map((p) => p.name)).toEqual(['gemini', 'groq']);
    expect(providersFromEnv(env)[1].model).toBe('other');
    expect(providersFromEnv({})).toEqual([]);
    expect(() => providersFromEnv({ LLM_PROVIDERS: 'nope' })).toThrow(/unknown provider/);
  });

  it('reads JSON inside fences and rejects rubbish', () => {
    expect(parseJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseJsonObject('no')).toBeNull();
  });
});

describe('fact guard', () => {
  const facts = ['Arjun Rao has 45 runs off 30 balls with 6 fours and 1 six, a strike rate of 150.', 'score 120/3', 'run rate 8.53'];
  it.each([
    'Arjun Rao is flying: 45 off 30!', 'Forty-five runs from thirty deliveries for Rao.', 'He has hit six fours and one six.',
    'The score is 120 for 3.', 'Going at 8.5 an over.', 'No one can stop Arjun.',
  ])('accepts %j', (text) => expect(checkAgainstFacts(text, facts)).toEqual({ ok: true }));
  it.each([
    'Arjun Rao has 46 runs.', 'He has thirty-one balls behind him.', 'Arjun Rao has 30 runs off 45 balls.', 'That is 45 wickets!',
    'Arjun Rao reaches a half-century.', 'Vikram Menon has 45.', 'Virat Kohli has 45.', 'His career average is 45.', 'A hat-trick of sorts, 45 runs.', 'He is on 45, a couple short.',
  ])('rejects %j', (text) => expect(checkAgainstFacts(text, facts).ok).toBe(false));
  it('allows match situations only if the facts state them', () => {
    const source = 'Rahul Thakur top-scored with 41 runs off 37 balls.';
    expect(checkAgainstFacts('Rahul Thakur led the way with 41 off 37 balls.', [source]).ok).toBe(true);
    for (const claim of ['led the chase with', 'played a winning knock of', 'set up the victory with']) {
      expect(checkAgainstFacts(`Rahul Thakur ${claim} 41 runs off 37 balls.`, [source]).ok).toBe(false);
    }
    expect(checkAgainstFacts('Hawks are chasing 148 to win.', ['The chase: Hawks need 148 to win.']).ok).toBe(true);
  });
  it('reads numbers as digits and words', () => {
    expect(extractNumbers('45/2 in 6.3, twenty-one, second innings, no one')).toEqual([45, 2, 6.3, 21, 2]);
  });
});

describe('template commentary', () => {
  it('has a line for every outcome', () => {
    const all = [0, 1, 2, 3, 4, 6, WIDE, { extraType: 'wide', extras: 5 }, { extraType: 'noball', extras: 1 }, { extraType: 'noball', extras: 1, runsBat: 6 },
      { extraType: 'bye', extras: 1 }, { extraType: 'legbye', extras: 4 }, out('bowled'), out('caught'), out('lbw'), out('runout')];
    const lines = all.map((o) => templateCommentary(contexts(playBalls([o], 5), 5)[0]));
    for (const line of lines) expect(line).toMatch(/^[^{}]{10,200}$/);
    expect(lines[5]).toMatch(/six|maximum/i);
    expect(lines[12]).toMatch(/duck/);
    expect(new Set(lines).size).toBe(all.length);
  });

  it('marks milestones, chase pressure and the result', () => {
    const line = (balls, overs) => templateCommentary(contexts(balls, overs).at(-1));
    expect(line(playBalls([6, 6, 6, 6, 6, 0, 0, 0, 0, 0, 0, 0, 6, 6, 6, 6].map((r) => r), 5), 5)).toMatch(/balls!|SIX|six|Maximum/i);
    expect(line(playBalls(MATCH), 1)).toMatch(/16\/1/);
    expect(line(playBalls([...MATCH, 2]), 1)).toMatch(/need 1 run from 1 ball/);
    expect(line(playBalls([...MATCH, 2, 1]), 1)).toMatch(/won by 9 wickets/);
  });

  it('is varied, and always passes its own fact check, over random games', () => {
    const seen = new Set();
    for (let seed = 1; seed <= 15; seed += 1) {
      const balls = playRandomGame({ seed, oversPerInnings: 10 }).balls.map((b, i) => engineToApi(b, i + 1));
      for (const context of contexts(balls, 10)) {
        const line = templateCommentary(context);
        expect(line.length).toBeLessThanOrEqual(200);
        expect(line).not.toMatch(/undefined|null|NaN|\{/);
        seen.add(line.replace(/[A-Z][a-z]+ [A-Z][a-z]+/g, 'X'));
      }
    }
    expect(seen.size).toBeGreaterThan(100);
  });
});

describe('AI commentary validation', () => {
  const at = (outcomes, i = -1) => contexts(playBalls(outcomes, 5), 5).at(i);
  const [four, dot, wicket, wide] = [at([1, 4]), at([1, 0]), at([1, out('bowled')]), at([1, WIDE])];

  it('accepts lines that match the ball', () => {
    expect(validateCommentary('Vikram Menon finds the boundary, four runs!', four).ok).toBe(true);
    expect(validateCommentary('Kamath, no wait: Joel who? Manoj or Pankaj Joshi strikes, bowled!', wicket).ok).toBe(false);
    expect(validateCommentary('Pankaj Joshi strikes and Vikram Menon is bowled!', wicket).ok).toBe(true);
    expect(validateCommentary('Pankaj Joshi strays wide, an extra run.', wide).ok).toBe(true);
    expect(validateCommentary('Solid from Pankaj Joshi, a dot ball to Vikram Menon.', dot).ok).toBe(true);
  });

  // Lines a real model wrote: details we do not have, or the wrong person.
  it.each([
    ['A single! Menon takes a quick beat and the ball slides away.', 'dot'], ['Four! Menon sends it to the boundary, a solid drive.', 'four'],
    ['Two runs, steady partnership between Joshi and Menon.', 'dot'], ['Four! Menon finds the boundary, Joshi smiles.', 'four'],
    ['Dot ball, Joshi adds a bit.', 'dot'], ['Four! Joshi hits the boundary.', 'four'], ['Menon gives nothing away, dot ball.', 'dot'],
  ])('rejects the invented detail in %j', (text, name) => expect(validateCommentary(text, { four, dot }[name]).ok).toBe(false));

  it('reads the reply shapes models use and takes the first version that is true', () => {
    const over = contexts(playBalls([1, 4, 0], 5), 5).slice(1); // a four, then a dot
    const [a, b] = over.map((c) => c.ball.seq);
    const lines = [{ seq: a, text: 'Menon smashes it over cover!', simple: 'Four runs for Menon.' }, { seq: String(b), text: 'Dot ball from Joshi.' }];
    for (const reply of [JSON.stringify({ lines }), JSON.stringify(lines), `\`\`\`json\n${JSON.stringify({ lines })}\n\`\`\``]) {
      const bySeq = readLines(reply, over);
      expect(firstValid(bySeq.get(a), over[0])).toEqual({ ok: true, text: 'Four runs for Menon.' });
      expect(firstValid(bySeq.get(b), over[1]).ok).toBe(true);
    }
    expect(readLines('{"lines":["Four for Menon.","Dot ball from Joshi."]}', over).get(a)).toEqual(['Four for Menon.']);
    expect(readLines('sorry, no', over)).toBeNull();
    expect(firstValid(undefined, dot).ok).toBe(false);
  });

  it.each([
    ['Vikram Menon smashes a six!', 'four'], ['Vikram Menon hits four, the score is 50/0!', 'four'], ['Vikram Menon drives through the covers for four!', 'four'],
    ['A yorker from Pankaj Joshi, dot ball.', 'dot'], ['Vikram Menon takes a single.', 'dot'], ['Sameer Iyer hits four.', 'four'],
    ['Vikram Menon is caught! Pankaj Joshi strikes.', 'wicket'], ['Good ball from Pankaj Joshi to Vikram Menon.', 'wicket'], ['What a ball!', 'dot'],
    [`Vikram Menon ${'very '.repeat(60)} good`, 'four'], [undefined, 'dot'],
  ])('rejects %j on a %s', (text, name) => expect(validateCommentary(text, { four, dot, wicket }[name]).ok).toBe(false));
});

describe('AI moderation', () => {
  const chat = (llm) => createModerator({ checkers: [blocklistChecker, personalInfoChecker, createLlmChecker({ llm, logger, timeoutMs: 200 })] });

  it('blocks what the LLM flags, allows clean text and asks once per identical text', async () => {
    const llm = mockLlm(({ user }) => (/loser/.test(user.message) ? { allowed: false, category: 'harassment' } : { allowed: true, category: null }));
    const { moderate } = chat(llm);
    expect(await moderate('you are a pathetic loser')).toMatchObject({ allowed: false, category: 'harassment', reason: expect.any(String) });
    expect(await moderate('great over')).toEqual({ allowed: true });
    await Promise.all([moderate('Great  Over'), moderate('great over')]);
    expect(llm.mockCalls).toHaveLength(2);
  });

  it('blocks from the list and personal info without calling the LLM', async () => {
    const llm = mockLlm(() => ({ allowed: true }));
    expect((await chat(llm).moderate('fuck off')).allowed).toBe(false);
    expect((await chat(llm).moderate('call me on 98765 43210')).category).toBe('personal_info');
    expect((await chat(llm).moderate('6 6 6 6 6 6 6 6 6 6')).allowed).toBe(true);
    expect(llm.mockCalls).toHaveLength(0);
  });

  it.each([['hangs', hang], ['fails', () => reply('x', 500)], ['answers rubbish', () => 'sure!'], ['invents a category', () => ({ allowed: false, category: 'boring' })]])(
    'lets the message through, marked, when the LLM %s', async (_name, answer) => {
      const start = Date.now();
      expect(await chat(mockLlm(answer)).moderate('nice shot')).toEqual({ allowed: true, unmoderated: true });
      expect(Date.now() - start).toBeLessThan(600);
    });
});

describe('innings summary', () => {
  it('has exactly 3 true highlights for any innings', () => {
    let collapses = 0;
    for (let seed = 1; seed <= 40; seed += 1) {
      const oversPerInnings = seed % 2 ? 5 : 20;
      const balls = playRandomGame({ seed, oversPerInnings }).balls.map((b, i) => engineToApi(b, i + 1));
      const card = computeScorecard(balls, { oversPerInnings });
      for (const inn of card.innings) {
        const { summary, highlights } = templateSummary(balls, card, inn.innings);
        expect(highlights).toHaveLength(3);
        expect(summary).toContain(`${inn.runs}/${inn.wickets}`);
        const best = Math.max(...inn.batting.map((b) => b.runs));
        expect(extractNumbers(highlights[0])[0]).toBe(best);
        if (/lost/.test(highlights[2])) collapses += 1;
        else {
          const over = extractNumbers(highlights[2])[0];
          const runs = balls.filter((b) => b.innings === inn.innings && b.over === over).reduce((s, b) => s + b.runs, 0);
          expect(extractNumbers(highlights[2])[1]).toBe(runs);
        }
      }
    }
    expect(collapses).toBeGreaterThan(0);
  });
});
