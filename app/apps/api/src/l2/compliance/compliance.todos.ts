import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigRegistry } from '../../platform/config/config.registry';
import { DbService } from '../../platform/db/db.service';
import { TodoProvider, TodoRegistry } from '../../platform/todo/todo.registry';
import { CERT_REQUIREMENT, validateCertRequirement } from './compliance.config';
import { ComplianceService } from './compliance.service';

/** 认证待办：到期前 60 / 30 / 7 天（按配置）提醒续证、缺失与已过期须补齐；特批待总经理审批。 */
export function complianceTodos(db: DbService, svc: ComplianceService): TodoProvider[] {
  const issues = async () => {
    const today = await svc.today();
    const ev = await svc.evaluate(today);
    const tiers = [...ev.remindDays].sort((a, b) => a - b);
    const out: { sku: string; parentAsin: string; ref: string; title: string; detail: string; dueAt: string | null; createdAt: string }[] = [];
    for (const r of ev.rows) {
      for (const q of r.requirements) {
        if (q.status === 'ok') continue;
        const name = q.group.join(' 或 ');
        const ref = `cert:${r.sku}:${q.marketplace}:${name}`;
        if (q.status === 'missing') {
          out.push({ sku: r.sku, parentAsin: r.parentAsin, ref, title: `补齐认证：${r.sku} ${q.marketplace} ${name}`, detail: '缺少必备认证，发货 / 采购审批将被阻断', dueAt: null, createdAt: `${today}T00:00:00+08:00` });
        } else {
          const tier = tiers.find((t) => q.daysLeft! <= t);
          const expires = q.cert!.expiresOn;
          // 进入提醒窗口的那一天视为待办产生时间
          const start = new Date(Date.parse(expires) - (tier ?? 0) * 86_400_000).toISOString().slice(0, 10);
          out.push({
            sku: r.sku,
            parentAsin: r.parentAsin,
            ref,
            title: q.status === 'expired' ? `认证已过期：${r.sku} ${q.cert!.certType}（${expires}）` : `续证提醒：${r.sku} ${q.cert!.certType} 剩 ${q.daysLeft} 天`,
            detail: q.status === 'expired' ? '已阻断发货 / 采购审批；续证或申请总经理特批' : `证书 ${q.cert!.certNo} 将于 ${expires} 到期（${tier} 天提醒）`,
            dueAt: `${expires}T23:59:59+08:00`,
            createdAt: `${q.status === 'expired' ? expires : start}T00:00:00+08:00`,
          });
        }
      }
    }
    return out;
  };
  return [
    {
      kind: 'cert_renewal',
      name: '认证续证 / 补齐',
      module: 'l2.compliance',
      slaDays: 7,
      async mine(ctx) {
        if (!ctx.has('l2.compliance.manage')) return [];
        const scope = await svc.skuScope(ctx.user);
        return (await issues()).filter((i) => !scope || scope.has(i.sku)).map((i) => ({ ref: i.ref, title: i.title, detail: i.detail, route: `/compliance/certs?sku=${encodeURIComponent(i.sku)}`, createdAt: i.createdAt, dueAt: i.dueAt }));
      },
      async open() {
        return (await issues()).map((i) => ({ createdAt: i.createdAt, assigneeLabel: '采购 / 产品开发 / 运营（认证负责人）' }));
      },
    },
    {
      kind: 'cert_waiver',
      name: '认证特批审批',
      module: 'l2.compliance',
      slaDays: 2,
      async mine(ctx) {
        if (!ctx.has('l2.compliance.waive')) return [];
        const rows = await svc.waivers({ status: 'pending' });
        return rows
          .filter((w) => w.requestedBy !== ctx.user.id)
          .map((w) => ({ ref: `cert_waiver:${w.id}`, title: `审批认证特批：${w.sku}（${w.action === 'all' ? '采购与发货' : w.action === 'purchase' ? '采购' : '发货'}，至 ${w.validUntil}）`, detail: `${w.requestedName}：${w.reason}`, route: `/compliance/certs?waiver=${w.id}`, createdAt: w.createdAt }));
      },
      async open() {
        const rows = await db.query<{ createdAt: Date }>(`SELECT created_at AS "createdAt" FROM l2_compliance.waivers WHERE status = 'pending'`);
        return rows.map((r) => ({ createdAt: r.createdAt, assigneeLabel: '总经理（特批）' }));
      },
      completed: (since) => db.query(`SELECT created_at AS "startedAt", decided_at AS "endedAt" FROM l2_compliance.waivers WHERE decided_at >= $1`, [since]),
    },
  ];
}

@Injectable()
export class ComplianceSetup implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly todos: TodoRegistry,
    private readonly svc: ComplianceService,
    private readonly configTypes: ConfigRegistry,
  ) {}
  onModuleInit() {
    this.configTypes.register({
      code: CERT_REQUIREMENT,
      name: '必备认证',
      module: 'l2.compliance',
      description: '品类 × 站点的必备认证（组内任一有效即满足）与到期提醒天数；缺失或过期的 SKU 在发货 / 采购审批时阻断',
      lockByPeriod: false,
      validate: validateCertRequirement,
    });
    this.todos.register(...complianceTodos(this.db, this.svc));
  }
}
