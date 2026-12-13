import { Injectable, OnModuleInit } from '@nestjs/common';
import { SupplyService } from '../../l2/supply/supply.service';
import { KpiInputRegistry } from './kpi-input.registry';

/**
 * 采购、计划、运营岗位的供应链专项指标来自供应链镜像（阶段 3 ②）：类型“供应链”。
 * 指标键：准时交付率、到货率、质检合格率、降本额、降本率（及“团队”前缀的同名指标）、供应商评分、D级供应商数、
 * 超龄库存货值占比、冗余库存成本、冗余库存货值占比、年化库存周转（系统）、补货建议采纳率。
 */
@Injectable()
export class SupplyKpi implements OnModuleInit {
  constructor(
    private readonly supply: SupplyService,
    private readonly registry: KpiInputRegistry,
  ) {}
  onModuleInit() {
    this.registry.register((period) => this.supply.kpiInputs(period));
  }
}
