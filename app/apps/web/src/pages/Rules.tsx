import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { qp, qpId } from '../lib/deeplink';
import { useSession } from '../lib/session';

interface Hyp {
  code: string; name: string; paramLabel: string; currentValue: Record<string, unknown>; source: string; statement: string; testMethod: string;
  status: string; statusName: string; ownerPosition: string | null; ownerPositionName: string | null; lastTestedOn: string | null; lastConclusion: string | null;
  updatedBy: string | null; tests: number; rules: { setCode: string; ruleCode: string; mode: string; params: Record<string, number> }[];
}
interface HypTest { id: number; testedOn: string; method: string; conclusion: string; statusAfter: string; recordedBy: string; result: Record<string, unknown> }
interface Rule {
  code: string; name: string; subject: string; subjectName: string; window_days: number; mode: string; modeName: string; condition: string; action: { label: string };
  hypothesis: string | null; hypothesisName: string | null; hypothesisStatus: string | null; control_ratio: number; outcome: { metric: string; direction: string; eval_days: number } | null;
}
interface Sets { on: string; maxDays: Record<string, string | null>; sets: { schemeCode: string; schemeName: string; versionId: number; versionNo: number; rules: Rule[] }[] }
interface Run { id: number; setCode: string; versionNo: number; ruleCode: string; ruleName: string; mode: string; asOf: string; windowFrom: string; subjects: number; matched: number; treat: number; control: number; pending: number; open: number; executed: number; createdBy: string }
interface Hit { id: number; runId: number; ruleCode: string; ruleName: string; asOf: string; subjectLabel: string; parentAsin: string | null; metrics: Record<string, number | null>; grp: string; mode: string; modeName: string; action: { label: string }; status: string; statusName: string; decidedBy: string | null; note: string | null }
interface Did { nTreat: number; nControl: number; treatMean: number | null; controlMean: number | null; did: number | null; t: number | null; verdict: string; verdictName: string }
interface Eval { setCode: string; ruleCode: string; ruleName: string; hypothesis: string | null; runs: number; hits: number; treat: number; control: number; executed: number; adoptionRate: number | null; metricName?: string; outcome: { direction: string; eval_days: number } | null; result: Did | null; also: { metricName: string; did: number | null; t: number | null; nTreat: number; nControl: number }[]; note: string | null }

const HST_NAME: Record<string, string> = { untested: '未检验', supported: '支持', rejected: '不支持', revise: '需修改' };
const HST: Record<string, string> = { untested: 'draft', supported: 'confirmed', rejected: 'rejected', revise: 'submitted' };
const HIT_BADGE: Record<string, string> = { suggested: 'submitted', pending: 'submitted', accepted: 'scheduled', rejected: 'rejected', executed: 'confirmed', dismissed: 'superseded', holdout: 'draft' };
const VBADGE: Record<string, string> = { insufficient: 'draft', supported: 'confirmed', rejected: 'rejected', inconclusive: 'submitted' };
const METHOD: Record<string, string> = { control_group: '对照组', backtest: '回测', other: '其他' };
const pct = (x: number | null | undefined, d = 1) => (x == null ? '—' : `${(x * 100).toFixed(d)}%`);
const num = (x: number | null | undefined) => (x == null ? '—' : Math.abs(x) >= 100 ? x.toFixed(0) : x.toFixed(3).replace(/\.?0+$/, ''));
const SHOW = ['clicks', 'cvr', 'parent_cvr', 'acos', 'roas', 'spend'] as const;
const LABEL: Record<string, string> = { clicks: '点击', cvr: 'CVR', parent_cvr: '基准 CVR', acos: 'ACOS', roas: 'ROAS', spend: '花费' };
const fmtMetric = (k: string, v: number | null | undefined) => (k === 'cvr' || k === 'parent_cvr' || k === 'acos' ? pct(v) : num(v));

/** 规则引擎与假设参数表（PRD §6.6、X2）：经验参数登记为假设；规则走配置审批；命中留出对照组，用双重差分评估规则效果。 */
export function Rules() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const [tab, setTab] = useState(qp('tab') ?? 'hyp');
  const [msg, setMsg] = useState('');
  const [hyps, setHyps] = useState<Hyp[]>([]);
  const [hd, setHd] = useState<(Omit<Hyp, 'tests'> & { tests: HypTest[] }) | null>(null);
  const [edit, setEdit] = useState<{ currentValue: string; statement: string; reason: string } | null>(null);
  const [tf, setTf] = useState<{ method: string; conclusion: string; statusAfter: string; result: Record<string, unknown> | null }>({ method: 'backtest', conclusion: '', statusAfter: 'supported', result: null });
  const [sets, setSets] = useState<Sets | null>(null);
  const [asOf, setAsOf] = useState('');
  const [runs, setRuns] = useState<Run[]>([]);
  const [runId, setRunId] = useState<number | null>(qpId('run'));
  const [hits, setHits] = useState<Hit[]>([]);
  const [sel, setSel] = useState<number[]>([]);
  const [note, setNote] = useState('');
  const [ev, setEv] = useState<Eval[]>([]);

  const load = () => {
    void api<Hyp[]>('/api/rules/hypotheses').then(setHyps, (e) => setMsg((e as Error).message));
    void api<Sets>('/api/rules/sets').then((s) => {
      setSets(s);
      setAsOf((a) => a || Object.values(s.maxDays).filter(Boolean).sort().pop() || '');
    });
    void api<Run[]>('/api/rules/runs').then(setRuns);
    void api<{ rows: Eval[] }>('/api/rules/evaluation').then((r) => setEv(r.rows));
  };
  useEffect(load, []);
  useEffect(() => {
    void api<Hit[]>(`/api/rules/hits${runId ? `?run=${runId}` : ''}`).then(setHits);
    setSel([]);
  }, [runId, runs]);
  const openHyp = (code: string) => void api<typeof hd>(`/api/rules/hypotheses/${code}`).then((d) => { setHd(d); setEdit(null); });
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg('');
    try {
      await fn();
      setMsg(ok);
      load();
      if (hd) openHyp(hd.code);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const post = <T,>(path: string, body: unknown, method = 'POST') => api<T>(path, { method, body: JSON.stringify(body) });
  const toggle = (id: number) => setSel(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
  const selHits = hits.filter((h) => sel.includes(h.id));

  return (
    <div>
      <h2>规则引擎与假设参数表</h2>
      <p className="muted">
        方法论工具里的经验参数（熔断阈值、档位阈值、生死线……）先登记为<b>假设</b>，用回测或对照组检验后再决定沿用、修改或放弃。
        规则集走<Link to="/platform/config?type=rule_set">配置治理</Link>（版本、审批、回滚）；执行模式分 自动 / 审核 / 仅建议，<b>自动模式只允许关联已检验“支持”的假设</b>。
        每次命中按确定性哈希留出对照组（不给建议、只观察），规则效果 = 执行组与对照组的变化率之差（双重差分）。
      </p>
      <div className="tabs">
        {[['hyp', '假设参数表'], ['sets', '规则集与运行'], ['hits', `建议${hits.some((h) => h.status === 'pending') ? `（待审 ${hits.filter((h) => h.status === 'pending').length}）` : ''}`], ['eval', '效果评估']].map(([k, n]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{n}</button>
        ))}
      </div>
      {msg && <p className="notice">{msg}</p>}

      {tab === 'hyp' && (
        <div className="split">
          <table className="compact">
            <thead><tr><th>编码</th><th>假设</th><th>参数</th><th>来源</th><th>状态</th><th>最近检验</th><th>引用规则</th></tr></thead>
            <tbody>
              {hyps.map((h) => (
                <tr key={h.code} className={hd?.code === h.code ? 'selected' : ''} onClick={() => openHyp(h.code)} style={{ cursor: 'pointer' }}>
                  <td>{h.code}</td><td>{h.name}</td><td className="small">{h.paramLabel}</td><td className="small muted">{h.source}</td>
                  <td><span className={`badge ${HST[h.status]}`}>{h.statusName}</span></td>
                  <td className="small">{h.lastTestedOn ? `${h.lastTestedOn}：${h.lastConclusion}` : '—'}</td>
                  <td className="small">{h.rules.map((r) => `${r.setCode}/${r.ruleCode}`).join('、') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {hd && (
            <div className="card detail-card">
              <h3>{hd.code} {hd.name} <span className={`badge ${HST[hd.status]}`}>{hd.statusName}</span></h3>
              <p><b>假设：</b>{hd.statement}</p>
              <p className="small"><b>当前值：</b><code>{JSON.stringify(hd.currentValue)}</code> · <b>检验方法：</b>{hd.testMethod} · <b>责任岗位：</b>{hd.ownerPositionName ?? hd.ownerPosition ?? '—'}</p>
              <p className="small muted">修改这里的当前值只改登记，不改规则；规则参数改动请在配置治理中新建规则集版本并审批。</p>
              {has('platform.rules.hypothesis') && !edit && <button onClick={() => setEdit({ currentValue: JSON.stringify(hd.currentValue), statement: hd.statement, reason: '' })}>修改登记</button>}
              {edit && (
                <div>
                  <div className="form-row">当前值 <input className="wide" value={edit.currentValue} onChange={(e) => setEdit({ ...edit, currentValue: e.target.value })} /></div>
                  <div className="form-row">假设表述 <input className="wide" value={edit.statement} onChange={(e) => setEdit({ ...edit, statement: e.target.value })} /></div>
                  <div className="form-row">
                    修改原因 <input className="wide" value={edit.reason} onChange={(e) => setEdit({ ...edit, reason: e.target.value })} />
                    <button className="primary" onClick={() => void run(async () => { let cv: unknown; try { cv = JSON.parse(edit.currentValue); } catch { throw new Error('当前值不是合法 JSON'); } await post(`/api/rules/hypotheses/${hd.code}`, { currentValue: cv, statement: edit.statement, reason: edit.reason }, 'PUT'); setEdit(null); }, '已保存')}>保存</button>
                    <button onClick={() => setEdit(null)}>取消</button>
                  </div>
                </div>
              )}
              <h4>检验记录</h4>
              <table className="compact">
                <thead><tr><th>日期</th><th>方法</th><th>结论</th><th>检验后</th><th>记录人</th></tr></thead>
                <tbody>
                  {hd.tests.map((t) => <tr key={t.id}><td>{t.testedOn}</td><td>{METHOD[t.method]}</td><td className="small">{t.conclusion}</td><td><span className={`badge ${HST[t.statusAfter]}`}>{HST_NAME[t.statusAfter]}</span></td><td>{t.recordedBy}</td></tr>)}
                  {!hd.tests.length && <tr><td colSpan={5} className="muted">尚未检验。</td></tr>}
                </tbody>
              </table>
              {has('platform.rules.hypothesis') && (
                <div className="form-row">
                  <select value={tf.method} onChange={(e) => setTf({ ...tf, method: e.target.value })}>{Object.entries(METHOD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                  <select value={tf.statusAfter} onChange={(e) => setTf({ ...tf, statusAfter: e.target.value })}><option value="supported">支持</option><option value="rejected">不支持</option><option value="revise">需修改</option></select>
                  <input className="wide" placeholder="结论（样本、效果、置信度）" value={tf.conclusion} onChange={(e) => setTf({ ...tf, conclusion: e.target.value })} />
                  <button className="primary" onClick={() => void run(async () => { await post(`/api/rules/hypotheses/${hd.code}/tests`, { method: tf.method, statusAfter: tf.statusAfter, conclusion: tf.conclusion, result: tf.result ?? undefined }); setTf({ ...tf, conclusion: '', result: null }); }, '已记录检验')}>记录检验</button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {tab === 'sets' && sets && (
        <>
          {has('platform.rules.run') && (
            <div className="form-row">
              截至 <input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
              <button className="primary rules-run" onClick={() => void run(() => post('/api/rules/run', { asOf }), `已按 ${asOf} 运行全部规则集`)}>运行</button>
              <span className="small muted">数据覆盖到：{Object.entries(sets.maxDays).map(([k, v]) => `${k} ${v ?? '无'}`).join('；')}。同一版本同一日期重复运行返回已有结果。</span>
            </div>
          )}
          {sets.sets.map((s) => (
            <div key={s.schemeCode} className="card">
              <h3>{s.schemeCode} {s.schemeName} <span className="muted small">v{s.versionNo}（{sets.on} 生效）</span> <Link className="small" to="/platform/config?type=rule_set">版本与回滚 →</Link></h3>
              <table className="compact">
                <thead><tr><th>规则</th><th>对象 · 窗口</th><th>条件</th><th>动作</th><th>模式</th><th>对照组</th><th>观察</th><th>关联假设</th></tr></thead>
                <tbody>
                  {s.rules.map((r) => (
                    <tr key={r.code}>
                      <td>{r.code}<div className="small">{r.name}</div></td><td className="small">{r.subjectName} · {r.window_days} 天</td><td className="small"><code>{r.condition}</code></td>
                      <td className="small">{r.action.label}</td><td>{r.modeName}</td><td>{pct(r.control_ratio, 0)}</td>
                      <td className="small">{r.outcome ? `${r.outcome.metric} ${r.outcome.direction === 'down' ? '↓' : '↑'} · ${r.outcome.eval_days} 天` : '—'}</td>
                      <td className="small">{r.hypothesis ? <>{r.hypothesis} <span className="muted">{r.hypothesisStatus}</span></> : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
          {!sets.sets.length && <p className="muted">当前没有生效的规则集，可在配置治理中新建“业务规则集”。</p>}
          <h3>运行记录</h3>
          <table className="compact">
            <thead><tr><th>截至</th><th>规则集</th><th>规则</th><th>窗口</th><th>对象</th><th>命中</th><th>执行组 / 对照组</th><th>待审</th><th>待回报</th><th>已执行</th><th>运行人</th></tr></thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id} onClick={() => { setRunId(r.id); setTab('hits'); }} style={{ cursor: 'pointer' }}>
                  <td>{r.asOf}</td><td>{r.setCode} v{r.versionNo}</td><td>{r.ruleCode} <span className="small">{r.ruleName}</span></td><td className="small">{r.windowFrom} ~ {r.asOf}</td>
                  <td>{r.subjects}</td><td>{r.matched}</td><td>{r.treat} / {r.control}</td><td className={r.pending ? 'warn' : ''}>{r.pending || ''}</td><td>{r.open || ''}</td><td>{r.executed || ''}</td><td>{r.createdBy}</td>
                </tr>
              ))}
              {!runs.length && <tr><td colSpan={11} className="muted">还没有运行记录。</td></tr>}
            </tbody>
          </table>
        </>
      )}

      {tab === 'hits' && (
        <>
          <div className="form-row">
            运行 <select value={runId ?? ''} onChange={(e) => setRunId(Number(e.target.value) || null)}>
              <option value="">全部</option>
              {runs.map((r) => <option key={r.id} value={r.id}>{r.asOf} · {r.ruleCode}（命中 {r.matched}）</option>)}
            </select>
            {sel.length > 0 && (
              <>
                <span>已选 {sel.length} 条</span>
                <input placeholder="说明（驳回 / 不执行必填）" value={note} onChange={(e) => setNote(e.target.value)} />
                {has('platform.rules.review') && selHits.every((h) => h.status === 'pending') && (
                  <>
                    <button className="primary" onClick={() => void run(() => post('/api/rules/hits/review', { ids: sel, accept: true, note }), '已采纳')}>审核采纳</button>
                    <button onClick={() => void run(() => post('/api/rules/hits/review', { ids: sel, accept: false, note }), '已驳回')}>驳回</button>
                  </>
                )}
                {has('platform.rules.adopt') && selHits.every((h) => h.status === 'suggested' || h.status === 'accepted') && (
                  <>
                    <button className="primary" onClick={() => void run(() => post('/api/rules/hits/adopt', { ids: sel, executed: true, note }), '已标记执行')}>已执行</button>
                    <button onClick={() => void run(() => post('/api/rules/hits/adopt', { ids: sel, executed: false, note }), '已标记不执行')}>不执行</button>
                  </>
                )}
              </>
            )}
          </div>
          <p className="small muted">对照组对象不给建议、只观察；请勿对其单独调整，否则评估会失真。</p>
          <table className="compact">
            <thead><tr><th></th><th>截至</th><th>规则</th><th>对象</th>{SHOW.map((k) => <th key={k}>{LABEL[k]}</th>)}<th>建议动作</th><th>模式</th><th>状态</th><th>处理</th></tr></thead>
            <tbody>
              {hits.map((h) => (
                <tr key={h.id} className={h.grp === 'control' ? 'muted' : ''}>
                  <td>{h.grp === 'treat' && ['pending', 'suggested', 'accepted'].includes(h.status) && <input type="checkbox" checked={sel.includes(h.id)} onChange={() => toggle(h.id)} />}</td>
                  <td>{h.asOf}</td><td className="small">{h.ruleCode}</td><td className="small">{h.subjectLabel}</td>
                  {SHOW.map((k) => <td key={k}>{fmtMetric(k, h.metrics[k])}</td>)}
                  <td className="small">{h.grp === 'control' ? '（对照组）' : h.action.label}</td><td>{h.modeName}</td>
                  <td><span className={`badge ${HIT_BADGE[h.status]}`}>{h.statusName}</span></td>
                  <td className="small">{h.decidedBy ? `${h.decidedBy}${h.note ? `：${h.note}` : ''}` : ''}</td>
                </tr>
              ))}
              {!hits.length && <tr><td colSpan={13} className="muted">没有命中。</td></tr>}
            </tbody>
          </table>
        </>
      )}

      {tab === 'eval' && (
        <>
          <p className="small muted">
            观察期 = 运行日后与窗口等长的天数；执行组只计“已执行”的建议。每组至少 5 次命中才下结论，|t| ≥ 2 视为显著。
            方向与期望一致且显著 → 支持关联假设；相反且显著 → 不支持。结论可在“假设参数表”记为一次对照组检验。
          </p>
          <table className="compact">
            <thead><tr><th>规则</th><th>关联假设</th><th>运行</th><th>执行组 / 对照组</th><th>采纳率</th><th>观察指标</th><th>执行组变化</th><th>对照组变化</th><th>效果（DiD）</th><th>t</th><th>结论</th><th>辅助指标</th></tr></thead>
            <tbody>
              {ev.map((e) => (
                <tr key={`${e.setCode}/${e.ruleCode}`}>
                  <td>{e.ruleCode}<div className="small">{e.ruleName}</div></td><td className="small">{e.hypothesis ?? '—'}</td><td>{e.runs}</td>
                  <td>{e.result ? `${e.result.nTreat} / ${e.result.nControl}` : `${e.treat} / ${e.control}`}</td><td>{pct(e.adoptionRate, 0)}</td>
                  <td>{e.metricName ? `${e.metricName} ${e.outcome?.direction === 'down' ? '↓' : '↑'}` : '—'}</td>
                  <td>{pct(e.result?.treatMean)}</td><td>{pct(e.result?.controlMean)}</td><td><b>{pct(e.result?.did)}</b></td><td>{e.result?.t == null ? '—' : e.result.t.toFixed(2)}</td>
                  <td>{e.result ? <span className={`badge ${VBADGE[e.result.verdict]}`}>{e.result.verdictName}</span> : <span className="small muted">{e.note}</span>}{e.result && e.note && <div className="small muted">{e.note}</div>}</td>
                  <td className="small">
                    {e.also.map((a) => `${a.metricName} ${pct(a.did)}`).join('；')}
                    {e.hypothesis && e.result && e.result.verdict !== 'insufficient' && has('platform.rules.hypothesis') && (
                      <div><button onClick={() => { const r = e.result!; setTf({ method: 'control_group', statusAfter: r.verdict === 'supported' ? 'supported' : r.verdict === 'rejected' ? 'rejected' : 'revise', conclusion: `${e.ruleCode} 对照组评估：执行 ${r.nTreat} / 对照 ${r.nControl}，${e.metricName} 效果 ${pct(r.did)}（t = ${r.t?.toFixed(2)}），${r.verdictName}`, result: { rule: `${e.setCode}/${e.ruleCode}`, ...r } }); openHyp(e.hypothesis!); setTab('hyp'); }}>记为检验</button></div>
                    )}
                  </td>
                </tr>
              ))}
              {!ev.length && <tr><td colSpan={12} className="muted">还没有运行记录。</td></tr>}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
