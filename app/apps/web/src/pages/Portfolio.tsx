import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { pickPeriod, qpId } from '../lib/deeplink';
import { api } from '../lib/api';
import { useSession } from '../lib/session';

interface Hypothesis { code: string; statement: string }
interface Intent { schemeCode: string; versionNo: number; params: { year: number; themes: string[]; bounds: { min_net_profit: number; max_inventory_capital: number; max_ad_ratio: number }; postures: Record<string, string>; risks: string[]; hypotheses: Hypothesis[]; role_policies: Record<string, { sales: number; gross: number; ad: number; note?: string }> } }
interface Row {
  parentAsin: string; name: string; category: string | null; buUnit: string | null; launchMonth: string | null; role: string | null;
  suggested: { role: string; rule: string; source?: 'launch' | 'gear' | 'simple' } | null; sales: number; gross: number; margin: number | null; adSpend: number; adBudget: number | null; adOver: boolean;
  inventoryQuota: number | null;
  forecast: { asOf: string; ym: string | null; p50: number | null; p10: number | null; p90: number | null; status: string; replenish: { qty: number; status: string } | null } | null;
  history: { role: string; effectiveFrom: string; reviewId: number | null }[];
}
interface Portfolio {
  period: string; intent: Intent | null; roles: string[]; rows: Row[]; inventoryNote: string;
  quota: { schemeCode: string; versionNo: number; versionId: number; units: { unit: string; total: number; allocated: number; devSlots: number | null }[] } | null;
}
interface ReviewItem { parentAsin: string; parentName: string; buUnit: string | null; fromRole: string | null; toRole: string; suggestedRole: string | null; effectiveFrom: string; reason: string }
interface Linkage {
  roles: unknown[]; notes: string[];
  quotaDraft: { versionId: number; schemeCode: string; effectiveFrom: string; changes: { parentAsin: string; from: number; to: number }[] } | null;
  targetDrafts: { period: string; rows: number; sales: number; gross: number; adSpend: number }[];
  incentiveScope: { schemeCode: string; schemeName: string; period: string; parentAsin: string; change: string; applyRoles: string[] }[];
}
interface ReviewSummary { id: number; period: string; status: string; level: string; levelReason: string | null; createdBy: string | null; decidedBy: string | null; items: number; createdAt: string }
interface ReviewDetail { id: number; period: string; status: string; level: string; levelReason: string | null; note: string | null; decision: string | null; linkage: Linkage | null; items: ReviewItem[];
  targetDrafts: { period: string; parentAsin: string; parentName: string; role: string; baseSales: number; sales: number; gross: number; adSpend: number; inventoryQuota: number | null; basis: string; publishedScope: string | null }[] }

const money = (v: number) => v.toLocaleString('zh-CN', { maximumFractionDigits: 0 });
const STATUS: Record<string, string> = { draft: '草稿', submitted: '待批准', approved: '已批准 · 已联动', rejected: '已驳回' };
const LEVEL: Record<string, string> = { bu: '运营总监批准', gm: '总经理级批准' };

/** 组合角色与资源额度 + 月度组合评审（PRD v2.0 §4.3–4.4）。 */
export function Portfolio() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const [periods, setPeriods] = useState<string[]>([]);
  const [period, setPeriod] = useState('');
  const [data, setData] = useState<Portfolio | null>(null);
  const [reviews, setReviews] = useState<ReviewSummary[]>([]);
  const [sel, setSel] = useState<number | null>(qpId('review'));
  const [d, setD] = useState<ReviewDetail | null>(null);
  const [draft, setDraft] = useState<Record<string, { toRole: string; reason: string; effectiveFrom: string }>>({});
  const [msg, setMsg] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    void api<string[]>('/api/metrics/periods').then((p) => {
      setPeriods(p);
      if (p.length) setPeriod(pickPeriod(p, p[0])!);
    });
  }, []);
  const load = () => {
    if (period) api<Portfolio>(`/api/strategy/portfolio?period=${period}`).then(setData, (e) => setMsg((e as Error).message));
    void api<ReviewSummary[]>('/api/strategy/reviews').then(setReviews);
  };
  useEffect(load, [period]);
  useEffect(() => {
    if (sel) void api<ReviewDetail>(`/api/strategy/reviews/${sel}`).then(setD);
    else setD(null);
  }, [sel]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg('');
    try {
      await fn();
      setMsg(ok);
      load();
      if (sel) setD(await api<ReviewDetail>(`/api/strategy/reviews/${sel}`));
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const post = (path: string, body: unknown = {}) => api<{ id: number }>(path, { method: 'POST', body: JSON.stringify(body) });
  const propose = () =>
    act(async () => {
      const items = Object.entries(draft).filter(([, v]) => v.toRole).map(([parentAsin, v]) => ({ parentAsin, toRole: v.toRole, reason: v.reason, effectiveFrom: v.effectiveFrom || undefined }));
      if (!items.length) throw new Error('请先在表格中选择要调整的角色');
      const { id } = await post('/api/strategy/reviews', { period, note: note || undefined });
      await api(`/api/strategy/reviews/${id}/items`, { method: 'PUT', body: JSON.stringify({ items }) });
      await post(`/api/strategy/reviews/${id}/submit`);
      setDraft({});
      setSel(id);
    }, '已发起并提交组合评审');
  const setField = (asin: string, k: 'toRole' | 'reason' | 'effectiveFrom', v: string) => setDraft({ ...draft, [asin]: { ...(draft[asin] ?? { toRole: '', reason: '', effectiveFrom: '' }), [k]: v } });
  const canPropose = has('l3.strategy.propose');
  const canApprove = (lvl: string) => has(lvl === 'gm' ? 'l3.strategy.approve_gm' : 'l3.strategy.approve');

  const intent = data?.intent?.params;
  return (
    <div>
      <h2>组合角色与资源额度</h2>
      <p className="muted">
        战略意图落到两个可计算对象上：父 ASIN 的组合角色与资源额度。角色变更经月度组合评审批准后自动联动：资源额度草案（走配置治理审批）→ 下期目标草案 → 激励方案适用范围重新匹配。
        事业部内、下期生效的调整由运营总监批准；跨事业部或追溯期间由总经理批准。
      </p>
      <div className="form-row">
        月份 <select value={period} onChange={(e) => setPeriod(e.target.value)}>{periods.map((p) => <option key={p}>{p}</option>)}</select>
        <Link to="/platform/config?type=strategy_intent">战略意图配置</Link>
        <Link to="/platform/config?type=resource_quota">资源额度配置</Link>
        <Link to="/planning/targets">目标版本</Link>
      </div>
      {msg && <p className="notice">{msg}</p>}
      {intent && (
        <div className="cards">
          <div className="card detail-card">
            <b>{intent.year} 年度主题</b> <span className="muted small">{data!.intent!.schemeCode} v{data!.intent!.versionNo}</span>
            <ol className="small">{intent.themes.map((t) => <li key={t}>{t}</li>)}</ol>
          </div>
          <div className="card detail-card">
            <b>财务边界</b>
            <div className="small">净利润下限 {money(intent.bounds.min_net_profit)}<br />最大库存资金占用 {money(intent.bounds.max_inventory_capital)}<br />最大广告花费占比 {(intent.bounds.max_ad_ratio * 100).toFixed(0)}%</div>
          </div>
          <div className="card detail-card">
            <b>品类姿态与风险边界</b>
            <div className="small">{Object.entries(intent.postures).map(([k, v]) => <div key={k}>{k}：{v}</div>)}{intent.risks.map((r) => <div key={r} className="warn">{r}</div>)}</div>
          </div>
          <div className="card detail-card">
            <b>战略假设</b>
            <ol className="small">{intent.hypotheses.map((h) => <li key={h.code}>{h.code} {h.statement}</li>)}</ol>
          </div>
        </div>
      )}
      {data?.quota && (
        <div className="stats">
          {data.quota.units.map((u) => (
            <div key={u.unit} className="stat">
              {u.unit} 库存资金额度<b>{money(u.total)}</b>
              <span className="small">已分到父 ASIN {money(u.allocated)} · 开发名额 {u.devSlots ?? '—'}/季</span>
            </div>
          ))}
          <div className="stat">额度版本<b>{data.quota.schemeCode} v{data.quota.versionNo}</b><span className="small">{data.inventoryNote}</span></div>
        </div>
      )}
      {data && (
        <div className="table-wrap">
          <table className="compact">
            <thead>
              <tr>
                <th>父 ASIN</th><th>品类 / 事业部</th><th>上架</th><th>现角色</th><th>建议角色（规则）</th><th className="num">销售额</th><th className="num">毛利率</th>
                <th className="num">广告费 / 预算</th><th className="num">库存资金额度</th><th className="num">下月预测 · 补货</th><th>角色历史</th>{canPropose && <th>提议调整</th>}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => {
                const diff = r.suggested && r.role && r.suggested.role !== r.role;
                const dr = draft[r.parentAsin];
                return (
                  <tr key={r.parentAsin} className={diff ? 'warn' : ''}>
                    <td><code>{r.parentAsin}</code> {r.name}</td><td>{r.category} · {r.buUnit}</td><td>{r.launchMonth}</td>
                    <td><span className="badge role">{r.role ?? '未设定'}</span></td>
                    <td className="small wrap">{r.suggested ? <><b>{r.suggested.role}</b>（{r.suggested.rule}）<div className="muted">{r.suggested.source === 'launch' ? <Link to="/lifecycle/launches">依据：新品阶段门</Link> : r.suggested.source === 'gear' ? <Link to="/lifecycle/gears">依据：老品档位</Link> : '依据：简版规则（无市场数据）'}</div></> : '—'}</td>
                    <td className="num">{money(r.sales)}</td><td className="num">{r.margin != null ? `${(r.margin * 100).toFixed(1)}%` : '—'}</td>
                    <td className={`num ${r.adOver ? 'warn' : ''}`}>{money(r.adSpend)} / {r.adBudget != null ? money(r.adBudget) : '—'}{r.adOver ? ' 超支' : ''}</td>
                    <td className="num">{r.inventoryQuota != null ? money(r.inventoryQuota) : '—'}</td>
                    <td className="num small">{r.forecast?.p50 != null ? <Link to={`/forecast?parent=${r.parentAsin}`}>{r.forecast.ym?.slice(5)} 月 {money(r.forecast.p50)} 件</Link> : r.forecast ? <span className="muted">历史不足</span> : '—'}{r.forecast?.replenish && r.forecast.replenish.qty > 0 && <div className={r.forecast.replenish.status === 'pending' ? 'warn' : 'muted'}>补 {money(r.forecast.replenish.qty)}（{({ pending: '待确认', confirmed: '已确认', dismissed: '不补', superseded: '已替代' } as Record<string, string>)[r.forecast.replenish.status]}）</div>}</td>
                    <td className="small">{r.history.map((h) => `${h.effectiveFrom} ${h.role}`).join(' → ')}</td>
                    {canPropose && (
                      <td>
                        <div className="form-row">
                          <select value={dr?.toRole ?? ''} onChange={(e) => setField(r.parentAsin, 'toRole', e.target.value)}>
                            <option value="">不调整</option>
                            {data.roles.filter((x) => x !== r.role).map((x) => <option key={x}>{x}</option>)}
                          </select>
                          {dr?.toRole && (
                            <>
                              <input placeholder="生效月（默认下月）" value={dr.effectiveFrom} onChange={(e) => setField(r.parentAsin, 'effectiveFrom', e.target.value)} />
                              <input placeholder="理由" value={dr.reason} onChange={(e) => setField(r.parentAsin, 'reason', e.target.value)} />
                            </>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {canPropose && Object.values(draft).some((v) => v.toRole) && (
        <div className="form-row">
          <input className="wide" placeholder="评审备注（可选）" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="primary" onClick={propose}>发起并提交组合评审</button>
        </div>
      )}

      <h3>月度组合评审</h3>
      <table className="compact clickable">
        <thead><tr><th>评审</th><th>月份</th><th>变更项</th><th>状态</th><th>审批层级</th><th>发起 / 批准</th></tr></thead>
        <tbody>
          {reviews.map((r) => (
            <tr key={r.id} className={sel === r.id ? 'selected' : ''} onClick={() => setSel(sel === r.id ? null : r.id)}>
              <td>#{r.id}</td><td>{r.period}</td><td>{r.items}</td><td><span className={`badge ${r.status}`}>{STATUS[r.status]}</span></td>
              <td className="small">{r.status === 'draft' ? '' : `${LEVEL[r.level]}${r.levelReason ? `（${r.levelReason}）` : ''}`}</td>
              <td className="small">{r.createdBy}{r.decidedBy ? ` / ${r.decidedBy}` : ''}</td>
            </tr>
          ))}
          {!reviews.length && <tr><td colSpan={6} className="muted">还没有组合评审。</td></tr>}
        </tbody>
      </table>
      {d && (
        <div className="card detail-card">
          <b>评审 #{d.id} · {STATUS[d.status]}</b> <span className="muted small">{d.note ?? ''}</span>
          <table className="compact">
            <thead><tr><th>父 ASIN</th><th>事业部</th><th>角色变更</th><th>建议</th><th>生效</th><th>理由</th></tr></thead>
            <tbody>
              {d.items.map((i) => (
                <tr key={i.parentAsin}><td><code>{i.parentAsin}</code> {i.parentName}</td><td>{i.buUnit}</td><td>{i.fromRole ?? '—'} → <b>{i.toRole}</b></td><td>{i.suggestedRole ?? '—'}</td><td>{i.effectiveFrom}</td><td>{i.reason}</td></tr>
              ))}
            </tbody>
          </table>
          {d.status === 'submitted' && canApprove(d.level) && (
            <div className="form-row">
              <span className="small">{LEVEL[d.level]}：{d.levelReason}</span>
              <button className="primary" onClick={() => act(() => post(`/api/strategy/reviews/${d.id}/approve`, {}), '已批准，联动已执行')}>批准并执行联动</button>
              <button onClick={() => { const n = window.prompt('驳回理由') ?? ''; void act(() => post(`/api/strategy/reviews/${d.id}/reject`, { note: n }), '已驳回'); }}>驳回</button>
            </div>
          )}
          {d.decision && <div className="small">批准 / 驳回意见：{d.decision}</div>}
          {d.linkage && (
            <>
              <h4>联动结果</h4>
              <ol className="small">
                <li>角色生效：{(d.linkage.roles as { parentAsin: string; from: string | null; to: string; effectiveFrom: string }[]).map((x) => `${x.parentAsin} ${x.from ?? '—'} → ${x.to}（${x.effectiveFrom} 起）`).join('；')}</li>
                <li>
                  资源额度草案：
                  {d.linkage.quotaDraft ? (
                    <>
                      <Link to={`/platform/config?type=resource_quota`}>{d.linkage.quotaDraft.schemeCode} 草稿（{d.linkage.quotaDraft.effectiveFrom} 生效）</Link>，
                      {d.linkage.quotaDraft.changes.map((c) => `${c.parentAsin} 月度广告预算 ${money(c.from)} → ${money(c.to)}`).join('；')}，待配置审批
                    </>
                  ) : '无变化'}
                </li>
                <li>目标草案：{d.linkage.targetDrafts.map((t) => `${t.period} ${t.rows} 个父 ASIN，销售额 ${money(t.sales)}、毛利 ${money(t.gross)}、广告费 ${money(t.adSpend)}`).join('；') || '未生成'}</li>
                <li>
                  激励适用范围：
                  {d.linkage.incentiveScope.length
                    ? d.linkage.incentiveScope.map((x) => `${x.schemeCode} ${x.schemeName} 自 ${x.period} ${x.change === 'removed' ? '不再计入' : '开始计入'} ${x.parentAsin}（适用角色：${x.applyRoles.join('、')}）`).join('；')
                    : '无变化'}
                </li>
                {d.linkage.notes.map((n) => <li key={n} className="muted">{n}</li>)}
              </ol>
            </>
          )}
          {!!d.targetDrafts.length && (
            <>
              <h4>
                目标草案{' '}
                {d.targetDrafts[0].publishedScope ? <span className="small muted">已发布为目标版本「{d.targetDrafts[0].publishedScope}」</span>
                  : canPropose && <button onClick={() => act(() => post(`/api/strategy/reviews/${d.id}/publish-targets`), '已发布为目标版本')}>发布为目标版本</button>}
              </h4>
              <table className="compact">
                <thead><tr><th>月份</th><th>父 ASIN</th><th>角色</th><th className="num">基准销售额</th><th className="num">目标销售额</th><th className="num">目标毛利</th><th className="num">广告费</th><th className="num">库存资金额度</th><th>依据</th></tr></thead>
                <tbody>
                  {d.targetDrafts.map((t) => (
                    <tr key={t.period + t.parentAsin}>
                      <td>{t.period}</td><td><code>{t.parentAsin}</code> {t.parentName}</td><td>{t.role}</td><td className="num">{money(t.baseSales)}</td><td className="num">{money(t.sales)}</td>
                      <td className="num">{money(t.gross)}</td><td className="num">{money(t.adSpend)}</td><td className="num">{t.inventoryQuota != null ? money(t.inventoryQuota) : ''}</td><td className="small wrap">{t.basis}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}
    </div>
  );
}
