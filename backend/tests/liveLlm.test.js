/** Optional: one real call per configured provider. Runs only with LIVE_LLM=1 and a key in .env. */
import { describe, expect, it } from 'vitest';
import '../src/config.js'; // loads .env
import { LlmService, parseJsonObject } from '../src/llm/llmService.js';
import { providersFromEnv } from '../src/llm/providers.js';
import { logger } from '../src/logger.js';

const providers = process.env.LIVE_LLM === '1' ? providersFromEnv(process.env) : [];

describe.skipIf(!providers.length)('live LLM', () => {
  it.each(providers.map((p) => [p.name, p]))('%s answers with JSON', async (_name, p) => {
    const llm = new LlmService({ providers: [p], logger });
    const text = await llm.complete({ system: 'Reply with JSON only: {"ok":true}', user: '{}', json: true, maxTokens: 20, timeoutMs: 15_000 });
    expect(parseJsonObject(text)).toEqual({ ok: true });
  });
});
