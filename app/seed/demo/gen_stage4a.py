#!/usr/bin/env python3
"""
SP-API S4 Demo 数据生成器（虚构数据，可重复生成）：Data Kiosk 经济数据（Analytics_Economics_2024_03_15）2026-11，按 MSKU × 月，JSON Lines。
  sp_economics_{toys,lights}_2026-11.jsonl

由 04 号销售明细 2026-11 反推（记账币种 CNY ÷ 汇率 7.10 → USD）：下单件数 / 金额、退款件数 / 金额、FBA 配送费、佣金、月仓储、长期仓储、入库配置费、
Sponsored Products 广告花费。重建销售明细时，结算报告里不带 MSKU 的月仓储、长期仓储、入库配置费、广告费按这里的 MSKU 金额分摊，
分摊结果与 04 号的 MSKU 级数字一致；没有这份数据时按销量分摊，会与 04 号有差异（演示两种分摊的区别）。
费用类型名按 Seller Central SKU Economics 的英文名书写，重建参数里用正则对照到 42 列，名称以实际报告为准。

用法：python3 gen_stage4a.py
"""
import csv
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, '..', '..', '..', 'eComm-OS-handoff', '04_demo_data', '04_销售明细_2026-09至2026-11.csv')
FX = 7.10
SHOPS = {'玩具店-US': 'toys', '灯具店-US': 'lights'}
FEES = [
    ('FBA fulfillment fee', 'FBA发货费'),
    ('Referral fee', '平台费'),
    ('Monthly inventory storage fee', '月仓储'),
    ('Long-term storage fee', '长期仓储'),
    ('Inbound placement service fee', '入库配置费'),
]


def usd(x):
    return round(float(x or 0) / FX, 2)


def money(v):
    return {'amount': v, 'currencyCode': 'USD'}


def detail(v):
    return {'amount': money(v), 'totalAmount': money(v), 'taxAmount': money(0), 'promotionAmount': money(0)}


def main():
    rows = [r for r in csv.DictReader(open(SRC, encoding='utf-8-sig')) if r['日期'].startswith('2026-11')]
    by = {}
    for r in rows:
        k = (r['店铺'], r['MSKU'])
        acc = by.setdefault(k, {'r': r, 'n': {}})
        for h in ['销量', '销售额', '退款金额', '退款量', '广告费'] + [x[1] for x in FEES]:
            acc['n'][h] = acc['n'].get(h, 0) + float(r[h] or 0)
    for shop, tag in SHOPS.items():
        lines = []
        for (s, msku), a in sorted(by.items()):
            if s != shop:
                continue
            r, n = a['r'], a['n']
            p, v = msku.split('-')[0], msku.split('-')[1]
            ordered, refunded = usd(n['销售额']), usd(-n['退款金额'])
            fees = [{'feeTypeName': name, 'charges': [{'aggregatedDetail': detail(usd(-n[item]))}]} for name, item in FEES if n[item]]
            ads = [{'adTypeName': 'Sponsored Products', 'charge': {'aggregatedDetail': detail(usd(-n['广告费']))}}] if n['广告费'] else []
            total = round(ordered - refunded - sum(usd(-n[i]) for _, i in FEES) - usd(-n['广告费']), 2)
            lines.append({
                'startDate': '2026-11-01', 'endDate': '2026-11-30', 'marketplaceId': 'ATVPDKIKX0DER',
                'parentAsin': r['父ASIN'], 'childAsin': r['ASIN'], 'msku': msku, 'fnsku': f'X00{p}{v}9K',
                'sales': {
                    'orderedProductSales': money(ordered), 'refundedProductSales': money(refunded), 'netProductSales': money(round(ordered - refunded, 2)),
                    'unitsOrdered': int(n['销量']), 'unitsRefunded': int(n['退款量']), 'netUnitsSold': int(n['销量'] - n['退款量']),
                    'averageSellingPrice': money(round(ordered / n['销量'], 2)) if n['销量'] else None,
                },
                'fees': fees, 'ads': ads, 'netProceeds': {'total': money(total), 'perUnit': money(round(total / n['销量'], 2)) if n['销量'] else None},
            })
        with open(os.path.join(HERE, f'sp_economics_{tag}_2026-11.jsonl'), 'w', encoding='utf-8') as f:
            for l in lines:
                f.write(json.dumps(l, ensure_ascii=False) + '\n')
    print('ok')


if __name__ == '__main__':
    main()
