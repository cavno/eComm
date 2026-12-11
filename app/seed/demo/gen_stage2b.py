"""阶段 2 Demo（虚构）：任务工单 2026-09 ~ 2026-12 与认证档案。
确定性生成（random.seed），输出 tickets_demo.json、certs_demo.json。仅用于演示，不含真实数据。
用法：python3 -I gen_stage2b.py <输出目录>
"""
import json
import math
import random
import sys
from datetime import date, datetime, timedelta, timezone

OUT = sys.argv[1] if len(sys.argv) > 1 else '.'
TZ = timezone(timedelta(hours=8))
random.seed(20261211)

SLA = {'design': 5, 'copy': 3, 'analysis': 5, 'report': 10, 'tool': 10, 'material': 5, 'minutes': 1}
FACTOR = {'P1': 0.5, 'P2': 1, 'P3': 1.5}
ASSIGNEES = {'design': ['E701', 'E702'], 'copy': ['E703'], 'analysis': ['E402'], 'report': ['E402'], 'tool': ['E402'], 'material': ['E401'], 'minutes': ['E961']}
# 每个交付人的“风格”：准时概率、返工概率（让 KPI 有差异）
STYLE = {'E701': (0.9, 0.25), 'E702': (0.65, 0.5), 'E703': (0.85, 0.3), 'E402': (0.8, 0.2), 'E401': (0.9, 0.05), 'E961': (0.95, 0.0)}
PARENTS = {'E102': ['B0TOYT0100', 'B0TOYT0300'], 'E103': ['B0TOYT0100', 'B0TOYT0200'], 'E202': ['B0LGTL0100', 'B0LGTL0300'], 'E203': ['B0LGTL0200', 'B0LGTL0300'],
           'E301': ['B0TOYT0100', 'B0TOYT0200', 'B0TOYT0300'], 'E302': ['B0LGTL0100', 'B0LGTL0200', 'B0LGTL0300']}
PNAME = {'B0TOYT0100': '儿童液晶写字板', 'B0TOYT0200': '儿童玩具手机', 'B0TOYT0300': '磁性画板', 'B0LGTL0100': 'LED 灯带', 'B0LGTL0200': '智能氛围灯', 'B0LGTL0300': '星空投影灯'}
TEMPLATES = [
    ('design', '主图', ['E301', 'E302', 'E102', 'E103', 'E202', 'E203'], '{p} 主图优化（第 {n} 版测试图）'),
    ('design', 'A+', ['E102', 'E103', 'E202', 'E203'], '{p} A+ 页面改版'),
    ('design', '海报 / 广告图', ['E301', 'E302'], '{p} 品牌广告图（SB 头图）'),
    ('copy', 'Listing 文案', ['E102', 'E103', 'E202', 'E203'], '{p} 标题与五点描述重写'),
    ('copy', '视频脚本', ['E301', 'E302'], '{p} 30 秒主图视频脚本'),
    ('analysis', None, ['E101', 'E201', 'E501'], '{p} 退货原因与差评归因分析'),
    ('report', None, ['E001', 'E101', 'E201'], '{m} 事业部周报固化（自动出数）'),
    ('minutes', None, ['E001'], '{m} 月度经营复盘会议纪要'),
]


def at(d: date, hour: int) -> datetime:
    return datetime(d.year, d.month, d.day, hour, random.choice([0, 15, 30, 45]), tzinfo=TZ)


def iso(x):
    return x.isoformat() if x else None


tickets = []
for month, count in [(9, 12), (10, 14), (11, 15)]:
    for k in range(count):
        typ, sub, reqs, title = random.choice(TEMPLATES)
        req = random.choice(reqs)
        parent = random.choice(PARENTS[req]) if req in PARENTS else None
        assignee = random.choice(ASSIGNEES[typ])
        prio = random.choices(['P1', 'P2', 'P3'], [2, 6, 2])[0]
        created = at(date(2026, month, random.randint(1, 22)), random.randint(9, 17))
        days = max(1, math.ceil(SLA[typ] * FACTOR[prio]))
        due = created.date() + timedelta(days=days)
        p_on, p_rw = STYLE[assignee]
        rework = 0
        while rework < 2 and random.random() < p_rw:
            rework += 1
        assigned = created + timedelta(hours=random.randint(1, 20))
        # 交付日：准时则在应交付日前，否则晚 1-4 天；返工每次再加 1 天（最终交付）
        final_day = due - timedelta(days=random.randint(0, max(0, days - 1))) if random.random() < p_on else due + timedelta(days=random.randint(1, 4))
        final = at(max(final_day, assigned.date()), random.randint(10, 18))
        if final <= assigned:
            final = assigned + timedelta(hours=3)
        deliverables = []
        for v in range(rework + 1):
            t = final - timedelta(days=(rework - v)) if rework else final
            if t <= assigned:
                t = assigned + timedelta(hours=1 + v)
            verdict = 'accepted' if v == rework else 'rework'
            deliverables.append({'version': v + 1, 'delivered_at': iso(t), 'verdict': verdict, 'verdict_at': iso(t + timedelta(hours=random.randint(2, 20))),
                                 'verdict_note': '通过' if verdict == 'accepted' else random.choice(['主体占比偏小，背景换纯白', '卖点顺序调整，突出续航', '字体与品牌规范不符', '数据口径需改为结算口径']),
                                 'link': f'https://drive.example.com/demo/ticket-{month}-{k}-v{v + 1}'})
        closed = datetime.fromisoformat(deliverables[-1]['verdict_at'])
        m = f'2026-{month:02d}'
        tickets.append({'type': typ, 'subtype': sub, 'title': title.format(p=PNAME.get(parent, ''), n=random.randint(2, 4), m=m), 'parent_asin': parent, 'priority': prio,
                        'requester': req, 'assignee': assignee, 'status': 'closed', 'sla_days': days, 'due_date': due.isoformat(), 'created_at': iso(created),
                        'assigned_at': iso(assigned), 'delivered_at': deliverables[-1]['delivered_at'], 'closed_at': iso(closed), 'rework_count': rework, 'deliverables': deliverables})

# 12 月在途：待领取 / 处理中（含返工） / 已交付待验收
OPEN = [
    ('design', '主图', 'E102', 'B0TOYT0300', 'open', 0, date(2026, 12, 9)),
    ('copy', 'Listing 文案', 'E202', 'B0LGTL0300', 'open', 0, date(2026, 12, 10)),
    ('design', 'A+', 'E103', 'B0TOYT0200', 'in_progress', 1, date(2026, 12, 3)),
    ('design', '海报 / 广告图', 'E302', 'B0LGTL0100', 'in_progress', 0, date(2026, 12, 8)),
    ('analysis', None, 'E201', 'B0LGTL0200', 'in_progress', 0, date(2026, 12, 1)),
    ('copy', '视频脚本', 'E301', 'B0TOYT0100', 'delivered', 0, date(2026, 12, 7)),
    ('design', '主图', 'E102', 'B0TOYT0100', 'delivered', 1, date(2026, 12, 4)),
]
for i, (typ, sub, req, parent, status, rework, d) in enumerate(OPEN):
    assignee = None if status == 'open' else ASSIGNEES[typ][i % len(ASSIGNEES[typ])]
    created = at(d, 10)
    days = SLA[typ]
    deliverables = []
    for v in range(rework + (1 if status == 'delivered' else 0)):
        t = created + timedelta(days=1 + v, hours=4)
        is_last = status == 'delivered' and v == rework
        deliverables.append({'version': v + 1, 'delivered_at': iso(t), 'verdict': None if is_last else 'rework', 'verdict_at': None if is_last else iso(t + timedelta(hours=5)),
                             'verdict_note': None if is_last else '卖点顺序调整，突出续航', 'link': f'https://drive.example.com/demo/ticket-12-{i}-v{v + 1}'})
    tpl = {'design': '{p} 主图 / 图片需求', 'copy': '{p} 文案需求', 'analysis': '{p} 12 月促销效果分析'}[typ]
    tickets.append({'type': typ, 'subtype': sub, 'title': tpl.format(p=PNAME[parent]) + ('（返工）' if rework else ''), 'parent_asin': parent, 'priority': 'P2', 'requester': req,
                    'assignee': assignee, 'status': status, 'sla_days': days, 'due_date': (d + timedelta(days=days)).isoformat(), 'created_at': iso(created),
                    'assigned_at': iso(created + timedelta(hours=2)) if assignee else None, 'delivered_at': deliverables[-1]['delivered_at'] if status == 'delivered' else None,
                    'closed_at': None, 'rework_count': rework, 'deliverables': deliverables})

certs = [
    # 玩具（US）：CPC + ASTM F963 + CPSIA
    ('CPC', 'CPC-DEMO-T01', 'Demo 检测实验室 A', ['KKD-T01-A', 'KKD-T01-B'], '2025-09-01', '2027-08-31'),
    ('ASTM F963', 'ASTM-DEMO-T01', 'Demo 检测实验室 A', ['KKD-T01-A', 'KKD-T01-B'], '2025-07-01', '2027-06-30'),
    ('CPSIA', 'CPSIA-DEMO-T01', 'Demo 检测实验室 A', ['KKD-T01-A', 'KKD-T01-B'], '2025-07-01', '2027-06-30'),
    ('CPC', 'CPC-DEMO-T02', 'Demo 检测实验室 A', ['KKD-T02-A', 'KKD-T02-B'], '2025-04-01', '2027-03-31'),
    ('ASTM F963', 'ASTM-DEMO-T02', 'Demo 检测实验室 B', ['KKD-T02-A', 'KKD-T02-B'], '2025-01-21', '2027-01-20'),
    ('CPSIA', 'CPSIA-DEMO-T02', 'Demo 检测实验室 B', ['KKD-T02-A', 'KKD-T02-B'], '2025-05-01', '2027-05-01'),
    ('CPC', 'CPC-DEMO-T03', 'Demo 检测实验室 B', ['KKD-T03-A', 'KKD-T03-B'], '2025-12-29', '2026-12-28'),
    ('ASTM F963', 'ASTM-DEMO-T03', 'Demo 检测实验室 B', ['KKD-T03-A', 'KKD-T03-B'], '2025-04-02', '2027-04-01'),
    ('CPSIA', 'CPSIA-DEMO-T03', 'Demo 检测实验室 B', ['KKD-T03-A', 'KKD-T03-B'], '2025-04-02', '2027-04-01'),
    # 灯具（US）：UL 或 ETL + FCC
    ('UL', 'UL-DEMO-L01', 'Demo 认证机构 C', ['KKD-L01-A', 'KKD-L01-B'], '2024-10-01', '2027-09-30'),
    ('FCC', 'FCC-DEMO-L01', 'Demo 认证机构 C', ['KKD-L01-A', 'KKD-L01-B'], '2025-01-01', '2028-01-01'),
    ('ETL', 'ETL-DEMO-L02', 'Demo 认证机构 D', ['KKD-L02-A', 'KKD-L02-B'], '2024-02-16', '2027-02-15'),
    ('FCC', 'FCC-DEMO-L02', 'Demo 认证机构 D', ['KKD-L02-A', 'KKD-L02-B'], '2023-12-01', '2026-11-30'),
    ('FCC', 'FCC-DEMO-L03', 'Demo 认证机构 C', ['KKD-L03-A', 'KKD-L03-B'], '2025-07-01', '2027-07-01'),
    # L03 缺少 UL / ETL → 阻断
]
certs_json = [{'cert_type': t, 'cert_no': no, 'lab': lab, 'marketplaces': ['US'], 'skus': skus, 'issued_on': i, 'expires_on': e} for t, no, lab, skus, i, e in certs]

with open(f'{OUT}/tickets_demo.json', 'w', encoding='utf-8') as f:
    json.dump({'source': 'gen_stage2b.py（虚构 Demo）', 'tickets': tickets}, f, ensure_ascii=False, indent=1)
with open(f'{OUT}/certs_demo.json', 'w', encoding='utf-8') as f:
    json.dump({'source': 'gen_stage2b.py（虚构 Demo）', 'certificates': certs_json}, f, ensure_ascii=False, indent=1)
print(len(tickets), 'tickets', len(certs_json), 'certs')
