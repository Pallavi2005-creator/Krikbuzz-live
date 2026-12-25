/**
 * Chat moderation. createModerator() runs checkers in order and stops at the first block.
 * The local blocklist is the fast first line; ai/moderationLlm.js adds personal-info and AI checkers.
 *
 * The blocklist undoes common disguises first: accents and look-alike letters, zero-width
 * characters, leetspeak (sh1t, @sshole), masking (f**k), stretched letters (fuuuck) and
 * spaced-out letters (f u c k, f.u.c.k). Words match as whole words unless they never occur
 * inside innocent ones, so "class", "Scunthorpe" and "cocktail" pass.
 */

const ABUSE = 'abusive_language';
const HATE = 'hate_speech';
const THREAT = 'threat';

const REASONS = {
  [ABUSE]: 'Abusive language is not allowed',
  [HATE]: 'Hate speech is not allowed',
  [THREAT]: 'Threats and encouraging self-harm are not allowed',
};

/** Blocked wherever they appear inside a word. */
const ANYWHERE = [
  ...['fuck', 'motherfuck', 'bitch', 'asshole', 'arsehole', 'dickhead', 'wanker', 'bastard'].map((w) => [w, ABUSE]),
  ...['chutiya', 'chutiye', 'madarchod', 'maderchod', 'bhenchod', 'behenchod', 'benchod', 'bhosdi', 'bhosadi'].map((w) => [w, ABUSE]),
  ...['nigger', 'nigga', 'faggot'].map((w) => [w, HATE]),
];
/** Blocked only as whole words. */
const WHOLE = new Map([
  ...['shit', 'shits', 'shitty', 'bullshit', 'shithead', 'cunt', 'cunts', 'slut', 'sluts', 'whore', 'whores', 'prick',
    'fuk', 'fck', 'fuker', 'stfu', 'gandu', 'gaandu', 'randi', 'harami', 'haramkhor', 'lauda', 'lawda', 'chutia'].map((w) => [w, ABUSE]),
  ...['fag', 'fags', 'paki', 'pakis', 'kike', 'tranny', 'retard', 'retards', 'retarded', 'spastic'].map((w) => [w, HATE]),
  ...['kys'].map((w) => [w, THREAT]),
]);
const MASKABLE = [
  ...ANYWHERE,
  ...WHOLE,
  ...['fucking', 'fucker', 'fucked', 'fucks', 'bitches', 'motherfucker'].map((w) => [w, ABUSE]),
];
const PHRASES = [
  [/\bkill (yourself|urself|your self)\b/, THREAT],
  [/\b(i will|i ll|ill|i am going to|im going to|i m going to|gonna) (kill|stab|rape|murder) (you|u|him|her|them)\b/, THREAT],
  [/\b(go|hope you) die\b/, THREAT],
];

const LEET = { '@': 'a', 4: 'a', 3: 'e', 1: 'i', '!': 'i', 0: 'o', 5: 's', $: 's', 7: 't' };
const LOOKALIKES = { а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', к: 'k', ѕ: 's' };

function normalise(text) {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\p{M}\u00ad\u200b-\u200f\u2060\ufeff]/gu, '')
    .replace(/[\u0400-\u04ff]/g, (c) => LOOKALIKES[c] ?? c)
    .replace(/[’‘`]/g, "'");
}

/** Letters stand for themselves; a token with no letters (a score like 455) is never leetspeak. */
const unleet = (token) => (/\p{L}/u.test(token) ? token.replace(/[@431!05$7]/g, (c) => LEET[c]) : token);

function tokens(text) {
  const raw = normalise(text)
    .split(/[^\p{L}\p{N}@$!*]+/u)
    .map((t) => t.replace(/^[!*]+|[!*]+$/g, ''))
    .filter(Boolean);
  const out = [];
  let letters = [];
  const flush = () => {
    if (letters.length >= 3) out.push(unleet(letters.join('')));
    letters = [];
  };
  for (const token of raw) {
    if (token.length === 1) letters.push(token);
    else flush();
    out.push(unleet(token));
  }
  flush();
  return out;
}

function variants(token) {
  const single = token.replace(/(.)\1+/gu, '$1');
  return {
    exact: new Set([token, token.replace(/(.)\1{2,}/gu, '$1'), token.replace(/(.)\1{2,}/gu, '$1$1')]),
    single,
  };
}
const hasDouble = (word) => /(.)\1/.test(word);

/** f**k, sh*t: each * stands for one letter of a listed word. */
function matchMasked(token) {
  if (!token.includes('*') || !/^[\p{L}\p{N}*]+$/u.test(token) || token.replace(/\*/g, '').length < 2) return null;
  const pattern = new RegExp(`^${token.replace(/\*/g, '.')}$`, 'u');
  for (const [word, category] of MASKABLE) if (pattern.test(word)) return category;
  return null;
}

function matchToken(token) {
  const masked = matchMasked(token);
  if (masked) return masked;
  const { exact, single } = variants(token);
  for (const form of exact) {
    if (WHOLE.has(form)) return WHOLE.get(form);
    for (const [word, category] of ANYWHERE) if (form.includes(word)) return category;
  }
  // Fully squeezed form only for words without double letters ("niger" must not match).
  for (const [word, category] of ANYWHERE) if (!hasDouble(word) && single.includes(word)) return category;
  if (WHOLE.has(single) && !hasDouble(single)) return WHOLE.get(single);
  return null;
}

/** @returns {Promise<{ allowed: boolean, category?: string, reason?: string }>} */
export async function blocklistChecker(text) {
  const words = tokens(text);
  let category = null;
  for (const word of words) {
    category = matchToken(word);
    if (category) break;
  }
  if (!category) {
    const plain = normalise(text).replace(/[^\p{L}\p{N}]+/gu, ' ');
    category = PHRASES.find(([pattern]) => pattern.test(plain))?.[1] ?? null;
  }
  return category ? { allowed: false, category, reason: REASONS[category] } : { allowed: true };
}

/** @param {{ checkers?: Array<(text: string, context: object) => Promise<object>> }} [opts] */
export function createModerator({ checkers = [blocklistChecker] } = {}) {
  return {
    async moderate(text, context = {}) {
      let unmoderated = false;
      for (const check of checkers) {
        const verdict = await check(text, context);
        if (!verdict.allowed) return verdict;
        if (verdict.unmoderated) unmoderated = true;
      }
      return unmoderated ? { allowed: true, unmoderated } : { allowed: true };
    },
  };
}
