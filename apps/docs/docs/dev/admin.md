---
title: 后台定制
description: Payload 后台的分组与多语言标签、界面语言怎么判定、自定义组件与总览视图、设计令牌，以及改动后要执行的命令
sidebar_position: 8.5
---

管理后台只有 Payload 自带的这一个（`/admin`）。手写的后台页面已经全部迁进来（v0.14.0），定制都做在它里面：分组导航、六种语言的标签、品牌图标、自定义首页与状态徽标。后台页面的地址统一取自 `src/lib/adminRoutes.ts`，工作台里跳进后台的链接（侧边栏、工作台总览、帮助与官网的特色页）也从那里取；旧地址在 `next.config.ts` 里永久重定向（308）到后台里的对应页面，对应关系只有这一份。

## 导航分组与标签 {#labels}

- 集合按 `admin.group` 归入六个分组：**转化 / 规则 / 主数据 / 成本与报价 / 组织 / 系统**。分组与条目的顺序由 `payload.config.ts` 里集合的先后决定。「规则」一组里，规则版本不能在后台新建（只能由导入、复制或合并产生），只有草稿能改表单，发布与归档走操作条上的按钮；仿真记录、仿真逐行差异的新建与修改在后台都关着，记录只由仿真任务写入。「成本与报价」一组是价格表、价格条目、汇率与报价条款（在后台维护），以及只读的报价单与批量报价任务（新建、修改、删除都关着；报价单的日常操作在工作台的 `/quotations`）。
- 集合名、字段名、选项、分组的叫法写成 `L('中文', 'English')`，集合名的单复数用 `N('中文', 'Singular', 'Plural')`，权限点的名称与说明用 `entry('中文', 'English', '中文说明', 'English description')`（前两个在 `lib/payload/labels.ts`，权限点全集在 `lib/access/permissions.ts`）。日、法、德、韩四种语言按英文在 `lib/payload/labelTranslations.ts` 里查：新写一个 `L()`（或集合的 `N()`、权限点的 `entry()`）时在表里补一行，`labelTranslations.test.ts` 会查出漏掉的。英文写法与应用界面词典（`src/i18n/dictionaries.ts`）里已有的叫法保持一致，后台与工作台是同一套叫法。
- 验证令牌与四类暂存记录是内部集合，设了 `admin.hidden: true`：不出现在导航里，按地址仍可打开。
- 改了标签或分组不需要额外步骤；改了集合顺序也只是重新构建。

## 界面语言 {#language}

后台界面开了六种语言（`payload.config.ts` 的 `i18n`：中文、English、日本語、Français、Deutsch、한국어）。语言按下面的顺序判定：

1. Cookie `payload-lng` 是六种语言之一；
2. 否则看浏览器的 `Accept-Language`；
3. 再否则用中文。

后台与工作台共用同一个选择：工作台右上角的语言切换把 `autobom-locale` 与 `payload-lng` 写成同一个值；在后台里切换语言时 Payload 只写 `payload-lng`，工作台取词以它为准（见[国际化](/dev/i18n)）。

## 主题 {#theme}

后台的深浅主题由 Payload 自己的 `ThemeProvider`（`@payloadcms/ui`）管，不跟随前台的实时切换：Cookie 键是 `payload-theme`（本项目没有设 `payload.config.ts` 的 `cookiePrefix`），只认 `light` / `dark` 两个值，「跟随系统」没有取值——删掉 Cookie、回退系统偏好。前台的主题按钮（浅色 / 跟随系统 / 深色，见[前端架构 › 主题](/dev/frontend#theme)）切换时顺手同步这个 Cookie（`lib/theme.ts` 的 `syncPayloadThemeCookie`）：选浅色 / 深色写成同一个值，回到跟随时删掉它。所以前台的选择只在下次进后台时起一个起始值的作用；后台里自己切换不受前台影响，也不写回前台——两边各管各的，是弱同步。后台的界面颜色来自 `custom.scss` 里映射的设计令牌（见下面的[设计令牌](#tokens)）。

后台里的文字有三个来源，都是六种语言：Payload 自带的后台文字（按钮、分页、表单提示）用 Payload 随包提供的译文；集合、字段、分组与权限点的叫法来自 `L()` / `N()` / `entry()` 与 `labelTranslations.ts`；应用自己加的后台组件（首页总览、开放集成台、数据维护台、运维台、导入任务详情这些）从应用词典取词。只有自定义角色的名称是数据、只有中英两份：中文界面显示中文名，其余语言显示英文名。

## 自定义组件 {#components}

| 组件 | 文件 | 作用 |
| --- | --- | --- |
| 后台首页 | `components/admin/Overview.tsx` | 替换默认的集合卡片墙：待办、关键数量、系统健康、最近任务与最近活动 |
| 品牌图标 | `components/admin/BrandIcon.tsx` | 导航顶部的「AB」标志 |
| 状态单元格 | `components/admin/StatusCell.tsx` | 状态类下拉字段在列表里显示为带色调的徽标 |
| 审计日志详情 | `components/admin/AuditLogDetail.tsx`、`JsonCompare.tsx` | 审计记录的只读详情页：操作人、时间、对象，变更前后的逐字段对比，上下文与原始记录 |
| 审计名称单元格 | `components/admin/AuditNameCell.tsx` | 「模块」「动作」两列显示成界面词典里的叫法，而不是库里存的英文代码 |
| 导入任务详情 | `components/admin/ImportJobDetail.tsx`、`RetryJobButton.tsx`、`RollbackJobButton.tsx` | 只读详情页：状态、失败原因（调用栈默认折叠）、来源文件、生成的 BOM，以及「任务操作」卡片里的重试与回滚（回滚先弹确认框，写明将删掉什么；显示回滚中 / 已回滚 / 失败与原因，不能回滚时说明原因），还有暂存统计与正式写入统计 |
| 导入任务状态列 | `components/admin/ImportJobStatusCell.tsx` | 状态徽标后面跟一枚回滚标记（回滚中 / 已回滚 / 回滚失败） |
| 后台数据导入 | `components/admin/ImportUploadBar.tsx`、`ImportUpload.tsx` | 导入任务列表上方的上传条（规则、真值表、物料），只对可写角色显示 |
| 词典单元格 | `components/admin/DictionaryCell.tsx`、`ErrorSummaryCell.tsx` | 把库里存的代码换成词典里的叫法（任务类型）；错误摘要列只显示第一条错误的开头 |
| 账号与角色 | 集合配置本身（`modules/identity/collections/Users.tsx`、`Roles.ts`） | 账号用 Payload 自带的表单新建与编辑：字段分成「账号」「登录与验证」两页；账号状态显示成徽标。角色保存权限点与数据范围，在后台里新建或调整，不需要改代码（见[权限、访问控制与审计](/dev/access-control)） |
| 权限点勾选清单 | `components/admin/PermissionsField.tsx` | 角色表单里的「权限点」：按域分组，每个权限点一行（名称、编码、一句说明），组头可以整组全选或清空。Payload 默认把多选渲染成标签式输入框，二十多个权限点得逐个搜索 |
| 角色下拉 | `components/admin/RoleSelectField.tsx` | 账号表单里的「角色」：沿用 Payload 的下拉组件，选项是角色记录，名称按后台语言显示（Payload 默认的关系下拉只显示记录的标题字段） |
| 角色列表的单元格 | `components/admin/RoleCells.tsx` | 角色名称按后台语言显示；权限点列显示条数与前两项；数据范围、内置标记显示成文字 |
| 后台门禁 | `app/(payload)/admin/[[...segments]]/layout.tsx` | 已登录但没有「进入后台」权限点的账号，在任何后台页面都看到「没有进入后台的权限」，并提供返回工作台与退出登录 |
| 后台统一入口 | `src/proxy.ts`、`src/lib/auth/nextPath.ts` | 没登录访问 `/admin/…` 转到工作台的登录页，并带上原本要去的地址（`next`），登录后回到那里；Payload 自带的登录、退出页也走这个入口，只把它带的 `redirect` 当作要回去的地址。`next` 只收站内路径。任务详情页是工作台页面，在 `/import-jobs/{id}`：普通用户也要能回来看自己任务的状态，`/admin/` 下只剩 Payload 后台 |
| 行内编辑单元格 | `InlineTextCell.tsx`、`InlineTextEditor.tsx` | 列表单元格点铅笔原地修改：回车保存、Esc 取消；保存走 Payload REST，校验原因显示在单元格里（真值表） |
| 客户切换条 | `TruthCustomerBar.tsx`、`CustomerChips.tsx` | 真值表列表上方：每个客户一枚带条数的标签，点一下只看这个客户；「新增客户」在抽屉里用 Payload 自带的表单新建，建好后直接切到这个客户 |
| 算子库工具条 | `RegexToolbar.tsx`、`RegexToolbarClient.tsx` | 算子列表上方：按规则版本筛选、锁定版本的提示与「复制为新草稿」、在当前版本下新建算子的入口、整版测试台 |
| 算子测试台 | `RegexTestBench.tsx` | 算子表单里正则表达式下方的实时预览（复用工作台的正则预览组件） |
| 启用开关 | `ToggleCell.tsx`、`EnabledToggle.tsx` | 规则类集合列表里的「启用」开关，点一下保存 |
| 规则版本生命周期条 | `RuleVersionLifecycle.tsx`、`RuleVersionTransitionButton.tsx`、`CopyVersionButton.tsx`、`MergeVersionsButton.tsx` | 规则版本编辑页的操作条：处境说明、三类规则的条数、最近一次仿真的结论与它还算不算数、发布门槛的状态（没过时写明拦在哪里，越过之后留一枚带原因的标记），发布 / 归档 / 复制为新草稿 / 合并，都先弹确认框 |
| 发布前仿真对话框 | `SimulateVersionButton.tsx` | 选对比基线与样本（固定样本清单、最近三份、自选），发起仿真后每 1.5 秒轮询一次记录；排队超过一分钟提示去看 Worker，十分钟还没结果就停下。跑完显示两边的匹配率、各类差异的行数与门槛结论，有差异时给出仿真记录与逐行差异的入口；另有一块真值表核对（两边各核对一遍的计数，对不上的行列出前 50 行，清单从「仿真逐行差异」另取一次） |
| 仿真两侧单元格 | `SimulationSideCell.tsx` | 「仿真逐行差异」列表里「基线」「草稿」两列：首选物料的编码、分数、来源与置信，没有命中时显示未匹配原因；与真值表对不上的行里，接上这一边对不上的那一种 |
| 仿真行号与真值单元格 | `SimulationRowCell.tsx`、`SimulationTruthCell.tsx` | 行号是指回 BOM 详情那一行的链接（地址带 `?row=`，BOM 已删时只显示行号）；「真值表」一列只有与真值表对不上的行有内容（真值记录给的类别与期望物料） |
| 按追踪号查接口错误 | `RequestErrorLookup.tsx`（查询框，客户端组件，嵌在运维台 `OpsView.tsx` 的服务端组件里） | 运维台上凭接口回 500 时给的追踪号查那一条接口错误记录（方法与路径、状态码、原因、调用栈、账号、应用版本），格式不对与查不到各有一句说明；最近几条由运维台的服务端组件另查另画，每条的追踪号链到 `request-errors` 集合里的记录。查询框自己拼请求（`fetch`），取词走 `useAdminLocale` |
| 确认按钮 | `ConfirmActionButton.tsx` | 先弹确认框再发请求的按钮：成功后提示并刷新，失败把接口给的原因告诉用户。越过仿真门槛时换成自己的对话框：要写原因（至少 5 个字），原因太短时就地提示、对话框不关、写过的原因留着 |

几条约定：

- **组件路径相对 `src`**：在配置里写成 `/components/admin/Overview#Overview`（`#` 后面是导出名）。
- **改了组件路径、或给字段新挂了组件之后，要执行 `pnpm --dir apps/web generate:importmap`**，否则运行时报找不到组件。
- **状态单元格故意不用任何客户端 hook**。Payload 把单元格当服务端组件渲染时，会把后台语言（`i18n`）作为属性传进来；写成客户端组件拿不到这个属性，徽标就一直显示英文。
- **只读对象的详情页用编辑视图的 `root` 自定义组件**（`views.edit.root.Component`）：连同 Payload 默认的文档头与保存控件一起换掉，页面地址不变。组件里拿不到文档数据时，从地址里取 ID 再查一次（带当前用户、不绕过访问控制）。
- **服务端组件不能把函数作为属性传给客户端组件**（React 的限制）。需要「模板加数字」这类文案时传带占位符的字符串，替换放在客户端做。
- **自定义单元格要自己渲染标题列的链接**。Payload 把「这一列要不要带进入详情的链接」交给单元格（`link`、`linkURL`、`rowData`），只渲染文字的话列表里的行就点不进去。
- **列表上方的插槽（`beforeList`）渲染在 Payload 的内容留白之外**，要自己留出页边距（`--gutter-h`），否则贴边显示。
- **只由接口创建的集合把 `create` 访问设成一律拒绝**（导入任务就是这样）：后台不再出现「新建」入口，也不能经 Payload REST 直接造出记录。应用自己的接口创建时带操作人并显式 `overrideAccess: true`。
- **客户端组件的事件处理函数里，表单元素要在第一个 `await` 之前取出来**（`event.currentTarget` 在那之后是 null）。
- **接管了某个集合 `POST` 的路由要调用 `relayRestQuery`**。Payload 后台的关系字段下拉用「POST + 方法改写头」查询，这类请求不是创建，要还原成 GET 交给 Payload（详见 [Payload REST](/api/payload-rest#shadowed)）。
- **用户表单有四条业务规则写在集合钩子里**，后台表单与管理接口共用：有「管理用户」权限点的人建号时状态默认「启用」（自助注册才是「待验证」），保存为「启用」的账号邮箱视为已验证，之后把待验证的账号改成启用也算；任何账号不能改自己的角色、不能停用自己（返回 422 与原因）；有「管理用户」权限点的人创建、修改别人的账号在审计里记 `admin_create_user` / `admin_update_user`；生产环境里不能把文档中公开的默认口令设成口令（在操作开始的钩子里拦，新建与修改都算，返回 422 与原因——原始口令只在那时还看得到，之后就被换成哈希；找回密码不经过集合的变更钩子，由找回密码的接口自己拦）。给账号分派角色的防护（不能分派权限超过自己的角色等）见[权限、访问控制与审计](/dev/access-control#guards)。
- **业务规则写在集合钩子里，后台表单与接口共用**。原先写在路由里的规则迁进钩子之后，路由就可以撤掉，让 Payload REST 接管增删改查（客户、真值表、正则算子是这样迁的）。给用户看的拒绝要用 `APIError(message, 422)` 这样带状态码的错误：普通 `Error` 经 Payload 的 REST 会变成 500，原因被藏起来。
- **让一类文档在后台整份只读，用集合级的 `access.update` 返回 false**。Payload 这个版本不会把字段级的写权限渲染成只读——字段看起来还能改，保存时才被拒。「只读对象上合法的修改」（规则版本的发布、归档）走专门的接口：在那里以系统身份写入（`overrideAccess: true`）并自己核对操作人，单向流转与发布门槛仍由钩子把关。
- **字段级写权限不满足时，Payload 不拒绝保存，而是悄悄把字段换回原值。** 靠字段级写权限守住的东西，要让人知道原因就得像用户集合那样自己对照原始提交（记在 `beforeOperation` 里，到 `beforeValidate` 时字段已经被换回去了），做法见[权限、访问控制与审计](/dev/access-control#guards)。
- **删除前的依赖守卫**（`lib/payload/dependents.ts` 的 `requireNoDependents`）：父记录还有下级记录时拒绝删除。原因按后台语言取词，依赖项的名称取自同一文件里集中定义的名称表（`DEPENDENT_LABELS`，六种语言经 `L()` 与 `labelTranslations.ts` 给出），不要在调用处另写字符串——接口层要靠这张表把中文原因换成请求的语言。调用方在事务里时，守卫的统计也落在同一个事务里，否则看不到事务内刚删掉的下级记录。
- **不落库的计算字段用 `virtual: true`**，在集合的 `afterRead` 里算出来（规则版本的三类规则条数与状态说明、真值表的位号 RE）。虚拟字段在后台默认只读，要让人填得写 `admin.readOnly: false`；它不能当 `useAsTitle`。要赶在必填校验之前补字段的钩子放在 `beforeValidate`。注意新建时传给集合钩子的 `originalDoc` 是一个空对象，判断「是不是更新」只能看 `operation`。
- **读取钩子里有昂贵计算时，只对有人操作的读取做**：`overrideAccess` 为 true 的是导入、复制这类系统读取，不看这些数字。
- **客户端组件只能从业务模块的 `client.ts` 导入**（架构守护的 R5 规则）：`index.ts` 带着集合配置，客户端组件一引用就把 Payload 拉进浏览器包，整站编译报错。模块没有 `client.ts` 就建一个，只导出不依赖 Node 与数据库的部分。
- **插槽里的服务端组件收到的属性是 `user`、`payload`、`i18n`，编辑页的插槽另有 `id`**，不是整个页面上下文。`beforeList` 渲染在内容留白之外；`edit.beforeDocumentControls` 渲染在文档操作条里（保存按钮左边），适合放操作按钮。
- **按钮用 Payload 的 `Button` 组件**（`@payloadcms/ui`）。它的样式类名是 `btn--style-primary` 这一类，不是 `btn--primary`——手写后一种类名时按钮没有任何样式。
- **后台语言取自 Payload 的翻译上下文**：客户端组件用 `components/admin/useAdminLocale.ts` 取语言并从应用词典里取词；要复用依赖应用 `I18nProvider` 的工作台组件（正则预览），外面套一层 `AppLocaleProvider`。
- **服务端给操作人看的拒绝原因按请求语言取词**。后台里的表单保存、行内编辑、删除确认走的是 Payload 自己的 REST，不经过应用路由那一层「按语言查表」（`i18n/apiMessages.ts`）。钩子里用 `translatorOf(req)`（`i18n/language.ts`）从应用词典取词，词典键放在 `adm.*.reason.*` 下，占位符写成 `{name}`；直接写中文字符串的话，英文后台里会冒出中文。应用自己的接口如果同时服务后台（规则版本的复制合并与流转），报错语言用 `getAdminAwareLocale()`：后台语言（cookie `payload-lng`）优先，其次才是工作台语言。
- **服务端组件自己读文档时，把后台语言一起传进去**：`payload.findByID({ …, req: { i18n } as PayloadRequest })`。本地读取不带语言时，读取钩子按回退语言（中文）计算说明文字——生命周期条曾因此在英文界面下显示中文，而发布按钮正是拿这段说明判断能否点击的，完整的草稿发不出去。
- **本地调用不要复用同一个 `req` 对象**。Payload 会往传入的请求上写 `user`、请求上下文等字段，第二次调用会带上上一次的身份；测试里伪造请求上下文时每次新建一个。
- **表单钩子（`useField`、`useForm` 等）与输入组件（`SelectInput` 等）只从 `@payloadcms/ui` 主入口引入**。从 `@payloadcms/ui/forms/*`、`fields/Select` 这类深路径引入，会在服务端产物里解析成另一份模块副本，上下文对不上，编辑页整页 500（`Cannot destructure property 'config' of useConfig()`）。叶子组件（`fields/FieldLabel` 这类）走深路径没有问题。
- **自定义字段的容器沿用 Payload 的 id（`field-<字段名>`）**。校验提示的定位、自动化检查的选择器都按这个约定；只写 `id={path}` 会对不上。
- **不要改 Payload 生成的文件**（文件头写着「DO NOT MODIFY」的那几份，例如 `app/(payload)/admin/[[...segments]]/page.tsx`）。要给后台页面加一层包装，在同目录另加一个 `layout.tsx`：它是服务端组件，拿得到当前用户，可以在里面决定渲染不渲染 `children`。
- **页头、侧栏、后台组件里判断权限只用 `can(user, '权限点')`**（`lib/access/policy.ts` 是纯函数，客户端组件也能用），不要再写「是不是某个角色」。登录用户的 `permissions` 由用户集合的读取钩子补出来，客户端从 Payload 的 `useAuth().user` 里就能拿到。

状态徽标的色调与工作台的 `StatusBadge` 共用 `lib/statusTone.ts`；显示文字取选项的本地化标签（六种语言）。

## 设计令牌 {#tokens}

颜色、圆角、阴影、字体只在 `src/styles/tokens.css` 里定义，工作台、官网、认证页与后台共用这一份：

- 工作台与官网经 `app/styles.css` 引入；
- 后台经 `app/(payload)/custom.scss` 引入，并把 Payload 的 21 级中性色阶（`--color-base-0…1000`）映射到应用的冷灰基调。Payload 的界面颜色几乎全部由这组中性色推导，深浅两套主题只是正反两个方向，所以改这一组就同时管住了两套主题。

后台自定义组件的样式写在同一个文件里，类名统一以 `ab-` 开头。这些规则**不放进任何层叠层**：层叠层的先后由样式表的加载顺序决定，生产构建里自定义层排在 Payload 的样式之后能压过它，开发模式下顺序反过来、同一份规则就不生效（主按钮没上品牌色）。未分层的规则恒压过分层规则，所以不需要 `!important`，开发与生产表现一致。品牌色接在主按钮上，改的是 Payload 定义的那组变量（`--bg-color` 等）。

网格里的卡片、卡片里的列表行都要写 `min-width: 0`，否则长文件名会把卡片撑破。

自定义页面上的表格（运维台、开放集成台、数据维护、基准视图、导入任务详情、审计详情的改动对比、正则工具条）也接了列宽拖拽：外层写成 `components/ResizableTable`（写法见[前端约定](/dev/frontend)），外层原先的类名经 `className` 原样传给它，存储的键都归在 `admin.` 这一组下。后台不加载工作台的样式表，拖拽自己的样式在组件的样式表 `ResizableTable.module.css` 里；外层的滚动、限高与单元格的样式仍在 `custom.scss`（`ab-table` 与 `ab__table` 两组类名是同一份单元格样式）。运维台「系统诊断」那张表没有表头行，不接。Payload 自带的列表与文档页上的表不是这个应用写的，没有接。

## 总览的数据 {#overview-data}

总览上的数字与工作台总览出自同一份查询（`lib/dashboard/stats.ts`），按当前用户的客户范围过滤；系统健康与 `/api/health` 共用 `lib/health/checks.ts`。总览里访问数据一律显式传 `overrideAccess: false` 并带上当前用户——Payload 的 Local API 默认绕过访问控制。

## 验证 {#verify}

`tests/e2e/admin.e2e.spec.ts` 里的「payload admin shows the overview, grouped navigation and localized labels」覆盖首页、分组顺序、内部集合不出现在导航里，以及切到中文后分组、集合名与状态徽标跟着变；「payload admin shows the rule center pages」覆盖规则中心三页在后台里的骨架（客户切换条、算子库工具条与测试台、规则版本的状态说明与生命周期条）；「the rule version lifecycle bar follows the admin language」与「the rule version transition API answers in the admin language」覆盖英文界面下的处境说明、发布按钮与接口的拒绝原因。

旧地址与登录入口也在这个文件里：「old admin addresses redirect permanently to the pages in the admin panel」核对每个旧地址的 308 与去向（查询参数原样带过去），「the admin panel sends visitors without a session to the workbench sign-in page and returns them afterwards」走一遍没登录进后台、登录、回到原页面、退出的完整流程。发布前仿真在 `tests/e2e/ruleSimulation.e2e.spec.ts`：发起仿真并等结果、打开发布门槛之后的越过对话框（原因太短时不放行、写够了才发布并留下标记与审计）、越过原因超过长度上限时接口回 422。其余页面上的操作分散在各用例文件里：合并对话框与审计详情页的逐字段对比在 `i18n-rules.e2e.spec.ts`，侧边栏入口指向后台、客户标签条筛选在 `rule-center.e2e.spec.ts`，算子表单里的测试台在 `my-rules.e2e.spec.ts`，各角色跟着旧地址进后台之后的处境在 `permissions.e2e.spec.ts` 的页面矩阵里。`src/proxy.test.ts` 与 `src/lib/auth/nextPath.test.ts` 是入口规则与 `next` 校验的单元测试。改了后台的分组、标签、组件、地址或拒绝原因后至少跑这几条。

在真实浏览器里逐页走一遍后台的操作时注意两点：页面是服务端渲染的，要等 React 接管之后再点按钮、改下拉；要编辑的测试对象由脚本自己建，收尾只删自己建的记录。
