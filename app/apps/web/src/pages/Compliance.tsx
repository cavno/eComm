import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { download, readBase64 } from '../lib/files';
import { useSession } from '../lib/session';

type St = 'ok' | 'expiring' | 'expired' | 'missing';
interface Req { marketplace: string; group: string[]; status: St; cert: { id: number; certType: string; certNo: string; expiresOn: string } | null; daysLeft: number | null }
interface MRow { sku: string; parentAsin: string; parentName: string; category: string | null; marketplaces: string[]; status: St; requirements: Req[]; notes: string[] }
interface Waiver { id: number; sku: string; action: string; reason: string; validUntil: string; status: string; requestedBy: string; requestedName: string; createdAt: string; decidedName: string | null; decisionNote: string | null }
interface Matrix { on: string; source: string; remindDays: number[]; rows: MRow[]; counts: Record<St, number>; statusNames: Record<St, string>; waivers: Waiver[] }
interface Cert { id: number; certType: string; certNo: string; lab: string | null; marketplaces: string[]; issuedOn: string | null; expiresOn: string; fileName: string | null; skus: string[]; revokedAt: string | null; revokedReason: string | null; createdBy: string }
interface Certs { certificates: Cert[]; requirements: { params: { requirements: Record<string, Record<string, string[][]>> }; source: string }; skus: { sku: string; parentName: string; category: string | null }[]; actions: Record<string, string> }
interface Gate { allowed: boolean; actionName: string; on: string; results: { sku: string; allowed: boolean; reasons: string[]; warnings: string[]; waiver: { id: number; validUntil: string; decidedName: string | null } | null }[] }

const BADGE: Record<St, string> = { ok: 'confirmed', expiring: 'submitted', expired: 'rejected', missing: 'rejected' };
const ACTION: Record<string, string> = { purchase: '采购', shipment: '发货', all: '采购与发货' };
const WST: Record<string, [string, string]> = { pending: ['待审批', 'submitted'], approved: ['已批准', 'confirmed'], rejected: ['已驳回', 'superseded'] };
const today = () => new Date().toISOString().slice(0, 10);

/** 认证档案与放行检查（PRD §8.4）：SKU × 必备认证矩阵、证书登记、到期提醒、放行检查与总经理特批。 */
export function Compliance() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const [qs] = useSearchParams();
  const focusSku = qs.get('sku');
  const focusWaiver = Number(qs.get('waiver')) || null;
  const [tab, setTab] = useState(focusWaiver ? 'waivers' : 'matrix');
  const [on, setOn] = useState(today());
  const [m, setM] = useState<Matrix | null>(null);
  const [c, setC] = useState<Certs | null>(null);
  const [ws, setWs] = useState<Waiver[]>([]);
  const [filter, setFilter] = useState<St | ''>('');
  const [msg, setMsg] = useState('');
  const [nf, setNf] = useState({ certType: '', certNo: '', lab: '', marketplaces: 'US', issuedOn: '', expiresOn: '', note: '' });
  const [nskus, setNskus] = useState<string[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [wf, setWf] = useState({ sku: '', action: 'shipment', reason: '', validUntil: '' });
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [rv, setRv] = useState<Record<number, string>>({});
  const [gf, setGf] = useState<{ skus: string[]; action: string }>({ skus: [], action: 'shipment' });
  const [gate, setGate] = useState<Gate | null>(null);
  const [log, setLog] = useState<{ id: number; action: string; ref: string | null; onDate: string; skus: string[]; blocked: string[]; waived: string[]; actorName: string; at: string }[]>([]);

  const load = () => {
    void api<Matrix>(`/api/compliance/matrix?on=${on}`).then(setM, (e) => setMsg((e as Error).message));
    void api<Certs>('/api/compliance/certificates?all=1').then(setC);
    void api<Waiver[]>('/api/compliance/waivers').then(setWs);
    void api<typeof log>('/api/compliance/gate/log').then(setLog);
  };
  useEffect(load, [on]);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg('');
    try {
      await fn();
      setMsg(ok);
      load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const post = <T,>(path: string, body: unknown) => api<T>(path, { method: 'POST', body: JSON.stringify(body) });
  const certTypes = c ? [...new Set(Object.values(c.requirements.params.requirements).flatMap((x) => Object.values(x).flat(2)))] : [];
  const rows = (m?.rows ?? []).filter((r) => !filter || r.status === filter);
  const toggle = (list: string[], s: string) => (list.includes(s) ? list.filter((x) => x !== s) : [...list, s]);
  const skuPicker = (list: string[], set: (x: string[]) => void) => (
    <div className="sku-picker small">
      {(c?.skus ?? []).map((s) => (
        <label key={s.sku} title={s.parentName}>
          <input type="checkbox" checked={list.includes(s.sku)} onChange={() => set(toggle(list, s.sku))} />
          {s.sku}
        </label>
      ))}
    </div>
  );

  return (
    <div>
      <h2>认证档案与放行检查</h2>
      <p className="muted">
        认证挂在 SKU 上；必备认证按 品类 × 站点 配置（{m?.source ?? '—'}，组内任一有效即满足，如 UL 或 ETL）。到期前 {m?.remindDays.join(' / ') ?? '60 / 30 / 7'} 天提醒采购与运营续证；
        <b>缺失或已过期的 SKU 在发货 / 采购审批时阻断</b>，可由总经理特批临时放行（限定动作与有效期，全程留痕）。
      </p>
      <div className="tabs">
        {[['matrix', 'SKU 认证状态'], ['certs', '认证档案'], ['waivers', `特批${ws.filter((w) => w.status === 'pending').length ? `（待审 ${ws.filter((w) => w.status === 'pending').length}）` : ''}`], ['gate', '放行检查']].map(([k, n]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{n}</button>
        ))}
      </div>
      {msg && <p className="notice">{msg}</p>}

      {tab === 'matrix' && m && (
        <>
          <div className="stats">
            {(['ok', 'expiring', 'expired', 'missing'] as St[]).map((s) => (
              <div key={s} className={`stat clickable-stat ${s !== 'ok' && m.counts[s] ? 'warn' : ''}`} onClick={() => setFilter(filter === s ? '' : s)} style={{ cursor: 'pointer', outline: filter === s ? '2px solid var(--accent)' : undefined }}>
                <span>{m.statusNames[s]}</span><b>{m.counts[s]}</b>
              </div>
            ))}
          </div>
          <div className="form-row">检查日期 <input type="date" value={on} onChange={(e) => setOn(e.target.value)} /> <span className="small muted">可选未来日期，预判届时的阻断情况</span></div>
          <table className="compact">
            <thead><tr><th>SKU</th><th>父 ASIN</th><th>品类 · 站点</th><th>必备认证</th><th>状态</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.sku} className={r.sku === focusSku ? 'selected' : r.status === 'expired' || r.status === 'missing' ? 'warn' : ''}>
                  <td>{r.sku}</td><td>{r.parentName} <span className="muted small">{r.parentAsin}</span></td><td>{r.category ?? '—'} · {r.marketplaces.join('/')}</td>
                  <td className="small">
                    {r.requirements.map((q, i) => (
                      <span key={i} className={`badge ${BADGE[q.status]}`} style={{ marginRight: 4 }} title={q.cert ? `${q.cert.certNo}，有效期至 ${q.cert.expiresOn}` : '缺失'}>
                        {q.marketplace} {q.cert?.certType ?? q.group.join('/')} {q.status === 'missing' ? '缺失' : q.status === 'expired' ? `已过期 ${q.cert!.expiresOn}` : q.status === 'expiring' ? `剩 ${q.daysLeft} 天` : `至 ${q.cert!.expiresOn}`}
                      </span>
                    ))}
                    {r.notes.map((n) => <div key={n} className="warn">{n}</div>)}
                  </td>
                  <td><span className={`badge ${BADGE[r.status]}`}>{m.statusNames[r.status]}</span>{m.waivers.some((w) => w.sku === r.sku && w.status === 'approved') && <span className="badge scheduled" style={{ marginLeft: 4 }}>有特批</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {tab === 'certs' && c && (
        <>
          {has('l2.compliance.manage') && (
            <div className="card detail-card">
              <b>登记认证</b>
              <div className="form-row">
                类型 <select value={nf.certType} onChange={(e) => setNf({ ...nf, certType: e.target.value })}><option value="">选择</option>{certTypes.map((t) => <option key={t}>{t}</option>)}</select>
                <input placeholder="证书编号" value={nf.certNo} onChange={(e) => setNf({ ...nf, certNo: e.target.value })} />
                <input placeholder="检测 / 认证机构" value={nf.lab} onChange={(e) => setNf({ ...nf, lab: e.target.value })} />
                站点 <input className="narrow" value={nf.marketplaces} onChange={(e) => setNf({ ...nf, marketplaces: e.target.value.toUpperCase() })} />
                签发 <input type="date" value={nf.issuedOn} onChange={(e) => setNf({ ...nf, issuedOn: e.target.value })} />
                有效期至 <input type="date" value={nf.expiresOn} onChange={(e) => setNf({ ...nf, expiresOn: e.target.value })} />
                <input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              </div>
              覆盖 SKU：{skuPicker(nskus, setNskus)}
              <div className="form-row">
                <button
                  className="primary"
                  onClick={() =>
                    void run(async () => {
                      const body: Record<string, unknown> = { ...nf, marketplaces: nf.marketplaces.split(/[,/ ]+/).filter(Boolean), skus: nskus, issuedOn: nf.issuedOn || undefined };
                      if (file) Object.assign(body, { fileName: file.name, mime: file.type, content: await readBase64(file) });
                      await post('/api/compliance/certificates', body);
                      setNskus([]);
                      setFile(null);
                    }, '已登记认证')
                  }
                >登记</button>
              </div>
            </div>
          )}
          <table className="compact">
            <thead><tr><th>类型</th><th>证书编号</th><th>机构</th><th>站点</th><th>覆盖 SKU</th><th>签发</th><th>有效期至</th><th>文件</th><th></th></tr></thead>
            <tbody>
              {c.certificates.map((x) => (
                <tr key={x.id} className={x.revokedAt ? 'muted' : x.skus.includes(focusSku ?? '') ? 'selected' : ''}>
                  <td>{x.certType}</td><td>{x.certNo}</td><td className="small">{x.lab ?? ''}</td><td>{x.marketplaces.join('/')}</td><td className="small">{x.skus.join('、')}</td>
                  <td>{x.issuedOn ?? ''}</td><td className={!x.revokedAt && x.expiresOn < today() ? 'warn' : ''}>{x.expiresOn}</td>
                  <td>{x.fileName && <a href="#" onClick={(e) => { e.preventDefault(); void download(`/api/compliance/certificates/${x.id}/file`, x.fileName!); }}>{x.fileName}</a>}</td>
                  <td>
                    {x.revokedAt ? <span className="small">已作废：{x.revokedReason}</span> : has('l2.compliance.manage') && (
                      <span className="form-row">
                        <input className="narrow" style={{ width: 120 }} placeholder="作废原因" value={rv[x.id] ?? ''} onChange={(e) => setRv({ ...rv, [x.id]: e.target.value })} />
                        <button onClick={() => void run(() => post(`/api/compliance/certificates/${x.id}/revoke`, { reason: rv[x.id] ?? '' }), '已作废')}>作废</button>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {tab === 'waivers' && (
        <>
          {has('l2.compliance.manage') && (
            <div className="card detail-card">
              <b>申请总经理特批</b> <span className="small muted">仅限认证缺失或已过期的 SKU；最长 90 天</span>
              <div className="form-row">
                SKU <select value={wf.sku} onChange={(e) => setWf({ ...wf, sku: e.target.value })}><option value="">选择</option>{(m?.rows ?? []).filter((r) => r.status === 'expired' || r.status === 'missing').map((r) => <option key={r.sku}>{r.sku}</option>)}</select>
                动作 <select value={wf.action} onChange={(e) => setWf({ ...wf, action: e.target.value })}>{Object.entries(ACTION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                有效期至 <input type="date" value={wf.validUntil} onChange={(e) => setWf({ ...wf, validUntil: e.target.value })} />
                <input className="wide" placeholder="理由：续证进度、风险控制措施" value={wf.reason} onChange={(e) => setWf({ ...wf, reason: e.target.value })} />
                <button className="primary" onClick={() => void run(() => post('/api/compliance/waivers', wf), '已提交特批申请，待总经理审批')}>提交</button>
              </div>
            </div>
          )}
          <table className="compact">
            <thead><tr><th>SKU</th><th>动作</th><th>有效期至</th><th>理由</th><th>申请人</th><th>状态</th><th>审批</th></tr></thead>
            <tbody>
              {ws.map((w) => (
                <tr key={w.id} className={w.id === focusWaiver ? 'selected' : ''}>
                  <td>{w.sku}</td><td>{ACTION[w.action]}</td><td>{w.validUntil}</td><td className="small">{w.reason}</td><td>{w.requestedName}</td>
                  <td><span className={`badge ${WST[w.status][1]}`}>{WST[w.status][0]}</span></td>
                  <td className="small">
                    {w.status === 'pending' && has('l2.compliance.waive') && w.requestedBy !== user?.id ? (
                      <span className="form-row">
                        <input placeholder="审批意见（必填）" value={notes[w.id] ?? ''} onChange={(e) => setNotes({ ...notes, [w.id]: e.target.value })} />
                        <button className="primary" onClick={() => void run(() => post(`/api/compliance/waivers/${w.id}/decide`, { approve: true, note: notes[w.id] }), '已批准特批')}>批准</button>
                        <button onClick={() => void run(() => post(`/api/compliance/waivers/${w.id}/decide`, { approve: false, note: notes[w.id] }), '已驳回')}>驳回</button>
                      </span>
                    ) : w.decidedName ? `${w.decidedName}：${w.decisionNote ?? ''}` : ''}
                  </td>
                </tr>
              ))}
              {!ws.length && <tr><td colSpan={7} className="muted">没有特批记录。</td></tr>}
            </tbody>
          </table>
        </>
      )}

      {tab === 'gate' && (
        <>
          <p className="small muted">计划、采购、发货模块在审批前调用同一检查（接口 POST /api/compliance/gate）；在这里可以手工预检。每次检查都会留痕。</p>
          {has('l2.compliance.manage') ? (
            <div className="card detail-card">
              <div className="form-row">动作 <select value={gf.action} onChange={(e) => setGf({ ...gf, action: e.target.value })}>{Object.entries(c?.actions ?? {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select> 检查日期 <input type="date" value={on} onChange={(e) => setOn(e.target.value)} /></div>
              {skuPicker(gf.skus, (x) => setGf({ ...gf, skus: x }))}
              <div className="form-row"><button className="primary gate-run" onClick={() => void run(async () => setGate(await post<Gate>('/api/compliance/gate', { ...gf, on, ref: '页面预检' })), '已完成放行检查')}>检查</button></div>
              {gate && (
                <>
                  <p><b className={gate.allowed ? 'ok' : 'warn'}>{gate.allowed ? '全部放行' : '存在阻断'}</b>（{gate.actionName}，{gate.on}）</p>
                  <table className="compact">
                    <tbody>
                      {gate.results.map((r) => (
                        <tr key={r.sku} className={r.allowed ? '' : 'warn'}>
                          <td>{r.sku}</td><td>{r.allowed ? (r.waiver ? `凭特批 #${r.waiver.id} 放行（至 ${r.waiver.validUntil}，${r.waiver.decidedName}）` : '放行') : '阻断'}</td>
                          <td className="small">{[...r.reasons, ...r.warnings].join('；')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </div>
          ) : <p className="muted">需要“登记 / 作废认证、申请特批、执行放行检查”权限。</p>}
          <h3>检查记录</h3>
          <table className="compact">
            <thead><tr><th>时间</th><th>动作</th><th>来源</th><th>检查日期</th><th>SKU</th><th>阻断</th><th>凭特批放行</th><th>操作人</th></tr></thead>
            <tbody>{log.map((l) => <tr key={l.id} className={l.blocked.length ? 'warn' : ''}><td className="small">{new Date(l.at).toLocaleString('zh-CN')}</td><td>{c?.actions[l.action] ?? l.action}</td><td>{l.ref ?? ''}</td><td>{l.onDate}</td><td className="small">{l.skus.join('、')}</td><td className="small">{l.blocked.join('、')}</td><td className="small">{l.waived.join('、')}</td><td>{l.actorName}</td></tr>)}</tbody>
          </table>
        </>
      )}
    </div>
  );
}
