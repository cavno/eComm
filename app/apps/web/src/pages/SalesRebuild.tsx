import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { download } from '../lib/files';
import { useSession } from '../lib/session';

interface Cell { column: string; rebuilt: number; current: number; diff: number; ok: boolean }
interface Resp {
  period: string | null; periods: string[]; source: string; currency?: string; shops: string[];
  settings: { carry_columns: string[]; cost_sources: string[]; owner_role: string };
  columns: (Cell & { carried: boolean })[];
  shopsCompare: { shop: string; cells: Cell[]; diffs: number }[];
  parents: { shop: string; parentAsin: string; parentName: string; rebuiltLines: number; currentLines: number; cells: Cell[]; diffs: number }[];
  allocations: { shop: string; item: string; amount: number; driver: string; mskus: number }[];
  costs: { shop: string; msku: string; purchase: number; purchaseSource: string; firstleg: number; firstlegSource: string }[];
  carried: { column: string; amount: number; lost: number }[];
  shipping: {
    rateDays: number;
    sources: { shop: string; afnSource: 'shipments' | 'orders'; afnUnits: number; mfnUnits: number }[];
    rates: { shop: string; item: string; basis: string; rate: number }[];
    orderStatus: { shop: string; pending: number; pendingUnits: number; cancelled: number; orders: number }[];
  } | null;
  warnings: string[];
  summary: { rows: number; currentRows: number; shops: number; columnDiffs: number; parentDiffs: number; gross: number; currentGross: number } | null;
}
interface Row { shop: string; msku: string; date: string; owner: string; parentName: string; values: Record<string, number> }

const money = (v: number) => v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const QTY = new Set(['销量', '退款量', '补（换）货量', '多渠道销量']);
const fmt = (col: string, v: number) => (QTY.has(col) ? v.toLocaleString('zh-CN') : money(v));
const DRIVER: Record<string, string> = { economics: 'Data Kiosk 经济数据', ads_daily: '广告日报', units: '销量', sales: '销售额', none: '无法分摊（记为店铺级）' };
const CALIBER: Record<string, string> = { settlement: '结算口径', shipping: '发货口径' };
const SOURCE: Record<string, string> = { fba_stock: '领星 FBA 库存', inbound: '领星入库单', sales_rows: '现有销售明细', '': '—' };

/** SP-API S4：用结算交易、Data Kiosk 经济数据与成本表重建 42 列销售明细，与现有（领星）销售明细逐列对照后发布。 */
export function SalesRebuild() {
  const [qs, setQs] = useSearchParams();
  const { user } = useSession();
  const canPublish = !!user && (user.permissions.includes('*') || user.permissions.includes('l2.finance.sales_rebuild.publish'));
  const [d, setD] = useState<Resp | null>(null);
  const [msg, setMsg] = useState('');
  const [onlyDiff, setOnlyDiff] = useState(true);
  const [detail, setDetail] = useState<{ title: string; rows: Row[] } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [done, setDone] = useState<{ batchId: number; rebuilt: number; kept: number } | null>(null);
  const period = qs.get('period') || '';
  const caliber = qs.get('caliber') === 'shipping' ? 'shipping' : 'settlement';
  const cname = CALIBER[caliber];
  const load = () => {
    setMsg('');
    api<Resp>(`/api/finance/sales-rebuild?caliber=${caliber}${period ? `&period=${period}` : ''}`).then(setD, (e) => setMsg((e as Error).message));
  };
  useEffect(() => {
    setDetail(null);
    setConfirm(false);
    setDone(null);
    load();
  }, [period, caliber]); // eslint-disable-line react-hooks/exhaustive-deps
  const showRows = (title: string, shop: string, parent: string) =>
    api<Row[]>(`/api/finance/sales-rebuild/rows?caliber=${caliber}&period=${d!.period}&shop=${encodeURIComponent(shop)}&parent=${encodeURIComponent(parent)}`).then((rows) => setDetail({ title, rows }), (e) => setMsg((e as Error).message));
  const publish = async () => {
    try {
      const r = await api<{ batchId: number; rebuilt: number; kept: number }>('/api/finance/sales-rebuild/publish', { method: 'POST', body: JSON.stringify({ period: d!.period, caliber }) });
      setDone(r);
      setConfirm(false);
      load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const sm = d?.summary;
  const cols = (d?.columns ?? []).filter((c) => !onlyDiff || !c.ok || c.carried || Math.abs(c.rebuilt) > 0.004);
  return (
    <div>
      <h2>销售明细重建（SP-API）</h2>
      <p className="muted">
        不依赖领星利润报表，用系统里的亚马逊数据生成 42 列销售明细。结算口径：金额与数量取结算交易，并沿用结算中心的归类规则。账户级费用（广告、仓储、优惠券等，结算报告里不带 MSKU）
        依次按 Data Kiosk 经济数据、广告日报、销量或销售额分摊到 MSKU。采购和头程单价依次取领星 FBA 库存、入库单、现有销售明细。Listing负责人取父 ASIN 的“{d?.settings.owner_role ?? '主运营'}”，月中交接时按交接日拆行。
        亚马逊数据里没有的列（{(d?.settings.carry_columns ?? []).join('、')}）从现有销售明细按 MSKU 沿用。
        发货口径：销量、销售额、买家运费、促销折扣改按发货取（FBA 发货报告按发货日，自发货订单按下单日），平台费、FBA 发货费等随订单的费用按结算口径近期费率估算，退款与账户级费用仍取当月结算。
        参数在<Link to="/platform/config?type=sales_rebuild_settings">销售明细重建参数</Link>中维护（当前 {d?.source ?? '…'}），归类规则与汇率在<Link to="/platform/config?type=settlement_settings">结算对账参数</Link>中维护。
      </p>
      <div className="form-row">
        口径 <select value={caliber} onChange={(e) => setQs(new URLSearchParams({ caliber: e.target.value, ...(period ? { period } : {}) }))}>
          <option value="settlement">结算口径</option><option value="shipping">发货口径</option>
        </select>
        月份 <select value={d?.period ?? ''} onChange={(e) => setQs(new URLSearchParams({ caliber, period: e.target.value }))}>{(d?.periods ?? []).map((p) => <option key={p}>{p}</option>)}</select>
        {d?.period && <button onClick={() => void download(`/api/finance/sales-rebuild/export?caliber=${caliber}&period=${d.period}`, `销售明细重建_${cname}_${d.period}.xlsx`).catch((e) => setMsg((e as Error).message))}>下载重建结果（42 列 XLSX）</button>}
        <Link to="/platform/ingest">导入 Data Kiosk 经济数据（.jsonl）或订单报告（批次标签填店铺编码）</Link>
      </div>
      {msg && <p className="notice">{msg}</p>}
      {d && !d.period && <p className="notice">还没有{caliber === 'shipping' ? '结算交易或发货' : '结算交易'}数据。先在结算中心导入结算报告、FBA 发货报告，或由 SP-API 连接器拉取。</p>}
      {(d?.warnings ?? []).map((w) => <p key={w} className="notice">{w}</p>)}
      {sm && (
        <div className="stats">
          <div className="stat">重建行数<b>{sm.rows}</b><span className="small">现有 {sm.currentRows} 行 · {sm.shops} 个店铺</span></div>
          <div className="stat">毛利<b>{money(sm.gross)}</b><span className="small">现有 {money(sm.currentGross)}（{d!.currency ?? 'CNY'}）</span></div>
          <div className={`stat ${sm.columnDiffs ? 'warn' : ''}`}>超出容差的列<b>{sm.columnDiffs}</b><span className="small">全部店铺合计，容差同结算对账</span></div>
          <div className={`stat ${sm.parentDiffs ? 'warn' : ''}`}>父 ASIN 层差异<b>{sm.parentDiffs}</b><span className="small">项（父 ASIN × 列）</span></div>
        </div>
      )}
      {d?.period && sm && (
        <>
          <h3>逐列对照（{cname} {d.period}，全部店铺）<label className="small" style={{ marginLeft: 12 }}><input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} /> 隐藏两边都为 0 的列</label></h3>
          <table className="compact">
            <thead><tr><th>列</th><th className="num">重建</th><th className="num">现有销售明细（{cname}）</th><th className="num">差额</th><th></th></tr></thead>
            <tbody>
              {cols.map((c) => (
                <tr key={c.column} className={c.ok ? '' : 'warn'}>
                  <td>{c.column}{c.carried && <span className="muted small">（沿用）</span>}</td>
                  <td className="num">{fmt(c.column, c.rebuilt)}</td><td className="num">{fmt(c.column, c.current)}</td><td className="num">{fmt(c.column, c.diff)}</td><td>{c.ok ? '一致' : '超出容差'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>父 ASIN 层差异</h3>
          <table className="compact">
            <thead><tr><th>店铺</th><th>父 ASIN</th><th className="num">重建行</th><th className="num">现有行</th><th>超出容差的列（重建 − 现有）</th><th></th></tr></thead>
            <tbody>
              {d.parents.map((p) => (
                <tr key={`${p.shop}|${p.parentAsin}`} className={p.diffs ? 'warn' : ''}>
                  <td>{p.shop}</td><td>{p.parentName || p.parentAsin}</td><td className="num">{p.rebuiltLines}</td><td className="num">{p.currentLines}</td>
                  <td className="small">{p.cells.filter((c) => !c.ok).map((c) => `${c.column} ${fmt(c.column, c.diff)}`).join('；') || '全部一致'}</td>
                  <td><a href="#" onClick={(e) => { e.preventDefault(); void showRows(`${p.shop} · ${p.parentName || p.parentAsin}`, p.shop, p.parentAsin); }}>重建明细</a></td>
                </tr>
              ))}
            </tbody>
          </table>
          {detail && (
            <>
              <h3>重建明细：{detail.title} <button onClick={() => setDetail(null)}>收起</button></h3>
              <div className="table-wrap">
                <table className="compact">
                  <thead><tr><th>MSKU</th><th>日期</th><th>Listing负责人</th><th className="num">销量</th><th className="num">销售额</th><th className="num">退款金额</th><th className="num">平台费</th><th className="num">FBA发货费</th><th className="num">月仓储</th><th className="num">广告费</th><th className="num">采购成本</th><th className="num">头程成本</th><th className="num">毛利</th></tr></thead>
                  <tbody>
                    {detail.rows.map((r) => (
                      <tr key={`${r.msku}|${r.date}`}>
                        <td>{r.msku || '（店铺级）'}</td><td className="small">{r.date}</td><td>{r.owner}</td>
                        {['销量', '销售额', '退款金额', '平台费', 'FBA发货费', '月仓储', '广告费', '采购成本', '头程成本', '毛利'].map((h) => <td key={h} className="num">{fmt(h, r.values[h])}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {d.shipping && (
            <>
              <h3>发货数据来源与费率</h3>
              <table className="compact">
                <thead><tr><th>店铺</th><th>亚马逊配送来源</th><th className="num">亚马逊配送件数</th><th className="num">自发货件数</th><th className="num">已下单未发货（单 / 件）</th><th className="num">已取消订单</th></tr></thead>
                <tbody>
                  {d.shipping.sources.map((x) => {
                    const st = d.shipping!.orderStatus.find((o) => o.shop === x.shop);
                    return (
                      <tr key={x.shop}>
                        <td>{x.shop}</td><td>{x.afnSource === 'shipments' ? 'FBA 发货报告（发货日）' : '订单报告（下单日）'}</td><td className="num">{x.afnUnits.toLocaleString('zh-CN')}</td>
                        <td className="num">{x.mfnUnits.toLocaleString('zh-CN')}</td><td className="num">{st ? `${st.pending} / ${st.pendingUnits}` : '—'}</td><td className="num">{st ? st.cancelled : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="small muted">随订单的费用按近 {d.shipping.rateDays} 天结算交易估算（MSKU 有数据时用 MSKU 费率，下表为店铺平均）：</p>
              <table className="compact">
                <thead><tr><th>店铺</th><th>费用项</th><th>依据</th><th className="num">店铺平均费率</th></tr></thead>
                <tbody>
                  {d.shipping.rates.map((r) => (
                    <tr key={`${r.shop}|${r.item}`}><td>{r.shop}</td><td>{r.item}</td><td>{r.basis}</td><td className="num">{r.basis === '占销售额' ? `${(r.rate * 100).toFixed(2)}%` : r.rate.toFixed(2)}</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          <h3>账户级费用的分摊</h3>
          <table className="compact">
            <thead><tr><th>店铺</th><th>费用项</th><th className="num">金额</th><th>分摊依据</th><th className="num">MSKU 数</th></tr></thead>
            <tbody>
              {d.allocations.map((a) => (
                <tr key={`${a.shop}|${a.item}`} className={a.driver === 'none' ? 'warn' : ''}><td>{a.shop}</td><td>{a.item}</td><td className="num">{money(a.amount)}</td><td>{DRIVER[a.driver] ?? a.driver}</td><td className="num">{a.mskus}</td></tr>
              ))}
            </tbody>
          </table>
          <h3>成本单价</h3>
          <table className="compact">
            <thead><tr><th>店铺</th><th>MSKU</th><th className="num">采购单价</th><th>来源</th><th className="num">头程单价</th><th>来源</th></tr></thead>
            <tbody>
              {d.costs.map((c) => (
                <tr key={`${c.shop}|${c.msku}`} className={c.purchase ? '' : 'warn'}>
                  <td>{c.shop}</td><td>{c.msku}</td><td className="num">{c.purchase || '—'}</td><td className="small">{SOURCE[c.purchaseSource]}</td><td className="num">{c.firstleg || '—'}</td><td className="small">{SOURCE[c.firstlegSource]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>发布</h3>
          <p className="small muted">
            发布后，本月{cname}的销售明细整体替换为：有数据的店铺（{d.shops.join('、')}）用重建行，其他店铺原样沿用现有行。替换经导入中心按“隔离”写入，形成一个批次，
            可在<Link to="/platform/ingest">导入中心</Link>回滚；另一口径不受影响。指标、业绩归属、提成核算按新数据重新计算；已确认的提成不会自动改动。
          </p>
          {done && <p className="notice">已发布：批次 #{done.batchId}，重建 {done.rebuilt} 行，沿用 {done.kept} 行。</p>}
          {canPublish ? (
            confirm ? (
              <div className="form-row">
                <span className="warn">确认用重建结果替换 {d.period} 的{cname}销售明细？</span>
                <button className="primary" onClick={() => void publish()}>确认发布</button>
                <button onClick={() => setConfirm(false)}>取消</button>
              </div>
            ) : (
              <button onClick={() => setConfirm(true)}>发布为 {d.period} {cname}销售明细</button>
            )
          ) : (
            <p className="small muted">发布需要“发布重建的销售明细”权限（财务）。</p>
          )}
        </>
      )}
    </div>
  );
}
