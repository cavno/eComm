import { useEffect, useState } from 'react';
import { api } from '../lib/api';

interface Row { period: string; country: string; parentAsin: string; parentName: string; owner: string; units: number; sales: number; gross: number; adSpend: number; batchId: number | null; role: string; source: string; inventoryQuota: number | null }
interface Resp { version: string | null; versions: string[]; rows: Row[] }

const money = (v: number) => v.toLocaleString('zh-CN', { maximumFractionDigits: 2 });

export function Targets() {
  const [version, setVersion] = useState('');
  const [data, setData] = useState<Resp | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const q = version ? `?version=${encodeURIComponent(version)}` : '';
    void api<Resp>(`/api/planning/targets${q}`).then(setData, (e) => setError(e.message));
  }, [version]);
  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">加载中…</p>;
  const total = data.rows.reduce((s, r) => ({ sales: s.sales + r.sales, gross: s.gross + r.gross }), { sales: 0, gross: 0 });
  return (
    <div>
      <h2>年度经营计划</h2>
      <p className="muted">
        年度目标通过“数据导入与批次台账”导入；批次标签即规划版本，年初版、调整版可并存，考核引用哪个版本在指标中心 / 考核方案中指定。
        目标按父 ASIN × 月分解，到人时按责任归属按日拆分。
      </p>
      {!data.version ? (
        <p className="notice">尚未导入年度目标。</p>
      ) : (
        <>
          <p>
            规划版本 <select value={version || data.version} onChange={(e) => setVersion(e.target.value)}>{data.versions.map((v) => <option key={v}>{v}</option>)}</select>
            <span className="muted"> · {data.rows.length} 行 · 销售额目标合计 {money(total.sales)} · 毛利额目标合计 {money(total.gross)}</span>
          </p>
          <table>
            <thead><tr><th>月份</th><th>国家</th><th>父 ASIN</th><th>父体名称</th><th>计划负责人</th><th>销量</th><th>销售额</th><th>毛利额</th><th>广告费</th><th>组合角色</th><th>库存资金额度</th><th>来源</th></tr></thead>
            <tbody>
              {data.rows.map((r, i) => (
                <tr key={i}>
                  <td>{r.period}</td><td>{r.country}</td><td><code>{r.parentAsin}</code></td><td>{r.parentName}</td><td>{r.owner}</td>
                  <td className="num">{money(r.units)}</td><td className="num">{money(r.sales)}</td><td className="num">{money(r.gross)}</td><td className="num">{money(r.adSpend)}</td><td>{r.role}</td><td className="num">{r.inventoryQuota != null ? money(r.inventoryQuota) : ''}</td><td className="small">{r.batchId ? `导入批次 #${r.batchId}` : '组合评审'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
