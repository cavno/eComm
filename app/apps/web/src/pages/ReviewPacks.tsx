import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { pickPeriod, qpId } from '../lib/deeplink';
import { api } from '../lib/api';
import { useSession } from '../lib/session';

interface PackRow { id: number; period: string; status: string; generatedAt: string; generatedBy: string | null; publishedAt: string | null; publishedBy: string | null; actions: number; signals: number }
interface Unit { unitCode: string; name: string; sales: number; salesTarget: number | null; salesAch: number | null; gross: number; grossAch: number | null; grossMargin: number | null; roiR3: number | null }
interface Variance { parentAsin: string; name: string; owner: { empNo: string; name: string } | null; sales: number; salesTarget: number; gross: number; grossTarget: number; grossGap: number; volumeEffect: number; rateEffect: number; targetMargin: number; actualMargin: number; adSpend: number; adTarget: number | null; adGap: number | null }
interface Suggestion { kind: string; ref: string | null; title: string; detail: string; ownerEmpNo: string | null; ownerName: string | null }
interface ActionRow { id: number; title: string; ownerName: string; ownerEmpNo: string; dueDate: string; status: string; statusLabel?: string; overdue?: boolean; period: string; result: string | null }
interface Pack {
  id: number; period: string; status: string; summary: string | null; publishedAt: string | null; publishedBy: string | null;
  snapshot: {
    targetVersion: string | null; intent: { themes: string[] } | null; achievement: Unit[]; variance: Variance[];
    anomalies: { parentAsin: string; name: string; owner: { empNo: string; name: string } | null; reasons: string[] }[];
    bounds: { name: string; actual: number | null; limit: number; ok: boolean }[];
    hypotheses: { code: string; statement: string; actual: number | null; basis: string; verdict: string }[];
    deviations: { parentAsin: string; name: string; role: string | null; kind: string; text: string }[];
    incentive: { available: boolean; note?: string; alerts?: { level: string; topic: string; text: string }[]; costRate?: { scope: string; incentive: number; profit: number | null; rate: number | null }[] };
    actionsReview: ActionRow[]; suggestions: Suggestion[];
  };
  actions: ActionRow[];
}

const money = (v: number | null | undefined) => (v == null ? '—' : v.toLocaleString('zh-CN', { maximumFractionDigits: 0 }));
const pct = (v: number | null | undefined) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`);
const KIND: Record<string, string> = { variance: '偏差', anomaly: '异常 ASIN', hypothesis: '战略假设', deviation: '角色执行', incentive: '激励健康度', manual: '手工' };
const STATUS: Record<string, string> = { open: '待开始', in_progress: '进行中', done: '已完成 · 待验收', verified: '已验收', dropped: '已取消' };
const addDays = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);

/** 月度复盘包：自动生成，会上讨论，把信号转为行动项，写结论后发布（冻结快照）。 */
export function ReviewPacks() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const [periods, setPeriods] = useState<string[]>([]);
  const [period, setPeriod] = useState('');
  const [list, setList] = useState<PackRow[]>([]);
  const [sel, setSel] = useState<number | null>(qpId('id'));
  const [p, setP] = useState<Pack | null>(null);
  const [people, setPeople] = useState<{ empNo: string; name: string; positionName: string }[]>([]);
  const [form, setForm] = useState<Record<number, { owner: string; due: string }>>({});
  const [manual, setManual] = useState({ title: '', owner: '', due: addDays(14) });
  const [summary, setSummary] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    void api<string[]>('/api/metrics/periods').then((x) => {
      setPeriods(x);
      if (x.length) setPeriod(pickPeriod(x, x[0])!);
    });
  }, []);
  const loadList = () => void api<PackRow[]>('/api/review/packs').then((x) => {
    setList(x);
    if (!sel && x.length) setSel(x[0].id);
  });
  useEffect(loadList, []);
  const loadPack = (id: number) => api<Pack>(`/api/review/packs/${id}`).then(setP, (e) => setMsg((e as Error).message));
  useEffect(() => {
    if (sel) void loadPack(sel);
  }, [sel]);
  useEffect(() => {
    if (p && has('l3.review.assign')) void api<{ empNo: string; name: string; positionName: string }[]>(`/api/review/assignees?period=${p.period}`).then(setPeople);
  }, [p?.period]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg('');
    try {
      await fn();
      setMsg(ok);
      loadList();
      if (sel) await loadPack(sel);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const post = <T,>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body: JSON.stringify(body) });
  const generate = () => act(async () => setSel((await post<{ id: number }>('/api/review/packs', { period })).id), `已生成 ${period} 复盘包`);
  const toAction = (i: number, s: Suggestion) =>
    act(async () => {
      const f = form[i] ?? { owner: s.ownerEmpNo ?? '', due: addDays(14) };
      await post('/api/review/actions', { packId: p!.id, title: s.title, detail: s.detail, sourceKind: s.kind, sourceRef: s.ref, ownerEmpNo: f.owner || s.ownerEmpNo, dueDate: f.due });
    }, '已转为行动项');
  const ownerSelect = (value: string, onChange: (v: string) => void) => (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">选择责任人</option>
      {people.map((x) => <option key={x.empNo} value={x.empNo}>{x.name} {x.empNo} · {x.positionName}</option>)}
    </select>
  );
  const taken = new Set(p?.actions.map((a) => a.title));
  const s = p?.snapshot;
  const editable = p?.status === 'draft';

  return (
    <div>
      <h2>月度复盘包</h2>
      <p className="muted">
        自动汇总目标达成、偏差与因子归因、异常 ASIN、战略假设检验、角色执行偏差、激励健康度和往期行动项；会上把信号转为行动项（指派责任人与截止日），写结论后发布，快照冻结。
        行动项在 <Link to="/review/actions">行动项</Link> 中跟踪，下次复盘验收。
      </p>
      <div className="form-row">
        {has('l3.review.manage') && (
          <>
            月份 <select value={period} onChange={(e) => setPeriod(e.target.value)}>{periods.map((x) => <option key={x}>{x}</option>)}</select>
            <button className="primary" onClick={generate}>生成 / 重新生成草稿</button>
          </>
        )}
        <span className="small muted">复盘包：</span>
        {list.map((x) => (
          <button key={x.id} className={sel === x.id ? 'primary' : ''} onClick={() => setSel(x.id)}>
            {x.period} <span className="small">{x.status === 'published' ? '已发布' : '草稿'} · 信号 {x.signals} · 行动 {x.actions}</span>
          </button>
        ))}
      </div>
      {msg && <p className="notice">{msg}</p>}
      {p && s && (
        <>
          <div className="card detail-card">
            <b>{p.period} 月度复盘</b> <span className={`badge ${p.status === 'published' ? 'confirmed' : 'computed'}`}>{p.status === 'published' ? '已发布 · 快照冻结' : '草稿'}</span>
            <span className="muted small"> 目标版本 {s.targetVersion ?? '—'}{s.intent ? ` · 年度主题：${s.intent.themes.join('；')}` : ''}</span>
            {p.summary && <p><b>结论：</b>{p.summary} <span className="muted small">（{p.publishedBy} {String(p.publishedAt).slice(0, 10)}）</span></p>}
          </div>

          <h3>① 目标达成</h3>
          <table className="compact">
            <thead><tr><th>组织</th><th className="num">销售额</th><th className="num">目标</th><th className="num">达成</th><th className="num">毛利</th><th className="num">毛利达成</th><th className="num">毛利率</th><th className="num">滚动 ROI</th></tr></thead>
            <tbody>
              {s.achievement.map((u) => (
                <tr key={u.unitCode}><td>{u.name}</td><td className="num">{money(u.sales)}</td><td className="num">{money(u.salesTarget)}</td><td className={`num ${u.salesAch != null && u.salesAch < 1 ? 'warn' : ''}`}>{pct(u.salesAch)}</td>
                  <td className="num">{money(u.gross)}</td><td className={`num ${u.grossAch != null && u.grossAch < 1 ? 'warn' : ''}`}>{pct(u.grossAch)}</td><td className="num">{pct(u.grossMargin)}</td><td className="num">{u.roiR3?.toFixed(2) ?? '—'}</td></tr>
              ))}
            </tbody>
          </table>

          <h3>② 偏差 Top 5 与因子归因 <span className="small muted">毛利偏差 = 量（销售额差 × 目标毛利率）+ 率（毛利率差 × 实际销售额）</span></h3>
          <table className="compact">
            <thead><tr><th>父 ASIN</th><th>主运营</th><th className="num">毛利 / 目标</th><th className="num">毛利偏差</th><th className="num">量</th><th className="num">率</th><th className="num">毛利率 实际 / 目标</th><th className="num">广告费 / 目标</th></tr></thead>
            <tbody>
              {s.variance.map((v) => (
                <tr key={v.parentAsin} className={v.grossGap < 0 ? 'warn' : ''}>
                  <td><code>{v.parentAsin}</code> {v.name}</td><td>{v.owner?.name ?? '—'}</td><td className="num">{money(v.gross)} / {money(v.grossTarget)}</td>
                  <td className="num"><b>{money(v.grossGap)}</b></td><td className="num">{money(v.volumeEffect)}</td><td className="num">{money(v.rateEffect)}</td>
                  <td className="num">{pct(v.actualMargin)} / {pct(v.targetMargin)}</td><td className="num">{money(v.adSpend)} / {money(v.adTarget)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="split">
            <div>
              <h3>③ 异常 ASIN</h3>
              {!s.anomalies.length && <p className="muted small">无。</p>}
              <ul className="small">{s.anomalies.map((a) => <li key={a.parentAsin}><code>{a.parentAsin}</code> {a.name}（{a.owner?.name ?? '—'}）：{a.reasons.join('；')}</li>)}</ul>
              <h3>④ 战略边界与假设检验</h3>
              <ul className="small">
                {s.bounds.map((b) => <li key={b.name}>{b.name} {pct(b.actual)}（上限 {pct(b.limit)}）{b.ok ? <span className="ok"> 在边界内</span> : <span className="warn"> 越界</span>}</li>)}
                {s.hypotheses.map((h) => <li key={h.code}>{h.code} {h.statement}：{pct(h.actual)} → <b className={h.verdict === '支持' ? 'ok' : 'warn'}>{h.verdict}</b></li>)}
              </ul>
              <h3>⑤ 角色执行偏差</h3>
              <ul className="small">{s.deviations.map((d, i) => <li key={i}><b>{d.kind}</b> · {d.name}（{d.role ?? '—'}）：{d.text}</li>)}</ul>
            </div>
            <div>
              <h3>⑥ 激励健康度</h3>
              {!s.incentive.available && <p className="muted small">{s.incentive.note}</p>}
              {s.incentive.available && (
                <>
                  <ul className="small">{s.incentive.costRate!.map((c) => <li key={c.scope}>{c.scope} 提成成本率 {pct(c.rate)}</li>)}</ul>
                  <ul className="small">{s.incentive.alerts!.map((a, i) => <li key={i} className={a.level === 'red' ? 'error' : 'warn'}>【{a.topic}】{a.text}</li>)}</ul>
                </>
              )}
              <h3>⑦ 往期行动项回顾</h3>
              {!s.actionsReview.length && <p className="muted small">没有待回顾的往期行动项。</p>}
              <ul className="small">{s.actionsReview.map((a) => <li key={a.id} className={a.overdue ? 'warn' : ''}>{a.title} · {a.ownerName} · 截止 {a.dueDate} · {a.statusLabel}{a.overdue ? '（逾期）' : ''}{a.result ? ` · 结果：${a.result}` : ''}</li>)}</ul>
            </div>
          </div>

          <h3>信号 → 行动项</h3>
          <table className="compact">
            <thead><tr><th>来源</th><th>信号</th><th>说明</th>{has('l3.review.assign') && <th>指派</th>}</tr></thead>
            <tbody>
              {s.suggestions.map((g, i) => {
                const f = form[i] ?? { owner: g.ownerEmpNo ?? '', due: addDays(14) };
                return (
                  <tr key={i}>
                    <td>{KIND[g.kind]}</td><td>{g.title}</td><td className="small wrap">{g.detail}</td>
                    {has('l3.review.assign') && (
                      <td>
                        {taken.has(g.title) ? <span className="ok small">已转为行动项</span> : (
                          <div className="form-row">
                            {ownerSelect(f.owner, (v) => setForm({ ...form, [i]: { ...f, owner: v } }))}
                            <input type="date" value={f.due} onChange={(e) => setForm({ ...form, [i]: { ...f, due: e.target.value } })} />
                            <button onClick={() => toAction(i, g)}>转为行动项</button>
                          </div>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {has('l3.review.assign') && (
            <div className="form-row">
              <input className="wide" placeholder="会上新增的行动项" value={manual.title} onChange={(e) => setManual({ ...manual, title: e.target.value })} />
              {ownerSelect(manual.owner, (v) => setManual({ ...manual, owner: v }))}
              <input type="date" value={manual.due} onChange={(e) => setManual({ ...manual, due: e.target.value })} />
              <button onClick={() => act(async () => { await post('/api/review/actions', { packId: p.id, title: manual.title, ownerEmpNo: manual.owner, dueDate: manual.due }); setManual({ title: '', owner: '', due: addDays(14) }); }, '已新增行动项')}>新增</button>
            </div>
          )}

          <h3>本次复盘的行动项（{p.actions.length}）</h3>
          <table className="compact">
            <thead><tr><th>行动项</th><th>责任人</th><th>截止</th><th>状态</th><th>结果</th></tr></thead>
            <tbody>
              {p.actions.map((a) => <tr key={a.id}><td><Link to={`/review/actions?id=${a.id}`}>{a.title}</Link></td><td>{a.ownerName}</td><td>{a.dueDate}</td><td>{STATUS[a.status]}</td><td className="small">{a.result ?? ''}</td></tr>)}
              {!p.actions.length && <tr><td colSpan={5} className="muted">还没有行动项。</td></tr>}
            </tbody>
          </table>

          {editable && has('l3.review.manage') && (
            <div className="form-row">
              <input className="wide" placeholder="复盘结论：本月主要问题与决定（发布后快照冻结）" value={summary} onChange={(e) => setSummary(e.target.value)} />
              <button className="primary" onClick={() => act(() => post(`/api/review/packs/${p.id}/publish`, { summary }), '已发布，快照冻结')}>发布复盘包</button>
            </div>
          )}
        </>
      )}
      {!list.length && <p className="muted">还没有复盘包。</p>}
    </div>
  );
}
