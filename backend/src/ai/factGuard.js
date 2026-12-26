/**
 * The guardrail against invented stats. checkAgainstFacts(text, sources) accepts AI text only if
 * everything checkable in it also appears in the sources (facts our own code computed):
 *   - every number, as digits ("45", "8.53", "45/2") or words ("forty-five"), 1-decimal rounding allowed;
 *   - every "number + unit" pair: with 45 runs off 30 balls, "30 runs" is refused although 30 is a fact;
 *   - every player, team or other proper name;
 *   - milestone words that are statistics in disguise (century, duck, hat-trick, maiden...);
 *   - match situations ("led the chase", "winning knock"), which may be false for this innings.
 * Anything refused is replaced by a template built from the same facts.
 */
import { SQUADS } from '../sim/teams.js';

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen',
  'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const ORDINALS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };

const NUMBER_WORD = new RegExp(`\\b(?:(${Object.keys(TENS).join('|')})(?:[- ](${ONES.slice(1, 10).join('|')}))?|(${ONES.join('|')}))\\b`, 'gi');
const ORDINAL_WORD = new RegExp(`\\b(${Object.keys(ORDINALS).join('|')})(?=[- ](?:innings|over|wicket|ball|delivery))`, 'gi');
/** "one" that does not count anything. */
const IDIOMS = /\b(no[- ]one|one of|one another|this one|that one|one[- ]sided)\b/gi;
/** Statistics without a digit: allowed only if the sources use the same word. */
const CLAIMS = [
  /\b(half[- ]centur(?:y|ies))\b/i, /\b(?<!half[- ])(centur(?:y|ies)|hundred|ton)\b/i, /\b(hat[- ]?trick)\b/i, /\b(maidens?)\b/i,
  /\b(golden duck|duck)\b/i, /\b(dozen|couple|double|triple|twice|thrice|brace)\b/i, /\b(record|career|debut|average)\b/i,
  /\b(chas(?:e[sd]?|ing))\b/i, /\b(wins?|won|winning|victor(?:y|ious))\b/i,
];
const UNITS = [
  ['runs', 'runs?'], ['balls', 'balls?|deliver(?:y|ies)'], ['wickets', 'wickets?|scalps?'], ['fours', 'fours?'], ['sixes', 'six(?:es)?'],
  ['overs', 'overs?'], ['points', 'points?|pts'], ['wides', 'wides?'], ['no-balls', 'no[- ]balls?'], ['extras', 'extras?'],
  ['boundaries', 'boundar(?:y|ies)'],
];

/** Numbers written as words become digits, so one regex can read everything. */
function digitise(text) {
  return text
    .replace(IDIOMS, ' ')
    .replace(ORDINAL_WORD, (w) => ORDINALS[w.toLowerCase()])
    .replace(NUMBER_WORD, (_m, tens, unit, small) =>
      String(tens ? TENS[tens.toLowerCase()] + (unit ? ONES.indexOf(unit.toLowerCase()) : 0) : ONES.indexOf(small.toLowerCase())));
}

export function extractNumbers(text) {
  return (digitise(text).match(/\d+(?:\.\d+)?/g) || []).map(Number);
}

/** "45 runs", "a 45-run stand", "45/2" -> ["45 runs", ...] */
function extractPairs(text) {
  const t = digitise(text);
  const pairs = [];
  for (const [unit, pattern] of UNITS) {
    for (const m of t.matchAll(new RegExp(`(\\d+(?:\\.\\d+)?)[\\s-]+(?:${pattern})\\b`, 'gi'))) pairs.push([Number(m[1]), unit]);
  }
  for (const m of t.matchAll(/\b(\d+)\/(\d+)\b/g)) pairs.push([Number(m[1]), 'runs'], [Number(m[2]), 'wickets']);
  return pairs;
}

const NAME_PARTS = [...new Set([...Object.keys(SQUADS), ...Object.values(SQUADS).flat()].flatMap((n) => n.split(' ')))];

/**
 * @param {string} text AI output
 * @param {string[]} sources facts and the trusted template sentence
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function checkAgainstFacts(text, sources) {
  const source = sources.join(' . ');
  const known = new Set(extractNumbers(source));
  for (const n of [...known]) known.add(Math.round(n * 10) / 10);
  for (const n of extractNumbers(text)) if (!known.has(n)) return { ok: false, reason: `number ${n} is not in the facts` };

  const units = new Map();
  for (const [n, unit] of extractPairs(source)) units.set(n, (units.get(n) || new Set()).add(unit));
  for (const [n, unit] of extractPairs(text)) {
    if (units.has(n) && !units.get(n).has(unit)) return { ok: false, reason: `"${n} ${unit}" is not in the facts` };
  }

  for (const claim of CLAIMS) {
    const word = text.match(claim)?.[1];
    if (word && !claim.test(source)) return { ok: false, reason: `"${word}" is not in the facts` };
  }
  for (const part of NAME_PARTS) {
    const pattern = new RegExp(`\\b${part}\\b`);
    if (pattern.test(text) && !pattern.test(source)) return { ok: false, reason: `"${part}" is not in the facts` };
  }
  for (const [name] of text.matchAll(/\b[A-Z][a-z]+ [A-Z][a-z]+\b/g)) {
    if (!name.split(' ').some((w) => source.includes(w))) return { ok: false, reason: `"${name}" is not in the facts` };
  }
  return { ok: true };
}

/** One clean line: no markdown, quotes or line breaks. Null if it is empty or too long. */
export function cleanLine(text, maxChars) {
  if (typeof text !== 'string') return null;
  const line = text.replace(/[*_`#]+/g, '').replace(/\s+/g, ' ').replace(/^["“']+|["”']+$/g, '').trim();
  return line && line.length <= maxChars && !/https?:|[{}<>]/.test(line) ? line : null;
}
