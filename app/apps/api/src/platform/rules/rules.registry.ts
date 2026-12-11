import { Injectable } from '@nestjs/common';

/** 规则作用对象（如 广告活动 × MSKU）在某个日期窗口内的指标快照。 */
export interface RuleSubject {
  key: string;
  label: string;
  parentAsin: string | null;
  metrics: Record<string, number | null>;
}

/**
 * 规则对象来源（依赖倒置）：业务模块登记“对象类型 + 指标 + 取数”，规则引擎只做条件求值、分组与评估。
 * 例：l2.ads 登记 ad_msku（广告活动 × MSKU，按日汇总到窗口）。
 */
export interface RuleSubjectSource {
  code: string;
  name: string;
  module: string;
  metrics: Record<string, string>;
  fetch(from: string, to: string): Promise<RuleSubject[]>;
  /** 数据覆盖到的最后一天（评估窗口不能超过它） */
  maxDay(): Promise<string | null>;
}

@Injectable()
export class RuleSubjectRegistry {
  private readonly sources = new Map<string, RuleSubjectSource>();
  register(s: RuleSubjectSource) {
    this.sources.set(s.code, s);
  }
  get(code: string) {
    return this.sources.get(code);
  }
  list() {
    return [...this.sources.values()];
  }
}
