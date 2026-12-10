import { useEffect, useState } from 'react';
import { api } from '../lib/api';

interface Shop { code: string; name: string; marketplace: string; buUnit: string | null }

export function Shops() {
  const [rows, setRows] = useState<Shop[]>([]);
  const [error, setError] = useState('');
  useEffect(() => void api<Shop[]>('/api/mdm/shops').then(setRows, (e) => setError(e.message)), []);
  if (error) return <p className="error">{error}</p>;
  return (
    <div>
      <h2>店铺与站点</h2>
      <p className="muted">并行期店铺以领星为权属系统，eComm 为只读镜像（PRD v2.0 第 7.1 节）；当前数据来自 Demo 销售明细。</p>
      <table>
        <thead><tr><th>店铺</th><th>站点</th><th>所属事业部</th></tr></thead>
        <tbody>{rows.map((s) => <tr key={s.code}><td>{s.name}</td><td>{s.marketplace}</td><td><code>{s.buUnit}</code></td></tr>)}</tbody>
      </table>
    </div>
  );
}
