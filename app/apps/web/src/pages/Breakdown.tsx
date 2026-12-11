import { Fragment, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { qp, qpId } from '../lib/deeplink';
import { useSession } from '../lib/session';

interface Amounts { sales: number; gross: number; adSpend: number; units: number }
interface Confirmation { id: number; status: 'confirmed' | 'disputed' | 'answered'; note: string | null; reply: string | null; updatedAt: string }
interface Person {
  empNo: string | null; name: string; mine: boolean; totals: Amounts; confirmation: Confirmation | null;
  parents: { parentAsin: string; name: string; totals: Amounts; handover: boolean; partial: boolean; months: { period: string; salesShare: number; grossShare: number; handover: boolean; amounts: Amounts }[] }[];
}
interface Unit {
  unitCode: string; name: string; full: boolean; totals: Amounts | null; grossToSupport: number | null;
  byMonth: ({ period: string } & Amounts)[]; parents: ({ parentAsin: string; name: string } & Amounts)[]; people: Person[];
}
interface Data {
  version: string | null; versions: string[]; current: string | null; isCurrent: boolean; months: string[]; from: string; to: string;
  company: { name: string; totals: Amounts } | null; units: Unit[]; unmatched: { period: string; parentName: string; owner: string; amounts: Amounts }[];
  methods: Record<string, string>; notes: string[]; warnings: string[];
}
interface Plan {
  rows: { period: string; parentAsin: string; name: string; base: Amounts; next: Amounts }[];
  totals: Record<'sales' | 'gross' | 'adSpend', { base: number; next: number }>; historyWindow: string[]; notes: string[]; methodName: string;
}

const yuan = (x: number | null | undefined) => (x == null ? '—' : x.toLocaleString('zh-CN', { maximumFractionDigits: 0 }));
const pct = (x: number) => `${Math.round(x * 1000) / 10}%`;
const CONF: Record<string, [string, string]> = { confirmed: ['已确认', 'confirmed'], disputed: ['有异议 · 待答复', 'submitted'], answered: ['已答复 · 待重新确认', 'scheduled'] };
const MEASURES: ['sales' | 'gross' | 'adSpend', string][] = [['sales', '销售额'], ['gross', '毛利'], ['adSpend', '广告费']];

/** 目标分解：公司 → 事业部 → 负责人 → 父 ASIN × 月；事业部目标自上而下重新分解为新版本；负责人确认或提出异议。 */
export function Breakdown() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const [version, setVersion] = useState(qp('version') ?? '');
  const [range, setRange] = useState({ from: qp('from') ?? '', to: qp('to') ?? '' });
  const [d, setD] = useState<Data | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [note, setNote] = useState('');
  const [replies, setReplies] = useState<Record<number, string>>({});
  const focusDispute = qpId('dispute');
  // 分解表单
  const [alloc, setAlloc] = useState({ buUnit: '', method: 'current', historyMonths: 3, name: '', note: '' });
  const [amounts, setAmounts] = useState<Record<string, Partial<Record<'sales' | 'gross' | 'adSpend', string>>>>({});
  const [plan, setPlan] = useState<Plan | null>(null);

  const load = () => {
    const q = new URLSearchParams();
    if (version) q.set('version', version);
    if (range.from) q.set('from', range.from);
    if (range.to) q.set('to', range.to);
    void api<Data>(`/api/planning/breakdown?${q}`).then((x) => {
      setD(x);
      if (!version && x.version) setVersion(x.version);
    }, (e) => setMsg((e as Error).message));
  };
  useEffect(load, [version, range.from, range.to]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg('');
    try {
      await fn();
      setMsg(ok);
      load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const post = <T,>(path: string, body: unknown) => api<T>(path, { method: 'POST', body: JSON.stringify(body) });

  const manageUnits = (d?.units ?? []).filter((u) => u.full);
  const unit = manageUnits.find((u) => u.unitCode === alloc.buUnit);
  const allocBody = () => ({
    baseVersion: d!.version,
    buUnit: alloc.buUnit,
    method: alloc.method,
    historyMonths: alloc.historyMonths,
    months: (unit?.byMonth ?? []).map((m) => {
      const a = amounts[m.period] ?? {};
      const o: Record<string, unknown> = { period: m.period };
      for (const [k] of MEASURES) if (a[k] != null && a[k] !== '') o[k] = Number(a[k]);
      return o;
    }),
  });
  const pickUnit = (code: string) => {
    setAlloc({ ...alloc, buUnit: code });
    setPlan(null);
    const u = manageUnits.find((x) => x.unitCode === code);
    setAmounts(Object.fromEntries((u?.byMonth ?? []).map((m) => [m.period, { sales: String(m.sales), gross: String(m.gross), adSpend: String(m.adSpend) }])));
  };

  const mine = d?.units.flatMap((u) => u.people).find((p) => p.mine);
  return (
    <div>
      <h2>目标分解</h2>
      <p className="muted">
        年度目标（<Link to="/planning/targets">年度经营计划</Link>）按 公司 → 事业部 → 负责人 → 父 ASIN × 月 展开。负责人的目标由当月生效的业绩归属规则按日计算，与达成率分母同一口径，月内交接按日拆分。
        事业部目标可自上而下重新分解，发布为新的目标版本；负责人确认本人目标或提出异议。
      </p>
      {d && (
        <div className="form-row">
          版本 <select style={{ minWidth: 240 }} value={version} onChange={(e) => { setVersion(e.target.value); setPlan(null); }}>{d.versions.map((v) => <option key={v} value={v}>{v}{v === d.current ? '（当前生效）' : ''}</option>)}</select>
          从 <select value={range.from || d.from} onChange={(e) => setRange({ ...range, from: e.target.value })}>{d.months.map((m) => <option key={m}>{m}</option>)}</select>
          到 <select value={range.to || d.to} onChange={(e) => setRange({ ...range, to: e.target.value })}>{d.months.map((m) => <option key={m}>{m}</option>)}</select>
          {!d.isCurrent && <span className="small warn">非当前生效版本：达成率与提成仍按“{d.current}”计算，切换生效版本请在配置中心修改指标 SALES_ACH 的目标版本。</span>}
        </div>
      )}
      {msg && <p className="notice">{msg}</p>}
      {d?.warnings.map((w) => <p key={w} className="small warn">{w}</p>)}

      {mine && d?.version && (
        <div className="card detail-card">
          <b>我的目标（{d.version}，{d.from} ~ {d.to}）</b>：销售额 {yuan(mine.totals.sales)} · 运营毛利 {yuan(mine.totals.gross)} · 广告费 {yuan(mine.totals.adSpend)}
          {mine.confirmation && <span className={`badge ${CONF[mine.confirmation.status][1]}`} style={{ marginLeft: 8 }}>{CONF[mine.confirmation.status][0]}</span>}
          {mine.confirmation?.note && <p className="small">我的异议：{mine.confirmation.note}</p>}
          {mine.confirmation?.reply && <p className="small">答复：{mine.confirmation.reply}</p>}
          {(!mine.confirmation || mine.confirmation.status === 'answered') && (
            <div className="form-row">
              <button className="primary" onClick={() => act(() => post('/api/planning/breakdown/confirm', { version: d.version, action: 'confirm' }), '已确认本人目标')}>确认目标</button>
              <input className="wide" placeholder="异议原因与建议目标（提出异议时必填）" value={note} onChange={(e) => setNote(e.target.value)} />
              <button onClick={() => act(() => post('/api/planning/breakdown/confirm', { version: d.version, action: 'dispute', note }), '已提交异议，待管理者答复')}>提出异议</button>
            </div>
          )}
        </div>
      )}

      {d?.company && (
        <div className="stats">
          <div className="stat"><span>{d.company.name} 销售额目标</span><b>{yuan(d.company.totals.sales)}</b></div>
          <div className="stat"><span>毛利目标</span><b>{yuan(d.company.totals.gross)}</b></div>
          <div className="stat"><span>广告费预算</span><b>{yuan(d.company.totals.adSpend)}</b></div>
          <div className="stat"><span>销量</span><b>{yuan(d.company.totals.units)}</b></div>
        </div>
      )}

      {d?.units.map((u) => (
        <section key={u.unitCode}>
          <h3>{u.name} <span className="muted small">{u.unitCode}</span></h3>
          {u.full && u.totals && (
            <>
              <table className="compact">
                <thead><tr><th>月份</th><th className="num">销售额</th><th className="num">毛利</th><th className="num">广告费</th><th className="num">销量</th></tr></thead>
                <tbody>
                  {u.byMonth.map((m) => <tr key={m.period}><td>{m.period}</td><td className="num">{yuan(m.sales)}</td><td className="num">{yuan(m.gross)}</td><td className="num">{yuan(m.adSpend)}</td><td className="num">{yuan(m.units)}</td></tr>)}
                  <tr><td><b>合计</b></td><td className="num"><b>{yuan(u.totals.sales)}</b></td><td className="num"><b>{yuan(u.totals.gross)}</b></td><td className="num"><b>{yuan(u.totals.adSpend)}</b></td><td className="num"><b>{yuan(u.totals.units)}</b></td></tr>
                </tbody>
              </table>
              {!!u.grossToSupport && <p className="small muted">其中毛利 {yuan(u.grossToSupport)} 归属广告 / 计划等支持岗位（不计入运营负责人毛利目标）。</p>}
            </>
          )}
          <table className="compact clickable">
            <thead><tr><th>负责人</th><th className="num">销售额（考核份额）</th><th className="num">运营毛利</th><th className="num">广告费</th><th>父 ASIN</th><th>确认</th></tr></thead>
            <tbody>
              {u.people.map((p) => {
                const key = `${u.unitCode}|${p.empNo}`;
                const c = p.confirmation;
                return (
                  <Fragment key={key}>
                    <tr className={`${open === key ? 'selected' : ''} ${c?.id === focusDispute ? 'warn' : ''}`} onClick={() => setOpen(open === key ? null : key)}>
                      <td>{p.name} <span className="muted">{p.empNo}</span>{p.mine && <span className="badge role" style={{ marginLeft: 4 }}>我</span>}</td>
                      <td className="num">{yuan(p.totals.sales)}</td><td className="num">{yuan(p.totals.gross)}</td><td className="num">{yuan(p.totals.adSpend)}</td>
                      <td className="small">{p.parents.map((x) => x.name + (x.handover ? '（月内交接）' : x.partial ? '（协作份额）' : '')).join('、')}</td>
                      <td>{c ? <span className={`badge ${CONF[c.status][1]}`}>{CONF[c.status][0]}</span> : <span className="badge draft">待确认</span>}</td>
                    </tr>
                    {open === key && (
                      <tr>
                        <td colSpan={6}>
                          <table className="compact">
                            <thead><tr><th>父 ASIN</th><th>月份</th><th className="num">销售额份额</th><th className="num">毛利份额</th><th className="num">销售额</th><th className="num">运营毛利</th><th className="num">广告费</th><th className="num">销量</th></tr></thead>
                            <tbody>
                              {p.parents.flatMap((x) => x.months.map((m) => (
                                <tr key={`${x.parentAsin}|${m.period}`}>
                                  <td>{x.name} <span className="muted small">{x.parentAsin}</span></td><td>{m.period}{m.handover ? <span className="small warn"> 月内交接</span> : ''}</td>
                                  <td className="num">{pct(m.salesShare)}</td><td className="num">{pct(m.grossShare)}</td>
                                  <td className="num">{yuan(m.amounts.sales)}</td><td className="num">{yuan(m.amounts.gross)}</td><td className="num">{yuan(m.amounts.adSpend)}</td><td className="num">{yuan(m.amounts.units)}</td>
                                </tr>
                              )))}
                            </tbody>
                          </table>
                          {c?.note && <p className="small">异议：{c.note}</p>}
                          {c?.reply && <p className="small">答复：{c.reply}</p>}
                          {c?.status === 'disputed' && has('l3.planning.manage') && !p.mine && (
                            <div className="form-row" onClick={(e) => e.stopPropagation()}>
                              <input className="wide" placeholder="答复（是否调整目标及理由；如需调整请发布分解版本）" value={replies[c.id] ?? ''} onChange={(e) => setReplies({ ...replies, [c.id]: e.target.value })} />
                              <button className="primary" onClick={() => act(() => post(`/api/planning/breakdown/confirmations/${c.id}/reply`, { reply: replies[c.id] ?? '' }), `已答复 ${p.name} 的异议`)}>答复</button>
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              {!u.people.length && <tr><td colSpan={6} className="muted">该期间没有落到负责人的目标。</td></tr>}
            </tbody>
          </table>
        </section>
      ))}

      {!!d?.unmatched.length && (
        <>
          <h3>未匹配主数据的目标行</h3>
          <table className="compact"><tbody>{d.unmatched.map((r, i) => <tr key={i} className="warn"><td>{r.period}</td><td>{r.parentName}</td><td>{r.owner}</td><td className="num">{yuan(r.amounts.sales)}</td></tr>)}</tbody></table>
        </>
      )}

      {has('l3.planning.manage') && d?.version && manageUnits.length > 0 && (
        <section className="card detail-card">
          <b>自上而下分解事业部目标</b>
          <p className="small muted">以“{d.version}”为基准，修改事业部各月目标（留空的指标保持基准合计），按所选方法拆到父 ASIN（精确到分，合计不变），预览后发布为新版本；基准版本其余行原样保留。</p>
          <div className="form-row">
            事业部 <select value={alloc.buUnit} onChange={(e) => pickUnit(e.target.value)}><option value="">请选择</option>{manageUnits.map((u) => <option key={u.unitCode} value={u.unitCode}>{u.name}</option>)}</select>
            方法 <select value={alloc.method} onChange={(e) => { setAlloc({ ...alloc, method: e.target.value }); setPlan(null); }}>{Object.entries(d.methods).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            {alloc.method === 'history' && <>最近 <input className="narrow" type="number" min={1} max={12} value={alloc.historyMonths} onChange={(e) => setAlloc({ ...alloc, historyMonths: Number(e.target.value) })} /> 个月</>}
          </div>
          {unit && (
            <>
              <table className="compact">
                <thead><tr><th>月份</th>{MEASURES.map(([k, n]) => <th key={k} className="num">{n}</th>)}</tr></thead>
                <tbody>
                  {unit.byMonth.map((m) => (
                    <tr key={m.period}>
                      <td>{m.period}</td>
                      {MEASURES.map(([k]) => (
                        <td key={k} className="num"><input className="narrow" style={{ width: 120 }} value={amounts[m.period]?.[k] ?? ''} onChange={(e) => { setAmounts({ ...amounts, [m.period]: { ...amounts[m.period], [k]: e.target.value } }); setPlan(null); }} /></td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="form-row">
                <button onClick={() => act(async () => setPlan(await post<Plan>('/api/planning/breakdown/allocate', allocBody())), '已生成分解预览')}>预览分解</button>
              </div>
            </>
          )}
          {plan && (
            <>
              <p className="small">{plan.methodName}{plan.historyWindow.length ? `（历史窗口 ${plan.historyWindow.join('、')}）` : ''}：{MEASURES.map(([k, n]) => `${n} ${yuan(plan.totals[k].base)} → ${yuan(plan.totals[k].next)}`).join('；')}</p>
              {plan.notes.map((n) => <p key={n} className="small warn">{n}</p>)}
              <table className="compact">
                <thead><tr><th>月份</th><th>父 ASIN</th>{MEASURES.map(([k, n]) => <th key={k} className="num">{n}（基准 → 新）</th>)}<th className="num">销量</th></tr></thead>
                <tbody>
                  {plan.rows.map((r) => (
                    <tr key={`${r.period}|${r.parentAsin}`}>
                      <td>{r.period}</td><td>{r.name} <span className="muted small">{r.parentAsin}</span></td>
                      {MEASURES.map(([k]) => <td key={k} className={`num ${r.next[k] !== r.base[k] ? 'warn' : ''}`}>{yuan(r.base[k])} → {r.next[k].toLocaleString('zh-CN')}</td>)}
                      <td className="num">{yuan(r.base.units)} → {yuan(r.next.units)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="form-row">
                <input placeholder="新版本名称，如 2026 调整版（12 月）" className="wide" value={alloc.name} onChange={(e) => setAlloc({ ...alloc, name: e.target.value })} />
                <input placeholder="调整说明" className="wide" value={alloc.note} onChange={(e) => setAlloc({ ...alloc, note: e.target.value })} />
                <button className="primary" onClick={() => act(async () => { await post('/api/planning/breakdown/publish', { ...allocBody(), name: alloc.name, note: alloc.note }); setPlan(null); setVersion(alloc.name.trim()); }, `已发布新目标版本“${alloc.name.trim()}”`)}>发布为新版本</button>
              </div>
            </>
          )}
        </section>
      )}
      {d?.notes.map((n) => <p key={n} className="small muted">注：{n}</p>)}
    </div>
  );
}
