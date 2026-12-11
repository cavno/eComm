import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';

type Num = number | null;
interface Reason { code: string; name: string; amount: number }
interface Cmp { settlementSales: number; shippingSales: number; settlementGross: number; shippingGross: number; diff: number; diffRate: Num; reasons: Reason[] }
interface Person extends Cmp {
  empNo: string | null; name: string; roles: string[]; parents: string[];
  history: { period: string; diff: number; diffRate: Num }[]; streak: number; persistent: boolean;
}
interface ParentRow extends Cmp { parentAsin: string; name: string }
interface Diff {
  period: string; available: boolean; note: string; rule?: string; thresholds: { streak: number; ratio: number };
  reasons: { code: string; name: string }[]; people: Person[]; parents: ParentRow[]; alerts: { topic: string; text: string }[];
}

const money = (v: Num) => (v == null ? '—' : v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const pct = (v: Num) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`);

/** 口径差异对账表（PRD v1.0 §17.3.4）：结算口径 vs 发货口径，按人与父 ASIN，差异按原因分解。 */
export function CaliberDiff() {
  const [qs, setQs] = useSearchParams();
  const [periods, setPeriods] = useState<string[]>([]);
  const [d, setD] = useState<Diff | null>(null);
  const [msg, setMsg] = useState('');
  const period = qs.get('period') || periods[0] || '';
  useEffect(() => {
    void api<string[]>('/api/metrics/periods').then(setPeriods, (e) => setMsg((e as Error).message));
  }, []);
  useEffect(() => {
    if (!period) return;
    setMsg('');
    setD(null);
    api<Diff>(`/api/review/caliber-diff?period=${period}`).then(setD, (e) => setMsg((e as Error).message));
  }, [period]);
  const reasonCols = d?.reasons ?? [];
  const cells = (c: Cmp) => (
    <>
      <td className="num">{money(c.settlementGross)}</td><td className="num">{money(c.shippingGross)}</td>
      <td className="num"><b>{money(c.diff)}</b></td><td className="num">{pct(c.diffRate)}</td>
      {reasonCols.map((r) => <td key={r.code} className="num">{money(c.reasons.find((x) => x.code === r.code)?.amount ?? 0)}</td>)}
    </>
  );
  return (
    <div>
      <h2>口径差异对账</h2>
      <p className="muted">
        同一期间，结算口径（款项释放日）与发货口径（发货日）的业绩差异。差额 = 发货口径 − 结算口径，按列组分解为订单收支时间差、退款时间差、费用跨期与成本匹配；
        “在途未结算 / 延迟释放”的进一步拆分需订单级数据。差异连续 {d?.thresholds.streak ?? 3} 个月同向且每月 ≥ {pct(d?.thresholds.ratio ?? 0.015)} 时告警（阈值在
        <Link to="/platform/config?type=incentive_settings"> 提成通用设置 </Link>的 health 中调整）。
      </p>
      <div className="form-row">
        月份 <select value={period} onChange={(e) => setQs({ period: e.target.value })}>{periods.map((p) => <option key={p}>{p}</option>)}</select>
        <Link to="/platform/metrics">指标中心（口径切换）</Link>
        <Link to="/platform/ingest">导入发货口径销售明细</Link>
      </div>
      {msg && <p className="notice">{msg}</p>}
      {d && !d.available && <p className="notice">{d.note}</p>}
      {d?.available && (
        <>
          <p className="small muted">{d.note}；归属规则 {d.rule}。</p>
          {d.alerts.length > 0 && <ul className="small">{d.alerts.map((a, i) => <li key={i} className="warn">【{a.topic}】{a.text}</li>)}</ul>}

          <h3>按员工（个人归属毛利）</h3>
          <div className="table-wrap">
            <table className="compact">
              <thead>
                <tr>
                  <th>员工</th><th>角色</th><th className="num">结算口径</th><th className="num">发货口径</th><th className="num">差额</th><th className="num">差异率</th>
                  {reasonCols.map((r) => <th key={r.code} className="num">{r.name}</th>)}
                  <th>近月差异率</th>
                </tr>
              </thead>
              <tbody>
                {d.people.map((p) => (
                  <tr key={p.empNo ?? p.name} className={p.persistent ? 'warn' : ''}>
                    <td>{p.name} <span className="muted small">{p.empNo}</span></td><td className="small">{p.roles.join('、')}</td>
                    {cells(p)}
                    <td className="small">{p.history.map((h) => `${h.period.slice(5)}月 ${pct(h.diffRate)}`).join(' · ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3>按父 ASIN（毛利）</h3>
          <div className="table-wrap">
            <table className="compact">
              <thead>
                <tr>
                  <th>父 ASIN</th><th className="num">结算口径</th><th className="num">发货口径</th><th className="num">差额</th><th className="num">差异率</th>
                  {reasonCols.map((r) => <th key={r.code} className="num">{r.name}</th>)}
                  <th className="num">销售额（结算 / 发货）</th>
                </tr>
              </thead>
              <tbody>
                {d.parents.map((p) => (
                  <tr key={p.parentAsin}>
                    <td>{p.name} <span className="muted small">{p.parentAsin}</span></td>
                    {cells(p)}
                    <td className="num small">{money(p.settlementSales)} / {money(p.shippingSales)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
