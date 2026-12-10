import { useEffect, useState } from 'react';
import { api } from '../lib/api';

interface UserRow { id: string; username: string; displayName: string; status: string; roles: string[] }
interface RoleRow { code: string; name: string; description: string | null; isSystem: boolean; permissions: string[] }

export function Identity() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    Promise.all([api<UserRow[]>('/api/platform/identity/users'), api<RoleRow[]>('/api/platform/identity/roles')]).then(
      ([u, r]) => {
        setUsers(u);
        setRoles(r);
      },
      (e) => setError(e.message),
    );
  }, []);
  if (error) return <p className="error">{error}</p>;
  return (
    <div>
      <h2>用户与角色</h2>
      <p className="muted">M2 起，权限由岗位权限包与职责落点自动派生（PRD v2.0 第 5.4 节）。</p>
      <h3>用户</h3>
      <table>
        <thead><tr><th>用户名</th><th>姓名</th><th>状态</th><th>角色</th></tr></thead>
        <tbody>{users.map((u) => <tr key={u.id}><td>{u.username}</td><td>{u.displayName}</td><td>{u.status}</td><td>{u.roles.join('、')}</td></tr>)}</tbody>
      </table>
      <h3>角色</h3>
      <table>
        <thead><tr><th>编码</th><th>名称</th><th>说明</th><th>权限点</th></tr></thead>
        <tbody>{roles.map((r) => <tr key={r.code}><td><code>{r.code}</code></td><td>{r.name}</td><td>{r.description}</td><td>{r.permissions.map((p) => <code key={p}>{p} </code>)}</td></tr>)}</tbody>
      </table>
    </div>
  );
}
