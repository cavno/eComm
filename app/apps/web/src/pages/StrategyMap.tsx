import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';

type Status = 'ok' | 'warn' | 'bad' | 'na';
interface Kpi {
  code: string; name: string; perspective: string; direction: 'up' | 'down'; format: 'ratio' | 'multiple' | 'amount' | 'number'; drives: string[]; source: string;
  actual: number | null; prior: number | null; target: number | null; targetSource: string | null; rule: string; status: Status;
  basis: string | null; na: string | null; scope: string | null; theme: number | null; themeName: string | null;
}
interface MapData {
  period: string; periods: string[]; unit: { code: string; name: string } | null; warnings: string[];
  intent: { schemeCode: string; versionNo: number; year: number; themes: string[]; postures: Record<string, string>; risks: string[]; bounds: { min_net_profit: number; max_inventory_capital: number; max_ad_ratio: number } } | null;
  perspectives: { code: string; name: string; summary: Record<Status, number>; kpis: Kpi[] }[];
  links: { from: string; to: string }[];
  themes: { index: number; name: string; kpis: { code: string; name: string; status: Status }[] }[];
  hypotheses: { code: string; statement: string; actual: number | null; basis: string; verdict: string }[];
}

const COLOR: Record<Status, string> = { ok: '#15803d', warn: '#b45309', bad: '#b91c1c', na: '#94a3b8' };
const BG: Record<Status, string> = { ok: '#f0fdf4', warn: '#fffbeb', bad: '#fef2f2', na: '#f8fafc' };
const LABEL: Record<Status, string> = { ok: '达标', warn: '接近 / 退步', bad: '未达标', na: '未取数' };
const fmt = (v: number | null | undefined, f: Kpi['format']) => {
  if (v == null) return '—';
  if (f === 'ratio') return `${(v * 100).toFixed(1)}%`;
  if (f === 'multiple') return v.toFixed(2);
  if (f === 'amount') return `¥${Math.round(v).toLocaleString('zh-CN')}`;
  return Math.round(v).toLocaleString('zh-CN');
};
const THEME_COLORS = ['#2563eb', '#7c3aed', '#0891b2'];

/** 战略地图（BSC）：学习与成长 → 内部流程 → 客户 → 财务，指标从各模块实时取数，标出服务的年度主题与因果链。 */
export function StrategyMap() {
  const [period, setPeriod] = useState('');
  const [d, setD] = useState<MapData | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    api<MapData>(`/api/strategy/map${period ? `?period=${period}` : ''}`).then(
      (x) => {
        setD(x);
        if (!period) setPeriod(x.period);
      },
      (e) => setMsg((e as Error).message),
    );
  }, [period]);
  if (!d) return <div><h2>战略地图</h2>{msg ? <p className="error">{msg}</p> : <p className="muted">加载中…</p>}</div>;

  const kpis = d.perspectives.flatMap((p) => p.kpis);
  const byCode = new Map(kpis.map((k) => [k.code, k]));
  const selected = sel ? byCode.get(sel) : null;
  // 选中指标时高亮其上下游
  const related = new Set<string>(sel ? [sel, ...d.links.filter((l) => l.from === sel).map((l) => l.to), ...d.links.filter((l) => l.to === sel).map((l) => l.from)] : []);

  return (
    <div>
      <h2>战略地图</h2>
      <p className="muted">
        平衡计分卡是<Link to="/platform/config?type=strategy_intent">战略意图</Link>的展示形态：四个层面的指标从各模块实时取数（指标中心、生命周期、预测、广告日报、合规、站外营销、组织与绩效、规则引擎），
        目标取战略意图的记分卡（scorecard），没有的用缺省目标或财务边界，都没有的按“不低于上月”判断。点击指标看因果链上下游。
      </p>
      {msg && <p className="notice">{msg}</p>}
      <div className="form-row">
        月份 <select value={period} onChange={(e) => setPeriod(e.target.value)}>{d.periods.map((p) => <option key={p} value={p}>{p}</option>)}</select>
        {d.intent && <span className="small muted">{d.intent.schemeCode} v{d.intent.versionNo} · {d.intent.year} 年 · 财务口径范围：{d.unit?.name ?? '—'}</span>}
        {(['ok', 'warn', 'bad', 'na'] as Status[]).map((s) => <span key={s} className="small" style={{ color: COLOR[s] }}>● {LABEL[s]}</span>)}
      </div>
      {d.warnings.map((w) => <p key={w} className="small warn">{w}</p>)}

      {d.intent && (
        <div className="cards" style={{ gridTemplateColumns: `repeat(${d.themes.length || 1}, 1fr) 1.2fr` }}>
          {d.themes.map((t) => (
            <div key={t.index} className="card" style={{ borderTop: `3px solid ${THEME_COLORS[t.index % 3]}` }}>
              <b>主题 {t.index + 1}：{t.name}</b>
              <div className="anchors">
                {t.kpis.map((k) => <span key={k.code} className="badge" style={{ background: BG[k.status], color: COLOR[k.status], cursor: 'pointer' }} onClick={() => setSel(k.code)}>{k.name}</span>)}
                {!t.kpis.length && <span className="small muted">记分卡里没有指标关联到这个主题</span>}
              </div>
            </div>
          ))}
          <div className="card">
            <b>边界与姿态</b>
            <div className="small">品类姿态：{Object.entries(d.intent.postures).map(([k, v]) => `${k} ${v}`).join('；')}</div>
            <div className="small">风险边界：{d.intent.risks.join('；')}</div>
            <div className="small muted">广告占比 ≤ {(d.intent.bounds.max_ad_ratio * 100).toFixed(0)}% · 库存资金 ≤ ¥{Math.round(d.intent.bounds.max_inventory_capital / 10000)} 万 · 净利润 ≥ ¥{Math.round(d.intent.bounds.min_net_profit / 10000)} 万</div>
          </div>
        </div>
      )}

      <div className="split" style={{ marginTop: 12 }}>
        <div>
          {d.perspectives.map((p, i) => (
            <div key={p.code}>
              <div style={{ display: 'flex', alignItems: 'stretch', gap: 8, marginBottom: 4 }}>
                <div style={{ width: 92, flex: 'none', background: '#1e293b', color: '#fff', borderRadius: 6, padding: '8px 10px', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                  <b>{p.name}</b>
                  <span className="small" style={{ opacity: 0.8 }}>{p.summary.ok}/{p.kpis.length - p.summary.na} 达标</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 8, flex: 1 }}>
                  {p.kpis.map((k) => (
                    <div
                      key={k.code}
                      onClick={() => setSel(sel === k.code ? null : k.code)}
                      style={{
                        cursor: 'pointer', border: `1px solid ${sel === k.code ? '#1e293b' : '#e2e8f0'}`, borderLeft: `4px solid ${COLOR[k.status]}`, background: BG[k.status], borderRadius: 6, padding: '6px 8px',
                        opacity: sel && !related.has(k.code) ? 0.35 : 1,
                      }}
                    >
                      <div className="small" style={{ display: 'flex', justifyContent: 'space-between', gap: 4 }}>
                        <span>{k.name}</span>
                        {k.theme != null && <span title={k.themeName ?? ''} style={{ color: THEME_COLORS[k.theme % 3], fontWeight: 600 }}>主题{k.theme + 1}</span>}
                      </div>
                      <div style={{ fontSize: 18, fontWeight: 600, color: COLOR[k.status] }}>{fmt(k.actual, k.format)}</div>
                      <div className="small muted">{k.na ? '未接入 / 无数据' : k.target != null ? `目标 ${k.rule.slice(0, 1)} ${fmt(k.target, k.format)}` : k.prior != null ? `上月 ${fmt(k.prior, k.format)}` : ''}</div>
                    </div>
                  ))}
                </div>
              </div>
              {i < d.perspectives.length - 1 && <div className="small muted" style={{ textAlign: 'center', margin: '2px 0 6px' }}>▲ 支撑</div>}
            </div>
          ))}
        </div>
        <div className="panel">
          {!selected && (
            <>
              <h3>战略假设检验（{d.period}）</h3>
              <ol>
                {d.hypotheses.map((h) => (
                  <li key={h.code}>
                    <b>{h.code}</b> {h.statement}
                    <div className="small">
                      <span className={`badge ${h.verdict === '支持' ? 'confirmed' : h.verdict === '不支持' ? 'rejected' : 'draft'}`}>{h.verdict}</span> <span className="muted">{h.basis}</span>
                    </div>
                  </li>
                ))}
                {!d.hypotheses.length && <li className="muted">战略意图里没有可检验的假设。</li>}
              </ol>
              <p className="small muted">假设不被支持时，在<Link to="/strategy/portfolio">组合评审</Link>或下一版战略意图中修正。点击左侧指标看取数口径与因果链。</p>
            </>
          )}
          {selected && (
            <>
              <h3>{selected.name} <span className="badge" style={{ background: BG[selected.status], color: COLOR[selected.status] }}>{LABEL[selected.status]}</span></h3>
              <dl className="kv small" style={{ gridTemplateColumns: 'max-content 1fr' }}>
                <dt>当月</dt><dd><b>{fmt(selected.actual, selected.format)}</b>{selected.prior != null && <span className="muted">（上月 {fmt(selected.prior, selected.format)}）</span>}</dd>
                <dt>目标</dt><dd>{selected.target != null ? `${selected.rule}` : selected.rule || '—'}{selected.targetSource && <span className="muted">（{selected.targetSource}）</span>}</dd>
                <dt>口径</dt><dd>{selected.na ?? selected.basis ?? '—'}</dd>
                <dt>来源</dt><dd>{selected.source}{selected.scope ? ` · ${selected.scope}` : ''}</dd>
                {selected.themeName && <><dt>服务主题</dt><dd>{selected.themeName}</dd></>}
                <dt>驱动</dt><dd>{d.links.filter((l) => l.from === selected.code).map((l) => byCode.get(l.to)?.name).join('、') || '—'}</dd>
                <dt>被驱动于</dt><dd>{d.links.filter((l) => l.to === selected.code).map((l) => byCode.get(l.from)?.name).join('、') || '—'}</dd>
              </dl>
              <button onClick={() => setSel(null)}>返回假设检验</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
