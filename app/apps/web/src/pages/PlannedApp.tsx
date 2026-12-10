import { useParams } from 'react-router-dom';
import { useAllApps } from '../lib/session';

export function PlannedApp() {
  const { code } = useParams();
  const app = useAllApps().find((a) => a.code === code);
  if (!app) return <p>应用不存在。</p>;
  return (
    <div className="planned">
      <h2>{app.name}</h2>
      <p>{app.description}</p>
      <dl>
        <dt>所属</dt>
        <dd>{app.layer} · {app.domainName}</dd>
        <dt>计划阶段</dt>
        <dd>{app.phase}</dd>
      </dl>
      <p className="muted">该应用尚在规划中，范围与验收标准见 docs/prd/02_eComm_OS_PRD_v2.0.md。</p>
    </div>
  );
}
