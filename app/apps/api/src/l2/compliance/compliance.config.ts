/** 必备认证（配置类型 cert_requirement）：品类 × 站点 → 认证组列表，组内任一有效即满足（如 UL 或 ETL）。 */
export const CERT_REQUIREMENT = 'cert_requirement';

export interface CertRequirementParams {
  requirements: Record<string, Record<string, string[][]>>;
  /** 到期前提醒天数（降序），最大值即进入“即将到期”的窗口 */
  remind_days: number[];
}

export const DEFAULT_CERT_REQUIREMENT: CertRequirementParams = {
  requirements: {
    玩具: { US: [['CPC'], ['ASTM F963'], ['CPSIA']], EU: [['CE'], ['EN 71']], UK: [['UKCA']] },
    灯具: { US: [['UL', 'ETL'], ['FCC']], EU: [['CE'], ['RoHS']], UK: [['UKCA']] },
  },
  remind_days: [60, 30, 7],
};

export function validateCertRequirement(raw: unknown): string[] {
  const p = raw as CertRequirementParams;
  const errors: string[] = [];
  if (!p?.requirements || typeof p.requirements !== 'object') return ['需要 requirements（品类 → 站点 → 认证组）'];
  for (const [cat, byMk] of Object.entries(p.requirements)) {
    if (!byMk || typeof byMk !== 'object') {
      errors.push(`品类 ${cat}：应为 站点 → 认证组 的映射`);
      continue;
    }
    for (const [mk, groups] of Object.entries(byMk)) {
      if (!/^[A-Z]{2}$/.test(mk)) errors.push(`品类 ${cat}：站点 ${mk} 应为两位大写代码（如 US / EU / UK）`);
      if (!Array.isArray(groups) || !groups.length) errors.push(`品类 ${cat} · ${mk}：至少一个认证组`);
      else for (const g of groups) if (!Array.isArray(g) || !g.length || g.some((x) => typeof x !== 'string' || !x.trim())) errors.push(`品类 ${cat} · ${mk}：认证组应为非空的认证名称数组`);
    }
  }
  const r = p.remind_days;
  if (!Array.isArray(r) || !r.length || r.some((d) => !Number.isInteger(d) || d < 1 || d > 365)) errors.push('remind_days 应为 1–365 的整数数组');
  return errors;
}
