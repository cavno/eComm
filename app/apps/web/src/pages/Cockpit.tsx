import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { CALIBER_NAMES, Caliber, CaliberToggle } from '../components/CaliberToggle';

interface Unit { unitCode: string; name: string; sales: number; gross: number; grossMargin: number | null; tacos: number | null; roiR3: number | null; salesAch: number | null; grossAch: number | null; salesTarget: number | null }
interface Parent { parentAsin: string; name: string; buUnit: string | null; sales: number; gross: number; grossMargin: number | null; tacos: number | null; roiR3: number | null; salesAch: number | null }
interface Trend { period: string; unit: string; sales: number; gross: number; ad: number }
interface Hyp { code: string; statement: string; actual: number | null; value: number; op: string; basis: string; verdict: string }
interface Dev { parentAsin: string; name: string; role: string | null; kind: string; text: string }
interface Alert { level: 'red' | 'amber'; topic: string; text: string }
interface Cockpit {
  period: string; periods: string[]; warnings: string[]; targetVersion: string | null; units: Unit[]; parents: Parent[]; trend: Trend[];
  intent: { schemeCode: string; versionNo: number; themes: string[] } | null;
  bounds: { name: string; actual: number | null; limit: number; ok: boolean; note: string }[];
  hypotheses: Hyp[]; deviations: Dev[];
  incentive: { available: boolean; note?: string; alerts?: Alert[]; costRate?: { scope: string; incentive: number; profit: number | null; rate: number | null }[] };
}

const money = (v: number | null | undefined) => (v == null ? '—' : v.toLocaleString('zh-CN', { maximumFractionDigits: 0 }));
const pct = (v: number | null | undefined, d = 1) => (v == null ? '—' : `${(v * 100).toFixed(d)}%`);

/** 经营驾驶舱：经营结果 → 战略边界与假设 → 角色执行偏差 → 激励健康度信号（PRD v2.0 §4.6）。 */
export function Cockpit() {
  const [period, setPeriod] = useState('');
  const [caliber, setCaliber] = useState<Caliber>('settlement');
  const [c, setC] = useState<Cockpit | null>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    setMsg('');
    api<Cockpit>(`/api/review/cockpit?caliber=${caliber}${period ? `&period=${period}` : ''}`).then(
      (x) => {
        setC(x);
        if (!period) setPeriod(x.period);
      },
      (e) => setMsg((e as Error).message),
    );
  }, [period, caliber]);
  if (!c)
    return (
      <div>
        <h2>经营驾驶舱</h2>
        <div className="form-row"><CaliberToggle value={caliber} onChange={setCaliber} /></div>
        {msg && <p className="notice">{msg}</p>}
      </div>
    );
  const dept = c.units.find((u) => u.unitCode === 'ORG-OPS');
  const months = [...new Set(c.trend.map((t) => t.period))];
  const units = [...new Set(c.trend.map((t) => t.unit))];
  const tr = (m: string, u: string) => c.trend.find((t) => t.period === m && t.unit === u);
  return (
    <div>
      <h2>经营驾驶舱</h2>
      <p className="muted">
        口径全部来自指标中心（{CALIBER_NAMES[caliber]}，滚动 ROI 为 3 个月），目标版本 {c.targetVersion ?? '—'}。
        {c.intent && <> 年度主题：{c.intent.themes.join('；')}（{c.intent.schemeCode} v{c.intent.versionNo}）。</>}
      </p>
      <div className="form-row">
        月份 <select value={period} onChange={(e) => setPeriod(e.target.value)}>{[...c.periods].reverse().map((p) => <option key={p}>{p}</option>)}</select>
        <CaliberToggle value={caliber} onChange={setCaliber} />
        <Link to="/strategy/portfolio">组合角色与资源额度</Link>
        <Link to={`/review/caliber-diff?period=${period}`}>口径差异对账</Link>
        <Link to="/review/incentive-health">激励健康度</Link>
      </div>
      {msg && <p className="notice">{msg}</p>}
      {c.warnings?.map((w) => <p key={w} className="notice small">{w}</p>)}
      {dept && (
        <div className="stats">
          <div className="stat">销售额<b>{money(dept.sales)}</b><span className="small">达成 {pct(dept.salesAch)}</span></div>
          <div className="stat">毛利<b>{money(dept.gross)}</b><span className="small">毛利率 {pct(dept.grossMargin)} · 达成 {pct(dept.grossAch)}</span></div>
          <div className="stat">TACOS<b>{pct(dept.tacos)}</b></div>
          <div className={`stat ${dept.roiR3 != null && dept.roiR3 < 2 ? 'warn' : ''}`}>滚动 3 月 ROI<b>{dept.roiR3?.toFixed(2) ?? '—'}</b></div>
        </div>
      )}

      <h3>事业部</h3>
      <table className="compact">
        <thead><tr><th>组织</th><th className="num">销售额</th><th className="num">销售达成</th><th className="num">毛利</th><th className="num">毛利达成</th><th className="num">毛利率</th><th className="num">TACOS</th><th className="num">滚动 ROI</th></tr></thead>
        <tbody>
          {c.units.map((u) => (
            <tr key={u.unitCode}>
              <td>{u.name} <span className="muted small">{u.unitCode}</span></td><td className="num">{money(u.sales)}</td>
              <td className={`num ${u.salesAch != null && u.salesAch < 0.8 ? 'warn' : ''}`}>{pct(u.salesAch)}</td><td className="num">{money(u.gross)}</td>
              <td className={`num ${u.grossAch != null && u.grossAch < 0.8 ? 'warn' : ''}`}>{pct(u.grossAch)}</td><td className="num">{pct(u.grossMargin)}</td>
              <td className="num">{pct(u.tacos)}</td><td className={`num ${u.roiR3 != null && u.roiR3 < 2 ? 'warn' : ''}`}>{u.roiR3?.toFixed(2) ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3>趋势（销售额 / 毛利 / 广告费）</h3>
      <table className="compact">
        <thead><tr><th>组织</th>{months.map((m) => <th key={m} className="num">{m}</th>)}</tr></thead>
        <tbody>
          {units.map((u) => (
            <tr key={u}>
              <td>{u}</td>
              {months.map((m) => {
                const t = tr(m, u);
                return <td key={m} className="num small">{t ? <>{money(t.sales)}<br /><span className="muted">{money(t.gross)} / {money(t.ad)}</span></> : '—'}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>

      <div className="split">
        <div>
          <h3>战略边界与假设检验</h3>
          <table className="compact">
            <tbody>
              {c.bounds.map((b) => (
                <tr key={b.name} className={b.ok ? '' : 'warn'}><td>{b.name}</td><td className="num">{pct(b.actual)}</td><td>上限 {pct(b.limit, 0)}</td><td>{b.ok ? <span className="ok">在边界内</span> : <span className="warn">越界</span>}</td></tr>
              ))}
              {c.hypotheses.map((h) => (
                <tr key={h.code} className={h.verdict === '不支持' ? 'warn' : ''}>
                  <td>{h.code} {h.statement}</td><td className="num">{pct(h.actual)}</td><td className="small">{h.basis}</td>
                  <td>{h.verdict === '支持' ? <span className="ok">支持</span> : h.verdict === '不支持' ? <span className="warn">不支持 → 修正战略意图</span> : h.verdict}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>角色执行偏差</h3>
          {!c.deviations.length && <p className="muted small">无偏差。</p>}
          <ul className="small">{c.deviations.map((d, i) => <li key={i}><b>{d.kind}</b> · <code>{d.parentAsin}</code> {d.name}（{d.role ?? '未设定'}）：{d.text}</li>)}</ul>
        </div>
        <div>
          <h3>激励健康度信号</h3>
          {!c.incentive.available && <p className="muted small">{c.incentive.note}</p>}
          {c.incentive.available && (
            <>
              <table className="compact">
                <thead><tr><th>范围</th><th className="num">应发提成</th><th className="num">贡献利润</th><th className="num">成本率</th></tr></thead>
                <tbody>{c.incentive.costRate!.map((r) => <tr key={r.scope}><td>{r.scope}</td><td className="num">{money(r.incentive)}</td><td className="num">{money(r.profit)}</td><td className="num">{pct(r.rate)}</td></tr>)}</tbody>
              </table>
              {!c.incentive.alerts!.length && <p className="ok small">无告警。</p>}
              <ul className="small">{c.incentive.alerts!.map((a, i) => <li key={i} className={a.level === 'red' ? 'error' : 'warn'}>【{a.topic}】{a.text}</li>)}</ul>
            </>
          )}
        </div>
      </div>

      <h3>父 ASIN 排名（按毛利）</h3>
      <table className="compact">
        <thead><tr><th>父 ASIN</th><th>事业部</th><th className="num">销售额</th><th className="num">销售达成</th><th className="num">毛利</th><th className="num">毛利率</th><th className="num">TACOS</th><th className="num">滚动 ROI</th></tr></thead>
        <tbody>
          {c.parents.map((p) => (
            <tr key={p.parentAsin}>
              <td><code>{p.parentAsin}</code> {p.name}</td><td>{p.buUnit}</td><td className="num">{money(p.sales)}</td><td className="num">{pct(p.salesAch)}</td>
              <td className="num">{money(p.gross)}</td><td className="num">{pct(p.grossMargin)}</td><td className="num">{pct(p.tacos)}</td><td className={`num ${p.roiR3 != null && p.roiR3 < 2 ? 'warn' : ''}`}>{p.roiR3?.toFixed(2) ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
