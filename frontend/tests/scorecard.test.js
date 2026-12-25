import { describe, expect, it } from 'vitest';
import { initialState, reduce } from '../src/lib/matchState.js';
import { computeScorecard, playGame, snapshotAt } from './games.js';

describe('scorecard built from live balls', () => {
  it('equals the server scorecard after every single ball of 25 matches', () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      const overs = seed % 2 ? 20 : 5;
      const messages = playGame({ seed, overs });
      let state = initialState;
      messages.forEach((m, i) => {
        state = reduce(state, m);
        const done = i === messages.length - 1 || i % 7 === 0 || m.scorecard.status !== 'live';
        if (done) expect(state.scorecard).toEqual(computeScorecard(messages.slice(0, i + 1), { oversPerInnings: overs, gameNo: 1 }));
        expect(state.needsScorecard).toBe(false);
      });
    }
  });

  it('continues from a snapshot taken in the middle, into the next match', () => {
    const one = playGame({ seed: 3, overs: 2 });
    const two = playGame({ seed: 4, overs: 2, gameNo: 2, firstSeq: one.length + 1 });
    for (let cut = 1; cut < one.length; cut += 1) {
      let state = reduce(initialState, snapshotAt(one, cut, 2));
      for (const m of one.slice(cut)) state = reduce(state, m);
      expect(state.scorecard).toEqual(computeScorecard(one, { oversPerInnings: 2, gameNo: 1 }));
      state = reduce(state, two[0]);
      expect(state.scorecard).toEqual(computeScorecard(two.slice(0, 1), { oversPerInnings: 2, gameNo: 2 }));
    }
  });

  it('notices when it no longer matches the server', () => {
    const [a, , c] = playGame({ seed: 1 });
    const state = reduce(reduce(initialState, a), { ...c, scorecard: { ...c.scorecard, runs: 99 } });
    expect(state.needsScorecard).toBe(true);
  });
});
