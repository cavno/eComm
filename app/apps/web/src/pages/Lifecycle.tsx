import { Fragment, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useSession } from '../lib/session';

type Lamp = 'r' | 'y' | 'g';
interface GearRow {
  parentAsin: string; name: string; buUnit: string | null; role: string | null; inLaunch: boolean; months: number; lastMonth: string; stale: boolean;
  gear: string | null; why: string[]; suggestedRole: string | null;
  alarms: { share: { lv: Lamp; ev: string } | null; illusion: { lv: Lamp; ev: string } };
  evidence: { marketGrowth: number | null; marketMode: string; nonbrandGrowth: number | null; nonbrandMode: string; shareSlope: number; streak: number; share: number | null };
  series: { month: string; market: number; own: number; share: number; brandShare: number | null }[];
}
interface Gears { period: string | null; periods: string[]; rules: { source: string } | null; rows: GearRow[]; missing: { parentAsin: string; name: string; reason: string }[]; warnings: string[] }

interface Verdict { status: string; verdict: string; suggestRole: string | null; notes: string[] }
interface Decision { id: number; gate: string; week: number; systemStatus: string; systemVerdict: string; decision: 'accept' | 'override'; outcome: string; suggestRole: string | null; note: string | null; decidedBy: string; decidedAt: string }
interface GateInfo { gate: string; name: string; week: number; due: boolean; system: Verdict; decision: Decision | null; history: Decision[]; cleared: boolean; signable: boolean }
interface Book { key: string; name: string; note?: string; burn?: number; cap?: number; pct: number | null; level: Lamp }
interface LaunchItem {
  id: number; parentAsin: string; parentName: string; buUnit: string | null; name: string; startDate: string; status: string; week: number; phase: { name: string; range: string };
  nextGate: { gate: string; due: boolean; signable: boolean; verdict: string; status: string } | null; books: Book[]; pace: { have: number; need: number; onTrack: boolean } | null;
}
interface Week {
  wk: number; weekStart: string; imported: boolean; adSpend: number; adClicks: number; adOrders: number; adSales: number; totalSales: number; units: number; sessions: number; reviews: number;
  acos: number | null; tacos: number | null; organic: number | null; cvr: number | null; adCvr: number | null; r2: number | null; clkSh: number | null; purSh: number | null;
}
type Params = Record<string, number | boolean | string | undefined>;
interface LaunchDetail extends LaunchItem {
  params: Params; createdBy: string; asOf: string; rules: { source: string };
  derived: { cpcMid: number; beCVR: number | null; beACOS: number | null; g2CVR: number | null; g1Floor: number; infoCap: number; organicNeed: number; ordersNeed: number; reviewCap: number; rankCap: number };
  weeks: Week[]; missingWeeks: number[]; books: Book[]; gates: GateInfo[]; g0: { text: string; done: boolean }[];
  pace: { wk: number; have: number; need: number; gap: number; rate: number; proj: number; onTrack: boolean } | null;
}

const pct = (x: number | null | undefined, d = 1) => (x == null ? '—' : `${(x * 100).toFixed(d)}%`);
const sgn = (x: number | null | undefined, d = 1) => (x == null ? '—' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}%`);
const money = (x: number | null | undefined) => (x == null ? '—' : x.toLocaleString('zh-CN', { maximumFractionDigits: 0 }));
const LAMP: Record<Lamp, string> = { r: 'rejected', y: 'submitted', g: 'confirmed' };
const LAMP_TEXT: Record<Lamp, string> = { r: '红灯', y: '黄灯', g: '绿灯' };
const GEAR_BADGE: Record<string, string> = { 退役收割: 'rejected', 防御战: 'submitted', 再加速: 'scheduled', 现金牛: 'confirmed' };
const GATE_BADGE: Record<string, string> = { pass: 'confirmed', full: 'confirmed', downgrade: 'scheduled', graduate: 'confirmed', fix: 'submitted', review: 'submitted', surgery: 'submitted', alert: 'submitted', exit: 'rejected', pending: 'draft', insufficient: 'draft' };
const OUTCOMES: Record<string, [string, string][]> = {
  G0: [['pass', '通过']],
  G1: [['pass', '通过'], ['fix', '需整改']],
  G2: [['full', '满配放量'], ['downgrade', '降档放量'], ['review', '两周复审'], ['surgery', '先手术后复审'], ['exit', '退出']],
  G3: [['graduate', '毕业'], ['alert', '依赖型警报']],
};
const STATUS: Record<string, string> = { active: '进行中', graduated: '已毕业', exited: '已退出', closed: '已关闭' };
const PARAM_FIELDS: [string, string, string][] = [
  ['price', '售价（元）', ''], ['cm', '单件广告前贡献（元）', ''], ['cpc_lo', 'CPC 下限', ''], ['cpc_hi', 'CPC 上限', ''],
  ['prior_cvr', '尽调假设 CVR', '小数，如 0.12'], ['nu', '收缩强度 ν', '点击当量'], ['p25', '评论目标（P25）', '条'], ['vine', 'Vine 件数', ''],
  ['review_rate', '自然留评率', '小数'], ['target_week', '评论目标周', ''], ['kws', '信息账：词数', ''], ['clicks_kw', '每词点击', ''],
  ['subsidy', '评论账：单件补贴（元）', ''], ['sub_weeks', '补贴周数', ''], ['rank_cap', '排名账上限（元）', ''],
];

function useHas() {
  const { user } = useSession();
  return (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
}

function Bar({ v, level }: { v: number | null; level: Lamp }) {
  const w = v == null ? 0 : Math.min(100, v * 100);
  const c = level === 'r' ? '#dc2626' : level === 'y' ? '#d97706' : '#16a34a';
  return (
    <span style={{ display: 'inline-block', width: 90, height: 8, background: '#e5e7eb', borderRadius: 4, verticalAlign: 'middle', marginRight: 6 }}>
      <span style={{ display: 'block', width: `${w}%`, height: 8, background: c, borderRadius: 4 }} />
    </span>
  );
}

/** 老品档位与警报（D5 A1 / A4）。 */
export function LifecycleGears() {
  const [period, setPeriod] = useState('');
  const [d, setD] = useState<Gears | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => { void api<Gears>(`/api/lifecycle/gears${period ? `?period=${period}` : ''}`).then(setD, (e) => setMsg((e as Error).message)); }, [period]);
  return (
    <div>
      <h2>老品档位与警报</h2>
      <p className="muted">
        判定树按优先级：<b>退役收割</b>（品类深度收缩且无份额进攻）→ <b>防御战</b>（份额连续下滑或斜率过陡）→ <b>再加速</b>（市场增长且份额有抬升证据）→ <b>现金牛</b>。
        档位映射为建议组合角色，进入<Link to="/strategy/portfolio">组合评审</Link>；阈值在<Link to="/platform/config?type=lifecycle_rules">配置治理</Link>中管理，登记在<Link to="/rules">假设参数表</Link>。
        数据来自导入中心「市场与品牌拆分（月）」。
      </p>
      {msg && <p className="notice">{msg}</p>}
      {d && (
        <>
          <div className="form-row">
            月份 <select value={d.period ?? ''} onChange={(e) => setPeriod(e.target.value)}>{d.periods.map((p) => <option key={p}>{p}</option>)}</select>
            {d.rules && <span className="small muted">规则 {d.rules.source}</span>}
          </div>
          {d.warnings.map((w) => <p key={w} className="notice">{w}</p>)}
          <table className="compact">
            <thead><tr><th>父 ASIN</th><th>现角色</th><th>档位</th><th>建议角色</th><th>份额</th><th>份额斜率 · 连降</th><th>市场增速</th><th>非品牌增速</th><th>份额警报</th><th>利润幻觉</th></tr></thead>
            <tbody>
              {d.rows.map((r) => (
                <Fragment key={r.parentAsin}>
                  <tr onClick={() => setOpen(open === r.parentAsin ? null : r.parentAsin)} style={{ cursor: 'pointer' }}>
                    <td className="small"><code>{r.parentAsin}</code> {r.name}<div className="muted">{r.buUnit}</div></td>
                    <td>{r.role ? <span className="badge role">{r.role}</span> : '—'}</td>
                    <td>{r.gear ? <span className={`badge ${GEAR_BADGE[r.gear]}`}>{r.gear}</span> : '—'}</td>
                    <td>{r.suggestedRole ? <b className={r.role && r.suggestedRole !== r.role ? 'warn' : ''}>{r.suggestedRole}</b> : '—'}{r.role && r.suggestedRole && r.suggestedRole !== r.role && <div className="small muted">与现角色不一致</div>}</td>
                    <td>{pct(r.evidence.share, 2)}</td>
                    <td className="small">{r.evidence.shareSlope >= 0 ? '+' : ''}{r.evidence.shareSlope.toFixed(3)} pp/月 · {r.evidence.streak} 月</td>
                    <td className="small">{sgn(r.evidence.marketGrowth)}{r.evidence.marketMode === 'momentum' && <div className="muted">动量口径</div>}</td>
                    <td className="small">{sgn(r.evidence.nonbrandGrowth)}{r.evidence.nonbrandMode === 'momentum' && <div className="muted">动量口径</div>}</td>
                    <td>{r.alarms.share ? <span className={`badge ${LAMP[r.alarms.share.lv]}`}>{LAMP_TEXT[r.alarms.share.lv]}</span> : '—'}</td>
                    <td><span className={`badge ${LAMP[r.alarms.illusion.lv]}`}>{LAMP_TEXT[r.alarms.illusion.lv]}</span></td>
                  </tr>
                  {open === r.parentAsin && (
                    <tr><td colSpan={10}>
                      <ul className="small" style={{ margin: '4px 0' }}>
                        {r.why.map((w) => <li key={w}>{w}</li>)}
                        {r.alarms.share && <li>份额警报：{r.alarms.share.ev}</li>}
                        <li>利润幻觉：{r.alarms.illusion.ev}</li>
                      </ul>
                      <table className="compact small"><thead><tr><th>月份</th>{r.series.map((s) => <th key={s.month}>{s.month.slice(2)}</th>)}</tr></thead>
                        <tbody>
                          <tr><td>市场购买量</td>{r.series.map((s) => <td key={s.month}>{money(s.market)}</td>)}</tr>
                          <tr><td>份额</td>{r.series.map((s) => <td key={s.month}>{pct(s.share, 2)}</td>)}</tr>
                          <tr><td>品牌词占比</td>{r.series.map((s) => <td key={s.month}>{pct(s.brandShare, 0)}</td>)}</tr>
                        </tbody>
                      </table>
                    </td></tr>
                  )}
                </Fragment>
              ))}
              {!d.rows.length && <tr><td colSpan={10} className="muted">没有可判定的父 ASIN。</td></tr>}
            </tbody>
          </table>
          {d.missing.length > 0 && <p className="small muted">未判定：{d.missing.map((m) => `${m.name}（${m.reason}）`).join('、')}</p>}
        </>
      )}
    </div>
  );
}

function ParamForm({ value, onChange }: { value: Params; onChange: (p: Params) => void }) {
  return (
    <div className="form-grid">
      {PARAM_FIELDS.map(([k, label, hint]) => (
        <label key={k}>{label}<input type="number" step="any" value={value[k] as number ?? ''} placeholder={hint} onChange={(e) => onChange({ ...value, [k]: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>
      ))}
      <label><input type="checkbox" checked={!!value.struct_adv} onChange={(e) => onChange({ ...value, struct_adv: e.target.checked })} /> 判决书声明结构性 CVR 优势</label>
      <label><input type="checkbox" checked={!!value.surgery} onChange={(e) => onChange({ ...value, surgery: e.target.checked })} /> 详情页手术已做过一轮</label>
      <label style={{ gridColumn: '1 / -1' }}>差异化主张<input value={(value.claim as string) ?? ''} onChange={(e) => onChange({ ...value, claim: e.target.value })} /></label>
    </div>
  );
}

/** 新品发射列表（D5 L0–L6）。 */
export function LifecycleLaunches() {
  const has = useHas();
  const nav = useNavigate();
  const [d, setD] = useState<{ asOf: string; launches: LaunchItem[] } | null>(null);
  const [parents, setParents] = useState<{ asin: string; name: string }[]>([]);
  const [form, setForm] = useState<{ parentAsin: string; startDate: string; name: string; params: Params } | null>(null);
  const [msg, setMsg] = useState('');
  const load = () => void api<{ asOf: string; launches: LaunchItem[] }>('/api/lifecycle/launches').then(setD, (e) => setMsg((e as Error).message));
  useEffect(() => {
    load();
    void api<{ asin: string; name: string }[]>('/api/mdm/parent-asins').then(setParents, () => undefined);
  }, []);
  const create = async () => {
    setMsg('');
    try {
      const r = await api<{ id: number }>('/api/lifecycle/launches', { method: 'POST', body: JSON.stringify(form) });
      nav(`/lifecycle/launches/${r.id}`);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  return (
    <div>
      <h2>新品发射与阶段门</h2>
      <p className="muted">
        判决书参数推出作战阈值（平衡 CVR / ACOS、G2 生死线、三本账上限）；作战周报的广告列按周汇总<Link to="/ads/daily">广告日报</Link>，总销售额 / 会话 / 评论 / SQP 份额经导入中心「新品作战周报」导入。
        阶段门 G0（发射前清单）→ G1（第 2 周转化底线）→ G2（第 8 周收缩 CVR × R2 四象限）→ G3（第 12 周起 TACOS 拐点），由经理签字；退出 / 毕业进入<Link to="/strategy/portfolio">组合评审</Link>建议角色。
      </p>
      {msg && <p className="notice">{msg}</p>}
      {has('l2.lifecycle.manage') && !form && <p><button onClick={() => setForm({ parentAsin: '', startDate: '', name: '', params: { nu: 200, review_rate: 0.03, target_week: 12, sub_weeks: 6, vine: 20, struct_adv: false, surgery: false } })}>新建发射项目</button></p>}
      {form && (
        <div className="card" style={{ marginBottom: 16 }}>
          <h3>新建发射项目（判决书）</h3>
          <div className="form-row">
            父 ASIN <select value={form.parentAsin} onChange={(e) => setForm({ ...form, parentAsin: e.target.value })}><option value="">选择</option>{parents.map((p) => <option key={p.asin} value={p.asin}>{p.asin} {p.name}</option>)}</select>
            发射日 <input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} />
            名称 <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="缺省为「品名 发射」" />
          </div>
          <ParamForm value={form.params} onChange={(params) => setForm({ ...form, params })} />
          <p><button className="primary" onClick={() => void create()}>创建</button> <button onClick={() => setForm(null)}>取消</button></p>
        </div>
      )}
      {d && (
        <table className="compact">
          <thead><tr><th>项目</th><th>父 ASIN</th><th>发射日</th><th>状态</th><th>周 · 阶段</th><th>下一道门</th><th>三本账（信息 / 评论 / 排名）</th><th>评论配速</th></tr></thead>
          <tbody>
            {d.launches.map((l) => (
              <tr key={l.id}>
                <td><Link to={`/lifecycle/launches/${l.id}`}>{l.name}</Link></td>
                <td className="small"><code>{l.parentAsin}</code> {l.parentName}</td>
                <td>{l.startDate}</td>
                <td><span className={`badge ${l.status === 'active' ? 'active' : l.status === 'exited' ? 'rejected' : 'confirmed'}`}>{STATUS[l.status]}</span></td>
                <td>第 {l.week} 周 · {l.phase.name}</td>
                <td className="small">{l.nextGate ? <><b>{l.nextGate.gate}</b> <span className={`badge ${GATE_BADGE[l.nextGate.status] ?? 'draft'}`}>{l.nextGate.verdict}</span>{l.nextGate.signable && <div className="warn">待签字</div>}</> : '全部放行'}</td>
                <td className="small">{l.books.map((b) => <div key={b.key}><Bar v={b.pct} level={b.level} />{b.name} {pct(b.pct, 0)}</div>)}</td>
                <td className="small">{l.pace ? `${l.pace.have} / ${Math.round(l.pace.need)} 条${l.pace.onTrack ? '' : '（落后）'}` : '—'}</td>
              </tr>
            ))}
            {!d.launches.length && <tr><td colSpan={8} className="muted">没有发射项目。</td></tr>}
          </tbody>
        </table>
      )}
      {d && <p className="small muted">数据截至 {d.asOf}（广告日报最新数据日）。只统计完整的 7 天周。</p>}
    </div>
  );
}

/** 单个发射项目：阈值、阶段门、三本账、作战周报。 */
export function LifecycleLaunch() {
  const { id } = useParams();
  const has = useHas();
  const [d, setD] = useState<LaunchDetail | null>(null);
  const [msg, setMsg] = useState('');
  const [sign, setSign] = useState<{ gate: string; decision: 'accept' | 'override'; outcome: string; note: string; a: boolean; b: boolean } | null>(null);
  const [edit, setEdit] = useState<{ params: Params; reason: string } | null>(null);
  const load = () => void api<LaunchDetail>(`/api/lifecycle/launches/${id}`).then(setD, (e) => setMsg((e as Error).message));
  useEffect(load, [id]);
  const run = async (fn: () => Promise<LaunchDetail>, ok: string) => {
    setMsg('');
    try {
      setD(await fn());
      setMsg(ok);
      setSign(null);
      setEdit(null);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  if (!d) return <div>{msg ? <p className="notice">{msg}</p> : '加载中…'}</div>;
  const active = d.status === 'active';
  const g0Signed = d.gates[0].history.length > 0;
  const g2Signed = d.gates[2].history.length > 0;
  const doSign = () =>
    run(
      () => api<LaunchDetail>(`/api/lifecycle/launches/${id}/gates/${sign!.gate}`, { method: 'POST', body: JSON.stringify({ decision: sign!.decision, outcome: sign!.outcome || undefined, note: sign!.note || undefined, discipline: { a: sign!.a, b: sign!.b } }) }),
      `${sign!.gate} 已签字`,
    );
  return (
    <div>
      <p className="small"><Link to="/lifecycle/launches">← 新品发射</Link></p>
      <h2>{d.name} <span className={`badge ${d.status === 'active' ? 'active' : d.status === 'exited' ? 'rejected' : 'confirmed'}`}>{STATUS[d.status]}</span></h2>
      <p className="muted"><code>{d.parentAsin}</code> {d.parentName} · {d.buUnit} · 发射日 {d.startDate} · 第 {d.week} 周 {d.phase.name}（{d.phase.range}）· 数据截至 {d.asOf} · 规则 {d.rules.source}</p>
      {d.params.claim && <p className="small">差异化主张：{d.params.claim as string}</p>}
      {msg && <p className="notice">{msg}</p>}
      <div className="stats">
        <div className="stat"><span>平衡 CVR（CPC 中值 ÷ 单件贡献）</span><b>{pct(d.derived.beCVR)}</b></div>
        <div className="stat"><span>G2 生死线</span><b>{pct(d.derived.g2CVR)}</b></div>
        <div className="stat"><span>平衡 ACOS</span><b>{pct(d.derived.beACOS)}</b></div>
        <div className="stat"><span>G1 转化底线（会话 CVR）</span><b>{pct(d.derived.g1Floor)}</b></div>
        <div className="stat"><span>评论 {d.pace ? `${d.pace.have} / ${Math.round(d.pace.need)}` : '—'}</span><b className={d.pace && !d.pace.onTrack ? 'warn' : ''}>{d.pace ? (d.pace.onTrack ? '按配速' : '落后') : '—'}</b><span className="small">{d.pace ? `近 3 周 ${d.pace.rate} 条/周，第 ${d.params.target_week} 周预计 ${Math.round(d.pace.proj)} 条（目标 ${d.params.p25}）` : ''}</span></div>
      </div>

      <h3>阶段门</h3>
      <div className="cards">
        {d.gates.map((g) => (
          <div key={g.gate} className="card detail-card" style={{ borderColor: g.signable ? 'var(--accent)' : undefined }}>
            <b>{g.gate} {g.name}</b> <span className="small muted">{g.week ? `第 ${g.week} 周` : '发射前'}</span>
            <div style={{ margin: '6px 0' }}><span className={`badge ${GATE_BADGE[g.system.status] ?? 'draft'}`}>{g.system.verdict}</span>{g.system.suggestRole && <span className="small"> → 建议角色 <b>{g.system.suggestRole}</b></span>}</div>
            <ol className="small">{g.system.notes.map((n) => <li key={n}>{n}</li>)}</ol>
            {g.history.map((h) => (
              <p key={h.id} className="small">✍ {h.decidedBy} {h.decidedAt.slice(0, 10)}：{h.decision === 'override' ? '改判' : '采纳'}「{OUTCOMES[g.gate].find(([k]) => k === h.outcome)?.[1] ?? h.outcome}」（第 {h.week} 周，系统：{h.systemVerdict}）{h.note && ` · ${h.note}`}</p>
            ))}
            {g.signable && has('l2.lifecycle.decide') && !sign && <button className="primary sign-gate" onClick={() => setSign({ gate: g.gate, decision: 'accept', outcome: '', note: '', a: false, b: false })}>签字</button>}
            {sign?.gate === g.gate && (
              <div className="small">
                <label><input type="radio" checked={sign.decision === 'accept'} onChange={() => setSign({ ...sign, decision: 'accept' })} /> 采纳系统判决</label>{' '}
                {g.gate !== 'G0' && <label><input type="radio" checked={sign.decision === 'override'} onChange={() => setSign({ ...sign, decision: 'override' })} /> 改判</label>}
                {sign.decision === 'override' && <select value={sign.outcome} onChange={(e) => setSign({ ...sign, outcome: e.target.value })}><option value="">结论</option>{OUTCOMES[g.gate].filter(([k]) => k !== g.system.status).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>}
                {g.gate === 'G1' && (
                  <div>
                    <label><input type="checkbox" checked={sign.a} onChange={(e) => setSign({ ...sign, a: e.target.checked })} /> 前 14 天词级 CVR 是噪音，未据此决策</label><br />
                    <label><input type="checkbox" checked={sign.b} onChange={(e) => setSign({ ...sign, b: e.target.checked })} /> 预写否定词表第 1 天已挂上</label>
                  </div>
                )}
                <div><input placeholder={sign.decision === 'override' ? '改判理由（必填）' : '备注'} value={sign.note} onChange={(e) => setSign({ ...sign, note: e.target.value })} style={{ width: '100%' }} /></div>
                <button className="primary" onClick={() => void doSign()}>确认签字</button> <button onClick={() => setSign(null)}>取消</button>
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="split">
        <div>
          <h3>新品三本账</h3>
          <table className="compact">
            <thead><tr><th>账本</th><th>已燃烧</th><th>上限</th><th>进度</th></tr></thead>
            <tbody>{d.books.map((b) => (
              <tr key={b.key}><td>{b.name}<div className="small muted">{b.note}</div></td><td>{money(b.burn)}</td><td>{money(b.cap)}</td><td><Bar v={b.pct} level={b.level} />{pct(b.pct, 0)}</td></tr>
            ))}</tbody>
          </table>
          <p className="small muted">信息账上限 = 词数 {String(d.params.kws)} × 每词点击 {String(d.params.clicks_kw)} × CPC 中值 {d.derived.cpcMid}；评论账上限 = ⌈(P25 {String(d.params.p25)} − Vine {String(d.params.vine)}) ÷ 留评率⌉ {d.derived.ordersNeed} 单 × 补贴 {String(d.params.subsidy)}。</p>
        </div>
        <div>
          <h3>G0 发射前清单</h3>
          <ul className="small" style={{ listStyle: 'none', paddingLeft: 0 }}>
            {d.g0.map((x, i) => (
              <li key={x.text}>
                <label><input type="checkbox" checked={x.done} disabled={!active || g0Signed || !has('l2.lifecycle.manage')}
                  onChange={() => void run(() => api<LaunchDetail>(`/api/lifecycle/launches/${id}/checks`, { method: 'PUT', body: JSON.stringify({ checks: d.g0.map((y, j) => (j === i ? !y.done : y.done)) }) }), '清单已更新')} /> {x.text}</label>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <h3>作战周报</h3>
      {d.missingWeeks.length > 0 && <p className="notice">第 {d.missingWeeks.join('、')} 周未导入周报（总销售额 / 会话 / 评论 / 份额），只有广告列。</p>}
      <table className="compact">
        <thead><tr><th>周</th><th>起始</th><th>广告花费</th><th>点击</th><th>广告 CVR</th><th>ACOS</th><th>总销售额</th><th>TACOS</th><th>自然占比</th><th>会话 CVR</th><th>累计评论</th><th>点击 / 购买份额</th><th>R2</th></tr></thead>
        <tbody>{d.weeks.map((w) => (
          <tr key={w.wk} className={w.wk === 2 || w.wk === 8 || w.wk === 12 ? 'hl' : ''}>
            <td>W{w.wk}</td><td className="small">{w.weekStart}</td><td>{money(w.adSpend)}</td><td>{w.adClicks}</td><td>{pct(w.adCvr)}</td><td>{pct(w.acos)}</td>
            <td>{w.imported ? money(w.totalSales) : '—'}</td><td>{pct(w.tacos)}</td><td>{pct(w.organic)}</td><td>{pct(w.cvr)}</td><td>{w.imported ? w.reviews : '—'}</td>
            <td className="small">{w.clkSh == null ? '—' : `${w.clkSh}% / ${w.purSh}%`}</td><td>{w.r2 == null ? '—' : w.r2.toFixed(2)}</td>
          </tr>
        ))}</tbody>
      </table>

      <h3>判决书参数</h3>
      {!edit && (
        <>
          <table className="compact small"><tbody>
            {PARAM_FIELDS.map(([k, label]) => <tr key={k}><td>{label}</td><td>{String(d.params[k] ?? '—')}</td></tr>)}
            <tr><td>结构性 CVR 优势声明</td><td>{d.params.struct_adv ? '是' : '否'}</td></tr>
            <tr><td>详情页手术已做过一轮</td><td>{d.params.surgery ? '是' : '否'}</td></tr>
          </tbody></table>
          {active && has('l2.lifecycle.manage') && (g2Signed ? <p className="small muted">G2 已签字，判决书参数冻结（生死线是预注册的）。</p> : <button onClick={() => setEdit({ params: { ...d.params }, reason: '' })}>修改参数</button>)}
        </>
      )}
      {edit && (
        <div className="card">
          <ParamForm value={edit.params} onChange={(params) => setEdit({ ...edit, params })} />
          <p><input placeholder="修改原因（必填，进审计）" value={edit.reason} onChange={(e) => setEdit({ ...edit, reason: e.target.value })} style={{ width: 360 }} /></p>
          <button className="primary" onClick={() => void run(() => api<LaunchDetail>(`/api/lifecycle/launches/${id}`, { method: 'PUT', body: JSON.stringify(edit) }), '参数已更新')}>保存</button> <button onClick={() => setEdit(null)}>取消</button>
        </div>
      )}
    </div>
  );
}
