import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';

type Num = number | null;
interface Block {
  impressions: number; clicks: number; spend: number; orders: number; adSales: number;
  acos: Num; roas: Num; ctr: Num; cpc: Num; cvr: Num; sales: Num; tacos: Num; asoas: Num; settlementAd: Num; reconcileDiff: Num; reconcileRate: Num;
}
interface Day { day: string; spend: number; adSales: number }
interface ParentRow extends Block {
  parentAsin: string; name: string; buUnit: string | null; daysCovered: number; reconcileOk: boolean;
  monthEnd: { headAvg: number; tailAvg: number; change: number } | null; daily: Day[];
}
interface Report {
  period: string; periods: string[]; scope: 'all' | 'limited'; tolerance: number; monthEndDays: number;
  total: Block; daily: Day[]; byType: { adType: string; spend: number; adSales: number; acos: Num }[]; parents: ParentRow[]; warnings: string[];
}

const money = (v: Num) => (v == null ? '—' : v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const int = (v: Num) => (v == null ? '—' : v.toLocaleString('zh-CN'));
const pct = (v: Num, d = 1) => (v == null ? '—' : `${(v * 100).toFixed(d)}%`);

/** 逐日花费迷你柱图；月末 N 天用强调色。 */
function Spark({ days, tailFrom }: { days: Day[]; tailFrom: string }) {
  const max = Math.max(...days.map((d) => d.spend), 1);
  return (
    <span className="spark" title={days.map((d) => `${d.day.slice(5)} ${money(d.spend)}`).join('\n')}>
      {days.map((d) => <i key={d.day} className={d.day >= tailFrom ? 'tail' : ''} style={{ height: `${Math.max(2, (d.spend / max) * 28)}px` }} />)}
    </span>
  );
}

/** 广告日报（阶段 2，日粒度）：父 ASIN 效率、逐日花费、月末动作与销售明细广告费对账。 */
export function AdsDaily() {
  const [qs, setQs] = useSearchParams();
  const [r, setR] = useState<Report | null>(null);
  const [msg, setMsg] = useState('');
  const period = qs.get('period') ?? '';
  useEffect(() => {
    setMsg('');
    api<Report>(`/api/ads/daily${period ? `?period=${period}` : ''}`).then(setR, (e) => setMsg((e as Error).message));
  }, [period]);
  const last = r ? new Date(Date.UTC(Number(r.period.slice(0, 4)), Number(r.period.slice(5, 7)), 0)).getUTCDate() : 30;
  const tailFrom = r ? `${r.period}-${String(last - r.monthEndDays + 1).padStart(2, '0')}` : '';
  return (
    <div>
      <h2>广告日报</h2>
      <p className="muted">
        日粒度广告数据（领星广告报表按日导出，金额为人民币；Ads API 接入后自动同步）。花费与销售额来自广告日报，TACOS 的分母与“销售明细广告费”来自 42 列销售明细（结算口径）。
        两者相差超过 {r ? pct(r.tolerance, 0) : '2%'} 时提示核对。柱图中黄色为月末 {r?.monthEndDays ?? 5} 天。
      </p>
      <div className="form-row">
        月份 <select value={r?.period ?? period} onChange={(e) => setQs({ period: e.target.value })}>{(r?.periods ?? []).map((p) => <option key={p}>{p}</option>)}</select>
        <Link to="/platform/ingest">导入广告日报</Link>
        <Link to="/review/incentive-health">激励健康度（月末异常动作）</Link>
      </div>
      {msg && <p className="notice">{msg}</p>}
      {r && (
        <>
          {r.warnings.map((w) => <p key={w} className="notice small">{w}</p>)}
          <div className="stats">
            <div className="stat">花费<b>{money(r.total.spend)}</b><span className="small">TACOS {pct(r.total.tacos)}</span></div>
            <div className="stat">广告销售额<b>{money(r.total.adSales)}</b><span className="small">ASOAS {pct(r.total.asoas)}</span></div>
            <div className="stat">ACOS<b>{pct(r.total.acos)}</b><span className="small">ROAS {r.total.roas?.toFixed(2) ?? '—'}</span></div>
            <div className="stat">CPC<b>{r.total.cpc?.toFixed(2) ?? '—'}</b><span className="small">CTR {pct(r.total.ctr, 2)} · CVR {pct(r.total.cvr)}</span></div>
          </div>
          <div className="small">
            全部父 ASIN 逐日花费 <Spark days={r.daily} tailFrom={tailFrom} />
            <span className="muted"> · 按广告类型：{r.byType.map((t) => `${t.adType} ${money(t.spend)}（ACOS ${pct(t.acos)}）`).join('；')}</span>
          </div>

          <h3>父 ASIN</h3>
          <div className="table-wrap">
            <table className="compact">
              <thead>
                <tr>
                  <th>父 ASIN</th><th>逐日花费</th><th className="num">花费</th><th className="num">广告销售额</th><th className="num">ACOS</th><th className="num">TACOS</th>
                  <th className="num">CTR</th><th className="num">CPC</th><th className="num">CVR</th><th className="num">月末日均变化</th>
                  <th className="num">销售明细广告费</th><th className="num">对账差异</th>
                </tr>
              </thead>
              <tbody>
                {r.parents.map((p) => (
                  <tr key={p.parentAsin}>
                    <td>{p.name} <span className="muted small">{p.parentAsin}{p.daysCovered < last ? ` · ${p.daysCovered} 天` : ''}</span></td>
                    <td><Spark days={p.daily} tailFrom={tailFrom} /></td>
                    <td className="num">{money(p.spend)}</td><td className="num">{money(p.adSales)}</td><td className="num">{pct(p.acos)}</td><td className="num">{pct(p.tacos)}</td>
                    <td className="num">{pct(p.ctr, 2)}</td><td className="num">{p.cpc?.toFixed(2) ?? '—'}</td><td className="num">{pct(p.cvr)}</td>
                    <td className={`num ${p.monthEnd && p.monthEnd.change < -0.4 ? 'warn' : ''}`}>{p.monthEnd ? pct(p.monthEnd.change, 0) : '—'}</td>
                    <td className="num">{money(p.settlementAd)}</td>
                    <td className={`num ${p.reconcileOk ? '' : 'warn'}`}>{p.reconcileDiff == null ? '—' : `${money(p.reconcileDiff)}（${pct(p.reconcileRate)}）`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted">曝光 {int(r.total.impressions)} · 点击 {int(r.total.clicks)} · 广告订单 {int(r.total.orders)} · 数据范围：{r.scope === 'all' ? '全部' : '本人负责 / 本部门'}</p>
        </>
      )}
    </div>
  );
}
