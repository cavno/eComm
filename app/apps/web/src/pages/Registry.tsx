import { useEffect, useState } from 'react';
import { api, AppEntry } from '../lib/api';

const KIND: Record<string, string> = { native: '平台原生', tool: '工具挂载', planned: '规划中' };

/** 应用注册表：模块清单在平台中的登记结果（PRD v2.0 第 3.3 节）。 */
export function Registry() {
  const [rows, setRows] = useState<AppEntry[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    api<AppEntry[]>('/api/platform/registry/apps').then(setRows, (e) => setError(e.message));
  }, []);
  if (error) return <p className="error">{error}</p>;
  return (
    <div>
      <h2>应用注册表</h2>
      <table>
        <thead>
          <tr><th>层</th><th>域</th><th>编码</th><th>名称</th><th>类型</th><th>权限点</th><th>阶段</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.code}>
              <td>{r.layer}</td><td>{r.domainName}</td><td><code>{r.code}</code></td><td>{r.name}</td>
              <td>{KIND[r.kind]}</td><td><code>{r.permission}</code></td><td>{r.phase}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
