import { useParams } from 'react-router-dom';
import { useAllApps } from '../lib/session';

/** 迁移三步法第 ① 步：原 HTML 工具原样挂载，统一登录与权限（由服务端 /toolfiles 校验）。 */
export function ToolFrame() {
  const { code } = useParams();
  const app = useAllApps().find((a) => a.code === code && a.kind === 'tool');
  if (!app) return <p>工具不存在或无权限。</p>;
  return (
    <div className="tool">
      <div className="tool-bar">
        <b>{app.name}</b>
        <span className="muted">{app.domainName} · {app.description}</span>
        <a href={`/toolfiles/${app.code}/`} target="_blank" rel="noreferrer">新窗口打开</a>
      </div>
      <iframe key={app.code} title={app.name} src={`/toolfiles/${app.code}/`} />
    </div>
  );
}
