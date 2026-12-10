import { Injectable } from '@nestjs/common';

export interface SimulationResult {
  period: string;
  /** 现行版本（用于对比） */
  baseline: { versionId: number | null; label: string };
  summary: { label: string; current: number; proposed: number }[];
  /** 每个对象的差额，按差额绝对值降序 */
  rows: { key: string; label: string; current: number; proposed: number; diff: number }[];
  notes?: string[];
}

/**
 * 配置对象类型（模块清单的 config_objects 部分）。模块在初始化时登记：
 * 参数校验器、模拟预演入口、是否按期间锁定。平台统一负责版本、生效期、审批与审计。
 */
export interface ConfigType {
  code: string;
  name: string;
  module: string;
  description: string;
  lockByPeriod: boolean;
  validate(params: unknown): Promise<string[]> | string[];
  simulate?(params: unknown, ctx: { period: string; schemeCode: string; versionId: number }): Promise<SimulationResult>;
}

@Injectable()
export class ConfigRegistry {
  private readonly types = new Map<string, ConfigType>();

  register(t: ConfigType) {
    this.types.set(t.code, t);
  }

  get(code: string) {
    return this.types.get(code);
  }

  list() {
    return [...this.types.values()];
  }
}
