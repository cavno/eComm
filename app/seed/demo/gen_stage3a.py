#!/usr/bin/env python3
"""
阶段 3 ① 结算中心 Demo 数据生成器（虚构数据，可重复生成）：
  settlement_toys_2026-11.csv / settlement_lights_2026-11.csv
  按亚马逊美国站 Date Range Transaction Report（Payments → Reports Repository → Transaction）的公开格式：
  7 行说明 + 表头 + 一行一笔交易（Order / Refund / Service Fee / FBA Inventory Fee / Adjustment / Transfer…），金额为美元。

由 04 号销售明细（42 列，人民币，结算口径）2026-11 的各 MSKU 行反推：订单、退款逐笔拆分；
广告、仓储、优惠券等账户级费用按店铺合计成若干行（不带 MSKU）。汇率 7.10。

演示信号（对账页应当能看出来）：
  ① 灯具店 L02-A-US（智能氛围灯）最后 3 笔退款还没结算 → 父 ASIN 与店铺层“退款金额 / 退款量”差异
  ② 灯具店有 24 件订单的 MSKU L09-X-US 不在主数据（领星也没统计）→ 未匹配 MSKU + 店铺层销售额差异
  ③ 玩具店一笔 Liquidations（清货收入）没有归类规则 → 未分类
  ④ 灯具店第 2 个结算周期回款比净额少 1,500 美元（预留金）→ 回款差额；第 3 个周期未关闭 → 未回款

用法：python3 gen_stage3a.py [04 号销售明细路径]
不依赖第三方库；随机性来自 MD5，结果只取决于输入文件。
"""
import csv
import hashlib
import os
import sys
from collections import defaultdict
from datetime import date, datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, '../../../eComm-OS-handoff/04_demo_data/04_销售明细_2026-09至2026-11.csv')
PERIOD = '2026-11'
FX = 7.10
FILES = {'玩具店-US': ('settlement_toys_2026-11.csv', '2489165', 'TOY'), '灯具店-US': ('settlement_lights_2026-11.csv', '2489173', 'LGT')}
# 结算周期：每两周一次（11-01–11-14、11-15–11-28 已关闭并转账；11-29 起的周期未关闭）
CYCLES = [(date(2026, 11, 1), date(2026, 11, 14)), (date(2026, 11, 15), date(2026, 11, 28)), (date(2026, 11, 29), date(2026, 12, 12))]
TAX_RATE = 0.07

HEADER = ['date/time', 'settlement id', 'type', 'order id', 'sku', 'description', 'quantity', 'marketplace', 'account type', 'fulfillment',
          'order city', 'order state', 'order postal', 'tax collection model', 'product sales', 'product sales tax', 'shipping credits',
          'shipping credits tax', 'gift wrap credits', 'giftwrap credits tax', 'Regulatory Fee', 'Tax On Regulatory Fee', 'promotional rebates',
          'promotional rebates tax', 'marketplace withheld tax', 'selling fees', 'fba fees', 'other transaction fees', 'other', 'total']
AMOUNTS = HEADER[14:-1]
PREAMBLE = [
    'Includes Amazon Marketplace, Fulfillment by Amazon (FBA), and Amazon Webstore transactions',
    'All amounts in USD, unless specified',
    'Definitions:',
    'Sales tax collected: Includes sales tax collected from buyers for product sales, shipping, and gift wrap.',
    'Selling fees: Includes variable closing fees and referral fees.',
    'Other transaction fees: Includes shipping chargebacks, shipping holdbacks, per-item fees  and sales tax collection fees.',
    'Other: Includes non-order transaction amounts. For more details, see the "Type" and "Description" columns for each order ID.',
]
STATES = [('Los Angeles', 'CA', '90012'), ('Houston', 'TX', '77002'), ('Brooklyn', 'NY', '11201'), ('Seattle', 'WA', '98101'), ('Miami', 'FL', '33130'),
          ('Chicago', 'IL', '60601'), ('Denver', 'CO', '80202'), ('Phoenix', 'AZ', '85004'), ('Atlanta', 'GA', '30303'), ('Columbus', 'OH', '43215')]


def rnd(*key):
    h = hashlib.md5('|'.join(map(str, key)).encode('utf-8')).hexdigest()
    return int(h[:8], 16) / 0xFFFFFFFF


def split_exact(total, weights, nd=2):
    s = sum(weights)
    parts = [round(total * w / s, nd) for w in weights]
    parts[-1] = round(total - sum(parts[:-1]), nd)
    return parts


def usd(cny):
    return round(float(cny or 0) / FX, 2)


def days_of(raw):
    a, b = raw.split('~') if '~' in raw else (raw, raw)
    d0, d1 = date.fromisoformat(a), date.fromisoformat(b)
    return [d0 + timedelta(i) for i in range((d1 - d0).days + 1)]


def stamp(d, *key):
    secs = int(rnd('t', *key) * 86399)
    t = datetime(d.year, d.month, d.day) + timedelta(seconds=secs)
    h12 = t.hour % 12 or 12
    return t, f"{t.strftime('%b')} {t.day}, {t.year} {h12}:{t.minute:02d}:{t.second:02d} {'AM' if t.hour < 12 else 'PM'} PST"


def money(v):
    return '0' if abs(v) < 0.005 else f'{v:,.2f}'


rows = [r for r in csv.DictReader(open(SRC, encoding='utf-8-sig')) if r['日期'].startswith(PERIOD)]
out = defaultdict(list)  # shop → [(datetime, row dict)]


def txn(shop, d, key, typ, order_id='', sku='', desc='', qty='', vals=None, acct='', city=None):
    vals = vals or {}
    t, s = stamp(d, shop, key)
    rec = {h: '' for h in HEADER}
    rec.update({'date/time': s, 'type': typ, 'order id': order_id, 'sku': sku, 'description': desc, 'quantity': qty,
                'marketplace': 'amazon.com' if typ in ('Order', 'Refund', 'Adjustment') else '', 'account type': acct,
                'fulfillment': 'Amazon' if typ in ('Order', 'Refund') else '', 'tax collection model': 'MarketplaceFacilitator' if typ in ('Order', 'Refund') else ''})
    if city:
        rec['order city'], rec['order state'], rec['order postal'] = city
    tot = 0.0
    for h in AMOUNTS:
        v = round(vals.get(h, 0.0), 2)
        tot += v
        rec[h] = v
    rec['total'] = round(tot, 2)
    out[shop].append((t, rec))


def order_id(*key):
    h = hashlib.md5('|'.join(map(str, key)).encode()).hexdigest()
    return f'11{int(h[0], 16) % 4 + 1}-{int(h[1:8], 16) % 10**7:07d}-{int(h[8:15], 16) % 10**7:07d}'


def orders_for(shop, msku, title, days, units, cols, tag='o'):
    """把一行 MSKU × 区间拆成逐笔订单：数量 1–9（Demo 控制文件体积），金额按数量拆分并保证合计精确。"""
    qs, k = [], 0
    while sum(qs) < units:
        x = rnd(tag, msku, days[0], k)
        q = 1 if x < 0.2 else 2 if x < 0.45 else 3 if x < 0.65 else 4 + int(rnd('q', msku, days[0], k) * 6)
        qs.append(min(q, units - sum(qs)))
        k += 1
    split = {h: split_exact(v, qs) for h, v in cols.items()}
    for i, q in enumerate(qs):
        d = days[min(int(rnd('d', tag, msku, days[0], i) * len(days)), len(days) - 1)]
        vals = {h: split[h][i] for h in cols}
        vals['product sales tax'] = round(vals.get('product sales', 0) * TAX_RATE, 2)
        vals['marketplace withheld tax'] = -vals['product sales tax']
        city = STATES[int(rnd('c', tag, msku, i) * len(STATES)) % len(STATES)]
        txn(shop, d, (tag, msku, days[0], i), 'Order', order_id(shop, msku, days[0], i), msku, title, q, vals, 'Standard Orders', city)


for r in rows:
    shop, msku, title = r['店铺'], r['MSKU'], r['品名']
    days = days_of(r['日期'])
    orders_for(shop, msku, title, days, int(float(r['销量'])), {
        'product sales': usd(r['销售额']), 'shipping credits': usd(r['买家运费']), 'promotional rebates': usd(r['促销折扣']),
        'selling fees': usd(r['平台费']), 'fba fees': usd(r['FBA发货费']), 'other transaction fees': usd(r['其他订单费用']), 'other': usd(r['其它收入']),
    })
    # 退款：逐件，金额按件拆分；演示 ①：L02-A-US 最后 3 笔退款下期才结算
    ru = int(float(r['退款量']))
    if ru:
        parts = split_exact(usd(r['退款金额']), [1] * ru)
        held = 3 if msku == 'L02-A-US' else 0
        for i in range(ru - held):
            d = days[min(int(rnd('rd', msku, days[0], i) * len(days)), len(days) - 1)]
            tax = round(parts[i] * TAX_RATE, 2)
            txn(shop, d, ('r', msku, days[0], i), 'Refund', order_id('r', shop, msku, days[0], i), msku, title, 1,
                {'product sales': parts[i], 'product sales tax': tax, 'marketplace withheld tax': -tax}, 'Standard Orders')
    fr = usd(r['FBA库存赔偿'])
    if fr:
        txn(shop, days[len(days) // 2], ('fr', msku, days[0]), 'Adjustment', '', msku, 'FBA Inventory Reimbursement - Lost:Warehouse', 1 + int(fr > 50), {'other': fr})

# 账户级费用（不带 MSKU）：店铺合计后拆成若干行
by_shop = defaultdict(lambda: defaultdict(float))
for r in rows:
    for h in ('广告费', '月仓储', '长期仓储', '推广费', '平台其他费', '入库配置费', 'FBA销毁费', 'FBA移除费', '其他仓储费', '调整费'):
        by_shop[r['店铺']][h] += float(r[h] or 0)
D = lambda d: date(2026, 11, d)
for shop, t in by_shop.items():
    for i, (d, v) in enumerate(zip([D(3), D(10), D(17), D(24), D(30)], split_exact(usd(t['广告费']), [0.17, 0.18, 0.2, 0.25, 0.2]))):
        txn(shop, d, ('ad', i), 'Service Fee', '', '', 'Cost of Advertising', '', {'other transaction fees': v})
    if t['月仓储']:
        txn(shop, D(7), 'st', 'FBA Inventory Fee', '', '', 'FBA storage fee', '', {'other': usd(t['月仓储'])})
    if t['长期仓储']:
        txn(shop, D(15), 'lt', 'FBA Inventory Fee', '', '', 'FBA Long-Term Storage Fee', '', {'other': usd(t['长期仓储'])})
    for h, desc in (('FBA销毁费', 'FBA Disposal Fee'), ('FBA移除费', 'FBA Removal Order: Return Fee'), ('其他仓储费', 'FBA Inventory Storage Overage Fee'), ('调整费', 'Fee Adjustment')):
        if abs(t[h]) > 0.004:
            txn(shop, D(20), h, 'FBA Inventory Fee' if h != '调整费' else 'Adjustment', '', '', desc, '', {'other': usd(t[h])})
    cp, ld = split_exact(usd(t['推广费']), [0.6, 0.4])
    txn(shop, D(12), 'cp', 'Service Fee', '', '', 'Coupon Redemption Fee: Holiday Savings', '', {'other transaction fees': cp})
    txn(shop, D(26), 'ld', 'Service Fee', '', '', 'Lightning Deal Fee', '', {'other transaction fees': ld})
    txn(shop, D(2), 'sub', 'Service Fee', '', '', 'Subscription', '', {'other transaction fees': usd(t['平台其他费'])})
    for i, (d, v) in enumerate(zip([D(4), D(13), D(22)], split_exact(usd(t['入库配置费']), [0.3, 0.3, 0.4]))):
        txn(shop, d, ('ip', i), 'FBA Inventory Fee', '', '', 'FBA Inbound Placement Service Fee', '', {'other': v})

# 演示 ②：主数据里没有的新 MSKU（领星也没统计）
orders_for('灯具店-US', 'L09-X-US', 'Smart Night Light Mini (new listing)', [D(d) for d in range(18, 29)], 24,
           {'product sales': 719.76, 'selling fees': -107.96, 'fba fees': -98.16})
# 演示 ③：没有归类规则的交易类型
txn('玩具店-US', D(21), 'liq', 'Liquidations', '', '', 'Liquidations Proceeds', '', {'other': 85.40})

# 结算编号 + 转账（演示 ④：灯具店第 2 期回款少 1,500 美元预留金）
for shop, recs in out.items():
    fname, base, _ = FILES[shop]
    sid = lambda i: f'{base}{i + 1:04d}'
    net = defaultdict(float)
    for t, rec in recs:
        i = next(k for k, (a, b) in enumerate(CYCLES) if a <= t.date() <= b)
        rec['settlement id'] = sid(i)
        net[i] += rec['total']
    for i in (0, 1):
        reserve = 1500.0 if (shop == '灯具店-US' and i == 1) else 0.0
        amt = -round(net[i] - reserve, 2)
        txn(shop, CYCLES[i][1] + timedelta(1), ('tr', i), 'Transfer', '', '', 'To account ending in: 042', '', {'other': amt})
        recs[-1][1]['settlement id'] = sid(i)

for shop, recs in out.items():
    fname = FILES[shop][0]
    recs.sort(key=lambda x: (x[0], x[1]['type'], x[1]['order id']))
    with open(os.path.join(HERE, fname), 'w', encoding='utf-8', newline='') as f:
        w = csv.writer(f, quoting=csv.QUOTE_ALL, lineterminator='\n')
        for p in PREAMBLE:
            w.writerow([p])
        w.writerow(HEADER)
        for _, rec in recs:
            w.writerow([money(rec[h]) if h in AMOUNTS or h == 'total' else rec[h] for h in HEADER])
    print(f'{fname}: {len(recs)} 行')
