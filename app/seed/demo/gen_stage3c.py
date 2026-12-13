#!/usr/bin/env python3
"""
阶段 3 ② 供应链只读镜像 Demo 数据生成器（虚构数据，可重复生成）。
表头按领星 ERP 导出（采购单父项 + 子项同一行、入库单父项、供应商、FBA 库存、库存明细）；只填演示需要的列，其余留空。

  lx_suppliers.csv               供应商列表（5 家，均为虚构）
  lx_purchase_2026-09_11.csv     采购单：父项行下跟子项行（第 1 行父项表头，第 2 行子项表头）
  lx_inbound_2026-09_11.csv      入库单：同上，父项关联单号 = 采购单号，子项带良品 / 次品量
  lx_fba_stock_2026-11-30.csv    FBA 库存快照（批次标签 2026-11-30）
  lx_local_stock_2026-11-30.csv  库存明细快照（深圳仓，批次标签 2026-11-30）

演示信号（供应商绩效 / 库存镜像应当能看出来）：
  ① 中山市光谷照明（灯带、星空投影灯）经常迟到 5–12 天，11 月单子应到未到
  ② 东莞市启明塑胶（玩具手机）入库次品与退换货率高（约 4%），9 月迟到 6 天，10 月单子缺货结案
  ③ 深圳市星辰电子（智能氛围灯）11 月涨价约 4%，降本为负
  ④ 义乌市彩虹文具 10 月起议价降 2%，准时，评分最高
  ⑤ 智能氛围灯 FBA 库龄 180 天以上占比高、预计冗余多；深圳仓有 SKU 低于安全库存
  ⑥ 一张作废的采购单（不参与绩效）
  ⑦ 智能氛围灯 11 月采购单部分到货，在库 + 在途 + 未到货采购接近资源额度（≥ 90%）

用法：python3 gen_stage3c.py
"""
import csv
import hashlib
import os
from datetime import datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))

PO_PARENT = ['采购单号', '1688订单号', '配送择优策略', '配送方式', '供应商', '采购仓库', '采购方', '采购员', '采购总额/付款状态', '运费', '1688账号', '1688开票设置',
             '1688应付', '1688运费', '物流信息', '到货量/采购量', '单据备注', '1688留言', '创建时间', '下单时间', '采购状态', '总产品毛重(g)', '跟单记录', '结算描述']
PO_CHILD = ['图片', '业务标识', '明细编号', '款名/SPU', '品名/SKU', '品名/SKU 组合', '属性', '店铺', 'MSKU/FNSKU', '库龄', '识别码', '型号', '品牌', '分类', '产品材质',
            '单位', '单价', '含税单价', '供应商报价', '参考价', '单位费用', '含费用采购价', '参考价（含费用）', '采购金额', '产品采购成本', '参考采购量', '采购量',
            '单箱数量', '箱数', '箱规名称', '箱子尺寸(cm)', '箱子毛重(kg)', '单品毛重(g)', '税率', '税额', '货值', '价税合计', '到货量', '超量收货量', '待到货量',
            '采购可用状态', '换货量', '退货量', '结束差异量', '结束到货原因', '预计到货时间', '产品备注', '采购备注', '已开票量', '未开票量', '开票状态', '计划创建人']
IN_PARENT = ['入库单号', '入库仓库', '类型', '供应商', '关联单号', '创建人/创建时间', '操作人/入库时间', '总入库量', '付款状态', '备注']
IN_CHILD = ['图片', '品名/SKU', 'FNSKU/店铺', '入库量', '良品量', '次品量', '待检量', '单价(¥)', '单位费用(¥)', '单位头程(¥)', '单位入库成本(¥)', '货值(¥)', '费用(¥)',
            '头程(¥)', '入库成本(¥)', '打印条码状态']
SUP_HEADER = ['供应商代码', '供应商名称', '关联仓库', '规模', '级别', '跟进人', '门户账号', '备注', '结算方式', '结算描述', '支付方式', '创建时间', '操作']
FBA_HEADER = ['父ASIN', '仓库', '图片', 'ASIN', 'MSKU', 'FNSKU', '品名/SKU', '负责人', '属性', 'SPU', '款名', '品牌', '分类', '仓储类型', '配送方式', 'FBA总库存',
              'FBA可用库存', 'FBA可售', 'FBM可售', 'FBA调仓中', 'FBA待发货', 'FBA预留', 'FBA待调仓', 'FBA计划入库', 'FBA标发在途', 'FBA实际在途', 'FBA入库中',
              'FBA不可售', 'FBA调查中', 'FBA总库存成本', 'FBA总货值', '单位采购成本', '单位头程费用', '预警状态', '0-30天库龄', '31-60天库龄', '61-90天库龄',
              '91-180天库龄', '181-270天库龄', '271-330天库龄', '331-365天库龄', '365天以上库龄', '推荐操作', '售出率', '预计冗余数量', '预计30天仓储费',
              '最低库存水平', '库存水平健康度', '历史供货天数', '低库存水平费收取情况', 'AWD在库', 'AWD可用量', 'AWD待发货量', 'AWD标发在途', 'AWD实际在途',
              'AWD → FBA 实际在途', 'AWD → FBA 标发在途', 'AWD可用+在途库存合计']
LOCAL_HEADER = ['图片', '品名/SKU', '店铺/FNSKU', '识别码', 'MSKU', '国家(地区)', '仓库', '仓位', '款名/SPU', '属性', '分类', '品牌', 'Listing负责人', '产品负责人', '单位',
                '型号', '产品状态', '备注', '采购计划创建人', '可用量', '可用锁定量', '次品量', '次品锁定量', '预锁定量', '待检待上架量', '预估可用箱数', '实际可用箱数',
                '箱库存量', '散货库存量', '待到货量', '期望可用量', '期望待到货量', '调拨在途', '调拨在途货值', '调拨在途费用', '调拨在途头程成本', '调拨在途库存成本',
                '移除在途', 'FBA发货单待配货量', '实际总量', '预计总量', '安全库存量', '最大可加工量', '采购单价', '单位费用', '单位头程', '单位库存成本', '货值', '费用',
                '头程', '库存成本', '平均库龄', '预警状态', '0-15天库龄', '16-30天库龄', '31-90天库龄', '91天以上库龄']

# 供应商（虚构）
SUPPLIERS = [
    ('SUP001', '义乌市彩虹文具有限公司', '深圳仓', '50-100人', 'A', '钱采购', '月结', '月结 30 天', '银行转账', '2024-02-18 10:00:00'),
    ('SUP002', '东莞市启明塑胶制品有限公司', '深圳仓', '100-300人', 'B', '严采购', '款到发货', '预付 30%，发货前付清', '银行转账', '2025-11-06 15:20:00'),
    ('SUP003', '中山市光谷照明科技有限公司', '深圳仓', '100-300人', 'B', '严采购', '月结', '月结 30 天', '银行转账', '2023-05-12 09:30:00'),
    ('SUP004', '深圳市星辰电子有限公司', '深圳仓', '300人以上', 'A', '钱采购', '月结', '月结 60 天', '银行转账', '2025-10-20 11:00:00'),
    ('SUP005', '宁波市海韵包装材料有限公司', '深圳仓', '20-50人', 'C', '严采购', '现结', '到货付款', '支付宝', '2024-08-01 14:00:00'),
]
SNAME = {s[0]: s[1] for s in SUPPLIERS}

# 父 ASIN → (款名, SPU, 店铺, 分类, 单价, 头程, 供应商, 采购员, 交期天数, 月采购量 A/B)
PARENTS = {
    'B0TOYT0100': ('儿童液晶写字板', 'SPU-T01', '玩具店-US', '玩具', 22.72, 7.81, 'SUP001', '严采购', 20, (2800, 1900)),
    'B0TOYT0200': ('儿童玩具手机', 'SPU-T02', '玩具店-US', '玩具', 28.32, 10.62, 'SUP002', '严采购', 20, (1400, 900)),
    'B0TOYT0300': ('磁性画板', 'SPU-T03', '玩具店-US', '玩具', 21.76, 8.96, 'SUP001', '钱采购', 20, (800, 500)),
    'B0LGTL0100': ('LED 灯带', 'SPU-L01', '灯具店-US', '灯具', 15.90, 6.36, 'SUP003', '严采购', 25, (3300, 2300)),
    'B0LGTL0200': ('智能氛围灯', 'SPU-L02', '灯具店-US', '灯具', 36.21, 11.72, 'SUP004', '钱采购', 20, (1000, 700)),
    'B0LGTL0300': ('星空投影灯', 'SPU-L03', '灯具店-US', '灯具', 31.86, 12.39, 'SUP003', '严采购', 25, (400, 250)),
}
OWNER = {'B0TOYT0100': '张三', 'B0TOYT0200': '李四', 'B0TOYT0300': '张三', 'B0LGTL0100': '赵六', 'B0LGTL0200': '孙七', 'B0LGTL0300': '孙七'}
MONTHS = ['2026-09', '2026-10', '2026-11']
CUTOFF = datetime(2026, 11, 30, 18, 0, 0)


def rnd(*key):
    h = hashlib.md5('|'.join(map(str, key)).encode('utf-8')).hexdigest()
    return int(h[:8], 16) / 0xFFFFFFFF


def code(parent, var):
    return parent[2] + parent[6:8] + '-' + var  # B0TOYT0100 → T01-A


def money(x):
    return f'{x:,.2f}'


def price(parent, sup, month):
    base = PARENTS[parent][4]
    if sup == 'SUP001' and month >= '2026-10':
        return round(base * 0.98, 2)  # ④ 议价降 2%
    if sup == 'SUP004' and month == '2026-11':
        return round(base * 1.04, 2)  # ③ 涨价 4%
    return base


def write(name, header, rows):
    with open(os.path.join(HERE, name), 'w', newline='', encoding='utf-8-sig') as f:
        w = csv.DictWriter(f, fieldnames=header)
        w.writeheader()
        for r in rows:
            w.writerow({h: r.get(h, '') for h in header})
    print(f'{name}: {len(rows)} 行')


def write_stacked(name, parent_hdr, child_hdr, docs):
    """领星父项 / 子项导出：第 1 行父项表头、第 2 行子项表头，之后每个父项行下跟它的子项行（子项不带单号）。"""
    with open(os.path.join(HERE, name), 'w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow(parent_hdr)
        w.writerow(child_hdr)
        for parent, kids in docs:
            w.writerow([parent.get(h, '') for h in parent_hdr])
            for k in kids:
                w.writerow([k.get(h, '') for h in child_hdr])
    print(f'{name}: {len(docs)} 张单据，{sum(len(k) for _, k in docs)} 个子项')


def main():
    write('lx_suppliers.csv', SUP_HEADER, [
        {'供应商代码': c, '供应商名称': n, '关联仓库': wh, '规模': sc, '级别': lv, '跟进人': fo, '结算方式': sm, '结算描述': sd, '支付方式': pm, '创建时间': ct}
        for c, n, wh, sc, lv, fo, sm, sd, pm, ct in SUPPLIERS
    ])

    po_docs, in_docs = [], []  # (父项, [子项])
    seq = {}
    in_seq = {}
    for mi, month in enumerate(MONTHS):
        y, m = map(int, month.split('-'))
        for pi, (parent, p) in enumerate(PARENTS.items()):
            name, spu, shop, cat, _, _, sup, buyer, lead, qtys = p
            dd = 2 + pi + int(rnd(parent, month, 'd') * 6)
            if sup == 'SUP003' and month == '2026-11':
                dd = 2 + pi // 2  # ① 11 月初下单，月底应到未到
            ordered = datetime(y, m, dd, 9 + pi, 15, 0)
            created = ordered - timedelta(hours=20)
            day_key = ordered.strftime('%y%m%d')
            seq[day_key] = seq.get(day_key, 0) + 1
            po = f'PO{day_key}{seq[day_key]:03d}'
            expected = (ordered + timedelta(days=lead)).date()
            unit = price(parent, sup, month)

            # 到货：中山光谷迟到 5–12 天；其余 −2…+2 天
            if sup == 'SUP003':
                delay = 5 + int(rnd(po, 'late') * 8)
            elif sup == 'SUP002' and month == '2026-09':
                delay = 6  # ② 东莞启明 9 月也迟到
            else:
                delay = int(rnd(po, 'late') * 5) - 2
            arrive = datetime.combine(expected, datetime.min.time()) + timedelta(days=delay, hours=10 + pi)
            # ② 东莞启明 10 月缺货：只到 92%
            short = 0.92 if (sup == 'SUP002' and month == '2026-10') else 1.0
            lines = []
            for vi, var in enumerate(('A', 'B')):
                qty = qtys[vi] + int(rnd(parent, month, var) * 4) * 100
                lines.append((var, qty))

            # 分批到货：大单分两次（先到 60%，5 天后到余量）
            split = sum(q for _, q in lines) >= 4000 or (sup == 'SUP004' and month == '2026-11')  # ⑦ 星辰 11 月单分批，余量 12 月初到
            deliveries = [(arrive, 0.6), (arrive + timedelta(days=5), 0.4)] if split else [(arrive, 1.0)]
            arrived = [(t, f) for t, f in deliveries if t <= CUTOFF]
            frac_recv = sum(f for _, f in arrived) * short

            cancelled = parent == 'B0TOYT0300' and month == '2026-11'  # ⑥ 作废单
            total_amt = sum(q * unit for _, q in lines)
            total_qty = sum(q for _, q in lines)
            recv_total = 0
            child_rows = []
            for li, (var, qty) in enumerate(lines):
                c = code(parent, var)
                received = 0 if cancelled else round(qty * frac_recv)
                recv_total += received
                ret = exc = 0
                if received:
                    rate = 0.04 if sup == 'SUP002' else 0.004
                    ret = round(received * rate * (0.4 + rnd(po, var, 'r') * 0.3))
                    exc = round(received * rate * (0.4 + rnd(po, var, 'e') * 0.3))
                closed_short = short < 1 and frac_recv >= short - 1e-9
                end_diff = qty - received if closed_short else 0
                pending = 0 if (cancelled or closed_short) else max(qty - received, 0)
                child_rows.append({
                    '明细编号': f'{po}-{li + 1}',
                    '款名/SPU': f'{name}/{spu}',
                    '品名/SKU': f'{name}（款式{var}）/KKD-{c}',
                    '店铺': shop,
                    'MSKU/FNSKU': f'{c}-US/X00{c.replace("-", "")}9K',
                    '分类': cat,
                    '单位': '个',
                    '单价': f'{unit:.2f}',
                    '含税单价': f'{unit * 1.13:.2f}',
                    '参考价': f'{PARENTS[parent][4]:.2f}',
                    '单位费用': '0.00',
                    '含费用采购价': f'{unit:.2f}',
                    '采购金额': money(qty * unit),
                    '采购量': qty,
                    '税率': '13%',
                    '税额': money(qty * unit * 0.13),
                    '价税合计': money(qty * unit * 1.13),
                    '到货量': received,
                    '超量收货量': 0,
                    '待到货量': pending,
                    '换货量': exc,
                    '退货量': ret,
                    '结束差异量': end_diff,
                    '结束到货原因': '供应商缺货，结单' if end_diff else '',
                    '预计到货时间': expected.isoformat(),
                    '计划创建人': '冯计划',
                })
            if cancelled:
                status, pay = '已作废', '未付款'
            elif recv_total >= total_qty or (short < 1 and frac_recv >= short - 1e-9):
                status, pay = '已完成', '已付款'
            elif recv_total > 0:
                status, pay = '部分到货', '部分付款'
            else:
                status, pay = '待到货', '未付款' if sup != 'SUP002' else '部分付款'
            parent_row = {
                '采购单号': po, '配送方式': '供应商送货', '供应商': SNAME[sup], '采购仓库': '深圳仓', '采购方': '示例贸易有限公司', '采购员': buyer,
                '采购总额/付款状态': f'¥{money(total_amt)}/{pay}', '运费': '0.00', '到货量/采购量': f'{recv_total}/{total_qty}',
                '创建时间': created.strftime('%Y-%m-%d %H:%M:%S'), '下单时间': ordered.strftime('%Y-%m-%d %H:%M:%S'), '采购状态': status,
            }
            po_docs.append((parent_row, child_rows))

            if cancelled:
                continue
            for t, f in arrived:
                k = t.strftime('%y%m%d')
                in_seq[k] = in_seq.get(k, 0) + 1
                kids = []
                for var, qty in lines:
                    c = code(parent, var)
                    q = round(qty * f * short)
                    # ② 东莞启明入库质检次品约 4.5%，其余约 0.3%
                    bad = round(q * (0.045 if sup == 'SUP002' else 0.003) * (0.8 + rnd(po, var, t, 'qc') * 0.4))
                    kids.append({
                        '品名/SKU': f'{PARENTS[parent][0]}（款式{var}）/KKD-{c}', 'FNSKU/店铺': f'X00{c.replace("-", "")}9K/{shop}', '入库量': q, '良品量': q - bad,
                        '次品量': bad, '待检量': 0, '单价(¥)': f'{unit:.2f}', '单位费用(¥)': '0.00', '单位头程(¥)': '0.00', '单位入库成本(¥)': f'{unit:.2f}',
                        '货值(¥)': money(q * unit), '费用(¥)': '0.00', '头程(¥)': '0.00', '入库成本(¥)': money(q * unit),
                    })
                in_docs.append(({
                    '入库单号': f'RK{k}{in_seq[k]:03d}', '入库仓库': '深圳仓', '类型': '采购入库', '供应商': SNAME[sup], '关联单号': po,
                    '创建人/创建时间': f'孔仓储/{(t - timedelta(hours=2)).strftime("%Y-%m-%d %H:%M:%S")}',
                    '操作人/入库时间': f'孔仓储/{t.strftime("%Y-%m-%d %H:%M:%S")}', '总入库量': sum(x['入库量'] for x in kids), '付款状态': pay,
                }, kids))

    # 宁波海韵包装：一张小额包材单（不对应 Listing）
    po_docs.append(({
        '采购单号': 'PO261008099', '供应商': SNAME['SUP005'], '采购仓库': '深圳仓', '采购方': '示例贸易有限公司', '采购员': '严采购',
        '采购总额/付款状态': '¥3,600.00/已付款', '到货量/采购量': '6000/6000', '创建时间': '2026-10-08 09:00:00', '下单时间': '2026-10-08 10:00:00',
        '采购状态': '已完成'}, [{'明细编号': 'PO261008099-1', '品名/SKU': '彩盒（通用）/PKG-BOX-01', '单位': '个', '单价': '0.60', '含税单价': '0.68',
        '采购金额': '3,600.00', '采购量': 6000, '税率': '13%', '到货量': 6000, '待到货量': 0, '换货量': 0, '退货量': 0, '结束差异量': 0, '预计到货时间': '2026-10-15',
    }]))
    in_docs.append(({
        '入库单号': 'RK261014099', '入库仓库': '深圳仓', '类型': '采购入库', '供应商': SNAME['SUP005'], '关联单号': 'PO261008099',
        '创建人/创建时间': '孔仓储/2026-10-14 09:00:00', '操作人/入库时间': '孔仓储/2026-10-14 11:00:00', '总入库量': 6000, '付款状态': '已付款',
    }, [{'品名/SKU': '彩盒（通用）/PKG-BOX-01', '入库量': 6000, '良品量': 6000, '次品量': 0, '待检量': 0, '单价(¥)': '0.60', '入库成本(¥)': '3,600.00'}]))
    # 一张手工入库（无关联单号，不参与绩效）
    in_docs.append(({
        '入库单号': 'RK261130900', '入库仓库': '深圳仓', '类型': '其他入库', '关联单号': '', '创建人/创建时间': '孔仓储/2026-11-30 15:00:00',
        '操作人/入库时间': '孔仓储/2026-11-30 16:00:00', '总入库量': 12, '备注': '退货翻新入库',
    }, [{'品名/SKU': '儿童液晶写字板（款式A）/KKD-T01-A', '入库量': 12, '良品量': 12, '次品量': 0, '待检量': 0}]))

    write_stacked('lx_purchase_2026-09_11.csv', PO_PARENT, PO_CHILD, po_docs)
    write_stacked('lx_inbound_2026-09_11.csv', IN_PARENT, IN_CHILD, in_docs)

    # ───────── FBA 库存快照（2026-11-30） ─────────
    # 可售与在途对齐 inventory_2026-11-30.csv（阶段 2 预测 Demo），A/B 按 6:4 拆
    sellable = {'B0TOYT0100': (5200, 3000), 'B0LGTL0100': (4800, 2000), 'B0TOYT0200': (3200, 4000), 'B0LGTL0200': (6400, 1500), 'B0TOYT0300': (1500, 1000), 'B0LGTL0300': (2600, 0)}
    # 库龄画像：(0-30, 31-60, 61-90, 91-180, 181-270, 271-330) 占比
    ages = {
        'B0TOYT0100': (0.55, 0.30, 0.12, 0.03, 0, 0),
        'B0TOYT0200': (0.45, 0.30, 0.15, 0.10, 0, 0),
        'B0TOYT0300': (0.60, 0.30, 0.10, 0, 0, 0),
        'B0LGTL0100': (0.50, 0.30, 0.12, 0.06, 0.02, 0),
        'B0LGTL0200': (0.20, 0.15, 0.15, 0.20, 0.22, 0.08),  # ⑤ 积压
        'B0LGTL0300': (0.55, 0.35, 0.10, 0, 0, 0),
    }
    excess = {'B0LGTL0200': 0.35, 'B0TOYT0200': 0.05}
    fba_rows = []
    for parent, p in PARENTS.items():
        name, spu, shop, cat, cost, firstleg = p[:6]
        sell, inbound = sellable[parent]
        for var, share in (('A', 0.6), ('B', 0.4)):
            c = code(parent, var)
            s = round(sell * share)
            res = round(s * 0.04)
            uns = round(s * (0.02 if parent == 'B0TOYT0200' else 0.005))
            tot = s + res + uns
            buckets = [round(tot * a) for a in ages[parent]]
            buckets[0] += tot - sum(buckets)
            ex = round(tot * excess.get(parent, 0))
            storage = round(tot * (0.95 if cat == '灯具' else 0.75) + sum(buckets[4:]) * 1.8, 2)
            health = '冗余' if ex else ('健康' if s > 0 else '缺货')
            fba_rows.append({
                '父ASIN': parent, '仓库': f'{shop}美国仓', 'ASIN': parent[:8] + var + '0', 'MSKU': f'{c}-US', 'FNSKU': f'X00{c.replace("-", "")}9K',
                '品名/SKU': f'{name}（款式{var}）/KKD-{c}', '负责人': OWNER[parent], 'SPU': spu, '款名': name, '分类': cat,
                '仓储类型': '标准件', '配送方式': 'FBA', 'FBA总库存': tot, 'FBA可用库存': s, 'FBA可售': s, 'FBA预留': res,
                'FBA实际在途': round(inbound * share), 'FBA不可售': uns, 'FBA总库存成本': money(tot * (cost + firstleg)), 'FBA总货值': money(tot * cost),
                '单位采购成本': f'{cost:.2f}', '单位头程费用': f'{firstleg:.2f}', '预警状态': '冗余' if ex else '正常',
                '0-30天库龄': buckets[0], '31-60天库龄': buckets[1], '61-90天库龄': buckets[2], '91-180天库龄': buckets[3],
                '181-270天库龄': buckets[4], '271-330天库龄': buckets[5], '331-365天库龄': 0, '365天以上库龄': 0,
                '推荐操作': '创建促销 / 移除' if ex else '', '售出率': f'{(0.9 if ex else 2.4) + rnd(c, "st"):.2f}', '预计冗余数量': ex,
                '预计30天仓储费': f'{storage:.2f}', '库存水平健康度': health, '历史供货天数': f'{40 + int(rnd(c, "sd") * 30) + (90 if ex else 0)}',
            })
    write('lx_fba_stock_2026-11-30.csv', FBA_HEADER, fba_rows)

    # ───────── 深圳仓库存明细（2026-11-30） ─────────
    local_rows = []
    for pi, (parent, p) in enumerate(PARENTS.items()):
        name, spu, shop, cat, cost, firstleg = p[:6]
        for var in ('A', 'B'):
            c = code(parent, var)
            safety = {'B0TOYT0100': 1500, 'B0LGTL0100': 1800}.get(parent, 500)
            avail = int(safety * (0.6 if parent in ('B0TOYT0100', 'B0LGTL0100') and var == 'A' else 1.2 + rnd(c, 'av')))
            defect = round(avail * (0.03 if parent == 'B0TOYT0200' else 0.002))
            to_arrive = 0
            for r in (ch for _, kids in po_docs for ch in kids):
                if r.get('品名/SKU', '').endswith(f'KKD-{c}'):
                    to_arrive += int(r.get('待到货量') or 0)
            a91 = round(avail * (0.25 if parent == 'B0LGTL0200' else 0.02))
            a31 = round(avail * 0.3)
            a16 = round(avail * 0.25)
            a0 = avail + defect - a91 - a31 - a16
            local_rows.append({
                '品名/SKU': f'{name}（款式{var}）/KKD-{c}', '店铺/FNSKU': '', 'MSKU': '', '国家(地区)': '', '仓库': '深圳仓', '仓位': f'A-{pi + 1:02d}-{var}',
                '款名/SPU': f'{name}/{spu}', '分类': cat, '单位': '个', '产品状态': '在售', '可用量': avail, '次品量': defect, '待检待上架量': 0,
                '待到货量': to_arrive, '调拨在途': 0, '实际总量': avail + defect, '预计总量': avail + defect + to_arrive, '安全库存量': safety,
                '采购单价': f'{cost:.2f}', '单位费用': '0.00', '单位头程': '0.00', '单位库存成本': f'{cost:.2f}', '货值': money((avail + defect) * cost),
                '库存成本': money((avail + defect) * cost), '平均库龄': 70 if parent == 'B0LGTL0200' else 24, '预警状态': '低于安全库存' if avail < safety else '正常',
                '0-15天库龄': a0, '16-30天库龄': a16, '31-90天库龄': a31, '91天以上库龄': a91,
            })
    write('lx_local_stock_2026-11-30.csv', LOCAL_HEADER, local_rows)


if __name__ == '__main__':
    main()
