---
title: 前端架构
description: "App Router 的路由组与页面分区、页面的取数与交互模式、组件与样式、国际化、Payload 后台定制、构建与打包注意点，以及前端的测试"
sidebar_position: 1.3
---

import { AppLink } from '@site/src/components/AppLink';

前端是 Next.js 16 的 App Router（React 19、TypeScript 严格模式），不使用任何 UI 组件框架，样式是一份手写的 CSS。页面全部跑在一个 Web 进程里，与 Worker 进程共用同一份代码（模块与仓库布局见[系统架构](/dev/architecture)，接口与模块的细节见[后端架构](/dev/backend)）。本页回答三个问题：页面有哪些、一页是怎么写出来的、改前端要注意什么。

## 总体形态 {#overview}

以服务端组件为主、客户端组件做交互。整个应用 208 个 tsx 文件里 87 个以 `use client` 开头；页面文件（55 个 `page.tsx`）几乎全部是服务端组件，交互逻辑抽到同目录的客户端组件（`BomImportForm.tsx`、`ReviewWorkbench.tsx` 这类）。

页面与接口的分工：**页面自己不写库**。取数有三条路，各举一个真实例子：

1. **服务端组件经业务模块的公开入口取数**。模块把查询包装成带访问控制的函数，页面只管渲染。例：复核台 `app/(workbench)/review/[bomId]/page.tsx` 调 `modules/review` 的 `loadReviewWorkbench`；物料详情页调 `modules/materials` 的 `loadMaterialDetail`；BOM 详情页调 `modules/bom` 的 `loadBomDetail`。
2. **服务端组件用 Payload Local API 直接查**（`getPayloadClient()` + `payload.find`）。适合一页聚合多个集合的场合。例：BOM 转化上传页 `app/(workbench)/bom-import/page.tsx` 用一个 `Promise.all` 并行取客户、最近任务、四类配置与项目；工作台总览的统计在 `src/lib/dashboard/stats.ts`，它直连 SQL 做聚合，同一份查询也供 Payload 后台的总览组件（`components/admin/Overview.tsx`）使用。用 Local API 时带上当前用户并显式 `overrideAccess: false`，让集合的访问控制生效（原因与规则见[权限、访问控制与审计](/dev/access-control)）。
3. **客户端组件 `fetch` 应用自己的 `/api/...` 路由**。写操作与需要交互反馈的读操作走这条路。例：上传表单 `BomImportForm.tsx` POST `/api/bom/import/preview`（上传前的解析预览）与 `/api/bom/import`（提交）；复核台的行结论 POST `/api/bom-rows/{行 ID}/review`。

写操作不发生在页面里：`app/api` 下的路由处理函数收请求、调对应模块的服务（212 个路由文件里有 52 个是 `/api/v1` 开放 API，157 个是页面用的公共 API，3 个是 Payload 自带的接口）。Payload 后台的增删改查走 Payload 自己的 REST，不经过应用路由。

错误兜底的惯例：查询包一层 `.catch(() => 空值)`，统计查不到就按 0 显示，不让整页报错；详情页查不到就 `notFound()`（返回真实的 HTTP 404，见下面的[路由组与布局](#route-groups)）。

渲染模式：57 个页面里 52 个写了 `export const dynamic = 'force-dynamic'`；没写的四个认证页与 Payload 生成的后台页也读 Cookie 与请求参数，实际同样是动态渲染。语言、登录态都由 Cookie 驱动，没有静态生成的内容页。

```mermaid
flowchart LR
  subgraph browser[浏览器]
    SC[服务端组件返回的 HTML]
    CC[客户端组件]
  end
  subgraph web[Web 进程]
    RSC[页面与布局 RSC]
    API[app api 路由]
    MOD[modules 模块服务]
    ADM[Payload 后台与 REST]
  end
  DB[(PostgreSQL)]
  SC --> RSC
  CC -->|fetch| API
  RSC --> MOD
  API --> MOD
  MOD --> DB
  ADM --> DB
```

## 路由组与布局 {#route-groups}

`src/app` 下没有根 `layout.tsx`，四个路由组各带自己的根布局（Next 的多根布局用法），每个布局自己渲染 `html` 与 `body`：

| 路由组 | 页面 | 职责 | 布局做的事 |
| --- | --- | --- | --- |
| `(site)` | 7 | 官网：首页、产品、能力详情、解决方案、部署与支持、发版计划、在线演示 | 按语言生成 `generateMetadata`；注入主题脚本与语言上下文 |
| `(auth)` | 4 | 登录、注册、注册条款、找回密码 | 不做登录守卫；右上角悬浮语言与主题切换（登录前可换） |
| `(workbench)` | 45 | 登录后的工作台 | `requireAuthenticatedUser()` 登录守卫；查未读通知数与系统设置（站点名、维护公告）；套 `WorkShell`（侧栏 + 页头 + 内容区） |
| `(payload)` | 1 | Payload 后台 `/admin` | Payload 生成的布局（不要手改）；另加一层 `layout.tsx` 门禁：已登录但没有 `admin.access` 权限点的账号显示「没有进入后台的权限」 |

四个布局共同的三件事：`<html lang>` 随界面语言变化；`ThemeScript` 在首帧之前读本机存储的 `autobom-theme`（浅色 / 跟随系统 / 深色，口径见下面的[主题](#theme)）解析出深浅写到 `<html>` 上（避免闪烁）；`I18nProvider` 把语言注入客户端上下文。工作台布局额外把登录人（只带展示字段与权限点）传给侧栏与页头。

辅助文件：

- `loading.tsx` 共 9 个（工作台总览、BOM 转化上传、复核队列、复核台、物料检索、匹配记录、我的正则规则、通知、帮助），内容是 `PageSkeleton` 骨架。BOM、物料、匹配运行与导入任务这几类详情页故意不挂骨架：`notFound()` 要能返回真实的 404，而不是被骨架盖住。
- `not-found.tsx` 共 3 个（官网、工作台、后台），渲染 `NotFoundPanel`。
- `src/proxy.ts` 是 `/admin` 的统一入口：没有会话 Cookie 访问后台任何页面就转到工作台登录页并带上原地址（`next`），登录后回到原处。全站只有工作台这一个登录页，Payload 自带的登录、退出页也被它转过去。

## 工作台导航与页面分区 {#navigation}

侧栏导航在 `src/components/SidebarNav.tsx` 里定义：一个 `navGroups` 数组声明了四个分组与每个入口的**权限点要求**。侧栏点进去的页面（<AppLink to="/review">复核队列</AppLink>、<AppLink to="/bom-import">BOM 转化</AppLink> 这些）就是下面清单里的工作台页面。四个分组对应词典的 `nav.group.workbench`（工作台）、`nav.group.rules`（规则配置）、`nav.group.pricing`（成本与报价）、`nav.group.admin`（后台管理）。每个入口要么 `'any'`（所有登录人可见），要么列出一组权限点（**全部满足**才显示）——权限点与集合访问控制、路由守卫用的是同一份 `lib/access`（44 个权限点的清单见[权限、访问控制与审计](/dev/access-control)）。规则配置与后台管理两组里指向 Payload 后台的入口，地址统一取自 `lib/adminRoutes.ts` 的 `ADMIN_ROUTES`，不手写。同一个文件还导出 `Breadcrumb`（页头的「站点名 / 当前页」），它按路径反查词典键。

按功能归类的页面清单（57 个 `page.tsx`）：

| 分区 | 页面 | 说明 |
| --- | --- | --- |
| 总览与转化主线 | `dashboard` | 总览：关键数字、待办工作清单、最近任务与最近 BOM |
| | `bom-import` | BOM 转化：上传（带解析预览）与最近的转化任务 |
| | `review` | 复核队列：按负责人、截止时间列出待复核的 BOM |
| | `review/[bomId]` | 复核台：在一份 BOM 上逐行确认，全键盘操作 |
| | `bom/[id]` | BOM 详情：行列表、候选、生命周期、审批、导出与标题下的子 BOM 一栏 |
| | `bom/compare` | 换版对比：新旧两版并排、逐行、按物料三种视图，旧版结论一键沿用；换了值的格子里逐字标记，「上一处 / 下一处」与键盘逐处走；顶部可切到「上传两个文件」先校验再对比；逐行取舍与整批沿用记进对比记录，表格上方是状态栏（进行中 / 已定稿、进度、「定稿」） |
| | `bom/compare/sessions` | 对比记录列表：按类型与状态筛、每页 20 条，点「打开」回到对应的对比页 |
| | `bom/[id]/diff` | 转换对比：原始行与转换后的物料左右并排，逐行定替代还是保留原厂；当前行在窗口底下带候选面板，数字键确认第几只 |
| | `bom/merge` | 合并 BOM：同一客户的多份 BOM 合成一份新 BOM |
| | `matching-runs` 与 `[id]` | 匹配记录列表与单次运行的候选明细 |
| | `import-jobs/[id]` | 导入任务详情：普通用户也能回来看自己触发的任务（任务列表本身在后台） |
| | `solder` 与 `[id]` | BOM焊接：上传贴装坐标、BOM 表或板框（或直接传 ibom 导出网页）建焊接板；板子工作台是可交互的焊接视图，焊接进度按人分开记 |
| 主数据与治理 | `materials` 与 `[id]` | 物料检索列表与物料详情（参数、别名、来源任务） |
| | `materials/governance` | 物料数据治理：完整度检查、变更申请与审批 |
| | `libraries` | 我的物料库：用得了的物料库（系统库在前，加上自己的私有库）、新建、改名、删除与下载示例物料工作簿；要「物料库：自建维护」 |
| | `projects` 与 `[id]` | 项目与客户偏好：项目主线、默认的四类配置 |
| | `my-rules` | 我的正则规则：登录人自己维护、可指定适用客户的参数算子 |
| 报价与报表 | `quotations` 与 `[id]` | 报价单列表与详情；列表页上有批量报价面板 |
| | `processing-fees` | 加工费规则库：版本的草稿 / 现行 / 已归档、整份编辑、统一上调、发布，与加工费代码的人工映射 |
| | `reports` | 运营指标、匹配质量与补库建议、复核绩效、交付台账与定时报表 |
| | `account/api-usage` | 我的 API 用量：名下密钥的每日额度与逐日用量 |
| 四类配置（各带列表、新建、编辑三页） | `import-profiles` ×3 | 导入配置：客户的表格怎么读成行 |
| | `matching-profiles` ×3 | 匹配方案：候选推荐策略、分值与过滤 |
| | `conversion-profiles` ×3 | 转化方案：导入配置 + 匹配方案 + 导出模板的一键组合 |
| | `export-templates` ×3 | 导出模板：交付结果工作簿的列与工作表 |
| 账号与帮助 | `account/security` | 账号安全：两步验证、恢复码、在线会话下线 |
| | `account/profile`、`account/my-boms`、`account/favorites` | 用户资料（头像与资料字段）、我的 BOM（「我上传的」与「我复核过的」两个页签）、物料收藏 |
| | `notifications` | 通知中心：站内通知、按分类筛选、渠道状态 |
| | `help` | 应用内帮助：六语用户指南与文档站入口 |
| 官网 | `(site)` 7 页 | 首页、产品与能力详情、解决方案、部署与支持、发版计划、在线演示（内容登记在 `src/lib/content/`） |
| 认证 | `(auth)` 4 页 | 登录（密码 / 验证码 / 单点登录）、注册、注册条款、找回密码 |
| 后台 | `(payload)/admin` 1 页 | Payload 后台的通配路由，自定义组件见[后台定制](/dev/admin) |

逐页的操作说明在用户手册各页（例如[复核队列](/user-guide/review-queue)、[复核台](/user-guide/review-workbench)、[BOM 详情](/user-guide/bom-detail)），本页只讲架构。

## 页面的典型写法 {#patterns}

### 列表页：筛选、分页、表格 {#lists}

列表页是服务端组件：筛选条件放在一个 GET `<form>` 里（提交后变成地址栏查询参数），页面从 `searchParams` 读条件、经 `lib/utils/pagination.ts` 的 `parsePagination` 解析页码与页大小，再用拼好的 `Where` 查 Payload。翻页条用 `ListPager`（保留现有筛选，只换页码），页码窗口与链接的拼法都在同一个工具文件里。代表文件：物料检索 `app/(workbench)/materials/(list)/page.tsx`。

表格的样式约定：`.table-wrap` 容器横向滚动，表头吸顶，单元格 `white-space: nowrap` 加溢出省略（长文本放 `title`），等宽数字列用 `mono-num`。工作台与后台自定义页面的表格（共 112 张：工作台 87 张，后台 25 张）把外层写成 `ResizableTable`（`src/components/ResizableTable.tsx`）：表格里面的写法不变，表头右缘可以拖动改这一列的宽、双击右缘这一张表恢复默认，拖过的宽度按页面上给的键记在本机浏览器里；外层原先带着的样式类、行内样式、测试标记与 `aria-busy` 由 `className`、`style`、`testId`、`busy` 四个属性传进去；算宽与存取的纯函数在 `src/components/columnWidths.ts`。拖拽自己的样式（表头右缘的热区、竖线、锁定期间不设单元格的最大宽度、表头单元格的定位）在组件自己的样式表 `src/components/ResizableTable.module.css` 里，这是全仓库唯一一份组件级的样式表：工作台与后台加载的全局样式表不同，样式跟着组件走，两边才都接得上；别的组件不要照这个写法新开一份，全局样式仍写在本区域的那一份里。外层自己负责横向滚动（工作台的 `.table-wrap`、后台的 `.ab__table-wrap` 等），后台的外层类名经 `className` 原样传给包装。一张表一个包装、一个 `storageKey`（全应用不重复；小写英文与数字，词之间用 `-` 连，组之间用 `.` 分）。窄屏下样式收起的列（`display: none`）不算在列里：看得见的照样能拖，记住的宽度按看得见的列数各记各的（有收起的列时，存储的键后面带上 `#` 与看得见的列数），窗口跨过收起列的那一档时先放回自动布局，再按新的一组列记住的宽度还原。还原时表格在自动布局下自己就铺满外层的（工作台的表都是）才把比外层窄的差补到最后一列；本来就比外层窄的表（后台有几张按内容的宽走）照记住的宽度还原，不撑满。开始拖的时候表格变成固定布局并带上 `is-col-locked` 类（样式在这一状态下放开单元格的最大宽度，列宽只认表头上写的宽）；双击恢复时放回自动布局，页面自己写在表头行内样式里的宽度照原值放回。天生比拖动下限（48 像素）还窄的列（勾选框、行号）不能再往窄里拖，往宽里拖不会先跳到 48，记下的就是它实际的宽。表头第一行看得见的单元格里有跨列的表格不做拖拽；手指的拖动留给滚动，只认鼠标与触控笔。新写一张表要把外层换成这个包装：守护用例 `src/components/resizableTables.test.ts` 在工作台与 `components/admin` 里逐个找 `<table>`，没接的必须登记在它的 `EXEMPT` 里并写明理由与张数（这一刻登记着五张：列数跟着数据变的三张、按簇各画的「重复物料」，与后台运维台没有表头行的「系统诊断」）。接管完成的标记是容器上的 `data-resizable-ready`，端到端用例等它出现再拖。

状态列用 `StatusBadge`：取词典键 `status.<取值>`，色调由 `lib/statusTone.ts` 统一给出，后台的状态单元格（`components/admin/StatusCell.tsx`）共用同一份色调。


并排差异表 `DiffSplitTable`（`src/components/DiffSplitTable.tsx`）给三种对比共用（换版对比、转换对比、两个上传文件的对比）：只画一张 `<table>`，表头只有一行——两侧各一列行号加若干列，右侧行号那一格的左缘是分界线；可选的勾选列钉在左缘、操作列钉在右缘；格子上带 `data-col`（列的键）、行上带 `data-kind`（差异类型），格子上的底色（`diff-tone-*`）由调用处按差异给。调用处用 `ResizableTable` 把它包起来，所以列宽照样能拖。它的样式与页面的样式一样写在工作台的全局样式表里（`styles.css` 末尾「并排差异表与三个对比页」一节）。

逐字标记、当前行与键盘（清单第 189 节）也在这个文件与核心包里：格子里的逐字标记由核心包的 `diffCellText` 算（`packages/core/src/bom/textDiff.ts`：按词做最长公共子序列，字母数字连成词、汉字每个字一个，相同的词不到较短一段的四成就不标），页面用 `diffCellNodes` 把两侧的格子换成带 `<mark>` 的画法；`useDiffNav` 按行的键记当前行（定完一行、服务端重新出数之后行会挪动甚至消失，按键找还能落在同一行上），`DiffNav` 画「上一处 / 下一处」与位置；`useDiffKeys` 是三个对比页共用的全局快捷键，交给它的回调永远取最近一次提交的那一份。焦点在按钮、勾选框、链接上时空格与回车交给浏览器，焦点在勾选框上时其余按键照常响应——这两条判断在 `lib/utils/keyboard.ts`，复核台的快捷键也用它。

### 表单提交与校验 {#forms}

配置类页面（导入配置、匹配方案、转化方案、导出模板）是同一套骨架：服务端页面取初始数据，编辑器是同目录的客户端组件（`ConversionProfileEditor.tsx` 这类）。客户端做「能不能提交」的最小校验（必填、形状），**业务校验在服务端**：提交走 `fetch` 到应用路由（或 Payload REST），服务端按模块服务的规则与集合钩子核对，把原因放在响应的 `message` 里；编辑器把失败原因显示在表单上方（`saveError` 状态）或字段旁边。例：`app/(workbench)/conversion-profiles/ConversionProfileEditor.tsx` 保存失败时在面板顶部显示接口返回的原因。

上传表单（`bom-import/BomImportForm.tsx`）多一步预览：选好文件与导入配置后先 POST `/api/bom/import/preview`，用返回的解析结果让用户确认表头映射，再正式提交。接口报错的统一取词（按请求语言查表）见[国际化](/dev/i18n)与[后端架构](/dev/backend)的错误契约一节。


表单的摆法：字段放在 `.form-grid`（上传页等表单）或 `.et-basic-grid`（四个编辑器的基本信息栏）里，排成有上限的几列（每列 240–320 像素、靠左排，版面窄时自动减到一列），同一行里的字段顶对齐，下拉最宽 360 像素、不跟着版面铺满；要整行放的元素（多行文本、说明、预览结果、操作按钮）写 `gridColumn: '1 / -1'`。登录、注册这类窄面板里的表单不受影响，仍然占满面板。

跨满整行的单行输入框与多行文本框也不跟着铺开（最宽 480 像素），编辑器里选 BOM 的下拉同样封顶 480。清单第 189 节把工作台带表单的页面逐页量过：合并 BOM 的字段（原来铺到 1150 像素）、四个编辑器的「用途说明」「文件名模板」「优选制造商」、我的正则规则的搜索框都已收窄；`tests/e2e/formWidths.e2e.spec.ts` 在 1440 与 1024 两个宽度上守着这十个页面，看得见的输入框、下拉、多行文本超过 480 像素就失败。后台是 Payload 自己的表单，不在其列。

Payload 后台里的表单校验写在集合钩子里，后台表单与接口共用；给用户看的拒绝要用带状态码的错误类，见[后台定制](/dev/admin)的约定清单。

### 确认类操作 {#confirmations}

破坏性或昂贵的操作先确认，两种形态：

- 工作台用浏览器原生 `window.confirm`，配合词典里的确认文案。例：复核台的「一键确认全部首选」`bulkConfirmAll`（`ReviewWorkbench.tsx`）。
- 后台用 `components/admin/ConfirmActionButton.tsx`：包了 Payload 的 `Button` 与 `ConfirmationModal`，先弹框说清楚要做什么，成功后 `toast` 提示并 `router.refresh()`，失败把接口原因显示出来。规则版本的发布、归档、复制、合并都用它。

### 提交之后怎么更新 {#after-submit}

前端**不做乐观更新**（没有用 `useOptimistic`）：写请求成功之后才动本地状态，其余交给服务端——`router.refresh()` 让当前路由的服务端组件重新取数重新渲染。这样界面上的数字永远出自数据库，权限被收回、数据被别人改掉这类并发情况自然反映出来。

复核台把这个模式用到了极致：单行结论提交成功后才把选中挪到下一行（失败留在原行，代码注释解释了为什么不能先跳）；批量确认返回 `batchId`，面板提供按批撤销；行评论由接口返回新建的记录、客户端就地合并进列表，避免整页刷新。代表文件：`app/(workbench)/review/[bomId]/ReviewWorkbench.tsx`。

### 状态放在哪里 {#state}

- **地址栏就是列表的状态**：筛选条件与页码只存在于查询参数里，页面从 `searchParams` 读，翻页与筛选就是改 URL（服务端组件按新参数重渲染），刷新、转发、收藏都带得走。
- **服务端组件是数据的唯一权威**：上面的「提交后刷新」依赖这一点——客户端组件不缓存业务数据，整个应用也没有引入任何全局状态库（没有 Redux、Zustand 或 SWR 这类依赖，`package.json` 里没有）。
- **服务端组件不把函数传给客户端组件**：React 只能把可序列化的数据从服务端组件传给客户端组件，函数传不过去——运行时整页报错（页面上只剩「This page couldn't load」），类型检查查不出来。带数量的文案在服务端用 `countText` 逐条取好整句再传，客户端只拿字符串。守护 `src/lib/clientProps.test.ts` 按语法树扫服务端组件渲染客户端组件时的属性值（直接是函数，或者对象、数组里套着函数），出现即失败；函数经别的模块引入、经调用取回、展开传递的写法它查不到，靠端到端用例。
- **交互状态留在组件本地**（`useState`）：复核台的选中行、勾选集、对话框开关都是本地状态，换页即重置。仅有的几处客户端轮询也在组件内做，结果写回本地状态：页头的通知铃铛每 60 秒查一次未读数（`NotificationBell.tsx`），报价单页的批量面板按任务号轮询队列任务的进度（`quotations/QuotationBatchPanel.tsx`）。
- **唯一的全局上下文是语言**：`I18nProvider`（`src/i18n/I18nProvider.tsx`）把布局从 Cookie 读出的语言放进 React context，整个 `src` 下只有这一个 `createContext`。
- 路由切换时 `NavProgress` 在页头显示进度条（点击链接立即出现，路由提交后收起，10 秒兜底）；列表在加载中是 `PageSkeleton` 骨架、无数据是 `empty-state` 空状态文案。

### 键盘操作 {#keyboard}

复核台支持全键盘处理（焦点不在输入框、没有对话框打开时才响应）：

| 按键 | 动作 |
| --- | --- |
| `↑` / `↓` | 上移 / 下移选中行（滚动跟随） |
| `1` 到 `9` | 确认对应序号的候选 |
| `b` | 打开手工绑定面板（搜索物料后回车绑定） |
| `r` / `p` / `i` | 驳回全部候选 / 标记待处理 / 忽略该行 |
| `o` | 重新打开已处理的行 |
| 空格 | 勾选 / 取消勾选当前行（配合批量操作） |
| `c` | 焦点落到行评论输入框 |
| `?` | 打开快捷键帮助 |
| `Esc` | 关闭绑定面板或对话框 |

实现就是 `ReviewWorkbench.tsx`（千余行的组件）里一个挂在 `window` 上的 `keydown` 监听，由专门的 `useEffect` 注册与清理；对话框用原生 `<dialog>` 元素并在打开时把焦点落到输入框。

## 组件层 {#components}

`src/components` 下 90 个文件，分四层：

- **顶层通用组件（27 个）**：应用外壳与导航（`AppShell.tsx` 的 `WorkShell` / `PageTitle` / `Brand`、`BrandMark`、`SidebarNav`、`HeaderActions`、`NavProgress`）、数据展示（`ResizableTable`、`DiffSplitTable`、`StatusBadge`、`ListPager`、`BomTimeline`、`BomLifecycleBar`）、交互（`ConfirmActionButton` 在 `admin/` 下、`ExportLanguageSelect`、`LanguageSwitcher`、`ThemeToggle`、`DownloadButton`、`ReviewActions`、`ApprovalActions`）、反馈与占位（`NotificationBell`、`UserMenu`、`ServerStatus`、`PageSkeleton`、`NotFoundPanel`）。
- **`admin/`（51 个）**：Payload 后台的自定义组件——后台首页总览、开放集成台、数据维护台、运维台（含按追踪号查接口错误）、导入任务详情、规则版本生命周期条、发布前仿真的对话框与逐行记录、权限点勾选清单等。规矩与坑（组件路径要重新生成 importmap、服务端单元格不要用客户端 hook、按钮样式类名等）都写在[后台定制](/dev/admin)里。
- **`site/`（6 个）**：官网的页面骨架与卡片（`SiteShell`、`SiteHeader`、`SiteFooter`、`SectionHead`、`SolutionCard`、`SiteCTA` 等）。
- **`auth/`（1 个）与 `regex/`（1 个）**：登录页的侧栏说明、正则预览（工作台与后台的算子测试台共用）。

最常用的几个通用组件：

| 组件 | 作用 |
| --- | --- |
| `AppShell.tsx` 的 `WorkShell` / `PageTitle` | 工作台外壳（侧栏 + 页头 + 内容区）与每页的标题条 |
| `SidebarNav` / `Breadcrumb` | 侧栏导航（按权限点过滤）与页头的「站点 / 当前页」路径条 |
| `HeaderActions` | 页头右侧：语言切换、文档站与帮助入口、CMS 后台入口（有 `admin.access` 才显示）、通知铃铛、账号菜单 |
| `StatusBadge`（配 `lib/statusTone.ts`） | 状态徽标的文案与色调，工作台与后台的状态单元格共用 |
| `ListPager`（配 `lib/utils/pagination.ts`） | 列表翻页条与分页参数解析（保留筛选条件） |
| `ResizableTable` | 工作台与后台自定义页面上表格的列宽拖拽包装：不改动表格的写法，表头右缘拖动改列宽、双击恢复默认、宽度按看得见的列数记在本机；拖拽自己的样式在同目录的 `ResizableTable.module.css` |
| `ExportLanguageSelect` | 导出语言下拉：首项跟随界面语言，其余显式指定一种 |
| `LanguageSwitcher` / `ThemeToggle` / `ThemeScript` | 语言切换（自绘列表，选中后同时写 `autobom-locale` 与 `payload-lng`）、主题的图标切换（浅色 / 跟随系统 / 深色，读写集中在 `lib/theme.ts`）与首帧前的主题脚本，做法见[主题](#theme) |
| `ReviewActions` / `ApprovalActions` | 复核队列的领取 / 释放 / 分派 / 分诊按钮与四眼审批的操作条；能做什么由服务端判定，客户端只显示入口与接口给的原因 |
| `DownloadButton` | 文件下载（原生 `<a download>`，文件名单独一行省略显示） |
| `NavProgress` / `PageSkeleton` / `NotFoundPanel` | 路由切换进度条、列表加载骨架、404 面板 |
| `BomTimeline` / `BomLifecycleBar` | BOM 详情的事件时间线与生命周期状态条 |

**业务模块自己没有组件目录**（14 个模块的组件数都是 0）：页面级的客户端组件放在页面目录旁边，跨页面复用的进 `src/components`。客户端组件要引用业务模块时只能从它的 `client.ts` 导入（`ReviewActions.tsx` 顶部从 `@/modules/review/client` 导入类型就是一个例子）——`index.ts` 带着集合配置，客户端组件一引用就会把 Payload 拉进浏览器包（架构守护测试强制这条，见[后端架构](/dev/backend)的依赖规则）。

### 样式 {#styles}

- 颜色、圆角、阴影、字体只在 `src/styles/tokens.css` 里定义（全站唯一一份设计令牌）：冷灰基调（`--bg: #f6f7f9` 一组）加品牌色（`--brand`，钢青色系），语义色（成功 / 警告 / 危险）浅底文字对比度不低于 4.5:1；深浅两套主题是 `[data-theme='dark']` 上的同一组变量反转。`data-theme` 上只会出现 `light` 与 `dark`（样式与原生控件的 `color-scheme` 只认这两个值），使用者的原始选择写在 `data-theme-preference` 上。
- 原生控件的配色跟随主题：`html[data-theme='light' | 'dark']` 上各写一条 `color-scheme`，深色下浏览器把 `<select>` 弹出的选项列表、滚动条画成深色；`<option>` 的弹出列表在部分浏览器不继承 `select` 的变量，`styles.css` 里给它显式写上同一套颜色。


- 品牌标记只有一幅原稿 `src/app/icon.svg`（蓝到青的渐变圆角方块，三条白线加一个圆点）：组件 `BrandMark.tsx` 把同一幅画画在侧栏、官网页头、登录页与 Payload 后台（尺寸可调，同一页放几份互不干扰）；浏览器标签页图标 `favicon.ico` 与主屏图标 `apple-icon.png` 由 `pnpm --dir apps/web brand:icons` 用开发依赖里的 Chromium 从这幅 SVG 渲染出来，带 `--check` 只核对不写。改了 SVG 之后重新生成，三个文件一起提交。
- 工作台、认证页与后台共用 `src/app/styles.css`（约 3,700 行）引入令牌；官网另有 `src/app/site.css`，按职责拆在 `src/styles/site/` 下（tokens、base、header、footer、home、pages、demo、auth，入口文件只定加载顺序）；Payload 后台经 `app/(payload)/custom.scss` 引入同一份令牌并把 Payload 的中性色阶映射到应用的基调。官网自己的令牌（`styles/site/tokens.css`）只管官网的纸面、墨色、间距与阴影，颜色从工作台的令牌派生（`--site-card` 取 `--panel`、`--site-line` 取 `--line`），两个圆角与工作台的 `--radius-lg` / `--radius` 同值（10 / 6 像素）；官网页头右上角的控件（语言、主题、铃铛、账号）是工作台用的同一组组件、同一套外观（工作台的语言、铃铛与账号在页头，主题按钮在侧栏底栏）。
- 官网在文字更宽的系统字体下不出横向滚动。Linux 上没有 Segoe UI 与苹方，拉丁文字落到 DejaVu Sans 一类的字体上，宽一到三成，德文、法文的长词会把格子撑出屏幕——v2.24.0 就是这样在公开仓库的云端检查上红的（它只在开发机上量过）。现在：标题里的词放不下时任意处断开（`overflow-wrap: anywhere`，能整词放到下一行时照旧整词放）、正文里的长词放不下时断开、网格与弹性行里的文字块最小宽度不取内容（`minmax(0, 1fr)`、`min-width: 0`）。页头另有一套：`components/SiteHeaderFit.tsx` 量这一行在每一档下需要的宽度，把结果写在 `.site-header` 的 `data-fit` 上——放得下是 `full`（都在一行），放不下就把导航收进右上角的菜单（`compact`，与 980px 以下的排法相同；v2.30.1 之前中间还有一档 `nolabel`——主题按钮带着文字，先收起文字，改成图标按钮之后没有文字可收，这一档去掉了）；980px 以下写 `auto`。脚本执行之前与禁用脚本时没有这个属性，样式表的兜底是账号区在页头的高度里自己折行。守着它的端到端用例在 `frontend.e2e.spec.ts`：中文手机宽度逐页、法文与德文从手机到笔记本宽度逐页，再把文字人为加宽两成上下逐页量一遍（`tests/helpers/pageOverflow.ts`，另断言页头没有长高、账号区只有一行、导航条目不折行）；还有一条把应用的脚本文件拦下来不加载（页面上没有脚本执行）、文字加宽再量一遍，守的是没有分档时样式表的兜底。新写官网的版式与页头里的控件要经得起这几条。
- 表格不换行加溢出省略、粘性表头、可拖拽列宽（`data-table` 的样式）是长表格的基调；后台自定义组件的类名统一 `ab-` 前缀。
- 图标不用图标库：`AppIcon.tsx` 里是一组内联 SVG，导航、空状态、官网共用。

### 主题 {#theme}

前台（官网、登录页、工作台）的深浅主题有三种状态：**浅色 / 跟随系统 / 深色**，入口是一个图标按钮（v2.30.1 起，与文档站页头的图标同一个口径；v2.30.0 及之前是参考 v2ex 做的按钮加下出三项的菜单，按维护人 2026-12-21 的要求改掉）。口径集中在纯工具模块 `src/lib/theme.ts`，改主题行为只改这里：

- 存储键 `autobom-theme`（`THEME_STORAGE_KEY`，本机 `localStorage`），取值 `light` / `dark` / `auto`；没有存储值、存储不可用（隐私模式等）或认不出的值一律按 `auto`（跟随系统），旧版本写入的 `light` / `dark` / `auto` 照旧有效。
- `resolveTheme(preference, systemPrefersDark)` 把取值解析成实际深浅（`auto` 以 `prefers-color-scheme: dark` 为准），`applyTheme` 把解析结果写到 `<html data-theme>`（只写 `light` / `dark`），原始取值另写到 `<html data-theme-preference>`。`syncTheme` 按当前存储与系统偏好把 `<html>` 刷新一遍。
- `ThemeScript` 在三个布局各挂一份，先于任何 bundle 执行：它不能 import 别的模块，所以内联脚本复刻上面这套口径（改口径要两边一起改），深色使用者首屏不闪白。
- 切换入口 `ThemeToggle`（官网页头、登录页右上角、工作台侧栏底栏共用；官网页头 640px 及以下收进右上角的菜单，窄屏的工作台在抽屉的底栏，规则在 `styles/site/header.css`）：一个 32×28 的图标按钮，浅色显示太阳、深色显示月亮，点一下在两者之间翻转；当前是深色时 `aria-pressed="true"`，原始取值写在 `data-theme-preference` 上，悬停说明写着当前是深是浅、点下去切到哪。没有手动选过就是跟随系统，图标右下角一个品牌色的小圆点表示（`theme-toggle-auto`），系统深浅变化时实时切换；按住 Shift 点击（键盘是 Shift + 回车 / 空格）回到跟随系统。按钮里存储与系统深浅都经 `useSyncExternalStore` 读取，服务端快照恒为「跟随系统 / 浅色」——在渲染里直接读 `systemPrefersDark()` 的话，系统深色的访客每一页都会水合失败（守护在 `lib/theme.test.ts`）。工作台的侧栏底栏钉在侧栏底部，导航比窗口长时只有导航自己滚动，主题图标不用滚动就看得见；它与版本号同一行、靠底栏的右边，侧栏收起时在版本圆点下方；按钮上没有文字，六种语言下宽度都一样，不被裁掉。
- `setThemePreference` 写存储、发 `autobom-theme-change` 事件，并顺手同步 Payload 后台的 Cookie（`syncPayloadThemeCookie`）；`subscribeTheme` 监听这个事件、`storage` 事件与系统深浅变化（`auto` 时实时切换），跨标签页同步也由它兜住。
- **Payload 后台是弱同步**：后台主题由 `@payloadcms/ui` 的 `ThemeProvider` 自己管（Cookie `payload-theme`，只认 `light` / `dark`，「跟随系统」在它那里没有取值——删 Cookie 回退系统偏好）。前台选浅色 / 深色时把 `payload-theme` 写成同一个值，回到跟随时删掉它；后台只在下次打开时按这个 Cookie 起始，后台里自己切换不影响前台。

语言切换器 `LanguageSwitcher` 也从原生 `<select>` 改成了自绘列表（原生控件套圆角会露出自带边框，弹出的选项列表吃不到主题配色）：触发按钮显示当前语言名（`lang-switch-trigger`），点开是 `role="listbox"` 的菜单（`lang-switch-menu` / `lang-switch-option`，高亮经 `aria-activedescendant` 交给读屏，当前项带勾）；键位口径抽在 `languageSwitcherKeys.ts`（收起时 ↑ / ↓ / 回车 / 空格打开，展开时 ↑ / ↓ 移动、Home / End 跳到头尾、回车 / 空格选中、Esc 收起并把焦点还给按钮、Tab 离开收起）。选中后照旧把 `autobom-locale` 与 `payload-lng` 写成同一个值并 `router.refresh()`；官网页头传 `SITE_LOCALES`（全部六种），每种语言用它自己的名字显示（`LOCALE_META` 的 `label`）。菜单的左缘贴着按钮的左缘（v2.30.1 起；此前右缘对齐，菜单比按钮宽，向左伸出六七十像素，看着像偏到了一边），按钮离屏幕右边太近、菜单伸出屏幕时组件把菜单整体左移、右边留 8px；560px 及以下按样式表通栏贴在吸顶页头之下。端到端用例逐页量这一条（`tests/helpers/languageSwitcher.ts`）。

## 国际化 {#i18n}

前端的位置：词典在 `src/i18n/dictionaries.ts`（一个文件里六个语言块，4418 个带命名空间的键）；服务端取词 `getT()`、请求路由取语言 `localeOfRequest()` 在 `src/i18n/server.ts`，客户端 `useT()` / `useLocale()` 在 `src/i18n/I18nProvider.tsx`。语言由两个 Cookie 决定：`autobom-locale`（工作台）与 `payload-lng`（Payload 后台）——工作台的语言切换器把两个都写成同一个值，后台里切换只写后者，取词以它为准，所以前台与后台始终同一种语言。后台的自定义组件用 `components/admin/useAdminLocale.ts` 取语言，要复用依赖 `I18nProvider` 的工作台组件时外面套 `AppLocaleProvider`。

写死中文会被守护查出来：`src/i18n/wiredText.test.ts` 按文件清单（现在 80 个）检查注释之外不出现汉字；`dictionaryKeys.test.ts` 查词典的键齐全、占位符一致、英文与法、德、韩的取值不夹汉字；`enumKeys.test.ts` 查按取值拼出来的键。新增文案的六语步骤、取词用法表与还没接全的地方都写在[国际化](/dev/i18n)里，本页不重复。

## Payload 后台定制 {#admin}

`/admin` 是 Payload 3 的管理面板（<AppLink to="/admin">管理后台</AppLink>），应用做了四类定制：六个分组与六语标签（`L()` / `N()` / `entry()` 加 `lib/payload/labelTranslations.ts` 的四语表）；五个自定义视图（后台首页总览 `/admin`、基准 `/admin/benchmark`、运维台 `/admin/ops`、开放集成台 `/admin/integrations`、数据维护台 `/admin/maintenance`，登记在 `payload.config.ts` 的 `admin.components.views`）；一批自定义字段组件、列表单元格与操作按钮；一层门禁布局（没有 `admin.access` 的登录人在任何后台页面看到「没有进入后台的权限」，文件是 `app/(payload)/admin/[[...segments]]/layout.tsx`）。`(payload)` 目录里 Payload 生成的文件（头部写着 DO NOT MODIFY 的）不要手改；给后台组件改了路径或新挂了组件之后要跑 `pnpm generate:importmap`。全部细节、坑与验证用例见[后台定制](/dev/admin)。

## 构建与运行 {#build}

| 命令 | 实际执行 | 说明 |
| --- | --- | --- |
| `pnpm dev` | `next dev --webpack` | 开发模式（默认 webpack，不是 Turbopack；`dev:fast` 才加 `--turbopack`） |
| `pnpm build` | `next build`（构建进程的 Node 堆内存上限设为 8 GB） | 生产构建 |
| `pnpm start` | `next start` | 生产模式运行，端到端与发布验证用这个 |
| `pnpm worker` | `tsx src/worker/index.ts` | Worker 是独立进程，页面触发的工作流要它才能跑完（见[队列与 Worker](/dev/queues)） |

前端要注意的三件事：

- **不用 `NEXT_PUBLIC_` 变量**。带这个前缀的变量会在构建期被内联进产物，镜像运行时再设置就不生效、也没有报错（v0.13.0 之前踩过一次）。部署相关的配置全部用服务端读取的无前缀变量，`src/lib/env.test.ts` 里有一条源码扫描守护：`src` 下任何 `.ts` / `.tsx` 引用 `process.env.NEXT_PUBLIC_` 都会失败。
- **开发模式有一个已知问题**：本地 `next dev` 访问过 `/admin` 之后，再新编译页面会挂 2–4 分钟（与 `RegexTestBench` 的服务端渲染有关，2026-12-01 依赖升级后出现，生产构建不受影响），尚未根治。绕开方式就是验证一律用生产模式：持续集成的端到端是 `pnpm build` 之后 `pnpm start` 加 Worker（`PLAYWRIGHT_NO_WEBSERVER=1` 让 Playwright 复用这个服务，见 `.github/workflows/ci.yml`）；本地跑端到端时也应先自己起生产模式的服务，Playwright 的 `webServer` 只在没有现成服务时才回落到 `pnpm dev`。
- **`src/instrumentation.ts` 在服务进程启动时挂 HTTP 指标采集**（订阅 Node 的 diagnostics_channel，不经过路由代码），里面的运行时判断（`NEXT_RUNTIME !== 'edge'`）不能省——Next 会把它按 Node 与 Edge 两个运行时各编译一份，删掉判断开发模式起不来。改了它之后开发与生产模式各实测一次，原因见[可观测性](/dev/observability)。

`next.config.ts` 里还值得知道的：`withPayload` 包装、`@autobom/core` 与 `@autobom/importers` 两个工作区包进 `transpilePackages`；旧的后台地址与官网地址按 `lib/adminRoutes.ts` 与 `lib/site.ts` 里的表做 308 永久重定向；文档站（Docusaurus，`apps/docs`）构建产物进 `public/docs`，用 rewrites 把 `/docs/<路径>` 映射到对应的 `.html`；全站加了几个安全响应头（见[安全设计](/dev/security)）。环境变量的启动校验在 `src/lib/env.ts`：必需项缺失直接启动失败，可选项缺失降级告警。

## 前端测试 {#testing}

分两层，跑法与分层原则见[开发约定与测试](/dev/conventions)：

- **单元（Vitest）**：纯函数与源码扫描类守护都在 `src/**/*.test.ts`，`pnpm --dir apps/web verify:fixtures` 用 `vitest.fast.config.mts` 跑（jsdom，不依赖数据库与 Redis），词典完整性、`wiredText` 清单、环境变量命名这些前端守护都在这一层。
- **端到端（Playwright）**：`tests/e2e/` 下 70 个用例文件，Chromium 单进程串行（用例共用同一个种子账号）。应用按生产模式起（CI 里是 `next start` 加 Worker）；断言具体文案的用例先显式设语言 Cookie——`i18n-six.e2e.spec.ts` 的 `setLanguage` 同时写 `autobom-locale` 与 `payload-lng`——因为语言是 Cookie 驱动的，不设就按中文。
- **英文界面走查**：`tests/helpers/englishChrome.ts` 采集可见元素的文字（含占位符、悬停提示、下拉选项），断言没有汉字、也没有没替换的 `{占位符}`；四类配置的用例（导入配置、匹配方案、转化方案、导出模板）与运维台上按追踪号查接口错误的用例用了它。选择器默认限定在 `main` 里；Payload 后台的页面没有 `main` 元素，后台上的走查传 `within: ''`、选择器自己写全。

改了页面或路由之后的最小验证（哪层改了跑哪层、总是跑 `pnpm typecheck`）见[开发约定与测试](/dev/conventions)的「提交前的最小验证」。

## 已知限制与缺口 {#gaps}

照实写，避免读的人把它当成设想中的行为：

- **写死中文的页面还有**：`wiredText.test.ts` 的清单只有 80 个文件，清单之外的文件不受「不得写死中文」的约束，还有页面没接词典（清单里怎么补、接好一个加一个的做法见 `wiredText.test.ts` 的注释与[国际化](/dev/i18n)）。哪些页面还没接全没有机械统计，数不出总数。
- **仍然是中文或只有中英的文字**（都是数据或生成的文字，不是界面框架）：导入配置预览里由导入器包生成的校验提示是中文；自定义角色的名称是数据、只有中英两份；使用者自己在导出模板里写的表名、表头与默认值不翻译，导出时只有能认出的内置说法才换成导出语言（预置模板自带的部分已按词典键本地化）。
- **详情页没有加载骨架**：骨架只挂在列表路由上，详情页进入时是整页等待；这是有意的（让 `notFound()` 返回真实 404），不是遗漏，但首屏体验上列表页与详情页不一致。
- **开发模式下 `/admin` 的编译问题**（见[构建与运行](#build)）尚未根治，只在开发模式出现。

## 相关页面 {#next}

- [系统架构](/dev/architecture)：分层、仓库布局与 BOM 主链路
- [后端架构](/dev/backend)：模块、接口分层与错误契约
- [国际化](/dev/i18n)：词典、取词与六语守护
- [后台定制](/dev/admin)：Payload 后台的组件与约定
- [权限、访问控制与审计](/dev/access-control)：权限点与页面可见性的来源
- [开发约定与测试](/dev/conventions)：提交前的最小验证与三层测试
- [队列与 Worker](/dev/queues)：页面触发的后台任务怎么跑完
