import { Link } from 'react-router-dom';
import { useAllApps, useSession } from '../lib/session';

/** 我的工作台：M1 展示平台建设进度与快捷入口；M5 起按岗位展示 KPI 卡片与待办（PRD v2.0 第 3.4、10 章）。 */
export function Home() {
  const { user, menu } = useSession();
  const apps = useAllApps();
  const tools = apps.filter((a) => a.kind === 'tool');
  const count = (s: string) => apps.filter((a) => a.status === s).length;

  return (
    <div>
      <h2>你好，{user?.displayName}</h2>
      <p className="muted">管理主线：战略意图 → 产品组合角色 → 资源额度 → 目标 → 职责执行 → 度量 → 绩效与激励 → 复盘</p>

      <div className="stats">
        <div className="stat"><b>{count('available')}</b>已上线应用</div>
        <div className="stat"><b>{count('mounted')}</b>已挂载工具</div>
        <div className="stat"><b>{count('planned')}</b>规划中应用</div>
        <div className="stat"><b>{menu.reduce((n, l) => n + l.domains.length, 0)}</b>业务与管理域</div>
      </div>

      <h3>方法论工具</h3>
      <div className="cards">
        {tools.map((t) => (
          <Link key={t.code} to={t.route} className="card">
            <b>{t.name}</b>
            <span>{t.domainName}</span>
            <p>{t.description}</p>
          </Link>
        ))}
      </div>

      <h3>建设进度（按层）</h3>
      <table>
        <thead>
          <tr><th>层</th><th>域</th><th>已上线 / 已挂载</th><th>规划中</th></tr>
        </thead>
        <tbody>
          {menu.flatMap((l) =>
            l.domains.map((d) => (
              <tr key={d.code}>
                <td>{l.layer}</td>
                <td>{d.name}</td>
                <td>{d.apps.filter((a) => a.status !== 'planned').map((a) => a.name).join('、') || '—'}</td>
                <td className="muted">{d.apps.filter((a) => a.status === 'planned').map((a) => `${a.name}（${a.phase}）`).join('、') || '—'}</td>
              </tr>
            )),
          )}
        </tbody>
      </table>
    </div>
  );
}
