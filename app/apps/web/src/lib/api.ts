/** 平台 API 客户端：Bearer 令牌存于 sessionStorage；同时服务端写入 Cookie 供工具 iframe 使用。 */
const TOKEN_KEY = 'ecomm_token';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function getToken() {
  return sessionStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null) {
  if (token) sessionStorage.setItem(TOKEN_KEY, token);
  else sessionStorage.removeItem(TOKEN_KEY);
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const res = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const body = await res.json();
      msg = Array.isArray(body.message) ? body.message.join('；') : (body.message ?? msg);
    } catch {
      /* 非 JSON 响应 */
    }
    throw new ApiError(res.status, msg);
  }
  return res.json() as Promise<T>;
}

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  roles: string[];
  permissions: string[];
}

export interface AppEntry {
  code: string;
  name: string;
  kind: 'native' | 'tool' | 'planned';
  route: string;
  toolPath: string | null;
  permission: string;
  phase: string;
  status: 'available' | 'mounted' | 'planned';
  description: string;
  domainCode: string;
  domainName?: string;
  layer?: string;
}

export interface MenuLayer {
  layer: string;
  name: string;
  domains: { code: string; name: string; layer: string; description: string; prdRef: string; apps: AppEntry[] }[];
}
