import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useSession } from '../lib/session';

interface Owner { role: string; empNo?: string; name?: string; ratio: number }
interface Parent { asin: string; name: string; category: string; shopCode: string; buUnit: string; listings: number; owners: Owner[] }
interface Hist { id: string; role: string; empNo?: string; name?: string; ratio: number; validFrom: string; validTo: string | null; reason: string | null }
interface Listing { msku: string; asin: string; sku: string; name: string }

const today = () => new Date().toISOString().slice(0, 10);

export function Products() {
  const { user } = useSession();
  const canEdit = !!user && (user.permissions.includes('*') || user.permissions.includes('platform.mdm.ownership.edit'));
  const [on, setOn] = useState(today());
  const [rows, setRows] = useState<Parent[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [hist, setHist] = useState<Hist[]>([]);
  const [listings, setListings] = useState<Listing[]>([]);
  const [roles, setRoles] = useState<string[]>([]);
  const [form, setForm] = useState({ role: '主运营', fromEmpNo: '', toEmpNo: '', date: today() });
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const load = () => api<Parent[]>(`/api/mdm/parent-asins?on=${on}`).then(setRows, (e) => setError(e.message));
  useEffect(() => void load(), [on]);
  useEffect(() => void api<{ code: string }[]>('/api/mdm/ownership-roles').then((r) => setRoles(r.map((x) => x.code))), []);
  useEffect(() => {
    if (!sel) return;
    void api<Hist[]>(`/api/mdm/ownerships?objectType=parent_asin&objectId=${sel}`).then(setHist);
    void api<Listing[]>(`/api/mdm/listings?parentAsin=${sel}`).then(setListings);
  }, [sel]);

  const handover = async () => {
    try {
      await api('/api/mdm/ownerships/handover', { method: 'POST', body: JSON.stringify({ objectType: 'parent_asin', objectId: sel, ...form }) });
      setMsg('交接完成：交接日前归交出人，交接日起归接收人');
      void load();
      void api<Hist[]>(`/api/mdm/ownerships?objectType=parent_asin&objectId=${sel}`).then(setHist);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  if (error) return <p className="error">{error}</p>;
  return (
    <div>
      <h2>产品与责任归属</h2>
      <p className="muted">
        责任归属以 eComm 为准（PRD v2.0 第 7 章），同时驱动数据权限、业绩归属、绩效取数与待办派发。列表按你的数据范围过滤。
        查看日期 <input type="date" value={on} onChange={(e) => setOn(e.target.value)} />
      </p>
      <div className="split">
        <table className="clickable">
          <thead><tr><th>父 ASIN</th><th>名称</th><th>品类</th><th>店铺</th><th>Listing</th><th>当日负责人</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.asin} className={sel === r.asin ? 'selected' : ''} onClick={() => setSel(r.asin)}>
                <td><code>{r.asin}</code></td><td>{r.name}</td><td>{r.category}</td><td>{r.shopCode}</td><td>{r.listings}</td>
                <td>{r.owners.map((o) => `${o.role}：${o.name}${o.ratio < 1 ? ` ${o.ratio * 100}%` : ''}`).join('；')}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={6} className="muted">你的数据范围内没有产品</td></tr>}
          </tbody>
        </table>
        {sel && (
          <div className="panel">
            <h3>{sel} · 归属历史</h3>
            <table>
              <thead><tr><th>角色</th><th>员工</th><th>比例</th><th>生效</th><th>失效</th><th>原因</th></tr></thead>
              <tbody>{hist.map((h) => <tr key={h.id}><td>{h.role}</td><td>{h.name}</td><td>{h.ratio * 100}%</td><td>{h.validFrom}</td><td>{h.validTo ?? '—'}</td><td>{h.reason}</td></tr>)}</tbody>
            </table>
            <h3>Listing</h3>
            <table>
              <thead><tr><th>MSKU</th><th>ASIN</th><th>SKU</th><th>品名</th></tr></thead>
              <tbody>{listings.map((l) => <tr key={l.msku}><td><code>{l.msku}</code></td><td>{l.asin}</td><td>{l.sku}</td><td>{l.name}</td></tr>)}</tbody>
            </table>
            {canEdit && (
              <>
                <h3>交接</h3>
                <div className="form-row">
                  <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>{roles.map((r) => <option key={r}>{r}</option>)}</select>
                  <input placeholder="交出人工号" value={form.fromEmpNo} onChange={(e) => setForm({ ...form, fromEmpNo: e.target.value })} />
                  <input placeholder="接收人工号" value={form.toEmpNo} onChange={(e) => setForm({ ...form, toEmpNo: e.target.value })} />
                  <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
                  <button onClick={() => void handover()}>提交交接</button>
                </div>
                {msg && <p className="notice">{msg}</p>}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
