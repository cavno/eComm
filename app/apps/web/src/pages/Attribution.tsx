import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useSession } from '../lib/session';

interface Run { id: number; period: string; schemeCode: string; versionNo: number; status: string; stats: { salesRows: number; lines: number; grossTotal: number }; computedAt: string; computedBy: string | null }
interface Line { parentAsin: string; parentName: string; msku: string; dateRange: string; stage: string; monthNo: number; empNo: string; name: string; role: string; share: number; rowGross: number; attrGross: number }
interface Sum { empNo: string; name: string; byRole: Record<string, number>; total: number }

const money = (v: number) => v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function Attribution() {
  const { user } = useSession();
  const canRun = !!user && (user.permissions.includes('*') || user.permissions.includes('l3.attribution.run'));
  const [periods, setPeriods] = useState<string[]>([]);
  const [period, setPeriod] = useState('');
  const [runs, setRuns] = useState<Run[]>([]);
  const [summary, setSummary] = useState<Sum[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [emp, setEmp] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    void api<string[]>('/api/metrics/periods').then((p) => {
      setPeriods(p);
      if (p.length) setPeriod(p[0]);
    });
  }, []);
  const load = () => {
    if (!period) return;
    void api<Run[]>(`/api/attribution/runs?period=${period}`).then(setRuns);
    api<Sum[]>(`/api/attribution/summary?period=${period}`).then(setSummary, () => setSummary([]));
    api<{ rows: Line[] }>(`/api/attribution/lines?period=${period}${emp ? `&empNo=${emp}` : ''}`).then((r) => setLines(r.rows), (e) => { setLines([]); setMsg(e.message); });
  };
  useEffect(load, [period, emp]);

  const compute = async () => {
    setMsg('');
    try {
      const r = await api<{ lines: number; rule: { scheme: string; versionNo: number } }>('/api/attribution/runs', { method: 'POST', body: JSON.stringify({ period }) });
      setMsg(`已按 ${r.rule.scheme} v${r.rule.versionNo} 计算 ${period}：${r.lines} 条归属明细`);
      load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const roles = [...new Set(summary.flatMap((s) => Object.keys(s.byRole)))];
  const current = runs.find((r) => r.status === 'current');
  return (
    <div>
      <h2>业绩归属</h2>
      <p className="muted">
        按责任归属与“业绩归属规则”（配置治理中按期间生效的版本）把每行销售明细的毛利分到人和角色。生命周期模板、主副拆分、
        无开发人并入、交接按日拆分。结果逐行落库，可追溯到明细行与规则版本。
      </p>
      <div className="form-row">
        月份 <select value={period} onChange={(e) => setPeriod(e.target.value)}>{periods.map((p) => <option key={p}>{p}</option>)}</select>
        {canRun && <button className="primary" onClick={compute}>计算 / 重算</button>}
        {current && <span className="muted small">当前结果：{current.schemeCode} v{current.versionNo} · {current.stats.lines} 条 · {String(current.computedAt).slice(0, 16).replace('T', ' ')} {current.computedBy ?? ''}</span>}
      </div>
      {msg && <p className="notice">{msg}</p>}
      {!!summary.length && (
        <table>
          <thead><tr><th>员工</th>{roles.map((r) => <th key={r}>{r}</th>)}<th>合计</th><th /></tr></thead>
          <tbody>
            {summary.map((s) => (
              <tr key={s.empNo} className={emp === s.empNo ? 'selected' : ''}>
                <td>{s.name} <span className="muted">{s.empNo}</span></td>
                {roles.map((r) => <td key={r} className="num">{s.byRole[r] != null ? money(s.byRole[r]) : ''}</td>)}
                <td className="num"><b>{money(s.total)}</b></td>
                <td><button onClick={() => setEmp(emp === s.empNo ? '' : s.empNo)}>{emp === s.empNo ? '全部' : '明细'}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {!!lines.length && (
        <>
          <h3>归属明细{emp && ` · ${emp}`}（{lines.length} 条）</h3>
          <table className="compact">
            <thead><tr><th>父 ASIN</th><th>MSKU</th><th>日期区间</th><th>生命周期</th><th>上架月序</th><th>员工</th><th>角色</th><th>份额</th><th>行毛利</th><th>归属毛利</th></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td>{l.parentName} <code>{l.parentAsin}</code></td><td>{l.msku}</td><td>{l.dateRange}</td><td>{l.stage}</td><td>{l.monthNo}</td>
                  <td>{l.name}</td><td>{l.role}</td><td>{(l.share * 100).toFixed(2)}%</td><td className="num">{money(l.rowGross)}</td><td className="num">{money(l.attrGross)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
