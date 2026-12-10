import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { api, ApiError, AuthUser, MenuLayer, setToken } from './api';

interface Session {
  user: AuthUser | null;
  menu: MenuLayer[];
  loading: boolean;
  login(username: string, password: string): Promise<void>;
  logout(): Promise<void>;
}

const Ctx = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [menu, setMenu] = useState<MenuLayer[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const me = await api<AuthUser>('/api/auth/me');
      setUser(me);
      setMenu(await api<MenuLayer[]>('/api/platform/registry/menu'));
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) console.error(e);
      setUser(null);
      setMenu([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const login = async (username: string, password: string) => {
    const res = await api<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    setToken(res.token);
    await load();
  };

  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    setToken(null);
    setUser(null);
    setMenu([]);
  };

  return <Ctx.Provider value={{ user, menu, loading, login, logout }}>{children}</Ctx.Provider>;
}

export function useSession() {
  const s = useContext(Ctx);
  if (!s) throw new Error('SessionProvider 缺失');
  return s;
}

export function useAllApps() {
  return useSession().menu.flatMap((l) => l.domains.flatMap((d) => d.apps.map((a) => ({ ...a, domainName: d.name, layer: l.layer }))));
}
