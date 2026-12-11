import { Injectable } from '@nestjs/common';

/** 主数据质量问题：object 指向需要修正的主数据对象；fix 给出可一键发起的变更申请（字段 + 建议值）。 */
export interface QualityIssue {
  key: string;
  title: string;
  detail?: string;
  /** 影响的父 ASIN（用于按数据范围派发；空 = 全局问题） */
  parentAsin?: string | null;
  object?: { type: 'parent_asin' | 'listing' | 'spu' | 'sku' | 'shop'; key: string };
  fix?: { objectType: 'parent_asin' | 'listing' | 'spu' | 'sku'; objectKey: string; field: string; suggested?: string | null; action?: 'create' | 'update' };
  /** 业务影响（如受影响销售额），用于排序 */
  impact?: number;
}

export interface QualityCheck {
  code: string;
  name: string;
  /** error = 影响口径或核算（必须修），warn = 影响分析或治理完整度 */
  severity: 'error' | 'warn';
  module: string;
  description: string;
  run(): Promise<QualityIssue[]>;
}

/**
 * 主数据质量检查登记处（依赖倒置）：平台主数据模块定义契约与自身的检查，
 * 业务模块（销售明细、广告日报等）登记“事实数据引用了主数据里没有 / 不一致的对象”的检查。
 */
@Injectable()
export class MdmQualityRegistry {
  private readonly checks: QualityCheck[] = [];
  register(...cs: QualityCheck[]) {
    for (const c of cs) {
      if (this.checks.some((x) => x.code === c.code)) throw new Error(`主数据质量检查重复登记：${c.code}`);
      this.checks.push(c);
    }
  }
  list() {
    return [...this.checks];
  }
}
