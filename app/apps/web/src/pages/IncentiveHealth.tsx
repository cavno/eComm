import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';

interface Scheme { schemeCode: string; scheme: string; people: number; total: number; min: number; median: number; max: number; zero: number; zeroRatio: number; prevZeroRatio: number | null; zeroReasons: Record<string, string[]>; capHits: number; capRate: number }
interface Health {
  period: string; runStatus: string; thresholds: Record<string, number>; thresholdSource: string;
  costRate: { scope: string; incentive: number; profit: number | null; rate: number | null; limit: number }[];
  schemes: Scheme[];
  monthEnd: { available: boolean; source: string; note: string; rows: { parentAsin: string; headAvg: number; tailAvg: number; change: number }[] };
  caliberDiff: {
    available: boolean;
    note: string;
    rows: { empNo: string | null; name: string; settlementGross: number; shippingGross: number; diff: number; diffRate: number | null; streak: number; persistent: boolean }[];
  };
  appeals: { total: number; accepted: number; rejected: number; open: number; people: number; appealRate: number; changeRate: number | null };
  alerts: { level: 'red' | 'amber'; topic: string; text: string }[];
}

const money = (v: number | null) => (v == null ? '—' : v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const pct = (v: number | null) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`);
const TH: Record<string, string> = {
  cost_rate_limit: '提成成本率上限',
  zero_ratio_alert: '零发放告警比例',
  cap_rate_alert: '封顶触发率告警',
  appeal_change_alert: '改判率告警',
  month_end_drop_alert: '月末广告骤降告警',
  caliber_diff_streak: '口径差异连续同向',
  caliber_diff_ratio: '口径差异率下限',
};
const thText = (k: string, v: number) => (k === 'caliber_diff_streak' ? `${TH[k]} ${v} 个月` : `${TH[k] ?? k} ${(v * 100).toFixed(1).replace(/\.0$/, '')}%`);

/** 激励健康度看板（PRD v2.0 §6.4）。 */
export function IncentiveHealth() {
  const [periods, setPeriods] = useState<string[]>([]);
  const [period, setPeriod] = useState('');
  const [h, setH] = useState<Health | null>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    void api<string[]>('/api/metrics/periods').then((p) => {
      setPeriods(p);
      if (p.length) setPeriod(p[0]);
    });
  }, []);
  useEffect(() => {
    if (!period) return;
    setMsg('');
    setH(null);
    api<Health>(`/api/review/incentive-health?period=${period}`).then(setH, (e) => setMsg((e as Error).message));
  }, [period]);
  return (
    <div>
      <h2>激励健康度</h2>
      <p className="muted">
        检查激励方案是否在奖励我们想要的行为：成本是否可控、是否大面积零发放或频繁封顶、月末是否有“挪业绩”的动作、申诉是否频繁被改判。
        阈值即假设，可在 <Link to="/platform/config?type=incentive_settings">提成通用设置</Link> 的 health 中调整。
      </p>
      <div className="form-row">
        月份 <select value={period} onChange={(e) => setPeriod(e.target.value)}>{periods.map((p) => <option key={p}>{p}</option>)}</select>
        <Link to="/review/cockpit">经营驾驶舱</Link>
        <Link to="/incentive/runs">提成核算</Link>
      </div>
      {msg && <p className="notice">{msg}</p>}
      {h && (
        <>
          <div className="card detail-card">
            <b>告警（{h.alerts.length}）</b> <span className="muted small">核算状态：{h.runStatus === 'confirmed' ? '已确认' : '待确认'} · 阈值来源：{h.thresholdSource}</span>
            {!h.alerts.length && <p className="ok small">无告警。</p>}
            <ul className="small">{h.alerts.map((a, i) => <li key={i} className={a.level === 'red' ? 'error' : 'warn'}>【{a.topic}】{a.text}</li>)}</ul>
            <div className="small muted">{Object.entries(h.thresholds).map(([k, v]) => thText(k, v)).join(' · ')}</div>
          </div>

          <h3>① 提成成本率（应发提成 ÷ 贡献利润）</h3>
          <table className="compact">
            <thead><tr><th>范围</th><th className="num">应发提成</th><th className="num">贡献利润</th><th className="num">成本率</th><th className="num">上限</th></tr></thead>
            <tbody>
              {h.costRate.map((c) => (
                <tr key={c.scope} className={c.rate != null && c.rate > c.limit ? 'warn' : ''}>
                  <td>{c.scope}</td><td className="num">{money(c.incentive)}</td><td className="num">{money(c.profit)}</td><td className="num">{pct(c.rate)}</td><td className="num">{pct(c.limit)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <h3>② 分布与零发放 · ③ 封顶触发率（按方案）</h3>
          <table className="compact">
            <thead>
              <tr><th>方案</th><th className="num">人数</th><th className="num">合计</th><th className="num">最低 / 中位 / 最高</th><th className="num">零发放</th><th className="num">上月零发放</th><th>零发放原因</th><th className="num">封顶</th></tr>
            </thead>
            <tbody>
              {h.schemes.map((s) => (
                <tr key={s.schemeCode} className={s.zeroRatio >= h.thresholds.zero_ratio_alert && s.people > 1 ? 'warn' : ''}>
                  <td>{s.scheme}</td><td className="num">{s.people}</td><td className="num">{money(s.total)}</td>
                  <td className="num small">{money(s.min)} / {money(s.median)} / {money(s.max)}</td>
                  <td className="num">{s.zero}（{pct(s.zeroRatio)}）</td><td className="num">{pct(s.prevZeroRatio)}</td>
                  <td className="small wrap">{Object.entries(s.zeroReasons).map(([k, v]) => `${k}：${v.join('、')}`).join('；')}</td>
                  <td className="num">{s.capHits}（{pct(s.capRate)}）</td>
                </tr>
              ))}
            </tbody>
          </table>

          <h3>④ 月末异常动作</h3>
          <p className="small">
            {h.monthEnd.available ? h.monthEnd.note : <span className="muted">暂不可用：{h.monthEnd.note}</span>} <Link to={`/ads/daily?period=${period}`}>广告日报</Link>
          </p>
          {h.monthEnd.available && (
            <table className="compact">
              <thead><tr><th>父 ASIN</th><th className="num">前期日均广告费</th><th className="num">月末 5 天日均</th><th className="num">变化</th></tr></thead>
              <tbody>
                {h.monthEnd.rows.map((r) => (
                  <tr key={r.parentAsin} className={r.change < -h.thresholds.month_end_drop_alert ? 'warn' : ''}>
                    <td>{r.parentAsin}</td><td className="num">{money(r.headAvg)}</td><td className="num">{money(r.tailAvg)}</td><td className="num">{pct(r.change)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h3>⑤ 口径差异（发货口径 − 结算口径，个人归属毛利）</h3>
          <p className="small">
            {h.caliberDiff.available ? h.caliberDiff.note : <span className="muted">暂不可用：{h.caliberDiff.note}</span>} <Link to={`/review/caliber-diff?period=${period}`}>口径差异对账表（按原因分解）</Link>
          </p>
          {h.caliberDiff.available && (
            <table className="compact">
              <thead><tr><th>员工</th><th className="num">结算口径</th><th className="num">发货口径</th><th className="num">差额</th><th className="num">差异率</th><th className="num">连续同向</th></tr></thead>
              <tbody>
                {h.caliberDiff.rows.map((r) => (
                  <tr key={r.empNo ?? r.name} className={r.persistent ? 'warn' : ''}>
                    <td>{r.name} <span className="muted small">{r.empNo}</span></td><td className="num">{money(r.settlementGross)}</td><td className="num">{money(r.shippingGross)}</td>
                    <td className="num">{money(r.diff)}</td><td className="num">{pct(r.diffRate)}</td><td className="num">{r.streak ? `${Math.abs(r.streak)} 个月${r.streak > 0 ? '偏高' : '偏低'}` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h3>⑥ 申诉率与改判率</h3>
          <p className="small">
            申诉 {h.appeals.total} 条（{h.appeals.people} 人中 {pct(h.appeals.appealRate)}），改判 {h.appeals.accepted}、驳回 {h.appeals.rejected}、待处理 {h.appeals.open}；改判率 {pct(h.appeals.changeRate)}
          </p>
        </>
      )}
    </div>
  );
}
