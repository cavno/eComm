import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service';
import { DbService } from '../../db/db.service';
import { AuthUser, hasPermission } from '../../identity/permissions';
import { OrgService } from '../../org/org.service';
import { MdmService } from '../mdm.service';
import { MdmQualityRegistry, QualityCheck, QualityIssue } from '../quality.registry';

type ObjectType = 'parent_asin' | 'listing' | 'spu' | 'sku';
const YM_RE = /^\d{4}-\d{2}$/;
export const OBJECT_NAMES: Record<ObjectType, string> = { parent_asin: '父 ASIN', listing: 'Listing', spu: 'SPU', sku: 'SKU' };

/** 可经变更申请修改的字段（白名单）；ref = 取值必须是已存在的对象。 */
const FIELDS: Record<ObjectType, Record<string, { label: string; ref?: 'parent_asin' | 'spu' | 'shop' | 'unit'; required?: boolean; pattern?: RegExp; values?: string[] }>> = {
  parent_asin: {
    name: { label: '父体名称', required: true },
    category: { label: '品类', required: true },
    bu_unit: { label: '所属事业部', ref: 'unit', required: true },
    shop_code: { label: '店铺', ref: 'shop' },
    launch_month: { label: '上架月份', pattern: YM_RE },
  },
  listing: {
    parent_asin: { label: '父 ASIN', ref: 'parent_asin', required: true },
    sku: { label: 'SKU', required: true },
    name: { label: '品名' },
  },
  spu: {
    name: { label: 'SPU 名称', required: true },
    category: { label: '品类' },
    product_line: { label: '产品线' },
    parent_asin: { label: '父 ASIN', ref: 'parent_asin' },
  },
  sku: {
    spu_code: { label: 'SPU', ref: 'spu', required: true },
    name: { label: 'SKU 名称' },
    status: { label: '状态', values: ['active', 'retired'] },
  },
};
const TABLE: Record<ObjectType, { table: string; where: (key: string) => [string, unknown[]] }> = {
  parent_asin: { table: 'platform_mdm.parent_asins', where: (k) => ['asin = $1', [k]] },
  listing: { table: 'platform_mdm.listings', where: (k) => ['shop_code = $1 AND msku = $2', k.split('|')] },
  spu: { table: 'platform_mdm.spus', where: (k) => ['code = $1', [k]] },
  sku: { table: 'platform_mdm.skus', where: (k) => ['sku = $1', [k]] },
};

interface RequestRow {
  id: number;
  objectType: ObjectType;
  objectKey: string;
  action: 'create' | 'update';
  changes: Record<string, { from: string | null; to: string | null }>;
  reason: string;
  issueCode: string | null;
  parents: string[];
  status: string;
  requestedBy: string | null;
  requestedName: string;
  requestedAt: string;
  decidedName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
}
const REQ_SELECT = `SELECT id::int, object_type AS "objectType", object_key AS "objectKey", action, changes, reason, issue_code AS "issueCode", parents, status,
  requested_by AS "requestedBy", requested_name AS "requestedName", requested_at AS "requestedAt", decided_name AS "decidedName", decided_at AS "decidedAt", decision_note AS "decisionNote"
  FROM platform_mdm.change_requests`;

/**
 * 产品主数据治理：SPU / SKU 映射；质量检查（平台自身 + 业务模块登记）；变更申请 → 审批（按数据范围，申请人不能审批）→ 写入并留字段级变更日志。
 * 主数据不允许直接改：所有修改都走变更申请，保证口径变化可追溯。
 */
@Injectable()
export class GovernanceService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly mdm: MdmService,
    private readonly org: OrgService,
    private readonly registry: MdmQualityRegistry,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    const db = this.db;
    const q = <T extends Record<string, unknown>>(sql: string, args: unknown[] = []) => db.query<T>(sql, args);
    const checks: QualityCheck[] = [
      {
        code: 'listing_no_parent',
        name: 'Listing 未挂父 ASIN',
        severity: 'error',
        module: 'platform.mdm',
        description: '没有父 ASIN 的 Listing 不进入任何父 ASIN 的业绩、广告与预测汇总',
        async run() {
          const rows = await q<{ shop: string; msku: string; asin: string; name: string | null; sku: string | null }>(
            `SELECT shop_code AS shop, msku, asin, name, sku FROM platform_mdm.listings WHERE parent_asin IS NULL OR parent_asin = '' ORDER BY shop_code, msku`,
          );
          // 建议：同 SKU 的其他 Listing 所挂父体，或同 SKU 映射 SPU 的父体
          return Promise.all(
            rows.map(async (r) => {
              const [s] = await q<{ p: string }>(
                `SELECT coalesce((SELECT l.parent_asin FROM platform_mdm.listings l WHERE l.sku = $1 AND l.parent_asin IS NOT NULL AND l.parent_asin <> '' LIMIT 1),
                                 (SELECT sp.parent_asin FROM platform_mdm.skus k JOIN platform_mdm.spus sp ON sp.code = k.spu_code WHERE k.sku = $1),
                                 (SELECT p.asin FROM platform_mdm.parent_asins p WHERE $2 <> '' AND $2 LIKE p.name || '%' AND (p.shop_code IS NULL OR p.shop_code = $3)
                                   ORDER BY length(p.name) DESC LIMIT 1)) AS p`,
                [r.sku ?? '', r.name ?? '', r.shop],
              );
              return {
                key: `${r.shop}|${r.msku}`,
                title: `${r.shop} · ${r.msku}（${r.asin}）没有父 ASIN`,
                parentAsin: null,
                object: { type: 'listing' as const, key: `${r.shop}|${r.msku}` },
                fix: { objectType: 'listing' as const, objectKey: `${r.shop}|${r.msku}`, field: 'parent_asin', suggested: s?.p ?? null },
                detail: s?.p ? `${r.name ?? ''}（按同 SKU / 品名前缀建议 ${s.p}）` : r.name ?? undefined,
              };
            }),
          );
        },
      },
      {
        code: 'listing_no_sku',
        name: 'Listing 未填 SKU',
        severity: 'warn',
        module: 'platform.mdm',
        description: '没有 SKU 的 Listing 无法关联认证档案、采购与库存',
        async run() {
          const rows = await q<{ shop: string; msku: string; parent: string | null }>(
            `SELECT shop_code AS shop, msku, parent_asin AS parent FROM platform_mdm.listings WHERE sku IS NULL OR sku = '' ORDER BY 1, 2`,
          );
          return rows.map((r) => ({ key: `${r.shop}|${r.msku}`, title: `${r.shop} · ${r.msku} 没有 SKU`, parentAsin: r.parent, object: { type: 'listing' as const, key: `${r.shop}|${r.msku}` }, fix: { objectType: 'listing' as const, objectKey: `${r.shop}|${r.msku}`, field: 'sku', suggested: r.msku } }));
        },
      },
      {
        code: 'sku_parent_conflict',
        name: '同一 SKU 挂在不同父 ASIN 下',
        severity: 'error',
        module: 'platform.mdm',
        description: '同一库存单元归到两个父体，会造成业绩与库存重复或错配',
        async run() {
          const rows = await q<{ sku: string; parents: string[] }>(
            `SELECT sku, array_agg(DISTINCT parent_asin ORDER BY parent_asin) AS parents FROM platform_mdm.listings
              WHERE sku IS NOT NULL AND sku <> '' AND parent_asin IS NOT NULL AND parent_asin <> '' GROUP BY sku HAVING count(DISTINCT parent_asin) > 1`,
          );
          return rows.map((r) => ({ key: r.sku, title: `SKU ${r.sku} 同时挂在 ${r.parents.join('、')}`, parentAsin: r.parents[0], object: { type: 'sku' as const, key: r.sku } }));
        },
      },
      {
        code: 'sku_no_spu',
        name: 'SKU 未映射 SPU',
        severity: 'warn',
        module: 'platform.mdm',
        description: 'SKU → SPU 是产品树（品类 → 产品线 → SPU → SKU）的基础，未映射的 SKU 不进入款级分析',
        async run() {
          const rows = await q<{ sku: string; parent: string | null; name: string | null; known: boolean }>(
            `SELECT x.sku, min(l.parent_asin) AS parent, min(l.name) AS name, (k.sku IS NOT NULL) AS known
               FROM (SELECT DISTINCT sku FROM platform_mdm.listings WHERE sku IS NOT NULL AND sku <> '') x
               JOIN platform_mdm.listings l ON l.sku = x.sku
               LEFT JOIN platform_mdm.skus k ON k.sku = x.sku
              WHERE k.spu_code IS NULL GROUP BY x.sku, k.sku ORDER BY x.sku`,
          );
          return Promise.all(
            rows.map(async (r) => {
              const [s] = await q<{ code: string }>(
                `SELECT code FROM platform_mdm.spus WHERE ($1::text IS NOT NULL AND parent_asin = $1) OR ($1::text IS NULL AND $2 <> '' AND $2 LIKE name || '%') ORDER BY length(name) DESC, code LIMIT 1`,
                [r.parent, r.name ?? ''],
              );
              return {
                key: r.sku,
                title: `SKU ${r.sku}${r.name ? `（${r.name}）` : ''} 未映射 SPU`,
                parentAsin: r.parent,
                object: { type: 'sku' as const, key: r.sku },
                fix: { objectType: 'sku' as const, objectKey: r.sku, field: 'spu_code', suggested: s?.code ?? null, action: r.known ? ('update' as const) : ('create' as const) },
              };
            }),
          );
        },
      },
      {
        code: 'parent_incomplete',
        name: '父 ASIN 缺品类 / 事业部 / 上架月份',
        severity: 'error',
        module: 'platform.mdm',
        description: '品类决定必备认证与规则包，事业部决定业绩汇总与数据范围，上架月份决定生命周期判定',
        async run() {
          const rows = await q<{ asin: string; name: string; category: string | null; bu: string | null; launch: string | null }>(
            `SELECT asin, name, category, bu_unit AS bu, launch_month AS launch FROM platform_mdm.parent_asins
              WHERE coalesce(category, '') = '' OR coalesce(bu_unit, '') = '' OR coalesce(launch_month, '') = '' ORDER BY asin`,
          );
          return rows.flatMap((r) =>
            (
              [
                ['category', !r.category, '品类'],
                ['bu_unit', !r.bu, '所属事业部'],
                ['launch_month', !r.launch, '上架月份'],
              ] as [string, boolean, string][]
            )
              .filter(([, miss]) => miss)
              .map(([f, , label]) => ({ key: `${r.asin}:${f}`, title: `${r.name}（${r.asin}）缺${label}`, parentAsin: r.asin, object: { type: 'parent_asin' as const, key: r.asin }, fix: { objectType: 'parent_asin' as const, objectKey: r.asin, field: f } })),
          );
        },
      },
      {
        code: 'parent_no_owner',
        name: '父 ASIN 当前没有主运营或比例不为 100%',
        severity: 'error',
        module: 'platform.mdm',
        description: '主运营比例合计不为 100% 时业绩归属会漏算或重复',
        async run() {
          const rows = await q<{ asin: string; name: string; total: number }>(
            `SELECT p.asin, p.name, coalesce((SELECT sum(o.ratio) FROM platform_mdm.ownerships o WHERE o.object_type = 'parent_asin' AND o.object_id = p.asin AND o.role_code = '主运营'
                        AND o.valid_from <= current_date AND (o.valid_to IS NULL OR o.valid_to >= current_date)), 0)::float8 AS total
               FROM platform_mdm.parent_asins p ORDER BY p.asin`,
          );
          return rows
            .filter((r) => Math.abs(r.total - 1) > 1e-6)
            .map((r) => ({ key: r.asin, title: `${r.name}（${r.asin}）主运营比例合计 ${(r.total * 100).toFixed(0)}%`, detail: '在「产品与责任归属」维护或交接', parentAsin: r.asin, object: { type: 'parent_asin' as const, key: r.asin } }));
        },
      },
    ];
    this.registry.register(...checks);
  }

  // ───────── 质量检查 ─────────

  /** 运行全部检查；issue 带上待审批的变更申请（如有）。数据范围外的父 ASIN 问题不返回。 */
  async quality(user: AuthUser, opts: { todo?: boolean } = {}) {
    const visible = await this.visibleParents(user);
    const pending = await this.db.query<{ id: number; objectType: string; objectKey: string; changes: Record<string, unknown> }>(
      `SELECT id::int, object_type AS "objectType", object_key AS "objectKey", changes FROM platform_mdm.change_requests WHERE status = 'pending'`,
    );
    const out = [];
    for (const c of this.registry.list()) {
      let issues: QualityIssue[] = [];
      let error: string | null = null;
      try {
        issues = await c.run();
      } catch (e) {
        error = (e as Error).message;
      }
      // 不涉及父 ASIN 的全局问题：查看时人人可见；派待办时只派给数据范围为全部的人
      issues = issues.filter((i) => !visible || (i.parentAsin ? visible.has(i.parentAsin) : !opts.todo));
      out.push({
        code: c.code,
        name: c.name,
        severity: c.severity,
        module: c.module,
        description: c.description,
        error,
        issues: issues
          .sort((a, b) => (b.impact ?? 0) - (a.impact ?? 0))
          .map((i) => ({
            ...i,
            pendingRequest: i.fix ? pending.find((r) => r.objectType === i.fix!.objectType && r.objectKey === i.fix!.objectKey && i.fix!.field in r.changes)?.id ?? null : null,
          })),
      });
    }
    const all = out.flatMap((c) => c.issues.map((i) => ({ ...i, severity: c.severity })));
    return {
      checks: out,
      summary: {
        checks: out.length,
        issues: all.length,
        errors: all.filter((i) => i.severity === 'error').length,
        warnings: all.filter((i) => i.severity === 'warn').length,
        pending: all.filter((i) => i.pendingRequest).length,
      },
    };
  }

  private async visibleParents(user: AuthUser): Promise<Set<string> | null> {
    if (hasPermission(user.permissions, 'platform.mdm.view_all')) return null;
    const scope = await this.mdm.scopeFor(user);
    if (scope.all) return null;
    return new Set((await this.mdm.parentAsins(user)).map((p) => p.asin));
  }

  // ───────── 产品树 ─────────

  /** 产品树：品类 → 产品线 → SPU → SKU → Listing（含未映射）。 */
  async tree(user: AuthUser) {
    const visible = await this.visibleParents(user);
    const spus = await this.db.query<{ code: string; name: string; category: string | null; productLine: string | null; parentAsin: string | null }>(
      `SELECT code, name, category, product_line AS "productLine", parent_asin AS "parentAsin" FROM platform_mdm.spus ORDER BY category, product_line, code`,
    );
    const skus = await this.db.query<{ sku: string; spuCode: string | null; name: string | null; status: string }>(
      `SELECT sku, spu_code AS "spuCode", name, status FROM platform_mdm.skus ORDER BY sku`,
    );
    const listings = await this.db.query<{ shop: string; msku: string; asin: string; parentAsin: string | null; sku: string | null; name: string | null }>(
      `SELECT shop_code AS shop, msku, asin, parent_asin AS "parentAsin", sku, name FROM platform_mdm.listings ORDER BY shop_code, msku`,
    );
    const inScope = (p: string | null) => !visible || (p != null && visible.has(p));
    return {
      spus: spus.filter((s) => inScope(s.parentAsin)).map((s) => ({
        ...s,
        skus: skus.filter((k) => k.spuCode === s.code).map((k) => ({ ...k, listings: listings.filter((l) => l.sku === k.sku) })),
      })),
      unmappedSkus: [...new Set(listings.filter((l) => l.sku && !skus.some((k) => k.sku === l.sku && k.spuCode)).map((l) => l.sku!))]
        .map((sku) => ({ sku, listings: listings.filter((l) => l.sku === sku) }))
        .filter((x) => x.listings.some((l) => inScope(l.parentAsin))),
      orphanListings: listings.filter((l) => !l.parentAsin),
    };
  }

  // ───────── 变更申请 ─────────

  private async current(type: ObjectType, key: string): Promise<Record<string, string | null> | null> {
    const t = TABLE[type];
    const [w, args] = t.where(key);
    const [row] = await this.db.query<Record<string, string | null>>(`SELECT * FROM ${t.table} WHERE ${w}`, args);
    return row ?? null;
  }

  /** 字段取值校验；返回规范化后的值。 */
  private async checkValue(type: ObjectType, field: string, raw: unknown): Promise<string | null> {
    const spec = FIELDS[type][field];
    if (!spec) throw new BadRequestException(`${OBJECT_NAMES[type]} 的字段 ${field} 不可修改（可改：${Object.keys(FIELDS[type]).join('、')}）`);
    const v = raw == null ? '' : String(raw).trim();
    if (!v) {
      if (spec.required) throw new BadRequestException(`${spec.label}不能为空`);
      return null;
    }
    if (spec.pattern && !spec.pattern.test(v)) throw new BadRequestException(`${spec.label}格式不正确`);
    if (spec.values && !spec.values.includes(v)) throw new BadRequestException(`${spec.label}应为 ${spec.values.join(' / ')}`);
    if (spec.ref === 'parent_asin' && !(await this.db.query(`SELECT 1 FROM platform_mdm.parent_asins WHERE asin = $1`, [v])).length) throw new BadRequestException(`父 ASIN ${v} 不存在`);
    if (spec.ref === 'spu' && !(await this.db.query(`SELECT 1 FROM platform_mdm.spus WHERE code = $1`, [v])).length) throw new BadRequestException(`SPU ${v} 不存在`);
    if (spec.ref === 'shop' && !(await this.db.query(`SELECT 1 FROM platform_mdm.shops WHERE code = $1`, [v])).length) throw new BadRequestException(`店铺 ${v} 不存在`);
    if (spec.ref === 'unit' && !((await this.org.units()) as { code: string }[]).some((u) => u.code === v)) throw new BadRequestException(`组织单元 ${v} 不存在`);
    return v;
  }

  /** 变更影响的父 ASIN：对象当前所属 + 变更后所属。 */
  private async affectedParents(type: ObjectType, key: string, cur: Record<string, string | null> | null, changes: Record<string, { to: string | null }>) {
    const set = new Set<string>();
    const add = (x: string | null | undefined) => x && set.add(x);
    if (type === 'parent_asin') add(key);
    if (type === 'listing' || type === 'spu') {
      add(cur?.parent_asin);
      add(changes.parent_asin?.to);
    }
    if (type === 'sku') {
      for (const r of await this.db.query<{ p: string }>(`SELECT DISTINCT parent_asin AS p FROM platform_mdm.listings WHERE sku = $1 AND parent_asin IS NOT NULL`, [key])) add(r.p);
      const spu = changes.spu_code?.to ?? cur?.spu_code;
      if (spu) add((await this.db.query<{ p: string | null }>(`SELECT parent_asin AS p FROM platform_mdm.spus WHERE code = $1`, [spu]))[0]?.p);
    }
    return [...set].sort();
  }

  async propose(user: AuthUser, b: { objectType?: string; objectKey?: string; action?: string; changes?: Record<string, unknown>; reason?: string; issueCode?: string }) {
    const type = b.objectType as ObjectType;
    if (!FIELDS[type]) throw new BadRequestException(`对象类型应为 ${Object.keys(FIELDS).join(' / ')}`);
    const key = String(b.objectKey ?? '').trim();
    if (!key) throw new BadRequestException('请指定对象');
    const action = b.action === 'create' ? 'create' : 'update';
    if (action === 'create' && type !== 'spu' && type !== 'sku') throw new BadRequestException('只有 SPU / SKU 可以经变更申请新建，父 ASIN 与 Listing 来自店铺同步');
    const reason = b.reason?.trim();
    if (!reason) throw new BadRequestException('请填写变更原因');
    const cur = await this.current(type, key);
    if (action === 'update' && !cur) throw new NotFoundException(`${OBJECT_NAMES[type]} ${key} 不存在`);
    if (action === 'create' && cur) throw new BadRequestException(`${OBJECT_NAMES[type]} ${key} 已存在`);
    const entries = Object.entries(b.changes ?? {});
    if (!entries.length) throw new BadRequestException('没有要修改的字段');
    const changes: Record<string, { from: string | null; to: string | null }> = {};
    for (const [f, v] of entries) {
      const to = await this.checkValue(type, f, v);
      const from = cur?.[f] == null || cur[f] === '' ? null : String(cur[f]);
      if (from !== to) changes[f] = { from, to };
    }
    if (action === 'create') for (const [f, s] of Object.entries(FIELDS[type])) if (s.required && !changes[f]?.to) throw new BadRequestException(`新建${OBJECT_NAMES[type]}需要${s.label}`);
    if (!Object.keys(changes).length) throw new BadRequestException('新值与现值相同');
    const dup = await this.db.query<{ id: number }>(
      `SELECT id::int FROM platform_mdm.change_requests WHERE status = 'pending' AND object_type = $1 AND object_key = $2 AND changes ?| $3`,
      [type, key, Object.keys(changes)],
    );
    if (dup.length) throw new BadRequestException(`该对象的同一字段已有待审批的变更申请 #${dup[0].id}`);
    const parents = await this.affectedParents(type, key, cur, changes);
    const [row] = await this.db.query<{ id: number }>(
      `INSERT INTO platform_mdm.change_requests(object_type, object_key, action, changes, reason, issue_code, parents, requested_by, requested_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id::int`,
      [type, key, action, JSON.stringify(changes), reason, b.issueCode ?? null, parents, user.id, user.displayName],
    );
    await this.audit.record({ action: 'mdm.change.propose', actorId: user.id, actorName: user.displayName, objectType: type, objectId: key, detail: { requestId: row.id, changes } });
    return this.request(user, row.id);
  }

  async requests(user: AuthUser, q: { status?: string } = {}) {
    const rows = await this.db.query<RequestRow>(`${REQ_SELECT} WHERE ($1::text IS NULL OR status = $1) ORDER BY id DESC LIMIT 200`, [q.status || null]);
    const out = [];
    for (const r of rows) out.push({ ...r, objectName: OBJECT_NAMES[r.objectType], labels: this.labels(r), canDecide: r.status === 'pending' && !(await this.blockOf(user, r)) });
    return out;
  }

  private labels(r: RequestRow) {
    return Object.fromEntries(Object.keys(r.changes).map((f) => [f, FIELDS[r.objectType][f]?.label ?? f]));
  }

  async request(user: AuthUser, id: number) {
    const [r] = await this.db.query<RequestRow>(`${REQ_SELECT} WHERE id = $1`, [id]);
    if (!r) throw new NotFoundException('变更申请不存在');
    return { ...r, objectName: OBJECT_NAMES[r.objectType], labels: this.labels(r), decideBlock: r.status === 'pending' ? await this.blockOf(user, r) : null };
  }

  /** 审批资格：有审批权限、不是申请人、数据范围覆盖受影响的父 ASIN（无父 ASIN 的需全量范围）。 */
  private async blockOf(user: AuthUser, r: RequestRow): Promise<string | null> {
    if (!hasPermission(user.permissions, 'platform.mdm.approve')) return '无主数据审批权限';
    if (r.requestedBy === user.id) return '不能审批本人的申请';
    const visible = await this.visibleParents(user);
    if (!visible) return null;
    if (!r.parents.length) return '不涉及父 ASIN 的变更需由数据范围为全部的审批人审批';
    const out = r.parents.filter((p) => !visible.has(p));
    return out.length ? `${out.join('、')} 不在你的数据范围内` : null;
  }

  async pendingFor(user: AuthUser) {
    const rows = await this.db.query<RequestRow>(`${REQ_SELECT} WHERE status = 'pending' ORDER BY id`);
    const out: RequestRow[] = [];
    for (const r of rows) if (!(await this.blockOf(user, r))) out.push(r);
    return out;
  }

  async pendingAll() {
    return this.db.query<RequestRow>(`${REQ_SELECT} WHERE status = 'pending' ORDER BY id`);
  }

  async decide(user: AuthUser, id: number, b: { approve?: boolean; note?: string }) {
    const [r] = await this.db.query<RequestRow>(`${REQ_SELECT} WHERE id = $1`, [id]);
    if (!r) throw new NotFoundException('变更申请不存在');
    if (r.status !== 'pending') throw new BadRequestException('申请不在待审批状态');
    const block = await this.blockOf(user, r);
    if (block) throw new ForbiddenException(block);
    const note = b.note?.trim() || null;
    if (!b.approve && !note) throw new BadRequestException('驳回需填写原因');
    await this.db.tx(async (c) => {
      if (b.approve) {
        const t = TABLE[r.objectType];
        const cur = await this.current(r.objectType, r.objectKey);
        if (r.action === 'create') {
          if (cur) throw new ConflictException(`${OBJECT_NAMES[r.objectType]} ${r.objectKey} 已被创建，请驳回本申请`);
          const keyCol = r.objectType === 'spu' ? 'code' : 'sku';
          const cols = [keyCol, ...Object.keys(r.changes), 'source'];
          const vals = [r.objectKey, ...Object.values(r.changes).map((x) => x.to), 'governance'];
          await c.query(`INSERT INTO ${t.table}(${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, vals);
        } else {
          if (!cur) throw new ConflictException(`${OBJECT_NAMES[r.objectType]} ${r.objectKey} 已不存在`);
          // 申请后现值又被改动过：拒绝覆盖，避免丢失他人的修改
          const stale = Object.entries(r.changes).filter(([f, x]) => (cur[f] == null || cur[f] === '' ? null : String(cur[f])) !== x.from);
          if (stale.length) throw new ConflictException(`${stale.map(([f]) => FIELDS[r.objectType][f]?.label ?? f).join('、')} 在申请后已被修改，请驳回后重新申请`);
          const [w, args] = t.where(r.objectKey);
          const sets = Object.keys(r.changes).map((f, i) => `${f} = $${args.length + i + 1}`);
          await c.query(`UPDATE ${t.table} SET ${sets.join(', ')} WHERE ${w}`, [...args, ...Object.values(r.changes).map((x) => x.to)]);
        }
        for (const [f, x] of Object.entries(r.changes))
          await c.query(
            `INSERT INTO platform_mdm.change_log(request_id, object_type, object_key, field, old_value, new_value, changed_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [id, r.objectType, r.objectKey, f, x.from, x.to, `${r.requestedName}（申请）/ ${user.displayName}（批准）`],
          );
      }
      await c.query(`UPDATE platform_mdm.change_requests SET status = $2, decided_by = $3, decided_name = $4, decided_at = now(), decision_note = $5 WHERE id = $1`, [
        id,
        b.approve ? 'approved' : 'rejected',
        user.id,
        user.displayName,
        note,
      ]);
    });
    await this.audit.record({ action: b.approve ? 'mdm.change.approve' : 'mdm.change.reject', actorId: user.id, actorName: user.displayName, objectType: r.objectType, objectId: r.objectKey, detail: { requestId: id, note } });
    return this.request(user, id);
  }

  async cancel(user: AuthUser, id: number) {
    const [r] = await this.db.query<RequestRow>(`${REQ_SELECT} WHERE id = $1`, [id]);
    if (!r) throw new NotFoundException('变更申请不存在');
    if (r.requestedBy !== user.id) throw new ForbiddenException('只能撤回本人的申请');
    if (r.status !== 'pending') throw new BadRequestException('申请不在待审批状态');
    await this.db.query(`UPDATE platform_mdm.change_requests SET status = 'cancelled', decided_at = now() WHERE id = $1`, [id]);
    return this.request(user, id);
  }

  /** 字段级变更日志。 */
  async log(q: { objectType?: string; objectKey?: string }) {
    return this.db.query(
      `SELECT id::int, request_id::int AS "requestId", object_type AS "objectType", object_key AS "objectKey", field, old_value AS "oldValue", new_value AS "newValue", changed_by AS "changedBy", changed_at AS "changedAt"
         FROM platform_mdm.change_log WHERE ($1::text IS NULL OR object_type = $1) AND ($2::text IS NULL OR object_key = $2) ORDER BY id DESC LIMIT 200`,
      [q.objectType || null, q.objectKey || null],
    );
  }

  fields() {
    return Object.fromEntries(Object.entries(FIELDS).map(([t, fs]) => [t, Object.fromEntries(Object.entries(fs).map(([f, s]) => [f, { label: s.label, required: !!s.required, ref: s.ref ?? null, values: s.values ?? null }]))]));
  }
}
