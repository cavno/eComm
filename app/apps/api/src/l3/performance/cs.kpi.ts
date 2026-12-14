import { Injectable, OnModuleInit } from '@nestjs/common';
import { CsService } from '../../l2/cs/cs.service';
import { KpiInputRegistry } from './kpi-input.registry';

/**
 * 客服经理、英语客服的专项指标来自客服与账户健康模块（阶段 3 ③）：类型“客服”，按负责店铺取数。
 * 指标键：消息24小时回复率、平均回复小时、Feedback回复率、差评回复率、差评数、负面反馈率、订单缺陷率、A-to-Z索赔数、拒付数、退货率、质量类退货占比。
 */
@Injectable()
export class CsKpi implements OnModuleInit {
  constructor(
    private readonly cs: CsService,
    private readonly registry: KpiInputRegistry,
  ) {}
  onModuleInit() {
    this.registry.register((period) => this.cs.kpiInputs(period));
  }
}
