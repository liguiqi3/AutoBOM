---
title: 快速开始
description: 用 Docker Compose 在十分钟内把 AutoBOM 跑起来，并完成第一次 BOM 转化
sidebar_position: 1
---

import { AppLink } from '@site/src/components/AppLink';

本页带你从零把系统跑起来，并走完一次完整的「上传 → 匹配 → 确认 → 导出」。生产环境的详细配置见 [部署与运维](/deploy/docker-compose)。

## 前置条件 {#prerequisites}

- Docker 与 Docker Compose：用来跑数据库、缓存和对象存储
- Node.js 24.22.3 或以上（22.x 要 22.23.5 以上、26.x 要 26.13.1 以上）、pnpm 10：用来跑应用（`pnpm` 由 corepack 自动安装）
- 一份客户 BOM（`.xlsx` 或 `.xlsm`）和物料库表格：都用自己的（规则库与给演示、试用用的虚构示例数据包随仓库提供）。手头没有自己的文件，可以先用示例数据包把系统跑起来、走一遍流程，见[下一节](#demo)

## 启动 {#docker}

基础设施跑在容器里，应用跑在宿主机上：改代码后即时生效，日常使用和开发都最方便。

```bash
git clone https://github.com/liguiqi3/AutoBOM.git
cd AutoBOM
pnpm install
docker compose up -d                      # PostgreSQL、Redis、对象存储（首次启动会建好存储桶）
cp apps/web/.env.example apps/web/.env    # 默认值对应上面启动的服务；PAYLOAD_SECRET 必须换掉
pnpm migrate                              # 建表
pnpm seed:dev                             # 创建初始管理员 admin@autobom.local / AutoBOM@123456
pnpm dev                                  # 应用，http://localhost:3000
pnpm worker                               # 另开一个终端：处理导入、匹配、导出队列
```

| 地址 | 说明 |
| --- | --- |
| `http://localhost:3000` | 应用首页 |
| `http://localhost:3000/admin` | Payload 管理后台 |
| `http://localhost:3000/docs` | 文档站（就是你现在看的这份文档） |
| `http://localhost:9001` | 对象存储控制台（RustFS，账号 `autobom-dev` / `autobom-dev-secret`） |

表结构由 `pnpm migrate` 创建和升级。`.env` 里的 `PAYLOAD_DB_PUSH` 保持 `false` 即可；即使设成 `true`，也只有连接串指向库名以 `_push` 结尾的一次性库时才会按集合配置推送结构，本地开发库不会被推送改掉。见[配置项](/dev/configuration#db-push)。

必须同时运行 **worker**：上传后的解析、匹配和导出都在队列里异步执行，没有 worker 时任务会一直停在「排队中」。

没有 Docker 的机器（例如 Windows）见仓库里的 [`apps/web/README.local-dev.md`](https://github.com/liguiqi3/AutoBOM/blob/main/apps/web/README.local-dev.md)：用便携版 PostgreSQL 与 Redis 搭一套隔离环境，文件会存到本地目录。

想把应用也放进容器、按生产方式运行：看 [Docker Compose 启动](/deploy/docker-compose)。

## 初始账号 {#first-account}

上面的步骤已经用种子脚本创建了管理员 **`admin@autobom.local` / `AutoBOM@123456`**（账号与密码可用环境变量 `AUTOBOM_ADMIN_EMAIL` / `AUTOBOM_ADMIN_PASSWORD` 覆盖）。`pnpm seed:dev` 可以重复执行：补齐内置角色（仓库里有旧客户端名单 `json/Client_Name_Lib.json` 时也补客户，这份名单同样不随公开仓库提供）；已有的管理员只把角色对齐成系统管理员、把从没启用过的账号改成启用，口令不变（环境变量里换了新的口令才换），被人停用的账号也不会被重新启用。

:::warning 这是一个公开的默认密码
它只在自己的电脑上用。对外的部署（`NODE_ENV=production`）不肯用它：拿它登录会被拒绝，也不能把它设成任何账号的口令，部署时先在环境变量里设一个自己的 `AUTOBOM_ADMIN_PASSWORD`，见[生产环境](/deploy/production#first-run)。在自己的电脑上想换掉：登录后在后台「组织 → <AppLink to="/admin/collections/users">用户</AppLink>」里打开该账号、修改密码。
:::

## 只想先看看效果：载入演示数据 {#demo}

在 `pnpm migrate` 之后执行一条命令，就得到一个「已经有数据」的环境。它读的是随仓库提供的规则库（`json/`）与**虚构示例数据包**（仓库根目录的 `samples/`：物料库、真值表与五份示例 BOM，客户、制造商、料号都是编的），所以全新的克隆不用另外找文件：

```bash
pnpm seed:demo
```

它做下面这些事，每一步都可以重复执行：

- 建一个试用账号 **`demo@autobom.local` / `Demo@123456`**：只有普通用户权限，只能看到下面建的演示客户。账号与密码可以用环境变量 `AUTOBOM_DEMO_EMAIL` / `AUTOBOM_DEMO_PASSWORD` 改；密码只从环境变量读，不写进任何文件或数据库；
- 建演示客户（示例数据包里的三位虚构客户），以及演示项目——每份预置的示例 BOM 一个；清单里写了 `revisionOf` 的那一份是某个版本的新版本，归到那个版本的项目下（控制板的第四版归在第三版的项目里：同一项目下才有「现成可对比的版本对」）；
- 把 `json/` 下的三个规则文件导入，合并成**一个已发布的版本**（下一节说的「合并再发布」它替你做了）；
- 导入示例数据包里的物料库（837 种物料）与真值表（40 条）；
- 把示例清单 `samples/bom/samples.json` 里标了要预置的四份示例 BOM 走真实的导入与匹配导进来。标为 `reviewed` 的那一份（控制板第三版）把匹配上的行替你确认掉，首选并列的行除外（见下面的实测数字）；其余三份（控制板第四版、电源板、AVL）留在[复核队列](/user-guide/review-queue)里。多料号的第五份（Lakeshore Controls 的 IO 板）不预置：它在上传页的「推荐示例」里，选用之后客户自动换成 Lakeshore Controls，留给你自己导一次。

想换成自己的物料库、真值表与 BOM，用环境变量 `AUTOBOM_MATERIALS_FILE`、`AUTOBOM_TRUTH_FILE`、`AUTOBOM_SAMPLE_BOM_DIR` 指到它们的位置（自己的数据是业务数据，不要放进 `samples/`）。指定的文件不在时那一步跳过，并在输出里写明原因。

2026-12-17 在一台 Windows 开发机的空库上实测：从建库到演示数据载入完成，`pnpm migrate`、`pnpm seed:dev`、`pnpm seed:demo` 三条命令一共 80 秒（49 + 7 + 24），其中 `pnpm seed:demo` 24 秒（规则库 5 秒，物料库与真值表各不到一秒，四份 BOM 的导入与匹配各 2 到 3 秒）。载入后共 4 份示例 BOM、364 行：334 行自动匹配上了，30 行匹配不上、等人工处理。自动匹配上的行里，控制板第三版的 84 行已经替你确认；它另有 3 行的首选并列（同分的两只电阻只差公差，系统不替你挑），和其余三份的 247 行一起留在复核队列里等你处理——控制板第四版的 87 行也在其中，和第三版对比时，没变行的人工结论可以一键沿用过去。有 36 行带着两个候选，其中 17 行的两个候选分数相同（14 行算并列）。AVL 里另有 2 行是靠描述里的器件关键词找回来的，标为低置信。

:::warning 合并后的规则版本会发布出去
`seed:demo` 把三个规则文件合并成一个版本并发布，它成为「已发布版本里最新的一个」，之后的匹配都改用它。所以它只适合专门做演示或本地试用的库；在已经有自己的规则版本的正式库上不要执行。
:::

:::info 示例数据是编的
`samples/` 里的客户、制造商、物料编码与料号都是虚构的，只用来演示与试用。正式使用时导入自己的规则、物料库与真值表（见[准备数据](#prepare-data)）。想让自己的文件出现在上传页的示例里，见[在线演示](/deploy/production#demo)里「示例文件」一段。
:::

<AppLink to="/bom-import">BOM 转化</AppLink>页上的「用示例文件试一试」列的就是示例数据包里的五份示例 BOM，可以直接选一份来导，见[上传 BOM](/user-guide/bom-import#samples)。载入演示数据之后，总览的「BOM 对比」面板里有一对现成的版本（控制板的第三版与第四版），点一下就并排看差异，见[换版对比](/user-guide/bom-detail#version-compare)。想在官网放一个谁都能登录的在线演示，见[在线演示](/deploy/production#demo)。

## 准备数据 {#prepare-data}

系统需要三类基础数据才能完整工作。规则库与虚构示例数据包随仓库提供；正式使用时物料库与真值表要换成自己的文件。每类文件认哪些列名、哪些必填、什么情况下会被拒，见[导入文件的格式](/dev/import-formats)。

```bash
# 以下路径相对 apps/web 解析（脚本在该目录下运行）
# 1. 物料库（必需：候选料从这里来）
pnpm import:materials:fast -- --file ../../<物料库.xlsx>

# 2. 规则：分类、封装、正则算子分属三个文件，每个文件导入后是一个草稿版本
pnpm import:rules -- --file ../../json/base_class.json
pnpm import:rules -- --file ../../json/Package_All_Lib.json
pnpm import:rules -- --file ../../json/base_patterns.json

# 3. 真值表（可选：让历史确认过的位号直接命中）
pnpm import:truth -- --file "../../<真值表.xlsx>"
```

这些命令与后台「导入任务」页的上传面板等价，可重复执行：同一份文件按内容哈希识别，再导入一次会复用已有的版本，不会产生重复数据。

:::info 规则版本要发布后才生效
导入得到的是三个草稿，每个只含一类规则。到 <AppLink to="/admin/collections/rule-versions">规则版本</AppLink> 打开其中一个草稿，在页面上方的生命周期条里点「合并其它版本…」，勾选另外两个草稿，点「合并为新草稿」；合并出来的新草稿会自动打开，点「发布」，匹配才会使用它——发布要求分类、封装、算子三类齐全，单个文件的版本不能单独发布。系统在没有任何已发布版本时，会自动创建一个只含内置规则的初始版本，所以不导入规则也能先体验流程，只是候选会少很多。
:::

## 第一次转化 {#first-conversion}

1. **建客户**：管理员在 <AppLink to="/admin/collections/truth-records">客户真值表</AppLink> 列表上方的客户条里可直接新增客户，或通过 `POST /api/customers` 创建。
2. **上传**：打开 <AppLink to="/bom-import">BOM 转化</AppLink>，选择客户与文件，点击「上传并开始转化」。任务进入队列，几秒到一两分钟后完成（取决于行数）。也可以在页面的[「用示例文件试一试」](/user-guide/bom-import#samples)里选一份示例数据包里的示例。
3. **确认**：在 <AppLink to="/dashboard">工作台总览</AppLink> 的「待确认工作清单」里点「去确认」，逐行确认候选、驳回或手工绑定；也可以用「确认全部首选候选」一键处理。
4. **导出**：BOM 详情页点「生成导出」，完成后「下载转化结果」；要交给客户时点「生成交付包」，三页工作簿并记入[交付台账](/user-guide/deliveries-reports)。

每一步的细节见 [上传 BOM](/user-guide/bom-import)、[BOM 详情与人工确认](/user-guide/bom-detail)。手上同时有多份 BOM 要复核时，到[复核队列](/user-guide/review-queue)里按优先级和截止时间排队推进。

## 下一步 {#next}

- 想给不同客户的表格格式做适配：看 [规则中心](/user-guide/rules)里的「客户导入配置」，以及上传页的[转化方案](/user-guide/bom-import#conversion-profiles)。
- 想知道匹配是怎么算的、怎么调：看 [匹配引擎](/dev/matching-engine)与[匹配方案](/user-guide/matching-runs#matching-profiles)。
- 想让程序调用：看[开放 API 使用规范](/api/open-api)——API Key、作用域、限流与幂等，附带 Python / Node SDK。
- 想接 Odoo、Jira、Confluence 或自家的 MES / ERP：看[外部系统联动](/user-guide/integrations)。
- 想算成本、出报价：看[报价单](/user-guide/quotations)。
- 全部接口的入参与返回：看 [API 参考](/api/overview)。
- 想了解系统是怎么搭起来的、现在做到了哪一步、接下来要做什么：看 [系统架构](/dev/architecture)与[现状与路线图](/dev/status-roadmap)。
