# AutoBOM

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node.js-24.22.3%2B-339933?logo=node.js&logoColor=white)](package.json)
[![Release](https://img.shields.io/github/v/release/liguiqi3/AutoBOM?label=release)](https://github.com/liguiqi3/AutoBOM/releases)

**简体中文** ｜ [English](README.en.md)

**把成批的客户 BOM，变成可追溯的标准物料清单。** 开源（Apache-2.0）、可私有化部署的 BOM 转化与候选料匹配平台：上传客户 BOM（Excel），逐行标准化（类别、参数、封装），从物料库召回候选料并打分，工程师在复核台确认，导出带颜色标注与人工确认结果的转化结果。

为多客户、多批次的企业场景而建：每一步导入、匹配、复核都有记录，规则带版本，候选与人工确认只追加不覆盖；可以部署在企业内网，数据不出企业边界。

焊好一块板子也有看得见的工序：工作台里的「BOM焊接」把一块板子的元器件摆到可交互的板子图上，左边按「值 + 封装」分组勾焊接进度，右边是可以翻面、高亮的板子视图。输入是 Altium Designer 导出的贴装坐标（顶面与底面可各一份，可带 BOM 表与板框 DXF），或直接一个 InteractiveHtmlBom 导出的网页；点行与点板上的元件互相定位，↑↓ 移行、空格标记，进度每人每板一份。看板子与勾进度要「BOM焊接：查看」权限点，建板与删板要「BOM焊接：上传与删除」；`pnpm seed:demo` 会给试用账号建一块虚构的演示板，在线演示里可以直接打开看。

![工作台总览：待确认工作清单、最近导入与最近 BOM](docs/images/readme/overview-zh.webp)

## 截图

| BOM 转化（上传页，可以直接选示例文件） | 复核台（全键盘逐行处理） |
| --- | --- |
| ![上传页：选一份示例文件，上传前先预览解析](docs/images/readme/upload-zh.webp) | ![复核台：左边是待处理行，右边是候选与匹配依据](docs/images/readme/review-zh.webp) |
| **BOM 详情** | **官网首页** |
| ![BOM 详情：每一行的候选、状态与处理记录](docs/images/readme/bom-detail-zh.webp) | ![官网首页](docs/images/readme/home-zh.webp) |
| **BOM 换版对比（并排视图，像 Git Diff 的左右对照）** | **转换对比（原始 BOM 与转换后的物料并排，当前行带候选面板）** |
| ![换版对比：左边旧版、右边新版，换了值的格子高亮、里面变了的那几个词单独标出，新增行与删除行只出现在一侧](docs/images/readme/compare-zh.webp) | ![转换对比：左边是客户文件里的原始行，右边是转换后的物料，逐行决定替代还是保留原厂，窗口底下是当前行的候选面板](docs/images/readme/conversion-diff-zh.webp) |
| **对比记录（做过取舍的换版对比：表格上方是状态栏，页面底部是取舍记录）** | **对比记录的列表（侧栏「对比记录」：按类型与状态筛）** |
| ![对比记录：在换版对比上做过取舍之后，表格上方出现状态栏（进行中、已定几处 / 应定几处、「定稿」），页面底部列出每一处取舍与「撤销」](docs/images/readme/compare-record-zh.webp) | ![对比记录的列表：每一行是一份记录，带类型、状态与两边的版本，点「打开」回到对比页](docs/images/readme/compare-records-zh.webp) |
| **BOM焊接（板子工作台：左表右板，点行高亮、空格勾已焊）** | |
| ![BOM焊接：左边是按「值 + 封装」分组的 BOM 行（一行已勾「已焊」，一行正选中），右边是板子视图，选中那组的元器件一起高亮](docs/images/readme/solder-zh.webp) | |
| **手机上的总览（窗口宽 390：侧栏收进页头的菜单按钮，指标卡一行两张）** | **手机上的换版对比（结果视图：上面选版本，下面是六个数字）** |
| <img src="docs/images/readme/phone-overview-zh.webp" width="250" alt="手机上的总览：页头只有菜单按钮、页名、语言、通知与账号，往下是两列的指标卡与 BOM 对比的面板"> | <img src="docs/images/readme/phone-compare-zh.webp" width="250" alt="手机上的换版对比：基准版本与目标版本各一个下拉，往下是未变化、位号移动、变更、新增、删除与可沿用结论六个数字"> |

截图里是随仓库提供的虚构示例数据包（客户 ExampleWorks、Fernwood Instruments 与 Lakeshore Controls 的 BOM，在 v2.30.0 的界面上截的）；物料名称来自示例数据包里的物料库，中文示例 BOM 的描述也是中文，所以截图里有中文的数据。换版对比里的新版（控制板的第四版）也在示例数据包里，演示库里预置了这一对版本。对比记录的两张：在换版对比上做过取舍之后的整页，与「对比记录」的列表页。换版对比与对比记录的整页在更宽的窗口里截（中文 1920 宽、英文 2200 宽）：两边各五六列加一列操作按钮，1440 宽放不下、要横向滚动。「BOM焊接」的一张是演示板 ExampleWorks_ControlBoard_R03（pnpm seed:demo 给试用账号建的虚构板子）的板子工作台：左表勾了几行「已焊」、正选中一行看板上高亮，与换版对比一样在更宽的窗口里截（中文 1920 宽、英文 2200 宽）。最后两张是手机宽度（窗口 390）下的总览与换版对比，数据与前面相同。

## 立刻试用

- **在线试用**：<https://autobom.cn>，试用账号 `demo@autobom.cn`，口令 `Demo-5d57faeea265`（与官网「在线演示」页 <https://autobom.cn/demo> 上的相同）：只有普通用户权限，只能看到演示客户的数据；大家共用同一份数据，不保证保留。登录后先看「总览」里的「BOM 对比」面板：演示库里有一对现成的版本，点一下就并排看差异。
- **在自己的电脑上**（几分钟）：按下面的快速开始把系统跑起来，执行 `pnpm seed:dev` 建好初始管理员并登录；想直接看带数据的效果，再执行 `pnpm seed:demo`（约 25 秒，载入随仓库提供的虚构示例数据包与试用账号，默认 `demo@autobom.local` / `Demo@123456`，可以用环境变量换成自己的）。正式使用时导入自己的规则、物料库与真值表，见文档站的[快速开始](https://liguiqi3.github.io/AutoBOM/quickstart)。
- **示例 BOM**：仓库带一份虚构的示例数据包（`samples/`，客户、制造商、料号都是编的），「BOM 转化」页的「用示例文件试一试」里开箱就能选到五份示例 BOM，导入流程与手工上传完全一样。想换成自己的示例，把文件放进一个目录并用 `AUTOBOM_SAMPLE_BOM_DIR` 指过去。

## 能做什么

| 环节 | 说明 |
| --- | --- |
| BOM 导入 | 上传客户 BOM，行级解析与校验，原始文件与解析结果全程留档；上传前可预览解析，非标准表头用可视化导入配置解决，导入配置、匹配方案与导出模板可绑成转化方案一键套用 |
| 标准化与匹配 | 七个来源召回候选料（真值表、PN 精确 / 别名 / 模糊、参数签名、档位、描述关键词），再按封装、分类规则与制造商偏好打分，每条候选都有可读的命中原因；匹配方案可先试跑对比再设为客户的默认 |
| 人工复核 | 匹配完成的 BOM 进入复核队列：分诊定优先级与截止时间，领取或分派给同事，超期一眼可见；逐行确认或批量确认，确认记录只追加不覆盖；按权限点与客户范围授权 |
| 通知与提醒 | 任务完成、复核协作、四眼审批、超期提醒、开放 API 五类通知进页头的铃铛，点开直达对应的记录；分派、超期、评论提及、审批与 API 额度提醒另发邮件，可推企业微信 / 钉钉 / 飞书；截止前 24 小时与超期后每天由后台任务提醒，不用有人盯着队列 |
| 复核台 | 在一份 BOM 上全键盘逐行处理：↑↓ 选行、数字键确认候选、字母键驳回 / 待处理 / 忽略 / 重新打开，处理完自动跳到下一行；勾选多行批量下结论、做完可以撤销；行下可写内部备注与对客户的提问；导出带「人工确认结果」页 |
| BOM 对比与生命周期 | 两版 BOM 并排（像 Git Diff 的左右对照，换了值的格子高亮，格子里面变了的那几个词单独标出，有「上一处 / 下一处」与键盘操作）、逐行、按物料三种视图对比，未变化行的人工结论一键沿用（或上传时自动沿用）；转换对比把原始 BOM 与转换后的物料左右并排，逐行定替代还是保留原厂（当前行的候选面板里用数字键确认第几只）；也可以上传两个 Excel，先校验再对比、定了取舍导出合并结果；三个对比页上做过的取舍存成对比记录（可撤销、定稿后只读，侧栏有「对比记录」列表）；标记已交付、冻结、归档都有只读的状态流转记录；按行拆分与多文件合并不改动原 BOM。总览的「BOM 对比」面板里列着同一项目下现成的版本对，点一下就看 |
| BOM焊接 | 上传贴装坐标（可顶底各一份，可带 BOM 表与板框 DXF）或直接传 InteractiveHtmlBom 导出的网页，拼成可交互的焊接辅助视图：左边按「值 + 封装」分组勾进度，右边板子视图点行高亮、↑↓ 移行、空格标记，搜索与「面 / 已焊」筛选；进度每人每板一份，建板与删板写审计，删除连带删所有人的进度 |
| 项目、交付与报表 | 按项目（机型）归集同一客户的多份 BOM，按客户维护偏好（首选导出模板、复核时限、优选品牌、四眼审批）；生成交付包并记入交付台账；运营、质量与人员复核绩效报表，可按计划定时发送 |
| 成本与报价 | 价格表 / 价格条目 / 汇率批量导入，从 BOM 生成报价单（成本、加价、税、毛利与降本空间），批量报价，Excel 导出与客户版 PDF，重新计价后两次计价的逐行对比，多级 BOM 的成本按层级滚动 |
| 物料数据治理 | 缺失字段清单、重复物料合并、类目模板与制造商主数据、物料变更申请审批 |
| 导出 | 生成带颜色标注的转化结果，可追溯到具体的规则版本与匹配批次；自定义导出模板用可视化设计器维护 |
| 外部系统联动 | 转化结果同步到 Odoo / Jira / Confluence，转化完成后可自动联动、失败可重试；自建系统订阅出站 Webhook（HMAC 签名）；仓库自带 Odoo 17 / 18 插件，可从 Odoo 清单发起转化 |
| 开放 API | API 密钥调用（作用域、限流、每日转化额度、幂等），附 OpenAPI 文档与 Python / Node SDK |
| 规则管理 | 分类规则与正则规则带版本发布，历史批次始终对应当时使用的版本；发布门禁、发布前模拟、基准与规则质量 |
| 安全 | 两步验证、企业单点登录（OIDC）、服务端会话可随时撤销；角色由权限点与数据范围组成，新增角色不用改代码 |
| 运维 | 健康检查、Prometheus 指标、队列运维台、集成健康看板、数据维护台（存储对账与保留期清理） |
| 审计 | 登录、导入、匹配、复核、导出全部进入审计日志，支持按时间、操作者、对象检索，改前改后逐字段对比 |

## 技术栈

Next.js 16 App Router · React 19 · Payload CMS 3.94 · PostgreSQL 16 · Redis/BullMQ（六条队列）· S3 兼容对象存储（自带 RustFS）· pnpm monorepo（`apps/web` + `apps/docs` + `packages/core` + `packages/importers`，`integrations/` 下是 Odoo 插件与两套 SDK）

## 快速开始

```bash
pnpm install
docker compose up -d                       # PostgreSQL、Redis、对象存储（首次启动会建好存储桶）
cp apps/web/.env.example apps/web/.env     # 默认值对应上面启动的服务；PAYLOAD_SECRET 必须换掉
pnpm migrate                               # 建表
pnpm seed:dev                              # 管理员 admin@autobom.local / AutoBOM@123456 + 角色/客户
pnpm dev                                   # Web :3000（Payload /admin 同域可用）
pnpm worker                                # 队列消费者（独立进程：导入、匹配、导出、报价、通知、数据维护六条队列；不启动则上传后的任务一直排队）
```

打开 <http://localhost:3000>，用上面的初始账号登录。首次使用先导入基础数据（规则、物料库、真值表）：规则库随仓库提供，物料库与真值表用自己的文件，按文档站的[快速开始](https://liguiqi3.github.io/AutoBOM/quickstart)导入，十条命令走完第一单。初始账号的口令是写在文档里的公开默认口令，只在自己的电脑上用：生产环境拒绝用它登录，部署到公网之前要先设一个自己的（见下面「生产部署」）。

`pnpm migrate` 之后执行 `pnpm seed:demo` 可以建好试用账号 `demo@autobom.local` / `Demo@123456`，载入随仓库提供的虚构示例数据包（规则、837 种物料、40 条真值、四份示例 BOM，约 25 秒），并把 `json/` 下三个规则文件合并成一个已发布版本。换成自己的文件时用环境变量改位置（见「部署与运维 → 在线演示」）。它只在自己的试用库或专门的演示库里执行。

需要 Node.js 24.22.3 或以上（22.x 要 22.23.5 以上、26.x 要 26.13.1 以上，与 `package.json` 的 `engines` 一致）、pnpm 10（corepack 自动安装）。无 Docker 的 Windows 机器见 [apps/web/README.local-dev.md](apps/web/README.local-dev.md)（隔离便携 PostgreSQL 方案）。

**生产部署**用根目录的 `docker-compose.prod.yml`：应用以非 root 用户运行在镜像里，迁移、对象存储、健康检查都已编排好。首次初始化之前，先在 `.env.production` 里把 `AUTOBOM_ADMIN_PASSWORD` 设成自己的口令：生产环境不肯用文档里公开的默认口令——拿它登录会被拒绝，也不能把它设成任何账号的口令。没配邮件服务时注册入口自动收起，没配短信服务时登录页只有密码登录；配好之后入口自己回来。

```bash
cp .env.production.example .env.production       # 填写口令、PAYLOAD_SECRET、对外地址
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

完整的配置、反向代理、升级与备份见文档站的[部署与运维](https://liguiqi3.github.io/AutoBOM/deploy/docker-compose)。环境变量模板：`apps/web/.env.example`（必需 `DATABASE_URL`/`PAYLOAD_SECRET`，缺失时启动即报错；对象存储未配置时降级到本地目录）。

> 文档站（`liguiqi3.github.io/AutoBOM`）由流水线发布到 GitHub Pages；发布之前可以直接读 `apps/docs/docs/` 下的源文件。

## 从程序里调用

对外接口分三层：页面用的公共 API、Payload 自带的 REST、以及给程序调用的开放 API（`/api/v1`）。开放 API 用 API 密钥调用，带作用域、每分钟限流、每日转化额度与幂等键，附 OpenAPI 文档（`GET /api/v1/openapi.json`）与两套零依赖的 SDK：

- Python（3.8+，仅标准库）：把 `integrations/sdk/python/autobom/` 拷进项目或加入 `PYTHONPATH`，无需 `pip install`
- Node.js / TypeScript（仅内置 `fetch`）：把 `integrations/sdk/node/index.ts` 拷进项目，Node 22.6+ 可直接运行 `.ts`

接口清单见文档站的 [API 参考](https://liguiqi3.github.io/AutoBOM/api/overview)，调用规则（认证、限流、幂等、Webhook 验签）见[开放 API 使用规范](https://liguiqi3.github.io/AutoBOM/api/open-api)。

## 开源与共建

AutoBOM 按 [Apache-2.0](LICENSE) 开源：商用、修改、分发都可以，可以整个部署在自己的内网里。代码之外，路线也是公开的——文档站的[「现状与路线图」](https://liguiqi3.github.io/AutoBOM/dev/status-roadmap)写着做完的、在做的与已知的缺口，做完一轮发布一个版本。

| 想做的事 | 从哪里开始 |
| --- | --- |
| 报缺陷、提功能建议 | [Issues](https://github.com/liguiqi3/AutoBOM/issues/new/choose)（有现成的模板；带上一份去掉客户信息的 BOM 样本，定位得最快） |
| 贡献代码、匹配规则或文档 | [CONTRIBUTING.md](CONTRIBUTING.md)：协作流程、提交规范、自检命令 |
| 把转化能力接进自己的 PLM / ERP / MES | 开放 API、出站 Webhook 与仓库自带的 Odoo 插件；要接别的系统，欢迎在仓库里一起做 |
| 关心接下来做什么 | 文档站的[「现状与路线图」](https://liguiqi3.github.io/AutoBOM/dev/status-roadmap)写着做完的、在做的与已知的缺口；想先要哪个能力，到 Issues 里说 |
| 自己部署遇到问题 | 文档站的[部署与运维](https://liguiqi3.github.io/AutoBOM/deploy/docker-compose)与[常见问题](https://liguiqi3.github.io/AutoBOM/user-guide/faq) |
| 发现安全漏洞 | 按[安全策略](SECURITY.md)私下反馈 |

项目的文档与提交说明用中文（类型前缀用英文）；英文文档站与英文帮助中心是面向英文界面使用者的译本。

## 持续集成与发布

向 `main` 的推送与 Pull Request 会在 GitHub Actions 上跑完整检查：类型、Lint、导入器回归与架构守护、文档站与应用构建、空库迁移后的集成测试、真实对象存储上生产模式的端到端测试、Odoo 官方镜像上的插件安装与互操作、生产镜像构建与冒烟；功能分支的推送只跑质量检查与测试，只改文档的推送不触发。合并到 `main` 后由 [semantic-release](https://semantic-release.gitbook.io/) 根据提交信息自动确定版本号、更新[更新日志](docs/releases/CHANGELOG.md)并发布 GitHub Release。

提交信息遵循 Conventional Commits（`feat:`、`fix:`、`docs:` …，类型前缀用英文，标题与正文用中文），详见[提交规范与自动发布](https://liguiqi3.github.io/AutoBOM/contribute/commits-releases)与[持续集成](https://liguiqi3.github.io/AutoBOM/contribute/ci)。

## 常用命令

```bash
pnpm typecheck && pnpm lint                    # 交付基线
pnpm --dir apps/web verify:fixtures            # 不依赖数据库的单元测试、导入器回归与架构守护
pnpm --dir apps/web test:int                   # 集成测试（连同单元测试；需数据库、Redis 与对象存储）
pnpm test:e2e                                  # 端到端（默认自己启动开发模式的应用，Worker 要另起；PLAYWRIGHT_NO_WEBSERVER=1 时对接已启动的应用）
pnpm docs                                      # 文档站本地预览 :3001
# 数据导入（CLI，与 Web 后台「导入任务」列表上方的数据导入面板等价：/admin/collections/import-jobs）
# 规则库随仓库提供；物料库与真值表用自己的文件（格式见文档站的快速开始）
pnpm import:rules -- --file ../../json/base_class.json
pnpm import:rules -- --file ../../json/Package_All_Lib.json
pnpm import:rules -- --file ../../json/base_patterns.json
pnpm import:materials:fast -- --file <物料库.xlsx>
pnpm import:truth -- --file <真值表.xlsx>
pnpm import:bom -- --file <BOM.xlsx> --customer <客户 ID>       # 导入一份 BOM（经队列，需 Worker）
pnpm demo:bom -- --file <BOM.xlsx> --customer <客户编码>        # 全链路直跑（无需 Redis）
pnpm fixture:batch                                             # 历史样本批量回归（维护者的私有样本，清单 test_bom/fixture-batch.json）
pnpm --dir apps/web samples:build                              # 重新生成虚构示例数据包（改了生成器之后跑，见 samples/README.md）
```

## 文档

| 文档 | 内容 |
| --- | --- |
| [文档站](https://liguiqi3.github.io/AutoBOM/) | 用户手册、API 参考与开放 API 使用规范、架构与数据模型、部署运维、参与贡献（源文件在 `apps/docs/docs/`，英文在 `apps/docs/i18n/en/`） |
| [docs/文档规范.md](docs/文档规范.md) | 文档规范：语言、各类文档的分工、写法、术语与交付前的检查 |
| [docs/releases/](docs/releases) | 每个版本的中文发布说明（最新发布的是 [v2.32.0](docs/releases/2026-12-23-v2.32.0.md)（2026-12-23，物料库：每个账号自己的物料数据——系统物料库之外可以建自己的私有物料库、导入自己的物料表，上传 BOM 时选对着哪个库匹配，候选只来自这个库，别人看不到你库里的物料）；上一版 [v2.31.1](docs/releases/2026-12-22-v2.31.1.md)（2026-12-22，补丁：登录页图标与布局对齐、全站复选框与页头图标统一、上传表单宽屏三列，附演示账号并发压测报告）；上一版 [v2.31.0](docs/releases/2026-12-21-v2.31.0.md)（2026-12-21，BOM 焊接的板子工作台加可拖动的左右分隔栏与浏览器全屏查看）；上一版 [v2.30.1](docs/releases/2026-12-21-v2.30.1.md)（2026-12-21，补丁：语言下拉对齐按钮、主题切换改成图标按钮、BOM 焊接上传表单对齐）；上一版 [v2.30.0](docs/releases/2026-12-21-v2.30.0.md)（2026-12-21，用户资料、自助注册与企业登录——资料字段与头像、用户 ID、物料收藏与我的 BOM；自助注册（条款页、邮箱或短信验证码、邀请码、蜜罐）；后台可配多家的企业登录（OIDC 发现文档、OAuth 2 + PKCE、OAuth 1.0a）与账号安全页的企业账号块）；上一版 [v2.29.0](docs/releases/2026-12-21-v2.29.0.md)（2026-12-21，BOM焊接（下）——官网首页的「BOM焊接」专节与演示、在线演示页的三步走查、产品页的主推卡、文档与帮助中心补板框 DXF 导出步骤、README 的焊接截图）；上一版 [v2.28.0](docs/releases/2026-12-21-v2.28.0.md)（2026-12-21，开放接口与文件管理——文件库、两个上传文件的直接对比、对比记录的导出与按批撤销、BOM焊接的开放接口与可嵌入的查看器（嵌入令牌））；上一版 [v2.27.0](docs/releases/2026-12-21-v2.27.0.md)（2026-12-21，BOM焊接（上）——贴装坐标 / BOM / 板框的解析、可交互的板子视图（InteractiveHtmlBom）与按人记的焊接进度）；上一版 [v2.26.0](docs/releases/2026-12-21-v2.26.0.md)（2026-12-21，加工费规则库与可制造性评审（DFM）——物料库多读三列并拆出采购成本与加工费，规则库自成版本可维护，报价单带出加工费与可制造性调整）；上一版 [v2.25.0](docs/releases/2026-12-20-v2.25.0.md)（2026-12-20，物料复用率：按人工复核的结论记下哪份 BOM 用了哪只物料——物料详情的复用块、物料列表的复用次数与排序、治理页的复用率页签、BOM 详情的复用率，使用记录经开放接口提供）；上一版 [v2.24.2](docs/releases/2026-12-20-v2.24.2.md)（2026-12-20，补丁：官网在文字更宽的系统字体下不再出横向滚动，页头按这一行实际放不放得下分三档）；上一版 [v2.24.1](docs/releases/2026-12-19-v2.24.1.md)（2026-12-19，补丁：工作台侧栏底栏的主题按钮在英、日、法、德文里不再被裁掉，底栏钉在侧栏底部、不用滚动就看得见）；上一版 [v2.24.0](docs/releases/2026-12-19-v2.24.0.md)（2026-12-19，官网与登录页的页头右上角对齐工作台控件、页头的语言切换器改成自绘的下拉列表、主题三选一（浅色 / 自动〔跟随系统〕/ 深色）、官网的圆角与边框对齐工作台的设计变量）；上一版 [v2.23.1](docs/releases/2026-12-19-v2.23.1.md)（2026-12-19，补丁：导入器包对核心包的依赖写进锁文件——全新克隆与持续集成里装不了依赖，v2.23.0 因此没有上线）；上一版 [v2.23.0](docs/releases/2026-12-19-v2.23.0.md)（2026-12-19，物料编码换成 AB 编号（导入时按规则换号、已导入的库由一条迁移换好，原编号只留在内部字段里）、导出的 Excel 里内部列默认隐藏、企业单点登录的协议层加固，同版修掉深色模式下原生下拉弹出的选项列表看不清）；上一版 [v2.22.1](docs/releases/2026-12-19-v2.22.1.md)（同日发布，补丁：换版对比页在没有层的 BOM 上不再出「贴装层」一条——v2.22.0 发布之后重截截图时看出来的）；上一版 [v2.22.0](docs/releases/2026-12-18-v2.22.0.md)（2026-12-18，PCB 贴装层（BOM 详情页按层看、按层分组、按层导出，换版对比页按层看，导出模板多两个数据源，开放接口按层取行；层号按行上「层」一栏的写法现算、不落库），同版修掉导出任务只读前 2000 条与 Local API 多字段排序写成字符串时不生效两处缺陷）；上一版 [v2.21.0](docs/releases/2026-12-18-v2.21.0.md)（同日发布，对比的开放接口与沿用结论时带上子 BOM 的引用（换版对比、沿用结论、对比记录与逐处取舍都能经 /api/v1 调用，两套 SDK 跟上；换版上传时勾了自动沿用、在对比页沿用结论或逐行点「保留原始」，被沿用那一行在旧版上引用的子 BOM 一起带到新版的同一行））；上一版 [v2.20.1](docs/releases/2026-12-18-v2.20.1.md)（2026-12-18，对比页操作列里的按钮不再被格子的宽度上限裁掉（换版对比每一行多了「保留原始 / 确认更改」之后，排在最后的「复核此行」在英文界面里看不见））；再上一版 [v2.20.0](docs/releases/2026-12-18-v2.20.0.md)（2026-12-18，对比结果的保存与逐项取舍（三个对比页上做过的取舍存成对比记录，逐处可以撤销、可以定稿，侧栏有「对比记录」列表）、仓库公开之后的脱敏复查（公开历史按补强后的规则重新生成，密钥与敏感信息的检查进提交前钩子与持续集成）与文档站过宽表格的修复）；再上一版 [v2.19.1](docs/releases/2026-12-17-v2.19.1.md)（2026-12-17，手机上页头里放不下的页名带省略号收住、对比页选版本的下拉改成短占位（整句说明放在表单底下））；再上一版 [v2.19.0](docs/releases/2026-12-17-v2.19.0.md)（2026-12-17，手机端适配（侧栏在宽屏下可收成只留图标、1200px 及以下变成抽屉、手机宽度下的页头与主要页面）、BOM 对比的入口（侧栏、总览的面板、对比页的起始面板）与演示案例（控制板的第四版）、官网的「BOM 对比」与「开放 API」两个专节）；再往前的 [v2.18.0](docs/releases/2026-12-16-v2.18.0.md)（2026-12-16，类 Git Diff 的 BOM 对比往前一步（换了值的格子里把变了的那几个词单独标出来；三个对比页有了当前行、「上一处 / 下一处」与键盘操作；转换对比的当前行带候选面板，数字键确认第几只），表单按内容定宽做完全站的收尾）；再往前的 [v2.17.0](docs/releases/2026-12-16-v2.17.0.md)（2026-12-16，类 Git Diff 的 BOM 对比（原始 BOM 与转换后的物料左右并排、逐格高亮，逐行定替代还是保留原厂；上传两个 Excel 先校验再对比，定了取舍导出合并结果；换版对比多一个默认的并排视图），表单里的下拉与输入框按内容定宽，品牌标记与浏览器标签页的图标换成新画的一幅 SVG）；再往前的 [v2.16.0](docs/releases/2026-12-16-v2.16.0.md)（2026-12-16，BOM 换版对比多一个「按物料」视图（每种物料前后两版的用量、位号与换料），对比结果可以导出 Excel）；再往前的 [v2.15.0](docs/releases/2026-12-15-v2.15.0.md)（2026-12-15，正式发布之后自动上线（GitHub 发版触发：Release 一发布就构建镜像，再经一把只能上线的部署密钥到服务器做备份、切换与健康核对，没通过就回退））；再往前的 [v2.14.1](docs/releases/2026-12-15-v2.14.1.md)（2026-12-15，示例清单里的反斜杠在 Linux 上也当成斜杠（只在 Windows 上写成反斜杠的示例清单受影响，仓库自带的示例数据包不受影响），另修掉保存正则前的回溯实测在机器忙的时候误判（拦截的门槛没有变））；再往前的 [v2.14.0](docs/releases/2026-12-15-v2.14.0.md)（2026-12-15，真值表的导入认「期望物料」一列、期望物料默认只用于核对（真值表的导入文件多认一列「期望物料」，对不上的行带着原因进暂存；匹配方案的「真值期望物料分」默认从 96 改成 0））；再往前的 [v2.13.0](docs/releases/2026-12-14-v2.13.0.md)（2026-12-14，耐压按规范写法比（`VDC` 与 `VRRM` 当同一个参数，交流是另一个量）、读得出大写的容值与电感单位、规则库的温度特性词表去掉单个字母）；再往前的 [v2.12.0](docs/releases/2026-12-14-v2.12.0.md)（2026-12-14，后台自定义页面的表格也接上列宽拖拽、补上 19 张表缺的样式）；更早的 [v2.11.0](docs/releases/2026-12-14-v2.11.0.md)（2026-12-14，详情页与工作台的表格也接上列宽拖拽（窄屏下收起的列照样能拖））；再往前的 [v2.10.0](docs/releases/2026-12-13-v2.10.0.md)（2026-12-13，「子 BOM」一栏的两个下拉可以按关键字找行与子 BOM（当前页之外的行、最近 200 份之外的子 BOM 都找得到））；再往前的 [v2.9.0](docs/releases/2026-12-13-v2.9.0.md)（2026-12-13，重新解析时带上子 BOM 的引用（重新解析出来的新 BOM 不再没有行上的引用））；更早的 [v2.8.0](docs/releases/2026-12-13-v2.8.0.md)（2026-12-13，子 BOM 引用的核对在后台表单与 Payload REST 上也排成了队（互相引用的环在保存这一头就被拦下），深层引用的耗时量出来了）；更早的 [v2.7.0](docs/releases/2026-12-13-v2.7.0.md)（2026-12-13，上线前收尾的两件小项：BOM 状态流转的报错补上六种语言，第四份示例登记客户）；更早的 [v2.6.0](docs/releases/2026-12-13-v2.6.0.md)（2026-12-13，做完上线前功能规划的第三组「成本与报价的延伸」：报价单的客户版可以导出 PDF、重新计价之后能逐行对比两次计价、BOM 的行可以引用子 BOM（报价时成本按层级滚上来））；更早的 [v2.5.0](docs/releases/2026-12-12-v2.5.0.md)（通知按接收人的语言写：账号上可以选「通知语言」，邮件按收件人自己的语言写）与再往前的 [v2.4.1](docs/releases/2026-12-12-v2.4.1.md)（示例数据包补上电容的介质、生成器的模拟对齐匹配的现行口径）、[v2.4.0](docs/releases/2026-12-12-v2.4.0.md)（匹配的四条改动：分类规则的先后、模糊料号收紧、参数匹配的门槛、规则里的封装算子）、[v2.3.0](docs/releases/2026-12-12-v2.3.0.md)（做完上线前第一组功能里的「细节收口」）都在 2026-12-12 发布，[v2.2.0](docs/releases/2026-12-11-v2.2.0.md)（变更申请记下改动之前的值）与 [v2.1.0](docs/releases/2026-12-11-v2.1.0.md)（并入 v2.0.0 之后的十一轮改动）在 2026-12-11 发布，再上一个版本 [v2.0.0](docs/releases/2026-12-08-v2.0.0.md) 并入了 v1.0.1 – v2.8.0 十一个里程碑，[新功能总览](docs/releases/OVERVIEW-v1.0.1-v2.8.0.md)在这里；再往前的 [v1.0.0](docs/releases/2026-12-06-v1.0.0.md) 并入了 v0.33.0 – v0.44.0）与[更新日志](docs/releases/CHANGELOG.md) |
| [docs/adr/](docs/adr) | 架构决策记录 |

验收清单、产品需求、新旧对照的数字、旧数据迁移手册与部署计划是维护者的内部文档，不随公开仓库提供；产品方向与架构以文档站为准。

## 代码托管

| 平台 | 地址 | 说明 |
| --- | --- | --- |
| GitHub | <https://github.com/liguiqi3/AutoBOM> | 主仓库：Issue、Pull Request、发布以这里为准 |
| Gitee / GitLab | 建立镜像后在此处公布 | 仅作访问加速或内网镜像，不自动同步回主干 |

在镜像上使用或修改没有问题；要把贡献合并进主干，请到 GitHub 提 Pull Request，做法见 [GitLab 与 Gitee 协作](https://liguiqi3.github.io/AutoBOM/contribute/gitlab-gitee)。

## 协作规范

见 [AGENTS.md](AGENTS.md)：导入幂等、staging 先行、规则版本化、审计不可篡改；贡献者面向的注释/文档/PR 使用中文。参与本项目即表示同意遵守[行为准则](CODE_OF_CONDUCT.md)。

## 开源许可

本项目采用 [Apache License 2.0](LICENSE) 授权（版权所有 2026 Li Guiqi 及 AutoBOM 贡献者）。

- 商用、修改、分发、专利授权均允许，需保留 LICENSE 与 NOTICE 中的版权与归属声明
- 修改过的文件需显著标注；衍生分发需附带本协议副本
- 本仓库早期部分模板代码源自 Wanderson M. Pimenta 的 MIT 项目，归属见 [NOTICE](NOTICE)
- 「BOM焊接」的板子视图是上游 [InteractiveHtmlBom](https://github.com/openscopeproject/InteractiveHtmlBom) 的查看器（v2.12.0，MIT），文件原样入库、归属与逐文件校验和见 `apps/web/public/vendor/ibom-v2.12.0/NOTICE.md`
- 贡献即表示接受 Apache-2.0 条款（协议 §5）
