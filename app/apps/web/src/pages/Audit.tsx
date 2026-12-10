import { useEffect, useState } from 'react';
import { api } from '../lib/api';

interface Row { id: number; occurredAt: string; actorName: string | null; action: string; objectType: string | null; objectId: string | null; ip: string | null }

export function Audit() {
  const [rows, setRows] = useState<Row[]>([]);
  const [action, setAction] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    api<Row[]>(`/api/platform/audit?limit=200${action ? `&action=${encodeURIComponent(action)}` : ''}`).then(setRows, (e) => setError(e.message));
  }, [action]);
  if (error) return <p className="error">{error}</p>;
  return (
    <div>
      <h2>审计日志</h2>
      <select value={action} onChange={(e) => setAction(e.target.value)}>
        <option value="">全部动作</option>
        <option value="auth.login">登录</option>
        <option value="auth.login_failed">登录失败</option>
        <option value="tool.open">打开工具</option>
      </select>
      <table>
        <thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th><th>IP</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{new Date(r.occurredAt).toLocaleString('zh-CN')}</td><td>{r.actorName}</td><td><code>{r.action}</code></td>
              <td>{r.objectType ? `${r.objectType}:${r.objectId}` : ''}</td><td>{r.ip}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
