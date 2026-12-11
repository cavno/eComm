import { Injectable, OnModuleInit } from '@nestjs/common';
import { ForecastService } from '../../l2/forecast/forecast.service';
import { KpiInputRegistry } from './kpi-input.registry';

/**
 * 运营“销量预测和库存管理”职责的专项指标来自预测模块：类型“预测”，
 * 指标键：预测WAPE、预测偏差（按当月主运营负责的父 ASIN）、补货确认数、补货确认及时率（3 天内）。
 */
@Injectable()
export class ForecastKpi implements OnModuleInit {
  constructor(
    private readonly forecast: ForecastService,
    private readonly registry: KpiInputRegistry,
  ) {}
  onModuleInit() {
    this.registry.register((period) => this.forecast.kpiInputs(period));
  }
}
