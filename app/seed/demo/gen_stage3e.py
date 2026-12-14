#!/usr/bin/env python3
"""
阶段 3 S3 Demo 数据生成器（虚构数据，可重复生成）。全部按亚马逊 SP-API 公开格式：
  sp_fba_inventory_{toys,lights}_2026-12-07.txt   GET_FBA_INVENTORY_PLANNING_DATA（库存规划报告，制表符，官方 96 列顺序）
  review_topics_2026-12-06.json                   Customer Feedback API getItemReviewTopics 响应数组（12 个子 ASIN，美国站）
  review_trends_2026-12-06.json                   getItemReviewTrends 响应数组（近 6 个月 2026-06 至 2026-11）

库存由 lx_fba_stock_2026-11-30.csv 推一周：可售减去一周销量（月销量 ÷ 4.3），库龄整体后移 7 天，在途按领星实际在途。
单位成本不写（报告本来就没有），导入后按销售明细补。

演示信号：
  ① 儿童玩具手机（B0TOYT0200）负面主题 “Stopped working” 父体提及占比 9.1% → 16.4%（+7.3 个百分点，超过 5 个百分点预警线），
    与退货里质量类占六成、入库次品率高对得上 → 待办派给客服与运营经理
  ② 星空投影灯（B0LGTL0300）负面主题 “Brightness” “Not as pictured” 提及占比高（与 NOT_AS_DESCRIBED 退货一致），但平稳，不预警
  ③ 智能氛围灯（B0LGTL0200）库龄 181 天以上的库存比月底多（库龄后移、滞销），冗余数量上升，建议移除

用法：python3 gen_stage3e.py
"""
import csv
import json
import os
from datetime import date, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
SNAP = date(2026, 12, 7)
REVIEW_END = date(2026, 12, 6)
REVIEW_START = REVIEW_END - timedelta(days=183)
MONTHS = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']

PLAN_HEADER = [
    'snapshot-date', 'sku', 'fnsku', 'asin', 'product-name', 'condition', 'available', 'fc-transfer', 'pending-removal-quantity',
    'inv-age-0-to-90-days', 'inv-age-91-to-180-days', 'inv-age-181-to-270-days', 'inv-age-271-to-365-days', 'currency',
    'units-shipped-t7', 'units-shipped-t30', 'units-shipped-t60', 'units-shipped-t90', 'alert', 'your-price', 'sales-price',
    'lowest-price-new-plus-shipping', 'lowest-price-used', 'recommended-action', 'healthy-inventory-level', 'recommended-sales-price',
    'recommended-sale-duration-days', 'recommended-removal-quantity', 'estimated-cost-savings-of-recommended-actions', 'sell-through',
    'item-volume', 'volume-unit-measurement', 'storage-type', 'storage-volume', 'marketplace', 'product-group', 'sales-rank',
    'days-of-supply', 'estimated-excess-quantity', 'weeks-of-cover-t30', 'weeks-of-cover-t90', 'featuredoffer-price',
    'sales-shipped-last-7-days', 'sales-shipped-last-30-days', 'sales-shipped-last-60-days', 'sales-shipped-last-90-days',
    'inv-age-0-to-30-days', 'inv-age-31-to-60-days', 'inv-age-61-to-90-days', 'inv-age-181-to-330-days', 'inv-age-331-to-365-days',
    'inv-age-365-plus-days', 'estimated-storage-cost-next-month', 'inbound-quantity', 'inbound-working', 'inbound-shipped',
    'inbound-received', 'no-sale-last-6-months', 'Total Reserved Quantity', 'unfulfillable-quantity',
    'quantity-to-be-charged-ais-181-210-days', 'estimated-ais-181-210-days', 'quantity-to-be-charged-ais-211-240-days',
    'estimated-ais-211-240-days', 'quantity-to-be-charged-ais-241-270-days', 'estimated-ais-241-270-days',
    'quantity-to-be-charged-ais-271-300-days', 'estimated-ais-271-300-days', 'quantity-to-be-charged-ais-301-330-days',
    'estimated-ais-301-330-days', 'quantity-to-be-charged-ais-331-365-days', 'estimated-ais-331-365-days',
    'quantity-to-be-charged-ais-365-plus-days', 'estimated-ais-365-plus-days', 'historical-days-of-supply', 'fba-minimum-inventory-level',
    'fba-inventory-level-health-status', 'Recommended ship-in quantity', 'Recommended ship-in date', 'Last updated date for Historical Days of Supply',
    'Exempted from Low-Inventory-Level fee?', 'Low-Inventory-Level fee applied in current week?', 'Short term historical days of supply',
    'Long term historical days of supply', 'Inventory age snapshot date', 'Inventory Supply at FBA', 'Reserved FC Processing',
    'Reserved Customer Order', 'Reserved Staging', 'Total Days of Supply (including units from open shipments)', 'supplier',
    'is-seasonal-in-next-3-months', 'season-name', 'season-start-date', 'season-end-date', 'Fulfillment Service and Programs',
]
assert len(PLAN_HEADER) == 96

PRICE = {'T01': 19.99, 'T02': 15.99, 'T03': 13.99, 'L01': 22.99, 'L02': 29.99, 'L03': 25.99}
ENGLISH = {
    'T01': "Kids LCD Writing Tablet", 'T02': "Kids Toy Phone", 'T03': "Magnetic Drawing Board",
    'L01': "LED Strip Lights", 'L02': "Smart Ambient Light", 'L03': "Galaxy Star Projector",
}


def num(s):
    s = (s or '').replace(',', '').strip()
    return float(s) if s else 0.0


def inventory():
    rows = list(csv.DictReader(open(os.path.join(HERE, 'lx_fba_stock_2026-11-30.csv'), encoding='utf-8-sig')))
    out = {'toys': [], 'lights': []}
    for r in rows:
        shop = 'toys' if r['仓库'].startswith('玩具店') else 'lights'
        code = r['MSKU'][:3]
        ages = [num(r[k]) for k in ['0-30天库龄', '31-60天库龄', '61-90天库龄', '91-180天库龄', '181-270天库龄', '271-330天库龄', '331-365天库龄', '365天以上库龄']]
        total = sum(ages)
        avail = num(r['FBA可售'])
        days = num(r['历史供货天数']) or 60
        week_sales = round(avail / days * 7) if days else 0
        # 库龄后移 7 天：每段约 7/段宽 的量进入下一段；一周销量从新库龄扣（滞销的老库存卖不动）
        width = [30, 30, 30, 90, 90, 60, 35, 10_000]
        moved = [0.0] * 8
        for i in range(7, -1, -1):
            shift = 0 if i == 7 else round(ages[i] * 7 / width[i])
            moved[i] += ages[i] - shift
            if i < 7:
                moved[i + 1] += shift
        sold = week_sales
        for i in range(8):
            take = min(sold, moved[i])
            moved[i] -= take
            sold -= take
        # 在途货件一周内到了一半，进 0–30 天
        inbound = num(r['FBA实际在途'])
        arrived = round(inbound / 2)
        moved[0] += arrived
        moved = [max(0, round(x)) for x in moved]
        reserved = round(num(r['FBA预留']))
        unsell = round(num(r['FBA不可售']))
        available = sum(moved) - reserved - unsell
        if available < 0:
            available, reserved = sum(moved) - unsell, 0
        aged181 = sum(moved[4:])
        lx_excess = round(num(r['预计冗余数量']))
        excess = lx_excess + round(aged181 * 0.05) if lx_excess and aged181 else lx_excess
        price = PRICE[code] + (0.5 if r['MSKU'][4] == 'B' else 0)
        storage = round(sum(moved) * 0.0275 * 2.6, 2)  # 约 2.6 立方英尺 / 百件，旺季费率示意
        rec = 'Create removal order' if excess > 0 and aged181 > 0 else ('Create sales' if excess > 0 else ('Restock' if days < 30 else 'No action required'))
        cols = dict.fromkeys(PLAN_HEADER, '')
        cols.update({
            'snapshot-date': SNAP.isoformat(), 'sku': r['MSKU'], 'fnsku': r['FNSKU'], 'asin': r['ASIN'],
            'product-name': f"{ENGLISH[code]} ({'Style ' + r['MSKU'][4]})", 'condition': 'New', 'available': available, 'fc-transfer': 0,
            'pending-removal-quantity': 0, 'inv-age-0-to-90-days': sum(moved[:3]), 'inv-age-91-to-180-days': moved[3],
            'inv-age-181-to-270-days': moved[4], 'inv-age-271-to-365-days': moved[5] + moved[6], 'currency': 'USD',
            'units-shipped-t7': week_sales, 'units-shipped-t30': round(week_sales * 4.3), 'units-shipped-t60': round(week_sales * 8.6),
            'units-shipped-t90': round(week_sales * 12.9), 'alert': 'Low inventory' if days < 30 else '', 'your-price': f'{price:.2f}',
            'sales-price': f'{price:.2f}', 'recommended-action': rec, 'sell-through': f"{num(r['售出率']):.2f}",
            'storage-type': 'Standard', 'marketplace': 'US', 'product-group': 'Toy' if shop == 'toys' else 'Home Improvement',
            'days-of-supply': round(days), 'estimated-excess-quantity': excess,
            'inv-age-0-to-30-days': moved[0], 'inv-age-31-to-60-days': moved[1], 'inv-age-61-to-90-days': moved[2],
            'inv-age-181-to-330-days': moved[4] + moved[5], 'inv-age-331-to-365-days': moved[6], 'inv-age-365-plus-days': moved[7],
            'estimated-storage-cost-next-month': f'{storage:.2f}', 'inbound-quantity': inbound - arrived, 'inbound-working': 0,
            'inbound-shipped': inbound - arrived, 'inbound-received': 0, 'Total Reserved Quantity': reserved, 'unfulfillable-quantity': unsell,
            'historical-days-of-supply': round(days), 'fba-inventory-level-health-status': 'Excess' if excess > 0 else ('Low' if days < 30 else 'Healthy'),
            'Inventory age snapshot date': SNAP.isoformat(), 'Fulfillment Service and Programs': 'FBA',
        })
        out[shop].append(cols)
    for shop, rows_ in out.items():
        path = os.path.join(HERE, f'sp_fba_inventory_{shop}_{SNAP.isoformat()}.txt')
        with open(path, 'w', encoding='utf-8', newline='') as f:
            f.write('\t'.join(PLAN_HEADER) + '\n')
            for c in rows_:
                f.write('\t'.join(str(c[h]) for h in PLAN_HEADER) + '\n')
        print(path, len(rows_))


# ───────── Review 主题 ─────────
# 父体：(子体 A 提及占比系数, 正面主题, 负面主题)；主题 = (名称, 父体提及数, 父体占比%, 星级影响, 类目占比%, 子主题, 摘录, 6 个月占比走势)
TOPICS = {
    'B0TOYT0100': ('Kids LCD Writing Tablet', [
        ('Easy to use', 212, 24.1, 0.21, 18.3, ['simple for toddlers', 'one-button erase'], ['So easy my 3 year old uses it alone.', 'Erase button works great.'], [23.0, 23.5, 24.4, 23.8, 24.0, 24.1]),
        ('Keeps kids busy', 176, 20.0, 0.18, 15.2, ['great for travel'], ['Perfect for road trips.'], [19.0, 19.6, 20.3, 19.8, 20.1, 20.0]),
        ('Value for money', 98, 11.1, 0.09, 12.0, [], ['Great price for two.'], [10.8, 11.3, 11.0, 11.2, 11.0, 11.1]),
    ], [
        ('Screen too dim', 61, 6.9, -0.07, 5.2, ['hard to see in sunlight'], ['Lines are faint in daylight.'], [6.5, 6.8, 7.0, 6.6, 7.1, 6.9]),
        ('Lock button', 34, 3.9, -0.04, 2.1, ['erases by accident'], ['Lock switch slides too easily.'], [3.6, 3.9, 4.0, 3.7, 3.8, 3.9]),
    ]),
    'B0TOYT0200': ('Kids Toy Phone', [
        ('Fun sounds', 143, 19.6, 0.17, 16.0, ['realistic ring'], ['My son loves the ringtones.'], [19.2, 19.8, 19.5, 19.9, 19.4, 19.6]),
        ('Cute design', 120, 16.5, 0.12, 14.1, [], ['Looks like a real phone.'], [16.0, 16.3, 16.6, 16.4, 16.8, 16.5]),
    ], [
        ('Stopped working', 119, 16.4, -0.31, 6.0, ['buttons stopped responding', 'speaker died'], ['Stopped working after two weeks.', 'Speaker went silent on day 10.', 'Buttons quit responding.'], [8.7, 8.9, 9.3, 8.8, 9.1, 16.4]),
        ('Battery cover', 58, 8.0, -0.08, 4.4, ['screw strips easily'], ['Battery door screw stripped.'], [7.6, 7.9, 8.2, 7.7, 8.1, 8.0]),
        ('Too loud', 40, 5.5, -0.03, 6.8, [], ['No volume control.'], [5.2, 5.6, 5.4, 5.7, 5.3, 5.5]),
    ]),
    'B0TOYT0300': ('Magnetic Drawing Board', [
        ('Mess free', 88, 21.0, 0.19, 17.5, [], ['No markers, no mess.'], [20.5, 21.2, 20.8, 21.1, 20.9, 21.0]),
    ], [
        ('Pen tether breaks', 29, 6.9, -0.06, 3.0, ['string snaps'], ['Pen string snapped in a week.'], [6.5, 6.6, 7.2, 6.8, 7.0, 6.9]),
    ]),
    'B0LGTL0100': ('LED Strip Lights', [
        ('Bright colors', 260, 22.4, 0.20, 19.0, ['vivid colors'], ['Colors are vibrant.'], [22.0, 22.6, 22.1, 22.8, 22.3, 22.4]),
        ('Easy to install', 190, 16.4, 0.15, 14.2, ['strong adhesive'], ['Took 10 minutes to put up.'], [16.0, 16.5, 16.2, 16.8, 16.1, 16.4]),
    ], [
        ('Adhesive', 102, 8.8, -0.09, 9.5, ['falls off ceiling'], ['Strips fell after a month.'], [8.5, 9.0, 8.7, 9.1, 8.6, 8.8]),
        ('App connectivity', 66, 5.7, -0.06, 7.0, [], ['App drops connection.'], [5.9, 5.6, 5.8, 5.5, 5.8, 5.7]),
    ]),
    'B0LGTL0200': ('Smart Ambient Light', [
        ('Ambience', 180, 23.5, 0.22, 18.0, [], ['Makes the room cozy.'], [23.1, 23.8, 23.3, 23.6, 23.4, 23.5]),
    ], [
        ('Wi-Fi setup', 72, 9.4, -0.10, 8.1, ['2.4GHz only'], ['Only works on 2.4GHz.'], [9.8, 9.6, 9.5, 9.3, 9.6, 9.4]),
    ]),
    'B0LGTL0300': ('Galaxy Star Projector', [
        ('Relaxing', 95, 18.1, 0.16, 15.4, [], ['Helps my kids fall asleep.'], [18.4, 18.0, 18.3, 17.9, 18.2, 18.1]),
    ], [
        ('Brightness', 84, 16.0, -0.22, 7.5, ['dim projection', 'needs dark room'], ['Much dimmer than the pictures.', 'Only visible in a pitch-dark room.'], [15.6, 16.2, 15.8, 16.3, 15.9, 16.0]),
        ('Not as pictured', 70, 13.3, -0.20, 5.8, ['projection area smaller'], ['Stars cover a small patch, not the whole ceiling.'], [13.0, 13.5, 13.1, 13.6, 13.2, 13.3]),
    ]),
}
CHILD_SHARE = {'A': 0.6, 'B': 0.4}


def iso(d, end=False):
    return f"{d.isoformat()}T{'23:59:59.000' if end else '00:00:00.000'}Z"


def reviews():
    topics_out, trends_out = [], []
    for parent, (name, pos, neg) in TOPICS.items():
        for style in ['A', 'B']:
            asin = parent[:8] + style + '0'
            share = CHILD_SHARE[style]

            def topic(t):
                tname, pm, pocc, impact, node, subs, snips, _ = t
                mine = round(pm * share)
                return {
                    'topic': tname,
                    'asinMetrics': {'numberOfMentions': mine, 'occurrencePercentage': round(pocc * (1 + (0.05 if style == 'A' else -0.07)), 2), 'starRatingImpact': round(impact * (1.05 if style == 'A' else 0.92), 3)},
                    'parentAsinMetrics': {'numberOfMentions': pm, 'occurrencePercentage': pocc, 'starRatingImpact': impact},
                    'browseNodeMetrics': {'occurrencePercentage': {'allProducts': node}, 'starRatingImpact': {'allProducts': round(impact * 0.6, 3)}},
                    'childAsinMetrics': {'mostMentions': {'asin': parent[:8] + 'A0', 'numberOfMentions': round(pm * 0.6)}, 'leastMentions': {'asin': parent[:8] + 'B0', 'numberOfMentions': round(pm * 0.4)}},
                    'reviewSnippets': snips[:3],
                    'subtopics': [{'subtopic': sname, 'metrics': {'numberOfMentions': max(1, round(mine * (0.4 - 0.15 * i))), 'occurrencePercentage': round(40 - 15 * i, 2)}, 'reviewSnippets': snips[:1]} for i, sname in enumerate(subs)],
                }

            topics_out.append({
                'asin': asin, 'itemName': f'{name} (Style {style})', 'marketplaceId': 'ATVPDKIKX0DER', 'countryCode': 'US',
                'dateRange': {'startDate': iso(REVIEW_START), 'endDate': iso(REVIEW_END, True)},
                'topics': {'positiveTopics': [topic(t) for t in pos], 'negativeTopics': [topic(t) for t in neg]},
            })

            def trend(t):
                tname, *_rest, series = t
                pts = []
                for m, v in zip(MONTHS, series):
                    y, mo = map(int, m.split('-'))
                    start = date(y, mo, 1)
                    end = (date(y + (mo == 12), mo % 12 + 1, 1) - timedelta(days=1))
                    pts.append({'dateRange': {'startDate': iso(start), 'endDate': iso(end, True)},
                                'asinMetrics': {'occurrencePercentage': round(v * (1.04 if style == 'A' else 0.95), 2)},
                                'parentAsinMetrics': {'occurrencePercentage': v},
                                'browseNodeMetrics': {'occurrencePercentage': {'allProducts': round(v * 0.55, 2)}}})
                return {'topic': tname, 'trendMetrics': list(reversed(pts))}  # 接口按月份倒序

            trends_out.append({
                'asin': asin, 'itemName': f'{name} (Style {style})', 'marketplaceId': 'ATVPDKIKX0DER', 'countryCode': 'US',
                'dateRange': {'startDate': iso(date(2026, 6, 1)), 'endDate': iso(REVIEW_END, True)},
                'reviewTrends': {'positiveTopics': [trend(t) for t in pos], 'negativeTopics': [trend(t) for t in neg]},
            })
    for fname, data in [(f'review_topics_{REVIEW_END.isoformat()}.json', topics_out), (f'review_trends_{REVIEW_END.isoformat()}.json', trends_out)]:
        path = os.path.join(HERE, fname)
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
            f.write('\n')
        print(path, len(data))


if __name__ == '__main__':
    inventory()
    reviews()
