import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { pickPeriod } from '../lib/deeplink';
import { api, getToken } from '../lib/api';
import { useSession } from '../lib/session';

interface Totals { current: number; deferredRelease: number; adjustment: number; total: number; people: number }
interface Payout { id: number; period: string; status: string; totals: Totals; createdAt: string; createdBy: string | null; approvedAt: string | null; approvedBy: string | null; paidAt: string | null; paidBy: string | null }
interface Line { empNo: string; name: string; position: string; scheme: string; sourcePeriod: string; kind: string; amount: number }

const money = (v: number) => (v ?? 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const STATUS: Record<string, string> = { pending: '待审批', approved: '已审批 · 待发放', paid: '已发放', cancelled: '已作废' };
const KIND: Record<string, string> = { current: '当期发放', deferred_release: '递延到期释放', adjustment: '申诉调整' };
const ts = (v: string | null) => (v ? String(v).slice(0, 16).replace('T', ' ') : '');

/** 发放批次：核算确认后由财务编制（当期 + 到期递延 + 申诉调整），审批人≠编制人，审批后发放并导出。 */
export function Payouts() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const [periods, setPeriods] = useState<string[]>([]);
  const [period, setPeriod] = useState('');
  const [list, setList] = useState<Payout[]>([]);
  const [sel, setSel] = useState<number | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    void api<string[]>('/api/metrics/periods').then((p) => {
      const asc = [...p].sort();
      setPeriods(asc);
      if (asc.length) setPeriod(pickPeriod(asc, asc[0])!);
    });
  }, []);
  const load = () => void api<Payout[]>('/api/incentive/payouts').then(setList, (e) => setMsg((e as Error).message));
  useEffect(load, []);
  useEffect(() => {
    if (sel) void api<Line[]>(`/api/incentive/payouts/${sel}/lines`).then(setLines);
    else setLines([]);
  }, [sel]);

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
  const post = (path: string, body: unknown = {}) => api<{ id: number }>(path, { method: 'POST', body: JSON.stringify(body) });
  const exportFile = async (id: number) => {
    const res = await fetch(`/api/incentive/payouts/${id}/export`, { headers: { Authorization: `Bearer ${getToken() ?? ''}` }, credentials: 'same-origin' });
    if (!res.ok) return setMsg(`导出失败：${res.statusText}`);
    const name = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'payout.xlsx');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await res.blob());
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const byPerson = [...lines.reduce((m, l) => {
    const p = m.get(l.empNo) ?? { name: l.name, position: l.position, current: 0, deferred: 0, adjustment: 0 };
    if (l.kind === 'current') p.current += l.amount;
    else if (l.kind === 'deferred_release') p.deferred += l.amount;
    else p.adjustment += l.amount;
    return m.set(l.empNo, p);
  }, new Map<string, { name: string; position: string; current: number; deferred: number; adjustment: number }>()).entries()];
  const cur = list.find((p) => p.id === sel);

  return (
    <div>
      <h2>提成发放</h2>
      <p className="muted">
        月度核算确认后编制发放批次：当期发放 + 发放时点已到的递延（季度、年终）+ 已改判的申诉调整，已进入有效批次的递延与调整不会重复发放。
        编制人与审批人分离（审批人先由运营总监岗位担任），审批后标记发放并导出 XLSX 交给薪资发放。
      </p>
      {has('l3.incentive.payout') && (
        <div className="form-row">
          月份 <select value={period} onChange={(e) => setPeriod(e.target.value)}>{periods.map((p) => <option key={p}>{p}</option>)}</select>
          <button className="primary" onClick={() => act(async () => setSel((await post('/api/incentive/payouts', { period })).id), `已编制 ${period} 发放批次，待审批`)}>编制发放批次</button>
        </div>
      )}
      {msg && <p className="notice">{msg}</p>}
      <table className="compact clickable">
        <thead>
          <tr><th>批次</th><th>月份</th><th>状态</th><th className="num">人数</th><th className="num">当期发放</th><th className="num">递延到期释放</th><th className="num">申诉调整</th><th className="num">本次发放合计</th><th>编制 / 审批 / 发放</th><th /></tr>
        </thead>
        <tbody>
          {list.map((p) => (
            <tr key={p.id} className={sel === p.id ? 'selected' : ''} onClick={() => setSel(sel === p.id ? null : p.id)}>
              <td>#{p.id}</td><td>{p.period}</td><td><span className={`badge ${p.status}`}>{STATUS[p.status]}</span></td>
              <td className="num">{p.totals.people}</td><td className="num">{money(p.totals.current)}</td><td className="num">{money(p.totals.deferredRelease)}</td>
              <td className="num">{p.totals.adjustment ? money(p.totals.adjustment) : ''}</td><td className="num"><b>{money(p.totals.total)}</b></td>
              <td className="small">
                {p.createdBy} {ts(p.createdAt)}
                {p.approvedBy && <><br />审批 {p.approvedBy} {ts(p.approvedAt)}</>}
                {p.paidBy && <><br />发放 {p.paidBy} {ts(p.paidAt)}</>}
              </td>
              <td onClick={(e) => e.stopPropagation()}>
                {p.status === 'pending' && has('l3.incentive.payout_approve') && <button className="primary" onClick={() => act(() => post(`/api/incentive/payouts/${p.id}/approve`), '已审批')}>审批</button>}
                {p.status === 'pending' && has('l3.incentive.payout') && <button onClick={() => act(() => post(`/api/incentive/payouts/${p.id}/cancel`), '已作废，可重新编制')}>作废</button>}
                {p.status === 'approved' && has('l3.incentive.payout') && <button className="primary" onClick={() => act(() => post(`/api/incentive/payouts/${p.id}/paid`), '已标记发放')}>标记已发放</button>}
                {p.status !== 'cancelled' && <button onClick={() => exportFile(p.id)}>导出 XLSX</button>}
              </td>
            </tr>
          ))}
          {!list.length && <tr><td colSpan={10} className="muted">还没有发放批次。</td></tr>}
        </tbody>
      </table>
      {cur && (
        <>
          <h3>批次 #{cur.id} · 按人汇总</h3>
          <table className="compact">
            <thead><tr><th>员工</th><th>岗位</th><th className="num">当期发放</th><th className="num">递延到期释放</th><th className="num">申诉调整</th><th className="num">合计</th><th /></tr></thead>
            <tbody>
              {byPerson.map(([empNo, p]) => (
                <tr key={empNo}>
                  <td>{p.name} <span className="muted">{empNo}</span></td><td>{p.position}</td>
                  <td className="num">{p.current ? money(p.current) : ''}</td><td className="num">{p.deferred ? money(p.deferred) : ''}</td><td className="num">{p.adjustment ? money(p.adjustment) : ''}</td>
                  <td className="num"><b>{money(p.current + p.deferred + p.adjustment)}</b></td>
                  <td><Link to={`/incentive/detail?period=${cur.period}&empNo=${empNo}`}>明细</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>明细行</h3>
          <table className="compact">
            <thead><tr><th>员工</th><th>方案</th><th>来源期间</th><th>类型</th><th className="num">金额</th></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}><td>{l.name} <span className="muted">{l.empNo}</span></td><td>{l.scheme}</td><td>{l.sourcePeriod}</td><td>{KIND[l.kind]}</td><td className="num">{money(l.amount)}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
