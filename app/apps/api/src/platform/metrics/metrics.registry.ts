import { Injectable } from '@nestjs/common';

/**
 * 指标中心的数据源契约（依赖倒置）：L1 指标中心只定义接口，
 * 由 L2 销售事实、L3 经营计划、L3 业绩归属在初始化时注入实现。
 */
export interface ParentMonthFacts {
  parentAsin: string;
  period: string;
  /** 按中文列名索引的合计值 */
  values: Record<string, number>;
}

export interface FactRow {
  parentAsin: string;
  period: string;
  dateFrom: string;
  sales: number;
  gross: number;
}

export interface ParentMonthTarget {
  parentAsin: string | null;
  period: string;
  sales: number;
  gross: number;
  units: number;
  adSpend: number;
}

export interface PersonMonthFacts {
  employeeId: string;
  period: string;
  attrGross: Record<string, number>;
  opsGross: number;
  opsGrossTarget: number;
  salesActual: number;
  salesTarget: number;
  scope: string[];
}

export interface FactProvider {
  /** 有生效数据的月份（倒序） */
  periods(): Promise<string[]>;
  parentMonth(periods: string[], measures: string[]): Promise<ParentMonthFacts[]>;
  rows(periods: string[], salesColumn: string, grossColumn: string): Promise<FactRow[]>;
}

export interface TargetProvider {
  versions(): Promise<string[]>;
  parentMonth(periods: string[], version: string): Promise<ParentMonthTarget[]>;
}

export interface AttributionProvider {
  personMonths(rows: FactRow[], targets: ParentMonthTarget[]): Promise<{ ruleSet: string; people: PersonMonthFacts[] }>;
}

@Injectable()
export class MetricsRegistry {
  facts?: FactProvider;
  targets?: TargetProvider;
  attribution?: AttributionProvider;

  setFacts(p: FactProvider) {
    this.facts = p;
  }
  setTargets(p: TargetProvider) {
    this.targets = p;
  }
  setAttribution(p: AttributionProvider) {
    this.attribution = p;
  }
}
