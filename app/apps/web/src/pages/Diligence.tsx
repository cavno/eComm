import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getToken } from '../lib/api';
import { qpId } from '../lib/deeplink';

type Dim = 'demand' | 'struct' | 'econ' | 'diff' | 'timing';
const DIMS: [Dim, string, string][] = [
  ['demand', '需求', '市场多大、往哪走'],
  ['struct', '结构', '钱被谁赚走、壁垒多厚'],
  ['econ', '经济', '进去一单能赚多少'],
  ['diff', '差异化', '什么没被满足'],
  ['timing', '时机', '什么时候进'],
];
interface Census { kw: string; ads: number; brands: number; revMed: number; revP25: number; pLo?: number | null; pHi?: number | null; vid?: number; aplus?: number }
interface Aba { term: string; sfr: number; cs: number; vs: number; source?: string; reportDate?: string | null; ours?: string[] }
interface Inputs {
  demand: { sales360: number; g360: number; g90: number; priceAvg: number | null; products: number | null; newShare: number | null; badgeSum: number | null; targetMonthly: number };
  seedTerms: string[];
  abaManual: Aba[];
  census: Census[];
  econ: { price: number; cogs: number; freight: number; commPct: number; fba: number; other: number; cpcLo: number; cpcHi: number; cvr: number; structAdv: boolean };
  diff: { claim: string; rating: number; arch: boolean; modGap: boolean; visual: boolean };
  timing: { peakMonth: number; launchMonth: number; rampWeeks: number; certWeeks: number; gated: boolean; storageRisk: 'low' | 'mid' | 'high' };
}
interface Result {
  total: number; verdict: 'go' | 'cond' | 'off' | 'hold'; verdictName: string; vetoes: Dim[]; reasons: string[]; scores: Record<Dim, number>; prescriptions: string[];
  dims: {
    demand: { score: number; veto: boolean; notes: string[]; ratio: number | null; nicheMonthly: number };
    struct: { score: number; veto: boolean; notes: string[]; revP25: number | null; revMed: number | null; csAvg: number | null };
    econ: { score: number; veto: boolean; notes: string[]; cm: number; cmPct: number; cac: number | null; ratio: number | null; beCVR: number | null; beCPC: number; cpc: number };
    diff: { score: number; veto: boolean; notes: string[] };
    timing: { score: number; veto: boolean; defer: boolean; notes: string[]; slack: number };
  };
  sensitivity: { cpcs: number[]; cvrs: number[]; cells: { cac: number; ratio: number }[][] } | null;
}
interface Summary {
  id: number; code: string; name: string; category: string; marketplace: string; currency: string; buUnit: string; buName: string; ownerEmpNo: string; ownerName: string;
  status: string; statusName: string; total: number | null; verdict: string | null; verdictName: string | null; vetoes: Dim[]; scores: Record<Dim, number> | null;
  cacRatio: number | null; revP25: number | null; frozen: boolean; decision: string | null; decisionName: string | null; overridden: boolean; decidedName: string | null; decidedAt: string | null;
  slotQuarter: string | null; launchId: number | null; parentAsin: string | null; updatedAt: string;
}
interface Slots { quarter: string; quota: number | null; used: number; left: number | null }
interface Detail extends Summary {
  inputs: Inputs; aba: Aba[]; missingTerms: string[]; result: Result; scorecard: string; frozenOn: string | null; posture: string | null; postureRestrictive: boolean; fx: number | null;
  slots: Slots; suggestedDecision: string; suggestedDecisionName: string; needsDirector: string[]; submittedBy: string | null; submittedAt: string | null; decisionNote: string | null;
  outcome: null | { launchId: number; visible: false } | { launchId: number; visible: true; name: string; status: string; week: number; phase: string; items: { key: string; name: string; assumed: number | null; actual: number | null; gap: number | null; better: string }[]; g2: { outcome: string } | null; g3: { outcome: string } | null };
  can: { edit: boolean; submit: boolean; reopen: boolean; abandon: boolean; decide: boolean; decideBlock: string | null; launch: boolean };
}
interface Options {
  today: string; quarter: string; me: { empNo: string; name: string } | null; canManage: boolean; canDecide: boolean;
  units: { code: string; name: string }[]; categories: string[]; postures: Record<string, string>; slots: (Slots & { unit: string; name: string })[]; scorecard: string; statuses: Record<string, string>; sites: string[];
}
interface Ref {
  found: boolean; reason?: string; basis?: string; periods?: string[]; adWindow?: string | null; currency?: string; fx?: number | null;
  econ?: { price: number | null; cogs: number | null; freight: number | null; fba: number | null; other: number | null; commPct: number | null; cpc: number | null; cvr: number | null };
  grossMargin?: number | null; adRatio?: number | null;
}

const pct = (x: number | null | undefined, d = 0) => (x == null || !Number.isFinite(x) ? '—' : `${(x * 100).toFixed(d)}%`);
const n0 = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? '—' : Math.round(x).toLocaleString('zh-CN'));
const money = (x: number | null | undefined, cur = 'USD') => (x == null || !Number.isFinite(x) ? '—' : `${cur === 'USD' ? '$' : `${cur} `}${x.toFixed(2)}`);
const BADGE: Record<string, string> = { draft: 'draft', submitted: 'submitted', approved: 'approved', rejected: 'rejected', deferred: 'pending', launched: 'confirmed', abandoned: 'cancelled' };
const VCLS: Record<string, string> = { go: 'confirmed', cond: 'approved', off: 'rejected', hold: 'pending' };
const scoreCls = (s: number, veto?: boolean) => (veto ? 'rejected' : s >= 75 ? 'confirmed' : s >= 60 ? 'pending' : 'rejected');

// ───────── 编辑表单（百分比字段以 % 录入）─────────
type Form = Record<string, string | boolean>;
const lines = (s: string) => s.split(/\n+/).map((x) => x.trim()).filter(Boolean);
const cells = (l: string) => l.split(/[,，\t]+/).map((x) => x.trim());
const num = (s: unknown) => (s === '' || s == null ? null : Number(String(s).replace(/[^0-9.-]/g, '')));
const toPct = (s: unknown) => { const v = num(s); return v == null ? null : v / 100; };
const fromPct = (v: number | null | undefined) => (v == null ? '' : String(Math.round(v * 10000) / 100));
const str = (v: number | null | undefined) => (v == null ? '' : String(v));

function formOf(h: { name: string; category: string; buUnit: string; marketplace: string }, I: Inputs): Form {
  return {
    name: h.name, category: h.category, buUnit: h.buUnit, marketplace: h.marketplace,
    sales360: str(I.demand.sales360), g360: fromPct(I.demand.g360), g90: fromPct(I.demand.g90), priceAvg: str(I.demand.priceAvg), products: str(I.demand.products),
    newShare: fromPct(I.demand.newShare), badgeSum: str(I.demand.badgeSum), targetMonthly: str(I.demand.targetMonthly),
    seedTerms: I.seedTerms.join('\n'),
    abaManual: I.abaManual.map((r) => `${r.term}, ${r.sfr}, ${fromPct(r.cs)}, ${fromPct(r.vs)}`).join('\n'),
    census: I.census.map((r) => [r.kw, r.ads, r.brands, r.revMed, r.revP25, r.pLo ?? '', r.pHi ?? '', fromPct(r.vid ?? 0), fromPct(r.aplus ?? 0)].join(', ')).join('\n'),
    price: str(I.econ.price), cogs: str(I.econ.cogs), freight: str(I.econ.freight), commPct: fromPct(I.econ.commPct), fba: str(I.econ.fba), other: str(I.econ.other),
    cpcLo: str(I.econ.cpcLo), cpcHi: str(I.econ.cpcHi), cvr: fromPct(I.econ.cvr), structAdv: I.econ.structAdv,
    claim: I.diff.claim, rating: str(I.diff.rating), arch: I.diff.arch, modGap: I.diff.modGap, visual: I.diff.visual,
    peakMonth: str(I.timing.peakMonth), launchMonth: str(I.timing.launchMonth), rampWeeks: str(I.timing.rampWeeks), certWeeks: str(I.timing.certWeeks), gated: I.timing.gated, storageRisk: I.timing.storageRisk,
  };
}
function inputsOf(f: Form): Inputs {
  const n = (k: string) => num(f[k]) ?? 0;
  return {
    demand: { sales360: n('sales360'), g360: toPct(f.g360) ?? 0, g90: toPct(f.g90) ?? 0, priceAvg: num(f.priceAvg), products: num(f.products), newShare: toPct(f.newShare), badgeSum: num(f.badgeSum), targetMonthly: n('targetMonthly') },
    seedTerms: lines(String(f.seedTerms)),
    abaManual: lines(String(f.abaManual)).map(cells).filter((p) => p.length >= 3).map((p) => ({ term: p[0], sfr: num(p[1]) ?? 0, cs: toPct(p[2]) ?? 0, vs: toPct(p[3]) ?? 0 })),
    census: lines(String(f.census)).map(cells).filter((p) => p.length >= 5).map((p) => ({ kw: p[0], ads: num(p[1]) ?? 0, brands: num(p[2]) ?? 0, revMed: num(p[3]) ?? 0, revP25: num(p[4]) ?? 0, pLo: num(p[5]), pHi: num(p[6]), vid: toPct(p[7]) ?? 0, aplus: toPct(p[8]) ?? 0 })),
    econ: { price: n('price'), cogs: n('cogs'), freight: n('freight'), commPct: toPct(f.commPct) ?? 0, fba: n('fba'), other: n('other'), cpcLo: n('cpcLo'), cpcHi: n('cpcHi'), cvr: toPct(f.cvr) ?? 0, structAdv: !!f.structAdv },
    diff: { claim: String(f.claim), rating: n('rating') || 3, arch: !!f.arch, modGap: !!f.modGap, visual: !!f.visual },
    timing: { peakMonth: n('peakMonth') || 12, launchMonth: n('launchMonth') || 1, rampWeeks: n('rampWeeks') || 10, certWeeks: n('certWeeks'), gated: !!f.gated, storageRisk: (f.storageRisk as 'low') || 'low' },
  };
}
const BLANK: Inputs = {
  demand: { sales360: 0, g360: 0, g90: 0, priceAvg: null, products: null, newShare: null, badgeSum: null, targetMonthly: 0 },
  seedTerms: [], abaManual: [], census: [],
  econ: { price: 0, cogs: 0, freight: 0, commPct: 0.15, fba: 0, other: 0, cpcLo: 0, cpcHi: 0, cvr: 0.1, structAdv: false },
  diff: { claim: '', rating: 3, arch: false, modGap: false, visual: false },
  timing: { peakMonth: 12, launchMonth: 1, rampWeeks: 10, certWeeks: 0, gated: false, storageRisk: 'low' },
};

/** 五维雷达（SVG）。 */
function Radar({ scores, vetoes }: { scores: Record<Dim, number>; vetoes: Dim[] }) {
  const R = 66, C = 110;
  const pt = (i: number, v: number) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
    return [C + (R * v * Math.cos(a)) / 100, C + (R * v * Math.sin(a)) / 100];
  };
  const poly = DIMS.map(([k], i) => pt(i, scores[k]).join(',')).join(' ');
  return (
    <svg width={220} height={200} viewBox="0 10 220 200" role="img" aria-label="五维得分">
      {[25, 50, 75, 100].map((g) => <polygon key={g} points={DIMS.map((_, i) => pt(i, g).join(',')).join(' ')} fill="none" stroke="#e5e7eb" />)}
      <polygon points={poly} fill="rgba(63,126,107,.22)" stroke="#3F7E6B" />
      {DIMS.map(([k, name], i) => {
        const [x, y] = pt(i, 118);
        const [px, py] = pt(i, scores[k]);
        return (
          <g key={k}>
            <circle cx={px} cy={py} r={3.5} fill={vetoes.includes(k) ? '#BC4B33' : '#3F7E6B'} />
            <text x={x} y={y} fontSize={11} textAnchor="middle" dominantBaseline="middle">{name} {scores[k]}</text>
          </g>
        );
      })}
    </svg>
  );
}

function VerdictCard({ r, title }: { r: Result; title: string }) {
  return (
    <div className="card detail-card">
      <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
        <Radar scores={r.scores} vetoes={r.vetoes} />
        <div style={{ flex: 1, minWidth: 200 }}>
          <div className="small muted">{title}</div>
          <div style={{ fontSize: 30, fontWeight: 600 }}>{r.total}<span className="small muted"> / 100</span> <span className={`badge ${VCLS[r.verdict]}`}>{r.verdictName}</span></div>
          {r.vetoes.length > 0 && <div>{r.vetoes.map((k) => <span key={k} className="badge rejected" style={{ marginRight: 4 }}>硬否决 · {DIMS.find((d) => d[0] === k)![1]}</span>)}</div>}
          {r.reasons.map((x) => <div key={x} className="small">{x}</div>)}
          <div className="small muted" style={{ marginTop: 6 }}>{r.prescriptions.join('；')}</div>
        </div>
      </div>
    </div>
  );
}

function DimNotes({ r }: { r: Result }) {
  const E = r.dims.econ;
  return (
    <>
      {DIMS.map(([k, name, q]) => (
        <details key={k} open={k === 'econ' || r.dims[k].veto}>
          <summary><b>{name}</b> <span className="muted small">{q}</span> <span className={`badge ${scoreCls(r.scores[k], r.dims[k].veto)}`}>{r.dims[k].veto ? '否决 · ' : ''}{r.scores[k]}</span></summary>
          {k === 'econ' && (
            <dl className="kv small" style={{ gridTemplateColumns: 'max-content 1fr max-content 1fr' }}>
              <dt>贡献毛利 / 件</dt><dd><b>{money(E.cm)}</b>（售价的 {pct(E.cmPct)}）</dd>
              <dt>CAC = CPC ÷ CVR</dt><dd><b>{money(E.cac)}</b>（CPC {money(E.cpc)}）</dd>
              <dt>CAC ÷ 贡献毛利</dt><dd className={E.ratio != null && E.ratio > 0.7 ? 'warn' : ''}><b>{pct(E.ratio)}</b>（红线 70%）</dd>
              <dt>平衡 CVR · CPC</dt><dd>{pct(E.beCVR, 1)} · {money(E.beCPC)}</dd>
            </dl>
          )}
          {k === 'econ' && r.sensitivity && (
            <table className="compact small">
              <thead><tr><th>CAC 敏感度</th>{r.sensitivity.cvrs.map((c) => <th key={c} className="num">CVR {pct(c, 1)}</th>)}</tr></thead>
              <tbody>{r.sensitivity.cpcs.map((cpc, i) => (
                <tr key={i}><td>{['低竞价', '中位竞价', '高竞价'][i]} {money(cpc)}</td>{r.sensitivity!.cells[i].map((c, j) => <td key={j} className={`num ${c.ratio > 0.7 ? 'warn' : ''}`}>{money(c.cac)} · {pct(c.ratio)}</td>)}</tr>
              ))}</tbody>
            </table>
          )}
          <ul className="small">{r.dims[k].notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </details>
      ))}
    </>
  );
}

/** D1 市场尽调与立项：原「市场尽调记分卡台」S1–S6 + 尽调档案、立项评审、开发名额与发射项目联动。 */
export function Diligence() {
  const [opt, setOpt] = useState<Options | null>(null);
  const [rows, setRows] = useState<Summary[]>([]);
  const [filter, setFilter] = useState({ status: '', category: '', bu: '' });
  const [sel, setSel] = useState<number | null>(qpId('id'));
  const [d, setD] = useState<Detail | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [editId, setEditId] = useState<number | null>(null);
  const [preview, setPreview] = useState<{ result: Result; aba: Aba[]; missingTerms: string[]; posture: string | null } | null>(null);
  const [ref, setRef] = useState<Ref | null>(null);
  const [refParent, setRefParent] = useState('');
  const [note, setNote] = useState('');
  const [launch, setLaunch] = useState({ parentAsin: '', startDate: '', vine: '30', review_rate: '2', kws: '30', clicks_kw: '30', subsidy: '0', sub_weeks: '6', rank_cap: '0' });
  const [msg, setMsg] = useState('');

  const loadList = () => {
    const q = new URLSearchParams(Object.entries(filter).filter(([, v]) => v));
    void api<Summary[]>(`/api/diligence/dossiers?${q}`).then(setRows, (e) => setMsg((e as Error).message));
  };
  const loadDetail = (id: number | null = sel) => {
    if (id) void api<Detail>(`/api/diligence/dossiers/${id}`).then(setD, (e) => setMsg((e as Error).message));
    else setD(null);
  };
  useEffect(() => void api<Options>('/api/diligence/options').then(setOpt, (e) => setMsg((e as Error).message)), []);
  useEffect(loadList, [filter]);
  useEffect(() => loadDetail(), [sel]);

  const run = async (path: string, body: unknown, ok: string, method = 'POST') => {
    setMsg('');
    try {
      const r = await api<Detail>(path, { method, body: JSON.stringify(body) });
      setMsg(ok);
      setD(r);
      setSel(r.id);
      setNote('');
      loadList();
      void api<Options>('/api/diligence/options').then(setOpt);
      return r;
    } catch (e) {
      setMsg((e as Error).message);
      return null;
    }
  };
  const startNew = () => {
    setEditId(null);
    setPreview(null);
    setRef(null);
    setForm(formOf({ name: '', category: opt?.categories[0] ?? '', buUnit: opt?.units[0]?.code ?? '', marketplace: 'US' }, BLANK));
  };
  const startEdit = (x: Detail) => {
    setEditId(x.id);
    setPreview(null);
    setRef(null);
    setForm(formOf(x, x.inputs));
  };
  const head = (f: Form) => ({ name: f.name, category: f.category, buUnit: f.buUnit, marketplace: f.marketplace });
  const save = async () => {
    if (!form) return;
    const body = { ...head(form), inputs: inputsOf(form) };
    const r = editId ? await run(`/api/diligence/dossiers/${editId}`, body, '已保存', 'PUT') : await run('/api/diligence/dossiers', body, '已新建档案');
    if (r) setForm(null);
  };
  const doPreview = async () => {
    if (!form) return;
    try {
      setPreview(await api('/api/diligence/preview', { method: 'POST', body: JSON.stringify({ inputs: inputsOf(form), marketplace: form.marketplace, category: form.category }) }));
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const loadRef = async () => {
    if (!form) return;
    const q = new URLSearchParams({ marketplace: String(form.marketplace) });
    if (refParent) q.set('parent', refParent.trim());
    else q.set('category', String(form.category));
    try {
      setRef(await api<Ref>(`/api/diligence/reference?${q}`));
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const applyRef = () => {
    if (!form || !ref?.econ) return;
    const e = ref.econ;
    const up: Form = { ...form };
    const set = (k: string, v: number | null, asPct = false) => { if (v != null) up[k] = asPct ? fromPct(v) : String(v); };
    set('cogs', e.cogs); set('freight', e.freight); set('fba', e.fba); set('other', e.other); set('commPct', e.commPct, true); set('cvr', e.cvr, true);
    if (e.cpc != null) { up.cpcLo = String(Math.round(e.cpc * 0.85 * 100) / 100); up.cpcHi = String(Math.round(e.cpc * 1.15 * 100) / 100); }
    if (!num(form.price) && e.price != null) up.price = String(e.price);
    setForm(up);
    setMsg('已按参照带入 COGS、头程、FBA 费、其他、佣金率、CPC 区间（±15%）与 CVR；售价与差异化请按新品定义复核');
  };
  const download = async () => {
    const q = new URLSearchParams(Object.entries(filter).filter(([, v]) => v));
    const res = await fetch(`/api/diligence/dossiers.xlsx?${q}`, { headers: { Authorization: `Bearer ${getToken()}` } });
    if (!res.ok) return setMsg('导出失败');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await res.blob());
    a.download = `尽调横评-${opt?.today ?? ''}.xlsx`;
    a.click();
  };

  const f = (k: string) => ({ value: String(form?.[k] ?? ''), onChange: (e: { target: { value: string } }) => setForm({ ...form!, [k]: e.target.value }) });
  const ck = (k: string) => ({ checked: !!form?.[k], onChange: (e: { target: { checked: boolean } }) => setForm({ ...form!, [k]: e.target.checked }) });
  const cur = form ? ({ US: 'USD', CA: 'CAD', MX: 'MXN', UK: 'GBP', JP: 'JPY', AU: 'AUD' } as Record<string, string>)[String(form.marketplace)] ?? 'EUR' : 'USD';

  return (
    <div>
      <h2>市场尽调与立项</h2>
      <p className="muted">
        进入一个品类前的五问尽调：需求（市场多大往哪走）· 结构（钱被谁赚走、壁垒多厚）· 经济（一单能赚多少）· 差异化（什么没被满足）· 时机（什么时候进），
        加权合成后按否决线出判决。记分卡阈值在<Link to="/platform/config?type=diligence_scorecard">配置治理</Link>中按版本管理（当前 {opt?.scorecard ?? '…'}），关键参数登记在<Link to="/rules">假设参数表</Link>。
        核心词的 ABA 前三点击份额从<Link to="/platform/ingest">导入中心</Link>「ABA 热门搜索词」自动取最近一期；经济参数可按同品类在售产品带出。
        提交后快照冻结，由数据范围覆盖目标事业部的运营经理 / 总监评审（本人不能评审），对照战略意图的品类姿态与事业部季度开发名额；立项后一键生成<Link to="/lifecycle/launches">新品发射项目</Link>。
      </p>
      {msg && <p className="notice">{msg}</p>}
      {opt && (
        <div className="stats">
          {opt.slots.map((s) => (
            <div key={s.unit} className={`stat ${s.left != null && s.left <= 0 ? 'warn' : ''}`}><span>{s.name} · {s.quarter} 开发名额</span><b>{s.used} / {s.quota ?? '不限'}</b><span className="small">已立项（含已发射）/ 资源额度</span></div>
          ))}
          <div className="stat"><span>待评审 · 已立项待发射</span><b>{rows.filter((r) => r.status === 'submitted').length} · {rows.filter((r) => r.status === 'approved').length}</b></div>
        </div>
      )}
      <div className="form-row">
        {opt?.canManage && <button className="primary" onClick={startNew}>新建尽调档案</button>}
        状态 <select value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
          <option value="">全部</option>{Object.entries(opt?.statuses ?? {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        品类 <select value={filter.category} onChange={(e) => setFilter({ ...filter, category: e.target.value })}>
          <option value="">全部</option>{opt?.categories.map((c) => <option key={c}>{c}</option>)}
        </select>
        事业部 <select value={filter.bu} onChange={(e) => setFilter({ ...filter, bu: e.target.value })}>
          <option value="">全部</option>{opt?.units.map((u) => <option key={u.code} value={u.code}>{u.name}</option>)}
        </select>
        <button onClick={() => void download()}>导出横评 XLSX</button>
      </div>

      {form && opt && (
        <div className="card detail-card">
          <b>{editId ? '修改尽调档案' : '新建尽调档案'}</b>
          <div className="form-grid">
            <label>利基名称<input {...f('name')} /></label>
            <label>品类<select {...f('category')}>{opt.categories.map((c) => <option key={c}>{c}</option>)}</select></label>
            <label>目标事业部<select {...f('buUnit')}>{opt.units.map((u) => <option key={u.code} value={u.code}>{u.name}</option>)}</select></label>
            <label>站点<select {...f('marketplace')}>{opt.sites.map((s) => <option key={s}>{s}</option>)}</select></label>
          </div>
          {opt.postures[String(form.category)] && <p className="small">战略意图中“{String(form.category)}”的品类姿态：<b>{opt.postures[String(form.category)]}</b></p>}

          <h4>① 需求 · 商机探测器</h4>
          <div className="form-grid">
            <label>利基 360 天销量（件）<input {...f('sales360')} /></label>
            <label>搜索量同比 · 360 天（%）<input {...f('g360')} /></label>
            <label>搜索量同比 · 90 天（%）<input {...f('g90')} /></label>
            <label>利基平均售价<input {...f('priceAvg')} /></label>
            <label>利基商品数<input {...f('products')} /></label>
            <label>新品销量份额（%）<input {...f('newShare')} /></label>
            <label>售出徽章对账（前 20 ASIN 月销下限合计）<input {...f('badgeSum')} /></label>
            <label>我的目标月销（件）<input {...f('targetMonthly')} /></label>
          </div>

          <h4>② 结构 · ABA 与首页普查</h4>
          <div className="form-grid">
            <label>核心词（一行一个，按词自动取 ABA）<textarea rows={4} {...f('seedTerms')} /></label>
            <label>ABA 手工粘贴（导入中心没有的词）：关键词, SFR, 前三点击份额%, 前三转化份额%<textarea rows={4} {...f('abaManual')} /></label>
          </div>
          <label className="small">首页普查（每词一行）：关键词, 广告位数, 品牌数, 评论中位数, 评论 25 分位, 最低价, 最高价, 视频覆盖%, A+ 覆盖%
            <textarea rows={4} style={{ width: '100%' }} {...f('census')} /></label>

          <h4>③ 经济 · CAC 平衡测算（{cur}）</h4>
          <div className="form-row small">
            参照：
            <input style={{ width: 200 }} placeholder="父 ASIN（留空 = 同品类）" value={refParent} onChange={(e) => setRefParent(e.target.value)} />
            <button onClick={() => void loadRef()}>查询在售产品单件经济</button>
            {ref?.found && <button onClick={applyRef}>带入</button>}
          </div>
          {ref && (ref.found ? (
            <p className="small muted">
              {ref.basis} · 结算月 {ref.periods?.join('、')}{ref.adWindow ? ` · 广告 ${ref.adWindow}` : ''} · 汇率 {ref.fx ?? '—'}：
              售价 {money(ref.econ?.price, ref.currency)}，COGS {money(ref.econ?.cogs, ref.currency)}，头程 {money(ref.econ?.freight, ref.currency)}，FBA {money(ref.econ?.fba, ref.currency)}，
              其他 {money(ref.econ?.other, ref.currency)}，佣金 {pct(ref.econ?.commPct, 1)}，CPC {money(ref.econ?.cpc, ref.currency)}，广告 CVR {pct(ref.econ?.cvr, 1)}；毛利率 {pct(ref.grossMargin, 1)}，广告占比 {pct(ref.adRatio, 1)}
            </p>
          ) : <p className="small warn">{ref.reason}</p>)}
          <div className="form-grid">
            <label>计划售价<input {...f('price')} /></label>
            <label>产品成本 COGS<input {...f('cogs')} /></label>
            <label>头程运费 / 件<input {...f('freight')} /></label>
            <label>平台佣金（%）<input {...f('commPct')} /></label>
            <label>FBA 配送费 / 件<input {...f('fba')} /></label>
            <label>其他 / 件（包装、退货摊销）<input {...f('other')} /></label>
            <label>建议竞价 · 低<input {...f('cpcLo')} /></label>
            <label>建议竞价 · 高<input {...f('cpcHi')} /></label>
            <label>预期 CVR（%）<input {...f('cvr')} /></label>
          </div>
          <label className="small"><input type="checkbox" {...ck('structAdv')} /> 声明结构性 CVR 优势（专利外观 / 独有功能 / 认证壁垒）——同时计入差异化，且须在上架 8 周内被 SQP R2 证实</label>

          <h4>④ 差异化 · 评论考古 + 修饰词投票</h4>
          <div className="form-row"><input className="wide" style={{ width: '100%' }} placeholder="一句话差异化主张（写不出 = 否决）" {...f('claim')} /></div>
          <div className="form-row small">
            主张强度（1–5）<input className="narrow" {...f('rating')} />
            <label><input type="checkbox" {...ck('arch')} /> 已完成评论考古（1–3 星聚类）</label>
            <label><input type="checkbox" {...ck('modGap')} /> 发现修饰词空档（ABA 词表验证）</label>
            <label><input type="checkbox" {...ck('visual')} /> 差异可被主图视觉传达</label>
          </div>

          <h4>⑤ 时机 · 季节曲线倒推上架死线</h4>
          <div className="form-grid">
            <label>目标旺季月份<input {...f('peakMonth')} /></label>
            <label>计划上架月份<input {...f('launchMonth')} /></label>
            <label>评论爬坡周数<input {...f('rampWeeks')} /></label>
            <label>认证周期周数（玩具 CPC 等）<input {...f('certWeeks')} /></label>
            <label>旺季仓储限额风险<select {...f('storageRisk')}><option value="low">低</option><option value="mid">中</option><option value="high">高</option></select></label>
          </div>
          <label className="small"><input type="checkbox" {...ck('gated')} /> 类目 gating（审核周数按记分卡）</label>

          <div className="form-row">
            <button onClick={() => void doPreview()}>试算判决</button>
            <button className="primary" onClick={() => void save()}>保存草稿</button>
            <button onClick={() => { setForm(null); setEditId(null); setPreview(null); }}>取消</button>
          </div>
          {preview && (
            <>
              <VerdictCard r={preview.result} title="试算（未保存）" />
              {preview.missingTerms.length > 0 && <p className="small warn">这些核心词在导入中心没有 ABA 数据：{preview.missingTerms.join('、')}（导入「ABA 热门搜索词」或手工粘贴）</p>}
              <DimNotes r={preview.result} />
            </>
          )}
        </div>
      )}

      <div className="split">
        <div className="table-wrap">
          <table className="compact clickable">
            <thead><tr><th>状态</th><th>利基</th><th className="num">总分</th><th>判决</th>{DIMS.map(([k, n]) => <th key={k} className="num">{n}</th>)}<th className="num">CAC / 毛利</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={sel === r.id ? 'selected' : ''} onClick={() => setSel(r.id)}>
                  <td><span className={`badge ${BADGE[r.status]}`}>{r.statusName}</span></td>
                  <td className="small"><b>{r.name}</b><div className="muted">{r.code} · {r.category} · {r.buName} · {r.ownerName}</div></td>
                  <td className="num"><b>{r.total ?? '—'}</b>{!r.frozen && <div className="small muted">实时</div>}</td>
                  <td>{r.verdict && <span className={`badge ${VCLS[r.verdict]}`}>{r.verdictName}</span>}{r.decisionName && <div className="small muted">{r.decisionName}{r.overridden ? '（改判）' : ''}</div>}</td>
                  {DIMS.map(([k]) => <td key={k} className={`num ${r.scores && r.scores[k] < 60 ? 'warn' : ''}`}>{r.vetoes.includes(k) ? <b>否</b> : r.scores?.[k] ?? '—'}</td>)}
                  <td className={`num ${r.cacRatio != null && r.cacRatio > 0.7 ? 'warn' : ''}`}>{pct(r.cacRatio)}</td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={10} className="muted">没有尽调档案。</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="panel">
          {!d && <p className="muted">点击左侧档案查看判决、评审与发射联动。</p>}
          {d && (
            <>
              <h3>{d.name} <span className={`badge ${BADGE[d.status]}`}>{d.statusName}</span></h3>
              <dl className="kv small" style={{ gridTemplateColumns: 'max-content 1fr max-content 1fr' }}>
                <dt>编码</dt><dd><code>{d.code}</code></dd><dt>负责人</dt><dd>{d.ownerName}</dd>
                <dt>品类 · 站点</dt><dd>{d.category} · {d.marketplace}（{d.currency}）</dd><dt>目标事业部</dt><dd>{d.buName}</dd>
                <dt>品类姿态</dt><dd className={d.postureRestrictive ? 'warn' : ''}>{d.posture ?? '战略意图未设置'}</dd>
                <dt>{d.slots.quarter} 开发名额</dt><dd className={d.slots.left != null && d.slots.left <= 0 ? 'warn' : ''}>{d.slots.used} / {d.slots.quota ?? '不限'}</dd>
                <dt>记分卡</dt><dd>{d.scorecard}{d.frozenOn ? ` · ${d.frozenOn} 冻结` : ' · 实时'}</dd><dt>汇率</dt><dd>{d.fx ?? '缺汇率'}</dd>
              </dl>
              <VerdictCard r={d.result} title={d.frozen ? `提交时快照（${d.frozenOn}）` : '按当前数据实时计算'} />

              {d.aba.length > 0 && (
                <table className="compact small">
                  <thead><tr><th>核心词</th><th className="num">SFR</th><th className="num">前三点击</th><th className="num">前三转化</th><th>来源</th></tr></thead>
                  <tbody>{d.aba.map((r) => (
                    <tr key={r.term}>
                      <td>{r.term}{r.ours?.length ? <span className="badge role" style={{ marginLeft: 4 }}>我方占位</span> : null}</td>
                      <td className="num">{n0(r.sfr)}</td>
                      <td className={`num ${r.cs > 0.7 ? 'warn' : ''}`}>{pct(r.cs)}</td>
                      <td className={`num ${r.vs > r.cs * 1.25 && r.vs > 0.3 ? 'warn' : ''}`}>{pct(r.vs)}</td>
                      <td className="muted">{r.source === 'aba' ? `ABA ${r.reportDate}` : '手工'}</td>
                    </tr>
                  ))}</tbody>
                </table>
              )}
              {d.missingTerms.length > 0 && <p className="small warn">没有 ABA 数据的核心词：{d.missingTerms.join('、')}</p>}
              <DimNotes r={d.result} />

              {d.decisionName && (
                <p className="small"><b>评审</b>：{d.decisionName}{d.overridden ? '（改判）' : ''} · {d.decidedName} · {d.decidedAt ? new Date(d.decidedAt).toLocaleDateString('zh-CN') : ''}{d.slotQuarter ? ` · 占用 ${d.slotQuarter} 名额` : ''}{d.decisionNote ? ` · ${d.decisionNote}` : ''}</p>
              )}
              <div className="form-row">
                {d.can.edit && <button onClick={() => startEdit(d)}>修改</button>}
                {d.can.submit && <button className="primary" onClick={() => void run(`/api/diligence/dossiers/${d.id}/submit`, {}, '已提交立项评审')}>提交立项评审</button>}
                {d.can.reopen && <button onClick={() => void run(`/api/diligence/dossiers/${d.id}/reopen`, {}, '已重新打开为草稿')}>重新打开</button>}
                {d.can.abandon && <button onClick={() => { const reason = window.prompt('放弃原因'); if (reason) void run(`/api/diligence/dossiers/${d.id}/abandon`, { reason }, '已放弃'); }}>放弃</button>}
              </div>

              {d.status === 'submitted' && (d.can.decide ? (
                <div>
                  <p className="small">系统建议：<b>{d.suggestedDecisionName}</b>。结论不同即为改判，须写理由。{d.needsDirector.length > 0 && <span className="warn"> 需总监特批：{d.needsDirector.join('；')}</span>}</p>
                  <div className="form-row">
                    <input className="wide" style={{ width: 240 }} placeholder="评审意见（驳回 / 推迟 / 改判 / 特批必填）" value={note} onChange={(e) => setNote(e.target.value)} />
                    <button className="primary" onClick={() => void run(`/api/diligence/dossiers/${d.id}/decide`, { decision: 'approve', note }, '已批准立项')}>批准立项</button>
                    <button onClick={() => void run(`/api/diligence/dossiers/${d.id}/decide`, { decision: 'defer', note }, '已推迟')}>推迟到下一季</button>
                    <button onClick={() => void run(`/api/diligence/dossiers/${d.id}/decide`, { decision: 'reject', note }, '已驳回')}>驳回</button>
                  </div>
                </div>
              ) : <p className="small muted">待评审{d.can.decideBlock ? `：${d.can.decideBlock}` : ''}</p>)}

              {d.can.launch && (
                <div>
                  <p className="small"><b>生成新品发射项目</b>：售价、贡献毛利、CPC 区间按汇率 {d.fx ?? '—'} 折人民币，先验 CVR {pct(d.inputs.econ.cvr, 1)}、入场评论目标 P25 {n0(d.result.dims.struct.revP25)}、结构性优势与差异化主张直接带入；父 ASIN 需先在<Link to="/mdm/products">产品主数据</Link>登记。以下为发射假设：</p>
                  <div className="form-grid">
                    <label>父 ASIN<input value={launch.parentAsin} onChange={(e) => setLaunch({ ...launch, parentAsin: e.target.value })} /></label>
                    <label>发射日期<input type="date" value={launch.startDate} onChange={(e) => setLaunch({ ...launch, startDate: e.target.value })} /></label>
                    <label>Vine 预期到评<input value={launch.vine} onChange={(e) => setLaunch({ ...launch, vine: e.target.value })} /></label>
                    <label>评论率（%）<input value={launch.review_rate} onChange={(e) => setLaunch({ ...launch, review_rate: e.target.value })} /></label>
                    <label>待验证词数<input value={launch.kws} onChange={(e) => setLaunch({ ...launch, kws: e.target.value })} /></label>
                    <label>每词所需点击<input value={launch.clicks_kw} onChange={(e) => setLaunch({ ...launch, clicks_kw: e.target.value })} /></label>
                    <label>单均补贴（元）<input value={launch.subsidy} onChange={(e) => setLaunch({ ...launch, subsidy: e.target.value })} /></label>
                    <label>补贴运行周数<input value={launch.sub_weeks} onChange={(e) => setLaunch({ ...launch, sub_weeks: e.target.value })} /></label>
                    <label>排名账上限（元）<input value={launch.rank_cap} onChange={(e) => setLaunch({ ...launch, rank_cap: e.target.value })} /></label>
                  </div>
                  <button className="primary" onClick={() => void run(`/api/diligence/dossiers/${d.id}/launch`, {
                    parentAsin: launch.parentAsin, startDate: launch.startDate,
                    params: { vine: Number(launch.vine), review_rate: Number(launch.review_rate) / 100, kws: Number(launch.kws), clicks_kw: Number(launch.clicks_kw), subsidy: Number(launch.subsidy), sub_weeks: Number(launch.sub_weeks), rank_cap: Number(launch.rank_cap) },
                  }, '已生成新品发射项目')}>生成发射项目</button>
                </div>
              )}

              {d.outcome && (d.outcome.visible ? (
                <div>
                  <p className="small"><b>尽调假设 vs 实际</b>：<Link to={`/lifecycle/launches/${d.outcome.launchId}`}>{d.outcome.name}</Link> · 第 {d.outcome.week} 周 {d.outcome.phase}{d.outcome.g2 ? ` · G2 ${d.outcome.g2.outcome}` : ''}{d.outcome.g3 ? ` · G3 ${d.outcome.g3.outcome}` : ''}</p>
                  <table className="compact small">
                    <thead><tr><th>指标</th><th className="num">尽调假设</th><th className="num">实际</th><th className="num">偏差</th></tr></thead>
                    <tbody>{d.outcome.items.map((x) => {
                      const isPct = x.key.includes('cvr');
                      const bad = x.gap != null && (x.better === 'lower' ? x.gap > 0.2 : x.gap < -0.2);
                      return <tr key={x.key}><td>{x.name}</td><td className="num">{isPct ? pct(x.assumed, 1) : n0(x.assumed)}</td><td className="num">{isPct ? pct(x.actual, 1) : x.key === 'cpc' ? x.actual?.toFixed(2) ?? '—' : n0(x.actual)}</td><td className={`num ${bad ? 'warn' : ''}`}>{pct(x.gap)}</td></tr>;
                    })}</tbody>
                  </table>
                </div>
              ) : <p className="small muted">已生成发射项目 #{d.outcome.launchId}（不在你的数据范围内）</p>)}
            </>
          )}
        </div>
      </div>
      <details className="small muted" style={{ marginTop: 12 }}>
        <summary>数据诚实条款（引用前必读）</summary>
        商机探测器的利基边界是亚马逊的聚类而非你的产品定义，先做售出徽章对账再引用销量；ABA 份额只覆盖前三名，长尾竞争者不可见；SFR 是排名不是绝对量，只能纵向比较不能换算规模；
        “售出 X+”是区间下限；一切 BSR 换算销量都是第三方曲线拟合。进场前用 ABA 看全市场，进场后才有 SQP 看“你对市场”——两套情报系统的交接点是上架日。
      </details>
    </div>
  );
}
