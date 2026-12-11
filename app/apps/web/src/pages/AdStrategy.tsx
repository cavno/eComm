import { Fragment, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { qp } from '../lib/deeplink';
import { useSession } from '../lib/session';

interface Pack { name: string; window_days: number; min_clicks: number; cadence_days: number; step: number; confidence_clicks: number; multiplier: [number, number] }
interface Params {
  packs: Record<string, Pack>; role_pack: Record<string, string>; iid: { exclude_recent_days: number; price_change: number }; promo_periods: { name: string; from: string; to: string }[];
  breaker: { min_clicks: number; cvr_ratio: number }; target_acos: { elasticity: number; anchors: Record<string, number> }; book_ratios: Record<string, Record<string, number>>; book_deviation: number;
}
interface PackRow { parentAsin: string; name: string; category: string | null; role: string | null; pack: string; packName: string; margin: number | null; band: { lo: number; hi: number; target: number } | null; books: Record<string, number> | null; budget: number | null }
interface Packs { asOf: string; source: string; marginPeriod: string | null; params: Params; cabins: Record<string, string>; rows: PackRow[] }
interface Stage { stage: string; level: 'ok' | 'warn' | 'bad'; text: string }
interface Diag {
  subjectKey: string; campaign: string; msku: string; cabin: string | null; parentAsin: string; parentName: string; role: string | null; packName: string; window: { from: string; to: string };
  clicks: number; orders: number; spend: number; cvr: number | null; parentCvr: number | null; cpc: number | null; acos: number | null; targetAcos: number | null; breakEvenAcos: number | null;
  status: string; statusName: string; stages: Stage[]; action: string | null; multiplier: number | null; newCpc: number | null; lastOptimization: { asOf: string; action: string; status: string } | null;
}
interface Diagnosis { asOf: string; source: string; dataTo: string; marginPeriod: string | null; rows: Diag[]; counts: Record<string, number> }
interface BookRow { parentAsin: string; name: string; role: string | null; budget: number | null; spend: number; launch: boolean; books: { book: string; ratio: number | null; quota: number | null; spend: number; share: number | null }[]; unclassified: number; campaigns: { campaign: string; cabin: string | null; book: string | null; spend: number }[]; alerts: string[] }
interface Books { period: string; periods: string[]; source: string; cabins: Record<string, string>; cabinBook: Record<string, string>; rows: BookRow[] }
interface Opt { id: number; campaign: string; msku: string; asOf: string; pack: string; verdict: string; action: string; multiplier: number | null; cpcBefore: number | null; cpcAfter: number | null; status: string; note: string | null; decidedBy: string; decidedAt: string }

const pct = (x: number | null | undefined, d = 1) => (x == null ? '—' : `${(x * 100).toFixed(d)}%`);
const n2 = (x: number | null | undefined) => (x == null ? '—' : x.toFixed(2));
const money = (x: number | null | undefined) => (x == null ? '—' : x.toLocaleString('zh-CN', { maximumFractionDigits: 0 }));
const ST: Record<string, string> = { iid_fail: 'rejected', insufficient: 'draft', breaker: 'rejected', wait: 'submitted', no_target: 'draft', adjust: 'scheduled', hold: 'confirmed' };
const LV: Record<string, string> = { ok: 'ok', warn: 'muted', bad: 'warn' };

/** 广告策略包、诊断与三本账（D4）。 */
export function AdStrategy() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const [tab, setTab] = useState(qp('tab') ?? 'diagnosis');
  const [msg, setMsg] = useState('');
  const [asOf, setAsOf] = useState('');
  const [packs, setPacks] = useState<Packs | null>(null);
  const [diag, setDiag] = useState<Diagnosis | null>(null);
  const [books, setBooks] = useState<Books | null>(null);
  const [period, setPeriod] = useState('');
  const [opts, setOpts] = useState<Opt[]>([]);
  const [status, setStatus] = useState('');
  const [parent, setParent] = useState(qp('parent') ?? '');
  const [open, setOpen] = useState<string | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [note, setNote] = useState('');

  const load = (d = asOf) => {
    const q = d ? `?asOf=${d}` : '';
    void api<Diagnosis>(`/api/ads/strategy/diagnosis${q}`).then((x) => { setDiag(x); if (!d) setAsOf(x.asOf); }, (e) => setMsg((e as Error).message));
    void api<Packs>(`/api/ads/strategy/packs${q}`).then(setPacks);
    void api<Opt[]>('/api/ads/strategy/optimizations').then(setOpts);
    setSel([]);
  };
  useEffect(() => load(), []);
  useEffect(() => { void api<Books>(`/api/ads/strategy/books${period ? `?period=${period}` : ''}`).then((b) => { setBooks(b); if (!period) setPeriod(b.period); }); }, [period]);
  const record = async (executed: boolean) => {
    setMsg('');
    try {
      await api('/api/ads/strategy/optimizations', { method: 'POST', body: JSON.stringify({ asOf: diag!.asOf, items: sel.map((k) => ({ subjectKey: k, executed, note })) }) });
      setMsg(executed ? `已记录执行 ${sel.length} 条` : `已记录不执行 ${sel.length} 条`);
      setNote('');
      load(asOf);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const rows = (diag?.rows ?? []).filter((r) => (!status || r.status === status) && (!parent || r.parentAsin === parent));
  const p = packs?.params;

  return (
    <div>
      <h2>广告策略包与诊断</h2>
      <p className="muted">
        按组合角色自动选用<b>保守 / 敏捷</b>策略包（组合评审改角色后自动切换）。诊断顺序固定：① 数据准入（排除近 {p?.iid.exclude_recent_days ?? 3} 天、跨大促、改价）→ ② 大数定律 → ③ 熔断器 → ④ 优化节奏 → ⑤ 财务判定 → ⑥ 批量阻尼调价。
        前三步任一不过，不给调价建议。参数在<Link to="/platform/config?type=ad_strategy">配置治理</Link>中管理，经验参数登记在<Link to="/rules">假设参数表</Link>。
      </p>
      <div className="tabs">
        {[['diagnosis', '诊断'], ['packs', '策略包'], ['books', '三本账'], ['log', '优化记录']].map(([k, n]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{n}</button>
        ))}
      </div>
      {msg && <p className="notice">{msg}</p>}

      {tab === 'diagnosis' && diag && (
        <>
          <div className="form-row">
            数据日 <input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} /> <button className="diag-run" onClick={() => load(asOf)}>重新诊断</button>
            <span className="small muted">取数截至 {diag.dataTo}（{diag.source}；目标 ACOS 用 {diag.marginPeriod ?? '—'} 的广告前毛利率）</span>
          </div>
          <div className="stats">
            {Object.entries(diag.counts).map(([k, v]) => (
              <div key={k} className={`stat ${k === 'breaker' || k === 'iid_fail' ? 'warn' : ''}`} onClick={() => setStatus(status === k ? '' : k)} style={{ cursor: 'pointer', outline: status === k ? '2px solid var(--accent)' : undefined }}>
                <span>{diag.rows.find((r) => r.status === k)?.statusName}</span><b>{v}</b>
              </div>
            ))}
          </div>
          <div className="form-row">
            父 ASIN <select value={parent} onChange={(e) => setParent(e.target.value)}><option value="">全部</option>{[...new Map(diag.rows.map((r) => [r.parentAsin, r.parentName]))].map(([a, n]) => <option key={a} value={a}>{n}</option>)}</select>
            {sel.length > 0 && has('l2.ads.optimize') && (
              <>
                <span>已选 {sel.length} 条</span>
                <input placeholder="说明（不执行必填）" value={note} onChange={(e) => setNote(e.target.value)} />
                <button className="primary" onClick={() => void record(true)}>已执行</button>
                <button onClick={() => void record(false)}>不执行</button>
              </>
            )}
          </div>
          <table className="compact">
            <thead><tr><th></th><th>投放</th><th>父 ASIN · 角色</th><th>策略包</th><th>点击</th><th>CVR / 基准</th><th>CPC</th><th>ACOS</th><th>目标 / 平衡</th><th>结论</th><th>建议</th><th>上次优化</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <Fragment key={r.subjectKey}>
                  <tr className={r.status === 'breaker' ? 'warn' : ''} onClick={() => setOpen(open === r.subjectKey ? null : r.subjectKey)} style={{ cursor: 'pointer' }}>
                    <td onClick={(e) => e.stopPropagation()}>{r.action && has('l2.ads.optimize') && <input type="checkbox" checked={sel.includes(r.subjectKey)} onChange={() => setSel(sel.includes(r.subjectKey) ? sel.filter((x) => x !== r.subjectKey) : [...sel, r.subjectKey])} />}</td>
                    <td className="small">{r.campaign}<div className="muted">{r.msku}{r.cabin ? ` · ${r.cabin}` : ''}</div></td>
                    <td className="small">{r.parentName}<div className="muted">{r.role ?? '未定角色'}</div></td>
                    <td>{r.packName}</td><td>{r.clicks}</td><td>{pct(r.cvr)} / {pct(r.parentCvr)}</td><td>{n2(r.cpc)}</td><td>{pct(r.acos)}</td><td>{pct(r.targetAcos)} / {pct(r.breakEvenAcos)}</td>
                    <td><span className={`badge ${ST[r.status]}`}>{r.statusName}</span></td>
                    <td className="small">{r.action ? <b>{r.action}{r.multiplier != null && r.newCpc != null ? ` ${pct(r.multiplier - 1, 0)} → CPC ${n2(r.newCpc)}` : ''}</b> : '—'}</td>
                    <td className="small">{r.lastOptimization ? `${r.lastOptimization.asOf} ${r.lastOptimization.action}（${r.lastOptimization.status === 'executed' ? '已执行' : '不执行'}）` : ''}</td>
                  </tr>
                  {open === r.subjectKey && (
                    <tr><td></td><td colSpan={11}>
                      <ol className="small" style={{ margin: 0 }}>{r.stages.map((s) => <li key={s.stage} className={LV[s.level]}><b>{s.stage}</b>：{s.text}</li>)}</ol>
                    </td></tr>
                  )}
                </Fragment>
              ))}
              {!rows.length && <tr><td colSpan={12} className="muted">没有对象。</td></tr>}
            </tbody>
          </table>
          <p className="small muted">“已执行”在领星或亚马逊广告后台调整后回报；执行通道（Ads API 写回）接入前，系统只给建议、记录与评估。</p>
        </>
      )}

      {tab === 'packs' && packs && p && (
        <>
          <p className="small muted">{packs.source} · 数据日 {packs.asOf} · 广告前毛利率取 {packs.marginPeriod ?? '—'}；目标 ACOS 区间 [m × {p.target_acos.elasticity}, m]，按角色取锚点。</p>
          <div className="split">
            {Object.entries(p.packs).map(([k, x]) => (
              <div key={k} className="card">
                <h3>{x.name}策略包 <span className="small muted">适用：{Object.entries(p.role_pack).filter(([, v]) => v === k).map(([r]) => r).join('、')}</span></h3>
                <table className="compact"><tbody>
                  <tr><td>取数窗口</td><td>{x.window_days} 天</td></tr>
                  <tr><td>最少点击（大数定律）</td><td>{x.min_clicks}</td></tr>
                  <tr><td>常规优化间隔</td><td>{x.cadence_days} 天</td></tr>
                  <tr><td>单次调价护栏</td><td>±{pct(x.step, 0)}</td></tr>
                  <tr><td>阻尼（置信权重）</td><td>clamp(点击 ÷ {x.confidence_clicks}, 0.35, 1)，调幅 {x.multiplier.join(' ~ ')}</td></tr>
                </tbody></table>
              </div>
            ))}
            <div className="card">
              <h3>强制前置</h3>
              <table className="compact"><tbody>
                <tr><td>数据准入</td><td>排除近 {p.iid.exclude_recent_days} 天；MSKU 周均价波动 &gt; {pct(p.iid.price_change, 0)} 视为改价</td></tr>
                <tr><td>大促日历</td><td>{p.promo_periods.map((x) => `${x.name} ${x.from}~${x.to}`).join('；')}</td></tr>
                <tr><td>熔断器</td><td>点击 ≥ {p.breaker.min_clicks} 且 CVR &lt; 基准 × {p.breaker.cvr_ratio}</td></tr>
              </tbody></table>
            </div>
          </div>
          <table className="compact">
            <thead><tr><th>父 ASIN</th><th>角色</th><th>策略包</th><th>广告前毛利率 m</th><th>目标 ACOS 区间</th><th>目标 ACOS</th><th>三本账配比（防御 / 效率 / 探索）</th><th>月广告预算</th></tr></thead>
            <tbody>
              {packs.rows.map((r) => (
                <tr key={r.parentAsin}>
                  <td>{r.name} <span className="muted small">{r.parentAsin}</span></td><td>{r.role ?? '—'}</td><td>{r.packName}</td><td>{pct(r.margin)}</td>
                  <td>{r.band ? `${pct(r.band.lo)} ~ ${pct(r.band.hi)}` : '—'}</td><td><b>{pct(r.band?.target)}</b></td>
                  <td>{r.role === '发射' ? <span className="small muted">新品三本账（信息 / 评论 / 排名）</span> : r.books ? `${pct(r.books['防御'], 0)} / ${pct(r.books['效率'], 0)} / ${pct(r.books['探索'], 0)}` : '—'}</td>
                  <td>{money(r.budget)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {tab === 'books' && books && (
        <>
          <div className="form-row">
            月份 <select value={period} onChange={(e) => setPeriod(e.target.value)}>{books.periods.map((x) => <option key={x}>{x}</option>)}</select>
            <span className="small muted">舱位归账：{Object.entries(books.cabinBook).map(([c, b]) => `${c} ${books.cabins[c]} → ${b}`).join('；')}</span>
          </div>
          <table className="compact">
            <thead><tr><th>父 ASIN</th><th>角色</th><th>预算</th><th>花费</th>{['防御', '效率', '探索'].map((b) => <th key={b}>{b}账（额度 / 花费 / 占比）</th>)}<th>告警</th></tr></thead>
            <tbody>
              {books.rows.map((r) => (
                <tr key={r.parentAsin} className={r.alerts.length ? 'warn' : ''}>
                  <td>{r.name}</td><td>{r.role ?? '—'}</td><td>{money(r.budget)}</td><td>{money(r.spend)}</td>
                  {r.books.map((b) => <td key={b.book} className="small">{r.launch ? '—' : money(b.quota)} / {money(b.spend)} / {pct(b.share, 0)}{b.ratio != null && <span className="muted">（配比 {pct(b.ratio, 0)}）</span>}</td>)}
                  <td className="small">{r.launch ? '发射角色走新品三本账（信息 / 评论 / 排名）' : r.alerts.join('；')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {tab === 'log' && (
        <table className="compact">
          <thead><tr><th>记录时间</th><th>数据日</th><th>投放</th><th>结论</th><th>动作</th><th>CPC</th><th>状态</th><th>说明</th><th>记录人</th></tr></thead>
          <tbody>
            {opts.map((o) => (
              <tr key={o.id}>
                <td className="small">{new Date(o.decidedAt).toLocaleString('zh-CN')}</td><td>{o.asOf}</td><td className="small">{o.campaign} · {o.msku}</td><td>{o.verdict}</td><td>{o.action}</td>
                <td>{n2(o.cpcBefore)} → {n2(o.cpcAfter)}</td><td>{o.status === 'executed' ? '已执行' : '不执行'}</td><td className="small">{o.note ?? ''}</td><td>{o.decidedBy}</td>
              </tr>
            ))}
            {!opts.length && <tr><td colSpan={9} className="muted">还没有优化记录。</td></tr>}
          </tbody>
        </table>
      )}
    </div>
  );
}
