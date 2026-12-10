import { useEffect, useState } from 'react';
import { api } from '../lib/api';

interface Version { code: string; name: string; mode: string; status: string; effectiveFrom: string; source: string }
interface Unit { code: string; name: string; parentCode: string | null; unitType: string; headcount: number; staffed: number }

const TYPE: Record<string, string> = {
  investment_center: '投资中心',
  profit_center: '利润中心',
  cost_center: '成本中心',
  expense_center: '费用中心',
  professional_center: '专业中心',
  functional: '职能部门',
  virtual: '虚拟组织',
};

export function OrgStructure() {
  const [versions, setVersions] = useState<Version[]>([]);
  const [units, setUnits] = useState<Unit[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    Promise.all([api<Version[]>('/api/org/versions'), api<Unit[]>('/api/org/units')]).then(([v, u]) => {
      setVersions(v);
      setUnits(u);
    }, (e) => setError(e.message));
  }, []);
  if (error) return <p className="error">{error}</p>;
  const depth = (u: Unit): number => (u.parentCode ? 1 + depth(units.find((x) => x.code === u.parentCode) ?? { ...u, parentCode: null }) : 0);
  const ordered: Unit[] = [];
  const walk = (parent: string | null) => units.filter((u) => u.parentCode === parent).forEach((u) => (ordered.push(u), walk(u.code)));
  walk(null);
  return (
    <div>
      <h2>组织架构</h2>
      {versions.map((v) => (
        <p key={v.code} className="muted">
          {v.status === 'active' ? '当前生效：' : ''}<b>{v.name}</b>（{v.mode === 'department' ? '部门制' : '职能制'}，{v.effectiveFrom} 起；来源：{v.source}）
        </p>
      ))}
      <table>
        <thead><tr><th>组织单元</th><th>编码</th><th>责任中心类型</th><th>编制</th><th>在岗</th></tr></thead>
        <tbody>
          {ordered.map((u) => (
            <tr key={u.code}>
              <td style={{ paddingLeft: 10 + depth(u) * 22 }}>{u.name}</td>
              <td><code>{u.code}</code></td>
              <td>{TYPE[u.unitType] ?? u.unitType}</td>
              <td>{u.headcount || ''}</td>
              <td className={u.headcount && u.staffed !== u.headcount ? 'warn' : ''}>{u.staffed}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted">岗位与组织解耦：考核、提成、权限都绑定岗位，切换为职能制时只需新建组织版本并映射任职（PRD v1.0 §17.4）。</p>
    </div>
  );
}
