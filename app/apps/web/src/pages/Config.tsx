import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useSession } from '../lib/session';

interface VersionBrief { id: number; versionNo: number; state: string; effectiveFrom: string; effectiveTo: string | null }
interface Scheme { id: number; type: string; typeName: string; code: string; name: string; description: string | null; activeVersion: { id: number; versionNo: number } | null; versions: VersionBrief[] }
interface Simulation {
  period: string; baseline: { label: string }; summary: { label: string; current: number; proposed: number }[];
  rows: { key: string; label: string; current: number; proposed: number; diff: number }[]; notes?: string[];
}
interface Detail {
  id: number; schemeCode: string; schemeName: string; type: string; versionNo: number; status: string; state: string; params: unknown;
  effectiveFrom: string; effectiveTo: string | null; note: string | null; validation: { ok: boolean; errors: string[] } | null;
  simulation: Simulation | null; createdByName?: string; editedByName?: string; submittedByName?: string; decidedByName?: string;
  decisionNote: string | null; baseVersionNo: number | null; diff: { path: string; oldValue: unknown; newValue: unknown }[];
  changeLog: { id: number; action: string; path: string | null; oldValue: unknown; newValue: unknown; actorName: string; reason: string | null; at: string }[];
}
interface Lock { period: string; reason: string; lockedBy: string | null; lockedAt: string }

const STATE: Record<string, string> = { draft: '草稿', pending: '待审批', scheduled: '待生效', active: '生效中', retired: '已停用' };
const ACTION: Record<string, string> = {
  created: '新建', copied: '复制', edited: '修改', validated: '校验通过', validation_failed: '校验未通过', simulated: '模拟预演',
  submitted: '提交审批', approved: '审批通过', rejected: '驳回', superseded: '被新版本取代', seeded: '种子数据',
};
const money = (v: number) => v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: number) => (Number.isInteger(v) ? v.toLocaleString('zh-CN') : money(v));
const short = (v: unknown) => (v == null ? '—' : JSON.stringify(v));

export function Config() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const [schemes, setSchemes] = useState<Scheme[]>([]);
  const [sel, setSel] = useState<number | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [text, setText] = useState('');
  const [from, setFrom] = useState('');
  const [period, setPeriod] = useState('');
  const [note, setNote] = useState('');
  const [locks, setLocks] = useState<Lock[]>([]);
  const [lockForm, setLockForm] = useState({ period: '', reason: '' });
  const [msg, setMsg] = useState('');
  const [search, setSearch] = useSearchParams();
  const typeFilter = search.get('type');

  const loadSchemes = () => api<Scheme[]>('/api/config/schemes').then(setSchemes, (e) => setMsg(e.message));
  const loadLocks = () => api<Lock[]>('/api/config/period-locks').then(setLocks);
  const load = (id: number) =>
    api<Detail>(`/api/config/versions/${id}`).then((d) => {
      setDetail(d);
      setText(JSON.stringify(d.params, null, 2));
      setFrom(d.effectiveFrom);
    });
  useEffect(() => {
    void loadSchemes();
    void loadLocks();
  }, []);
  useEffect(() => {
    if (sel) void load(sel);
  }, [sel]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg('');
    try {
      await fn();
      setMsg(ok);
      if (sel) await load(sel);
      await loadSchemes();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const post = (path: string, body: unknown = {}) => api(path, { method: 'POST', body: JSON.stringify(body) });

  const copy = () =>
    act(async () => {
      const r = await api<{ versionId: number }>(`/api/config/versions/${sel}/copy`, { method: 'POST', body: JSON.stringify({}) });
      setSel(r.versionId);
    }, '已复制出新草稿');
  const save = () =>
    act(async () => {
      let params: unknown;
      try {
        params = JSON.parse(text);
      } catch {
        throw new Error('参数不是合法的 JSON');
      }
      await api(`/api/config/versions/${sel}`, { method: 'PUT', body: JSON.stringify({ params, effectiveFrom: from, reason: note || undefined }) });
    }, '草稿已保存，需重新校验与预演');

  const d = detail;
  const isDraft = d?.status === 'draft';
  return (
    <div>
      <h2>配置治理</h2>
      <p className="muted">
        所有业务参数都以“方案 + 版本”管理（v1.0 §17.0）：修改永远是复制出新版本再改；发布前必须校验并用历史期间模拟预演；
        配置人与审批人分离；同一方案同一时点只有一个生效版本；已锁定期间不可追溯。
      </p>
      {msg && <p className="notice">{msg}</p>}
      {typeFilter && (
        <p className="small">
          只显示类型 <b>{schemes.find((s) => s.type === typeFilter)?.typeName ?? typeFilter}</b>{' '}
          <button onClick={() => setSearch({})}>显示全部类型</button>
        </p>
      )}
      <div className="split">
        <div>
          <table className="clickable">
            <thead><tr><th>类型</th><th>方案</th><th>版本</th></tr></thead>
            <tbody>
              {schemes.filter((s) => !typeFilter || s.type === typeFilter).map((s) => (
                <tr key={s.id}>
                  <td>{s.typeName}</td>
                  <td><b>{s.code}</b><div className="muted small">{s.name}</div></td>
                  <td>
                    {s.versions.map((v) => (
                      <button key={v.id} className={`vchip ${v.state} ${sel === v.id ? 'on' : ''}`} onClick={() => setSel(v.id)}>
                        v{v.versionNo} · {STATE[v.state]} · {v.effectiveFrom}{v.effectiveTo ? ` ~ ${v.effectiveTo}` : ' 起'}
                      </button>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>期间锁</h3>
          <table>
            <thead><tr><th>期间</th><th>原因</th><th>锁定人 · 时间</th></tr></thead>
            <tbody>
              {locks.map((l) => <tr key={l.period}><td>{l.period}</td><td>{l.reason}</td><td>{l.lockedBy ?? '系统'} · {String(l.lockedAt).slice(0, 16).replace('T', ' ')}</td></tr>)}
              {!locks.length && <tr><td colSpan={3} className="muted">没有锁定的期间</td></tr>}
            </tbody>
          </table>
          {has('platform.config.lock') && (
            <div className="form-row">
              <input placeholder="YYYY-MM" value={lockForm.period} onChange={(e) => setLockForm({ ...lockForm, period: e.target.value })} />
              <input placeholder="原因" value={lockForm.reason} onChange={(e) => setLockForm({ ...lockForm, reason: e.target.value })} />
              <button onClick={() => act(async () => { await post('/api/config/period-locks', lockForm); await loadLocks(); }, '已锁定')}>锁定</button>
              <button onClick={() => act(async () => { await api(`/api/config/period-locks/${lockForm.period}?reason=${encodeURIComponent(lockForm.reason)}`, { method: 'DELETE' }); await loadLocks(); }, '已解锁')}>解锁</button>
            </div>
          )}
        </div>
        {d && (
          <div className="panel">
            <h3>{d.schemeCode} v{d.versionNo} <span className={`badge ${d.state}`}>{STATE[d.state]}</span></h3>
            <p className="muted small">
              {d.schemeName} · 生效 {d.effectiveFrom}{d.effectiveTo ? ` ~ ${d.effectiveTo}` : ' 起'}
              {d.baseVersionNo && ` · 复制自 v${d.baseVersionNo}`} · 创建 {d.createdByName ?? '系统'}
              {d.submittedByName && ` · 提交 ${d.submittedByName}`}{d.decidedByName && ` · 审批 ${d.decidedByName}`}
              {d.decisionNote && ` · 意见：${d.decisionNote}`}
            </p>
            {isDraft && has('platform.config.edit') ? (
              <>
                <label className="muted small">生效日期 <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
                <textarea className="json" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
                <div className="form-row">
                  <input placeholder="修改原因" value={note} onChange={(e) => setNote(e.target.value)} style={{ width: 200 }} />
                  <button onClick={save}>保存草稿</button>
                  <button onClick={() => act(() => post(`/api/config/versions/${sel}/validate`), '校验完成')}>校验</button>
                  <input placeholder="预演期间 YYYY-MM" value={period} onChange={(e) => setPeriod(e.target.value)} />
                  <button onClick={() => act(() => post(`/api/config/versions/${sel}/simulate`, { period }), '预演完成')}>模拟预演</button>
                  <button className="primary" onClick={() => act(() => post(`/api/config/versions/${sel}/submit`), '已提交审批')}>提交审批</button>
                </div>
              </>
            ) : (
              <pre className="json">{JSON.stringify(d.params, null, 2)}</pre>
            )}
            {!isDraft && has('platform.config.edit') && <button onClick={copy}>复制为新版本</button>}
            {d.status === 'pending' && has('platform.config.approve') && (
              <div className="form-row">
                <input placeholder="审批意见" value={note} onChange={(e) => setNote(e.target.value)} style={{ width: 240 }} />
                <button className="primary" onClick={() => act(() => post(`/api/config/versions/${sel}/approve`, { note }), '已审批发布')}>审批通过</button>
                <button onClick={() => act(() => post(`/api/config/versions/${sel}/reject`, { note }), '已驳回')}>驳回</button>
              </div>
            )}
            {d.validation && (
              <p className={d.validation.ok ? 'ok' : 'error'}>
                {d.validation.ok ? '校验通过' : `校验未通过：${d.validation.errors.join('；')}`}
              </p>
            )}
            {!!d.diff.length && (
              <>
                <h3>与 v{d.baseVersionNo} 的差异</h3>
                <table className="compact">
                  <thead><tr><th>参数</th><th>原值</th><th>新值</th></tr></thead>
                  <tbody>{d.diff.map((x) => <tr key={x.path}><td><code>{x.path}</code></td><td>{short(x.oldValue)}</td><td className="hl">{short(x.newValue)}</td></tr>)}</tbody>
                </table>
              </>
            )}
            {d.simulation && (
              <>
                <h3>模拟预演 · {d.simulation.period}（对比 {d.simulation.baseline.label}）</h3>
                <div className="stats">
                  {d.simulation.summary.map((s) => (
                    <div className="stat" key={s.label}><b>{num(s.proposed)}</b>{s.label}（现行 {num(s.current)}）</div>
                  ))}
                </div>
                <table className="compact">
                  <thead><tr><th>对象</th><th>现行</th><th>拟发布</th><th>差额</th></tr></thead>
                  <tbody>
                    {d.simulation.rows.slice(0, 20).map((r) => (
                      <tr key={r.key}><td>{r.label} <span className="muted">{r.key}</span></td><td className="num">{money(r.current)}</td><td className="num">{money(r.proposed)}</td>
                        <td className={`num ${r.diff < 0 ? 'error' : r.diff > 0 ? 'ok' : ''}`}>{money(r.diff)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            <h3>变更记录</h3>
            <table className="compact">
              <thead><tr><th>时间</th><th>人</th><th>动作</th><th>字段</th><th>旧值 → 新值</th><th>原因</th></tr></thead>
              <tbody>
                {d.changeLog.map((l) => (
                  <tr key={l.id}>
                    <td>{String(l.at).slice(5, 16).replace('T', ' ')}</td><td>{l.actorName}</td><td>{ACTION[l.action] ?? l.action}</td>
                    <td>{l.path && <code>{l.path}</code>}</td><td>{l.path ? `${short(l.oldValue)} → ${short(l.newValue)}` : ''}</td><td>{l.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
