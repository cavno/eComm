import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';

interface PerfRow {
  key: string; empNo?: string | null; lines: number; dueLines: number; amount: number; ontimeRate: number | null; fillRate: number | null; qualityPass: number | null; qcSource: string;
  costDown: number; costDownRate: number | null; leadDays: number | null; lateLines: number; score: number | null; grade: string;
}
interface SupRow extends PerfRow { level: string; follower: string; followerEmpNo: string | null; inDirectory: boolean }
interface Late { poNo: string; supplier: string; buyer: string; sku: string; productName: string; orderedAt: string | null; expectedDate: string | null; firstReceivedAt: string | null; qty: number; received: number; lateDays: number | null }
interface Scoring { grace_days: number; weights: { ontime: number; quality: number; fill: number; cost: number }; cost_basis: string; cost_scale: number; grades: { grade: string; min: number }[]; min_lines: number }
interface Perf {
  range: { from: string; to: string } | null; periods: string[]; cutoff: string | null; scoring: Scoring; source: string;
  suppliers: SupRow[]; buyers: PerfRow[]; late: Late[]; notInDirectory?: string[]; unmatchedPeople?: string[];
}
interface Order { poNo: string; supplier: string; buyer: string; status: string; warehouse: string; orderedAt: string | null; expectedDate: string | null; lines: number; qty: number; received: number; amount: number; returnedExchanged: number; firstReceivedAt: string | null }
interface InvParent {
  parentAsin: string; parentName: string | null; mskus: number; total: number; sellable: number; inbound: number; unsellable: number; stockCost: number;
  aged180: number; aged365: number; excess: number; excessCost: number; storage30d: number; aged180Share: number | null; coverDays: number | null; turnover: number | null;
}
interface InvLocal { warehouse: string; skus: number; available: number; defect: number; toArrive: number; inTransit: number; stockCost: number; aged91: number; belowSafety: number }
interface Inventory {
  snapshots: { kind: string; snapDate: string; rows: number }[]; fbaDate: string | null; localDate: string | null; salesPeriod: string | null;
  fbaSource?: { source: string; shops: string[]; currencies: string[]; noCost: number }[];
  parents: InvParent[]; local: InvLocal[];
  totals: { fbaUnits: number; fbaCost: number; aged180Share: number | null; excessCost: number; storage30d: number; localCost: number };
}

interface CapParent { parentAsin: string; parentName: string; quota: number | null; actual: number; fba: number; inbound: number; local: number; openPo: number; ratio: number | null; status: string }
interface Capital {
  period: string | null; fbaDate: string | null; localDate: string | null; quota: string | null; total: number; bound: number | null; boundStatus: string; over: string[];
  units: { unit: string; quota: number | null; actual: number; ratio: number | null; status: string; parents: CapParent[] }[];
}
interface RawCapital { fbaDate: string | null; localDate: string | null; total: number; parents: (Omit<CapParent, 'quota' | 'actual' | 'ratio' | 'status'> & { unit: string | null; total: number })[] }
interface Adoption {
  windowDays: number;
  rows: { id: number; parentAsin: string; parentName: string | null; decidedAt: string; decidedBy: string | null; finalQty: number; ordered: number; adopted: number; rate: number | null; poCount: number; pos: string[]; over: boolean }[];
  summary: { suggestions: number; finalQty: number; ordered: number; adopted: number; rate: number | null; notOrdered: number; over: number };
}
interface KpiRow { empNo: string; name: string; position: string | null; metrics: Record<string, number> }
const CAP_STATUS: Record<string, [string, string]> = { ok: ['额度内', 'active'], near: ['接近额度', 'pending'], over: ['超额度', 'rejected'], none: ['未设额度', ''] };

const money = (v: number | null | undefined) => (v == null ? '—' : v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const int = (v: number | null | undefined) => (v == null ? '—' : Math.round(v).toLocaleString('zh-CN'));
const pct = (v: number | null | undefined, d = 1) => (v == null ? '—' : `${(v * 100).toFixed(d)}%`);
const GRADE: Record<string, string> = { A: 'paid', B: 'pending', C: 'pending', D: 'rejected' };

function PerfTable({ rows, who }: { rows: (PerfRow & Partial<SupRow>)[]; who: 'supplier' | 'buyer' }) {
  return (
    <div className="table-wrap">
      <table className="compact">
        <thead>
          <tr>
            <th>{who === 'supplier' ? '供应商' : '采购员'}</th>{who === 'supplier' && <><th>级别</th><th>跟进人</th></>}
            <th className="num">采购金额</th><th className="num">明细 / 应到</th><th className="num">准时率</th><th className="num">到货率</th><th className="num">合格率</th>
            <th className="num">降本额</th><th className="num">降本率</th><th className="num">平均交期（天）</th><th className="num">评分</th><th>评级</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={r.grade === 'D' ? 'warn' : ''}>
              <td>{r.key}{who === 'buyer' && r.empNo && <span className="muted small"> {r.empNo}</span>}{who === 'supplier' && r.inDirectory === false && <span className="muted small">（不在供应商列表）</span>}</td>
              {who === 'supplier' && <><td>{r.level || '—'}</td><td>{r.follower || '—'}{r.followerEmpNo && <span className="muted small"> {r.followerEmpNo}</span>}</td></>}
              <td className="num">{money(r.amount)}</td>
              <td className="num">{r.lines} / {r.dueLines}</td>
              <td className={`num ${r.ontimeRate != null && r.ontimeRate < 0.8 ? 'warn' : ''}`}>{pct(r.ontimeRate)}{r.lateLines ? <span className="muted small">（迟 {r.lateLines}）</span> : null}</td>
              <td className={`num ${r.fillRate != null && r.fillRate < 0.95 ? 'warn' : ''}`}>{pct(r.fillRate)}</td>
              <td className={`num ${r.qualityPass != null && r.qualityPass < 0.97 ? 'warn' : ''}`} title={r.qcSource}>{pct(r.qualityPass, 2)}</td>
              <td className={`num ${r.costDown < 0 ? 'warn' : ''}`}>{money(r.costDown)}</td>
              <td className="num">{pct(r.costDownRate, 2)}</td>
              <td className="num">{r.leadDays ?? '—'}</td>
              <td className="num">{r.score == null ? '—' : (r.score * 100).toFixed(1)}</td>
              <td>{r.grade === '样本不足' ? <span className="muted small">样本不足</span> : <span className={`badge ${GRADE[r.grade] ?? ''}`}>{r.grade}</span>}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={who === 'supplier' ? 13 : 11} className="muted">统计期内没有采购明细。</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

/** D7 / D8 供应链只读镜像（阶段 3 ②）：领星采购单、入库单、供应商、库存导入；供应商绩效与库存镜像。 */
export function Supply() {
  const [qs, setQs] = useSearchParams();
  const tab = qs.get('tab') || 'performance';
  const from = qs.get('from') || '';
  const to = qs.get('to') || '';
  const [perf, setPerf] = useState<Perf | null>(null);
  const [orders, setOrders] = useState<{ total: number; rows: Order[] } | null>(null);
  const [inv, setInv] = useState<Inventory | null>(null);
  const [msg, setMsg] = useState('');
  const oPeriod = qs.get('period') || '';
  const oSupplier = qs.get('supplier') || '';
  const oStatus = qs.get('status') || '';
  const snap = qs.get('snap') || '';
  const [cap, setCap] = useState<Capital | null>(null);
  const [rawCap, setRawCap] = useState<RawCapital | null>(null);
  const [ad, setAd] = useState<Adoption | null>(null);
  const [kpi, setKpi] = useState<{ period: string; rows: KpiRow[] } | null>(null);
  const kPeriod = qs.get('kperiod') || '';
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(qs);
    if (v) n.set(k, v);
    else n.delete(k);
    setQs(n);
  };
  useEffect(() => {
    setMsg('');
    const p = new URLSearchParams();
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    api<Perf>(`/api/supply/performance?${p}`).then(setPerf, (e) => setMsg((e as Error).message));
  }, [from, to]);
  useEffect(() => {
    if (tab !== 'orders') return;
    const p = new URLSearchParams({ limit: '200' });
    if (oPeriod) p.set('period', oPeriod);
    if (oSupplier) p.set('supplier', oSupplier);
    if (oStatus) p.set('status', oStatus);
    api<{ total: number; rows: Order[] }>(`/api/supply/orders?${p}`).then(setOrders, (e) => setMsg((e as Error).message));
  }, [tab, oPeriod, oSupplier, oStatus]);
  useEffect(() => {
    if (tab !== 'inventory') return;
    api<Inventory>(`/api/supply/inventory${snap ? `?snap=${snap}` : ''}`).then(setInv, (e) => setMsg((e as Error).message));
  }, [tab, snap]);

  useEffect(() => {
    if (tab !== 'capital') return;
    api<Capital>('/api/strategy/inventory-capital').then(
      (r) => { setCap(r); setRawCap(null); },
      () => api<RawCapital>('/api/supply/capital').then((r) => { setRawCap(r); setCap(null); }, (e) => setMsg((e as Error).message)),
    );
  }, [tab]);
  useEffect(() => {
    if (tab === 'adoption') api<Adoption>('/api/supply/adoption').then(setAd, (e) => setMsg((e as Error).message));
  }, [tab]);
  const kp = kPeriod || perf?.periods[0] || '';
  useEffect(() => {
    if (tab === 'kpi' && kp) api<{ period: string; rows: KpiRow[] }>(`/api/supply/kpi?period=${kp}`).then(setKpi, (e) => setMsg((e as Error).message));
  }, [tab, kp]);

  const sc = perf?.scoring;
  const tabs: [string, string][] = [
    ['performance', `供应商绩效${perf?.late.length ? `（迟到 ${perf.late.length}）` : ''}`],
    ['orders', '采购单'],
    ['inventory', '库存镜像'],
    ['capital', '库存资金与额度'],
    ['adoption', '补货建议采纳'],
    ['kpi', '考核取数'],
  ];
  const kpiKeys = [...new Set((kpi?.rows ?? []).flatMap((r) => Object.keys(r.metrics)))];
  const fmtKpi = (k: string, v: number) => (/率|占比|评分/.test(k) ? pct(v, 1) : /额|成本/.test(k) ? money(v) : Number.isInteger(v) ? String(v) : v.toFixed(2));
  const snapDates = [...new Set((inv?.snapshots ?? []).map((s) => s.snapDate))];
  const suppliers = [...new Set((perf?.suppliers ?? []).map((s) => s.key))];
  return (
    <div>
      <h2>供应链（只读镜像）</h2>
      <p className="muted">
        采购单、入库单、供应商与本地 / 海外仓库存仍在领星录入，这里按导出文件镜像，用来算供应商绩效与库存健康；FBA 库存与库龄改用亚马逊 SP-API 库存规划报告（连接器每天拉取），没有时用领星 FBA 库存导出。导入在<Link to="/platform/ingest">导入中心</Link>：
        单据类重复导入选“覆盖”，库存快照的批次标签填快照日期。评分参数在<Link to="/platform/config?type=supplier_scoring">供应商评分参数</Link>中维护（当前 {perf?.source ?? '…'}）。
      </p>
      {msg && <p className="notice">{msg}</p>}
      <div className="tabs">
        {tabs.map(([k, n]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => set('tab', k)}>{n}</button>)}
      </div>

      {tab === 'performance' && perf && (
        <>
          {!perf.range && <p className="notice">还没有采购单数据。请在导入中心选择“采购单（领星）”和“入库单（领星）”。</p>}
          {perf.range && (
            <>
              <div className="form-row">
                统计期 <select value={perf.range.from} onChange={(e) => set('from', e.target.value)}>{perf.periods.map((p) => <option key={p}>{p}</option>)}</select>
                至 <select value={perf.range.to} onChange={(e) => set('to', e.target.value)}>{perf.periods.map((p) => <option key={p}>{p}</option>)}</select>
                <span className="small muted">按下单月份；数据截止 {perf.cutoff ?? '—'}（最后一次下单或入库），预计到货日不晚于截止日的明细算“应到”。</span>
              </div>
              {sc && (
                <p className="small muted">
                  评分 = 准时率 × {sc.weights.ontime} + 合格率 × {sc.weights.quality} + 到货率 × {sc.weights.fill} + 降本分 × {sc.weights.cost}（缺项按其余权重折算）。
                  准时：首次入库不晚于预计到货 + {sc.grace_days} 天；降本基准：{sc.cost_basis === 'reference' ? '领星参考价' : '同 SKU 上一张采购单单价'}，降本率 ±{pct(sc.cost_scale, 0)} 对应满分 / 0 分；
                  评级 {sc.grades.map((g) => `${g.grade} ≥ ${(g.min * 100).toFixed(0)}`).join('，')}，其余 D；应到明细少于 {sc.min_lines} 条不评级。
                  合格率在入库单不带良品 / 次品量时以“退货量 + 换货量”近似。
                </p>
              )}
              {!!perf.unmatchedPeople?.length && <p className="notice">以下采购员 / 跟进人没有对上在职员工（按姓名，同名多人不对）：{perf.unmatchedPeople.join('、')}。考核接入前请在<Link to="/org/employees">员工</Link>里核对姓名。</p>}
              {!!perf.notInDirectory?.length && <p className="notice">以下供应商在采购单里出现但不在供应商列表中：{perf.notInDirectory.join('、')}。请补导供应商列表。</p>}
              <h3>按供应商</h3>
              <PerfTable rows={perf.suppliers} who="supplier" />
              <h3>按采购员</h3>
              <PerfTable rows={perf.buyers} who="buyer" />
              <h3>迟到与应到未到（{perf.late.length}）</h3>
              <div className="table-wrap">
                <table className="compact">
                  <thead><tr><th>采购单号</th><th>供应商</th><th>采购员</th><th>SKU</th><th>下单</th><th>预计到货</th><th>首次入库</th><th className="num">采购量</th><th className="num">到货量</th><th className="num">迟到天数</th></tr></thead>
                  <tbody>
                    {perf.late.map((l) => (
                      <tr key={`${l.poNo}|${l.sku}`} className={l.firstReceivedAt ? '' : 'warn'}>
                        <td>{l.poNo}</td><td>{l.supplier}</td><td>{l.buyer}</td><td>{l.sku} <span className="muted small">{l.productName}</span></td>
                        <td>{l.orderedAt?.slice(0, 10) ?? '—'}</td><td>{l.expectedDate ?? '—'}</td><td>{l.firstReceivedAt?.slice(0, 10) ?? <b>未到货</b>}</td>
                        <td className="num">{int(l.qty)}</td><td className="num">{int(l.received)}</td><td className="num">{l.lateDays ?? '—'}{l.firstReceivedAt ? '' : '+'}</td>
                      </tr>
                    ))}
                    {!perf.late.length && <tr><td colSpan={10} className="muted">统计期内没有迟到的采购明细。</td></tr>}
                  </tbody>
                </table>
              </div>
              <p className="small muted">“未到货”行的迟到天数按截止日计，会继续增加。作废 / 取消的采购单不参与统计。</p>
            </>
          )}
        </>
      )}

      {tab === 'orders' && (
        <>
          <div className="form-row">
            月份 <select value={oPeriod} onChange={(e) => set('period', e.target.value)}><option value="">全部</option>{(perf?.periods ?? []).map((p) => <option key={p}>{p}</option>)}</select>
            供应商 <select value={oSupplier} onChange={(e) => set('supplier', e.target.value)}><option value="">全部</option>{suppliers.map((s) => <option key={s}>{s}</option>)}</select>
            状态 <select value={oStatus} onChange={(e) => set('status', e.target.value)}><option value="">全部</option>{['待到货', '部分到货', '已完成', '已作废'].map((s) => <option key={s}>{s}</option>)}</select>
            <span className="small muted">共 {orders?.total ?? 0} 张</span>
          </div>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>采购单号</th><th>供应商</th><th>采购员</th><th>状态</th><th>下单</th><th>预计到货</th><th>首次入库</th><th className="num">明细</th><th className="num">采购量</th><th className="num">到货量</th><th className="num">退换货</th><th className="num">金额</th></tr></thead>
              <tbody>
                {(orders?.rows ?? []).map((o) => (
                  <tr key={o.poNo} className={o.status === '已作废' ? 'muted' : ''}>
                    <td>{o.poNo}</td><td>{o.supplier}</td><td>{o.buyer}</td><td>{o.status}</td><td>{o.orderedAt?.slice(0, 10) ?? '—'}</td><td>{o.expectedDate ?? '—'}</td>
                    <td>{o.firstReceivedAt?.slice(0, 10) ?? '—'}</td><td className="num">{o.lines}</td><td className="num">{int(o.qty)}</td><td className="num">{int(o.received)}</td>
                    <td className="num">{int(o.returnedExchanged)}</td><td className="num">{money(o.amount)}</td>
                  </tr>
                ))}
                {orders && !orders.rows.length && <tr><td colSpan={12} className="muted">没有符合条件的采购单。</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'inventory' && inv && (
        <>
          <div className="form-row">
            快照 <select value={snap || inv.fbaDate || ''} onChange={(e) => set('snap', e.target.value)}>{snapDates.map((d) => <option key={d}>{d}</option>)}</select>
            <span className="small muted">可售天数与周转按 {inv.salesPeriod ?? '—'} 销售明细的日均销量估算。</span>
          </div>
          {!inv.fbaDate && !inv.localDate && <p className="notice">还没有库存快照。请在导入中心选择“FBA 库存与库龄（亚马逊）”（批次标签填店铺编码）、“FBA 库存（领星）”或“库存明细（领星本地 / 海外仓）”（批次标签填快照日期）；SP-API 连接器开启后每天自动拉取。</p>}
          {inv.fbaDate && (
            <>
              <div className="stats">
                <div className="stat">FBA 库存<b>{int(inv.totals.fbaUnits)}</b><span className="small">库存成本 {money(inv.totals.fbaCost)}</span></div>
                <div className={`stat ${(inv.totals.aged180Share ?? 0) > 0.1 ? 'warn' : ''}`}>库龄 &gt; 180 天<b>{pct(inv.totals.aged180Share)}</b><span className="small">按件数</span></div>
                <div className={`stat ${inv.totals.excessCost > 0 ? 'warn' : ''}`}>预计冗余成本<b>{money(inv.totals.excessCost)}</b><span className="small">冗余数量 × (采购 + 头程)</span></div>
                <div className="stat">预计 30 天仓储费<b>{money(inv.totals.storage30d)}</b>{inv.fbaSource?.some((x) => x.currencies.length) && <span className="small">{inv.fbaSource.flatMap((x) => x.currencies).join(' / ')}（站点币种）</span>}</div>
                {inv.localDate && <div className="stat">本地 / 海外仓<b>{money(inv.totals.localCost)}</b><span className="small">库存成本</span></div>}
              </div>
              <h3>FBA 按父 ASIN（{inv.fbaDate}）</h3>
              <p className="small muted">
                来源：{(inv.fbaSource ?? []).map((x) => (x.source === 'SP' ? `SP-API 库存规划报告（${x.shops.join('、')}）` : '领星 FBA 库存导出')).join('、') || '—'}。
                {inv.fbaSource?.some((x) => x.source === 'SP') && ' SP-API 报告不带成本：单位采购 / 头程成本按销售明细最近月份补，没有时取最近一份领星导出；同一快照日有 SP-API 数据时不再用领星导出。'}
                {inv.fbaSource?.some((x) => x.noCost > 0) && <b> {inv.fbaSource.reduce((t, x) => t + x.noCost, 0)} 个 MSKU 找不到单位成本，库存成本按 0 计。</b>}
              </p>
              <div className="table-wrap">
                <table className="compact">
                  <thead><tr><th>父 ASIN</th><th className="num">MSKU</th><th className="num">总库存</th><th className="num">可售</th><th className="num">在途</th><th className="num">不可售</th><th className="num">库存成本</th><th className="num">库龄 &gt; 180 天</th><th className="num">预计冗余</th><th className="num">冗余成本</th><th className="num">30 天仓储费</th><th className="num">可售天数</th><th className="num">年周转</th></tr></thead>
                  <tbody>
                    {inv.parents.map((p) => (
                      <tr key={p.parentAsin} className={(p.aged180Share ?? 0) > 0.1 || p.excess > 0 ? 'warn' : ''}>
                        <td>{p.parentAsin || '—'} <span className="muted small">{p.parentName}</span></td><td className="num">{p.mskus}</td><td className="num">{int(p.total)}</td>
                        <td className="num">{int(p.sellable)}</td><td className="num">{int(p.inbound)}</td><td className="num">{int(p.unsellable)}</td><td className="num">{money(p.stockCost)}</td>
                        <td className="num">{int(p.aged180)} <span className="muted small">{pct(p.aged180Share)}</span></td><td className="num">{int(p.excess)}</td>
                        <td className="num">{money(p.excessCost)}</td><td className="num">{money(p.storage30d)}</td><td className="num">{p.coverDays ?? '—'}</td>
                        <td className="num">{p.turnover == null ? '—' : p.turnover.toFixed(1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {inv.localDate && (
            <>
              <h3>本地 / 海外仓（{inv.localDate}）</h3>
              <div className="table-wrap">
                <table className="compact">
                  <thead><tr><th>仓库</th><th className="num">SKU</th><th className="num">可用量</th><th className="num">次品量</th><th className="num">待到货</th><th className="num">调拨在途</th><th className="num">库龄 &gt; 90 天</th><th className="num">库存成本</th><th className="num">低于安全库存</th></tr></thead>
                  <tbody>
                    {inv.local.map((w) => (
                      <tr key={w.warehouse}>
                        <td>{w.warehouse}</td><td className="num">{w.skus}</td><td className="num">{int(w.available)}</td><td className="num">{int(w.defect)}</td><td className="num">{int(w.toArrive)}</td>
                        <td className="num">{int(w.inTransit)}</td><td className="num">{int(w.aged91)}</td><td className="num">{money(w.stockCost)}</td>
                        <td className={`num ${w.belowSafety ? 'warn' : ''}`}>{w.belowSafety}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <p className="small muted">补货建议在<Link to="/forecast">需求预测</Link>；库存资金对照资源额度见“库存资金与额度”。</p>
        </>
      )}
      {tab === 'capital' && (cap || rawCap) && (
        <>
          <p className="small muted">
            库存资金 = FBA 在库成本 + FBA 在途 ×（采购 + 头程）+ 本地 / 海外仓库存成本 + 未到货采购（待到货量 × 单价）。快照：FBA {(cap ?? rawCap)!.fbaDate ?? '—'}，本地仓 {(cap ?? rawCap)!.localDate ?? '—'}；未到货采购取最新采购单。
            {cap ? <> 额度来自<Link to="/platform/config?type=resource_quota">资源额度</Link>（{cap.quota ?? '未设'}），≥ 90% 记为接近。</> : ' 查看额度对照需要战略与组合的查看权限。'}
          </p>
          <div className="stats">
            <div className="stat">库存资金合计<b>{money((cap ?? rawCap)!.total)}</b>{cap?.bound != null && <span className="small">财务边界 ≤ {money(cap.bound)}（{pct(cap.total / cap.bound)}）</span>}</div>
            {cap && <div className={`stat ${cap.over.length ? 'warn' : ''}`}>超额度父 ASIN<b>{cap.over.length}</b><span className="small">{cap.units.reduce((t, u) => t + u.parents.filter((p) => p.status === 'near').length, 0)} 个接近额度</span></div>}
          </div>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>事业部 / 父 ASIN</th><th className="num">FBA 在库</th><th className="num">FBA 在途</th><th className="num">本地仓</th><th className="num">未到货采购</th><th className="num">合计</th>{cap && <><th className="num">额度</th><th className="num">占用</th><th>状态</th></>}</tr></thead>
              <tbody>
                {cap
                  ? cap.units.map((u) => [
                      <tr key={u.unit}><td><b>{u.unit}</b></td><td colSpan={4}></td><td className="num"><b>{money(u.actual)}</b></td><td className="num">{money(u.quota)}</td><td className="num">{pct(u.ratio)}</td><td>{u.status !== 'none' && <span className={`badge ${CAP_STATUS[u.status][1]}`}>{CAP_STATUS[u.status][0]}</span>}</td></tr>,
                      ...u.parents.map((p) => (
                        <tr key={`${u.unit}|${p.parentAsin}`} className={p.status === 'over' ? 'warn' : ''}>
                          <td>&nbsp;&nbsp;{p.parentAsin || '—'} <span className="muted small">{p.parentName}</span></td><td className="num">{money(p.fba)}</td><td className="num">{money(p.inbound)}</td><td className="num">{money(p.local)}</td>
                          <td className="num">{money(p.openPo)}</td><td className="num">{money(p.actual)}</td><td className="num">{money(p.quota)}</td><td className="num">{pct(p.ratio)}</td>
                          <td>{p.status !== 'none' && <span className={`badge ${CAP_STATUS[p.status][1]}`}>{CAP_STATUS[p.status][0]}</span>}</td>
                        </tr>
                      )),
                    ])
                  : rawCap!.parents.map((p) => (
                      <tr key={p.parentAsin}><td>{p.parentAsin || '—'} <span className="muted small">{p.parentName}</span></td><td className="num">{money(p.fba)}</td><td className="num">{money(p.inbound)}</td><td className="num">{money(p.local)}</td><td className="num">{money(p.openPo)}</td><td className="num">{money(p.total)}</td></tr>
                    ))}
              </tbody>
            </table>
          </div>
          <p className="small muted">合计同时进入战略地图的“库存资金占用”，目标取战略意图的最大库存资金占用。</p>
        </>
      )}

      {tab === 'adoption' && ad && (
        <>
          <p className="small muted">需求预测里确认的补货建议，与确认后 {ad.windowDays} 天内该父 ASIN 下的采购单对照（窗口在供应商评分参数 adoption_window_days 中配置）。采纳量 = min(下单量, 确认量)；下单量超过确认量 20% 标为超量。</p>
          <div className="stats">
            <div className="stat">已确认建议<b>{ad.summary.suggestions}</b><span className="small">确认量 {int(ad.summary.finalQty)}</span></div>
            <div className="stat">采纳率<b>{pct(ad.summary.rate)}</b><span className="small">下单 {int(ad.summary.ordered)} 件</span></div>
            <div className={`stat ${ad.summary.notOrdered ? 'warn' : ''}`}>未下单<b>{ad.summary.notOrdered}</b><span className="small">超量 {ad.summary.over}</span></div>
          </div>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>确认日</th><th>父 ASIN</th><th>确认人</th><th className="num">确认量</th><th className="num">窗口内下单</th><th className="num">采纳率</th><th>采购单</th></tr></thead>
              <tbody>
                {ad.rows.map((r) => (
                  <tr key={r.id} className={!r.poCount || r.over ? 'warn' : ''}>
                    <td>{r.decidedAt}</td><td>{r.parentAsin} <span className="muted small">{r.parentName}</span></td><td>{r.decidedBy ?? '—'}</td><td className="num">{int(r.finalQty)}</td>
                    <td className="num">{int(r.ordered)}{r.over && <span className="muted small">（超量）</span>}</td><td className="num">{pct(r.rate)}</td><td className="small">{r.pos.join('、') || '—'}</td>
                  </tr>
                ))}
                {!ad.rows.length && <tr><td colSpan={7} className="muted">还没有确认过的补货建议。在<Link to="/forecast">需求预测</Link>里运行作业并确认补货建议后，这里会对照之后的采购单。</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'kpi' && (
        <>
          <div className="form-row">
            月份 <select value={kp} onChange={(e) => set('kperiod', e.target.value)}>{(perf?.periods ?? []).map((p) => <option key={p}>{p}</option>)}</select>
            <span className="small muted">
              生成考核单时按专项指标“供应链”自动取数（采购经理 KPI-POS-16、采购员 KPI-POS-17、计划的冗余库存、运营的超龄库存）。准时 / 到货按预计到货在当月的明细，合格率按当月入库，降本按当月下单；
              库存类取当月最后一份 FBA 快照，跟进人的供应商评分取滚动 3 个月。采购员按采购单上的姓名、运营按 FBA 库存的负责人对上员工。
            </span>
          </div>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>员工</th><th>岗位</th>{kpiKeys.map((k) => <th key={k} className="num">{k}</th>)}</tr></thead>
              <tbody>
                {(kpi?.rows ?? []).map((r) => (
                  <tr key={r.empNo}><td>{r.name} <span className="muted small">{r.empNo}</span></td><td className="small">{r.position ?? '—'}</td>{kpiKeys.map((k) => <td key={k} className="num">{r.metrics[k] == null ? '' : fmtKpi(k, r.metrics[k])}</td>)}</tr>
                ))}
                {kpi && !kpi.rows.length && <tr><td colSpan={2 + kpiKeys.length} className="muted">当月没有可取的供应链指标。</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
