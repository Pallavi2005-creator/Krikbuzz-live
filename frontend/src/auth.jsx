/**
 * Login state. The token lives in localStorage and is only ever sent in the Authorization header
 * (never in a URL). The server's content security policy blocks injected scripts from reading it.
 */
import { createContext, use, useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './lib/api.js';
import { local } from './lib/storage.js';

const KEY = 'kb:session';
const AuthContext = createContext(null);
export const useAuth = () => use(AuthContext);

function readSession() {
  const session = local.get(KEY);
  try {
    const { exp } = JSON.parse(atob(session.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return exp * 1000 > Date.now() ? session : null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(readSession);
  const save = useCallback((next) => {
    local.set(KEY, next);
    setSession(next);
  }, []);

  useEffect(() => {
    const sync = (e) => e.key === KEY && setSession(readSession()); // logged in or out in another tab
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  const token = session?.token ?? null;
  const authApi = useCallback(async (path, options = {}) => {
    try {
      return await api(path, { ...options, token });
    } catch (err) {
      if (err.status === 401 && token) save(null);
      throw err;
    }
  }, [token, save]);

  const value = useMemo(() => ({
    user: session?.user ?? null,
    api: authApi,
    enter: async (mode, body) => save(await api(`/auth/${mode}`, { method: 'POST', body })),
    logout: () => save(null),
  }), [session, authApi, save]);

  return <AuthContext value={value}>{children}</AuthContext>;
}
