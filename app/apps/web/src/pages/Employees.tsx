import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useSession } from '../lib/session';

interface Emp {
  id: string; empNo: string; name: string; status: string; hasAccount: boolean; monthlySalary?: string | null;
  assignments: { position: string; positionName: string; unit: string; grade: string; primary: boolean; validFrom: string }[];
}

export function Employees() {
  const { user } = useSession();
  const [rows, setRows] = useState<Emp[]>([]);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const canEdit = !!user && (user.permissions.includes('*') || user.permissions.includes('platform.org.edit'));
  const load = () => api<Emp[]>('/api/org/employees').then(setRows, (e) => setError(e.message));
  useEffect(() => void load(), []);

  const open = async (e: Emp) => {
    const username = prompt(`为 ${e.name} 开通账号：用户名`, e.empNo.toLowerCase());
    if (!username) return;
    const password = prompt('初始密码（至少 8 位）');
    if (!password) return;
    try {
      await api(`/api/org/employees/${e.empNo}/account`, { method: 'POST', body: JSON.stringify({ username, password }) });
      setMsg(`已为 ${e.name} 开通账号 ${username}，权限由任职岗位的权限包自动派生`);
      void load();
    } catch (err) {
      setMsg((err as Error).message);
    }
  };

  if (error) return <p className="error">{error}</p>;
  const showSalary = rows.some((r) => 'monthlySalary' in r);
  return (
    <div>
      <h2>员工与任职</h2>
      {msg && <p className="notice">{msg}</p>}
      <table>
        <thead><tr><th>工号</th><th>姓名</th><th>当前任职</th><th>部门</th><th>职级</th>{showSalary && <th>月薪（敏感）</th>}<th>账号</th></tr></thead>
        <tbody>
          {rows.map((e) => (
            <tr key={e.id}>
              <td><code>{e.empNo}</code></td>
              <td>{e.name}</td>
              <td>{e.assignments.map((a) => a.positionName).join('、')}</td>
              <td><code>{e.assignments.map((a) => a.unit).join('、')}</code></td>
              <td>{e.assignments.map((a) => a.grade).join('、')}</td>
              {showSalary && <td>{e.monthlySalary ? Number(e.monthlySalary).toLocaleString('zh-CN') : '—'}</td>}
              <td>{e.hasAccount ? '已开通' : canEdit ? <button onClick={() => void open(e)}>开通</button> : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!showSalary && <p className="muted">薪资为敏感字段，你没有查看权限。</p>}
    </div>
  );
}
