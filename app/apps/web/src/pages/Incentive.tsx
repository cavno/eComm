import { Fragment, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { pickPeriod } from '../lib/deeplink';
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
interface Appeal { id: number; empNo: string; name: string; schemeCode: string; reason: string; status: string; adjustment: number; resolution: string | null; resolvedBy: string | null }
interface Row {
  id: number; empNo: string; name: string; position: string; schemeCode: string; scheme: string; versionNo: number;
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
  const [appeals, setAppeals] = useState<Appeal[]>([]);
  const [res, setRes] = useState<Record<number, { adjustment: string; note: string }>>({});

  useEffect(() => {
    void api<string[]>('/api/metrics/periods').then((p) => {
      const asc = [...p].sort();
      setPeriods(asc);
      if (asc.length) setPeriod(pickPeriod(asc, asc[0])!);
    });
  }, []);
  const load = () => {
    if (!period) return;
    void api<Run[]>(`/api/incentive/runs?period=${period}`).then(setRuns);
    api<{ rows: Row[] }>(`/api/incentive/results?period=${period}`).then((r) => setRows(r.rows), () => setRows([]));
    if (has('l3.incentive.run')) api<Appeal[]>(`/api/incentive/appeals?period=${period}`).then(setAppeals, () => setAppeals([]));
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

  const resolve = (a: Appeal, accept: boolean) =>
    act(async () => {
      const f = res[a.id] ?? { adjustment: '', note: '' };
      await api(`/api/incentive/appeals/${a.id}/resolve`, { method: 'POST', body: JSON.stringify({ accept, adjustment: Number(f.adjustment || 0), note: f.note }) });
      return accept ? `已改判 ${a.name} 的申诉，调整金额进入发放批次` : `已驳回 ${a.name} 的申诉`;
    });
  const field = (id: number, k: 'adjustment' | 'note', v: string) => setRes({ ...res, [id]: { ...(res[id] ?? { adjustment: '', note: '' }), [k]: v } });
  const openAppeals = appeals.filter((a) => a.status === 'open').length;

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
        {has('l3.incentive.confirm') && run?.status === 'computed' && <button disabled={openAppeals > 0} title={openAppeals ? '有未处理的申诉' : ''} onClick={() => confirm(run.id)}>确认并锁定期间</button>}
        <Link to={`/incentive/detail?period=${period}`}>员工提成明细</Link>
        <Link to="/incentive/payouts">提成发放</Link>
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
      {!!appeals.length && (
        <>
          <h3>提成申诉 {openAppeals > 0 && <span className="warn small">{openAppeals} 条待处理，处理完才能确认</span>}</h3>
          <table className="compact">
            <thead><tr><th>员工</th><th>方案</th><th>理由</th><th>状态</th><th>处理</th></tr></thead>
            <tbody>
              {appeals.map((a) => (
                <tr key={a.id} className={a.status === 'open' ? 'warn' : ''}>
                  <td>{a.name} <span className="muted">{a.empNo}</span></td><td>{a.schemeCode}</td><td>{a.reason}</td>
                  <td>{{ open: '待处理', accepted: '已改判', rejected: '已驳回' }[a.status]}</td>
                  <td>
                    {a.status === 'open' ? (
                      <div className="form-row">
                        <input className="narrow" placeholder="调整金额" value={res[a.id]?.adjustment ?? ''} onChange={(e) => field(a.id, 'adjustment', e.target.value)} />
                        <input placeholder="处理意见" value={res[a.id]?.note ?? ''} onChange={(e) => field(a.id, 'note', e.target.value)} />
                        <button className="primary" onClick={() => resolve(a, true)}>改判</button>
                        <button onClick={() => resolve(a, false)}>驳回</button>
                      </div>
                    ) : (
                      <span className="small">{a.adjustment ? `调整 ${money(a.adjustment)}；` : ''}{a.resolution}（{a.resolvedBy}）</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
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
                  <td>{r.name} <span className="muted">{r.empNo}</span> <Link onClick={(e) => e.stopPropagation()} to={`/incentive/detail?period=${period}&empNo=${r.empNo}`}>明细</Link></td><td>{r.position}</td><td>{r.scheme} <span className="muted small">v{r.versionNo}</span></td>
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
