import { useEffect, useState, useSyncExternalStore } from 'react';
import { initialState } from '../lib/matchState.js';
import { MatchStore } from '../lib/matchStore.js';

const EMPTY = { ...initialState, status: 'connecting', updatedAt: null, error: null };
const noSubscribe = () => () => {};
const getEmpty = () => EMPTY;

/** Live state of one match for as long as the component is mounted. */
export function useMatch(matchId) {
  const [store, setStore] = useState(null);
  useEffect(() => {
    const created = new MatchStore(matchId);
    setStore(created);
    created.start();
    return () => {
      created.stop();
      setStore(null);
    };
  }, [matchId]);
  return [useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getState ?? getEmpty), store];
}
