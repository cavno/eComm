#!/usr/bin/env python3
"""
阶段 3 S3 收尾 Demo 数据生成器（虚构数据，可重复生成）。按亚马逊 SP-API 公开格式（制表符）：
  sp_reimbursements_{toys,lights}_2026-12-07.txt   GET_FBA_REIMBURSEMENTS_DATA（官方 18 列）
  listings/sp_listings_{toys,lights}_YYYY-MM-DD.txt GET_MERCHANT_LISTINGS_ALL_DATA（官方 29 列，每店铺每天一份，2026-11-24 至 2026-12-07）

赔偿演示：
  ① 与 11 月结算交易里的 3 笔 “FBA Inventory Reimbursement - Lost:Warehouse” 一一对上（T01-A-US 113.52、L02-B-US 39.75、L03-B-US 5.33）→ 已到账
  ② 11 月 27 日批准的 T03-A-US 仓内丢失现金赔偿，结算数据只到 11 月底 → 待结算
  ③ 仓内损坏、买家退货未退回的库存赔偿（补库存，无现金）→ 不进结算对账
  ④ 10 月 20 日批准的 L01-A-US 入库丢失现金赔偿，结算里找不到（Demo 结算只有 11 月）→ 10 月视图里“结算中未找到”
  ⑤ 11 月 25 日一笔冲回（Reimbursement_Reversal，找回丢失货件，负金额，带原赔偿编号）→ 待结算

Listing 演示（相邻快照逐字段比较）：
  ① 11-26 儿童玩具手机 T02-A-US 降价 15.99 → 13.99（−12.5%，大幅 + 月末调价），12-02 恢复 15.99（大幅，非月末）
  ② 11-28 智能氛围灯 L02-B-US 29.99 → 28.99（月末调价，幅度小）
  ③ 12-03 磁性画板 T03-B-US 改标题；12-05 星空投影灯 L03-A-US 换主图；12-04 LED 灯带 L01-B-US 改运费模板
  ④ 12-07 智能氛围灯 L02-A-US 状态 Active → Inactive（变为不可售，进运营待办）

用法：python3 gen_stage3f.py
"""
import csv
import os
from datetime import date, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))

REIMB_HEADER = [
    'approval-date', 'reimbursement-id', 'case-id', 'amazon-order-id', 'reason', 'sku', 'fnsku', 'asin', 'product-name', 'condition', 'currency-unit',
    'amount-per-unit', 'amount-total', 'quantity-reimbursed-cash', 'quantity-reimbursed-inventory', 'quantity-reimbursed-total',
    'original-reimbursement-id', 'original-reimbursement-type',
]
LISTING_HEADER = [
    'item-name', 'item-description', 'listing-id', 'seller-sku', 'price', 'quantity', 'open-date', 'image-url', 'item-is-marketplace', 'product-id-type',
    'zshop-shipping-fee', 'item-note', 'item-condition', 'zshop-category1', 'zshop-browse-path', 'zshop-storefront-feature', 'asin1', 'asin2', 'asin3',
    'will-ship-internationally', 'expedited-shipping', 'zshop-boldface', 'product-id', 'bid-for-featured-placement', 'add-delete', 'pending-quantity',
    'fulfillment-channel', 'merchant-shipping-group', 'status',
]
assert len(REIMB_HEADER) == 18 and len(LISTING_HEADER) == 29

ENGLISH = {
    'T01': 'Kids LCD Writing Tablet', 'T02': 'Kids Toy Phone', 'T03': 'Magnetic Drawing Board',
    'L01': 'LED Strip Lights', 'L02': 'Smart Ambient Light', 'L03': 'Galaxy Star Projector',
}
PRICE = {
    'T01-A': 19.99, 'T01-B': 20.49, 'T02-A': 15.99, 'T02-B': 15.99, 'T03-A': 13.99, 'T03-B': 13.99,
    'L01-A': 22.99, 'L01-B': 23.99, 'L02-A': 29.99, 'L02-B': 29.99, 'L03-A': 25.99, 'L03-B': 26.49,
}
SHOPS = {'toys': ['T01', 'T02', 'T03'], 'lights': ['L01', 'L02', 'L03']}


def ids(code):
    """T01-A → (MSKU, FNSKU, ASIN)"""
    p, v = code.split('-')
    cat = 'TOYT' if p[0] == 'T' else 'LGTL'
    return f'{code}-US', f'X00{p}{v}9K', f'B0{cat}{p[1:]}{v}0'


def write(name, header, rows):
    os.makedirs(os.path.dirname(os.path.join(HERE, name)), exist_ok=True)
    with open(os.path.join(HERE, name), 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f, delimiter='\t', lineterminator='\n')
        w.writerow(header)
        for r in rows:
            w.writerow([r.get(h, '') for h in header])


def reimb(day, rid, reason, code, cash=0, inv=0, per=0.0, case='', order='', orig='', orig_type='', time='T08:15:00+00:00'):
    msku, fnsku, asin = ids(code)
    p, v = code.split('-')
    return {
        'approval-date': f'{day}{time}', 'reimbursement-id': rid, 'case-id': case, 'amazon-order-id': order, 'reason': reason,
        'sku': msku, 'fnsku': fnsku, 'asin': asin, 'product-name': f'{ENGLISH[p]} (Style {v})', 'condition': 'NewItem', 'currency-unit': 'USD',
        'amount-per-unit': f'{per:.2f}', 'amount-total': f'{per * cash:.2f}', 'quantity-reimbursed-cash': cash,
        'quantity-reimbursed-inventory': inv, 'quantity-reimbursed-total': cash + inv, 'original-reimbursement-id': orig, 'original-reimbursement-type': orig_type,
    }


def reimbursements():
    toys = [
        reimb('2026-11-04', '5203117001', 'Damaged_Warehouse', 'T02-B', inv=3),
        reimb('2026-11-15', '5203117002', 'Lost_Warehouse', 'T01-A', cash=2, per=56.76),
        reimb('2026-11-20', '5203117003', 'CustomerReturn', 'T01-B', inv=1, order='113-0000000-7700001'),
        reimb('2026-11-27', '5203117004', 'Lost_Warehouse', 'T03-A', cash=1, per=12.40),
    ]
    lights = [
        reimb('2026-10-20', '5203217001', 'Lost_Inbound', 'L01-A', cash=2, per=18.20, case='17100000001'),
        reimb('2026-11-15', '5203217002', 'Lost_Warehouse', 'L02-B', cash=1, per=39.75, time='T19:10:00+00:00'),
        reimb('2026-11-22', '5203217003', 'Lost_Warehouse', 'L03-B', cash=1, per=5.33, time='T17:30:00+00:00'),
        reimb('2026-11-25', '5203217004', 'Reimbursement_Reversal', 'L01-B', cash=1, per=-14.60, orig='5203216990', orig_type='Lost_Warehouse'),
    ]
    write('sp_reimbursements_toys_2026-12-07.txt', REIMB_HEADER, toys)
    write('sp_reimbursements_lights_2026-12-07.txt', REIMB_HEADER, lights)


def listing_row(code, changes):
    msku, _, asin = ids(code)
    p, v = code.split('-')
    c = changes.get(code, {})
    return {
        'item-name': c.get('title', f'{ENGLISH[p]} (Style {v})'),
        'item-description': f'{ENGLISH[p]} style {v}. Fictional demo listing.',
        'listing-id': f'1107{p[1:]}{ord(v)}000{"1" if p[0] == "T" else "2"}',
        'seller-sku': msku,
        'price': f'{c.get("price", PRICE[code]):.2f}',
        'quantity': '',
        'open-date': '2025-03-18 09:12:44 PDT',
        'image-url': c.get('image', f'https://example.invalid/images/{asin}_main_v1.jpg'),
        'item-is-marketplace': 'y', 'product-id-type': '1', 'item-condition': '11', 'asin1': asin, 'product-id': asin,
        'will-ship-internationally': '', 'fulfillment-channel': 'AMAZON_NA',
        'merchant-shipping-group': c.get('ship_group', 'Migrated Template'),
        'status': c.get('status', 'Active'),
    }


def listings():
    start, end = date(2026, 11, 24), date(2026, 12, 7)
    d = start
    while d <= end:
        ch = {}
        if date(2026, 11, 26) <= d < date(2026, 12, 2):
            ch['T02-A'] = {'price': 13.99}
        if d >= date(2026, 11, 28):
            ch['L02-B'] = {'price': 28.99}
        if d >= date(2026, 12, 3):
            ch['T03-B'] = {'title': 'Magnetic Drawing Board for Toddlers, Doodle Pad (Style B)'}
        if d >= date(2026, 12, 4):
            ch['L01-B'] = {'ship_group': 'Oversize Template'}
        if d >= date(2026, 12, 5):
            ch['L03-A'] = {'image': f'https://example.invalid/images/{ids("L03-A")[2]}_main_v2.jpg'}
        if d >= date(2026, 12, 7):
            ch['L02-A'] = {'status': 'Inactive'}
        for shop, parents in SHOPS.items():
            rows = [listing_row(f'{p}-{v}', ch) for p in parents for v in 'AB']
            write(f'listings/sp_listings_{shop}_{d.isoformat()}.txt', LISTING_HEADER, rows)
        d += timedelta(days=1)


if __name__ == '__main__':
    reimbursements()
    listings()
    print('ok')
