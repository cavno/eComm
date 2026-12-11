"""阶段 2 Demo（虚构）：站外营销——归因明细、邮件发送、会员与私域。
确定性生成（random.seed），输出 mkt_attribution_2026-09_11.csv、mkt_edm_sends_2026-09_11.csv、mkt_members_2026-06_11.csv。
仅用于演示，不含真实数据、真实收件人或真实会员信息（只有汇总）。金额为人民币。

- 归因标识与 demo-seed.ts 的 DEMO_CAMPAIGNS 对应：活动期间每日有点击与转化，结束后归因窗口内有衰减尾巴；
- 另有一个未登记到任何活动的标识 TT-SPARK-01（社媒试投），用来演示“归因标识未关联活动”待办；
- 邮件：E403 杨邮件每周一封会员周报 + 活动邮件（关联活动编码），E404 朱社区每月两封会员月刊；黑五当月发送频次高、退订率上升；
- 会员：邮件列表（E403）、Facebook 群组与 Discord 社区（E404），2026-06 起逐月汇总。
用法：python3 -I gen_stage2e.py <输出目录>
"""
import csv
import random
import sys
from datetime import date, timedelta
from os.path import join

OUT = sys.argv[1] if len(sys.argv) > 1 else '.'
random.seed(20261214)

PRICE = {'B0TOYT0100': 139, 'B0TOYT0200': 99, 'B0TOYT0300': 128, 'B0LGTL0100': 89, 'B0LGTL0200': 159, 'B0LGTL0300': 175}


def days(a, b):
    d = date.fromisoformat(a)
    e = date.fromisoformat(b)
    while d <= e:
        yield d
        d += timedelta(days=1)


# 标识, 方式, 发布商, 父 ASIN, 活动开始, 结束, 日均点击（活动期）, 转化率, 尾巴天数
IDENTS = [
    ('EDM-PD-OCT', '标签', 'EDM 平台', ['B0TOYT0100', 'B0TOYT0200', 'B0TOYT0300'], '2026-10-06', '2026-10-09', 210, 0.085, 5),
    ('PDKIDS15', '优惠码', 'EDM 平台', ['B0TOYT0200', 'B0TOYT0300'], '2026-10-06', '2026-10-09', 0, 0, 3),
    ('FB-HWN-26', '标签', 'Facebook 群组', ['B0LGTL0300', 'B0LGTL0100'], '2026-10-15', '2026-10-31', 60, 0.07, 6),
    ('SPOOKY10', '优惠码', 'Facebook 群组', ['B0LGTL0300'], '2026-10-15', '2026-10-31', 0, 0, 2),
    ('INF-STAR-01', '标签', 'YouTube 开箱', ['B0LGTL0300'], '2026-11-01', '2026-11-15', 180, 0.06, 10),
    ('INF-STAR-02', '标签', 'Instagram 短视频', ['B0LGTL0300'], '2026-11-05', '2026-11-15', 120, 0.045, 8),
    ('EDM-BF-26', '标签', 'EDM 平台', ['B0TOYT0100', 'B0TOYT0200', 'B0TOYT0300', 'B0LGTL0100', 'B0LGTL0300'], '2026-11-20', '2026-12-01', 260, 0.09, 0),
    ('BFVIP20', '优惠码', 'EDM 平台', ['B0TOYT0200', 'B0LGTL0100'], '2026-11-20', '2026-12-01', 0, 0, 0),
    ('DEALBF25', '优惠码', '站外 Deal 站', ['B0TOYT0200', 'B0TOYT0300'], '2026-11-24', '2026-11-30', 0, 0, 0),
    ('TT-SPARK-01', '标签', 'TikTok 试投', ['B0TOYT0300'], '2026-11-10', '2026-11-25', 90, 0.03, 0),
]
# 优惠码：日均订单（无点击数据，只有订单报表里的促销码汇总）
CODE_ORDERS = {'PDKIDS15': 9, 'SPOOKY10': 2.5, 'BFVIP20': 11, 'DEALBF25': 26}

rows = []
for ident, method, pub, parents, start, end, clicks_d, cvr, tail in IDENTS:
    end_tail = (date.fromisoformat(end) + timedelta(days=tail)).isoformat()
    for d in days(start, end_tail):
        if d > date(2026, 11, 30):
            break
        decay = 1.0 if d.isoformat() <= end else 0.45 ** ((d - date.fromisoformat(end)).days)
        for i, p in enumerate(parents):
            share = (0.5 if i == 0 else 0.5 / (len(parents) - 1)) if len(parents) > 1 else 1.0
            if method == '标签':
                clicks = round(clicks_d * share * decay * random.uniform(0.75, 1.25))
                if clicks <= 0:
                    continue
                dpv = round(clicks * random.uniform(0.82, 0.95))
                atc = round(dpv * random.uniform(0.12, 0.2))
                orders = sum(1 for _ in range(clicks) if random.random() < cvr)
            else:
                clicks = dpv = atc = 0
                orders = round(CODE_ORDERS[ident] * share * decay * random.uniform(0.6, 1.4))
            if orders <= 0 and clicks <= 0:
                continue
            units = orders + sum(1 for _ in range(orders) if random.random() < 0.12)
            sales = round(units * PRICE[p] * random.uniform(0.86, 0.97), 2)
            rows.append([d.isoformat(), method, ident, pub, p, clicks, dpv, atc, orders, units, sales])

rows.sort(key=lambda r: (r[0], r[2], r[4]))
with open(join(OUT, 'mkt_attribution_2026-09_11.csv'), 'w', newline='', encoding='utf-8-sig') as f:
    w = csv.writer(f)
    w.writerow(['日期', '归因方式', '标识', '发布商', '父ASIN', '点击量', '详情页浏览', '加购数', '订单数', '销量', '销售额'])
    w.writerows(rows)

# ───────── 邮件发送 ─────────
sends = []
list_size = {9: 17600, 10: 18400, 11: 19500}


def send(d, subject, code, owner, size, open_r, click_r, unsub_r):
    sent = size
    delivered = round(sent * random.uniform(0.975, 0.99))
    opens = round(delivered * open_r * random.uniform(0.92, 1.08))
    clicks = round(delivered * click_r * random.uniform(0.9, 1.1))
    unsubs = round(delivered * unsub_r * random.uniform(0.85, 1.15))
    sends.append([d.isoformat(), subject, code, owner, sent, delivered, opens, clicks, unsubs])


for d in days('2026-09-01', '2026-11-30'):
    if d.weekday() == 1:  # 每周二会员周报
        send(d, f'会员周报 {d.month}/{d.day}', '', 'E403', list_size[d.month], 0.27, 0.031, 0.0022)
send(date(2026, 10, 5), 'Prime 会员日预告：玩具专享价', 'MKT-2610-EDM-PRIME', 'E403', list_size[10], 0.31, 0.042, 0.0025)
send(date(2026, 10, 7), 'Prime 会员日最后 48 小时', 'MKT-2610-EDM-PRIME', 'E403', list_size[10], 0.28, 0.036, 0.0031)
for k, (dd, subj) in enumerate([(20, '黑五抢先看'), (24, '黑五开场：全店 8 折'), (27, '黑五当天：VIP 加码'), (28, '黑五最后一天'), (30, '网一返场')]):
    send(date(2026, 11, dd), subj, 'MKT-2611-EDM-BF', 'E403', list_size[11], 0.30 - 0.015 * k, 0.045 - 0.003 * k, 0.004 + 0.0012 * k)
for m in (9, 10, 11):
    for dd, subj in ((8, '会员月刊'), (22, '会员故事')):
        send(date(2026, m, dd), f'{subj} · {m} 月', 'MKT-2610-CMTY-HWN' if (m == 10 and dd == 22) else '', 'E404', 5200 + 300 * (m - 9), 0.34, 0.05, 0.0015)

sends.sort(key=lambda r: (r[0], r[3], r[1]))
with open(join(OUT, 'mkt_edm_sends_2026-09_11.csv'), 'w', newline='', encoding='utf-8-sig') as f:
    w = csv.writer(f)
    w.writerow(['发送日期', '邮件名称', '活动编码', '负责人工号', '发送数', '送达数', '打开数', '点击数', '退订数'])
    w.writerows(sends)

# ───────── 会员与私域 ─────────
PLATFORMS = [
    ('邮件列表', '邮件列表', 'E403', 15800, (500, 900), (180, 320), (0.22, 0.27)),
    ('Facebook 群组', '社群', 'E404', 3100, (180, 320), (40, 90), (0.18, 0.26)),
    ('Discord 社区', '社群', 'E404', 900, (60, 140), (10, 40), (0.25, 0.35)),
]
mem = []
for plat, kind, owner, base, jr, lr, ar in PLATFORMS:
    n = base
    for m in range(6, 12):
        joined = random.randint(*jr)
        if (plat, m) in (('Facebook 群组', 10), ('Facebook 群组', 11), ('邮件列表', 11)):
            joined = round(joined * 1.6)  # 万圣节活动、黑五拉新
        left = random.randint(*lr)
        if (plat, m) == ('邮件列表', 11):
            left = round(left * 1.8)  # 黑五高频发送后退订增加
        n = n + joined - left
        active = round(n * random.uniform(*ar))
        mem.append([f'2026-{m:02d}', plat, kind, owner, n, joined, left, active])

with open(join(OUT, 'mkt_members_2026-06_11.csv'), 'w', newline='', encoding='utf-8-sig') as f:
    w = csv.writer(f)
    w.writerow(['月份', '平台', '类型', '负责人工号', '期末会员数', '新增会员', '流失会员', '活跃会员'])
    w.writerows(mem)

print(f'attribution {len(rows)} rows, edm sends {len(sends)}, members {len(mem)}')
