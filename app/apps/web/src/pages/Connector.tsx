import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';

interface Account {
  id: number; shopCode: string; region: string; marketplaceIds: string[]; refreshTokenEnv: string; reports: string[]; active: boolean; tokenPresent: boolean;
  adsProfileId: string | null; adsRefreshTokenEnv: string | null; adsTokenPresent: boolean | null;
}
interface Profile { profileId: string; countryCode: string; currencyCode: string; marketplaceId: string; type: string; name: string }
interface Report { code: string; name: string; reportType: string; importer: string; mode: string; lookbackDays: number; everyDays?: number | null }
interface Job { id: number; shopCode: string; reportCode: string; status: string; dataStart: string | null; dataEnd: string | null; batchId: number | null; rows: number | null; attempts: number; nextAt: string; error: string | null; updatedAt: string; params?: { asin?: string; marketplaceId?: string; start?: string; end?: string; page?: number } | null }
interface Status { credentials: { clientId: boolean; clientSecret: boolean; adsClientId: boolean; adsClientSecret: boolean; enabled: boolean }; reports: Report[]; accounts: Account[]; jobs: Job[] }

const STATUS: Record<string, [string, string]> = {
  pending: ['待请求', 'pending'], requested: ['生成中', 'pending'], done: ['待下载', 'pending'], imported: ['已导入', 'active'], skipped: ['跳过', ''], failed: ['失败', 'rejected'],
};
const REGION: Record<string, string> = { na: '北美', eu: '欧洲', fe: '远东' };
const ok = (b: boolean) => (b ? <span className="badge active">已配置</span> : <span className="badge rejected">缺少</span>);
const day = (s: string | null) => (s ? s.slice(0, 10) : '—');

export function Connector() {
  const [st, setSt] = useState<Status | null>(null);
  const [msg, setMsg] = useState('');
  const [form, setForm] = useState({ shopCode: '', region: 'na', marketplaceIds: 'ATVPDKIKX0DER', refreshTokenEnv: '', reports: [] as string[], adsProfileId: '', adsRefreshTokenEnv: '' });
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const findProfiles = async () => {
    try {
      setProfiles(await api<Profile[]>('/api/connector/ads-profiles', { method: 'POST', body: JSON.stringify({ region: form.region, refreshTokenEnv: form.adsRefreshTokenEnv }) }));
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const load = () => api<Status>('/api/connector/status').then(setSt, (e) => setMsg((e as Error).message));
  useEffect(() => {
    load();
  }, []);
  const save = async () => {
    try {
      await api('/api/connector/accounts', { method: 'POST', body: JSON.stringify({ ...form, marketplaceIds: form.marketplaceIds.split(/[,，\s]+/).filter(Boolean) }) });
      setMsg(`已登记 ${form.shopCode}`);
      load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const run = async () => {
    try {
      const r = await api<{ planned?: number; processed?: number; busy?: boolean }>('/api/connector/run', { method: 'POST' });
      setMsg(r.busy ? '上一轮还在进行中' : `已排 ${r.planned ?? 0} 个新任务，推进 ${r.processed ?? 0} 个`);
      load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const retry = async (id: number) => {
    try {
      await api(`/api/connector/jobs/${id}/retry`, { method: 'POST' });
      load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const name = (c: string) => st?.reports.find((r) => r.code === c)?.name ?? c;
  return (
    <div>
      <h2>SP-API 连接器</h2>
      <p className="muted">
        自动从亚马逊 SP-API 拉取报告，交给<Link to="/platform/ingest">导入中心</Link>里的同一批导入器，结果与手动上传同格式文件一致（批次标签 = 店铺编码）。
        凭据只放在服务器环境变量：<code>SPAPI_CLIENT_ID</code>、<code>SPAPI_CLIENT_SECRET</code>，每个店铺的 refresh token 放在下面登记的变量名下；设 <code>SPAPI_ENABLED=1</code> 后每 15 分钟自动运行一轮。
        广告报告走 Amazon Ads API，另需广告应用的 <code>ADS_CLIENT_ID</code>、<code>ADS_CLIENT_SECRET</code>，店铺登记广告账户（profileId）与广告授权 refresh token 的变量名；不填则不拉广告报告。
      </p>
      {msg && <p className="notice">{msg}</p>}
      {st && (
        <>
          <div className="stats">
            <div className="stat">应用 Client ID<b>{ok(st.credentials.clientId)}</b></div>
            <div className="stat">应用 Client Secret<b>{ok(st.credentials.clientSecret)}</b></div>
            <div className="stat">广告应用 Client ID<b>{ok(st.credentials.adsClientId)}</b></div>
            <div className="stat">广告应用 Client Secret<b>{ok(st.credentials.adsClientSecret)}</b></div>
            <div className="stat">定时运行<b>{st.credentials.enabled ? '已开启' : '未开启'}</b><span className="small">关闭时可手动运行</span></div>
          </div>
          <h3>授权店铺</h3>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>店铺编码</th><th>区域</th><th>站点</th><th>refresh token 变量</th><th>广告账户</th><th>报告</th><th>状态</th></tr></thead>
              <tbody>
                {st.accounts.map((a) => (
                  <tr key={a.id}>
                    <td>{a.shopCode}</td><td>{REGION[a.region] ?? a.region}</td><td className="small">{a.marketplaceIds.join('、')}</td>
                    <td><code>{a.refreshTokenEnv}</code> {ok(a.tokenPresent)}</td>
                    <td className="small">{a.adsProfileId ? <>{a.adsProfileId} · <code>{a.adsRefreshTokenEnv}</code> {ok(!!a.adsTokenPresent)}</> : <span className="muted">未登记（不拉广告报告）</span>}</td>
                    <td className="small">{a.reports.length ? a.reports.map(name).join('、') : '全部'}</td><td>{a.active ? '启用' : '停用'}</td>
                  </tr>
                ))}
                {!st.accounts.length && <tr><td colSpan={7} className="muted">还没有登记店铺。开发者应用注册并对店铺授权后，在下面登记。</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="form-row">
            店铺编码 <input value={form.shopCode} onChange={(e) => setForm({ ...form, shopCode: e.target.value })} placeholder="玩具店-US" />
            区域 <select value={form.region} onChange={(e) => setForm({ ...form, region: e.target.value })}>{Object.entries(REGION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            站点 ID <input value={form.marketplaceIds} onChange={(e) => setForm({ ...form, marketplaceIds: e.target.value })} />
            token 变量名 <input value={form.refreshTokenEnv} onChange={(e) => setForm({ ...form, refreshTokenEnv: e.target.value.toUpperCase() })} placeholder="SPAPI_REFRESH_TOKEN_TOYS_US" />
            广告 token 变量名 <input value={form.adsRefreshTokenEnv} onChange={(e) => setForm({ ...form, adsRefreshTokenEnv: e.target.value.toUpperCase() })} placeholder="ADS_REFRESH_TOKEN_NA" />
            <button onClick={findProfiles} disabled={!form.adsRefreshTokenEnv}>查询广告账户</button>
            广告账户 profileId <input value={form.adsProfileId} onChange={(e) => setForm({ ...form, adsProfileId: e.target.value.trim() })} placeholder="不拉广告报告留空" />
            <button onClick={save}>登记 / 更新</button>
            <button onClick={run}>立即运行一轮</button>
          </div>
          {profiles && (
            <table className="compact">
              <thead><tr><th>profileId</th><th>国家</th><th>币种</th><th>站点</th><th>类型</th><th>名称</th><th></th></tr></thead>
              <tbody>
                {profiles.map((p) => (
                  <tr key={p.profileId}>
                    <td>{p.profileId}</td><td>{p.countryCode}</td><td>{p.currencyCode}</td><td className="small">{p.marketplaceId}</td><td>{p.type === 'seller' ? '卖家' : p.type === 'vendor' ? '供应商' : p.type}</td><td>{p.name}</td>
                    <td><button onClick={() => setForm({ ...form, adsProfileId: p.profileId })}>选用</button></td>
                  </tr>
                ))}
                {!profiles.length && <tr><td colSpan={7} className="muted">这个广告授权下没有广告账户。</td></tr>}
              </tbody>
            </table>
          )}
          <div className="form-row small">
            报告（不勾选 = 全部）：
            {st.reports.map((r) => (
              <label key={r.code}>
                <input type="checkbox" checked={form.reports.includes(r.code)} onChange={(e) => setForm({ ...form, reports: e.target.checked ? [...form.reports, r.code] : form.reports.filter((x) => x !== r.code) })} /> {r.name}
              </label>
            ))}
          </div>
          <h3>报告清单</h3>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>报告</th><th>reportType</th><th>导入器</th><th>方式</th></tr></thead>
              <tbody>
                {st.reports.map((r) => (
                  <tr key={r.code}><td>{r.name}</td><td className="small"><code>{r.reportType}</code></td><td className="small">{r.importer}</td><td className="small">{r.mode === 'list' ? `列出近 ${r.lookbackDays} 天已生成的报告` : r.mode === 'api' ? `每 ${r.everyDays ?? 7} 天按店铺子 ASIN × 站点查询` : r.mode === 'kiosk' ? '每天查询本月 1 日到昨天（月初 10 天内再查上月全月），同月整体替换' : r.mode === 'ads' ? `每天按广告账户请求近 ${r.lookbackDays} 天日报（归因回补，覆盖旧值）` : `每天请求近 ${r.lookbackDays} 天${r.code === 'orders' ? '，同一订单行覆盖旧状态' : ''}`}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3>最近任务</h3>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>#</th><th>店铺</th><th>报告</th><th>时间窗</th><th>状态</th><th className="num">导入行</th><th>批次</th><th>说明</th><th></th></tr></thead>
              <tbody>
                {st.jobs.map((j) => (
                  <tr key={j.id} className={j.status === 'failed' ? 'warn' : ''}>
                    <td>{j.id}</td><td>{j.shopCode}</td><td>{name(j.reportCode)}</td><td className="small">{j.params?.asin ? `${j.params.asin} · ${j.params.marketplaceId}` : j.params?.start ? `${j.params.start} ~ ${j.params.end}${(j.params.page ?? 1) > 1 ? `（第 ${j.params.page} 页）` : ''}` : j.dataStart ? `${day(j.dataStart)} ~ ${day(j.dataEnd)}` : day(j.dataEnd)}</td>
                    <td><span className={`badge ${STATUS[j.status]?.[1] ?? ''}`}>{STATUS[j.status]?.[0] ?? j.status}</span>{j.attempts > 0 && <span className="muted small"> 第 {j.attempts} 次</span>}</td>
                    <td className="num">{j.rows ?? ''}</td><td>{j.batchId ? `#${j.batchId}` : ''}</td><td className="small">{j.error ?? ''}</td>
                    <td>{(j.status === 'failed' || j.status === 'skipped') && <button onClick={() => retry(j.id)}>重试</button>}</td>
                  </tr>
                ))}
                {!st.jobs.length && <tr><td colSpan={9} className="muted">还没有任务。</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
