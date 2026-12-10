import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';

interface Result {
  id: number; schemeCode: string; scheme: string; versionNo: number; base: number; gate: string; calc: number; coefs: string; deduct: number; cap: number | null;
  poolOut: number; poolIn: number; final: number; current: number; deferred: number; releaseAt: string; note: string; trace: string[];
}
interface Line { parentAsin: string; parentName: string; msku: string; dateRange: string; stage: string; monthNo: number; role: string; share: number; rowGross: number; attrGross: number; salesRowId: number }
interface Appeal { id: number; schemeCode: string; reason: string; status: string; adjustment: number; resolution: string | null; createdAt: string }
interface Detail { period: string; empNo: string; name: string; runStatus: string; isSelf: boolean; results: Result[]; attribution: Line[]; appeals: Appeal[] }
interface SalesRow { id: number; period: string; active: boolean; dims: Record<string, string>; values: Record<string, number | null> }

const money = (v: number) => v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const APPEAL: Record<string, string> = { open: '待处理', accepted: '已改判', rejected: '已驳回' };

/** 员工提成明细：结果 → 计算轨迹 → 业绩归属（父 ASIN → MSKU）→ 销售明细行。本人可在确认前申诉。 */
export function IncentiveDetail() {
  const [qs, setQs] = useSearchParams();
  const [periods, setPeriods] = useState<string[]>([]);
  const [people, setPeople] = useState<{ empNo: string; name: string }[]>([]);
  const period = qs.get('period') ?? '';
  const empNo = qs.get('empNo') ?? '';
  const [d, setD] = useState<Detail | null>(null);
  const [openParent, setOpenParent] = useState<string | null>(null);
  const [row, setRow] = useState<SalesRow | null>(null);
  const [appealFor, setAppealFor] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState('');
  const set = (p: Record<string, string>) => setQs({ period, empNo, ...p });

  useEffect(() => {
    void api<string[]>('/api/metrics/periods').then((p) => {
      const asc = [...p].sort();
      setPeriods(asc);
      if (!period && asc.length) set({ period: asc[0] });
    });
  }, []);
  useEffect(() => {
    if (!period) return;
    api<{ rows: { empNo: string; name: string }[] }>(`/api/incentive/results?period=${period}`).then(
      (r) => {
        const list = [...new Map(r.rows.map((x) => [x.empNo, x.name])).entries()].map(([e, n]) => ({ empNo: e, name: n }));
        setPeople(list);
        if (list.length && !list.some((p) => p.empNo === empNo)) set({ empNo: list[0].empNo });
      },
      () => setPeople([]),
    );
  }, [period]);
  const load = () => {
    setD(null);
    setRow(null);
    setOpenParent(null);
    if (!period || !empNo) return;
    api<Detail>(`/api/incentive/detail?period=${period}&empNo=${empNo}`).then(setD, (e) => setMsg((e as Error).message));
  };
  useEffect(load, [period, empNo]);

  const groups = useMemo(() => {
    const m = new Map<string, { name: string; gross: number; lines: Line[] }>();
    for (const l of d?.attribution ?? []) {
      const g = m.get(l.parentAsin) ?? { name: l.parentName, gross: 0, lines: [] };
      g.gross += l.attrGross;
      g.lines.push(l);
      m.set(l.parentAsin, g);
    }
    return [...m.entries()].sort((a, b) => b[1].gross - a[1].gross);
  }, [d]);
  const totalAttr = groups.reduce((t, [, g]) => t + g.gross, 0);

  const showRow = (id: number) =>
    api<SalesRow>(`/api/incentive/detail/sales-row?period=${period}&empNo=${empNo}&rowId=${id}`).then(setRow, (e) => setMsg((e as Error).message));
  const submitAppeal = async (resultId: number) => {
    setMsg('');
    try {
      await api(`/api/incentive/results/${resultId}/appeal`, { method: 'POST', body: JSON.stringify({ reason }) });
      setMsg('申诉已提交；处理完成前本期核算不能确认。');
      setAppealFor(null);
      setReason('');
      load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  return (
    <div>
      <h2>员工提成明细</h2>
      <p className="muted">
        从提成结果逐层下钻到计算轨迹、业绩归属和销售明细行，每一分钱都能追到来源。本人可在核算结果确认前对某个方案的结果申诉，改判金额进入当月 <Link to="/incentive/payouts">发放批次</Link> 的调整行。
      </p>
      <div className="form-row">
        月份 <select value={period} onChange={(e) => set({ period: e.target.value })}>{periods.map((p) => <option key={p}>{p}</option>)}</select>
        员工{' '}
        <select value={empNo} onChange={(e) => set({ empNo: e.target.value })}>
          {people.map((p) => <option key={p.empNo} value={p.empNo}>{p.name} {p.empNo}</option>)}
        </select>
        <Link to="/incentive/runs">返回提成核算</Link>
      </div>
      {msg && <p className="notice">{msg}</p>}
      {!people.length && period && <p className="muted">{period} 尚未核算或没有可查看的结果。</p>}
      {d && (
        <>
          <div className="stats">
            <div className="stat">应发合计<b>{money(d.results.reduce((t, r) => t + r.final, 0))}</b></div>
            <div className="stat">当期发放<b>{money(d.results.reduce((t, r) => t + r.current, 0))}</b></div>
            <div className="stat">递延<b>{money(d.results.reduce((t, r) => t + r.deferred, 0))}</b></div>
            <div className="stat">归属毛利<b>{money(totalAttr)}</b></div>
          </div>
          <h3>① 方案结果与计算轨迹</h3>
          {d.results.map((r) => (
            <div className="card detail-card" key={r.id}>
              <div>
                <b>{r.scheme}</b> <span className="muted small">v{r.versionNo}</span>
                <span className="right">应发 <b>{money(r.final)}</b> · 当期 {money(r.current)}{r.deferred ? ` · 递延 ${money(r.deferred)}（${r.releaseAt}）` : ''}</span>
              </div>
              <div className="small">
                计提基数 {money(r.base)} · {r.gate} · 基础计提额 {money(r.calc)} · {r.coefs}
                {r.deduct ? ` · 扣减 ${money(r.deduct)}` : ''}{r.cap != null ? ` · 封顶 ${money(r.cap)}` : ''}
                {r.poolOut ? ` · 交入团队池 ${money(r.poolOut)}` : ''}{r.poolIn ? ` · 团队池分得 ${money(r.poolIn)}` : ''}
              </div>
              {r.note && <div className="small warn">{r.note}</div>}
              <ol className="small">{r.trace.map((t, k) => <li key={k}>{t}</li>)}</ol>
              {d.isSelf && d.runStatus === 'computed' && !d.appeals.some((a) => a.schemeCode === r.schemeCode && a.status === 'open') && (
                appealFor === r.id ? (
                  <div className="form-row">
                    <input className="wide" placeholder="申诉理由（哪一项、为什么不对）" value={reason} onChange={(e) => setReason(e.target.value)} />
                    <button className="primary" onClick={() => submitAppeal(r.id)}>提交申诉</button>
                    <button onClick={() => setAppealFor(null)}>取消</button>
                  </div>
                ) : (
                  <button onClick={() => setAppealFor(r.id)}>对此结果申诉</button>
                )
              )}
            </div>
          ))}
          {!!d.appeals.length && (
            <>
              <h3>申诉记录</h3>
              <table className="compact">
                <thead><tr><th>方案</th><th>理由</th><th>状态</th><th>调整金额</th><th>处理意见</th></tr></thead>
                <tbody>
                  {d.appeals.map((a) => (
                    <tr key={a.id}><td>{a.schemeCode}</td><td>{a.reason}</td><td>{APPEAL[a.status]}</td><td className="num">{a.adjustment ? money(a.adjustment) : ''}</td><td>{a.resolution ?? ''}</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          <h3>② 业绩归属（按父 ASIN）</h3>
          {!groups.length && <p className="muted small">该员工没有按销售行归属的业绩（如计划、采购、支持岗）。</p>}
          {!!groups.length && (
            <table className="compact clickable">
              <thead><tr><th>父 ASIN</th><th>品名</th><th>归属行数</th><th className="num">归属毛利</th></tr></thead>
              <tbody>
                {groups.map(([asin, g]) => (
                  <tr key={asin} className={openParent === asin ? 'selected' : ''} onClick={() => { setOpenParent(openParent === asin ? null : asin); setRow(null); }}>
                    <td><code>{asin}</code></td><td>{g.name}</td><td>{g.lines.length}</td><td className="num">{money(g.gross)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {openParent && (
            <>
              <h3>③ {openParent} 的 MSKU 归属明细</h3>
              <table className="compact clickable">
                <thead><tr><th>MSKU</th><th>日期</th><th>阶段</th><th>月序</th><th>角色</th><th className="num">份额</th><th className="num">行毛利</th><th className="num">归属毛利</th></tr></thead>
                <tbody>
                  {groups.find(([a]) => a === openParent)![1].lines.map((l, i) => (
                    <tr key={i} className={row?.id === l.salesRowId ? 'selected' : ''} onClick={() => showRow(l.salesRowId)}>
                      <td>{l.msku}</td><td>{l.dateRange}</td><td>{l.stage}</td><td>{l.monthNo}</td><td>{l.role}</td>
                      <td className="num">{(l.share * 100).toFixed(0)}%</td><td className="num">{money(l.rowGross)}</td><td className="num">{money(l.attrGross)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {row && (
            <div className="card detail-card">
              <b>④ 销售明细行 #{row.id}</b> <span className="muted small">{row.period}{row.active ? '' : ' · 已被新批次取代'}</span>
              <dl className="kv small">
                {Object.entries(row.dims).map(([k, v]) => <Fragment2 key={k} k={k} v={v} />)}
                {Object.entries(row.values).filter(([, v]) => v != null && v !== 0).map(([k, v]) => <Fragment2 key={k} k={k} v={money(Number(v))} />)}
              </dl>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Fragment2({ k, v }: { k: string; v: string }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </>
  );
}
