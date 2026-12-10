import { Fragment, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useSession } from '../lib/session';

interface Run {
  id: number;
  period: string;
  status: 'computed' | 'confirmed' | 'superseded';
  versions: { type: string; code: string; versionNo: number }[];
  stats: { results: number; people: number; final: number; current: number; deferred: number; targetVersion: string | null; deptContrib: number | null };
  warnings: string[];
  computedAt: string;
  computedBy: string | null;
  confirmedAt: string | null;
  confirmedBy: string | null;
}
interface Row {
  empNo: string; name: string; position: string; schemeCode: string; scheme: string; versionNo: number;
  base: number; gate: string; calc: number; coefs: string; deduct: number; cap: number | null; poolOut: number; poolIn: number;
  final: number; current: number; deferred: number; releaseAt: string; note: string; trace: string[];
}

const money = (v: number) => v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const STATUS: Record<string, string> = { computed: '已核算 · 待确认', confirmed: '已确认 · 期间已锁定', superseded: '已被重算取代' };

export function Incentive() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const [periods, setPeriods] = useState<string[]>([]);
  const [period, setPeriod] = useState('');
  const [runs, setRuns] = useState<Run[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [scheme, setScheme] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    void api<string[]>('/api/metrics/periods').then((p) => {
      const asc = [...p].sort();
      setPeriods(asc);
      if (asc.length) setPeriod(asc[0]);
    });
  }, []);
  const load = () => {
    if (!period) return;
    void api<Run[]>(`/api/incentive/runs?period=${period}`).then(setRuns);
    api<{ rows: Row[] }>(`/api/incentive/results?period=${period}`).then((r) => setRows(r.rows), () => setRows([]));
  };
  useEffect(load, [period]);

  const act = async (fn: () => Promise<string>) => {
    setMsg('');
    try {
      setMsg(await fn());
      load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const compute = () =>
    act(async () => {
      const r = await api<{ stats: Run['stats']; warnings: string[] }>('/api/incentive/runs', { method: 'POST', body: JSON.stringify({ period }) });
      return `已核算 ${period}：${r.stats.people} 人 ${r.stats.results} 条，应发合计 ${money(r.stats.final)}，当期发放 ${money(r.stats.current)}${r.warnings.length ? `；提示 ${r.warnings.length} 条` : ''}`;
    });
  const confirm = (id: number) =>
    act(async () => {
      await api(`/api/incentive/runs/${id}/confirm`, { method: 'POST', body: '{}' });
      return `${period} 核算结果已确认，期间已锁定（业绩归属与配置版本不可再追溯修改）`;
    });

  const run = runs.find((r) => r.status !== 'superseded');
  const schemes = [...new Map(rows.map((r) => [r.schemeCode, r.scheme])).entries()];
  const shown = rows.filter((r) => !scheme || r.schemeCode === scheme);
  const bySchemeTotal = (code: string) => rows.filter((r) => r.schemeCode === code).reduce((t, r) => t + r.final, 0);
  return (
    <div>
      <h2>提成核算</h2>
      <p className="muted">
        按月顺序核算：方案参数取配置治理中该月生效的版本（<Link to="/platform/config?type=commission_scheme">提成方案</Link>），
        业绩取业绩归属引擎，考核等级与扣减 / 专项指标取导入中心的生效批次；负数与奖金池结余结转到下月。
        核算人与确认人分离，确认后期间锁定。
      </p>
      <div className="form-row">
        月份 <select value={period} onChange={(e) => setPeriod(e.target.value)}>{periods.map((p) => <option key={p}>{p}</option>)}</select>
        {has('l3.incentive.run') && run?.status !== 'confirmed' && <button className="primary" onClick={compute}>{run ? '重算' : '核算'}</button>}
        {has('l3.incentive.confirm') && run?.status === 'computed' && <button onClick={() => confirm(run.id)}>确认并锁定期间</button>}
      </div>
      {msg && <p className="notice">{msg}</p>}
      {run && (
        <div className="card">
          <div>
            <span className={`badge ${run.status}`}>{STATUS[run.status]}</span>{' '}
            <span className="muted small">
              批次 #{run.id} · {String(run.computedAt).slice(0, 16).replace('T', ' ')} {run.computedBy ?? ''}
              {run.confirmedAt && ` · 确认 ${String(run.confirmedAt).slice(0, 16).replace('T', ' ')} ${run.confirmedBy ?? ''}`}
              {run.stats.targetVersion && ` · 目标版本 ${run.stats.targetVersion}`}
            </span>
          </div>
          <div className="small">
            应发合计 <b>{money(run.stats.final)}</b> · 当期发放 <b>{money(run.stats.current)}</b> · 递延 <b>{money(run.stats.deferred)}</b>
            {run.stats.deptContrib != null && <> · 运营部贡献利润 {money(run.stats.deptContrib)}</>}
          </div>
          <div className="small muted">方案版本：{run.versions.map((v) => `${v.code} v${v.versionNo}`).join('、')}</div>
          {!!run.warnings.length && <ul className="small">{run.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
        </div>
      )}
      {!!schemes.length && (
        <div className="form-row">
          <button className={!scheme ? 'primary' : ''} onClick={() => setScheme('')}>全部方案</button>
          {schemes.map(([code, label]) => (
            <button key={code} className={scheme === code ? 'primary' : ''} onClick={() => setScheme(code)}>
              {label.replace(`${code} `, '')} <span className="muted small">{money(bySchemeTotal(code))}</span>
            </button>
          ))}
        </div>
      )}
      {!!shown.length && (
        <div className="table-wrap">
        <table className="compact clickable">
          <thead>
            <tr>
              <th>员工</th><th>岗位</th><th>方案</th><th>计提基数</th><th>门槛判定</th><th>基础计提额</th><th>调节系数</th><th>扣减</th><th>封顶</th>
              <th>交入团队池</th><th>团队池分得</th><th>应发合计</th><th>当期发放</th><th>递延</th><th>发放时点</th><th>备注</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) => (
              <Fragment key={i}>
                <tr className={open === i ? 'selected' : ''} onClick={() => setOpen(open === i ? null : i)}>
                  <td>{r.name} <span className="muted">{r.empNo}</span></td><td>{r.position}</td><td>{r.scheme} <span className="muted small">v{r.versionNo}</span></td>
                  <td className="num">{money(r.base)}</td><td className="small wrap">{r.gate}</td><td className="num">{money(r.calc)}</td><td className="small wrap">{r.coefs}</td>
                  <td className="num">{r.deduct ? money(r.deduct) : ''}</td><td className="num">{r.cap != null ? money(r.cap) : '—'}</td>
                  <td className="num">{r.poolOut ? money(r.poolOut) : ''}</td><td className="num">{r.poolIn ? money(r.poolIn) : ''}</td>
                  <td className="num"><b>{money(r.final)}</b></td><td className="num">{money(r.current)}</td><td className="num">{r.deferred ? money(r.deferred) : ''}</td>
                  <td>{r.releaseAt}</td><td className="small wrap">{r.note}</td>
                </tr>
                {open === i && (
                  <tr>
                    <td colSpan={16}>
                      <b>计算轨迹</b>
                      <ul className="small">{r.trace.map((t, k) => <li key={k}>{t}</li>)}</ul>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
        </div>
      )}
      {!run && period && <p className="muted">{period} 尚未核算。</p>}
    </div>
  );
}
