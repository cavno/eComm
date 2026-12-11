import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useSession } from '../lib/session';

interface Action {
  id: number; packId: number | null; period: string; title: string; detail: string | null; sourceKind: string; sourceRef: string | null; ownerEmpNo: string; ownerName: string;
  dueDate: string; status: string; result: string | null; createdByName: string | null; verifiedBy: string | null; verifyNote: string | null;
}
interface Detail extends Action { statusLabel: string; updates: { statusFrom: string | null; statusTo: string | null; note: string; actorName: string; at: string }[] }

const STATUS: Record<string, string> = { open: '待开始', in_progress: '进行中', done: '已完成 · 待验收', verified: '已验收', dropped: '已取消' };
const KIND: Record<string, string> = { variance: '偏差', anomaly: '异常 ASIN', hypothesis: '战略假设', deviation: '角色执行', incentive: '激励健康度', manual: '手工' };
const today = () => new Date().toISOString().slice(0, 10);

/** 行动项：责任人推进与填写结果；指派人跟踪；复盘负责人验收。 */
export function Actions() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const [qs, setQs] = useSearchParams();
  const sel = Number(qs.get('id')) || null;
  const [scope, setScope] = useState(has('l3.review.assign') ? 'all' : 'mine');
  const [rows, setRows] = useState<Action[]>([]);
  const [d, setD] = useState<Detail | null>(null);
  const [f, setF] = useState({ note: '', result: '' });
  const [msg, setMsg] = useState('');
  const load = () => void api<Action[]>(`/api/review/actions?scope=${scope}`).then(setRows);
  useEffect(load, [scope]);
  useEffect(() => {
    if (sel) api<Detail>(`/api/review/actions/${sel}`).then((x) => { setD(x); setF({ note: '', result: x.result ?? '' }); }, (e) => setMsg((e as Error).message));
    else setD(null);
  }, [sel]);
  const act = async (path: string, body: unknown, ok: string) => {
    setMsg('');
    try {
      const x = await api<Detail>(path, { method: 'POST', body: JSON.stringify(body) });
      setD(x);
      setF({ note: '', result: x.result ?? '' });
      setMsg(ok);
      load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const open = rows.filter((r) => !['verified', 'dropped'].includes(r.status));
  return (
    <div>
      <h2>行动项</h2>
      <p className="muted">复盘产生的行动项：责任人推进并填写结果，下次复盘由复盘负责人验收（验收人不能是责任人），不通过退回进行中。来源见 <Link to="/review/packs">月度复盘包</Link>。</p>
      <div className="form-row">
        {has('l3.review.assign') && (
          <div className="tabs">
            <button className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>全部</button>
            <button className={scope === 'mine' ? 'on' : ''} onClick={() => setScope('mine')}>我负责的</button>
          </div>
        )}
        <span className="small muted">未关闭 {open.length} · 逾期 {open.filter((r) => r.dueDate < today() && r.status !== 'done').length}</span>
      </div>
      {msg && <p className="notice">{msg}</p>}
      <table className="compact clickable">
        <thead><tr><th>行动项</th><th>来源</th><th>复盘期间</th><th>责任人</th><th>截止</th><th>状态</th><th>结果</th></tr></thead>
        <tbody>
          {rows.map((r) => {
            const overdue = !['done', 'verified', 'dropped'].includes(r.status) && r.dueDate < today();
            return (
              <tr key={r.id} className={`${sel === r.id ? 'selected' : ''} ${overdue ? 'warn' : ''}`} onClick={() => setQs(sel === r.id ? {} : { id: String(r.id) })}>
                <td>{r.title}</td><td>{KIND[r.sourceKind]}{r.sourceRef ? ` · ${r.sourceRef}` : ''}</td><td>{r.period}</td><td>{r.ownerName} <span className="muted">{r.ownerEmpNo}</span></td>
                <td>{r.dueDate}{overdue ? ' 逾期' : ''}</td><td><span className={`badge ${r.status === 'verified' ? 'confirmed' : r.status === 'done' ? 'scheduled' : r.status === 'dropped' ? 'superseded' : 'computed'}`}>{STATUS[r.status]}</span></td><td className="small">{r.result ?? ''}</td>
              </tr>
            );
          })}
          {!rows.length && <tr><td colSpan={7} className="muted">没有行动项。</td></tr>}
        </tbody>
      </table>
      {d && (
        <div className="card detail-card">
          <b>{d.title}</b> <span className="muted small">#{d.id} · {d.period} 复盘 · 指派人 {d.createdByName ?? '—'} · 责任人 {d.ownerName} · 截止 {d.dueDate} · {d.statusLabel}</span>
          {d.detail && <p className="small">{d.detail}</p>}
          {d.result && <p className="small"><b>结果：</b>{d.result}</p>}
          {d.verifyNote && <p className="small"><b>验收意见：</b>{d.verifyNote}{d.verifiedBy ? `（${d.verifiedBy}）` : ''}</p>}
          <ol className="small">{d.updates.map((u, i) => <li key={i}>{String(u.at).slice(0, 16).replace('T', ' ')} {u.actorName}：{u.statusTo && u.statusTo !== u.statusFrom ? `【${STATUS[u.statusTo]}】` : ''}{u.note}</li>)}</ol>
          {!['verified', 'dropped'].includes(d.status) && (
            <div className="form-row">
              <input className="wide" placeholder="进展说明" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
              {d.status !== 'done' && <input className="wide" placeholder="结果（完成时必填：做了什么、数据变化）" value={f.result} onChange={(e) => setF({ ...f, result: e.target.value })} />}
              {d.status === 'open' && <button onClick={() => act(`/api/review/actions/${d.id}/progress`, { status: 'in_progress', note: f.note }, '已开始')}>开始</button>}
              {d.status !== 'done' && <button onClick={() => act(`/api/review/actions/${d.id}/progress`, { note: f.note }, '已记录进展')}>记录进展</button>}
              {d.status !== 'done' && <button className="primary" onClick={() => act(`/api/review/actions/${d.id}/progress`, { status: 'done', note: f.note || '完成', result: f.result }, '已完成，待下次复盘验收')}>标记完成</button>}
              {d.status === 'done' && has('l3.review.manage') && (
                <>
                  <button className="primary" onClick={() => act(`/api/review/actions/${d.id}/verify`, { accept: true, note: f.note }, '验收通过')}>验收通过</button>
                  <button onClick={() => act(`/api/review/actions/${d.id}/verify`, { accept: false, note: f.note }, '验收不通过，已退回')}>不通过</button>
                </>
              )}
              {d.status !== 'done' && has('l3.review.assign') && <button onClick={() => act(`/api/review/actions/${d.id}/progress`, { status: 'dropped', note: f.note }, '已取消')}>取消</button>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
