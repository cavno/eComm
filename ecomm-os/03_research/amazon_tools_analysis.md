> 说明：当前子智能体为只读研究角色（无文件写入权限），现将完整 Markdown 报告分三部分（Part 1 / Part 2 / Part 3）发送给主控智能体，请将三部分正文依次拼接写入目标路径：`C:\Users\chowm\.gemini\antigravity\brain\3d5c7e43-ff43-4f54-a64b-3d1bc12f2649\scratch\amazon_tools_analysis.md`。

---

# 亚马逊运营与广告工具矩阵深度逆向分析与平台化需求输入报告

> **分析范围**：
> - **目录 A** (`D:\OneDrive\4_Working\跨境电商\public\Amazon_Tools\`): 12 个工具入口（含总入口、运营五件套、关键词工程、广告理论与实验台 4 个模块，以及 `sales/index.html` v1）。经逐一核对，目录 B 与目录 A 同名的 7 个子目录（`ad_logic_lab`、`forecast_workbench`、`keywordsgroup`、`keyword_structure_lab`、`launch_control_console`、`market_diligence_scorecard`、`mature_asset_console`）仅存在空白符/换行符级微小差异（0–15 行），核心逻辑完全一致。
> - **目录 B 增量工具** (`C:\Users\chowm\.gemini\antigravity\brain\3d5c7e43-ff43-4f54-a64b-3d1bc12f2649\scratch\eComm\`): `sales-detail-pivot-dashboard/index.html`（销售明细透视台 v3，严格超集替代目录 A `sales/index.html` v1）、`toys-keyword-batch-engine/index.html` + `assets/app.js`（万级关键词广告策略批处理引擎）。

---

## 一、逐工具深度解析（Tools 1–7）

---

### 1. 综合工作台总入口 (`Amazon_Tools/index.html`)

#### 1.1 定位与使用岗位
- **定位**：静态工具集合的统一外壳门户（标题标示 `十座仪器 · 单文件 · 零构建`、`AMAZON_TOOLS / 10`）。
- **使用岗位**：亚马逊运营总监、运营专员、广告优化师、选品与新品项目负责人。

#### 1.2 功能清单（页签/面板）
- **目录页 (`#/dir`)**：按 `GROUPS` 划分为三大分组共 10 个工具卡片：
  1. **运营链路** (`idx: [0, 1, 2, 3]`，文案描述为“五件套：尽调 → 发射 → 守成 → 预测 → 关键词”，实际数组索引对应 `market_diligence_scorecard`、`launch_control_console`、`mature_asset_console`、`forecast_workbench`)
  2. **关键词工程** (`idx: [4, 5]`: `keyword_structure_lab`、`keywordsgroup`)
  3. **广告体系** (`idx: [6, 7, 8, 9]`: `advertising`、`ad_logic_lab`、`Amazon_PPC_Deep_Structure_Atlas`、`computational_advertising_atlas`)
- **工具视图 (`#/工具目录名`)**：懒加载并保活 `iframe`（`const frames = {}` 缓存 DOM）。
- **附件下载入口**：在 `advertising` 工具卡片挂载本地课程附件 `./advertising/广告DOC合集_00-34.docx` 与 `./advertising/广告PPT合集_00-34.pptx`。
- **缺口提示**：目录中**未收录** `sales/index.html`、`sales-detail-pivot-dashboard` 与 `toys-keyword-batch-engine`。

#### 1.3 输入数据字段
- 仅接受 URL Hash 路由参数（`#/dir` 或 `#/<tool_dir>`），无业务数据导入。

#### 1.4 核心计算逻辑、公式、评分模型、权重、阈值、决策规则
- 纯前端路由分发（`window.location.hash`）与 `iframe` 生命周期保活（切换不销毁已加载的 `iframe`）。无任何业务计算。

#### 1.5 输出物
- 内嵌工具视口与静态课程附件下载链接。

#### 1.6 数据持久化方式
- **无持久化**。刷新浏览器后所有子 `iframe` 内存状态清零；子工具间不通过 `postMessage`、`localStorage` 或 URL Query 传递任何数据。

#### 1.7 隐含业务实体及关系
- 隐含工作台组织视角：`运营链路（生命周期管理）` × `关键词工程（流量词库）` × `广告体系（理论与实操）`，但仅停留在菜单静态分组层。

#### 1.8 可平台化复用的能力原子
- **角色化工作台导航骨架**：按“选品尽调 -> 新品发射 -> 老品守成 -> 销量预测 -> 词库工程 -> 广告投放 -> 经营复盘”组织统一 ERP 一级/二级菜单。

#### 1.9 作为孤立工具的局限
1. **无全局上下文**：无法在门户层选择“店铺 / 站点 / 父ASIN / 时间区间”并下发到各子模块。
2. **伪集成**：`iframe` 彼此物理隔离，用户必须在尽调卡、发射台、预测台、关键词台之间手工抄写 (`手抄`) 核心财务与市场参数。
3. **资产遗漏**：财务经营层（`sales-detail-pivot-dashboard`）与新一代批处理引擎（`toys-keyword-batch-engine`）游离于总入口之外。

---

### 2. 市场尽调记分卡 (`market_diligence_scorecard/index.html`)

#### 2.1 定位与使用岗位
- **定位**：立项前的五维量化可行性评审与一票否决引擎。
- **使用岗位**：选品开发专员、产品经理（PM）、运营负责人（立项审批）。

#### 2.2 功能清单（页签/面板）
- **S1 需求侧（商机探测器手抄）**：市场容量、360/90 天增速、均价、新品占比、Top20 销量核验与目标月销对比。
- **S2 供给结构（ABA 前三份额 + 首页普查）**：ABA CSV 上传或文本粘贴、首页 SERP 9 列普查粘贴、隐蔽垄断检测。
- **S3 单位经济（CAC 平衡）**：贡献毛利 `cm`、盈亏平衡 CVR/CPC、CAC/毛利比、结构性优势开关、3×3 CPC×CVR 敏感性矩阵。
- **S4 差异化（一句话主张）**：空白主张一票否决 + 竞品弱点星级 + 4 项结构性护城河加分勾选。
- **S5 时机与准入**：旺季/上架月份窗、爬坡+认证+类目审核所需周数、仓储风险评估。
- **S6 进入判决 + 多利基横评对比清单**：五维雷达图 (`c_radar`)、最终四级判决、多选品加入横评对比表与 CSV 导出。

#### 2.3 输入数据字段（导入报表的列名）
1. **S1 标量表单**：`i_niche`（利基名称）, `i_sales360`（360天市场总销量）, `i_g360`（360天增长率）, `i_g90`（90天增长率）, `i_priceavg`, `i_products`, `i_newshare`（新品占比）, `i_badge`（前20 ASIN月销下限合计）, `i_target`（我方目标月销）。
2. **S2 ABA 上传 (`ABA_SPEC`)**：
   - 搜索词：`term`（兼容 `['searchterm','搜索词','搜索术语']`）
   - 排名：`sfr`（兼容 `['searchfrequencyrank','搜索频率排名']`，按升序排序取前 30 行 `.slice(0,30)`）
   - 份额：`cs1..cs3`（前三点击份额）, `vs1..vs3`（前三转化份额）
   - 或文本粘贴：`关键词, SFR, 前三点击份额合计%, 前三转化份额合计%`
3. **S2 首页普查粘贴 (`ta_census`，9 列)**：`kw, ads, brands, revMed, revP25, pLo, pHi, vid, aplus`（关键词、广告位数量、品牌数、评论中位数、评论 P25、价格下限、上限、视频数量、A+ 数量）。
4. **S3 单位经济**：`i_price`, `i_cogs`, `i_freight`, `i_comm`(默认 15%), `i_fba`, `i_other`(默认 0.3), `i_cpclo`, `i_cpchi`, `i_cvr`(默认 10%), `ck_structadv`（结构性成本/转化优势）。
5. **S4 差异化**：`ta_claim`（一句话核心差异化主张）, `i_rating`(1–5, 默认 3), `ck_arch`, `ck_modgap`, `ck_visual`, `ck_structadv`。
6. **S5 时机与准入**：`i_peak`(1–12, 默认 12), `i_launch`(1–12, 默认 8), `i_ramp`(默认 10w), `i_cert`(默认 4w), `ck_gated`(+3w), `sel_storage`(`low`/`mid`/`high`)。

#### 2.4 核心计算逻辑、公式、评分模型、权重、阈值、决策规则
- **五维加权总分权重 (`verdictOf`)**：`demand: 0.25, struct: 0.20, econ: 0.30, diff: 0.15, timing: 0.10`。
- **S1 需求侧 `scoreDemand`**：
  - `growth` 阶梯分：`g360 >= 0.15 -> 90`，`>= 0.05 -> 76`，`>= 0 -> 62`，`>= -0.10 -> 45`，否则 `28`；动量修正 `mom = g90 - g360`：`> 0.05` 加 8 分，`< -0.05` 减 8 分。
  - `cap`（基于 `ratio = nicheMonthly / targetMonthly`）：`>= 20 -> 95`，`>= 10 -> 80`，`>= 5 -> 65`，`>= 2 -> 45`，`< 2 -> 15` 且触发 `veto = true`。
  - **否决与交叉核验**：`g360 < -0.15` 触发 `veto = true`；计算 `r2 = badgeSum / nicheMonthly`，若 `< 0.3` 或 `> 1.5` 发出口径失真警告。
  - 维度得分：`round(growth * 0.6 + cap * 0.4)`。
- **S2 供给结构 `scoreStructure`**：
  - `sAba`（基于 Top30 ABA 平均前三点击份额 `csAvg`）：`<= 0.35 -> 90`，`<= 0.50 -> 75`，`<= 0.70 -> 55`，`> 0.70 -> 30`（默认 55）；**隐蔽垄断检测**：`quiet = vs > cs * 1.25 && vs > 0.3`（点击看似分散但转化高度集中）。
  - `sRev`（基于普查评论中位数 `revMed = median`）：`< 150 -> 90`，`< 500 -> 72`，`< 1500 -> 52`，`>= 1500 -> 30`；`ads > 8` 扣 8 分；`brands < 6` 扣 8 分。
  - `sNew`（新品占比 `newShare`）：`>= 0.10 -> 85`，`>= 0.05 -> 70`，`>= 0.03 -> 55`，`< 0.03 -> 35`。
  - **硬否决**：`csAvg > 0.75 && revMed > 1500` -> `veto = true`。
  - 维度得分：`round(sAba * 0.4 + sRev * 0.4 + sNew * 0.2)`。
- **S3 单位经济 `scoreEconomics`**：
  - 核心公式：`cm = price - cogs - freight - price*commPct - fba - other`；`cpc = (cpcLo + cpcHi) / 2`；`cac = cpc / cvr`；`ratio = cac / cm`；`beCVR = cpc / cm`；`beCPC = cm * cvr`。
  - 分档与否决：`cm <= 0 -> score = 5, veto = true`；否则 `ratio <= 0.40 -> 95`，`<= 0.55 -> 82`，`<= 0.70 -> 62`，`<= 0.85 -> 40`，`> 0.85 -> 20`。若无 `ck_structadv`，`ratio > 0.70` 即 `veto = true`；若有 `ck_structadv`，允许放宽至 `0.90`，`ratio > 0.90` 触发 `veto = true`。
  - **3×3 敏感性矩阵**：`[cpcLo, cpcMid, cpcHi] × [0.75*cvr, 1.0*cvr, 1.25*cvr]`。
- **S4 差异化 `scoreDiff`**：
  - `ta_claim` 为空 -> `score = 10, veto = true`。
  - 非空：`clamp(rating * 14 + (ck_arch?8:0) + (ck_structadv?12:0) + (ck_modgap?10:0) + (ck_visual?10:0), 0, 100)`。
- **S5 时机与准入 `scoreTiming`**：
  - `gapMonths = ((peakMonth - launchMonth) % 12 + 12) % 12`，`availWeeks = gapMonths * 4.345`，`needWeeks = rampWeeks + certWeeks + (gated ? 3 : 0)`，`slack = availWeeks - needWeeks`。
  - `slack` 评分：`>= 6 -> 90`，`>= 2 -> 72`，`>= 0 -> 55`，`>= -4 -> 30`，`< -4 -> 15` 且置位 `defer = true`；`sel_storage == 'high'` 扣 15 分，`'mid'` 扣 6 分。
- **S6 综合判决 `verdictOf`**：
  - 枚举值：`放弃(off)`、`推迟(hold)`、`有条件进入(cond)`、`进入(go)`。
  - 规则：存在任一 `veto`（`>= 1`）-> `放弃`；存在 `timing.defer` -> `推迟`；若存在 `< 60` 的短板维度，要求其余维度均值 `restAvg >= 75` 才给 `有条件进入`，否则 `放弃`；无短板且无否决：`total >= 75 -> 进入`，`60–75 -> 有条件进入`，`< 60 -> 放弃`。

#### 2.5 输出物
- 五维雷达图 (`c_radar`)、3×3 CAC/毛利敏感性矩阵表、多利基横评表、导出单品报告 `diligence-*.csv` 与多品横评表 `niche-compare-*.csv`。

#### 2.6 数据持久化方式
- **无持久化**。多利基横评数组 `S.compare` 仅存在于前端内存，刷新即丢失。

#### 2.7 隐含业务实体及关系
- `NicheCandidate（立项利基）` 1 — N `BenchmarkKeyword（ABA 对标词）`
- `NicheCandidate` 1 — N `SerpCensusRow（首页竞争普查快照）`
- `NicheCandidate` 1 — 1 `UnitEconomicsModel（单位经济测算）` -> 审批通过后转化为 `LaunchProject（立项新品）`

#### 2.8 可平台化复用的能力原子
1. 标准化的**贡献毛利 (`cm`) / 盈亏平衡 (`beCVR`, `beCPC`) 计算引擎**。
2. **五维立项评审与硬性否决 (`veto`) 审批流模板**（审批阈值可按公司/类目配置）。
3. **ABA + 首页普查自动化采集与垄断识别器**（`quiet monopoly` 规则）。

#### 2.9 作为孤立工具的局限
1. **“手抄”断点**：S1 依赖手工抄录商机探测器数字，无外部数据源直连；审通过后 `cm`、`P25`、`cpcLo/cpcHi`、`claim` 无法自动流转至《新品发射控制台》。
2. **无审批归档**：立项判决书无法作为项目基线落库，后续发射期复盘难以对比“立项假设 vs 实际跑数”。

---

### 3. 新品发射控制台 (`launch_control_console/index.html`)

#### 3.1 定位与使用岗位
- **定位**：新品上架前（Week 0）至稳态前（Week 16+）的阶段门（Stage-Gate）作战台与三本预算燃烧监控器。
- **使用岗位**：新品操盘手、亚马逊运营主管、广告投放专员。

#### 3.2 功能清单（页签/面板）
- **18 周阶段进度条 (`timeline`)**：映射 `prep -> explore -> validate -> scale -> steady`。
- **L0 判决书参数区**：录入立项承接财务指标、评论基线、三本预算上限与差异化声明。
- **L1 G0 准备度 10 项清单 (`G0_ITEMS`)**：上线前刚性放行检查（10/10 全绿）。
- **L2 周度作战日志 (`ta_log`)**：支持 9–12 列 TSV/CSV 周度流水粘贴。
- **L3 三本预算账燃烧曲线 (`c_burn`)**：信息探索账、评论购买账、排名加速账实时对比预算上限。
- **L4 评论爬坡进度条**：对照竞品首页 P25 与目标周数测算节奏健康度。
- **L5 阶段门判决 (`G1 / G2 / G3`) + G2 收敛图 (`c_g2`)**：含经验贝叶斯收缩 CVR 与 SQP R2 四象限/决策树判决。
- **L6 本周动作清单 & `lx` 导出**：输出周报与门控判决 CSV。

#### 3.3 输入数据字段（导入报表的列名）
1. **L0 标量参数**：`i_name`, `i_price`, `i_cm`, `i_launch`, `i_cpclo`, `i_cpchi`, `i_priorcvr`, `i_nu`(默认 150), `i_p25`, `i_reviewrate`(默认 3%), `i_vine`(默认 25), `i_targetweek`(默认 12), `i_kws`(默认 25), `i_clickskw`(默认 60), `i_subsidy`(默认 2.5), `i_subweeks`(默认 8), `i_rankcap`(默认 4000), `i_claim`, `ck_structadv`, `ck_surgery`。
2. **L1 G0 清单 (`G0_ITEMS` 10 项复选框)**：2 套主图 AB、A+ 页面、15–30s 视频、5 点与 Search Terms、Vine 满额（上限 30 件）、正价+大额首发 Coupon、前置否定词表、按意图分组词库、首单备货量 = 参考曲线 P70 × 12–16 周、书面退出预案。
3. **L2 周度日志粘贴 (`ta_log`，9–12 列)**：`wk, adSpend, adClicks, adOrders, adSales, totalSales, units, sessions, reviews[, impSh%, clkSh%, purSh%]`。
4. **L5 纪律复选框**：`ck_g1a`（前 14 天不改词不出价）、`ck_g1b`（Day 1 挂载前置否定词）。

#### 3.4 核心计算逻辑、公式、评分模型、权重、阈值、决策规则
- **生命周期阶段映射 `phaseOf(wk)`**：`<= 0: prep`，`<= 2: explore`，`<= 8: validate`，`<= 16: scale`，`>= 17: steady`。
- **派生参数 (`deriveParams`)**：
  - `cpcMid = (cpcLo + cpcHi) / 2`
  - `beCVR = cpcMid / cm`；`beACOS = cm / price`
  - `g2CVR = beCVR * 0.85`（G2 通关转化门槛）
  - `infoCap = kws * clicksKw * cpcMid`（信息预算上限）
  - `organicNeed = max(0, p25 - vine)`；`ordersNeed = ceil(organicNeed / reviewRate)`；`reviewCap = ordersNeed * subsidy`（评论购买预算上限）
- **三本预算账燃烧 (`computeBurns`)**：
  - **信息账 (`info`)**：$\sum_{wk \le 8} \text{adSpend}$ 对标 `infoCap`
  - **评论账 (`review`)**：$\sum_{wk \le \text{subWeeks}} (\text{units} \times \text{subsidy})$ 对标 `reviewCap`
  - **排名账 (`rank`)**：$\sum_{wk \ge 9} \max(0, \text{adSpend} - \text{adSales} \times \text{beACOS})$（即超出盈亏平衡广告线的超额品牌/卡位投入）对标 `rankCap`
- **贝叶斯收缩转化率 (`shrunkCVRUpto`)**：
  - $\text{sCVR} = \frac{X + \mu \cdot \nu}{N + \nu}$，其中 $X = \sum \text{adOrders}$，$N = \sum \text{adClicks}$，$\mu = \text{priorCVR}$，$\nu = i\_nu$（默认 150）。
- **SQP R2 (`r2Upto`)**：取 `wk <= uptoWk` 最近不超过 3 周的 `purSh / clkSh` 均值。
- **阶段门判决规则**：
  - **G1（W1–W2，`wk <= 2`）**：要求 `sessCVR = units / sessions >= priorCVR * 0.7` **且** `ck_g1a && ck_g1b`，通过为 `'pass'`，否则 `'fix'`（无数据为 `'pending'`）。
  - **G2（W8 放量门，`maxWk >= 7`，截断评估 `wk <= 8`）**：
    - 样本量检查：总点击 `clicks < 300` -> `'insufficient'`；
    - 达标条件：`cvrPass = (shrunk >= g2CVR)`，`r2Pass = (r2 >= 1)`；
    - 四象限判决矩阵：
      - `cvrPass && r2Pass` -> `'full'`（放量）
      - `cvrPass && !r2Pass` -> `'downgrade'`（降档：关键词流量失真或竞价过深）
      - `!cvrPass && r2Pass` -> `'review'`（复审：页内承接/产品力问题）
      - `!cvrPass && !r2Pass` -> 若勾选 `ck_surgery`（已做过手术仍不达标）-> `'exit'`（退出止损），否则 `'surgery'`（手术整改）。
  - **G3（W9+ 毕业门，`wk >= 9` 且至少 4 周数据）**：计算 `TACOS = adSpend/totalSales*100` 的 OLS 斜率 `sT`，以及 `organicShare = (1 - adSales/totalSales)*100` 的 OLS 斜率 `sO`；若 `sT < -0.1 || sO > 0.15` -> `'graduate'`（自然流量接棒成功），否则 `'alert'`。
- **评论爬坡核验 (`reviewPace`)**：目标累计评论 `need = p25 * min(1, wk / targetWeek)`，`onTrack = reviews >= need * 0.9`。

#### 3.5 输出物
- 预算燃烧曲线图 (`c_burn`)、G2 收敛与先验对比图 (`c_g2`)、当周可执行动作清单、导出 `launch-log-*.csv` 与 `gate-report-*.csv`。

#### 3.6 数据持久化方式
- **无持久化**。每周需将外部整理好的 12 列文本重新粘入 `ta_log`。

#### 3.7 隐含业务实体及关系
- `LaunchProject` 1 — 10 `ReadinessGateItem (G0)`
- `LaunchProject` 1 — 3 `BudgetLedger (info / review / rank)`
- `LaunchProject` 1 — N `WeeklyLaunchMetric`
- `LaunchProject` 1 — 3 `StageGateEvaluation (G1 / G2 / G3)`

#### 3.8 可平台化复用的能力原子
1. **三本预算账核算口径**（将研发/测试广告费 `info`、促销补贴 `review`、亏本抢坑位费 `rank` 财务化隔离，避免单一 ACOS 口径误杀新品）。
2. **经验贝叶斯收缩 (`(X + μν)/(N + ν)`)** 用于冷启动期小样本噪音过滤。
3. **Stage-Gate 状态机**（G0 -> G1 -> G2 -> G3 -> Mature 毕业移交）。

#### 3.9 作为孤立工具的局限
1. **多表手工拼接痛点**：一个 `ta_log` 强行把广告报表（spend/clicks/orders/adSales）、Business Report（sessions/units/totalSales）、SQP（impSh/clkSh/purSh）和前端爬坡数据（reviews）拼成 12 列，用户需每周人工对齐合并。
2. **状态无法自动移交**：G3 通过后无法一键升级为老品并带入历史序列进入《老品资产管理台》。

---

### 4. 老品资产管理台 (`mature_asset_console/index.html`)

#### 4.1 定位与使用岗位
- **定位**：进入成熟期的 SKU 资产组合巡检、档位调参、预算分仓与六路风险预警雷达。
- **使用岗位**：资深运营/产品线主管、运营总监、供应链计划员（库存滑行联动）。

#### 4.2 功能清单（页签/面板）
- **A0 数据台**：3 组月度时序输入框（15–24 个月）+ 14 个核心标量 + 退出开关。
- **A1 生命周期档位判定**：5 级优先级树自动识别 4 个运营档位 + 品牌/非品牌分解图 (`c_split`) 与市场份额图 (`c_share`)。
- **A2 三本账分配建议**：按档位给出防守（品牌词）/效率（精准收割）/探索（拓展）三账户预算比例，并校验实际品牌花费占比偏离度。
- **A3 目标 ACOS 区间 `[m·b, m]`**：基于税前毛利率 `m` 与花费弹性 `b` 给出目标 ACOS 上下界与档位锚点 (`anchor`)。
- **A4 六路常开警报面板**：份额、漏斗（R1/R2）、CPC 通胀、评论与评分（含 `c_review`）、库存断货滑行道、品牌自噬幻觉（Brand Illusion），并检查多红灯“共因”。
- **A5 Q4 战役倒计时**：倒计时/蓄势（ranking push）/冲刺（BF/CM）/兑现回落 4 阶段时间轴 + 6 项 `Q4_ITEMS` 备战清单。
- **`ax` 导出**：输出月度资产体检单与明细序列 CSV。

#### 4.3 输入数据字段（导入报表的列名）
1. **3 段月度文本系列**：
   - `ta_split`（6 列）：`月份, 品牌花费 bs, 品牌广告销售 bS, 非品牌花费 ns, 非品牌广告销售 nS, 店铺总销售额 store`
   - `ta_share`（3 列）：`月份, 市场购买量 a, 我方购买量 b`
   - `ta_review`（3 列）：`月份, 我方累计评论 a, 首页前十竞品平均累计评论 b`
2. **14 标量 + 1 复选框**：`i_m`(广告前毛利率%), `i_b`(花费弹性 `b`), `i_budget`(可选总预算), `i_rating`(当前评分), `i_ratingth`(评分阈值默认 4.3), `i_r1`, `i_r2`, `i_cpcnow`, `i_cpcprev`, `i_inv`(当前可售库存), `i_weekly`(周均销量), `i_lead`(补货交期默认 6 周), `i_peak`(旺季高峰月默认 11), `i_pushwk`(冲刺前推周数默认 9), `ck_exit`(计划退市标记)。

#### 4.4 核心计算逻辑、公式、评分模型、权重、阈值、决策规则
- **同比/动量增长算法 `yoyOrMom`**：数据 `< 6` 个月返回 `insufficient`；优先取最近 3 个月同比（至少 2 个月存在上年同月基数 -> `mode: 'yoy'`）；否则取近 3 月均值 / 前 3 月均值 - 1（`mode: 'momentum'`）。
- **连续跌份额计数 `downStreak`**：从末月倒推，满足 `shares[i] < shares[i-1] - 0.0002`（容差 0.02 个百分点）的连续月数。
- **档位判定优先级树 `gearOf`**：
  1. `ck_exit` 勾选 -> **`退役收割`**
  2. `mktG < -0.10 && shareSlope <= 0.02`（大盘缩水且我方未显著逆势扩张）-> **`退役收割`**
  3. `streak >= 3 || shareSlope < -0.05` -> **`防御战`**
  4. `mktG > 0.08 && (shareSlope > 0.03 || nbG > mktG)` -> **`再加速`**
  5. 兜底 -> **`现金牛`**
- **三本账目标配比 `GEAR_SPLIT`**：
  - `再加速`：`{def: 0.15, eff: 0.60, exp: 0.25}`
  - `现金牛`：`{def: 0.15, eff: 0.75, exp: 0.10}`
  - `防御战`：`{def: 0.30, eff: 0.60, exp: 0.10}`
  - `退役收割`：`{def: 0.10, eff: 0.85, exp: 0.05}`
  - **偏差告警**：计算近 3 月实际 `actualDef = bs / (bs + ns)`，若 `|actualDef - g.def| > 0.07` 触发告警。
- **目标 ACOS 带宽 `acosBand`**：
  - 理论最优带宽 `[lo, hi] = [m * b, m]`；锚点 `anchor = lo + (hi - lo) * anchorPct`，其中 `anchorPct` 按档位为：`退役收割: 0.02, 现金牛: 0.40, 防御战: 0.85, 再加速: 1.00`。
  - 对比近 3 月非品牌 ACOS 均值 `nbACOS` 与 `anchor`：偏高 `> +0.03` 提示利润侵蚀，偏低 `< -0.03` 提示投入不足错失增长。
- **六路警报灯 (`g` 绿 / `y` 黄 / `r` 红)**：
  1. `share`（份额失守）：`r` 若 `streak >= 3 || shareSlope < -0.05`；`y` 若 `streak === 2 || shareSlope < -0.02`。
  2. `funnel`（漏斗失真）：`r` 若 `R1 < 1 || R2 < 1`；`y` 若 `< 1.1` 或缺失。
  3. `cost`（CPC 通胀，`chg = cpcNow / cpcPrev - 1`）：`r` 若 `>= 0.20`，`y` 若 `>= 0.10`。
  4. `review`（评论流速与评分）：取近 3 期增量比 `mine / comp`，`r` 若 `< 0.8` 或 `rating < ratingTh`；`y` 若 `< 1.0`。
  5. `inv`（库存断货滑行道，`cover = inv / weekly`）：`r` 若 `cover < lead`（并自动生成每周降价阶梯：第 `w` 周按 **`0.85^w`** 倍数逐周压降竞价控速保库存）；`y` 若 `cover < lead + 4`。
  6. `illusion`（品牌流量幻觉）：需 `>= 7` 个月数据，取近 6 月 `brandSh * 100` 斜率 `shSlope`：`r` 若 `shSlope > 0.5 && nbG < 0`（品牌广告占比上升且非品牌增长为负，广告把自然单洗成了品牌广告单）；`y` 若 `shSlope > 0.5`。
  - **共因检测**：若同时亮起 **`>= 3` 盏红灯**，提示系统性共因故障（如产品退化/赛道结构剧变）而非单点投放问题。
- **Q4 战役状态 `campaignState`**：根据 `i_peak` 和 `i_pushwk` 划分 4 个相位：`倒计时` -> `蓄势（ranking push）`（高峰前 `pushWk*7` 天起）-> `冲刺（BF/CM）`（8 周窗）-> `兑现回落`（5 周窗）。

#### 4.5 输出物
- 3 张 Chart.js 趋势图 (`c_split`, `c_share`, `c_review`)、库存降价滑行梯表、6 项 `Q4_ITEMS`、导出 `asset-checkup-*.csv` 与 `asset-series-*.csv`。

#### 4.6 数据持久化方式
- **无持久化**。纯内存实时计算。

#### 4.7 隐含业务实体及关系
- `MatureAsset（成熟SKU/父ASIN资产）` 1 — N `MonthlyBrandNonBrandSplit`
- `MatureAsset` 1 — N `MonthlySQPShare` / `MonthlyReviewPace`
- `MatureAsset` 1 — 1 `LifecycleGearPolicy（档位策略）` & `InventoryGlideSlope`

#### 4.8 可平台化复用的能力原子
1. **品牌 vs 非品牌花费拆解与“自噬幻觉 (`illusion`)”风控算法**。
2. **经济最优 ACOS 带宽模型 `[m·b, m]`**（连接财务毛利率 `m`、预测台求得的弹性系数 `b` 与广告目标）。
3. **库存断货联动广告降速引擎（`0.85^w` 指数滑行斜坡）**。
4. **生命周期自动换挡器**（4 档决策树 + 账户预算重配）。

#### 4.9 作为孤立工具的局限
1. **品牌与非品牌手工拆账**：依赖用户自行汇总品牌词活动与非品牌词活动数据；未与后台广告活动/关键词标签（如 `toys-keyword-batch-engine` 中的 `C1 品牌防御` vs `C2-C6`）自动打通。
2. **弹性 `b` 靠跨工具手填**：`i_b` 需先在《月销预测台 F3》中回归算出后再人工输入本工具。

---

### 5. 月销预测台 (`forecast_workbench/index.html`)

#### 5.1 定位与使用岗位
- **定位**：融合“历史季节性时序（腿 A）+ 流量广告漏斗（腿 B）+ SQP 大盘份额自下而上（腿 C）”的三腿滚动回测预测与报童模型（Newsvendor）补货计算台。
- **使用岗位**：供应链需求计划师（Demand Planner）、资深运营、采购/备货经理。

#### 5.2 功能清单（页签/面板）
- **F0 数据台**：导入日度 Business Report、多月度 SQP 文件，填写月度广告花费/销售、断货区间、大促区间、外部季节指数。
- **F1 月度装配**：剔除不足 26 天的残缺月、日级断货回补、日级大促脉冲剥离，生成干净基线 `unitsModel` 并对齐 `cpc` / `share` / `k` 系数 (`c_assemble`)。
- **F2 腿 A（时序季节拆解）**：12 月中心移动平均季节指数 (`c_idx`) + 去季节对数线性趋势，附带 Benchmark 基准线用于 FVA（Forecast Value Added）检验。
- **F3 腿 B（流量漏斗与花费弹性）**：自然会话推算 + `广告预算 / CPC` 乘以季节调整 CVR (`c_funnel`)；`ln-ln` 回归自动估算花费弹性 `b` 与 $R^2$。
- **F4 腿 C（SQP 自下而上）**：预测大盘购买量 × 加权份额（支持目标份额 pp 微调）× 转换倍数 `k` (`c_sqp`)。
- **F5 滚动回测与三腿合成**：近 8 期滚动原点回测（WAPE 倒数加权），FVA 与偏差警告，P10/P90 区间带，0.7×/1.0×/1.3× 预算敏感性仿真 (`c_main`)。
- **F6 报童模型（Newsvendor）安全库存与补货建议**：计算临界分位数 `CR`、Probit `z`、提前期需求 `dL`、安全库存 `ss`、再订货点 `rop` 与建议下单量 `order`（带旺季/淡季一键预设）。

#### 5.3 输入数据字段（导入报表的列名）
1. **Business Report 日报 (`BR_SPEC`)**：`date`, `units`（匹配 `unitsordered`/`已订购商品数量`，自动排除 b2b/percentage 列）, `sessions`（匹配 `sessionstotal`/`sessions`/`买家访问次数总计`/`会话次数总计`）, 可选 `sales` (`orderedproductsales`)。
2. **SQP 月报多文件 (`SQP_SPEC`)**：`q` (`searchquery`/`搜索查询`), `purT` (`purchasestotalcount`/`购买量总数`), `purB` (`purchasesbrandcount`/`purchasesasincount`/`购买量品牌数量`)；自动从文件名提取 `YYYY-MM` 或手工指定 `<input type="month">`。
3. **4 段文本配置**：`ta_spend`（`月份, 总销售额, 广告销售额, 广告花费[, 广告点击]`）, `ta_oos`（断货日期区间）, `ta_promo`（大促日期区间）, `ta_extidx`（12 个月外部季节指数）。
4. **F5 规划输入**：`i_horizon`(1–6 月, 默认 3), `i_sharepp`（目标份额 pp 调整）, 逐月 `plannedSpend` 与 `plannedPromo`。
5. **F6 报童参数**：`i_gm`(单件毛利 默认 5.5), `i_hid`(隐含断货额外损失/惩罚 默认 2.8), `i_co`(滞销/过剩单位成本 默认 3.0), `i_lead`(交期月数 默认 1.5), `i_onhand`(现有+在途库存)；预设：`旺季预设(hid=4.5, co=2.2)` / `淡季预设(hid=1.5, co=3.8)`。

#### 5.4 核心计算逻辑、公式、评分模型、权重、阈值、决策规则
- **F1 脏数据清洗与基线装配**：
  - 完整性过滤：单月有效天数 `< 26` 天整月丢弃。
  - **断货日回补**：`est = sessions * cvr30`（前 30 个干净日转化率）若无则用前 7 个干净日销量均值 `avg7`，`refill = max(0, est - units)`。
  - **大促日剥离**：`base = avg(前 14 个干净日 units)`，`promoInc = max(0, units - base)`。
  - **模型净基线**：`unitsModel = max(0, units + refill - promoInc)`。
  - 指标对齐：`cpc = adSpend / adClicks`，`share = myP / mktP`，`k = unitsModel / myP`（整店订单与 SQP 搜索购买总量的转换放大倍数）。
- **F2 腿 A (`genericSeasonal`, 最少 6 个月)**：
  - `>= 24m` 且连续：12 个月中心移动平均（CMA）提取乘法季节因子 × 最近 `min(9, n)` 个去季节月份的 OLS 对数线性趋势（斜率夹逼 `±0.15`）。
  - `13–23m`：上年同月基数 × 最近 3 月同比均值（夹逼 `0.5..2.2`）。
  - `< 13m`：最近 `min(6, n)` 月 OLS 对数趋势（若提供 12 个外部 `extIdx` 则按季节指数缩放）。
  - **基准模型 `fcBenchmark`**：13m+ 同月季节朴素法 × 近 3 月同比，用于校验复杂模型是否有负增值（FVA）。
- **F3 腿 B (`fcLegB`, 最少 4 个月)** & **弹性 `elasticity`**：
  - `cvr` = `[0.2, 0.3, 0.5]` 加权近 3 月 CVR × 同月 CVR 同比因子（若 `>= 13m`，夹逼 `0.7..1.4`）。
  - 若 `>= 4m` 含 `adClicks`：拆出自然会话 `organic = max(sessions*0.2, sessions - adClicks)` 用 `genericSeasonal` 外推；`cpc = max(0.05, avg(last 3m))`；`pred = (organic + spendPlan / cpc) * cvr`；否则直接外推总会话。
  - **花费弹性回归 (`>= 8m`)**：$\ln(\text{units}_{\text{deseasonalized}}) = a + b \ln(\text{spend})$，输出弹性系数 `b` 与拟合优度 $R^2$（供《老品资产管理台 A3》使用）。
- **F4 腿 C (`fcLegC`, 最少 4 个月 SQP)**：
  - 外推市场总购买量 `mktP`（同比或近 3 月/前 3 月动量，夹逼 `±0.3`）；`share = wmean([0.2,0.3,0.5]) + ppAdj/100`（夹逼 `0.0005..0.9`）；`k = clamp(avg(last 3m k), 0.8, 4.0)`。
  - 预测值 `pred = mkt * share * k`；若 `CV(k) > 0.25` 触发不稳定告警。
- **F5 回测与集成**：
  - 需 `>= 8m` 历史，对最近至多 8 个月（`i >= 6`）做滚动原点回测，每条腿至少 3 个有效验证点。
  - **评价指标**：$\text{WAPE} = \frac{\sum |pred - act|}{\sum act}$；按倒数权重集成 $w_k = \frac{1/\text{WAPE}_k}{\sum (1/\text{WAPE}_j)}$。
  - **告警**：若最优腿仍差于 `BM_WAPE` 触发 FVA 失效警告；若平均预测偏差 `|biasMean| > 0.05` 触发系统偏差告警。
  - **置信区间**：回测点 `>= 6` 时取残差率 `comp/act - 1` 的经验 P10/P90 分位数，否则按正态 `m ± 1.2816 * σ`；最后回加计划 `plannedPromo` 增量，生成 `0.7× / 1.0× / 1.3×` 花费敏感性场景。
- **F6 报童模型 (Newsvendor)**：
  - 缺货单位损失 $C_u = gm + hid$；临界分位数 $CR = \frac{C_u}{C_u + co}$；标准正态分位点 $z = \Phi^{-1}(CR)$（Acklam 近似）；
  - 提前期 $L$ 个月预期需求 $d_L$；安全库存 $ss = \max(0, z \cdot \sigma \cdot (d_L / L) \cdot \sqrt{L})$；再订货点 $rop = d_L + ss$；建议补货量 $order = \max(0, rop - onhand)$。

#### 5.5 输出物
- 5 张 Chart.js 诊断与预测图 (`c_assemble`, `c_idx`, `c_funnel`, `c_sqp`, `c_main`)、分腿与集成预测表、报童补货清单，导出 `forecast-*.csv` 与 `monthly-assembly-*.csv`。

#### 5.6 数据持久化方式
- **无持久化**。

#### 5.7 隐含业务实体及关系
- `SkuForecastWorkspace` 1 — N `DailyBusinessMetric (with OOS/Promo flags)`
- `SkuForecastWorkspace` 1 — N `MonthlySQPSummary`
- `ForecastRun` 1 — 3 `ForecastLegResult (A/B/C)` + 1 `BacktestEvaluation` -> 1 `NewsvendorOrderRecommendation`

#### 5.8 可平台化复用的能力原子
1. **运营异常日历清洗器**（基于断货日历与促销日历自动剔除畸变并生成干净需求基线）。
2. **三腿滚动回测与 FVA 引擎**（用 WAPE 检验比朴素法是否有增量价值，防止过度拟合）。
3. **弹性回归器**（实证测量单品广告边际弹性 `b`，闭环喂给广告 ACOS 区间决策）。
4. **报童安全库存引擎**（将利润率、断货惩罚与滞销成本显式转化为 $CR$ 与 $ROP$）。

#### 5.9 作为孤立工具的局限
1. **单品单次运行**：全平台几十上百个 SKU 无法批量跑滚动预测，只能单个 SKU 逐月上传多份 SQP 和日报。
2. **库存割裂**：`onhand`（现有+在途）和 `lead`（交期）靠手工输入，未打通 ERP 采购单、海运/空运头程在途、FBA 可售与预留库存。

---

### 6. 关键词结构分析台 (`keyword_structure_lab/index.html`)

#### 6.1 定位与使用岗位
- **定位**：双周期对比级的关键词结构诊断、经验贝叶斯收缩估计与修饰词显微镜工作台。
- **使用岗位**：高级广告分析专员、亚马逊流量运营、类目词库架构师。

#### 6.2 功能清单（页签/面板）
- **M0 数据台与 `CONFIG` 词库配置**：导入当期/上期 Search Term Report、SQP 周报与月度 TACOS 序列；可视化编辑品牌词、竞品词、礼赠词、核心类目词根及 4 类属性词库。
- **M1 杜邦归因（瀑布图 + 词级分解 + 新老词换血）**：广告销售额环比对数归因拆解为曝光、CTR、CVR、AOV 四因素，定位贡献/拖累 Top 词及 Top-10 新增/消亡词 (`born`/`dead`)。
- **M2 SQP 双比率四象限**：绘制 $R_1 \times R_2$ 四象限散点，识别本品中位价 vs 大盘中位价价差。
- **M3 词组合结构与集中度**：计算 CR5/CR10/CR20、HHI 集中度、前 60 词洛伦兹曲线、类目/词级“花费份额 - 销售份额”错配表、冒泡四色效率散点图。
- **M4 经验贝叶斯收缩估计 + Wilson CI + 双护栏**：分意图类别计算先验参数 $(\mu, \nu)$、收缩 CVR、95% Wilson 置信区间，输出 6 档调价指令与伪星词/实锤低效词清单。
- **M5 TACOS 飞轮、季节性核查与品牌增量实验 SOP**：监控 TACOS 斜率与自然占比斜率是否构成“健康飞轮”或“广告依赖”，内嵌品牌词降价 50% 做 2 周增量对照实验的标准 SOP。
- **M6 修饰词显微镜**：剥离核心大词根与停用词，跨 9 个维度评估单个修饰词根的边际显著性（强/弱词根识别）。
- **`mx` 导出**：导出动作清单、词级明细与分类汇总 CSV。

#### 6.3 输入数据字段（导入报表的列名）
1. **当期 & 上期搜索词报告 (`STR_SPEC`)**：`term, imp, clicks, spend, sales, orders`（按搜索词跨活动/匹配类型聚合并过滤 `*` 通配汇总行与 `/^b0[a-z0-9]{8}$/` 或 `asin=` 的商品定位行）。
2. **SQP 周报 (`SQP_SPEC`)**：`q, vol, impT, impB, impSh, clkT, clkB, clkSh, purT, purB, purSh` + 可选 `pMed`（市场中位价）, `bpMed`（我方中位价）。
3. **月度 TACOS 粘贴 (`ta_tacos`)**：`period, totalSales, adSales, adSpend`。
4. **可配参数与词典 `CONFIG`**：`brandWords`（默认 `['kokodi']`）、`competitorWords`（8 个写字板竞品）、`giftWords`、`categoryRoots`、`audienceWords`、`occasionWords`、`themeWords`、`featureWords`、`targetACOS`(默认 `0.30`)、`minClicksMature`(默认 `30`)、`priorStrengthOverride`(`null`)。

#### 6.4 核心计算逻辑、公式、评分模型、权重、阈值、决策规则
- **意图分类优先级 `classifyTerm`**：`品牌词 > 竞品词 > 送礼场景 > 品类大词（去停用词后全部 token 均属于 categoryRoots） > 属性长尾（命中年龄正则或 aud/occ/theme） > 其他长尾`。
- **M1 对数均值杜邦分解**：
  - $\Delta \ln(\text{sales}) = \Delta \ln(\text{imp}) + \Delta \ln(\text{ctr}) + \Delta \ln(\text{cvr}) + \Delta \ln(\text{aov})$
  - 百分点按对数权重精准分摊：$\text{alloc}(k) = \frac{d[k]}{d_{\text{total}}} \cdot (e^{d_{\text{total}}} - 1) \times 100$。
  - **词级分解门槛**：需当期与上期均满足 `clicks >= 20 && orders >= 1 && sales > 0`。
- **M2 SQP 比率与价差**：
  - $R_1 = \text{clkSh}/\text{impSh}$，$R_2 = \text{purSh}/\text{clkSh}$，围绕 $(1, 1)$ 划为 `双高`、`点击强·转化弱`、`点击弱·转化强`、`双低`。
  - 价格错配率 `gap = (bpMed - pMed) / pMed`（`> 10%` 标红价格劣势）。
- **M3 集中度与错配**：
  - 赫芬达尔指数 $\text{HHI} = \sum (\text{share} \times 100)^2$（`> 2500` 判定高集中度风险）。
  - 错配度 `spendShare - salesShare`，提取 Top12 失血词（bleed）与现金牛词（cash）。
  - 气泡着色（`acos / targetACOS`）：`<= 0.7` 青绿、`0.7..1.3` 金黄、`1.3..2.2` 赭红、`> 2.2` 深红。
- **M4 DerSimonian-Laird 经验贝叶斯随机效应收缩**：
  - 按意图分类取 `clicks >= 5`（至少 4 个词）估算类目先验：
    - $Q = \sum \text{clicks}_i (p_i - \mu)^2$，$c = N - \frac{\sum \text{clicks}_i^2}{N}$
    - 类间方差 $\tau^2 = \max(0, \frac{Q - (K-1)\mu(1-\mu)}{c})$
    - 等效先验样本强度 $\nu = \text{clamp}(\frac{\mu(1-\mu)}{\tau^2} - 1, 10, 500)$（不足 4 词降级 `mu||0.02, nu=40`）
  - 收缩估计转化率：$\text{sCVR} = \frac{\text{orders} + \mu \cdot \nu}{\text{clicks} + \nu}$ + 95% Wilson 置信区间 `[wLo, wHi]`。
  - **六档决策指令 `actionFor`（设 $C = \text{minClicksMature}=30$, $A = \text{targetACOS}=0.30$）**：
    1. `clicks >= C && sCVR >= mu && acos <= A` -> `提价 10–15% 扩曝光` (`w: 5`)
    2. `clicks >= C && sCVR >= mu && acos > A` -> `转化好但买贵了：压 CPC / 查竞价环境` (`w: 4`)
    3. `clicks >= C && wHi < 0.6 * mu` -> `实锤低效：降价 50% 或精确否定` (`w: 5`)
    4. `clicks >= C && sCVR < 0.8 * mu && acos > 1.5 * A` -> `降价 30% 观察一周期` (`w: 3`)
    5. `clicks < C && spend >= A * 30 && orders === 0` -> `零单烧钱：进观察名单，超预算即否` (`w: 2`)
    6. 其他 -> `数据积累中：不动` (`w: 1`)
  - **双统计护栏**：
    - 护栏 A（伪星词）：`rawCVR >= 1.5 * mu && clicks < C && sCVR < 1.2 * mu`
    - 护栏 B（实锤低效词）：`clicks >= C && wHi < 0.6 * mu`
- **M5 飞轮诊断（`>= 4` 期）**：
  - 健康飞轮：`slope(tacos * 100) < -0.15 && slope(acos * 100) > -0.08`
  - 广告依赖：`!fly && avg(organic) < 0.4 && slope(organic * 100) <= 0.05`
  - 品牌增量实验 SOP：建议在 Q1–Q2 淡季将品牌词出价压降 `-50%` 持续 2 周检验真增量。
- **M6 修饰词显微镜**：9 维度（`年龄/规格/人群/礼赠/场景/主题/功能/品牌/竞品`），标记强修饰词（`clicks >= 20 && wLo > gcvr`）与弱修饰词（`clicks >= 40 && wHi < gcvr * 0.8`）。

#### 6.5 输出物
- 杜邦瀑布图、SQP 四象限图、洛伦兹与气泡图、TACOS 飞轮图；导出 `kw-actions-*.csv`、`kw-detail-*.csv`、`kw-class-summary-*.csv`（设计提示用户按月手工存档以积累 4 个季度先验）。

#### 6.6 数据持久化方式
- **无持久化**。

#### 6.7 隐含业务实体及关系
- `CategoryTaxonomyConfig（类目词库配置）` 1 — N `SearchTermPerformance`
- `SearchTermPerformance` N — 1 `KeywordIntentClass` (拥有派生 `EmpiricalBayesPrior (μ, ν)`)
- `SearchTermPerformance` 1 — N `ModifierToken`

#### 6.8 可平台化复用的能力原子
1. **双期对数均值杜邦归因引擎**（精确无残差的销售额变化拆解）。
2. **DerSimonian-Laird 经验贝叶斯收缩 + Wilson 区间引擎**（为 ERP 所有小样本关键词出价提供统计学防抖基座）。
3. **修饰词剥离显微镜**（自动把长尾搜索词拆解成可复用的商品属性/场景词根）。

#### 6.9 作为孤立工具的局限
1. **默认词库耦合“儿童液晶写字板”**：内置 `kokodi` 品牌与写字板竞品/词根，跨类目运营必须每次重新手工改 `CONFIG`。
2. **跨活动聚合丢失定位精度**：因按搜索词聚合全店数据且过滤 ASIN 词，无法直接定位到某条特定 Campaign / AdGroup 进行一键改价或下发否定词，也无法读取各季度历史归档自动算年化先验。

---

### 7. 搜索词分组台 (`keywordsgroup/index.html`)

#### 7.1 定位与使用岗位
- **定位**：单目的静态本地搜索词多标签分类打标机（将 Python 脚本 `classifier.py` 1:1 移植至浏览器端，专门服务儿童液晶画板品类，UI 注明沿用了早先 `LED Strip Lights` 的 L1/L2 框架）。
- **使用岗位**：初中级运营、词库整理专员、数据预处理人员。

#### 7.2 功能清单（页签/面板）
- **单页流**：文件上传（支持 `.xlsx/.xls/.csv`）、站点/类目名称标签输入、`关联产品并入配件` (`merge-accessory`) 开关、分类光谱分布条（Spectrum Bar）、三视图实时预览（`分类汇总`、`每词总览`、`明细长表`，预览上限 200 行）、四表 `.xlsx` 一键导出（内嵌 SheetJS）。

#### 7.3 输入数据字段（导入报表的列名）
- **必需词列（模糊正则匹配）**：`用户搜索词`、`搜索词|search term|customer search`、`关键词|keyword|query|term`。
- **可选投放指标列**：`clicks`（点击）、`spend`（花费）、`roas`（注意：若无 `sales` 列则按 `sales = spend * roas` 计算）、`orders`（订单）。
- **元数据输入**：`站点`、`类目名称`。

#### 7.4 核心计算逻辑、公式、评分模型、权重、阈值、决策规则
- **文本归一化**：转小写去噪，包含西班牙语词汇及常见拼写错别字校正（如 `okd -> old`、`tous -> toys`、`pizarra` 识别等）。
- **多标签三级架构 (`[[L1, L2, L3], ...]`)**：一个搜索词可同时命中多个标签，输出按 `L1_ORDER = {'核心词': 0, '限定词': 1, '品牌词': 2, '扩展词': 3, '未归类': 9}` 排序。
- **核心词判定 `isCore`**：命中 50+ `RE_CORE_PHRASE`（含西班牙语 `pizarra` 及通用化竞品名如 `boogie board`、`magna doodle`、`etch a sketch`）**或**命中分词组合逻辑（`RE_DRAW+RE_SURF`、`RE_LCDLED+(SURF|DRAW)`、`RE_MAGNETIC+(DRAW|BPTS)`、`RE_MAGIC+BPTSSDD`、`RE_DOODLE+CTX`）。
- **正则引擎阵列 `R`**：
  - `限定词`（5 个 L2）：`产品受众`（年龄/月份/西语人群）、`产品属性`（尺寸/颜色，利用负向先行断言区分 `coloring book` 等误匹配）、`产品特点`（15 个 L3 含价格敏度）、`使用场景`（4 个 L3）、`产品主题`（5 个 L3 含 `2024/2025/prime day` 等大促热点）。
  - `品牌词`（2 个 L2）：`自有品牌`（硬编码 `KOKODI`）、`竞品品牌`（约 95 个 `BRANDS` 词条，覆盖直接写字板竞品及 LEGO/Bluey/Disney 等邻近玩具/IP 品牌）。
  - `扩展词`（2 个 L2）：`配件`、`关联产品`（5 个 L3；勾选 `merge-accessory` 后强制将 `扩展词/关联产品` 重写为 `扩展词/配件`）。
  - 未命中任何规则的词统一归入 `未归类 / 其他`。

#### 7.5 输出物
- 分类光谱图与 4-Sheet Excel 导出：`分类明细(长表)`、`每词分类总览`、`分类汇总`、`分类字典说明`。

#### 7.6 数据持久化方式
- **无持久化**。所有字典规则完全硬编码在 JS 代码内。

#### 7.7 隐含业务实体及关系
- `TaxonomyDictionary (L1->L2->L3)` 1 — N `RegexRule`
- `SearchTerm` M — N `TaxonomyTag`（多对多关系，即长表展开基础）

#### 7.8 可平台化复用的能力原子
1. **“多标签正交拆词 -> 一词多标签长表 + 每词总览宽表”输出模型**（比单纯互斥优先级分类更适合构建多维词根透视）。
2. **行业黑话与拼写纠错归一化管道**（西语映射、拼错还原、否定先行断言消歧）。

#### 7.9 作为孤立工具的局限
1. **单品类严重硬编码**：仅能用于儿童画板，切换玩具手机或家居灯带必须改源码重发，违背多店铺多类目 ERP 原则。
2. **仅打标不决策**：缺少与转化率/ACOS/竞价建议/否定词生成的后续连接。


## 一、逐工具深度解析（Tools 8–14）

---

### 8. 广告原理/机制/策略/实操知识图谱 (`advertising/index.html`)

#### 8.1 定位与使用岗位
- **定位**：34 讲亚马逊广告课程的系统化结构知识图谱与方法论总纲（含可下载原讲义附件）。
- **使用岗位**：全员培训、广告优化师、运营团队负责人。

#### 8.2 功能清单（页签/面板）
- **四大部分内容流 + 双基石 + 五条结语（Coda）**：
  - Part 1 原理 (1.1–1.6)、Part 2 机制 (2.1–2.7)、Part 3 策略 (3.1–3.4)、Part 4 实操 (4.1–4.13)
  - 基石模块 F.1（独立同分布 `i.i.d.` 与大数定律 LLN）& F.2（归因机制）
  - 可靠性标签体系（`原理` / `机制` / `经验` 徽章）与内嵌 SVG 结构示意图。
- **附件链接**（通过总入口挂载）：`./advertising/广告DOC合集_00-34.docx`、`./advertising/广告PPT合集_00-34.pptx`。

#### 8.3 输入数据字段
- 纯静态知识文档站点，无用户数据导入表单。

#### 8.4 核心计算逻辑、公式、评分模型、权重、阈值、决策规则
- 文本形态定义后续实验台 (`ad_logic_lab`) 落地的核心规则，关键组织级/绩效管理原则位于 **§4.13**：
  1. **预算与部门解耦**：品牌广告归市场部（向 CEO 汇报），效果广告归销售部。
  2. **统一 `CPS` 度量衡**：将降价、Coupon、Deal 与 PPC 统一折算为单次成交成本 `CPS` 进行跨促销方式比价。
  3. **自然/广告 KPI 解耦**：严禁混合考核；区分解耦后的自然单增长与付费效果广告回报。
  4. **双目标管理**：区分 `space goal`（空间/基准目标）与 `stretch goal`（冲刺目标），明确区分“预算优先型”与“CPS 优先型”管理模式。

#### 8.5 输出物
- 结构化知识读物、SVG 教学图示与 DOCX/PPTX 课程原件下载。

#### 8.6 数据持久化方式
- **无持久化**。

#### 8.7 隐含业务实体及关系
- `KnowledgeTopic` 1 — N `CausalProposition`（按 `原理 / 机制 / 经验` 三级可靠性分级）
- 隐含绩效管理组织关系：`MarketDept (Brand Ads)` vs `SalesDept (Performance Ads)`

#### 8.8 可平台化复用的能力原子
1. **帮助中心与方法论内嵌体系**：将 ERP 内关键指标（如 `CPS`、`space goal`、`i.i.d.` 窗口限制）直接链接至平台内置知识库弹窗。
2. **绩效考核口径规范**：自然/广告解耦、降价与 PPC 统一用 `CPS` 横向比较的治理规则。

#### 8.9 作为孤立工具的局限
- 与业务系统完全脱节，所有原则需人工记忆并转去业务表格执行，缺少系统级刚性护栏。

---

### 9. 广告投放逻辑实验台 (`ad_logic_lab/index.html`)

#### 9.1 定位与使用岗位
- **定位**：将 34 讲广告课程规则工具化的交互式因果管道实验台（沙盒 + 单活动/关键词因果诊断）。
- **使用岗位**：广告优化师、初中级运营实操复盘、投放合规自检。

#### 9.2 功能清单（页签/面板）
- **顶部粘性因果管道导航条 (`M0 -> M7`)**：
  - **M0 参数设定**：录入单品单位经济基础盘。
  - **M1 财务平衡（等价换算）**：实时 SVG 利润瀑布图 + 降价/CPC 等价换算滑块 + 3 行“周转率×毛利率”手工情景表。
  - **M2 目标出价**：`bid = CPS * CVR` 区间带 + ±30% 调价护栏检查器 + 广告活动竞价策略合规自检。
  - **M3 GSP 竞价场模拟器**：6 位竞价者广义二价（GSP）拍卖沙盒，支持 `+20% myBid` 与 `+30% 全场对手提价` 对照实验。
  - **M4 结构规划器**：广泛匹配（Broad）与精准匹配（Exact）去重否定词生成器与活动词数容量诊断。
  - **M5 否定词训练场**：9 道情景判断测验题（Quiz）。
  - **M6 大数定律（LLN）沙盘 + AB 显著性检验 + i.i.d. 自查**：交互式随机模拟、两比例 z 检验计算器、3 项独立同分布自检开关。
  - **M7 优化诊断台**：7 步严密防水瀑布式诊断引擎。

#### 9.3 输入数据字段（导入报表的列名）
- **M0 财务表单**：`inP`（售价 默认 19.99）、`inC`（成本 默认 4.70）、`inF`（FBA 费 默认 5.20）、`inCom`（佣金 默认 15%）、`inPi`（目标单件净利 默认 1.50）、`inCvr`（默认 10%）。
- **M2–M4 模拟覆盖参数**：`bidCps`, `bidCvr`, `stepCur`, `stepNew`, `ctlSel`, `opPlace`（广告位加价）, `opStrat`（动态竞价策略）, `myCtr`, `myBid`, `kwBroad`, `kwExact`, `tcvr`, `ck1..3`。
- **M7 诊断输入**：`dgClicks`, `dgOrders`, `dgSpend`, `dgBid`, `dgDays`, `dgWin`（数据窗口天数），以及 5 个异常状态勾选框：`dg3d`（含最近 3 天归因未落定数据）、`dgPrice`（期内调过价）、`dgBudget`（超预算受限）、`dgHoliday`（跨大促节日）、`dgGoal`（变更过投放目标）。

#### 9.4 核心计算逻辑、公式、评分模型、权重、阈值、决策规则
- **M0 财务核心**：`gross = P - P * com - F - C`；盈亏平衡成本 `be = gross`；目标可支出费用 `tgt = max(0, gross - pi)`。
- **M1 降价等价公式**：降价折扣面额对毛利等价于广告费支出：`cutFace = x / (1 - com)`。
- **M2 出价与护栏**：
  - 基础出价：`bid = CPS * CVR`（附带 ±30% CVR 不确定性波动带）。
  - **调幅护栏**：`|(stepNew - stepCur) / stepCur| <= 30%`；超幅强制建议夹逼至 `[cur * 0.7, cur * 1.3]`。
  - **活动配置校验**：`仅降低 (Down only)` + `0% 广告位加价` 判绿；`提高和降低 (Up and down)` 标红高风险警告。
- **M3 6 人 GSP 仿真**：
  - `ECPM = CTR% * bid * 10`；按 ECPM 降序排名；实际扣费 `cpc = min(bid, max(0.10, nextECPM / (ctr * 10)))`。验证二价诚实出价均衡特性。
- **M4 否定隔离器与词容量门槛**：
  - 自动按简单复数规则（`s/es/ies`）生成并去重 Broad/Exact 间的隔离否定词；
  - 词量诊断：单个活动 `< 30` 个词（数据过薄）、`30–200` 个词（理想区间）、`> 200` 个词（预算过度稀释）。
- **M6 统计检验**：
  - 样本量阈值：大数定律最小有效样本 `n >= 100` 点击，输出 `±2σ` 置信漏斗；
  - 两比例 AB 显著性：$|z| \ge 1.96$（95% 置信度）；
  - 3 项 i.i.d. 前提：未改售价、未做促销、已剔除最近 3 天归因延迟窗。
- **M7 七步瀑布诊断决策树（严格阻断顺序）**：
  1. 未勾选剔除近 3 天 / 非 i.i.d.（改价或促销）-> **阻断**：提示先洗净观察窗；
  2. 存在异常模式（`dgBudget` 超预算 / `dgHoliday` 节日 / `dgGoal` 目标变更）-> **阻断**：标明非稳态；
  3. 样本量 `dgClicks < 100` -> **阻断不动**；若 `dgOrders === 0`，用 **三分法上限（Rule of Three）** `ub = min(1, 3 / dgClicks)` 检验真实 CVR 上界是否仍可能达到目标转化率；
  4. 调优节奏 `dgDays < 30` -> **阻断**：提示严守 30 天最小观察周期；
  5. 财务判决：计算实际 `cps`，对比 `cps <= tgt`（健康达标）、`cps <= be`（微利保本区）、`cps > be`（亏损超支）；
  6. 建议出价：`ideal = tgt * cvr`，强制夹逼在现出价的 **`±30%`** 区间内；
  7. **产品力熔断告警**：当 `dgClicks >= 150 && cvr < S.cvr * 0.6` 时，判为非广告问题，直接亮起产品/Listing 转化告警。

#### 9.5 输出物
- 实时利润瀑布 SVG 图、LLN 收敛漏斗图、一键复制否定词列表、单组诊断结论书。

#### 9.6 数据持久化方式
- **无持久化**。

#### 9.7 隐含业务实体及关系
- `SkuFinancialBaseline` 1 — N `AdCampaignConfigCheck`
- `AdGroupPerformanceSnapshot (clicks, orders, spend, windowDays, iidFlags)` -> `DiagnosticDecision`

#### 9.8 可平台化复用的能力原子
1. **调价护栏与异常状态阻断引擎**：把“近 3 天归因未落定、改价促销混入、点击 `< 100`、周期 `< 30` 天、调幅 `> 30%`”封装成 ERP 自动出价规则引擎（Auto-Bidding）的前置**安全熔断器（Circuit Breaker）**！
2. **三分法零单检测 (`3/n`)**：比拍脑袋“花满 $10 或点满 20 下无单就否定”更科学的零单评估原子。
3. **活动结构健康度巡检**：自动扫描 ERP 同步来的广告活动配置，标记高危 `提高和降低 + 高百分比加价` 组合与超 200 词膨胀组。

#### 9.9 作为孤立工具的局限
1. **手工单条诊断**：一次只能手填 1 个活动/关键词的 6 个数字，无法针对几万条搜索词跑批量瀑布检验。
2. **与批处理引擎存在规则冲突**：本工具主张 `n >= 100`、`30天`、严格 `±30%`，而《万级关键词批处理引擎》则允许 `orders >= 5`、`clicks` 无硬性 100 下限且使用 `0.45x..1.35x` 调价幅；平台化时必须由运营主管决定默认参数策略。

---

### 10. 推广底层逻辑全景图 (`Amazon_PPC_Deep_Structure_Atlas/index.html`)

#### 10.1 定位与使用岗位
- **定位**：交互式二维结构知识图谱（提炼自 Soju 2024-08 版 276 页亚马逊 PPC 深度课程）。
- **使用岗位**：资深广告投手、广告架构师、进阶培训。

#### 10.2 功能清单（页签/面板）
- **3 × 3 二维矩阵视图（共 27 个交互节点）** + 右侧详情抽屉 + 底部 6 大核心风险区 (`R1–R6`)：
  - **纵轴（可靠性层级）**：`恒等式 (Always true)`、`模型 (Falsifiable)`、`经验常数 (Calibrate)`。
  - **横轴（广告调控杆）**：`出价杆 (bid)`、`跨杆 (crs)`、`结构杆 (str)`。
  - **每个节点包含**：数学公式、底层机制、**数据验证方法 (`数据验证 ★`)** 与常见误区风险。

#### 10.3 输入数据字段
- 无用户业务数据导入，仅鼠标点击交互展开节点详情。

#### 10.4 核心计算逻辑、公式、评分模型、权重、阈值、决策规则
- 沉淀了若干尚未写入其他独立工具、但极有平台化价值的实操模型定义：
  1. **三竞价三角诊断**：对比“空账户默认建议竞价” vs “当前账户建议竞价” vs “实际出价”三者三角偏差，诊断账户权重和自然排位溢价。
  2. **`a/b/c/d` 竞价分级模型**：按 **`PP : (TOS + ROS)`** 流量占比划分广告组行为（`> 15` 偏向商品页面 PP；`5–15` 均衡；不稳定；TOS 顶部主导）。
  3. **词根四级分层**：上位词 -> 一级大词 -> 二级修饰词 -> 三级长尾精准词。
  4. **多变体长板理论**：多变体广告集中预算喂养转化率/评分最强的长板子体，再带动变体族整体权重。
  5. **竞品表现得分阶梯**：`10 / 8 / 6 / 4` 四档对标打分模型。
  6. **广告增量三判据**：明确区分 `ACOS < 毛利 = 盈利型增量` vs `ACOS < 目标 ACOAS = 纯利型（战略放量）增量`。

#### 10.5 输出物
- 交互式公式、验证指南与风险卡片。

#### 10.6 数据持久化方式
- **无持久化**。

#### 10.7 隐含业务实体及关系
- `AdvertisingTheoryNode (ReliabilityLayer × LeverAxis)` 1 — N `ValidationProtocol` / `OperationalRisk (R1-R6)`。

#### 10.8 可平台化复用的能力原子
- **PP / TOS / ROS 广告位结构分析模型**：ERP 接入亚马逊 Placement Report 后，可自动计算每条活动的 `PP:(TOS+ROS)` 比值并打上 `a/b/c/d` 竞价分级标签。
- **多变体长板识别器**：在变体管理模块自动标出父体下的流量收割长板子 ASIN。

#### 10.9 作为孤立工具的局限
- 仅为只读理论图谱，其中的 `PP:(TOS+ROS)` 分级和竞品 `10/8/6/4` 评分目前没有对应的数据计算工具落地。

---

### 11. 计算广告全景图 (`computational_advertising_atlas/index.html`)

#### 11.1 定位与使用岗位
- **定位**：基于刘鹏、王超《计算广告》（第 3 版，2022）的形式化理论重构全景图，作为整套工具体系最底层的算法公理底座。
- **使用岗位**：算法工程师、ERP 广告引擎产品经理（PM）、高阶运营架构师。

#### 11.2 功能清单（页签/面板）
- **5 大演进带（Band 0–4）× 3 大维度轴（`μ 媒体侧` / `跨` / `ν 广告主侧`），共 31 个交互节点**。

#### 11.3 输入数据字段
- 纯静态交互式知识图谱，无业务数据输入。

#### 11.4 核心计算逻辑、公式、评分模型、权重、阈值、决策规则
- 围绕核心商业化等式 **`eCPM = μ · ν = μ · c · t`** 展开形式化推导，建立整个广告系统设计必须回答的“三大元问题”理论骨架：
  1. **谁估计**（媒体侧 `μ` 如 CTR 预估 vs 广告主侧 `ν` 如 CVR/客单/利润估计——映射亚马逊卖家端必须由卖家自己用贝叶斯收缩估算 `CVR`）；
  2. **怎样说真话**（GSP 拍卖激励相容与竞价策略选择）；
  3. **怎样估准**（样本方差、时间衰减、特征交叉与增量归因）。

#### 11.5 输出物
- 节点细节抽屉与体系框架图。

#### 11.6 数据持久化方式
- **无持久化**。

#### 11.7 隐含业务实体及关系
- 映射了媒体平台（Amazon Ads Engine）与广告主系统（Seller ERP）在估计职责上的系统边界。

#### 11.8 可平台化复用的能力原子
- 为统一平台提供 **eCPM 与出价引擎产品设计的领域词汇表和边界规范**（哪些参数向亚马逊平台取数，哪些估计必须在卖家端私有闭环完成）。

#### 11.9 作为孤立工具的局限
- 纯概念与数学推导图谱，不直接产生任何业务操作记录。

---

### 12. 销售明细透视台 v1 (`Amazon_Tools/sales/index.html`)

> **版本演化说明**：经逐行比对，此文件是目录 B `sales-detail-pivot-dashboard/index.html`（v3）的**早期版本（v1）**，二者共用 `PivotCore` 与 IndexedDB 库名 `kokodi_sales_pivot`，v3 对 v1 形成严格超集升级。

#### 12.1 定位与使用岗位
- **定位**：多批次《销售明细》本地透视与产品/负责人经营毛利分析台（v1）。
- **使用岗位**：财务核算专员、运营主管、部门负责人。

#### 12.2 功能清单（页签/面板）
- 共 **4 个页签**：`透视分析`（切片筛选 + KPI + SVG 双轴图 + 4 级折叠透视表 + Excel/CSV 导出）、`数据导入`（上传/粘贴导入与格式示例）、`批次管理`（多批次合并与按批次删除）、`明细浏览`（原始行平铺检索分页）。

#### 12.3 输入数据字段（导入报表的列名）
- 支持 **42 列标准《销售明细》**（12 个维度列 `DIM_COLS` + 30 个数值列 `NUM_COLS`，具体列名与下述 Tool 13 完全一致，其中 8 列为必需列 `REQUIRED`）。

#### 12.4 核心计算逻辑、公式、评分模型、权重、阈值、决策规则
- **行唯一主键**：`rowKey = fnv1a(国家, 店铺, ds, de, MSKU, SKU, ASIN, 品名)`（解决多文件重复导入去重/覆盖问题）。
- **日期区间归属**：若日期为 `YYYY-MM-DD~YYYY-MM-DD` / `至` / `到` 区间，按起始日 `ds` 归属到自然月。
- **透视指标（共 8 个输出列）**：均为**先汇总后相除（Ratio of Sums）**，保留财务导出的费用负号：
  - `TotalUnits`（销量合计）、`TotalSales`（销售额合计）、`TotalGross`（毛利合计）、`Margin`（毛利率 = `毛利 / 销售额`）、`Ad Rate`（广告费率 = `广告费 / 销售额`）、`Promotion`（促销折扣率 = `促销折扣 / 销售额`）、`Marketing`（推广费率 = `推广费 / 销售额`）、`Warehouse`（仓储合计率 = `(月仓储+长期仓储+FBA销毁费+FBA移除费+其他仓储费) / 销售额`）。
  - *(注：v1 尚未包含 v3 新增的 `Purchase 采购占比` 和 `First-leg 头程占比` 两列，也无 `目标对比` 与 `ASIN 趋势` 模块。)*

#### 12.5 输出物
- 4 级折叠透视表（`父品名汇总 -> Year -> Month -> DateColumn`）、Excel(`.xlsx`)/CSV 导出、JSON 全库备份恢复。

#### 12.6 数据持久化方式
- 浏览器 **IndexedDB**：数据库 `kokodi_sales_pivot`，版本 **v1**，包含 2 个 Object Store：`rows`、`batches`。

#### 12.7 隐含业务实体及关系
- `ImportBatch` 1 — N `SalesDetailRow`
- `SalesDetailRow` 隐含关联：`Country × Shop × Dept × Owner(Listing负责人) × Category × ParentProduct(父品名汇总) × ASIN/MSKU/SKU`。

#### 12.8 可平台化复用的能力原子
- **42 列业财一体销售明细标准化清洗模板**与基于 `FNV-1a` 的幂等导入去重引擎（已在 v3 继承扩展）。

#### 12.9 作为孤立工具的局限
- 已被目录 B 的 v3 全面覆盖替代；缺乏目标值对比与流量过程归因；数据孤立于单个用户的本地浏览器 IndexedDB 内。

---

### 13. 销售明细透视台 · 月度提成核算 v3 (`eComm/sales-detail-pivot-dashboard/index.html`)

#### 13.1 定位与使用岗位
- **定位**：融合“财务销售明细透视 + 年度规划目标达成对账 + 领星 ASIN 日度流量转化趋势”的三源业财经营分析工作台（在 Tool 12 v1 基础上重大升级）。
- **使用岗位**：运营财务核算、运营团队负责人/组长、绩效专员（HR/BP）、亚马逊运营人员。

#### 13.2 功能清单（页签/面板）
共 **6 个页签**：
1. **`透视分析` (`PivotCore`)**：多选切片筛选器（`国家`、`店铺`、`Listing 负责人`、`部门`、`分类`、`年份`、`月份`）、粒度切换（`年`/`月`/`日`）、4 张 KPI 卡（`销量合计`、`销售额合计`、`毛利合计`、`毛利率`）、SVG 双轴月度柱线图（销售额柱+毛利折线）、4 级折叠透视表、Excel/CSV 导出。
2. **`目标对比` (`CMP-CORE`)**：将《销售明细》实绩与《年度目标规划》按月/年自动对齐，提供三种对比视角（`按负责人`、`按产品`、`负责人×产品`），高亮达成率与毛利差额，导出对账 CSV。
3. **`ASIN 趋势` (`PERF-CORE`)**：导入领星 ERP《产品表现（ASIN 日报）》，按 `日/周/月` 聚合计算核心转化/广告漏斗，带环比（MoM）及日级周同比（WoW）徽章、3 张双轴趋势 SVG 图、Top 100 排行与 CSV 导出。
4. **`数据导入`**：三大数据源独立拖拽区 + 粘贴导入 + 一键载入 Demo 示例。
5. **`批次管理`**：支持按三套数据源分别查看导入历史、单批次删除或全库清空。
6. **`明细浏览`**：原始行平铺检索（50 行/页分页）。

#### 13.3 输入数据字段（导入报表的列名）
1. **数据源一：《销售明细》（42 列：`DIM_COLS` 12 + `NUM_COLS` 30）**：
   - `DIM_COLS`：`国家`, `日期`, `MSKU`, `ASIN`, `父ASIN`, `店铺`, `品名`, `SKU`, `父品名汇总`, `Listing负责人`, `部门`, `分类`
   - `NUM_COLS`：`销量`, `补（换）货量`, `多渠道销量`, `销售额`, `买家运费`, `促销折扣`, `退款金额`, `退款量`, `其它收入`, `FBA库存赔偿`, `平台费`, `FBA发货费`, `其他订单费用`, `月仓储`, `长期仓储`, `FBA销毁费`, `FBA移除费`, `其他仓储费`, `广告费`, `推广费`, `FBA国际物流运费`, `调整费`, `平台其他费`, `入库配置费`, `采购单价`, `采购成本`, `头程单价`, `头程成本`, `站外测评`, `毛利`
   - **必填校验 `REQUIRED`（8 列）**：`国家`, `日期`, `店铺`, `父品名汇总`, `Listing负责人`, `销量`, `销售额`, `毛利`
   - **表头容错归一化**：去空格/换行、全角括号转半角、大小写统一，映射别名（`其他收入`、`listing负责人`、`负责人`）与前缀匹配（`FBA发货费`、`入库配置费`、`月仓储`、`长期仓储`、`平台费`）。
2. **数据源二：《年度目标规划》（`planHeaderResolve`）**：
   - `月份`（兼容 `YYYYMM` / `YYYY-MM` / `YYYY年M月`）、`国家`、`父ASIN`、`父体名称`/`父品名汇总`、`负责人`、`销量`（兼容带年份前缀列名）、`销售额RMB`、`毛利额RMB`、`广告费金额RMB`（导入时取 `Math.abs` 绝对值）。
   - **必填校验**：`月份`, `负责人`, `销售额`。
3. **数据源三：领星 ERP《产品表现（ASIN 日报）》**：
   - 16 列：`日期`, `ASIN`, `父ASIN`, `店铺`, `国家`, `品名`, `Sessions-Total`, `PV-Total`, `订单量`, `销量`, `销售额`, `展示`, `点击`, `广告花费`, `广告销售额`, `广告订单量`（自动剔除 `ASIN === '-'` 的汇总/异常行）。

#### 13.4 核心计算逻辑、公式、评分模型、权重、阈值、决策规则
- **透视指标（扩展至 10 项输出指标，全部采用先聚合后相除）**：
  - 在 v1 的 8 列（`TotalUnits`, `TotalSales`, `TotalGross`, `Margin`, `Ad Rate`, `Promotion`, `Marketing`, `Warehouse`）基础上，v3 新增 2 个正值占比列：`Purchase`（`采购成本 / 销售额`）与 `First-leg`（`头程成本 / 销售额`）。
- **目标对比匹配与口径 (`CMP-CORE`)**：
  - 规划去重键：相同 `(ym, owner, country, pasin, pname)` 自动累加合并；支持多版规划作为独立 `planBatches` 并存对比。
  - **跨表关联规则**：
    - 负责人精确字符串等值匹配：`规划.负责人 === 明细.Listing负责人`；
    - 产品关联优先级：优先按 `父ASIN` 精确匹配（`'a:' + pasin`），未命中或无父 ASIN 时退化匹配 `父体名称 / 父品名汇总`（`'pn:'` / `'dn:'`）；
    - 自动限定只统计 `plan.year` 对应年份，可选国家筛选；双端默认均以 **RMB（人民币）** 计价。
  - **核心绩效指标**：
    - `达成率 = 实际 ÷ 目标`（红绿阈值：`< 70%` 标红 `.lo`，`>= 100%` 标绿 `.hi`）；
    - `毛利差额 = 实际毛利 − 目标毛利`（专门妥善处理目标毛利为负数的情形，只要 `act >= tgt` 即判为优于目标）；
    - `目标/实际广告占比 = |广告费| ÷ 销售额`；
    - 异常状态标牌：实际有数但无目标标为 **`未规划 (noplan)`**，有目标但无实际销售标为 **`仅目标 (planonly)`**。
- **⚠️ 关键发现（标题与实现的严重功能缺口）**：
  - 尽管工具网页标题为 **“销售明细透视台 · 月度提成核算”**，但经全量源码与关键词检索验证，工具内**完全不包含**任何提成比例（`%`）、阶梯提成表（`阶梯`）、系数加权（`系数`）、绩效奖金公式、毛利率兜底熔断门槛或主副运营/团队分成逻辑！它目前仅停留在“统一口径汇总实绩 + 目标达成率与毛利差额核算”阶段，距离真正产出“月度应发提成金额”还差最后一步薪酬计算引擎。
- **ASIN 趋势引擎 (`PERF-CORE`)**：
  - 唯一去重键：`fnv1a(ds, asin, shop)`；
  - 周期聚合：`day` / `week`（强制周一作为每周起始日）/ `month`；
  - 六大漏斗率（严格先求和后相除）：`CVR = ord / sess`、`CTR = clk / imp`、`adCVR = adord / clk`、`ACOS = spend / adsales`、`CPC = spend / clk`、`TACOS = spend / sales`；
  - **1–2 天流量滞后自适应锚定**：自动定位最新一个满足 `sess > 0` 的日期/周期作为“当前对比基准期”（防止亚马逊延迟未出 Sessions 导致环比断崖误报）；
  - 变化计算：同口径环比（MoM）及日度模式下的周同比（WoW，显示 `%` 与百分点 `pp`）；
  - 未筛选多选框时表格默认限显流量 Top 100 ASIN；国家筛选默认聚焦流量第一大站点。

#### 13.5 输出物
- 透视多维表格、目标达成对账表、ASIN 漏斗趋势图 (`Sessions×CVR`、`Clicks×CTR`、`Spend×ACOS`)，分别支持 `.xlsx` / `.csv` 导出及全量 JSON 快照文件（`version: 3, app: 'sales-pivot'`）。

#### 13.6 数据持久化方式
- 浏览器 **IndexedDB**：数据库 `kokodi_sales_pivot`，升级至 **v3**，拥有 **6 个 Object Store**：`rows`、`batches`、`plans`、`planBatches`、`perf`、`perfBatches`；支持完整 JSON 备份与跨机导入恢复。

#### 13.7 隐含业务实体及关系
- `SalesImportBatch` 1 — N `MonthlySkuSettlementRow (42列业财行)`
- `AnnualPlanVersion (planBatches)` 1 — N `MonthlyOwnerProductTarget`
- `LingxingPerfBatch` 1 — N `DailyAsinTrafficAdMetric`
- 三源汇交于核心隐含主实体：`Shop × Country × ParentASIN/ParentName × Owner(Listing负责人) × YearMonth`。

#### 13.8 可平台化复用的能力原子
1. **财务-运营-规划三源融合数据模型**：这是整套 14 个工具里最接近公司级 ERP 财务底座的雏形，明确了销售明细、预算目标与领星日度 ASIN 表现三大事实表的 Schema 与主键。
2. **负目标毛利兼容的差额算法**与 **Sessions > 0 防滞后锚定器**。
3. **FNV-1a 幂等批次台账管理**（支持错传文件按批次安全回滚）。

#### 13.9 作为孤立工具的局限
1. **“月度提成核算”名不副实（缺最关键最后一公里）**：没有提成阶梯系数引擎、没有跨月滚动扣减（如退货率超标倒扣/滞销库龄扣分/广告费超标惩罚）、没有主管/组长/专员协同分配比例、也没有离职/交接日期按天拆分机制。
2. **脆弱的字符串关联与币种黑盒**：依赖手工表格里的 `Listing负责人` 汉字完全一致以及 `父ASIN` 不可缺失；如果某条记录无 `父ASIN`，只能靠容易拼写不一致的 `父体名称 / 父品名汇总` 兜底；且默认所有明细与规划均已折算成 RMB。
3. **本地 IndexedDB 容量与协作孤岛**：财务与 HR 必须在个人电脑上传几十 MB 明细并互传 JSON 备份文件才能对账。

---

### 14. 万级关键词广告策略批处理引擎 (`toys-keyword-batch-engine/index.html` + `assets/app.js`)

#### 14.1 定位与使用岗位
- **定位**：针对美国站玩具类目（基于真实 48,714 全店订单 / 15,976 广告订单 / 28,000+ 长尾词 / TOP10 占 17.81% / TOP20 占 22.12% / Q4 7 倍放量经验数据抽象）设计的 **$O(N \cdot L)$ 批处理规则引擎 + 广告结构分舱沙盘 + Amazon Bulk 批量上传文件生成器**。
- **使用岗位**：高级广告运营经理、玩具类目广告操盘手、词库/广告架构专员。

#### 14.2 功能清单（页签/面板）
共 **7 个核心视图**（页签 `0..5` + 独立 4 列桑基图沙盘）：
- **`0. 初始化与导入批次台账`**：工作区初始化向导（`clean` / `demo_phone` / `config_only`），SKU/品牌/Target ACOS/Target CPA/否定预设/季节状态配置；多批次文件导入（支持 `isolate` 默认隔离归档旧批 / `merge` 合并 / `replace_all` 覆写）；台账操作（`Solo` 单批独览、`封存/启用`、`删除`）；**跨批次词表 Diff 对比分析器**（`newEntrants` 新涌入词、`surgingTerms` 放量词、`degradedTerms` 恶化词）；JSON 工作区快照导出与恢复。
- **`1. 批处理投放与匹配工作台`**：单次 $O(N \cdot L)$ 扫描全量词表；6 张聚合 KPI 卡；2 张 Chart.js 图表（6 个目标分桶的 Spend vs Sales 柱图；Top-60 关键词 CVR vs CPA 气泡图）；切换 `dedupTerms`（去重聚合词）与 `processedRaw`（原始活动行）视图；按动作/意图/搜索筛选与排序；50 行/页分页及弹窗查看单条决策推演推理链。
- **`桑基图词根匹配与建组沙盘`**：交互式 4 列 SVG 桑基图（`① Seed Root 种子词根 -> ② Match Type 匹配方式 (EXACT / PHRASE / BROAD / PRODUCT_AUTO，支持亚马逊语法模拟或历史真实分布) -> ③ Matched Terms 命中的具体搜索词 (Top 12/20/32 + 折叠尾部) -> ④ Target Ad Group 目标分舱广告组`）；跨词根抢流诊断（`查交叉抢流`）；点击节点 BFS 高亮子图链路；分舱组卡片（含一键复制投放词表与组内隔离否定词 Checklist）；独立导出桑基图建组 `.xlsx`。
- **`2. 词根 N-Gram 与分舱架构`**：1-Gram 与 2-Gram 词干聚合诊断（如 `phones -> phone`，自动去停用词）+ **6 大标准广告活动分舱蓝图（`C1`–`C6`）**：
  - `C1` 品牌防御精准、`C2` 核心大词与黄金适龄精准、`C3` 黄金年龄与属性受控词组、`C4` 边缘年龄/泛词独立控价、`C5` 旺季礼物与限定宽泛脉冲、`C6` 高转关联 ASIN 商品定位。
- **`3. 前置与绩效三层否定词库`**：
  - 第一层（Pre-emptive 前置词组否定）：分 4 类词库（`real_phone` 16 词、`parts_acc` 8 词、`low_val` 8 词、`wrong_age` 10 词），提供 3 套预设（`toy_phone` / `general_toys` / `empty`），支持交互增删改复制；
  - 第二层（N-Gram 词根连坐否定 + 毕业词隔离）；
  - 第三层（单条绩效止损：`Negative Exact` / `Negative Product`）。
- **`4. 旺季流量曲线与 ABA 三拐点`**：内置美国玩具 29 周真实季节基准曲线（指数 `82 -> 黑五峰值 347 -> 332 -> 129 -> 92`）、4 季模式切换器、**ABA 周排名三拐点自动检测器**（支持上传 ABA 周报并导出标准 CSV 模板）。
- **`5. 底层算法与 Python 源码`**：展示引擎复杂度说明，并内嵌一份完整的独立可运行 **Python 3 CLI 源码**（操作 `workspace_profile.json` + `ads_batches_ledger.sqlite`，提供 `init` / `ingest` / `list-batches` 命令，支持一键复制或下载 `.py`）。

#### 14.3 输入数据字段（导入报表的列名）
- **搜索词/广告报告自适应列名映射 (`mapRowColumns`)**：
  `searchTerm`, `sourceMatch`, `bid`, `adType`, `clicks`, `ctr`, `cpc`, `spend`, `orders`, `cvr`, `cpa`, `units`, `sales`。
  - *智能补全*：当文件缺失 `clicks` 时，自动通过 `spend / cpc` 或 `orders / cvr` 反向推算点击量。
- **ABA 周排名导入（Tab 4）**：含词与多周搜索频率排名序列，用于三拐点探测。

#### 14.4 核心计算逻辑、公式、评分模型、权重、阈值、决策规则
- **核心默认配置**：`targetAcos: 22.0%`, `targetCpa: $6.80`, `exactMinOrders: 5`, `zeroOrderSpend: $14.0`, `rootNegSpend: $25.0`, `bidCapRatio: 1.35`。
- **四大季节模式参数缩放器 `SEASON_MODES`**：
  - `off`（淡季）：`acos×1.0, cpa×1.0, bid×0.95, allowBroad: false, allowGiftBoost: false`
  - `ramp`（爬坡）：`acos×1.12, cpa×1.12, bid×1.15, allowBroad: false, allowGiftBoost: true`
  - `peak`（黑五网一高峰）：`acos×1.25, cpa×1.25, bid×1.25, allowBroad: true, allowGiftBoost: true`
  - `shrink`（节后退潮）：`acos×0.85, cpa×0.85, bid×0.72, allowBroad: false, allowGiftBoost: false`，且强制收紧否定阈值：`effZeroSpend * 0.7`，`effRootNegSpend * 0.75`。
- **8 意图严格优先级分类**：
  `关联商品 ASIN` (`/^b0[a-z0-9]{8}$/i`) -> `前置高危否定词` -> `自有品牌词` (`kokodi`) -> `竞品品牌词` (8 个玩具手机竞品) -> `节日礼物场景词` (9 词) -> `边缘高龄词`（`7-12, 8-12...` **刻意排在黄金适龄词之前**，防混入大流量词池）-> `黄金适龄词` (`toddler, 3-5...`) -> `高相关玩具属性词` (`toy/toys/smart/pretend/play/camera/music/learning/educational/cell`) -> `核心泛大词`。
- **阻尼出价计算公式 (`suggestedBid`)**：
  - 点击置信度：`confidence = clamp(clicks / 40, 0.35, 1.0)`
  - 阻尼调幅系数：`dampedRatio = clamp(1 + (effTargetAcos / actualAcos - 1) * confidence, 0.45, bidCapRatio[1.35])`
  - 建议出价：`suggestedBid = (cpc || 0.85) * dampedRatio * season.bidMultiplier`（若无成交 `actualAcos <= 0`，则直接降价打折：`baseCpc * 0.65 * bidMultiplier`）。
- **8 步决策优先级规则（逐词输出动作与目标分舱）**：
  1. 命中 `preNegHit` -> `NEG_STOP`（词组否定）
  2. `(orders === 0 && spend >= effZeroSpend) || (orders > 0 && cpa > effTargetCpa * 1.85 && acos > effTargetAcos * 1.85 && cvr < 8.0)` -> `NEG_STOP`（精准否定 / 否定 ASIN）
  3. `isAsin`：若 `orders >= 2 && acos <= effTargetAcos * 1.25` -> `PRODUCT_ASIN`（进 `C6`）；否则 `BID_CONTROL`
  4. `自有品牌词` -> `BRAND_EXACT`（进 `C1`，并提示从自动/词组/广泛中隔离）
  5. `边缘高龄词` -> 归 `C4`（仅当 `acos <= 1.05*eff && cvr >= 16.5` 才给 `SEG_PHRASE`，否则 `BID_CONTROL`，从主词组隔离）
  6. `节日礼物场景词` -> 归 `C5`（仅 `allowGiftBoost` 开启时给 `PEAK_BROAD`/`SEG_PHRASE`，否则 `BID_CONTROL`）
  7. `黄金适龄词` / `高相关玩具属性词` -> `orders >= exactMinOrders && acos <= 1.25 * effTargetAcos` 升级 `CORE_EXACT`（`C2` + 在自动/广泛精准否定隔离），否则 `SEG_PHRASE`（`C3`）
  8. `核心泛大词`（及其他未命中专属规则词）-> `orders >= exactMinOrders && acos <= effTargetAcos` 晋升 `CORE_EXACT`（`C2`），否则有单 `orders >= 1` 进 `C4`（旺季 `PEAK_BROAD` 否则 `BID_CONTROL`），零单长尾按 `0.7 * cpc` 控价（保底 `$0.30`）。
  - *(注 · 源码细节/缺陷点：Step 2 已识别出 `竞品品牌词`，但在 Step 3 决策流中并未单独设置 `竞品品牌词` 专属分舱规则，而是顺延落入第 8 条 `else` 分支按泛大词/长尾词逻辑处理。)*
- **N-Gram 词根规则**：
  - `0 订单 && spend >= effRootNegSpend` -> `连坐止损否定 (Negative Phrase)`
  - `orders > 0 && acos > 2.0 * eff && clicks >= 25` -> `高亏词根收口`
  - `orders >= exactMinOrders && acos <= 1.15 * eff` -> `黄金扩量词根`
- **跨批次 Diff 判定**：
  - `surgingTerms`（放量黑马）：`ordB > ordA && cpaB <= cpaA * 1.1`
  - `degradedTerms`（恶化词）：`(ordB === 0 && spendB >= 10) || (cpaB > cpaA * 1.25 && spendB >= 10)`
- **ABA 三拐点探测**：
  - `Launch`（启动拐点）：`rank > 10000` 且连续 2 周排名下降（搜索升温）；
  - `Acceleration`（加速拐点）：首次跌破 `<= 10000`；
  - `Peak`（见顶拐点）：周期最小值及随后排名回升下降拐点。

#### 14.5 输出物
- **6-Sheet 全链路操作表 `.xlsx`**：`0_工作区与导入批次台账`、`1_去重投放与匹配策略`、`2_前置与绩效否定清单`、`3_词根NGram聚合诊断`、`4_原始行级批处理明细`、`5_亚马逊Bulk上传参考`（内置官方 Bulk 标准列：`Product, Entity, Operation, Campaign Name, Ad Group Name, State, Bid, Keyword Text, Match Type, Product Targeting Expression`）。
- 独立桑基图建组 `.xlsx`、ABA 模板 `.csv`、Python CLI `.py` 源码、工作区 `.json` 快照。

#### 14.6 数据持久化方式
- 浏览器 **IndexedDB** (`AmazonToysKwEngineDB_v2` / `workspace_state` / `'current_workspace'`)，完整保存工作区配置、季节设定、前置否定勾选及全量多批次明细分片；外加 JSON 快照和附赠 Python SQLite 本地方案。

#### 14.7 隐含业务实体及关系
- `AdWorkspaceProfile (SKU/Brand/Category/SeasonMode)` 1 — N `AdReportBatch`
- `AdWorkspaceProfile` 1 — 1 `PreNegDictionary` & `ThresholdPolicy`
- `AdReportBatch` 1 — N `RawSearchTermRow` -> 聚合 `DedupSearchTerm` & `NGramRootStat` -> 生成 `CampaignBlueprintBucket (C1..C6)` + `BulkUploadOperation`

#### 14.8 可平台化复用的能力原子
1. **批处理决策与 $O(N \cdot L)$ N-Gram 聚合核心引擎**：可直接在 ERP 后端定时任务或 Node/Python 微服务化运行，处理数万行广告搜索词报告。
2. **季节乘数调度器 (`SEASON_MODES`)**：将 ERP 营销日历的季节状态一键联动成整盘广告预算、ACOS 容忍度、否定门槛和出价系数。
3. **标准六分舱架构 (`C1–C6`) + Amazon Bulk 生成器**：打通从“数据分析”到“平台操作写回”的最后一跳。
4. **跨批次 Diff 引擎**：监控同词跨周/跨月 CPA 恶化与黑马放量。

#### 14.9 作为孤立工具的局限
1. **Bulk 表缺口与直连缺失**：Sheet 5 `5_亚马逊Bulk上传参考` 目前仅生成正向投放行，未把 Sheet 2 的否定词（Negative Keyword / Negative Product）直接转成 Bulk 否定实体行；仍需人工上传亚马逊后台而非 Amazon Ads API 直接下发。
2. **类目词库绑定美国玩具手机**：内置 `kokodi`、玩具手机前置否定词与 29 周玩具曲线，平台化必须拆出可配置的“类目规则包”。
3. **统计学与经济指标同父异母**：本工具依赖 `ACOS / CPA` 与 `clicks/40` 经验阻尼，尚未与《关键词结构分析台 M4》的 `DerSimonian-Laird 贝叶斯收缩` 以及《广告实验台 M7》的 `i.i.d. 30天/n>=100/3/n` 保护盾融合，也未接入《销售明细透视台》的实时毛利计算目标 ACOS。


## 二、汇总分析与统一平台架构建议

---

### A. 工具间功能重叠与数据依赖矩阵

#### A.1 核心功能重叠矩阵

| 功能域 | 涉及工具与模块 | 重叠内容与口径差异 | 平台化整合建议 |
| :--- | :--- | :--- | :--- |
| **搜索词分类与打标** | `keywordsgroup`<br>`keyword_structure_lab` (M0/M6)<br>`toys-keyword-batch-engine` (Pass 2)<br>`ad_logic_lab` (M4) | ① `keywordsgroup`：液晶画板硬编码正则，输出 L1/L2/L3 **多标签长表**；<br>② `keyword_structure_lab`：可配 `CONFIG`（默认写字板），6 意图**互斥优先级** + 9 维修饰词剥离；<br>③ `toys-keyword-batch-engine`：玩具手机 8 意图**互斥优先级** + 1/2-Gram 词干聚合 + 三层否定。<br>④ `ad_logic_lab` M4：简单复数 Broad/Exact 隔离否定。 | 抽离统一的 **类目词库与规则包中心**，同时支持“多标签属性打标（透视用）”与“互斥分舱路由（投流用）”。 |
| **出价 / 调价 / 否定规则** | `ad_logic_lab` (M2/M7)<br>`keyword_structure_lab` (M4)<br>`toys-keyword-batch-engine` (Pass 3) | **⚠️ 方法论冲突（核心分歧点）**：<br>• `ad_logic_lab` 要求：`i.i.d.` 剔除近 3 天、`n >= 100` 点击、`>= 30` 天调价周期、严格 **`±30%`** 护栏、零单按 **`3/n`**、统一度量 **`CPS`**；<br>• `keyword_structure_lab` 采用：按意图类目算 **DerSimonian-Laird 收缩 CVR** + **95% Wilson CI**、`minClicksMature = 30`、按 **`ACOS`** 判 6 档动作；<br>• `toys-keyword-batch-engine` 采用：经验阻尼 **`clamp(clicks/40, 0.35, 1.0)`**（无先验收缩）、`orders >= 5` 即升精准、出价系数 **`0.45x..1.35x`**、按 **`ACOS / CPA`** + 4 季节乘数。 | 平台化建立 **可配置策略包**：把 `i.i.d.` 与样本门控作为前置安全滤网，将贝叶斯收缩 `sCVR` 与季节乘数合入计算内核，允许按 SKU 生命周期（新品/老品）与类目选择保守（LLN）或敏捷模式。 |
| **销售明细透视** | `sales/index.html` (v1)<br>`sales-detail-pivot-dashboard` (v3) | `v3` 在 `v1` 的 42 列明细 + 8 指标基础上新增 `Purchase` / `First-leg` 2 项指标、年度目标对比 (`CMP-CORE`) 与领星 ASIN 日报趋势 (`PERF-CORE`)，实现严格超集替代。 | 直接废弃 `v1`，以 `v3` 作为统一 **业财经营明细底座**。 |
| **流量 / SQP / 财务多表重解析** | `sales-detail-pivot-dashboard`<br>`forecast_workbench`<br>`keyword_structure_lab`<br>`launch_control_console`<br>`mature_asset_console` | 每个工具都要重复解析 Business Report、SQP（周/月）、Search Term Report 或手工粘贴广告/总销序列，`ta_log`（12 列）与 `ta_split`（6 列）全靠人工拼表。 | 在 ERP 建立 **统一原始数据接入湖（SP-API / Ads API / 领星同步 / 统一上传台）**，所有工具转为消费标准事实表视图。 |
| **单位经济与盈亏测算** | `market_diligence_scorecard` (S3)<br>`launch_control_console` (L0)<br>`ad_logic_lab` (M0)<br>`mature_asset_console` (A3) | 各自重算 `cm` / `gross`、`beCVR`、`beACOS`、`tgt CPS`，未共享 SKU 实时采购/头程/FBA/佣金成本卡。 | 收敛为单一 **SKU 单位经济服务（Unit Economics Engine）**，实时读取财务明细/报价单成本。 |
| **理论图谱 vs 落地算子** | `advertising`<br>`computational_advertising_atlas`<br>`Amazon_PPC_Deep_Structure_Atlas` vs 计算工具 | 理论图谱中定义的 **`PP:(TOS+ROS)` a/b/c/d 竞价分级**、**三竞价三角诊断**、**多变体长板识别**、**竞品 `10/8/6/4` 得分**、**市场部 vs 销售部/自然 vs 广告考核解耦** 尚无数据工具承接落地。 | 作为二期能力纳入平台，补齐广告位报告（Placement Report）与变体管理模块。 |

#### A.2 跨工具数据依赖流转矩阵（当前为人工“手抄”断点）

```text
[市场尽调记分卡] ──(手抄 cm, P25, cpcLo/Hi, claim, structAdv)──▶ [新品发射控制台 L0]
       │                                                                   ▲
       └──(ABA Top30 + 首页普查词)──▶ [词库分组/结构台] ──(意图分组+前置否定)──┘
                                                                           │
[月销预测台 F3/F6] ──(弹性系数 b)──────────────────────────────────┐        ▼
       │                                                          ▼  (W16 G3 毕业)
       └──(P70 需求 / 新品补货 / ROP)──▶ [新品 G0 备货 & 老品库存预警] ◀── [老品资产管理台]
                                                                           ▲
[销售明细透视台 v3] ──(实绩 Margin, AdRate, TACOS, CVR, 达成率)─────────────┴──▶ [批处理引擎 / 广告实验台]
                                                                               (反哺 targetACOS/CPA & 提成目标)
```

---

### B. 统一领域数据模型草案（实体 / 关键字段 / 关系）

为消除 14 个工具间“手抄参数、字符串硬匹配、词库硬编码”问题，平台统一模型应拆分为 **主数据层、规则与策略配置层、原始事实层、决策与绩效输出层**：

#### 1. 主数据与组织维度实体 (`Master Data`)
- **`OrganizationUnit / Employee`**：`employee_id`, `name`（替代字符串 `Listing负责人`）, `dept_id`, `role` (`MarketDept` / `SalesDept` / `OpsManager` / `Assistant`), `effective_period`（解决人员交接与部门归属）。
- **`MarketplaceShop`**：`shop_id`, `marketplace_code` (`US`/`UK`...), `currency`, `fx_rate_to_rmb`（补齐 `v3` 隐含人民币假设）。
- **`ProductHierarchy (Parent -> ASIN -> SKU/MSKU)`**：
  - `ParentProduct`: `parent_asin` (主键，消灭仅靠 `父体名称`/`父品名汇总` 模糊匹配风险), `parent_name`, `category_id`, `brand_id`, `lifecycle_stage` (`diligence` / `prep` / `explore` / `validate` / `scale` / `再加速` / `现金牛` / `防御战` / `退役收割`)。
  - `ListingSku`: `asin`, `parent_asin`, `msku`, `sku`, `shop_id`, `owner_id` (外键关联 `Employee` + 生效起止日 `valid_from/to`), `is_long_board_variant`（多变体长板标记）。
- **`UnitEconomicsCard`（按版本生效的单位经济卡）**：`sku_id`, `effective_date`, `price`, `cogs`, `first_leg_freight`, `fba_fee`, `commission_pct`, `other_cost`, `cm`（贡献毛利）, `margin_pre_ad`, `target_net_profit_pi`, `be_cvr`, `be_acos`, `be_cps`, `target_cps`。

#### 2. 类目知识与规则配置实体 (`Taxonomy & Policy`)
- **`CategoryTaxonomyPack`**：`category_id`, `category_name`, `brand_words[]`, `competitor_words[]`, `category_roots[]`, `gift_words[]`, `audience_words[]`, `occasion_words[]`, `theme_words[]`, `feature_words[]`, `core_regex_rules[]`, `l1_l2_l3_taxonomy_rules[]`（把 `keywordsgroup` / `keyword_structure_lab` / `toys-keyword-batch-engine` 三套字典合并为可配置规则包）。
- **`PreNegativeLibrary`**：`lib_id`, `category_id`, `neg_bucket` (`real_phone` / `parts_acc` / `low_val` / `wrong_age` 等自定义分类), `phrase_text`, `match_type`。
- **`SeasonalProfile`**：`category_id`, `week_index (1..52)` / `month_index (1..12)`, `seasonal_idx`, `season_mode` (`off`/`ramp`/`peak`/`shrink`), `acos_mult`, `cpa_mult`, `bid_mult`, `zero_spend_mult`, `allow_broad`, `allow_gift_boost`。
- **`AdStrategyPolicy`**：`policy_id`, `mode` (`conservative_lln` vs `agile_batch`), `min_clicks_mature` (`100` vs `30`), `cooldown_days` (`30` vs `7/14`), `bid_clamp_lo/hi` (`0.70..1.30` vs `0.45..1.35`), `exclude_last_days` (`3`), `use_eb_shrinkage` (`bool`)。

#### 3. 立项、预算与运营事件实体 (`Lifecycle & Events`)
- **`NicheDiligenceRecord`**：`niche_id`, `s1_demand_json`, `s2_aba_top30[]`, `s2_serp_census[]`, `s4_claim`, `s4_struct_adv`, `s5_timing_json`, `weighted_score`, `veto_flags[]`, `verdict` (`off`/`hold`/`cond`/`go`)。
- **`LaunchProject`（1:1 承接过审的 `NicheDiligenceRecord`）**：`project_id`, `niche_id`, `parent_asin`, `g0_checklist_json(10项)`, `info_cap`, `review_cap`, `rank_cap`, `g1_status`, `g2_status` (`full`/`downgrade`/`review`/`surgery`/`exit`), `g3_status` (`graduate`/`alert`)。
- **`OperationCalendarEvent`**：`event_id`, `asin`/`parent_asin`, `event_type` (`OOS` / `Promo` / `PriceChange` / `Holiday` / `GoalChange`), `start_date`, `end_date`（统一喂给《预测台 F1 清洗》《实验台 M6/M7 i.i.d. 阻断》）。

#### 4. 统一事实表实体 (`Unified Fact Tables`)
- **`ImportBatchLedger`**：`batch_id`, `source_type` (`sales_detail` / `annual_plan` / `lingxing_perf` / `str_report` / `sqp` / `aba`), `batch_mode` (`isolate`/`merge`/`replace`), `status` (`active`/`archived`), `imported_at`, `row_count`。
- **`SalesSettlementFact`（对应 `v3` 42 列明细）**：`row_key (fnv1a)`, `batch_id`, `shop_id`, `country`, `date_start`, `date_end`, `msku`, `asin`, `parent_asin`, `owner_id`, `units`, `refund_units`, `sales_rmb`, `ad_spend_rmb`, `promo_rmb`, `marketing_rmb`, `warehouse_total_rmb`, `purchase_cost_rmb`, `first_leg_rmb`, `gross_profit_rmb`, ...（30 个数值指标原样入库）。
- **`AsinDailyPerfFact`（对应领星日报 + BR）**：`row_key`, `asin`, `shop_id`, `date`, `sessions`, `pv`, `orders`, `units`, `sales`, `ad_impressions`, `ad_clicks`, `ad_spend`, `ad_sales`, `ad_orders`, `reviews_cum`, `rating`。
- **`SearchTermCampaignFact`（保留 Campaign/Match 粒度的搜索词事实）**：`batch_id`, `shop_id`, `date_range`, `campaign_name`, `ad_group_name`, `ad_type`, `source_match`, `search_term`, `is_asin_target`, `imp`, `clicks`, `spend`, `orders`, `units`, `sales`, `bid`。
- **`SQPQueryFact` & `ABAWeeklyRankFact`**：`period_type` (`week`/`month`), `period`, `asin`/`parent_asin`, `query`, `search_vol`, `imp_total/brand/sh`, `clk_total/brand/sh`, `pur_total/brand/sh`, `median_price`, `brand_median_price`, `sfr_rank`, `top3_cs`, `top3_vs`。

#### 5. 计划、预测、广告指令与绩效考核实体 (`Planning, Execution & Performance`)
- **`DemandForecastRun` & `InventoryRecommendation`**：`run_id`, `parent_asin`/`asin`, `horizon_months`, `wape_a/b/c`, `weights`, `elasticity_b`, `elasticity_r2`, `forecast_p10/p50/p90`, `newsvendor_cr`, `safety_stock`, `rop`, `suggested_order_qty`。
- **`AdActionBatch` & `BulkOperationLine`**：`action_run_id`, `campaign_bucket` (`C1..C6`), `action_type` (`NEG_STOP`/`PRODUCT_ASIN`/`BRAND_EXACT`/`CORE_EXACT`/`SEG_PHRASE`/`PEAK_BROAD`/`BID_CONTROL`), `eb_mu`, `eb_nu`, `shrunk_cvr`, `wilson_lo/hi`, `suggested_bid`, `circuit_breaker_blocked`, `block_reason`, `bulk_entity_row`。
- **`AnnualPlanTarget`（对应 `v3` 年度规划）**：`plan_version_id`, `ym`, `country`, `parent_asin`, `owner_id`, `target_units`, `target_sales_rmb`, `target_gross_rmb`, `target_ad_spend_rmb`。
- **`CommissionRule & MonthlyPayoutStatement`（⚠️ 当前缺失、急需补齐实体）**：`rule_id`, `role_type`, `base_metric` (`net_gross` / `target_achievement`), `margin_floor_pct`, `tiered_brackets_json`（阶梯提成比例）, `refund_clawback_rule`, `payout_rmb`（按月结算单）。

---

### C. 覆盖的运营生命周期环节与缺失环节

#### C.1 已深度覆盖的运营生命周期环节
1. **选品立项尽调（Pre-Launch Diligence）**：五维加权与一票否决（`market_diligence_scorecard`）。
2. **新品 16 周冷启动发射管控（Launch Stage-Gate）**：G0 准备门、三本预算独立核算、评论爬坡、经验贝叶斯+SQP R2 门控 G1/G2/G3（`launch_control_console`）。
3. **老品生命周期换挡与旺季战役（Mature Asset & Q4）**：4 档换挡、三账户预算分配、ACOS 弹性区间、6 路雷达预警、断货指数滑行降价（`mature_asset_console`）。
4. **需求预测与报童补货（Demand Planning & Newsvendor）**：异常日清洗、三腿滚动回测、FVA 检验、弹性测算、安全库存与 ROP（`forecast_workbench`）。
5. **关键词工程与万级广告批处理（Keyword & PPC Automation）**：多标签拆词、双期杜邦归因、EB 收缩、修饰词显微镜、1/2-Gram、桑基图分舱建组、三层否定与 Bulk 表格输出（`keywordsgroup` + `keyword_structure_lab` + `toys-keyword-batch-engine` + `ad_logic_lab`）。
6. **业财数据核对与目标跟踪（Finance Pivot & Target Tracking）**：42 列业财结算明细透视、年度目标完成率/毛利差额对账、领星 ASIN 日度趋势（`sales-detail-pivot-dashboard` v3）。

#### C.2 统一 ERP + 绩效平台急需补齐的缺失环节
1. **真正的“月度提成核算引擎”（重大缺口）**：
   - `sales-detail-pivot-dashboard` 标题虽挂名“月度提成核算”，实则只有汇总与目标对比，缺少：**① 阶梯提成比例表（如毛利率达标门槛 + 达成率阶梯系数）**；**② 运营角色协同分摊规则（主运营 / 副运营 / 广告专员 / 组长）**；**③ 异常扣减项（退货率超标倒扣、库龄超期仓储费穿透、推广/广告超预算惩罚、负毛利追责）**；**④ 审批流与工资条导出**。
2. **亚马逊 API / 领星 API 自动同步与写回闭环**：
   - 目前全依赖手工下载 CSV/XLSX 导入（甚至需把 4 张表手拼成 12 列）；且 `toys-keyword-batch-engine` 的 `Sheet 5 Bulk` 仅生成正向竞价行，**尚未输出否定词 Bulk 行**，也未对接 Amazon Ads API 自动调价/下发否定与自动拉取 Placement（TOS/PP/ROS）报表。
3. **真实的供应链、采购、头程在途与 FBA 库龄/冗余管理**：
   - `forecast_workbench` 与 `mature_asset_console` 中的 `onhand`（现有库存）和 `lead`（交期）全靠手工填入单一数值；缺乏 **采购 PO、供应商交期跟踪、海空运物流在途批次、FBA 库龄（90/180/365 天）、长期仓储费预警与 IPI 容量监控**。
4. **Listing 资产版本管理与运维审计日志（Change Log）**：
   - `ad_logic_lab` 依赖人工勾选“是否改价/是否做促销”，`launch_control_console` 依赖人工勾选主图/A+/视频；ERP 需要自动记录 **Listing 售价、Coupon、Deal、主图、A+、标题变更日志**，自动标定 `i.i.d.` 干净时间窗口，并补齐评论 NLP 痛点挖掘与多变体长板识别。
5. **多主体主数据治理与多币种汇兑**：
   - 消灭《销售明细》中无 `父ASIN` 退化匹配 `父品名汇总` 名称的隐患、消除 `Listing负责人` 汉字拼写不一致导致的归属断裂，并显式管理 USD/EUR/GBP -> RMB 结算汇率。
6. **团队级权限与操作审计（RBAC & Audit Trail）**：
   - 实现“总监看全盘、财务控成本与提成、组长调规则与批预算、运营只看本人名下 ASIN 实绩与提成、外包/初级运营禁用高风险删改功能”的权限隔离。

---

### D. 建议归入的平台业务域

建议将这 14 个工具与缺失补齐项整合划分为统一平台的 **六大业务域（Bounded Contexts）**：

| 平台业务域 | 整合收录的原工具 | 补充补齐的核心平台能力 |
| :--- | :--- | :--- |
| **1. 主数据与规则中心（MDM & Governance）** | `Amazon_Tools/index.html` 导航骨架、`keywordsgroup` 字典、`keyword_structure_lab` `CONFIG`、`toys-keyword-batch-engine` 预设词库 | 店铺/站点/外汇、Parent-ASIN-MSKU 主数据、员工部门/角色树、可配置类目词库包、前置否定库、季节日历、RBAC 权限。 |
| **2. 选品立项与生命周期域（PLM & Stage-Gate）** | `market_diligence_scorecard`、`launch_control_console`、`mature_asset_console`（档位与 Q4 战役模块） | 立项审批流、项目制三本预算台账、G0–G3 自动门控触发、老品 4 档状态机自动换挡与 Listing 变更审计日志。 |
| **3. 供应链预测与库存决策域（Supply Chain & Planning）** | `forecast_workbench`、`mature_asset_console`（库存滑行道模块） | 异常日历清洗、三腿滚动预测池（批量跑全店 SKU）、报童安全库存/ROP、采购 PO & 头程在途对接、缺货自动联动广告降速 (`0.85^w`)。 |
| **4. 关键词工程与智能投放引擎域（Ads & Keyword Engine）** | `toys-keyword-batch-engine`、`keyword_structure_lab`、`keywordsgroup`、`ad_logic_lab` | 多标签词根库、双期杜邦与修饰词显微镜、EB 收缩 CVR+Wilson CI、LLN/i.i.d. 安全熔断器、6 分舱桑基图建组、含否定行的完整 Bulk / Ads API 写回。 |
| **5. 业财核算、预算目标与绩效提成域（Finance & Commission）** | `sales-detail-pivot-dashboard` v3（吸收替代 `sales` v1）、`advertising` §4.13 组织考核规范 | 42 列业财结算明细台账、年度目标版本对比、**补齐阶梯提成/毛利门槛/退货扣减/多角色分摊计算引擎**、自然与广告 KPI 解耦报表。 |
| **6. 运营方法论与诊断知识库（Knowledge & Simulator）** | `advertising`、`Amazon_PPC_Deep_Structure_Atlas`、`computational_advertising_atlas`、`ad_logic_lab`（M3 GSP / M5 Quiz / M6 LLN） | 内嵌指标解释悬浮卡、新员工培训沙盒、GSP/LLN 仿真器、投放策略验证指南。 |

---

### E. 用户的方法论与设计风格特征

从 14 个工具源码的深层脉络中，可以清晰提炼出该工具作者（运营/产品主导者）极高水准的思维与工程特征：

1. **强统计纪律与反直觉防抖哲学**：极度警惕小样本随机噪音与归因延迟陷阱。无论是 `launch_control_console` 与 `keyword_structure_lab` 引入 **经验贝叶斯收缩 (`(X+μν)/(N+ν)`) + DerSimonian-Laird 类间方差估算 + 95% Wilson CI**，还是 `ad_logic_lab` 坚持 **LLN `n >= 100`、`30天`、Rule of Three (`3/n`)、剔除最近 3 天保证 `i.i.d.`**，以及 `forecast_workbench` 强制要求做 **FVA（对抗朴素基准）** 与 **滚动回测 WAPE**，核心诉求都是“防止运营看几天波动就拍脑袋乱改价”。
2. **财务第一性原理与“账簿隔离”管控思想**：
   - 将降价、Coupon、Deal、PPC 统一成 **`CPS`** 比较（`cutFace = x/(1-com)`）；
   - 不允许用单一混合 ACOS 一刀切考核全生命周期：新品刻意拆出 **信息探索账、评论购买账、排名加速账**；老品拆出 **防守、效率、探索** 三账户，并与预测台求得的弹性系数 `b` 挂钩推导最优 ACOS 带宽 **`[m·b, m]`**；
   - 指标比率坚持财务严谨的 **先求和后相除（Ratio of Sums）** 原则。
3. **跨学科形式化建模底座**：明确把刘鹏《计算广告》的 **`eCPM = μ · ν = μ · c · t`** 与 GSP 诚实拍卖理论、供应链的 **Newsvendor 报童模型 (`CR = Cu/(Cu+co)`)**、经济学对数均值 **杜邦拆解**、以及宏观微观融合的 **SQP $R_1 \times R_2$ 漏斗比率** 严丝合缝地翻译成可执行代码。
4. **“硬性一票否决（Veto）”与“安全护栏（Guardrail）”优先于美化打分**：宁可用硬规则阻断（`veto`、`defer`、`G0 10项全绿`、`3盏红灯共因告警`、`品牌幻觉自噬监测`、`非i.i.d.禁止调价`），也不让“表面总分凑合”的隐患项目带病上线或带噪自动调价。
5. **清晰的渐进式单文件工程演进路线**：工具演进呈现出从 **“静态知识图谱 (`atlas`) -> 零持久化单品计算器 (`diligence`/`launch`/`mature`/`forecast`/`ad_logic_lab`) -> 浏览器 IndexedDB 多批次台账 + JSON 快照 (`sales` v1 -> `sales-detail-pivot-dashboard` v3 & `toys-keyword-batch-engine`) -> 内嵌 Python CLI + SQLite 脚本”** 的明确跃迁。界面偏爱深色/硬朗数据看板美学、信息密度极高，极度强调“表头容错归一化”、“中文/英文/领星/亚马逊多格式报表兼容”、“数据质量缺失自保护（如 `<26天` 剔除、`Sessions>0` 锚定）”，这为 ERP 数据接入层的容错设计提供了极其宝贵的真实一线规范。

---

## 三、交付说明与执行摘要（≤30 行）

> **持久化提示**：由于当前研究子智能体受限于只读权限（不可写入文件），请主控智能体将以上 **Part 1 + Part 2 + Part 3（一、二节正文）** 顺序拼接写入：`C:\Users\chowm\.gemini\antigravity\brain\3d5c7e43-ff43-4f54-a64b-3d1bc12f2649\scratch\amazon_tools_analysis.md`。

### 核心发现摘要（24 行）
1. **资产清点**：共深读 14 个独立工具（15 份源码）；目录 B 与目录 A 同名 7 个工具核心逻辑一致，仅 `sales-detail-pivot-dashboard` (v3) 为 `sales/index.html` (v1) 的严格超集，外加新增 `toys-keyword-batch-engine` 万级批处理引擎。
2. **工具图谱**：覆盖“理论底座(3) -> 选品尽调(1) -> 新品16周门控(1) -> 老品预警换挡(1) -> 三腿预测+报童补货(1) -> 关键词结构与批处理(4) -> 业财透视与目标对比(2) -> 总门户(1)”。
3. **关键发现 · 提成功能断档**：`sales-detail-pivot-dashboard` v3 标题虽为“月度提成核算”，实测已打通 42 列明细、年度目标对比与领星 ASIN 日报，但**完全缺少**提成阶梯比例、毛利率门槛、退货倒扣与多角色分摊算法，需在平台中重点补建。
4. **关键发现 · 策略规则分叉**：同一平台下存在三套广告调价/否定逻辑——`ad_logic_lab` 严守 `n>=100`、`30天`、`±30%`、`3/n` 与 `CPS`；`keyword_structure_lab` 用 DL 经验贝叶斯收缩+Wilson 置信区间；`toys-keyword-batch-engine` 用 `clicks/40` 经验阻尼与季节乘数。平台化必须抽象统一 `AdStrategyPolicy` 并保留 `i.i.d.` 熔断前置护栏。
5. **关键发现 · 类目词库与手抄耦合**：`keywordsgroup`、`keyword_structure_lab` 与 `toys-keyword-batch-engine` 分别硬编码或默认绑定儿童画板/玩具手机词库；尽调->发射->老品->预测间参数全靠人工“手抄”，且 `toys-keyword-batch-engine` 导出的 Sheet 5 Bulk 表暂缺否定词实体行。
6. **平台整合蓝图**：建议抽象为 **6 大业务域**（主数据与规则中心、选品与生命周期、供应链预测与库存、关键词与智能投放、业财核算与提成绩效、方法论知识库），以 `ParentASIN -> ASIN -> MSKU -> Employee` 为主线，通过 SP-API/Ads API/领星同步替代单机 IndexedDB 与人工拼表。
7. **完整报告落盘目标路径**：`C:\Users\chowm\.gemini\antigravity\brain\3d5c7e43-ff43-4f54-a64b-3d1bc12f2649\scratch\amazon_tools_analysis.md`（Part 1/2/3 已全部经由 `send_message` 完整交付，可供直接写盘）。