import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { pickPeriod, qpId } from '../lib/deeplink';
import { api } from '../lib/api';
import { useSession } from '../lib/session';

interface Row { id: number; empNo: string; name: string; positionName: string; unitCode: string; schemeCode: string; versionNo: number; status: string; totalScore: number | null; grade: string | null; calibratedGrade: string | null; finalGrade: string | null; pending: number; openAppeal: boolean }
interface Item { code: string; name: string; source: string; rule: string; weight: number; spec: { format?: string; target?: number; band?: [number, number] }; actual: number | null; ref: number | null; actualNote: string | null; auto: boolean; selfScore: number | null; score: number | null; guardFailed: boolean; detail: string | null }
interface Appeal { id: number; reason: string; status: string; oldGrade: string | null; newGrade: string | null; resolution: string | null }
interface Detail {
  id: number; period: string; empNo: string; name: string; positionName: string; unitCode: string; schemeCode: string; versionNo: number; status: string;
  selfComment: string | null; reviewComment: string | null; reviewedBy: string | null; totalScore: number | null; grade: string | null; calibratedGrade: string | null;
  calibrationNote: string | null; finalGrade: string | null; confirmNote: string | null; intent: { encourages?: string; risks?: string } | null;
  gradeBands: [number | null, number | null, string][]; items: Item[]; appeals: Appeal[]; isSelf: boolean; canReview: boolean;
}
interface Summary { total: number; byStatus: Record<string, number>; byGrade: Record<string, number>; calibrated: number; appeals: { total: number; open: number; changed: number } }

const STATUS: Record<string, string> = { scoring: '评分中', released: '已发布 · 待确认', appealed: '申诉中', confirmed: '已确认', archived: '已归档' };
const SOURCE: Record<string, string> = { metric: '指标中心', input: '专项指标', manual: '手工录入', qualitative: '定性' };
const RULE: Record<string, string> = { higher: '越大越好', lower: '越小越好', band: '区间型', gate: '门槛型', tier: '阶梯型', qualitative: '定性' };
const isPct = (i: Item) => i.spec.format === 'ratio';
const show = (i: Item, v: number | null) => (v == null ? '—' : isPct(i) ? `${(v * 100).toFixed(1)}%` : String(Math.round(v * 100) / 100));

export function Performance() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const manage = has('l3.performance.manage');
  const [periods, setPeriods] = useState<string[]>([]);
  const [period, setPeriod] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [sel, setSel] = useState<number | null>(qpId('id'));
  const [d, setD] = useState<Detail | null>(null);
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [comment, setComment] = useState('');
  const [cal, setCal] = useState({ grade: '', note: '' });
  const [reason, setReason] = useState('');
  const [resolve, setResolve] = useState({ grade: '', note: '' });
  const [msg, setMsg] = useState('');

  useEffect(() => {
    void api<string[]>('/api/metrics/periods').then((p) => {
      setPeriods(p);
      if (p.length) setPeriod(pickPeriod(p, p[0])!);
    });
  }, []);
  const loadList = () => {
    if (!period) return;
    api<Row[]>(`/api/performance/appraisals?period=${period}`).then(setRows, (e) => setMsg(e.message));
    void api<Summary>(`/api/performance/periods/${period}/summary`).then(setSummary);
  };
  const loadDetail = (id: number) =>
    api<Detail>(`/api/performance/appraisals/${id}`).then((x) => {
      setD(x);
      setEdit({});
      setComment(x.isSelf && x.status === 'scoring' ? x.selfComment ?? '' : x.reviewComment ?? '');
    });
  useEffect(loadList, [period]);
  useEffect(() => {
    if (sel) void loadDetail(sel);
    else setD(null);
  }, [sel]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg('');
    try {
      await fn();
      setMsg(ok);
      loadList();
      if (sel) await loadDetail(sel);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const post = (path: string, body: unknown = {}) => api(path, { method: 'POST', body: JSON.stringify(body) });
  const put = (path: string, body: unknown) => api(path, { method: 'PUT', body: JSON.stringify(body) });

  const reviewing = !!d && d.canReview && d.status === 'scoring';
  const selfing = !!d && d.isSelf && d.status === 'scoring';
  const saveReview = () =>
    act(async () => {
      const items = Object.entries(edit)
        .filter(([, v]) => v.trim() !== '')
        .map(([code, v]) => {
          const it = d!.items.find((i) => i.code === code)!;
          const n = Number(v);
          if (!Number.isFinite(n)) throw new Error(`「${it.name}」不是数字`);
          return it.source === 'qualitative' ? { code, score: n } : { code, actual: isPct(it) ? n / 100 : n };
        });
      await put(`/api/performance/appraisals/${d!.id}/review`, { comment: comment || undefined, items });
    }, '评分已保存');
  const saveSelf = () =>
    act(
      () =>
        put(`/api/performance/appraisals/${d!.id}/self`, {
          comment,
          items: Object.entries(edit).filter(([, v]) => v.trim() !== '').map(([code, v]) => ({ code, selfScore: Number(v) })),
        }),
      '自评已保存',
    );
  const grades = d?.gradeBands.map((b) => b[2]) ?? [];

  return (
    <div>
      <h2>考核与评分</h2>
      <p className="muted">
        考核方案在 <Link to="/platform/config?type=appraisal_scheme">配置治理</Link> 中按岗位维护：指标引用指标中心或专项指标，权重 ≥ 15% 的主指标必须配护栏。
        流程：生成考核单（自动取数并冻结）→ 自评 → 上级评分 → 校准 → 发布 → 员工确认 / 申诉 → 归档。归档后的等级供提成核算引用。
      </p>
      <div className="form-row">
        月份 <select value={period} onChange={(e) => setPeriod(e.target.value)}>{periods.map((p) => <option key={p}>{p}</option>)}</select>
        {manage && <button className="primary" onClick={() => act(() => post(`/api/performance/periods/${period}/generate`), '已生成考核单（已有的跳过）')}>生成考核单</button>}
        {manage && <button onClick={() => act(() => post(`/api/performance/periods/${period}/release`), '已发布，等待员工确认')}>发布</button>}
        {manage && <button onClick={() => act(() => post(`/api/performance/periods/${period}/archive`), '已归档，等级生效')}>归档</button>}
      </div>
      {msg && <p className="notice">{msg}</p>}
      {summary && summary.total > 0 && (
        <p className="small">
          共 {summary.total} 张 · {Object.entries(summary.byStatus).map(([k, v]) => `${STATUS[k] ?? k} ${v}`).join(' · ')}
          <br />
          等级分布：{['S', 'A', 'B', 'C', 'D', '未评'].filter((g) => summary.byGrade[g]).map((g) => `${g} ${summary.byGrade[g]}`).join(' · ')}
          {' '}· 校准 {summary.calibrated} · 申诉 {summary.appeals.total}（未处理 {summary.appeals.open}，改判 {summary.appeals.changed}）
        </p>
      )}
      <div>
        <div>
          <table className="clickable compact">
            <thead><tr><th>员工</th><th>岗位</th><th>状态</th><th>总分</th><th>等级</th><th>待评</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={sel === r.id ? 'selected' : ''} onClick={() => setSel(r.id)}>
                  <td>{r.name} <span className="muted">{r.empNo}</span></td>
                  <td>{r.positionName}</td>
                  <td>{STATUS[r.status]}{r.openAppeal && ' ⚑'}</td>
                  <td className="num">{r.totalScore ?? '—'}</td>
                  <td>{r.finalGrade ?? r.calibratedGrade ?? r.grade ?? '—'}{r.calibratedGrade && <span className="muted small"> 校准</span>}</td>
                  <td className="num">{r.pending || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && <p className="muted">{period} 还没有考核单。</p>}
        </div>
        {d && (
          <div className="card" style={{ marginTop: 16 }}>
            <h3>{d.name} <span className="muted small">{d.empNo} · {d.positionName} · {d.schemeCode} v{d.versionNo} · {STATUS[d.status]}</span></h3>
            {d.intent && <p className="small muted">方案鼓励：{d.intent.encourages}；可能扭曲：{d.intent.risks}</p>}
            <table className="compact">
              <thead><tr><th>考核项</th><th>来源 / 规则</th><th>权重</th><th>实际值</th><th>自评</th><th>得分</th><th>说明</th></tr></thead>
              <tbody>
                {d.items.map((i) => {
                  const editable = reviewing && ((i.source !== 'qualitative' && !i.auto) || i.source === 'qualitative');
                  const selfEditable = selfing && i.source === 'qualitative';
                  return (
                    <tr key={i.code} className={i.guardFailed ? 'warn' : ''}>
                      <td>{i.name}</td>
                      <td className="small">{SOURCE[i.source]} · {RULE[i.rule]}{i.auto && ' · 已冻结'}</td>
                      <td className="num">{i.weight}%</td>
                      <td className="num">
                        {editable && i.source !== 'qualitative' ? (
                          <input className="narrow" placeholder={show(i, i.actual)} value={edit[i.code] ?? ''} onChange={(e) => setEdit({ ...edit, [i.code]: e.target.value })} />
                        ) : show(i, i.actual)}
                        {editable && i.source !== 'qualitative' && isPct(i) && <span className="muted small">%</span>}
                      </td>
                      <td className="num">
                        {selfEditable ? <input className="narrow" placeholder={String(i.selfScore ?? '')} value={edit[i.code] ?? ''} onChange={(e) => setEdit({ ...edit, [i.code]: e.target.value })} /> : i.selfScore ?? ''}
                      </td>
                      <td className="num">
                        {editable && i.source === 'qualitative' ? (
                          <input className="narrow" placeholder={String(i.score ?? '')} value={edit[i.code] ?? ''} onChange={(e) => setEdit({ ...edit, [i.code]: e.target.value })} />
                        ) : <b>{i.score ?? '—'}</b>}
                      </td>
                      <td className="small">{i.detail}{i.actualNote && <div className="muted">{i.actualNote}</div>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p>
              总分 <b>{d.totalScore ?? '—'}</b> · 系统等级 <b>{d.grade ?? '—'}</b>
              {d.calibratedGrade && <> · 校准 <b>{d.calibratedGrade}</b><span className="muted small">（{d.calibrationNote}）</span></>}
              {d.finalGrade && <> · 最终 <b>{d.finalGrade}</b></>}
            </p>
            {d.selfComment && !selfing && <p className="small">自评：{d.selfComment}</p>}
            {d.reviewComment && !reviewing && <p className="small">上级评语：{d.reviewComment}{d.reviewedBy && <span className="muted">（{d.reviewedBy}）</span>}</p>}
            {d.confirmNote && <p className="small muted">{d.confirmNote}</p>}
            {(reviewing || selfing) && (
              <div className="form-row">
                <input style={{ flex: 1 }} placeholder={selfing ? '自评说明' : '上级评语'} value={comment} onChange={(e) => setComment(e.target.value)} />
                <button className="primary" onClick={selfing ? saveSelf : saveReview}>{selfing ? '保存自评' : '保存评分'}</button>
              </div>
            )}
            {manage && d.status === 'scoring' && (
              <div className="form-row">
                校准为 <select value={cal.grade} onChange={(e) => setCal({ ...cal, grade: e.target.value })}><option value="">（取消校准）</option>{grades.map((g) => <option key={g}>{g}</option>)}</select>
                <input placeholder="校准理由（必填）" value={cal.note} onChange={(e) => setCal({ ...cal, note: e.target.value })} />
                <button onClick={() => act(() => post(`/api/performance/appraisals/${d.id}/calibrate`, { grade: cal.grade || null, note: cal.note }), '已校准')}>校准</button>
              </div>
            )}
            {d.isSelf && d.status === 'released' && (
              <div className="form-row">
                <button className="primary" onClick={() => act(() => post(`/api/performance/appraisals/${d.id}/confirm`), '已确认考核结果')}>确认结果</button>
                <input style={{ flex: 1 }} placeholder="申诉理由" value={reason} onChange={(e) => setReason(e.target.value)} />
                <button onClick={() => act(() => post(`/api/performance/appraisals/${d.id}/appeal`, { reason }), '已提交申诉')}>申诉</button>
              </div>
            )}
            {!!d.appeals.length && (
              <>
                <h4>申诉</h4>
                {d.appeals.map((a) => (
                  <div key={a.id} className="small">
                    <p>「{a.reason}」 · {a.status === 'open' ? '待处理' : a.status === 'accepted' ? `改判 ${a.oldGrade} → ${a.newGrade}` : `驳回（维持 ${a.oldGrade}）`}{a.resolution && `：${a.resolution}`}</p>
                    {manage && a.status === 'open' && (
                      <div className="form-row">
                        <select value={resolve.grade} onChange={(e) => setResolve({ ...resolve, grade: e.target.value })}><option value="">改判等级</option>{grades.map((g) => <option key={g}>{g}</option>)}</select>
                        <input placeholder="处理意见（必填）" value={resolve.note} onChange={(e) => setResolve({ ...resolve, note: e.target.value })} />
                        <button onClick={() => act(() => post(`/api/performance/appeals/${a.id}/resolve`, { accept: true, grade: resolve.grade, note: resolve.note }), '已改判')}>改判</button>
                        <button onClick={() => act(() => post(`/api/performance/appeals/${a.id}/resolve`, { accept: false, note: resolve.note }), '已驳回')}>驳回</button>
                      </div>
                    )}
                  </div>
                ))}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
