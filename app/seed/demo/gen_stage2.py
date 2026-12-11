#!/usr/bin/env python3
"""
阶段 2 Demo 数据生成器（虚构数据，可重复生成）：
  - ads_daily_2026-09_11.csv      广告日报（日粒度）：由 04 号销售明细的月度广告费逐日拆分
  - sales_shipping_2026-09_11.csv 发货口径销售明细（42 列）：由 04 号结算口径按“发货领先结算”的时间差推导

用法：python3 gen_stage2.py [04 号销售明细路径]
默认读取 ../../../eComm-OS-handoff/04_demo_data/04_销售明细_2026-09至2026-11.csv，输出到本目录。
不依赖第三方库；随机性来自 MD5，结果只取决于输入文件。
"""
import calendar
import csv
import hashlib
import os
import sys
from collections import defaultdict
from datetime import date, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, '../../../eComm-OS-handoff/04_demo_data/04_销售明细_2026-09至2026-11.csv')


def rnd(*key):
    """0–1 之间的确定性伪随机数。"""
    h = hashlib.md5('|'.join(map(str, key)).encode('utf-8')).hexdigest()
    return int(h[:8], 16) / 0xFFFFFFFF


def days_of(raw):
    a, b = raw.split('~') if '~' in raw else (raw, raw)
    d0, d1 = date.fromisoformat(a), date.fromisoformat(b)
    return [d0 + timedelta(i) for i in range((d1 - d0).days + 1)]


def split_exact(total, weights, nd=2):
    """按权重拆分并保证合计精确等于 total（尾差计入最后一天）。"""
    s = sum(weights)
    parts = [round(total * w / s, nd) for w in weights]
    parts[-1] = round(total - sum(parts[:-1]), nd)
    return parts


rows = list(csv.DictReader(open(SRC, encoding='utf-8-sig')))
HEAD = list(rows[0].keys())
QTY = {'销量', '补（换）货量', '多渠道销量', '退款量'}
UNIT_PRICE = {'采购单价', '头程单价'}
MONEY = [h for h in HEAD[12:] if h not in QTY | UNIT_PRICE | {'毛利'}]

# ───────────────────────── 广告日报 ─────────────────────────
# 父 ASIN 参数：CPC（元）、CTR、广告销售占比（ASOAS）
AD_PROFILE = {
    'B0TOYT0100': (5.8, 0.0062, 0.42), 'B0TOYT0200': (6.4, 0.0055, 0.45), 'B0TOYT0300': (7.2, 0.0048, 0.50),
    'B0LGTL0100': (4.9, 0.0071, 0.38), 'B0LGTL0200': (6.1, 0.0058, 0.44), 'B0LGTL0300': (8.3, 0.0044, 0.52),
}
# 演示信号：
#   ① 儿童玩具手机 11 月最后 5 天花费骤降（激励健康度“月末异常动作”）
#   ② 智能氛围灯 10 月广告日报合计比销售明细广告费高 3.5%（发票跨期，广告日报“对账”提示）
MONTH_END_DROP = {('B0TOYT0200', '2026-11'): 0.35}
RECONCILE_SHIFT = {('B0LGTL0200', '2026-10'): 1.035}
BFCM = (date(2026, 11, 24), date(2026, 11, 30))

ad_out = []
for r in rows:
    pa, msku, month = r['父ASIN'], r['MSKU'], r['日期'][:7]
    ds = days_of(r['日期'])
    cpc, ctr, asoas = AD_PROFILE[pa]
    spend_total = abs(float(r['广告费'])) * RECONCILE_SHIFT.get((pa, month), 1.0)
    ad_sales_total = float(r['销售额']) * asoas
    last = calendar.monthrange(ds[0].year, ds[0].month)[1]
    w = []
    for d in ds:
        x = 1 + 0.25 * (rnd(msku, d) - 0.5)
        if d.weekday() >= 5:
            x *= 1.12
        if BFCM[0] <= d <= BFCM[1]:
            x *= 1.45
        if (pa, month) in MONTH_END_DROP and d.day > last - 5:
            x *= MONTH_END_DROP[(pa, month)]
        w.append(x)
    spend = split_exact(spend_total, w)
    ad_sales = split_exact(ad_sales_total, [x * (1 + 0.2 * (rnd('s', msku, d) - 0.5)) for x, d in zip(w, ds)])
    price = float(r['销售额']) / max(float(r['销量']), 1)
    for d, sp, sa in zip(ds, spend, ad_sales):
        for ad_type, share in (('SP', 0.82), ('SD', 0.18)):
            s, a = round(sp * share, 2), round(sa * share, 2)
            if ad_type == 'SD':  # 两类合计保持与当日拆分一致
                s, a = round(sp - round(sp * 0.82, 2), 2), round(sa - round(sa * 0.82, 2), 2)
            clicks = max(1, round(s / (cpc * (0.9 + 0.2 * rnd('c', msku, d, ad_type)))))
            impressions = round(clicks / (ctr * (0.85 + 0.3 * rnd('i', msku, d, ad_type))))
            orders = round(a / price)
            campaign = f"{ad_type}-{r['父品名汇总']}-{'C2 核心精准' if ad_type == 'SP' else 'C6 商品定位'}"
            ad_out.append([d.isoformat(), r['国家'], r['店铺'], ad_type, campaign, f"{msku}-{ad_type}", msku, r['ASIN'], '',
                           impressions, clicks, f'{s:.2f}', orders, orders, f'{a:.2f}'])

with open(os.path.join(HERE, 'ads_daily_2026-09_11.csv'), 'w', encoding='utf-8-sig', newline='') as f:
    w = csv.writer(f)
    w.writerow(['日期', '国家', '店铺', '广告类型', '广告活动', '广告组', 'MSKU', 'ASIN', '父ASIN', '曝光量', '点击量', '花费', '广告订单量', '广告销量', '广告销售额'])
    w.writerows(ad_out)

# ───────────────────────── 发货口径销售明细 ─────────────────────────
# 发货口径(P) = 结算口径(P) × (1 − f) + 结算口径(P+1) × f：本月发货、次月才结算的部分记在发货当月。
# f 按列组区分：订单收支（在途 / 延迟释放）、退款（退款时间差）、期间费用（费用跨期）、成本随发货。
# 12 月无结算数据，用 11 月 × 父 ASIN 的 12 月走势系数外推。
DEC_TREND = {'B0TOYT0100': 1.10, 'B0TOYT0200': 0.80, 'B0TOYT0300': 1.30, 'B0LGTL0100': 1.15, 'B0LGTL0200': 1.20, 'B0LGTL0300': 0.85}
ORDER_COLS = {'销售额', '买家运费', '促销折扣', '其它收入', '平台费', 'FBA发货费', '其他订单费用', '采购成本', '头程成本', 'FBA国际物流运费'} | QTY - {'退款量'}
REFUND_COLS = {'退款金额', '退款量'}


def lag(pa, col):
    if col in ORDER_COLS:
        return 0.10 + 0.06 * rnd('order', pa)
    if col in REFUND_COLS:
        return 0.22 + 0.08 * rnd('refund', pa)
    return 0.04 + 0.04 * rnd('fee', pa)


month_tot = defaultdict(lambda: defaultdict(float))  # (msku, month) → 列 → 合计
for r in rows:
    for h in HEAD[12:]:
        if h not in UNIT_PRICE:
            month_tot[(r['MSKU'], r['日期'][:7])][h] += float(r[h])


def next_month(ym):
    y, m = map(int, ym.split('-'))
    return f'{y + (m == 12)}-{(m % 12) + 1:02d}'


ship_out = []
for r in rows:
    pa, msku, month = r['父ASIN'], r['MSKU'], r['日期'][:7]
    ds = days_of(r['日期'])
    frac = len(ds) / calendar.monthrange(ds[0].year, ds[0].month)[1]
    nxt = next_month(month)
    nt = month_tot.get((msku, nxt))
    if nt is None:
        nt = {h: v * DEC_TREND[pa] for h, v in month_tot[(msku, month)].items()}
    out = dict(r)
    gross = float(r['毛利'])
    for h in HEAD[12:]:
        if h in UNIT_PRICE or h == '毛利':
            continue
        f = lag(pa, h)
        cur = float(r[h])
        v = cur * (1 - f) + nt[h] * frac * f
        if h in QTY:
            v = round(v)
            out[h] = str(int(v))
        else:
            v = round(v, 2)
            out[h] = f'{v:.2f}'
            gross += v - cur
    out['毛利'] = f'{round(gross, 2):.2f}'
    ship_out.append([out[h] for h in HEAD])

with open(os.path.join(HERE, 'sales_shipping_2026-09_11.csv'), 'w', encoding='utf-8-sig', newline='') as f:
    w = csv.writer(f)
    w.writerow(HEAD)
    w.writerows(ship_out)

print(f'广告日报 {len(ad_out)} 行；发货口径销售明细 {len(ship_out)} 行')
