import { BadRequestException } from '@nestjs/common';

/**
 * 核算口径（PRD v1.0 §17.3，v2.0 沿用）：默认结算口径，可选发货口径。
 * 下单口径只用于看板且不允许用于提成，尚未接入。
 *
 * 事实数据按口径分别导入、并存于同一事实表，切换口径只换数据集，不需要重新同步。
 */
export const CALIBERS = {
  settlement: '结算口径',
  shipping: '发货口径',
} as const;
export type Caliber = keyof typeof CALIBERS;
export const DEFAULT_CALIBER: Caliber = 'settlement';

export const isCaliber = (v: unknown): v is Caliber => typeof v === 'string' && Object.prototype.hasOwnProperty.call(CALIBERS, v);

/** 解析请求参数中的口径；空值取默认（结算口径）。 */
export function parseCaliber(v: unknown): Caliber {
  if (v == null || v === '') return DEFAULT_CALIBER;
  if (!isCaliber(v)) throw new BadRequestException(`口径无效：${String(v)}（可选 ${Object.keys(CALIBERS).join(' / ')}）`);
  return v;
}

export const caliberLabel = (c: Caliber) => CALIBERS[c];
