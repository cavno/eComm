import { Fragment, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';

interface Health {
  shop: string; snapDate: string | null; source: string | null; marketplaces: string[]; accountStatus: string | null; ahrStatus: string | null; ahrScore: number | null;
  odr: { afn: number | null; mfn: number | null; all: number | null; orders: number; defects: number; status: string | null; target: number | null };
  claims: number; chargebacks: number; negativeFeedback: number; negativeRate: number | null; lateShipmentRate: number | null; cancelRate: number | null;
  validTrackingRate: number | null; policyDefects: number;
  contact: { avgHours: number | null; under: number; over: number; noResponse: number; replyRate: number | null; snapDate: string | null };
}
interface OvRow {
  shop: string; agents: string[];
  feedback: { total: number; negative: number; neutral: number; responded: number; responseRate: number | null; open: number };
  returns: { units: number; sold: number; rate: number | null; qualityShare: number | null; aToZ: number; refunded: number };
  health: Health | null;
}
interface Overview { period: string; settings: { source: string; replyHours: number; negativeMaxRating: number; returnRateAlert: number }; rows: OvRow[] }
interface Meta { periods: string[]; shops: string[]; settings: { source: string } }
interface Fb { shop: string; orderId: string; date: string; rating: number; comments: string; response?: string; ageDays?: number }
interface RetParent {
  key: string; parentAsin: string | null; parentName: string | null; returned: number; afn: number; mfn: number; sold: number; returnRate: number | null; alert: boolean;
  qualityShare: number | null; aToZ: number; refunded: number; groups: Record<string, number>; topReasons: { reason: string; units: number }[];
}
interface Reasons { total: number; groups: { group: string; quality: boolean; units: number; share: number | null; reasons: { reason: string; units: number }[] }[] }
interface Ret { shop: string; channel: string; date: string; orderId: string; msku: string; quantity: number; reason: string; disposition: string; status: string; comment: string; aToZ: boolean; refunded: number | null; currency: string }
interface Topic {
  polarity: string; topic: string; mentions: number | null; occurrence: number | null; starImpact: number | null; nodeOccurrence: number | null;
  children: { asin: string; mentions: number | null; occurrence: number | null }[]; snippets: string[];
  subtopics: { subtopic: string; mentions: number | null; occurrence: number | null }[]; trend: { month: string; occurrence: number | null }[]; rise: number | null; rising: boolean;
}
interface ReviewParent {
  parentAsin: string; parentName: string; mapped: boolean; marketplace: string; snapDate: string; rangeStart: string | null; children: { asin: string; name: string }[];
  negative: Topic[]; positive: Topic[]; rising: { topic: string; rise: number | null; occurrence: number | null; month: string | null }[];
}
interface KpiRow { empNo: string; name: string; position: string | null; shops: string[] | string; metrics: Record<string, number> }

const pct = (v: number | null | undefined, d = 1) => (v == null ? '—' : `${(v * 100).toFixed(d)}%`);
const int = (v: number | null | undefined) => (v == null ? '—' : Math.round(v).toLocaleString('zh-CN'));
const STATUS: Record<string, string> = { GOOD: 'active', BAD: 'rejected', GREAT: 'paid', NORMAL: 'active', AT_RISK: 'pending', FAIR: 'pending', POOR: 'rejected' };
const Badge = ({ v }: { v: string | null | undefined }) => (v ? <span className={`badge ${STATUS[v] ?? ''}`}>{v}</span> : <span className="muted">—</span>);
const stars = (n: number) => '★'.repeat(n) + '☆'.repeat(5 - n);

export function Cs() {
  const [qs, setQs] = useSearchParams();
  const tab = qs.get('tab') || 'overview';
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(qs);
    if (v) n.set(k, v);
    else n.delete(k);
    if (k === 'tab') for (const x of ['status', 'parent', 'market']) n.delete(x);
    setQs(n);
  };
  const [meta, setMeta] = useState<Meta | null>(null);
  const [msg, setMsg] = useState('');
  const period = qs.get('period') || meta?.periods[0] || '';
  const shop = qs.get('shop') || '';
  const status = qs.get('status') || '';
  const [ov, setOv] = useState<Overview | null>(null);
  const [fb, setFb] = useState<{ total: number; rows: Fb[] } | null>(null);
  const [rp, setRp] = useState<{ alertLine: number; rows: RetParent[] } | null>(null);
  const [rs, setRs] = useState<Reasons | null>(null);
  const [rl, setRl] = useState<{ total: number; rows: Ret[] } | null>(null);
  const [hist, setHist] = useState<Health[] | null>(null);
  const [kpi, setKpi] = useState<{ rows: KpiRow[] } | null>(null);
  const parent = qs.get('parent') || '';
  const market = qs.get('market') || '';
  const [rv, setRv] = useState<{ risePts: number; marketplaces: string[]; rows: ReviewParent[] } | null>(null);
  const [openTopic, setOpenTopic] = useState('');

  useEffect(() => {
    api<Meta>('/api/cs/meta').then(setMeta, (e) => setMsg((e as Error).message));
  }, []);
  useEffect(() => {
    if (tab === 'overview' && period) api<Overview>(`/api/cs/overview?period=${period}`).then(setOv, (e) => setMsg((e as Error).message));
  }, [tab, period]);
  useEffect(() => {
    if (tab !== 'feedback') return;
    const p = new URLSearchParams({ limit: '300' });
    if (shop) p.set('shop', shop);
    if (status) p.set('status', status);
    if (status !== 'open' && period) p.set('period', period);
    api<{ total: number; rows: Fb[] }>(`/api/cs/feedback?${p}`).then(setFb, (e) => setMsg((e as Error).message));
  }, [tab, shop, status, period]);
  useEffect(() => {
    if (tab !== 'returns' || !period) return;
    const s = shop ? `&shop=${encodeURIComponent(shop)}` : '';
    api<{ alertLine: number; rows: RetParent[] }>(`/api/cs/returns/parents?period=${period}${s}`).then(setRp, (e) => setMsg((e as Error).message));
    api<Reasons>(`/api/cs/returns/reasons?period=${period}${s}`).then(setRs, (e) => setMsg((e as Error).message));
    const p = new URLSearchParams({ period, limit: '200' });
    if (shop) p.set('shop', shop);
    if (parent) p.set('parent', parent);
    if (status === 'atoz') p.set('aToZ', '1');
    api<{ total: number; rows: Ret[] }>(`/api/cs/returns?${p}`).then(setRl, (e) => setMsg((e as Error).message));
  }, [tab, period, shop, parent, status]);
  useEffect(() => {
    if (tab === 'health') api<Health[]>(`/api/cs/health${shop ? `?shop=${encodeURIComponent(shop)}` : ''}`).then(setHist, (e) => setMsg((e as Error).message));
  }, [tab, shop]);
  useEffect(() => {
    if (tab === 'kpi' && period) api<{ rows: KpiRow[] }>(`/api/cs/kpi?period=${period}`).then(setKpi, (e) => setMsg((e as Error).message));
  }, [tab, period]);

  useEffect(() => {
    if (tab !== 'reviews') return;
    const q = new URLSearchParams();
    if (parent) q.set('parent', parent);
    if (market) q.set('marketplace', market);
    api<{ risePts: number; marketplaces: string[]; rows: ReviewParent[] }>(`/api/cs/reviews?${q}`).then(setRv, (e) => setMsg((e as Error).message));
  }, [tab, parent, market]);

  const openTotal = (ov?.rows ?? []).reduce((s, r) => s + r.feedback.open, 0);
  const tabs: [string, string][] = [
    ['overview', '店铺总览'],
    ['feedback', `Feedback${openTotal ? `（待回复 ${openTotal}）` : ''}`],
    ['returns', '退货与原因'],
    ['reviews', `Review 主题${rv?.rows.some((r) => r.rising.length) ? `（上升 ${rv.rows.reduce((t, r) => t + r.rising.length, 0)}）` : ''}`],
    ['health', '账户健康趋势'],
    ['kpi', '考核取数'],
  ];
  const kpiKeys = [...new Set((kpi?.rows ?? []).flatMap((r) => Object.keys(r.metrics)))];
  const fmtKpi = (k: string, v: number) => (/率|占比/.test(k) ? pct(v, /缺陷|负面/.test(k) ? 2 : 1) : Number.isInteger(v) ? String(v) : v.toFixed(1));
  const noData = meta && !meta.periods.length;

  return (
    <div>
      <h2>客服与账户健康</h2>
      <p className="muted">
        数据来自亚马逊 SP-API 报告的原格式（Feedback、FBA / 自发货退货、卖家绩效 V2 JSON 与 V1 XML；SP-API 接上之前，账户健康也可导入领星「店铺绩效」导出），在<Link to="/platform/ingest">导入中心</Link>上传，批次标签填店铺编码；
        连接器上线后改为自动拉取同一格式。买家消息原文与单条 Review 亚马逊不开放，这里只有回复时效、Feedback 与 Review 主题聚合。参数在<Link to="/platform/config?type=cs_settings">客服参数</Link>（当前 {meta?.settings.source ?? '…'}）。
      </p>
      {msg && <p className="notice">{msg}</p>}
      {noData && <p className="notice">还没有客服数据。请在导入中心选择“店铺 Feedback（亚马逊）”“FBA 退货报告（亚马逊）”“账户健康 / 卖家绩效报告（亚马逊）”。</p>}
      <div className="tabs">{tabs.map(([k, n]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => set('tab', k)}>{n}</button>)}</div>
      {!noData && tab !== 'health' && tab !== 'reviews' && (
        <div className="form-row">
          {!(tab === 'feedback' && status === 'open') && <>月份 <select value={period} onChange={(e) => set('period', e.target.value)}>{(meta?.periods ?? []).map((p) => <option key={p}>{p}</option>)}</select></>}
          {tab !== 'overview' && tab !== 'kpi' && <>店铺 <select value={shop} onChange={(e) => set('shop', e.target.value)}><option value="">全部</option>{(meta?.shops ?? []).map((s) => <option key={s}>{s}</option>)}</select></>}
          {tab === 'feedback' && <>状态 <select value={status} onChange={(e) => set('status', e.target.value)}><option value="">全部</option><option value="open">待回复</option><option value="responded">已回复</option><option value="unresponded">未回复</option></select></>}
          {tab === 'returns' && <>只看 <select value={status} onChange={(e) => set('status', e.target.value)}><option value="">全部退货</option><option value="atoz">A-to-Z 索赔</option></select></>}
        </div>
      )}

      {tab === 'overview' && ov && (
        <>
          <div className="table-wrap">
            <table className="compact">
              <thead>
                <tr>
                  <th>店铺</th><th>负责客服</th><th>账户状态</th><th className="num">ODR（AFN / MFN）</th><th className="num">A-to-Z</th><th className="num">拒付</th><th className="num">负面反馈率</th>
                  <th className="num">{ov.settings.replyHours} 小时回复率</th><th className="num">平均回复（小时）</th><th className="num">Feedback 1–3 星</th><th className="num">回复率</th><th className="num">待回复</th>
                  <th className="num">退货率</th><th className="num">质量类占比</th>
                </tr>
              </thead>
              <tbody>
                {ov.rows.map((r) => {
                  const h = r.health;
                  return (
                    <tr key={r.shop}>
                      <td>{r.shop}{h?.snapDate && <div className="muted small">快照 {h.snapDate}</div>}</td>
                      <td className="small">{r.agents.join('、') || <span className="muted">未指定</span>}</td>
                      <td><Badge v={h?.accountStatus} /> <Badge v={h?.ahrStatus} />{h?.ahrScore != null && <span className="muted small"> {h.ahrScore}</span>}{h?.source === 'LX' && <div className="muted small">领星导出</div>}</td>
                      <td className={`num ${h?.odr.status === 'BAD' ? 'warn' : ''}`}>{pct(h?.odr.afn, 2)} / {pct(h?.odr.mfn, 2)}<div className="muted small">{int(h?.odr.defects)} / {int(h?.odr.orders)} 单</div></td>
                      <td className="num">{h ? h.claims : '—'}{r.returns.aToZ ? <div className="muted small">退货标记 {r.returns.aToZ}</div> : null}</td>
                      <td className="num">{h ? h.chargebacks : '—'}</td>
                      <td className="num">{pct(h?.negativeRate, 2)}</td>
                      <td className={`num ${h?.contact.replyRate != null && h.contact.replyRate < 0.9 ? 'warn' : ''}`}>{pct(h?.contact.replyRate)}<div className="muted small">超时 {int(h?.contact.over)}，未回 {int(h?.contact.noResponse)}</div></td>
                      <td className="num">{h?.contact.avgHours ?? '—'}</td>
                      <td className="num">{r.feedback.total}<div className="muted small">差评 {r.feedback.negative}</div></td>
                      <td className={`num ${r.feedback.responseRate != null && r.feedback.responseRate < 0.9 ? 'warn' : ''}`}>{pct(r.feedback.responseRate)}</td>
                      <td className="num">{r.feedback.open ? <Link to={`/cs?tab=feedback&status=open&shop=${encodeURIComponent(r.shop)}`}>{r.feedback.open}</Link> : 0}</td>
                      <td className={`num ${r.returns.rate != null && r.returns.rate >= ov.settings.returnRateAlert ? 'warn' : ''}`}>{pct(r.returns.rate)}<div className="muted small">{int(r.returns.units)} / {int(r.returns.sold)}</div></td>
                      <td className="num">{pct(r.returns.qualityShare)}</td>
                    </tr>
                  );
                })}
                {!ov.rows.length && <tr><td colSpan={14} className="muted">当月没有数据。</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="small muted">
            ODR、负面反馈率、A-to-Z、拒付取月末前最新一份 V2 报告（亚马逊滚动 60 天口径），回复率取最新一份 V1 报告；Feedback 与退货按发生月。差评 = {ov.settings.negativeMaxRating} 星及以下；
            退货率 = 当月退货件数 ÷ 当月销量（结算口径销售明细），≥ {pct(ov.settings.returnRateAlert, 0)} 标红。
          </p>
        </>
      )}

      {tab === 'feedback' && fb && (
        <>
          {status === 'open' && <p className="small muted">每个店铺以最新一条 Feedback 的日期为基准，期限内还没有回复的差评 / 中评。到 Seller Central 回复或申请移除，下一份 Feedback 报告导入后这里与待办自动消除。</p>}
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>日期</th><th>店铺</th><th>星级</th><th>评论</th><th>订单号</th><th>{status === 'open' ? '已过天数' : '你的回复'}</th></tr></thead>
              <tbody>
                {fb.rows.map((r) => (
                  <tr key={`${r.shop}|${r.orderId}|${r.date}`} className={r.rating <= 2 && !r.response ? 'warn' : ''}>
                    <td>{r.date}</td><td>{r.shop}</td><td title={`${r.rating} 星`}>{stars(r.rating)}</td><td>{r.comments}</td><td className="small">{r.orderId || '—'}</td>
                    <td className="small">{status === 'open' ? `${r.ageDays} 天` : r.response || <span className="muted">未回复</span>}</td>
                  </tr>
                ))}
                {!fb.rows.length && <tr><td colSpan={6} className="muted">没有符合条件的 Feedback。</td></tr>}
              </tbody>
            </table>
          </div>
          {fb.total > fb.rows.length && <p className="small muted">共 {fb.total} 条，显示前 {fb.rows.length} 条。</p>}
        </>
      )}

      {tab === 'returns' && rp && (
        <>
          <h3>按父 ASIN</h3>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>父 ASIN</th><th className="num">退货（FBA / 自发货）</th><th className="num">销量</th><th className="num">退货率</th><th className="num">质量类占比</th><th>原因归类</th><th>主要原因</th><th className="num">A-to-Z</th></tr></thead>
              <tbody>
                {rp.rows.map((r) => (
                  <tr key={r.key} className={r.alert ? 'warn' : ''}>
                    <td>{r.parentAsin ? <a href="#" onClick={(e) => { e.preventDefault(); set('parent', parent === r.parentAsin ? '' : r.parentAsin!); }}>{r.parentAsin}</a> : <span className="muted">{r.key}</span>} <span className="muted small">{r.parentName}</span></td>
                    <td className="num">{int(r.returned)}<span className="muted small">（{int(r.afn)} / {int(r.mfn)}）</span></td>
                    <td className="num">{int(r.sold)}</td>
                    <td className="num">{pct(r.returnRate)}{r.alert && <span className="muted small">（≥ {pct(rp.alertLine, 0)}）</span>}</td>
                    <td className={`num ${r.qualityShare != null && r.qualityShare >= 0.4 ? 'warn' : ''}`}>{pct(r.qualityShare)}</td>
                    <td className="small">{Object.entries(r.groups).map(([g, n]) => `${g} ${n}`).join('，')}</td>
                    <td className="small">{r.topReasons.map((t) => `${t.reason} ${t.units}`).join('，')}</td>
                    <td className="num">{r.aToZ || ''}</td>
                  </tr>
                ))}
                {!rp.rows.length && <tr><td colSpan={8} className="muted">当月没有退货。</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="small muted">质量类退货占比高的父 ASIN 可对照<Link to="/supply?tab=performance">供应商绩效</Link>的入库次品率；与描述不符多的回流开发与 Listing 文案。父 ASIN 取主数据 Listing，没挂父 ASIN 的 MSKU 单列。</p>
          {rs && (
            <>
              <h3>原因分布（{int(rs.total)} 件）</h3>
              <div className="table-wrap">
                <table className="compact">
                  <thead><tr><th>归类</th><th className="num">件数</th><th className="num">占比</th><th>原因代码</th></tr></thead>
                  <tbody>
                    {rs.groups.map((g) => (
                      <tr key={g.group}><td>{g.group}{g.quality && <span className="badge pending">质量</span>}</td><td className="num">{int(g.units)}</td><td className="num">{pct(g.share)}</td><td className="small">{g.reasons.map((r) => `${r.reason} ${r.units}`).join('，')}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {rl && (
            <>
              <h3>退货明细{parent && `（${parent}）`}{status === 'atoz' && '（A-to-Z）'}</h3>
              <div className="table-wrap">
                <table className="compact">
                  <thead><tr><th>日期</th><th>店铺</th><th>渠道</th><th>订单号</th><th>MSKU</th><th className="num">数量</th><th>原因</th><th>处置 / 状态</th><th>买家留言</th><th>A-to-Z</th></tr></thead>
                  <tbody>
                    {rl.rows.map((r, i) => (
                      <tr key={i} className={r.aToZ ? 'warn' : ''}>
                        <td>{r.date}</td><td>{r.shop}</td><td>{r.channel}</td><td className="small">{r.orderId}</td><td>{r.msku}</td><td className="num">{r.quantity}</td><td className="small">{r.reason}</td>
                        <td className="small">{[r.disposition, r.status].filter(Boolean).join(' · ')}</td><td className="small">{r.comment}</td><td>{r.aToZ ? '是' : ''}</td>
                      </tr>
                    ))}
                    {!rl.rows.length && <tr><td colSpan={10} className="muted">没有符合条件的退货。</td></tr>}
                  </tbody>
                </table>
              </div>
              {rl.total > rl.rows.length && <p className="small muted">共 {rl.total} 条，显示前 {rl.rows.length} 条。</p>}
            </>
          )}
        </>
      )}

      {tab === 'reviews' && rv && (
        <>
          <div className="form-row">
            站点 <select value={market} onChange={(e) => set('market', e.target.value)}><option value="">全部</option>{rv.marketplaces.map((m) => <option key={m}>{m}</option>)}</select>
            {parent && <button onClick={() => set('parent', '')}>看全部父 ASIN</button>}
          </div>
          <p className="small muted">
            来自 SP-API Customer Feedback API（每周刷新、只有英文；美、英、法、意、德、西、日站），亚马逊只给主题聚合，不给单条 Review。父体口径取亚马逊给的父 ASIN 指标；
            负面主题最近一个月提及占比比上月升高 ≥ {rv.risePts} 个百分点标为“上升”，进入客服与运营经理的待办。质量类主题可对照<Link to="/cs?tab=returns">退货原因</Link>和<Link to="/supply?tab=performance">供应商绩效</Link>。
          </p>
          {!rv.rows.length && <p className="notice">还没有 Review 主题数据。连接器开启“Review 主题”后每周自动拉取；也可在导入中心上传接口返回的 .json。</p>}
          {rv.rows.map((g) => (
            <div key={`${g.parentAsin}|${g.marketplace}`} style={{ border: '1px solid var(--line)', borderRadius: 6, padding: '8px 12px', marginBottom: 12 }}>
              <h3 style={{ marginTop: 0 }}>
                {g.parentName} <span className="muted small">{g.parentAsin}{g.mapped ? '' : '（未对上父 ASIN）'} · {g.marketplace} · 截至 {g.snapDate} · 子体 {g.children.length}</span>
                {g.rising.map((x) => <span key={x.topic} className="badge rejected" style={{ marginLeft: 8 }}>↑ {x.topic} +{x.rise}pt</span>)}
              </h3>
              {(['negative', 'positive'] as const).map((pol) => (
                <div key={pol} className="table-wrap">
                  <table className="compact">
                    <thead><tr><th>{pol === 'negative' ? '负面主题' : '正面主题'}</th><th className="num">提及数</th><th className="num">提及占比</th><th className="num">星级影响</th><th className="num">类目占比</th><th>近 6 个月占比</th><th className="num">较上月</th></tr></thead>
                    <tbody>
                      {g[pol].map((t) => {
                        const k = `${g.parentAsin}|${g.marketplace}|${pol}|${t.topic}`;
                        return (
                          <Fragment key={k}>
                            <tr className={t.rising ? 'warn' : ''} style={{ cursor: 'pointer' }} onClick={() => setOpenTopic(openTopic === k ? '' : k)}>
                              <td>{t.topic}</td><td className="num">{int(t.mentions)}</td><td className="num">{t.occurrence == null ? '—' : `${t.occurrence}%`}</td>
                              <td className="num">{t.starImpact ?? '—'}</td><td className="num">{t.nodeOccurrence == null ? '—' : `${t.nodeOccurrence}%`}</td>
                              <td className="small">{t.trend.length ? t.trend.map((p) => (p.occurrence == null ? '—' : p.occurrence)).join(' → ') : '—'}</td>
                              <td className="num">{t.rise == null ? '—' : `${t.rise > 0 ? '+' : ''}${t.rise}`}</td>
                            </tr>
                            {openTopic === k && (
                              <tr>
                                <td colSpan={7} className="small">
                                  {t.snippets.length > 0 && <div>评论摘录：{t.snippets.map((x) => `“${x}”`).join('　')}</div>}
                                  {t.subtopics.length > 0 && <div>子主题：{t.subtopics.map((x) => `${x.subtopic}（${x.mentions ?? '—'}）`).join('、')}</div>}
                                  <div className="muted">子体：{t.children.map((c) => `${c.asin} 提及 ${c.mentions ?? '—'}`).join('，')}</div>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                      {!g[pol].length && <tr><td colSpan={7} className="muted">没有{pol === 'negative' ? '负面' : '正面'}主题。</td></tr>}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          ))}
        </>
      )}

      {tab === 'health' && (
        <>
          <div className="form-row">店铺 <select value={shop} onChange={(e) => set('shop', e.target.value)}><option value="">全部</option>{(meta?.shops ?? []).map((s) => <option key={s}>{s}</option>)}</select></div>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>快照日</th><th>店铺</th><th>来源</th><th>账户</th><th className="num">ODR AFN</th><th className="num">ODR MFN</th><th className="num">A-to-Z</th><th className="num">拒付</th><th className="num">差评</th><th className="num">迟发率</th><th className="num">有效追踪</th><th className="num">政策违规</th><th className="num">24 小时回复率</th></tr></thead>
              <tbody>
                {(hist ?? []).map((h) => (
                  <tr key={`${h.shop}|${h.snapDate}`} className={h.odr.status === 'BAD' ? 'warn' : ''}>
                    <td>{h.snapDate}</td><td>{h.shop}</td><td className="small">{h.source === 'LX' ? '领星' : h.source === 'V2' ? 'SP-API' : '—'}</td><td><Badge v={h.ahrStatus ?? h.accountStatus} />{h.ahrScore != null && <span className="muted small"> {h.ahrScore}</span>}</td><td className="num">{pct(h.odr.afn, 2)}</td><td className="num">{pct(h.odr.mfn, 2)}</td>
                    <td className="num">{h.claims}</td><td className="num">{h.chargebacks}</td><td className="num">{h.negativeFeedback}</td><td className="num">{pct(h.lateShipmentRate)}</td>
                    <td className="num">{pct(h.validTrackingRate)}</td><td className="num">{h.policyDefects}</td><td className="num">{pct(h.contact.replyRate)}</td>
                  </tr>
                ))}
                {hist && !hist.length && <tr><td colSpan={13} className="muted">还没有账户健康报告。</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'kpi' && kpi && (
        <>
          <p className="small muted">
            生成考核单时按专项指标“客服”自动取数（客服经理 KPI-POS-09、英语客服 KPI-POS-10）。客服按<Link to="/platform/config?type=cs_settings">客服参数</Link>里登记的负责店铺取数，没有登记店铺的按全部店铺（团队口径）。
            账户健康类取当月内最新快照（亚马逊滚动窗口），Feedback 与退货按发生月。
          </p>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>员工</th><th>岗位</th><th>负责店铺</th>{kpiKeys.map((k) => <th key={k} className="num">{k}</th>)}</tr></thead>
              <tbody>
                {kpi.rows.map((r) => (
                  <tr key={r.empNo}><td>{r.name} <span className="muted small">{r.empNo}</span></td><td className="small">{r.position ?? '—'}</td><td className="small">{Array.isArray(r.shops) ? r.shops.join('、') : r.shops}</td>
                    {kpiKeys.map((k) => <td key={k} className="num">{r.metrics[k] == null ? '' : fmtKpi(k, r.metrics[k])}</td>)}</tr>
                ))}
                {!kpi.rows.length && <tr><td colSpan={3 + kpiKeys.length} className="muted">当月没有可取的客服指标。</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
