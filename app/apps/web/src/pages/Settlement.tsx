import { Fragment, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';

interface Cmp { item: string; settlement: number; sales: number; diff: number; ok: boolean; level: 'sku' | 'shop' }
interface Shop { shop: string; currency: string; rate: number | null; lines: number; settlementNet: number; salesNet: number; payout: number; items: Cmp[]; diffs: number }
interface Parent { shop: string; parentAsin: string; parentName: string; items: Cmp[]; diffs: number }
interface Reconcile {
  period: string | null; periods: string[]; source: string; currency: string; tolerance?: { abs: number; rel: number };
  shops: Shop[]; parents: Parent[];
  unmatched: { shop: string; msku: string; known: boolean; lines: number; sales: number; net: number }[];
  unclassified: { shop: string; txnType: string; description: string; column: string; lines: number; amount: number; amountCny: number }[];
  integrity: { badRows: number; sample?: string[] }; warnings?: string[];
  summary: { shops: number; lines: number; settlementNet: number; salesNet: number; shopDiffs: number; parentDiffs: number; unmatched: number; unclassified: number } | null;
}
interface BreakRow { shop: string; currency: string; txnType: string; description: string; column: string; item: string; lines: number; mskus: number; amount: number; amountCny: number }
interface Breakdown { period: string | null; rows: BreakRow[]; items: { item: string; amountCny: number }[] }
interface StlRow {
  shop: string; settlementId: string; first: string | null; last: string | null; lines: number; orders: number; currency: string;
  net: number; transferred: number; gap: number; netCny: number; transferredCny: number; gapCny: number; transferAt: string | null; status: 'open' | 'paid' | 'gap';
}
interface Stl { rows: StlRow[]; summary: { open: number; openCny: number; gaps: number; gapCny: number; transferredCny: number } }
interface Roll { month: string; partial: boolean; begin: number; added: number; reversed: number; end: number; estimated: number }
interface Step { code: string; name: string; sign: number; lines: number; qty: number; amount: number }
interface Accrual {
  period: string | null; months: string[]; currency: string; settings: { overdue_days: number; lookback_days: number; default_net_rate: number };
  cutoffs: { shop: string; cutoff: string | null; firstShip: string; lastShip: string }[]; statusNames: Record<string, string>;
  roll: Roll[]; bridge: { shipped: Omit<Step, 'code' | 'name' | 'sign'>; steps: Step[]; settled: Omit<Step, 'code' | 'name' | 'sign'>; check: number; partial: boolean } | null;
  byStatus: { code: string; name: string; lines: number; qty: number; amount: number }[];
}
interface LedgerLine {
  shop: string; orderId: string; msku: string; shipDate: string | null; postDate: string | null; shipQty: number; postQty: number; value: number | null; estimated: boolean;
  refund: number | null; status: string; statusName: string; daysOpen: number | null; sids: string | null;
}
interface RLine { id: number; shop: string; approvalDate: string; reimbursementId: string; caseId: string; orderId: string; reason: string; msku: string; currency: string; amount: number; qtyCash: number; qtyInventory: number; originalId: string }
interface Reimb {
  period: string | null; periods: string[]; source: string; currency?: string; params: { claim_after_days: number; claim_until_days: number; post_lag_days: number };
  shops: { shop: string; currency: string; lines: number; amount: number; amountCny: number; qtyCash: number; qtyInventory: number; reversal: number }[];
  reasons: { group: string; reasons: string[]; lines: number; amountCny: number; qtyCash: number; qtyInventory: number }[];
  parents: { parentAsin: string | null; parentName: string | null; lines: number; qtyCash: number; qtyInventory: number; amount: number }[];
  reconcile: {
    window: { from: string; to: string };
    summary: { lines: number; matched: number; pending: number; missing: number; orphans: number; reportAmount: number; matchedAmount: number; orphanAmount: number };
    lines: (RLine & { status: 'matched' | 'pending' | 'missing'; settlementId: string | null; postedDate: string | null; lagDays: number | null; settlementCutoff: string | null })[];
    orphans: { id: number; shop: string; msku: string; posted: string; settlementId: string; description: string; amount: number }[];
  } | null;
}
interface Leads {
  today: string; params: Reimb['params']; total: number;
  shops: { shop: string; refunds: number; matured: number; returnedMatured: number; returnRate: number | null; usable: boolean; eligible: number; waiting: number; expired: number; eligibleAmount: number }[];
  rows: { shop: string; orderId: string; msku: string; refundDate: string; amount: number; qty: number; ageDays: number; status: 'waiting' | 'eligible' | 'expired'; claimFrom: string; claimUntil: string }[];
}
interface Txn { id: number; shop: string; postedAt: string; settlementId: string; txnType: string; orderId: string; msku: string; description: string; quantity: number; productSales: number; sellingFees: number; fbaFees: number; other: number; total: number }

const money = (v: number | null | undefined) => (v == null ? '—' : v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const STATUS: Record<StlRow['status'], [string, string]> = { open: ['未回款', 'pending'], paid: ['已回款', 'paid'], gap: ['回款差额', 'rejected'] };
const RSTATUS: Record<string, [string, string]> = { matched: ['已到账', 'paid'], pending: ['待结算', 'pending'], missing: ['结算中未找到', 'rejected'] };
const LSTATUS: Record<string, string> = { eligible: '可申请', waiting: '观察中', expired: '已过期' };
const isQty = (item: string) => item === '销量' || item === '退款量';
const fmt = (item: string, v: number) => (isQty(item) ? v.toLocaleString('zh-CN') : money(v));

/** D11 结算中心（阶段 3 ① 只读切片）：结算交易 → 42 列费用项归类 → 与销售明细对账；回款按结算编号跟踪。 */
export function Settlement() {
  const [qs, setQs] = useSearchParams();
  const tab = qs.get('tab') || 'reconcile';
  const [d, setD] = useState<Reconcile | null>(null);
  const [b, setB] = useState<Breakdown | null>(null);
  const [s, setS] = useState<Stl | null>(null);
  const [txns, setTxns] = useState<{ title: string; total: number; rows: Txn[] } | null>(null);
  const [onlyDiff, setOnlyDiff] = useState(true);
  const [ac, setAc] = useState<Accrual | null>(null);
  const [ledger, setLedger] = useState<{ total: number; rows: LedgerLine[] } | null>(null);
  const lstatus = qs.get('status') || 'overdue';
  const lshop = qs.get('shop') || '';
  const [rb, setRb] = useState<Reimb | null>(null);
  const [leads, setLeads] = useState<Leads | null>(null);
  const [rlines, setRlines] = useState<{ title: string; rows: RLine[] } | null>(null);
  const leadStatus = qs.get('leads') || 'eligible';
  const [msg, setMsg] = useState('');
  const period = qs.get('period') || '';
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(qs);
    if (v) n.set(k, v);
    else n.delete(k);
    setQs(n);
  };
  useEffect(() => {
    setMsg('');
    setTxns(null);
    api<Reconcile>(`/api/finance/settlement/reconcile${period ? `?period=${period}` : ''}`).then(setD, (e) => setMsg((e as Error).message));
    if (tab === 'breakdown') api<Breakdown>(`/api/finance/settlement/breakdown${period ? `?period=${period}` : ''}`).then(setB, (e) => setMsg((e as Error).message));
    if (tab === 'payouts') api<Stl>('/api/finance/settlement/settlements').then(setS, (e) => setMsg((e as Error).message));
    if (tab === 'ledger') api<Accrual>(`/api/finance/settlement/accrual${period ? `?period=${period}` : ''}`).then(setAc, (e) => setMsg((e as Error).message));
  }, [period, tab]);
  const rperiod = qs.get('rperiod') || '';
  useEffect(() => {
    if (tab === 'reimbursements') api<Reimb>(`/api/finance/settlement/reimbursements${rperiod ? `?period=${rperiod}` : ''}`).then(setRb, (e) => setMsg((e as Error).message));
  }, [tab, rperiod]);
  useEffect(() => {
    if (tab !== 'reimbursements') return;
    const p = new URLSearchParams({ status: leadStatus });
    if (lshop) p.set('shop', lshop);
    api<Leads>(`/api/finance/settlement/reimbursements/leads?${p}`).then(setLeads, (e) => setMsg((e as Error).message));
  }, [tab, leadStatus, lshop]);
  const showLines = (title: string, q: Record<string, string>) => {
    api<RLine[]>(`/api/finance/settlement/reimbursements/lines?${new URLSearchParams(q)}`).then((rows) => setRlines({ title, rows }), (e) => setMsg((e as Error).message));
  };
  useEffect(() => {
    if (tab !== 'ledger' || !ac?.period) return;
    const p = new URLSearchParams({ status: lstatus, limit: '200' });
    if (['same', 'later', 'transit', 'overdue'].includes(lstatus)) p.set('shipMonth', ac.period);
    else p.set('postMonth', ac.period);
    if (lshop) p.set('shop', lshop);
    api<{ total: number; rows: LedgerLine[] }>(`/api/finance/settlement/ledger?${p}`).then(setLedger, (e) => setMsg((e as Error).message));
  }, [tab, ac?.period, lstatus, lshop]);
  const drill = (title: string, q: Record<string, string>) => {
    const p = new URLSearchParams({ ...q, limit: '200' });
    api<{ total: number; rows: Txn[] }>(`/api/finance/settlement/txns?${p}`).then((r) => setTxns({ title, ...r }), (e) => setMsg((e as Error).message));
  };
  const cur = d?.period ?? '';
  const sm = d?.summary;
  const tabs: [string, string][] = [
    ['reconcile', `对账${sm ? `（差异 ${sm.shopDiffs + sm.parentDiffs}）` : ''}`],
    ['breakdown', '费用构成'],
    ['payouts', '结算批次与回款'],
    ['ledger', '逐单计提台账'],
    ['reimbursements', 'FBA 赔偿'],
    ['issues', `待处理${sm ? `（${sm.unmatched + sm.unclassified + (d?.integrity.badRows ? 1 : 0)}）` : ''}`],
  ];
  return (
    <div>
      <h2>结算中心</h2>
      <p className="muted">
        亚马逊结算报告（Flat File V2）或交易报告（Date Range Transaction）按店铺导入后，按“交易类型 + 描述 + 金额列”的规则归入 42 列销售明细的费用项，
        换算成 {d?.currency ?? 'CNY'} 后与销售明细（结算口径）逐店铺、逐父 ASIN × 月对账。广告、仓储、优惠券等账户级费用在结算报告里不带 MSKU，只在店铺层对账。
        规则、汇率与容差在<Link to="/platform/config?type=settlement_settings">结算对账参数</Link>中维护（当前 {d?.source ?? '…'}
        {d?.tolerance ? `，容差 max(${d.tolerance.abs} 元, ${(d.tolerance.rel * 100).toFixed(1)}%)` : ''}）。
      </p>
      <div className="form-row">
        月份 <select value={cur} onChange={(e) => set('period', e.target.value)}>{(d?.periods ?? []).map((p) => <option key={p}>{p}</option>)}</select>
        <Link to="/platform/ingest">导入结算报告（批次标签填店铺编码）</Link>
      </div>
      {msg && <p className="notice">{msg}</p>}
      {d && !d.period && <p className="notice">还没有结算交易数据。请在导入中心选择“结算报告 Flat File V2（亚马逊）”或“结算交易明细（亚马逊）”，批次标签填店铺编码。</p>}
      {(d?.warnings ?? []).map((w) => <p key={w} className="notice">{w}</p>)}
      {sm && (
        <div className="stats">
          <div className="stat">结算交易<b>{sm.lines.toLocaleString('zh-CN')}</b><span className="small">{sm.shops} 个店铺</span></div>
          <div className="stat">结算净额<b>{money(sm.settlementNet)}</b><span className="small">销售明细对应项合计 {money(sm.salesNet)}</span></div>
          <div className={`stat ${sm.shopDiffs + sm.parentDiffs ? 'warn' : ''}`}>超出容差<b>{sm.shopDiffs + sm.parentDiffs}</b><span className="small">店铺层 {sm.shopDiffs} 项 · 父 ASIN 层 {sm.parentDiffs} 项</span></div>
          <div className={`stat ${sm.unmatched + sm.unclassified ? 'warn' : ''}`}>待处理<b>{sm.unmatched + sm.unclassified}</b><span className="small">未匹配 MSKU {sm.unmatched} · 未分类 {sm.unclassified}</span></div>
        </div>
      )}
      <div className="tabs">
        {tabs.map(([k, n]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => set('tab', k)}>{n}</button>)}
      </div>

      {tab === 'reconcile' && d?.period && (
        <>
          <h3>店铺层（全部费用项，含账户级）</h3>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>店铺</th><th>费用项</th><th>层级</th><th className="num">结算报告</th><th className="num">销售明细</th><th className="num">差额</th><th></th></tr></thead>
              <tbody>
                {d.shops.map((sh) => (
                  <Fragment key={sh.shop}>
                    <tr><td colSpan={7}><b>{sh.shop}</b> <span className="muted small">{sh.currency} × {sh.rate ?? '缺汇率'} · {sh.lines.toLocaleString('zh-CN')} 笔 · 已回款 {money(sh.payout)}</span></td></tr>
                    {sh.items.map((i) => (
                      <tr key={i.item} className={i.ok ? '' : 'warn'}>
                        <td></td><td>{i.item}</td><td className="small muted">{i.level === 'shop' ? '账户级' : 'SKU 级'}</td>
                        <td className="num">{fmt(i.item, i.settlement)}</td><td className="num">{fmt(i.item, i.sales)}</td>
                        <td className={`num ${i.ok ? '' : 'warn'}`}>{fmt(i.item, i.diff)}</td><td>{i.ok ? <span className="ok">✓</span> : '超出容差'}</td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <h3>父 ASIN 层（SKU 级费用项）</h3>
          <label className="small"><input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} /> 只看有差异的父 ASIN</label>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>店铺</th><th>父 ASIN</th><th>费用项</th><th className="num">结算报告</th><th className="num">销售明细</th><th className="num">差额</th></tr></thead>
              <tbody>
                {d.parents.filter((p) => !onlyDiff || p.diffs).map((p) =>
                  p.items.filter((i) => !onlyDiff || !i.ok).map((i, k) => (
                    <tr key={`${p.shop}|${p.parentAsin}|${i.item}`} className={i.ok ? '' : 'warn'}>
                      <td>{k === 0 ? p.shop : ''}</td>
                      <td>{k === 0 ? <>{p.parentAsin || '—'} <span className="muted small">{p.parentName}</span></> : ''}</td>
                      <td>{i.item}</td><td className="num">{fmt(i.item, i.settlement)}</td><td className="num">{fmt(i.item, i.sales)}</td>
                      <td className={`num ${i.ok ? '' : 'warn'}`}>{fmt(i.item, i.diff)}</td>
                    </tr>
                  )),
                )}
                {onlyDiff && !d.parents.some((p) => p.diffs) && <tr><td colSpan={6} className="muted">所有父 ASIN 的 SKU 级费用项都在容差内。</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="small muted">常见差异原因：退款 / 订单在月末发生、下期才结算（在途）；MSKU 未挂父 ASIN；领星未同步的新 Listing；规则未覆盖的新交易类型。逐单计提台账与在途拆分在下一批。</p>
        </>
      )}

      {tab === 'breakdown' && b?.period && (
        <>
          <h3>按费用项（{b.period}，{d?.currency}）</h3>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>费用项</th><th>店铺</th><th>交易类型</th><th>描述</th><th>列</th><th className="num">笔数</th><th className="num">原币</th><th className="num">记账币种</th></tr></thead>
              <tbody>
                {b.items.filter((x) => x.item !== '忽略').map((x) => (
                  <Fragment key={x.item}>
                    <tr className={x.item === '未分类' ? 'warn' : ''}><td><b>{x.item}</b></td><td colSpan={6}></td><td className="num"><b>{money(x.amountCny)}</b></td></tr>
                    {b.rows.filter((r) => r.item === x.item).map((r, i) => (
                      <tr key={i}>
                        <td></td><td>{r.shop}</td><td>{r.txnType}</td><td className="small">{r.description}{r.mskus ? `（${r.mskus} 个 MSKU）` : ''}</td><td className="small muted">{r.column}</td>
                        <td className="num"><a href="#" onClick={(e) => { e.preventDefault(); drill(`${r.shop} · ${r.txnType} · ${r.description}`, { period: b.period!, shop: r.shop, type: r.txnType }); }}>{r.lines.toLocaleString('zh-CN')}</a></td>
                        <td className="num">{money(r.amount)} <span className="muted small">{r.currency}</span></td><td className="num">{money(r.amountCny)}</td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted">“回款”是转账到银行卡的金额，不进费用项；代收代缴的税（product sales tax / marketplace withheld tax 等）按规则忽略。</p>
        </>
      )}

      {tab === 'payouts' && s && (
        <>
          <div className="stats">
            <div className="stat">已回款<b>{money(s.summary.transferredCny)}</b></div>
            <div className="stat">未回款<b>{money(s.summary.openCny)}</b><span className="small">{s.summary.open} 个结算周期未关闭或未转账</span></div>
            <div className={`stat ${s.summary.gaps ? 'warn' : ''}`}>回款差额<b>{money(s.summary.gapCny)}</b><span className="small">{s.summary.gaps} 个周期转账与净额不符（常见：预留金、负余额扣款）</span></div>
          </div>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>店铺</th><th>结算编号</th><th>交易区间</th><th className="num">笔数</th><th className="num">净额（原币）</th><th className="num">已转账</th><th className="num">差额</th><th>转账时间</th><th>状态</th></tr></thead>
              <tbody>
                {s.rows.map((r) => (
                  <tr key={`${r.shop}|${r.settlementId}`} className={r.status === 'gap' ? 'warn' : ''}>
                    <td>{r.shop}</td>
                    <td><a href="#" onClick={(e) => { e.preventDefault(); drill(`${r.shop} · 结算 ${r.settlementId}`, { shop: r.shop, settlementId: r.settlementId }); }}>{r.settlementId}</a></td>
                    <td className="small">{r.first?.slice(0, 10)} ~ {r.last?.slice(0, 10)}</td><td className="num">{r.lines.toLocaleString('zh-CN')}</td>
                    <td className="num">{money(r.net)} <span className="muted small">{r.currency}</span></td><td className="num">{money(r.transferred)}</td>
                    <td className={`num ${r.status === 'gap' ? 'warn' : ''}`}>{r.status === 'paid' ? '—' : money(r.gap)}</td>
                    <td className="small">{r.transferAt?.slice(0, 16) ?? '—'}</td><td><span className={`badge ${STATUS[r.status][1]}`}>{STATUS[r.status][0]}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'ledger' && ac && !ac.period && <p className="notice">还没有发货数据。请在导入中心选择“FBA 发货报告（亚马逊）”，批次标签填店铺编码。</p>}
      {tab === 'ledger' && ac?.period && ac.bridge && (
        <>
          <p className="small muted">
            FBA 发货报告与结算交易按 店铺 × 订单号 × MSKU 对上，金额为订单行的结算合计（订单净额）。未结算订单按近 {ac.settings.lookback_days} 天同 MSKU 已结算订单的单件净额估计，
            发货超过 {ac.settings.overdue_days} 天仍未结算算超期。结算数据截至：{ac.cutoffs.map((c) => `${c.shop} ${c.cutoff ?? '—'}（发货数据 ${c.firstShip} ~ ${c.lastShip}）`).join('；')}。
          </p>
          <div className="stats">
            <div className="stat">期末计提余额<b>{money(ac.roll.find((r) => r.month === ac.period)?.end)}</b><span className="small">已发货、月末尚未结算的订单</span></div>
            <div className="stat">其中按估计<b>{money(ac.roll.find((r) => r.month === ac.period)?.estimated)}</b><span className="small">在途 + 超期（尚无结算金额）</span></div>
            <div className={`stat ${ac.byStatus.find((x) => x.code === 'overdue')?.lines ? 'warn' : ''}`}>超期未结算<b>{ac.byStatus.find((x) => x.code === 'overdue')?.lines ?? 0}</b><span className="small">个订单行，需追查（丢件、漏结算、扣留）</span></div>
          </div>
          <h3>{ac.period} 发货口径 → 结算口径（订单净额，{ac.currency}）</h3>
          {ac.bridge.partial && <p className="notice">本月发货数据从月中开始，发货口径不完整。</p>}
          <table className="compact">
            <tbody>
              <tr><td><b>本月发货的订单</b></td><td className="num">{ac.bridge.shipped.lines.toLocaleString('zh-CN')} 行</td><td className="num"><b>{money(ac.bridge.shipped.amount)}</b></td></tr>
              {ac.bridge.steps.map((x) => (
                <tr key={x.code} className={x.code === 'overdue' && x.lines ? 'warn' : ''}>
                  <td>{x.sign > 0 ? '＋' : '－'} {x.name}</td><td className="num">{x.lines.toLocaleString('zh-CN')} 行</td><td className="num">{money(x.amount)}</td>
                </tr>
              ))}
              <tr><td><b>＝ 本月结算的订单</b></td><td className="num">{ac.bridge.settled.lines.toLocaleString('zh-CN')} 行</td><td className="num"><b>{money(ac.bridge.settled.amount)}</b></td></tr>
            </tbody>
          </table>
          {Math.abs(ac.bridge.check) > 0.05 && <p className="warn small">桥接不平：{money(ac.bridge.check)}</p>}
          <h3>月度计提（发货月确认，结算月转回）</h3>
          <table className="compact">
            <thead><tr><th>月份</th><th className="num">期初</th><th className="num">＋ 本月新增</th><th className="num">－ 本月转回</th><th className="num">＝ 期末</th><th className="num">其中按估计</th></tr></thead>
            <tbody>
              {ac.roll.map((r) => (
                <tr key={r.month}><td>{r.month}{r.partial ? <span className="muted small">（发货数据不完整）</span> : ''}</td><td className="num">{money(r.begin)}</td><td className="num">{money(r.added)}</td><td className="num">{money(r.reversed)}</td><td className="num"><b>{money(r.end)}</b></td><td className="num">{money(r.estimated)}</td></tr>
              ))}
            </tbody>
          </table>
          <h3>台账明细</h3>
          <div className="tabs">
            {ac.byStatus.map((x) => (
              <button key={x.code} className={lstatus === x.code ? 'on' : ''} onClick={() => set('status', x.code)}>{x.name}（{x.lines.toLocaleString('zh-CN')}）</button>
            ))}
          </div>
          {ledger && (
            <div className="table-wrap">
              <p className="small muted">共 {ledger.total.toLocaleString('zh-CN')} 行{ledger.total > ledger.rows.length ? `，显示前 ${ledger.rows.length} 行` : ''}{lshop ? ` · 店铺 ${lshop}` : ''}</p>
              <table className="compact">
                <thead><tr><th>店铺</th><th>订单号</th><th>MSKU</th><th>发货日</th><th>结算日</th><th className="num">发货数量</th><th className="num">结算数量</th><th className="num">订单净额（原币）</th><th className="num">退款</th><th>状态</th><th className="num">未结算天数</th></tr></thead>
                <tbody>
                  {ledger.rows.map((r) => (
                    <tr key={`${r.shop}|${r.orderId}|${r.msku}`} className={r.status === 'overdue' ? 'warn' : ''}>
                      <td>{r.shop}</td>
                      <td className="small"><a href="#" onClick={(e) => { e.preventDefault(); drill(`订单 ${r.orderId}`, { orderId: r.orderId }); }}>{r.orderId}</a></td>
                      <td>{r.msku}</td><td className="small">{r.shipDate ?? '—'}</td><td className="small">{r.postDate ?? '—'}</td>
                      <td className="num">{r.shipQty || '—'}</td><td className="num">{r.postQty || '—'}</td>
                      <td className="num">{money(r.value)}{r.estimated ? <span className="muted small">（估）</span> : ''}</td>
                      <td className="num">{r.refund ? money(r.refund) : ''}</td><td>{r.statusName}</td><td className="num">{r.daysOpen ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {tab === 'reimbursements' && rb && !rb.period && <p className="notice">还没有赔偿数据。请在导入中心选择“FBA 赔偿报告（亚马逊）”，批次标签填店铺编码；接了 SP-API 的店铺由连接器每天拉取。</p>}
      {tab === 'reimbursements' && rb?.period && rb.reconcile && (
        <>
          <p className="small muted">
            FBA 赔偿报告（GET_FBA_REIMBURSEMENTS_DATA）按批准日归月。现金赔偿与结算交易里归入“FBA库存赔偿”的行按 店铺 + MSKU + 金额 逐笔对上，过账日在批准日前 3 天到后 {rb.params.post_lag_days} 天内；
            库存赔偿（补回库存）没有现金，不进结算。参数在<Link to="/platform/config?type=settlement_settings">结算对账参数</Link>的 reimbursement 段（当前 {rb.source}）。
          </p>
          <div className="form-row">
            赔偿批准月 <select value={rb.period} onChange={(e) => set('rperiod', e.target.value)}>{rb.periods.map((p) => <option key={p}>{p}</option>)}</select>
            <Link to="/platform/ingest">导入 FBA 赔偿报告（批次标签填店铺编码）</Link>
          </div>
          <div className="stats">
            <div className="stat">赔偿金额<b>{money(rb.shops.reduce((t, x) => t + x.amountCny, 0))}</b><span className="small">{rb.currency ?? 'CNY'}，{rb.shops.reduce((t, x) => t + x.lines, 0)} 行</span></div>
            <div className="stat">赔偿件数<b>{rb.shops.reduce((t, x) => t + x.qtyCash + x.qtyInventory, 0)}</b><span className="small">现金 {rb.shops.reduce((t, x) => t + x.qtyCash, 0)} · 补库存 {rb.shops.reduce((t, x) => t + x.qtyInventory, 0)}</span></div>
            <div className={`stat ${rb.reconcile.summary.missing + rb.reconcile.summary.orphans ? 'warn' : ''}`}>
              对账<b>{rb.reconcile.summary.matched} / {rb.reconcile.summary.lines}</b>
              <span className="small">待结算 {rb.reconcile.summary.pending} · 未找到 {rb.reconcile.summary.missing} · 结算有报告无 {rb.reconcile.summary.orphans}</span>
            </div>
            <div className={`stat ${leads?.shops.some((x) => x.eligible) ? 'warn' : ''}`}>
              待索赔线索<b>{leads?.shops.reduce((t, x) => t + x.eligible, 0) ?? '…'}</b>
              <span className="small">退款未退货也未赔偿、已满 {rb.params.claim_after_days} 天</span>
            </div>
          </div>
          <h3>按店铺</h3>
          <table className="compact">
            <thead><tr><th>店铺</th><th>币种</th><th className="num">行数</th><th className="num">原币金额</th><th className="num">其中冲回</th><th className="num">{rb.currency ?? 'CNY'}</th><th className="num">现金件数</th><th className="num">补库存件数</th></tr></thead>
            <tbody>
              {rb.shops.map((x) => (
                <tr key={x.shop}>
                  <td><a href="#" onClick={(e) => { e.preventDefault(); showLines(`${x.shop} · ${rb.period}`, { period: rb.period!, shop: x.shop }); }}>{x.shop}</a></td>
                  <td>{x.currency}</td><td className="num">{x.lines}</td><td className="num">{money(x.amount)}</td><td className="num">{x.reversal ? money(x.reversal) : ''}</td>
                  <td className="num">{money(x.amountCny)}</td><td className="num">{x.qtyCash}</td><td className="num">{x.qtyInventory}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>按原因</h3>
          <table className="compact">
            <thead><tr><th>原因归类</th><th>亚马逊原因代码</th><th className="num">行数</th><th className="num">{rb.currency ?? 'CNY'}</th><th className="num">现金件数</th><th className="num">补库存件数</th></tr></thead>
            <tbody>
              {rb.reasons.map((x) => (
                <tr key={x.group}>
                  <td><a href="#" onClick={(e) => { e.preventDefault(); showLines(`${x.group} · ${rb.period}`, { period: rb.period!, group: x.group }); }}>{x.group}</a></td>
                  <td className="small muted">{x.reasons.join('、')}</td><td className="num">{x.lines}</td><td className="num">{money(x.amountCny)}</td><td className="num">{x.qtyCash}</td><td className="num">{x.qtyInventory}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>按父 ASIN</h3>
          <table className="compact">
            <thead><tr><th>父 ASIN</th><th className="num">行数</th><th className="num">现金件数</th><th className="num">补库存件数</th><th className="num">原币金额</th></tr></thead>
            <tbody>
              {rb.parents.map((x) => (
                <tr key={x.parentAsin ?? ''}><td>{x.parentName ?? x.parentAsin ?? <span className="warn">未匹配父 ASIN</span>}</td><td className="num">{x.lines}</td><td className="num">{x.qtyCash}</td><td className="num">{x.qtyInventory}</td><td className="num">{money(x.amount)}</td></tr>
              ))}
            </tbody>
          </table>
          {rlines && (
            <>
              <h3>赔偿明细：{rlines.title} <span className="muted small">{rlines.rows.length} 行</span> <button onClick={() => setRlines(null)}>收起</button></h3>
              <div className="table-wrap">
                <table className="compact">
                  <thead><tr><th>批准日</th><th>赔偿编号</th><th>案例号</th><th>订单号</th><th>原因</th><th>MSKU</th><th className="num">现金件数</th><th className="num">补库存件数</th><th className="num">金额</th><th>原赔偿</th></tr></thead>
                  <tbody>
                    {rlines.rows.map((x) => (
                      <tr key={x.id}>
                        <td className="small">{x.approvalDate}</td><td className="small">{x.reimbursementId}</td><td className="small">{x.caseId}</td><td className="small">{x.orderId}</td><td className="small">{x.reason}</td>
                        <td>{x.msku}</td><td className="num">{x.qtyCash || ''}</td><td className="num">{x.qtyInventory || ''}</td><td className="num">{money(x.amount)} {x.currency}</td><td className="small muted">{x.originalId}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <h3>现金赔偿 ↔ 结算交易 <span className="muted small">结算候选窗口 {rb.reconcile.window.from} ~ {rb.reconcile.window.to}</span></h3>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>店铺</th><th>批准日</th><th>赔偿编号</th><th>原因</th><th>MSKU</th><th className="num">金额</th><th>状态</th><th>结算编号</th><th>过账日</th><th className="num">间隔天数</th></tr></thead>
              <tbody>
                {rb.reconcile.lines.map((x) => (
                  <tr key={x.id} className={x.status === 'missing' ? 'warn' : ''}>
                    <td>{x.shop}</td><td className="small">{x.approvalDate}</td><td className="small">{x.reimbursementId}</td><td className="small">{x.reason}</td><td>{x.msku}</td>
                    <td className="num">{money(x.amount)} {x.currency}</td><td><span className={`badge ${RSTATUS[x.status][1]}`}>{RSTATUS[x.status][0]}</span></td>
                    <td className="small">{x.settlementId ?? (x.status === 'pending' ? `结算数据截至 ${x.settlementCutoff ?? '—'}` : '')}</td><td className="small">{x.postedDate ?? ''}</td><td className="num">{x.lagDays ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rb.reconcile.orphans.length > 0 && (
            <>
              <h4>结算里有、赔偿报告里没有（{money(rb.reconcile.summary.orphanAmount)}）</h4>
              <p className="small muted">通常是赔偿报告没下载全（时间窗不够），补导入覆盖该日期的赔偿报告即可。</p>
              <table className="compact">
                <thead><tr><th>店铺</th><th>过账日</th><th>结算编号</th><th>MSKU</th><th>描述</th><th className="num">金额</th></tr></thead>
                <tbody>
                  {rb.reconcile.orphans.map((x) => (
                    <tr key={x.id}><td>{x.shop}</td><td className="small">{x.posted}</td><td className="small">{x.settlementId}</td><td>{x.msku}</td><td className="small">{x.description}</td><td className="num">{money(x.amount)}</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          <h3>待索赔线索：FBA 退款后未退货、也未赔偿</h3>
          <p className="small muted">
            买家退款后 {rb.params.claim_after_days} 天仍未退回（FBA 退货报告里没有该订单）、赔偿报告里也没有该订单的，可在 Seller Central 申请赔偿；退款超过 {rb.params.claim_until_days} 天视为过期（以 Seller Central 当期政策为准）。
            依赖客服模块的 FBA 退货报告：某店铺退款满 30 天的订单里，能在退货报告中找到的不足 20%，视为退货数据不全，不出线索。
          </p>
          {leads && (
            <>
              <table className="compact">
                <thead><tr><th>店铺</th><th className="num">FBA 退款订单</th><th className="num">满 30 天</th><th className="num">其中已退货</th><th>退货数据</th><th className="num">可申请</th><th className="num">观察中</th><th className="num">已过期</th><th className="num">可申请金额（原币）</th></tr></thead>
                <tbody>
                  {leads.shops.map((g) => (
                    <tr key={g.shop} className={!g.usable ? 'warn' : ''}>
                      <td>{g.shop}</td><td className="num">{g.refunds}</td><td className="num">{g.matured}</td><td className="num">{g.returnedMatured}{g.returnRate != null ? `（${(g.returnRate * 100).toFixed(0)}%）` : ''}</td>
                      <td className="small">{g.usable ? '可用' : '不全，未出线索'}</td><td className="num">{g.eligible}</td><td className="num">{g.waiting}</td><td className="num">{g.expired}</td><td className="num">{money(g.eligibleAmount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="tabs">
                {Object.entries(LSTATUS).map(([k, n]) => <button key={k} className={leadStatus === k ? 'on' : ''} onClick={() => set('leads', k)}>{n}</button>)}
                {lshop && <button onClick={() => set('shop', '')}>全部店铺（当前 {lshop}）</button>}
              </div>
              {leads.rows.length ? (
                <div className="table-wrap">
                  <p className="small muted">共 {leads.total} 单{leads.total > leads.rows.length ? `，显示前 ${leads.rows.length} 单` : ''}</p>
                  <table className="compact">
                    <thead><tr><th>店铺</th><th>订单号</th><th>MSKU</th><th>退款日</th><th className="num">退款金额</th><th className="num">数量</th><th className="num">已过天数</th><th>可申请日</th><th>截止日</th><th>状态</th></tr></thead>
                    <tbody>
                      {leads.rows.map((x) => (
                        <tr key={`${x.shop}|${x.orderId}|${x.msku}`}>
                          <td>{x.shop}</td>
                          <td className="small"><a href="#" onClick={(e) => { e.preventDefault(); drill(`订单 ${x.orderId}`, { orderId: x.orderId }); }}>{x.orderId}</a></td>
                          <td>{x.msku}</td><td className="small">{x.refundDate}</td><td className="num">{money(x.amount)}</td><td className="num">{x.qty}</td><td className="num">{x.ageDays}</td>
                          <td className="small">{x.claimFrom}</td><td className="small">{x.claimUntil}</td><td>{LSTATUS[x.status]}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="muted">无。</p>}
            </>
          )}
        </>
      )}

      {tab === 'issues' && d?.period && (
        <>
          <h3>未匹配父 ASIN 的 MSKU</h3>
          {d.unmatched.length ? (
            <table className="compact">
              <thead><tr><th>店铺</th><th>MSKU</th><th>主数据</th><th className="num">笔数</th><th className="num">销售额</th><th className="num">净额</th><th></th></tr></thead>
              <tbody>
                {d.unmatched.map((u) => (
                  <tr key={`${u.shop}|${u.msku}`}>
                    <td>{u.shop}</td><td>{u.msku}</td><td className="small">{u.known ? 'Listing 已有，未挂父 ASIN' : '不在 Listing 主数据'}</td>
                    <td className="num"><a href="#" onClick={(e) => { e.preventDefault(); drill(`${u.shop} · ${u.msku}`, { period: cur, shop: u.shop, msku: u.msku }); }}>{u.lines}</a></td>
                    <td className="num">{money(u.sales)}</td><td className="num">{money(u.net)}</td>
                    <td><Link to="/products/governance">去主数据治理</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="muted">无。</p>}
          <h3>未分类交易（没有命中归类规则）</h3>
          {d.unclassified.length ? (
            <table className="compact">
              <thead><tr><th>店铺</th><th>交易类型</th><th>描述</th><th>列</th><th className="num">笔数</th><th className="num">原币</th><th className="num">记账币种</th></tr></thead>
              <tbody>
                {d.unclassified.map((u, i) => (
                  <tr key={i}><td>{u.shop}</td><td>{u.txnType}</td><td>{u.description}</td><td className="small muted">{u.column}</td><td className="num">{u.lines}</td><td className="num">{money(u.amount)}</td><td className="num">{money(u.amountCny)}</td></tr>
                ))}
              </tbody>
            </table>
          ) : <p className="muted">无。</p>}
          <p className="small muted">在<Link to="/platform/config?type=settlement_settings">结算对账参数</Link>里补一条规则（交易类型 / 描述正则 → 费用项）并发布新版本，对账即时生效，无需重新导入。</p>
          <h3>行合计校验</h3>
          <p className={d.integrity.badRows ? 'warn' : 'muted'}>
            {d.integrity.badRows ? `${d.integrity.badRows} 行的 total 不等于各金额列之和（可能是下载截断或手工改过表），例如：${(d.integrity.sample ?? []).join('；')}` : '全部行的 total 与各金额列之和一致。'}
          </p>
        </>
      )}

      {txns && (
        <>
          <h3>交易明细：{txns.title} <span className="muted small">共 {txns.total.toLocaleString('zh-CN')} 笔{txns.total > txns.rows.length ? `，显示前 ${txns.rows.length} 笔` : ''}</span> <button onClick={() => setTxns(null)}>收起</button></h3>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>时间</th><th>结算编号</th><th>类型</th><th>订单号</th><th>MSKU</th><th>描述</th><th className="num">数量</th><th className="num">商品销售额</th><th className="num">销售佣金</th><th className="num">FBA 费</th><th className="num">其他</th><th className="num">合计</th></tr></thead>
              <tbody>
                {txns.rows.map((t) => (
                  <tr key={t.id}>
                    <td className="small">{t.postedAt.slice(0, 16)}</td><td className="small">{t.settlementId}</td><td>{t.txnType}</td><td className="small">{t.orderId}</td><td>{t.msku}</td>
                    <td className="small">{t.description}</td><td className="num">{t.quantity || ''}</td><td className="num">{money(t.productSales)}</td><td className="num">{money(t.sellingFees)}</td>
                    <td className="num">{money(t.fbaFees)}</td><td className="num">{money(t.other)}</td><td className="num"><b>{money(t.total)}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
