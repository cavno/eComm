"""阶段 2 Demo（虚构）：月度需求与流量（预测输入）、库存快照。
确定性生成（random.seed），输出 demand_monthly_2025-06_2026-11.csv、inventory_2026-11-30.csv。仅用于演示，不含真实数据。

- 老品 4 个父 ASIN：2025-06 起（玩具手机 2026-01、智能氛围灯 2025-12 起），件数 ≈ 市场数据的本品购买量 × 1.3；
  2026-09–11 的件数取 04 号销售明细的销量（与提成金标准一致），广告花费 / 点击取广告日报月合计（人民币）。
- 断货：LED 灯带 2026-03 断货 5 天、玩具手机 2026-07 断货 6 天；促销增量：Prime（10 月）、黑五网一（11 月）。
- 新品 2 个父 ASIN 只有 2026-09 起 3 个月：历史不足，预测作业给出“历史不足”。
用法：python3 -I gen_stage2d.py <输出目录>
"""
import csv
import glob
import random
import sys
from collections import defaultdict
from os.path import dirname, join

OUT = sys.argv[1] if len(sys.argv) > 1 else '.'
HERE = dirname(__file__) or '.'
REPO = join(HERE, '..', '..', '..')
random.seed(20261213)

units_fact = defaultdict(float)
sales_file = glob.glob(join(REPO, 'eComm-OS-handoff', '04_demo_data', '04*.csv'))[0]
with open(sales_file, encoding='utf-8-sig') as f:
    for r in csv.DictReader(f):
        units_fact[(r['父ASIN'], r['日期'][:7])] += float(r['销量'] or 0)

ad = defaultdict(lambda: [0.0, 0.0])
PARENT = {'T01': 'B0TOYT0100', 'T02': 'B0TOYT0200', 'T03': 'B0TOYT0300', 'L01': 'B0LGTL0100', 'L02': 'B0LGTL0200', 'L03': 'B0LGTL0300'}
with open(join(HERE, 'ads_daily_2026-09_11.csv'), encoding='utf-8-sig') as f:
    for r in csv.DictReader(f):
        p = PARENT.get(r['MSKU'][:3])
        if p:
            ad[(p, r['日期'][:7])][0] += float(r['花费'])
            ad[(p, r['日期'][:7])][1] += float(r['点击量'])

own = {}
with open(join(HERE, 'market_monthly_2025-06_2026-11.csv'), encoding='utf-8-sig') as f:
    for r in csv.DictReader(f):
        own[(r['父ASIN'], r['月份'])] = float(r['本品购买量'])

CVR = {'B0TOYT0100': 0.13, 'B0LGTL0100': 0.12, 'B0TOYT0200': 0.115, 'B0LGTL0200': 0.10, 'B0TOYT0300': 0.11, 'B0LGTL0300': 0.105}
CPC = {'B0TOYT0100': 6.5, 'B0LGTL0100': 5.8, 'B0TOYT0200': 7.0, 'B0LGTL0200': 8.0}
ADR = {'B0TOYT0100': 0.085, 'B0LGTL0100': 0.08, 'B0TOYT0200': 0.12, 'B0LGTL0200': 0.10}  # 广告费 ÷ 销售额（历史月）
ASP = {'B0TOYT0100': 142, 'B0LGTL0100': 106, 'B0TOYT0200': 177, 'B0LGTL0200': 213}
OOS = {('B0LGTL0100', '2026-03'): 5, ('B0TOYT0200', '2026-07'): 6}
PROMO = {'2025-10': 0.05, '2025-11': 0.12, '2026-10': 0.05, '2026-11': 0.12}
FACT_MONTHS = {'2026-09', '2026-10', '2026-11'}

rows = []
for (asin, ym), o in sorted(own.items()):
    if ym in FACT_MONTHS:
        units = units_fact[(asin, ym)]
        spend, clicks = ad[(asin, ym)]
    else:
        units = o * 1.3 * random.uniform(0.96, 1.04)
        oos = OOS.get((asin, ym), 0)
        if oos:
            units *= (30 - oos) / 30
        spend = units * ASP[asin] * ADR[asin] * random.uniform(0.9, 1.1)
        clicks = spend / (CPC[asin] * random.uniform(0.95, 1.05))
    sessions = units / (CVR[asin] * random.uniform(0.95, 1.05))
    promo = round(units * PROMO.get(ym, 0))
    rows.append([asin, ym, round(units), round(sessions), OOS.get((asin, ym), 0), promo, round(spend, 2), round(clicks)])
for asin in ['B0TOYT0300', 'B0LGTL0300']:
    for ym in sorted(FACT_MONTHS):
        units = units_fact[(asin, ym)]
        spend, clicks = ad[(asin, ym)]
        rows.append([asin, ym, round(units), round(units / CVR[asin]), 0, round(units * PROMO.get(ym, 0)), round(spend, 2), round(clicks)])

with open(join(OUT, 'demand_monthly_2025-06_2026-11.csv'), 'w', encoding='utf-8-sig', newline='') as f:
    w = csv.writer(f)
    w.writerow(['父ASIN', '月份', '销量', '会话数', '断货天数', '促销增量件数', '广告花费', '广告点击'])
    w.writerows(rows)

# 库存快照（11-30）：可售 + 在途。写字板与灯带库存偏紧（应补货），玩具手机在途充足，智能氛围灯积压
INV = [
    ['B0TOYT0100', '2026-11-30', 5200, 3000],
    ['B0LGTL0100', '2026-11-30', 4800, 2000],
    ['B0TOYT0200', '2026-11-30', 3200, 4000],
    ['B0LGTL0200', '2026-11-30', 6400, 1500],
    ['B0TOYT0300', '2026-11-30', 1500, 1000],
    ['B0LGTL0300', '2026-11-30', 2600, 0],
]
with open(join(OUT, 'inventory_2026-11-30.csv'), 'w', encoding='utf-8-sig', newline='') as f:
    w = csv.writer(f)
    w.writerow(['父ASIN', '快照日期', '可售库存', '在途库存'])
    w.writerows(INV)
print(f'demand rows {len(rows)}, inventory rows {len(INV)}')
