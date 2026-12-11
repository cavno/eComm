import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { api } from '../lib/api';
import { useSession } from '../lib/session';

const STATUS_DOT: Record<string, string> = { available: 'dot-ok', mounted: 'dot-tool', planned: 'dot-plan' };

export function Layout() {
  const { user, menu, logout } = useSession();
  const loc = useLocation();
  const [todo, setTodo] = useState<{ total: number; overdue: number } | null>(null);
  const canTodo = !!user && (user.permissions.includes('*') || user.permissions.includes('platform.todo.view'));
  // 切换页面时刷新待办数（办理完成后回到其他页面即更新）
  useEffect(() => {
    if (canTodo) void api<{ total: number; overdue: number }>('/api/todos/count').then(setTodo, () => setTodo(null));
  }, [canTodo, loc.pathname]);
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          eComm OS<span>经营管理一体化平台</span>
        </div>
        <nav>
          {menu.map((layer) => (
            <section key={layer.layer} className="layer">
              <h4>
                {layer.layer} · {layer.name}
              </h4>
              {layer.domains.map((d) => (
                <details key={d.code} open={layer.layer !== 'L2'}>
                  <summary title={d.description}>{d.name}</summary>
                  {d.apps.map((a) => (
                    <NavLink key={a.code} to={a.route} end className={({ isActive }) => (isActive ? 'active' : '')} title={a.description}>
                      <i className={STATUS_DOT[a.status]} />
                      {a.name}
                      {a.status === 'planned' && <small>{a.phase}</small>}
                    </NavLink>
                  ))}
                </details>
              ))}
            </section>
          ))}
        </nav>
        <div className="legend">
          <span><i className="dot-ok" />已上线</span>
          <span><i className="dot-tool" />工具已挂载</span>
          <span><i className="dot-plan" />规划中</span>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <div className="context">
            {/* 全局上下文（店铺 / 站点 / 时间区间）将在 M2 主数据上线后启用 */}
            <span className="chip">全部店铺</span>
            <span className="chip">全部站点</span>
            <span className="chip">本月</span>
          </div>
          <div className="user">
            {todo && (
              <Link to="/todos" className={`todo-badge ${todo.overdue ? 'overdue' : ''}`} title={todo.overdue ? `其中 ${todo.overdue} 项逾期` : '我的待办'}>
                待办 <b>{todo.total}</b>
              </Link>
            )}
            {user?.displayName}（{user?.roles.join('、')}）
            <button onClick={() => void logout()}>退出</button>
          </div>
        </header>
        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
