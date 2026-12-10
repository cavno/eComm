# eComm · Amazon 运营与广告工程工具集

本仓库同步收录 `cavno.org/working/amazon/` 下的 9 个独立原始 HTML 工具页面（无外站顶栏/底栏外壳，可直接本地打开或通过 GitHub Pages 部署使用）。

| 目录 | 工具名称 | 原页面路径 |
|---|---|---|
| [`mature_asset_console/`](./mature_asset_console/index.html) | 老品资产管理台 | `/working/amazon/mature_asset_console/` |
| [`market_diligence_scorecard/`](./market_diligence_scorecard/index.html) | 市场尽调记分卡台 | `/working/amazon/market_diligence_scorecard/` |
| [`launch_control_console/`](./launch_control_console/index.html) | 新品发射控制台 | `/working/amazon/launch_control_console/` |
| [`keywordsgroup/`](./keywordsgroup/index.html) | 搜索词分组台 · Amazon 广告搜索词工程 | `/working/amazon/keywordsgroup/` |
| [`keyword_structure_lab/`](./keyword_structure_lab/index.html) | 关键词结构分析台 | `/working/amazon/keyword_structure_lab/` |
| [`forecast_workbench/`](./forecast_workbench/index.html) | 月销预测台 | `/working/amazon/forecast_workbench/` |
| [`ad_logic_lab/`](./ad_logic_lab/index.html) | 广告投放逻辑实验台 · Ad Logic Lab | `/working/amazon/ad_logic_lab/` |
| [`sales-detail-pivot-dashboard/`](./sales-detail-pivot-dashboard/index.html) | 销售明细透视台 · 月度提成核算 | `/working/amazon/sales-detail-pivot-dashboard/` |
| [`toys-keyword-batch-engine/`](./toys-keyword-batch-engine/index.html) | 亚马逊美国站玩具类目 · 万级关键词广告策略批处理引擎 | `/working/amazon/toys-keyword-batch-engine/` |

---

## eComm OS · 一体化亚马逊经营管理平台（需求、配置与核验数据）

`ecomm-os/` 目录收录了将上述零散工具升级为模块化 PaaS + ERP + 经营管理一体化平台（**eComm OS**）的完整设计基线与回归核验数据包：

| 目录 / 文件 | 说明 |
|---|---|
| [`ecomm-os/HANDOFF.md`](./ecomm-os/HANDOFF.md) | 项目交接与开发路线图总览（已确认决策、MVP 里程碑、实现约束） |
| [`ecomm-os/01_PRD/eComm_OS_PRD.md`](./ecomm-os/01_PRD/eComm_OS_PRD.md) | 完整产品需求文档 PRD v1.0（17 章 + 4 附录，含四大可配置引擎详细设计） |
| [`ecomm-os/02_config/eComm_OS_Config_Baseline_V1.1.md`](./ecomm-os/02_config/eComm_OS_Config_Baseline_V1.1.md) | 首批配置基线 V1.1（组织版本 V1、19 岗位 KPI 模板、8 套 Demo 提成/奖金方案、业绩归属与广告策略包） |
| [`ecomm-os/03_research/amazon_tools_analysis.md`](./ecomm-os/03_research/amazon_tools_analysis.md) | 14 个现有 Amazon 运营 HTML 工具源码逆向分析报告 |
| [`ecomm-os/04_demo_data/`](./ecomm-os/04_demo_data/README.md) | 金标准 Demo 核验数据包（13 个 CSV/JSON 输入与预期输出 + `calc_demo.py` 参考实现） |
