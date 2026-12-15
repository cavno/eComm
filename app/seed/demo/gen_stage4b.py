#!/usr/bin/env python3
"""
SP-API S4（下）订单报告 Demo 数据生成器（虚构数据，可重复生成）：
  orders_toys_2026-11.txt / orders_lights_2026-11.txt
  按亚马逊 Flat File Orders 报告（GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL / BY_LAST_UPDATE_GENERAL）的公开 32 列格式（制表符分隔）。
  这个报告本身不含买家身份信息；收货城市、州、邮编也留空（导入时丢弃）。

由 gen_stage3b.py 的 FBA 发货报告与 gen_stage3a.py 的结算交易反推：
  ① 每个 FBA 发货行 = 一个已发货（Shipped）的 FBA 订单行，下单时间取发货报告的 purchase-date
  ② 灯具店新 MSKU L09-X-US 是自发货（Merchant）：取结算交易里的订单，下单时间 = 结算时间 − 2 天
  ③ 11 月 30 日晚下单、尚未发货的订单（Pending / Unshipped）：发货口径不计，订单报告里能看到
  ④ 少量已取消订单（Cancelled，数量 0）

用法：python3 gen_stage4b.py（需先运行 gen_stage3a.py、gen_stage3b.py）
"""
import csv
import hashlib
import os
from datetime import datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
SHOPS = {
    '玩具店-US': ('shipments_toys_2026-11.txt', 'settlement_toys_2026-11.csv', 'orders_toys_2026-11.txt'),
    '灯具店-US': ('shipments_lights_2026-11.txt', 'settlement_lights_2026-11.csv', 'orders_lights_2026-11.txt'),
}
HEADER = ['amazon-order-id', 'merchant-order-id', 'purchase-date', 'last-updated-date', 'order-status', 'order-item-id', 'fulfillment-channel',
          'sales-channel', 'order-channel', 'ship-service-level', 'product-name', 'sku', 'asin', 'item-status', 'quantity', 'currency', 'item-price',
          'item-tax', 'shipping-price', 'shipping-tax', 'gift-wrap-price', 'gift-wrap-tax', 'item-promotion-discount', 'ship-promotion-discount',
          'ship-city', 'ship-state', 'ship-postal-code', 'ship-country', 'promotion-ids', 'is-business-order', 'purchase-order-number', 'price-designation']
ASIN = {f'{p}0{n}-{v}-US': f'B0{"TOYT" if p == "T" else "LGTL"}0{n}{v}0' for p in 'TL' for n in '123' for v in 'AB'}
ASIN['L09-X-US'] = 'B0LGTL09X0'


def rnd(*key):
    h = hashlib.md5('|'.join(map(str, key)).encode('utf-8')).hexdigest()
    return int(h[:8], 16) / 0xFFFFFFFF


def oid(*key):
    h = hashlib.md5('|'.join(map(str, key)).encode()).hexdigest()
    return f'11{int(h[0], 16) % 4 + 1}-{int(h[1:8], 16) % 10**7:07d}-{int(h[8:15], 16) % 10**7:07d}'


def iso(t):
    return t.strftime('%Y-%m-%dT%H:%M:%S-08:00')


def num(s):
    return float((s or '0').replace(',', ''))


def rec(order, sku, title, qty, price, ship, promo, bought, updated, status, item_status, channel):
    r = {h: '' for h in HEADER}
    r.update({
        'amazon-order-id': order, 'merchant-order-id': order if channel == 'Merchant' else '', 'purchase-date': iso(bought), 'last-updated-date': iso(updated),
        'order-status': status, 'order-item-id': str(int(hashlib.md5(f'{order}|{sku}'.encode()).hexdigest()[:12], 16) % 10**14),
        'fulfillment-channel': channel, 'sales-channel': 'Amazon.com', 'ship-service-level': 'Standard', 'product-name': title, 'sku': sku,
        'asin': ASIN.get(sku, ''), 'item-status': item_status, 'quantity': str(qty), 'currency': 'USD', 'item-price': f'{price:.2f}' if qty else '',
        'shipping-price': f'{ship:.2f}' if qty else '', 'item-promotion-discount': f'{abs(promo):.2f}' if promo else '', 'ship-country': 'US',
        'is-business-order': 'false',
    })
    return r


for shop, (shp, stl, dst) in SHOPS.items():
    out = []
    titles = {}
    for d in csv.DictReader(open(os.path.join(HERE, shp), encoding='utf-8'), delimiter='\t'):
        bought = datetime.fromisoformat(d['purchase-date'][:19])
        shipped = datetime.fromisoformat(d['shipment-date'][:19])
        titles[d['sku']] = (d['product-name'], num(d['item-price']) / max(int(d['quantity-shipped']), 1))
        out.append(rec(d['amazon-order-id'], d['sku'], d['product-name'], int(d['quantity-shipped']), num(d['item-price']), num(d['shipping-price']),
                       -num(d['item-promotion-discount']), bought, shipped, 'Shipped', 'Shipped', 'Amazon'))
    rows = list(csv.reader(open(os.path.join(HERE, stl), encoding='utf-8')))
    hdr = rows[7]
    for r in rows[8:]:
        d = dict(zip(hdr, r))
        if d['type'] == 'Order' and d['sku'] == 'L09-X-US':  # ② 自发货
            t = datetime.strptime(d['date/time'].replace(' PST', ''), '%b %d, %Y %I:%M:%S %p')
            out.append(rec(d['order id'], d['sku'], d['description'], int(d['quantity']), num(d['product sales']), num(d['shipping credits']),
                           num(d['promotional rebates']), t - timedelta(days=2), t - timedelta(days=1), 'Shipped', 'Shipped', 'Merchant'))
    skus = sorted(k for k in titles if k != 'L09-X-US')
    for i in range(18):  # ③ 已下单未发货
        sku = skus[i % len(skus)]
        title, unit = titles[sku]
        q = 1 + int(rnd('pq', shop, i) * 2)
        t = datetime(2026, 11, 30, 20) + timedelta(minutes=int(rnd('pt', shop, i) * 230))
        out.append(rec(oid('pending', shop, i), sku, title, q, round(unit * q, 2), 0, 0, t, t, 'Pending', 'Unshipped', 'Amazon'))
    for i in range(6):  # ④ 已取消
        sku = skus[(i * 3) % len(skus)]
        title, _ = titles[sku]
        t = datetime(2026, 11, 3 + i * 4, 9) + timedelta(minutes=int(rnd('ct', shop, i) * 600))
        out.append(rec(oid('cancel', shop, i), sku, title, 0, 0, 0, 0, t, t + timedelta(hours=3), 'Cancelled', 'Cancelled', 'Amazon'))
    out.sort(key=lambda r: (r['purchase-date'], r['amazon-order-id']))
    with open(os.path.join(HERE, dst), 'w', encoding='utf-8', newline='') as f:
        w = csv.writer(f, delimiter='\t', lineterminator='\n', quoting=csv.QUOTE_NONE, escapechar='\\')
        w.writerow(HEADER)
        for r in out:
            w.writerow([r[h] for h in HEADER])
    print(f'{dst}: {len(out)} 行')
