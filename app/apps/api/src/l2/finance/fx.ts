import type { PoolClient } from 'pg';
import { DEFAULT_SETTLEMENT_SETTINGS, fxRate, SETTLEMENT_SETTINGS, SettlementSettings } from './settlement.logic';

/** 站点代码 → 42 列“国家” */
export const COUNTRY: Record<string, string> = {
  US: '美国', CA: '加拿大', MX: '墨西哥', BR: '巴西', UK: '英国', GB: '英国', DE: '德国', FR: '法国', IT: '意大利', ES: '西班牙', NL: '荷兰', SE: '瑞典',
  PL: '波兰', BE: '比利时', TR: '土耳其', JP: '日本', AU: '澳大利亚', SG: '新加坡', AE: '阿联酋', SA: '沙特', IN: '印度',
};

/** 店铺编码末尾的站点（如 玩具店-US）→ 国家名；没有时返回空 */
export const countryOfShop = (shop: string) => {
  const mk = /-([A-Z]{2})$/.exec(shop)?.[1] ?? '';
  return COUNTRY[mk] ?? mk;
};

/**
 * 导入器在事务内取汇率（结算对账参数 settlement_settings 在某日生效的版本，没有时用内置默认）。
 * 广告报告等按原币种入库的数据，在 afterCommit 里按此折成记账币种。
 */
export async function settlementFxOn(c: PoolClient, day: string): Promise<SettlementSettings> {
  const { rows } = await c.query<{ params: SettlementSettings }>(
    `SELECT v.params FROM platform_config.versions v JOIN platform_config.schemes s ON s.id = v.scheme_id
      WHERE s.type = $1 AND v.status = 'published' AND v.effective_from <= $2::date AND (v.effective_to IS NULL OR v.effective_to >= $2::date)
      ORDER BY s.code LIMIT 1`,
    [SETTLEMENT_SETTINGS, day],
  );
  return rows[0]?.params ?? DEFAULT_SETTLEMENT_SETTINGS;
}

/**
 * 把本批次的金额列从原币种折成记账币种：按 (币种, 月) 取汇率，写 fx_rate；缺汇率时抛错（整批回滚，提示去补汇率）。
 * table 需有 currency、fx_rate、period 列；dayColumn 是取汇率参数版本的日期列。currency 保留原币种，金额列换成记账币种。
 */
export async function convertBatchCurrency(c: PoolClient, table: string, dayColumn: string, batchId: number, moneyColumns: string[]) {
  const { rows } = await c.query<{ currency: string; period: string; d: string }>(
    `SELECT currency, period, max(${dayColumn})::text AS d FROM ${table} WHERE batch_id = $1 GROUP BY 1, 2`,
    [batchId],
  );
  const missing: string[] = [];
  for (const r of rows) {
    const s = await settlementFxOn(c, r.d);
    const cur = r.currency || s.default_currency;
    const rate = fxRate(s, cur, r.period);
    if (rate == null) {
      missing.push(`${cur}（${r.period}）`);
      continue;
    }
    await c.query(
      `UPDATE ${table} SET ${moneyColumns.map((m) => `${m} = round(${m} * $4, 4)`).join(', ')}, fx_rate = $4, currency = $5
        WHERE batch_id = $1 AND currency = $2 AND period = $3`,
      [batchId, r.currency, r.period, rate, cur],
    );
  }
  if (missing.length) throw new Error(`缺少汇率：${missing.join('、')}，请先在结算对账参数（settlement_settings）里补充后再导入`);
}
