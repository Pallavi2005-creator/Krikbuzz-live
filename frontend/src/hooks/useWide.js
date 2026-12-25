import { useSyncExternalStore } from 'react';

const query = () => window.matchMedia('(min-width: 900px)');
const subscribe = (cb) => {
  const q = query();
  q.addEventListener('change', cb);
  return () => q.removeEventListener('change', cb);
};
export const useWide = () => useSyncExternalStore(subscribe, () => query().matches);
