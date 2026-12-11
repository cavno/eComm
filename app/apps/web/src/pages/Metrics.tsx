import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { CALIBER_NAMES, Caliber, CaliberToggle } from '../components/CaliberToggle';

type Num = number | null;
interface Block {
  sales: number; gross: number; payback: number; invest: number; grossMargin: Num; roi: Num; paybackRate: Num; tacos: Num; refundRate: Num;
  roiR3: Num; paybackRateR3: Num; windowMonthsWithData: number; salesTarget: Num; grossTarget: Num; salesAch: Num; grossAch: Num;
}
interface ParentRow extends Block { parentAsin: string; name: string; category: string | null; buUnit: string | null }
interface UnitRow extends Block { unitCode: string; name: string }
interface PersonRow {
  empNo: string; name: string; scope: string[]; scopeNames: string[]; scopeSales: number; scopeGross: number; grossMargin: Num;
  salesActual: number; salesTarget: number; salesAch: Num; opsGross: number; opsGrossTarget: number; grossAch: Num;
  paybackRate: Num; roi: Num; roiR3: Num; paybackRateR3: Num; windowMonthsWithData: number;
}
interface Board {
  period: string; window: string[]; targetVersion: string | null; targetVersions: string[]; ruleSet: string | null; warnings: string[];
  scope: 'all' | 'limited'; parents: ParentRow[]; units: UnitRow[]; people: PersonRow[];
}
interface Def {
  code: string; name: string; category: string; kind: string; unit: string; direction: string; formula: string;
  params: Record<string, unknown>; guards: string[]; grains: string[]; ownerPosition: string | null; version: number; description: string | null;
}

const money = (v: Num) => (v == null ? '—' : v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const pct = (v: Num) => (v == null ? '—' : `${(v * 100).toFixed(2)}%`);
const mult = (v: Num) => (v == null ? '—' : v.toFixed(2));
const DIR: Record<string, string> = { up: '越高越好', down: '越低越好', band: '区间' };
const UNIT: Record<string, string> = { amount: '金额', ratio: '比率', multiple: '倍数' };

/** ROI 门槛属于提成方案参数（M4 配置治理），这里不做高亮判定，避免在前端硬编码业务常量。 */
const roiCell = (v: Num) => <td>{mult(v)}</td>;

export function Metrics({ initialTab = 'people' }: { initialTab?: 'people' | 'units' | 'parents' | 'defs' }) {
  const [tab, setTab] = useState(initialTab);
  const [periods, setPeriods] = useState<string[]>([]);
  const [period, setPeriod] = useState('');
  const [version, setVersion] = useState('');
  const [caliber, setCaliber] = useState<Caliber>('settlement');
  const [board, setBoard] = useState<Board | null>(null);
  const [defs, setDefs] = useState<Def[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    void api<string[]>('/api/metrics/periods').then((p) => {
      setPeriods(p);
      if (p.length) setPeriod(p[0]);
    }, (e) => setError(e.message));
    void api<Def[]>('/api/metrics/defs').then(setDefs);
  }, []);
  useEffect(() => {
    if (!period) return;
    const q = new URLSearchParams({ period, caliber, ...(version ? { version } : {}) });
    void api<Board>(`/api/metrics/board?${q}`).then(setBoard, (e) => setError(e.message));
  }, [period, version, caliber]);

  if (error) return <p className="error">{error}</p>;
  const r3 = board ? `${board.window[0]} ~ ${board.period}` : '';
  return (
    <div>
      <h2>{initialTab === 'parents' ? '利润报表' : '指标中心'}</h2>
      <p className="muted">
        口径唯一：所有比率先聚合后相除；资金效率类指标同时给出当月与滚动 3 个月口径（Q1 确认滚动口径为门槛默认口径）。
        考核、提成、看板只能引用这里注册的指标。当前为{CALIBER_NAMES[caliber]}，默认结算口径，可切换为发货口径（需导入发货口径销售明细）。
      </p>
      <div className="tabs">
        {(['people', 'units', 'parents', 'defs'] as const).map((t) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {{ people: '运营人员', units: '事业部 / 运营部', parents: '父 ASIN', defs: '指标定义' }[t]}
          </button>
        ))}
        {tab !== 'defs' && (
          <span className="filters">
            月份 <select value={period} onChange={(e) => setPeriod(e.target.value)}>{periods.map((p) => <option key={p}>{p}</option>)}</select>
            目标版本 <select value={version || board?.targetVersion || ''} onChange={(e) => setVersion(e.target.value)}>
              {(board?.targetVersions ?? []).map((v) => <option key={v}>{v}</option>)}
            </select>
            <CaliberToggle value={caliber} onChange={setCaliber} />
          </span>
        )}
      </div>
      {!periods.length && tab !== 'defs' && <p className="notice">尚无销售明细。请先在“数据导入与批次台账”导入 42 列销售明细与年度目标。</p>}
      {board && tab !== 'defs' && (
        <p className="muted small">
          业绩归属规则：{board.ruleSet ?? '未配置'} · 滚动窗口：{r3}
          {board.scope === 'limited' && ' · 按你的数据范围显示'}
          {board.warnings.map((w) => <span key={w} className="warn"> · {w}</span>)}
        </p>
      )}
      {board && tab === 'people' && (
        <table>
          <thead>
            <tr>
              <th>员工</th><th>负责范围</th><th>负责范围销售额</th><th>负责范围毛利</th><th>毛利率</th>
              <th>销售目标完成率</th><th>毛利达成率</th><th>回款率</th><th>ROI</th><th>滚动回款率</th><th>滚动 ROI</th>
            </tr>
          </thead>
          <tbody>
            {board.people.map((p) => (
              <tr key={p.empNo}>
                <td>{p.name} <span className="muted">{p.empNo}</span></td>
                <td title={p.scope.join(', ')}>{p.scopeNames.join('、')}</td>
                <td className="num">{money(p.scopeSales)}</td><td className="num">{money(p.scopeGross)}</td><td>{pct(p.grossMargin)}</td>
                <td title={`考核销售额 ${money(p.salesActual)} ÷ 目标 ${money(p.salesTarget)}`}>{pct(p.salesAch)}</td>
                <td title={`归属毛利 ${money(p.opsGross)} ÷ 归属目标 ${money(p.opsGrossTarget)}`}>{pct(p.grossAch)}</td>
                <td>{pct(p.paybackRate)}</td>{roiCell(p.roi)}<td>{pct(p.paybackRateR3)}</td>{roiCell(p.roiR3)}
              </tr>
            ))}
            {!board.people.length && <tr><td colSpan={11} className="muted">没有可显示的运营人员</td></tr>}
          </tbody>
        </table>
      )}
      {board && (tab === 'units' || tab === 'parents') && (
        <table>
          <thead>
            <tr>
              <th>{tab === 'units' ? '组织' : '父 ASIN'}</th><th>销售额</th><th>毛利</th><th>毛利率</th><th>回款</th><th>商品投入</th>
              <th>ROI</th><th>滚动 ROI</th><th>回款率</th><th>滚动回款率</th><th>TACOS</th><th>退款率</th><th>销售达成</th><th>毛利达成</th>
            </tr>
          </thead>
          <tbody>
            {(tab === 'units' ? board.units : board.parents).map((r) => {
              const key = 'unitCode' in r ? r.unitCode : r.parentAsin;
              return (
                <tr key={key}>
                  <td>{'unitCode' in r ? <b>{r.name}</b> : <>{r.name} <code>{r.parentAsin}</code></>}</td>
                  <td className="num">{money(r.sales)}</td><td className="num">{money(r.gross)}</td><td>{pct(r.grossMargin)}</td>
                  <td className="num">{money(r.payback)}</td><td className="num">{money(r.invest)}</td>
                  {roiCell(r.roi)}{roiCell(r.roiR3)}<td>{pct(r.paybackRate)}</td><td>{pct(r.paybackRateR3)}</td>
                  <td>{pct(r.tacos)}</td><td>{pct(r.refundRate)}</td><td>{pct(r.salesAch)}</td><td>{pct(r.grossAch)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {tab === 'defs' && (
        <table>
          <thead><tr><th>编码</th><th>名称</th><th>类别</th><th>公式</th><th>口径参数</th><th>单位 · 方向</th><th>护栏指标</th><th>Owner</th><th>版本</th></tr></thead>
          <tbody>
            {defs.map((d) => (
              <tr key={d.code}>
                <td><code>{d.code}</code></td><td>{d.name}</td><td>{d.category}</td>
                <td>{d.formula}{d.description && <div className="muted small">{d.description}</div>}</td>
                <td><code className="params">{JSON.stringify(d.params)}</code></td>
                <td>{UNIT[d.unit]} · {DIR[d.direction]}</td>
                <td>{d.guards.join('、') || '—'}</td><td>{d.ownerPosition ?? '—'}</td><td>v{d.version}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
