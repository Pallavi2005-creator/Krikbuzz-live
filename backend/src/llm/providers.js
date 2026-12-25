/**
 * LLM providers, all through their OpenAI-compatible chat endpoint. A provider is used only if
 * its key is set; LLM_PROVIDERS gives the order. rpm / rpd are our own ceilings and default to
 * the free tiers (Groq publishes 10 a minute and 100 a day per model), so raise them on a paid plan.
 */
const PRESETS = {
  groq: {
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'openai/gpt-oss-120b',
    rpm: 10,
    rpd: 100,
    body: { reasoning_effort: 'low', include_reasoning: false },
    jsonMode: true,
  },
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-3.5-flash-lite',
    rpm: 10,
    rpd: 200,
    body: { reasoning_effort: 'low' },
    jsonMode: true,
  },
  openrouter: {
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openrouter/free',
    rpm: 15,
    rpd: 50,
    body: { reasoning: { effort: 'low', exclude: true } },
    jsonMode: false, // not every free model supports it; the prompts ask for JSON anyway
  },
};

export const PROVIDER_NAMES = Object.keys(PRESETS);

/** Reads LLM_PROVIDERS and <NAME>_API_KEY, _MODEL, _RPM, _RPD. */
export function providersFromEnv(env) {
  const order = (env.LLM_PROVIDERS || 'groq,gemini,openrouter').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return [...new Set(order)].flatMap((name) => {
    const preset = PRESETS[name];
    if (!preset) throw new Error(`LLM_PROVIDERS: unknown provider "${name}" (use ${PROVIDER_NAMES.join(', ')})`);
    const prefix = name.toUpperCase();
    const apiKey = (env[`${prefix}_API_KEY`] || '').trim();
    if (!apiKey) return [];
    return [{
      ...preset,
      name,
      apiKey,
      model: env[`${prefix}_MODEL`] || preset.model,
      rpm: Number(env[`${prefix}_RPM`]) || preset.rpm,
      rpd: Number(env[`${prefix}_RPD`]) || preset.rpd,
    }];
  });
}
