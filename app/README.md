# eComm OS · 应用代码

按 [PRD v2.0](../docs/prd/02_eComm_OS_PRD_v2.0.md) 实现的模块化单体。当前进度：**M2 组织 · 岗位 · 职责 · 主数据 · 责任归属**。

## 结构

```
app/
├── apps/api        NestJS 后端（模块化单体，按模块分 PostgreSQL schema）
│   └── src/platform
│       ├── identity   K1 身份与功能权限（登录、JWT、角色、权限点、全局守卫）
│       ├── registry   K8 模块注册：应用目录（catalog.ts）启动时同步到注册表，生成分层菜单
│       ├── audit      K7 审计日志（登录、登录失败、打开工具）
│       ├── tools      现有 9 个 HTML 工具的统一挂载（登录校验、权限、防路径穿越）
│       ├── org        K2 组织版本、组织单元、岗位、职责与落点、员工与任职、岗位权限包、职责覆盖矩阵、自动 RACI
│       ├── mdm        K2 店铺、父 ASIN、Listing、责任归属（有效期、比例校验、交接按日拆分、数据范围）
│       └── db         数据库访问与按模块迁移（src/<层>/<模块>/migrations/*.sql）
├── seed/org_v1.json     组织版本 V1：12 个组织单元、19 个岗位、98 条职责与首版落点
├── apps/web        React 平台壳：登录、L4→L1 分层菜单、工作台、工具页、平台管理页
├── docker-compose.yml   本地一键启动（PostgreSQL + 应用）
└── Dockerfile
```

新增一个应用：在 `apps/api/src/platform/registry/catalog.ts` 对应域下加一项清单即可出现在菜单与注册表中；新增一个带数据的模块：建 Nest 模块 + 独立 schema 的迁移目录，并在 `platform/db/modules.ts` 登记。

## 本地开发

需要 Node.js 22、pnpm 10、PostgreSQL 16。

```bash
cd app
cp .env.example .env        # 按需修改数据库连接与初始管理员密码
pnpm install
pnpm dev:api                # http://localhost:3000（启动时自动执行迁移、同步注册表、创建初始管理员）
pnpm dev:web                # http://localhost:5173（代理 /api 与 /toolfiles 到 3000）
```

默认管理员 `admin / admin123`（仅在用户表为空时创建，请在 `.env` 中修改）。

导入 Demo 数据（组织版本 V1、26 名 Demo 员工、6 个父 ASIN 与责任归属）：

```bash
pnpm seed:demo              # 幂等；数据来自 seed/org_v1.json 与 eComm-OS-handoff/04_demo_data
```

之后可在“员工与任职”页为员工开通账号，权限由任职岗位的权限包自动派生，产品可见范围由岗位数据范围与责任归属决定。

## Docker

```bash
cd app
docker compose up -d --build   # http://localhost:3000
```

仓库根目录以只读卷挂载到容器的 `/tools`，供工具页访问。按要求**暂不部署到 VPS**。

## 测试

```bash
createdb ecomm_test             # 或设置 TEST_DATABASE_URL
pnpm test                       # 后端端到端测试（每次重建测试库中的平台 schema）
```

## 路线图

| 里程碑 | 内容 | 状态 |
|---|---|---|
| M1 | 平台壳、登录与权限、模块注册表、审计、9 个工具统一入口 | ✅ |
| M2 | 组织版本、岗位、职责与落点、员工任职、岗位权限包与数据范围；店铺与产品主数据；责任归属 | ✅ |
| M3 | 导入中心与批次台账；指标注册与计算（含滚动 3 个月口径） | 下一步 |
| M4 | 配置治理；业绩归属引擎；提成引擎（Demo 金标准逐行核验） | — |
| M5 | 绩效；员工提成明细；发放审批与导出 | — |
| M6 | 战略意图、组合角色、资源额度；驾驶舱；激励健康度 | — |
