import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { pickPeriod, qp, qpId } from '../lib/deeplink';

interface AttrSum { clicks: number; dpv: number; atc: number; orders: number; units: number; sales: number }
interface Campaign {
  id: number; code: string; name: string; channel: string; channelName: string; parentAsins: string[]; ownerEmpNo: string; ownerName: string;
  budget: number; startDate: string; endDate: string; tags: string[]; promoCodes: string[]; targetSales: number | null; planNote: string | null;
  status: string; statusName: string; phase: string; actualCost: number | null; reviewNote: string | null; decidedName: string | null; decidedAt: string | null; decisionNote: string | null;
  attr: AttrSum; costBasis: string; roas: number | null; cpa: number | null; achievement: number | null;
}
interface Detail extends Campaign {
  parentNames: { asin: string; name: string }[];
  windowEnd: string;
  daily: { day: string; clicks: number; orders: number; sales: number }[];
  byIdent: { ident: string; method: string; publisher: string; clicks: number; dpv: number; atc: number; orders: number; sales: number; cvr: number | null }[];
  unusedIdents: string[];
  edm: null | { sends: { sendDate: string; subject: string; delivered: number; opens: number; clicks: number; unsubs: number }[]; delivered: number; openRate: number | null; clickRate: number | null; unsubRate: number | null };
  can: { edit: boolean; submit: boolean; decide: boolean; decideBlock: string | null; close: boolean };
}
interface List { channels: Record<string, string>; me: { empNo: string; name: string } | null; canManage: boolean; canApprove: boolean; windowDays: number; rows: Campaign[] }
interface Person {
  empNo: string; name: string;
  edm: { sends: number; delivered: number; openRate: number | null; clickRate: number | null; unsubRate: number | null } | null;
  members: { platforms: number; net: number; joined: number; left: number; end: number; activeRate: number | null } | null;
  edmSales: number; edmOrders: number; campaignSales: number; campaignOrders: number;
  closed: { campaigns: number; cost: number; orders: number; cpa: number | null } | null;
}
interface Unlinked { ident: string; method: string; publisher: string; days: number; clicks: number; orders: number; sales: number; firstDay: string; lastDay: string }
interface Overview {
  periods: string[]; period: string | null;
  channels: { channel: string; channelName: string; campaigns: number; orders: number; sales: number; cost: number; roas: number | null }[];
  people: Person[];
  platforms: { platform: string; kind: string; ownerEmpNo: string; membersEnd: number; joined: number; left: number; active: number; activeRate: number | null; net: number }[];
  trend: { month: string; membersEnd: number; joined: number; left: number; active: number }[];
  unlinked: Unlinked[];
}

const pct = (x: number | null | undefined, d = 1) => (x == null ? '—' : `${(x * 100).toFixed(d)}%`);
const n0 = (x: number | null | undefined) => (x == null ? '—' : Math.round(x).toLocaleString('zh-CN'));
const yuan = (x: number | null | undefined) => (x == null ? '—' : `¥${Math.round(x).toLocaleString('zh-CN')}`);
const BADGE: Record<string, string> = { draft: 'draft', submitted: 'submitted', approved: 'approved', rejected: 'rejected', closed: 'confirmed' };
const METHOD: Record<string, string> = { tag: '标签', code: '优惠码', link: '链接' };
const EMPTY = { name: '', channel: 'edm', ownerEmpNo: '', parentAsins: '', budget: '', startDate: '', endDate: '', tags: '', promoCodes: '', targetSales: '', planNote: '' };
type Form = typeof EMPTY;

/** 站外营销与品牌（D13）：营销活动（计划 → 审批 → 结案复盘）、归因、月度指标、未关联标识。 */
export function Marketing() {
  const [tab, setTab] = useState(qp('tab') ?? 'campaigns');
  const [list, setList] = useState<List | null>(null);
  const [filter, setFilter] = useState({ status: '', channel: '' });
  const [sel, setSel] = useState<number | null>(qpId('campaign'));
  const [d, setD] = useState<Detail | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [editId, setEditId] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [close, setClose] = useState({ cost: '', review: '' });
  const [period, setPeriod] = useState('');
  const [ov, setOv] = useState<Overview | null>(null);
  const [msg, setMsg] = useState('');

  const loadList = () => {
    const q = new URLSearchParams(Object.entries(filter).filter(([, v]) => v));
    void api<List>(`/api/marketing/campaigns?${q}`).then(setList, (e) => setMsg((e as Error).message));
  };
  const loadDetail = (id: number | null = sel) => {
    if (id) void api<Detail>(`/api/marketing/campaigns/${id}`).then(setD, (e) => setMsg((e as Error).message));
    else setD(null);
  };
  useEffect(loadList, [filter]);
  useEffect(() => loadDetail(), [sel]);
  useEffect(() => {
    void api<Overview>(`/api/marketing/overview${period ? `?period=${period}` : ''}`).then((x) => {
      setOv(x);
      if (!period && x.period) {
        const p = pickPeriod(x.periods, x.period);
        if (p && p !== x.period) setPeriod(p);
      }
    }, (e) => setMsg((e as Error).message));
  }, [period]);

  const act = async (path: string, body: unknown, ok: string) => {
    setMsg('');
    try {
      const x = await api<Detail>(path, { method: 'POST', body: JSON.stringify(body) });
      setD(x);
      setMsg(ok);
      setNote('');
      loadList();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const save = async () => {
    if (!form) return;
    setMsg('');
    const body = {
      name: form.name, channel: form.channel, ownerEmpNo: form.ownerEmpNo || undefined, parentAsins: form.parentAsins.split(/[,，\s]+/).filter(Boolean),
      budget: Number(form.budget || 0), startDate: form.startDate, endDate: form.endDate, tags: form.tags, promoCodes: form.promoCodes,
      targetSales: form.targetSales ? Number(form.targetSales) : null, planNote: form.planNote,
    };
    try {
      const x = await api<Detail>(editId ? `/api/marketing/campaigns/${editId}` : '/api/marketing/campaigns', { method: editId ? 'PUT' : 'POST', body: JSON.stringify(body) });
      setForm(null);
      setEditId(null);
      setSel(x.id);
      setD(x);
      setMsg(`已保存草稿 ${x.code}，确认无误后提交审批`);
      loadList();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const edit = (c: Detail) => {
    setEditId(c.id);
    setForm({
      name: c.name, channel: c.channel, ownerEmpNo: c.ownerEmpNo, parentAsins: c.parentAsins.join(', '), budget: String(c.budget), startDate: c.startDate, endDate: c.endDate,
      tags: c.tags.join(', '), promoCodes: c.promoCodes.join(', '), targetSales: c.targetSales == null ? '' : String(c.targetSales), planNote: c.planNote ?? '',
    });
  };
  const f = (k: keyof Form) => ({ value: form?.[k] ?? '', onChange: (e: { target: { value: string } }) => setForm({ ...(form ?? EMPTY), [k]: e.target.value }) });
  const tot = (list?.rows ?? []).filter((r) => r.status === 'approved' || r.status === 'closed');

  return (
    <div>
      <h2>站外营销与品牌</h2>
      <p className="muted">
        营销活动先登记归因标识（Amazon Attribution 标签 / 专属优惠码），提交后由数据范围覆盖活动父 ASIN 的运营经理 / 总监审批（本人不能审批自己的活动）。
        归因明细按标识和日期窗口（活动期 + {list?.windowDays ?? 14} 天）归到活动；结束后负责人填写实际成本与复盘才算结案，获客成本只按已结案活动计。
        邮件打开率 / 点击率 / 退订率、会员净增长与活跃率、归因销售额按人进入 EDM / 社区岗位的<Link to="/performance/appraisal">绩效考核</Link>（专项指标“营销”）。数据经<Link to="/platform/ingest">导入中心</Link>「站外归因明细」「邮件发送统计」「会员与私域」导入，只含汇总，不含收件人与会员个人信息。
      </p>
      <div className="tabs">
        {[['campaigns', '营销活动'], ['monthly', '月度指标'], ['unlinked', `归因核对${ov?.unlinked.length ? `（${ov.unlinked.length}）` : ''}`]].map(([k, n]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{n}</button>
        ))}
      </div>
      {msg && <p className="notice">{msg}</p>}

      {tab === 'campaigns' && list && (
        <>
          <div className="stats">
            <div className="stat"><span>已批准 / 已结案活动</span><b>{tot.length}</b></div>
            <div className="stat"><span>预算 · 实际成本</span><b>{yuan(tot.reduce((s, r) => s + (r.actualCost ?? r.budget), 0))}</b><span className="small">未结案按预算</span></div>
            <div className="stat"><span>归因订单 · 销售额</span><b>{n0(tot.reduce((s, r) => s + r.attr.orders, 0))} · {yuan(tot.reduce((s, r) => s + r.attr.sales, 0))}</b></div>
            <div className={`stat ${list.rows.some((r) => r.phase === '待结案') ? 'warn' : ''}`}><span>待审批 · 待结案</span><b>{list.rows.filter((r) => r.status === 'submitted').length} · {list.rows.filter((r) => r.phase === '待结案').length}</b></div>
          </div>
          <div className="form-row">
            {list.canManage && <button className="primary" onClick={() => { setEditId(null); setForm({ ...EMPTY }); }}>新建活动</button>}
            状态 <select value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
              <option value="">全部</option>{Object.entries({ draft: '草稿', submitted: '待审批', approved: '已批准', rejected: '已驳回', closed: '已结案' }).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            渠道 <select value={filter.channel} onChange={(e) => setFilter({ ...filter, channel: e.target.value })}>
              <option value="">全部</option>{Object.entries(list.channels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          {form && (
            <div className="card detail-card">
              <b>{editId ? '修改活动' : '新建营销活动'}</b>
              <div className="form-grid">
                <label>活动名称<input {...f('name')} /></label>
                <label>渠道<select {...f('channel')}>{Object.entries(list.channels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
                {list.canApprove && <label>负责人工号（默认本人）<input {...f('ownerEmpNo')} placeholder={list.me?.empNo ?? ''} /></label>}
                <label>开始日期<input type="date" {...f('startDate')} /></label>
                <label>结束日期<input type="date" {...f('endDate')} /></label>
                <label>预算（元）<input {...f('budget')} /></label>
                <label>目标销售额（元，可空）<input {...f('targetSales')} /></label>
                <label>父 ASIN（逗号分隔，空 = 全店）<input {...f('parentAsins')} /></label>
                <label>Attribution 标签<input {...f('tags')} placeholder="如 EDM-XMAS-26" /></label>
                <label>专属优惠码<input {...f('promoCodes')} placeholder="如 XMAS15" /></label>
              </div>
              <div className="form-row"><input className="wide" {...f('planNote')} placeholder="活动方案：人群、内容、节奏" /></div>
              <div className="form-row">
                <button className="primary" onClick={() => void save()}>保存草稿</button>
                <button onClick={() => { setForm(null); setEditId(null); }}>取消</button>
              </div>
            </div>
          )}
          <div className="split">
            <div className="table-wrap">
              <table className="compact clickable">
                <thead><tr><th>状态</th><th>活动</th><th>档期</th><th className="num">预算 / 实际</th><th className="num">归因销售额</th><th className="num">ROAS</th><th className="num">获客成本</th><th className="num">达成</th></tr></thead>
                <tbody>
                  {list.rows.map((r) => (
                    <tr key={r.id} className={sel === r.id ? 'selected' : r.phase === '待结案' ? 'warn' : ''} onClick={() => setSel(r.id)}>
                      <td><span className={`badge ${BADGE[r.status]}`}>{r.phase}</span></td>
                      <td className="small"><b>{r.name}</b><div className="muted">{r.channelName} · {r.ownerName}</div></td>
                      <td className="small">{r.startDate.slice(5)} ~ {r.endDate.slice(5)}</td>
                      <td className="num">{yuan(r.budget)}<div className="small muted">{r.actualCost != null ? yuan(r.actualCost) : ''}</div></td>
                      <td className="num">{r.attr.orders ? yuan(r.attr.sales) : '—'}<div className="small muted">{r.attr.orders ? `${n0(r.attr.orders)} 单` : ''}</div></td>
                      <td className="num" title={`按${r.costBasis}`}>{r.attr.orders ? r.roas?.toFixed(2) ?? '—' : '—'}</td>
                      <td className="num" title={`按${r.costBasis}`}>{r.cpa != null ? `¥${r.cpa.toFixed(1)}` : '—'}{r.costBasis === '预算' && r.cpa != null && <div className="small muted">按预算</div>}</td>
                      <td className="num">{r.attr.orders ? pct(r.achievement, 0) : '—'}</td>
                    </tr>
                  ))}
                  {!list.rows.length && <tr><td colSpan={8} className="muted">没有营销活动。</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="panel">
              {!d && <p className="muted">点击左侧活动查看归因与操作。</p>}
              {d && (
                <>
                  <h3>{d.name} <span className={`badge ${BADGE[d.status]}`}>{d.phase}</span></h3>
                  <dl className="kv small" style={{ gridTemplateColumns: 'max-content 1fr max-content 1fr' }}>
                    <dt>编码</dt><dd><code>{d.code}</code></dd><dt>渠道 · 负责人</dt><dd>{d.channelName} · {d.ownerName}</dd>
                    <dt>档期</dt><dd>{d.startDate} ~ {d.endDate}</dd><dt>归因至</dt><dd>{d.windowEnd}</dd>
                    <dt>预算</dt><dd>{yuan(d.budget)}</dd><dt>目标销售额</dt><dd>{yuan(d.targetSales)}</dd>
                    <dt>标识</dt><dd>{[...d.tags, ...d.promoCodes].map((t) => <code key={t} style={{ marginRight: 4 }}>{t}</code>)}</dd>
                    <dt>父 ASIN</dt><dd>{d.parentNames.length ? d.parentNames.map((p) => p.name).join('、') : '全店'}</dd>
                  </dl>
                  {d.planNote && <p className="small">方案：{d.planNote}</p>}
                  {d.decidedName && <p className="small muted">{d.status === 'rejected' ? '驳回' : '批准'}：{d.decidedName} · {new Date(d.decidedAt!).toLocaleDateString('zh-CN')}{d.decisionNote ? ` · ${d.decisionNote}` : ''}</p>}
                  {!d.attr.orders && !d.attr.clicks ? <p className="small muted">还没有归因数据。</p> : <div className="stats">
                    <div className="stat"><span>归因订单</span><b>{n0(d.attr.orders)}</b><span className="small">点击 {n0(d.attr.clicks)} · 加购 {n0(d.attr.atc)}</span></div>
                    <div className="stat"><span>归因销售额</span><b>{yuan(d.attr.sales)}</b><span className="small">达成 {pct(d.achievement, 0)}</span></div>
                    <div className="stat"><span>ROAS · 获客成本</span><b>{d.roas?.toFixed(2) ?? '—'} · {d.cpa != null ? `¥${d.cpa.toFixed(1)}` : '—'}</b><span className="small">按{d.costBasis}</span></div>
                  </div>}
                  {d.byIdent.length > 0 && (
                    <table className="compact small">
                      <thead><tr><th>标识</th><th>发布商</th><th className="num">点击</th><th className="num">订单</th><th className="num">转化率</th><th className="num">销售额</th></tr></thead>
                      <tbody>{d.byIdent.map((r) => (
                        <tr key={`${r.ident}-${r.publisher}`}><td><code>{r.ident}</code> <span className="muted">{METHOD[r.method]}</span></td><td>{r.publisher}</td><td className="num">{n0(r.clicks)}</td><td className="num">{n0(r.orders)}</td><td className="num">{pct(r.cvr)}</td><td className="num">{yuan(r.sales)}</td></tr>
                      ))}</tbody>
                    </table>
                  )}
                  {d.unusedIdents.length > 0 && d.status !== 'draft' && d.startDate <= new Date().toISOString().slice(0, 10) && <p className="small warn">没有归因数据的标识：{d.unusedIdents.join('、')}（检查标签是否投放、优惠码是否生效）</p>}
                  {d.edm && (
                    <>
                      <p className="small"><b>邮件</b> 送达 {n0(d.edm.delivered)} · 打开率 {pct(d.edm.openRate)} · 点击率 {pct(d.edm.clickRate, 2)} · 退订率 <span className={d.edm.unsubRate != null && d.edm.unsubRate > 0.005 ? 'warn' : ''}>{pct(d.edm.unsubRate, 2)}</span></p>
                      <table className="compact small">
                        <thead><tr><th>发送日</th><th>邮件</th><th className="num">打开率</th><th className="num">点击率</th><th className="num">退订率</th></tr></thead>
                        <tbody>{d.edm.sends.map((s) => (
                          <tr key={s.sendDate + s.subject}><td>{s.sendDate.slice(5)}</td><td>{s.subject}</td><td className="num">{pct(s.opens / s.delivered)}</td><td className="num">{pct(s.clicks / s.delivered, 2)}</td><td className="num">{pct(s.unsubs / s.delivered, 2)}</td></tr>
                        ))}</tbody>
                      </table>
                    </>
                  )}
                  {d.status === 'closed' && <p className="small"><b>复盘</b>（实际成本 {yuan(d.actualCost)}）：{d.reviewNote}</p>}
                  <div className="form-row">
                    {d.can.edit && <button onClick={() => edit(d)}>修改</button>}
                    {d.can.submit && <button className="primary" onClick={() => void act(`/api/marketing/campaigns/${d.id}/submit`, {}, '已提交审批')}>提交审批</button>}
                  </div>
                  {d.status === 'submitted' && (d.can.decide ? (
                    <div className="form-row">
                      <input className="wide" style={{ width: 220 }} placeholder="审批意见（驳回必填）" value={note} onChange={(e) => setNote(e.target.value)} />
                      <button className="primary" onClick={() => void act(`/api/marketing/campaigns/${d.id}/decide`, { approve: true, note }, '已批准')}>批准</button>
                      <button onClick={() => void act(`/api/marketing/campaigns/${d.id}/decide`, { approve: false, note }, '已驳回')}>驳回</button>
                    </div>
                  ) : <p className="small muted">待审批{d.can.decideBlock ? `：${d.can.decideBlock}` : ''}</p>)}
                  {d.can.close && (
                    <div>
                      <p className="small"><b>结案复盘</b>：填写实际成本与复盘结论；归因窗口内的数据仍会继续计入。</p>
                      <div className="form-row"><input className="narrow" placeholder="实际成本" value={close.cost} onChange={(e) => setClose({ ...close, cost: e.target.value })} /></div>
                      <div className="form-row"><input className="wide" style={{ width: '100%' }} placeholder="复盘：做得好的、要改进的、下次怎么做" value={close.review} onChange={(e) => setClose({ ...close, review: e.target.value })} /></div>
                      <button className="primary" onClick={() => void act(`/api/marketing/campaigns/${d.id}/close`, { actualCost: close.cost === '' ? undefined : Number(close.cost), reviewNote: close.review }, '已结案')}>结案</button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}

      {tab !== 'campaigns' && ov && (
        <div className="form-row">
          月份 <select value={period || ov.period || ''} onChange={(e) => setPeriod(e.target.value)}>{ov.periods.map((p) => <option key={p} value={p}>{p}</option>)}</select>
        </div>
      )}

      {tab === 'monthly' && ov && (
        <>
          <h3>渠道（{ov.period}）</h3>
          <table className="compact">
            <thead><tr><th>渠道</th><th className="num">涉及活动</th><th className="num">当月成本</th><th className="num">归因订单</th><th className="num">归因销售额</th><th className="num">ROAS</th></tr></thead>
            <tbody>
              {ov.channels.map((c) => <tr key={c.channel}><td>{c.channelName}</td><td className="num">{c.campaigns}</td><td className="num">{yuan(c.cost)}</td><td className="num">{n0(c.orders)}</td><td className="num">{yuan(c.sales)}</td><td className="num">{c.roas?.toFixed(2) ?? '—'}</td></tr>)}
              {!ov.channels.length && <tr><td colSpan={6} className="muted">当月没有已批准的营销活动。</td></tr>}
            </tbody>
          </table>
          <p className="small muted">当月成本按活动天数摊到月份（未结案按预算）；归因销售额只计落在当月的部分，活动结束后的归因尾巴计入下月。</p>
          <h3>按人（考核取数）</h3>
          <table className="compact">
            <thead><tr><th>员工</th><th className="num">邮件送达</th><th className="num">打开率</th><th className="num">点击率</th><th className="num">退订率</th><th className="num">会员净增长</th><th className="num">活跃率</th><th className="num">EDM 归因销售额</th><th className="num">活动归因销售额</th><th className="num">获客成本（已结案）</th></tr></thead>
            <tbody>
              {ov.people.map((p) => (
                <tr key={p.empNo}>
                  <td>{p.name} <span className="muted small">{p.empNo}</span></td>
                  <td className="num">{n0(p.edm?.delivered)}<div className="small muted">{p.edm ? `${p.edm.sends} 次` : ''}</div></td>
                  <td className="num">{pct(p.edm?.openRate)}</td>
                  <td className="num">{pct(p.edm?.clickRate, 2)}</td>
                  <td className={`num ${p.edm?.unsubRate != null && p.edm.unsubRate > 0.004 ? 'warn' : ''}`}>{pct(p.edm?.unsubRate, 2)}</td>
                  <td className="num">{p.members ? n0(p.members.net) : '—'}<div className="small muted">{p.members ? `+${n0(p.members.joined)} / −${n0(p.members.left)}` : ''}</div></td>
                  <td className="num">{pct(p.members?.activeRate)}</td>
                  <td className="num">{p.edmSales ? yuan(p.edmSales) : '—'}</td>
                  <td className="num">{p.campaignSales ? yuan(p.campaignSales) : '—'}</td>
                  <td className="num">{p.closed?.cpa != null ? `¥${p.closed.cpa.toFixed(1)}` : '—'}<div className="small muted">{p.closed ? `${p.closed.campaigns} 个活动 · ${yuan(p.closed.cost)}` : ''}</div></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small muted">比率先聚合后相除（Σ 打开 ÷ Σ 送达）。退订率是打开率 / 点击率的护栏，活跃率是会员净增长的护栏，获客成本是归因销售额的护栏（见<Link to="/platform/metrics">指标中心</Link>“站外营销”）。</p>
          <h3>会员与私域</h3>
          <table className="compact">
            <thead><tr><th>平台</th><th>负责人</th><th className="num">期末会员</th><th className="num">新增</th><th className="num">流失</th><th className="num">净增长</th><th className="num">活跃率</th></tr></thead>
            <tbody>{ov.platforms.map((x) => <tr key={x.platform}><td>{x.platform} <span className="muted small">{x.kind === 'edm' ? '邮件列表' : '社群'}</span></td><td>{ov.people.find((p) => p.empNo === x.ownerEmpNo)?.name ?? x.ownerEmpNo}</td><td className="num">{n0(x.membersEnd)}</td><td className="num">{n0(x.joined)}</td><td className="num">{n0(x.left)}</td><td className="num">{n0(x.net)}</td><td className="num">{pct(x.activeRate)}</td></tr>)}</tbody>
          </table>
          {ov.trend.length > 1 && (
            <table className="compact small">
              <thead><tr><th>月份</th>{ov.trend.map((t) => <th key={t.month} className="num">{t.month}</th>)}</tr></thead>
              <tbody>
                <tr><td>期末会员（合计）</td>{ov.trend.map((t) => <td key={t.month} className="num">{n0(t.membersEnd)}</td>)}</tr>
                <tr><td>净增长</td>{ov.trend.map((t) => <td key={t.month} className="num">{n0(t.joined - t.left)}</td>)}</tr>
                <tr><td>活跃率</td>{ov.trend.map((t) => <td key={t.month} className="num">{pct(t.active / t.membersEnd)}</td>)}</tr>
              </tbody>
            </table>
          )}
        </>
      )}

      {tab === 'unlinked' && ov && (
        <>
          <p className="muted">下列标识在 {ov.period} 有归因数据，但不属于任何活动的归因窗口：销售额不会计入任何人的考核。补登到对应活动（草稿 / 驳回可改），或新建活动登记该标识。</p>
          <table className="compact">
            <thead><tr><th>标识</th><th>方式</th><th>发布商</th><th>日期</th><th className="num">点击</th><th className="num">订单</th><th className="num">销售额</th></tr></thead>
            <tbody>
              {ov.unlinked.map((u) => <tr key={u.ident + u.publisher} className="warn"><td><code>{u.ident}</code></td><td>{METHOD[u.method]}</td><td>{u.publisher}</td><td className="small">{u.firstDay} ~ {u.lastDay}（{u.days} 天）</td><td className="num">{n0(u.clicks)}</td><td className="num">{n0(u.orders)}</td><td className="num">{yuan(u.sales)}</td></tr>)}
              {!ov.unlinked.length && <tr><td colSpan={7} className="muted">当月归因标识都已关联到活动。</td></tr>}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
