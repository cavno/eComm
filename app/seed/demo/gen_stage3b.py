#!/usr/bin/env python3
"""
阶段 3 ①（下）逐单计提台账 Demo 数据生成器（虚构数据，可重复生成）：
  shipments_toys_2026-11.txt / shipments_lights_2026-11.txt
  按亚马逊 Amazon Fulfilled Shipments 报告的公开格式（制表符分隔）；买家 / 收件人姓名、邮箱、电话、地址等列留空。

由 gen_stage3a.py 生成的结算交易明细反推：每个订单行的发货时间 = 结算发布时间 − 0–96 小时（月初少量订单因此是 10 月发货）。

演示信号（逐单台账应当能看出来）：
  ① 11 月 30 日晚发货的订单尚未结算 → 在途
  ② 灯具店 4 个订单行 11 月上旬发货、至今没有结算 → 超期未结算（待办派给财务）
  ③ 灯具店新 MSKU L09-X-US 的订单没有发货记录（自发货）→ 无发货记录
  ④ 11 月 1–3 日结算的部分订单是 10 月发货 → 前期发货、本月结算（计提转回）

用法：python3 gen_stage3b.py（需先运行 gen_stage3a.py）
"""
import csv
import hashlib
import os
from datetime import datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
SHOPS = {'玩具店-US': ('settlement_toys_2026-11.csv', 'shipments_toys_2026-11.txt'), '灯具店-US': ('settlement_lights_2026-11.csv', 'shipments_lights_2026-11.txt')}
HEADER = ['amazon-order-id', 'merchant-order-id', 'shipment-id', 'shipment-item-id', 'amazon-order-item-id', 'merchant-order-item-id', 'purchase-date',
          'payments-date', 'shipment-date', 'reporting-date', 'buyer-email', 'buyer-name', 'buyer-phone-number', 'sku', 'product-name', 'quantity-shipped',
          'currency', 'item-price', 'item-tax', 'shipping-price', 'shipping-tax', 'gift-wrap-price', 'gift-wrap-tax', 'ship-service-level', 'recipient-name',
          'ship-address-1', 'ship-address-2', 'ship-address-3', 'ship-city', 'ship-state', 'ship-postal-code', 'ship-country', 'ship-phone-number',
          'bill-address-1', 'bill-address-2', 'bill-address-3', 'bill-city', 'bill-state', 'bill-postal-code', 'bill-country', 'item-promotion-discount',
          'ship-promotion-discount', 'carrier', 'tracking-number', 'estimated-arrival-date', 'fulfillment-center-id', 'fulfillment-channel', 'sales-channel']
FCS = ['ONT8', 'LGB8', 'SMF3', 'IND9', 'MDW2', 'TEB9', 'ABE8', 'CLT2']


def rnd(*key):
    h = hashlib.md5('|'.join(map(str, key)).encode('utf-8')).hexdigest()
    return int(h[:8], 16) / 0xFFFFFFFF


def num(s):
    return float((s or '0').replace(',', ''))


def parse_time(s):
    return datetime.strptime(s.replace(' PST', ''), '%b %d, %Y %I:%M:%S %p')


def iso(t):
    return t.strftime('%Y-%m-%dT%H:%M:%S-08:00')


def oid(*key):
    h = hashlib.md5('|'.join(map(str, key)).encode()).hexdigest()
    return f'11{int(h[0], 16) % 4 + 1}-{int(h[1:8], 16) % 10**7:07d}-{int(h[8:15], 16) % 10**7:07d}'


def line(order, sku, title, qty, price, ship, promo, t, k):
    rec = {h: '' for h in HEADER}
    rec.update({
        'amazon-order-id': order, 'merchant-order-id': order, 'shipment-id': 'D' + hashlib.md5(f'{order}|s'.encode()).hexdigest()[:8].upper(),
        'shipment-item-id': 'D' + hashlib.md5(f'{order}|{sku}|{k}'.encode()).hexdigest()[:9].upper(),
        'amazon-order-item-id': str(int(hashlib.md5(f'{order}|{sku}'.encode()).hexdigest()[:12], 16) % 10**14),
        'purchase-date': iso(t - timedelta(hours=6 + int(rnd('p', order) * 30))), 'payments-date': iso(t - timedelta(hours=6)),
        'shipment-date': iso(t), 'reporting-date': iso(t + timedelta(hours=2)), 'sku': sku, 'product-name': title, 'quantity-shipped': str(qty),
        'currency': 'USD', 'item-price': f'{price:.2f}', 'shipping-price': f'{ship:.2f}', 'item-promotion-discount': f'{abs(promo):.2f}' if promo else '',
        'ship-service-level': 'Standard', 'ship-country': 'US', 'carrier': 'AMZN_US', 'fulfillment-center-id': FCS[int(rnd('fc', order) * len(FCS)) % len(FCS)],
        'fulfillment-channel': 'Amazon', 'sales-channel': 'Amazon.com',
    })
    return t, rec


for shop, (src, dst) in SHOPS.items():
    rows = list(csv.reader(open(os.path.join(HERE, src), encoding='utf-8')))
    hdr = rows[7]
    out = []
    by_sku = {}
    for r in rows[8:]:
        d = dict(zip(hdr, r))
        if d['type'] != 'Order':
            continue
        if d['sku'] == 'L09-X-US':  # ③ 自发货：没有 FBA 发货记录
            continue
        t = parse_time(d['date/time'])
        x = rnd('lag', d['order id'], d['sku'])
        lag = x * 12 if x < 0.7 else 12 + (x - 0.7) / 0.25 * 36 if x < 0.95 else 48 + (x - 0.95) / 0.05 * 48
        out.append(line(d['order id'], d['sku'], d['description'], int(d['quantity']), num(d['product sales']), num(d['shipping credits']),
                        num(d['promotional rebates']), t - timedelta(hours=lag), 0))
        by_sku.setdefault(d['sku'], (d['description'], num(d['product sales']) / max(int(d['quantity']), 1)))
    # ① 在途：11 月 30 日晚发货，结算在 12 月
    skus = sorted(by_sku)
    for i in range(24):
        sku = skus[i % len(skus)]
        title, unit = by_sku[sku]
        q = 1 + int(rnd('tq', shop, i) * 3)
        t = datetime(2026, 11, 30, 18) + timedelta(minutes=int(rnd('tt', shop, i) * 340))
        out.append(line(oid('transit', shop, i), sku, title, q, round(unit * q, 2), 0, 0, t, 0))
    # ② 超期未结算（灯具店）
    if shop == '灯具店-US':
        for i, (day, sku) in enumerate([(6, 'L01-A-US'), (7, 'L02-A-US'), (8, 'L02-B-US'), (9, 'L01-B-US')]):
            title, unit = by_sku[sku]
            out.append(line(oid('lost', shop, i), sku, title, 2, round(unit * 2, 2), 0, 0, datetime(2026, 11, day, 10, 15 + i), 0))
    out.sort(key=lambda x: (x[0], x[1]['amazon-order-id']))
    with open(os.path.join(HERE, dst), 'w', encoding='utf-8', newline='') as f:
        w = csv.writer(f, delimiter='\t', lineterminator='\n', quoting=csv.QUOTE_NONE, escapechar='\\')
        w.writerow(HEADER)
        for _, rec in out:
            w.writerow([rec[h] for h in HEADER])
    print(f'{dst}: {len(out)} 行')
