# 亚马逊 SP-API 接入评估

> 版本 1.0 · 2026-12-14 · 依据：2026-12-14 决定“系统不接领星 API，改接亚马逊官方 SP-API 获取数据”；SP-API 官方文档（developer-docs.amazon/sp-api）；当前代码（阶段 3 ①② 完成，148 项测试）。
> 用途：取代 PRD v2.0 §8.1 第 2 行与 Q7 的“领星 OpenAPI”方向。说明每个业务域的数据能从 SP-API 的哪个接口或报告拿到、哪些拿不到、需要哪些角色、连接器怎么接，以及需要决定的事项。

---

## 0. 结论

1. **大部分亚马逊侧数据都能从 SP-API 取到，而且已有两个导入器直接用的是 SP-API 报告原格式**：结算报告 V2（`settlement_v2`）、FBA 发货报告（`fba_shipments`）。连接器只需要“调报告接口 → 下载 → 交给同一个导入器”，导入中心的指纹去重、批次台账、回滚全部照用。
2. **有四类数据 SP-API 给不了**，需要另找来源：
   - **采购单、供应商、本地仓、入库成本、头程费用**：这些是公司自己的数据，亚马逊没有。
   - **广告数据（广告日报、搜索词）**：要另接 **Amazon Ads API**（独立注册，不属于 SP-API）。
   - **买家消息原文**：SP-API 的 Messaging API **只能发、不能读**。买家邮件在卖家邮箱里，要读只能接邮箱。回复时效有现成指标（见 §2.1）。
   - **单条 Review、单条 A-to-Z 索赔明细**：SP-API 只给 Review **主题聚合**（Customer Feedback API）和 A-to-Z **计数**（账户健康报告）；自发货退货报告带“是否 A-to-Z”标记。
3. **自用（私有开发者）接入不收费**。亚马逊 2025-11 宣布的 SP-API 年费与调用费只针对给多个卖家提供服务的第三方开发者，且已于 2026-05-14 宣布暂不执行；自家店铺自用本来就不在收费范围内。
4. **建议顺序**：先把客服数据按 SP-API 报告原格式做成文件导入（本批，Seller Central 手动下载同格式文件即可用）→ 再做连接器骨架，自动拉取结算、发货、客服四类报告 → 再补 Review 主题、FBA 库存 / 库龄、赔偿、订单 / 经济数据 → 最后接 Ads API。

---

## 1. 各域数据来源对照

| 业务域 | 系统现有导入器 | SP-API 来源 | 能否覆盖 | 说明 |
|---|---|---|---|---|
| 结算 / 回款 | `settlement_v2`（结算报告 Flat File V2） | Reports API `GET_V2_SETTLEMENT_REPORT_DATA_FLAT_FILE_V2`（亚马逊按结算周期自动生成，只能取不能请求） | ✅ 格式一致 | 2026-12-12 样例已确认是这个格式 |
| 发货（逐单计提） | `fba_shipments` | `GET_AMAZON_FULFILLED_SHIPMENTS_DATA_GENERAL` | ✅ 格式一致 | 每次最多请求 1 个月；导入器已丢弃买家姓名 / 地址 |
| 销售明细（42 列） | `sales_detail` / `sales_detail_shipping`（领星利润报表格式） | 订单报告 `GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL` + 结算报告 + Data Kiosk `Analytics_Economics_2024_03_15`（销售、费用、广告、净收入按 MSKU） | ⚠️ 需重建 | 42 列里的**采购成本、头程**亚马逊没有；需由系统自己的成本表补上（见 §5 决定 1） |
| 销量 / 流量 | `market_monthly` 等 | Data Kiosk `Analytics_SalesAndTraffic_2024_04_24`、`GET_SALES_AND_TRAFFIC_REPORT` | ✅ | 需品牌分析角色（要有品牌备案） |
| 市场 / 搜索词（品牌分析） | `market_monthly` 部分字段 | `GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT`、SQP 报告 | ✅ | 同上 |
| 广告日报、搜索词 | `ads_daily`、`search_terms` | **不在 SP-API**，用 Amazon Ads API 报告 | ❌ SP-API | 另行注册 Ads API，见 §5 决定 2 |
| FBA 库存 / 库龄 / 冗余 | `lx_fba_stock`（领星格式） | FBA Inventory API `getInventorySummaries`；`GET_FBA_INVENTORY_PLANNING_DATA`（库龄分段、预估冗余数量） | ✅ | 货值需乘系统成本表的单位成本 |
| FBA 入库货件 | — | Fulfillment Inbound API v2024-03-20 | ✅ | 只覆盖发往亚马逊仓的货件，不含采购 |
| 赔偿 | — | `GET_FBA_REIMBURSEMENTS_DATA` | ✅ | 可进结算中心 |
| Listing / 主数据 | `platform.mdm` | Listings Items API、`GET_MERCHANT_LISTINGS_ALL_DATA` | ✅ | 可做 Listing 变更日志（广告“绕开率”） |
| 采购单、入库单、供应商、本地仓 | `lx_purchase` / `lx_inbound` / `lx_supplier` / `lx_local_stock` | **不在 SP-API** | ❌ | 公司自己的数据，见 §5 决定 1 |
| 店铺 Feedback | 本批新增 `sp_feedback` | `GET_SELLER_FEEDBACK_DATA` | ✅ | 只含 1–3 星（差评 / 中评） |
| 退货（FBA） | 本批新增 `sp_fba_returns` | `GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA` | ✅ | 含退货原因、处置、买家留言 |
| 退货（自发货）+ A-to-Z 标记 | 本批新增 `sp_mfn_returns` | `GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE` | ✅ | 不含 FBA 退货；有 “A-to-Z Claim” 列 |
| 账户健康（ODR、A-to-Z、迟发等） | 本批新增 `sp_account_health`；过渡期可导入领星「店铺绩效」导出（`lx_shop_health`，只有比率与评级，没有计数） | `GET_V2_SELLER_PERFORMANCE_REPORT`（JSON） | ✅ | ODR 按 AFN / MFN 拆，含 A-to-Z、拒付、差评计数 |
| 客服回复时效 | 本批新增（同上，XML） | `GET_V1_SELLER_PERFORMANCE_REPORT`（XML）的 `contactResponseTime` / `buyerSellerContactResponseTimeMetrics` | ✅ | V2 报告没有这项，必须取 V1 |
| Review 主题 / 退货主题 | 下一批 | Customer Feedback API v2024-06-01 | ⚠️ 只给聚合 | 每周刷新、只有英文；支持美、英、法、意、德、西、日站 |
| 单条 Review 原文 | — | 无 | ❌ | 亚马逊不开放 |
| 买家消息原文 | — | 无（Messaging API 只能发） | ❌ | 要读只能接邮箱，见 §5 决定 3 |

---

## 2. 客服专题

### 2.1 五类数据各自怎么拿

| 数据 | 来源 | 系统里怎么用 |
|---|---|---|
| 买家邮件 | 读：SP-API 不支持。时效：V1 绩效报告 `buyerSellerContactResponseTimeMetrics`（平均回复小时数、24 小时内回复数、超 24 小时数、超 24 小时未回复数） | 英语客服“消息回复及时率”自动取数（按店铺） |
| 商品 Review | Customer Feedback API：按 ASIN 的正负面主题、提及数、星级影响、趋势；按类目的退货主题 | VOC 按父 ASIN 进组合看板和生命周期判定；开发、供应商质量回流 |
| 店铺 Feedback | Feedback 报告：日期、星级、评论、你的回复、订单号 | 差评回复率；未回复差评进待办 |
| A-to-Z | 账户健康报告的 AFN / MFN 计数；自发货退货报告的 “A-to-Z Claim” 标记 | ODR 与 A-to-Z 数进客服经理考核 |
| 退货原因 | FBA 退货报告、自发货退货报告 | 按父 ASIN 汇总退货率（对照销量）和原因分布 |

### 2.2 个人隐私

- Feedback 报告的 `Rater Email` 列亚马逊已停用，导入时丢弃。
- 订单报告只请求不含买家信息的版本；不申请“受限角色”（Restricted Data Token），系统不存买家姓名、电话、地址、邮箱。
- 退货报告里的买家留言只存在客服模块，用于原因分析。

### 2.3 考核口径（本批自动取数）

客服岗位的数据是**店铺级**的（亚马逊不分到客服个人）。处理方式：客服按“负责店铺”取数，店铺范围取自员工的数据范围；客服经理取全部店铺。考核方案仍可保留手工项（如邮件质量抽检）。

---

## 3. 所需角色与资质

| 项 | 内容 |
|---|---|
| 开发者类型 | **私有开发者**（只给自家店铺用）。在 Seller Central 的“开发者中心”注册，创建应用后对自家店铺**自授权**，拿到 refresh token |
| 费用 | 自用不收费（见 §0 第 3 条） |
| 签名 | 2023-10 起不再需要 AWS IAM / SigV4 签名，只需 LWA access token |
| 角色（按需勾选） | 财务与会计（结算、赔偿）；亚马逊物流（FBA 报告、库存、货件）；销售伙伴洞察（Feedback、账户健康、Customer Feedback API）；库存与订单跟踪（订单报告）；品牌分析（销量流量、搜索词、Customer Feedback API，需品牌备案）；商品刊登（Listing）；买家沟通（只在需要发消息时） |
| 不申请 | 受限角色（直发配送、税务发票等需要买家个人信息的角色） |
| 多站点 | 北美、欧洲、远东三个区域各自一个接口地址；一个应用可授权多个店铺 / 区域，每个授权一个 refresh token |

---

## 4. 接入架构

```
SP-API 连接器（platform.connector）
  ├─ 凭据：client_id / client_secret / 每店铺 refresh_token（服务器环境变量或密钥库，不进数据库明文、不进仓库）
  ├─ LWA 换 access token（1 小时有效，缓存）
  ├─ 报告任务：createReport → 轮询 getReport → getReportDocument → 下载（gzip 解压）
  │     结算报告不请求，只按 reportType 列出已生成的报告再下载
  ├─ 节流：按每个接口的 usage plan 排队（createReport 约每分钟 1 次），失败指数退避
  └─ 交给导入中心：importer.parse(同一份文件) → 批次台账（批次标签 = 店铺）
```

- **为什么走报告而不是逐单接口**：月订单 2 万、高峰 10 万以上，逐单调 Orders API 会长期被限流；报告一次给一整段数据，与现有文件导入共用同一套解析，手动下载的文件和自动拉取的文件结果一致，可互相核对。
- **调度**：结算报告每天查一次新结算周期；发货、退货、Feedback 每天拉前一天（含 3 天回看，靠指纹去重）；账户健康每天一次；Review 主题每周一次。
- **失败兜底**：连接器失败不影响业务，页面照常显示上一批数据，导入中心可手动上传同格式文件补数。
- **本环境限制**：开发环境的网络策略不放行亚马逊域名，连接器只能做离线单元测试（用录制的响应），真实拉取在公司服务器上验证。

---

## 5. 需要决定的事项

| # | 事项 | 建议 |
|---|---|---|
| 1 | **采购、供应商、本地仓、采购成本、头程**不在 SP-API，从哪来？ | 短期继续用领星**文件导出**（②已做好的 `lx_*` 导入器不动），销售明细里的成本列也从这里取；等阶段 3 供应链执行替换（PRD §10.1，触发条件见 03 号文 §5）时再改为系统内录单 |
| 2 | 广告数据是否一起接 **Amazon Ads API** | 接。广告日报、搜索词是广告策略包、关键词规则包的输入；排在连接器骨架之后 |
| 3 | 买家邮件是否接邮箱 | 暂不接。考核用 V1 绩效报告的回复时效即可；若以后要做邮件工单（分派、SLA、质量抽检），再接邮箱并另行评估隐私处理 |
| 4 | 开发者账号 | 需要 Leo 在 Seller Central 注册私有开发者应用并自授权（连接器批次开工前即可，不阻塞本批） |

---

## 6. 分期

| 批次 | 内容 | 依赖 |
|---|---|---|
| S1（本批） | 客服第一批：Feedback、FBA 退货、自发货退货（A-to-Z 标记）、账户健康（V2 JSON + V1 XML）四类按 SP-API 原格式导入；导入中心支持 JSON / XML；`/cs` 客服看板；未回复差评待办；客服专项指标进考核 | 无（文件即可） |
| S2 | SP-API 连接器骨架：凭据、LWA、报告生命周期、调度、节流；先接结算 V2、FBA 发货、S1 四类（已完成，`platform/connector`，离线测试验证，待开发者应用注册后接真实店铺） | 决定 4 |
| S3 | Review 主题（Customer Feedback API）；FBA 库存 / 库龄（取代 `lx_fba_stock`）；赔偿报告进结算中心；Listing 变更日志 | S2（已完成：`sp_review_topics` / `sp_review_trends`、`sp_fba_inventory`、`sp_reimbursements`（结算中心“FBA 赔偿”页签：逐笔对账 + 待索赔线索）、`sp_listings_all`（`/listing/changes` 变更日志 + 不可售待办）） |
| S4 | 订单报告 + Data Kiosk 经济数据重建销售明细，成本列取系统成本表 | S2、决定 1（已完成：`sp_economics` 经济数据、`sp_orders` 订单报告导入；结算口径与发货口径 42 列重建、逐列对照、发布可回滚，`/finance/sales-rebuild`；连接器每天拉订单报告、按月跑 Data Kiosk 查询） |
| S5 | Amazon Ads API：广告日报、搜索词 | 决定 2（已完成：报告 v3 推广商品日报 `ads_api_product`、搜索词 `ads_api_search_terms` 原格式导入、按结算汇率折人民币；连接器查广告账户（profile）、每天拉近 14 天并替换。注意 v3 报告 2027-06-30 后停用，届时把连接器请求换成 Reporting API v1，导入器不动） |

---

## 7. 参考

- SP-API 首页：https://developer-docs.amazon/sp-api/
- 报告类型（卖家绩效与 Feedback、退货、FBA；账户健康 V2 报告的结构说明在卖家绩效页）：https://developer-docs.amazon/sp-api/docs/report-type-values-performance 、https://developer-docs.amazon/sp-api/docs/report-type-values-returns 、https://developer-docs.amazon/sp-api/docs/report-type-values-fba
- Customer Feedback API：https://developer-docs.amazon/sp-api/docs/customer-feedback-api-v2024-06-01-use-case-guide
- Messaging API（只发送）：https://developer-docs.amazon/sp-api/docs/messaging-api-v1-use-case-guide
- SP-API 收费取消（2026-05-14）：https://ppc.land/amazon-drops-sp-api-fees-after-developer-pushback
