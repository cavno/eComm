# -*- coding: utf-8 -*-
"""
eComm OS 配置基线 V1.1 —— Demo 数据生成器 + 提成参考计算器（金标准，Demo 数据包 V1.2：资金效率门槛按滚动 3 个月）
仅依赖 Python 标准库。运行：python calc_demo.py
输出：同目录下 01~12 号 CSV / JSON 文件。
上线后用同一批输入数据在系统中核算，结果应与 10/11/12 号预期结果一致（允许 ±0.01 元舍入差）。
所有比例、阶梯、系数、扣项均来自 PARAMS（与 09_提成方案参数.json 一致），可调整后重跑。
"""
import csv, json, os, random, calendar
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP

OUT = os.path.dirname(os.path.abspath(__file__))
RNG = random.Random(20261210)
MONTHS = ['2026-09', '2026-10', '2026-11']

def r2(x):
    return float(Decimal(str(x)).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP))

def r4(x):
    return float(Decimal(str(x)).quantize(Decimal('0.0001'), rounding=ROUND_HALF_UP))

def write_csv(name, header, rows):
    with open(os.path.join(OUT, name), 'w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow(header)
        for row in rows:
            w.writerow(row)

def month_days(ym):
    y, m = map(int, ym.split('-'))
    return [date(y, m, d) for d in range(1, calendar.monthrange(y, m)[1] + 1)]

def months_since(launch_ym, ym):
    ly, lm = map(int, launch_ym.split('-'))
    y, m = map(int, ym.split('-'))
    return (y - ly) * 12 + (m - lm) + 1

# ----------------------------------------------------------------------------
# 一、全部可调参数（与配置基线 V1.1 第 3 节一致）
# ----------------------------------------------------------------------------
PARAMS = {
    'basis': '结算口径',
    'perf_coef': {'S': 1.2, 'A': 1.1, 'B': 1.0, 'C': 0.8, 'D': 0.0},
    'attribution': {
        'stage_by_month': [[1, 6, '新品期'], [7, 12, '成长期'], [13, 9999, '成熟期']],
        'template': {
            '新品期': {'主运营': 0.60, '副运营': 0.0, '广告投放': 0.20, '开发人': 0.20},
            '成长期': {'主运营': 0.70, '副运营': 0.0, '广告投放': 0.20, '开发人': 0.10},
            '成熟期': {'主运营': 0.80, '副运营': 0.0, '广告投放': 0.20, '开发人': 0.0},
        },
        'main_vice_split': [0.7, 0.3],
        'no_developer_goes_to': '主运营',
        'sales_share_for_appraisal': {'主运营': 1.0, '副运营': 0.3},
        'handover_policy': '按日拆分',
    },
    'DEMO-OPS-01': {
        'gate_min_margin': 0.10, 'gate_min_sales_completion': 0.80,
        'progressive': [[0, 50000, 0.02], [50000, 100000, 0.03], [100000, None, 0.04]],
        'gross_ach_coef': [[0, 0.8, 0.6], [0.8, 1.0, 0.9], [1.0, 1.2, 1.0], [1.2, None, 1.2]],
        'payback_rate_threshold': 0.20, 'payback_coef_pass': 1.0, 'payback_coef_fail': 0.9,
        # PRD v2.0 Q1：资金效率门槛默认按滚动 3 个月（含当月；窗口内无数据的月份不计）
        'payback_rate_window_months': 3,
        'ded_aging_rate': 0.01, 'ded_longterm_rate': 0.50, 'ded_refund_excess_gross_rate': 0.50,
        'refund_benchmark': {'玩具': 0.04, '灯具': 0.05},
        'deductions_when_gate_failed': False,
        'account_red_veto': True,
        'cap_salary_multiple': 2.0,
        'team_pool_rate': 0.10, 'pool_clamp': [0.8, 1.2],
        'payout_current': 0.80,
    },
    'DEMO-OPS-02': {
        'bu_fixed_cost_alloc': 30000, 'gate_min_roi': 2.0, 'roi_window_months': 3, 'rate': 0.015,
        'roi_coef': [[2.0, 2.5, 1.0], [2.5, 3.0, 1.1], [3.0, None, 1.2]],
        'cap_salary_multiple': 3.0, 'payout_current': 0.70,
    },
    'DEMO-OPS-03': {
        'dept_fixed_cost_alloc': 20000, 'gate_min_roi': 2.0, 'roi_window_months': 3, 'rate': 0.008,
        'roi_coef': [[2.0, 2.5, 1.0], [2.5, 3.0, 1.1], [3.0, None, 1.2]],
        'cap_salary_multiple': 3.0, 'payout_current': 0.70,
    },
    'DEMO-ADS-01': {
        'rate': 0.05, 'tacos_target': {'事业部一': [0.08, 0.13], '事业部二': [0.07, 0.12]},
        'tacos_coef_within': 1.0, 'tacos_coef_over_le_2pp': 0.8, 'tacos_coef_over_gt_2pp': 0.5,
        'cap': 15000, 'payout_current': 0.80,
    },
    'DEMO-DEV-01': {
        'rate': 0.05, 'gate_min_margin': 0.10,
        'events': {'立项通过': 500, 'G3毕业': 3000, '首年毛利达成': 5000},
        'cap': 20000, 'payout_current_share_component': 0.80,
    },
    'DEMO-SCM-01': {
        'base': 3000,
        'turnover_rows': [[10, None], [8, 10], [6, 8], [0, 6]],
        'stockout_cols': [[None, 0.02], [0.02, 0.03], [0.03, 0.05], [0.05, None]],
        'matrix': [[1.5, 1.3, 1.0, 0.6], [1.3, 1.1, 0.9, 0.5], [1.0, 0.9, 0.7, 0.3], [0.6, 0.5, 0.3, 0.0]],
        'acc_coef': [[0.80, None, 1.1], [0.70, 0.80, 1.0], [0, 0.70, 0.8]],
    },
    'DEMO-PUR-01': {'rate': 0.05, 'gate_on_time': 0.95, 'gate_pass_rate': 0.98, 'cap': 10000},
    'DEMO-BONUS-01': {
        'company_other_fixed_cost': 60000, 'pool_rate': 0.02,
        'grade_base': {'P1': 1000, 'P2': 1500, 'P3': 2000, 'M1': 3000}, 'cap_multiple_of_base': 2.0,
    },
    'KPI_DEFINITIONS': {
        '回款金额': '亚马逊结算释放净额 = 平台收入 − 平台退款 − 平台支出 − 广告费（即毛利 + 采购成本 + 头程成本 + 站外测评）',
        '商品投入': '采购成本 + 头程成本',
        'ROI（投入回款比）': '回款金额 ÷ 商品投入，目标 ≥ 2（即 1 : 2）',
        '回款率': '（回款金额 − 商品投入）÷ 销售额，目标 ≥ 20%',
        '年化库存周转次数': '年化销售成本 ÷ 平均库存成本，目标 ≥ 8 次（约 45 天）',
    },
}

def tier_lookup(table, x):
    """table: [[lo, hi, value], ...]，区间 [lo, hi)，hi=None 表示无上限"""
    for lo, hi, v in table:
        if x >= lo and (hi is None or x < hi):
            return v
    return table[0][2]

def progressive(amount, brackets):
    total = 0.0
    for lo, hi, rate in brackets:
        if amount <= lo:
            break
        upper = amount if hi is None else min(amount, hi)
        total += (upper - lo) * rate
    return total

# ----------------------------------------------------------------------------
# 二、组织、人员、薪资、产品与责任归属（Demo）
# ----------------------------------------------------------------------------
EMPLOYEES = [
    # 工号, 姓名, 部门, 岗位, 职级, 月薪（仅运营序列有参考值）
    ['E001', '周总监', '运营部', '运营总监', 'M3', 15000],
    ['E101', '王经理', '事业部一（玩具）', '运营部门经理', 'M2', 9000],
    ['E102', '张三', '事业部一（玩具）', '运营主管/专员', 'P2', 6000],
    ['E103', '李四', '事业部一（玩具）', '运营主管/专员', 'P2', 6000],
    ['E201', '陈经理', '事业部二（灯具）', '运营部门经理', 'M2', 9000],
    ['E202', '赵六', '事业部二（灯具）', '运营主管/专员', 'P2', 6000],
    ['E203', '孙七', '事业部二（灯具）', '运营主管/专员', 'P2', 6000],
    ['E301', '刘广告', '市场推广部', '广告投放专员', 'P2', ''],
    ['E302', '吴广告', '市场推广部', '广告投放专员', 'P2', ''],
    ['E401', '郑开发', '市场推广部', '产品开发', 'P3', ''],
    ['E402', '韩分析', '市场推广部', '数据分析师', 'P2', ''],
    ['E403', '杨邮件', '市场推广部', 'EDM邮件营销专员', 'P1', ''],
    ['E404', '朱社区', '市场推广部', '社区运营专员', 'P1', ''],
    ['E501', '冯计划', '运营部·计划组', '订单与计划管理专家', 'P3', ''],
    ['E601', '秦客服', '客服部', '客服经理', 'M1', ''],
    ['E602', '许客服', '客服部', '英语客服', 'P1', ''],
    ['E603', '何客服', '客服部', '英语客服', 'P1', ''],
    ['E701', '吕美工', '设计部', '美工', 'P2', ''],
    ['E702', '施美工', '设计部', '美工', 'P2', ''],
    ['E703', '张文案', '设计部', '文案', 'P2', ''],
    ['E801', '孔仓储', '仓库物流部', '仓储项目经理', 'M1', ''],
    ['E802', '曹物流', '仓库物流部', '物流助理', 'P1', ''],
    ['E901', '钱采购', '采购部', '采购经理', 'M1', ''],
    ['E902', '严采购', '采购部', '采购主管/采购员', 'P2', ''],
    ['E951', '华财务', '财务部', '财务分析经理', 'M1', ''],
    ['E961', '金行政', '行政部', '行政专员', 'P1', ''],
]
EMP = {e[0]: e for e in EMPLOYEES}
NAME = {e[0]: e[1] for e in EMPLOYEES}
SALARY = {e[0]: e[5] for e in EMPLOYEES}
BU_MANAGER = {'事业部一': 'E101', '事业部二': 'E201'}
DIRECTOR = 'E001'
SUPPORT = ['E402', 'E403', 'E404', 'E601', 'E602', 'E603', 'E701', 'E702', 'E703', 'E801', 'E802', 'E951', 'E961']

PERF = {  # 绩效等级（Demo 考核结果）：9 月、10 月、11 月
    'E001': 'AAA', 'E101': 'AAA', 'E102': 'AAS', 'E103': 'BCB', 'E201': 'BAA', 'E202': 'ABA', 'E203': 'BAA',
    'E301': 'BAA', 'E302': 'ABA', 'E401': 'AAS', 'E402': 'BAA', 'E403': 'BBA', 'E404': 'ABB', 'E501': 'BBA',
    'E601': 'AAA', 'E602': 'BAB', 'E603': 'ABA', 'E701': 'BBA', 'E702': 'ABA', 'E703': 'AAB', 'E801': 'BAA',
    'E802': 'BBB', 'E901': 'ABA', 'E902': 'BAA', 'E951': 'AAA', 'E961': 'BBB',
}
def perf_grade(emp, ym):
    return PERF[emp][MONTHS.index(ym)]

PARENTS = [
    dict(code='T01', pasin='B0TOYT0100', name='儿童液晶写字板', bu='事业部一', cat='玩具', shop='玩具店-US', launch='2024-03',
         price=142.0, units={'A': 1800, 'B': 1200}, season={'2026-09': 1.0, '2026-10': 1.1, '2026-11': 1.6},
         ads=0.085, purchase=0.160, firstleg=0.055, test=0.003, refund=0.035, fba=0.150, promo=0.025),
    dict(code='T02', pasin='B0TOYT0200', name='儿童玩具手机', bu='事业部一', cat='玩具', shop='玩具店-US', launch='2026-01',
         price=177.0, units={'A': 900, 'B': 600}, season={'2026-09': 1.0, '2026-10': 1.1, '2026-11': 1.6},
         ads=0.120, purchase=0.160, firstleg=0.060, test=0.008, refund=0.040, fba=0.135, promo=0.025),
    dict(code='T03', pasin='B0TOYT0300', name='磁性画板', bu='事业部一', cat='玩具', shop='玩具店-US', launch='2026-09',
         price=128.0, ramp={'2026-09': (250, 150), '2026-10': (450, 250), '2026-11': (800, 500)},
         ads=0.220, purchase=0.170, firstleg=0.070, test=0.040, refund=0.045, fba=0.165, promo=0.060),
    dict(code='L01', pasin='B0LGTL0100', name='LED 灯带', bu='事业部二', cat='灯具', shop='灯具店-US', launch='2023-06',
         price=106.0, units={'A': 2500, 'B': 1800}, season={'2026-09': 1.0, '2026-10': 1.05, '2026-11': 1.35},
         ads=0.080, purchase=0.150, firstleg=0.060, test=0.002, refund=0.050, fba=0.170, promo=0.025),
    dict(code='L02', pasin='B0LGTL0200', name='智能氛围灯', bu='事业部二', cat='灯具', shop='灯具店-US', launch='2025-12',
         price=213.0, units={'A': 700, 'B': 500}, season={'2026-09': 1.0, '2026-10': 1.05, '2026-11': 1.35},
         ads=0.115, purchase=0.170, firstleg=0.055, test=0.006, refund=0.055, fba=0.115, promo=0.025),
    dict(code='L03', pasin='B0LGTL0300', name='星空投影灯', bu='事业部二', cat='灯具', shop='灯具店-US', launch='2026-08',
         price=177.0, ramp={'2026-09': (200, 120), '2026-10': (380, 220), '2026-11': (700, 420)},
         ads=0.200, purchase=0.180, firstleg=0.070, test=0.035, refund=0.060, fba=0.135, promo=0.050),
]
PBY = {p['code']: p for p in PARENTS}

OWNERSHIP = [  # 父ASIN代码, 角色, 工号, 比例, 生效起, 生效止
    ['T01', '主运营', 'E102', 1.0, '2024-03-01', ''], ['T01', '副运营', 'E103', 1.0, '2026-01-01', ''], ['T01', '广告投放', 'E301', 1.0, '2024-03-01', ''],
    ['T02', '主运营', 'E103', 1.0, '2026-01-01', ''], ['T02', '开发人', 'E401', 1.0, '2026-01-01', ''], ['T02', '广告投放', 'E301', 1.0, '2026-01-01', ''],
    ['T03', '主运营', 'E102', 1.0, '2026-09-01', ''], ['T03', '开发人', 'E401', 1.0, '2026-09-01', ''], ['T03', '广告投放', 'E301', 1.0, '2026-09-01', ''],
    ['L01', '主运营', 'E202', 1.0, '2023-06-01', ''], ['L01', '广告投放', 'E302', 1.0, '2023-06-01', ''],
    ['L02', '主运营', 'E203', 1.0, '2025-12-01', ''], ['L02', '开发人', 'E401', 1.0, '2025-12-01', ''], ['L02', '广告投放', 'E302', 1.0, '2025-12-01', ''],
    ['L03', '主运营', 'E202', 1.0, '2026-08-01', '2026-11-15'], ['L03', '主运营', 'E203', 1.0, '2026-11-16', ''],
    ['L03', '开发人', 'E401', 1.0, '2026-08-01', ''], ['L03', '广告投放', 'E302', 1.0, '2026-08-01', ''],
]

def owners_on(code, d):
    res = {}
    for c, role, emp, ratio, f, t in OWNERSHIP:
        if c != code:
            continue
        fd = date.fromisoformat(f)
        td = date.fromisoformat(t) if t else date(9999, 12, 31)
        if fd <= d <= td:
            res.setdefault(role, []).append((emp, ratio))
    return res

def stage_of(code, ym):
    n = months_since(PBY[code]['launch'], ym)
    for lo, hi, s in PARAMS['attribution']['stage_by_month']:
        if lo <= n <= hi:
            return s, n
    return '成熟期', n

def shares_on(code, d):
    """返回 {工号: {角色: 毛利份额}}，按配置的分配模板计算"""
    ym = d.strftime('%Y-%m')
    stage, _ = stage_of(code, ym)
    tpl = dict(PARAMS['attribution']['template'][stage])
    own = owners_on(code, d)
    if '开发人' not in own and tpl['开发人'] > 0:
        tpl['主运营'] += tpl['开发人']
        tpl['开发人'] = 0.0
    if '副运营' in own:
        main_total = tpl['主运营']
        tpl['主运营'] = main_total * PARAMS['attribution']['main_vice_split'][0]
        tpl['副运营'] = main_total * PARAMS['attribution']['main_vice_split'][1]
    out = {}
    for role, share in tpl.items():
        if share <= 0 or role not in own:
            continue
        for emp, ratio in own[role]:
            out.setdefault(emp, {})
            out[emp][role] = out[emp].get(role, 0.0) + share * ratio
    return out

def sales_share_on(code, d):
    own = owners_on(code, d)
    out = {}
    for role, s in PARAMS['attribution']['sales_share_for_appraisal'].items():
        for emp, ratio in own.get(role, []):
            out[emp] = out.get(emp, 0.0) + s * ratio
    return out

# ----------------------------------------------------------------------------
# 三、生成销售明细（42 列，与销售明细透视台 v3 完全一致）
# ----------------------------------------------------------------------------
DIM_COLS = ['国家', '日期', 'MSKU', 'ASIN', '父ASIN', '店铺', '品名', 'SKU', '父品名汇总', 'Listing负责人', '部门', '分类']
NUM_COLS = ['销量', '补（换）货量', '多渠道销量', '销售额', '买家运费', '促销折扣', '退款金额', '退款量', '其它收入',
            'FBA库存赔偿', '平台费', 'FBA发货费', '其他订单费用', '月仓储', '长期仓储', 'FBA销毁费', 'FBA移除费', '其他仓储费',
            '广告费', '推广费', 'FBA国际物流运费', '调整费', '平台其他费', '入库配置费', '采购单价', '采购成本', '头程单价',
            '头程成本', '站外测评', '毛利']
MONEY_IN_GROSS = [c for c in NUM_COLS if c not in ('销量', '补（换）货量', '多渠道销量', '退款量', '采购单价', '头程单价', '毛利')]

def jitter(x, pct):
    return x * (1 + RNG.uniform(-pct, pct))

sales_rows = []   # 字典形式，便于计算
for ym in MONTHS:
    days = month_days(ym)
    for p in PARENTS:
        for child in ('A', 'B'):
            if 'ramp' in p:
                base_units = p['ramp'][ym][0 if child == 'A' else 1]
            else:
                base_units = p['units'][child] * p['season'][ym]
            units_month = int(round(jitter(base_units, 0.06)))
            # L03 在 11 月 16 日交接，按日期区间拆成两行（与财务导出的“日期区间”格式一致）
            segments = [(days[0], days[-1])]
            if p['code'] == 'L03' and ym == '2026-11':
                segments = [(days[0], date(2026, 11, 15)), (date(2026, 11, 16), days[-1])]
            for seg_from, seg_to in segments:
                frac = ((seg_to - seg_from).days + 1) / len(days)
                units = int(round(units_month * frac))
                price = p['price'] * (1 - 0.02 if ym == '2026-11' else 1)
                sales = units * price
                q4 = ym in ('2026-10', '2026-11')
                bf = ym == '2026-11'
                promo = -sales * jitter(p['promo'] * (2.0 if bf else 1.0), 0.05)
                refund_rate = jitter(p['refund'], 0.05)
                refund = -sales * refund_rate
                refund_units = int(round(units * refund_rate))
                other_income = sales * 0.001
                compensation = sales * RNG.choice([0, 0, 0.001, 0.002])
                platform = -sales * 0.15
                fba = -sales * jitter(p['fba'], 0.03)
                other_order = -sales * 0.001
                storage = -sales * (0.025 if q4 else 0.015)
                longterm = -sales * (0.002 if p['launch'] < '2025-01' else 0.0)
                destroy = -sales * (0.001 if (p['code'] == 'L01' and ym == '2026-10') else 0.0)
                removal = -sales * (0.0015 if (p['code'] == 'T01' and ym == '2026-09') else 0.0)
                other_storage = 0.0
                ads = -sales * jitter(p['ads'], 0.05)
                marketing = -sales * (0.02 if bf else 0.012)
                intl = 0.0
                adjust = 0.0
                platform_other = -sales * 0.001
                inbound = -sales * 0.006
                pu_price = p['price'] * p['purchase']
                fl_price = p['price'] * p['firstleg']
                purchase = -units * pu_price
                firstleg = -units * fl_price
                test = -sales * jitter(p['test'], 0.05)
                vals = {
                    '销量': units, '补（换）货量': 0, '多渠道销量': 0, '销售额': sales, '买家运费': 0.0, '促销折扣': promo,
                    '退款金额': refund, '退款量': refund_units, '其它收入': other_income, 'FBA库存赔偿': compensation,
                    '平台费': platform, 'FBA发货费': fba, '其他订单费用': other_order, '月仓储': storage, '长期仓储': longterm,
                    'FBA销毁费': destroy, 'FBA移除费': removal, '其他仓储费': other_storage, '广告费': ads, '推广费': marketing,
                    'FBA国际物流运费': intl, '调整费': adjust, '平台其他费': platform_other, '入库配置费': inbound,
                    '采购单价': pu_price, '采购成本': purchase, '头程单价': fl_price, '头程成本': firstleg, '站外测评': test,
                }
                for k in list(vals):
                    if k not in ('销量', '补（换）货量', '多渠道销量', '退款量'):
                        vals[k] = r2(vals[k])
                vals['毛利'] = r2(sum(vals[c] for c in MONEY_IN_GROSS))
                main = owners_on(p['code'], seg_from)['主运营'][0][0]
                dims = {
                    '国家': '美国', '日期': f'{seg_from.isoformat()}~{seg_to.isoformat()}',
                    'MSKU': f"{p['code']}-{child}-US", 'ASIN': f"{p['pasin'][:8]}{child}0", '父ASIN': p['pasin'],
                    '店铺': p['shop'], '品名': f"{p['name']}（{'款式A' if child == 'A' else '款式B'}）", 'SKU': f"KKD-{p['code']}-{child}",
                    '父品名汇总': p['name'], 'Listing负责人': NAME[main], '部门': p['bu'], '分类': p['cat'],
                }
                row = dict(dims)
                row.update(vals)
                row['_code'] = p['code']; row['_ym'] = ym; row['_from'] = seg_from; row['_to'] = seg_to
                row['_payback'] = r2(vals['毛利'] - vals['采购成本'] - vals['头程成本'] - vals['站外测评'])
                row['_invest'] = r2(-vals['采购成本'] - vals['头程成本'])
                sales_rows.append(row)

write_csv('04_销售明细_2026-09至2026-11.csv', DIM_COLS + NUM_COLS,
          [[r[c] for c in DIM_COLS] + [r[c] for c in NUM_COLS] for r in sales_rows])

# 父ASIN × 月 汇总
def agg_parent(code, ym):
    rows = [r for r in sales_rows if r['_code'] == code and r['_ym'] == ym]
    s = {k: sum(r[k] for r in rows) for k in ('销售额', '毛利', '广告费', '长期仓储', '退款金额', '_payback', '_invest')}
    s['margin'] = s['毛利'] / s['销售额'] if s['销售额'] else 0
    s['refund_rate'] = -s['退款金额'] / s['销售额'] if s['销售额'] else 0
    return s
PA = {(p['code'], ym): agg_parent(p['code'], ym) for p in PARENTS for ym in MONTHS}

# ----------------------------------------------------------------------------
# 四、年度目标规划（Demo：按设定的达成率反推目标，演示门槛与系数效果）
# ----------------------------------------------------------------------------
DESIRED_ACH = {  # 主运营 × 月 的目标设定倍率（实际 ÷ 目标）
    ('E102', '2026-09'): 1.05, ('E102', '2026-10'): 0.95, ('E102', '2026-11'): 1.25,
    ('E103', '2026-09'): 0.90, ('E103', '2026-10'): 0.72, ('E103', '2026-11'): 1.02,
    ('E202', '2026-09'): 1.10, ('E202', '2026-10'): 1.00, ('E202', '2026-11'): 0.98,
    ('E203', '2026-09'): 0.85, ('E203', '2026-10'): 1.08, ('E203', '2026-11'): 1.15,
}
PLAN = {}
plan_rows = []
for ym in MONTHS:
    for p in PARENTS:
        a = PA[(p['code'], ym)]
        planned_main = 'E203' if (p['code'] == 'L03' and ym == '2026-11') else owners_on(p['code'], date.fromisoformat(ym + '-01'))['主运营'][0][0]
        k = DESIRED_ACH[(planned_main, ym)]
        rows = [r for r in sales_rows if r['_code'] == p['code'] and r['_ym'] == ym]
        units = sum(r['销量'] for r in rows)
        t_sales = round(a['销售额'] / k / 1000) * 1000
        t_gross = round(a['毛利'] / (k - 0.03) / 1000) * 1000
        t_units = int(round(units / k / 10) * 10)
        t_ads = round(-a['广告费'] / k / 100) * 100
        PLAN[(p['code'], ym)] = {'sales': t_sales, 'gross': t_gross}
        plan_rows.append([ym.replace('-', ''), '美国', p['pasin'], p['name'], NAME[planned_main], t_units, t_sales, t_gross, t_ads])
write_csv('05_年度目标规划_2026（Demo 版本 V1）.csv',
          ['月份', '国家', '父ASIN', '父体名称', '负责人', '销量', '销售额RMB', '毛利额RMB', '广告费金额RMB'], plan_rows)

# 目标按日分摊到人（与交接“按日拆分”口径一致）
def target_shares(code, ym):
    days = month_days(ym)
    gross_sh, sales_sh = {}, {}
    for d in days:
        for emp, roles in shares_on(code, d).items():
            for role, s in roles.items():
                gross_sh[(emp, role)] = gross_sh.get((emp, role), 0.0) + s / len(days)
        for emp, s in sales_share_on(code, d).items():
            sales_sh[emp] = sales_sh.get(emp, 0.0) + s / len(days)
    return gross_sh, sales_sh

# ----------------------------------------------------------------------------
# 五、业绩归属计算（个人业绩事实）
# ----------------------------------------------------------------------------
attr_rows = []
PERSON = {}  # (emp, ym) -> 汇总
def P(emp, ym):
    return PERSON.setdefault((emp, ym), {'attr_gross': {}, 'sales_actual': 0.0, 'sales_target': 0.0,
                                          'attr_gross_target': 0.0, 'scope': set(), 'ops_frac': {}})
for r in sales_rows:
    code, ym, d0 = r['_code'], r['_ym'], r['_from']
    stage, n = stage_of(code, ym)
    for emp, roles in shares_on(code, d0).items():
        for role, s in roles.items():
            g = r['毛利'] * s
            P(emp, ym)['attr_gross'][role] = P(emp, ym)['attr_gross'].get(role, 0.0) + g
            if role in ('主运营', '副运营'):
                P(emp, ym)['scope'].add(code)
            attr_rows.append([ym, r['父ASIN'], PBY[code]['name'], r['MSKU'], r['日期'], stage, n, NAME[emp], emp, role,
                              r4(s), r['毛利'], r2(g)])
    for emp, s in sales_share_on(code, d0).items():
        P(emp, ym)['sales_actual'] += r['销售额'] * s
for ym in MONTHS:
    for p in PARENTS:
        gsh, ssh = target_shares(p['code'], ym)
        for (emp, role), s in gsh.items():
            if role in ('主运营', '副运营'):
                P(emp, ym)['attr_gross_target'] += PLAN[(p['code'], ym)]['gross'] * s
        for emp, s in ssh.items():
            P(emp, ym)['sales_target'] += PLAN[(p['code'], ym)]['sales'] * s
write_csv('11_预期结果_业绩归属明细.csv',
          ['月份', '父ASIN', '父体名称', 'MSKU', '日期区间', '生命周期', '上架月序', '员工', '工号', '归属角色', '毛利份额', '行毛利', '归属毛利'],
          attr_rows)

# 运营角色在父ASIN上的扣减分摊比例（只在主运营 / 副运营之间分摊）
def ops_fraction(code, ym):
    days = month_days(ym)
    acc = {}
    for d in days:
        sh = shares_on(code, d)
        tot = sum(v for roles in sh.values() for k, v in roles.items() if k in ('主运营', '副运营'))
        for emp, roles in sh.items():
            v = sum(x for k, x in roles.items() if k in ('主运营', '副运营'))
            if v > 0 and tot > 0:
                acc[emp] = acc.get(emp, 0.0) + v / tot / len(days)
    return acc

# ----------------------------------------------------------------------------
# 六、扣减与事件输入（Demo）
# ----------------------------------------------------------------------------
AGING_VALUE = {('T01', '2026-09'): 20000, ('T01', '2026-10'): 25000, ('T01', '2026-11'): 18000,
               ('L01', '2026-09'): 40000, ('L01', '2026-10'): 45000, ('L01', '2026-11'): 30000,
               ('L02', '2026-10'): 10000}
ACCOUNT_RED = {('E202', '2026-10'): '灯具店-US 10 月 Listing 政策违规（红色事件）'}
DEV_EVENTS = [('2026-09', '立项通过', 1, '新品立项：儿童电子琴'), ('2026-10', '立项通过', 2, '新品立项：夜光拼图、USB 小夜灯'),
              ('2026-11', 'G3毕业', 1, '星空投影灯 L03 通过 G3 拐点门')]
ADS_GATE = {  # 工号, 月: (长尾词ACOS, 广告前毛利率, 合规违规次数)
    ('E301', '2026-09'): (0.24, 0.36, 0), ('E301', '2026-10'): (0.27, 0.35, 0), ('E301', '2026-11'): (0.31, 0.33, 0),
    ('E302', '2026-09'): (0.22, 0.35, 0), ('E302', '2026-10'): (0.26, 0.34, 0), ('E302', '2026-11'): (0.38, 0.33, 0),
}
SCM_INPUT = {'2026-09': (8.4, 0.025, 0.76), '2026-10': (7.6, 0.035, 0.82), '2026-11': (9.2, 0.018, 0.68)}
PUR_INPUT = {  # 工号, 月: (降本额, 准时交付率, 质检合格率)
    ('E901', '2026-09'): (40000, 0.96, 0.99), ('E901', '2026-10'): (25000, 0.93, 0.99), ('E901', '2026-11'): (60000, 0.97, 0.985),
    ('E902', '2026-09'): (22000, 0.96, 0.99), ('E902', '2026-10'): (12000, 0.93, 0.99), ('E902', '2026-11'): (35000, 0.97, 0.985),
}
ded_rows = []
for (code, ym), v in AGING_VALUE.items():
    ded_rows.append(['库龄>180天货值', ym, PBY[code]['pasin'], PBY[code]['name'], '', v, ''])
for (emp, ym), txt in ACCOUNT_RED.items():
    ded_rows.append(['账户健康红色事件', ym, '', '', NAME[emp], '', txt])
for ym, ev, cnt, txt in DEV_EVENTS:
    ded_rows.append([f'开发事件：{ev}', ym, '', '', NAME['E401'], cnt, txt])
write_csv('07_扣减与事件输入.csv', ['类型', '月份', '父ASIN', '父体名称', '员工', '数值', '说明'], ded_rows)
metric_rows = []
for (emp, ym), (a, m, v) in ADS_GATE.items():
    metric_rows.append(['广告门槛指标', ym, NAME[emp], f'长尾词ACOS={a:.0%}；广告前毛利率={m:.0%}；熔断后强行执行次数={v}'])
for ym, (t, s, acc) in SCM_INPUT.items():
    metric_rows.append(['计划指标', ym, NAME['E501'], f'年化库存周转次数={t}；断货率={s:.1%}；预测准确率={acc:.0%}'])
for (emp, ym), (c, o, q) in PUR_INPUT.items():
    metric_rows.append(['采购指标', ym, NAME[emp], f'降本额={c}；准时交付率={o:.0%}；质检合格率={q:.1%}'])
metric_rows.append(['固定费用分摊', '每月', '事业部一 / 事业部二', '各 30,000 元'])
metric_rows.append(['固定费用分摊', '每月', '运营部公共', '20,000 元'])
metric_rows.append(['固定费用分摊', '每月', '公司其他固定费用', '60,000 元'])
write_csv('08_专项指标与费用输入.csv', ['类型', '月份', '对象', '数值'], metric_rows)

# ----------------------------------------------------------------------------
# 七、提成核算
# ----------------------------------------------------------------------------
results = []      # 汇总行
trace = []        # 计算轨迹
def add_result(emp, ym, scheme, base, gate, calc, coefs, deduct, cap, pool_out, pool_in, final, current, deferred, release, note=''):
    results.append([ym, NAME[emp], emp, EMP[emp][3], scheme, r2(base), gate, r2(calc), coefs, r2(deduct), cap,
                    r2(pool_out), r2(pool_in), r2(final), r2(current), r2(deferred), release, note])

def window(ym, n):
    """含当月在内的 n 个自然月中有数据的月份（滚动口径，PRD v2.0 Q1）"""
    i = MONTHS.index(ym)
    return MONTHS[max(0, i - n + 1):i + 1]

def scope_sum(emp, months, key):
    return sum(PA[(c, m)][key] for m in months for c in P(emp, m)['scope'])

def bu_sum(codes, months, key):
    return sum(PA[(c, m)][key] for m in months for c in codes)

def quarter_end(ym):
    y, m = map(int, ym.split('-'))
    qm = ((m - 1) // 3 + 1) * 3
    return date(y, qm, calendar.monthrange(y, qm)[1]).isoformat()

pc = PARAMS['perf_coef']
ops_people = ['E102', 'E103', 'E202', 'E203']
carry_negative = {e: 0.0 for e in ops_people}
summary_metrics = []
for ym in MONTHS:
    # ---------- DEMO-OPS-01 ----------
    prm = PARAMS['DEMO-OPS-01']
    pre_pool = {}
    for emp in ops_people:
        st = P(emp, ym)
        attr_g = sum(v for k, v in st['attr_gross'].items() if k in ('主运营', '副运营'))
        scope = sorted(st['scope'])
        s_sales = sum(PA[(c, ym)]['销售额'] for c in scope)
        s_gross = sum(PA[(c, ym)]['毛利'] for c in scope)
        s_payback = sum(PA[(c, ym)]['_payback'] for c in scope)
        s_invest = sum(PA[(c, ym)]['_invest'] for c in scope)
        margin = s_gross / s_sales if s_sales else 0
        completion = st['sales_actual'] / st['sales_target'] if st['sales_target'] else 0
        payback_rate = (s_payback - s_invest) / s_sales if s_sales else 0
        wm = window(ym, prm['payback_rate_window_months'])
        w_sales, w_payback, w_invest = (scope_sum(emp, wm, k) for k in ('销售额', '_payback', '_invest'))
        payback_rate_r = (w_payback - w_invest) / w_sales if w_sales else 0
        roi_r = w_payback / w_invest if w_invest else 0
        gross_ach = attr_g / st['attr_gross_target'] if st['attr_gross_target'] else 0
        gate_ok = margin >= prm['gate_min_margin'] and completion >= prm['gate_min_sales_completion']
        gate_txt = f"毛利率 {margin:.1%}{'✓' if margin >= prm['gate_min_margin'] else '✗'}；销售完成率 {completion:.1%}{'✓' if completion >= prm['gate_min_sales_completion'] else '✗'}"
        calc = progressive(max(0, attr_g), prm['progressive']) if gate_ok else 0.0
        c1 = tier_lookup(prm['gross_ach_coef'], gross_ach)
        c2 = prm['payback_coef_pass'] if payback_rate_r >= prm['payback_rate_threshold'] else prm['payback_coef_fail']
        c3 = pc[perf_grade(emp, ym)]
        after_coef = calc * c1 * c2 * c3
        deduct = 0.0
        ded_detail = []
        if gate_ok or prm['deductions_when_gate_failed']:
            for code in scope:
                frac = ops_fraction(code, ym).get(emp, 0.0)
                a = PA[(code, ym)]
                d_aging = AGING_VALUE.get((code, ym), 0) * prm['ded_aging_rate'] * frac
                d_lt = -a['长期仓储'] * prm['ded_longterm_rate'] * frac
                bench = prm['refund_benchmark'][PBY[code]['cat']]
                d_ref = max(0.0, a['refund_rate'] - bench) * a['销售额'] * max(0.0, a['margin']) * prm['ded_refund_excess_gross_rate'] * frac
                deduct += d_aging + d_lt + d_ref
                if d_aging or d_lt or d_ref:
                    ded_detail.append(f"{code}:库龄{r2(d_aging)}/长期仓储{r2(d_lt)}/退款超标{r2(d_ref)}")
        value = after_coef - deduct - carry_negative[emp]
        note = ''
        if prm['account_red_veto'] and (emp, ym) in ACCOUNT_RED:
            value = 0.0
            note = '账户健康红色事件，一票否决'
        if value < 0:
            carry_negative[emp] = -value
            value = 0.0
            note = (note + '；' if note else '') + f'负数 {r2(carry_negative[emp])} 结转下月'
        else:
            carry_negative[emp] = 0.0
        cap = SALARY[emp] * prm['cap_salary_multiple']
        capped = min(value, cap)
        if capped < value:
            note = (note + '；' if note else '') + f'触发封顶 {cap}'
        pool_out = capped * prm['team_pool_rate']
        personal = capped - pool_out
        pre_pool[emp] = (personal, pool_out, gate_txt, calc, f"毛利达成{gross_ach:.1%}→{c1}；滚动回款率{payback_rate_r:.1%}→{c2}；绩效{perf_grade(emp, ym)}→{c3}",
                         deduct, cap, note, attr_g)
        trace.append([ym, NAME[emp], 'DEMO-OPS-01', f"归属毛利={r2(attr_g)}；归属目标毛利={r2(st['attr_gross_target'])}；销售额(考核)={r2(st['sales_actual'])}；销售目标={r2(st['sales_target'])}；负责范围={','.join(scope)}；扣减明细={' | '.join(ded_detail) or '无'}"])
        summary_metrics.append([ym, NAME[emp], ','.join(scope), r2(s_sales), r2(s_gross), f'{margin:.2%}', f'{completion:.2%}', f'{gross_ach:.2%}', f'{payback_rate:.2%}',
                                f'{(s_payback / s_invest if s_invest else 0):.2f}', f'{payback_rate_r:.2%}', f'{roi_r:.2f}'])
    # 团队池二次分配（按事业部）
    for bu, members in (('事业部一', ['E102', 'E103']), ('事业部二', ['E202', 'E203'])):
        pool = sum(pre_pool[e][1] for e in members)
        weights = {e: pre_pool[e][1] * pc[perf_grade(e, ym)] for e in members}
        wsum = sum(weights.values())
        dist = {}
        for e in members:
            contrib = pool * (pre_pool[e][1] / pool) if pool else 0.0
            w = pool * weights[e] / wsum if wsum else 0.0
            lo, hi = PARAMS['DEMO-OPS-01']['pool_clamp']
            dist[e] = min(max(w, contrib * lo), contrib * hi)
        leftover = pool - sum(dist.values())
        for e in members:
            personal, pool_out, gate_txt, calc, coefs, deduct, cap, note, attr_g = pre_pool[e]
            cur = personal * PARAMS['DEMO-OPS-01']['payout_current'] + dist[e]
            dfr = personal * (1 - PARAMS['DEMO-OPS-01']['payout_current'])
            n2 = note
            if abs(leftover) > 0.005 and e == members[-1]:
                n2 = (n2 + '；' if n2 else '') + f'{bu}团队池剩余 {r2(leftover)} 结转'
            add_result(e, ym, 'DEMO-OPS-01 运营毛利提成', attr_g, gate_txt, calc, coefs, deduct, cap, pool_out, dist[e],
                       personal + dist[e], cur, dfr, quarter_end(ym), n2)

    # ---------- DEMO-OPS-02 / 03 ----------
    bu_contrib, bu_payback, bu_invest = {}, {}, {}
    for bu in ('事业部一', '事业部二'):
        codes = [p['code'] for p in PARENTS if p['bu'] == bu]
        g = sum(PA[(c, ym)]['毛利'] for c in codes)
        bu_payback[bu] = sum(PA[(c, ym)]['_payback'] for c in codes)
        bu_invest[bu] = sum(PA[(c, ym)]['_invest'] for c in codes)
        bu_contrib[bu] = g - PARAMS['DEMO-OPS-02']['bu_fixed_cost_alloc']
        prm2 = PARAMS['DEMO-OPS-02']
        wm = window(ym, prm2['roi_window_months'])
        roi = bu_sum(codes, wm, '_payback') / bu_sum(codes, wm, '_invest')
        emp = BU_MANAGER[bu]
        gate_ok = roi >= prm2['gate_min_roi']
        calc = max(0.0, bu_contrib[bu]) * prm2['rate'] if gate_ok else 0.0
        c1 = tier_lookup(prm2['roi_coef'], roi) if gate_ok else 0
        c2 = pc[perf_grade(emp, ym)]
        val = calc * (c1 if gate_ok else 0) * c2
        cap = SALARY[emp] * prm2['cap_salary_multiple']
        final = min(val, cap)
        add_result(emp, ym, 'DEMO-OPS-02 事业部利润提成', bu_contrib[bu], f"事业部滚动 ROI {roi:.2f}{'✓' if gate_ok else '✗'}（{wm[0]}~{ym}，≥ {prm2['gate_min_roi']}）",
                   calc, f"ROI系数→{c1}；绩效{perf_grade(emp, ym)}→{c2}", 0, cap, 0, 0, final,
                   final * prm2['payout_current'], final * (1 - prm2['payout_current']), '2026-12-31（年终）',
                   '' if final == val else f'触发封顶 {cap}')
        trace.append([ym, NAME[emp], 'DEMO-OPS-02', f"{bu} 毛利={r2(g)}；分摊固定费用={prm2['bu_fixed_cost_alloc']}；贡献利润={r2(bu_contrib[bu])}；回款={r2(bu_payback[bu])}；商品投入={r2(bu_invest[bu])}"])
    prm3 = PARAMS['DEMO-OPS-03']
    dept_contrib = sum(bu_contrib.values()) - prm3['dept_fixed_cost_alloc']
    all_codes = [p['code'] for p in PARENTS if p['bu'] in BU_MANAGER]
    wm = window(ym, prm3['roi_window_months'])
    roi_d = bu_sum(all_codes, wm, '_payback') / bu_sum(all_codes, wm, '_invest')
    gate_ok = roi_d >= prm3['gate_min_roi']
    calc = max(0.0, dept_contrib) * prm3['rate'] if gate_ok else 0.0
    c1 = tier_lookup(prm3['roi_coef'], roi_d) if gate_ok else 0
    c2 = pc[perf_grade(DIRECTOR, ym)]
    val = calc * c1 * c2
    cap = SALARY[DIRECTOR] * prm3['cap_salary_multiple']
    final = min(val, cap)
    add_result(DIRECTOR, ym, 'DEMO-OPS-03 运营部利润提成', dept_contrib, f"运营部滚动 ROI {roi_d:.2f}{'✓' if gate_ok else '✗'}（{wm[0]}~{ym}，≥ {prm3['gate_min_roi']}）",
               calc, f"ROI系数→{c1}；绩效{perf_grade(DIRECTOR, ym)}→{c2}", 0, cap, 0, 0, final,
               final * prm3['payout_current'], final * (1 - prm3['payout_current']), '2026-12-31（年终）')

    # ---------- DEMO-ADS-01 ----------
    prm4 = PARAMS['DEMO-ADS-01']
    for emp, bu in (('E301', '事业部一'), ('E302', '事业部二')):
        base = P(emp, ym)['attr_gross'].get('广告投放', 0.0)
        acos_lt, m_pre, viol = ADS_GATE[(emp, ym)]
        gate_ok = acos_lt <= m_pre and viol == 0
        codes = [p['code'] for p in PARENTS if p['bu'] == bu]
        tacos = sum(-PA[(c, ym)]['广告费'] for c in codes) / sum(PA[(c, ym)]['销售额'] for c in codes)
        lo, hi = prm4['tacos_target'][bu]
        if tacos <= hi:
            ct = prm4['tacos_coef_within']
        elif tacos - hi <= 0.02:
            ct = prm4['tacos_coef_over_le_2pp']
        else:
            ct = prm4['tacos_coef_over_gt_2pp']
        cp = pc[perf_grade(emp, ym)]
        calc = max(0.0, base) * prm4['rate'] if gate_ok else 0.0
        val = calc * ct * cp
        final = min(val, prm4['cap'])
        add_result(emp, ym, 'DEMO-ADS-01 广告效率提成', base,
                   f"长尾词ACOS {acos_lt:.0%} ≤ 广告前毛利率 {m_pre:.0%}{'✓' if acos_lt <= m_pre else '✗'}；违规 {viol} 次",
                   calc, f"TACOS {tacos:.1%}（目标 {lo:.0%}–{hi:.0%}）→{ct}；绩效{perf_grade(emp, ym)}→{cp}", 0, prm4['cap'], 0, 0,
                   final, final * prm4['payout_current'], final * (1 - prm4['payout_current']), quarter_end(ym))

    # ---------- DEMO-DEV-01 ----------
    prm5 = PARAMS['DEMO-DEV-01']
    emp = 'E401'
    comp1, comp1_base, gate_parts = 0.0, 0.0, []
    for p in PARENTS:
        rows = [r for r in attr_rows if r[0] == ym and r[1] == p['pasin'] and r[8] == emp and r[9] == '开发人']
        g = sum(r[12] for r in rows)
        if not rows:
            continue
        m = PA[(p['code'], ym)]['margin']
        ok = m >= prm5['gate_min_margin']
        gate_parts.append(f"{p['code']} 毛利率{m:.1%}{'✓' if ok else '✗'}")
        comp1_base += g
        if ok and g > 0:
            comp1 += g * prm5['rate']
    ev_amt = sum(prm5['events'][ev] * cnt for (m2, ev, cnt, _) in DEV_EVENTS if m2 == ym)
    cp = pc[perf_grade(emp, ym)]
    comp1_final = comp1 * cp
    total = min(comp1_final + ev_amt, prm5['cap'])
    cur = comp1_final * prm5['payout_current_share_component'] + ev_amt
    add_result(emp, ym, 'DEMO-DEV-01 新品分成', comp1_base, '；'.join(gate_parts), comp1,
               f"绩效{perf_grade(emp, ym)}→{cp}；事件奖励 {ev_amt}", 0, prm5['cap'], 0, 0, total, min(cur, total), max(0.0, total - cur), quarter_end(ym))

    # ---------- DEMO-SCM-01 ----------
    prm6 = PARAMS['DEMO-SCM-01']
    emp = 'E501'
    turnover, stockout, acc = SCM_INPUT[ym]
    ri = next(i for i, (lo, hi) in enumerate(prm6['turnover_rows']) if turnover >= lo and (hi is None or turnover < hi))
    ci = next(i for i, (lo, hi) in enumerate(prm6['stockout_cols']) if (lo is None or stockout > lo) and (hi is None or stockout <= hi))
    mval = prm6['matrix'][ri][ci]
    ca = tier_lookup(prm6['acc_coef'][::-1], acc)
    cp = pc[perf_grade(emp, ym)]
    final = prm6['base'] * mval * ca * cp
    add_result(emp, ym, 'DEMO-SCM-01 计划绩效奖', prm6['base'], f'周转 {turnover} 次 × 断货率 {stockout:.1%} → 矩阵 {mval}', prm6['base'] * mval,
               f'预测准确率 {acc:.0%}→{ca}；绩效{perf_grade(emp, ym)}→{cp}', 0, '', 0, 0, final, final, 0, '当月')

    # ---------- DEMO-PUR-01 ----------
    prm7 = PARAMS['DEMO-PUR-01']
    for emp in ('E901', 'E902'):
        saving, ontime, passr = PUR_INPUT[(emp, ym)]
        gate_ok = ontime >= prm7['gate_on_time'] and passr >= prm7['gate_pass_rate']
        calc = saving * prm7['rate'] if gate_ok else 0.0
        cp = pc[perf_grade(emp, ym)]
        final = min(calc * cp, prm7['cap'])
        add_result(emp, ym, 'DEMO-PUR-01 采购降本奖', saving,
                   f"准时交付率 {ontime:.0%}{'✓' if ontime >= prm7['gate_on_time'] else '✗'}；质检合格率 {passr:.1%}{'✓' if passr >= prm7['gate_pass_rate'] else '✗'}",
                   calc, f'绩效{perf_grade(emp, ym)}→{cp}', 0, prm7['cap'], 0, 0, final, 0, final, quarter_end(ym) + '（季度发放）')

    # ---------- DEMO-BONUS-01 ----------
    prm8 = PARAMS['DEMO-BONUS-01']
    company_contrib = dept_contrib - prm8['company_other_fixed_cost']
    pool = max(0.0, company_contrib) * prm8['pool_rate'] + (0 if ym == MONTHS[0] else carry_bonus)
    weights = {e: prm8['grade_base'][EMP[e][4]] * pc[perf_grade(e, ym)] for e in SUPPORT}
    wsum = sum(weights.values())
    paid = 0.0
    for e in SUPPORT:
        base_amt = prm8['grade_base'][EMP[e][4]]
        amt = pool * weights[e] / wsum if wsum else 0.0
        amt = min(amt, base_amt * prm8['cap_multiple_of_base'])
        paid += amt
        add_result(e, ym, 'DEMO-BONUS-01 支持岗奖金池', base_amt, f'公司贡献利润 {r2(company_contrib)}', pool * weights[e] / wsum if wsum else 0.0,
                   f'职级基数 {base_amt} × 绩效{perf_grade(e, ym)}→{pc[perf_grade(e, ym)]}；奖金池 {r2(pool)}', 0, base_amt * prm8['cap_multiple_of_base'],
                   0, 0, amt, amt, 0, '当月')
    carry_bonus = pool - paid

write_csv('10_预期结果_提成与奖金汇总.csv',
          ['月份', '员工', '工号', '岗位', '方案', '计提基数', '门槛判定', '基础计提额', '调节系数', '扣减合计', '封顶',
           '交入团队池', '团队池分得', '应发合计', '当期发放', '递延金额', '递延 / 发放时点', '备注'], results)
write_csv('12_预期结果_计算轨迹与运营指标.csv', ['月份', '员工', '方案', '计算轨迹'], trace)
write_csv('13_预期结果_运营人员月度指标.csv',
          ['月份', '员工', '负责父ASIN', '负责范围销售额', '负责范围毛利', '毛利率', '销售目标完成率', '毛利达成率', '回款率', 'ROI（回款 ÷ 商品投入）',
           '滚动回款率（3 个月）', '滚动 ROI（3 个月）'],
          summary_metrics)

# 员工、责任归属、分配规则、绩效、参数
write_csv('01_员工与任职（含薪资参考）.csv', ['工号', '姓名', '部门', '岗位', '职级', '月薪（元）'], EMPLOYEES)
write_csv('02_责任归属.csv', ['父ASIN', '父体名称', '归属角色', '员工', '工号', '比例', '生效起', '生效止'],
          [[PBY[c]['pasin'], PBY[c]['name'], role, NAME[e], e, ratio, f, t] for c, role, e, ratio, f, t in OWNERSHIP])
tpl_rows = []
for stage, roles in PARAMS['attribution']['template'].items():
    for role, s in roles.items():
        tpl_rows.append([stage, role, s])
tpl_rows.append(['规则', '设有副运营时主运营份额拆分（主 : 副）', '70% : 30%'])
tpl_rows.append(['规则', '无开发人归属时开发人份额并入', '主运营'])
tpl_rows.append(['规则', '销售额考核份额', '主运营 100%，副运营 30%（仅考核，不计提）'])
tpl_rows.append(['规则', '交接策略', '按日拆分（目标同样按日拆分）'])
write_csv('03_业绩分配规则（DEMO-ATTR-01）.csv', ['生命周期 / 类型', '角色 / 规则', '毛利份额 / 取值'], tpl_rows)
write_csv('06_考核结果_绩效等级.csv', ['工号', '姓名', '2026-09', '2026-10', '2026-11'],
          [[e, NAME[e]] + list(PERF[e]) for e in PERF])
with open(os.path.join(OUT, '09_提成方案参数（DEMO）.json'), 'w', encoding='utf-8') as f:
    json.dump(PARAMS, f, ensure_ascii=False, indent=2)

# 控制台摘要
print('=== 预期结果（应发合计，元）===')
from collections import defaultdict
tot = defaultdict(float)
for row in results:
    tot[(row[1], row[4])] += 0
for ym in MONTHS:
    print('---', ym)
    for row in results:
        if row[0] == ym and not row[4].startswith('DEMO-BONUS'):
            print(f"{row[1]:<5}{row[4]:<22} 基数={row[5]:>12,.2f} 门槛={row[6]} 应发={row[13]:>10,.2f} 当期={row[14]:>10,.2f} {row[17]}")
    b = [row for row in results if row[0] == ym and row[4].startswith('DEMO-BONUS')]
    print(f"支持岗奖金池合计发放 {sum(x[13] for x in b):,.2f}（{len(b)} 人）")
print('=== 运营人员月度指标 ===')
for m in summary_metrics:
    print(m)
print('=== 父ASIN 指标 ===')
for (c, ym), a in sorted(PA.items()):
    print(c, ym, f"销售额={a['销售额']:,.0f} 毛利率={a['margin']:.1%} 退款率={a['refund_rate']:.1%} ROI={a['_payback'] / a['_invest']:.2f} 回款率={(a['_payback'] - a['_invest']) / a['销售额']:.1%}")
