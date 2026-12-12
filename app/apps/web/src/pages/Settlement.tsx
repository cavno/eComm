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
interface Txn { id: number; shop: string; postedAt: string; settlementId: string; txnType: string; orderId: string; msku: string; description: string; quantity: number; productSales: number; sellingFees: number; fbaFees: number; other: number; total: number }

const money = (v: number | null | undefined) => (v == null ? '—' : v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const STATUS: Record<StlRow['status'], [string, string]> = { open: ['未回款', 'pending'], paid: ['已回款', 'paid'], gap: ['回款差额', 'rejected'] };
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
  }, [period, tab]);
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
