---
title: 系统架构
description: AutoBOM 是什么、总体分层与运行拓扑、仓库布局、14 个业务模块与依赖方向、端到端主流程、贯穿全局的设计原则，以及从哪里开始读代码
sidebar_position: 1
---

import { AppLink } from '@site/src/components/AppLink';

本页是开发者文档的总入口，写给第一次读这个仓库或者要做二次开发的人：系统是什么、怎么分层、跑起来有哪些进程、代码怎么分、一份 BOM 从上传到导出经过哪些环节、有哪几条贯穿全局的约定。页面与组件的写法见[前端架构](/dev/frontend)，模块、接口与运行时的细节见[后端架构](/dev/backend)，集合、字段与状态见[数据模型](/dev/data-model)；做到了哪一步、还差什么、上线前要做什么见[现状与路线图](/dev/status-roadmap)。

## 它解决什么问题 {#what}

硬件研发与电子制造的企业会从客户或研发部门拿到 BOM 表格：每一行是位号、描述、制造商料号、数量。采购与生产要用的是「本公司物料库里的哪个物料」，这份对照过去靠工程师逐行手查。AutoBOM 把它做成一条可追溯的流水线：

1. **导入**：上传客户的 BOM 工作簿（或由外部程序提交结构化 JSON），按导入配置解析成规范的行。
2. **匹配**：拿每一行的料号、参数与描述，在物料库里找候选物料，排序、给分、写明依据；规则库、客户真值表与匹配方案参与其中。
3. **复核**：工程师在复核台逐行确认、手工绑定、驳回或忽略；每一条结论都被记录，换版重跑时自动沿用。
4. **导出与流转**：导出转化结果（标准表、自定义模板、交付包），往后接成本与报价，以及与外部系统（Odoo、Jira、Confluence、Webhook）的联动。

它是一个**自己部署的 Web 应用**：数据在自己的 PostgreSQL 与对象存储里；界面、后台、导出文件与接口报错有六种语言；给外部程序留了带密钥、限流与用量统计的开放 API；仓库里的规则库可以直接用，物料库、真值表与示例 BOM 属于部署方自己的数据。

规模（2026-12-24 按仓库统计）：14 个业务模块、73 个业务集合、212 个路由处理文件、56 个页面、6 条队列、44 个权限点、76 条迁移；测试方面有 216 个单元与回归用例文件、100 个集成用例文件、70 个端到端用例文件。

## 一张图看完 {#at-a-glance}

```mermaid
flowchart TB
  subgraph browser[浏览器]
    WB[工作台页面]
    AD[Payload 后台]
    SITE[官网与文档站]
  end
  subgraph ext[外部程序]
    ERP[ERP / PLM / CI 脚本]
    ODOO[Odoo / Jira / Confluence]
    MSG[邮件与 IM 群机器人]
  end
  subgraph app[应用进程 Next.js]
    PAGE[页面与布局]
    API[应用路由 193 个处理文件]
    CMS[Payload 后台与 Local API]
    MOD[业务模块 14 个]
    LIB[平台层]
  end
  subgraph worker[Worker 进程]
    W[六条队列的消费者与定时循环]
  end
  PG[(PostgreSQL)]
  RD[(Redis / BullMQ)]
  S3[(对象存储)]

  WB --> PAGE
  WB --> API
  AD --> CMS
  ERP -->|开放 API| API
  ODOO -->|Webhook 与回调| API
  PAGE --> MOD
  API --> MOD
  CMS --> MOD
  MOD --> LIB
  LIB --> PG
  LIB --> S3
  API -.->|入队| RD
  RD --> W
  W --> MOD
  W --> MSG
  MOD -->|自动联动| ODOO
  SITE --- PAGE
```

三句话：

- **一个 Web 进程加一个 Worker 进程**，共用同一份代码、同一个数据库与 Redis。接口只做受理，耗时的解析、匹配、导出、投递都在 Worker 里。
- **业务都在模块里**。页面、路由、后台组件与 Worker 只是四种入口，都经过模块的公开入口调服务，集合（字段、访问控制、钩子）也定义在模块里。
- **平台层不认识业务**。数据库、队列、存储、权限、国际化这些能力放在 `src/lib`，它不引用任何业务模块，由守护测试强制。

## 技术栈 {#stack}

| 层 | 技术 |
| --- | --- |
| 前端 | Next.js 16（App Router，React 19，TypeScript 严格模式）；不使用 UI 组件框架，样式是一份手写的 CSS |
| 应用与后台 | Payload CMS 3：数据建模（73 个业务集合、1 个全局配置）、Local API、`/admin` 管理面板；`@payloadcms/db-postgres` 与 `@payloadcms/richtext-lexical` 同版本 |
| 数据库 | PostgreSQL 16（`pg_trgm` 扩展），经 `pg` 连接；表结构只经迁移创建与升级 |
| 队列 | Redis 7 加 BullMQ，六条队列：import、matching、export、notification、quotation、maintenance |
| 对象存储 | 标准 S3 接口（自带的 Compose 文件提供 RustFS，任何 S3 兼容服务都可以）；未配置时退回本地目录 `storage/objects/` |
| 运行时 | Node.js `^22.23.5`、`^24.22.3` 或 `>=26.13.1`（Payload 3.94 的要求），pnpm 10 的 monorepo |
| 校验与表格 | zod（路由入参），exceljs（工作簿的读写） |
| 可观测性 | 健康检查 `GET /api/health`、Prometheus 指标 `GET /api/metrics`、运维台 <AppLink to="/admin/ops">运维台</AppLink>、数据维护台 |
| 测试 | Vitest（单元、回归与集成），Playwright（端到端） |

## 运行拓扑 {#topology}

```mermaid
flowchart LR
  subgraph host[一台或一组服务器]
    N[反向代理 nginx]
    subgraph web[Web 进程]
      NEXT[next start]
    end
    subgraph wk[Worker 进程]
      TSX[tsx src/worker/index.ts]
    end
    MIG[一次性命令 migrate / seed / backup]
  end
  PG[(PostgreSQL 16)]
  RD[(Redis 7)]
  S3[(S3 兼容对象存储)]
  U[使用者浏览器] --> N
  N --> NEXT
  NEXT --> PG
  NEXT --> RD
  NEXT --> S3
  TSX --> PG
  TSX --> RD
  TSX --> S3
  MIG --> PG
  MIG --> S3
```

- **Web 进程**：`pnpm dev`（开发）或 `pnpm build` 之后 `pnpm start`（生产）。渲染页面、处理全部 HTTP 接口、承载 Payload 后台。
- **Worker 进程**：`pnpm worker`。消费六条队列（每个队列默认并发 1），另有几个进程内的定时循环（任务外箱中继、复核提醒、定时报表、Webhook 超时兜底、用量额度提醒、每日维护）。**Worker 是必需的**：只起 Web 时，上传的任务会一直停在「排队中」。
- **一次性命令**：`pnpm migrate`（表结构）、`pnpm seed:dev`（角色与管理员）、各类导入命令、`pnpm backup` 与 `pnpm restore`、`pnpm loadtest`（压测）。
- **基础设施**：开发时 `docker compose up -d` 起 PostgreSQL、Redis 与 RustFS，应用跑在宿主机上；生产用 `docker-compose.prod.yml`，同一个镜像起 `migrate`、`web`、`worker` 三个服务。应用端口默认绑全部网卡，前面有反向代理时用 `WEB_BIND=127.0.0.1` 只绑回环地址。
- **多实例**：Web 可以开多个实例，限流、登录排队与定时调度都放在 Redis 里协调；Redis 不可用时队列与定时调度停摆，限流退回进程内（各实例各算各的）。Worker 的数量决定同一时间能并行多少后台任务。

生产环境的编排、反向代理、监控与备份见[生产环境](/deploy/production)。

## 仓库布局 {#repository}

```text
AutoBOM/
├─ apps/
│  ├─ web/                   # 应用：页面、接口、集合、Worker
│  │  ├─ src/app/
│  │  │  ├─ (site)/          # 官网：首页、产品、解决方案、部署与支持、在线演示
│  │  │  ├─ (auth)/          # 登录、注册、找回密码
│  │  │  ├─ (workbench)/     # 工作台的 45 个页面（登录后使用）
│  │  │  ├─ (payload)/       # Payload 后台（/admin）与自定义组件的挂载点
│  │  │  └─ api/             # 应用自己的接口：页面用的公共 API 与 /api/v1 开放 API
│  │  ├─ src/modules/<域>/    # 14 个业务模块：collections/ 集合配置，services/ 领域逻辑，index.ts 公开入口
│  │  ├─ src/lib/            # 平台层：数据库、队列、存储、权限、环境、国际化等
│  │  ├─ src/i18n/           # 六种语言的词典、接口报错译文
│  │  ├─ src/components/     # 跨页面复用的组件（含 admin/ 下后台的自定义组件）
│  │  ├─ src/worker/         # Worker：导入、匹配、导出、通知与 Webhook、额度、数据维护
│  │  ├─ src/migrations/     # 数据库迁移
│  │  ├─ scripts/            # 命令行工具：导入、种子、迁移、备份与恢复、压测、回归
│  │  └─ tests/              # 集成（Vitest）与端到端（Playwright）；单元用例与源码放在一起
│  └─ docs/                  # 本文档站（Docusaurus），构建产物挂在应用的 /docs
├─ packages/
│  ├─ core/                  # 零依赖的纯函数：匹配策略管线、置信分级、替代料判定、基准对比
│  └─ importers/             # 与框架无关的导入流水线（探测、解析、归一化、校验、汇总）
├─ integrations/
│  ├─ odoo/                  # Odoo 插件
│  └─ sdk/                   # 官方 SDK：Node 与 Python
├─ docs/releases/            # 每个版本的发布说明与更新日志
├─ json/                     # 规则库：分类、封装、参数算子、档位表（不含客户信息）
├─ samples/                  # 虚构示例数据包：物料库、真值表、示例 BOM 与清单（由代码生成，随仓库提供）
├─ Dockerfile                # 生产镜像（migrate、web、worker 共用）
├─ docker-compose.yml        # 开发用的基础设施
├─ docker-compose.prod.yml   # 生产部署编排
└─ .github/workflows/        # 持续集成、自动发布、文档站发布、代码扫描
```

示例数据包（`samples/`）是虚构的：客户、制造商、物料编码与料号都是编的，由 `apps/web/src/lib/samples/samplePack/` 里的代码生成，随仓库与生产镜像提供。在线演示、上传页的示例与本地试用都靠它。真实业务使用的物料库、真值表与客户名单不随仓库提供：部署方用导入命令或后台导入自己的文件，格式见[导入文件的格式](/dev/import-formats)。

## 分层与职责 {#layers}

| 层 | 放什么 | 不放什么 |
| --- | --- | --- |
| **页面**（三个路由组）与后台的自定义组件 | 取数、展示、入口控制。页面用 Local API 取数时必须带 `user` 并显式关掉 `overrideAccess`，集合的访问控制才生效 | 业务规则、耗时计算 |
| **接口路由** `src/app/api` | 入参校验、权限判断、拼响应；保持轻薄 | 业务逻辑（调对应模块的服务） |
| **业务模块** `src/modules/<域>` | 本域的集合配置（字段、访问控制、钩子）与领域服务；页面、接口、后台与 Worker 共用 | 与请求绑定的东西 |
| **平台层** `src/lib` | 数据库、队列、对象存储、环境变量、权限全集、国际化、访问策略 | 业务规则 |
| **Worker** `src/worker` | 耗时任务的执行与状态回写 | HTTP 请求处理、业务规则 |
| **共享包** `packages` | 纯函数：匹配的核心算法与导入流水线 | 框架、数据库、副作用 |

依赖只能自上而下：页面、路由、Worker 与后台组件依赖模块，模块依赖平台层与共享包，平台层依赖共享包，共享包不依赖应用里的任何东西。

## 十四个业务模块 {#modules}

一个业务域的集合与领域服务放在同一个模块目录里，改一件事不用跨目录找代码。

| 模块 | 一句话职责 | 主要页面 |
| --- | --- | --- |
| `bom` | BOM 与行、生命周期（冻结、交付、归档）、换版对比与结论沿用、转换对比、两个上传文件的对比、对比记录与取舍、合并与拆分、导出模板与导出引擎 | BOM 转化、BOM 详情、换版对比、转换对比、对比记录、合并 BOM、导出模板 |
| `solder` | 焊接板与焊接进度（BOM焊接）：贴装坐标、BOM 表、板框 DXF 或 ibom 导出网页拼成可交互的焊接辅助视图，进度按人分开记 | BOM焊接、板子工作台 |
| `conversion` | 导入任务与暂存、文件库、后台数据导入与回滚、导入配置、转化方案、交付包 | 导入任务详情、导入配置、转化方案 |
| `matching` | 匹配运行与候选、匹配方案、两个规则版本的逐行比较（发布前仿真的计算）、黄金基准 | 匹配记录 |
| `rules` | 规则版本及其生命周期、分类与封装规则、正则算子、个人规则、客户真值表、发布前仿真的留档与发布门槛 | 规则中心、我的正则规则、后台的规则分组（规则版本、仿真记录、仿真逐行差异） |
| `review` | 复核队列、行结论、四眼审批、行评论、结论沿用 | 复核队列、复核台 |
| `materials` | 物料库（系统库与账号的私有库）、物料、参数、别名、匹配用的物料目录范围、数据治理、变更申请 | 物料检索、我的物料库、物料详情、数据治理 |
| `customers` | 客户、客户编码与偏好、项目 | 项目 |
| `quotation` | 价格表、汇率、报价条款、报价单、批量报价与导出；加工费与可制造性评审跟着计价走 | 报价单 |
| `processingFee` | 加工费规则库的版本（草稿 / 现行 / 归档）、可制造性检查项、加工费用代码的人工映射 | 加工费规则库 |
| `identity` | 账号、角色、登录加固、两步验证、单点登录 | 登录、账号安全 |
| `integrations` | 开放 API 的转化、外部连接、Odoo / Jira / Confluence 连接器、自动联动、遥测 | 后台的开放集成台 |
| `notify` | 站内通知与邮件出口（叶子模块） | 通知中心 |
| `platform` | 审计、API 密钥与用量、任务外箱、Webhook、数据维护、定时报表、媒体、系统设置（叶子模块） | 后台的运维台、数据维护台、审计日志 |

模块之间的引用方向（都经对方的公开入口；下图省略了「除两个叶子模块外都引用 `platform`」这一组边）：

```mermaid
flowchart TB
  integrations --> conversion
  integrations --> bom
  integrations --> matching
  integrations --> notify
  conversion --> bom
  conversion --> identity
  conversion --> matching
  conversion --> quotation
  conversion --> review
  conversion --> rules
  rules --> matching
  bom --> matching
  review --> notify
  integrations --> materials
  conversion --> materials
  matching --> materials
  bom --> materials
  quotation --> materials
  materials --> notify
  customers
  solder
  notify
  platform
```

三条规矩，由架构守护用例 `src/lib/architecture.test.ts` 强制（每次 `pnpm verify:fixtures` 与持续集成都会跑，没有豁免）：

1. **平台层不引用业务模块**，共享包不引用框架与应用。
2. **引用别的模块只走它的 `index.ts`**（浏览器里的客户端组件只能走 `client.ts`，`client.ts` 自己也不许把 Node、数据库与导入器包带进浏览器），不深入对方内部；入口缺什么导出就在入口上补。
3. **模块入口之间不成环，`payload.config` 只在用到时才加载**：配置会引入每一个模块的集合，模块或平台文件在顶层引入配置就会形成初始化环。

方向上，`platform` 与 `notify` 是叶子；`conversion` 在中间，串起导入、匹配、规则、复核与报价；`integrations` 在最上面，把转化能力开放给外部系统；`customers` 与 `solder` 只被页面、路由与 Worker（`solder` 还有 seed:demo 的演示板）使用，不被别的业务模块引用；`materials` 近乎叶子，只引用 `notify` 与 `platform`，同时向 `matching`、`conversion`、`bom`、`quotation` 与 `integrations` 提供两样东西：物料目录的查询范围（匹配只在一个库里找，见[匹配引擎](/dev/matching-engine#flow)）与按库收口的访问控制，别的那几个模块都不自己拼物料查询。

## 端到端主流程 {#main-flow}

### 能力链 {#capability-chain}

```mermaid
flowchart LR
  F["客户 BOM 工作簿"] --> P["解析与校验"]
  P --> M["匹配"]
  R["规则版本与真值表"] -.-> P
  R -.-> M
  MAT["物料库"] -.-> M
  M --> RV["人工复核"]
  RV --> EX["导出与交付"]
  EX --> QO["成本与报价"]
  RV --> INT["外部系统联动"]
```

### BOM 转化主线 {#bom-flow}

```mermaid
sequenceDiagram
  autonumber
  participant U as 用户
  participant A as 接口
  participant Q as 队列
  participant W as Worker
  participant D as 数据库

  U->>A: POST /api/bom/import（文件与客户）
  A->>D: 写 stored-files、import-jobs（queued）
  A->>Q: bom-import（经事务外箱）
  A-->>U: importJobId，status: queued
  Q->>W: 消费任务
  W->>D: 清理上一次尝试留下的半成品
  W->>W: 解析、归一化、校验、汇总
  W->>D: 写暂存行
  W->>D: 写 bom-files、bom-rows
  W->>D: 新建 matching-runs，绑定规则版本
  loop 每一行
    W->>D: 找候选，写 matching-candidates
  end
  W->>D: 回写行状态，沿用人工结论
  W->>W: 生成转化结果文件
  W->>D: import-jobs（completed，finalStats）
  U->>A: GET /api/import-jobs/{id}
  A-->>U: completed
```

上传接口只做三件事：把文件放进对象存储、建一条导入任务、入队，然后立即返回。解析、匹配、导出都在 Worker 里完成。重跑与重新解析走同一个匹配入口 `runMatchingForBomFile`，两条链路行为一致。开放 API 的两条转化入口汇入同一条链路：异步接口把 JSON 行存成来源文件后，建的就是与工作簿上传同一种导入任务，之后的暂存、匹配、自动导出、复核与通知完全相同。细节见[导入流水线](/dev/import-pipeline)、[匹配引擎](/dev/matching-engine)与[队列与 Worker](/dev/queues)。

### 规则怎么参与 {#rules-flow}

规则与真值表先导入成草稿版本，发布后在版本之间流转；每次匹配运行都先确定规则版本再开始，运行记录引用的版本写入后不再变化，所以历史运行永远可以对着当时的规则复现。发布之前可以在后台对草稿做仿真：样本 BOM 的行由草稿与线上版本各跑一遍匹配、逐行比较，这一次仿真留一份记录（谁、何时、哪些 BOM、多少行、匹配率怎么变、哪些行的结果变了），全程只读，不建匹配运行、不写候选。系统设置里可以打开发布门槛：没有一份仍然算数的仿真、或匹配率下降超过允许的幅度时拒绝发布，确有把握可以带原因越过，原因与依据的那份仿真记在版本上并写审计。真值表按客户取用：位号命中记录时，记录里的期望物料作为高分候选，类别与封装参与加减分。

### 复核与结论 {#review-flow}

匹配完成后的行进入复核队列。复核台支持领取、分派、分诊、逐行确认、手工绑定、批量结论、四眼审批与行评论；每一条结论带确认人与时间并写审计。重跑匹配时，候选序列没有变化的行自动沿用上一轮的人工结论。客户偏好里的「严格按原厂料号」「替代料需重点复核」在这里生效。

### 导出、报价与联动 {#export-flow}

确认后的 BOM 可以按标准表、自定义导出模板或交付包导出，导出的工作表名、列头与取值跟随导出语言（默认跟随界面语言）。成本与报价建立在这条链路的后端：价格表与汇率批量导入，报价单按 BOM 生成、可以重新计价，批量报价与导出是队列任务。外部联动有两类入口：外部程序用 API 密钥调开放 API；或者配置 Webhook 与连接器，让转化完成、交付、审批通过等事件推到外部系统，转化完成后还可以自动把结果回写到 Odoo。细节见[开放 API 网关](/dev/open-api)与[企业集成](/dev/integrations)。

## 贯穿全局的设计原则 {#principles}

1. **模块化单体，边界靠测试守**。不拆微服务，但模块之间的依赖方向由守护用例强制，入口之间不成环。
2. **追溯链不断**。原始文件、文件库记录、导入任务、暂存记录、正式记录、规则版本、匹配运行、候选、人工结论、审计日志逐段相连；历史候选与人工结论只追加、不覆盖。见[数据模型](/dev/data-model)。
3. **耗时的工作进队列，入队与业务写入同一个事务**。「业务写库成功、入队失败」由事务任务外箱解决；任务编号跟着这一次的工作走；Worker 执行前先清理上一次的半成品。
4. **规则带版本，运行绑定版本**。已发布的版本不原地修改，要改就新建草稿或新版本；匹配质量有锁定的黄金基准，回退会立刻失败。
5. **权限是「权限点、角色、数据范围」三层，全集只在一处定义**。`admin` 角色始终全权，其余角色由权限集与客户范围决定；Local API 不显式关掉 `overrideAccess` 就是不鉴权。见[权限、访问控制与审计](/dev/access-control)。
6. **结果可解释**。每个候选带一句依据与一份得分明细；未匹配的行写明原因。
7. **接口失败有一致的契约**。公开错误只回文案，意外错误不回服务端原文、回通用文案与追踪号。见[后端架构](/dev/backend)。
8. **六种语言，新增文字一起加**。界面词典、后台叫法、接口报错、帮助中心都有守护，缺了会失败。见[国际化](/dev/i18n)。
9. **应用自带的表随代码走，业务数据由部署方导入**。运行时代码不读私有的数据目录；演示与用例用的示例数据是一份虚构的示例数据包（`samples/`），没有私有数据时安装与测试照常工作。
10. **验证分层**。单元与回归（`pnpm verify:fixtures`，不依赖数据库）→ 集成（真实数据库与队列）→ 端到端（生产模式起应用）；较大的改动另做反向验证：故意改坏一处，确认对应的守护会报错。

## 从哪里开始读 {#where-to-start}

| 想做什么 | 先读 | 再看 |
| --- | --- | --- |
| 跑起来 | [快速开始](/quickstart) | [配置项](/dev/configuration) |
| 理解一份 BOM 的流转 | 本页的 BOM 转化主线 | [导入流水线](/dev/import-pipeline)、[匹配引擎](/dev/matching-engine) |
| 改一个集合或加字段 | [数据模型](/dev/data-model) | 对应模块的 `collections/` 与 `src/migrations/` |
| 加一个接口 | [后端架构](/dev/backend)的错误契约与三层接口 | [API 总览](/api/overview) |
| 加或改一个页面 | [前端架构](/dev/frontend) | 对应的 `app/(workbench)/` 目录 |
| 加一个后台任务 | [队列与 Worker](/dev/queues) | `src/worker/` 与 `lib/queue/` |
| 接入外部系统 | [开放 API 网关](/dev/open-api)、[企业集成](/dev/integrations) | `integrations/sdk` |
| 部署与运维 | [生产环境](/deploy/production)、[升级与备份](/deploy/upgrade) | [可观测性](/dev/observability) |
| 参与开发 | [开发约定与测试](/dev/conventions) | [持续集成](/contribute/ci) |

## 已知边界 {#limits}

下面这些是有意不做或还没有做的，读代码时不要假设它们存在；完整的缺口清单与计划见[现状与路线图](/dev/status-roadmap)：

- 多级 BOM 只滚成本：子装配那一行的成本就是它展开出来的各行之和，不另加装配加工费；子 BOM 的引用只能逐行设置（详情页那一栏的下拉带搜索：不输入关键字时是当前页上的行与同一客户最近 200 份，输入后在这份 BOM 的全部行、同一客户的全部 BOM 里找，各只列前 50 条）；重新解析生成新的 BOM，行上的引用按「工作表 + 行号」带过去（带之前重新核对），换版上传沿用结论时不带引用。
- 复核的领取与分派由人发起，没有按负载自动分派；页面靠轮询或提交后刷新更新，没有实时推送。
- 权限到集合级与字段级中的少数几个字段，没有通用的字段级权限。
- 物料库属于单个账号，没有团队共用一份私有库的做法；库的修订号只是计数，不保存每一版的物料明细（v2.32.0 起，见[现状与路线图 › 已知缺口](/dev/status-roadmap#gaps)）。
- 通知类邮件与群机器人推送按账号上的「通知语言」写，不跟随界面语言；没有设置通知语言的账号收中文（见[国际化 › 邮件](/dev/i18n#mail)）。

## 相关页面 {#next}

- [前端架构](/dev/frontend)、[后端架构](/dev/backend)、[数据模型](/dev/data-model)：三个方向的详细说明
- [现状与路线图](/dev/status-roadmap)：做到了哪一步、还差什么、上线前要做什么
- [导入文件的格式](/dev/import-formats)、[导入流水线](/dev/import-pipeline)
- [匹配引擎](/dev/matching-engine)、[队列与 Worker](/dev/queues)
- [权限、访问控制与审计](/dev/access-control)、[安全设计](/dev/security)
- [开放 API 网关](/dev/open-api)、[企业集成](/dev/integrations)
- [可观测性](/dev/observability)、[后台定制](/dev/admin)
