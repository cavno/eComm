import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { qp, qpId } from '../lib/deeplink';
import { useSession } from '../lib/session';

interface Unit { code: string; name: string; parentCode: string | null; unitType: string; tree: string }
interface MapRow { employeeId: string; empNo: string; name: string; fromPosition: string; fromUnit: string; toPosition: string; toUnit: string; secondaryUnits: string[]; note: string | null }
interface PlanSummary {
  id: number; name: string; template: string; effectiveDate: string; status: string; statusName: string; createdName: string; decidedName: string | null; decisionNote: string | null;
  summary: Impact['summary'] | null;
}
interface Plan extends PlanSummary {
  draftVersion: string; baseVersion: string; reason: string | null; units: Unit[]; baseUnits: Unit[]; map: MapRow[]; positions: { code: string; name: string }[];
  canEdit: boolean; decideBlock: string | null; createdBy: string | null; submittedAt: string | null; appliedAt: string | null;
}
interface Person {
  empNo: string; name: string; note: string | null;
  from: { position: string; positionName: string; unit: string; unitName: string };
  to: { position: string; positionName: string; unit: string; unitName: string; secondary: { code: string; name: string }[] };
  moved: boolean; permsAdded: { code: string; name: string }[]; permsRemoved: { code: string; name: string }[];
  scopeBefore: string; scopeAfter: string; parentsLost: string[]; parentsGained: string[];
  schemesBefore: string[]; schemesAfter: string[]; schemesChanged: boolean; openTodos: { kind: string; name: string; n: number }[];
}
interface Impact {
  frozen: boolean; computedAt: string; effectiveDate: string;
  summary: { headcount: number; moved: number; permsChanged: number; scopeLost: number; scopeGained: number; schemesChanged: number; approvalGaps: number; approvalChanged: number; openTodos: number; unitsAdded: number; unitsRemoved: number; unitsChanged: number; errors: number; warnings: number };
  checks: { level: 'error' | 'warn' | 'info'; text: string }[];
  people: Person[];
  approvals: { perm: string; name: string; scoped: boolean; holdersBefore: string[]; holdersAfter: string[]; noApprover: boolean; gaps: string[]; changed: { parentAsin: string; name: string; before: string[]; after: string[] }[] }[];
  units: { added: Unit[]; removed: Unit[]; changed: { before: Unit; after: Unit }[] };
  reports: { parentAsin: string; name: string; buUnit: string | null; before: { unit: string; total: string | null; tree: string } | null; after: { unit: string; total: string | null; tree: string } | null }[];
  inflight: { note: string; byPerson: { empNo: string; name: string; todos: { name: string; n: number }[] }[]; byRole: number };
}

const TYPE_NAMES: Record<string, string> = { investment_center: '投资中心', profit_center: '利润中心', cost_center: '成本中心', expense_center: '费用中心', professional_center: '专业中心', functional: '职能部门', virtual: '虚拟组织' };
const TREE_NAMES: Record<string, string> = { admin: '行政树', accounting: '核算树', access: '权限树' };
const ST_BADGE: Record<string, string> = { draft: 'draft', submitted: 'submitted', approved: 'approved', applied: 'confirmed', cancelled: 'cancelled', rejected: 'rejected' };
const LV: Record<string, [string, string]> = { error: ['阻断', 'rejected'], warn: ['注意', 'submitted'], info: ['提示', 'draft'] };

/** 组织切换预演（PRD v1.0 §17.4）：草稿组织（复制现行或职能制模板）→ 人员映射 → 影响预演 → 审批 → 定时生效。 */
export function OrgSwitch() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  const [sel, setSel] = useState<number | null>(qpId('plan'));
  const [plan, setPlan] = useState<Plan | null>(null);
  const [impact, setImpact] = useState<Impact | null>(null);
  const [tab, setTab] = useState(qp('tab') ?? 'impact');
  const [form, setForm] = useState({ name: '', template: 'functional', effectiveDate: '' });
  const [unitForm, setUnitForm] = useState<Unit | null>(null);
  const [edits, setEdits] = useState<Record<string, { toPosition: string; toUnit: string; secondary: string; note: string }>>({});
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState('');

  const loadPlans = () => void api<PlanSummary[]>('/api/org/switch/plans').then((ps) => {
    setPlans(ps);
    if (!sel && ps.length) setSel(ps[0].id);
  });
  const loadPlan = (id: number) => {
    void api<Plan>(`/api/org/switch/plans/${id}`).then((p) => {
      setPlan(p);
      setReason(p.reason ?? '');
      setEdits({});
    });
    void api<Impact>(`/api/org/switch/plans/${id}/impact`).then(setImpact, (e) => setMsg((e as Error).message));
  };
  useEffect(loadPlans, []);
  useEffect(() => {
    if (sel) loadPlan(sel);
  }, [sel]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg('');
    try {
      await fn();
      setMsg(ok);
      loadPlans();
      if (sel) loadPlan(sel);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const post = (path: string, body: unknown = {}, method = 'POST') => api(path, { method, body: JSON.stringify(body) });
  const create = () =>
    act(async () => {
      const r = await api<{ id: number }>('/api/org/switch/plans', { method: 'POST', body: JSON.stringify(form) });
      setSel(r.id);
    }, '已创建草稿组织与人员映射');
  const saveRow = (m: MapRow) => {
    const e = edits[m.empNo];
    if (!e) return;
    return act(
      () => post(`/api/org/switch/plans/${sel}/map`, { rows: [{ empNo: m.empNo, toPosition: e.toPosition, toUnit: e.toUnit, secondaryUnits: e.secondary.split(/[,，\s]+/).filter(Boolean), note: e.note }] }, 'PUT'),
      `已更新 ${m.name} 的映射`,
    );
  };
  const editOf = (m: MapRow) => edits[m.empNo] ?? { toPosition: m.toPosition, toUnit: m.toUnit, secondary: m.secondaryUnits.join(','), note: m.note ?? '' };
  const setEdit = (m: MapRow, patch: Partial<{ toPosition: string; toUnit: string; secondary: string; note: string }>) => setEdits({ ...edits, [m.empNo]: { ...editOf(m), ...patch } });

  const s = impact?.summary;
  return (
    <div>
      <h2>组织切换预演</h2>
      <p className="muted">
        组织调整先在草稿版本里做：复制现行组织或套用职能制模板（按职能设中心，原事业部改为产品线虚拟利润中心，沿用原编码使父 ASIN 的业绩与数据范围不断档），再调整人员映射。
        影响预演列出权限、数据范围、考核 / 提成方案、审批节点、报表汇总维度与在途待办的变化；没有阻断项才能提交，由配置审批人审批（编制人不能审批），到生效日零点自动执行：旧版本退役、新版本启用、任职按映射截断并新建，权限、审批人与待办随任职自动重算。
      </p>

      <table className="compact">
        <thead><tr><th>#</th><th>方案</th><th>模板</th><th>生效日</th><th>状态</th><th>编制人</th><th>预演摘要</th></tr></thead>
        <tbody>
          {plans.map((p) => (
            <tr key={p.id} className={p.id === sel ? 'selected' : ''} onClick={() => setSel(p.id)} style={{ cursor: 'pointer' }}>
              <td>{p.id}</td><td>{p.name}</td><td>{p.template === 'functional' ? '职能制模板' : '复制现行'}</td><td>{p.effectiveDate}</td>
              <td><span className={`badge ${ST_BADGE[p.status]}`}>{p.statusName}</span></td><td>{p.createdName}</td>
              <td className="small">{p.summary ? `调整 ${p.summary.moved} 人 · 失去数据权限 ${p.summary.scopeLost} 人 · 审批缺口 ${p.summary.approvalGaps}` : '草稿实时预演'}</td>
            </tr>
          ))}
          {!plans.length && <tr><td colSpan={7} className="muted">还没有组织切换方案。</td></tr>}
        </tbody>
      </table>

      {has('platform.org.switch.edit') && (
        <div className="form-row" style={{ gap: 8, margin: '10px 0' }}>
          <input placeholder="方案名称，如 2027 职能制切换" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} style={{ width: 240 }} />
          <select value={form.template} onChange={(e) => setForm({ ...form, template: e.target.value })}>
            <option value="functional">职能制模板</option>
            <option value="copy">复制现行组织</option>
          </select>
          <label className="small">生效日 <input type="date" value={form.effectiveDate} onChange={(e) => setForm({ ...form, effectiveDate: e.target.value })} /></label>
          <button onClick={create}>新建方案</button>
        </div>
      )}
      {msg && <p className={/已/.test(msg) ? 'ok' : 'error'}>{msg}</p>}

      {plan && (
        <>
          <h3 style={{ marginTop: 16 }}>
            #{plan.id} {plan.name} <span className={`badge ${ST_BADGE[plan.status]}`}>{plan.statusName}</span>{' '}
            <span className="small muted">{plan.baseVersion} → {plan.draftVersion}，{plan.effectiveDate} 生效{plan.decidedName ? `；${plan.decidedName}${plan.decisionNote ? `：${plan.decisionNote}` : ''}` : ''}</span>
          </h3>
          <div className="form-row" style={{ gap: 8 }}>
            {plan.canEdit && (
              <>
                <input placeholder="切换原因（提交必填）" value={reason} onChange={(e) => setReason(e.target.value)} style={{ width: 320 }} />
                <button className="primary" disabled={!!s?.errors} title={s?.errors ? '预演有阻断项' : ''} onClick={() => act(() => post(`/api/org/switch/plans/${plan.id}/submit`, { reason }), '已提交审批，预演结果已冻结')}>提交审批</button>
              </>
            )}
            {plan.status === 'submitted' && has('platform.org.switch.approve') && (
              plan.decideBlock ? <span className="small muted">{plan.decideBlock}</span> : (
                <>
                  <input placeholder="审批意见（驳回必填）" value={note} onChange={(e) => setNote(e.target.value)} style={{ width: 240 }} />
                  <button className="primary" onClick={() => act(() => post(`/api/org/switch/plans/${plan.id}/decide`, { approve: true, note }), `已批准，将于 ${plan.effectiveDate} 零点生效`)}>批准</button>
                  <button onClick={() => act(() => post(`/api/org/switch/plans/${plan.id}/decide`, { approve: false, note }), '已驳回，方案退回草稿')}>驳回</button>
                </>
              )
            )}
            {['draft', 'submitted', 'approved'].includes(plan.status) && has('platform.org.switch.edit') && (
              <button onClick={() => act(() => post(`/api/org/switch/plans/${plan.id}/cancel`), '方案已作废')}>作废</button>
            )}
          </div>

          <div className="tabs">
            {[['impact', `影响预演${s ? `（${s.errors} 阻断 / ${s.warnings} 注意）` : ''}`], ['units', `组织单元（${plan.units.length}）`], ['map', `人员映射（${plan.map.length}）`]].map(([k, l]) => (
              <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
            ))}
          </div>

          {tab === 'impact' && impact && s && (
            <>
              <p className="small muted">{impact.frozen ? `提交时冻结的预演（${new Date(impact.computedAt).toLocaleString('zh-CN')}）` : '草稿：按当前草稿与映射实时计算'}</p>
              <div className="stats" style={{ flexWrap: 'wrap' }}>
                <div className="stat"><span>调整任职</span><b>{s.moved} / {s.headcount}</b></div>
                <div className={`stat ${s.scopeLost ? 'warn' : ''}`}><span>失去部分数据权限</span><b>{s.scopeLost}</b><small>新增 {s.scopeGained} 人</small></div>
                <div className="stat"><span>功能权限变化</span><b>{s.permsChanged}</b></div>
                <div className="stat"><span>考核 / 提成方案变化</span><b>{s.schemesChanged}</b></div>
                <div className={`stat ${s.approvalGaps ? 'warn' : ''}`}><span>审批缺口</span><b>{s.approvalGaps}</b><small>审批人变化 {s.approvalChanged} 处</small></div>
                <div className="stat"><span>在途待办（随人转移）</span><b>{s.openTodos}</b></div>
                <div className="stat"><span>组织单元</span><b>+{s.unitsAdded} / −{s.unitsRemoved}</b><small>改名 / 改挂 {s.unitsChanged}</small></div>
              </div>
              {impact.checks.map((c, i) => (
                <div key={i} className="small" style={{ padding: '2px 0' }}><span className={`badge ${LV[c.level][1]}`}>{LV[c.level][0]}</span> {c.text}</div>
              ))}

              <h3 style={{ marginTop: 14 }}>人员</h3>
              <table className="compact">
                <thead><tr><th>员工</th><th>现任职</th><th>切换后</th><th>数据范围（父 ASIN）</th><th>功能权限</th><th>方案</th><th>在途待办</th></tr></thead>
                <tbody>
                  {impact.people.map((p) => (
                    <tr key={p.empNo}>
                      <td>{p.name} <span className="muted small">{p.empNo}</span></td>
                      <td className="small">{p.from.positionName} · {p.from.unitName}</td>
                      <td className="small">{p.moved ? <b>{p.to.positionName} · {p.to.unitName}</b> : <span className="muted">不变</span>}{p.to.secondary.map((x) => <div key={x.code} className="muted">虚线：{x.name}</div>)}{p.note && <div className="muted">{p.note}</div>}</td>
                      <td className="small" style={{ whiteSpace: 'normal', maxWidth: 320 }}>
                        {p.parentsLost.length || p.parentsGained.length ? <>{p.scopeBefore} → <b>{p.scopeAfter}</b></> : <span className="muted">不变（{p.scopeAfter}）</span>}
                        {p.parentsLost.length > 0 && <div className="error">失去 {p.parentsLost.length} 个</div>}
                        {p.parentsGained.length > 0 && <div className="ok">新增 {p.parentsGained.join('、')}</div>}
                      </td>
                      <td className="small">{p.permsAdded.map((x) => <div key={x.code} className="ok">+ {x.name}</div>)}{p.permsRemoved.map((x) => <div key={x.code} className="error">− {x.name}</div>)}{!p.permsAdded.length && !p.permsRemoved.length && <span className="muted">不变</span>}</td>
                      <td className="small">{p.schemesChanged ? <>{p.schemesBefore.join('、') || '无'} → <b>{p.schemesAfter.join('、') || '无'}</b></> : <span className="muted">不变</span>}</td>
                      <td className="small">{p.openTodos.map((t) => <div key={t.kind}>{t.name} × {t.n}</div>)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <h3 style={{ marginTop: 14 }}>审批节点（按权限 + 数据范围找人）</h3>
              <table className="compact">
                <thead><tr><th>节点</th><th>现在</th><th>切换后</th><th>变化</th></tr></thead>
                <tbody>
                  {impact.approvals.map((a) => (
                    <tr key={a.perm} className={a.noApprover || a.gaps.length ? 'warn' : ''}>
                      <td className="small" style={{ whiteSpace: 'normal', maxWidth: 260 }}>{a.name}{a.scoped && <span className="badge" style={{ marginLeft: 4 }}>按父 ASIN</span>}</td>
                      <td className="small" style={{ whiteSpace: 'normal' }}>{a.holdersBefore.join('、') || '—'}</td>
                      <td className="small" style={{ whiteSpace: 'normal' }}>{a.holdersAfter.join('、') || <span className="error">无人</span>}</td>
                      <td className="small" style={{ whiteSpace: 'normal' }}>
                        {a.gaps.length > 0 && <div className="error">{a.gaps.join('、')} 找不到审批人</div>}
                        {a.changed.filter((c) => c.after.length).slice(0, 3).map((c) => <div key={c.parentAsin}>{c.parentAsin}：{c.before.join('、')} → {c.after.join('、')}</div>)}
                        {!a.gaps.length && !a.changed.length && <span className="muted">不变</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <h3 style={{ marginTop: 14 }}>报表汇总维度</h3>
              <table className="compact">
                <thead><tr><th>父 ASIN</th><th>现在汇总到</th><th>切换后汇总到</th></tr></thead>
                <tbody>
                  {impact.reports.map((r) => (
                    <tr key={r.parentAsin}>
                      <td>{r.parentAsin} <span className="muted small">{r.name}</span></td>
                      <td className="small">{r.before ? `${r.before.unit} → ${r.before.total ?? '—'}（${TREE_NAMES[r.before.tree]}）` : '—'}</td>
                      <td className="small">{r.after ? <b>{r.after.unit} → {r.after.total ?? '—'}（{TREE_NAMES[r.after.tree]}）</b> : <span className="error">断档</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="small muted">
                历史业绩默认按当时组织呈现；产品线沿用原事业部编码，切换后同比不需要重述。
                单元：新增 {impact.units.added.map((u) => u.name).join('、') || '无'}；撤销 {impact.units.removed.map((u) => u.name).join('、') || '无'}；
                改名 / 改挂 {impact.units.changed.map((c) => `${c.before.name} → ${c.after.name}`).join('、') || '无'}。
              </p>
              <p className="small muted">{impact.inflight.note}</p>
            </>
          )}

          {tab === 'units' && (
            <>
              <table className="compact">
                <thead><tr><th>编码</th><th>名称</th><th>上级</th><th>类型</th><th>所属树</th><th></th></tr></thead>
                <tbody>
                  {plan.units.map((u) => (
                    <tr key={u.code}>
                      <td><code>{u.code}</code></td><td>{u.name}</td><td className="small">{plan.units.find((x) => x.code === u.parentCode)?.name ?? '—'}</td>
                      <td className="small">{TYPE_NAMES[u.unitType] ?? u.unitType}</td><td className="small">{TREE_NAMES[u.tree] ?? u.tree}</td>
                      <td>{plan.canEdit && <><button onClick={() => setUnitForm(u)}>改</button> <button onClick={() => act(() => api(`/api/org/switch/plans/${plan.id}/units/${u.code}`, { method: 'DELETE' }), `已删除 ${u.name}`)}>删</button></>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {plan.canEdit && (
                <div className="form-row" style={{ gap: 6, marginTop: 8 }}>
                  {!unitForm && <button onClick={() => setUnitForm({ code: '', name: '', parentCode: 'ORG-ROOT', unitType: 'professional_center', tree: 'admin' })}>新增单元</button>}
                  {unitForm && (
                    <>
                      <input placeholder="编码" value={unitForm.code} onChange={(e) => setUnitForm({ ...unitForm, code: e.target.value.toUpperCase() })} style={{ width: 120 }} />
                      <input placeholder="名称" value={unitForm.name} onChange={(e) => setUnitForm({ ...unitForm, name: e.target.value })} />
                      <select value={unitForm.parentCode ?? ''} onChange={(e) => setUnitForm({ ...unitForm, parentCode: e.target.value || null })}>
                        <option value="">（无上级）</option>
                        {plan.units.filter((x) => x.code !== unitForm.code).map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}
                      </select>
                      <select value={unitForm.unitType} onChange={(e) => setUnitForm({ ...unitForm, unitType: e.target.value })}>{Object.entries(TYPE_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                      <select value={unitForm.tree} onChange={(e) => setUnitForm({ ...unitForm, tree: e.target.value })}>{Object.entries(TREE_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                      <button className="primary" onClick={() => act(async () => { await post(`/api/org/switch/plans/${plan.id}/units`, unitForm); setUnitForm(null); }, `已保存单元 ${unitForm.name}`)}>保存</button>
                      <button onClick={() => setUnitForm(null)}>取消</button>
                    </>
                  )}
                </div>
              )}
            </>
          )}

          {tab === 'map' && (
            <table className="compact">
              <thead><tr><th>员工</th><th>现岗位</th><th>现单元</th><th>新岗位</th><th>新单元（实线）</th><th>虚线单元</th><th>说明</th><th></th></tr></thead>
              <tbody>
                {plan.map.map((m) => {
                  const e = editOf(m);
                  const dirty = !!edits[m.empNo];
                  const pname = (c: string) => plan.positions.find((x) => x.code === c)?.name ?? c;
                  return (
                    <tr key={m.empNo}>
                      <td>{m.name} <span className="muted small">{m.empNo}</span></td>
                      <td className="small">{pname(m.fromPosition)}</td>
                      <td className="small">{plan.baseUnits.find((u) => u.code === m.fromUnit)?.name ?? m.fromUnit}</td>
                      <td>{plan.canEdit ? <select value={e.toPosition} onChange={(x) => setEdit(m, { toPosition: x.target.value })}>{plan.positions.map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}</select> : <span className="small">{pname(m.toPosition)}</span>}</td>
                      <td>{plan.canEdit ? <select value={e.toUnit} onChange={(x) => setEdit(m, { toUnit: x.target.value })}>{plan.units.map((u) => <option key={u.code} value={u.code}>{u.name}</option>)}</select> : <span className="small">{plan.units.find((u) => u.code === m.toUnit)?.name ?? m.toUnit}</span>}</td>
                      <td>{plan.canEdit ? <input value={e.secondary} placeholder="单元编码，逗号分隔" onChange={(x) => setEdit(m, { secondary: x.target.value })} style={{ width: 140 }} /> : <span className="small">{m.secondaryUnits.map((c) => plan.units.find((u) => u.code === c)?.name ?? c).join('、')}</span>}</td>
                      <td>{plan.canEdit ? <input value={e.note} onChange={(x) => setEdit(m, { note: x.target.value })} style={{ width: 160 }} /> : <span className="small muted">{m.note}</span>}</td>
                      <td>{dirty && <button className="primary" onClick={() => saveRow(m)}>保存</button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
}
