import { Injectable } from '@nestjs/common';

/** 专项指标输入（按人按月，如广告门槛、计划、采购指标）。 */
export interface KpiInput {
  type: string;
  /** 工号或姓名 */
  subject: string;
  metrics: Record<string, number>;
}

/**
 * 考核取数的“专项指标”来源契约（依赖倒置）：绩效模块只定义接口，
 * 由持有这些输入的模块（当前是提成模块的 08 专项指标导入）在初始化时登记。
 */
@Injectable()
export class KpiInputRegistry {
  private readonly providers: ((period: string) => Promise<KpiInput[]>)[] = [];

  register(p: (period: string) => Promise<KpiInput[]>) {
    this.providers.push(p);
  }

  async inputs(period: string): Promise<KpiInput[]> {
    return (await Promise.all(this.providers.map((p) => p(period)))).flat();
  }
}
