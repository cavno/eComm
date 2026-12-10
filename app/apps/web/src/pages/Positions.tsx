import { useEffect, useState } from 'react';
import { api } from '../lib/api';

interface Position { code: string; name: string; family: string; grade: string; headcount: number; incentiveCode: string; dataScope: string; roles: string[]; duties: number }
interface Coverage { threshold: number; total: number; covered: number; rate: number; positions: { code: string; name: string; total: number; process: number; metric: number; covered: number; qualitativeOnly: number; rate: number; belowThreshold: boolean }[] }
interface Anchor { type: 'process' | 'metric' | 'qualitative'; ref: string | null; name: string; raci: string | null; frequency: string | null }
interface PositionDetail { code: string; name: string; duties: { seq: number; text: string; source: string; anchors: Anchor[] }[] }
interface Raci { process: string; name: string; parties: { position: string; positionName: string; raci: string }[] }

const SCOPE: Record<string, string> = { own: '本人负责', dept: '本部门及下级', all: '全部' };
const ANCHOR: Record<string, string> = { process: '流程', metric: '指标', qualitative: '定性' };
const pct = (n: number) => `${(n * 100).toFixed(0)}%`;

export function Positions() {
  const [positions, setPositions] = useState<Position[]>([]);
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [raci, setRaci] = useState<Raci[]>([]);
  const [selected, setSelected] = useState<string>('POS-02');
  const [detail, setDetail] = useState<PositionDetail | null>(null);
  const [tab, setTab] = useState<'coverage' | 'raci'>('coverage');
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([api<Position[]>('/api/org/positions'), api<Coverage>('/api/org/coverage'), api<Raci[]>('/api/org/raci')]).then(([p, c, r]) => {
      setPositions(p);
      setCoverage(c);
      setRaci(r);
    }, (e) => setError(e.message));
  }, []);
  useEffect(() => {
    if (selected) api<PositionDetail>(`/api/org/positions/${selected}`).then(setDetail, (e) => setError(e.message));
  }, [selected]);

  if (error) return <p className="error">{error}</p>;
  const cov = (code: string) => coverage?.positions.find((p) => p.code === code);
  const raciPositions = positions.filter((p) => raci.some((r) => r.parties.some((x) => x.position === p.code)));

  return (
    <div>
      <h2>岗位与职责</h2>
      {coverage && (
        <div className="stats">
          <div className="stat"><b>{positions.length}</b>岗位</div>
          <div className="stat"><b>{coverage.total}</b>职责条目</div>
          <div className={`stat ${coverage.rate < coverage.threshold ? 'warn' : ''}`}><b>{pct(coverage.rate)}</b>职责覆盖率（阈值 {pct(coverage.threshold)}）</div>
          <div className="stat"><b>{raci.length}</b>流程（自动 RACI）</div>
        </div>
      )}
      <p className="muted">职责可执行化（PRD v2.0 第 5 章）：每条职责落到流程节点、指标或定性评价。覆盖率 = 有流程或指标落点的职责 ÷ 职责总数；低于阈值的岗位请 HR 改写职责或补充落点。</p>

      <div className="tabs">
        <button className={tab === 'coverage' ? 'on' : ''} onClick={() => setTab('coverage')}>职责覆盖矩阵</button>
        <button className={tab === 'raci' ? 'on' : ''} onClick={() => setTab('raci')}>RACI</button>
      </div>

      {tab === 'coverage' && (
        <div className="split">
          <table className="clickable">
            <thead><tr><th>岗位</th><th>岗位族 / 职级</th><th>数据范围</th><th>权限包</th><th>激励方案</th><th>职责</th><th>流程</th><th>指标</th><th>仅定性</th><th>覆盖率</th></tr></thead>
            <tbody>
              {positions.map((p) => {
                const c = cov(p.code);
                return (
                  <tr key={p.code} className={selected === p.code ? 'selected' : ''} onClick={() => setSelected(p.code)}>
                    <td><b>{p.name}</b><br /><code>{p.code}</code></td>
                    <td>{p.family} / {p.grade}</td>
                    <td>{SCOPE[p.dataScope]}</td>
                    <td>{p.roles.join('、')}</td>
                    <td><code>{p.incentiveCode}</code></td>
                    <td>{c?.total}</td><td>{c?.process}</td><td>{c?.metric}</td><td>{c?.qualitativeOnly}</td>
                    <td className={c?.belowThreshold ? 'warn' : 'ok'}>{c ? pct(c.rate) : ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {detail && (
            <div className="panel">
              <h3>{detail.name} · 职责落点</h3>
              <ol>
                {detail.duties.map((d) => (
                  <li key={d.seq}>
                    <div>{d.text}{d.source !== '岗位职责原表' && <small className="muted">（{d.source}）</small>}</div>
                    <div className="anchors">
                      {d.anchors.map((a, i) => (
                        <span key={i} className={`anchor ${a.type}`} title={a.ref ?? ''}>
                          {ANCHOR[a.type]}{a.raci ? `·${a.raci}` : ''}：{a.name}{a.frequency ? `（${a.frequency}）` : ''}
                        </span>
                      ))}
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}

      {tab === 'raci' && (
        <table>
          <thead>
            <tr><th>流程节点</th>{raciPositions.map((p) => <th key={p.code}>{p.name}</th>)}</tr>
          </thead>
          <tbody>
            {raci.map((r) => (
              <tr key={r.process}>
                <td>{r.name.replace(/[（(][RACI][）)]/, '')}<br /><code>{r.process}</code></td>
                {raciPositions.map((p) => <td key={p.code} className="raci">{r.parties.filter((x) => x.position === p.code).map((x) => x.raci).join('/')}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
