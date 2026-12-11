"""阶段 2 Demo（虚构）：市场与品牌拆分月度数据、新品作战周报。
确定性生成（random.seed），输出 market_monthly_2025-06_2026-11.csv、launch_weekly_2026-09_11.csv。仅用于演示，不含真实数据。

场景（供老品档位判定与新品阶段门演示）：
- 儿童液晶写字板 B0TOYT0100：市场平稳、份额稳定 → 现金牛
- LED 灯带 B0LGTL0100：市场小增，份额连续 4 个月下滑 → 防御战
- 儿童玩具手机 B0TOYT0200：市场动量 +15%，份额抬升 → 再加速（增长）
- 智能氛围灯 B0LGTL0200：品牌词占比快速上升而非品牌销售下滑 → 利润幻觉警报，档位回到现金牛
- 磁性画板 B0TOYT0300、星空投影灯 B0LGTL0300：2026-09-01 起发射；周报的广告列来自广告日报，
  这里只给总销售额、件数、会话、累计评论与 SQP 份额。磁性画板自然占比逐周上升（G3 拐点），星空投影灯持续依赖广告。
用法：python3 -I gen_stage2c.py <输出目录>
"""
import csv
import math
import random
import sys
from collections import defaultdict
from datetime import date, timedelta
from os.path import dirname, join

OUT = sys.argv[1] if len(sys.argv) > 1 else '.'
HERE = dirname(__file__) or '.'
random.seed(20261212)


def months(a, b):
    y, m = map(int, a.split('-'))
    out = []
    while f'{y}-{m:02d}' <= b:
        out.append(f'{y}-{m:02d}')
        m += 1
        if m > 12:
            y, m = y + 1, 1
    return out


SEASON = {1: 0.8, 2: 0.75, 3: 0.85, 4: 0.9, 5: 0.9, 6: 0.95, 7: 1.0, 8: 1.0, 9: 1.05, 10: 1.15, 11: 1.45, 12: 1.6}
# 父 ASIN：起始月、市场基数（件/月；按本品购买量 ≈ 业务报告件数 ÷ 1.3 校准，SQP 只覆盖搜索归因）、市场同比趋势、份额路径函数、品牌占比路径
SCEN = {
    'B0TOYT0100': dict(start='2025-06', base=22100, trend=0.02, share=lambda i, n: 0.10 + 0.0005 * math.sin(i), brand=lambda i, n: 0.18),
    'B0LGTL0100': dict(start='2025-06', base=25450, trend=0.05, share=lambda i, n: 0.12 if i < n - 4 else 0.12 - 0.004 * (i - (n - 5)), brand=lambda i, n: 0.20),
    'B0TOYT0200': dict(start='2026-01', base=9240, trend=0.0, growth=0.03, share=lambda i, n: 0.06 + 0.004 * i, brand=lambda i, n: 0.12),
    'B0LGTL0200': dict(start='2025-12', base=8010, trend=0.0, growth=0.02, share=lambda i, n: 0.09, brand=lambda i, n: 0.15 + (0.02 * (i - (n - 7)) if i >= n - 7 else 0)),
}
END = '2026-11'
rows = []
for asin, s in SCEN.items():
    ms = months(s['start'], END)
    n = len(ms)
    for i, ym in enumerate(ms):
        y, m = map(int, ym.split('-'))
        years = (y - 2025) + (m - 6) / 12
        mk = s['base'] * SEASON[m] * (1 + s['trend']) ** years * (1 + s.get('growth', 0)) ** i * random.uniform(0.98, 1.02)
        ours = mk * s['share'](i, n)
        aov = {'B0TOYT0100': 150, 'B0LGTL0100': 110, 'B0TOYT0200': 175, 'B0LGTL0200': 210}[asin]
        ad_sales = ours * aov * 0.55
        bshare = s['brand'](i, n)
        nb = ad_sales * (1 - bshare)
        if asin == 'B0LGTL0200' and i >= n - 7:
            nb *= (1 - 0.08 * (i - (n - 7)))  # 非品牌销售逐月萎缩：获客在枯竭
            bshare = 1 - nb / ad_sales
        rows.append([asin, ym, round(mk), round(ours), round(ad_sales * bshare, 2), round(nb, 2)])
with open(join(OUT, 'market_monthly_2025-06_2026-11.csv'), 'w', encoding='utf-8-sig', newline='') as f:
    w = csv.writer(f)
    w.writerow(['父ASIN', '月份', '市场购买量', '本品购买量', '品牌词广告销售额', '非品牌广告销售额'])
    w.writerows(rows)

# 新品作战周报：广告销售额来自广告日报（按父 ASIN × 周），总销售额 = 广告销售额 ÷ 广告占比
MSKU_PARENT = {'T03': 'B0TOYT0300', 'L03': 'B0LGTL0300'}
START = date(2026, 9, 1)
ad = defaultdict(lambda: [0.0, 0.0])  # (asin, wk) -> [ad_sales, ad_units]
with open(join(HERE, 'ads_daily_2026-09_11.csv'), encoding='utf-8-sig') as f:
    for r in csv.DictReader(f):
        p = MSKU_PARENT.get(r['MSKU'][:3])
        if not p:
            continue
        wk = (date.fromisoformat(r['日期']) - START).days // 7 + 1
        ad[(p, wk)][0] += float(r['广告销售额'])
        ad[(p, wk)][1] += float(r['广告销量'])
out = []
for asin in ['B0TOYT0300', 'B0LGTL0300']:
    reviews = 0
    for wk in range(1, 14):
        s, u = ad[(asin, wk)]
        if asin == 'B0TOYT0300':
            ad_share = 0.88 - (0.035 * (wk - 8) if wk > 8 else 0) + random.uniform(-0.01, 0.01)
            reviews += round(u / ad_share * 0.04) + (6 if wk in (2, 3, 4) else 0)
            shares = (0.9 + 0.05 * wk, 1.0 + 0.05 * wk, 1.15 + 0.06 * wk) if wk >= 3 else None
        else:
            ad_share = 0.82 + random.uniform(-0.01, 0.01)
            reviews += round(u / ad_share * 0.02) + (4 if wk in (2, 3) else 0)
            shares = (0.8, 0.85, 0.7 + 0.005 * wk) if wk >= 3 else None
        total = s / ad_share
        units = u / ad_share
        sessions = units / random.uniform(0.1, 0.12)
        out.append([asin, (START + timedelta(days=7 * (wk - 1))).isoformat(), round(total, 2), round(units), round(sessions), reviews,
                    *(['', '', ''] if not shares else [round(x, 2) for x in shares])])
with open(join(OUT, 'launch_weekly_2026-09_11.csv'), 'w', encoding='utf-8-sig', newline='') as f:
    w = csv.writer(f)
    w.writerow(['父ASIN', '周起始日', '总销售额', '总件数', '会话数', '累计评论数', '曝光份额%', '点击份额%', '购买份额%'])
    w.writerows(out)
print(f'market rows {len(rows)}, launch rows {len(out)}')
