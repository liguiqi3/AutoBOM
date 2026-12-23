---
title: 权限、访问控制与审计
description: 权限点、角色与数据范围、判断权限的唯一入口与几条防护、集合的 access 函数、Local API 必须显式关闭 overrideAccess，以及审计是怎么写入与脱敏的
sidebar_position: 6
---

AutoBOM 的权限模型是「权限点 + 角色 + 数据范围」三层，审计是对所有关键操作的追加式记录。这一页是给要改权限或新增数据的人看的——**权限是最容易出安全缺陷的地方**，请务必读完「必须显式关闭 overrideAccess」一节。

## 权限点 {#permissions}

权限点全集（44 个）定义在一个文件里：`src/lib/access/permissions.ts` 的 `permissionCatalog`，按「域.动作」命名，类型即文档。账号能做什么只看它有没有对应的权限点，不再看「它是什么角色」。

| 域 | 权限点 |
| --- | --- |
| 后台 | `admin.access` 进入后台 |
| 账号与角色 | `users.read`、`users.manage`、`roles.read`、`roles.manage` |
| 规则 | `rules.read`、`rules.write`、`rules.publish`（复制合并、发布、归档规则版本）、`rules.personal`（个人规则） |
| 导入与导出 | `jobs.read`、`jobs.retry`、`jobs.rollback`（撤销一次导入产生的数据）、`jobs.import`（后台数据导入）、`exports.read` |
| BOM 转化 | `bom.import`、`bom.read`、`bom.review`、`bom.reparse`、`bom.export`、`bom.lifecycle`（交付、重开交付、归档、冻结）、`runs.rerun` |
| 复核队列 | `review.claim`（领取、释放自己领取的）、`review.assign`（分派、替人释放）、`review.triage`（定优先级、截止时间、项目） |
| 行评论 | `review.note`（查看与添加行下的内部备注；对客户的提问只要 `bom.review`）。集合只经 review 模块的服务写入 |
| 四眼审批 | `review.approve`（通过或驳回他人复核完的 BOM；申请人本人及参与过该 BOM 复核的账号不能审批）。状态只经 review 模块的服务写入 |
| 主数据 | `customers.read`、`customers.write`、`materials.read`、`materials.write`、`libraries.own`（建自己的物料库、往里导入物料、维护库与库里的物料；匹配时选用自己的库） |
| 成本与报价 | `prices.read`、`prices.manage`（价格表、价格条目、汇率与报价条款）、`quotes.read`（报价单、明细、成本与毛利，导出与下载）、`quotes.create`（生成、重新计价、批量报价）、`quotes.issue`（发布，以及接受 / 拒绝 / 作废）、`fees.read`（加工费规则库的版本、基线、检查项与代码映射）、`fees.manage`（复制草稿、整份替换、统一上调、发布、登记代码与设置映射） |
| 文件、审计与数据 | `files.read`、`audit.read`、`data.maintain`（修改或删除 BOM、匹配记录、导入配置、文件库、暂存记录；设置或取消 BOM 行上的子 BOM 引用） |
| 企业登录 | `sso.manage`（在后台配置企业登录的提供方：端点、字段映射、密钥与启用开关；内置角色里只有系统管理员有） |

### 新增一个权限点 {#add-permission}

1. 在 `permissionCatalog` 里加一行：中英名称与一句说明（`entry()`），并在 `lib/payload/labelTranslations.ts` 里补上日、法、德、韩四种语言的叫法与说明（角色表单里按后台语言显示，`labelTranslations.test.ts` 会查漏掉的）。
2. 决定哪些内置角色默认拥有它：改 `modules/identity/services/builtInRoles.ts`。清单是写死的，以后新增权限点时逐个角色决定，不用「全部减去几个」。
3. 用在集合的 `access`、路由守卫或页面守卫上（见下面的[判断权限的唯一入口](#policy)）。
4. 补用例：集合层面的权限点加进 `tests/int/permissions.int.spec.ts` 的表里；只守在业务模块服务上的（如 `review.claim`、`rules.publish`）也加进这张表，操作写成调服务；只存在于路由上的加进 `tests/e2e/permissions.e2e.spec.ts`，按真实请求各做一次允许与拒绝。
5. 已有数据库上的内置角色不会自动拿到新权限点：写一条迁移把它补进对应的角色，或者由管理员在后台勾选。

## 角色 {#roles}

角色是数据，保存在 `roles` 集合里：名称（中英各一）、编码、权限点、数据范围、是否内置、是否启用。四个内置角色是预置数据，由迁移写入；之后管理员可以在后台调整它们或新增角色——**新增一个角色不需要改代码**。

| 内置角色 | 编码 | 拥有的权限点 | 不拥有的 | 数据范围 |
| --- | --- | --- | --- | --- |
| 系统管理员 | `admin` | 全部。这个角色始终拥有全部权限，不能被削弱或停用 | — | 全部数据 |
| 物料工程师 | `engineer` | 除下列五项之外的全部 | 账号与角色的查看以外操作（`users.read`、`users.manage`、`roles.manage`）、企业登录（`sso.manage`）、规则版本流转（`rules.publish`） | 全部数据 |
| 普通用户 | `user` | 上传转化、查看、确认、重新解析、导出、重跑匹配、查看客户与物料、个人规则、查看导入任务、复核队列的领取、焊接板的上传与查看、自己的物料库（`libraries.own`） | 其余全部，包括 `admin.access`、分派与分诊 | 授权客户范围内的数据 |
| 只读审计员 | `auditor` | 进入后台、查看角色 / 规则 / 导入任务 / 文件库 / 审计日志 / BOM / 客户 / 物料 / 价格 / 报价单 / 加工费（`prices.read`、`quotes.read`、`fees.read`） | 所有写入类的权限点 | 全部数据 |

账号关联一个角色（`users` 的 `role` 关系字段）。读账号的时候，集合的读取钩子按角色补出三个不落库的字段（`modules/identity/services/roleResolution.ts`），判断权限只看它们：

| 字段 | 含义 |
| --- | --- |
| `roleCode` | 角色的编码；角色停用或缺失时为空 |
| `permissions` | 角色上的权限点；角色停用时为空数组 |
| `dataScope` | 角色的数据范围；角色停用时按「本人」 |

每次读取都按角色的当前值计算，所以改角色的权限点、改账号的角色、停用角色，都对下一次请求立即生效，不需要重启，也不需要清缓存。

### 角色与账号的防护 {#guards}

规则写在集合钩子里（`modules/identity/services/roleGuards.ts`），后台表单与接口共用。没有登录用户的调用（导入、种子、迁移）不受限。

| 规则 | 拒绝时 |
| --- | --- |
| 角色的编码与「内置」标记创建后不能改 | 422 |
| 内置角色不能删除；还有账号在用的角色不能删除 | 422 |
| 系统管理员角色不能被削弱或停用：提交了别的权限点、范围或状态，也按原样写回 | 不报错，值不变 |
| 非系统管理员调整角色时，不能给出比自己更多的权限或更大的数据范围 | 422 |
| 只有系统管理员能分派系统管理员角色，也只有系统管理员能改动或删除系统管理员的账号 | 403 |
| 不能分派权限或数据范围超过自己的角色（否则可以借那个账号提权） | 422 |
| 任何账号不能改自己的角色、不能停用自己 | 422 |
| 没有「管理用户」权限点的账号改自己的资料时，提交了不同的角色、账号状态或客户范围 | 403 |

这几条合起来堵住的是同一条路：一个「只能管账号」的角色，如果不受限，可以重设系统管理员的密码、或者分派一个权限更大的角色再改它的密码，等于给自己提权。

**写账号的应用路由必须带上操作人、不要以系统身份写。** 规则都在钩子里，`payload.create({ …, overrideAccess: true })` 不带 `user` 时钩子看到的是「系统调用」，整组防护都不生效。`POST /api/admin/users` 就出过这个问题：接口只判了调用方有没有 `users.manage`，建号却以系统身份执行，一个只有「管理用户」权限点的账号给自己造一个系统管理员就成功了（在本迭代提交前的自查里发现并修复，回归用例在 `tests/e2e/permissions.e2e.spec.ts`）。正确写法是 `payload.create({ …, user: auth.user, overrideAccess: false })`：访问控制与钩子照常执行，审计也只由钩子记一条。

**最后一行的来历：** 角色、账号状态、客户范围靠字段级写权限守住，没有权限时 Payload 不报错，而是悄悄把字段换回原值，请求照样成功。本人改资料时如果带了这几项，看到的是「保存成功」却什么都没变。所以用户集合在操作开始时记下原始提交（`noteProtectedFields`），校验前对照当前值（`explainProtectedFields`）：真的要改就拒绝并说明原因。提交原样的值不算修改——后台表单保存时会带上全部字段。要注意集合的 `beforeValidate` 钩子拿到的 `data` 已经是字段级处理过的，分不出「提交的就是原值」和「改了但被丢掉」，这也是必须在 `beforeOperation` 里先记下原始提交的原因。

## 数据范围 {#data-scope}

访问策略 = 权限点判断 + 范围约束。范围挂在角色上，客户清单挂在账号上（`accessibleCustomers`）。

| 角色的数据范围 | 有客户字段的集合（客户、导入配置、BOM、匹配记录…） | 没有客户字段、只有归属人的集合（导入任务） | 两者都没有的集合 |
| --- | --- | --- | --- |
| `all` 全部数据 | 不限制 | 不限制 | 不限制 |
| `customers` 授权客户范围内 | 只看 `accessibleCustomers` 里的客户名下；一个客户都没授权时什么都看不到 | 只看自己触发的 | 不给看 |
| `own` 本人创建或触发的 | 只看归属人是自己的 | 只看自己触发的 | 不给看 |

「不给看」在 Local API 与 Payload REST 里表现为访问控制返回 `false`，请求得到 403；页面按需要把它转成 404。导入任务对「客户」范围是按人收窄的：同一个客户的两个普通用户互相看不到对方触发的任务。列表类服务（如报价单列表与总览）遇到「授权客户范围、却一个客户都没授权」的账号时直接给空结果，不让整页因为 403 报错。

### 物料与物料库 {#material-libraries}

物料、参数、别名三张表多了一个归属维度：物料库（`material-libraries`，v2.32.0 起）。系统库由平台维护，私有库属于建立它的账号。三张表的访问控制是同一个写法（`services/libraryAccess.ts`）：

| 账号 | 读 | 写（新建、修改、删除） |
| --- | --- | --- |
| 数据范围是「全部」，有「物料：查看」或「物料库：自建维护」 | 所有库 | 有「物料：维护」：所有库 |
| 数据范围不是「全部」，有「物料：查看」 | 系统库 | — |
| 数据范围不是「全部」，有「物料库：自建维护」 | 自己的私有库 | 自己的私有库 |
| 以上都没有 | 不给看 | 不给写 |

两类权限点都有时，读的范围是系统库加自己的私有库，写的范围看「物料：维护」给到哪几个库。几个细则：

- 物料库集合本身：读的口径同上；新建要「物料库：自建维护」，类型与建立人由变更钩子定、不交给请求（提交 `system` 也还是建立人的私有库）；改名与删除是建立人自己，或有「物料：维护」且数据范围是「全部」的角色；建立人与类型不能改（提交了不同的值是 403）；删除只经服务 `deleteLibrary`，先核对库里的物料有没有被引用。
- 物料不换库：更新时提交了不同的 `library` 是 400。参数与别名的库跟着物料走（校验之前按物料补上）。
- 不带登录账号的写入（种子脚本、导入、用例里的 `overrideAccess`）不做「这个库写不写得了」的核对：访问控制排在变更钩子之前，没有账号还走到了变更钩子，只可能是绕过访问控制的写入。
- 导入任务的读权限多一种情形：只有「物料库：自建维护」的账号，除了自己触发的 BOM 导入，还列得出目标是自己私有库的物料导入任务。
- 物料检索「按复用次数排序」的那条 SQL 不经过集合访问控制，自己带上同一个库范围（`services/usage.ts` 的 `listMaterialIdsByReuse`）；物料数据治理的完整度报告与重复检测只看系统库。
- 调用方指名一只物料的入口不靠集合访问控制：服务里取物料多半越过权限，所以各自按库判——复核台的手工绑定（`canUseMaterial`；按编号找时并上他用得了的库），物料使用记录的路由与物料收藏（`findReadableMaterial` 按访问控制取，收藏清单只列还读得到的物料），真值表与价格数据（只认系统库）。物料变更申请只针对系统库：提交与审批时目标物料、合并的重复物料都要在系统库里，「编码有没有被占用」也只在系统库里看。

### 报价单是只读集合 {#quotations}

`quotations`（报价单）带着成本与毛利，读它按 `quotes.read` + 客户范围收窄；**新建、修改、删除一律 `() => false`**——后台表单与 Payload REST 都关着，状态与明细只由 `quotation` 模块的服务改（生成、重新计价、发布、结论，每一步先核对权限点与客户范围、再记一条带语义的审计）。`quotation-runs`（批量任务）同理只读，要 `quotes.create`。`quotation-revisions`（计价记录，每算一次一条快照）也是只读：读它按 `quotes.read` + 客户范围收窄，新建、修改、删除一律 `() => false`，记录只由生成与重新计价经 Local API 追加。报价单的导出文件走文件下载接口：有 `quotes.read` 且这份报价单的客户在范围内就放行（`exportFile` 是最近的一份，`exportHistory` 是历次导出，按两者查）。

### 加工费的两个集合也是只读集合 {#processing-fees}

`processing-fee-lists`（加工费规则库的版本）带着成本数据，读它按 `fees.read`；**新建、修改、删除一律 `() => false`**——版本只由 `processingFee` 模块的服务写（复制草稿、整份替换、统一上调、发布，每一步核对 `fees.manage`、记一条带语义的审计；发布的只追加：改动是复制成新草稿再发布，已发布的版本不原地改）。`processing-fee-code-maps`（加工费代码映射）同样只读，要 `fees.read`，写入只经服务的登记与映射（幂等，覆盖写带 `previousRuleId` 的审计）。普通用户的预置角色没有 `fees.read`——成本类数据不外泄；工作台页面 `/processing-fees` 与它的 Server Actions 各自核对这两个权限点，页面级的判定绕不过动作这一层。

### 只属于本人的集合 {#personal}

有一类集合不看角色的数据范围，只认归属人。`notifications`（站内通知）是每个账号自己的收件箱，它的访问控制写成「本人」：

- **读取**：`({ req: { user } }) => user ? { recipient: { equals: user.id } } : false`。登录了就只能查到自己名下的；按 ID 读别人的通知，落进同一条读取约束，得到 404。
- **新建、修改、删除**：一律 `() => false`，对 Payload REST 与后台完全关闭。写入只经 notify 模块的服务（系统身份）；标已读走应用接口 `POST /api/notifications/read`，服务里的更新条件带着接收人，所以给别人的通知 ID 也改不动。

个人正则规则（`user-regex-rules`）也按归属人收窄，但它允许本人经 REST 增改；站内通知是只追加的，这是两者的区别。

## 判断权限的唯一入口 {#policy}

集合的访问控制、自定义路由、页面与后台组件都调用 `src/lib/access/policy.ts`，不再各写一套角色判断。这个文件只有纯函数，服务端与客户端组件都能用。

| 函数 | 用在哪 | 说明 |
| --- | --- | --- |
| `can(user, …权限点)` | 任何地方 | 有其中任何一个权限点即算有。没有用户、角色缺失或停用时一律为 `false` |
| `allow(…权限点)` | 集合的 `access` | 整份允许或拒绝 |
| `scoped(权限点, { customer, owner })` | 集合的 `access`（读取） | 先判权限点，再按数据范围收窄成查询条件 |
| `scopeConstraint(user, { customer, owner })` | 自己拼访问控制时 | 只做范围收窄，返回 `true`、`false` 或查询条件 |
| `canAccessCustomer(user, customerId)` | 路由里按客户逐条判断 | 能否读写某个客户名下的数据 |
| `seesEverything(user)` | 需要区分「范围是全部」的少数地方 | 数据范围是不是 `all` |
| `accessibleCustomerIds(user)` | 需要客户清单的地方 | 账号的 `accessibleCustomers`（ID 数组） |
| `deniedMessage(权限点)` | 路由因权限点不足而返回 403 时 | 「当前账号没有「…」权限。」点名缺的权限点，叫法与角色表单一致；`i18n/apiMessages` 按请求的六种语言返回对应文案 |

```ts
// 集合：读取先判权限点再按范围收窄；写入整份允许或拒绝
access: {
  read: scoped('bom.read', { customer: 'customer' }),
  create: allow('bom.import'),
  update: allow('data.maintain'),
}

// 路由：先判权限，再查记录、再判范围
if (!can(auth.user, 'bom.export')) return jsonError(deniedMessage('bom.export'), 403)
const bomFile = await payload.findByID({ collection: 'bom-files', id, overrideAccess: true }).catch(() => null)
if (!bomFile) return jsonError('BOM 不存在。', 404)
if (!canAccessCustomer(auth.user, relationId(bomFile.customer))) return jsonError('当前账号无权导出该客户的 BOM。', 403)

// 页面与服务端组件：入口按权限点显示；页面里读数据要显式关掉 overrideAccess（见下）
const user = await requireAuthenticatedUser()
const canWrite = can(user, 'rules.write')
```

**先判权限，再查记录。** 反过来的话，「404 不存在」和「403」的区别会告诉没有权限的人某条记录在不在。

**拒绝原因按权限点写，不要按角色写。** 角色是数据，管理员可以新建一个「能发布规则的审计员」，「仅系统管理员可以…」这类话随时会变成错的。路由里用 `deniedMessage('权限点')`；钩子里的原因从词典取（`adm.*.reason.*`），同样点名权限点。

**按条件批量操作时访问控制拿不到单条 ID**：这时返回 `true` 放行到钩子，由钩子逐条判断（规则版本的 `updateDraftOnly` 就是这么做的）。

## 后台门禁 {#admin-gate}

`admin.access` 决定谁能进后台。普通用户没有这个权限点：Payload 后台的任何页面都显示「没有进入后台的权限」，页头与侧栏也不出后台入口。普通用户仍然经工作台使用自己的功能，接口各受各的集合访问控制。门禁本身只是一层界面上的拦截，真正的边界仍然在集合与路由的访问控制上。

实现：`app/(payload)/admin/[[...segments]]/layout.tsx` 是自己加的一层布局（同目录下 Payload 生成的 `page.tsx` 不要改）。v0.14.0 起手写的工作台管理页面已经删除，后台页面只有 Payload 后台这一处，门禁也只有这一层；旧地址在 `next.config.ts` 里永久重定向到后台里的对应页面，对应关系只有 `src/lib/adminRoutes.ts` 这一份。

**没登录的人**访问 `/admin/…` 由 `src/proxy.ts` 转到工作台的登录页（`/login?next=原地址`），登录后回到原本要去的页面；全站只有这一个登录入口，Payload 自带的登录页、退出页也走它。`next` 只收站内路径（`src/lib/auth/nextPath.ts`）：`//host`、`/\host` 这类会被浏览器当成外部地址的写法一律不收，否则登录页就成了跳转到外站的入口。`src/proxy.ts` 只看有没有会话 cookie、不校验令牌，令牌过期由 Payload 照常处理；创建第一个账号、找回密码、重置密码这些页面不需要登录，不在拦截之列。

## 权限矩阵 {#matrix}

完整的操作 × 角色矩阵见用户手册的 [角色权限](/user-guide/admin#roles)。新增任何接口或页面时，请对照它决定该不该加权限点或范围判断，并补进矩阵。

## 必须显式关闭 overrideAccess {#override-access}

:::danger 这是最重要的一条
Payload 的 **Local API**（在服务器代码里调用 `payload.find`、`payload.findByID`、`payload.create` 等）默认 `overrideAccess: true`，**完全不执行**集合的访问控制。只有 Payload REST 才默认执行。
:::

v0.12.0 之前，BOM 详情、导入任务详情、匹配详情与匹配记录列表四个页面的服务端查询只传了 `user`、没有传 `overrideAccess: false`，注释里写着「不传即由 access 把关」——实际并没有生效，范围受限的普通用户凭 URL 就能打开任何客户的数据。而 v0.8.0 的权限矩阵复核只测了自定义接口与 REST，没有覆盖页面，所以一直没被发现。

**约定**：页面与 `lib` 里凡涉及按客户范围或按人限制的集合，Local API 查询必须显式传 `overrideAccess: false` 并带上 `user`。

```ts
// 错：不执行访问控制，任何用户都能读到全部
const job = await payload.findByID({ collection: 'import-jobs', id, user })

// 对：先按访问控制授权，越权会抛错，由页面转成 404
const job = await payload.findByID({ collection: 'import-jobs', id, user, depth: 0, overrideAccess: false })
```

### 按条件删除要看返回值 {#delete-where}

`payload.delete` 带 `where` 时是逐条删的：某一条被删除前钩子拦下（例如用户还有业务记录、按约定不许删）**不会抛错**，这一条的错误收集在返回值的 `errors` 里，其余照常。按 `id` 删除才会抛。清理代码只写 `try / catch` 的话，会以为已经删掉了：

```ts
// 错：被拦下时不抛错，什么也发现不了
await payload.delete({ collection: 'users', where: { email: { equals: 'dev@autobom.local' } }, overrideAccess: true })

// 对：检查返回值
const deleted = await payload.delete({ collection: 'users', where: { email: { equals: 'dev@autobom.local' } }, overrideAccess: true })
if (deleted.errors.length > 0) throw new Error(deleted.errors.map((item) => item.message).join('；'))
```

端到端共用的测试账号曾经就这样留在了库里（外加没有带 `overrideAccess`），见 `tests/helpers/seedUser.ts`。

### 「先授权、再展示」的写法 {#authorize-then-load}

有些页面需要在授权之后带关系展开读一遍供展示。如果直接给整个查询加 `overrideAccess: false`，普通用户无权读取的关联集合（如规则版本、用户）会展开不出来，界面上退化成一串 ID。所以推荐两步：

```ts
// 1. 授权：只读 ID，不展开关系
await payload.findByID({ collection: 'bom-files', id, user, depth: 0, overrideAccess: false })
// 2. 展示：授权已通过，后续关联查询以这个已授权的记录为条件，沿用默认的 overrideAccess
const bomFile = await payload.findByID({ collection: 'bom-files', id, depth: 2 })
const runs = await payload.find({ collection: 'matching-runs', where: { bomFile: { equals: id } }, depth: 2 })
```

这样既守住了边界，界面上的规则版本、确认人等字段也能正常显示。

### 怎样验证 {#verification}

- **按角色用 URL 逐个打开页面**，检查正文里没有对方的数据。只测 REST 接口不算验证过——那正是 v0.8.0 漏掉的原因。
- 每个权限点至少一条允许与一条拒绝的用例：`tests/int/permissions.int.spec.ts` 用「只有这一个权限点」的账号做受控操作，再用只有无关权限点的账号做**同一条**操作；`tests/e2e/permissions.e2e.spec.ts` 让四个内置角色按地址打开后台页面，按真实请求覆盖只在路由上守卫的权限点，并演示了新增角色只在后台配置就生效。
- **一个权限点守着几处判断时，每一处各写一条操作，拒绝情形逐条检查。** 「列出账号」和「按 ID 读别人的账号」是两处判断：只测前者的话，后者被改成对所有人放行，用例照样全绿（2026-11-27 反向验证时漏过一处）。
- **新写的防护要做反向验证**：把判断逐个改坏，确认对应用例失败、失败在预期的那条上，再整份拷回并复跑。**在开发库的一次性副本上做**：防护改坏后，用例里「本应被拒绝」的操作会真的成功，直接对着开发库跑会削弱内置角色。用例的收尾也要按「这些操作可能成功过」来写：按 ID 清理自建的记录，把内置角色恢复成预置定义。
- 集成测试里直接调用页面的加载函数，断言范围外会抛错（见 `tests/int/scopedRead.int.spec.ts`）。
- 端到端测试里用低权限账号打开范围外的页面，断言返回 404（见 `tests/e2e/scoped-user.e2e.spec.ts`）。

### 能不能改由文档状态决定 {#state-locked}

有些文档一旦进入某个状态就不能再改：已发布、已归档的规则版本和它们里面的规则。做法分三层，缺一不可：

1. **访问控制回答「现在能不能改」**。集合的 `access.update` 按文档当前状态判断（`modules/rules/services/versions/access.ts`）：草稿返回 true，其余返回 false。后台据此把整份表单渲染成只读、不出现保存按钮；经 Payload REST 的普通更新返回 `403`。不要用字段级的写权限来做这件事——这个版本的 Payload 不会把它渲染成只读，字段看起来还能改，保存时才被拒。
2. **状态本身的改变走专门的接口**（`POST /api/rule-versions/{id}/transition`）。它要求 `rules.publish` 权限点，在访问控制之外以系统身份写入（`overrideAccess: true`），所以必须自己核对操作人；后台的发布、归档按钮用的是这个接口。
3. **规则写在集合钩子里**（单向流转、同样的权限点、发布门槛），不依赖调用方是谁：批量更新、导入、脚本这些绕过访问控制的路径同样被拦住。

发布前仿真与它的门槛用的是同一个权限点 `rules.publish`：发起仿真、查看与删除仿真记录和逐行差异都要它——差异里有样本 BOM 的行与物料，固定样本清单又是跨客户的。门槛开着的库发布草稿时，可以在同一个流转接口里带 `overrideReason` 越过（5 到 500 个字）：原因经 `req.context.rulePublishGateOverride` 交给集合钩子，由钩子写进版本记录并写审计；长度在接口的入参校验里核一次，钩子里再核一次，不经接口、直接调本地 API 的路径同样被拦。越过不需要第二个人批准，所以这道门槛是提醒，不是审批。

判断状态要查库。同一个请求里多个文档会反复问同一个问题，结果挂在 `req.context` 上共用，不要每条文档都查一次。

**拒绝的理由要带状态码**。钩子里给用户看的拒绝用 `APIError(message, 422)`（或 403）：普通 `Error` 经 Payload 的 REST 会变成 500，原因被换成「Something went wrong」。后台表单、行内编辑、原手写页面都靠这个把原因显示出来。应用自己写的路由（`app/api`）里对应的是 `PublicError`，经 `handleRouteError` 按状态码回原因，见[开发约定与测试](/dev/conventions#coding)的「接口失败」一行。

集成用例见 `tests/int/ruleLifecycle.int.spec.ts` 与 `tests/int/regexOperatorRules.int.spec.ts`。

**另一种情形：字段只能经某条路径改。** 复核队列的字段（`bom-files` 上的负责人、优先级、截止时间、完成时间、项目）不带状态判断，但领取、分派、分诊各要自己的权限点、数据范围与审计，只在 review 模块的服务里做（`modules/review/services/queue.ts`，在锁住这份 BOM 的事务里写入）。为了不让后台表单或 Payload REST 绕过去，`bom-files` 的变更钩子在更新时拦下这些字段的实质改动并说明去哪里改；表单原样提交回来的值与空值直接丢掉，新建 BOM 时带上不受限（`guardReviewQueueFields`，`modules/bom/collections/BomFiles.ts`）。用例见 `tests/int/reviewQueue.int.spec.ts`。

## 404 的实现 {#not-found}

详情页没有加载骨架（骨架只挂在列表路由上），所以 `notFound()` 能返回真实的 HTTP 404。如果给详情页加 `loading.tsx`，页面会变成流式渲染，404 的状态码就变成 200 了。

## 审计 {#audit}

### 两条写入路径 {#audit-paths}

| 路径 | 位置 | 适合 |
| --- | --- | --- |
| 集合钩子 | `modules/platform/services/audit/hooks.ts`：`auditAfterChange`、`auditAfterDelete` | 数据的增删改：自动记录操作人与前后快照 |
| 显式调用 | `modules/platform/services/audit/record.ts`：`recordAudit(payload, { actor, module, action, targetType, targetId, afterData, meta })` | 不经过集合钩子的用户动作：上传、重跑、重试、确认、导出、下载、登录 |

动作名尽量语义化，便于审计员按动作筛选：

| 场景 | 做法 |
| --- | --- |
| 规则版本的状态流转 | 记 `publish`、`archive`，而不是笼统的 `update` |
| 人工确认 | 记 `review_confirm_candidate`、`review_manual_bind` 等 |
| 管理员维护账号 | 有 `users.manage` 权限点的操作人在后台或经管理接口新建、修改、删除别人的账号，记 `admin_create_user`、`admin_update_user`、`admin_delete_user`，模块归「用户」；本人改自己的资料仍记普通的 `update`。一次操作只记一条：应用路由不再自己另记，统一由集合钩子记 |
| 系统重放 | 重跑时沿用的人工结论**不**重复记审计（`context: { skipAudit: true }`） |

写入失败时的处理分两种：请求没有开事务时，审计只是一条独立的语句，失败只打告警、不影响已经完成的业务写入；
请求在事务里时，审计写入与业务写入在同一个事务里，要么一起成功，要么一起失败——一条失败的语句已经让事务无法提交，
钩子会把原因直接抛出去，而不是继续走到一个更难懂的提交错误。

### 审计写入要加入当前事务 {#audit-transaction}

集合钩子写审计时必须把 `req` 传进去（`payload.create({ …, req })`），让审计写入加入当前请求的事务。不带 `req` 时审计在另一个连接上写入，而审计行的「操作人」外键要校验用户行：如果本次改的正是操作人自己的账号，更新事务还锁着那一行，两个连接互相等待，请求永远不返回。管理员在后台修改自己的资料时实测挂死过，回归用例是 `tests/int/selfEdit.int.spec.ts`。

### 快照脱敏 {#sanitize}

`audit-logs` 对审计员开放，所以快照写入前经过 `modules/platform/services/audit/sanitize.ts`：递归剔除密码、盐、会话、重置 / 验证令牌等字段，包括其它集合快照里被展开的用户关系。新增含敏感信息的字段时，记得加进脱敏列表。

账号快照里的角色记的是**角色编码**，不是角色记录的 ID；按角色补出来的权限字段也不进快照。变更前的文档没有经过读取钩子，所以用户集合给审计钩子传了一个整理函数（`accountSnapshot`，见 `modules/identity/services/roleResolution.ts`），在脱敏之前按 ID 把编码查出来。其它集合如果也有「库里存 ID、给人看要换算」的字段，照这个做法传整理函数，不要在平台层写业务规则。

### 只读 {#immutable}

`audit-logs` 集合的 `update` 与 `delete` 被访问控制完全禁止，只有带 `audit.read` 权限点的账号才能读取。

### 登录钩子里的陷阱 {#login-hooks}

用户集合的 `afterLogin` 钩子执行时，登录事务仍然开着，Payload 已为写入会话对用户行做了整行更新并持有排他锁。此时**同步**更新该用户、或插入带该用户外键的审计行，会和登录事务互相等待导致挂死。所以「最近登录时间」与登录审计是异步补记、不阻塞登录。同样的限制适用于任何在事务中触发的钩子。

登录钩子是特例：它拿不到 `req`（登录操作没有「当前请求用户」这一说），所以只能异步补记。其余集合的钩子有 `req`，做法是把审计写入并入同一个事务（见上面「审计写入要加入当前事务」），而不是照搬登录钩子的异步写法。

## 相关页面 {#next}

- [系统架构](/dev/architecture)
- [Payload REST 与查询语法](/api/payload-rest)
- 测试：[开发约定与测试](/dev/conventions)
