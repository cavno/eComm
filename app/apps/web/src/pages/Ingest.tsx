import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useSession } from '../lib/session';

interface ImporterInfo { code: string; name: string; module: string; description: string; expectedHeaders: string[]; requiredHeaders: string[]; labelMeaning: string }
interface Mode { code: string; description: string }
interface Issues {
  unknown: string[]; missing: string[]; badDate: { line: number; raw: string }[]; badNumber: { line: number; column: string; raw: string }[];
  fileDuplicates: number; merged: number; warnings: string[];
}
interface Preview {
  label: string; fatal: string | null; rows: number; periods: string[]; scopes: string[]; issues: Issues;
  compare: { duplicates: number; isolateWouldDeactivate: number; sameFileBatches: number[] } | null;
  columns: string[]; sample: unknown[][];
}
interface Batch {
  id: number; importer: string; fileName: string; label: string; mode: string; status: string; periods: string[];
  stats: { rows?: number; inserted?: number; skipped?: number; replaced?: number; deactivated?: number }; warnings: string[] | null;
  createdAt: string; createdBy: string | null; rolledBackAt: string | null;
}

const MODE_NAMES: Record<string, string> = { merge: '合并', replace: '覆盖', isolate: '隔离' };

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

export function Ingest() {
  const { user } = useSession();
  const canImport = !!user && (user.permissions.includes('*') || user.permissions.includes('platform.ingest.import'));
  const [importers, setImporters] = useState<ImporterInfo[]>([]);
  const [modes, setModes] = useState<Mode[]>([]);
  const [importer, setImporter] = useState('sales_detail');
  const [mode, setMode] = useState('merge');
  const [label, setLabel] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const loadBatches = () => api<Batch[]>('/api/ingest/batches').then(setBatches, (e) => setMsg(e.message));
  useEffect(() => {
    void api<{ importers: ImporterInfo[]; modes: Mode[] }>('/api/ingest/importers').then((r) => {
      setImporters(r.importers);
      setModes(r.modes);
    }, (e) => setMsg(e.message));
    void loadBatches();
  }, []);

  const current = importers.find((i) => i.code === importer);
  const body = async () => ({ importer, fileName: file!.name, content: await readBase64(file!), label, mode });

  const doPreview = async () => {
    if (!file) return;
    setBusy(true);
    setMsg('');
    try {
      setPreview(await api<Preview>('/api/ingest/preview', { method: 'POST', body: JSON.stringify(await body()) }));
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const doCommit = async () => {
    setBusy(true);
    try {
      const r = await api<{ batchId: number; inserted: number; skipped: number; replaced: number; deactivated: number }>('/api/ingest/batches', {
        method: 'POST',
        body: JSON.stringify(await body()),
      });
      setMsg(`已导入批次 #${r.batchId}：新增 ${r.inserted} 行，跳过 ${r.skipped} 行，覆盖 ${r.replaced} 行，隔离停用 ${r.deactivated} 行`);
      setPreview(null);
      void loadBatches();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const doRollback = async (b: Batch) => {
    if (!window.confirm(`回滚批次 #${b.id}（${b.fileName}）？本批次的行将停用，被它替代的旧行将恢复。`)) return;
    try {
      const r = await api<{ deactivated: number; restored: number }>(`/api/ingest/batches/${b.id}/rollback`, { method: 'POST' });
      setMsg(`批次 #${b.id} 已回滚：停用 ${r.deactivated} 行，恢复 ${r.restored} 行`);
      void loadBatches();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const issues = preview?.issues;
  return (
    <div>
      <h2>数据导入与批次台账</h2>
      <p className="muted">
        导入中心只负责解析、去重与批次管理；数据归属于各业务模块（销售明细属于 L2 销售事实，年度目标属于 L3 经营计划）。
        每次导入生成一个批次，可对比、可回滚。行指纹采用 64 位 FNV-1a。
      </p>
      {canImport && (
        <div className="panel ingest-form">
          <div className="form-row wide">
            <label>数据类型
              <select value={importer} onChange={(e) => { setImporter(e.target.value); setPreview(null); }}>
                {importers.map((i) => <option key={i.code} value={i.code}>{i.name}</option>)}
              </select>
            </label>
            <label>导入方式
              <select value={mode} onChange={(e) => setMode(e.target.value)}>
                {modes.map((m) => <option key={m.code} value={m.code}>{MODE_NAMES[m.code] ?? m.code}</option>)}
              </select>
            </label>
            <label>{importer === 'annual_target' ? '规划版本' : '批次备注'}
              <input value={label} placeholder="默认取文件名" onChange={(e) => setLabel(e.target.value)} />
            </label>
            <label>文件（.csv / .xlsx）
              <input type="file" accept=".csv,.txt,.tsv,.xlsx,.json,.jsonl,.xml" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setPreview(null); }} />
            </label>
            <button disabled={!file || busy} onClick={doPreview}>预检</button>
            <button className="primary" disabled={!preview || !!preview.fatal || busy} onClick={doCommit}>确认导入</button>
          </div>
          <p className="muted small">{modes.find((m) => m.code === mode)?.description}</p>
          {current && (
            <p className="muted small">
              {current.description}。必填列：{current.requiredHeaders.join('、')}；
              {current.code === 'annual_target' ? current.labelMeaning : '表头允许全半角括号、空格、别名（如“其他收入”“负责人”）和带尾注的列名'}。
            </p>
          )}
        </div>
      )}
      {msg && <p className="notice">{msg}</p>}
      {preview && (
        <div className="panel">
          <h3>预检结果 · {preview.label}</h3>
          {preview.fatal ? (
            <p className="error">{preview.fatal}</p>
          ) : (
            <>
              <div className="stats">
                <div className="stat"><b>{preview.rows}</b>有效行</div>
                <div className="stat"><b>{preview.periods.join('、') || '—'}</b>涉及月份</div>
                <div className={`stat ${preview.compare?.duplicates ? 'warn' : ''}`}><b>{preview.compare?.duplicates ?? 0}</b>与现有数据重复</div>
                <div className="stat"><b>{issues?.fileDuplicates ?? 0}</b>文件内重复</div>
                {mode === 'isolate' && <div className="stat warn"><b>{preview.compare?.isolateWouldDeactivate ?? 0}</b>隔离将停用</div>}
              </div>
              {!!preview.compare?.sameFileBatches.length && (
                <p className="warn">同一文件、同一批次标签已导入过（批次 {preview.compare.sameFileBatches.map((b) => `#${b}`).join('、')}）</p>
              )}
            </>
          )}
          {issues && (
            <ul className="issues">
              {issues.warnings.map((w) => <li key={w} className="warn">{w}</li>)}
              {!!issues.unknown.length && <li>未识别的列（忽略）：{issues.unknown.join('、')}</li>}
              {!!issues.missing.length && <li>未提供的列（按 0 / 空处理）：{issues.missing.join('、')}</li>}
              {!!issues.badDate.length && <li className="warn">日期无法解析 {issues.badDate.length} 行（已跳过）：{issues.badDate.slice(0, 5).map((d) => `第 ${d.line} 行“${d.raw}”`).join('；')}</li>}
            </ul>
          )}
          {!!preview.sample.length && (
            <div className="scroll-x">
              <table className="compact">
                <thead><tr>{preview.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
                <tbody>{preview.sample.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j}>{String(v)}</td>)}</tr>)}</tbody>
              </table>
            </div>
          )}
        </div>
      )}
      <h3>批次台账</h3>
      <table className="ledger">
        <thead><tr><th>批次</th><th>类型</th><th>文件</th><th>备注 / 版本</th><th>方式</th><th>月份</th><th>新增</th><th>跳过</th><th>覆盖</th><th>隔离停用</th><th>导入人 · 时间</th><th>状态</th><th /></tr></thead>
        <tbody>
          {batches.map((b) => (
            <tr key={b.id} className={b.status === 'rolled_back' ? 'dim' : ''}>
              <td>#{b.id}</td>
              <td>{importers.find((i) => i.code === b.importer)?.name ?? b.importer}</td>
              <td>{b.fileName}</td>
              <td>{b.label}</td>
              <td>{MODE_NAMES[b.mode] ?? b.mode}</td>
              <td>{b.periods.join('、')}</td>
              <td>{b.stats.inserted ?? 0}</td>
              <td>{b.stats.skipped ?? 0}</td>
              <td>{b.stats.replaced ?? 0}</td>
              <td>{b.stats.deactivated ?? 0}</td>
              <td>{b.createdBy ?? '系统'} · {b.createdAt.slice(0, 16).replace('T', ' ')}</td>
              <td>{b.status === 'active' ? <span className="ok">生效</span> : `已回滚 ${b.rolledBackAt?.slice(0, 10) ?? ''}`}</td>
              <td>{canImport && b.status === 'active' && <button onClick={() => doRollback(b)}>回滚</button>}</td>
            </tr>
          ))}
          {!batches.length && <tr><td colSpan={13} className="muted">尚无导入批次</td></tr>}
        </tbody>
      </table>
    </div>
  );
}
