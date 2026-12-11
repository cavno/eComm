"""阶段 2 Demo（虚构）：SP 搜索词报告（关键词规则包批处理的输入）。
确定性生成（random.seed），输出 search_terms_2026-10_11.csv。仅用于演示，不含真实数据。

- 3 个父 ASIN：儿童玩具手机（B0TOYT0200）、儿童液晶写字板（B0TOYT0100）、LED 灯带（B0LGTL0100），2026-10 与 2026-11 两个自然月；
  金额为人民币，花费约为广告日报同月 SP 花费的一半（其余为未出搜索词的流量）。
- 每个父 ASIN 有一组“设计词”（品牌、核心精准、前置否定命中、零单烧钱、伪星词、竞品、礼物、边缘年龄、关联 ASIN、可连坐的词根）
  与按词根 × 修饰词生成的长尾；广告活动沿用广告日报的 “SP-<产品>-C2 核心精准”，投放分为精准 / 宽泛 / 自动。
用法：python3 -I gen_stage2d_kw.py <输出目录>
"""
import csv
import random
import sys
from os.path import join

OUT = sys.argv[1] if len(sys.argv) > 1 else '.'
random.seed(20261214)

# term, targeting, match, clicks(11 月), cvr, cpc(¥), aov(¥)
P = {
    'B0TOYT0200': {
        'name': '儿童玩具手机', 'mskus': ['T02-A-US', 'T02-B-US'], 'cpc': 6.3, 'cvr': 0.135, 'aov': 172, 'broad': 'kids phone',
        'design': [
            ('kids phone', 'kids phone', 'EXACT', 620, 0.16, 6.6),
            ('kids smart phone', 'kids smart phone', 'EXACT', 410, 0.15, 6.9),
            ('toy phone for kids', 'toy phone for kids', 'EXACT', 380, 0.05, 6.0),
            ('kokodi kids phone', 'kids phone', 'BROAD', 46, 0.30, 3.2),
            ('kokodi phone', 'close-match', '自动', 22, 0.27, 3.0),
            ('kids smart phone for girls', 'kids phone', 'BROAD', 120, 0.19, 5.9),
            ('touch screen phone for toddlers', 'close-match', '自动', 96, 0.17, 5.4),
            ('kids phone 3-5 year old', 'kids phone', 'BROAD', 64, 0.18, 5.6),
            ('iphone for kids', 'kids phone', 'BROAD', 70, 0.0, 7.4),
            ('kids phone with sim card', 'kids phone', 'BROAD', 31, 0.0, 6.8),
            ('real working phone for kids', 'kids phone', 'BROAD', 52, 0.0, 6.5),
            ('kids phone 8-12', 'kids phone', 'BROAD', 88, 0.08, 6.2),
            ('vtech kidizoom phone', 'close-match', '自动', 58, 0.10, 5.1),
            ('leapfrog phone', 'close-match', '自动', 41, 0.05, 4.8),
            ('christmas gifts for 4 year old girl', 'close-match', '自动', 140, 0.15, 5.2),
            ('stocking stuffers for kids', 'close-match', '自动', 75, 0.12, 4.6),
            ('kids camera phone', 'kids phone', 'BROAD', 7, 0.43, 5.8),
            ('walkie talkie for kids', 'close-match', '自动', 21, 0.0, 4.9),
            ('walkie talkie phone', 'kids phone', 'BROAD', 19, 0.0, 5.1),
            ('kids walkie talkie toy', 'close-match', '自动', 14, 0.0, 4.7),
            ('b0toyx9001', 'close-match', '自动', 48, 0.15, 4.2),
            ('b0toyx9002', 'close-match', '自动', 33, 0.0, 4.4),
        ],
        'roots': ['kids phone', 'toy phone', 'smart phone for kids', 'pretend phone', 'baby phone toy', 'cell phone toy', 'learning phone'],
        'mods': ['for girls', 'for boys', 'toddler', '3 year old', 'with camera', 'educational', 'music', 'pink', 'blue', 'touch screen', 'mp3', 'games', 'rechargeable', 'for 5 year old', 'gift'],
    },
    'B0TOYT0100': {
        'name': '儿童液晶写字板', 'mskus': ['T01-A-US', 'T01-B-US'], 'cpc': 5.7, 'cvr': 0.2, 'aov': 139, 'broad': 'lcd writing tablet',
        'design': [
            ('lcd writing tablet', 'lcd writing tablet', 'EXACT', 900, 0.22, 5.9),
            ('drawing tablet for kids', 'drawing tablet for kids', 'EXACT', 560, 0.21, 6.1),
            ('doodle board', 'doodle board', 'EXACT', 300, 0.12, 6.4),
            ('kokodi writing tablet', 'lcd writing tablet', 'BROAD', 60, 0.35, 2.9),
            ('lcd writing tablet for kids 3-5', 'lcd writing tablet', 'BROAD', 150, 0.26, 5.5),
            ('boogie board', 'close-match', '自动', 110, 0.07, 6.0),
            ('magna doodle', 'close-match', '自动', 70, 0.13, 4.9),
            ('drawing pad replacement pen', 'lcd writing tablet', 'BROAD', 40, 0.0, 4.5),
            ('writing tablet for adults', 'lcd writing tablet', 'BROAD', 45, 0.0, 5.2),
            ('christmas gifts for kids', 'close-match', '自动', 160, 0.17, 5.0),
            ('etch a sketch', 'close-match', '自动', 37, 0.08, 4.6),
            ('ipad for kids', 'close-match', '自动', 36, 0.0, 5.8),
            ('pizarra magica para niños', 'lcd writing tablet', 'BROAD', 28, 0.18, 4.1),
            ('b0toyx9101', 'close-match', '自动', 60, 0.2, 3.9),
        ],
        'roots': ['lcd writing tablet', 'drawing tablet', 'doodle board', 'drawing pad', 'writing board', 'magnetic drawing board'],
        'mods': ['for kids', 'for toddlers', '10 inch', '12 inch', 'colorful', 'for girls', 'for boys', '3 year old', 'travel', 'erasable', 'educational', 'gift', '2 pack', 'with lock'],
    },
    'B0LGTL0100': {
        'name': 'LED 灯带', 'mskus': ['L01-A-US', 'L01-B-US'], 'cpc': 4.8, 'cvr': 0.21, 'aov': 104, 'broad': 'led strip lights',
        'design': [
            ('led strip lights', 'led strip lights', 'EXACT', 1100, 0.2, 5.1),
            ('led lights for bedroom', 'led lights for bedroom', 'EXACT', 700, 0.24, 4.6),
            ('kokodi led lights', 'led strip lights', 'BROAD', 35, 0.4, 2.2),
            ('smart led strip lights 100ft', 'led strip lights', 'BROAD', 180, 0.23, 4.9),
            ('govee led strip lights', 'close-match', '自动', 160, 0.06, 5.4),
            ('led strip connector', 'led strip lights', 'BROAD', 55, 0.0, 3.8),
            ('grow light', 'close-match', '自动', 44, 0.0, 4.4),
            ('car led lights', 'led strip lights', 'BROAD', 38, 0.0, 4.2),
            ('led lights for room music sync', 'led strip lights', 'BROAD', 210, 0.22, 4.7),
            ('christmas lights', 'close-match', '自动', 120, 0.04, 4.9),
            ('neon rope lights', 'close-match', '自动', 33, 0.0, 4.0),
            ('b0lgtx9201', 'close-match', '自动', 42, 0.17, 3.6),
        ],
        'roots': ['led strip lights', 'led lights', 'light strip', 'led tape lights', 'rgb strip', 'tv backlight'],
        'mods': ['for bedroom', '50ft', '100ft', '32.8ft', 'music sync', 'wifi', 'app control', 'remote', 'rgb', 'color changing', 'for gaming', 'for tv', 'waterproof', 'alexa', 'warm white'],
    },
}

HDR = ['开始日期', '结束日期', '店铺', '广告活动', '广告组', '投放', '匹配类型', '客户搜索词', 'MSKU', '父ASIN', '曝光量', '点击量', '花费', '销售额', '订单量']
MONTHS = [('2026-10', '2026-10-01', '2026-10-31', 0.82), ('2026-11', '2026-11-01', '2026-11-30', 1.0)]
SHOP = {'B0TOYT': '玩具店-US', 'B0LGTL': '灯具店-US'}


def binom(n, p):
    if n <= 0 or p <= 0:
        return 0
    if n > 200:
        x = random.gauss(n * p, (n * p * (1 - p)) ** 0.5)
        return max(0, int(round(x)))
    return sum(1 for _ in range(n) if random.random() < p)


rows = []
for parent, cfg in P.items():
    shop = SHOP[parent[:6]]
    camp = f"SP-{cfg['name']}-C2 核心精准"
    terms = list(cfg['design'])
    seen = {t[0] for t in terms}
    for r in cfg['roots']:
        for m in cfg['mods']:
            if random.random() < 0.55:
                t = f'{r} {m}' if random.random() < 0.6 else f'{m} {r}'
                if t in seen:
                    continue
                seen.add(t)
                clicks = max(1, int(random.expovariate(1 / 9)))
                cvr = max(0.0, random.gauss(cfg['cvr'] * 0.85, cfg['cvr'] * 0.5))
                tgt, mt = (cfg['broad'], 'BROAD') if random.random() < 0.6 else ('close-match', '自动')
                terms.append((t, tgt, mt, clicks, cvr, cfg['cpc'] * random.uniform(0.75, 1.2)))
    for (term, tgt, mt, clicks, cvr, cpc) in terms:
        for ym, d0, d1, scale in MONTHS:
            # 10 月：部分词变化（11 月放量 / 恶化），伪星词与新词 10 月几乎没有
            c = clicks * scale * random.uniform(0.85, 1.15)
            cv = cvr
            if term in ('kids camera phone', 'christmas gifts for 4 year old girl', 'christmas gifts for kids', 'stocking stuffers for kids', 'christmas lights') and ym == '2026-10':
                c = clicks * 0.08
            if term in ('toy phone for kids', 'doodle board', 'govee led strip lights') and ym == '2026-10':
                cv = cvr * 2.6
            c = int(round(c))
            if c <= 0:
                continue
            if term == 'kids camera phone' and ym == '2026-11':
                o = 3
            else:
                o = binom(c, cv)
            exact_head = mt == 'EXACT'
            split = cfg['mskus'] if exact_head else [random.choice(cfg['mskus'])]
            for i, msku in enumerate(split):
                share = 0.6 if (len(split) == 2 and i == 0) else (0.4 if len(split) == 2 else 1)
                ci = int(round(c * share))
                oi = int(round(o * share)) if len(split) == 2 else o
                oi = min(oi, ci)
                if ci <= 0:
                    continue
                spend = round(ci * cpc * random.uniform(0.95, 1.05), 2)
                sales = round(oi * cfg['aov'] * random.uniform(0.92, 1.08), 2)
                imp = int(ci / random.uniform(0.004, 0.012))
                rows.append([d0, d1, shop, camp, f'{msku}-SP', tgt, mt, term, msku, '', imp, ci, spend, sales, oi])

with open(join(OUT, 'search_terms_2026-10_11.csv'), 'w', newline='', encoding='utf-8-sig') as f:
    w = csv.writer(f)
    w.writerow(HDR)
    w.writerows(rows)
print(len(rows), 'rows')
for parent in P:
    for ym, *_ in MONTHS:
        sp = sum(r[12] for r in rows if r[8][:3] == P[parent]['mskus'][0][:3] and r[0][:7] == ym)
        print(parent, ym, round(sp))
