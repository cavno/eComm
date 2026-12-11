import { Fragment, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { qp } from '../lib/deeplink';
import { useSession } from '../lib/session';

type Leg = 'A' | 'B' | 'C';
interface Bt {
  wapes: Record<Leg | 'BM', number | null>; counts: Record<Leg | 'BM', number>; weights: Partial<Record<Leg, number>> | null;
  sigma: number | null; quants: { lo: number; hi: number } | null; bias: number | null; fva: boolean; model: 'composite' | 'benchmark';
  origins: { ym: string; act: number; preds: Partial<Record<Leg | 'BM', number>>; comp: number | null }[];
}
interface Fc { ym: string; spend: number | null; promo: number; parts: Partial<Record<Leg, number>>; base: number | null; p50: number | null; p10: number | null; p90: number | null; spendSource: string; promoSource: string }
interface Hist { ym: string; units: number; refill: number; promoInc: number; unitsModel: number; sessions: number; spend: number | null; cpc: number | null; share: number | null; k: number | null }
interface Result { parentAsin: string; parentName: string; category: string | null; buUnit: string | null; status: 'ok' | 'insufficient' | 'no_model'; months: number; backtest: Bt | null; history: Hist[]; forecast: Fc[]; notes: string[] }
interface Calc { serviceLevel: number; z: number; leadMonths: number; demandL: number; safetyStock: number; rop: number; available: number; onhand: number; inbound: number; cu: number; co: number; price: number; landed: number; contribution: number; rankDamage: number; peak: boolean; econPeriod: string }
interface Repl { id: number; parentAsin: string; parentName: string; snapDate: string | null; calc: Calc; suggestedQty: number; status: string; finalQty: number | null; note: string | null; decidedBy: string | null; decidedAt: string | null }
interface Run { id: number; asOf: string; horizon: number; settingsRef: string; stats: { parents: number; ok: number; insufficient: number; noModel: number; replenish: number; wape: number | null; fva: number }; createdBy: string; createdAt: string; durationMs: number }
interface Detail { run: Run | null; results: Result[]; replenishments: Repl[]; dataMonths: string[] }
interface Acc { period: string; runId: number | null; wape: number | null; rows: { parentAsin: string; p50: number; p10: number | null; p90: number | null; actual: number; error: number; bias: number; inBand: boolean | null }[] }

const pct = (x: number | null | undefined, d = 1) => (x == null ? '—' : `${(x * 100).toFixed(d)}%`);
const n0 = (x: number | null | undefined) => (x == null ? '—' : Math.round(x).toLocaleString('zh-CN'));
const LEG: Record<Leg | 'BM', string> = { A: '腿 A 时序', B: '腿 B 漏斗', C: '腿 C 自下而上', BM: '季节朴素基准' };
const ST: Record<string, [string, string]> = {
  pending: ['待确认', 'submitted'], confirmed: ['已确认', 'confirmed'], dismissed: ['不补', 'draft'], superseded: ['已替代', 'draft'],
};

/** 月销预测（D6）：批量作业、三腿回测与合成、补货建议确认、预测准确度。 */
export function Forecast() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const [tab, setTab] = useState(qp('tab') ?? 'forecast');
  const [d, setD] = useState<Detail | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [runId, setRunId] = useState<number | null>(null);
  const [open, setOpen] = useState<string | null>(qp('parent'));
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<Record<number, { qty: string; note: string }>>({});
  const [accP, setAccP] = useState('');
  const [acc, setAcc] = useState<Acc | null>(null);

  const load = (id: number | null = runId) => {
    void api<Detail>(id ? `/api/forecast/runs/${id}` : '/api/forecast/runs/latest').then(setD, (e) => setMsg((e as Error).message));
    void api<Run[]>('/api/forecast/runs').then(setRuns);
  };
  useEffect(() => load(), []);
  useEffect(() => { if (accP) void api<Acc>(`/api/forecast/accuracy?period=${accP}`).then(setAcc, (e) => setMsg((e as Error).message)); }, [accP]);
  const run = async () => {
    setBusy(true);
    setMsg('');
    try {
      const x = await api<Detail>('/api/forecast/runs', { method: 'POST', body: '{}' });
      setD(x);
      setRunId(x.run!.id);
      void api<Run[]>('/api/forecast/runs').then(setRuns);
      setMsg(`作业 #${x.run!.id} 完成：${x.run!.stats.ok} 个父 ASIN 已预测，${x.run!.stats.replenish} 个建议补货`);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const decide = async (r: Repl, dismiss: boolean) => {
    setMsg('');
    const e = edit[r.id] ?? { qty: String(r.suggestedQty), note: '' };
    try {
      await api(`/api/forecast/replenishments/${r.id}/decide`, { method: 'POST', body: JSON.stringify(dismiss ? { dismiss: true, note: e.note } : { qty: Number(e.qty), note: e.note || undefined }) });
      setMsg(dismiss ? `${r.parentName}：已记录不补货` : `${r.parentName}：已确认补货 ${e.qty} 件`);
      load();
    } catch (x) {
      setMsg((x as Error).message);
    }
  };
  const run0 = d?.run;

  return (
    <div>
      <h2>月销预测与补货</h2>
      <p className="muted">
        三腿互证：<b>腿 A</b> 时序（季节分解 × 对数趋势）、<b>腿 B</b> 漏斗（有机会话外推 + 计划花费 ÷ CPC，× 收缩 CVR）、<b>腿 C</b> 自下而上（市场购买量 × 份额 × 校准系数 k）。
        最近 8 个月一步向前回测，按 WAPE 倒数加权合成；三条腿都没打败“去年同月 × 近 3 月同比”的朴素基准时，按基准报数（FVA 纪律）。
        计划花费缺省取<Link to="/strategy/portfolio">资源额度</Link>的广告预算，促销增量缺省取去年同月。补货按报童模型：服务水平 = 缺货成本 ÷ (缺货 + 超储成本)。
        参数在<Link to="/platform/config?type=forecast_settings">配置治理</Link>中管理；输入经导入中心「月度需求与流量」「库存快照」导入。
      </p>
      <div className="tabs">
        {[['forecast', '预测结果'], ['replenish', '补货建议'], ['accuracy', '预测准确度']].map(([k, n]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{n}</button>
        ))}
      </div>
      {msg && <p className="notice">{msg}</p>}
      <div className="form-row">
        {has('l2.forecast.run') && <button className="primary run-forecast" disabled={busy} onClick={() => void run()}>{busy ? '运行中…' : '运行预测作业'}</button>}
        作业 <select style={{ minWidth: 320 }} value={runId ?? run0?.id ?? ''} onChange={(e) => { const id = Number(e.target.value); setRunId(id); load(id); }}>
          {runs.map((r) => <option key={r.id} value={r.id}>#{r.id} 截至 {r.asOf} · {r.createdBy} · {new Date(r.createdAt).toLocaleString('zh-CN')}</option>)}
        </select>
        {d && <span className="small muted">需求数据最新月 {d.dataMonths[0] ?? '—'}</span>}
      </div>
      {!run0 && d && <p className="muted">还没有运行过预测作业。</p>}
      {run0 && (
        <div className="stats">
          <div className="stat"><span>截止月 · 预测期</span><b>{run0.asOf}</b><span className="small">未来 {run0.horizon} 个月 · {run0.settingsRef}</span></div>
          <div className="stat"><span>已预测 / 历史不足</span><b>{run0.stats.ok} / {run0.stats.insufficient}</b></div>
          <div className="stat"><span>组合回测 WAPE</span><b>{pct(run0.stats.wape)}</b></div>
          <div className={`stat ${run0.stats.fva ? 'warn' : ''}`}><span>FVA 警报（按基准报数）</span><b>{run0.stats.fva}</b></div>
          <div className="stat"><span>建议补货</span><b>{run0.stats.replenish}</b></div>
        </div>
      )}

      {tab === 'forecast' && d && (
        <table className="compact">
          <thead><tr><th>父 ASIN</th><th>状态 · 报数模型</th><th>回测 WAPE（A / B / C / 基准）</th><th>权重（A / B / C）</th>{(d.results.find((r) => r.forecast.length)?.forecast ?? []).map((f) => <th key={f.ym} className="num">{f.ym} P50 [P10–P90]</th>)}</tr></thead>
          <tbody>
            {d.results.map((r) => (
              <Fragment key={r.parentAsin}>
                <tr onClick={() => setOpen(open === r.parentAsin ? null : r.parentAsin)} style={{ cursor: 'pointer' }} className={r.backtest?.fva ? 'warn' : ''}>
                  <td className="small"><code>{r.parentAsin}</code> {r.parentName}<div className="muted">{r.category} · {r.buUnit} · {r.months} 个月</div></td>
                  <td>{r.status === 'ok' ? <span className={`badge ${r.backtest?.model === 'benchmark' ? 'submitted' : 'confirmed'}`}>{r.backtest?.model === 'benchmark' ? '季节朴素基准' : '三腿合成'}</span> : <span className="badge draft">{r.status === 'insufficient' ? '历史不足' : '无可用模型'}</span>}</td>
                  <td className="small">{r.backtest ? (['A', 'B', 'C', 'BM'] as const).map((k) => pct(r.backtest!.wapes[k])).join(' / ') : '—'}</td>
                  <td className="small">{r.backtest?.weights ? (['A', 'B', 'C'] as const).map((k) => pct(r.backtest!.weights![k], 0)).join(' / ') : '—'}</td>
                  {r.forecast.map((f) => <td key={f.ym} className="num"><b>{n0(f.p50)}</b><div className="small muted">{n0(f.p10)}–{n0(f.p90)}</div></td>)}
                </tr>
                {open === r.parentAsin && (
                  <tr><td colSpan={4 + r.forecast.length}>
                    {r.notes.length > 0 && <ul className="small">{r.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
                    {r.forecast.length > 0 && (
                      <table className="compact small">
                        <thead><tr><th>月份</th><th className="num">腿 A</th><th className="num">腿 B</th><th className="num">腿 C</th><th className="num">基线</th><th className="num">促销增量</th><th className="num">P50</th><th className="num">计划花费</th></tr></thead>
                        <tbody>{r.forecast.map((f) => (
                          <tr key={f.ym}><td>{f.ym}</td><td className="num">{n0(f.parts.A)}</td><td className="num">{n0(f.parts.B)}</td><td className="num">{n0(f.parts.C)}</td><td className="num">{n0(f.base)}</td>
                            <td className="num">{n0(f.promo)} <span className="muted">{f.promoSource}</span></td><td className="num"><b>{n0(f.p50)}</b></td><td className="num">{n0(f.spend)} <span className="muted">{f.spendSource}</span></td></tr>
                        ))}</tbody>
                      </table>
                    )}
                    {r.backtest && (
                      <>
                        <p className="small muted">回测（一步向前，只用截点前数据）：σ {pct(r.backtest.sigma)} · 偏差 {pct(r.backtest.bias)}（正 = 偏乐观）· 点数 {(['A', 'B', 'C', 'BM'] as const).map((k) => `${LEG[k]} ${r.backtest!.counts[k]}`).join('、')}</p>
                        <table className="compact small">
                          <thead><tr><th>月份</th><th className="num">实际（基线）</th><th className="num">腿 A</th><th className="num">腿 B</th><th className="num">腿 C</th><th className="num">基准</th><th className="num">合成</th></tr></thead>
                          <tbody>{r.backtest.origins.map((o) => (
                            <tr key={o.ym}><td>{o.ym}</td><td className="num">{n0(o.act)}</td><td className="num">{n0(o.preds.A)}</td><td className="num">{n0(o.preds.B)}</td><td className="num">{n0(o.preds.C)}</td><td className="num">{n0(o.preds.BM)}</td><td className="num">{n0(o.comp)}</td></tr>
                          ))}</tbody>
                        </table>
                      </>
                    )}
                    <table className="compact small">
                      <thead><tr><th>月份</th>{r.history.slice(-12).map((h) => <th key={h.ym} className="num">{h.ym.slice(2)}</th>)}</tr></thead>
                      <tbody>
                        <tr><td>实际件数</td>{r.history.slice(-12).map((h) => <td key={h.ym} className="num">{n0(h.units)}</td>)}</tr>
                        <tr><td>断货回填 / 促销剥离</td>{r.history.slice(-12).map((h) => <td key={h.ym} className="num">{h.refill || h.promoInc ? `+${n0(h.refill)} / −${n0(h.promoInc)}` : ''}</td>)}</tr>
                        <tr><td>基线需求</td>{r.history.slice(-12).map((h) => <td key={h.ym} className="num"><b>{n0(h.unitsModel)}</b></td>)}</tr>
                        <tr><td>CPC</td>{r.history.slice(-12).map((h) => <td key={h.ym} className="num">{h.cpc?.toFixed(2) ?? '—'}</td>)}</tr>
                        <tr><td>份额 · k</td>{r.history.slice(-12).map((h) => <td key={h.ym} className="num">{h.share != null ? `${pct(h.share, 1)} · ${h.k?.toFixed(2)}` : '—'}</td>)}</tr>
                      </tbody>
                    </table>
                  </td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}

      {tab === 'replenish' && d && (
        <>
          <table className="compact">
            <thead><tr><th>父 ASIN</th><th className="num">服务水平</th><th className="num">提前期需求</th><th className="num">安全库存</th><th className="num">再订货点</th><th className="num">可售 + 在途</th><th className="num">建议补货</th><th>状态</th><th>确认</th></tr></thead>
            <tbody>
              {d.replenishments.map((r) => {
                const c = r.calc;
                const e = edit[r.id] ?? { qty: String(r.suggestedQty), note: '' };
                return (
                  <tr key={r.id} className={r.status === 'pending' && r.suggestedQty > 0 ? 'warn' : ''}>
                    <td className="small"><code>{r.parentAsin}</code> {r.parentName}<div className="muted">快照 {r.snapDate} · 单位经济取 {c.econPeriod}</div></td>
                    <td className="num" title={`Cu = 单件贡献 ${c.contribution.toFixed(1)} + 排名折损 ${c.rankDamage.toFixed(1)}${c.peak ? '（含旺季系数）' : ''}；Co = 落地成本 ${c.landed.toFixed(1)} × 持有费率 × ${c.leadMonths} 月`}>{pct(c.serviceLevel)}<div className="small muted">Cu {c.cu.toFixed(1)} / Co {c.co.toFixed(1)}</div></td>
                    <td className="num">{n0(c.demandL)}<div className="small muted">{c.leadMonths} 个月</div></td>
                    <td className="num">{n0(c.safetyStock)}<div className="small muted">z {c.z.toFixed(2)}</div></td>
                    <td className="num">{n0(c.rop)}</td>
                    <td className="num">{n0(c.onhand)} + {n0(c.inbound)}</td>
                    <td className="num"><b>{n0(r.suggestedQty)}</b></td>
                    <td><span className={`badge ${ST[r.status]?.[1]}`}>{ST[r.status]?.[0]}</span>{r.decidedBy && <div className="small muted">{r.decidedBy}{r.finalQty != null && r.status === 'confirmed' ? ` · ${n0(r.finalQty)} 件` : ''}{r.note ? ` · ${r.note}` : ''}</div>}</td>
                    <td>
                      {r.status === 'pending' && has('l2.forecast.confirm') && (
                        <div className="form-row">
                          <input className="narrow" value={e.qty} onChange={(x) => setEdit({ ...edit, [r.id]: { ...e, qty: x.target.value } })} />
                          <input placeholder="理由（偏离 > 10% 或不补时必填）" value={e.note} onChange={(x) => setEdit({ ...edit, [r.id]: { ...e, note: x.target.value } })} />
                          <button className="primary" onClick={() => void decide(r, false)}>确认</button>
                          <button onClick={() => void decide(r, true)}>不补</button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!d.replenishments.length && <tr><td colSpan={9} className="muted">本作业没有补货建议（需要回测误差、销售明细单位经济与库存快照）。</td></tr>}
            </tbody>
          </table>
          <p className="small muted">确认数量 &gt; 0 时先过认证阻断（采购计划审批）：必备认证过期或缺失的 SKU 不能确认，续证或在<Link to="/compliance/certs">合规与认证</Link>申请特批。确认结果在采购模块接入（阶段 3）前作为下单依据导出。</p>
        </>
      )}

      {tab === 'accuracy' && (
        <>
          <div className="form-row">
            月份 <select value={accP} onChange={(e) => setAccP(e.target.value)}><option value="">选择</option>{(d?.dataMonths ?? []).map((m) => <option key={m}>{m}</option>)}</select>
            <span className="small muted">取截止月为上月的最新作业，对该月 P50 与实际件数比较；按主运营汇总后登记为考核专项指标「预测」（预测WAPE、预测偏差、补货确认数、补货确认及时率）。</span>
          </div>
          {acc && (acc.runId == null ? <p className="muted">{acc.period} 的上月（截止 {acc.period}−1）没有预测作业。</p> : (
            <>
              <p>作业 #{acc.runId} · WAPE <b>{pct(acc.wape)}</b></p>
              <table className="compact">
                <thead><tr><th>父 ASIN</th><th className="num">P50</th><th className="num">P10–P90</th><th className="num">实际</th><th className="num">误差</th><th className="num">偏差</th><th>落在区间</th></tr></thead>
                <tbody>{acc.rows.map((r) => <tr key={r.parentAsin}><td><code>{r.parentAsin}</code></td><td className="num">{n0(r.p50)}</td><td className="num">{n0(r.p10)}–{n0(r.p90)}</td><td className="num">{n0(r.actual)}</td><td className="num">{pct(r.error)}</td><td className="num">{pct(r.bias)}</td><td>{r.inBand == null ? '—' : r.inBand ? '是' : <span className="warn">否</span>}</td></tr>)}</tbody>
              </table>
            </>
          ))}
        </>
      )}
    </div>
  );
}
