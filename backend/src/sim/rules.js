/** Small cricket helpers shared by the engine, the scorecard and the API. */

export const BOWLER_WICKET_KINDS = new Set(['bowled', 'caught', 'lbw']);

/** 27 legal balls -> "4.3" */
export function oversText(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

/** Runs per over to 2 decimals; 0 before the first legal ball. */
export function runRate(runs, legalBalls) {
  if (!legalBalls) return 0;
  return Math.round((runs * 600) / legalBalls) / 100;
}

/**
 * Result text once the second innings is over.
 * @param {{ target: number, runs: number, wickets: number, chasing: string, defending: string }} r
 */
export function resultText({ target, runs, wickets, chasing, defending }) {
  if (runs >= target) {
    const left = 10 - wickets;
    return `${chasing} won by ${left} wicket${left === 1 ? '' : 's'}`;
  }
  if (runs === target - 1) return 'Match tied';
  const margin = target - 1 - runs;
  return `${defending} won by ${margin} run${margin === 1 ? '' : 's'}`;
}

/** Short label for a delivery: "0", "4", "W", "wd", "3wd", "nb+4", "1b", "2lb". */
export function ballLabel({ extraType, extras, runsBat, isWicket }) {
  if (isWicket) return 'W';
  if (extraType === 'wide') return extras > 1 ? `${extras}wd` : 'wd';
  if (extraType === 'noball') return runsBat ? `nb+${runsBat}` : 'nb';
  if (extraType === 'bye') return `${extras}b`;
  if (extraType === 'legbye') return `${extras}lb`;
  return String(runsBat);
}
