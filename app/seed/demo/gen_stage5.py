#!/usr/bin/env python3
"""
SP-API S5（Amazon Ads API）Demo 数据生成器（虚构数据，可重复生成）：
  ads_sp_product_{toys,lights}_2026-11.json   商品推广推广商品报告（Reporting API v3 spAdvertisedProduct，DAILY，GZIP_JSON 解压后的 JSON 数组）
  ads_sd_product_{toys,lights}_2026-11.json   展示型推广推广商品报告（sdAdvertisedProduct，DAILY）
  ads_sp_search_terms_{toys,lights}_2026-11.json  商品推广搜索词报告（spSearchTerm，SUMMARY，11-01 ~ 11-30）

由 gen_stage2.py 的广告日报与 gen_stage2d_kw.py 的搜索词报告（人民币）按 7.10 折成美元反推，所以按 Demo 汇率导入后应与原表一致（分位舍入差）。
演示信号：搜索词报告里有一个自动投放广告组（SP-自动-测试 / auto-test）在推广商品报告里没有，导入时 MSKU 补不上并提示。

用法：python3 gen_stage5.py
"""
import csv
import hashlib
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
FX = 7.10
SHOPS = {'玩具店-US': 'toys', '灯具店-US': 'lights'}


def nid(*key):
    return str(int(hashlib.md5('|'.join(key).encode()).hexdigest()[:12], 16) % 10**15)


def usd(v):
    return round(float(v) / FX, 2)


ads = [r for r in csv.DictReader(open(os.path.join(HERE, 'ads_daily_2026-09_11.csv'), encoding='utf-8-sig')) if r['日期'].startswith('2026-11')]
for shop, tag in SHOPS.items():
    for ad_type, fname in (('SP', 'sp'), ('SD', 'sd')):
        out = []
        for r in ads:
            if r['店铺'] != shop or r['广告类型'] != ad_type:
                continue
            rec = {
                'date': r['日期'], 'campaignName': r['广告活动'], 'campaignId': nid(shop, r['广告活动']), 'adGroupName': r['广告组'],
                'adGroupId': nid(shop, r['广告活动'], r['广告组']), 'impressions': int(r['曝光量']), 'clicks': int(r['点击量']), 'cost': usd(r['花费']),
                'campaignBudgetCurrencyCode': 'USD',
            }
            if ad_type == 'SP':
                rec.update({'advertisedSku': r['MSKU'], 'advertisedAsin': r['ASIN'], 'purchases7d': int(r['广告订单量']), 'unitsSoldClicks7d': int(r['广告销量']),
                            'sales7d': usd(r['广告销售额'])})
            else:
                rec.update({'promotedSku': r['MSKU'], 'promotedAsin': r['ASIN'], 'purchases': int(r['广告订单量']), 'unitsSold': int(r['广告销量']),
                            'sales': usd(r['广告销售额'])})
            out.append(rec)
        name = f'ads_{fname}_product_{tag}_2026-11.json'
        json.dump(out, open(os.path.join(HERE, name), 'w', encoding='utf-8'), ensure_ascii=False, indent=0)
        print(f'{name}: {len(out)} 行')

terms = [r for r in csv.DictReader(open(os.path.join(HERE, 'search_terms_2026-10_11.csv'), encoding='utf-8-sig')) if r['结束日期'].startswith('2026-11')]
for shop, tag in SHOPS.items():
    out = []
    for r in terms:
        if r['店铺'] != shop:
            continue
        expr = r['匹配类型'].upper() not in ('EXACT', 'PHRASE', 'BROAD')
        assert not expr or r['匹配类型'] == '自动', r['匹配类型']
        rec = {
            'startDate': r['开始日期'], 'endDate': r['结束日期'], 'campaignName': r['广告活动'], 'campaignId': nid(shop, r['广告活动']),
            'adGroupName': r['广告组'], 'adGroupId': nid(shop, r['广告活动'], r['广告组']), 'keywordId': nid(shop, r['广告组'], r['投放'], r['匹配类型']),
            'matchType': 'TARGETING_EXPRESSION_PREDEFINED' if expr else r['匹配类型'].upper(), 'keywordType': 'TARGETING_EXPRESSION' if expr else r['匹配类型'].upper(), 'searchTerm': r['客户搜索词'],
            'impressions': int(float(r['曝光量'])), 'clicks': int(float(r['点击量'])), 'cost': usd(r['花费']), 'sales7d': usd(r['销售额']),
            'purchases7d': int(float(r['订单量'])), 'campaignBudgetCurrencyCode': 'USD',
        }
        rec['targeting' if expr else 'keyword'] = r['投放']
        out.append(rec)
    if shop == '玩具店-US':  # 演示：推广商品报告里没有的广告组
        out.append({'startDate': '2026-11-01', 'endDate': '2026-11-30', 'campaignName': 'SP-自动-测试', 'campaignId': nid(shop, 'auto'), 'adGroupName': 'auto-test',
                    'adGroupId': nid(shop, 'auto', 'g'), 'keywordId': nid(shop, 'auto', 'k'), 'matchType': 'TARGETING_EXPRESSION_PREDEFINED',
                    'keywordType': 'TARGETING_EXPRESSION_PREDEFINED', 'targeting': 'close-match', 'searchTerm': 'kids drawing tablet', 'impressions': 820,
                    'clicks': 9, 'cost': 6.12, 'sales7d': 0, 'purchases7d': 0, 'campaignBudgetCurrencyCode': 'USD'})
    name = f'ads_sp_search_terms_{tag}_2026-11.json'
    json.dump(out, open(os.path.join(HERE, name), 'w', encoding='utf-8'), ensure_ascii=False, indent=0)
    print(f'{name}: {len(out)} 行')
