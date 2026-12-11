import { Injectable, OnModuleInit } from '@nestjs/common';
import { TicketService } from '../../platform/ticket/ticket.service';
import { KpiInputRegistry } from './kpi-input.registry';

/**
 * 交付型岗位（美工、文案、数据分析师等）的专项指标来自任务工单：类型“任务工单”，
 * 指标键：完成单数、交付准时率、返工率、平均周期天数、标准工时、固化报表数（按需求单关闭月份归属）。
 */
@Injectable()
export class TicketKpi implements OnModuleInit {
  constructor(
    private readonly tickets: TicketService,
    private readonly registry: KpiInputRegistry,
  ) {}
  onModuleInit() {
    this.registry.register((period) => this.tickets.kpiInputs(period));
  }
}
