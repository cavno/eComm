import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useSession } from '../lib/session';

interface Item { kind: string; ref: string; title: string; detail?: string; route: string; createdAt: string | null; dueAt: string | null; overdue: boolean; ageDays: number | null; module: string; kindName: string }
interface Mine { total: number; overdue: number; byKind: { kind: string; name: string; module: string; count: number; overdue: number }[]; items: Item[]; errors: string[] }
interface KindStat { kind: string; name: string; module: string; slaDays: number; open: number; avgAgeDays: number | null; maxAgeDays: number | null; overdue: number; completed90: number; avgCycleDays: number | null }
interface Stats { kinds: KindStat[]; byAssignee: { assignee: string; open: number; avgAgeDays: number | null; maxAgeDays: number | null; overdue: number }[] }

const MODULE: Record<string, string> = {
  'platform.config': '配置治理', 'platform.mdm': '产品主数据', 'platform.org': '组织与岗位', 'platform.ticket': '任务与工单', 'l2.compliance': '合规与认证', 'l2.ads': '广告', 'l2.lifecycle': '运营生命周期', 'l2.forecast': '计划与预测', 'l2.keywords': '流量与关键词', 'l2.marketing': '站外营销', 'l2.finance': '财务', 'platform.rules': '规则引擎', 'l3.planning': '经营计划', 'l3.strategy': '战略与组合', 'l3.incentive': '提成激励', 'l3.performance': '绩效考核', 'l3.review': '经营复盘',
};
const fmtDay = (s: string | null) => (s ? new Date(s).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const days = (x: number | null) => (x == null ? '—' : `${x} 天`);

/** 待办中心：各模块按单据状态派生的“我的待办”，逾期置顶；管理视角看各类待办的阻塞时长。 */
export function Todos() {
  const { user } = useSession();
  const has = (p: string) => !!user && (user.permissions.includes('*') || user.permissions.includes(p));
  const [tab, setTab] = useState<'mine' | 'stats'>('mine');
  const [kind, setKind] = useState('');
  const [d, setD] = useState<Mine | null>(null);
  const [s, setS] = useState<Stats | null>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    if (tab === 'mine') void api<Mine>('/api/todos').then(setD, (e) => setMsg((e as Error).message));
    else void api<Stats>('/api/todos/stats').then(setS, (e) => setMsg((e as Error).message));
  }, [tab]);
  const items = (d?.items ?? []).filter((i) => !kind || i.kind === kind);
  return (
    <div>
      <h2>待办中心</h2>
      <p className="muted">待办由各模块按单据状态自动派发（配置审批、目标确认、提成确认与发放、绩效自评与评分、组合评审、复盘行动项等），办理后自动消失；职责分离的单据不会派给经办人本人。</p>
      {has('platform.todo.stats') && (
        <div className="tabs">
          <button className={tab === 'mine' ? 'on' : ''} onClick={() => setTab('mine')}>我的待办</button>
          <button className={tab === 'stats' ? 'on' : ''} onClick={() => setTab('stats')}>阻塞时长统计</button>
        </div>
      )}
      {msg && <p className="notice">{msg}</p>}
      {tab === 'mine' && d && (
        <>
          <div className="stats">
            <div className="stat"><span>待办</span><b>{d.total}</b></div>
            <div className={`stat ${d.overdue ? 'warn' : ''}`}><span>逾期</span><b>{d.overdue}</b></div>
          </div>
          <div className="form-row">
            <div className="tabs">
              <button className={!kind ? 'on' : ''} onClick={() => setKind('')}>全部 {d.total}</button>
              {d.byKind.map((k) => (
                <button key={k.kind} className={kind === k.kind ? 'on' : ''} onClick={() => setKind(k.kind)}>
                  {k.name} {k.count}{k.overdue ? `（逾期 ${k.overdue}）` : ''}
                </button>
              ))}
            </div>
          </div>
          <table className="compact">
            <thead><tr><th>待办</th><th>类型</th><th>模块</th><th>产生时间</th><th>截止</th><th></th></tr></thead>
            <tbody>
              {items.map((i) => (
                <tr key={`${i.kind}|${i.ref}`} className={i.overdue ? 'warn' : ''}>
                  <td><Link to={i.route}>{i.title}</Link>{i.detail && <div className="small muted">{i.detail}</div>}</td>
                  <td>{i.kindName}</td>
                  <td className="small">{MODULE[i.module] ?? i.module}</td>
                  <td className="small">{fmtDay(i.createdAt)}</td>
                  <td className="small">{fmtDay(i.dueAt)}{i.overdue ? ' 逾期' : ''}</td>
                  <td><Link to={i.route}>去办理</Link></td>
                </tr>
              ))}
              {!items.length && <tr><td colSpan={6} className="muted">没有待办。</td></tr>}
            </tbody>
          </table>
          {d.errors.length > 0 && <p className="small warn">部分待办类型读取失败：{d.errors.join('；')}</p>}
        </>
      )}
      {tab === 'stats' && s && (
        <>
          <h3>按待办类型</h3>
          <p className="small muted">未办结：当前在途待办的已等待天数；办结周期：近 90 天已办结待办从产生到办结的平均天数。时限未由单据给出时按类型默认时限判断逾期。</p>
          <table className="compact">
            <thead><tr><th>待办类型</th><th>模块</th><th className="num">时限</th><th className="num">在途</th><th className="num">平均已等待</th><th className="num">最长已等待</th><th className="num">逾期</th><th className="num">近 90 天办结</th><th className="num">平均办结周期</th></tr></thead>
            <tbody>
              {s.kinds.map((k) => (
                <tr key={k.kind} className={k.overdue ? 'warn' : ''}>
                  <td>{k.name}</td><td className="small">{MODULE[k.module] ?? k.module}</td><td className="num">{k.slaDays} 天</td><td className="num">{k.open}</td>
                  <td className="num">{days(k.avgAgeDays)}</td><td className="num">{days(k.maxAgeDays)}</td><td className={`num ${k.overdue ? 'warn' : ''}`}>{k.overdue}</td>
                  <td className="num">{k.completed90}</td><td className="num">{days(k.avgCycleDays)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>按承办人（岗位 / 角色）</h3>
          <table className="compact">
            <thead><tr><th>承办人</th><th className="num">在途</th><th className="num">平均已等待</th><th className="num">最长已等待</th><th className="num">逾期</th></tr></thead>
            <tbody>
              {s.byAssignee.map((a) => (
                <tr key={a.assignee} className={a.overdue ? 'warn' : ''}><td>{a.assignee}</td><td className="num">{a.open}</td><td className="num">{days(a.avgAgeDays)}</td><td className="num">{days(a.maxAgeDays)}</td><td className={`num ${a.overdue ? 'warn' : ''}`}>{a.overdue}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
