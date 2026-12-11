import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { qp, qpId } from '../lib/deeplink';
import { useSession } from '../lib/session';

type ObjType = 'parent_asin' | 'listing' | 'spu' | 'sku';
interface Fix { objectType: ObjType; objectKey: string; field: string; suggested?: string | null; action?: 'create' | 'update' }
interface Issue { key: string; title: string; detail?: string; parentAsin?: string | null; fix?: Fix; impact?: number; pendingRequest: number | null }
interface Check { code: string; name: string; severity: 'error' | 'warn'; module: string; description: string; error: string | null; issues: Issue[] }
interface Quality { checks: Check[]; summary: { checks: number; issues: number; errors: number; warnings: number; pending: number } }
interface Req {
  id: number; objectType: ObjType; objectName: string; objectKey: string; action: string; changes: Record<string, { from: string | null; to: string | null }>; labels: Record<string, string>;
  reason: string; status: string; requestedName: string; requestedBy: string | null; requestedAt: string; decidedName: string | null; decidedAt: string | null; decisionNote: string | null; canDecide: boolean;
}
type Fields = Record<ObjType, Record<string, { label: string; required: boolean; ref: string | null; values: string[] | null }>>;
interface Listing { shop: string; msku: string; asin: string; parentAsin: string | null; sku: string | null; name: string | null }
interface Tree {
  spus: { code: string; name: string; category: string | null; productLine: string | null; parentAsin: string | null; skus: { sku: string; name: string | null; status: string; listings: Listing[] }[] }[];
  unmappedSkus: { sku: string; listings: Listing[] }[];
  orphanListings: Listing[];
}
interface Log { id: number; requestId: number | null; objectType: ObjType; objectKey: string; field: string; oldValue: string | null; newValue: string | null; changedBy: string; changedAt: string }

const ST: Record<string, [string, string]> = { pending: ['待审批', 'submitted'], approved: ['已批准', 'confirmed'], rejected: ['已驳回', 'rejected'], cancelled: ['已撤回', 'draft'] };
const OBJ: Record<string, string> = { parent_asin: '父 ASIN', listing: 'Listing', spu: 'SPU', sku: 'SKU', shop: '店铺' };
const MOD: Record<string, string> = { 'platform.mdm': '主数据', 'l2.sales': '销售明细', 'l2.ads': '广告日报' };

/** 产品主数据治理：质量检查（平台 + 业务模块登记）→ 发起修正 → 按数据范围审批 → 写入并留字段级日志；产品树（SPU → SKU → Listing）。 */
export function ProductGovernance() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const [tab, setTab] = useState(qp('tab') ?? 'quality');
  const [q, setQ] = useState<Quality | null>(null);
  const [reqs, setReqs] = useState<Req[]>([]);
  const [fields, setFields] = useState<Fields | null>(null);
  const [tree, setTree] = useState<Tree | null>(null);
  const [log, setLog] = useState<Log[]>([]);
  const [form, setForm] = useState<{ objectType: ObjType; objectKey: string; action: 'create' | 'update'; changes: Record<string, string>; reason: string; issueCode?: string } | null>(null);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [msg, setMsg] = useState('');
  const focusCheck = qp('check');
  const focusReq = qpId('request');

  const load = () => {
    void api<Quality>('/api/mdm/governance/quality').then(setQ, (e) => setMsg((e as Error).message));
    void api<Req[]>('/api/mdm/governance/requests').then(setReqs);
    void api<Tree>('/api/mdm/governance/tree').then(setTree);
    void api<Log[]>('/api/mdm/governance/log').then(setLog);
  };
  useEffect(() => {
    load();
    void api<Fields>('/api/mdm/governance/fields').then(setFields);
  }, []);

  const startFix = (c: Check, i: Issue) => {
    if (!i.fix) return;
    setForm({ objectType: i.fix.objectType, objectKey: i.fix.objectKey, action: i.fix.action ?? 'update', changes: { [i.fix.field]: i.fix.suggested ?? '' }, reason: '', issueCode: c.code });
  };
  const submit = async () => {
    if (!form) return;
    setMsg('');
    try {
      const r = await api<Req>('/api/mdm/governance/requests', { method: 'POST', body: JSON.stringify(form) });
      setMsg(`已提交变更申请 #${r.id}，等待数据范围覆盖 ${r.objectName} 的审批人审批`);
      setForm(null);
      load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const decide = async (r: Req, approve: boolean) => {
    setMsg('');
    try {
      await api(`/api/mdm/governance/requests/${r.id}/decide`, { method: 'POST', body: JSON.stringify({ approve, note: notes[r.id] }) });
      setMsg(approve ? `#${r.id} 已批准并写入主数据` : `#${r.id} 已驳回`);
      load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const cancel = async (r: Req) => {
    try {
      await api(`/api/mdm/governance/requests/${r.id}/cancel`, { method: 'POST', body: '{}' });
      load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const pending = reqs.filter((r) => r.status === 'pending');

  return (
    <div>
      <h2>产品主数据治理</h2>
      <p className="muted">
        主数据不直接改：质量检查发现的问题（平台自身的检查 + 销售明细、广告日报等模块登记的引用检查）一键发起变更申请，由数据范围覆盖受影响父 ASIN 的运营经理 / 计划审批（申请人不能审批自己的），
        批准后写入并留字段级变更日志。产品树按 品类 → 产品线 → SPU → SKU → Listing 组织；父 ASIN 与 Listing 来自店铺同步，SPU / SKU 可经申请新建。责任归属在<Link to="/mdm/products">产品与责任归属</Link>维护。
      </p>
      <div className="tabs">
        {[['quality', `质量检查${q ? `（${q.summary.issues}）` : ''}`], ['requests', `变更申请${pending.length ? `（${pending.length} 待审）` : ''}`], ['tree', '产品树'], ['log', '变更日志']].map(([k, n]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{n}</button>
        ))}
      </div>
      {msg && <p className="notice">{msg}</p>}

      {form && fields && (
        <div className="card detail-card">
          <b>{form.action === 'create' ? '新建' : '修改'} {OBJ[form.objectType]} <code>{form.objectKey}</code></b>
          <div className="form-grid">
            {Object.entries(fields[form.objectType]).map(([f, s]) => (
              <label key={f}>
                {s.label}{s.required && form.action === 'create' ? ' *' : ''}
                {s.values ? (
                  <select value={form.changes[f] ?? ''} onChange={(e) => setForm({ ...form, changes: { ...form.changes, [f]: e.target.value } })}>
                    <option value="">（不改）</option>{s.values.map((v) => <option key={v} value={v}>{v}</option>)}
                  </select>
                ) : (
                  <input value={form.changes[f] ?? ''} placeholder={f in form.changes ? '' : '（不改）'} onChange={(e) => setForm({ ...form, changes: { ...form.changes, [f]: e.target.value } })} />
                )}
              </label>
            ))}
          </div>
          <div className="form-row">
            <input className="wide" placeholder="变更原因（必填）" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
            <button className="primary" onClick={() => void submit()}>提交申请</button>
            <button onClick={() => setForm(null)}>取消</button>
          </div>
          <p className="small muted">只提交填写了的字段；空着的字段保持不变。</p>
        </div>
      )}

      {tab === 'quality' && q && (
        <>
          <div className="stats">
            <div className="stat"><span>检查项</span><b>{q.summary.checks}</b></div>
            <div className={`stat ${q.summary.errors ? 'warn' : ''}`}><span>必须修（影响口径 / 核算）</span><b>{q.summary.errors}</b></div>
            <div className="stat"><span>建议修</span><b>{q.summary.warnings}</b></div>
            <div className="stat"><span>已有待审批申请</span><b>{q.summary.pending}</b></div>
          </div>
          <table className="compact">
            <thead><tr><th>检查</th><th>来源</th><th>问题</th><th></th></tr></thead>
            <tbody>
              {q.checks.map((c) => (
                <tr key={c.code} className={c.code === focusCheck ? 'selected' : ''}>
                  <td style={{ width: 340, whiteSpace: 'normal' }}>
                    <span className={`badge ${c.issues.length ? (c.severity === 'error' ? 'rejected' : 'submitted') : 'confirmed'}`}>{c.issues.length ? (c.severity === 'error' ? '必须修' : '建议修') : '通过'}</span> <b>{c.name}</b>
                    <div className="small muted">{c.description}</div>
                  </td>
                  <td className="small">{MOD[c.module] ?? c.module}</td>
                  <td colSpan={2} style={{ whiteSpace: 'normal' }}>
                    {c.error && <span className="error small">{c.error}</span>}
                    {!c.issues.length && !c.error && <span className="small muted">没有问题</span>}
                    {c.issues.map((i) => (
                      <div key={i.key} className="small" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '2px 0' }}>
                        <span style={{ flex: 1, minWidth: 0 }}>{i.title}{i.detail && <span className="muted"> · {i.detail}</span>}</span>
                        <span style={{ whiteSpace: 'nowrap' }}>
                          {i.pendingRequest ? <a onClick={() => setTab('requests')} style={{ cursor: 'pointer' }}>申请 #{i.pendingRequest} 待审批</a>
                            : i.fix && has('platform.mdm.propose') ? <button onClick={() => startFix(c, i)}>发起修正{i.fix.suggested ? `（建议 ${i.fix.suggested}）` : ''}</button> : null}
                        </span>
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {tab === 'requests' && (
        <table className="compact">
          <thead><tr><th>#</th><th>对象</th><th>变更</th><th>原因</th><th>申请</th><th>状态</th><th>审批</th></tr></thead>
          <tbody>
            {reqs.map((r) => (
              <tr key={r.id} className={r.id === focusReq ? 'selected' : r.status === 'pending' ? 'warn' : ''}>
                <td>{r.id}</td>
                <td className="small">{r.action === 'create' ? '新建 ' : ''}{r.objectName} <code>{r.objectKey}</code></td>
                <td className="small">{Object.entries(r.changes).map(([f, x]) => <div key={f}>{r.labels[f] ?? f}：<span className="muted">{x.from ?? '空'}</span> → <b>{x.to ?? '空'}</b></div>)}</td>
                <td className="small" style={{ whiteSpace: 'normal', minWidth: 160 }}>{r.reason}</td>
                <td className="small">{r.requestedName}<div className="muted">{new Date(r.requestedAt).toLocaleDateString('zh-CN')}</div></td>
                <td><span className={`badge ${ST[r.status]?.[1]}`}>{ST[r.status]?.[0]}</span>{r.decidedName && <div className="small muted">{r.decidedName}{r.decisionNote ? ` · ${r.decisionNote}` : ''}</div>}</td>
                <td>
                  {r.canDecide && (
                    <div className="form-row">
                      <input placeholder="意见（驳回必填）" value={notes[r.id] ?? ''} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
                      <button className="primary" onClick={() => void decide(r, true)}>批准</button>
                      <button onClick={() => void decide(r, false)}>驳回</button>
                    </div>
                  )}
                  {r.status === 'pending' && r.requestedBy === user?.id && <button onClick={() => void cancel(r)}>撤回</button>}
                </td>
              </tr>
            ))}
            {!reqs.length && <tr><td colSpan={7} className="muted">还没有变更申请。</td></tr>}
          </tbody>
        </table>
      )}

      {tab === 'tree' && tree && (
        <>
          {has('platform.mdm.propose') && <div className="form-row"><button onClick={() => setForm({ objectType: 'spu', objectKey: '', action: 'create', changes: { name: '' }, reason: '' })}>新建 SPU</button>
            {form?.objectType === 'spu' && form.action === 'create' && <input placeholder="SPU 编码" value={form.objectKey} onChange={(e) => setForm({ ...form, objectKey: e.target.value })} />}</div>}
          <table className="compact">
            <thead><tr><th>品类 · 产品线</th><th>SPU</th><th>父 ASIN</th><th>SKU</th><th>Listing（店铺 · MSKU · ASIN）</th></tr></thead>
            <tbody>
              {tree.spus.flatMap((s) =>
                (s.skus.length ? s.skus : [null]).map((k, i) => (
                  <tr key={`${s.code}-${k?.sku ?? 'none'}`}>
                    {i === 0 && <td rowSpan={Math.max(1, s.skus.length)} className="small">{s.category ?? '—'} · {s.productLine ?? '—'}</td>}
                    {i === 0 && <td rowSpan={Math.max(1, s.skus.length)}><code>{s.code}</code> {s.name}</td>}
                    {i === 0 && <td rowSpan={Math.max(1, s.skus.length)} className="small"><code>{s.parentAsin ?? '—'}</code></td>}
                    <td className="small">{k ? <><code>{k.sku}</code> {k.status === 'retired' && <span className="badge draft">停用</span>}</> : <span className="muted">没有 SKU</span>}</td>
                    <td className="small">{k?.listings.map((l) => <div key={l.shop + l.msku}>{l.shop} · {l.msku} · {l.asin}{!l.parentAsin && <span className="warn"> 未挂父体</span>}</div>)}</td>
                  </tr>
                )),
              )}
              {tree.unmappedSkus.map((u) => (
                <tr key={u.sku} className="warn">
                  <td className="small" colSpan={3}>未映射 SPU</td>
                  <td className="small"><code>{u.sku}</code></td>
                  <td className="small">{u.listings.map((l) => <div key={l.shop + l.msku}>{l.shop} · {l.msku} · {l.asin}{!l.parentAsin && <span className="warn"> 未挂父体</span>}</div>)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {tab === 'log' && (
        <table className="compact">
          <thead><tr><th>时间</th><th>对象</th><th>字段</th><th>原值</th><th>新值</th><th>申请 / 批准</th></tr></thead>
          <tbody>
            {log.map((l) => (
              <tr key={l.id}>
                <td className="small">{new Date(l.changedAt).toLocaleString('zh-CN')}</td>
                <td className="small">{OBJ[l.objectType]} <code>{l.objectKey}</code></td>
                <td className="small">{fields?.[l.objectType]?.[l.field]?.label ?? l.field}</td>
                <td className="small muted">{l.oldValue ?? '空'}</td>
                <td className="small"><b>{l.newValue ?? '空'}</b></td>
                <td className="small">{l.changedBy}{l.requestId && <span className="muted"> · 申请 #{l.requestId}</span>}</td>
              </tr>
            ))}
            {!log.length && <tr><td colSpan={6} className="muted">还没有变更记录。</td></tr>}
          </tbody>
        </table>
      )}
    </div>
  );
}
