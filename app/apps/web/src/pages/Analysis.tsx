import { useEffect, useMemo, useState } from 'react';
import { api, getToken } from '../lib/api';
import { qpId } from '../lib/deeplink';
import { useSession } from '../lib/session';

type Dim = string;
type Measure = string;
interface Spec { from: string; to: string; caliber?: string; rows: Dim[]; cols: Dim[]; measures: Measure[]; filters: Record<Dim, string[]> }
interface Meta {
  dims: { code: Dim; name: string }[];
  measures: { code: Measure; name: string; unit: 'amount' | 'ratio' | 'count' }[];
  presets: { key: string; name: string; spec: Omit<Spec, 'from' | 'to' | 'filters'> }[];
  periods: string[];
  calibers: { code: string; name: string; periods: string[] }[];
}
type Vals = Record<Measure, number | null>;
interface Pivot {
  warnings: string[];
  scope: string;
  rowDims: { code: Dim; name: string }[];
  colDim: { code: Dim; name: string } | null;
  measures: Meta['measures'];
  columns: { key: string; label: string; values: Vals }[];
  rows: { keys: string[]; labels: string[]; cells: Record<string, Vals>; total: Vals }[];
  total: Vals;
}
interface View { id: number; name: string; spec: Spec; shared: boolean; ownerName: string; mine: boolean }
interface Detail { count: number; total: { sales: number; gross: number; units: number }; rows: { id: number; period: string; dateRaw: string; shop: string; msku: string; parentAsin: string; parentName: string; person: string | null; role: string | null; share: number | null; sales: number; gross: number; units: number; ad: number }[] }

const fmt = (v: number | null | undefined, unit: string) => {
  if (v == null) return '—';
  if (unit === 'ratio') return `${(v * 100).toFixed(1)}%`;
  if (unit === 'count') return Math.abs(v) < 100 && !Number.isInteger(v) ? v.toFixed(1) : Math.round(v).toLocaleString('zh-CN');
  return Math.round(v).toLocaleString('zh-CN');
};

/** 自助分析：基于指标中心口径的多维透视（行 ≤3、列 ≤1），按人维度按业绩归属份额拆分；点单元格下钻到销售明细；保存 / 共享视图；导出 XLSX。 */
export function Analysis() {
  const { user } = useSession();
  const canShare = !!user && (user.permissions.includes('*') || user.permissions.includes('l3.analysis.share'));
  const [meta, setMeta] = useState<Meta | null>(null);
  const [spec, setSpec] = useState<Spec | null>(null);
  const [pv, setPv] = useState<Pivot | null>(null);
  const [views, setViews] = useState<View[]>([]);
  const [viewId, setViewId] = useState<number | null>(qpId('view'));
  const [viewName, setViewName] = useState('');
  const [shared, setShared] = useState(false);
  const [filterDim, setFilterDim] = useState('');
  const [filterText, setFilterText] = useState('');
  const [detail, setDetail] = useState<{ title: string; d: Detail } | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const loadViews = () => void api<View[]>('/api/analysis/views').then(setViews);
  useEffect(() => {
    void api<Meta>('/api/analysis/meta').then((m) => {
      setMeta(m);
      const ps = [...m.periods].sort();
      const to = ps[ps.length - 1] ?? '2026-11';
      const from = ps[Math.max(0, ps.length - 3)] ?? to;
      setSpec({ from, to, caliber: 'settlement', ...m.presets[0].spec, filters: {} });
    });
    loadViews();
  }, []);
  useEffect(() => {
    if (!viewId || !views.length) return;
    const v = views.find((x) => x.id === viewId);
    if (v) {
      setSpec({ ...v.spec, filters: v.spec.filters ?? {}, cols: v.spec.cols ?? [] });
      setViewName(v.name);
      setShared(v.shared);
    }
  }, [viewId, views]);

  const run = async (s: Spec | null = spec) => {
    if (!s) return;
    setBusy(true);
    setMsg('');
    setDetail(null);
    try {
      setPv(await api<Pivot>('/api/analysis/pivot', { method: 'POST', body: JSON.stringify(s) }));
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (spec) void run(spec);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec]);

  const dimName = useMemo(() => new Map(meta?.dims.map((d) => [d.code, d.name]) ?? []), [meta]);
  if (!meta || !spec) return <div><h2>自助分析</h2><p className="muted">加载中…</p></div>;
  const periods = [...meta.periods].sort();
  const used = new Set([...spec.rows, ...spec.cols]);
  const set = (patch: Partial<Spec>) => setSpec({ ...spec, ...patch });

  const drill = async (r: Pivot['rows'][number], colKey: string | null) => {
    const keys: Record<string, string> = Object.fromEntries(spec.rows.map((d, i) => [d, r.keys[i]]));
    if (colKey != null && pv?.colDim) keys[pv.colDim.code] = colKey;
    try {
      const d = await api<Detail>('/api/analysis/detail', { method: 'POST', body: JSON.stringify({ spec, keys }) });
      const col = colKey != null ? ` · ${pv?.columns.find((c) => c.key === colKey)?.label}` : '';
      setDetail({ title: `${r.labels.join(' / ')}${col}`, d });
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const save = async (asNew: boolean) => {
    try {
      const r = await api<{ id: number }>('/api/analysis/views', { method: 'POST', body: JSON.stringify({ id: asNew ? undefined : viewId ?? undefined, name: viewName, spec, shared }) });
      setViewId(r.id);
      setMsg(`已保存视图「${viewName}」`);
      loadViews();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const remove = async (id: number) => {
    await api(`/api/analysis/views/${id}`, { method: 'DELETE' });
    if (viewId === id) setViewId(null);
    loadViews();
  };
  const exportXlsx = async () => {
    const res = await fetch('/api/analysis/export', {
      method: 'POST',
      headers: { Authorization: `Bearer ${getToken() ?? ''}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ spec, name: viewName || '自助分析' }),
    });
    if (!res.ok) return setMsg(`导出失败：${res.statusText}`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await res.blob());
    a.download = `${viewName || '自助分析'}.xlsx`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const addFilter = () => {
    const vs = filterText.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean);
    if (!filterDim || !vs.length) return;
    set({ filters: { ...spec.filters, [filterDim]: vs } });
    setFilterText('');
  };

  const mcols: { col: string | null; m: Meta['measures'][number] }[] = pv
    ? [...pv.columns.flatMap((c) => pv.measures.map((m) => ({ col: c.key, m }))), ...pv.measures.map((m) => ({ col: null, m }))]
    : [];

  return (
    <div>
      <h2>自助分析</h2>
      <p className="muted">
        基于指标中心口径（销售额、毛利、广告费、退款列取自指标注册表）的透视：行维度最多 3 个、列维度 1 个，比率一律先合计后相除。“负责人 / 归属角色”按业绩归属份额拆分（与提成、绩效同一口径），未分配的份额记为“未归属”。
        只统计你数据范围内的父 ASIN；范围外的同事合并为“其他人员”。点任一数字下钻到销售明细。
      </p>

      <div className="form-row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <label>预置 <select value="" onChange={(e) => { const p = meta.presets.find((x) => x.key === e.target.value); if (p) { setViewId(null); setViewName(p.name); setSpec({ ...spec, ...p.spec, cols: p.spec.cols ?? [], filters: {} }); } }}>
          <option value="">选择…</option>
          {meta.presets.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
        </select></label>
        <label>视图 <select value={viewId ?? ''} onChange={(e) => setViewId(Number(e.target.value) || null)}>
          <option value="">（未保存）</option>
          {views.map((v) => <option key={v.id} value={v.id}>{v.shared ? '共享 · ' : ''}{v.name}{v.mine ? '' : `（${v.ownerName}）`}</option>)}
        </select></label>
        <label>期间 <select value={spec.from} onChange={(e) => set({ from: e.target.value })}>{periods.map((p) => <option key={p}>{p}</option>)}</select></label>
        <label>至 <select value={spec.to} onChange={(e) => set({ to: e.target.value })}>{periods.map((p) => <option key={p}>{p}</option>)}</select></label>
        <label>口径 <select value={spec.caliber ?? 'settlement'} onChange={(e) => set({ caliber: e.target.value })}>{meta.calibers.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
      </div>

      <div className="form-row" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <span className="small muted">行</span>
        {spec.rows.map((d, i) => (
          <span key={d} className="badge role">
            {dimName.get(d)}
            {i > 0 && <a style={{ cursor: 'pointer', marginLeft: 4 }} onClick={() => { const r = [...spec.rows]; [r[i - 1], r[i]] = [r[i], r[i - 1]]; set({ rows: r }); }}>↑</a>}
            {spec.rows.length > 1 && <a style={{ cursor: 'pointer', marginLeft: 4 }} onClick={() => set({ rows: spec.rows.filter((x) => x !== d) })}>×</a>}
          </span>
        ))}
        {spec.rows.length < 3 && (
          <select value="" onChange={(e) => e.target.value && set({ rows: [...spec.rows, e.target.value] })}>
            <option value="">+ 行维度</option>
            {meta.dims.filter((d) => !used.has(d.code)).map((d) => <option key={d.code} value={d.code}>{d.name}</option>)}
          </select>
        )}
        <span className="small muted" style={{ marginLeft: 12 }}>列</span>
        <select value={spec.cols[0] ?? ''} onChange={(e) => set({ cols: e.target.value ? [e.target.value] : [] })}>
          <option value="">（无）</option>
          {meta.dims.filter((d) => !spec.rows.includes(d.code)).map((d) => <option key={d.code} value={d.code}>{d.name}</option>)}
        </select>
        <span className="small muted" style={{ marginLeft: 12 }}>度量</span>
        {meta.measures.map((m) => (
          <label key={m.code} className="small" style={{ whiteSpace: 'nowrap' }}>
            <input type="checkbox" checked={spec.measures.includes(m.code)} onChange={(e) => set({ measures: e.target.checked ? [...spec.measures, m.code] : spec.measures.filter((x) => x !== m.code) })} /> {m.name}
          </label>
        ))}
      </div>

      <div className="form-row" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <span className="small muted">筛选</span>
        {Object.entries(spec.filters).map(([d, vs]) => (
          <span key={d} className="badge">
            {dimName.get(d)}：{vs.join('、')} <a style={{ cursor: 'pointer' }} onClick={() => { const f = { ...spec.filters }; delete f[d]; set({ filters: f }); }}>×</a>
          </span>
        ))}
        <select value={filterDim} onChange={(e) => setFilterDim(e.target.value)}>
          <option value="">维度…</option>
          {meta.dims.map((d) => <option key={d.code} value={d.code}>{d.name}</option>)}
        </select>
        <input placeholder="值（多个用逗号分隔，可填编码或名称）" value={filterText} onChange={(e) => setFilterText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addFilter()} style={{ width: 260 }} />
        <button onClick={addFilter}>加筛选</button>
        <span style={{ flex: 1 }} />
        <input placeholder="视图名称" value={viewName} onChange={(e) => setViewName(e.target.value)} style={{ width: 160 }} />
        {canShare && <label className="small"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> 共享给全员</label>}
        {viewId && views.find((v) => v.id === viewId)?.mine && <button onClick={() => save(false)}>保存</button>}
        <button onClick={() => save(true)}>另存为视图</button>
        {viewId && views.find((v) => v.id === viewId)?.mine && <button onClick={() => remove(viewId)}>删除视图</button>}
        <button onClick={exportXlsx}>导出 XLSX</button>
      </div>

      {msg && <p className={/失败|应|不|未知|超过|至少|最多/.test(msg) ? 'error' : 'ok'}>{msg}</p>}
      {pv?.warnings.map((w) => <p key={w} className="small warn">{w}</p>)}
      {busy && <p className="muted small">计算中…</p>}

      {pv && (
        <div style={{ overflow: 'auto', maxHeight: '70vh', border: '1px solid var(--line)', borderRadius: 6 }}>
          <table className="compact pivot">
            <thead style={{ position: 'sticky', top: 0, background: 'var(--panel)', zIndex: 1 }}>
              {pv.colDim && (
                <tr>
                  <th colSpan={pv.rowDims.length} />
                  {pv.columns.map((c) => <th key={c.key} colSpan={pv.measures.length} style={{ textAlign: 'center', borderLeft: '1px solid var(--line)' }}>{c.label}</th>)}
                  <th colSpan={pv.measures.length} style={{ textAlign: 'center', borderLeft: '1px solid var(--line)' }}>合计</th>
                </tr>
              )}
              <tr>
                {pv.rowDims.map((d) => <th key={d.code}>{d.name}</th>)}
                {mcols.map((x, i) => <th key={i} style={{ textAlign: 'right', borderLeft: pv.colDim && x.m === pv.measures[0] ? '1px solid var(--line)' : undefined }}>{x.m.name}</th>)}
              </tr>
            </thead>
            <tbody>
              {pv.rows.map((r, ri) => (
                <tr key={r.keys.join('|')}>
                  {r.labels.map((l, i) => <td key={i} className={i < r.labels.length - 1 && ri > 0 && pv.rows[ri - 1].labels[i] === l ? 'muted' : ''}>{i < r.labels.length - 1 && ri > 0 && pv.rows[ri - 1].labels[i] === l ? '〃' : l}</td>)}
                  {mcols.map((x, i) => {
                    const v = x.col == null ? r.total[x.m.code] : r.cells[x.col]?.[x.m.code];
                    return (
                      <td key={i} style={{ textAlign: 'right', cursor: 'pointer', fontWeight: x.col == null && pv.colDim ? 600 : undefined }} onClick={() => drill(r, x.col)}>
                        {fmt(v, x.m.unit)}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {!pv.rows.length && <tr><td colSpan={pv.rowDims.length + mcols.length} className="muted">没有数据。</td></tr>}
            </tbody>
            <tfoot style={{ position: 'sticky', bottom: 0, background: '#f8fafc', fontWeight: 600 }}>
              <tr>
                <td colSpan={pv.rowDims.length}>合计</td>
                {mcols.map((x, i) => <td key={i} style={{ textAlign: 'right' }}>{fmt(x.col == null ? pv.total[x.m.code] : pv.columns.find((c) => c.key === x.col)?.values[x.m.code], x.m.unit)}</td>)}
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {detail && (
        <>
          <h3 style={{ marginTop: 16 }}>下钻：{detail.title} <span className="small muted">（{Math.round(detail.d.count)} 行，销售额 {Math.round(detail.d.total.sales).toLocaleString('zh-CN')}、毛利 {Math.round(detail.d.total.gross).toLocaleString('zh-CN')}；最多显示 200 行）</span> <button onClick={() => setDetail(null)}>关闭</button></h3>
          <table className="compact">
            <thead><tr><th>月份</th><th>日期</th><th>店铺</th><th>MSKU</th><th>父 ASIN</th><th>负责人</th><th>角色</th><th>份额</th><th style={{ textAlign: 'right' }}>销售额</th><th style={{ textAlign: 'right' }}>毛利</th><th style={{ textAlign: 'right' }}>销量</th><th style={{ textAlign: 'right' }}>广告费</th></tr></thead>
            <tbody>
              {detail.d.rows.map((r, i) => (
                <tr key={`${r.id}-${i}`}>
                  <td>{r.period}</td><td className="small">{r.dateRaw}</td><td>{r.shop}</td><td>{r.msku}</td><td>{r.parentAsin} <span className="muted small">{r.parentName}</span></td>
                  <td>{r.person ?? '—'}</td><td>{r.role ?? '—'}</td><td>{r.share == null ? '—' : `${(r.share * 100).toFixed(1)}%`}</td>
                  <td style={{ textAlign: 'right' }}>{Math.round(r.sales).toLocaleString('zh-CN')}</td><td style={{ textAlign: 'right' }}>{Math.round(r.gross).toLocaleString('zh-CN')}</td>
                  <td style={{ textAlign: 'right' }}>{r.units.toFixed(r.share == null ? 0 : 1)}</td><td style={{ textAlign: 'right' }}>{Math.round(r.ad).toLocaleString('zh-CN')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
