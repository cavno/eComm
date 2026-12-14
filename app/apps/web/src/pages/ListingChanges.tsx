import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';

interface Change {
  shop: string; day: string; prev: string; msku: string; asin: string; parentAsin: string | null; parentName: string | null;
  field: string; fieldName: string; before: string | number | null; after: string | number | null; pct: number | null; flags: string[];
}
interface Resp {
  from: string; to: string; source: string;
  settings: { watch_fields: string[]; price_change_alert: number; month_end_days: number; inactive_statuses: string[] };
  snapshots: { shop: string; snapDate: string; listings: number }[];
  summary: { changes: number; byField: { field: string; name: string; n: number }[]; priceChanges: number; bigPrice: number; monthEndPrice: number; monthEndShare: number | null; inactive: number };
  parents: { parentAsin: string | null; parentName: string | null; changes: number; price: number; inactive: number }[];
  total: number;
  rows: Change[];
}

const FLAGS: Record<string, [string, string]> = {
  big_price: ['大幅调价', 'pending'],
  month_end: ['月末调价', 'pending'],
  inactive: ['不可售', 'rejected'],
  reactivated: ['恢复在售', 'paid'],
  asin_changed: ['ASIN 变更', 'rejected'],
};
const show = (v: string | number | null) => (v == null || v === '' ? <span className="muted">—</span> : typeof v === 'number' ? v.toFixed(2) : v);

/** D2 Listing 变更日志（SP-API S3）：每日全部 Listing 报告快照，相邻快照逐字段比较。 */
export function ListingChanges() {
  const [qs, setQs] = useSearchParams();
  const [d, setD] = useState<Resp | null>(null);
  const [msg, setMsg] = useState('');
  const keys = ['from', 'to', 'shop', 'parent', 'field', 'flag'] as const;
  const q = Object.fromEntries(keys.map((k) => [k, qs.get(k) || ''])) as Record<(typeof keys)[number], string>;
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(qs);
    if (v) n.set(k, v);
    else n.delete(k);
    setQs(n);
  };
  useEffect(() => {
    setMsg('');
    const p = new URLSearchParams(Object.entries(q).filter(([, v]) => v));
    api<Resp>(`/api/listing/changes?${p}`).then(setD, (e) => setMsg((e as Error).message));
  }, [qs.toString()]); // eslint-disable-line react-hooks/exhaustive-deps
  const shops = [...new Set((d?.snapshots ?? []).map((s) => s.shop))].sort();
  const sm = d?.summary;
  return (
    <div>
      <h2>Listing 变更日志</h2>
      <p className="muted">
        每天一份亚马逊“全部 Listing 报告”（GET_MERCHANT_LISTINGS_ALL_DATA，每店铺每站点一份）作为快照，相邻两份逐字段比较。在亚马逊后台、领星或其他工具里做的改动都会出现在这里，
        不需要在系统内录入。大幅调价阈值 {d ? `${(d.settings.price_change_alert * 100).toFixed(0)}%` : '…'}，月末 {d?.settings.month_end_days ?? '…'} 天内的调价单独标出；
        参数在<Link to="/platform/config?type=listing_settings">Listing 变更日志参数</Link>中维护（当前 {d?.source ?? '…'}）。
      </p>
      <div className="form-row">
        从 <input type="date" value={q.from || d?.from || ''} onChange={(e) => set('from', e.target.value)} />
        到 <input type="date" value={q.to || d?.to || ''} onChange={(e) => set('to', e.target.value)} />
        店铺 <select value={q.shop} onChange={(e) => set('shop', e.target.value)}><option value="">全部</option>{shops.map((s) => <option key={s}>{s}</option>)}</select>
        字段 <select value={q.field} onChange={(e) => set('field', e.target.value)}><option value="">全部</option>{(sm?.byField ?? []).map((f) => <option key={f.field} value={f.field}>{f.name}</option>)}</select>
        标记 <select value={q.flag} onChange={(e) => set('flag', e.target.value)}><option value="">全部</option>{Object.entries(FLAGS).map(([k, [n]]) => <option key={k} value={k}>{n}</option>)}</select>
        {q.parent && <button onClick={() => set('parent', '')}>全部父 ASIN（当前 {q.parent}）</button>}
        <Link to="/platform/ingest">导入全部 Listing 报告（批次标签：店铺@快照日）</Link>
      </div>
      {msg && <p className="notice">{msg}</p>}
      {d && !d.snapshots.length && <p className="notice">还没有 Listing 快照。请在导入中心选择“全部 Listing 报告（亚马逊）”，批次标签填“店铺编码@YYYY-MM-DD”；接了 SP-API 的店铺由连接器每天拉取。至少两天的快照才有变更。</p>}
      {sm && (
        <div className="stats">
          <div className="stat">变更<b>{sm.changes}</b><span className="small">{d!.from} ~ {d!.to}</span></div>
          <div className={`stat ${sm.bigPrice ? 'warn' : ''}`}>调价<b>{sm.priceChanges}</b><span className="small">其中大幅 {sm.bigPrice}</span></div>
          <div className={`stat ${sm.monthEndPrice ? 'warn' : ''}`}>月末调价<b>{sm.monthEndPrice}</b><span className="small">占调价 {sm.monthEndShare == null ? '—' : `${(sm.monthEndShare * 100).toFixed(0)}%`}</span></div>
          <div className={`stat ${sm.inactive ? 'warn' : ''}`}>变为不可售<b>{sm.inactive}</b><span className="small">含从报告中消失</span></div>
        </div>
      )}
      {d && d.parents.length > 0 && (
        <>
          <h3>按父 ASIN</h3>
          <table className="compact">
            <thead><tr><th>父 ASIN</th><th className="num">变更</th><th className="num">调价</th><th className="num">不可售</th></tr></thead>
            <tbody>
              {d.parents.map((p) => (
                <tr key={p.parentAsin ?? ''}>
                  <td>{p.parentAsin ? <a href="#" onClick={(e) => { e.preventDefault(); set('parent', p.parentAsin!); }}>{p.parentName ?? p.parentAsin}</a> : <span className="warn">未匹配父 ASIN</span>}</td>
                  <td className="num">{p.changes}</td><td className="num">{p.price}</td><td className="num">{p.inactive || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {d && (
        <>
          <h3>变更明细 <span className="muted small">共 {d.total}{d.total > d.rows.length ? `，显示最近 ${d.rows.length}` : ''}</span></h3>
          {d.rows.length ? (
            <div className="table-wrap">
              <table className="compact">
                <thead><tr><th>快照日</th><th>店铺</th><th>父 ASIN</th><th>MSKU</th><th>ASIN</th><th>字段</th><th>之前</th><th>之后</th><th className="num">幅度</th><th>标记</th></tr></thead>
                <tbody>
                  {d.rows.map((c, i) => (
                    <tr key={i} className={c.flags.includes('inactive') || c.flags.includes('asin_changed') ? 'warn' : ''}>
                      <td className="small" title={`与 ${c.prev} 比较`}>{c.day}</td><td>{c.shop}</td><td className="small">{c.parentName ?? c.parentAsin ?? '—'}</td><td>{c.msku}</td><td className="small">{c.asin}</td>
                      <td>{c.fieldName}</td>
                      <td className="small wrap" style={{ overflowWrap: 'anywhere' }}>{show(c.before)}</td><td className="small wrap" style={{ overflowWrap: 'anywhere' }}>{show(c.after)}</td>
                      <td className="num">{c.pct == null ? '' : `${c.pct > 0 ? '+' : ''}${(c.pct * 100).toFixed(1)}%`}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>{c.flags.map((f) => <span key={f} className={`badge ${FLAGS[f]?.[1] ?? ''}`} style={{ marginRight: 4 }}>{FLAGS[f]?.[0] ?? f}</span>)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="muted">区间内没有变更。</p>}
          <h3>快照</h3>
          <p className="small muted">{shops.map((s) => `${s}：${d.snapshots.filter((x) => x.shop === s).map((x) => x.snapDate).slice(0, 10).join('、')}${d.snapshots.filter((x) => x.shop === s).length > 10 ? ' …' : ''}`).join('；')}</p>
        </>
      )}
    </div>
  );
}
