/** 需求单类型与时限（配置类型 ticket_sla）。交付岗位决定谁能领取；时限 × 优先级系数 = 应交付日（不早于期望日期）。 */
export const TICKET_SLA = 'ticket_sla';

export interface TicketTypeSpec {
  name: string;
  /** 对应职责落点的流程编码（如 ticket.design），交付型职责的落点即为对应需求单类型 */
  process: string;
  /** 可领取 / 交付的岗位 */
  positions: string[];
  sla_days: number;
  std_hours?: number;
  subtypes?: string[];
}

export interface TicketSlaParams {
  types: Record<string, TicketTypeSpec>;
  priority_factor: Record<'P1' | 'P2' | 'P3', number>;
}

export const DEFAULT_TICKET_SLA: TicketSlaParams = {
  types: {
    design: { name: '设计需求', process: 'ticket.design', positions: ['POS-11'], sla_days: 5, std_hours: 8, subtypes: ['主图', 'A+', '海报 / 广告图', '视频'] },
    copy: { name: '文案需求', process: 'ticket.copy', positions: ['POS-12'], sla_days: 3, std_hours: 4, subtypes: ['Listing 文案', 'A+ 文案', '视频脚本', '广告 / 站外文案'] },
    analysis: { name: '数据分析需求', process: 'ticket.analysis', positions: ['POS-04'], sla_days: 5, std_hours: 8 },
    report: { name: '报表固化需求', process: 'ticket.report', positions: ['POS-04'], sla_days: 10, std_hours: 16 },
    tool: { name: '工具 / 模板需求', process: 'ticket.tool', positions: ['POS-04'], sla_days: 10, std_hours: 16 },
    material: { name: '推广素材整理', process: 'ticket.material', positions: ['POS-05'], sla_days: 5, std_hours: 4 },
    minutes: { name: '会议纪要', process: 'ticket.minutes', positions: ['POS-19'], sla_days: 1, std_hours: 1 },
  },
  priority_factor: { P1: 0.5, P2: 1, P3: 1.5 },
};

export function validateTicketSla(raw: unknown): string[] {
  const p = raw as TicketSlaParams;
  const errors: string[] = [];
  if (!p || typeof p !== 'object' || !p.types || typeof p.types !== 'object') return ['需要 types（需求单类型）'];
  const keys = Object.keys(p.types);
  if (!keys.length) errors.push('至少需要一个需求单类型');
  for (const k of keys) {
    const t = p.types[k];
    const tag = `类型 ${k}`;
    if (!/^[a-z][a-z0-9_]*$/.test(k)) errors.push(`${tag}：编码只能用小写字母、数字、下划线`);
    if (!t?.name) errors.push(`${tag}：缺少名称`);
    if (!t?.process?.startsWith('ticket.')) errors.push(`${tag}：process 应为 ticket.* 流程编码（与职责落点一致）`);
    if (!Array.isArray(t?.positions) || !t.positions.length) errors.push(`${tag}：至少指定一个交付岗位`);
    if (!Number.isInteger(t?.sla_days) || t.sla_days < 1 || t.sla_days > 60) errors.push(`${tag}：时限应为 1–60 天的整数`);
    if (t?.std_hours != null && !(t.std_hours > 0)) errors.push(`${tag}：标准工时应为正数`);
  }
  for (const pr of ['P1', 'P2', 'P3'] as const) {
    const f = p.priority_factor?.[pr];
    if (!(typeof f === 'number' && f > 0 && f <= 3)) errors.push(`优先级系数 ${pr} 应在 (0, 3] 之间`);
  }
  return errors;
}
