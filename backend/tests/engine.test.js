/** Invariants over hundreds of random (seeded) games, and exact replay from stored balls. */
import { describe, expect, it } from 'vitest';
import { computeScorecard } from '../src/services/scorecard.js';
import { replayGame } from '../src/sim/engine.js';
import { SQUADS, TEAM_A, TEAM_B } from '../src/sim/teams.js';
import { engineToApi, playRandomGame } from './helpers.js';

const FORMATS = [1, 2, 5, 20];

describe('random games keep cricket invariants', () => {
  for (const overs of FORMATS) {
    it(`${overs}-over games`, () => {
      for (let seed = 1; seed <= (overs === 20 ? 60 : 150); seed += 1) {
        const { balls, state } = playRandomGame({ seed, oversPerInnings: overs });
        expect(state.matchOver).toBe(true);
        const api = balls.map((b, i) => engineToApi(b, i + 1));
        const card = computeScorecard(api, { oversPerInnings: overs });

        for (const innings of [1, 2]) {
          const inn = api.filter((b) => b.innings === innings);
          if (!inn.length) continue;
          const card_i = card.innings.find((c) => c.innings === innings);
          const legal = inn.filter((b) => b.legal);
          const last = inn[inn.length - 1];

          // totals stored on the last ball equal the sums of all deliveries
          expect(last.totalRuns).toBe(inn.reduce((s, b) => s + b.runs, 0));
          expect(last.legalBalls).toBe(legal.length);
          expect(last.totalWickets).toBe(inn.filter((b) => b.isWicket).length);
          expect(card_i.runs).toBe(last.totalRuns);
          expect(legal.length).toBeLessThanOrEqual(overs * 6);
          expect(card_i.wickets).toBeLessThanOrEqual(10);

          // every completed over has exactly 6 legal balls
          const perOver = new Map();
          for (const b of legal) perOver.set(b.over, (perOver.get(b.over) || 0) + 1);
          const overNos = [...perOver.keys()];
          for (const o of overNos.slice(0, -1)) expect(perOver.get(o)).toBe(6);
          expect(perOver.get(overNos[overNos.length - 1])).toBeLessThanOrEqual(6);

          // batting runs + extras = total; bowling runs + byes + leg byes = total
          const batRuns = card_i.batting.reduce((s, b) => s + b.runs, 0);
          expect(batRuns + card_i.extras.total).toBe(card_i.runs);
          const bowlRuns = card_i.bowling.reduce((s, b) => s + b.runs, 0);
          expect(bowlRuns + card_i.extras.byes + card_i.extras.legByes).toBe(card_i.runs);
          expect(card_i.bowling.reduce((s, b) => s + b.legalBalls, 0)).toBe(legal.length);

          // only a run out on a free hit
          for (const b of inn) if (b.freeHit && b.isWicket) expect(b.wicketKind).toBe('runout');
          // no bowler bowls two overs in a row
          const bowlerByOver = new Map(inn.map((b) => [b.over, b.bowler]));
          for (const [o, name] of bowlerByOver) if (bowlerByOver.has(o + 1)) expect(bowlerByOver.get(o + 1)).not.toBe(name);
          expect(card_i.complete).toBe(true);
        }

        // the chase stops as soon as the target is reached
        const inn2 = api.filter((b) => b.innings === 2);
        if (inn2.length) {
          const target = card.target;
          inn2.slice(0, -1).forEach((b) => expect(b.totalRuns).toBeLessThan(target));
        }
        expect(card.result).toBe(state.result);
      }
    });
  }
});

describe('replayGame', () => {
  it('rebuilds the exact state from stored balls at any point', () => {
    const { balls } = playRandomGame({ seed: 42, oversPerInnings: 5 });
    const init = { gameNo: 1, teamA: TEAM_A, teamB: TEAM_B, battingFirst: TEAM_A, oversPerInnings: 5, squads: SQUADS };
    for (const cut of [0, 1, 17, 30, balls.length - 1]) {
      const state = replayGame(init, balls.slice(0, cut));
      if (cut === 0) expect(state.runs).toBe(0);
      else {
        const last = balls[cut - 1];
        if (!last.events.includes('innings_end')) {
          expect(state.runs).toBe(last.totalRuns);
          expect(state.legalBalls).toBe(last.legalBalls);
        }
      }
    }
  });
});
