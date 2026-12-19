"""市场尽调 Demo：ABA 热门搜索词周报（卖家平台“品牌分析 → 热门搜索词”下载格式，旧版表头，带 Reporting Range 说明行）。
核心词与份额取自原「市场尽调记分卡台」的两个演示利基（虚构数据）；lcd writing tablet 的 #1 点击 ASIN 是我方磁性画板 B0TOYT03A0。"""
import csv

WEEK_END = '2026-11-28'
TERMS = [
    # term, sfr, 前三点击份额合计 %, 前三转化份额合计 %, #1 ASIN
    ('lcd writing tablet', 8421, 63, 66, 'B0TOYT03A0'),
    ('writing tablet for kids', 15230, 58, 61, 'B0COMP0001'),
    ('doodle board', 21877, 71, 64, 'B0COMP0002'),
    ('drawing tablet for kids', 24102, 55, 63, 'B0COMP0003'),
    ('kids drawing pad', 30455, 66, 60, 'B0COMP0004'),
    ('montessori travel toys', 45210, 31, 36, 'B0COMP0101'),
    ('toddler busy kit', 61022, 35, 41, 'B0COMP0102'),
    ('travel activities for toddlers', 52840, 29, 30, 'B0COMP0103'),
    ('quiet book alternative', 88410, 38, 47, 'B0COMP0104'),
]
SPLIT = (0.5, 0.3, 0.2)

with open('aba_search_terms_US_2026-11-28.csv', 'w', newline='', encoding='utf-8') as f:
    w = csv.writer(f)
    w.writerow(['Reporting Range=["Weekly"]', f'Select week=["Week 48 | 2026-11-22 - {WEEK_END}"]', 'Department=["Amazon.com"]'])
    w.writerow(['Department', 'Search Term', 'Search Frequency Rank', '#1 Clicked ASIN', '#1 Product Title', '#1 Click Share', '#1 Conversion Share',
                '#2 Clicked ASIN', '#2 Product Title', '#2 Click Share', '#2 Conversion Share', '#3 Clicked ASIN', '#3 Product Title', '#3 Click Share', '#3 Conversion Share',
                'Reporting Date'])
    for i, (term, sfr, cs, vs, a1) in enumerate(TERMS):
        row = ['Amazon.com', term, sfr]
        for k, sh in enumerate(SPLIT):
            asin = a1 if k == 0 else f'B0COMP{i:02d}{k}X'
            row += [asin, f'{term} product {k + 1}', f'{cs * sh:.2f}%', f'{vs * sh:.2f}%']
        row.append(WEEK_END)
        w.writerow(row)
