import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { download, readBase64 } from '../lib/files';
import { useSession } from '../lib/session';

interface TypeSpec { code: string; name: string; slaDays: number; stdHours: number | null; subtypes: string[]; assignees: { empNo: string; name: string }[] }
interface Row {
  id: number; type: string; typeName: string; subtype: string | null; title: string; parentAsin: string | null; priority: string; requesterName: string; assigneeName: string | null;
  status: string; statusName: string; dueDate: string; reworkCount: number; overdue: boolean; createdAt: string; closedAt: string | null; onTime: boolean | null;
}
interface Detail extends Row {
  detail: string | null; expectedDate: string | null; slaDays: number;
  deliverables: { id: number; version: number; fileName: string | null; size: number | null; link: string | null; note: string | null; deliveredBy: string; deliveredAt: string; verdict: string | null; verdictNote: string | null; verdictBy: string | null }[];
  events: { action: string; statusTo: string | null; note: string | null; actorName: string; at: string }[];
  can: Record<'claim' | 'assign' | 'start' | 'deliver' | 'review' | 'cancel', boolean>;
  assignees: { empNo: string; name: string }[];
}
interface Stats {
  period: string; periods: string[];
  people: { empNo: string; name: string; closed: number; onTimeRate: number | null; reworkRate: number | null; reworkTimes: number; avgCycleDays: number | null; stdHours: number; reports: number; open: number; overdue: number }[];
  byType: { type: string; typeName: string; created: number; closed: number; onTimeRate: number | null; reworkRate: number | null; avgCycleDays: number | null }[];
}

const STATUS_BADGE: Record<string, string> = { open: 'draft', assigned: 'scheduled', in_progress: 'computed', delivered: 'submitted', closed: 'confirmed', cancelled: 'superseded' };
const ACTION: Record<string, string> = { created: '发起', claimed: '领取', assigned: '指派', reassigned: '改派', started: '开始处理', delivered: '交付', rework: '退回返工', accepted: '验收通过', cancelled: '取消' };
const pct = (x: number | null) => (x == null ? '—' : `${Math.round(x * 1000) / 10}%`);
const ts = (s: string | null) => (s ? new Date(s).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');

/** 任务与工单：需求单发起 → 领取 / 指派 → 交付 → 验收或返工；交付统计供交付型岗位 KPI。 */
export function Tickets() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const [qs, setQs] = useSearchParams();
  const sel = Number(qs.get('id')) || null;
  const [scope, setScope] = useState('mine');
  const [rows, setRows] = useState<Row[]>([]);
  const [types, setTypes] = useState<TypeSpec[]>([]);
  const [d, setD] = useState<Detail | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [period, setPeriod] = useState('');
  const [msg, setMsg] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [f, setF] = useState({ type: 'design', subtype: '', title: '', detail: '', parentAsin: '', priority: 'P2', expectedDate: '', assigneeEmpNo: '' });
  const [act, setAct] = useState({ note: '', link: '', assignee: '' });
  const [file, setFile] = useState<File | null>(null);

  const load = () => {
    if (scope === 'stats') void api<Stats>(`/api/tickets/stats?period=${period || new Date().toISOString().slice(0, 7)}`).then((s) => { setStats(s); if (!period) setPeriod(s.period); }, (e) => setMsg((e as Error).message));
    else void api<Row[]>(`/api/tickets?scope=${scope}`).then(setRows, (e) => setMsg((e as Error).message));
  };
  useEffect(load, [scope, period]);
  useEffect(() => void api<{ types: TypeSpec[] }>('/api/tickets/types').then((x) => setTypes(x.types)), []);
  useEffect(() => {
    if (sel) void api<Detail>(`/api/tickets/${sel}`).then((x) => { setD(x); setAct({ note: '', link: '', assignee: '' }); setFile(null); }, (e) => setMsg((e as Error).message));
    else setD(null);
  }, [sel]);

  const run = async (path: string, body: unknown, ok: string) => {
    setMsg('');
    try {
      const x = await api<Detail>(path, { method: 'POST', body: JSON.stringify(body) });
      setD(x);
      setAct({ note: '', link: '', assignee: '' });
      setFile(null);
      setMsg(ok);
      load();
      return x;
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const create = async () => {
    const body = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== ''));
    const x = await run('/api/tickets', body, '已发起需求单');
    if (x) {
      setShowNew(false);
      setF({ ...f, title: '', detail: '' });
      setQs({ id: String(x.id) });
    }
  };
  const deliver = async () => {
    const body: Record<string, unknown> = { note: act.note, link: act.link || undefined };
    if (file) Object.assign(body, { fileName: file.name, mime: file.type, content: await readBase64(file) });
    await run(`/api/tickets/${d!.id}/deliver`, body, '已交付，待发起人验收');
  };
  const t = types.find((x) => x.code === f.type);
  const tabs: [string, string][] = [['mine', '与我相关'], ['requested', '我发起的'], ['assigned', '我承接的'], ['pool', '待领取'], ...(has('platform.ticket.view_all') ? ([['all', '全部']] as [string, string][]) : []), ['stats', '交付统计']];
  return (
    <div>
      <h2>任务与工单</h2>
      <p className="muted">设计、文案、数据分析等交付型工作走需求单：发起人填写需求与期望日期，交付岗位领取（或发起人指派），交付后由发起人验收，不通过退回返工。应交付日 = 发起日 + 类型时限 × 优先级系数（不早于期望日期）；准时交付率、返工率按关闭月份计入交付人的绩效专项指标「任务工单」。</p>
      <div className="form-row">
        <div className="tabs">{tabs.map(([k, n]) => <button key={k} className={scope === k ? 'on' : ''} onClick={() => setScope(k)}>{n}</button>)}</div>
        <button className="primary" onClick={() => setShowNew(!showNew)}>发起需求单</button>
      </div>
      {msg && <p className="notice">{msg}</p>}
      {showNew && (
        <div className="card detail-card">
          <div className="form-row">
            类型 <select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value, subtype: '', assigneeEmpNo: '' })}>{types.map((x) => <option key={x.code} value={x.code}>{x.name}（{x.slaDays} 天）</option>)}</select>
            {!!t?.subtypes.length && <>子类型 <select value={f.subtype} onChange={(e) => setF({ ...f, subtype: e.target.value })}><option value="">—</option>{t.subtypes.map((s) => <option key={s}>{s}</option>)}</select></>}
            优先级 <select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>{['P1', 'P2', 'P3'].map((p) => <option key={p}>{p}</option>)}</select>
            期望日期 <input type="date" value={f.expectedDate} onChange={(e) => setF({ ...f, expectedDate: e.target.value })} />
            交付人 <select value={f.assigneeEmpNo} onChange={(e) => setF({ ...f, assigneeEmpNo: e.target.value })}><option value="">待领取</option>{t?.assignees.map((a) => <option key={a.empNo} value={a.empNo}>{a.name}</option>)}</select>
          </div>
          <div className="form-row">
            <input className="wide" placeholder="需求标题" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
            <input placeholder="关联父 ASIN（可选）" value={f.parentAsin} onChange={(e) => setF({ ...f, parentAsin: e.target.value })} />
          </div>
          <textarea className="wide" rows={3} placeholder="需求说明：目的、尺寸 / 字数、参考、卖点…" value={f.detail} onChange={(e) => setF({ ...f, detail: e.target.value })} />
          <div className="form-row"><button className="primary" onClick={() => void create()}>提交</button></div>
        </div>
      )}

      {scope !== 'stats' && (
        <table className="compact clickable">
          <thead><tr><th>#</th><th>需求</th><th>类型</th><th>发起人</th><th>交付人</th><th>优先级</th><th>应交付</th><th>状态</th><th className="num">返工</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={`${sel === r.id ? 'selected' : ''} ${r.overdue ? 'warn' : ''}`} onClick={() => setQs(sel === r.id ? {} : { id: String(r.id) })}>
                <td className="muted">{r.id}</td><td>{r.title}</td><td>{r.typeName}{r.subtype ? ` · ${r.subtype}` : ''}</td><td>{r.requesterName}</td><td>{r.assigneeName ?? <span className="muted">待领取</span>}</td>
                <td>{r.priority}</td><td>{r.dueDate}{r.overdue ? ' 逾期' : ''}{r.status === 'closed' && r.onTime === false ? <span className="small warn"> 超时</span> : ''}</td>
                <td><span className={`badge ${STATUS_BADGE[r.status]}`}>{r.statusName}</span></td><td className="num">{r.reworkCount || ''}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={9} className="muted">没有需求单。</td></tr>}
          </tbody>
        </table>
      )}

      {scope !== 'stats' && d && (
        <div className="card detail-card">
          <b>#{d.id} {d.title}</b> <span className={`badge ${STATUS_BADGE[d.status]}`}>{d.statusName}</span>
          <p className="small muted">
            {d.typeName}{d.subtype ? ` · ${d.subtype}` : ''} · {d.priority} · 发起人 {d.requesterName} · 交付人 {d.assigneeName ?? '待领取'} · 时限 {d.slaDays} 天 · 应交付 {d.dueDate}
            {d.expectedDate ? ` · 期望 ${d.expectedDate}` : ''}{d.parentAsin ? ` · ${d.parentAsin}` : ''}{d.reworkCount ? ` · 已返工 ${d.reworkCount} 次` : ''}
          </p>
          {d.detail && <p className="small">{d.detail}</p>}
          {!!d.deliverables.length && (
            <table className="compact">
              <thead><tr><th>版本</th><th>交付物</th><th>说明</th><th>交付</th><th>验收</th></tr></thead>
              <tbody>
                {d.deliverables.map((x) => (
                  <tr key={x.id}>
                    <td>v{x.version}</td>
                    <td>
                      {x.fileName && <a href="#" onClick={(e) => { e.preventDefault(); void download(`/api/tickets/${d.id}/deliverables/${x.id}/file`, x.fileName!).catch((er) => setMsg((er as Error).message)); }}>{x.fileName}</a>}
                      {x.link && <a href={x.link} target="_blank" rel="noreferrer"> {x.link}</a>}
                    </td>
                    <td className="small">{x.note ?? ''}</td><td className="small">{x.deliveredBy} {ts(x.deliveredAt)}</td>
                    <td className="small">{x.verdict === 'accepted' ? <span className="ok">通过</span> : x.verdict === 'rework' ? <span className="warn">返工：{x.verdictNote}</span> : '待验收'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <ol className="small">{d.events.map((e, i) => <li key={i}>{ts(e.at)} {e.actorName} {ACTION[e.action] ?? e.action}{e.note ? `：${e.note}` : ''}</li>)}</ol>
          <div className="form-row">
            {d.can.claim && <button className="primary" onClick={() => void run(`/api/tickets/${d.id}/claim`, {}, '已领取')}>领取</button>}
            {d.can.start && <button className="primary" onClick={() => void run(`/api/tickets/${d.id}/start`, {}, '已开始处理')}>开始处理</button>}
            {d.can.assign && (
              <>
                <select value={act.assignee} onChange={(e) => setAct({ ...act, assignee: e.target.value })}><option value="">选择交付人</option>{d.assignees.map((a) => <option key={a.empNo} value={a.empNo}>{a.name}</option>)}</select>
                <button onClick={() => void run(`/api/tickets/${d.id}/assign`, { empNo: act.assignee, note: act.note }, '已指派')}>{d.assigneeName ? '改派' : '指派'}</button>
              </>
            )}
          </div>
          {(d.can.deliver || d.can.review || d.can.cancel) && (
            <div className="form-row">
              <input className="wide" placeholder={d.can.review ? '验收意见（退回返工时必填）' : d.can.deliver ? '交付说明' : '取消原因'} value={act.note} onChange={(e) => setAct({ ...act, note: e.target.value })} />
              {d.can.deliver && (
                <>
                  <input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
                  <input placeholder="或网盘链接 https://…" value={act.link} onChange={(e) => setAct({ ...act, link: e.target.value })} />
                  <button className="primary" onClick={() => void deliver()}>提交交付</button>
                </>
              )}
              {d.can.review && (
                <>
                  <button className="primary" onClick={() => void run(`/api/tickets/${d.id}/review`, { accept: true, note: act.note }, '验收通过，需求单已关闭')}>验收通过</button>
                  <button onClick={() => void run(`/api/tickets/${d.id}/review`, { accept: false, note: act.note }, '已退回返工')}>退回返工</button>
                </>
              )}
              {d.can.cancel && <button onClick={() => void run(`/api/tickets/${d.id}/cancel`, { note: act.note }, '已取消')}>取消需求单</button>}
            </div>
          )}
        </div>
      )}

      {scope === 'stats' && stats && (
        <>
          <div className="form-row">月份（按关闭月份） <select value={period} onChange={(e) => setPeriod(e.target.value)}>{[...new Set([stats.period, ...stats.periods])].map((p) => <option key={p}>{p}</option>)}</select></div>
          <h3>按交付人</h3>
          <table className="compact">
            <thead><tr><th>交付人</th><th className="num">完成单数</th><th className="num">准时交付率</th><th className="num">返工率</th><th className="num">返工次数</th><th className="num">平均周期</th><th className="num">标准工时</th><th className="num">固化报表</th><th className="num">在途</th><th className="num">逾期</th></tr></thead>
            <tbody>
              {stats.people.map((p) => (
                <tr key={p.empNo}>
                  <td>{p.name} <span className="muted">{p.empNo}</span></td><td className="num">{p.closed}</td><td className={`num ${p.onTimeRate != null && p.onTimeRate < 0.85 ? 'warn' : ''}`}>{pct(p.onTimeRate)}</td>
                  <td className={`num ${p.reworkRate != null && p.reworkRate > 0.2 ? 'warn' : ''}`}>{pct(p.reworkRate)}</td><td className="num">{p.reworkTimes}</td><td className="num">{p.avgCycleDays == null ? '—' : `${p.avgCycleDays} 天`}</td>
                  <td className="num">{p.stdHours}</td><td className="num">{p.reports}</td><td className="num">{p.open}</td><td className={`num ${p.overdue ? 'warn' : ''}`}>{p.overdue}</td>
                </tr>
              ))}
              {!stats.people.length && <tr><td colSpan={10} className="muted">该月没有关闭的需求单。</td></tr>}
            </tbody>
          </table>
          {!!stats.byType.length && (
            <>
              <h3>按类型</h3>
              <table className="compact">
                <thead><tr><th>类型</th><th className="num">新发起</th><th className="num">关闭</th><th className="num">准时交付率</th><th className="num">返工率</th><th className="num">平均周期</th></tr></thead>
                <tbody>{stats.byType.map((x) => <tr key={x.type}><td>{x.typeName}</td><td className="num">{x.created}</td><td className="num">{x.closed}</td><td className="num">{pct(x.onTimeRate)}</td><td className="num">{pct(x.reworkRate)}</td><td className="num">{x.avgCycleDays == null ? '—' : `${x.avgCycleDays} 天`}</td></tr>)}</tbody>
              </table>
            </>
          )}
          <p className="small muted">考核方案可引用专项指标：类型「任务工单」，键 交付准时率 / 返工率 / 平均周期天数 / 完成单数 / 标准工时 / 固化报表数（按工号匹配）。</p>
        </>
      )}
    </div>
  );
}
