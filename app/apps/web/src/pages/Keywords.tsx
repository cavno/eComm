import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { download } from '../lib/files';
import { qp } from '../lib/deeplink';
import { useSession } from '../lib/session';

interface Prior { intent: string; name: string; mu: number; nu: number; k: number; method: 'dl' | 'pooled'; terms: number; clicks: number; spend: number; sales: number; orders: number; source: string }
interface RootStat { root: string; n: number; terms: number; clicks: number; spend: number; sales: number; orders: number; verdict: 'neg' | 'tighten' | 'expand' | null; protected: boolean; reason: string | null }
interface DiffRow { term: string; kind: 'new' | 'surging' | 'degraded'; prev: { clicks: number; spend: number; orders: number } | null; cur: { clicks: number; spend: number; orders: number } }
interface Parent {
  parentAsin: string; name: string; category: string | null; buUnit: string | null; packRef: string; targetAcos: number; targetSource: string; seasonMode: string; adPack: string;
  priors: Prior[]; summary: { terms: number; clicks: number; spend: number; sales: number; orders: number; acos: number | null; nonBrandAcos: number | null; actions: Record<string, number>; pending: number };
  roots: RootStat[]; diff: DiffRow[]; notes: string[]; status: Record<string, number>;
}
interface Run { id: number; period: string; stats: { parents: number; terms: number; pending: number; rows: number; actions: Record<string, number>; superseded?: number }; createdBy: string; createdAt: string; durationMs: number }
interface Detail { run: Run | null; periods: string[]; parents: Parent[]; seasonNames?: Record<string, string>; actions?: Record<string, string>; intents?: Record<string, string>; cabins?: Record<string, string> }
interface Term {
  id: number; term: string; display: string; intent: string; tags: { l1: string; l2: string; l3: string }[]; clicks: number; spend: number; sales: number; orders: number;
  scvr: number | null; wlo: number | null; whi: number | null; acosS: number | null; cpc: number | null; action: string; cabin: string | null; matchType: string | null; negText: string | null;
  bid: number | null; multiplier: number | null; reasons: string[]; flags: string[]; isolate: unknown[]; status: string; note: string | null; decidedBy: string | null; exportedAt: string | null;
}
interface TagRow { l1: string; l2: string; l3: string; terms: number; clicks: number; spend: number; sales: number; orders: number }

const pct = (x: number | null | undefined, d = 1) => (x == null ? '—' : `${(x * 100).toFixed(d)}%`);
const n0 = (x: number | null | undefined) => (x == null ? '—' : Math.round(x).toLocaleString('zh-CN'));
const ACTION_BADGE: Record<string, string> = { NEG_PHRASE: 'rejected', NEG_EXACT: 'rejected', NEG_PRODUCT: 'rejected', ROOT_NEG: 'rejected', HARVEST: 'confirmed', BID: 'submitted', HOLD: 'draft' };
const ST: Record<string, [string, string]> = { pending: ['待审', 'submitted'], accepted: ['已通过', 'confirmed'], rejected: ['已驳回', 'rejected'], superseded: ['已替代', 'draft'], info: ['观察', 'draft'] };
const DIFF: Record<string, string> = { new: '新涌入', surging: '放量黑马', degraded: '恶化' };
const VERDICT: Record<string, string> = { neg: '连坐否定', tighten: '高亏收口', expand: '黄金扩量' };

/** 关键词规则包（D3）：搜索词批处理作业、建议审核、Bulk 导出、意图先验、词根、多标签透视、跨期 Diff。 */
export function Keywords() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const [tab, setTab] = useState(qp('tab') ?? 'review');
  const [d, setD] = useState<Detail | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [runId, setRunId] = useState<number | null>(null);
  const [parent, setParent] = useState<string>(qp('parent') ?? '');
  const [terms, setTerms] = useState<{ total: number; rows: Term[] } | null>(null);
  const [filter, setFilter] = useState({ action: '', intent: '', status: '', q: '' });
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [note, setNote] = useState('');
  const [tags, setTags] = useState<TagRow[]>([]);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [period, setPeriod] = useState('');

  const load = (id: number | null = runId) => {
    void api<Detail>(id ? `/api/keywords/runs/${id}` : '/api/keywords/runs/latest').then((x) => {
      setD(x);
      if (x.parents.length && !x.parents.some((p) => p.parentAsin === parent)) setParent(x.parents[0].parentAsin);
    }, (e) => setMsg((e as Error).message));
    void api<Run[]>('/api/keywords/runs').then(setRuns);
  };
  useEffect(() => load(), []);
  const rid = runId ?? d?.run?.id ?? null;
  const loadTerms = () => {
    if (!rid || !parent) return;
    const f = tab === 'review' ? { status: 'pending' } : Object.fromEntries(Object.entries(filter).filter(([, v]) => v));
    const qs = new URLSearchParams({ parent, limit: '300', ...f }).toString();
    void api<{ total: number; rows: Term[] }>(`/api/keywords/runs/${rid}/terms?${qs}`).then(setTerms, (e) => setMsg((e as Error).message));
  };
  useEffect(() => { setSel(new Set()); if (tab === 'review' || tab === 'terms') loadTerms(); if (tab === 'tags' && rid && parent) void api<TagRow[]>(`/api/keywords/runs/${rid}/tags?parent=${parent}`).then(setTags); }, [rid, parent, tab, filter]);

  const run = async () => {
    setBusy(true);
    setMsg('');
    try {
      const x = await api<Detail>('/api/keywords/runs', { method: 'POST', body: JSON.stringify(period ? { period } : {}) });
      setD(x);
      setRunId(x.run!.id);
      void api<Run[]>('/api/keywords/runs').then(setRuns);
      setMsg(`作业 #${x.run!.id}（${x.run!.period}）完成：${x.run!.stats.parents} 个父 ASIN、${x.run!.stats.terms} 个去重搜索词，${x.run!.stats.pending} 条建议待审核${x.run!.stats.superseded ? `；替代上次未审的 ${x.run!.stats.superseded} 条` : ''}`);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const decide = async (decision: 'accept' | 'reject') => {
    setMsg('');
    try {
      const r = await api<{ updated: number }>('/api/keywords/actions/decide', { method: 'POST', body: JSON.stringify({ ids: [...sel], decision, note: note || undefined }) });
      setMsg(`${decision === 'accept' ? '已通过' : '已驳回'} ${r.updated} 条建议`);
      setNote('');
      setSel(new Set());
      load(rid);
      loadTerms();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const p = d?.parents.find((x) => x.parentAsin === parent) ?? null;
  const allSel = terms ? terms.rows.length > 0 && terms.rows.every((t) => sel.has(t.id)) : false;
  const actions = d?.actions ?? {};
  const intents = d?.intents ?? {};
  const roots = useMemo(() => (p?.roots ?? []).filter((r) => r.verdict || r.reason), [p]);

  const termTable = (rows: Term[], review: boolean) => (
    <table className="compact">
      <thead>
        <tr>
          {review && <th><input type="checkbox" checked={allSel} onChange={() => setSel(allSel ? new Set() : new Set(rows.map((t) => t.id)))} /></th>}
          <th>搜索词 / 词根</th><th>意图</th><th>动作</th><th>舱位 · 匹配</th><th className="num">点击</th><th className="num">订单</th><th className="num">花费</th>
          <th className="num">收缩 CVR [Wilson 95%]</th><th className="num">收缩 ACOS</th><th className="num">出价（¥）</th><th>依据</th>{!review && <th>状态</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((t) => (
          <tr key={t.id} className={sel.has(t.id) ? 'sel' : ''}>
            {review && <td><input type="checkbox" checked={sel.has(t.id)} onChange={() => { const s = new Set(sel); if (s.has(t.id)) s.delete(t.id); else s.add(t.id); setSel(s); }} /></td>}
            <td><b>{t.display}</b>{t.negText && t.action === 'NEG_PHRASE' && <div className="small muted">否定词：{t.negText}</div>}{t.flags.length > 0 && <div className="small">{t.flags.map((f) => <span key={f} className="badge draft" style={{ marginRight: 4 }}>{f}</span>)}</div>}</td>
            <td className="small">{t.intent === 'root' ? '词根' : intents[t.intent] ?? t.intent}</td>
            <td><span className={`badge ${ACTION_BADGE[t.action] ?? 'draft'}`}>{actions[t.action] ?? t.action}</span></td>
            <td className="small">{[t.cabin, t.matchType].filter(Boolean).join(' · ') || '—'}</td>
            <td className="num">{n0(t.clicks)}</td>
            <td className="num">{n0(t.orders)}</td>
            <td className="num">{n0(t.spend)}</td>
            <td className="num small">{t.scvr == null ? '—' : <>{pct(t.scvr)} <span className="muted">[{pct(t.wlo, 0)}–{pct(t.whi, 0)}]</span></>}</td>
            <td className="num">{pct(t.acosS)}</td>
            <td className="num">{t.bid == null ? '—' : <>{t.bid.toFixed(2)}{t.multiplier != null && t.action === 'BID' && <div className="small muted">× {t.multiplier.toFixed(2)}</div>}</>}</td>
            <td className="small" style={{ minWidth: 300, maxWidth: 420, whiteSpace: 'normal' }}>{t.reasons.join('；')}{t.note && <div className="muted">审核：{t.note}</div>}</td>
            {!review && <td><span className={`badge ${ST[t.status]?.[1] ?? 'draft'}`}>{ST[t.status]?.[0] ?? t.status}</span>{t.decidedBy && <div className="small muted">{t.decidedBy}</div>}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <div>
      <h2>关键词规则包与批处理</h2>
      <p className="muted">
        三个工具合并为按类目配置的<Link to="/platform/config?type=keyword_rule_pack">规则包</Link>：互斥意图路由决定进哪个舱（C1 品牌 / C2 核心精准 / C3 受控词组 / C4 独立控价 / C5 礼物脉冲 / C6 商品定位），
        多标签打标用于透视，前置否定库 + N-Gram 词根 + 单词绩效止损三层否定。按意图做经验贝叶斯收缩（DerSimonian-Laird 先验 + Wilson 区间），零单否定须 3/n 低于先验，伪星词不收割；
        目标 ACOS 取<Link to="/ads/strategy">广告策略包</Link>按组合角色给出的目标并乘季节系数，出价阻尼与 ±护栏沿用策略包。审核通过的建议导出亚马逊 Bulk 表（含否定实体）。输入经导入中心「搜索词报告（SP）」导入。
      </p>
      {msg && <p className="notice">{msg}</p>}
      <div className="form-row">
        {has('l2.keywords.run') && (
          <>
            <select value={period} onChange={(e) => setPeriod(e.target.value)}><option value="">最新月份</option>{(d?.periods ?? []).map((x) => <option key={x}>{x}</option>)}</select>
            <button className="primary run-keywords" disabled={busy} onClick={() => void run()}>{busy ? '运行中…' : '运行批处理作业'}</button>
          </>
        )}
        作业 <select style={{ minWidth: 300 }} value={rid ?? ''} onChange={(e) => { const id = Number(e.target.value); setRunId(id); load(id); }}>
          {runs.map((r) => <option key={r.id} value={r.id}>#{r.id} {r.period} · {r.createdBy} · {new Date(r.createdAt).toLocaleString('zh-CN')}</option>)}
        </select>
        父 ASIN <select className="kw-parent" style={{ minWidth: 300 }} value={parent} onChange={(e) => setParent(e.target.value)}>
          {(d?.parents ?? []).map((x) => <option key={x.parentAsin} value={x.parentAsin}>{x.parentAsin} {x.name}（待审 {x.status.pending ?? 0}）</option>)}
        </select>
      </div>
      {d && !d.run && <p className="muted">还没有运行过关键词批处理作业{d.periods.length ? `（已导入 ${d.periods.join('、')} 的搜索词报告）` : '，请先导入搜索词报告'}。</p>}
      {d?.run && !d.parents.length && <p className="muted">这次作业没有你数据范围内的父 ASIN。</p>}

      {p && (
        <>
          <div className="stats">
            <div className="stat"><span>规则包 · 季节</span><b style={{ fontSize: 18 }}>{p.packRef}</b><small>{d?.seasonNames?.[p.seasonMode] ?? p.seasonMode} · 策略包 {p.adPack === 'agile' ? '敏捷' : '保守'}</small></div>
            <div className="stat"><span>目标 ACOS</span><b>{pct(p.targetAcos)}</b><small style={{ maxWidth: 260, display: 'block' }}>{p.targetSource}</small></div>
            <div className="stat"><span>去重搜索词 · 花费</span><b>{p.summary.terms}</b><small>¥{n0(p.summary.spend)} · ACOS {pct(p.summary.acos)}（非品牌 {pct(p.summary.nonBrandAcos)}）</small></div>
            <div className="stat"><span>待审 / 已通过 / 已驳回</span><b>{p.status.pending ?? 0} / {p.status.accepted ?? 0} / {p.status.rejected ?? 0}</b><small>{Object.entries(p.summary.actions).filter(([k]) => k !== 'HOLD').map(([k, v]) => `${actions[k] ?? k} ${v}`).join(' · ')}</small></div>
          </div>
          {p.notes.length > 0 && <ul className="small muted">{p.notes.map((x) => <li key={x}>{x}</li>)}</ul>}
          <div className="tabs">
            {[['review', `建议审核（${p.status.pending ?? 0}）`], ['terms', '全部搜索词'], ['intents', '意图与先验'], ['roots', '词根 N-Gram'], ['tags', '多标签透视'], ['diff', `跨期变化（${p.diff.length}）`]].map(([k, n]) => (
              <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{n}</button>
            ))}
          </div>

          {tab === 'review' && terms && (
            <>
              {has('l2.keywords.decide') && (
                <div className="form-row">
                  <button className="primary kw-accept" disabled={!sel.size} onClick={() => void decide('accept')}>通过所选（{sel.size}）</button>
                  <input placeholder="驳回理由（必填，用于规则包复盘）" value={note} onChange={(e) => setNote(e.target.value)} style={{ minWidth: 280 }} />
                  <button disabled={!sel.size} onClick={() => void decide('reject')}>驳回所选</button>
                  <button disabled={!(p.status.accepted ?? 0)} onClick={() => void download(`/api/keywords/runs/${rid}/bulk?parent=${p.parentAsin}`, `关键词Bulk_${d!.run!.period}_${p.parentAsin}.xlsx`).catch((e) => setMsg((e as Error).message))}>
                    导出 Bulk 表（已通过 {p.status.accepted ?? 0} 条）
                  </button>
                </div>
              )}
              {terms.rows.length ? termTable(terms.rows, true) : <p className="muted">没有待审建议。</p>}
            </>
          )}

          {tab === 'terms' && (
            <>
              <div className="form-row">
                动作 <select value={filter.action} onChange={(e) => setFilter({ ...filter, action: e.target.value })}><option value="">全部</option>{Object.entries(actions).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                意图 <select value={filter.intent} onChange={(e) => setFilter({ ...filter, intent: e.target.value })}><option value="">全部</option>{Object.entries(intents).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                状态 <select value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}><option value="">全部</option>{Object.entries(ST).map(([k, v]) => <option key={k} value={k}>{v[0]}</option>)}</select>
                <input placeholder="搜索词包含…" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
                {terms && <span className="small muted">共 {terms.total} 条{terms.total > terms.rows.length ? `，显示前 ${terms.rows.length} 条` : ''}</span>}
              </div>
              {terms && termTable(terms.rows, false)}
            </>
          )}

          {tab === 'intents' && (
            <table className="compact">
              <thead><tr><th>意图</th><th className="num">词数</th><th className="num">点击</th><th className="num">订单</th><th className="num">花费</th><th className="num">ACOS</th><th className="num">先验 μ（CVR）</th><th className="num">先验强度 ν</th><th>估计方式</th></tr></thead>
              <tbody>{p.priors.map((x) => (
                <tr key={x.intent}><td>{x.name}</td><td className="num">{x.terms}</td><td className="num">{n0(x.clicks)}</td><td className="num">{n0(x.orders)}</td><td className="num">{n0(x.spend)}</td><td className="num">{pct(x.sales > 0 ? x.spend / x.sales : null)}</td>
                  <td className="num">{pct(x.mu)}</td><td className="num">{x.nu.toFixed(0)}</td><td className="small">{x.source}</td></tr>
              ))}</tbody>
            </table>
          )}

          {tab === 'roots' && (
            <>
              <p className="small muted">1-Gram 与相邻 2-Gram（去停用词、去复数），至少 2 个词共享才统计。品牌 / 类目核心词根受保护，不连坐否定；连坐否定进入建议审核。</p>
              <table className="compact">
                <thead><tr><th>词根</th><th className="num">词数</th><th className="num">点击</th><th className="num">订单</th><th className="num">花费</th><th className="num">ACOS</th><th>判定</th></tr></thead>
                <tbody>{roots.map((r) => (
                  <tr key={r.root}><td><code>{r.root}</code>{r.protected && <span className="badge draft" style={{ marginLeft: 4 }}>受保护</span>}</td><td className="num">{r.terms}</td><td className="num">{n0(r.clicks)}</td><td className="num">{n0(r.orders)}</td><td className="num">{n0(r.spend)}</td>
                    <td className="num">{pct(r.sales > 0 ? r.spend / r.sales : null)}</td><td className="small">{r.verdict && <span className={`badge ${r.verdict === 'neg' ? 'rejected' : r.verdict === 'expand' ? 'confirmed' : 'submitted'}`}>{VERDICT[r.verdict]}</span>} {r.reason}</td></tr>
                ))}</tbody>
              </table>
            </>
          )}

          {tab === 'tags' && (
            <>
              <p className="small muted">多标签：一个词计入它命中的每个标签，合计会大于总数（搜索词分组台口径）。</p>
              <table className="compact">
                <thead><tr><th>L1</th><th>L2</th><th>L3</th><th className="num">词数</th><th className="num">点击</th><th className="num">订单</th><th className="num">花费</th><th className="num">销售额</th><th className="num">ACOS</th><th className="num">CVR</th></tr></thead>
                <tbody>{tags.map((x) => (
                  <tr key={`${x.l1}/${x.l2}/${x.l3}`}><td>{x.l1}</td><td>{x.l2}</td><td>{x.l3}</td><td className="num">{x.terms}</td><td className="num">{n0(x.clicks)}</td><td className="num">{n0(x.orders)}</td><td className="num">{n0(x.spend)}</td><td className="num">{n0(x.sales)}</td>
                    <td className="num">{pct(x.sales > 0 ? x.spend / x.sales : null)}</td><td className="num">{pct(x.clicks > 0 ? x.orders / x.clicks : null)}</td></tr>
                ))}</tbody>
              </table>
            </>
          )}

          {tab === 'diff' && (
            p.diff.length ? (
              <table className="compact">
                <thead><tr><th>搜索词</th><th>变化</th><th className="num">上期 点击 / 订单 / 花费</th><th className="num">本期 点击 / 订单 / 花费</th><th className="num">CPA 上期 → 本期</th></tr></thead>
                <tbody>{p.diff.map((x) => (
                  <tr key={`${x.term}-${x.kind}`}><td>{x.term}</td><td><span className={`badge ${x.kind === 'degraded' ? 'rejected' : x.kind === 'surging' ? 'confirmed' : 'submitted'}`}>{DIFF[x.kind]}</span></td>
                    <td className="num">{x.prev ? `${n0(x.prev.clicks)} / ${n0(x.prev.orders)} / ${n0(x.prev.spend)}` : '—'}</td><td className="num">{n0(x.cur.clicks)} / {n0(x.cur.orders)} / {n0(x.cur.spend)}</td>
                    <td className="num">{x.prev && x.prev.orders ? n0(x.prev.spend / x.prev.orders) : '—'} → {x.cur.orders ? n0(x.cur.spend / x.cur.orders) : '零单'}</td></tr>
                ))}</tbody>
              </table>
            ) : <p className="muted">没有上期搜索词报告，或没有显著变化。</p>
          )}
        </>
      )}
    </div>
  );
}
