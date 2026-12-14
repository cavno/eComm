#!/usr/bin/env python3
"""
阶段 3 ③ 客服与账户健康 Demo 数据生成器（虚构数据，可重复生成）。全部按亚马逊 SP-API 报告的公开格式：
  cs_feedback_toys_2026-09_11.txt / cs_feedback_lights_2026-09_11.txt   GET_SELLER_FEEDBACK_DATA（制表符，Date 为 月/日/年）
  cs_fba_returns_toys_2026-09_11.txt / cs_fba_returns_lights_2026-09_11.txt   GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA
  cs_mfn_returns_lights_2026-09_11.txt   GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE（33 列，只有自发货 L09-X-US）
  cs_health_v2_{toys,lights}_2026-{09,10,11}.json   GET_V2_SELLER_PERFORMANCE_REPORT（accountHealthReport-2020-11-18 结构）
  cs_health_v1_{toys,lights}_2026-{09,10,11}.xml    GET_V1_SELLER_PERFORMANCE_REPORT（只放回复时效；元素名取自官方字段说明，嵌套为示意）

退货量取 04 号销售明细的“退款量”（FBA 退货基本都先退款）。买家个人信息一律不生成（Rater Email 用亚马逊的停用占位值）。

演示信号：
  ① 灯具店 11 月买家消息 24 小时回复率 88%（低于 90% 门槛）；玩具店 97% 以上
  ② 灯具店 11 月下旬 6 条差评 / 中评未回复 → 待办派给 E603 何客服
  ③ 灯具店自发货 L09-X-US 只有二十几单，一笔 A-to-Z 索赔就让 MFN 的 ODR 超过 1%（BAD）
  ④ 儿童玩具手机（东莞启明供货）退货里质量类（DEFECTIVE / QUALITY_UNACCEPTABLE）占六成，与入库次品率高对得上
  ⑤ 星空投影灯退货率约 6%，原因以 NOT_AS_DESCRIBED 为主（亮度 / 投影范围与图片不符）→ 回流开发

用法：python3 gen_stage3d.py [04 号销售明细路径]
"""
import csv
import hashlib
import json
import os
import sys
from collections import defaultdict
from datetime import date, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, '../../../eComm-OS-handoff/04_demo_data/04_销售明细_2026-09至2026-11.csv')
SHOPS = {'玩具店-US': 'toys', '灯具店-US': 'lights'}
MONTHS = ['2026-09', '2026-10', '2026-11']
MARKET = 'ATVPDKIKX0DER'
FCS = ['ONT8', 'LGB8', 'SMF3', 'IND9', 'MDW2', 'TEB9']


def rnd(*key):
    h = hashlib.md5('|'.join(map(str, key)).encode('utf-8')).hexdigest()
    return int(h[:8], 16) / 0xFFFFFFFF


def pick(seq, *key):
    return seq[int(rnd(*key) * len(seq)) % len(seq)]


def oid(*key):
    h = hashlib.md5('|'.join(map(str, key)).encode()).hexdigest()
    return f'11{int(h[0], 16) % 4 + 1}-{int(h[1:8], 16) % 10**7:07d}-{int(h[8:15], 16) % 10**7:07d}'


def month_days(p):
    y, m = int(p[:4]), int(p[5:])
    d = date(y, m, 1)
    out = []
    while d.month == m:
        out.append(d)
        d += timedelta(days=1)
    return out


def last_day(p):
    return month_days(p)[-1]


def write_tsv(name, header, rows):
    with open(os.path.join(HERE, name), 'w', encoding='utf-8', newline='') as f:
        w = csv.writer(f, delimiter='\t', lineterminator='\n')
        w.writerow(header)
        for r in rows:
            w.writerow([r.get(h, '') for h in header])


sales = list(csv.DictReader(open(SRC, encoding='utf-8-sig')))
units = defaultdict(float)   # (shop, period) → 销量
refunds = defaultdict(float)  # (shop, period, msku, asin) → 退款量
for r in sales:
    p = r['日期'][:7]
    units[(r['店铺'], p)] += float(r['销量'])
    refunds[(r['店铺'], p, r['MSKU'], r['ASIN'])] += float(r['退款量'])

# ───────────── 退货（FBA） ─────────────
# 原因组合按父 ASIN：T02 玩具手机质量问题多；L03 星空投影灯与描述不符多；其余正常分布
REASONS = {
    'T02': [('DEFECTIVE', 0.42), ('QUALITY_UNACCEPTABLE', 0.18), ('UNWANTED_ITEM', 0.2), ('NOT_AS_DESCRIBED', 0.08), ('ORDERED_WRONG_ITEM', 0.07), ('DAMAGED_BY_CARRIER', 0.05)],
    'L03': [('NOT_AS_DESCRIBED', 0.45), ('UNWANTED_ITEM', 0.2), ('DEFECTIVE', 0.15), ('SWITCHEROO', 0.05), ('FOUND_BETTER_PRICE', 0.1), ('DAMAGED_BY_CARRIER', 0.05)],
    '*': [('UNWANTED_ITEM', 0.35), ('DEFECTIVE', 0.15), ('NOT_AS_DESCRIBED', 0.12), ('ORDERED_WRONG_ITEM', 0.1), ('FOUND_BETTER_PRICE', 0.1),
          ('NO_REASON_GIVEN', 0.08), ('DAMAGED_BY_CARRIER', 0.05), ('MISSED_ESTIMATED_DELIVERY', 0.05)],
}
COMMENTS = {
    'DEFECTIVE': ['Stopped working after two days', 'Screen does not erase', 'Speaker crackles', 'Will not turn on'],
    'QUALITY_UNACCEPTABLE': ['Plastic feels cheap and cracked', 'Buttons stuck'],
    'NOT_AS_DESCRIBED': ['Much dimmer than the pictures', 'Projection area is tiny', 'Colors not as shown'],
    'UNWANTED_ITEM': ['', '', 'Gift not needed'],
}
DISPOSITIONS = [('SELLABLE', 0.55), ('CUSTOMER_DAMAGED', 0.2), ('DEFECTIVE', 0.15), ('CARRIER_DAMAGED', 0.05), ('DAMAGED', 0.05)]


def weighted(options, *key):
    x = rnd(*key)
    acc = 0
    for v, w in options:
        acc += w
        if x <= acc:
            return v
    return options[-1][0]


fba_header = ['return-date', 'order-id', 'sku', 'asin', 'fnsku', 'product-name', 'quantity', 'fulfillment-center-id', 'detailed-disposition', 'reason',
              'status', 'license-plate-number', 'customer-comments']
fba_rows = defaultdict(list)
names = {r['MSKU']: r['品名'] for r in sales}
for (shop, p, msku, asin), q in sorted(refunds.items()):
    fam = msku[:3]
    opts = REASONS.get(fam, REASONS['*'])
    days = month_days(p)
    for i in range(int(round(q))):
        reason = weighted(opts, 'r', msku, p, i)
        disp = 'DEFECTIVE' if reason in ('DEFECTIVE', 'QUALITY_UNACCEPTABLE') and rnd('dd', msku, p, i) < 0.7 else weighted(DISPOSITIONS, 'd', msku, p, i)
        d = days[int(rnd('day', msku, p, i) * len(days)) % len(days)]
        com = pick(COMMENTS.get(reason, ['']), 'c', msku, p, i) if rnd('hc', msku, p, i) < 0.5 else ''
        fba_rows[shop].append({
            'return-date': f'{d.isoformat()}T{8 + int(rnd("h", msku, p, i) * 12):02d}:15:00+00:00', 'order-id': oid('ret', shop, msku, p, i), 'sku': msku,
            'asin': asin, 'fnsku': 'X00' + hashlib.md5(msku.encode()).hexdigest()[:7].upper(), 'product-name': names[msku], 'quantity': 1,
            'fulfillment-center-id': pick(FCS, 'fc', msku, p, i), 'detailed-disposition': disp, 'reason': reason, 'status': 'Unit returned to inventory',
            'license-plate-number': 'LPN' + hashlib.md5(f'{shop}|{msku}|{p}|{i}'.encode()).hexdigest()[:9].upper(), 'customer-comments': com,
        })
for shop, tag in SHOPS.items():
    write_tsv(f'cs_fba_returns_{tag}_2026-09_11.txt', fba_header, sorted(fba_rows[shop], key=lambda r: (r['return-date'], r['license-plate-number'])))

# ───────────── 退货（自发货，灯具店 L09-X-US） ─────────────
mfn_header = ['Order ID', 'Order date', 'Return request date', 'Return request status', 'Amazon RMA ID', 'Merchant RMA ID', 'Label type', 'Label cost',
              'Currency code', 'Return carrier', 'Tracking ID', 'Label to be paid by', 'A-to-Z Claim', 'Is prime', 'ASIN', 'Merchant SKU', 'Item Name',
              'Return quantity', 'Return Reason', 'In policy', 'Return type', 'Resolution', 'Invoice number', 'Return delivery date', 'Order Amount',
              'Order quantity', 'SafeT Action reason', 'SafeT claim id', 'SafeT claim state', 'SafeT claim creation time', 'SafeT claim reimbursement amount',
              'Refunded Amount', 'Order Item ID']
mfn = []
for i, (d, reason, atoz) in enumerate([(date(2026, 11, 9), 'Item defective or doesn\'t work', 'N'), (date(2026, 11, 18), 'Inaccurate website description', 'N'),
                                        (date(2026, 11, 24), 'Item defective or doesn\'t work', 'Y')]):
    o = oid('mfn', i)
    mfn.append({
        'Order ID': o, 'Order date': (d - timedelta(days=9)).isoformat(), 'Return request date': d.isoformat(),
        'Return request status': 'Approved' if atoz == 'N' else 'Closed', 'Amazon RMA ID': f'DRmb{int(rnd("rma", i) * 1e8):08d}', 'Label type': 'AmazonUnPaidLabel',
        'Label cost': '0', 'Currency code': 'USD', 'A-to-Z Claim': atoz, 'Is prime': 'N', 'ASIN': 'B0LGTL0900', 'Merchant SKU': 'L09-X-US',
        'Item Name': '桌面阅读灯（自发货试销）', 'Return quantity': 1, 'Return Reason': reason, 'In policy': 'Y', 'Return type': 'C-Returns',
        'Resolution': 'StandardRefund', 'Order Amount': '29.99', 'Order quantity': 1, 'Refunded Amount': '29.99' if atoz == 'N' else '29.99',
        'Order Item ID': str(int(hashlib.md5(o.encode()).hexdigest()[:12], 16) % 10**14),
    })
write_tsv('cs_mfn_returns_lights_2026-09_11.txt', mfn_header, mfn)

# ───────────── Feedback ─────────────
FB_TEXT = {
    1: ['Item broke in a week, seller did not reply', 'Never received, very disappointed', 'Arrived damaged'],
    2: ['Product works but much smaller than expected', 'Late delivery', 'Missing parts, had to contact seller'],
    3: ['OK for the price', 'Shipping took longer than promised', 'Average quality'],
}
REPLY = 'Sorry for the trouble. We have contacted you via Buyer-Seller Messaging to arrange a replacement or refund.'
fb_header = ['Date', 'Rating', 'Comments', 'Your Response', 'Order ID', 'Rater Email']
for shop, tag in SHOPS.items():
    rows = []
    for p in MONTHS:
        n = int(units[(shop, p)] * (0.0016 if tag == 'toys' else 0.0024))
        days = month_days(p)
        for i in range(n):
            d = days[int(rnd('fd', shop, p, i) * len(days)) % len(days)]
            rating = 1 if rnd('fr', shop, p, i) < 0.35 else 2 if rnd('fr2', shop, p, i) < 0.5 else 3
            responded = rnd('resp', shop, p, i) < (0.96 if tag == 'toys' else 0.9)
            # ② 灯具店 11 月 22 日之后的差评 / 中评都还没回复
            if tag == 'lights' and p == '2026-11' and d.day >= 22:
                responded = False
            rows.append({'Date': d.strftime('%m/%d/%y'), 'Rating': rating, 'Comments': pick(FB_TEXT[rating], 'ft', shop, p, i),
                         'Your Response': REPLY if responded else '', 'Order ID': oid('fb', shop, p, i), 'Rater Email': 'deprecated@example.invalid', '_d': d})
    rows.sort(key=lambda r: (r['_d'], r['Order ID']))
    write_tsv(f'cs_feedback_{tag}_2026-09_11.txt', fb_header, rows)

# ───────────── 账户健康 V2（JSON） ─────────────
PROFILE = {
    # 每月：(AFN 订单数 60 天, 差评, A-to-Z, 拒付, MFN 订单数, MFN A-to-Z, 迟发率, 取消率, 有效追踪率)
    'toys': {'2026-09': (13200, 14, 2, 0, 0, 0, None, None, None), '2026-10': (14100, 15, 3, 1, 0, 0, None, None, None), '2026-11': (16800, 17, 3, 1, 0, 0, None, None, None)},
    'lights': {'2026-09': (14900, 24, 4, 1, 0, 0, None, None, None), '2026-10': (16300, 31, 6, 1, 0, 0, None, None, None),
               '2026-11': (19100, 44, 8, 2, 24, 1, 0.042, 0.0, 0.958)},
}


def odr_block(frm, to, orders, neg, claims, cb):
    defects = max(0, neg + claims + cb - (1 if neg and claims else 0))
    rate = round(defects / orders, 4) if orders else 0
    return {
        'reportingDateRange': {'reportingDateFrom': frm, 'reportingDateTo': to}, 'orderCount': orders,
        'orderWithDefects': {'count': defects, 'status': 'BAD' if rate > 0.01 else 'GOOD'}, 'claims': {'count': claims, 'status': 'GOOD'},
        'chargebacks': {'count': cb, 'status': 'GOOD'}, 'negativeFeedback': {'count': neg, 'status': 'GOOD'}, 'fulfillmentType': '',
        'status': 'BAD' if rate > 0.01 else 'GOOD', 'rate': rate, 'targetValue': 0.01, 'targetCondition': 'LESS_THAN',
    }


for tag, months in PROFILE.items():
    for p, (afn, neg, claims, cb, mfn_n, mfn_claims, late, cancel, vtr) in months.items():
        to = last_day(p)
        frm = (to - timedelta(days=59)).isoformat()
        to_s = to.isoformat()
        pm = {
            'marketplaceId': MARKET,
            'orderDefectRate': {'afn': {**odr_block(frm, to_s, afn, neg, claims, cb), 'fulfillmentType': 'AFN'}},
            'accountHealthRating': {'reportingDateRange': {'reportingDateFrom': frm, 'reportingDateTo': to_s},
                                    'accountHealthRatingStatus': 'GREAT' if tag == 'toys' or p != '2026-11' else 'GOOD'},
            'listingPolicyViolations': {'reportingDateRange': {'reportingDateFrom': (to - timedelta(days=179)).isoformat(), 'reportingDateTo': to_s},
                                        'defectsCount': 0 if tag == 'toys' else 1, 'status': 'GOOD', 'targetValue': 0, 'targetCondition': 'LESS_THAN'},
        }
        if mfn_n:
            pm['orderDefectRate']['mfn'] = {**odr_block(frm, to_s, mfn_n, 0, mfn_claims, 0), 'fulfillmentType': 'MFN'}
            r30 = (to - timedelta(days=29)).isoformat()
            pm['lateShipmentRate'] = {'reportingDateRange': {'reportingDateFrom': r30, 'reportingDateTo': to_s}, 'orderCount': mfn_n, 'lateShipmentCount': 1,
                                      'status': 'BAD' if late > 0.04 else 'GOOD', 'rate': late, 'targetValue': 0.04, 'targetCondition': 'LESS_THAN'}
            pm['preFulfillmentCancellationRate'] = {'reportingDateRange': {'reportingDateFrom': r30, 'reportingDateTo': to_s}, 'orderCount': mfn_n,
                                                    'cancellationCount': 0, 'status': 'GOOD', 'rate': cancel, 'targetValue': 0.025, 'targetCondition': 'LESS_THAN'}
            pm['validTrackingRate'] = {'reportingDateRange': {'reportingDateFrom': r30, 'reportingDateTo': to_s}, 'shipmentCount': mfn_n, 'validTrackingCount': 23,
                                       'status': 'GOOD', 'rate': vtr, 'targetValue': 0.95, 'targetCondition': 'GREATER_THAN'}
        doc = {'accountStatuses': [{'marketplaceId': MARKET, 'status': 'NORMAL'}], 'performanceMetrics': [pm]}
        with open(os.path.join(HERE, f'cs_health_v2_{tag}_{p}.json'), 'w', encoding='utf-8') as f:
            json.dump(doc, f, ensure_ascii=False, indent=2)
            f.write('\n')

# ───────────── 卖家绩效 V1（XML，买家消息回复时效） ─────────────
CONTACT = {
    # (24 小时内, 超过 24 小时, 超 24 小时未回复, 平均小时)
    'toys': {'2026-09': (352, 6, 1, 8.4), '2026-10': (371, 7, 0, 8.1), '2026-11': (380, 8, 1, 7.9)},
    'lights': {'2026-09': (396, 24, 4, 11.6), '2026-10': (408, 27, 5, 12.3), '2026-11': (420, 46, 9, 15.8)},
}
for tag, months in CONTACT.items():
    for p, (under, over, none, avg) in months.items():
        to = last_day(p)
        xml = f'''<?xml version="1.0" encoding="UTF-8"?>
<sellerPerformanceReports>
  <sellerPerformanceReport>
    <marketplaceId>{MARKET}</marketplaceId>
    <reportingDateRange>
      <reportingDateFrom>{(to - timedelta(days=29)).isoformat()}</reportingDateFrom>
      <reportingDateTo>{to.isoformat()}</reportingDateTo>
    </reportingDateRange>
    <buyerSellerContactResponseTimeMetrics>
      <averageResponseTimeInHours>{avg}</averageResponseTimeInHours>
      <responseUnder24Hours>{under}</responseUnder24Hours>
      <responseTimeGreaterThan24Hours>{over}</responseTimeGreaterThan24Hours>
      <noResponseForContactsOlderThan24Hours>{none}</noResponseForContactsOlderThan24Hours>
    </buyerSellerContactResponseTimeMetrics>
  </sellerPerformanceReport>
</sellerPerformanceReports>
'''
        with open(os.path.join(HERE, f'cs_health_v1_{tag}_{p}.xml'), 'w', encoding='utf-8') as f:
            f.write(xml)

print('ok:', {s: len(v) for s, v in fba_rows.items()}, 'mfn', len(mfn))
