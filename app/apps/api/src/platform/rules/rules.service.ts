import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '../config/config.service';
import { DbService } from '../db/db.service';
import { AuthUser, hasPermission } from '../identity/permissions';
import { fnv1a64 } from '../ingest/normalize';
import { MdmService } from '../mdm/mdm.service';
import { describeCond, evalCond } from './expr';
import { MODE_NAMES, RULE_SET, RuleDef, RuleSetParams } from './rules.config';
import { RuleSubject, RuleSubjectRegistry } from './rules.registry';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HYP_STATUS = ['untested', 'supported', 'rejected', 'revise'] as const;
const TEST_METHODS = ['control_group', 'backtest', 'other'] as const;
export const HYP_STATUS_NAMES: Record<string, string> = { untested: '未检验', supported: '支持', rejected: '不支持', revise: '需修改' };
export const HIT_STATUS_NAMES: Record<string, string> = {
  suggested: '已建议',
  pending: '待审核',
  accepted: '已采纳 · 待执行',
  rejected: '审核驳回',
  executed: '已执行',
  dismissed: '不执行',
  holdout: '对照组（只观察）',
};
/** 双重差分结论的最小样本（每组） */
export const MIN_GROUP = 5;

export const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

/**
 * 对照组分配：规则编码 + 对象键的 FNV-1a 64 位哈希，经 64 位终混（MurmurHash3 fmix64）后取高 52 位映射到 [0, 1)。
 * FNV-1a 对只差末尾几个字符的键高位扩散不足，不终混时留出比例会明显偏离设定值。
 * 同一对象在同一规则下始终落在同一组（避免对照组被“轮换”污染）。
 */
export function controlFraction(ruleCode: string, key: string): number {
  const M = 0xffffffffffffffffn;
  let h = BigInt(`0x${fnv1a64([ruleCode, key])}`);
  h ^= h >> 33n;
  h = (h * 0xff51afd7ed558ccdn) & M;
  h ^= h >> 33n;
  h = (h * 0xc4ceb9fe1a85ec53n) & M;
  h ^= h >> 33n;
  return Number(h >> 12n) / 2 ** 52;
}

export interface DidResult {
  nTreat: number;
  nControl: number;
  treatMean: number | null;
  controlMean: number | null;
  did: number | null;
  se: number | null;
  t: number | null;
  verdict: 'insufficient' | 'supported' | 'rejected' | 'inconclusive';
}
export const VERDICT_NAMES: Record<DidResult['verdict'], string> = { insufficient: '样本不足', supported: '支持', rejected: '不支持', inconclusive: '不显著' };

const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
const variance = (xs: number[]) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1);
};

/**
 * 双重差分：效果 = 执行组变化率均值 − 对照组变化率均值；Welch 标准误，|t| ≥ 2 视为显著。
 * 每组少于 MIN_GROUP 个对象时不下结论。方向与期望一致且显著 → 支持；方向相反且显著 → 不支持。
 */
export function didStats(treat: number[], control: number[], direction: 'down' | 'up'): DidResult {
  const base: DidResult = {
    nTreat: treat.length,
    nControl: control.length,
    treatMean: treat.length ? mean(treat) : null,
    controlMean: control.length ? mean(control) : null,
    did: null,
    se: null,
    t: null,
    verdict: 'insufficient',
  };
  if (!treat.length || !control.length) return base;
  base.did = base.treatMean! - base.controlMean!;
  base.se = Math.sqrt(variance(treat) / treat.length + variance(control) / control.length);
  base.t = base.se > 0 ? base.did / base.se : base.did === 0 ? 0 : Math.sign(base.did) * Infinity;
  if (treat.length < MIN_GROUP || control.length < MIN_GROUP) return base;
  const good = direction === 'down' ? base.did < 0 : base.did > 0;
  base.verdict = Math.abs(base.t) < 2 ? 'inconclusive' : good ? 'supported' : 'rejected';
  return base;
}

interface HitRow {
  id: number;
  runId: number;
  setCode: string;
  ruleCode: string;
  ruleName: string;
  asOf: string;
  subjectKey: string;
  subjectLabel: string;
  parentAsin: string | null;
  metrics: Record<string, number | null>;
  grp: 'treat' | 'control';
  mode: string;
  action: { type: string; label: string; params?: Record<string, unknown> };
  status: string;
  decidedBy: string | null;
  decidedAt: Date | null;
  note: string | null;
}

/**
 * 规则引擎（平台扩展 X2）与假设参数表（PRD §6.6）。
 * 运行：按日期取规则集生效版本 → 对象来源取窗口指标 → 条件求值 → 命中对象分执行组 / 对照组 → 按模式生成建议。
 * 评估：执行组（已执行）与对照组在观察期的指标变化做双重差分，得出规则效果与对关联假设的证据。
 */
@Injectable()
export class RulesService {
  constructor(
    private readonly db: DbService,
    private readonly config: ConfigService,
    private readonly registry: RuleSubjectRegistry,
    private readonly mdm: MdmService,
    private readonly audit: AuditService,
  ) {}

  private async name(user: AuthUser) {
    return user.displayName || user.username;
  }

  // ───────── 假设参数表 ─────────
  async hypotheses() {
    const rows = await this.db.query<Record<string, unknown> & { code: string; status: string }>(
      `SELECT h.code, h.name, h.param_label AS "paramLabel", h.current_value AS "currentValue", h.source, h.statement, h.test_method AS "testMethod",
              h.status, h.owner_position AS "ownerPosition", p.name AS "ownerPositionName", h.last_tested_on::text AS "lastTestedOn",
              h.last_conclusion AS "lastConclusion", h.updated_at AS "updatedAt", h.updated_by AS "updatedBy",
              (SELECT count(*)::int FROM platform_rules.hypothesis_tests t WHERE t.code = h.code) AS tests
         FROM platform_rules.hypotheses h LEFT JOIN platform_org.positions p ON p.code = h.owner_position
        ORDER BY h.code`,
    );
    // 引用该假设的现行规则
    const on = await this.today();
    const sets = await this.config.resolveAll<RuleSetParams>(RULE_SET, on);
    const refs = new Map<string, { setCode: string; ruleCode: string; mode: string; params: Record<string, number> }[]>();
    for (const s of sets)
      for (const r of s.params.rules ?? [])
        if (r.hypothesis) refs.set(r.hypothesis, [...(refs.get(r.hypothesis) ?? []), { setCode: s.schemeCode, ruleCode: r.code, mode: r.mode, params: r.params }]);
    return rows.map((r) => ({ ...r, statusName: HYP_STATUS_NAMES[r.status], rules: refs.get(r.code) ?? [] }));
  }

  async hypothesis(code: string) {
    const [h] = (await this.hypotheses()).filter((x) => x.code === code);
    if (!h) throw new NotFoundException('假设不存在');
    const tests = await this.db.query(
      `SELECT id::int, tested_on::text AS "testedOn", method, design, result, conclusion, status_after AS "statusAfter", recorded_by AS "recordedBy", created_at AS "createdAt"
         FROM platform_rules.hypothesis_tests WHERE code = $1 ORDER BY tested_on DESC, id DESC`,
      [code],
    );
    return { ...h, tests };
  }

  /** 修改假设的表述、当前值与检验方法（不改规则参数；规则参数改动走规则集配置审批）。 */
  async updateHypothesis(user: AuthUser, code: string, b: { currentValue?: unknown; paramLabel?: string; statement?: string; testMethod?: string; ownerPosition?: string | null; reason?: string }) {
    const [old] = await this.db.query<Record<string, unknown>>(`SELECT * FROM platform_rules.hypotheses WHERE code = $1`, [code]);
    if (!old) throw new NotFoundException('假设不存在');
    if (!b.reason?.trim()) throw new BadRequestException('请填写修改原因');
    if (b.currentValue !== undefined && (b.currentValue === null || typeof b.currentValue !== 'object' || Array.isArray(b.currentValue)))
      throw new BadRequestException('当前值应为 JSON 对象');
    if (b.ownerPosition) {
      const [p] = await this.db.query(`SELECT 1 FROM platform_org.positions WHERE code = $1`, [b.ownerPosition]);
      if (!p) throw new BadRequestException(`岗位 ${b.ownerPosition} 不存在`);
    }
    await this.db.query(
      `UPDATE platform_rules.hypotheses SET current_value = coalesce($2, current_value), param_label = coalesce($3, param_label), statement = coalesce($4, statement),
              test_method = coalesce($5, test_method), owner_position = CASE WHEN $6::boolean THEN $7 ELSE owner_position END, updated_at = now(), updated_by = $8
        WHERE code = $1`,
      [
        code,
        b.currentValue === undefined ? null : JSON.stringify(b.currentValue),
        b.paramLabel?.trim() || null,
        b.statement?.trim() || null,
        b.testMethod?.trim() || null,
        b.ownerPosition !== undefined,
        b.ownerPosition || null,
        await this.name(user),
      ],
    );
    await this.audit.record({
      action: 'rules.hypothesis_updated',
      actorId: user.id,
      actorName: user.username,
      objectType: 'hypothesis',
      objectId: code,
      detail: { reason: b.reason, old: { currentValue: old.current_value, statement: old.statement }, new: { currentValue: b.currentValue, statement: b.statement } },
    });
    return this.hypothesis(code);
  }

  /** 记录一次检验（回测 / 对照组 / 其他），并更新假设状态。 */
  async recordTest(
    user: AuthUser,
    code: string,
    b: { testedOn?: string; method: string; design?: Record<string, unknown>; result?: Record<string, unknown>; conclusion: string; statusAfter: string },
  ) {
    const [h] = await this.db.query(`SELECT 1 FROM platform_rules.hypotheses WHERE code = $1`, [code]);
    if (!h) throw new NotFoundException('假设不存在');
    if (!TEST_METHODS.includes(b.method as never)) throw new BadRequestException(`method 应为 ${TEST_METHODS.join(' / ')}`);
    if (!HYP_STATUS.includes(b.statusAfter as never) || b.statusAfter === 'untested') throw new BadRequestException('检验后状态应为 支持 / 不支持 / 需修改');
    if (!b.conclusion?.trim()) throw new BadRequestException('请填写结论');
    const on = b.testedOn && DATE_RE.test(b.testedOn) ? b.testedOn : await this.today();
    const by = await this.name(user);
    await this.db.tx(async (c) => {
      await c.query(
        `INSERT INTO platform_rules.hypothesis_tests(code, tested_on, method, design, result, conclusion, status_after, recorded_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [code, on, b.method, JSON.stringify(b.design ?? {}), JSON.stringify(b.result ?? {}), b.conclusion.trim(), b.statusAfter, by],
      );
      await c.query(
        `UPDATE platform_rules.hypotheses SET status = $2, last_tested_on = $3, last_conclusion = $4, updated_at = now(), updated_by = $5 WHERE code = $1`,
        [code, b.statusAfter, on, b.conclusion.trim(), by],
      );
    });
    await this.audit.record({ action: 'rules.hypothesis_tested', actorId: user.id, actorName: user.username, objectType: 'hypothesis', objectId: code, detail: { method: b.method, statusAfter: b.statusAfter } });
    return this.hypothesis(code);
  }

  // ───────── 规则集与运行 ─────────
  private async today() {
    const [r] = await this.db.query<{ d: string }>(`SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS d`);
    return r.d;
  }

  subjects() {
    return this.registry.list().map((s) => ({ code: s.code, name: s.name, module: s.module, metrics: s.metrics }));
  }

  /** 某日生效的规则集（含可读条件）与各对象来源的数据覆盖日。 */
  async sets(on?: string) {
    const day = on && DATE_RE.test(on) ? on : await this.today();
    const sets = await this.config.resolveAll<RuleSetParams>(RULE_SET, day);
    const maxDays: Record<string, string | null> = {};
    for (const s of this.registry.list()) maxDays[s.code] = await s.maxDay();
    const hyps = new Map((await this.db.query<{ code: string; name: string; status: string }>(`SELECT code, name, status FROM platform_rules.hypotheses`)).map((h) => [h.code, h]));
    return {
      on: day,
      maxDays,
      sets: sets.map((s) => ({
        schemeCode: s.schemeCode,
        schemeName: s.schemeName,
        versionId: s.versionId,
        versionNo: s.versionNo,
        rules: (s.params.rules ?? []).map((r) => {
          const src = this.registry.get(r.subject);
          const h = r.hypothesis ? hyps.get(r.hypothesis) : undefined;
          return {
            ...r,
            subjectName: src?.name ?? r.subject,
            modeName: MODE_NAMES[r.mode],
            condition: describeCond(r.when, r.params, src?.metrics ?? {}),
            hypothesisName: h?.name ?? null,
            hypothesisStatus: h ? HYP_STATUS_NAMES[h.status] : null,
          };
        }),
      })),
    };
  }

  /**
   * 运行：asOf 当天生效的规则集逐条求值，窗口 = [asOf − window_days + 1, asOf]。
   * 同一版本、同一规则、同一日期只运行一次（幂等，重复运行返回已有结果）。
   */
  async run(user: AuthUser, b: { asOf: string; setCode?: string }) {
    if (!b.asOf || !DATE_RE.test(b.asOf)) throw new BadRequestException('asOf 应为 YYYY-MM-DD');
    const sets = (await this.config.resolveAll<RuleSetParams>(RULE_SET, b.asOf)).filter((s) => !b.setCode || s.schemeCode === b.setCode);
    if (!sets.length) throw new BadRequestException(b.setCode ? `规则集 ${b.setCode} 在 ${b.asOf} 没有生效版本` : `${b.asOf} 没有生效的规则集`);
    const by = await this.name(user);
    const cache = new Map<string, RuleSubject[]>();
    const out: { setCode: string; ruleCode: string; runId: number; existed: boolean; subjects: number; matched: number; treat: number; control: number }[] = [];
    for (const s of sets) {
      for (const r of s.params.rules ?? []) {
        const src = this.registry.get(r.subject);
        if (!src) throw new BadRequestException(`规则 ${r.code}：对象类型 ${r.subject} 未登记`);
        const max = await src.maxDay();
        if (!max || max < b.asOf) throw new BadRequestException(`${src.name} 数据只到 ${max ?? '（无数据）'}，不能按 ${b.asOf} 运行`);
        const [prev] = await this.db.query<{ id: number; subjects: number; matched: number }>(
          `SELECT id::int, subjects, matched FROM platform_rules.runs WHERE version_id = $1 AND rule_code = $2 AND as_of = $3`,
          [s.versionId, r.code, b.asOf],
        );
        if (prev) {
          const [g] = await this.db.query<{ treat: number; control: number }>(
            `SELECT count(*) FILTER (WHERE grp = 'treat')::int AS treat, count(*) FILTER (WHERE grp = 'control')::int AS control FROM platform_rules.hits WHERE run_id = $1`,
            [prev.id],
          );
          out.push({ setCode: s.schemeCode, ruleCode: r.code, runId: prev.id, existed: true, subjects: prev.subjects, matched: prev.matched, ...g });
          continue;
        }
        const from = addDays(b.asOf, 1 - r.window_days);
        const ck = `${r.subject}|${from}|${b.asOf}`;
        if (!cache.has(ck)) cache.set(ck, await src.fetch(from, b.asOf));
        const subjects = cache.get(ck)!;
        const matched = subjects.filter((x) => evalCond(r.when, x.metrics, r.params));
        const res = await this.db.tx(async (c) => {
          const run = await c.query<{ id: number }>(
            `INSERT INTO platform_rules.runs(set_code, version_id, rule_code, subject, as_of, window_from, subjects, matched, rule, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id::int`,
            [s.schemeCode, s.versionId, r.code, r.subject, b.asOf, from, subjects.length, matched.length, JSON.stringify(r), by],
          );
          const runId = run.rows[0].id;
          let treat = 0;
          let control = 0;
          for (const x of matched) {
            const isControl = r.control_ratio > 0 && controlFraction(r.code, x.key) < r.control_ratio;
            const status = isControl ? 'holdout' : r.mode === 'auto' ? 'accepted' : r.mode === 'review' ? 'pending' : 'suggested';
            if (isControl) control++;
            else treat++;
            await c.query(
              `INSERT INTO platform_rules.hits(run_id, rule_code, subject_key, subject_label, parent_asin, metrics, grp, mode, action, status, decided_by, decided_at, note)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
              [
                runId,
                r.code,
                x.key,
                x.label,
                x.parentAsin,
                JSON.stringify(x.metrics),
                isControl ? 'control' : 'treat',
                r.mode,
                JSON.stringify(r.action),
                status,
                status === 'accepted' ? '系统（自动模式）' : null,
                status === 'accepted' ? new Date() : null,
                status === 'accepted' ? '自动采纳：执行通道未接入前，需在广告后台执行后标记“已执行”' : null,
              ],
            );
          }
          return { runId, treat, control };
        });
        out.push({ setCode: s.schemeCode, ruleCode: r.code, existed: false, subjects: subjects.length, matched: matched.length, ...res });
      }
    }
    await this.audit.record({ action: 'rules.run', actorId: user.id, actorName: user.username, objectType: 'rule_set', objectId: b.setCode ?? '*', detail: { asOf: b.asOf, runs: out.map((o) => o.runId) } });
    return { asOf: b.asOf, runs: out };
  }

  async runs(setCode?: string) {
    return this.db.query(
      `SELECT r.id::int, r.set_code AS "setCode", r.version_id::int AS "versionId", v.version_no AS "versionNo", r.rule_code AS "ruleCode", r.rule->>'name' AS "ruleName",
              r.rule->>'mode' AS mode, r.subject, r.as_of::text AS "asOf", r.window_from::text AS "windowFrom", r.subjects, r.matched, r.created_by AS "createdBy", r.created_at AS "createdAt",
              count(h.*) FILTER (WHERE h.grp = 'treat')::int AS treat, count(h.*) FILTER (WHERE h.grp = 'control')::int AS control,
              count(h.*) FILTER (WHERE h.status = 'pending')::int AS pending, count(h.*) FILTER (WHERE h.status IN ('suggested', 'accepted'))::int AS open,
              count(h.*) FILTER (WHERE h.status = 'executed')::int AS executed
         FROM platform_rules.runs r JOIN platform_config.versions v ON v.id = r.version_id
         LEFT JOIN platform_rules.hits h ON h.run_id = r.id
        WHERE ($1::text IS NULL OR r.set_code = $1)
        GROUP BY r.id, v.version_no ORDER BY r.as_of DESC, r.set_code, r.rule_code`,
      [setCode || null],
    );
  }

  /** 本人可见的父 ASIN（数据范围）；null 表示全部。 */
  private async visibleParents(user: AuthUser): Promise<Set<string> | null> {
    const scope = await this.mdm.scopeFor(user, 'platform.metrics.view_all');
    if (scope.all) return null;
    return new Set((await this.mdm.parentAsins(user)).map((p) => p.asin));
  }

  async hits(user: AuthUser, q: { runId?: number; status?: string; ruleCode?: string; grp?: string }) {
    const rows = await this.db.query<HitRow>(
      `SELECT h.id::int, h.run_id::int AS "runId", r.set_code AS "setCode", h.rule_code AS "ruleCode", r.rule->>'name' AS "ruleName", r.as_of::text AS "asOf",
              h.subject_key AS "subjectKey", h.subject_label AS "subjectLabel", h.parent_asin AS "parentAsin", h.metrics, h.grp, h.mode, h.action, h.status,
              h.decided_by AS "decidedBy", h.decided_at AS "decidedAt", h.note
         FROM platform_rules.hits h JOIN platform_rules.runs r ON r.id = h.run_id
        WHERE ($1::bigint IS NULL OR h.run_id = $1) AND ($2::text IS NULL OR h.status = $2) AND ($3::text IS NULL OR h.rule_code = $3) AND ($4::text IS NULL OR h.grp = $4)
        ORDER BY r.as_of DESC, h.rule_code, h.grp DESC, h.subject_label`,
      [q.runId ?? null, q.status || null, q.ruleCode || null, q.grp || null],
    );
    const vis = await this.visibleParents(user);
    return rows
      .filter((h) => !vis || (h.parentAsin != null && vis.has(h.parentAsin)))
      .map((h) => ({ ...h, statusName: HIT_STATUS_NAMES[h.status], modeName: MODE_NAMES[h.mode as keyof typeof MODE_NAMES] }));
  }

  private async hitFor(user: AuthUser, id: number) {
    const [h] = await this.db.query<{ id: number; status: string; grp: string; parentAsin: string | null; ruleCode: string }>(
      `SELECT id::int, status, grp, parent_asin AS "parentAsin", rule_code AS "ruleCode" FROM platform_rules.hits WHERE id = $1`,
      [id],
    );
    if (!h) throw new NotFoundException('建议不存在');
    const vis = await this.visibleParents(user);
    if (vis && (!h.parentAsin || !vis.has(h.parentAsin))) throw new ForbiddenException('不在本人数据范围内');
    return h;
  }

  /** 审核模式：待审核 → 采纳 / 驳回（驳回需说明）。 */
  async review(user: AuthUser, ids: number[], b: { accept: boolean; note?: string }) {
    if (!Array.isArray(ids) || !ids.length) throw new BadRequestException('请选择建议');
    if (!b.accept && !b.note?.trim()) throw new BadRequestException('驳回需说明原因');
    const by = await this.name(user);
    for (const id of ids) {
      const h = await this.hitFor(user, id);
      if (h.status !== 'pending') throw new BadRequestException(`建议 #${id} 当前为“${HIT_STATUS_NAMES[h.status]}”，不能审核`);
    }
    await this.db.query(
      `UPDATE platform_rules.hits SET status = $2, decided_by = $3, decided_at = now(), note = $4 WHERE id = ANY($1) AND status = 'pending'`,
      [ids, b.accept ? 'accepted' : 'rejected', by, b.note?.trim() || null],
    );
    await this.audit.record({ action: b.accept ? 'rules.hits_accepted' : 'rules.hits_rejected', actorId: user.id, actorName: user.username, objectType: 'rule_hit', objectId: ids.join(','), detail: { note: b.note } });
    return { updated: ids.length };
  }

  /** 执行回报：已建议 / 已采纳 → 已执行 / 不执行（不执行需说明，用于计算采纳率与规则改进）。 */
  async adopt(user: AuthUser, ids: number[], b: { executed: boolean; note?: string }) {
    if (!Array.isArray(ids) || !ids.length) throw new BadRequestException('请选择建议');
    if (!b.executed && !b.note?.trim()) throw new BadRequestException('不执行需说明原因');
    const by = await this.name(user);
    for (const id of ids) {
      const h = await this.hitFor(user, id);
      if (h.status === 'pending') throw new BadRequestException(`建议 #${id} 待审核，审核采纳后才能执行`);
      if (!['suggested', 'accepted'].includes(h.status)) throw new BadRequestException(`建议 #${id} 当前为“${HIT_STATUS_NAMES[h.status]}”，不能回报执行`);
    }
    await this.db.query(
      `UPDATE platform_rules.hits SET status = $2, decided_by = $3, decided_at = now(), note = coalesce($4, note) WHERE id = ANY($1) AND status IN ('suggested', 'accepted')`,
      [ids, b.executed ? 'executed' : 'dismissed', by, b.note?.trim() || null],
    );
    await this.audit.record({ action: b.executed ? 'rules.hits_executed' : 'rules.hits_dismissed', actorId: user.id, actorName: user.username, objectType: 'rule_hit', objectId: ids.join(','), detail: { note: b.note } });
    return { updated: ids.length };
  }

  // ───────── 评估 ─────────
  /**
   * 规则效果评估：对每条（规则集, 规则），取各次运行中 已执行 的执行组与对照组，
   * 观察期 = [asOf + 1, asOf + eval_days]（与窗口期等长，不超过数据覆盖日），变化率 = 观察期指标 ÷ 窗口期指标 − 1，做双重差分
   * （用变化率而非差值，避免执行组与对照组体量不同造成的偏差）。同一对象在多次运行中命中按次计。
   */
  async evaluation(setCode?: string) {
    const runs = await this.db.query<{ id: number; setCode: string; ruleCode: string; asOf: string; rule: RuleDef; subject: string }>(
      `SELECT id::int, set_code AS "setCode", rule_code AS "ruleCode", as_of::text AS "asOf", rule, subject FROM platform_rules.runs
        WHERE ($1::text IS NULL OR set_code = $1) ORDER BY as_of`,
      [setCode || null],
    );
    const hits = await this.db.query<{ runId: number; subjectKey: string; metrics: Record<string, number | null>; grp: string; status: string }>(
      `SELECT h.run_id::int AS "runId", h.subject_key AS "subjectKey", h.metrics, h.grp, h.status FROM platform_rules.hits h
        WHERE h.run_id = ANY($1)`,
      [runs.map((r) => r.id)],
    );
    const byRun = new Map<number, typeof hits>();
    for (const h of hits) byRun.set(h.runId, [...(byRun.get(h.runId) ?? []), h]);
    const groups = new Map<string, typeof runs>();
    for (const r of runs) groups.set(`${r.setCode}|${r.ruleCode}`, [...(groups.get(`${r.setCode}|${r.ruleCode}`) ?? []), r]);
    const maxDays = new Map<string, string | null>();
    const cache = new Map<string, Map<string, RuleSubject>>();
    const out = [];
    for (const [, rs] of groups) {
      const last = rs[rs.length - 1];
      const rule = last.rule;
      const src = this.registry.get(last.subject);
      const all = rs.flatMap((r) => byRun.get(r.id) ?? []);
      const treatAll = all.filter((h) => h.grp === 'treat');
      const decided = treatAll.filter((h) => ['executed', 'dismissed', 'rejected'].includes(h.status));
      const executedN = treatAll.filter((h) => h.status === 'executed').length;
      const base = {
        setCode: last.setCode,
        ruleCode: last.ruleCode,
        ruleName: rule.name,
        hypothesis: rule.hypothesis ?? null,
        runs: rs.length,
        hits: all.length,
        treat: treatAll.length,
        control: all.length - treatAll.length,
        executed: executedN,
        adoptionRate: decided.length ? executedN / decided.length : null,
        outcome: rule.outcome ?? null,
      };
      if (!rule.outcome || !src) {
        out.push({ ...base, result: null, also: [], pendingWindows: 0, note: rule.outcome ? `对象类型 ${last.subject} 未登记` : '未配置观察指标（outcome），不评估' });
        continue;
      }
      if (!maxDays.has(src.code)) maxDays.set(src.code, await src.maxDay());
      const max = maxDays.get(src.code);
      const o = rule.outcome;
      const metricsToEval = [o.metric, ...(o.also ?? [])];
      const deltas: Record<string, { treat: number[]; control: number[] }> = Object.fromEntries(metricsToEval.map((m) => [m, { treat: [], control: [] }]));
      let pendingWindows = 0;
      for (const r of rs) {
        const ro = r.rule.outcome ?? o;
        const from = addDays(r.asOf, 1);
        const to = addDays(r.asOf, ro.eval_days);
        if (!max || to > max) {
          pendingWindows++;
          continue;
        }
        const ck = `${src.code}|${from}|${to}`;
        if (!cache.has(ck)) cache.set(ck, new Map((await src.fetch(from, to)).map((x) => [x.key, x])));
        const post = cache.get(ck)!;
        for (const h of byRun.get(r.id) ?? []) {
          const g = h.grp === 'control' ? 'control' : h.status === 'executed' ? 'treat' : null;
          if (!g) continue;
          const p = post.get(h.subjectKey);
          for (const m of metricsToEval) {
            const pre = h.metrics[m];
            const after = p?.metrics[m];
            if (pre == null || after == null || pre === 0) continue;
            deltas[m][g].push(after / pre - 1);
          }
        }
      }
      const result = didStats(deltas[o.metric].treat, deltas[o.metric].control, o.direction);
      const also = (o.also ?? []).map((m) => {
        const d = didStats(deltas[m].treat, deltas[m].control, 'up');
        return { metric: m, metricName: src.metrics[m] ?? m, nTreat: d.nTreat, nControl: d.nControl, did: d.did, t: d.t };
      });
      out.push({
        ...base,
        metricName: src.metrics[o.metric] ?? o.metric,
        result: { ...result, verdictName: VERDICT_NAMES[result.verdict] },
        also,
        pendingWindows,
        note: pendingWindows ? `${pendingWindows} 次运行的观察期尚未结束（数据到 ${max ?? '无'}）` : null,
      });
    }
    return { minGroup: MIN_GROUP, rows: out };
  }
}
