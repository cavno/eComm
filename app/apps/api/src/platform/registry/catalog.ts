/**
 * 应用目录（PRD 第 3、5、6、7、12 章）。
 *
 * 每个域在这里以清单（manifest）形式声明自己的应用；启动时同步进 platform_registry，
 * 平台壳据此生成菜单。新增应用 = 在对应域的清单里加一项，无需改平台壳。
 *
 * kind:  native  平台原生页面（已实现）
 *        tool    现有 HTML 工具挂载（迁移三步法第 ① 步：直接挂载）
 *        planned 规划中，页面展示范围与所属阶段
 */
export type Layer = 'L1' | 'L2' | 'L3' | 'L4';
export type AppKind = 'native' | 'tool' | 'planned';

export interface AppManifest {
  code: string;
  name: string;
  kind: AppKind;
  /** 前端路由；tool 类固定为 /tools/<code> */
  route?: string;
  /** tool 类：仓库内工具目录名 */
  toolPath?: string;
  permission?: string;
  /** 所属里程碑 / 阶段（HANDOFF 第 5 节、PRD 第 15 章） */
  phase: string;
  description: string;
}

export interface DomainManifest {
  code: string;
  name: string;
  layer: Layer;
  description: string;
  prdRef: string;
  apps: AppManifest[];
}

const planned = (code: string, name: string, phase: string, description: string): AppManifest => ({
  code,
  name,
  kind: 'planned',
  phase,
  description,
});

const tool = (code: string, name: string, toolPath: string, description: string): AppManifest => ({
  code,
  name,
  kind: 'tool',
  toolPath,
  phase: 'M1 已挂载',
  description,
});

export const CATALOG: DomainManifest[] = [
  // ───────────── L4 体验层 ─────────────
  {
    code: 'workbench',
    name: '工作台',
    layer: 'L4',
    description: '岗位工作台：按岗位展示 KPI 卡片、待办与常用控制台',
    prdRef: '第 11 章',
    apps: [
      { code: 'home', name: '我的工作台', kind: 'native', route: '/', phase: 'M1', description: '平台首页与建设进度总览', permission: 'platform.workbench.view' },
      { code: 'todo-center', name: '待办中心', kind: 'native', route: '/todos', phase: 'M5', description: '配置审批、目标确认、提成确认与发放、绩效自评与评分、组合评审、复盘行动项，按单据状态与职责自动派发；统计待办阻塞时长（P11）', permission: 'platform.todo.view' },
      { code: 'tickets', name: '任务与工单', kind: 'native', route: '/tickets', phase: '阶段 2', description: '设计 / 文案 / 数据分析等需求单：发起、领取、交付、验收与返工，SLA 时限；准时交付率、返工率供交付型岗位 KPI 取数（PRD §8.3）', permission: 'platform.ticket.use' },
    ],
  },

  // ───────────── L3 经营管理域 ─────────────
  {
    code: 'strategy',
    name: '战略与经营计划',
    layer: 'L3',
    description: '战略意图、组合角色与资源额度、月度组合评审、年度经营计划版本、目标分解',
    prdRef: 'v2.0 §4.2–4.5',
    apps: [
      { code: 'strategy-intent', name: '战略意图', kind: 'native', route: '/platform/config?type=strategy_intent', phase: 'M6', description: '年度主题（≤3）、财务边界、品类姿态、风险边界、战略假设、角色联动系数；版本化，总经理发布', permission: 'platform.config.view' },
      { code: 'portfolio', name: '组合角色与资源额度', kind: 'native', route: '/strategy/portfolio', phase: 'M6', description: '父 ASIN 的现角色、建议角色与依据、关键指标；库存资金 / 广告预算 / 开发名额额度与消耗；月度组合评审与联动', permission: 'l3.strategy.view' },
      { code: 'resource-quota', name: '资源额度配置', kind: 'native', route: '/platform/config?type=resource_quota', phase: 'M6', description: '库存资金（事业部 → 父 ASIN）、月度广告预算、季度开发名额；合计受战略意图资金总上限约束', permission: 'platform.config.view' },
      { code: 'annual-plan', name: '年度经营计划', kind: 'native', route: '/planning/targets', phase: 'M3', description: '年度目标版本（年初版、调整版并存），按父 ASIN × 月', permission: 'platform.metrics.view_all' },
      { code: 'target-breakdown', name: '目标分解', kind: 'native', route: '/planning/breakdown', phase: 'M5', description: '公司 → 事业部 → 负责人 → 父 ASIN 按月拆解，按日拆分交接；自上而下分解发布新版本，负责人确认或提出异议', permission: 'l3.planning.view' },
      { code: 'strategy-map', name: '战略地图', kind: 'native', route: '/strategy/map', phase: '阶段 2', description: '平衡计分卡四层面（财务 / 客户 / 内部流程 / 学习与成长）KPI 自动取数、因果链、年度主题记分卡、战略假设检验状态', permission: 'l3.strategy.view' },
    ],
  },
  {
    code: 'organization',
    name: '组织与岗位',
    layer: 'L3',
    description: '组织版本、岗位目录、员工任职、责任归属（有效期）',
    prdRef: '7.2、17.4',
    apps: [
      { code: 'org-structure', name: '组织架构', kind: 'native', route: '/org/structure', phase: 'M2', description: '组织版本（部门制 / 职能制）与组织单元、编制与在岗', permission: 'platform.org.view' },
      { code: 'positions', name: '岗位与职责', kind: 'native', route: '/org/positions', phase: 'M2', description: '岗位、职责落点、职责覆盖矩阵与自动生成的 RACI', permission: 'platform.org.view' },
      { code: 'employees', name: '员工与任职', kind: 'native', route: '/org/employees', phase: 'M2', description: '员工、当前任职、账号开通；薪资为字段级权限', permission: 'platform.org.view' },
      { code: 'ownership', name: '产品与责任归属', kind: 'native', route: '/mdm/products', phase: 'M2', description: '父 ASIN 的负责人、比例、生效期与交接（按数据范围可见）', permission: 'platform.mdm.view' },
      { code: 'org-switch', name: '组织切换预演', kind: 'native', route: '/org/switch', phase: '阶段 2', description: '草稿组织（复制现行或职能制模板）→ 人员映射 → 影响预演（权限、数据范围、方案、审批节点、报表维度、在途待办）→ 审批 → 定时生效', permission: 'platform.org.switch.view' },
    ],
  },
  {
    code: 'performance',
    name: '绩效管理',
    layer: 'L3',
    description: '考核方案、KPI 模板、评分规则、校准、申诉、等级系数',
    prdRef: '7.3',
    apps: [
      { code: 'kpi-templates', name: 'KPI 模板', kind: 'native', route: '/platform/config?type=appraisal_scheme', phase: 'M5', description: '按岗位的考核方案：指标引用指标中心，评分规则、权重、护栏（成对指标校验）、等级区间，在配置治理中按版本管理', permission: 'platform.config.view' },
      { code: 'appraisal', name: '考核与评分', kind: 'native', route: '/performance/appraisal', phase: 'M5', description: '生成考核单（自动取数并冻结）、自评、上级评分、校准、发布、确认与申诉、归档；归档等级供提成引用', permission: 'l3.performance.view' },
    ],
  },
  {
    code: 'incentive',
    name: '提成与激励',
    layer: 'L3',
    description: '提成方案配置、业绩归属、月度核算、发放审批与员工明细下钻',
    prdRef: '7.4、17.1、17.2',
    apps: [
      tool('sales-detail-pivot-dashboard', '销售明细透视台 · 月度提成核算', 'sales-detail-pivot-dashboard', '42 列业财明细透视、年度目标对比与提成核算（v3）'),
      { code: 'commission-schemes', name: '提成方案', kind: 'native', route: '/platform/config?type=commission_scheme', phase: 'M4', description: '8 个模板（累进、利润、广告效率、新品分成、矩阵、降本、奖金池等），门槛、系数、扣减、封顶、团队池全部在配置治理中按版本管理', permission: 'platform.config.view' },
      { code: 'attribution-rules', name: '业绩归属', kind: 'native', route: '/incentive/attribution', phase: 'M4', description: '按责任归属与归属规则把毛利分到人和角色，逐行落库可追溯；规则在配置治理中管理', permission: 'platform.metrics.view' },
      { code: 'commission-runs', name: '提成核算', kind: 'native', route: '/incentive/runs', phase: 'M4', description: '按月顺序核算与结转、计算轨迹、核算人与确认人分离，确认后锁定期间', permission: 'l3.incentive.view' },
      { code: 'commission-detail', name: '员工提成明细', kind: 'native', route: '/incentive/detail', phase: 'M5', description: '结果 → 计算轨迹 → 业绩归属（父 ASIN → MSKU）→ 销售明细行逐层下钻；本人确认前可申诉，未处理的申诉阻止确认', permission: 'l3.incentive.view' },
      { code: 'commission-payouts', name: '提成发放', kind: 'native', route: '/incentive/payouts', phase: 'M5', description: '发放批次 = 当期发放 + 到期递延 + 申诉调整；编制人与审批人分离，审批后发放并导出 XLSX', permission: 'l3.incentive.view_all' },
    ],
  },
  {
    code: 'review',
    name: '经营复盘',
    layer: 'L3',
    description: '经营驾驶舱、激励健康度、月度复盘包、行动项追踪',
    prdRef: 'v2.0 §4.6、§6.4',
    apps: [
      { code: 'cockpit', name: '经营驾驶舱', kind: 'native', route: '/review/cockpit', phase: 'M6', description: '目标达成、毛利与资金效率、事业部与父 ASIN 排名、趋势；战略边界与假设检验；角色执行偏差；激励健康度信号', permission: 'l3.review.view' },
      { code: 'incentive-health', name: '激励健康度', kind: 'native', route: '/review/incentive-health', phase: 'M6', description: '提成成本率、分布与零发放（原因）、封顶触发率、月末异常动作、口径差异、申诉率与改判率；阈值即假设', permission: 'l3.review.incentive_health' },
      { code: 'monthly-review', name: '月度复盘包', kind: 'native', route: '/review/packs', phase: '阶段 2', description: '目标达成、偏差 Top N 与量 / 率因子归因、异常 ASIN、战略假设检验、角色执行偏差、激励健康度、往期行动项回顾；信号一键转行动项，发布后快照冻结', permission: 'l3.review.view' },
      { code: 'caliber-diff', name: '口径差异对账', kind: 'native', route: '/review/caliber-diff', phase: '阶段 2', description: '结算口径 vs 发货口径的个人与父 ASIN 业绩差异，按订单收支时间差、退款时间差、费用跨期、成本匹配分解；连续同向告警', permission: 'l3.review.view' },
      { code: 'review-actions', name: '行动项', kind: 'native', route: '/review/actions', phase: '阶段 2', description: '复盘产生 → 指派责任人与截止日 → 推进与结果 → 下次复盘验收（验收人≠责任人）', permission: 'l3.review.action' },
    ],
  },

  // ───────────── L2 业务域 ─────────────
  {
    code: 'd1-product',
    name: 'D1 产品与开发',
    layer: 'L2',
    description: '机会池、市场尽调、立项评审、开发项目、产品主数据、定价试算',
    prdRef: 'D1',
    apps: [
      { code: 'diligence', name: '市场尽调与立项', kind: 'native', route: '/product/diligence', phase: '阶段 2+', description: '尽调档案（需求 / 结构 / 经济 / 差异化 / 时机五问，记分卡阈值在配置治理中管理）：ABA 前三点击份额按核心词自动取数、经济参数按同品类在售产品带出；提交立项评审（快照冻结，对照战略意图品类姿态与事业部季度开发名额，改判须写理由）；立项后一键生成新品发射项目，发射后回看尽调假设 vs 实际。原「市场尽调记分卡台」的全部功能已并入', permission: 'l2.diligence.view' },
      { code: 'compliance-certs', name: '认证档案与放行检查', kind: 'native', route: '/compliance/certs', phase: '阶段 2', description: 'SKU 认证档案（CPC / ASTM F963 / CPSIA / UL / ETL / FCC…）、必备认证矩阵、到期提醒、发货 / 采购放行检查与总经理特批（PRD §8.4）', permission: 'l2.compliance.view' },
      { code: 'product-master', name: '产品主数据治理', kind: 'native', route: '/products/governance', phase: '阶段 2', description: '数据质量检查（父 ASIN 缺失、SKU 未映射 SPU、销售 / 广告未匹配等，各模块登记）、变更申请与审批、字段级变更日志、品类 → SPU → SKU → Listing 产品树', permission: 'platform.mdm.view' },
      planned('dev-projects', '开发项目', '阶段 3', '打样、包装、认证检测（玩具 CPC / ASTM F963）'),
    ],
  },
  {
    code: 'd2-listing',
    name: 'D2 Listing 与销售',
    layer: 'L2',
    description: 'Listing、刊登、调价、促销、订单中心',
    prdRef: 'D2',
    apps: [
      { code: 'listing-changes', name: 'Listing 变更日志', kind: 'native', route: '/listing/changes', phase: '阶段 3', description: 'SP-API 全部 Listing 报告每天一份快照，相邻两份逐字段比较（标题、价格、状态、配送方式、主图、描述、运费模板、绑定 ASIN、上架 / 消失）；大幅调价、月末调价、变为不可售标记；不可售进待办。亚马逊后台或领星里的改动在此可见', permission: 'l2.listing.view' },
      planned('orders', '订单中心', '阶段 3', 'FBA / FBM 订单、退货与订单利润')],
  },
  {
    code: 'd3-traffic',
    name: 'D3 流量与关键词',
    layer: 'L2',
    description: '全局词库、搜索词 / SQP / ABA 接入、结构分析、分组、排名与竞品监控',
    prdRef: 'D3',
    apps: [
      tool('keyword_structure_lab', '关键词结构分析台（M0–M6）', 'keyword_structure_lab', '杜邦归因、贝叶斯收缩与 Wilson 区间'),
      tool('keywordsgroup', '搜索词分组台', 'keywordsgroup', '词根聚合、语义意图分层、自动打标'),
      { code: 'keyword-rule-packs', name: '关键词规则包与批处理', kind: 'native', route: '/keywords', phase: '阶段 2', description: '搜索词报告批处理：按类目规则包做意图路由（C1–C6）与多标签打标，按意图做经验贝叶斯收缩 + Wilson 区间，三层否定（前置 / 词根 / 绩效），建议审核后导出含否定实体的 Bulk 表', permission: 'l2.keywords.view' },
    ],
  },
  {
    code: 'd4-ads',
    name: 'D4 广告',
    layer: 'L2',
    description: '广告结构、六分舱规划、三本预算账、出价、否定词、统计熔断器、自动规则',
    prdRef: 'D4',
    apps: [
      tool('toys-keyword-batch-engine', '玩具万级关键词批处理引擎', 'toys-keyword-batch-engine', '六分舱建组、三层否定、跨批次 Diff'),
      tool('ad_logic_lab', '广告投放逻辑实验台（M0–M7）', 'ad_logic_lab', '护栏、统计检验与七步诊断'),
      { code: 'ads-daily', name: '广告日报', kind: 'native', route: '/ads/daily', phase: '阶段 2', description: '日粒度广告数据（领星广告日报 / Ads API）：父 ASIN 的 ACOS、ROAS、CTR、CPC、CVR、TACOS，逐日花费与月末动作，与销售明细广告费对账', permission: 'l2.ads.view' },
      { code: 'ad-strategy-policy', name: '广告策略包与诊断', kind: 'native', route: '/ads/strategy', phase: '阶段 2', description: '按组合角色选用保守 / 敏捷策略包；数据准入（i.i.d.）、大数定律、熔断器强制前置；目标 ACOS 区间与批量阻尼调价（±30% 护栏）；老品三本账（防御 / 效率 / 探索）按舱位归账与偏离告警；优化记录', permission: 'l2.ads.view' },
    ],
  },
  {
    code: 'd5-lifecycle',
    name: 'D5 运营生命周期',
    layer: 'L2',
    description: '新品发射（L0–L6）、老品资产（A0–A5）、清仓退市、运营计划',
    prdRef: 'D5',
    apps: [
      tool('launch_control_console', '新品发射控制台（L0–L6）', 'launch_control_console', 'G0–G3 阶段门与三本预算账'),
      tool('mature_asset_console', '老品资产管理台（A0–A5）', 'mature_asset_console', '生命周期档位与六路警报'),
      { code: 'lifecycle-launches', name: '新品发射与阶段门', kind: 'native', route: '/lifecycle/launches', phase: '阶段 2', description: '判决书参数 → 平衡 CVR / ACOS 与三本账上限；作战周报（广告列取自广告日报）；G0 清单、G1 转化底线、G2 收缩 CVR × R2 四象限、G3 TACOS 拐点；签字留档，退出 / 毕业联动组合评审建议角色', permission: 'l2.lifecycle.view' },
      { code: 'lifecycle-gears', name: '老品档位与警报', kind: 'native', route: '/lifecycle/gears', phase: '阶段 2', description: '市场与品牌拆分月度数据 → 档位判定树（退役收割 / 防御战 / 再加速 / 现金牛）、份额与利润幻觉警报；建议角色进入组合评审', permission: 'l2.lifecycle.view' },
    ],
  },
  {
    code: 'd6-planning',
    name: 'D6 计划与预测',
    layer: 'L2',
    description: '月销预测、需求计划、补货建议、采购 / 发货计划、S&OP',
    prdRef: 'D6',
    apps: [
      tool('forecast_workbench', '月销预测台（F0–F6）', 'forecast_workbench', '月度装配、预测与报童安全库存'),
      { code: 'forecast-batch', name: '月销预测与补货', kind: 'native', route: '/forecast', phase: '阶段 2', description: '批量预测作业：三腿（时序 / 漏斗 / 自下而上）滚动回测、WAPE 倒数加权合成、FVA 纪律（打不过季节朴素基准即按基准报数）；花费计划取资源额度；报童模型补货建议，运营确认前过认证阻断；预测偏差进入运营考核', permission: 'l2.forecast.view' },
    ],
  },
  {
    code: 'd7-procurement',
    name: 'D7 采购与供应商',
    layer: 'L2',
    description: '采购申请、采购单、到货质检、费用分摊、供应商绩效、对账付款',
    prdRef: 'D7',
    apps: [
      { code: 'supplier-performance', name: '供应商绩效与采购单镜像', kind: 'native', route: '/supply?tab=performance', phase: '阶段 3', description: '领星采购单、入库单、供应商导入（只读镜像）；按供应商 / 采购员的准时交付率、到货率、质检合格率（无质检数据时以退换货近似）、降本额与评分（权重可配置）；迟到明细', permission: 'l2.supply.view' },
      planned('purchase-orders', '采购单执行', '阶段 3', '多 SKU、分批交货、预付 / 尾款、变更单（执行替换，暂缓）'),
    ],
  },
  {
    code: 'd8-inventory',
    name: 'D8 仓储与库存',
    layer: 'L2',
    description: '仓库设置、收货质检、出入库、库存视图、海外仓、库存对账',
    prdRef: 'D8',
    apps: [
      { code: 'stock', name: '库存镜像', kind: 'native', route: '/supply?tab=inventory', phase: '阶段 3', description: '领星 FBA 库存与本地 / 海外仓库存快照：按父 ASIN 的库龄 > 180 天占比、预计冗余及成本、30 天仓储费、可售天数与周转；按仓库的库存成本与低于安全库存', permission: 'l2.supply.view' },
      planned('stock-moves', '出入库单据', '阶段 3', '入库、出库、调拨、盘点（执行替换，暂缓）'),
    ],
  },
  {
    code: 'd9-logistics',
    name: 'D9 物流与关务',
    layer: 'L2',
    description: '头程货件、物流渠道、运费试算、轨迹、头程分摊、报关清关',
    prdRef: 'D9',
    apps: [planned('shipments', 'FBA 货件与头程', '阶段 3', '货件、装箱、头程分摊（计费重 / 体积 / 数量）')],
  },
  {
    code: 'd10-service',
    name: 'D10 客服与账户健康',
    layer: 'L2',
    description: '账户健康、评价、买家消息、售后 RMA、VOC',
    prdRef: 'D10',
    apps: [
      { code: 'account-health', name: '账户健康与客服总览', kind: 'native', route: '/cs?tab=overview', phase: '阶段 3', description: 'SP-API 卖家绩效报告（V2 JSON：ODR / A-to-Z / 拒付 / 差评 / 迟发 / 取消 / 有效追踪；V1 XML：买家消息 24 小时回复率）按店铺 × 月；Feedback 差评回复率；客服岗位考核取数', permission: 'l2.cs.view' },
      { code: 'returns-voc', name: '退货原因与 Feedback', kind: 'native', route: '/cs?tab=returns', phase: '阶段 3', description: 'FBA / 自发货退货报告按父 ASIN 对照销量（退货率警戒线、原因归类、质量类占比、A-to-Z 标记）；Feedback 差评待回复进待办', permission: 'l2.cs.view' },
      planned('buyer-messages', '买家消息工单', '阶段 3+', 'SP-API 不提供买家消息原文，需接卖家邮箱（暂不做）'),
    ],
  },
  {
    code: 'd11-finance',
    name: 'D11 财务',
    layer: 'L2',
    description: '结算中心、三口径利润报表、成本核算、费用、会计引擎、结账',
    prdRef: 'D11',
    apps: [
      { code: 'profit-report', name: '利润报表', kind: 'native', route: '/finance/profit', phase: 'M3', description: '父 ASIN / 事业部的销售额、毛利、回款、ROI（当月与滚动 3 个月），结算口径 / 发货口径即时切换', permission: 'platform.metrics.view' },
      { code: 'settlement', name: '结算中心', kind: 'native', route: '/finance/settlement', phase: '阶段 3', description: '亚马逊结算报告（Flat File V2）或交易报告（Date Range Transaction）按店铺导入，按规则归入 42 列费用项，与销售明细逐店铺 / 父 ASIN × 月对账；未匹配 MSKU、未分类交易、行合计校验；结算批次与回款；逐单计提台账（FBA 发货报告 ↔ 结算按订单配对，在途 / 超期 / 跨期计提与转回，发货口径 → 结算口径桥接）；FBA 赔偿（赔偿报告按原因 / 父 ASIN，现金赔偿与结算逐笔对账，退款未退货的待索赔线索）', permission: 'l2.finance.settlement.view' },
      { code: 'sales-rebuild', name: '销售明细重建（SP-API）', kind: 'native', route: '/finance/sales-rebuild', phase: '阶段 3', description: '不依赖领星利润报表：结算交易按归类规则生成结算口径 42 列销售明细，账户级费用按 Data Kiosk 经济数据 / 广告日报 / 销量分摊到 MSKU，成本单价取领星库存与入库单，负责人交接按日拆行；与现有销售明细逐列对照，确认后发布（导入中心批次，可回滚）', permission: 'l2.finance.settlement.view' },
    ],
  },
  {
    code: 'd12-bi',
    name: 'D12 BI 与分析',
    layer: 'L2',
    description: '自助分析、透视、订阅报表',
    prdRef: 'D12',
    apps: [{ code: 'bi-explore', name: '自助分析', kind: 'native', route: '/analysis', phase: '阶段 2', description: '基于指标中心口径的多维透视（月份 / 季度 / 店铺 / 事业部 / 品类 / 父 ASIN / SPU / MSKU / 负责人 / 归属角色），按业绩归属份额拆到人，下钻到销售明细，保存 / 共享视图，导出 XLSX（订阅推送在阶段 3）', permission: 'l3.analysis.view' }],
  },
  {
    code: 'd13-marketing',
    name: 'D13 站外营销与品牌',
    layer: 'L2',
    description: '营销活动、站外归因（Amazon Attribution 标签 / 专属优惠码）、邮件营销、会员与私域、红人与 Deal',
    prdRef: 'D13',
    apps: [
      { code: 'marketing-campaigns', name: '营销活动与归因', kind: 'native', route: '/marketing', phase: '阶段 2', description: '营销活动计划 → 审批（按数据范围）→ 执行 → 结案复盘；归因标识按活动日期窗口（+14 天）归到活动，算 ROAS / 获客成本 / 目标达成；邮件打开 / 点击 / 退订、会员净增长与活跃率按人进入 EDM / 社区岗位考核；未关联标识进待办', permission: 'l2.marketing.view' },
    ],
  },

  // ───────────── L1 平台底座 ─────────────
  {
    code: 'platform',
    name: '平台底座',
    layer: 'L1',
    description: 'eComm Platform（PaaS）：身份权限、应用注册、审计、主数据、指标、集成、配置治理',
    prdRef: '第 5 章',
    apps: [
      { code: 'registry', name: '应用注册表', kind: 'native', route: '/platform/registry', phase: 'M1', description: '所有域与应用的注册清单（P10 应用框架）', permission: 'platform.registry.view' },
      { code: 'identity', name: '用户与角色', kind: 'native', route: '/platform/identity', phase: 'M1', description: '账号、角色、功能权限（P2）', permission: 'platform.identity.view' },
      { code: 'audit', name: '审计日志', kind: 'native', route: '/platform/audit', phase: 'M1', description: '登录与敏感操作审计（P12）', permission: 'platform.audit.view' },
      { code: 'master-data', name: '店铺与站点', kind: 'native', route: '/mdm/shops', phase: 'M2', description: '店铺 × 站点与所属事业部', permission: 'platform.mdm.view' },
      { code: 'import-center', name: '数据导入与批次台账', kind: 'native', route: '/platform/ingest', phase: 'M3', description: '42 列销售明细（结算口径 / 发货口径）、广告日报、年度目标等；表头容错、FNV-1a 指纹去重、合并 / 覆盖 / 隔离、批次回滚', permission: 'platform.ingest.view' },
      { code: 'spapi-connector', name: 'SP-API 连接器', kind: 'native', route: '/platform/connector', phase: '阶段 3', description: '登记已授权的亚马逊店铺（refresh token 只填服务器环境变量名），每天自动请求报告 → 轮询 → 下载解压 → 交给导入中心的同一导入器（结算 V2、FBA 发货、Feedback、退货、卖家绩效）；按官方调用配额排队，失败可重试', permission: 'platform.connector.view' },
      { code: 'metrics', name: '指标中心', kind: 'native', route: '/platform/metrics', phase: 'M3', description: '指标注册（公式、口径参数、方向、护栏、Owner）与看板，含滚动 3 个月口径（P9）', permission: 'platform.metrics.view' },
      { code: 'rules-engine', name: '规则引擎与假设参数表', kind: 'native', route: '/rules', phase: '阶段 2', description: '经验参数登记为假设并记录回测 / 对照组检验；规则集（安全表达式条件 + 动作）走配置审批，自动 / 审核 / 仅建议三种模式，命中留出对照组，双重差分评估规则效果（X2、§6.6）', permission: 'platform.rules.view' },
      { code: 'config-governance', name: '配置治理', kind: 'native', route: '/platform/config', phase: 'M4', description: '方案与版本、生效期、校验、模拟预演、审批分离、期间锁、字段级变更日志（17.0）', permission: 'platform.config.view' },
      planned('integrations', '集成中心', '阶段 2', 'SP-API、Ads API、领星接口连接器'),
    ],
  },
];

export interface ResolvedApp extends Required<Omit<AppManifest, 'toolPath'>> {
  toolPath: string | null;
  domainCode: string;
  status: 'available' | 'mounted' | 'planned';
  sort: number;
}

/** 补齐默认值：路由、权限、状态。 */
export function resolveCatalog(catalog: DomainManifest[] = CATALOG): { domains: DomainManifest[]; apps: ResolvedApp[] } {
  const apps: ResolvedApp[] = [];
  const seen = new Set<string>();
  catalog.forEach((d) =>
    d.apps.forEach((a, i) => {
      if (seen.has(a.code)) throw new Error(`应用编码重复: ${a.code}`);
      seen.add(a.code);
      const route = a.route ?? (a.kind === 'tool' ? `/tools/${a.code}` : `/apps/${a.code}`);
      const permission = a.permission ?? (a.kind === 'tool' ? 'platform.tools.use' : 'platform.workbench.view');
      const status = a.kind === 'native' ? 'available' : a.kind === 'tool' ? 'mounted' : 'planned';
      apps.push({ ...a, route, permission, status, toolPath: a.toolPath ?? null, domainCode: d.code, sort: i });
    }),
  );
  return { domains: catalog, apps };
}
