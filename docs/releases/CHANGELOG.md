# [2.41.0](https://github.com/liguiqi3/AutoBOM/compare/v2.40.0...v2.41.0) (2026-12-31)


### 新功能

* 匹配质量按客户 / 规则版本拆分与导出，多实例本机实测记录

- analytics 增加 quality.breakdown（byCustomer / byRuleVersion：BOM 数、行数、已匹配/确认行、匹配率；
  规则版本取每份 BOM 最近一次已完成匹配运行引用的版本）
- GET /api/reports/quality-export 增加 kind=by-customer|by-rule-version；质量页签新增拆分表与两个导出按钮
- 六种语言词典 +6 键（4,469），文档站 api/deliveries-reports、deploy/production（本机两实例 50 并发 / 12 并发 + 6 导入实测通过口径）、dev 规模数字（表格 116、工作台 90）
- 多实例实测：50 并发 60 秒 4,968 次请求页面 p95 803ms / 接口 374ms / 健康 269ms，0 个 5xx；12 并发 20 秒 + 6 份导入全部完成 6/6

# [2.40.0](https://github.com/liguiqi3/AutoBOM/compare/v2.39.0...v2.40.0) (2026-12-30)


### 新功能

* 匹配质量趋势与补料建议导出、多实例部署模板与容量压测多实例轮询

- 报表质量页签新增「逐日匹配质量趋势」（BOM 数、总行数、已匹配/确认行、待复核行、人工改判、匹配率），analytics 增加 quality.dailyTrend
- 新增 GET /api/reports/quality-export?kind=trend|replenishment CSV 导出（表头按界面语言），质量页签两个导出按钮
- 新增多实例部署模板 docker-compose.scale.yml（web-2 / worker-2，--profile scale-3 再加 web-3 / worker-3）
- loadtest.mjs 新增 --instances 多实例轮询（浏览、导入与健康探针按实例分摊），实测两个本地实例通过口径
- /devplan：已发布里程碑补 v2.38.0 / v2.39.0 / v2.40.0，Web 下一迭代文案更新
- 六种语言词典 +18 键（4,457 → 4,463），文档站中英与帮助中心同步

# [2.39.0](https://github.com/liguiqi3/AutoBOM/compare/v2.38.0...v2.39.0) (2026-12-29)


### 新功能

* 容量与会话趋势：每日容量快照、运维台趋势与告警阈值、趋势 CSV 导出

- 新表 system_metrics_daily（迁移 77）与只读集合 system-metrics-daily：Worker 每 5 分钟检查一次，当天第一次运行时采一行容量快照（连接、会话、每进程连接池），同一天不重复写，多 Worker 用咨询锁互斥，保留 120 天
- 系统设置新增容量告警阈值两项（警告 80% / 严重 95%，默认值，可在后台改）
- 运维台新增「容量与会话趋势」面板：最近 14 天逐日明细、峰值连接占用与过期会话、告警级别、导出 CSV
- GET /api/admin/diagnostics 增加 capacityTrend；新增 GET /api/admin/diagnostics/capacity-trend（CSV 导出）
- 六种语言词典 +20 键（4,425 → 4,445），运维台加入接词典守护清单（83 个文件），后台叫法四种语言译文补齐
- 文档站中英：管理接口、生产部署、可观测性、数据模型、架构/后端/前端/国际化/现状与路线图、用户指南；帮助中心六份指南同步

# [2.38.0](https://github.com/liguiqi3/AutoBOM/compare/v2.37.0...v2.38.0) (2026-12-29)


### 新功能

* 发版计划页更新——Windows 桌面客户端优先推进并增加仓库与下载入口，Android APP 搁置为 TODO

按维护人 2026-12-29 的规划：/devplan 分三段「推进中 / 规划中」（Windows 桌面客户端优先开发 + Web 下一迭代）、「搁置（TODO）」（Android APP，只登记待办不做日期跟踪）、「已发布」；Windows 条目带客户端仓库 liguiqi3/AutoBOM-Windows 与下载目录 /assets/autobom/windows/ 的链接，文案说明离线本地模式、解压免安装与 Setup.exe 向导安装；站点词典新增 7 个键（4425 键）；产品需求 v1.121 / A.12、平台蓝图与文档站同步；内容与守护用例更新。

# [2.37.0](https://github.com/liguiqi3/AutoBOM/compare/v2.36.1...v2.37.0) (2026-12-25)


### 新功能

* 官网发版计划时间线页与首屏排版调整，补充安卓与 Windows 客户端后续规划

主站首屏：标题与导语字号收小一档、行距放宽；右上角「规则版本」浮卡改为示意窗口标题栏下的规则版本条，布局不再突兀。新增 /devplan 发版计划页（顶栏与页脚入口）：纵向时间线列出后续计划（Web 下一迭代、Android APP 适配计划、Windows 桌面客户端开发计划，只规划不启动）与 13 个已发布版本里程碑，版本号链接公开仓库对应 Release 标签；六种语言文案、深浅主题样式、内容与端到端用例。同步文档站中英（路线图、前端、提交规范与自动发布、首页）、规模数字与守护开关注释。

## [2.36.1](https://github.com/liguiqi3/AutoBOM/compare/v2.36.0...v2.36.1) (2026-12-25)


### 缺陷修复

* 数据维护测试改用真实当前时间，避免过期会话清理误删并行用例会话

# [2.36.0](https://github.com/liguiqi3/AutoBOM/compare/v2.35.0...v2.36.0) (2026-12-25)


### 新功能

* 匹配质量与容量可观测性：补料建议增强、私有库复用报告、过期会话清理、多实例准备

匹配质量报表：未匹配原因改按统计窗口内当前待复核行的诊断统计（同一 BOM 重跑不重复计数），补料建议带涉及 BOM 数、主未匹配原因与物料检索入口。私有库复用报告：GET /api/material-libraries/{id}/usage 与「我的物料库」的复用报告面板（使用率、涉及 BOM 与项目、最常复用与未使用物料，按客户范围收窄）。过期会话清理：保留期清理删除已过期 users_sessions（过期即清、写审计 prune_expired_sessions），维护台展示。多实例准备：连接池环境变量 PAYLOAD_DB_POOL_MAX / APP_DB_POOL_MAX，容量报告与运维台「容量与多实例」面板，Compose 设置 POSTGRES_MAX_CONNECTIONS 默认 200，定时报表扫描加数据库咨询锁。同步六种语言词典、帮助中心六份指南、文档站中英、API 路由文档与测试。

# [2.35.0](https://github.com/liguiqi3/AutoBOM/compare/v2.34.0...v2.35.0) (2026-12-25)


### 新功能

* 工作台客户列表与客户导入导出，物料库整体备份恢复，自助注册前置条件

客户列表（新增 /customers 页面与导航）：按数据范围分页查客户并带项目数 / BOM 数、搜索与状态筛选，新建 / 编辑 / 删除（删除受引用保护），导出 .xlsx 与模板，导入客户表（新增 customer_import 导入任务、staging-customer-records 暂存集合与 Worker 处理，按编码或名称更新或新建、重复文件不重复执行，迁移 76 条）。物料库备份与恢复：GET/POST /api/material-libraries/backup 把账号自己建立的私有物料库导出为 JSON、恢复成新的私有库（同名不同内容加序号、同一备份按摘要跳过），「我的物料库」加备份与恢复面板。自助注册前置条件：设置读取补全 registrationPrerequisites，运维台加一屏前置条件面板，注册页在开关打开但通道不可用时给出准确提示。文档站中英、帮助中心六份指南、接口文档与六种语言词典 / 接口报错 / 后台叫法同步；新增客户管理与备份恢复集成用例、客户工作表与注册前置条件单元用例、客户列表与备份面板端到端用例。

# [2.34.0](https://github.com/liguiqi3/AutoBOM/compare/v2.33.1...v2.34.0) (2026-12-24)


### 新功能

* 物料库成员共享、修订历史与回滚、导入预览与导出，开放接口客户写入与项目

私有物料库可按成员共享（viewer 只读 / importer 可导入与回滚 / manager 可改名与管理成员，系统库不共享，最多 50 人），移出即失效；每次导入与回滚各记一条修订（差异摘要与完整快照），回滚写成新的修订并把物料、参数与别名恢复成目标版（多余物料未引用则删除、被引用则停用）；导入前可预览（不写库）；物料库可导出为与导入同列的 Excel。新增 material-library-members 与 material-library-revisions 两个集合与一条迁移（75 条），API 密钥作用域加 customers:write、projects:read、projects:write；开放接口新增 10 个操作（67 个）：成员、修订、导出，客户新建/修改与项目列表/新建。工作台「我的物料库」加成员、修订、预览与导出操作，六种语言词典与接口报错、后台叫法同步；文档站中英、帮助中心六份指南与用户手册同步。

## [2.33.1](https://github.com/liguiqi3/AutoBOM/compare/v2.33.0...v2.33.1) (2026-12-24)


### 缺陷修复

* 演示自建物料库的工作簿随示例数据包提交，生产镜像里 seed:demo 不再依赖 jszip

- v2.33.0 上线后在容器里补跑 seed:demo 报 Cannot find package 'jszip'：生产镜像只装运行依赖，生成工作簿用的 build.ts 引入了 jszip
- demoLibraries.ts 改成纯模块（两个演示库的物料定义与行）；build.ts 生成 samples/libraries/demo-passives.xlsx 与 demo-devices.xlsx（与示例工作簿同一套写表函数与固定时间戳，逐字节确定）
- seed-demo 改读 samples/libraries 下生成好的两份工作簿，文件不存在时跳过并写明原因
- 用例核对提交的两份工作簿与生成器逐字节一致、物料编号是 DEMO-R / DEMO-D 自己的写法
- samples/README 与 import-formats 两页（中英）同步

# [2.33.0](https://github.com/liguiqi3/AutoBOM/compare/v2.32.0...v2.33.0) (2026-12-24)


### 缺陷修复

* 认证表单改用 POST，脚本加载完成前也不把凭据放进地址栏

- 登录、注册（两步）与找回密码（两步）的五个表单加 method="post"：脚本加载完成前或禁用脚本时原生提交也不把账号与口令写进 URL、访问日志与浏览器历史
- 新增 AuthFormGuard 挂在 (auth) 布局：首屏内联脚本在捕获阶段拦下 method="post" 表单的原生提交默认动作，React 接管后 onSubmit 照常执行
- 单元 authForms.test.ts 2 条；端到端加一条（拦掉前端 bundle 后提交，地址仍是 /login 无查询串，页面还在）



### 新功能

* 演示自建物料库、主站「越用越顺手」特色与物料库 / 客户列表开放接口

- seed:demo 给试用账号建两个演示自建物料库（常用阻容 12 只、器件与接口 9 只，自有编码、修订 2、按文件哈希幂等），物料取自虚构示例数据包、工作簿运行时生成
- 公网主站：能力项 material-libraries 与详情页、首页「专属数据 · 越用越顺手」专节与 LibraryMock、能力通栏卡、在线演示页四步、部署页 FAQ；六种语言加 34 键、改 7 键
- 开放接口：物料库六个操作与客户列表两个只读操作、三个作用域（libraries:read / libraries:write / customers:read）与一条迁移（73 → 74），GET /api/v1/materials 支持 libraryId；OpenAPI 规范、用量接口名表、接口报错六语与契约用例同步
- 文档站中英、帮助中心六份用户指南同步

# [2.32.0](https://github.com/liguiqi3/AutoBOM/compare/v2.31.1...v2.32.0) (2026-12-23)


### 新功能

* 物料库——每个账号自己的物料数据（按库隔离、一次匹配一个库、我的物料库页面）

- 数据层：新集合 material-libraries 与三条迁移（系统库按固定编号写入、存量物料归系统库、物料/参数/别名/导入任务/暂存记录/匹配运行/BOM 文件各加库列、编码唯一索引改成按库；权限枚举与内置角色加 libraries.own）
- 按库隔开：物料三张表的访问控制与钩子按库收窄；调用方指名一只物料的入口（复核台手工绑定、使用记录、收藏、变更申请）只认用得了的库，变更申请只针对系统库
- 一次匹配一个库：scopedToLibraries 把匹配的每一次物料查询收窄到这次运行的库；运行与 BOM 记录库、运行另存快照；上传、重跑与开放接口的 JSON 转化、按料号匹配可带 materialLibraryId
- 导入：往私有库导入保留工作簿自己的编码、修订号加一、任务与暂存记录带着库；真值表、价格数据与物料治理只认系统库
- 界面：「我的物料库」页面（建库、改名、删除、导入、查看物料）、上传页选库、物料检索按库筛选、匹配记录详情写明库与修订号
- 六种语言：界面词典 +44 键（4,055 → 4,099）、接口报错 +13 条、后台叫法 +12 键
- 文档站（中英）与帮助中心六份；用例：集成 materialLibraries 6 条、单元 catalog 7 条、端到端 2 条

## [2.31.1](https://github.com/liguiqi3/AutoBOM/compare/v2.31.0...v2.31.1) (2026-12-22)


### 缺陷修复

* 登录页图标与布局对齐，统一页头图标并整理全站勾选框与上传表单

- 登录页左侧三条要点的图标回到方框正中：说明文字的 `.auth-points span` 规则误把图标底座的 span 改成 block，
  改成只认要点文字里的说明（`.auth-points li > div > span`）
- 左侧内容列在品牌面板里横向居中（`.auth-aside-inner`，宽屏不再贴左），右侧表单面板上下边距对称、垂直居中
- 「记住登录」的勾选框改用 `.inline-check` 并与文字垂直居中；全局给复选框与单选框补上 15×15、不吃输入框的
  30px 最小高度与内边距，`.field input` 不再把复选框撑满宽度
- 页头语言切换器的 🌐 与 ▾、账户菜单的 ▾ 换成统一的 AppIcon（globe / 新增 chevron-down），六种语言与三处页头一致
- BOM 焊接上传表单宽屏固定三列（6 个字段正好两排；此前 1440px 以上排成四列、第二排只剩两个），中等宽度两列、手机一列
- 端到端加一条登录页布局断言（图标居中、内容列居中、勾选框 15×15 且与文字对齐）

# [2.31.0](https://github.com/liguiqi3/AutoBOM/compare/v2.30.1...v2.31.0) (2026-12-21)


### 新功能

* BOM 焊接板子工作台加可拖动的左右分隔栏与全屏查看

- 左表与板子视图之间加一条竖向分隔栏：拖动改左右两栏的宽度（25%–75%），双击或回车恢复默认（左表 46%），
  聚焦后方向键每次 2%（Shift 5%）、Home / End 到头尾；比例按百分比记在本机浏览器里（跨标签页同步），
  拖动期间指针捕获、键盘可达（aria-valuenow 跟着走）；窄屏（≤1200px）上下堆叠时分隔栏收起
- 页头右上角（回列表、删除之后）加「全屏查看」按钮：整页进入浏览器的全屏，左表与板子视图铺满窗口，
  按钮变成「退出全屏」，再点或按 Esc 退出；不支持全屏的浏览器不显示这一按钮
- 六种语言各加 5 个键（分隔栏、分隔栏提示、全屏查看、退出全屏、全屏失败），词典 4,050 → 4,055
- 端到端用例：分隔栏的角色与初始值、键盘与拖动、刷新保持、双击恢复；全屏进出与按钮文案
- 文档：文档站「BOM焊接」用户手册与开发者现状路线图（中英）、帮助中心六份指南

## [2.30.1](https://github.com/liguiqi3/AutoBOM/compare/v2.30.0...v2.30.1) (2026-12-21)


### 缺陷修复

* 上传表单的 subgrid 只在浏览器支持时启用，去掉不再用的 multiFile

* 主题切换改成图标按钮，语言下拉与上传表单对齐

- 公网页头、登录页与工作台侧栏底栏的主题切换改成文档站同款的图标按钮：浅色太阳、深色月亮，
  跟随系统时角上有小圆点，按住 Shift 点击回到跟随系统；旧的三项菜单去掉
- 语言下拉的左缘与触发按钮对齐（此前右缘对齐、向左伸出六七十像素），按钮贴着屏幕右边时整体左移留出边距
- 主题按钮存储与系统深浅都经 useSyncExternalStore 读取，系统深色的访客不再水合失败
- 官网页头分档按整行一起放开量需要的宽度，法文 981px 等宽度不再把账号区挤出页头
- BOM 焊接上传表单的每个字段统一成标题、说明、控件三层（subgrid 共享行高），同一排的控件落在同一条水平线上
- 用例、文档站中英与帮助中心六份指南同步更新

# [2.30.0](https://github.com/liguiqi3/AutoBOM/compare/v2.29.0...v2.30.0) (2026-12-21)


### 缺陷修复

* 「只剩这一种登录方式」的判定改看 authMethods，不看口令哈希

企业登录自动建号给的是随机口令：hash 列永远非空，但使用者并不知道它——
尤其未验证邮箱的账号走不了「找回密码」，把随机口令算成「另一种登录办法」
会在解除关联后把人锁在门外。改为只认 authMethods（关系表 users_auth_methods）
里使用者显式登记过的取值：邮箱/手机密码、验证码登录，加上内置的企业登录
（oidc_subject）与其余的外部身份关联；集成用例照新口径改（登记口令 =
在关系表里补一行 email_password）。

* 并发关联企业账号撞唯一索引时不再误报「关联成功」

账号安全页发起关联是先查后插：先查时这对 (providerSlug, subject) 还没绑上、插入时
被并发的那一次抢先绑走（唯一索引兜底），原实现照样回「关联成功」并刷新提供方的最近
登录——没绑上却报成功。

现在插入没有落行时回查一次：绑在本人名下的（并发的重复关联）按幂等回成功，绑在
别人名下的回「已被关联」409——与先查就命中时的口径一致，也不再刷新没绑上的提供方
最近登录。

* 并发收藏同一条物料时按「已收藏」成功返回，不再回 500

收藏是先查后建，两个页签（或两台设备）同时点同一条物料的星标时，后到的
撞 user_material_idx 唯一约束，按意外错误回 500 与追踪号。现在建号失败后
重查一次：记录在了就按「已收藏」成功返回（与重复收藏的幂等口径一致），
查不到的说明是别的错，照常抛给路由。

单测补两条：唯一冲突重查到记录返回成功；别的错误且重查不到时照常抛出。

* 个人资料保存与头像操作后刷新页头

页头（账户菜单的显示名与头像）是服务端按会话渲染的，个人资料页保存成功或
上传、删除头像之后只更新了页内的本地状态，页头停在旧值上，要等下一次整页
跳转才换过来。三处成功回调现在都调 router.refresh()，端到端里「保存后页头
菜单是新名字」这条断言按现在的实现就能过。

* 个人资料与头像的审计动作补六种语言的叫法

update_profile 与 update_avatar 是上一笔新引入的审计动作，后台审计日志的
动作列按词典取词，缺的代码会原样显示。给界面词典的六个语言块各补两条
（更新 / Update avatar 等），插在既有审计动作的字母序位置上。

* 企业登录 OAuth 1.0a 的端点字段写明「地址不带查询串」

签名基串只含端点的路径（RFC 5849 第 3.4.1.3 节的严格读法要求把查询串收进
基串，这里没有收），配了带查询串端点的管理员在后台看不到提示，严格的
提供方会签名对不上回 401。临时令牌与访问令牌两个字段的描述补上这一句
（同一英文键，日法德韩四语补齐）；labelTranslations.ts 顺带把行尾统一
回 LF，与本文件及其余源码一致。payload-types 按新描述重新生成。

* 企业登录端到端里三处带会话 Cookie 的 REST 请求补上 origin

应用配置了 serverURL 时，带 cookie 的接口请求要带 Origin 才会被认成
已登录（跨站请求防护把缺 Origin 的当未登录），照 sameOriginHeaders 的
写法给「后台建提供方」「普通账号读写 403」三处裸 request 请求补上；
第二处同时补断言：REST 建提供方要么 201、要么 slug 撞唯一索引 400，
请求确实进入应用，而不是原来静默吞掉后靠查询兜底。

* 企业登录提供方的密钥在提交后不再被丢弃

只写密钥输入的处理钩子原先无条件删除密文字段，把刚加密出来的密文一并删掉：后台与
REST 新建提供方会因缺密钥被 422 拒下（多家企业登录里后台配提供方这条路配不出来），
更换密钥也会静默失效——管理员以为轮换成功，数据库里仍是旧密文。

现在只有没提交新明文时才剥掉提交数据里的密文字段：提交明文照常加密入库，留空沿用
旧密文，外部伪造的密文依旧进不来，「提交了才更换、留空保持不变」的承诺与行为一致。

集成用例补上外部提交路径（后台表单与 REST 走的那条）：明文加密入库且解得开、留空
旧密文不动、换密钥真的换、伪造密文被剥掉（新建按缺密钥拒、更新保住库里的密文）。

* 企业登录自动建号前按邮箱预查，同邮箱已有账号回「尚未注册」

已验证邮箱、提供方关闭按邮箱关联（通用的 OAuth 2 与 OAuth 1.0a 的默认值）且开着
自动建号时，同邮箱已有账号的登录原先会直接创建账号、撞 users.email 的唯一约束，
调用方拿到的是 Payload 的 400 校验文案，读不出原因。

现在建号前对两类提供方都按邮箱预查：未验证的邮箱、以及关闭按邮箱关联的提供方，
一律回「尚未注册」403——能不能按邮箱关联是配置决定的，不向登录的人透露这个邮箱
有没有账号；内置那一家未验证邮箱回「邮箱没有通过验证」的口径不变。开着按邮箱关联
且邮箱已验证的仍先按邮箱补绑，走到建号说明没有同邮箱的账号，行为不变。

集成用例补上这条配置组合：撞号回 403 且不写库（不建号、不绑），没撞上的照常建号。

* 企业账号块的表接上列宽拖拽（与同页会话表同一套写法）

* 去掉企业登录提供方集合里没有用到的导入

* 手写的 payload-types 补上系统设置的 registrationInviteCode

SystemSetting 接口与 SystemSettingsSelect 里漏了这个字段（集合配置与迁移里都有），
读取方按通用记录取值所以类型检查不红，属于手写类型漏项。这里按生成的形状补齐，
随后以 generate:types 的生成结果为准。

* 头像缩放走 sharp 的 toBuffer、收藏写入带内部标记、注册入口实时读设置

- 头像上传与读取的缩放调用 sharp 的 webp() 后没有 toBuffer()，运行时不是
  Promise（`.catch is not a function`），上传头像与按 96/192 取头像都会 500；
  两处都补上 toBuffer() 并修正 SharpLike 的类型，让它和运行时一致
- 物料收藏集合的写入钩子只认 req.user，应用服务经 Local API 写入时没有登录
  用户，收藏接口一律回「请先登录后再收藏物料。」；服务写入带 favoriteInternalWrite
  标记放行（外部请求伪造不出来），归属人仍取服务传进来的本人 ID
- 自助注册的开关与邀请码改成实时读系统设置（不经 15 秒缓存）：管理员在后台改完，
  注册页与注册接口立即生效，不再可能把刚打开的注册拒掉
- 企业登录端到端取会话令牌改从登录响应的 Set-Cookie 读（登录正文里不回显令牌）

* 物料收藏的归属人列用独立的叫法，四种后台语言不再显示错词

收藏表复用了别的表的 'Owner' 叫法，查表里 Owner 的日文是「绑定账号」
（接口密钥的旧译文），日语后台里收藏列表的归属人列显示的是错的词。
改用独立的英文标签 Favorited by，并在后台叫法表里补日、法、德、韩四种翻译；
ApiKeys 与个人正则规则仍用的 'Owner' 条目原样保留。

* 账号安全页的令牌卡片头部改成可折行，窄屏文字加宽后不再横向溢出

两步验证与在线会话两张卡片的标题行是 flex 不折行：390 宽下英文、德文的按钮
文案更长，页面整体文字加宽（走查里的字距档）后标题与按钮一起把卡片撑出页面
（英文 54 像素、德文 70 像素）。头部改为可折行、间距 8，左侧文字列 minWidth: 0；
走查里其余应用页原样与文字加宽都是 0 溢出。

* 主题菜单里的自动档改成短标签（六种语言）

主题菜单里背景色的「自动（跟随系统）」在六种语言下改成「自动 / Auto / 自動 / Automatique /
Automatisch / 자동」，侧栏底栏与菜单排版更简洁；词典键数不变。守护与端到端里按标签断言的
用例、文档站中英、帮助中心六份指南与说明性注释跟着改。

* 注册的邮箱路径不再出现手机号输入框，接口上带手机号一律丢弃

邮箱路径原来也渲染一个选填的手机号输入框，但接口在邮箱路径上不落手机号——
填了悄悄丢掉，表单还留着输入框，暗示会登记。手机号注册已有专门的短信页签
（验证码在提交时验掉），邮箱页签的输入框删掉，接口上带了的手机号照旧丢弃并
写明是刻意的：这样「邮箱 + 手机号」拼出来的账号不会带着一个没验证过的手机号。

登录方式一并修正：authMethods 原来按原始入参里的 phone 算，邮箱路径带上
手机号时账号声称支持手机密码、行上却没有手机号；现在跟着实际写进去的号走，
只有短信路径是 email_password + phone_password。

端到端补一条反例：接口带上手机号的邮箱注册，账号行没有手机号、登录方式
只有邮箱密码、状态是待验证。

* 注册蜜罐的响应体带上占位 userId，与真实成功同形状

蜜罐命中原来回 success / verificationRequired / emailDelivered，真实成功还多一个
顶层 userId，机器人比对字段的有无就能把自己摘出来。现在蜜罐响应带一个占位的
userId（空串，不指向任何账号），注释改成实际口径：判定刻意跑在系统设置与邀请码
的判断之前，没配邮件通道的开发环境里真注册还会多一个 devCode 字段。

端到端用例加强：先真注册一次拿到成功响应体，再逐字段比对蜜罐响应的键集合
（真注册带 devCode 的环境里它不算差异），并断言 userId 是字符串、没有 devCode、
账号与验证码确实没有建。

* 资料与头像改用户行只写指定列，不走 payload.update

改自己的显示名、职位、单位与头像指针原来走 payload.update：users 是认证集合，
它会把这个账号在操作开始时读到的整行（含会话列表）写回，另一台设备在这个
窗口里登录时，刚写进去的会话就被旧快照冲掉，下一个请求即被判未登录。仓库里
改用户行的既有写法（通知语言、安全服务、登录补记）都是只改指定列的直写 SQL，
这三处改成同款：

- updateOwnProfile 只写 display_name / job_title / organization，空串仍表示清掉，
  没给的列保持原值；没有变化时不写库
- 上传与删除头像的指针写入收进 identity 模块的 updateAvatarPointer，只写
  avatar_stored_file_id 与 avatar_updated_at
- 集合钩子的审计挂在 payload.update 上，两处直写 SQL 后各补一条可检索的
  审计（update_profile / update_avatar），操作人记本人

新增单测：资料保存只写三列与审计、空串清项、无变化不写库、多字段部分变更；
头像指针上传与删除两种取值。

* 自助注册表单没填邀请码时提交被拒（接口入参的 null 按「没带」处理）

注册表单在没有显示邀请码输入框时把 inviteCode 作为 null 发给接口，接口的 schema
只认字符串或字段缺失，zod 校验不过，没有设邀请码的实例上点「创建账号」一律回 422
「请求参数不合法」。inviteCode 与蜜罐字段 website 都改成接受 null（表单空字段的
原样形状），没填邀请码照常放行。

* OAuth 1.0a 的临时令牌响应要求 oauth_callback_confirmed=true

RFC 5849 §2.1 要求临时令牌响应明确带回 oauth_callback_confirmed=true——这是 1.0a 的
标志，后面的 oauth_verifier 全靠它。原先只在提供方明确回 false 时拒，纯 OAuth 1.0 的
老提供方根本不回这个字段、也能走通；现在「缺失」同样按 oauth1_callback_not_confirmed
拒——宁可不支持这类提供方，也不回落到 1.0 的会话固定漏洞。

访问令牌响应按 §2.3 本来就不带这个字段，不因缺失拒；明确回 false 仍然一律拒。
假提供方补上「不带 oauth_callback_confirmed」的形态与对应的反例用例。

* payload-types 按配置重新生成——企业登录的集合登记排序与字段说明对齐

两张新集合的登记位置挪到配置数组里它们实际所在的位置（组织分组、内部集合段），
接口的字段说明换成集合配置里的原句，选择接口相应重排。

* sso_providers 的 default_role_id 补上关系字段的索引

Payload 对关系字段的列默认建 btree 索引（同一迁移里 sso_identities.user_id
就有 sso_identities_user_id_idx），sso_providers.default_role_id 漏了：
只有外键约束、索引清单里没有它。补上后与按配置推送生成的结构一致，
避免 push 与 migrate 漂移；up 里建，down 里随 DROP TABLE 一起删
（与同文件其余索引同一写法）。迁移未发布过，直接改不另起新迁移。



### 新功能

* 企业登录的 OAuth 2 与 OAuth 1.0a 协议层

OAuth 2（授权码 + PKCE/S256）：授权地址、换令牌（client_secret_basic / post）、
Bearer 取用户信息、字段映射整理身份；subject 取不到一律拒。
OAuth 1.0a（RFC 5849）：RFC 3986 百分号编码、按规范排序的签名基串、
HMAC-SHA1 与 RSA-SHA1 签名（PLAINTEXT 不认）、临时令牌 → 授权 → oauth_verifier
换访问令牌 → 取用户信息；提供方明确回 oauth_callback_confirmed=false 的一律拒。
公共件沿用 lib/security/oidcProtocol.ts：https 策略、超时、可注入取数、
失败一律 OidcProtocolError（对外仍是「企业登录暂时不可用」那一句）。
发起 → 回调之间的状态（含 OAuth 1.0a 的临时令牌秘密）装在 HMAC 签名的
Cookie 里（ssoState.ts，与 OIDC 同一套办法、不同的上下文串，已消费名单共用）。
TOTP 密钥的加密改引新的 secretBox 通用件（派生前缀不变，已入库密文照旧解得开）。

* 企业登录的多家路由、登录页按钮与账号安全页的企业账号块

路由（限流沿用 AUTH_RATE_LIMITS 的 oidc-login / oidc-callback 两个桶）：
  GET /api/auth/sso/providers            登录页的公开清单（只回 slug、名称与类型）
  GET /api/auth/sso/[slug]/login?next=   发起登录；slug=oidc 转到既有的 /api/auth/oidc/login
  GET /api/auth/sso/[slug]/callback      回调（oauth1 的 oauth_token / oauth_verifier 也在这里）；
                                         slug=oidc 原样转到 /api/auth/oidc/callback
  GET /api/auth/sso/[slug]/link          已登录的人发起关联（link 模式，回调时绑当前账号、不新登录）
  GET /api/auth/sso/identities           本人的外部身份关联清单
  DELETE /api/auth/sso/identities/[id]   解除关联——只剩这一种登录方式时拒，
                                         别人的关联与不存在的 ID 回同一句 404
登录页：服务端取好清单再传（内置那一家按 oidcReadiness 的 ready 决定显隐），
每家一个「使用 {名称} 登录」按钮（名称按界面语言取 name / nameEn），
按钮之间有「或」的分隔，data-testid 稳定（login-sso-btn-<slug>）。
账号安全页新增「企业账号」一块：已关联的清单（两步确认的解除关联）与
可关联的提供方；其余内容不动。
新文字六种语言一起加：界面词典、接口报错词典（apiMessages 与四语文件）、
后台叫法（labelTranslations）；接好词典的界面文件登记进 wiredText 清单。

* 企业登录提供方与外部身份关联的集合、sso.manage 权限点与迁移

集合 sso-providers：后台可配多家（oidc / oauth2 / oauth1 按 kind 条件显示），
slug 唯一且建后不改（oidc 留给内置那一家）、保存前逐条校验端点 https 与
密钥齐全（RSA-SHA1 要私钥、HMAC-SHA1 要 Consumer Secret、PLAINTEXT 配不出来）。
密钥的存法：clientSecret 与 RSA 私钥是「只写」输入（access.read 为 false，
提交了才换、留空不动），在 beforeValidate 钩子里用 secretBox（AES-256-GCM）
加密进密文字段；外部请求不允许直接写密文，审计快照里剥掉全部秘密字段。
create / update / delete 只给 sso.manage（新增权限点，内置角色里只有系统管理员有）。
集合 sso-identities：(providerSlug, subject) 唯一（迁移里的复合唯一索引），
写入只经身份域的服务；账号删除时由用户集合删除前的钩子连带删除。
completeOidcLogin 泛化为 completeSsoLogin：内置那一家继续用 users.oidcSubject
（行为不变，OIDC_DEFAULT_ROLE / OIDC_AUTO_PROVISION / 未验证邮箱开关照旧），
其余提供方走 sso-identities；先按外部身份精确命中，再按「允许按邮箱关联且
邮箱确认过」补绑，都没有时按 autoProvision 建号——未验证邮箱建出来的账号
不标「邮箱已验证」，拒绝的措辞不透露邮箱有没有账号。会话签发在 withLoginTurn 里。
迁移三条：两张表与索引、权限枚举新值、内置角色数据（照枚举与数据拆两条的做法）；
payload.config 挂进组织分组。

* 物料收藏与我的 BOM

物料收藏（集合在 materials 模块——收藏的业务对象是物料、用户只是归属人，
与个人正则规则放 rules 模块同一归属逻辑）：一人一料一条（组合唯一索引
user_material_idx，应用层先查再做，幂等不报错），读只有本人，删账号与
删物料在各自集合的删除钩子里连带清掉（外键照推送口径 set null，真正的
删除发生在行删除之前）。

- POST /api/materials/[id]/favorite（切换或显式 favorite: true|false）、
  GET /api/account/favorites（分页）；收藏按物料记录的 ID 关联，不按编号。
- 物料详情页头与检索行上的星标（FavoriteStar，状态等请求返回再更新）。
- 页面 /account/favorites（列宽可拖拽的表：物料编号、名称、制造商、料号、
  收藏时间，行链到物料详情，空状态给出去物料检索的入口）。
- 我的 BOM /account/my-boms：两个页签——「我上传的」（bom-files.uploadedBy
  是本人）与「我复核过的」（bom-row-reviews 里本人下过结论的 BOM，SQL 按
  BOM 去重带最近复核时间，再按访问控制取文档，数据范围之外的不出现）；
  myBoms 服务在 bom 模块。
- 侧栏加「账号」一组：个人资料、我的收藏、我的 BOM（页头账户菜单里有
  同样的三条）；面包屑登记三条。
- 迁移 20261225_010500 建 material_favorites 表（列宽计数用例的
  storageKey 清单同步）。

验证：typecheck 通过；不含数据库的 vitest 通过；改动文件 eslint 通过。

* 用户资料与头像

用户集合加资料字段：显示名（40 字内）、用户 ID（publicId：U + 8 位去掉
I/L/O/U 的 base32，建号时由 beforeChange 钩子统一生成、撞号重试三次，
唯一、不可改）、职位、单位；另有头像指针（avatarStoredFile + avatarUpdatedAt）
与自助注册要写的条款两列（字段先落，随注册那一笔接线）。

- 两条迁移：20261225_010300 加列与 avatar 来源枚举取值；
  20261225_010400 按 md5(id) 推导为存量账号回填 public_id。
- 头像：POST/DELETE /api/account/avatar 与 GET /api/account/avatar/[userId]。
  上传先读文件头认类型（PNG/JPEG/WebP，至多 512 KB），sharp 居中裁方形、
  出 384 的 WebP 正本进对象存储（stored-files 多一种来源类型 avatar）；
  96/192/384 三个尺寸由读取接口按请求参数现裁，登录后才可读、短缓存，
  地址带 avatarUpdatedAt 版本号；换头像清旧文件（记录与对象都删）。
- 个人资料页 /account/profile：资料三字段（按内容定宽）、头像上传（页内
  方形预览、服务端再裁）与删除、用户 ID 可复制、邮箱与手机只读。
- 页头账户区：UserChip 有头像显示头像、没有沿用首字母圆标（工作台与
  官网共用）；UserMenu 是下拉菜单（个人资料、我的收藏、我的 BOM、账号
  安全、我的 API 用量、登出，登出保持现成的 LogoutButton）。
- 资料修改与头像指针都只写指定列的直写 SQL，不整行写回（整行写回会覆盖
  通知语言、登录补记这类只改个别列的并发写入）。
- 界面词典、接口报错词典与后台叫法六种语言一起加；接好词典的文件登记进
  wiredText 清单。

* 自助注册的条款、短信路、邀请码与蜜罐

- 条款：条款页 /terms（服务端渲染的一页静态文字，六种语言，写明这是
  AutoBOM 自带实例的示例条款、企业自建实例请替换成自己的条款）；
  注册必须勾选，记 termsAcceptedAt 与条款版本
  （REGISTER_TERMS_VERSION，迁移 20261225_010600 加列）。
- 手机号 + 短信验证码注册：与邮箱验证码并列的一条路，验证码在注册提交时
  验掉、成功即激活（无邮箱可填时落 <手机号>@sms.local 的占位邮箱——
  Payload 的认证集合要求邮箱非空，登录按手机号找到账号后仍走它）；
  没配短信通道时页签收起（registrationGate 与 selfRegistrationOpen 同一判法）。
- 注册邀请码：系统设置可选填；填了之后注册必须带对，表单里的输入框只在
  填了时显示（registrationGate 判好传给表单）；platformOps 的整份
  系统设置键断言跟着加一项。
- 蜜罐：表单里真人看不见的 website 字段，机器人填了回成功形状的响应、
  既不建号也不发码（判断在 lib/auth/registerGuards，路由保持薄）。
- 注册接口与页面入口都同时看 selfRegistrationOpen；公开试用账号的特殊
  处理保持原样；未验证不能登录与验证码输错锁定照旧。
- 企业登录那一段没有动。

验证：typecheck 通过；不含数据库的 vitest 通过；改动文件 eslint 通过。

# [2.29.0](https://github.com/liguiqi3/AutoBOM/compare/v2.28.0...v2.29.0) (2026-12-21)


### 缺陷修复

* CI 的测试作业时限放到 45 分钟（v2.28.0 的端到端跑完时刚好越过 30 分钟）

v2.28.0 的快照推到公开仓库之后，持续集成的测试作业在 30 分钟的时限上被取消：单元与集成 8 分 48 秒、
端到端 326 条通过 7 条跳过用了 19.7 分钟（开发机上 14.2 分钟，Ubuntu 运行器慢约四成），加上准备步骤
总和 30 分 11 秒——端到端其实已经跑完，作业在收尾前被取消。把 `test` 作业的 `timeout-minutes` 从 30
放到 45（`quality` 20 分钟、Odoo 30 分钟不变）。只改工作流里的时限，不改代码。



### 新功能

* 官网首页加「BOM焊接」专节与演示

首页在「BOM 对比」专节之后新增「BOM焊接」专节，与它同一套结构与样式变量：左侧讲三步（上传贴装坐标可带 BOM 与板框、左表右板点行高亮、勾「已焊」记进度），右侧用 HTML/CSS 与 SVG 拼出焊接工作台的示意——左表一行已勾、一行正选中，圆角板框与选中那组的元器件一起高亮，另有进度条与正反面的档位；不用截图、不含任何真实客户与物料数据。按钮分别去在线演示与产品页。

在线演示页加「试一次 BOM焊接」一节：演示库里有一块 seed:demo 建好的虚构演示板，点行高亮、空格勾已焊的看板走法写成三步。

产品列表页把「BOM焊接」列为主推卡（占两列），与首页专节呼应。全部文字走词典，六种语言一起补齐；官网首页、在线演示页与新示意图三个文件接进「无写死中文」的守护清单。

# [2.28.0](https://github.com/liguiqi3/AutoBOM/compare/v2.27.0...v2.28.0) (2026-12-20)


### 缺陷修复

* 按批撤销的权限口径在规范与两套 SDK 里补全

按批撤销的会话鉴权走 assertCanDecide（与建记录、取舍、撤销同一入口），要求的权限点按记录的
种类算：换版对比与转换对比的记录要 bom.review（BOM：人工确认），两个上传文件的记录要
bom.import（BOM：上传转化）。规范与两套 SDK 原来只写了 bom.review：一把只有 reviews:write、
绑定账号没有 bom.import 的密钥去撤两个上传文件记录的批次，拿到的是点名「BOM：上传转化」的
403——文档没提这个分支。规范的操作描述与 403 文案、两侧 SDK 的 docstring 都补上按种类算的
说法（文档站的对应小节在前一笔已经写全）。

* 补焊接的后台叫法四语与 api 页的焊接接口一节

labelTranslations 的守护缺 92 条四语译文：焊接板与焊接进度两个集合、
来源枚举、权限点叫法与两条说明都只有中英。按字母序补 23 条四语译文，其中
「Solder view: view」的四种写法照词典 solder.noPermission 已有的句子回填
（守护要求点名权限点与叫法表同一个写法）。

routeDocs 的守护同样有缺口：焊接页面用的七个接口（POST / GET
/api/solder/boards、GET / DELETE …/{id}、GET …/pcbdata、GET / PUT
…/{id}/progress）没在文档站 api/ 页点名。api/bom.md 中英两页各补
「BOM 焊接」一节（字段、限制、权限点，与开放接口那一节互相指引）。

* 补文件管理作用域的枚举迁移

上一笔给 API 密钥加了 files:write 作用域，但没带对应的数据库迁移：作用域在库里是枚举类型
enum_api_keys_scopes，凡是按迁移建的库，签发或更新带这个作用域的密钥都会以
invalid input value for enum 失败。补一条手写迁移
20261219_010400_api_key_files_scope.ts（字母序排在既有迁移之后），照 reviews:write
那条（20261218_010000_api_key_reviews_scope）的写法：up 里 ALTER TYPE ... ADD VALUE
IF NOT EXISTS；down 是空操作并写明原因——PostgreSQL 删不掉枚举的单个取值，回退之后取值
留在类型里，旧版本配置里选不上它、带着它的密钥按推断不受影响。没有存量数据要回填。
index.ts 里同步登记（实际执行序按目录里文件名的字母序，清单只是给人看的）。

* 焊接建板路由的限流头照新签名带上

建板路由的三处 jsonError 与文件对比路由同款，把 headers 记录直接当第五个
参数传，运行时取不到 init.headers、限流头被丢掉；改成 { headers }。

* 焊接建板位号总数超上限按 413 回——规范与文档对齐实现

贴装坐标建焊接板、位号总数超过 20,000 时实现回的是 413（载荷过大），规范与
开放 API 文档写的却是 422，调用方照文档写不对状态的处理。三处描述改成 413：
规范里 POST /api/v1/solder/boards 的 413 与 422 说明、契约守护的失败登记表、
开放 API 文档中英两页的限制表与建板一节。

顺带把「位号总数 20,000」的适用范围写准：这项校验只在贴装坐标建的板子上做，
InteractiveHtmlBom 导出网页建的板子不做——页面与开放接口本来就是同一条口径，
文档此前写成通用上限。

* 焊接进度接口的 422 限流头放进 jsonError 的参数对象

按批保存进度接口的 done 参数不合法分支把限流头记录直接当 jsonError 的第五个实参传——
类型检查放行，运行时却取不到 init.headers，422 的响应不带限流头。改成与同文件其余
分支一致的对象字面量写法（{ headers: rateLimitHeaders(...) }），routeCalls 的守护
用例对开放接口路由的逐条检查恢复全绿。

* 焊接开放接口的三处类型对齐

embed.ts 里按 BoardRecordRef 读板子记录（canSeeBoard 的入参类型）；
v1 进度接口的位号清单显式按「有 ref 的元件」读（类型经导入器包级联，
在导入器包没有焊接导出的环境下按 unknown 进来；与页面进度接口同一处形状）；
openApiContract 的请求助手加 PUT（嵌入令牌那一组匿名用例要发 PUT）。

* 两个文件对比的 422 文案点名 left / right

POST /api/v1/boms/compare/files 在请求体不是表单时回的 422 沿用了导入路由的旧句子
「缺少 file 字段」，这个接口的字段其实是 left 与 right，文案点了名才好照着改。
改成「缺少 left / right 字段（请使用 multipart/form-data 上传两个 Excel BOM）。」，
英文与日、法、德、韩的译文一起进接口报错词典；导入路由自己的那句话不动。

* 两个文件对比的大小上限补行为用例

POST /api/v1/boms/compare/files 的 413（超过 BOM_UPLOAD_MAX_BYTES）此前只有规范声明、
没有行为用例，改坏大小判断（把比较写反、漏查某一侧）不会红；50 MB 的真实夹具不现实。
新增路由级单测：库客户端与密钥鉴权换成替身，经环境变量把上限压到 1024 字节再进路由——
任一侧超限都按 413 拒绝且带限流头（左超限与右超限各一条），两侧都在上限之内时不被
大小判断拦下、走到解析按 422 回并带 side。测试文件的计数从 165 变 166。

* 契约用例的操作数注释与 Python SDK 的异常说明对齐

合并后的开放接口规范共 49 个操作（此前 34 个、文件管理与对比七个、焊接八个），
契约用例的注释从 40 改成 49。Python SDK 的 get_file docstring 写「看不见的抛
AutoBOMAuthError（404）」，实现只在 401 与 403 时抛 AutoBOMAuthError、404 抛
基类 AutoBOMError，说明照 get_solder_board 同款改成 AutoBOMError。

* 签嵌入令牌的 hours 超过 168 按 7 天夹住，不再回 422

开放接口 POST /api/v1/solder/boards/{id}/embed-token 的 hours 此前在路由校验
里直接拒绝超过 168 的值，规范与文档写的却是「超过 168 按 7 天夹住」，两头不一
致。现在按文字口径办：hours 只要是不小于 1 的整数就接受，超过 168 的在签发时
按 7 天的上限夹住，签出的令牌最长 7 天；0、负数、小数与非数字仍然回 422。规
范里这条操作的 422 说明同步改成「hours 不是 1 起的整数」，路由里不再用的
hours 上限常量一并删除。

集成用例补了一条 hours 为 200 的断言：回 200，expiresAt 落在 7 天上下。顺带
把签发服务里「不足 1 小时按默认算」的注释对齐代码（实际按 60 秒即 1 分钟算）。

* 签嵌入令牌的请求体按开放接口的同一上限读

POST /api/v1/solder/boards/{id}/embed-token 此前直接读请求体、不限体积；开放
接口里带 JSON 请求体的其它接口都走统一的读取（超过 64 KB 回 413、不是合法
JSON 回 400）。现在改成同一条路。顺带的收益：此前坏 JSON 会被当成空请求体、
照默认 12 小时签出一枚令牌，现在回 400。hours 的字段校验不变。

规范、接口一览表、错误格式与限制表（中英）同步补上 400 与 413；集成用例补了
坏 JSON 回 400 与请求体超限回 413 两条反例。

* 嵌入令牌的 hours 规范去掉 maximum，写明超过 168 也接受

签嵌入令牌接口的实现在 hours 超过 168 时不回 422、按 7 天夹住，而 OpenAPI 规范的
schema 还写着 maximum: 168，照规范写客户端会把「超过就拒绝」当成接口行为。去掉
maximum、保留 minimum: 1（与路由校验的整数、1 起一致），description 写明超过
168 也接受、按 7 天夹住。文档站的嵌入令牌一节此前已经按夹取的口径写，不用动。

* 嵌入页的三个响应头写成路径级规则，安全文档同步

/embed/solder/… 在 next.config.ts 的全站安全头之后加一条路径级规则：
Referrer-Policy: no-referrer、X-Robots-Tag: noindex、Content-Security-Policy:
frame-ancestors *（与路由处理函数里带的相同）。写成规则是为了让头有一个
确定的出处，不依赖响应合并的先后；X-Frame-Options 本身撤不掉（headers 只能
覆盖不能删除），支持 CSP 的浏览器按 frame-ancestors 判。dev/security.md
中英两页补上这个唯一的路径级例外。

* 去掉用量路由表里文件接口的三条重复登记

V1_USAGE_ROUTES 里 GET /api/v1/files、GET /api/v1/files/:id、GET /api/v1/files/:id/download
各登记了两次（文件管理一笔加过一次，对比导出与按批撤销那一笔又加了一次）。
请求计数不受影响（按顺序匹配取第一个命中的），但用量导出 CSV 的列按这张表生成，
一把密钥真用过文件接口之后，导出的表头与数据列会把同一个接口排两次。
每条只留一次，DELETE /api/v1/files/:id 保留。

现有两条守护查不出重复（一条用 some、一条用 Set），补一条「路由表里没有重复的条目」的
用例守住：再登记重复时会红。

* 删除文件库记录的审计动作补上六种语言的叫法

开放接口的 DELETE /api/v1/files/{id} 写出的审计动作 `delete_stored_file` 在词典里没有叫法，
审计日志里会把英文代码原样显示出来（`auditNames` 守护报的）。六种语言的词典各补一条，插在
`audit.action.delete` 后面。

界面词典多了一个键（3,919 → 3,920）：文档站里写着词典规模的四处（路线图中英、前端文档中英）跟着改。

* 删掉签嵌入令牌服务里不再使用的导入

上一笔删掉 hours 上限常量后，签发服务里留下的上限导入没有了用处；把这条导入
一并清掉，lint 不再报未用变量。

* 文件对比集成用例的 sourceType 字面量按 const 收窄

stored-files 的 sourceType 在生成的集合类型里是枚举联合，用例里无类型的对象把
'bom' 拓宽成 string 再传给 payload.create，类型检查报 TS2322。字面量按 const
收窄，类型检查恢复全绿。

* 文件对比路由的限流头真的带上，413 用例跑通

jsonError 的第五个参数是 { headers, extra }：路由里五处直接把 headers 记录
传进去，类型检查不报、运行时取不到 init.headers，413/422 的限流头被静默
丢掉。改成 { headers }；带 side 的 422 照同一形状把限流头一起带上
（headers 提到 try 外声明，catch 里取得到——CompareFileError 只在鉴权之后
抛出，那时 headers 已有值）。

路由级 413 用例补两件事才能真跑：文件头声明 @vitest-environment node
（multipart 的 File / FormData / Request 要 undici 的实现，jsdom 的
FormData 进不了 undici 的解析）；平台模块的替身补审计钩子两个名字
（导入链上的集合配置引用它们，模块图的命名导入校验需要替身给出这些名字）。

* 修正文件管理集成用例的可见范围前置条件

集成用例 apiFilesCompare.int.spec.ts 的四处断言与实现的可见范围相矛盾，按现状必红：

1. 「限定客户 A 的密钥看不到客户 B 的文件」这一组（清单不含客户 B、详情/下载/删除客户 B 的文件按 404）
   全部落空——可见范围有第三条路「自己上传的放行」，而四把测试密钥与两份存档文件同属一个账号，
   限定密钥凭这条路照样看得到客户 B 的文件。改为另一个账号上传客户 B 的文件
   （用例里补建一个用户），三条路都对不上时才按 404。
2. 下载断言回 200 且正文非空，但用例只建了文件库记录、从未把对象放进对象存储，
   下载必然回 404「对象已经不在对象存储里」。改为用例先把字节 putObject 进存储
   （本地回退或 S3 按环境），记录里存返回的键与哈希，收尾按记录里的键删对象。
   存储对账与孤儿清理不受影响。

「自己上传的放行」不受客户范围收窄是实现的口径（服务注释写明），用例按实现改，
正反两面都有：全量密钥看得到两份文件（正），限定密钥看不到范围外的（反）。

* 页面进度接口的 footprints 显式收窄类型

写焊接进度前的位号交集要读板子的 pcbdata；footprints 的类型经导入器包进来，
在导入器包没有焊接导出的环境下按 unknown 级联、类型检查报错。按开放接
口同一段的写法显式收窄成「有 ref 的元件」，两个进度接口保持一致；运行行为
不变。

* Node SDK 的两处列表查询串在 Node 18 上会丢掉筛选条件

物料用量（`getMaterialUsage`）与焊接板列表（`listSolderBoards`）判空用的是
`URLSearchParams.size`——这个属性 Node 19.6 才有，README 宣称的 Node 18 上是
undefined：调用方给了 page / limit / q，查询串也不拼，接口按默认分页回，而且不报错。
改成 `toString()` 判空（Node 10 起就有），与 `listFiles` / `listCompareSessions` 的
修法一致；两处的离线用例本来就有查询串断言，Node 18 上真跑才会红。

* Node SDK 列表接口的查询串在 Node 18 上会被整个丢掉

listFiles 与 listCompareSessions 判空用的是 URLSearchParams.size——这个属性 Node 19.6 才有，
README 宣称的 Node 18+ 上是 undefined：调用方给了 kind、customerId、时间范围、q 或分页，
查询串也不拼，请求照发、结果不对，而且不报错。改用 toString() 判空（Node 10 起就有），
两处同款；注释里写明原因，免得改回去。

带筛选的清单调用补一条 URL 断言（筛选条件要真的进查询串）；空筛选不进地址的反例
原本就有。listCompareSessions 是早先版本就有的问题，这次一起修掉。

* Python SDK 的 multipart 拼装回元组，Node SDK 与文档的详情字段对齐实现

自查修的两处不一致：_solder_multipart 改回 (请求体, boundary) 元组——
create_solder_board 按元组解包，此前单值返回会在运行时解包失败；
SolderBoardDetail 不再 extends 列表概要（详情接口不回 components /
top / bottom / groups / createdBy，它们在 stats 里），Node 的接口与
open-api.md 中英两页的说法改成与 getBoardDetail 一致。

* Python SDK 焊接板详情的异常说明对齐实现

get_solder_board 的 docstring 写「看不见的板子抛 AutoBOMAuthError（404）」，
客户端实际只在 401 与 403 时抛 AutoBOMAuthError，404 抛的是基类
AutoBOMError；离线单测也按 AutoBOMError 断言。把这句说明改成 AutoBOMError，
调用方按文档写的 except 才接得住。



### 新功能

* 焊接开放接口的规范、文档与两套 SDK 跟上

OpenAPI 规范补八个操作（40 → 48）：焊接板的列表与建板、详情与删除、pcbdata、
进度的读与写、嵌入令牌，各带自己的 schema（SolderBoardItem / SolderBoardRow /
SolderBoardDetail / SolderEmbedToken）；spec.test.ts 的 ENDPOINT_SPECIFIC
跟着登记（建板的 404/413/422 在路由与服务里，删除与视图数据的 404 在 boardOf
与 pcbdata 缺失，进度 PUT 的 422 是 done 不是数组）。规范里补一句：建板给
customerId 时按客户存在性与密钥的客户范围核对（实现同口径）。

文档站的开放 API 页中英两页跟上：作用域表补 solder:read / solder:write 两行
（files:write 已随文件管理的文档补上），大小与行数上限补焊接的两条，接口一览表
补焊接的八行（文件管理四条与对比三条已在表里），新增「BOM 焊接」一章（「文件库」
一章与对比一节已随文件管理的文档补上），SDK 方法表同步。开放 API 页与接口一览表
至此与规范对齐，规范的对账守护转绿。

两套 SDK 各补八个方法：Node 的 createSolderBoard / listSolderBoards /
getSolderBoard / getSolderBoardPcbdata / getSolderProgress /
putSolderProgress / deleteSolderBoard / createSolderEmbedToken，Python 的
create_solder_board（multipart 拼装，placements 可多份）等下划线写法；离线
替身测试两套各补四条（Node 41 → 46、Python 38 → 42），README 的作用域表、
焊接一节与用例数同步。

契约用例：openApiContract.int.spec.ts 的不带凭据的操作清单补上八个新操作；新增
solderApi.int.spec.ts——造四把不同作用域的密钥，核对不带凭据的 401、缺作用域
的 403 点名、列表与按标题搜、详情、pcbdata、进度整行更新与取交集、嵌入令牌
的签发与 hours 校验、嵌入页与查看器路由凭令牌放行（含 noindex /
no-referrer / frame-ancestors 三个响应头）、令牌过期与板子不配按 404、嵌入页
里写进度照令牌绑定的账号记、客户存在性 404 与客户范围 403、删除的归属判断
与连带进度。建板走真实解析的用例依赖 @autobom/importers 的焊接导出。

集成可测性：嵌入页、查看器路由与应用的进度接口把会话鉴权换成直接用请求头
（与开放接口的会话回退同一个做法，行为不变），集成用例才能直接调这些处理函数。

* 开放接口的 OpenAPI 规范与两套 SDK 跟上文件管理与对比的新操作

spec.ts 补七个操作（33 → 40）：文件管理四个（GET /files、GET /files/{id}、GET /files/{id}/download、DELETE /files/{id}），对比三个（POST /boms/compare/files、GET /boms/compare/sessions/{id}/export、POST /boms/compare/sessions/{id}/decisions/revoke-batch），各自声明的失败码与实现对得上（spec.test.ts 的 ENDPOINT_SPECIFIC 跟着登记）；文件清单的条目形状收进 ApiFileItem 等三个 schema。文档站的开放 API 页与接口一览表随下一笔补齐。

两套 SDK 各加七个方法：Node 的 listFiles / getStoredFile / downloadStoredFile / deleteStoredFile / compareBomFiles / exportCompareSession / revokeCompareDecisionBatch（request 支持 bytes 响应与响应头回调，Content-Disposition 里取文件名），Python 的 list_files / get_file / download_file / delete_file / compare_files / export_compare_session / revoke_compare_decision_batch（_request 支持 raw_bytes 与响应头带回）；README 的作用域表、版本说明与运行测试一节同步。离线替身测试两套都跑通（Python 38 条、Node 41 条）。

契约用例：openApiContract.int.spec.ts 的不带凭据的操作清单补上七个新操作（清单对账直接取自规范）；新增 apiFilesCompare.int.spec.ts，每个操作至少一条成功加一条拒绝（不带密钥、缺作用域并点名缺的那一个、客户范围之外按 404、被引用的删除 422、还有没定的差异导出 422、按批撤销第二批 422）。

* 开放接口加焊接的两把作用域与嵌入令牌的签发服务

API 密钥的作用域多两个值：solder:read（看板子、读视图数据、读写自己的进度、取嵌入令牌，
对应「BOM焊接：查看」权限点）与 solder:write（建板子、删除，对应「BOM焊接：上传与删除」）。
枚举加值单写一条迁移（与其它作用域枚举迁移同一写法），
密钥集合的作用域清单与后台叫法表（四种语言）跟上，payload-types 手工补齐。

嵌入令牌（modules/solder/services/embedToken.ts）：自签名、不落库，
签名密钥由应用 secret 按用途派生（写法与 pending2fa 同一套，恒定时间比较），
令牌绑定板子 ID 与签发账号，默认 12 小时、最长 7 天（签发时给多了夹到上限，
不成规矩的值按默认算）。离线单测覆盖签发、绑定、到期、上限、篡改与用途隔离。

* 两个文件的直接对比、对比记录导出与按批撤销经开放接口开放

POST /api/v1/boms/compare/files（multipart，left 与 right 加应用里「两个文件对比」的选项）：逐行结果的 JSON（结构与应用接口一致，统计在 diff.summary）；save=1 时另建对比记录、两个文件存进对象存储并登记进文件库；format=xlsx（或 Accept 头要表格 MIME）时按 decisions 合并出 Excel，还有没定的差异按 422 拒绝——都是应用里现成的口径。JSON 要 boms:write（与页面同一口径：先判权限再看内容），Excel 另需 deliveries:write。

GET /api/v1/boms/compare/sessions/{id}/export：换版对比回「差异汇总 / 物料汇总 / 逐行差异」那份工作簿（createBomCompareWorkbook，按现在的数据现算，应用发导出队列走的是同一份），两个上传文件的记录回按保存的取舍合并的结果，转换对比的记录没有 Excel 导出（422）；要 boms:read 与 deliveries:write，与应用里发起对比导出的两个权限点一致，导出记审计。

POST /api/v1/boms/compare/sessions/{id}/decisions/revoke-batch { reviewBatchId }：按复核批次整批撤销——批次号是取舍上的 reviewBatchId（整批沿用与批量处理写出的取舍一批共用一个；逐行的取舍一处一个批次号，撤单处用既有的 DELETE …/decisions/{decisionId}）。与应用「撤销这一批」同一个语义：只追加撤销记录、不改历史、不动结论（那批的结论由调用方先在复核页重新打开）；一批里没有可撤销的取舍回 422，不让调用方拿到空转的 200。

compareSessions 里把「一个批次里还能撤销的取舍」抽成纯函数 revocableBatchTargetsOf，页面与接口用同一个判断；取舍参数的解析抽成 parseCompareChoices（与应用导出接口的 readChoices 同一个口径）。新增报错文字六种语言一起加。

* 文件库经开放接口开放

GET /api/v1/files 列出这个密钥所属账号上传的、或按数据范围有权看的文件（BOM 的原始文件与对比记录里的两个上传文件，kind 是枚举、留好焊接文件的扩展位），支持按种类、客户、时间范围、文件名与分页筛；GET /api/v1/files/{id} 看元数据（带引用它的 BOM 与对比记录、引用状态）；GET /api/v1/files/{id}/download 下载原件（文件名与类型照登记，下载记审计）；DELETE /api/v1/files/{id} 删不再被引用的记录——仍被 BOM 或对比记录引用的拒绝（422，与应用里文件库的删除守卫同一个口径），删除记审计。

可见范围与应用一致：自己上传的、按角色的数据范围有权看的 BOM 原始文件、按同一条范围看得见的对比记录里的文件；范围之外一律按 404 回。

新增 files:write 作用域（对应应用里删文件库的「数据：维护」权限点），查看与下载走 boms:read；用量按接口记（V1_USAGE_ROUTES）；接口报错六种语言一起加。

* BOM焊接经 /api/v1 开放——八条操作与可嵌入的页面

/api/v1/solder 下的八条操作（字段名与页面用的接口一致，成功包在 { success, data } 里）：
POST /solder/boards（multipart 建板：placements 顶面必传、底面可选多份，bom、outline、
ibomHtml 可选；限制与页面相同——单文件 10 MB、位号 20,000；建立人 = 密钥所属账号，
给 customerId 时按密钥（账号）的客户范围核对，201 回编号）、GET /solder/boards
（分页、q 按标题包含匹配；listBoards 加 q 与 limit 两个可选参数，页面不给就是原口径）、
GET /solder/boards/{id}（元数据、统计、BOM 行与提示，不含 pcbdata 本体）、
GET /solder/boards/{id}/pcbdata（视图数据，不缓存）、GET 与 PUT /solder/boards/{id}/progress
（调用方自己的进度，PUT 形状与页面相同）、DELETE /solder/boards/{id}（只能删自己建的）、
POST /solder/boards/{id}/embed-token（给一块板子签短期嵌入令牌，hours 可选 1 到 168，
默认 12 小时；url 配了 PAYLOAD_SERVER_URL 时是绝对地址）。读类与进度、取令牌要 solder:read，
建板与删除要 solder:write；看不见的板子一律 404（不透露存在性）。

可嵌入的页面 /embed/solder/{id}?token=…：只有查看器的一页（与工作台的查看器同一份模板），
别的系统用 iframe 嵌。有登录态按登录账号，没有登录态凭有效令牌放行（accountFromEmbedToken），
令牌无效或过期、板子不在或签发账号已不可用一律 404；带 X-Robots-Tag: noindex、
Referrer-Policy: no-referrer 与 CSP frame-ancestors *（SAMEORIGIN 对支持 CSP 的浏览器让位）。
工作台的查看器路由与进度接口也收 ?token=…：嵌入页里写进度照令牌绑定的账号记，
没带令牌的匿名访问维持原状（401）。

用量按接口记（V1_USAGE_ROUTES 加八条）；建板子「请求体不是表单」的新原因六种语言一起加。

# [2.27.0](https://github.com/liguiqi3/AutoBOM/compare/v2.26.0...v2.27.0) (2026-12-20)


### 缺陷修复

* 板框的 polygon 图元写 filled: false——没有这个键上游按填充画，整块板被涂成黑色

看走查截图看出来的一处（演示板与带 DXF 板框的板子都会这样）：板框转出来的 polygon 图元没写 filled，上游 render.js:241-247 只在 filled 存在且为 false 时描边，否则按填充画——整块板被涂成边缘色的黑色块，把焊盘也盖住了（端到端与走查里「画布画出东西」的断言只数非背景像素，看不出来）。
板框一律写 filled: false；类型上补 filled?: boolean 与说明；夹具与单元用例的期望跟着改（outline-dxf.json、pcbdata.json 里各多一个 filled: false）。

* 板上的外形与焊盘按左表显示的封装名估算——贴片文件没有封装列时取 BOM 表里的

左表与查看器共用的 bom.fields 取「BOM 行的封装，缺了用贴片文件里的」；板上的外形与焊盘（buildPcbdata 的封装估算）却只看贴片文件的封装。贴片文件没有封装列时（不少 CAD 导出不带 Footprint 列），左表写着 R0603 / C0402，板上却一律画成 2 × 2 的占位框、没有焊盘，查看器的背景画布全空——端到端第一次真跑 assertViewerDrawn 时查出来的。
- buildPcbdata：位号到 BOM 行的对照提到封装循环之前，封装名取 BOM 行的封装优先、缺了用贴片文件的（与分组、bom.fields 同一口径）
- 解析提示与文档（文档站中英、帮助中心六份用户指南）的说法跟着改准：没有封装列时封装取 BOM 表里的，没有 BOM 时才按占位框画出并提示
- 夹具期望 pcbdata.json 重新生成（只有 R3 一处：贴片文件写 0805、BOM 行写 0603，按 BOM 走）；补两条单元用例

* 补焊接集合 19 条后台叫法的四种语言（焊接板、进度、来源、板框四缘等），并把四种语言的「没有权限」提示里点名的权限叫法改成与叫法表一致

* 补焊接集合与权限叫法的日、法、德、韩四种语言

BOM焊接新增的叫法（焊接板 / 焊接进度两个集合与字段的 19 条、BOM焊接两个权限点的名称与说明
4 条）在 lib/payload/labelTranslations.ts 里只有英文，labelTranslations.test.ts 会把这些缺失
逐条报成失败。按叫法表补齐四种语言，共 23 条。

* 补焊接两个权限点名称与说明的日法德韩后台叫法（labelTranslations 守护会查出缺的）

* 补上 BOM焊接的审计叫法与表格的存储键，修正内置角色用例与上游文件的换行属性

- 词典六种语言补 audit.module.solder 与 audit.action.solder_board_create / solder_board_delete（写入审计时用到的模块名与动作名）
- 焊接板列表与板子工作台的表格 storageKey 写成字符串字面量（solder.boards、solder.board.rows）；列宽拖拽守护数的表从 101 张变成 103 张（工作台 77 → 79）
- 内置角色用例的权限清单补上焊接的两项：只读审计员有 solder.read，普通用户有 solder.read 与 solder.upload
- .gitattributes 给 apps/web/public/vendor/** 固定 LF：查看器上游文件原样入库、按字节核对 SHA-256，Windows 上检出也要保持原样

* 查看器对 pcbdata 的显示字段消毒并加 CSP，堵住上游 innerHTML 渲染用户数据的存储型 XSS

上游 InteractiveHtmlBom 的 ibom.js 把 metadata 的标题 / 版本 / 公司 / 日期（populateMetadata，
895-898 行）与 BOM 行的位号、字段值（724、748 行）原样写进 innerHTML：这些内容来自上传的
贴装坐标、BOM 表与 ibom 网页，带 onerror 的标签会被浏览器当元素解析执行，在应用同源下拿到
有会话 Cookie 的完整权限。模板原有的 `<` → `\u003c` 只挡 `</script>` 逃逸，挡不住 HTML 注入。

修复在适配层（viewerTemplate.ts）做，上游文件一个字节不改：

* 新增 sanitizePcbdataForViewer：注入 <script> 前对会进 innerHTML 的字段消毒——metadata 的
  标题 / 版本 / 公司 / 日期与 bom.fields 的值按「显示文本」处理（HTML 转义 + 去控制字符）；
  BOM 分组里的位号只做 HTML 转义、字符原样保留，因为位号还要回传父页面按原始位号匹配左表
  与进度；footprints[].ref 不转义（画在 canvas 上，不解析 HTML）。引号一起转义，上游把长得
  像 URL 的字段值拼进 `<a href="${item}">` 时属性也断不开。缺省的 metadata 字段补成空串，
  「Rev: undefined」与字面量 undefined 一并消失；元数据里没有标题时用板子记录的标题补上，
  页头不再被上游覆盖成空。
* 桥接脚本回传位号前按同一套实体精确反转义（REF_DECODE_JS，只反转义我们转义的五个实体，
  任意字符串可还原），父页面的匹配不受消毒影响。
* 查看器路由加 Content-Security-Policy 作第二道防线：页面有内联配置 / 数据脚本、内联样式与
  上游模板自带的事件属性，脚本与样式因此带 'unsafe-inline'；其余收最紧（default-src 'none'、
  外链脚本只认本站、图片认 data:——上游样式的图标是 data: URI、base-uri 与 form-action 置空）。

用例：viewerTemplate.test.ts 新增消毒一组——metadata 与 BOM 的值 / 位号各给带 <img onerror>、
<script>、双引号、单引号的恶意输入，断言渲染结果里只剩文字、脚本标签数量固定、URL 值进不了
href 属性、控制字符在显示字段里去掉、转义与反转义严格成对（任意位号还原后逐字节相等）、
footprints 下标与 ref 原样保留（匹配不受影响）；端到端补一条 XSS 走查——上传标题与位号带
恶意片段的板子，断言查看器 HTML 里无可执行内容、CSP 头在、iframe 里没有 img 元素、没有弹窗、
文字原样显示（写出待真实环境跑）。

* 查看器给没有位姿的多边形图元补零位姿——带板框的板子（演示板）首绘不再中断

板框 DXF 转出来的 polygon 图元直接给绝对坐标、不带 pos / angle；上游 drawPolygonShape（render.js:237-238）在没有 svgpath 时直接 ctx.translate(...shape.pos)、rotate(-deg2rad(shape.angle))，缺 pos 抛出「shape.pos is not iterable」，window.onload 在 initDone = true 之前中断、画布全空——任何带板框的板子（含 seed:demo 的演示板）都会这样，是端到端「演示板的查看器也真的画出板子」第一次真跑时查出来的。
- 查看器消毒层（viewerTemplate.ts）：edges、顶层 drawings 的 F / B、封装自带的图元里的 polygon，缺位姿的补 pos [0, 0]、angle 0；已有的不动，别的图元不动
- 补一条反例用例（edges / drawings / 封装图元三处都补，带位姿的与 segment 原样保留），夹具核对里加上 polygon 的位姿检查
- drawing.ts 的 polygon 注释写明：上游查看器直接读 pos / angle，由消毒层补零位姿

* 查看器路由的响应真的带上 Content-Security-Policy 头

此前查看器路由定义了内容安全策略常量，但响应只带了 Content-Type 与
Cache-Control，这个头从来没有真正发出去——消毒之外的第二道防线实际
不存在。

* 政策常量 VIEWER_CSP 挪到 modules/solder/services/viewerTemplate.ts，
  与安全边界的完整说明放在一起；查看器路由从模块入口引入，并在查看器
  页面的响应头里带上 Content-Security-Policy。
* 单元守护新增一组用例：政策内容逐条钉住（default-src 'none'、脚本与
  样式只认本站加内联、base-uri / form-action / frame-ancestors 收死），
  并钉住查看器路由必须以这个常量发头、不得在路由里再抄一份。

* 官网焊接文案去掉没量过的数量说法

焊接特色区块第二段的结尾原来写「在几千个位号里定位」（英 thousands of references 等），板上限
是两万个位号，「几千」是没量过的能力描述；官网文案不写没量过的数字。六种语言的同一键一起改成
不带数字的说法。

* 焊接 pcbdata 补齐首绘要用的结构字段，自建板的画布不再空白

上一笔补的 ibom_version 只挡住了元数据渲染那一处中断：上游初始化与首次绘制路径
上还有三处对 pcbdata 结构字段的无保护读取，自建板（贴装坐标上传与演示板）的画布
当时仍然是空白的——「初始化不再中断」那句话只对 ibom 网页来源的板子成立，说得
过满了。上游 v2.12.0 的三处位点（vendor 文件原样未动）：

  * ibom.js:916    for (var pad of mod.pads)：每个封装的 pads；
  * render.js:345  for (var drawing of footprint.drawings)：每个封装的 drawings；
  * render.js:413  pcbdata.drawings[layername][layer]：顶层的丝印与制造层图元，
    两层默认渲染，F、B 四组都必须是数组。

buildPcbdata 显式产出：每个封装带 drawings 空数组；pads 一律给数组（非两脚器件
此前根本没有 pads 键）；顶层带 drawings 的四组空数组。渲染前的消毒层再统一兜
一道：edges、edges_bbox、footprints[].pads / drawings、顶层 drawings、bom 行、
skipped 与 bom.fields（键按分组下标补齐）对任何输入都保证存在且类型对，别人
导出的退化网页同样照常初始化。

另修：提取 ibom 网页时不再丢弃上游页面自带的 bom.fields——此前重建 bom 只留
分组字段，按原页面列序折算「值 / 封装」时已经拿不到，板子工作台左表这两列全空。

* 焊接 pcbdata 补上 ibom_version，查看器初始化不再中断

上游 InteractiveHtmlBom 的 populateMetadata 最后一句用 /^v\d+\.\d+/
从 pcbdata.ibom_version 取前缀写进页脚，而这句在 window.onload 里、
initDone = true 之前：字段缺失或格式不合时 exec 返回 null、取下标抛
TypeError，首次渲染不执行——自己建的每一块板，查看器都是页头有字、
画布空白、没有交互。这个字段不在上游的 DATAFORMAT.md 里，是生成器
写进去的（v2.12.0 的 core/ibom.py:332 写入 config.version，取值以 v
开头），此前我们自己建的 pcbdata 没有它。

* buildPcbdata 的 pcbdata 顶层带上 ibom_version（vendored 查看器对应
  的 v2.12.0，新常量 PCBDATA_IBOM_VERSION 随导入器出口导出）。
* 渲染前的消毒再兜一道：别人导出的网页缺这个字段或写着不带 v 的裸
  版本号时，兜底成 v2.12.0；页面自带的合法版本串原样保留。
* 夹具期望与用例同步：expected/pcbdata.json 补上字段，导入器用例
  钉住 buildPcbdata 一定带字段且满足上游的正则，模板用例钉住消毒
  兜底的正反两面与渲染产物。

* 焊接板查看器页头不再显示 "Rev: undefined"

buildPcbdata 只在传入版本号时才写 metadata.revision，而上游查看器的 populateMetadata
无条件把 revision / company / date 渲染进页面，建板流程又都不传版本——每块板的页头
因此都挂着「Rev: undefined」与两个裸的 undefined。现在 metadata 的四个字段一律给字符串，
没有的补空串；查看器模板注入前的显示消毒（sanitizePcbdataForViewer）按同样口径兜底，
ibom 网页来源的板子缺这些字段时也不会露出字面量。

夹具期望与单元用例同步：metadata 断言改成四字段齐全，不带标题与版本的输入断言空串缺省。

* 焊接查看器消毒层把退化 pcbdata 兜到元素级，坏形状不再中断页面初始化与渲染

消毒层此前只兜到键级，它自己兜出来的两类坏值仍会让上游崩：

- bom.fields 的非数组条目被兜成空数组，initUtils 里 parseValue(fields[id][0]) 的
  第一句 val.replace 对 undefined 抛 TypeError，页面 onload 中断、画布空白。现在
  非数组条目兜成两列空串、不足两列的补齐到 config.fields 的固定列序（['Value',
  'Footprint']），空串交给 parseValue 返回 null，单元格显示为空。
- footprints 里的 null、数字等非对象条目被原样放回，populateMetadata 读 mod.layer
  与 mod.pads 时抛 TypeError。现在兜成占位封装（位号空串、按正面算、pads 与
  drawings 为空数组、零尺寸 bbox），不丢弃——bom 分组的对、fields 的键与 skipped
  都按下标引用封装，丢一个就把后面全部错位。
- BOM 分组里的非数组组与非数组对被原样放回，渲染 BOM 行的 references.map 与
  fields[id][field_index] 直读抛 TypeError。现在非数组的组与对剔除、剔空的组兜成
  带占位对 ['', -1] 的组，保证每组至少一对（列头排序闭包取每组第一对）；缺下标
  的对保留位号，其 fields 键由补键循环兜住；补键循环从只扫 both 改成扫 F、B、
  both 三个分组（切换左右板层之后 F、B 也是被直读的分组）。

单测把「乱形状输入」的期望从钉住坏输出改成逐字段断言兜底后的产物按上游读法
读得通，并补一条元素级反例。夹具与路由源码的读取从 import.meta.url 改为
process.cwd() 定位：jsdom 环境下 import.meta.url 不是 file: 协议，这份测试此前
从未真正跑起来。另补上传路由漏掉的 SOLDER_MAX_FILE_BYTES 导入（超限把守分支
引用了常量但没有导入，类型检查过不去）。

* 焊接接口文档两处照实现改——pcbdata 端点没有页面调用方、customerId 不校验客户范围

pcbdata 一节原来写「查看器页面每块板子取一次」，实际查看器页面由服务端
直接读 pcbdata 内嵌进页面，界面上没有任何代码调这个端点；照实改成端点
目前没有页面调用方、留给外部取数或以后的查看器改造。

customerId 一节原来写「要在自己能建的客户范围内」，服务端建板时并不校验
客户范围（界面下拉才按账号范围与启用状态过滤）；照实改成接口不另行校验。
这条与 BOM 上传的既有口径一致，作为已知缺口记给发版说明。

* 焊接接口文档示例的分组数改为 35，并补演示板规格的单元用例锚定数字

接口文档详情示例里的 stats 写了 groups: 36，与演示板的真实数据对不上：
分组按「值 + 封装」，底面 C0402 的 100nF 与顶面同键合并成一组，静态
重算是 35。中英两页各改一个数字；同一句「统计与包围盒取的是演示板的
真实数值」随之完整成立。

演示板规格（demoBoardSpec，纯函数）此前没有用例锚定这些数字，补一条
单元用例把 73 个位号、顶面 65、底面 8、35 组与虚构板名固定下来，族表
再改时用例会先红。

* 焊接解析警告的行号写明口径，两种格式不再共用一句「第 N 行」

CSV / TXT 的警告行号是表头后的第几个数据行，XLSX 是工作表里的真实行号，同一句
「第 N 行」带着两种含义。现在警告文案按格式写明：文本格式是「表头后第 N 行」，
工作簿是「工作表第 N 行」，行号数值不变——Excel 里能按行号直接找到那一行，文本
文件里也知道数的是表头后的第几个数据行。行号口径的说明挪进 TextTableRow 的注释。

夹具期望里带行号的三句警告同步（CSV 两条、XLSX 一条）。

* 焊接模块的浏览器入口不再带出查看器模板，生产构建通过

浏览器入口 client.ts 里有一行把查看器模板（服务端拼 HTML 的那部分）再导出，而模板从导入器包的入口引常量；
客户端组件引用 client.ts 时整包（连同读文件、解析工作簿的模块）被拉进浏览器包，生产构建报找不到 fs 与 fs/promises。
类型检查、lint、verify:fixtures 与文档站构建都过，只有生产构建看得出来。去掉这一行再导出，模板只经 index.ts 导出；
它要的常量改从导入器包的焊接子路径引。守护见下一笔。

* 焊接权限数据迁移的 down 去掉 IN 的整体枚举强转——PostgreSQL 报 cannot cast type boolean to enum

迁移 20261222_010100_solder_roles_data 的 down 写成 `WHERE p."value" IN ('solder.read', 'solder.upload')::enum_roles_permissions`：IN 的结果是 boolean，整体强转成枚举类型，PostgreSQL 报「cannot cast type boolean to enum_roles_permissions」，migrate:down 一执行就失败（up 照常）。去掉整体强转之后，两个文本字面量按列的类型解析成枚举。
迁移演练（开发库的一次性副本上，与上一版的三条迁移一起 up → down → up）修掉之后全部核对项通过、两次 up 的结构逐行相同。这段 down 是这一轮合入的迁移文件里就有的，此前没有真的执行过一次 down。

* 焊接上传的两句超限文案都从把守常量算出

单文件的 10 MB 上限在路由文案与 limits.ts 各写了一份，改常量文案会落后：超限提示改成
由 oversizeLimitMessage 从 SOLDER_MAX_FILE_BYTES 算 MB 数，路由不再写死「10 MB」。
位号上限的提示同理由 refsLimitMessage 从 SOLDER_MAX_REFS 算个数——接口报错按中文原文
精确匹配登记，文案产出保持逐字不变，守护用例钉住两句话。

limits.ts 的注释同步如实：贴装坐标几千行的解析与建 pcbdata 毫秒级是量过的，超大 ibom
网页（接近 10 MB、几十万个值）同步解析的耗时与内存没有量过，是推断——发版说明按推断
写，不写成量过的结论。

* 焊接上传的文件选择范围与解析器支持面对齐

上传表单的 accept 与解析器各自为政：贴装坐标漏了 .xlsx / .xlsm（解析器明确支持，
夹具与用例里都有 XLSX 一路，但界面选不了，XLSX 贴装坐标从页面传不上去）；BOM 一侧
带着不支持的 .xls（选了只会得到「认 .csv / .txt / .xlsx / .xlsm」的 422），又漏了
支持的 .txt 与 .xlsm。

两处 accept 都改成与解析器逐一对照的 .csv / .txt / .xlsx / .xlsm；解析侧「不支持的
扩展名」两句报错原文、六种语言的上传提示、接口报错的英文与日法德韩译文跟着改成
同一份扩展名清单。端到端里把 accept 属性当选择器的那一处改用文件输入自带的 testid，
accept 以后再调，选择器不用跟着改。

* 后台叫法表去掉两个焊接权限点的重复条目

模块路与文档路各自给「Solder view: upload & delete」「Solder view: view」补过同文案的
四种语言，摘入时两次插入都落了地，同一对象字面量出现两个同名键，typecheck 报
TS1117。删掉后插入的一份（两份逐字相同），typecheck 与叫法守护恢复全绿。

* 建立过焊接板的账号不再删得掉（原因点名焊接板），只有进度的账号删除时进度跟着清

焊接板的建立人列不允许为空，此前删除这样的账号会被数据库挡下、报错读不懂；现在账号的删除钩子先拦下来，回「该用户建立过焊接板……请改用禁用」（六种语言）。
焊接进度是账号私有的工作状态：没有板子的账号删除时，他名下的进度一起删掉。

* 两套 SDK 的物料用量方法按 _request 的签名拼查询串，返回值并回顶层的 items 与 pagination

Python 的 get_material_usage 给 _request 传了不存在的 params 形参，一调用就在
运行时抛 TypeError；改成与同文件里其它带查询参数的方法一致的做法：可选的分页
参数经 urllib.parse.urlencode 拼进路径，没传就不带问号。

两套 SDK 的返回值此前都只取统一响应包里的 data，而服务端把使用日志（items）
与分页（pagination）放在响应包的顶层、不在 data 里，调用方永远拿不到使用日志，
与注释承诺的返回形状不符。改为摊平成并列字段一起回：使用汇总的字段、items 与
pagination 在同一层。两处注释按返回值的实际形状改写。

离线用例两侧各 37 条全部通过（修复前 Node 36 通过 1 条失败、Python 1 条报错），
SDK README「运行测试」一节的条数从 36 改成 37。

* 删焊接板时进度清理不再只删前 1000 行

删除板子名下的焊接进度原来按一页 limit 1000 取完就删：一块板超过 1000 个账号写过进度时，
剩下的行漏删，板子删掉后留下指不到板子的进度。改成删到查不到为止；一行是一个账号对一块
板子，现实规模碰不到一页上限，这里只是把口径补严。

* 十五处开放接口路由把限流头放进 jsonError 的参数对象，413 / 422 不再丢限流头

jsonError 的第五个参数是响应头与额外顶层字段的对象（{ headers, extra }），此前
15 处路由把 Record<string, string> 的限流头记录本身当成第五个参数传——11 处传
headers 变量、4 处直接写 rateLimitHeaders(...)——TypeScript 因索引签名对可选属
性形状兼容而不报错，运行时却取不到 init.headers，413 与 422 的失败响应丢掉
x-ratelimit-* 限流头，调用方读不到配额与重试信息。逐处改为 { headers }。

位置：api/v1/boms/import（9 处）、api/v1/boms（1 处）、api/v1/boms/[id]（2 处）、
api/v1/jobs/[id]（1 处）、api/v1/jobs/[id]/retry-auto-sync（1 处）、
api/v1/materials/[id]/usage（1 处）。

路由守护 routeCalls.test.ts 加一条：route.ts 里 jsonError(...) 的第五个实参必须
是响应头对象字面量，报出文件与行号。守护在改动前的代码上把 15 处全数报出、
改动后 0 处。这六个路由的行为覆盖在需要数据库的集成用例里（openApiContract、
headlessAndIntegrations、integrationResilience、apiUsage 等），本次未执行；
已跑：路由守护 3 条、http.test.ts 22 条、routeDocs.test.ts 4 条，全部通过。

* 贴装坐标没有封装列也能建板；文件名是 .txt 而内容逗号分隔的按 CSV 再读一遍

- 位号与 X、Y 列才是必需的：没有封装列时整份文件的封装按空处理，板子上按占位框画出并提示一次（带了 BOM 表时以 BOM 表里的封装为准）；有封装列而某一格为空的行照旧按没放的器件跳过。此前这种文件过得了表头探测，建板时却报「贴装坐标里没有读到任何位号」
- `.txt` 按空白分列找不到表头、内容里有逗号时，按 CSV 再读一遍；制表符文件里的逗号不受影响
- 文档站（中英）与帮助中心六份用户指南的「贴装坐标」一格同步

* 同一内容的焊接板不再重复建板，409 点名已有的板子

同一份文件重复上传时，原来每次都原样解析并新建一块板，同一份文件哈希产生了重复的
业务数据。现在建板前按原始文件的内容 sha256 查一次：本账号名下已有引用同一组文件
（哈希集合完全相同，与文件名、上传日期无关）的板子就不再建新板，回 409 并在文案里
点名已有的板子。只查自己名下的板子——别人的板子看不看得见是数据范围的事，不能凭
一次上传去探别人的内容。查重放在碰对象存储之前，拒绝时不留下没人引用的文件库记录。
同一组文件多传一份板框、或内容改了任何一字，都算新板；同一份内容在板子里被引用两次
时（文件库按内容去重，指针会重复）先去重再比个数。

409 的文案登记接口报错的英文与日法德韩译文。集成用例补正反两面：换名重传回 409 并
点名板子、内容改了算新板、多带板框算新板、别人传同一组内容照常建板。

* 无封装列的解析提示换一种说法——只传了表头的 BOM 用例里「不含 BOM 里没有」的断言不再被它碰瓷

没有封装列时解析提示里写「没有 BOM 或 BOM 里没有这一位号时按空处理」，与「坐标里有、BOM 里没有的位号」那条逐位号的提示共用「BOM 里没有」几个字；只传了表头的 BOM 的集成用例按这句断言「不逐个位号报 BOM 里没有」因此变红。改成「BOM 表里找不到这一位号」。

* 演示板圆角板框的左边线循环方向写反，生成演示板时死循环

- 圆角板框从左下角绕一圈时最后一段（左边线）写成 `y -= 5`，循环条件 `y <= bottom - r` 永远成立，往点数组里一直推直到堆耗尽；改成 `y += 5` 把多边形闭合
- 后果是 `demoBoardSpec()` 调用即耗尽内存：演示板规格的单元用例（3 条）跑成堆溢出、演示库 `seed:demo` 建演示板的路径同样会挂
- 改后 `src/modules/solder` 的 4 个单元用例文件 43 条全过

* 只传了表头的焊接 BOM 按没有 BOM 处理

BOM 文件解析出零行（只有表头、或数据行里没有可用位号）时，空数组照样按「给了 BOM」
走分组：全部位号逐个报「BOM 里没有」，来源还记成「贴装坐标 + BOM 表」——读得懂但
误导。现在 BOM 解析出零行就按没有 BOM 处理：不逐位号报警告，来源记「贴装坐标」，
另给一句「BOM 表里没有读到数据行」的总说明；BOM 文件本身仍保留在这块板子的原始
文件里，可追溯。

集成用例补正反两面：表头 BOM 的板来源是「贴装坐标」且没有逐位号的警告；有数据行的
BOM 来源仍是「贴装坐标 + BOM 表」。

* Altium 导出说明的坐标列名照对话框写法去掉空格（Center-X / Center-Y）

Pick and Place Setup 对话框里的列名是 Center-X 与 Center-Y（官方文档页
写作 Center X、Center Y）；文档站与帮助中心把列名写成了「Center -X /
Center -Y」，照对话框的写法把空格去掉。文档站用户指南一页（中英）与
帮助中心六份指南的导出步骤一起改。

* lint 忽略原样入库的 InteractiveHtmlBom vendor 目录

vendor/ibom-v2.12.0 是上游原样入库的第三方代码（含随行组件），逐文件 SHA-256 由
vendorIbom.test.ts 钉住，不能为过 lint 改文件本身；它的 4 个错误（this 别名、数组
构造器写法）与大部分警告都是上游写法。按 public/docs 的同款做法把 public/vendor
加进 eslint 的 ignores。



### 新功能

* 官网加「BOM焊接」特色区块——features 清单、首页能力区一张通栏卡与产品页三段介绍，文案六种语言进词典

* 焊接解析接入真实解析器，按其语义修正上传与视图

- 适配层（modules/solder/services/parse.ts）对到真实解析器的签名：probe 参数序与 reason、解析异步、
  ibom 网页取字符串；错误用解析侧的原文回（接口报错登记了英与四种语言），不自己猜原因
- 归一化：给 pcbdata 补固定列序的 bom.fields（['Value', 'Footprint']）——左表与查看器都按位号取值与封装；
  ibom 网页按原页面 config.fields 折算
- 上传与板子页按新语义：无板框只填 edges_bbox、认不出的封装计数进导入提示、BOM 独有位号
  （bom.skippedRefs）在左表单独一行并说明「坐标文件里没有这只元件的位置」（无勾选框、不给查看器发高亮）、
  解析提示收成折叠的「导入时的提示」块、进度行定位抽成 progressWhere（board + user 都要命中）
- 演示板改用真实 buildPcbdata（polygon 圆角板框、SolderBomRow 新形状），统计含 fallbackBbox
- 权限点类型补进 User 的 permissions；包 exports 的重复键清掉；NOTICE 由 vendor 脚本重新生成

* BOM焊接的 pcbdata 生成与 ibom 网页提取

- pcbdata：buildPcbdata 按 InteractiveHtmlBom 的 DATAFORMAT 生成
  edges_bbox / edges / footprints / bom / metadata。Y 翻转以板框包围盒
  为界（y' = miny + maxy − y），把 AD 的 Y 向上翻成 ibom 的 Y 向下；
  旋转角原样填进 pads[].angle 与 bbox.angle（镜像翻转与渲染器的
  取负旋转相抵），焊盘偏移方向按翻转后的几何算（局部 +x → (cosθ, −sinθ)）；
  圆弧翻转后起止角互换取负并归一到 [0, 360)。占位框从封装名认尺寸码
  （英制 0402/0603/0805/1206/1210/2010/2512、SOT-23、SOD-123），
  两脚器件给两个 smd 矩形焊盘，认不出给 2 × 2 兜底框；BOM 按
  值 + 封装分组出 both / F / B，BOM 独有的位号记在 skippedRefs（契约
  之外的补充字段），坐标独有的位号自成一组并警告。stats 在契约五项
  之外补 fallbackBbox。PCBDATA_FORMAT_VERSION = 1
- ibomPage：extractIbomPage 从 InteractiveHtmlBom 生成的网页里取
  var pcbdata / var config，自写安全的对象字面量解析器（只认对象、
  数组、字符串、数字与 true/false/null；函数调用、变量引用、
  __proto__ / constructor / prototype 键一律整体返回 null，不碰
  eval）；结果按 PCBDATA_FORMAT_VERSION 补缺省字段，footprints 下标
  与 bom id 的对应原样保留；LZString 压缩页不支持提取（返回 null）
- 包入口与 exports 登记子模块 ./solder

* BOM焊接的解析器——贴片坐标、焊接 BOM 与板框 DXF

packages/importers/src/solder/ 新增三个纯函数解析器与共享底座：

- textTable：编码探测（UTF-8 BOM / 严格 UTF-8 / GBK / UTF-16）、CSV 与
  空白分隔表格、表头同义名匹配（归一化去空白与括号单位）、位号拆分与
  范围展开（前缀相同、跨度不超过 200）
- pickAndPlace：认 AD 导出的 CSV / TXT（## 注释头）/ XLSX，位号、封装、
  中心 X/Y、层（T / Top / TopLayer / 顶层 → top，B / Bottom / 底层 →
  bottom）、旋转、注释列；单位按文件头 Units / 单位声明（mm / mil /
  inch），坐标一律换算成 mm；一格多位号拆成多行，重复位号保留第一条并
  警告，缺位号 / 封装 / 坐标的行跳过并警告；Y 方向保持 AD 原样（Y 向上）
- solderBom：XLSX / CSV / TXT 的位号（范围写法展开）、值、封装、数量
  （没有就按位号数），其余列进 extra；同一位号只归第一行
- outlineDxf：手写组码 / 值成对的最小 DXF 读取器，认 LINE / CIRCLE /
  ARC / LWPOLYLINE / POLYLINE(VERTEX, 闭合标志 70) / ELLIPSE（近似成
  多段线并警告），单位按 $INSUNITS（1 = inch、4 = mm、0 或缺省按 mm）
  换算成 mm，输出 InteractiveHtmlBom 的 drawing struct
- 报错照导入器包的 inputError 结构（status 422，原因写给调用方看）

坐标系说明：DXF 与贴片坐标都在 AD 坐标系（Y 向上为正）；翻成
InteractiveHtmlBom 的 Y 向下在 buildPcbdata 里做。

* BOM焊接的模块、集合与服务——焊接板、进度、解析适配、查看器模板与演示板生成器

- 集合 solder-boards（pcbdata 不进库，只留指针与统计）与 solder-progress（一行一人一块板，整行更新）
- 权限点 solder.read / solder.upload：不复用 bom.*，内置角色照 bom.read / bom.import 的口径给
- 服务：解析适配（唯一的导入器包调用点）、建板/列表/详情/删除、进度合并、查看器 HTML 模板（JSON 注入转义）、
  演示板规格
- 手写迁移两条（表结构 + 内置角色的权限数据）；payload-types 手写两个集合类型
- 导入器包的贴装坐标 / 焊接 BOM / 板框 DXF / ibom 网页解析随后单独提交，本提交先接好调用面

* BOM焊接的页面与查看器——列表与上传、板子工作台、上游 ibom v2.12.0 入库

- /solder：列表（打开与删除带确认）与上传表单（贴装坐标必传，BOM、板框可选，或直接传 ibom 网页）
- /solder/[id]：左边 BOM 行（搜索、面与已焊筛选、勾进度立即保存失败回滚、↑↓ 与空格），右边同源 iframe 查看器
- 行 → 板高亮、板 → 行反选，主题经 iframe 地址带到查看器
- 上游 InteractiveHtmlBom v2.12.0 原样入库（public/vendor/ibom-v2.12.0/），带 LICENSE 与 NOTICE（SHA-256）；
  vendor:ibom 脚本按标签重取并核对哈希，守护用例核对入库文件与 NOTICE 一致
- 词典 solder.* 六语、接口报错英与四语、wiredText 清单、侧栏一行、全局样式（≤1200px 上下堆叠）

# [2.26.0](https://github.com/liguiqi3/AutoBOM/compare/v2.25.0...v2.26.0) (2026-12-20)


### 缺陷修复

* 报价的加工费读取不再吞错，评审输入与合计对齐按行口径

计价时加工费上下文的读取失败此前被吞成「没有规则库」：数据库抖动会让报价
按无加工费算出更低的合计并写进计价历史，之后重新计价又是另一个数。现在读
取失败照常抛出，与其余读取一致；没有现行规则库仍是合法业务态，报价照常算、
只是没有加工费这一项。

可制造性评审的两处口径跟着对齐：评审输入只取进报价的叶子行（引用子 BOM 的
行不评——它们的调整额按子行之和滚上去，评审记录与实际加的钱才对得上）；评
审记录里的合计改用报价的按行口径（每行两位小数之和），与报价单上的列同源
同值，命中的检查项小计保留评审自己的数。

* 补回合并时丢失的文档站规模句与规模表（a700d6ad 一侧的数）

本次合并的两笔文档提交在解冲突时把冲突块两侧都删掉了，丢了 30 行：
架构页的规模句、路线图页规模表的十行、前端页的表格段/词典段/端到端行、
国际化页守护清单表的一行（中英各一份）。这里按合并约定原样补回
a700d6ad 一侧的数（模块 12、集合 62、路由处理文件 162、页面 47、权限点
38、迁移 56、词典 3,717 键、测试 172/89/63、已接表 96 张、wiredText
清单 54 个）。这些数字在合并了加工费规则库与物料成本之后大多已经过时，
合并后要按仓库现数重新清点改写（见合并报告的位置清单），此处只补回
不重算。

* 传统 30 列导出的成本两列在存量行未回填时退回读参数 JSON

迁移之后、成本回填跑完之前（Worker 要等 45 秒，或手工跑 materials:backfill-costs），
存量物料的「加工费用代码」「总成本」新字段都是空，传统 30 列导出对存量行输出空串——
旧行为里「加工费用代码」读参数 JSON 还有值，升级窗口内导出的回灌文件会丢这两列。

两个字段为空时退回读候选行的参数 JSON（旧行为）：「总成本」取参数里的原值原样写回
（千分位文本照写，重导入时按去逗号的同一口径收下），「加工费用代码」按与读取器、回填
同一份候选键清单取（带不带「(第二页)」后缀都认）；回填之后仍以物料字段为准，
字段上有值时参数 JSON 不再回写。

用例：字段有值时以字段为准（JSON 里的旧值不回写）；存量行无新字段时读参数 JSON
（含不带「(第二页)」后缀的旧键）；两边都没有时留空。

* 存量成本回填的筛选条件把 SQL 占位符多写了一个 $

首次回填与换版重拆共用的筛选条件 scanPredicate 收到带 $ 的占位符（$1 / $2）
后又补了一个 $，生成 $$2::text——PostgreSQL 把 $$ 当美元引用的开始，整条
查询与剩余行数统计都是语法错误，materials:backfill-costs 一跑就会失败。
单元用例在替身连接上一直没能真跑，这次跑起来才暴露。改成原样嵌入占位符，
与查询、更新、统计三处调用方传参的写法一致。

* 恢复既有迁移条目原来的顺序，新增的三条排在最后

上一笔把 add-trgm-indexes 与 sanitize-audit-secrets 两个既有条目按名字
挪到了清单数组尾部，这超出了新增迁移该动的范围：这两个迁移与三条日期
前缀的迁移在空库上的执行顺序是按原有数组约定建立起来的（开发库、集成
库与线上库都按这个顺序建库），调整顺序会让已有的库与新库对不上。这里
把两个条目放回原位（api_usage_alerts 与 data_maintenance 之间，导入区
同样回到 material_usage 之后），除三条新增迁移外，其余 56 条的相对顺序
与原先完全一致。新增的三条（20261221_010000_material_cost_fields、
20261221_010100_processing_fee_library、
20261221_010200_processing_fee_permissions_data）仍排在
20261220_010000_material_usage 之后、彼此保持原有先后。数组共 59 条，
与迁移目录的文件数一致，无重复条目。

* 回填服务残留的花括号与单测替身的形状

- materialCostBackfill.ts 上一次编辑残留一个多余的 }（esbuild 加载报错，不是断言失败）；
  规则清单变量提到 try 外（return 里的 feeListVersion 引用不到块级 const）
- 单测替身连接包成 { query }（pg 客户端的形状是「连接上有 query 方法」，裸函数没有 query 属性）；
  循环用例的口径断言改成 no-rule（适配层还是空实现，本来就没有规则清单）

* 加工费代码映射的 rule_id 补上集合索引配置

迁移里建了 rule_id 的索引，集合配置里没有 index: true：按配置推送出来的开
发库不会有这条索引，两边不一致。补上让推送与迁移对齐。

* 加工费动作拿数据库连接失败时也回通用文案与追踪号

动作的统一入口此前在接住意外错误的 try 块之外拿数据库连接：库不可用、连接抛错时
走的是 Next.js 的默认掩码，没有追踪号、也不落接口错误记录，与动作内其它意外错误的
处理不一致。现在拿连接与跑服务放进同一层接住，走同一条意外错误处理；
登录态的缺失维持原口径向上抛（页面同样处理）。单测补一条：连接抛错时回通用文案
与追踪号、落接口错误记录、服务不被调。

* 加工费规则库的版本表与代码映射表把操作列钉在右缘

两张表比卡片宽、要在卡片里横向滚动，操作列原先跟着表滚走：1440 宽的德文界面里「查看 / 从这份建草稿」整列落在卡片外，中文下最后一个按钮被卡片边切掉半个。页面级没有横向溢出，量测看不出来，是界面走查看图看出来的。

做法与 BOM 详情的行表相同：带 sticky-actions-table 类的表把最后一格钉在滚动容器的右缘，底色写成不透明的（隔行与悬停各一份，压得过斑马纹），空状态那一行不钉；手机宽度（720 以下）不钉——操作列比屏幕的一半还宽，钉住会把整张表盖住。

* 加工费规则库迁移的备注列类型与关系表索引名对齐按配置推送

- 20261221_010100_processing_fee_library：processing_fee_lists.note 由 text 改为 varchar（与按配置推送出来的列类型一致；代码映射表的 note 本来就是 varchar）
- payload_locked_documents_rels 上指向 processing_fee_code_maps 的索引名改成推送生成的名字（长名被截短的 `..._code_maps_i_idx`），up 与 down 同步
- 「按配置推送」与「只用迁移」两种库逐项比对（push-vs-migrate）：剩下的只有已知的有意差异 23 行——新增的一行是迁移独有的「现行只能一行」部分唯一索引（与 notifications_unread_idx 同类），记进已知差异表

* 加工费规则库取不到版本时的提示不再与规则版本接口共用同一句

加工费模块与规则版本详情接口都用了「规则版本不存在。」这一句，词典里同键登记两次：
类型检查报重复键，运行时后一条覆盖前一条，规则版本接口的英文提示被替换成了
加工费规则库的文案。加工费模块改用独立的「加工费规则库的版本不存在。」，
界面词典（英文）与日、法、德、韩四个接口报错表同步改键，两处的提示互不串台。

* 加工费集成用例在已 seed 过的共享库上不再断言失败、不再动已有的版本

seedGeneratedLibrary 的用例此前断言「本次建出来了」，而共享的开发或演示库可能先跑过
seed:demo、已经有了 generated 两份版本：断言失败之后收尾仍会执行，收集清理清单的
循环又按版本名无条件把这两份查出来删掉——把不是本用例建的共享版本删了。

现在库里已有现行（created 为 false）时按「已有现行」分支走：不再断言本次建出，
已有的版本不进清理清单，只核对再跑一遍仍然不动；用例自建的版本照旧按 ID 收集清理。

* 加工费集成与端到端用例的清理按 ID 删、发布步骤按版本号定位

集成用例此前只按版本号前缀清理自建记录，草稿与发布的版本号都不带标记，
收尾删不到：跑完后用例发布的版本保持现行、库里多出两份版本。现在收尾按
收集到的 ID 删自建的版本，并把跑之前的现行恢复回去；审计按具体目标 ID 或
标记键删。

端到端的「发布」一步此前按用例标记找草稿行，而草稿版本号是从来源版本派生
的、不含标记，列表里没有一行能匹配，第一次真跑必失败。现在建草稿后按刚建
出的那份查 ID 与版本号，发布按版本号定位行，收尾按 ID 删自建的草稿并把跑
之前的现行恢复回去。

* 加工费页的无权限卡换成自己的文案

无权限卡此前复用报价单页的文案，在加工费页上对用户说的是另一个页面与另
一个权限点。补上加工费自己的标题与说明（六种语言），点名「加工费：查看」。

* 加工费页面的 Server Actions 自带鉴权，拒绝原因改由返回值带回

读版本明细的动作此前只验登录：没有「加工费：查看」的账号带上任意版本的
id 也能读到基线金额、检查项与上调。现在每个动作先核对权限点（读的动作核
fees.read、写的核 fees.manage），页面级的判定不再能被绕开；登记加工费代码
的服务在给了操作人时同样核对 fees.manage。

预期的失败（发布门槛、只认草稿、草稿校验的问题清单）此前靠抛错的 message
带回页面，生产环境的 Next.js 会把未处理错误的文案掩成通用句，所有拒绝原因
都读不到。现在动作把失败作为返回值带回（{ ok: false, message }），按调用方
界面的语言取词；意外的错误不回原文——记日志、落接口错误记录，回通用文案与
追踪号。接口报错词典补上草稿校验问题清单的六语词条；守护用例把
ProcessingFeeError 的 4xx 原因按文件点名纳入扫描，这类原因漏收译文时会报出。

* 类型检查的三处收尾

- 回填：替身连接只有 query，connect / end 收窄成真实连接的转型（ownsConnection 为假时不会走到）；
  测试里改名 _values 后残留的一处引用
- materials.test.ts 两处替身是零参签名，按参数位置断言取 call[0] / call[1] 报 TS2493（7948ff6d 引入的旧账，
  挡住整包类型检查）：签名补上两个可选参数

* 取加工费规则清单的兜底做进接缝函数，调用处不再各自 .catch

物料导入的 Worker 入口取规则清单没有兜底：接缝函数换上规则库的真实现后，
一旦查询抛错（规则库表还没建、连接不可用），整个导入按失败收场。

把「不抛错」做进接缝函数本身：loadProcessingFeeListForImport 与 registerSeenFeeCodes
的函数体整体包进 try / catch，底层实现抛错时记一条日志、回 null / 静默返回；
契约注释照实改写（不再是「调用处另有兜底的 .catch」）。CLI 与 Worker 的登记、
CLI 与回填的取清单四处各自的 .catch 随之去掉，调用处只信契约。

用例：新增 materialFees.test.ts，经对外入口的第二个参数注入会抛错的替身，
真正走到「底层抛错 → 记日志、回 null、导入照常按 no-rule 走」的兜底分支；
旧版回填用例在替身连接上拦 processing_fee_lists 抛错的写法走不到这个分支，
该例改成盖「接缝回 null」的口径，注释与实际覆盖对齐。

* 三条加工费与物料成本迁移改名，排到已发布的第 56 条之后

三条新迁移原名 20261219_010100～010300，按文件名字母序会排在
20261220_010000_material_usage（线上与开发库都已执行的第 56 条）之前；
`payload migrate` 按目录文件名的字母序发现并执行迁移，库里的
payload_migrations 也按名字记录，执行顺序错位会让已执行过第 56 条的库
补跑时顺序与登记不一致。这三条迁移此前只在各功能分支自己的库上跑过，
还没有进任何共享库，直接改名是安全的。改名后按字母序恰好排在第 56 条
之后，三条之间的先后保持不变：

- 20261219_010100_material_cost_fields → 20261221_010000_material_cost_fields
- 20261219_010200_processing_fee_library → 20261221_010100_processing_fee_library
- 20261219_010300_processing_fee_permissions_data → 20261221_010200_processing_fee_permissions_data

同步改了 migrations/index.ts 的导入与 name、迁移头注释里互相引用的名字、
文档站「数据模型」页（中英）手写迁移枚举里的名字；顺带把清单数组排回
与文件名一致的字母序（add-trgm-indexes 与 sanitize-audit-secrets 此前
插在 20261206 之后的日期条目前面，与真实执行顺序相反）。数组现在
59 条，与迁移目录的文件数一致、按名字升序、无重复条目。

* 物料导入的加工费接缝接上加工费规则库的真实实现

materialFees.ts 里两个占位实现换成 @/modules/processingFee 经模块入口
导出的真实现：取规则清单的默认实现从「回 null」换成
loadPublishedProcessingFeeList（读现行发布的 processing_fee_lists 行），
登记见过的代码从「不做」换成 registerFeeCodes（幂等批量插
processing_fee_code_maps）。对外函数名、签名、调用处与「不抛错」的兜底
（接缝自己的 try / catch，底层抛错只记日志、回 null / 静默返回）都不变，
单测经第二个参数注入替身的写法照旧可用；两边对「不抛错」的兜底叠加成
双保险。materialFees.test.ts 第一例的标题还写着「占位实现」，行为上
照样通过（坏连接下两条路都走兜底），改题留给跑窄验证时一起做。

* 物料导入与存量成本回填把拆分依据的规则条目 id 写成空

物料库导入与 materials:backfill-costs 回填在按基线规则拆分总成本时，读拆分结果的
id 字段，而核心包 resolveBaseFee 返回的条目标识叫 ruleId，没有 id 字段——
cost_split_rule_id 实际总是写成空，追溯不到拆分用的是哪条基线。
改成读 ruleId，与物料详情页展示用的同一字段对齐。

* 物料三格的列名候选与总成本的读法全仓库用同一份

回填与读取的两处口径不一致：

读取器与回填认的列名不一致——回填只认带「(第二页)」后缀的两个键，读取器还有不带后缀的兜底；
工作簿第二页没有「(第二页)」后缀列名时，新导入能归出工序类别，存量回填却归 unknown / 空码。
「安装方式」「加工费用代码」的候选键清单挪进导入器包的 shared（materialColumns.ts），
导入器包的物料归一、应用侧的快速导入读取与存量回填都用这一份。

「总成本」是带千分位逗号的文本格（'1,234.56'）时按 null 记、状态记 none 而不是占位/有值，
原值也丢了——读取器包里明明有去逗号的 normalizeNumber。三份一模一样的本地 totalCostOf
（导入器包、应用读取、回填）删掉，换成 shared 里经 normalizeNumber 去逗号的 totalCostOrNull，三处口径一致。

用例：总成本一格的数字、数字文字、千分位文本、带字写法与空格子（导入器与应用两侧的读取用例、
shared 的 normalizers 用例）；不带「(第二页)」后缀的列名也能认出（导入器用例，与回填的键同一份清单）。

* 物料详情页「无规则」成本口径不再显示英文原文

详情页的成本口径按取值拼词典键：取值是 no-rule 时拼出的键，在六种语言的词典里
都登记成了驼峰的 noRule，查不到词条就回退原文。发布规则库之前导入的行都按
no-rule 记，这是成本口径里最常见的一档，各语言界面此前都显示英文原文。
六种语言的键名改成与库值一致的 no-rule，页面的拼接不变。

同页与取数服务的其它拼键（工序类别、生命周期、参数名、任务类型）逐一核对过，
键段与库值一致，不动。

* 演示数据的复用日志只给约四成的物料造，重跑时撤掉不再造的

- 原先演示客户名下每一行已确认的现状都配一条虚构的「别的项目里先用过」日志，演示库上每份 BOM 的复用率都是 100%，看不出这个指标在分辨什么
- 入选与否只看物料（按物料编号的散列，约四成入选）：同一只料在几份 BOM 里要么都造、要么都不造
- 重跑（seed:demo 或 pnpm usage:mock）时，库里已有、按现行规则不再造的 mock 日志按主键撤掉，只动来源是 mock 的行，别的日志不动
- 空库上演练过升级路径：旧规则留下的 84 条在重跑之后撤掉 53 条，示例 BOM 的复用率从 100% 回到 36.9%（具体数字随演示数据里物料编号的散列变化）
- 单元用例不写死哪个物料入选（在一段编号里各找一个），新增补写与撤掉的替身连接用例；集成用例新增「重跑撤掉不再造的记录」

* seed:demo 生成的基线版本不再写发布时间

生成的基线直接建成归档（原样留着看第一版），此前也写了发布时间，语义上它
没有被发布过。现在发布时间与发布人留空，注释写明口径。



### 新功能

* 报价带出加工费与可制造性评审，明细、汇总与导出跟着算

- 来源行补加工费的输入（物料上的工序、封装族、加工费用代码、采购成本——物料上已有的字段，
  读取一律「有就用、没有就当没有」；封装键取物料参数的 package_key，缺了按行上原始封装现算；
  行的贴装层现算成层号）。
- 每行取费：人工映射优先、已含统一上调；解析不出的行加工费记空并标出（feeStatus）。
  算式：unitCost 仍是采购成本（缺价时退回物料上的 purchaseCost，计价结果仍是 no_price）；
  卖价 =（采购成本 + 加工费 + 每件调整额）×（1 + 加价率），客户价 = 客户价 + 加工费 + 调整额（不加价）；
  子装配行按子行之和滚上去。不传加工费上下文（库里没有现行版本）时结果与以前的算式逐字相同。
- 汇总新增 processingFeeTotal / dfmAdjustmentTotal / feeUnresolvedCount 与整份评审结果
  （dfmReview：规则版本、命中的检查项带标题与提示、涉及的行与调整额），毛利按三者相加的总成本算；
  舍入一律 money.ts，各合计与逐行之和分毫不差。
- 计价快照与两次计价的差异把加工费比出来（行上的 fee 变化、合计里的两项、差异导出的两列与差额）。
- 导出：内部版 Excel 明细多「加工费」「可制造性调整」各两列（单价与行金额）、合计多两行、
  另有「可制造性评审」页；客户版 Excel 与 PDF 列出加工费（单价），提示只写检查项与提示文字、
  不写内部的成本数字。金额口径：报价导出列的是基线 + 上调的现行加工费。
- 报价单详情：明细多加工费一列（解析不出的行标出），新增「可制造性评审」块（按风险分组、
  涉及的行、调整额合计），表头合计多两行；计价记录页签的差异带着加工费。

* 传统 30 列导出改读物料上的成本字段，回填的单元用例

- 「加工费用代码」读 processingFeeCode.raw（之前读参数 JSON，存量行由成本回填搬到字段上）；
  「总成本」写 libraryTotalCost 的原值、没有就留空（之前写的是候选名次，是错的）。
  不写「采购成本 + 加工费」：这份导出是拿来回灌物料库的，写拆完的新总成本会让采购成本每回灌一次涨 0.3 元
- 导出用例：名次故意给 3、断言总成本写的是物料库原值 0.45；物料上没有这两项时留空
- 回填的单元用例：一行三格 → 新列的值（拆分四种口径）、取锁的类号与键、分批读写、
  update 只改 cost_basis 还空着的行、轮数上限扫不停即停、规则清单取不到不影响回填
- 回填写库时 JSON 键映射成蛇形（jsonb_to_recordset 按列名取键，驼峰取不到）、走绑定参数

* 工作台物料详情页显示成本与加工字段

加工费与成本的新字段此前只在后台表单的「成本与加工」页签里，
工作台的物料详情页没有显示。

详情页在主档与标准化参数之间加一块「成本与加工」：工序类别、封装族、
加工费用代码（原文与归一键）、成本口径（四种）、采购成本、总成本原值、规则清单版本；
存量行还没回填、或本来就没有的项目显示「—」。文字全部走词典，六种语言一起加
（工序类别与成本口径的取值也有词条，未收录的取值回退原文）；取词在服务端取好，
页面是服务端组件、不把函数传给客户端组件；样式沿用工作台现有的面板与字段写法，没有新样式。

可见范围与现在参数 JSON 的可见范围相同：凡是有物料读权限的人都能看到，不另设权限点。
物料详情服务（loadMaterialDetail）把这几个字段带出来（此前 findByID 全量取了但没返回）。

* 规则清单发布后，回填把 no-rule 的物料按现行清单重拆

「等有了规则再拆」没有机制兑现——回填只扫 cost_basis is null 的行，
规则库发布之前导入、记成 no-rule（采购成本先按总成本记）的物料以后不会被重拆，
唯一的恢复路径是重新导入同一份工作簿。

回填的筛选条件扩成两条：cost_basis 还空着的行（首次回填），加上规则清单可用时
「cost_basis = no-rule 且行上记的清单版本与本次不同」的行（重拆）——版本比对用上一笔
加的 cost_rule_version：同一版清单第二遍不再动（幂等），换成另一版清单时再重算；
split / placeholder / none 的行不重算。没有清单（版本为空）时只扫首次回填的行。
查询与更新用同一条件守住并发，剩余行数按同一条件数。重拆沿用核心包的归一与拆分，
写回时把清单版本、拆分成功的基线规则与基线加工费一并留痕；三格的键改用与读取器
同一份候选键清单（带不带「(第二页)」后缀都认）。

返回值分开报首次回填（firstFill）与重拆 no-rule（noRuleResplit）的行数，
命令行与 Worker 的日志跟着带出。Worker 与手工补跑命令的注释同步改写。

用例：发布清单后重拆（正例：拆开并留痕，行数分开报）；同一版清单第二遍什么都不动、
split 等其它口径的行不被碰（反例，替身按 SQL 同一条件筛行模拟两遍）；占位实现下
首次回填与 none 行的口径照旧；千分位逗号的总成本在回填里与读取器同一读法。

* 核心包新增加工费与可制造性评审（DFM）的契约与纯函数

物料库加工费与生产前 DFM 评审的第一块：packages/core/src/processingFee/
只做契约与纯函数，接入物料导入、规则库存储、DFM 面板与报价由后续提交做。

- 工序类别六种（贴片、机插、径向插件、轴向插件、其它、铆钉）与
  normalizeProcessCategory：认英文代码（SMT/MI/RI/AI/NA）与中文词；
  NA 按「没有专门的安装方式」归其它，是推断，等真实工作簿核对
- 加工费用代码：normalizeFeeCode（去空白、统一大写、分隔符统一成 -）
  与 splitFeeCode（拆出工序类别与封装键，封装键复用 matching/packageKeyOf）
- 封装族 packageFamilyOf：英制尺寸码、公制换算（1005→0402、1608→0603、
  2012→0805、3216→1206 等，按外形尺寸对照；读法里「1005→0201」是笔误）
  与字母族（长的在前，SOIC/TSOT/TQFP/FBGA 等别名折到所属族）
- generateBaselineFeeList：开发生成的第一版基线（元/件，标明 generated、
  不含上调；数字是开发按小批量贴片量级定的，公开出处只记检查项口径：
  JLCPCB 贴装能力页与 Eurocircuits 贴装指南，检索日期 2026-12-19）
- DFM 八条检查项（微小封装、细间距 IC、BGA、双面回流、混装、手插件、
  连接器、大而重），条件与金额在 assessDfm 里按行与整份 BOM 判断
- resolveBaseFee（从具体到宽；工序认不出而封装是尺寸码按贴片）、
  processingFeePerPiece（基线+上调）、splitTotalCost（总成本拆采购成本
  与基线加工费，占位大数与 ≤0 不拆）、applyUplift（0.3 元统一上调，
  不改入参）、roundMoney（4 位小数四舍五入）
- vitest 43 条全过；反向验证四处（推断、占位拦截、上调不改入参、
  手插件阈值）确认红在断言上后还原；apps/web tsc --noEmit 与
  对改动文件的 eslint 无告警

* 加工费规则库与代码映射的工作台页面

- /processing-fees：版本列表（版本、状态、说明、来源、上调、条数、发布时间）、
  从现行或任一版本建草稿、草稿的整份编辑（基线与检查项的增删改）、统一上调（金额与原因）、
  发布（确认框：发布之后不可改）、任一版本的明细查看；代码映射页签：登记一批加工费代码（幂等）、
  按规则筛选、逐行设映射与备注（只登记过、未决定的行不会被误标成「确认对不上」）。
  表格用 ResizableTable，表单控件按内容定宽；操作走 Server Actions（操作只给工作台页面用，
  不对集成方开放，也不新增需要文档站点名的 /api 路由），权限、门槛与审计都在模块服务里。
- 侧栏「成本与报价」组加入口（fees.read 才显示），面包屑登记。
- 词典 fee.* 与报价的 qd./qx./dfm. 键六种语言一起加；带数量的那句在英法德给单数词条；
  接好词典的两个新文件登记进 wiredText 清单；服务里新增的拒绝原因在接口报错表里补齐六语。

* 物料库读取多读加工费三列与总成本拆分

- 物料读取器（导入器包与 readMaterialSource 两处）多读「总成本」「加工费用代码(第二页)」「安装方式(第二页)」三列，
  归一用 @autobom/core 的同一份：processCategory、packageFamily、processingFeeCode{raw,key}、libraryTotalCost
- 导入服务加纯函数 splitMaterialCosts：采购成本 = 总成本 − 基线加工费（不含上调），四种口径
  split / no-rule / placeholder / none 直接用核心包 resolveBaseFee + splitTotalCost，取不到清单按 no-rule
- 规则清单与登记见过的代码经 materialFees.ts 的适配函数接入（占位实现：取清单回 null、登记不做；
  换上规则库模块的实现后同一签名直接生效），两个导入入口（CLI 与 Worker）都接上
- upsert 的列与单测随改动更新（暂存归一化载荷多出这几项）

* 物料上的成本字段、迁移与存量回填

- Materials 集合加成本与加工一页：processCategory（select 七档）、packageFamily、processingFeeCode{raw,key}（group）、
  libraryTotalCost、purchaseCost、costBasis（select 四种拆分口径）；后台叫法补日法德韩，payload-types 手工同步
- 迁移 20261219_010100_material_cost_fields：两个枚举类型加七列，可空无默认无索引；只加结构、不回填
  （回填要用核心包的归一函数，迁移一经发布不随应用代码演进）
- 回填服务 backfillMaterialCosts：分批（每轮 500 行、至多 40 轮）扫 cost_basis 为空的物料，从
  material_parameters.extra_parameters 的三格算出各项与拆分口径写回；没有三格的行记成 none、不反复扫；
  会话级咨询锁另取类号 1094864722；JSON 走绑定参数（格子文字是工作簿来的任意内容，不能拼进 SQL）
- 两个调用处：Worker 启动 45 秒后一轮（扫完就停，失败只记日志）与 pnpm materials:backfill-costs 手工补跑
- 适配函数的 client 是 pg 的 query 形状（与规则库模块的实现同一签名），导入与回填传自己的连接，
  不再为取清单初始化 Payload

* 物料上留痕总成本拆分用的规则清单版本与基线

物料上只存采购成本与拆分口径，用的是哪一版规则清单、按哪条基线拆的都没有记录，
事后无法复算某只料的采购成本怎么来的。

物料加三列（迁移仍是升级前的 20261219_010100，还没有在任何库上执行过，直接加列；down 照旧能回退）：
cost_rule_version 记拆分用的是哪一版规则清单（口径为 split / no-rule 的行才有值——这两档真的用过清单，
none / placeholder 不记），拆分成功的行另记 cost_split_rule_id 与 cost_split_fee（按哪条基线、
基线加工费多少拆的）。选两列平铺不塞一个 JSON：物料表全是平铺列（group 字段也拍平存两列），
金额是 numeric 才能直接对着 SQL 比与算，形状由核心包的基线定死、没有要扩展的字段。

splitMaterialCosts 逐行填三项；导入 upsert 随覆盖写三列（每行 21 个绑定值）；
导入任务的统计里记这次用的清单版本（feeListVersion，CLI 与 Worker 都记）。
后台「成本与加工」页签补三个字段的叫法（英、日、法、德、韩）；payload-types 手工对齐。
迁移注释里「六列」与实际列数对不上的老问题一并改掉。

用例：upsert 按位置断言三列新值（每行 21 个绑定值）；拆分四种口径下留痕的取值
（split 记版本与基线、no-rule 只记版本、none / placeholder 不记、没有清单时版本留空）；
集成用例核对导入后三列在还没有规则库时为空。

* 新增加工费规则库的模块、版本化集合与两个权限点

- modules/processingFee：版本化集合（processing-fee-lists：draft/active/archived、基线与可制造性检查项整份存、
  统一上调、createdFrom 回溯；processing-fee-code-maps：工作簿加工费用代码的人工映射），create/update/delete
  一律只由服务写入、读按权限点；纯函数（feeModel：文档解析、人工映射优先的取费、发布门槛、登记的幂等计划、
  草稿校验）与连库服务（getActiveFeeList、createDraftFrom、publishFeeList、applyUniformUplift、
  replaceDraftContent、registerKnownFeeCodes、setFeeCodeMap、assessBomDfm、seedGeneratedLibrary）分开。
- 只有一个数据库连接时的两个入口（物料导入用的接缝）：loadPublishedProcessingFeeList /
  registerFeeCodes(client, keys)，幂等、读不到现行版本回 null。
- 权限点 fees.read / fees.manage：目录、内置角色（管理员与工程师全有、审计员只读、普通用户不给）、
  两条手写迁移（结构 010200 在物料成本字段的 010100 之后；权限数据 010300）。
- payload-types.ts 手写补了集合类型、报价单的新字段、Role 的两个枚举值与 BomRowsSelect 缺的 id。
- payload.config、架构守护的模块清单、后台叫法的四语登记。

* seed:demo 加工费规则库的步骤

照别的步骤的写法（step(state, …)）加一步「fees」：库里没有现行版本时，
用模块的 seedGeneratedLibrary 建 generated-1（生成的基线，直接归档）与
generated-1-uplift-0.30（基线 + 每件 0.30 元，发布成现行），版本说明里写明是生成的、
上调的来历；幂等，重跑演示库不重建。步骤编号顺延，物料库之前先建好规则库。

# [2.25.0](https://github.com/liguiqi3/AutoBOM/compare/v2.24.2...v2.25.0) (2026-12-20)


### 缺陷修复

* 开放接口「物料使用记录」的摘要与说明去掉内部的节号，两套 SDK 的注释把可用版本写成 v2.25.0

摘要与说明随 /api/v1/openapi.json 公开，不该带内部的验收清单节号；接口文档页里同一处一并改掉。两套 SDK（Node 与 Python）这一组方法的注释原先写的是 v2.23.0+，物料复用率实际从 v2.25.0 起提供。

* 物料复用的读侧走同一道权限与数据范围

物料列表页在页面开头补上「物料：查看」的判断：没有这一权限点的账号带不带
`?sort=reuse` 都得到同一个拒绝面板，不再出现「普通列表看不了、按复用排序却能
翻出全库物料」的绕过；按复用次数排序之后的物料回查也去掉 overrideAccess，与
普通路径走同一道集合访问控制。

使用记录（复用次数、使用日志、项目列表、复用统计）的读侧服务改用与两个使用
集合的 read 策略同一个判定（平台层的 scopeConstraint）：全局范围的账号看全部，
客户范围受限的账号只看得到自己客户名下的使用，判定为拒绝时按空数据处理；
物料列表的行仍是全局主数据（与普通路径一致），收窄的只是排序与「复用次数」
这类从使用表聚合出来的数。开放接口的物料使用记录同样按调用人（API 密钥绑定
账号，密钥另带客户范围时取交集）收窄。BOM 级复用率维持按 BOM 本身的访问控制，
理由与口径写在 services/usage.ts 的文件头。

页面拒绝面板的两个词条（六种语言）随本笔新增；详情页的「还有 {n} 份」改走
countText；复用排序的总数查询不再白连复用子查询。

用例：单元用例补范围判定的三种结果；集成用例补「客户范围受限的账号只看得到
自己客户的使用数据」「own 范围得到空数据」，并把幂等用例的断言收窄到自建的
物料与行（并行用例不再互相误伤）；端到端用例补「没有物料查看权限的账号两种
排序都是同一个拒绝面板」「受限账号的复用次数只数自己客户名下的 BOM」。

* 物料复用率合入之后的收尾：迁移索引拆成两个条目、补三条单数词条、规模数字对齐仓库现数

- 迁移索引里「物料编号换号」与「物料使用现状与日志」两个条目在合并时被并进了同一个对象（后一组覆盖前一组，类型检查报重名），拆成两个；物料使用现状的迁移改名为 20261220_010000（原先与换号那一条同前缀），数据模型文档与集合注释里的引用跟着改。
- 物料详情「项目列表」里的「还有 n 份」走带数量的取词，英文、法文、德文各补一条数量为 1 时的单数词条（法文、德文的原词条是复数写法）。
- 使用日志集合的「物料」字段去掉 required：写入走服务里的 SQL，required 不参与校验，只会让「按配置推送」把列建成不可空，而这一列必须可空（物料硬删之后日志保留）。
- 集成用例里带会话 Cookie 直接调路由处理函数的请求补上 Sec-Fetch-Site：配了对外地址之后，没有来源头的 Cookie 请求不算已登录（持续集成里会 401）；演示数据那条用例的全库条数改成只断言「不少于自己的那一行」，库里别的演示客户名下有现状时不再误报。
- 文档站的规模数字按仓库现数重数：业务集合 62、路由处理文件 162、迁移 56、界面词典 3,717 个键、单元与回归 172 / 集成 89 / 端到端 63 个用例文件。

* 物料列表带关键字按复用次数排序时查不到物料；同步写库与行删除清理补上事务；统计接口对格式不对的客户回零统计

- 物料检索列表「按复用次数排序」时，只要带了关键字或筛选条件，查询就引用了一个不存在的列（原厂料号在表里的列名是 manufacturer_p_n），页面又把它当成空列表显示：改成正确的列名，并补集成用例在真实数据库上逐项核关键字与四项筛选、排序、分页与客户范围。
- 同步一轮里「改现状」与「写使用日志」放进同一个事务：进程恰好在两步之间被杀时，不再留下「现状变了、日志缺了」——缺的日志下一轮不会补，复用率会一直偏低。
- 行删除时清理使用现状的钩子跟着删除的事务走：删除回滚时现状与日志一起回滚，不再留下指向还在的行的 remove 日志。取请求事务所在连接的写法收进 lib/db/transactionClientOf，事务级咨询锁同用它。
- 复用统计接口的 customerId 格式不对（不是 UUID）时回零统计，与转化统计的接口一致，不再回 500；接口文档（中英）补一句。
- 帮助中心六份指南与文档站两页：把「撤销确认之后立刻不算」改成与实现一致的说法（同样最多等一分钟）。
- 集成用例补：删除钩子随事务回滚与提交、已有一轮在跑时后到的跳过、同一个水位存储下的增量窗口、客户范围受限的账号筛范围外客户数不出东西。

* 物料使用表的物料外键与删除口径对齐

迁移 20261219_010000_material_usage 里两张新表的 material_id 都是 NOT NULL，
外键却写 ON DELETE SET NULL——这个动作永远执行不了，物料真删时会以数据库错误
收场（不是读得懂的拒绝）。按「使用记录只追加、物料删了日志也留着」的口径改：

- material_usage_events.material_id 改为可空，外键保持 ON DELETE SET NULL：
  物料硬删后日志保留，material 置空；
- material_usages.material_id 保持不可空，外键改 ON DELETE RESTRICT：现状是
  推导出来的实时数据，删除有现状的物料先被集合的 requireNoDependents 守卫
  拦下并给出可读的原因，RESTRICT 只是数据库层面的最后一道。

迁移尚未在任何库上执行过，直接改正这一条；down 照旧逐项反序回退，不需要重出。
集合配置上的注释同步写明口径（写入侧 material 仍必填，只有服务写库）。

* 物料使用记录指向 BOM 与 BOM 行的外键改成级联删除；物料列表的查询出错时写日志

- 物料使用记录对 BOM 文件、BOM 行的两个外键由「置空」改成「级联删除」：这两列不许为空，置空的外键在按 SQL 直接删除 BOM 行时会违反非空约束；经集合删除时行钩子照旧先记下移除事件
- 物料列表按复用次数排序的两个查询出错时写日志（原先被静默吞掉，页面只显示空列表）
- 端到端用例的物料编码改成带前缀的写法（关键字搜得到），英文表头逐个看；集成用例补一条按 SQL 删除 BOM 行时使用记录跟着删的断言

* 物料详情「复用」块在手机宽度下日期与时间各占一行，不再从数字中间断开

- 指标卡的数字字号大，手机宽度下一张卡放不下「日期 时间」整串，通用的「数字太长就任意处断开」把它断成「11/25/202」+「6,」；改成日期一行、时间一行、各自不断开，字号收到 16px
- 这一块的两处行内样式换成全局样式表里的类（面板标题下的说明、指标卡的默认间距）
- 端到端用例补一条：390 宽度下两个日期时间各占两行、都在卡片里

* 修好客户范围受限账号的物料使用明细查询

使用明细的两条 SQL 里，客户范围条件占用了 $2 之后，LIMIT 与 OFFSET 仍写死成
$2 / $3：PostgreSQL 对同一个占位符推断出冲突的类型，查询必然失败——工作台与
开放接口的物料使用明细都返回 500，物料详情页的项目列表静默变空。改为先拼好
条件与参数数组，再按数组长度追加分页占位符；同文件其余带可选条件的查询也逐个
核对过，分页序号没有别的写死问题。

单元用例换成记录调用的替身连接池，断言每条 SQL 的占位符编号从 1 起连续、最大
编号与参数个数一致，全局范围与客户范围受限两种入参都覆盖。顺带修正集成与端到端
用例里两处类型错误（统计调用漏传调用人、受限账号的可用客户清单类型不匹配），
类型检查恢复通过。



### 新功能

* 物料复用的定时同步——按复核结论推导使用现状与日志

Worker 每分钟一轮（首轮等于全量回填），管理员也可以在 POST /api/admin/materials/usage/sync
手动触发一轮（data.maintain，与定时轮同一把数据库级的咨询锁，并发时后到的直接跳过）。
口径：一行的当前结论（bom-row-reviews 按 created_at 最新的一条）确认了物料
（selectedMaterial 非空、行处于已确认）才算「这份 BOM 用了这只料」；撤销是追加「重新打开」，
之后这一行不再算用过——不改复核模块（那是经过并发与锁验证的代码），只按它的结论推导。
水位存 Redis（丢了只影响下一轮的来源标签，比对照旧幂等）。

- 比对之后增 / 删并写日志：换绑料删旧建新、数量或项目变了只刷新现状（再跑一遍不发一条写语句）
- 行删除的兜底钩子（bom-rows 的 beforeDelete）：正常路径被复核守卫挡住，真删到了就清掉现状并记
  cleanup 的 remove，不让统计数到一个不存在的行

* 物料复用的接口与开放接口——使用记录、复用统计、BOM 复用率经 /api/v1 开放

四个工作台接口：GET /api/materials/{id}/usage（materials.read，使用汇总与分页日志）、
GET /api/materials/usage-stats（materials.read，复用最多的物料、只用过一次的只数、按客户的
复用率，customerId 按企业 / 团队筛）、GET /api/bom/{id}/reuse（bom.read，一份 BOM 的复用率：
用到「首次导入之前别的项目已经用过」的物料的行数 ÷ 已确认物料的行数）、
POST /api/admin/materials/usage/sync（data.maintain，管理员手动触发一轮同步，已在同步那一笔）。
统计按需 SQL 聚合（索引建在 material、customer、bom_file 上），不在物料上放冗余计数字段。

开放接口 GET /api/v1/materials/{id}/usage（作用域 materials:read）：OpenAPI 规范 34 个操作、
ENDPOINT_SPECIFIC 与用量登记表同步，两套 SDK 各多一个 getMaterialUsage / get_material_usage
（SDK 离线单测补请求形状的用例），文档站开放 API 页中英两份同步（接口一览与「物料」一节）。
报错文案六语进 apiMessages 与 apiMessagesFour（权限点拒绝的按权限点叫法自动生成）。

* 物料复用的两个集合、迁移与删除守卫

物料使用现状（material-usages，(物料, BOM 行) 唯一）与只追加的使用日志（material-usage-events，
add / remove，含来源与发生时间），清单第 196 节需求 R3 的数据底座。写入经物料模块的同步服务
（下一笔），REST 与后台只读；现状的复合唯一索引与「物料、变动、发生时间」组合索引照按配置推送
生成出来的样子手写迁移（一次性 _push 库逐项比对，无存量数据要回填）。

- 物料仍被使用现状引用时拒绝删除（requireNoDependents 加一条，使用日志是历史、不挡删除）

* 物料复用的演示数据——usage:mock 与 seed:demo 末尾的补数

对演示库（编号 DEMO- 前缀的虚构客户与示例 BOM）当前用到的每一只料，造几条虚构的「别的项目
里的复用」日志（source = mock）：项目名用「示例-智能温控器」这类编造名称、客户取演示库里的
虚构客户、时间散布在最近两年内、数量按位号数。mock 只写使用日志——复用次数与项目数这些统计
口径数的是现状，mock 不掺进去；复用率的「首次导入之前别的项目已经用过」按日志的历史判断，
演示库靠它让复用率看得见。

- 可重复运行：按 (material, bomFile, bomRow, source) 去重，已有的不重复写
- 全部由记录 ID 的散列确定性推导：同样的数据再跑一遍，时刻与项目名完全一致
- 真实库上跑它一个事件也不会写（客户范围按 DEMO- 前缀圈定）

* 物料复用上工作台——详情页的「复用」块、列表的复用次数、治理页的「复用率」页签、BOM 的复用率

- 物料详情页多一块「复用」：份数、项目数、第一次 / 最后一次使用与项目列表
  （项目名、客户、份数、时间，每组带通到 BOM 详情的链接，数据多时翻页）；没有使用数据时给空状态
- 物料检索列表多「复用次数」一列，表头一点按它倒序（SQL 排好序号再按 ID 取回，其余筛选照常用）
- 物料治理页多一个「复用率」页签：复用最多的 20 只、只用过一次的只数、按客户的复用率表
- BOM 详情的指标条多「复用率」一项：服务端算好数字传下去，没有已确认物料的行时不显示
- 新文字六语进词典（26 个键），后台集合与字段的叫法补日 / 法 / 德 / 韩；
  新接了列宽拖拽的 3 张表，表拖拽守护的张数 93 → 96

## [2.24.2](https://github.com/liguiqi3/AutoBOM/compare/v2.24.1...v2.24.2) (2026-12-20)


### 缺陷修复

* 官网在文字更宽的系统字体下不再出横向滚动，页头按实际放不放得下分三档

云端检查的 Linux 机器上没有 Segoe UI 与苹方，文字落到 DejaVu Sans 一类更宽的字体上
（拉丁文字宽一到三成）：德文、法文的页面在手机宽度下伸出屏幕（首页德文 360px 溢出 25 像素），
页头在 981–1279 像素整行伸出屏幕。

- 标题里的词放不下时任意处断开，正文里的长词放不下时断开
- 网格与弹性行里的文字块最小宽度不取内容（minmax(0, 1fr)、min-width: 0）
- 官网的按钮标签可以折行；产品页的小节标题行可以折行
- 新组件 SiteHeaderFit 量页头这一行在每一档下需要的宽度，分 full / nolabel / compact
  写在 .site-header 的 data-fit 上（980 像素以下 auto）；页头里的东西换了宽度时重量；
  没有脚本时账号区在页头的高度里自己折行

## [2.24.1](https://github.com/liguiqi3/AutoBOM/compare/v2.24.0...v2.24.1) (2026-12-19)


### 缺陷修复

* 侧栏底栏的主题按钮独占一行，底栏钉在侧栏底部

工作台侧栏底栏的主题按钮带着当前档位的文字之后，与版本号同一行放不下：中文刚好够，英、日、法、德文里按钮的右边被侧栏的边裁掉。现在它独占底栏的一行（文字比一行还长时在按钮里折行），版本号与窄屏下的登出在第一行。

底栏原先跟着导航一起滚出首屏（管理员账号的导航在 900px 高的窗口里就超出首屏），现在钉在侧栏底部，只有导航自己滚动，主题按钮不用滚动就看得见；侧栏收起成只留图标的一条时底栏照旧竖排。

开发者指南「主题三选一」那一条跟着改（中英）。

# [2.24.0](https://github.com/liguiqi3/AutoBOM/compare/v2.23.1...v2.24.0) (2026-12-19)


### 缺陷修复

* 官网页头的主题按钮不再把页面撑出横向滚动，并与并排的控件同高

主题按钮多了外层之后，官网 640px 以下收起它的那条规则落空：带着「自动（跟随系统）」文字的按钮留在页头上，手机宽度下六种语言都出横向滚动——改收外层。官网页头与登录页的主题按钮去掉胶囊尺寸之后落回了全局规则的 32px / 14px，比并排的语言切换器、账号按钮高出一截——全局规则改成与工作台侧栏底栏相同的 28px / 12.5px。主题按钮上的文字在法文、德文里两百多像素，中等宽度下页头放不下（六种语言 × 二十四档宽度逐个量过：法文到 1200px、德文到 1150px）——1280px 以下只留图标。另把首页数字带在 360px 德文下溢出的 5 像素修掉（长词按音节断开），「前端」一页说准工作台的主题按钮在侧栏底栏。



### 新功能

* 官网的圆角与边框对齐工作台的设计变量

维护人 2026-12-19：官网与工作台的边框、圆角要一致，以工作台为准。官网的两个圆角令牌改成与工作台同值（卡面 10 像素、小件 6 像素），样式里写死的十七处圆角换成这两个令牌；卡面与边线直接取工作台的 --panel 与 --line；官网的按钮从胶囊改成工作台的小圆角带边框（默认 36 像素高、大号 42 像素）。标签、状态点、章节导航的胶囊形状是另一种用法，保持不变。

* 官网与登录页的页头右上角对齐工作台控件

验收清单第 195 节：官网、登录页、工作台三处页头的右上角是同一组组件、同一套外观，
圆角、边框、间距只用工作台的设计变量，不再套官网正文的胶囊（维护人截图注：深色模式下
多语言控件的背景色适配差异随胶囊覆盖一起去掉）。
- 官网页头逐项对齐工作台：语言（同一个 LanguageSwitcher）、主题（ThemeToggle 用法不变）、
  通知铃铛（登录后显示，与工作台同一个组件、同一个未读数口径 countUnreadNotifications）、
  账号——已登录时显示 UserChip（新抽的「头像 + 账号」组件，工作台的 UserMenu 也用它，
  官网把它链到工作台），未登录时的登录 / 注册按钮按工作台按钮收敛（--radius-sm、--line、
  28px 高、12.5px 字号）；窄屏 details 菜单里账号入口与主题一起收进菜单。
- 登录页 .auth-tools：去掉胶囊覆盖，语言与主题就是工作台默认的样子。
- 汉堡菜单按钮、弹出面板、菜单项改用工作台变量（--radius-sm / --radius / --line / --panel）；
  导航链接（产品 / 解决方案 / 文档 / GitHub）的样式不动。
- 端到端：新增共用辅助 tests/helpers/languageSwitcher.ts（打开下拉、选语言），
  frontend / i18n-six / rule-center 三个文件改用它（原生 select 的断言全部退场）；
  新增一条页头一致的端到端——官网与工作台两处页头的语言、主题、铃铛控件量 computed style
  比圆角与高度。按本轮约定端到端写好未跑（不许开浏览器），等主流程统一跑。
- englishChrome 的排除清单按自绘后的结构更新注释。

* 页头的语言切换器改成自绘的下拉列表

原生 <select> 套圆角时会露出自带边框的小台阶，弹出的选项列表也吃不到主题配色（验收清单第 195 节）。
换成触发按钮 + listbox 的自绘列表：↑ / ↓ / Home / End 移动高亮、回车与空格选中、Esc 收起并把焦点还给
触发按钮、点外面或 Tab 离开时收起，打开时高亮落在当前语言那一项；键位 → 动作的口径抽成纯函数
（languageSwitcherKeys.ts）并单测，另给组件源码的几条硬契约写守护断言（两个 cookie 都写、
aria-expanded 跟着展开状态走、不再渲染原生 select）。
契约不变：导出名与 locales 参数照旧；选中后仍写 autobom-locale 与 payload-lng 两个 cookie（同一个值）
并 router.refresh()；六种语言各用自己的名字。
无障碍标签改走词典（lang.switcherLabel，六种语言一起加），组件加进 wiredText 的清单。
样式仍在全局样式表的 .lang-switch 区块：菜单用主题变量、贴着按钮下出、宽度按内容、过高时滚动，
≤560px 参照通知面板的写法通栏贴页头；.lang-switch select 的旧规则删掉，全局 option 与
color-scheme 的规则不动（表单与筛选里的原生下拉还要用）。

* 主题三选一（浅色 / 自动 / 深色）

清单第 195 节、需求 R6 的前一半：参照 v2ex 把二态的主题切换改成三选一的菜单。

- 取值扩成 light | dark | auto，存储键不变（autobom-theme）：没有存储值就是
  auto（跟随系统，与旧的「没选过按 prefers-color-scheme」一致），旧的 light /
  dark 照旧有效，认不出的值按 auto。<html> 的 data-theme 永远写解析后的
  light / dark，另写 data-theme-preference 保存原始取值。
- 新建共享模块 apps/web/src/lib/theme.ts（纯工具，不引业务模块）：
  readThemePreference / resolveTheme / applyTheme / setThemePreference /
  subscribeTheme（事件名仍是 autobom-theme-change）；auto 时监听
  matchMedia 的 change 实时切换。
- ThemeScript 的内联首屏脚本同步改成同一套口径（保持首屏不闪白，解析与写
  data-theme 同步完成，auto 的系统变化监听在 React 接手前后都生效）。
- ThemeToggle 保持导出名与 <ThemeToggle /> 用法不变，内部改成按钮 + 下出三项
  的菜单：浅色 / 自动（跟随系统）/ 深色，当前项前一个勾；键盘支持上下、
  Home / End、回车、Esc（收起并回到按钮，不外传给侧栏抽屉）、点外面与 Tab
  离开收起；aria-haspopup / aria-expanded / role=menu / menuitemradio +
  aria-checked。面板 portal 到 body、fixed 定位，坐标按按钮现算（左右夹在
  屏幕里、底部放不下翻到上方）：工作台的主题按钮在侧栏底栏，侧栏是滚动容器
  且底栏贴着容器底边，通知面板那套 absolute 定位会被裁掉。
- 跨标签页：storage 事件现在把 data-theme 也同步过去（此前只刷新按钮文案）。
- Payload 后台不强同步：读过 @payloadcms/ui 的 ThemeProvider 源码核实，Cookie
  payload-theme 只认 light / dark（写一年、path=/），auto 在它那里是删掉
  Cookie 回退系统偏好。前台切换时按同样的口径顺手写 / 删这个 Cookie
  （Path=/、Max-Age、SameSite=Lax），下次进后台按它起始。
- 词典六语新增 theme.auto 与 theme.menuLabel（按钮的无障碍名字「主题」）。
- 用例：lib/theme.test.ts（解析真值表、认不出的值、旧值兼容、订阅与跨标签
  页、读源码的守护：六语键、内联脚本的 auto 与系统变化监听、菜单无障碍、
  Cookie 口径）；端到端 tests/e2e/theme.e2e.spec.ts 写出未跑（选深色保持、
  auto 跟随 emulateMedia、浅色不跟随、键盘、双标签页同步）。

验证：pnpm typecheck 通过；vitest（fast 配置）theme.test.ts 12 例与相邻守护
（dictionaryKeys / wiredText / architecture / clientProps / nativeSelectTheme）
共 91 例全绿；改动文件 eslint 干净；反向验证 4 处（resolveTheme 的 auto 恒
解析成 light、认不出的值按 light、内联脚本去掉系统变化监听、菜单项去掉
aria-checked）均红在断言上后还原。未在浏览器里看过实际效果。

## [2.23.1](https://github.com/liguiqi3/AutoBOM/compare/v2.23.0...v2.23.1) (2026-12-19)


### 缺陷修复

* 导入器包对核心包的依赖写进锁文件

v2.23.0 里导入器包的 package.json 新增了对 @autobom/core 的工作区依赖，pnpm-lock.yaml 没有跟着更新：全新克隆与持续集成里 `pnpm install --frozen-lockfile` 会报 ERR_PNPM_OUTDATED_LOCKFILE，镜像构建同样过不去。开发机上依赖目录早就联接好，所以本地的类型检查、用例与构建都没有发现，直到快照推到公开仓库、持续集成在「安装依赖」那一步才失败。

这次只补上锁文件里那一条（`workspace:*`，链接到 `../core`），依赖的版本一个都没变。

验证：`pnpm install --frozen-lockfile --lockfile-only` 由失败变为通过；在一份全新的克隆上 `pnpm install --frozen-lockfile` 装得下来。

# [2.23.0](https://github.com/liguiqi3/AutoBOM/compare/v2.22.1...v2.23.0) (2026-12-19)


### 缺陷修复

* 没有「BOM：导出」权限的账号不再显示「显示内部列」勾选框

清单第 194 节端到端核对时发现：勾选框与导出按钮一样对无「bom.export」权限点的账号也渲染（按钮是既有行为），
只读审计员能勾、点了导出接口才 403。页面把 can(user, 'bom.export') 算好的 canExport 传进 BOM 详情工作台，
勾选框按它条件渲染——与导出接口的 403 同一个口径；导出按钮的可见性不在这一轮改动里。

* 企业单点登录强制验签 ID Token 并按邮箱验证状态把关账号关联

行为变化（配了企业登录的库升级后要注意）：
- ID Token 一律验签（默认 RS256/PS256/ES256，OIDC_ID_TOKEN_ALGS 只能缩小；
  none 与 HS* 一律拒；有 crit 头就拒）。JWKS 从发现文档或 OIDC_JWKS_URI 取，
  按 kid 索引、缓存 15 分钟（尊重 Cache-Control，下限 5 分钟、上限 1 小时），
  遇到不认识的 kid 重取一次；带私有成分的 JWK 不用。
- 拿不到 JWKS、验签不过、声明不对一律不让登录：对外回 503
  「企业登录暂时不可用，请联系管理员」（code=oidc_unavailable）与追踪号，
  原因类别（不含令牌与邮箱）进服务端日志。只配了 OIDC_ISSUER_URL 而 IdP
  没有发现文档、也没配 OIDC_JWKS_URI 的部署会登不上：补配 OIDC_JWKS_URI
  或让发现文档可用即可恢复。
- 发现文档：取 <issuer>/.well-known/openid-configuration（超时 5 秒），
  核对 issuer、进程内缓存 1 小时（clearOidcDiscoveryCache 可清）；
  环境变量显式端点优先；所有端点只允许 https（本机回环的 http 只在
  非生产或用例里、以显式参数放行）。
- 邮箱归属：只有 email_verified=true（或 OIDC_TRUST_EMAIL=true）的邮箱才能
  按邮箱关联已有账号；未验证的邮箱要建号需同时打开 OIDC_AUTO_PROVISION 与
  OIDC_ALLOW_UNVERIFIED_EMAIL_PROVISION。拒绝文案对「有账号但没关联」与
  「没有账号」一致，不透露邮箱有没有注册过。
- userinfo：ID Token 缺 email/email_verified 时用访问令牌补取（超时 5 秒；
  sub 与 ID Token 不一致一律拒）。
- state Cookie 用过即清：回调每条响应都删 Cookie，Path 限定到
  /api/auth/oidc，属性与 payload-token 同一套（HttpOnly、SameSite=Lax、
  生产加 Secure）；进程内再记一层已消费，重放一律拒。
- 令牌端点客户端认证默认 client_secret_basic（HTTP Basic），
  OIDC_TOKEN_AUTH_METHOD=post 换成 client_secret_post。
- 发起与回调两个路由套用认证接口同一套限流（AUTH_RATE_LIMITS 新增
  oidc-login / oidc-callback，各每分钟 60 次，文案六语言）。
- GET /api/auth/oidc/status 新增 ready 与 readyReason（not_configured /
  config_invalid / insecure_endpoint / keys_unavailable），不回任何地址与
  密钥；登录页（LoginForm.tsx 本轮未动）以后凭 ready 决定按钮显隐。
- completeOidcLogin 入参整理为 { provider: 'oidc', subject, email,
  emailVerified, name? }；补绑 oidc_subject 时记一条「更新」审计（建号的
  审计由用户集合钩子的「创建」承担）。

* 企业登录回调的三处收尾——签名对了才记已消费、令牌端点加超时、未验证邮箱建号不标已验证

主流程通读协议层加固的代码之后补的三处：

- 回调先核 state Cookie 的签名与 state 参数，都对了才把它记成「已消费」。原先先记后核，伪造的 Cookie 也占已消费的名额（有上限），名单满了会把刚用过的真 state 挤出去。接口限流已经挡住了大规模刷，这一处是再加一道。
- 换令牌的请求加 10 秒超时（发现文档、JWKS、userinfo 都有，只有它没有）。
- 显式打开「未验证的邮箱也允许建号」时：同邮箱已经有账号的不去建（原先会撞唯一约束、按意外错误回 500），回与「邮箱没有通过验证」同一句；建出来的账号不标成「邮箱已验证」，免得别人用这个邮箱走「找回密码」拿到账号。其余失败（账号被停用等）的回调响应也带上清 Cookie 的头。

协议层与路由的单元用例 71 条通过；类型检查 0 错误。

* 深色模式下原生下拉弹出的选项列表看得清

页头语言切换（官网与工作台共用的 LanguageSwitcher）是原生 <select>：深色主题下展开的选项列表由浏览器画成白色弹出面，文字却是继承来的浅色，看不清。两处最小修复，都写在全局样式表 styles.css：

- html[data-theme='light'] / html[data-theme='dark'] 显式声明 color-scheme：弹出的原生控件（下拉列表、滚动条）跟主题走，亮色不再跟随系统设置（系统深色时浏览器会把浅色页面的弹出控件画成深色）；
- option 补上 background 与 color（与 select 同一套主题变量）：部分浏览器不给时弹出列表保持白底。

同一写法对筛选条件、表单里的其它原生下拉一并生效。LanguageSwitcher 不需要改。深色块的 --surface/--text 与工作台 tokens 深色块已有的 color-scheme: dark 核对过，两份 tokens.css 不需要动；官网 tokens 只定 --site-*，公共页面的 --surface/--text 由 site/auth 布局同时引入的 styles.css 提供。

守护用例 nativeSelectTheme.test.ts 盯住：主题对应的 color-scheme 两条规则、option 声明块的背景与文字色、工作台 tokens 深色块的 --surface/--text、官网 tokens 深色块与 site/auth 布局对两份样式表的引入。

* 物料导入的顺序号正则与咨询锁，合并后查出来的四处

合并各路之后在主工作区跑窄验证与迁移演练，查出四处单测替身盖住的问题：

1. 筛顺序号的 SQL 正则写成 `^AB9[0-9]{9}$`，比真实的顺序号少一位，库里一条也对不上：
   起点每次都退回基准，之后导入带字母编号的新物料会与库里已有的顺序号撞上、被打回暂存。
   导入与迁移两处都有。形状收进核心包的 `AB_MATERIAL_CODE_SEQUENTIAL_PATTERN`，
   SQL 里用它的 source；迁移的起点另外把这次换算出来、落进顺序号区间的编号也算作「已有」。
2. 物料库导入的会话级咨询锁把文字键直接当参数传给 `pg_advisory_lock`，数据库只收整数，
   执行时才报 22P02（迁移演练里重跑 seed:demo 时撞到）。Worker 与命令行两个入口改走同一对
   `lockMaterialImport` / `unlockMaterialImport`（类号 + 键的哈希，与 lib/db/advisoryLock 同一写法）。
3. `assignMaterialCodes` 的单测把替身写成了函数本身（真实连接的 query 是方法），主工作区里九条全红；
   真值表「期望物料」的分批用例少了按原物料编码查询的两批。
4. 集成用例 `materialLegacyCode` 断言写死了 `AB90000000000`（迁移之后的库里这个号已被存量物料占用），
   收尾按 `AB90000000%` 前缀清理会连迁移换出来的存量物料一起删：改成带本用例标记的原编号与编号、
   顺序号按「库里已有的最大顺序号的下一个」断言，收尾只按标记与本用例记下的 ID。

补的用例：核心包形状常量；原物料编码解析到物料、对应不止一只、两种写法都试过；
之后再导入一份带新字母编号的文件时新行分到下一个顺序号；两个导入入口里不许再出现单参数的咨询锁。



### 新功能

* 传统 30 列导出的内部列默认隐藏

清单第 194 节（需求 R1 的另一半）：维护人框选的「自用列」（客户名、标准化性能参数、厂商PN列、物料编号、物料名称(第二页)、品牌/规格）在导出的 Excel 里默认写成隐藏列——数据还在文件里，接文件的人可以取消隐藏，再带 outlineLevel 让 Excel 能一键展开；不是删除。

- exportLabels.ts 定义 LEGACY_INTERNAL_COLUMNS（内部列的定义只在这一处）
- 传统 30 列导出默认隐藏这六列；showInternalColumns: true 时不隐藏
- 导出路由的请求体加可选布尔 showInternalColumns（zod 校验，默认 false），导出任务的数据与审计里记下这次的选择
- Worker 把参数传给导出服务；按层导出走同一个任务，同样受它控制

验证：pnpm typecheck 通过；新增路由单元用例（不连库，替身队列）4 条全过。

* 导出面板加「显示内部列」勾选框

清单第 194 节：BOM 详情页的导出面板在导出语言旁边多一个勾选框（默认不勾）。勾上时导出请求带
showInternalColumns: true——传统 30 列的六个内部列照常显示；不勾时请求体不带这个参数，服务端按默认隐藏处理。
整份导出与按层导出（文件生成好后直接下载的那一条路）都用同一个勾选框；文字用词典键 bom.exportShowInternal。

* 导出模板列的「隐藏此列」开关

清单第 194 节：模板的列配置多一个布尔 hidden（zod 校验、TS 类型与集合里存的 sheets JSON 都收）；
引擎写出时按它把列写成 Excel 隐藏列（带 outlineLevel，可一键展开），数据照常写进文件。

- 老模板没写 hidden 时按「数据源是内部的就隐藏」理解（引擎里的默认值，不迁移已存的模板数据）。
  内部数据源的清单 INTERNAL_EXPORT_SOURCES 定义在 exportTemplateSchema.ts——那里零 Node / Payload 依赖，
  浏览器端的设计器也要用它；exportLabels.ts 把它再导出，服务端照常从那里取，定义只有一份
- 三套预置逐个核过：ERP 交付表的物料编号 / 物料名称两列、「标准 30 列 + 交付简表」的客户名 / 物料编号 / 物料名称三列
  是内部数据源，从预置建模板（presetTemplate）时默认 hidden = true；研发候选对比页的编码 / 名称两列
  取的是 candidate.* 数据源，不在内部数据源清单里，不默认隐藏——预置文件里都有注释写明
- 设计器每列多一个「隐藏此列」开关（et.col.hidden，六种语言一起入典）；新增列时按数据源默认勾选，
  换数据源跟着内部数据源的默认走（自己勾过的不动）；导出面板「显示内部列」的 bom.exportShowInternal 同笔入典

* 仍然认原编号的入口与 legacyCode 不出接口

- 真值表「期望物料」先按 materialCode 找，找不到再按 legacyCode（原编号有一对重复时按歧义处理，报错文案不变）；
  人工绑定传 materialCode 时同样认新编号与原编号，对上不止一只时报 422 让调用方改用 materialId
- 价格数据导入按新编号与原编号两种写法找物料，价格条目上的 materialCode 记新的 AB 编号（物料没对上时保留原文）
- 物料检索给有 data.maintain 的账号加 legacyCode 匹配分支，返回精简字段不含原编号；
  开放接口 GET /api/v1/materials 显式 select 对外字段，legacyCode 不出接口

* 示例数据包的物料编号改成 AB + 11 位顺序号

按验收清单第 194 节：示例物料库不再用「RES-0603-1002F」这类旧写法的物料编号，
统一改成 AB + 11 位顺序号（与真实物料库迁移后的编号形状一致），按类别分段、
每段 10000 个号、段内从 1 起连续编号、段与段不重叠：电阻 000001 起、电容 010001 起、
电感（叠层＋功率）020001 起、磁珠 030001 起、分立式 040001 起、集成电路 050001 起、
晶振 060001 起、连接器 070001 起、保险丝 080001 起、开关 090001 起、蜂鸣器 100001 起
（分段表 SAMPLE_CODE_SEGMENTS 与取码函数 sampleCode 在 fiction.ts，注释里写明）。

制造商 PN 的命名不动（NVR-、KPC- 这些是制造商的料号）；示例 BOM 的料号列与客户料号
两套编号本来就不含物料编码，也不动。findCapacitor 原来用 code 尾段认电压，改成按描述
（含容量与电压）加封装取料；自检与预期结果不依赖编号形状，不用改。

用例新增一条：编号都匹配 ^AB\d{11}$、每只落在所属类别的段里、段内从 1 起连续、
11 段都有物料在用、工作簿物料行与目录一致。

* 物料编码的 AB 格式规则与导入器换码

- @autobom/core 新增 materials/codes：abMaterialCodeOf（纯数字补零到 11 位、已是 AB 编号原样大写、其余返回 null）、
  sequentialAbMaterialCode（AB9 顺序号）、isAbMaterialCode 与 AB_MATERIAL_CODE_PATTERN，从包入口导出；
  注释写清「恰好 11 位、以 9 开头的纯数字原编号与顺序号区间重合」，由调用方写入前核对唯一性兜底
- 导入器包 normalize 把工作簿的物料编号换成 AB 编号，原文留在新的 normalized.sourceMaterialCode，
  dedupeKey 仍按原文，「缺少物料编码」的校验口径不变；package.json 声明对 @autobom/core 的 workspace 依赖
- 两包的单元用例覆盖补零、超长、大小写、空白、带字母、顺序号形状与映射唯一性

* 物料编码的存量数据修正迁移

- materials 加 legacy_code 列与索引，并把存量修正：material_code 已是 AB 编号的行不动；纯数字按规则补零；
  其它形状按 library_order（空值在后）、id 分配 AB9 顺序号（起点取库里最大 AB9 的下一个），原编号全部写进 legacy_code
- 修正后如有两行落到同一个 material_code（唯一约束），打印全部撞号的行并让迁移失败（整体回滚，不留半截状态）；
  down 把 legacy_code 非空行的 material_code 改回原编号再删列（还原时若原编号重复，唯一约束会让 down 失败，留给人工）
- 规则算法是 @autobom/core 的冻结副本（迁移一经发布不随应用代码演进，与 material_parameter_package_key 同一做法）

* 物料库快速导入换 AB 编号并写 legacy_code

- 工作簿原编号留在 legacy_code（原文本身是 AB 编号时写 null，upsert 用 coalesce 保住库里已有的原编号），
  material_code 按规则换出；带字母等规则给不出的行在事务内分配 AB9 顺序号，起点取库里最大 AB9 的下一个，
  重复导入按 legacy_code 认领既有顺序号（幂等，不产生新行）
- 写入前核对 material_code 唯一性：同一文件里两条原编号换出同一个 AB 编号（只差前导零）、或库里已有行
  与本行不是同一只物料（含顺序号撞上 9 开头原编号的情形）时，行进暂存并写明原因，不悄悄覆盖
- 整个导入取会话级咨询锁（与价格数据导入同一做法），CLI 与 Web Worker 同一把
- 暂存的原始与归一化载荷保留原编号；单元用例覆盖顺序号起点、认领、两种撞号与幂等

* materials 集合的 legacyCode 字段与字段级读取权限

- materials 加 legacyCode（varchar 语义的 text，带索引不设唯一——真实库里有一对重复原编号），
  叫法「原物料编码 / Legacy material code」，日、法、德、韩四种后台叫法一起补
- 字段级读取权限只给 data.maintain：原编号属于特定企业的编号体系，materialCode（AB 编号）才是对外编码
- materialCode 字段注释写清是 AB 编号；payload-types 重新生成

* seed:demo 导入示例包之前先给已载入的示例物料换号

示例数据包的物料编号在第 194 节换成了 AB + 11 位分段顺序号。已经载入过旧示例包的库（线上的演示库就是）升级时，旧的示例编号由迁移按规则换成另一组 AB 编号，与示例包现在的编号不一样；这时重跑 seed:demo，导入会按新编号把同一只料再建一遍。

做法：seed:demo 在物料库导入之前先按制造商料号把库里的行与示例包里的行对上，把库里的编号换成示例包现在的编号。只给 seed:demo 载入示例包时用——真实的物料库里同一个料号有多行是常见的，所以两边的料号都必须唯一才换；示例包的编号已经被别的行占用的也不换。全部在一个事务里，逐行带着「编号还是读到的那个」的条件去改，中途对不上就整份回滚；全新库上这一步什么都不改。

判定是纯函数（lib/samples/sampleCodeRealign.ts）：六条单元用例；读写库的那一段在 scripts/lib/sampleCodeRealign.ts，集成用例两条（在开发库的一次性副本上跑过）。反向验证四处都红在断言上：不看编号是否被占用（2 条红）、库里同料号多行也换（1 条红）、编号相同也换（1 条红）、换号不写库（2 条红，集成）。

## [2.22.1](https://github.com/liguiqi3/AutoBOM/compare/v2.22.0...v2.22.1) (2026-12-18)


### 缺陷修复

* 换版对比页在没有层的 BOM 上不再出「贴装层」一条

v2.22.0 给换版对比页（对比记录的整页用的是同一个组件）加的「贴装层」应当在两版里有行写了层时才出现。判断写成了「有没有可点的层」，而「未标层」也算一个，所以两版的行都没有层时它照样出现，只有「全部」与「未标层」两个相同的数。

改成两版里一行层都没有时整条不出（与 BOM 详情页同一口径）。这一处是发布之后重截 README 的截图时看图看出来的：示例数据包的 BOM 没有「层」一栏，换版对比与对比记录两张截图里却多了这一条。

端到端用例 `bomCompare` 多一条断言（两版的行都没有层时这一条的个数是 0）；对着修复之前的构建跑，这一条变红（期望 0、实际 1）。

# [2.22.0](https://github.com/liguiqi3/AutoBOM/compare/v2.21.0...v2.22.0) (2026-12-18)


### 缺陷修复

* 导出任务把行与候选读全——超过 2000 条的部分原先不进导出文件

导出 Worker 原先只读一次匹配运行的前 2000 行与前 2000 个候选，大 BOM 多出来的行与候选不进转化结果文件，
页面上也没有任何提示。

- 行、候选与人工结论都改成每页 500 条分页读全，不再设「只读前 2000 条」的上限。
- 翻页的排序带上唯一的键，并且写成数组（行按行号加编号、候选按名次加编号、结论按时间加编号）：
  只按会重复的值排序时各页之间先后没有保证，翻页会漏行或重行；Local API 的 `sort` 写成 `'rowNo,id'` 这样的
  字符串时整个排序被悄悄丢掉（见上一笔提交）。
- 回归用例在后面的提交里（`tests/int/bomLayers.int.spec.ts`：2,100 行、2,100 个候选的 BOM 整份导出不缺）。

* Local API 的多字段排序写成数组——五处列表按两个字段排序时原先没有生效

Payload 的 Local API 不拆逗号分隔的排序字符串（只有 REST 接口拆）：`sort: '-isDefault,name'` 被当成一个字段名，
整个排序悄悄失效、退回按创建时间倒序，「默认的在最前、其余按名称」并没有保证；只按会重复的值排序时翻页还会丢行或重行。
（2026-12-18 在 2,100 行的 BOM 上量到过：导出任务翻页丢了第 501 行。）

- 五处列表改成数组写法：BOM 上传页的转化方案列表、导出模板、导入配置、转化方案、匹配方案。
- 守护 `lib/localApiSort.test.ts`：扫源码里 `sort: 'a,b'` 这样的字符串写法，出现即失败。
- 集成用例里补一条顺序断言（先建的非默认配置名称排在最前、默认的后建，列表仍是默认的在第一位）。
- 开发约定加一行：Local API 的多字段排序写成数组。



### 新功能

* 核心包把 BOM 行的贴装层文字归成层号，导入器只认本身在说层的表头

平台蓝图阶段 10 的「PCB 贴装层」第一部分：行的层在客户文件里写法五花八门，这里把写法归成「第 N 层」的层号。
层号不落库，页面、导出与开放接口用到时按行上「层」一栏现算；规范写法只有核心包这一处。

- `packages/core` 新增 `layerNumbersOf`：顶面一类（Top、T、Front、顶层、顶面、正面、元件面……）是第 1 层，
  底面一类（Bottom、B、Back、底层、底面、反面、焊接面……）是第 2 层——按贴装面数，不按铜层数；
  直接写了数字的照数字（1、第 3 层、L4、Layer 5，层号最多四位数）；两面都有的行（Both、Top/Bottom、双面）
  同时属于第 1 层与第 2 层；空的、明确写了不贴的（None、不贴、N/A）、写的是封装形式而不是层的（SMD、插件）
  与认不出的写法不是任何一层。不分大小写与全角半角。
- `compareLayerOrder`：按层先后的比较——层号小的在前，没有层的在最后，先后相同由调用方按行号定。
- 导入器：上传前预览给的建议配置里，「层」只认本身在说层或贴装面的表头（层、Layer、Side、贴装面、装配面、面别），
  带「是否 / 正确 / 错误 / 检查 / 确认 / 判断 / 核对 / 备注 / 说明」这类字样的质量说明栏不再被建议成层
  （「器件分层是否正确（……）」这一类）。不带导入配置时认的精确表头补上 PCB层、PCB Layer、层别、层号、
  贴装层、贴装面、装配面、面别、Side。

* 开放接口按贴装层取行——GET /boms/{id} 的行带 layer 与 layerNos，?layer= 按层筛

- `GET /api/v1/boms/{id}` 的每一行多两个字段：`layer`（行上「层」一栏的原文）与 `layerNos`（归出来的层号，
  整数数组、从小到大；没有层是空数组）。
- 查询参数 `layer`：层号（顶面是 1、底面是 2，层号最多四位数）只回这一层的行，`none` 只回没有写层的行；
  `page`、`limit` 与返回的 `pagination` 都按筛出来的行算。给了却认不出（`top`、`0`、小数、空串）回 422。
- 层号是读的时候现算的，数据库不能直接按层筛：按层取行时服务端先把这一份 BOM 每一行的层读出来再筛。
- BOM 模块新增 `services/rowLayers.ts`：贴装层在读取时的用法——地址栏 `layer` 参数的解析、轻量读取的行归出层号、
  按层筛选、按层先后的稳定排序、分组、整份文件各层的行数、层的叫法（文字由调用方按语言取）。
  认层号的规范写法只用核心包的 `layerNumbersOf`；经 `index.ts` 与 `client.ts` 对外导出。它的单元用例随后面的
  BOM 详情那一笔提交（叫法那一条要等界面词典的键）。
- OpenAPI 规范同步（参数、两个新字段的说明、422），规范守护里登记这个操作会回 422；
  契约用例补「行带 layer 与 layerNos、?layer=none / ?layer=1 / 认不出的回 422」；文档站「开放 API」中英。

* BOM 详情按贴装层筛选、分组与按层导出，换版对比页按层看，导出模板多两个数据源

平台蓝图阶段 10 的「PCB 贴装层」第二部分：行上写了层的 BOM，在页面上按层看、按层导出。

- **BOM 详情**：行上有「层」这一栏时，页签下面多出一条「贴装层」——全部、各层与「未标层」各多少行（按整份文件算），
  右边是「按层分组」的开关。点一层只留这一层的行，地址栏带 `layer`，与状态筛选、关键词叠加；打开「按层分组」后
  行按层排（层号小的在前、没有层的在最后），每组前面有一行组头（层与这一组的行数，翻页接着上一页的同一组时写「续」）。
  「标准化」页签的「层」一栏显示归出来的叫法，原文在悬停提示里。层号不落库，筛选与分组在服务端读出每一行的层之后做。
- **按层导出**：工具栏的「导出范围」里选一层再点「生成导出」，只导出这一层的行，生成好后直接下载，文件名带层
  （「-第 1 层」，按导出语言）。它不顶替整份的转化结果：不回写匹配运行的导出统计、不发完成通知、不登记出站事件；
  审计日志里记下导出的是哪一层。导出接口多一个按任务号查状态的读法（页面轮询用，只认任务号里带着自己这份 BOM 的任务）。
- **换版对比页**：按层看（全部、各层、没有层），六个数字跟着层走；「沿用结论」仍是整份的。对比的每一行带两版层号的并集。
- **导出模板**：数据源 38 → 40，多「层号」（一层时是数字，写在几层时连起来）与「层」（「第 N 层」，按导出语言）。
- **界面文字**：界面词典多 16 个键（六种语言）。
- **文档**：文档站「BOM 详情」「BOM 接口」「导入格式」「现状与路线图」「队列」「数据模型」中英；
  帮助中心六份用户指南各加一段（顺手把导出模板的数据源数改成 40）；把开发者三页里过时的规模数字改对
  （前端一页的列宽拖拽张数、端到端用例文件数与界面词典的键数，系统架构目录树里的工作台页面数）。
- **用例**：单元 `rowLayers.test.ts` 7 条（叫法那一条要等这一笔的词典键）；集成 `tests/int/bomLayers.int.spec.ts` 9 条
  （各层行数、筛选、分组与翻页、定位到某一行、按层导出、整份导出、2,100 行的 BOM 全部读出来、开放接口——
  其中「读全」那一条也是前面「导出任务把行与候选读全」那个修复的回归用例）；端到端 `tests/e2e/bomLayers.e2e.spec.ts`
  6 条（生产模式、带 Worker：筛选条、筛选、分组与「续」、真的按层导出并下载、对比页按层看、中文界面）。

# [2.21.0](https://github.com/liguiqi3/AutoBOM/compare/v2.20.1...v2.21.0) (2026-12-18)


### 新功能

* 对比的开放接口——换版对比、沿用结论、对比记录与逐处取舍经 /api/v1 调用

八个操作（七个路由文件）：GET /boms/compare、POST /boms/{id}/carry-over、GET 与 POST /boms/compare/sessions、
GET /boms/compare/sessions/{id}、POST …/decisions、DELETE …/decisions/{decisionId}、POST …/finalize。
对比只读、不建记录，每一行带之后取舍用的 rowKey；沿用结论时顺带建好这一对版本的对比记录（记录建不了不影响
已经沿用好的结论）。读要 boms:read；建记录、沿用结论、取舍、撤销、定稿要新作用域 reviews:write
（对应「BOM：人工确认」权限点，与上传转化用的 boms:write 分开）。

- 作用域在库里是枚举类型：第 54 条迁移给 enum_api_keys_scopes 追加 reviews:write（只追加取值，不改已有的表与
  数据；PostgreSQL 删不掉单个取值，down 是空操作）；签发密钥的两处清单、后台叫法同步
- OpenAPI 规范 25 → 33 个操作；接口名登记进用量表（限流、每日额度、报错格式与其余接口同一套）；两套 SDK
  各多八个方法
- 对比记录的列表可以按哪一对版本筛、每页至多 100 条（超过回 422；页面的列表不变）；编号格式不对的按不存在回 404
- 没有开放的：批量取舍与批量撤销、两个上传的文件、合并结果与对比的 Excel 导出、一份 BOM 的转换前后的对比
- 文档站「开放 API 使用规范」（新增「换版对比与取舍」一节）、「接口总览」「BOM 接口」「后台接口」「集成接口」
  与开发者各页、帮助中心开发者指南、SDK 的 README 同步

清单第 192 节（平台蓝图阶段 10 的第二轮）。

* 换版沿用结论时带上子 BOM 的引用

换版上传时勾了自动沿用、在对比页整批沿用或对变更的行点「保留原始」，被沿用那一行在旧版上引用的
子 BOM 一起带到新版的同一行。带之前逐行重新核对（与手工设置、重新解析带引用是同一道关：子 BOM 存在、
同一个客户、不成环、层数有上限、新版没有冻结 / 已交付 / 已归档），新版这一行上已经设了别的引用时不覆盖；
带不过去的行连同原因逐行列出，结论照常沿用、不算沿用失败。引用跟着结论走：旧版这一行变了、结论不沿用的，引用也不带。

- 复核模块的沿用服务把「旧版的哪一行对应新版的哪一行」交出来（carriedPairs）；串起来的地方在 BOM 模块的
  versionCarry.ts（复核模块不能反过来依赖 BOM 模块）
- 导入 Worker：上传时的自动沿用之后带引用，结果记进导入任务的完成统计，任务详情页的「子 BOM 的引用」
  面板列出（原先只有重新解析才记）
- 对比页沿用之后的提示多一句（带了几行、没带过去的逐行列出行号与原因）；页面用的沿用接口与逐行取舍接口
  的响应多 subBomReferences
- 审计 bom_sub_bom_carry_over 多一个来源 compare；界面词典多 5 个键（六种语言）
- 帮助中心六份用户指南、文档站「BOM 详情」（中英）同步

清单第 192 节。

## [2.20.1](https://github.com/liguiqi3/AutoBOM/compare/v2.20.0...v2.20.1) (2026-12-17)


### 缺陷修复

* 对比页操作列里的按钮不再被格子的宽度上限裁掉

- 换版对比的每一行多了「保留原始 / 确认更改」与撤销之后，操作列比表格格子通用的宽度上限（最宽 280 像素、超出裁掉）宽：排在最后的「复核此行」在英文界面里每一行都整个看不见，中文里 13 行有 9 行看不见
- 并排差异表（三个对比页共用的那一张）的操作列与换版对比逐行视图的「取舍」一列按内容取宽；表格因此比外面宽时横向滚动，并排表的操作列照旧钉在右缘
- 端到端用例多一条：并排视图与逐行视图里每一个操作按钮都落在自己那一格的范围里

清单第 191 节

# [2.20.0](https://github.com/liguiqi3/AutoBOM/compare/v2.19.1...v2.20.0) (2026-12-17)


### 缺陷修复

* 文档站的表格包进横向滚动的容器，宽表不再伸出正文列、盖住右侧目录

桌面上表格原先直接铺开铺满正文列，列多的表（接口参考里 8 列的几张）在 1100 宽的窗口下
伸出正文列 600 多像素，盖住了右侧的目录。现在主题把每张 MDX 表格包进能横向滚动的容器
（表格仍是 table、仍铺满列宽），样式表给没被包住的表兜底：自己变成可滚动的块。

复查：本地重建后逐页量 130 个页面 × 6 个宽度，没有一张表溢出；新加端到端守护对着应用提供的
/docs 逐页量（4 个宽度）。反向验证：把样式表换回修改前，守护报「整页横向滚动了 54 像素」；
只去掉包装容器时样式表的兜底仍挡得住。清单第 191 节。



### 新功能

* 对比结果的保存与逐项取舍——三个对比页的取舍存成对比记录，可撤销、可定稿，侧栏有列表

- 新集合：对比记录 compare-sessions 与只追加的对比取舍 compare-decisions（第 53 条迁移）；后台只读，写入经 bom 模块的 compareSessions 服务
- 看对比不建记录，做第一处取舍时才建（换版对比里的整批沿用也算；两个上传的文件这时才进对象存储）；同一对输入只有一份进行中的；定稿要应定的都定了，定稿后只读，「再记一份」另起一条
- 换版对比多逐处取舍（保留原始 / 确认更改，键盘 y / n）；换版与转换的取舍经复核模块现有的入口写结论，两个上传的文件只记录；逐行点的取舍可以撤销
- 三个对比页上方是状态栏（进行中 / 已定稿、已定 / 应定、「定稿」），底部是取舍记录；地址栏带着记录的编号，刷新之后打开的还是这一条
- 侧栏「工作台」一组多「对比记录」列表（按类型与状态筛，每页 20 条）
- 九个接口在 /api/bom/compare/sessions…；两个文件对比的接口多一个 save 表单字段，合并结果的导出多一种按记录的请求；审计多四个动作
- 界面文字、接口报错与后台叫法六种语言；文档站（中英）、帮助中心六份、README 一行跟着改
- 集成用例 18 条、端到端用例 5 条；列宽拖拽的表 92 → 93 张

## [2.19.1](https://github.com/liguiqi3/AutoBOM/compare/v2.19.0...v2.19.1) (2026-12-16)


### 缺陷修复

* 手机上页头的长页名带省略号收住；对比页选版本的下拉改成短占位，整句说明放在表单底下

重截 README 的截图时在 390 宽下查到两处：
- 英文界面里对比页的页名（BOM version compare）比页头留给它的位置长，被硬切、没有省略号，还贴着语言图标。
  窄屏的页头里给页名加 min-width: 0 与 text-overflow: ellipsis。
- 对比页选版本的两个下拉，占位是一整句话；下拉只有一列宽（手机上更窄），末尾被截成省略号。
  占位改成短的一句（cmp.pickShort，六种语言），原来那句说明挪到表单底下一行（.form-hint 整行放）。

端到端用例加一条（390 宽：页名带省略号、不压到右边那一组；占位放得下、说明一行在）。
反向验证两处都变红（页名那一句 Expected ellipsis / Received clip；占位那一句文字对不上）。

# [2.19.0](https://github.com/liguiqi3/AutoBOM/compare/v2.18.0...v2.19.0) (2026-12-16)


### 新功能

* 手机端适配、侧栏可收成只留图标、BOM 对比的入口与演示案例、官网两个专节

清单第 190 节（维护人 2026-12-16 的五项）。

工作台外壳
- 宽屏（1201 及以上）侧栏可以收成只留图标的一条：选择记在本机浏览器里，首屏之前由一段内联脚本写好，不闪一下
- 1200px 及以下侧栏变成抽屉：页头的菜单按钮打开，换页、按 Esc、点遮罩都关上；关着时不参与键盘焦点
- 手机宽度的页头只留语言、铃铛与账号，登出挪到抽屉的底栏
- 手机宽度下：总览的指标卡一行两张；并排差异表改成两列的格子（列名写在格子上）；BOM 详情页的操作列不再钉在右边；子 BOM 的表单允许折行（原先会把页面撑宽）

BOM 对比
- 侧栏「工作台」一组加「BOM 对比」入口；总览加「BOM 对比（类 Git Diff）」面板，列出现成可对比的版本
- 对比页的起始面板先列同一项目下现成的版本对，点一下就并排看差异，两个下拉跟着选上；也能直接选一份 BOM 打开转换对比
- 「现成可对比的版本」只认项目下的 BOM（没归项目的可能是几块不同的板子），补单元用例

示例数据包
- 新增控制板的第四版（第三版的改版：未变 85、位号移动 1、变更 4、新增 4、删除 4），与第三版归在同一个示例项目下；演示库里预置这一对，总览与对比页一进去就有得看
- 示例清单的 revisionOf 登记改版关系，seed:demo 据此归到同一个项目；生成器与工作簿一起更新，其余四份逐字节不变

官网与文档
- 首屏要点加「类 Git Diff 的 BOM 对比」；首页加「BOM 对比」与「开放 API」两个专节；能力详情加两项，产品页的主推卡片
- 在线演示页加对比的四步
- README 中英：线上试用账号（维护人授权只写在 README 里）、示例包的数字与实测耗时；CODE_OF_CONDUCT 的联系账号
- 文档站中英七个页面、帮助中心六份用户指南跟着改；路线图加阶段 10（对比结果的保存与逐项取舍、开放接口、PCB 贴装层），产品需求差距表加两行

验证：类型检查、lint、单元与回归 159 个文件 1382 条、文档站的类型检查与构建；生产模式下窄验证——新用例 shellResponsive 7 条，对比、示例、表单宽度、官网与六种语言的 56 条；390 宽度的截图走查；反向验证（去掉窄屏抽屉的样式段之后 4 条变红，桌面收起、指标卡与入口三条不受影响）。

# [2.18.0](https://github.com/liguiqi3/AutoBOM/compare/v2.17.0...v2.18.0) (2026-12-16)


### 缺陷修复

* 表单按内容定宽的全站收尾——合并 BOM、四个编辑器、我的正则规则与平板宽度下的筛选不再铺开

清单第 189 节把工作台带表单的 16 个页面逐页量过（1440 与 1024 两个宽度），第 188 节之后还铺开的有几处，都收窄：

- 合并 BOM 的表单改成 form-grid：客户、新版本标识、归属项目各 320px 一列，备注另起一行（原来三个字段各铺到 1150px）
- 四个编辑器里跨满整行的单行输入框（用途说明、文件名模板）与多行文本（匹配方案的优选制造商，原来 992px）封顶 480px；编辑器里选 BOM、选预览数据来源的下拉同样 480px
- 我的正则规则的搜索框 320px（原来 692px）
- 1200px 及以下的筛选条里，只有一个字段时不再占满整条，封顶 480px（批量报价的客户下拉原来铺到 920px）

新增端到端用例 formWidths：十个带表单的页面在 1440 与 1024 各量一遍，看得见的输入框、下拉、多行文本超过 480px 就失败。
反向验证：把样式表里的封顶去掉后，四个编辑器（两个宽度）与 1024 下的报价页共 9 条变红。后台是 Payload 自己的表单，不在其列。



### 新功能

* 三个对比页加格子里的逐字标记、当前行与键盘操作，转换对比的当前行带候选面板

清单第 189 节，接着第 188 节的类 Git Diff 往前推一步：

- 格子里的逐字标记：换了值的格子里，两段文字差得不远时（相同的词不少于较短一段的四成）把变了的那几个词单独标出来，
  左边划掉、右边标绿。核心包新增 textDiff（按词做最长公共子序列：字母数字连成词、汉字每个字一个，不分大小写与空白）；
  三个页面都接上，转换对比页是左边的描述对右边的物料名称、左边的原厂料号对右边的
- 当前行：表格上方有「上一处 / 下一处」与位置，点一行也能选中；当前行画上下两条线并滚到眼前。按行的键记当前行，
  定完一行、服务端重新出数之后行挪动或消失也能落在同一行上
- 键盘：换版对比 ↑↓ 选行、c 沿用此行、Enter 打开复核页；上传文件对比 ↑↓ 选行、1 保留左侧、2 采用右侧，定完走到下一处没定的；
  转换对比 ↑↓ 选行、数字 1–9 确认第几只候选、r 保留原厂、i 忽略、o 撤销、空格勾选，定完走到下一行还没定的
- 转换对比的当前行在窗口底下带一块候选面板（贴底跟着走），列出这一行的全部候选，数字按钮确认第几只，不限于首选；
  并列先挑、替代料先写依据这两道关照常走
- 焦点判断抽到 lib/utils/keyboard.ts，复核台共用：焦点在按钮、勾选框、链接上时空格与回车交给浏览器；
  点过勾选框之后焦点留在它上面，其余按键照常响应（原来点过就全部不响应）

帮助中心六份指南、界面词典六种语言同步。用例：核心包 10 条、焦点判断 3 条、三个页面各 1 条端到端。
反向验证：不画标记、不响应数字键之后，三个页面的用例各红 1 条。

# [2.17.0](https://github.com/liguiqi3/AutoBOM/compare/v2.16.0...v2.17.0) (2026-12-16)


### 缺陷修复

* 表单里的下拉与输入框按内容定宽，不再跟着版面铺满

维护人 2026-12-16 反馈：BOM 转化页（/bom-import）的下拉与输入框很大、整行铺开，应当按内容定宽、彼此协调，
其它页面也要检查一遍。

做法：表单网格（.form-grid）与各编辑器的基本信息栏（.et-basic-grid）从「尽量铺满」改成有上限的几列
（每列 240–320px，靠左排，版面窄时自动减列），同一行里的字段顶对齐，下拉最宽 360px；多行文本占满一行，
操作行贴着同一行输入框的底边；登录、注册这类窄面板里的表单不受影响。BOM 转化页的示例文件下拉按内容定宽
（最宽 360px），「上传前预览解析」那一行与结果消息占满一行、不再铺开。

检查过的页面（1440 与 1024 两档，中文界面）：BOM 转化，转化方案、导入配置、匹配方案、导出模板四个编辑器，
项目与客户，我的正则规则；登录页的表单没有变。只改样式与上传表单里三个容器的摆法，没有接口与数据的变化。

* 两个文件对比的合并结果里，保留下来的被删除行插回原来的位置

原先按「新文件里有的行用新文件的行号、只在旧文件里的行用旧文件的行号」排，两种行号不是同一个坐标系：
旧文件 A B C、新文件 A C 时，保留 B 得到 A C B。这是补用例（反向验证）时抓到的，功能还没有发布过。

改成按邻行定位：排在旧文件里它后面第一行还在新文件里的那一行之前，后面都没有了就排在最后；
同一个位置上（挨着的几行被删除后又都保留下来）按旧文件的行号。

验证：核心包多一条用例（四种情形），核心包与工作簿的用例 18 条通过；逐处改坏的反向验证里
「不排序」与「拿旧行号直接去和新行号比」两处都报了错。



### 新功能

* 统一品牌标记——新画的 SVG 用在侧栏、官网、登录页、后台与浏览器标签页

维护人 2026-12-16：网站的角标与浏览器标签页的图标要重新设计并统一，商务简约，用 SVG 做，进这一版的变更。

新画一幅 SVG（src/app/icon.svg）：蓝到青的渐变圆角方块，三条白色圆头短线加一个圆点，取「把一张 BOM 归成
一份清单」的意思。组件 BrandMark（尺寸可调，同一页里放几份互不干扰）用在侧栏、官网页头、登录页与
Payload 后台，后台原先另画的那一份去掉；浏览器标签页图标（favicon.ico，16 / 32 / 48 三档）与主屏图标
（apple-icon.png，180）由同一幅 SVG 渲染出来，文档站的图标与 Logo 换成同一幅。

位图不是手工画的：apps/web/scripts/brand-icons.mjs 用开发依赖里的 Chromium 把 SVG 渲染成两个位图
（`pnpm --dir apps/web brand:icons`，带 --check 只核对不写），改了 SVG 之后重新生成、一起提交。
只改显示，没有接口与数据的变化。

* BOM 对比做成并排的差异视图，新增转换对比与两个上传文件的对比

维护人 2026-12-16 交代这一版的主要更新点：像 Git Diff 那样把原始 BOM（客户发来的）与转换后的 BOM
（按公司物料库匹配过的）左右并排、逐格高亮，每一颗差异料由人定是保留还是替代；也能上传两个 Excel，
先校验是 BOM 再对比。

换版对比（/bom/compare）多一个默认的「并排」视图：左旧右新，各带行号，换了值的格子左侧偏红、右侧偏绿，
新增行只在右侧（标 +）、删除行只在左侧（标 −）；默认每侧五个字段，勾「全部字段」看七个；「逐行」
「按物料」两个视图照旧；未变化与位号移动的行可以单独点「沿用此行」。

新增转换对比页（/bom/[id]/diff，从 BOM 详情页工具栏进）：左边是客户文件里的原始行，右边是公司物料库里
匹配到的物料。每一行有状态（待定、未匹配、已替代、保留原厂、已忽略、等待匹配），右侧的底色跟着状态走。
待定的行点「采用」确认建议的候选，点「保留原厂」驳回全部候选（转换后的 BOM 沿用客户原来的料号），
点「忽略」把这一行排除在转换之外；可以勾选后批量处理，做错的可以撤销。结论走复核模块现有的接口
（逐行、批量、撤销），与在复核台里做结论是同一件事，页面自己不存数据。默认只看换了料的行，
筛选与翻页走地址栏。

新增「上传两个文件」（对比页顶部切换）：选左右两个 Excel，先校验是不是 BOM（要有位号列，以及描述列或
原厂料号列），再按换版对比的同一套配对算差异；每一处差异由人定「保留左侧」还是「采用右侧」，都定了
之后导出合并后的 BOM（两张表：合并结果、差异明细）。文件只在这一次请求里解析，不保存、不建任务。

接口新增两个方法：`POST /api/bom/compare/files`、`POST /api/bom/compare/files/export`（对比要
「BOM：上传转化」权限点，导出再加「BOM：导出」，每导出一次记一条审计）。领域核心包多一组纯函数
（逐处取舍、合并、转换后的状态），并排差异表是独立的组件 DiffSplitTable，三种对比共用。

没有数据库迁移，没有新的集合、权限点与环境变量。路由处理文件 140 → 142 个，页面 45 → 46 个，
界面词典 3,424 → 3,518 个键（单数形式 60 → 66 条），接口报错的英文表 365 → 372 条固定条目，
审计动作多 1 个，列宽拖拽的表 89 → 92 张；帮助中心六份用户指南各加三段，文档站的中英用户指南与接口页同步。

验证（本机）：类型检查、lint、单元与回归 156 个文件 1,363 条、集成、守护用例都过。生产模式的端到端在
开发库的副本上整套跑过一遍：250 条里 212 条通过、8 条跳过，6 条没过的是要有 pnpm seed:e2e 夹具
（Everfield / Aurora 两个演示客户）或对象存储环境（LOCAL_STORAGE_ROOT）的用例，开发库里没有这些夹具，
与这一版的改动无关；最终代码上的整套验证（空库、带夹具与对象存储）记在发布说明里。

# [2.16.0](https://github.com/liguiqi3/AutoBOM/compare/v2.15.0...v2.16.0) (2026-12-15)


### 新功能

* BOM 换版对比加「按物料」视图，对比结果可以导出 Excel

换版对比原来只按行逐条列差异。这一版把两版的行归到物料上，回答「每种物料前后各用了多少、装在哪些位号上、谁换了料」，并能把对比结果导出成工作簿。

- 对比页多一个「按物料」视图（默认仍是逐行）：物料种数与新增、删掉、用量增减、位号变化、换料的计数，下面每种物料一行（旧版用量、新版用量、增减、位号、换料、新版行号），默认只看有变化的物料，可按物料编码、料号或描述搜索。
- 物料怎么认：行上有人工结论（确认候选、手工绑定）时以结论里选的物料为准；没有结论时取自动匹配选中的候选；都没对上物料时按原厂料号归组。新版有一行没对上物料、但原厂料号在别的行上对上过物料时，并到那个物料上。「全部驳回」的行不算用了物料，也不按料号接续。
- 换料：逐行对比里配成一对的行前后物料不同就记一笔，新物料写着替代了哪个旧物料，按对计。
- 导出 Excel（要「BOM：导出」权限点）：文件在导出队列里由后台任务生成，页面轮询到完成后下载；任务状态只有发起人自己能查。工作簿三张表：差异汇总、物料汇总、逐行差异；表名与表头跟随界面语言。
- 归组的算法放在领域核心包里（纯函数），对比报告多一块物料汇总，接口 GET /api/bom/compare 一并返回。
- 没有数据库迁移，没有新的集合、权限点与环境变量；新增接口 POST /api/bom/compare/export 与 GET /api/bom/compare/export，导出队列多一种任务。
- 开放 API（/api/v1）暂时没有对比接口；子 BOM 不参与物料汇总；对比结果不保存。

验证：单元 16 条（核心包 14、工作簿 2）、集成 4 条、端到端 6 条（含真入队、后台生成、下载后读回工作簿），类型检查、Lint 与守护用例通过；文档站（用户指南与接口页，中英）与帮助中心六份指南同步更新。

# [2.15.0](https://github.com/liguiqi3/AutoBOM/compare/v2.14.1...v2.15.0) (2026-12-15)


### 新功能

* 正式发布之后自动上线（GitHub 发版触发）

公开仓库的 Release 一发布，就由 GitHub Actions 把这一版的镜像构建出来、推到镜像仓库，再经一把只能上线的部署密钥 SSH 到服务器完成备份、切换与健康核对，没通过就回退，最后发 Telegram 通知；也可以在 Actions 页面手动指定一个版本号上线（回退到旧版本也这样做）。

- 工作流 `.github/workflows/deploy-production.yml`（Actions 里叫「上线部署」）分两个作业。「构建并推送镜像」按标签检出代码，构建 linux/amd64 镜像推到 ghcr.io，预发布只到这一步；「上线到服务器」属于 production 环境（要人工确认时在仓库设置里给这个环境配审批人，工作流不用改），只执行一条命令 `deploy --tag <版本号>`，拉镜像用的是这一次运行的临时令牌，经标准输入交给服务器。同一时间只跑一轮，后一轮等前一轮做完。
- `deploy/production/autobom-deploy-entry.sh` 是受限入口：部署公钥在 `authorized_keys` 里带 `command=…,restrict`，拿不到 shell，也不能转发端口；它只认 `deploy --tag vX.Y.Z` 这一种写法，校验凭据的格式后带锁执行上线脚本。
- `deploy/production/deploy.sh` 依次做：核对公开仓库里确有这个版本的 Release（随手打的标签不会上线）→ 取这一版的代码目录 → 拉镜像（凭据只放在临时目录里，拉完即删）→ 备份库与对象存储 → 切换 → 健康核对与冒烟（健康检查、首页、试用账号登录、五个常驻容器）→ 没通过就回退（新版跑过数据库迁移时按备份整份恢复，没有迁移时换回上一版的镜像）→ 记一笔并发 Telegram 通知（成功与失败都发）。
- `deploy/production/install.sh` 与 `README.md`：接入自己服务器的步骤、部署密钥怎么限定、日常怎么查看与操作、演练回退的开关。
- 文档站「提交规范与自动发布」中英各加一节「正式发布之后自动上线」；镜像不带 `deploy/` 目录；Shell 脚本固定用 LF 行尾（`.gitattributes`），在 Windows 上检出来也能直接拷到服务器上用。

服务器的地址与凭据只放在仓库的 Actions 密钥里，工作流、脚本与文档里都不写。

## [2.14.1](https://github.com/liguiqi3/AutoBOM/compare/v2.14.0...v2.14.1) (2026-12-14)


### 缺陷修复

* 回溯实测在机器忙的时候不再误判

保存正则算子前的回溯实测在独立线程里量每条样本的墙钟时间。机器忙的时候线程会被别的进程挤开，
一条瞬间跑完的样本也能量出几十毫秒，被判成「随长度急剧增长」，表达式再简单也保存不了
（持续集成上抓到：p\d+）。现在不低于 4 毫秒的样本再各跑两遍，取三次里最小的一次；真正回溯的
样本每一次都慢，照样拦下。第一遍之前先跑一条不计时，编译不算进第一条样本。重测有总预算
（从开始起 400 毫秒），第一遍跑完已经超出预算的不再重测。

验证：
- 单元用例 12 条全过：线程的源码在当前线程里用假时钟跑——单条样本被挤开一次不再误判、
  每一次都慢的照样拦下、预算生效；常见写法与灾难性回溯的判定不变。
- 反向验证：本机 16 核上起 32 个忙线程，对 p<n>\d+ 各保存 1000 次——旧版误判 12 次
  （都是「急剧增长」），新版 0 次。
- 涉及保存正则的 6 份集成用例 69 条全过；pnpm typecheck、pnpm lint。
- 文档站「正则安全」一页补了度量方式（中英同步）。

* 示例清单里的反斜杠在 Linux 上也当成斜杠

公开仓库在 GitHub 上跑的第一轮云端检查（Linux）里，「导入器夹具回归」有
一条失败：示例 BOM 清单的解析把路径统一成斜杠时，只换当前系统的分隔符
（`value.split(path.sep)`）。清单项如果在 Windows 上写成了反斜杠，在
Windows 上会被换成斜杠，在 Linux 上原样留下——用例喂进去的恰好是一个带
反斜杠的清单项，期望它是斜杠。开发机是 Windows，这条在本地一直是绿的。

改法：清单解析单独走一个换法，不管在哪个系统上都把反斜杠与斜杠当成
斜杠；扫目录得出的相对路径照旧只换本系统的分隔符（不去动 Linux 上
文件名里真的带反斜杠的情形）。应用本身不受影响（清单文件用的是斜杠），
镜像构建与部署冒烟在同一轮云端检查里是通过的。

验证：本机（Windows）`bomSamples` 的 10 条通过、类型检查 0 错误、lint
0 错误；Linux 上的结果以修复之后的云端检查为准。

# 2.14.0 (2026-12-14)


### 新功能

* 真值表的导入认「期望物料」一列，期望物料默认只用于核对

真值表的两处事实（验收清单第 180 节，维护人交给开发按授权来定）：
真值表的导入读不了期望物料，只能在后台逐条手工绑定；绑了期望物料的记录
在匹配时直接按 96 分进候选，它排第一的行上「首选不是期望物料」这条核对
必然通过。

- 导入器：认可以不写的「期望物料」一列（列名「期望物料」或「期望物料编码」），
  归一化数据里多一项 expectedMaterialText，签名不变。
- 换物料（conversion 模块的 resolveTruthExpectedMaterials，从入口导出）：
  物料编码直接换；制造商 PN 只对应一只物料时才算找到，对应多只不算；
  对不上的行只进暂存，原因里写明是找不到还是分不出。命令行、后台导入与
  旧数据迁移共用。
- 后台导入把没写进去的行的原因写进任务统计的 issues（前 50 条，带行号与
  字段），任务详情页的「正式写入统计」里看得到；命令行带出前 10 条。
- 匹配方案的真值期望物料分默认从 96 改成 0：分数是 0 时真值策略不给出
  候选，方案里显式填了大于 0 的分数才采用，采用后的做法不变。已经保存的
  方案里没写这一项的，升级后不再采用期望物料。
- 匹配方案里「真值表历史确认」那一行的提示六种语言重写。没有新增词典键。
- 用例：导入器多 2 条，换物料新文件 8 条，集成新文件 3 条，方案默认值与
  匹配器策略各 1 条改写；仿真的集成用例的夹具显式写分数。反向验证改坏
  12 处、抓到 12 处。
- 文档：文档站中英的「匹配引擎」「导入格式」「匹配接口」「现状与路线图」，
  帮助中心六份用户指南与中英开发者指南。

开发库上重算（22 个客户、61 份 BOM、9,225 行，真值命中且可以核对 1,864 行）：
期望物料参与与不参与两种算法首选不同的行是 0 行；对得上 1,194、类别冲突
78、没有候选 590、首选不是期望物料 1。

# 2.13.0 (2026-12-14)


### 新功能

* 耐压按规范写法比，读得出大写的容值与电感单位

维护人把一直等他定的两件事交给开发按开源标准来定：耐压的单位、规则数据的两处噪声。

- VDC 与 VRRM 当同一个参数，按数值比；VAC 是另一个量。核心包多一处耐压的
  规范写法（voltageKeyOf）与查询用的写法清单（voltageSpellingsOf），参数匹配的
  查询条件、命中的关参与并列判断比规格都按它比。
- 导入器把写了交流的耐压如实归 VAC（原先一律归 VDC），写了 VRRM 的照留，其余
  归 VDC；容值与电感的单位不分大小写（原先只有电压不分）。
- 规则库文件里「电容温度特性标准化」的词表去掉单个字母 B、D、E、F、R；示例
  数据包的生成器带着同一条算子的副本，一起改。已发布的规则版本不跟着变。
- 界面上交流耐压写明 VAC。

12 份历史样本（2,386 行）新旧对照：归一化变了 251 行（单个字母的温度特性
提示没了 195 行，读出原先读不出的容值 24 行、电感 4 行，耐压如实归成 VAC
27 行）；匹配结果变了 66 行，全部来自耐压按规范写法比——13 行原来没有候选、
现在有了，丢了候选 0 行；有首选 1,438 → 1,451，首选来自参数匹配 656 → 678。
只换规则版本那一步匹配结果一行没变。示例数据包四份 318 行的预期与真实结果
0 处对不上。

verify:fixtures 151 个文件 1,320 条通过；反向验证 12 处全部抓到。

# 2.12.0 (2026-12-14)


### 缺陷修复

* 后台 19 张 ab__table 表补上单元格样式

运维台、开放集成台、数据维护台、导入任务详情的表格用的类名 ab__table，从 2026-12-03 运维台上线起就没有对应的样式规则（两份样式表的历史里都没有匹配它的选择器），单元格没有内边距与分隔线，数字与文字挤在一起，表头是浏览器默认的居中粗体。

custom.scss 里把它与基准视图的 ab-table 并成同一份单元格样式：内边距、行间的分隔线、表头左对齐与颜色字重、第一列的文字颜色。ab__table 的字号与「宽跟着内容走」不变，没有并成铺满外层的那一种。

验收清单第 176 节；前后对照图随发版准备的提交一起提交。



### 新功能

* 后台自定义页面的表格也接上列宽拖拽

第 174 节把工作台里的 64 张表接上之后，后台自己写的页面上按源码点数还有 25 张。这一笔接上其中 24 张：运维台 6 张、开放集成台 8 张、基准与规则质量 4 张、数据维护台 3 张、导入任务详情的价目表、正则算子库的测试记录、审计日志的改动对比；运维台「系统诊断」没有表头行，不接，登记在守护的例外里。

后台不加载工作台的样式表（app/styles.css 只由官网、登录与工作台三个布局引入），拖拽要的样式在后台根本不存在。所以把三条样式（表头右缘的热区、悬停与拖动时的竖线、锁定期间不设单元格最大宽度）从 styles.css 挪进组件自己的样式表 ResizableTable.module.css——全仓库第一份组件级的样式表；状态类（is-col-locked、is-resizing）写成 :global(…)，不然 CSS Module 会把类名改掉。

还原记住的列宽时先看表格在自动布局下是不是自己就铺满外层：是就把差的补到最后一列（原先的做法，工作台的表都是这样），本来比外层窄的（后台有几张按内容的宽走）照记住的宽度还原，不撑满。

- 守护 resizableTables.test.ts 的扫描范围扩到 components/admin（全应用 88 个键），多一条核对样式表（热区的宽与组件里的常量一致、定位与光标、:global 的写法、styles.css 里不再有拖拽的规则）。
- 端到端新文件 resizableTableAdmin 4 条：运维台的队列表（样式、拖动、记住、刷新后还原、双击恢复）、基准视图的金样本表、审计日志的改动对比，以及在 6 个后台页面上走一遍结构。
- 文档站中英的「前端约定」「后台定制」「平台总览」「现状与路线图」与帮助中心六份用户指南同步。

界面有变化：后台这几页的表格有了内边距与分隔线、表头右缘可以拖动；前后对照图随发版准备的提交一起提交。9 处做法按判断先做，维护人可以否决（验收清单第 176 节的「取舍」）。没有数据库迁移，没有新的集合、权限点、接口、队列、环境变量与依赖。

# 2.11.0 (2026-12-13)


### 新功能

* 详情页与工作台的表格也接上列宽拖拽（49 张表），收起的列照样能拖

清单第 174 节。维护人在 2026-09-16 要求过「列宽可拖拽」，第 149 节只换了 13 个列表页上的 15 张表；
按源码点数还有 21 个文件上的 52 张没接。

- 包装组件 ResizableTable 可以带上外层原先的样式类、行内样式、测试标记与 aria-busy；
  挂好监听后在容器上打 data-resizable-ready，端到端用例等它出现再拖。
- 规则改了四处（可否决）：样式收起的列（display: none）不算在列里，看得见的照样能拖，
  记住的宽度按看得见的列数各记各的，窗口跨过收起列的那一档时先放回再还原；
  双击恢复时页面写在表头行内样式里的宽度放回原值；锁定期间样式放开单元格的最大宽度（is-col-locked）；
  天生比拖动下限还窄的列（行号、勾选框）照样存得下、读得回。
- 49 张表的外层换成包装：BOM 详情五个页签与生命周期记录、子 BOM、复核台三张、报价单详情与差异对比、
  批量面板、报表六张、物料详情、数据治理、匹配运行详情、BOM 对比与合并、项目详情、导入任务与预览、
  导出模板、导入方案与匹配方案的编辑器、账号安全与 API 用量。
- 没接的四张登记在守护里并写明理由；新守护 resizableTables.test.ts：工作台里每张表都接了，键写死且唯一。
- 端到端新文件 resizableTableDetail 6 条；帮助中心六份用户指南、文档站中英三页同步。

# 2.10.0 (2026-12-13)


### 缺陷修复

* 搜出来的子 BOM 只在搜索结果里时，设置之后的提示写它的版本标识

BOM 详情页「子 BOM」一栏里，搜出来的子 BOM 不在最近上传的 200 份里、也没被这份 BOM 的任何一行引用过时，
设置之后的提示原先写的是那一串编号（提示里的名字只从这一栏的引用清单与下拉的默认选项里找）。
下拉的选项带上版本标识，提示从选中的那一项里取，与行的那一半是同一个做法（清单第 172 节）。

- 端到端（bomSubBom.e2e.spec.ts 第 4 条）：先单独建一份子 BOM，再加 200 份更新的把它挤出「最近上传的 200 份」，
  按名字找到它、设置引用，提示里写的是它的版本标识。头一版走查选的是夹具里现成的子 BOM，它早被第 5 行引用着，
  名字从引用清单里就取得到——把修补拿掉、用例照样通过，是反向验证暴露出来的，改了夹具才真正验到。
- 「原始行」筛选处的一处注释写准确（只认 15 位以内的纯数字）。
- 文档站「BOM 详情」中英：下拉下面的提示只在找不到与超过 50 条时出现，原文写成了一直写着找到了多少条。

验证（本机）：类型检查 0 错误；端到端 bomSubBom.e2e.spec.ts 4 条通过（生产模式，真实 Worker 与对象存储）；
反向验证「把取名字的回退拿掉」一处抓到。详见验收清单第 172 节。



### 新功能

* 「子 BOM」一栏的两个下拉可以按关键字找行与子 BOM

BOM 详情页的「子 BOM」一栏，设置引用要先把行与子 BOM 从下拉里选出来：行只有当前页上的 100 行，
子 BOM 只有同一客户最近上传的 200 份，行数多或 BOM 多的时候要先在别处筛出来才选得到（清单第 172 节）。
现在两个下拉前面各有一个搜索框：输入关键字，行在这份 BOM 的全部行里找，子 BOM 在同一个客户的全部 BOM 里找。

- 服务（modules/bom/services/subBom.ts 的 searchBomSubBomOptions）：行按与详情页「原始行」筛选同一组字段找
  （位号、客户料号、制造商料号、描述，包含即中、不区分大小写），只在这份 BOM 的行里找；纯数字的关键字把行号正好是它的排在最前；
  子 BOM 按版本标识与项目名找，只在同一个客户的 BOM 里、不含自己，最近上传的在前。各最多回 50 条，匹配的总数一起回。
  权限点与设置引用相同（数据：维护），范围外的与不存在的一样回 404。
- 接口：同一路由上加 GET /api/bom/{id}/sub-bom（kind=rows 或 targets，q 是关键字），结果不缓存；没有新增接口报错的文案。
- 页面（BomSubBomBar.tsx）：不输入关键字时与原来一样；输入后停顿 250 毫秒再查，结果换掉下拉里的选项，
  下拉下面写着「查找中」「没有找到」「找到 N 条，只列出前 50 条」；已经引用了子 BOM 的行标出来；
  搜出来的行不在当前页上时，设置之后的提示里行号照旧写得出来；回车不触发「引用」；设置成功之后搜索框清空。
- 按字面找：数据库的「包含」条件里 % 与 _ 原本是通配符、反斜杠会吞掉后一个字符，现在先转义。
  详情页「原始行」的关键字筛选改成同一个写法（行为变化：带 %、_ 或反斜杠的关键字按字面找，结果比原来准）；
  16 位以上的纯数字不再当成行号去查（原先会超出整数列的范围）。
- 界面词典加 7 个键与 1 条单数词条（六种语言一起加），「选一行」的提示去掉了「先用页面的筛选找到它」。
- 用例：单元 4 条、集成新文件 7 条、端到端新加 1 条（当前页之外的行找得到、子 BOM 按名字找、三种提示、英文界面），
  多级 BOM 那一条扩了接口的断言。
- 文档：文档站「BOM 详情」「架构」「现状与路线图」「BOM 接口」「接口总览」中英、帮助中心六份用户指南、蓝图。

实测（本机，5,000 行的 BOM，行上只有文字）：找一次 9 到 18 毫秒（7 次的中位数），
详情页「原始行」按关键字筛一页 100 行是 21 到 32 毫秒。没有数据库迁移，没有新的集合与权限点。

验证（本机）：类型检查 0 错误，lint 0 错误 / 53 警告，verify:fixtures 149 个文件 1,298 条通过；
集成窄范围 7 个文件 51 条、端到端窄范围 1 个文件 4 条通过；反向验证 22 处全部抓到（单元 6、集成 12、端到端 4）。
详见验收清单第 172 节。

# 2.9.0 (2026-12-13)


### 新功能

* 重新解析时带上子 BOM 的引用；后台表单里逐行设置引用的走查

重新解析生成的是另一份 BOM，此前它上面的行没有子 BOM 引用，要逐行重新设置。现在原 BOM 行上的引用带到新的 BOM 的同一行上。

- 服务（modules/bom/services/subBom.ts）：按「工作表 + 行号」配对，两边都恰好一行才配，任一边有两行以上就不猜；带之前逐行再过一遍设置引用时的核对，通过的才写进新的 BOM 的行上；整次沿用一个事务，一开始就取引用图上的事务级咨询锁、握到提交；新行上已有别的引用时不覆盖，已带着同一份引用的算带过来；原 BOM 不动。
- 导入 Worker：重新解析的任务在建好新的 BOM 的行之后沿用，结果写进完成统计 finalStats.subBomCarryOver；沿用出错只记日志，不让已经转化成功的任务失败，任务记录里不留错误原文。
- 任务详情页：重新解析的任务多一块「子 BOM 的引用」（带过来了几行、可以点回原 BOM；没带的是原 BOM 的哪一行和原因）。原 BOM 按当前用户的客户范围读。
- 界面词典加 18 个键（六种语言一起加），审计动作加 bom_sub_bom_carry_over（真的写了引用才记）。
- 用例：单元 4 条、集成新文件 7 条、端到端加后台表单里逐行设置引用的走查（成环被拦下、原因显示在页面上），重新解析那条扩了断言。
- 文档：文档站「BOM 详情」「BOM 导入」「BOM 接口」「数据模型」「架构」「现状与路线图」中英、蓝图里子 BOM 的一段、帮助中心六份用户指南；顺带更正蓝图里五处早已随 v2.6.0 发布、却还写着「待发布」的地方。

换版上传的「沿用结论」不带引用（两个权限点的口径不同，等维护人定）；升级前做过的重新解析不会补。没有数据库迁移，没有新的集合、接口、权限点、队列、环境变量与依赖。

验证（本机；GitHub Actions 的作业没有启动）：类型检查 0 错误，lint 0 错误 / 53 警告，verify:fixtures 149 个文件 1,294 条通过；集成窄范围 6 个文件 90 条、端到端窄范围 2 个文件 8 条通过；反向验证 20 处全部抓到。详见验收清单第 170 节。

# 2.8.0 (2026-12-13)


### 新功能

* 子 BOM 引用的核对在后台与 Payload REST 上也排队；深层引用的耗时量出来了

引用改变时的核对与写入改成取事务级咨询锁（lib/db/advisoryLock.ts 的 lockInTransaction：取在请求的事务上、提交或回滚时才放开），
取在 bom-rows 的变更钩子里：后台表单、Payload REST 与工作台都经这一个钩子，互相引用的环在保存这一头就被拦下。
工作台那一路去掉会话锁（同一请求里会话锁与事务锁会自己等自己），改成在事务里先取锁再读，「改之前是哪一份」按先提交的那一个记。
保存时引用没变就不写这一列，原样提交的旧值不会把同时到的另一个保存刚改过的引用盖回去。

用例：advisoryLock.test.ts 4 条、subBom.test.ts 8 条、集成 bomSubBom 加 5 条（共 17 条）、端到端加一处 Payload REST 的断言；
反向验证 11 处全部抓到（单元 7、集成 4）。耗时（本机，行上没有物料与价格）：连顶层 10 层、每层 100 行的一条链，
设置一次引用 18–28 毫秒，读引用树约 0.09 秒，算报价（明细 1,000 行）约 0.11 秒。

验证（本机；GitHub 上的持续集成没有运行）：类型检查 0 错误；lint 0 错误 / 53 警告；verify:fixtures 149 个文件 1,290 条通过；
集成 17 条、端到端 2 条通过；文档站类型检查与构建通过。文档：架构三页中英、蓝图。清单第 168 节。

# 2.7.0 (2026-12-13)


### 新功能

* BOM 状态流转的报错补上六种语言；第四份示例登记客户，演示数据建出它的客户

接口报错：生命周期那一路的 16 句（状态机的 12 句拒绝原因、没有权限、客户范围外、动作无效、说明过长）
里 15 句此前没有译文，中文以外的请求看到的是中文。英文表加 15 条固定条目与 1 条带参数的条目
（347 → 362、85 → 86），日法德韩各补 16 条；路由改成显式把请求的语言交给统一出口（与第 163、164 节的
新路由一致；运行时原先靠请求作用域里的 cookie 也能取到，这一处不是修缺陷）。接口报错的守护加一组，
路由的单元用例 4 条，生命周期的端到端加两处英文断言。

示例清单：第四份示例（多料号的 IO 板）置顶并登记 Lakeshore Controls，seed 为 none（不预置，说明里写明）。
seed:demo 为清单里写了客户的示例建演示客户（seedDemo 多一个选项 customers），试用账号的范围里有了
第三位客户，真值记录 40 条全部关联；项目编码与预置的三份 BOM 不变。已经载入过演示数据的库再执行一次
seed:demo 即可（约 5 秒，演练过）。只有 samples/bom/samples.json 的字节变了。

一次性库演练：四份示例 318 行，生成器的预期对真实的结果 0 处对不上（此前只核对预置的三份）；
反向验证 15 处全部抓到。接口文档的示例去掉接口并不返回的 rows。清单第 166 节。

# 2.6.0 (2026-12-12)


### 缺陷修复

* 导出任务失败的原因按请求的语言取词

报价单的客户版可以导出 PDF 之后（上一笔提交），字体文件读不到时任务失败，页面上显示的是失败的原因。
导出任务的状态接口原先把 Worker 里抛出的中文原句原样回给页面，其它五种语言下显示的也是中文——
与第 147 节「通知渠道状态里缺项的说明」是同一类问题。写验收清单第 162 节时核对「使用者看到什么」发现的。

- GET /api/quotations/{id}/export/status 与 GET /api/exports/{id} 的 failedReason 按请求的语言取词
  （与报错的文案同一条规则）；没登记译文的出错原文原样返回，任务状态不变。
- 两个路由各加一个单元用例文件（共 9 条）；接口文档中英的「报价」与「BOM 转化」两页各补一段；
  文档里「单元与回归用例文件」的数目由 138 改成 140。

验证：pnpm typecheck 0 错误，pnpm lint 0 错误 / 53 警告，verify:fixtures 140 个文件 1,224 条通过，
文档站构建（中英）通过；反向验证 4 处全部抓到（报价单的那个接口：不取词、一律按中文；
BOM 导出的那个接口：不取词、空值写成空串）。

* 依赖安全补丁——dompurify 升到 3.5.1，unzipper 的一条高危通告评估后暂不升级

审计新出两条高危通告，都不在应用实际走的路径上，没有已知的利用入口。
dompurify（经文档站的 mermaid 带进来）3.4.17 有两条 SAFE_FOR_TEMPLATES 的绕过通告
（GHSA-qm7q-q8h9-jg8q 与 GHSA-hrxw-jjj6-2g2j），根 package.json 的 pnpm.overrides
由 3.4.17 升到 3.5.1。
unzipper（经 exceljs 带进来的传递依赖，现在是 0.10.14）的 Zip Slip（GHSA-2756-j7rr-9464）
出在「解压到磁盘」的路径校验上；exceljs 只用它的流式解析、不落盘，应用也从不走 exceljs 的
流式读取。实测升到 0.12.5 之后 exceljs 的流式读取直接报错，所以不升级：审计命令
（.github/workflows/ci.yml）用 --ignore 点名这一条，评估记录写进文档站「持续集成」一页（中英），
另加守护用例 src/lib/excelStreamingGuard.test.ts，源码里一旦开始用流式读取就失败，提醒重新评估。
审计（生产依赖、高危及以上，忽略上面点名的一条）：0 条；其余 10 条是中低危的传递依赖
（文档站的构建工具、exceljs 与 payload 的下游等），不阻断审计。
验证（本机）：类型检查 0 错误，lint 0 错误 / 53 警告，verify:fixtures 135 个文件 1,184 条通过，
文档站构建通过，工作流文件过了静态检查；守护用例做过反向验证（故意加一处流式读取，守护报出那一行）。



### 新功能

* 报价单的客户版可以导出 PDF，字体随仓库提供

路线图第三组「成本与报价的延伸」的第一项（清单第 162 节）。

- 客户版多一种导出：PDF（A4 横向），内容与 Excel 客户版一致——表头信息、明细、合计、备注与汇率。
  内部版带着成本与毛利，不出 PDF。详情页加按钮「导出客户版 PDF」，导出接口加 format（xlsx 或 pdf，默认 xlsx）。
- 文字按导出语言取，数字与日期按同一种语言排；六种语言用到的字都带着字体：
  Noto Sans CJK SC 与 Noto Sans（SIL Open Font License）放在 apps/web/assets/fonts，文件只嵌入用到的字。
- 通用件在 lib/pdf（取字体、断行、表格与分页）；报价单的排版在 modules/quotation/services/exportPdf.ts，
  在 Worker 里用到时才加载——pdfkit 与 fontkit 初始化时按 import.meta.url 读数据文件，不能被应用的构建打包。
- 历次导出与审计记下每一份的格式。第 50 条迁移给 quotations_export_history 加 format 列
  （枚举，不许为空、默认 xlsx），已有的记录随之补上 xlsx；升级后先跑迁移。

验证：pnpm typecheck、pnpm lint（0 错误 / 53 警告）、verify:fixtures 138 个文件 1,215 条、
报价单集成用例 15 条（开发库的一次性副本）、生产模式端到端报价单 6 条；反向验证抓到 24 处
（单元 17、集成 6、端到端页面 1）。

* 重新报价之后能逐行对比两次计价

路线图第三组「成本与报价的延伸」的第二项（清单第 163 节）。报价单每算一次（生成、每一次
重新计价）留一份明细与合计的快照，任意两次能逐行对比：单价、成本、行金额、数量、物料、
价格来源、计价结果的变化，新增与移除的行。

- 新集合 quotation-revisions（计价记录），只追加、不改不删（后台与 REST 全只读）。第 51 条迁移，
  另给历次导出加「对比：从第几次 / 到第几次」两列；升级后先跑迁移。
- 重新计价在同一份报价单的咨询锁里做，更新报价单与写记录在同一个事务；加上计价记录之前
  生成的报价单，第一次重新计价时先把当时那一份补记成第 1 次（baseline），才有「上一版」可比。
- 差异是纯函数：按 BOM 行配对（不按序号），金额换成「分」再相减，合计的差与逐行之和按分核对；
  从缺价变成有价只记计价结果变了；两版币种不同时不相减。
- 两个接口：历次计价与两次计价的差异，失败的原因按请求的语言取词；导出接口多一个可选的
  compare，导出内部版的差异 Excel（同一条 quote-export 任务），历次导出与审计里记下对比的是哪两次。
- 报价单详情页多「计价记录」页签：选两次、合计的差、各种变化的数量、逐行的变化、历次计价。
  对比的两端记在地址栏上，数据只在停在这个页签上时读，两端给错了退回默认的对比。
- 备份前后核对行数的表里加上新表；用例夹具的清理先删计价记录。
- 界面词典六种语言各加 47 个键，接口报错四句，后台叫法补 14 条的四语；顺手把集合里写死的
  Excel、PDF 两个名字换成取词。
- 文档三处同步（文档站中英、帮助中心六份、蓝图与 README）；更正几处过期的说法。

验证（本机）：pnpm typecheck 0 错误，lint 0 错误 / 53 警告，verify:fixtures 144 个文件 1,243 条，
报价单两个集成文件 10 条与 15 条（开发库的一次性副本），生产模式端到端报价单 7 条，
迁移 up→down→up 演练通过；反向验证单元 16 处、集成 17 处抓到 16 处、端到端页面 3 处全抓到
（没抓到的那一处：两层同样的权限检查，用例分不出是哪一层拦的）。

* BOM 的行可以引用子 BOM，报价时成本按层级滚上来

多级 BOM（清单第 164 节，路线图第三组的第三项）：

- BOM 的行多一个「子 BOM」字段：引用同一客户的另一份 BOM 作子装配。保存时在 BOM 行的变更钩子里核对
  （同一个客户、不引用自己、不成环、最多 10 层；已冻结、已交付、已归档的 BOM 不改），后台表单、
  Payload REST 与工作台走同一道关。
- BOM 详情页标题下多一栏「子 BOM」：设置与取消引用（要「数据：维护」权限点，核对与写入在一把咨询锁里
  排队），列出这份 BOM 里引用了子 BOM 的行与别的 BOM 里引用了这一份的行；新增接口
  POST /api/bom/{id}/sub-bom。
- 报价时明细按先父后子列出各层：子装配那一行的成本从子 BOM 的行里滚上来，子 BOM 里的行按累计数量选档，
  加价只加一次；合计不重复算，汇总多一张按层级的成本，可以「只看第一层」。子 BOM 要已完成匹配才能报价，
  成环、别的客户的、超过 10 层的拒绝。
- 两次计价的差异里子 BOM 的行按「BOM 行 + 上面各行」配对；客户版（Excel 与 PDF）只列第一层，
  内部版的 Excel 列出各层。
- 被引用的 BOM 不能删除，它来自的导入不能回滚；合并与拆分时引用跟着行复制。
- 第 52 条迁移：bom_rows 加 sub_bom_id，quotations_items 加 level、parent_line、total_qty、sub_bom_id；
  升级前生成的报价单明细补成第一层。升级后先跑迁移再启动新版本。

单层 BOM 的报价单、导出与差异逐字不变。界面文字、接口报错与后台叫法六种语言一起加；顺带补上 BOM 写锁
三句话的译文，并把导出与页面里「没有记层次的行按第一层」的三份重复写法并成一处。文档三处、蓝图与 README
同步更新。

验证（本机；GitHub 上的持续集成没有运行）：类型检查（应用与文档站）0 错误；lint 0 错误 / 53 警告；
verify:fixtures 146 个文件 1,273 条通过；集成 bomSubBom 12 条与相邻的四个文件共 57 条通过；端到端
bomSubBom 2 条通过（生产模式）；文档站构建通过；第 52 条迁移在副本上 up→down→up 通过（71 项核对）；
反向验证单元 33 处、集成 30 处、端到端 5 处全部抓到。

# 2.5.0 (2026-12-12)


### 新功能

* 通知邮件与群机器人推送按接收人的语言写

账号上记了通知语言的人，收到的邮件按那一种语言写（标题、正文、日期与链接上的文字）；
没有设置的照旧收系统默认语言（中文）。上一笔提交落地了账号一侧，这一笔改发送一侧。

- notifyRecipients 的邮件参数改成「给定取词函数与语言之后返回邮件」的函数
  （NotificationEmailRender）：服务查出这次每个接收人的通知语言（直接查 users 表的一列，
  不取整份账号文档），每种语言只渲染一次，再发给说这种语言的人；给了现成的邮件对象时原样发
- 六处调用方都改了：复核分派、超期提醒、评论提及、审批申请与驳回、物料变更申请、
  API 额度提醒；截止时间与额度恢复时刻按接收人的语言格式化
- 某一种语言渲染失败只影响说这种语言的人（这一封不计入已发，只记日志），站内通知不受影响
- 群机器人推送发到一个群，没法按人分开：这次事件通知到的人有几种语言就推几条，先后按
  第一次出现的；一个人也没通知到时按系统默认语言推一条；返回值里多一项 imSent。
  这一处做法是按判断定的，维护人可以否决
- 邮件与定时报表里的单复数：四条带数量的邮件句子与定时报表的标题把数量交给取词函数
  （占位符由 open、days 改成 n），英文、法文、德文各补一条单数词条（1 row is open、
  last 1 day）；定时报表的运营与人员两行改成「叫法在前、数量在后」；额度提醒的英、法、德
  正文改成与应用内通知同一个说法；守护里「邮件正文固定中文」的 7 条登记去掉（剩 22 条）
- 文档：文档站中英 9 页（国际化、后端、架构、前端、配置、队列、现状与路线图、通知、账号；
  用户指南的账号页补上「通知语言」一节）、帮助中心六份指南的通知一节与中英开发者指南、
  AGENTS.md 里「仍然只有中文」的说法

验证：集成 6 条（两个语言不同的账号因同一个事件各按各的语言收邮件、分派与超期提醒里
只剩 1 行时用单数、同一种语言只渲染一次、某一种语言渲染失败、群机器人按语言推送与失败处理）；
反向验证 9 处全部抓到（不认账号上的语言、群机器人只推一条或不去重、邮件不按语言缓存或
一律按默认语言、日期与数量不交给取词函数）；verify:fixtures 134 个文件 1,183 条；
类型检查 0 错误；lint 0 错误 / 53 警告；文档站中英构建通过。

* 账号上可以设置通知语言

账号多了一项「通知语言」（users.notification_locale，第 49 条迁移，可空、没有默认值）：
发给这个账号的通知邮件按它取词，不选时用系统默认语言（中文）。这一笔先落地账号一侧，
发送时按接收人取词在下一笔提交里做。

- 账号安全页加一张「通知语言」卡片：下拉里是「跟随系统默认（中文）」与六种语言各自的名字，
  选了与已保存的不同的值才能点「保存」，保存后提示已保存
- 新接口 PATCH /api/auth/notification-locale：只能改自己的；取值是六种语言之一，
  空串或 null 表示跟随系统默认；不在六种语言里回 422，没登录回 401；改动不写审计
  （有「管理用户」权限的人在后台替别人改时照旧经集合钩子记审计）
- 写这一列只改这一列，不走 payload.update（它会把会话列表整表写回，见 security.ts 里同样的写法）
- 后台账号表单里也能改（「通知语言」字段，六种语言的叫法）
- 词典六种语言各加 6 个键；接口文档（中英）与帮助中心六份用户指南的「账号安全」同步

验证：迁移在副本上演练 up → down → up（42 项核对），按配置推送出来的结构与只用迁移建出来的
一致（只有已知的 16 行差异）；集成 8 条、端到端 4 条（每条自己准备数据：前面某一条失败后
Playwright 会换进程重跑 beforeAll）；verify:fixtures 133 个文件 1,179 条；类型检查 0 错误；
lint 0 错误 / 53 警告。

## 2.4.1 (2026-12-12)


### 缺陷修复

* 示例包生成器的模拟对齐参数匹配的新口径，示例库的电容补上介质

生成器自带的模拟（samplePack/parameters.ts 的 parameterStage）还按旧口径算参数匹配：
至少对上两项参数、不比介质。v2.4.0 的四条匹配改动之后，它与匹配的现行口径差在两处：
数值参数一项都没对上的行也能成候选；行上写了介质时不去排除别的介质。

- 模拟对齐现行口径：对上的项里至少一项是数值参数；行上写了介质时三档都带着，
  记着别的介质的记录不取，记着同一个介质的算对上一项；封装按键比不变。
- 行上的介质不是内置提取认出来的，是规则库里的「电容温度特性标准化」算子读出来的：
  生成器带一份同样写法的算子（用例核对与 json/base_patterns.json 里的那一条相同），
  模拟导入与读回工作簿的自检都带着它读。
- 示例库的物料库工作簿补上「电容温度特性标准化」一列（十七列），值取自虚构目录里
  每只电容本来就有的介质（C0G、X7R、X5R），别的物料留空。重新生成后只有
  samples/materials.xlsx 的字节变了，其余五份工作簿与清单逐字节不变。
- 用例 13 条增加到 22 条；反向验证 14 处全部抓到；顺带去掉模拟里互相覆盖的一条
  （「没有数值参数就不查」与「至少对上一项数值参数」去掉任何一条结果都不变）。

空库演练（seed:demo 预置的三份示例，270 行）：仍是 247 行匹配、23 行待人工，并列 11 行；
v2.4.0 里从高置信变成中置信的 34 行电容回到高置信（高 232、中 13、低 2），逐行的
首选、行状态、候选数与改之前留存的输出一致。生成器给这 270 行写的预期（料号 135、
参数 109、回退 1、关键词 2、匹配不上 23）与真实结果逐行一致，行上写了介质的 60 行
与库里存着的提示相同。

示例库补介质是按判断先做的，维护人可以否决：它只影响示例数据，不影响真实物料库。

# 2.4.0 (2026-12-12)


### 新功能

* 不带数字的封装名认得 SMA、DPAK、MELF 三族——只在认不出「家族 + 数字」的写法时才用，规则里的封装算子照旧不执行

路线图第一组里等过范围的一条（清单第 156 节）。规则版本里 24 条类型为「封装」的算子匹配时一条也不起作用：
4 条是「分隔符 + 四位数字 + 分隔符」，4 条的内容不是正则，16 条是封装名词表（599 种写法，
其中有 SMD、SAME、ME 这类不是封装的词）。此前内置的认法只认尺寸码与「家族 + 数字」的写法，
描述里写着 SMA、DPAK、MELF 的行没有封装提示。

- 这批算子不去执行，封装名只由内置的认法认；规则数据与规则中心的提示没有改。
- 词表里站得住的三族并进内置的认法：SMA 一族（带 F、J、G、FL 这些后缀）、DPAK 一族、MELF 一族。
- 只补缺、不顶替：不带数字的封装名只在认不出尺寸码与「家族 + 数字」的写法时才认，
  同一个封装的两个名字都写着时（SMA, DO214AC）认「家族 + 数字」的那一个。
- 词表的其余写法不并进来：把剩下的家族名全加进清单试过，多认出来的多数是料号、尺寸、安规等级。

对照（12 份历史样本 2,386 行）：7 行有了封装提示，全是原来没有封装提示的行，已有的提示一行没变；
1 行的 3 只候选都多了封装加分 4 分，首选物料没有变；行状态、置信、并列的行数都没有变。
开发库全部 10,753 行里封装提示会变的 21 行，封装键库里都有。

验证：verify:fixtures 133 个文件 1,170 条；整套集成在开发库副本上 206 个文件 1,605 条通过、4 条跳过；
反向验证 11 处全部抓到；类型检查 0 错误；lint 0 错误、53 警告。
文档站「匹配引擎」「现状与路线图」中英、帮助中心开发者指南中英、夹具对比报告第 18 节同步。
范围原先等维护人定，决定与理由写在夹具对比报告里，可以否决。
对照时量出一处缺口记在已知缺口里：二极管的耐压库里记 VRRM、行上归成 VDC，对不上，等维护人定。

* 参数候选至少对上一项数值参数，温度特性参与比较——只靠封装与公差的不再成候选，别的介质的料不进候选

路线图第一组里等过范围的一条（清单第 155 节）。此前封装与公差两项对上就能成参数候选，不看是什么规格；
温度特性不参与比较，行上写了 X7R 的电容会同时给出 X5R 的候选并与之同分。

- 参数候选至少对上一项数值参数（阻值、容值、电感、电压、功率），行上一项都没有时不查参数表。
- 行上写了介质的，温度特性参与比较：同一个介质算对上一项，库里没记的照旧是候选、分数少一档，
  记着别的介质的不进候选；规则算子读出的单个字母不算介质。
- NP0 与 C0G 归成同一种介质（@autobom/core 的 dielectricKeyOf），匹配与并列判断共用。
- 行上一项数值参数都没有的，未匹配原因归「参数不足」；详情页的得分构成摘要列出温度特性。

对照（12 份历史样本 2,386 行）：35 行只对上封装与公差的不再有候选，14 行的首选换成行上写的介质；
首选并列的行 518 → 449，高置信 798 → 824；首选的来源没有一行在料号命中与参数匹配之间跨越。

验证：verify:fixtures 133 个文件 1,167 条；整套集成在开发库副本上 206 个文件 1,602 条通过、4 条跳过；
反向验证 13 处全部抓到；类型检查 0 错误；lint 0 错误、53 警告。
文档站「匹配引擎」「现状与路线图」中英、帮助中心开发者指南中英、夹具对比报告第 17 节同步。
范围原先等维护人确认，决定与理由（含与路线图标准的出入）写在夹具对比报告里，可以否决。

* 分类规则的加分与同优先级下的先后无关——规则包排定先后，原样复制的草稿对基线零差异

路线图第一组里等过做法的一条（清单第 153 节）。改之前加分取的是第一条输出类别与行类别相符的规则，
再看它与物料的类别对不对得上；同优先级下谁排在前面取决于规则在库里的物理顺序，同样的规则换个版本、
换一种入库顺序，同一行的分数就不一样。

- 规则包里的分类规则按优先级、名称、编号排定先后（只比字符的编码顺序）。
- 加分改成只要有一条规则既与行的类别相符、又与物料的类别相符就加；几条都对得上时依据里记排在最前面的那一条。
- 行类别与哪条规则都对不上、又没有真值与封装规则时，照旧不去查物料。

对照（12 份历史样本 2,386 行）：新对旧一行没变；新代码下把同优先级的规则倒过来排也是一行没变；
旧代码下只把顺序倒过来，119 行的规则加分变了，其中 6 行首选的分数跟着降 4 分，其余 113 行封顶在 99 分。
原样复制的草稿对基线的完整仿真（最近的 20 份 BOM、3,085 行）：改之前 23 个位置的先后不同、40 行分数不同，
改之后都是 0。

验证：新增用例 6 条；匹配服务的单元用例 15 个文件 160 条、verify:fixtures 132 个文件 1,147 条、
与匹配和规则有关的集成用例 11 个文件 60 条（开发库副本）通过；反向验证 5 处全部抓到；
类型检查 0 错误；lint 0 错误、53 警告。文档站「匹配引擎」「现状与路线图」中英、夹具对比报告第 15 节同步。
做法原先等维护人确认，决定与理由写在夹具对比报告里，可以否决。

* 模糊料号只认两种情形、置信按相似度算——写法不同或多出结尾一段，其余相近料号交给参数匹配

路线图第一组里等过范围的一条（清单第 154 节）。此前料号模糊命中只挡住「只差数字」，字母位或长度不同的相近料号
（精度 F 对 J、10K0 对 150K）按相似度进候选；置信看加分之后的分数，后置加分把相似度 90% 到 94% 的抬成高置信。

- @autobom/core 新增 fuzzyPNRelation：写法不同但字符一样，一边比另一边多出结尾的一段；匹配器只让这两种进模糊候选。
- classifyConfidence：料号模糊命中按它自己的相似度分级（100% 高、85% 起中），后置加分只改分数。

对照（12 份历史样本 2,386 行）：首选是模糊命中的 342 → 116 行；被去掉的 231 行里 206 行的首选改由参数匹配给出、
20 行没有候选；高置信 957 → 798、低置信 278 → 458；首选并列 452 → 518（新并列的都是同分的参数候选）。

验证：verify:fixtures 132 个文件 1,150 条；整套集成在开发库副本上 205 个文件 1,585 条通过、4 条跳过；
反向验证 7 处全部抓到；类型检查 0 错误；lint 0 错误、53 警告。
文档站「匹配引擎」「现状与路线图」中英、帮助中心开发者指南中英、夹具对比报告第 16 节同步。
范围原先等维护人确认，决定与理由（含与路线图标准的出入）写在夹具对比报告里，可以否决。

# 2.3.0 (2026-12-11)


### 缺陷修复

* 单点登录、健康检查与 OpenAPI 文档接口接入统一错误出口，单点登录的拒绝原因跟着请求的语言走

此前应用自己写的路由里有五个不经统一错误出口：单点登录的登录与状态、两个健康检查、OpenAPI 文档——
出了意外错误回的是框架默认的 500，没有追踪号，也不进接口错误记录。

- 六个路由（单点登录的登录、状态、回调，两个健康检查，OpenAPI 文档）都交给 handleRouteError(error, undefined, request)：
  500、通用文案、追踪号（正文与 x-request-id 响应头），原文不回，落库带着请求对象。健康检查的口径不变：
  某一项不通是 503、不落库；探测代码自己出了意外才是 500
- 单点登录的登录与回调里四句拒绝原因改走 jsonError，语言从请求上取；接口报错的词典加这四句的英文与日、法、德、韩
- 守护 routeCalls.test.ts 加一条：自己写的每个路由处理文件都要调用 handleRouteError，例外只有 Payload 生成的三个转发
- 文档站中英六页（后端架构、可观测性、现状与路线图、开发约定、认证接口、开放 API 使用规范）与 AGENTS.md 的约定同步

验证：类型检查；lint 53 警告 0 错误；单元新增 routeErrorOutlet.test.ts 5 条、守护 2 条、接口报错词典 13 条；
集成 apiV1AndWebhooks.int.spec.ts 3 条（开发库的一次性副本）；verify:fixtures 125 个文件 1,056 条；
反向验证 15 处全部抓到；文档站类型检查与构建通过。

* 回给调用方的原因文案补齐六种语言，守护按「会不会回给调用方」认，自己拼的失败响应一律改走 jsonError

接口报错的守护此前只认 jsonError('…') 这一种调用写法、只查字面量：服务里
new APIError 写的、带参数的、取自常量的原因与自己拼的失败响应都没查过，
词典里收了译文运行时也取不到。按「会不会回给调用方」重扫，433 处里
147 处在英文下仍回中文。

- 守护（src/i18n/apiMessages.test.ts）改按统一出口的三类认：jsonError 的
  每一次调用、带 4xx 状态码的 APIError / PublicError、给了 code 的 5xx、
  转抛文案的小函数，字面量与模板都认；除统一出口外不许自己拼失败响应；
  取自常量的十二句逐句核对五种语言，认法本身另有一条对着样例源码的用例
- 接口报错的英文表加 94 条固定条目与 42 条带参数的条目，日法德韩各一份
- 后台表单的五句校验原因（客户偏好三项、项目编码重复、类目上级成环）
  按后台语言取词，界面词典加 5 个键
- 20 处自己拼的失败响应（登录、两步验证、认证限流、开放接口、读请求体）
  改从 jsonError 出去；认证限流与两步验证改成回 FailurePlan，由路由渲染；
  限流头、Retry-After、requires2FA、pendingToken 照带
- 通知渠道状态的缺项说明按请求的语言取词；测试消息因为渠道没配齐发不
  出去时回 503（code: im_not_configured）并写明缺的是哪几项——此前回
  200 加 skipped，通知页显示成「已发送」
- 文档站六个页面中英、帮助中心六份用户指南各一句、AGENTS.md、验收清单
  第 147 节

行为变化：POST /api/notifications/test-im 在渠道没配齐时从 200 变成
503；GET /api/notifications/channels 的 missing 跟着请求的语言。

验证（本机）：类型检查 0 错误；lint 0 错误 53 警告；单元 128 个文件
1,116 条；集成 22 个文件 130 条（开发库的一次性副本）；端到端 11 通过
4 按设计跳过（生产模式，本轮最终的构建）；反向验证 24 处全部抓到；
文档站类型检查与构建通过。GitHub 上的持续集成没有运行。

* 健康检查不再把依赖驱动的原始报错回给没登录的调用方——改成原因归类，原文只在后台总览与诊断导出里

两个健康检查接口（GET /api/health、GET /api/v1/health）不需要登录，此前不通的那一项回的是驱动的原始报错：
连接被拒时的内网地址与端口、口令不对时的账号名。这与「接口的意外错误不回原文」不一致。

- 探测失败的结果多一个原因归类 reason：timeout（探测超时）、unreachable（连不上或被掐断）、dns（名字解析不出来）、
  tls（证书问题）、auth（认证或授权失败）、misconfigured（缺环境变量、连接串里的库不存在或对象存储的桶配错）、
  unknown（认不出来）。归类先取错误对象上的代码与报错文字，认不出时再看对象存储的 HTTP 状态码
  （对着自带的 RustFS，SDK 认不出它回的错误体，只给一个 UnknownError 和状态码）
- Redis 的报错取自 error 事件：连接那一步自己只回「Connection is closed.」，后台总览因此看得到真实的原因
- 两个接口回的每一项只有 { ok } 或 { ok: false, reason }；后台总览与诊断导出（都要登录）照旧拿到原文
- 行为变化：靠 message 排障的脚本改成看 reason，原文到后台总览里看；状态码没有变
- 文档站中英三页（可观测性、开放 API 使用规范、生产环境）同步

实测：本机对着真的 PostgreSQL、ioredis、AWS SDK（对 RustFS）取报错写法，并用真的 runHealthChecks 走了
正常、库不存在、拒连、名字解析不出来、没有 DATABASE_URL 五种情形，回给调用方的那一份里都没有地址与账号。

验证：类型检查；lint 53 警告 0 错误；单元新增 lib/health/checks.test.ts 35 条、健康检查的单元由 3 条到 7 条；
verify:fixtures 126 个文件 1,095 条；反向验证 18 处全部抓到（第一遍有一处没抓到，补了用例之后抓到）；
文档站类型检查与构建通过。

* 开放接口的文档与实现逐条对齐——超限回 413、调用方的错不再回 500，OpenAPI 写全状态码与请求体

把 24 个开放接口路由（25 个操作）、OpenAPI 文档与文档站逐条核对了一遍，对出七处
「文档写的和实际回的不一样」。六处改代码，每处都有正反用例：

- 同步转化超过 500 行、批量匹配超过 100 条：文档与规范写 413，路由的参数校验里
  写了上限，实际回 422。去掉校验里的上限，交给服务层回 413。
- GET /boms 的 status 不是解析状态：数据库按枚举比较时报错，回 500。改成 422，
  明细里列出可以填的取值（从集合配置里读）。
- 统计报表的 customerId 不是 UUID：回 500。改成回零统计，与列表接口一致。
- Excel 导入的请求体不是表单：回 500。改成 422。
- Odoo 同步转化开了 pushBack 却没给 connectionId：悄悄落库回 200，什么都没有推送。
- 生成交付包被审批挡住：文档写 422，实际是 403，改文档。

OpenAPI 的 25 个操作逐个写全请求体与参数、成功码、会回的失败码（要认证的接口都可能
回的 401 / 403 / 429 / 500，加接口自己的 404、409、413、422、502），失败正文统一是
ErrorResponse；补上探活的 503、七个接口的请求体、Excel 导入的六个表单字段与会话 Cookie
这一种认证方式。文档站接口一览表加「失败」一栏。

三道守护：spec.test.ts 按路由源码核对每个操作声明的失败码，并核对文档站一览表的成功
与失败两栏；routeDocs.test.ts 核对自己写的每个路由都在文档站 api/ 页里点名（中英同一批）；
openApiContract.int.spec.ts 对着真实请求核对每个操作的成功码与失败码，不带凭据的清单
直接取自规范。两套 SDK 的同步转化方法补上与异步接口相同的本地拦截。

验证：类型检查 0；lint 0 错误 / 53 警告；verify:fixtures 130 个文件 1,139 条；相关的
集成用例 11 个文件 54 条；两套 SDK 的离线用例各 34 条；文档站类型检查与构建通过；
反向验证 17 处全部抓到。

* 英文、法文、德文的单复数逐条改掉——数量为 1 取单数词条，接口报错的译文用单复数标记，自己填数量的调用处由守护报出来

清单第 148 节（路线图「细节收口」第三项）。

- 界面词典：27 条补了单数词条（英文、法文、德文各一条，从 24 条到 51 条），12 条一个句子里有几个数量的改成「叫法在前、数量在后」，11 条把数量的占位符统一叫 {n}；中文、日文、韩文的文字不变。
- 取词：取词函数用 { n } 填数量时与 countText 是同一条规则（数量是 1 取「键.one」）；接口报错的取词解析译文里的单复数标记（second{+s}、Zeile{+n}、{have|has}）。
- 接口报错：带参数的 13 句加了标记，另收录回滚被评论或报价单挡住时的两句原因（原先没有按原文查表的条目，路由那一层换不了语言）。
- 调用处 22 处改走 countText 或 { n }，其中导入任务详情页按回滚原因拼键的那一处已有 1 条评论时显示成 1 comments。
- 守护：英文词条里「数量 + 复数名词」的句子要么有 .one、要么登记不改的理由（29 条）；有单数词条的键每一处取词都经 countText 或把数量放进了 n，按键拼键的几处登记在守护里；带参数的接口报错要么用了标记、要么是写死的上限。
- 端到端用例里 5 个文件的断言对齐新的写法；文档站「国际化」「现状与路线图」中英、帮助中心的开发者指南中英、AGENTS.md 同步。

验证（本机）：类型检查 0 错误；lint 0 错误 / 53 警告；单元 128 个文件 1,123 条；集成 14 个文件 115 条；端到端（生产模式）17 个文件 83 条；反向验证 10 处全部抓到；文档站类型检查与构建通过。

* 真值表后台列表恢复可打开——条数的整句在服务端取好再传；新增守护「服务端组件不把函数传给客户端组件」

发版前的全量本地 CI 模拟在上一版的最终代码上是红的：后台「客户真值表」列表整页打不开
（页面上只剩框架的错误页），另有一条端到端断言没跟着单复数标记改。两处都是第 148 节留下的，
那一轮的窄验证没有跑 admin、loginLockout、permissions 三个端到端文件；类型检查与单元守护看不出来。

- 真值表列表上方的客户标签：第 148 节把条数文案从「带 {n} 的模板」改成取词函数，函数是从服务端组件
  传给客户端组件的，React 序列化不了。改成在服务端用 countText 逐条取好整句再传，客户端只拿字符串。
  缺陷随 8195127 进入开发分支、同日修掉，没有发布过。
- 新增守护 src/lib/clientProps.test.ts：按语法树扫服务端组件渲染客户端组件时的属性值，是函数、
  或者对象与数组里套着函数的一律报出来，不设基线；修之前它报出的恰好是上面这一处，仓库里没有误报。
- 端到端：admin.e2e.spec.ts 新增一条（只有一条真值记录的客户，标签上的条数是 1 entry）；
  loginLockout.e2e.spec.ts 两条带参数的断言改成经与接口同一个取词函数取期望值，不再读词典表里的原文。
- 文档：文档站「前端架构」「国际化」中英、帮助中心开发者指南中英、AGENTS.md；验收清单第 151 节。

验证：类型检查 0；lint 0 错误 / 53 警告；verify:fixtures 131 个文件 1,141 条；文档站类型检查与构建通过；
端到端 7 个文件 43 条（生产模式，重新构建）；反向验证 3 处全部抓到（守护 1、端到端 2）。



### 新功能

* 列表页的表格可以拖动列宽——新写包装组件接入 13 个页面的 15 张表，没有页面使用的 DataTable 删掉

清单第 149 节（路线图「细节收口」第四项）。

- 新增 ResizableTable：替掉列表表格外层的 div，表格里面的写法不变；表头右缘 6 像素是拖拽热区，拖动改这一列的宽，双击恢复这张表的默认列宽；宽度按表记在本机浏览器里，下次打开时还原。只认鼠标与触控笔；表头有跨列单元格或有隐藏列的表格不做拖拽。
- 算宽与存取的纯函数 columnWidths.ts：最小 48、最大 2,000 像素并取整；存下来的内容不对就当作没有；浏览器不让存时不抛错。
- 接入物料检索、复核队列、报价单、匹配记录、四类方案、通知、我的正则规则、项目与客户、总览的待确认工作清单、物料变更申请。
- 删除 DataTable 与它的样式；wiredText 的清单换成新组件。
- 用例：单元 columnWidths.test.ts 5 条；端到端 resizableTable.e2e.spec.ts 2 条。
- 文档：文档站「前端架构」「现状与路线图」「界面总览」中英，帮助中心六份用户指南各加一段；顺带删掉「前端架构」里上一节漏改的「英文单复数还有尾巴」一条。

验证（本机）：类型检查 0 错误；lint 0 错误 / 53 警告；单元 129 个文件 1,128 条；端到端（生产模式，副本上先跑 seed:e2e）13 个文件 60 条；反向验证单元 7 处、端到端 3 处全部抓到；文档站类型检查与构建通过。

# 2.2.0 (2026-12-11)


### 新功能

* 变更申请记下改动之前的值——审批通过时旧值记在申请上与审批的审计里，列表上已通过的申请显示「改之前 → 改之后」

审批通过时在动物料之前、同一个事务里读出各拟变更字段的当前值，记在两处：
申请上的新字段 previousChanges（与拟变更内容同一口径）和这条审批的审计记录
（变更前、变更后成对，写明动了哪一条物料的哪些字段；合并另带并过去的别名数与参数数）。
记的是审批那一刻真正被改掉的值：提交之后物料又被直接改过的话，以审批时为准。
驳回的申请不记；批不掉的申请事务回滚、什么都不记；升级前通过的申请留空，不回填。

- 治理页的列表：已通过的修改、停用申请显示「改之前 → 改之后」；待审批的照旧「当前 → 拟改为」；
  驳回的申请与升级前通过的申请只显示拟改为
- 顺带修掉一处显示：字段原来为空时「当前 / 改之前」一侧显示成「（清空）」，现在显示成「—」
- recordAudit 多一个可选的 beforeData（与 afterData 一样脱敏），新增单元用例
- 帮助中心的守护补一处漏洞：整个叫法就是一个括号时（「（清空）」）被剥成空串，守护成了空转
- 含第 48 条迁移（material_change_requests 加一列 previous_changes）
- 后台叫法表加「Values before the change」；文档站中英、帮助中心六份指南、路线图同步

验证：类型检查；集成 materialChangeRequests 6 条；端到端 materialChangeRequests 11 条；
单元 record.test.ts 3 条与帮助中心、后台叫法、词典、架构守护；迁移在副本上演练 up → down → up（33 项）；
反向验证 32 处全部抓到（源码 25、迁移 6、界面 1）。

# 2.1.0 (2026-12-10)


### 缺陷修复

* 导入与匹配的三处收口——占位写法按没有填、类别按位号前缀与整词推断、只差数字的同系列料号不算模糊命中

- 占位写法：料号、客户编码、描述、类别、制造商、供应商、位号、封装这些列里，整格是 /、无、N/A、TBD 这类写法的按没有填处理（isPlaceholderText）；导入器里两份各自的占位清单合成一处，匹配器取行上的料号时用同一个判断
- 类别推断：类别列 → 位号前缀（含排阻 RN、RA、RR）→ 描述里写明的器件种类（英文按整词）→ 单位；晶振之类不按单位推断。以前是把位号和描述拼在一起做子串匹配
- 模糊料号：@autobom/core 新增 differOnlyInDigits，去掉分隔符后只差数位的库内料号（物料库与别名库）是同系列的另一只料，不进候选
- 拿 12 份历史样本（2386 行）在同一份库的副本上做了新旧对照：归一化结果变了 19 行、匹配结果变了 87 行，逐行核对都归到这三处修复上，精确命中的行没有变化
- 文档站三页（导入文件的格式新增「类别是怎么推断的」一节、匹配引擎、现状与路线图，中英各一份）与帮助中心开发者指南；路线图里三项移到已做完，新增一项「模糊料号收紧」（范围待维护人确认），并更正「磁珠阻抗里的 Ω 被当成电阻」这句不成立的说法
- 发布说明、PRD v1.63、验收清单第 135 节

* 界面与帮助中心不再把示例文件说成「仓库自带」

示例 BOM 不再随仓库提供（规则库仍随仓库）。上传页「用示例文件试一试」的提示、
在线演示页的三句话与帮助中心里相应的说法，改成「这个部署提供的示例文件」，
并说明自己部署时怎样把示例目录挂进去；六种语言一起改（4 个键）。
用户指南英、日、德文里同一句同步更正。

* 路由改从请求头读界面语言，不在 Next 请求作用域里不再 500

直接调用路由处理函数（如集成用例调用发验证码或注册路由）时，没有 Next.js 请求作用域，`await getLocale()` 调用 `next/headers` 的 `cookies()` 会抛错并返回 500。

- `apps/web/src/i18n/server.ts` 新增 `localeOfRequest(request)`：优先解析请求自带的 `cookie` 头（判定规则与 `getLocale` 一致：`payload-lng` 优先、`autobom-locale` 次之）；没有 `cookie` 头时再回退 `getLocale()`，取不到或抛错时按中文。
- 12 条读取界面语言的路由（注册、发码、BOM 导入/合并/拆分/重解析/导出、匹配重跑、模板预览、交付包、报价导出、定时报表）统一改用 `localeOfRequest(request)`。
- 清理 `deliveryPackages.ts` 中一处未使用的 `say` 变量告警。
- 补上 `server.test.ts`（6 条）与 `requestLanguage.int.spec.ts`（2 条）。

* 没有客户名单时 seed:dev 照常建好角色与管理员

seed:dev 此前无条件读 json/Client_Name_Lib.json，文件不在就带着堆栈退出。
客户名单是业务数据、不随仓库提供，全新的克隆走快速开始时会在这一步失败。

现在只放过「文件不存在」：角色与管理员照常建好，并写明没有建客户，结果里的 customersSource 为 null；
读不了、或内容不是名单，仍然是错，照常报出来。

* 匹配用的档位表随代码自带，不再在运行时读仓库根目录的旧规则库文件

档位回退（matchSource=gear）此前在运行时读仓库根目录 json/ 下的旧系统文件，没有缺文件的保护：
仓库里没有这个目录时，一行带阻容感参数的 BOM 走到档位回退就会抛错。

这张表是通用的标准值（阻值、容值、感值与封装），不涉及客户，拷到匹配模块里随代码自带
（services/gearMapping.json，与旧文件逐字节相同，有用例守住）；loadGearLibraries 保持异步签名，
调用方不用改。



### 新功能

* 并列候选时降置信——同分且规格不同的候选各降一级，批量确认把并列的行留给人挑

- 并列的口径（@autobom/core 的 ties.ts）：排序之后，与第一名分数精确相同的一组候选里有规格不同的，这一行算并列；同分的一组置信各降一级，依据里写明并列，得分明细记下同分的其它候选（tiedWith）。规格一样的、真值表期望的物料排第一的、行上多只料号各自满分命中的不算并列
- 匹配运行给首选并列的行写 topTied，运行摘要计 tiedRows；复核台加「并列」视图、行上的标记与差异对照，BOM 详情与运行详情同步；「确认首选候选」（勾选后批量与一键）跳过并列的行并回报（review-batch 的 needsChoice、review-bulk 的行数）
- 顺带修掉三处：加分之后没有再排一次（排第一的可能不是最高分的，历史样本里 11 行先后不对、3 行第一名不是最高分）——管线在加分之后按最终得分重排，同分保持前面的先后；档位表 JSON 的引入少了导入属性（直接调 Playwright 时加载不了匹配模块）；复核台候选表的来源列在中文、英文以外的界面语言下把操作列挤出面板
- 12 份历史样本（2,386 行）在同一份库的副本上做新旧对照：346 行置信降一级、9 行只是候选的先后变了（3 行换了首选），候选是哪几只、得分、状态与归一化都没有变；示例数据包 270 行里 11 行并列，预置的控制板里这 3 行电阻留给试用者自己挑
- 界面词典新增 15 个键（六种语言），三处「排第一只是因为库序或物料编码」的说法改成「同分时的先后顺序」；文档站九对页面、帮助中心六份用户指南与中英开发者指南、示例清单与说明、README、发布说明、PRD v1.64、验收清单第 136 节、夹具对比报告第 12 节同步

验证（本机，最终代码）：全量模拟三阶段全绿——verify:fixtures 111 个文件 936 条，空库集成 179 个文件 1,342 条（覆盖率语句 87.15%），生产模式端到端 198 通过、7 跳过；整套集成另在开发库的副本上跑过；反向验证 9 处全部抓到；文档站类型检查、构建与九对页面的机械检查通过。

* 导入器的封装提示——匹配只带认得出的封装名，整段描述不再带着去查

描述里认不出封装名的时候，导入器把整段描述留在封装提示里；封装格里写着一长串文字的也原样留下。带着它去查，带封装的两档参数查询对不上任何一条参数记录，只剩去掉封装的第三档，这一行还算成「非全关参」：12 份历史样本里 712 行的提示是一长串文字，其中 372 行连第三档也查不出候选。

- 行上的封装分成两个值：封装原文（packageRaw，标准转化结果里的「客户封装」一栏，后台与导出模板里叫「原始封装」）照旧归一，归一的函数没有动；匹配用的封装提示由 packageHintOf 给。
- 封装格里是一个短短的写法（至多 24 个字符、空白隔开的词至多两个、不带逗号或分号）时照旧按封装用，认不出也整格照留；否则只认得出的封装名才算有。
- 认得出的封装名（recognizePackageName）：三位与四位的尺寸码，封装家族后面接数字的写法（SOT-23、SOD-123FL、DO-214AC、TO-220AB，SOT、TO 这类后面可以带脚数），库里对径向引线元件的写法（RAD10）；取文字里最先出现的一个，去空白、转大写。粘在别的词上的尺寸码、不带数字的封装名、家族名前紧贴着字母的不算。
- 从描述里找封装只认得出封装名才返回；封装格里没有可用的封装时，再从描述与料号拼成的整段文字里认一次（封装名只写在料号里的行原来认不出）。
- 匹配器拿存着的封装提示、封装原文、存着的参数签名时过同一道关：早先导入的 BOM 重新匹配时就按新办法算，不用重导。事后调整的封装分与真值表的封装那一段用的也是过关之后的封装。
- 详情页与导出里的「封装」要重新导入才换；没有数据库迁移，没有新的集合与权限点。

新旧对照（12 份历史样本、2,386 行，在同一份库的副本上分别用改之前与改之后的代码跑）：900 行的封装提示变了（712 行去掉一长串文字，94 行去掉描述顶上来的短短写法，94 行认出了封装名），426 行的匹配结果跟着变，逐行归因，归不上的 0 行；11 行原来没有候选的有了候选（置信是低、都并列），首选换了物料 0 行，丢了候选 0 行；17 行的首选依据从「非全关参」变成「全关参」；372 行的未匹配原因从「库中无匹配规格」变成「参数不足」；置信高 957 → 957、中 254 → 258、低 271 → 278；并列的行 440 → 452。示例数据包重跑：270 行里 247 行匹配、23 行待人工，与上一轮相同。

还认不出的写法（路线图的已知缺口里记着）：粘在别的词上的尺寸码、不带数字的封装名、家族名前紧贴着字母的、封装格里超过 24 个字符或分成三段以上的写法。规则里 24 条类型为「封装」的正则算子原来就不生效，这一轮没有改，要不要让它们生效等维护人定。

文档站（导入格式、导入流水线、匹配引擎、正则安全、现状与路线图、架构）、帮助中心、发布说明、PRD v1.66、验收清单第 138 节、夹具对照报告第 14 节同步。

验证（本机，最终代码）：全量本地 CI 模拟三阶段全绿（verify:fixtures 116 个文件 976 条通过、4 条跳过；空库迁移之后单元与集成 185 个文件 1,390/1,390，覆盖率语句 87.42%、分支 74.37%；生产模式端到端 198 通过、7 跳过）；整套集成另在开发库的副本上跑了一遍（1,386 条通过、4 条跳过）；反向验证 14 处全部抓到。

* 发布前仿真的留档与发布门槛——仿真在 Worker 里跑并逐次留档，系统设置里可设固定样本与打开发布门槛

发布前仿真从「同步接口、几十行取样、不留档」改成规则发布流程里正式的一步
（验收清单第 139 节，路线图第一组）。匹配的算法没有改。

- 发起：POST /api/rule-versions/{id}/simulate 只建一条「排队中」的仿真记录并入队，
  立刻回 202 与记录的 ID；记录与入队在同一个事务里。发起与查看仿真改要
  「规则版本：复制合并、发布、归档」权限点。
- 执行：Worker 的 rule-simulation 任务（挂在 matching-queue 上，不自动重试）把样本
  BOM 整份的行取出来，用草稿与基线两个规则包各跑一遍匹配，结果回填到记录，
  结果不一样的行（丢失命中、首选变化、新增命中、分值变化）整批写进仿真逐行差异。
  一次至多 20 份 BOM、比较 5,000 行、留 2,000 行逐行差异。全程只读：不建匹配运行、
  不写候选、不改 BOM 行与已有的人工结论。
- 样本：自选、系统设置里的固定样本清单（设了之后仿真默认用它、发布时也只认用它的
  仿真），或者当前账号够得着的最近 3 份。
- 发布门槛（默认关）：系统设置里打开之后，草稿要有一份算数的仿真（仿真之后三类
  规则没有改过，按规则指纹比；比的基线就是此刻运行采用的版本；设了清单时用的是
  清单），并且匹配率没有下降超过允许的幅度，否则拒绝并说明拦在哪里。门槛写在
  规则版本的集合钩子里，后台表单与流转接口共用；确有把握时带原因（5 到 500 个字）
  越过，依据的仿真、越过标记与原因记在版本上，另写一条审计。
- 失败：已知的原因记成代码，其余看记录上的错误信息；Worker 中途崩溃时在队列的
  失败事件里把还停在排队中或运行中的记录置为失败。
- 两个新集合（仿真记录、仿真逐行差异，都不开放新建与修改），规则版本新增三个字段，
  系统设置新增三项；第 45 条迁移，没有新的权限点、队列与环境变量。删掉草稿时它的
  仿真记录一并删掉。
- 匹配入口里把「解析实际生效的策略」抽成一个函数，给真实匹配与仿真共用。

实测（开发库的副本）：最近的 20 份解析完成的 BOM 共 3,290 行，原样复制的草稿一次
仿真 54.8 秒（每行约 17 毫秒）；造一份 5,100 行的 BOM 核对了两处上限。量出一处原有
的问题：同优先级的分类规则谁排在前面没有定义（3,290 行里 40 行从 99 分变成 97 分），
没有改，写进路线图等维护人定。

文档：文档站中英各十四个页面、帮助中心六份用户指南与中英开发者指南同步；
发布说明、PRD v1.67、验收清单第 139 节。

验证（本机，最终代码）：全量本地 CI 模拟三阶段全绿——类型检查 0 错误，lint 0 错误 /
53 警告，verify:fixtures 118 个文件 997 条通过（4 条跳过），空库迁移之后单元与集成
188 个文件 1,423 条全过，生产模式端到端 201 通过、7 跳过、0 失败；整套集成另在
开发库的副本上跑了一遍（188 个文件 1,419 条通过、4 条跳过）；第 45 条迁移演练
up → down → up（67 项核对），结构基线 2,036 行、零漂移；反向验证 25 处全部抓到。
第四阶段的 Odoo 没有跑，改动不涉及插件与互操作。

* 封装按键比较——行与物料库的封装按键比对，只差大小写、分隔符与厚度码的算同一个封装

封装按原文比的时候，行上写 SOT23、库里写 SOT-23 就不算封装一致：带封装的那一档参数查询查不到、封装不算命中、事后调整不给封装分、并列判断把只差写法的两只当成规格不同。

- 核心包新增 packageKeyOf：不分大小写，去掉空白、连字符与下划线，四位尺寸码后面的厚度码不算（0603_06 与 1206-8），脚数不同的是不同的封装（SOT-23-5 与 SOT-23），没有封装的写法键是空的。
- material-parameters 新增 packageKey（列 package_key，带索引，后台不显示）：集合的钩子写，整份导入自己补；迁移 20261210_030000_material_parameter_package_key 分批回填存量（开发库 73,843 条）。
- 匹配器里参数查询、命中的关参数、封装加分、档位提示与并列判断都按键比，规则里的封装别名套在键上；行上的键在匹配时现算，早先导入的 BOM 不用重导。
- 导入器不再把带脚数的封装名截短（SOT23-5 原来被截成 SOT23）。
- 参数匹配命中的记录比一次查询取回的上限多时全部取回来再排（上限 2,000 条）：原来先取回哪一批取决于执行计划，同分的候选会无故轮换。
- 顺带补齐迁移与配置的不一致：第 44 条迁移 20261210_040000_scheduled_report_locale_enum 把 scheduled_reports.locale 改成集合配置里定义的枚举（六个语言码，默认中文），已有的值不动。
- 顺带修掉一处安全缺陷：短信登录第二步的一次性凭据原来按对齐时钟的 5 分钟窗口计数，跨过整 5 分钟的那一秒前后各能用一次；改成从第一次用的时候起算、到点消失的计数。
- 要把限流窗口刷满的六条集成用例改成先等窗口边界过去（tests/helpers/rateLimitWindow.ts），不再在跨整分钟时误报。
- 示例数据包的生成器跟着改：电源板三行只有名称的 IC 改用 paramByName，封装按键比较；提交的工作簿字节不变。

新旧对照（12 份历史样本、2,386 行，在同一份库的副本上分别用改之前与改之后的代码跑）：347 行有变化（333 行匹配结果变了，14 行只是封装提示变了），归不上的 0 行；29 行原来没有候选的有了候选，首选换了 47 行，首选的分数只升不降，没有一行丢了候选；置信高 965 → 957、中 217 → 254；并列的行 382 → 440。示例数据包空库重跑：270 行里 247 行匹配、23 行待人工。

升级：先 pnpm migrate 再启动新版本（新版本按 package_key 查）。文档站、帮助中心、路线图、快速开始、发布说明、PRD v1.65、验收清单第 137 节、夹具对照报告第 13 节同步。

验证（本机，最终代码）：全量本地 CI 模拟三阶段全绿（verify:fixtures 115 个文件 958 条通过、4 条跳过；空库迁移之后单元与集成 184 个文件 1,372/1,372；生产模式端到端 198 通过、7 跳过）；整套集成另在开发库的副本上跑了一遍（1,368 条通过、4 条跳过）；两条迁移各演练 up → down → up；结构基线 1,941 行，开发库 schema-drift = 0，push 与迁移只差已知的 16 行；反向验证 17 处全部抓到。

* 六种语言接全（二）——导出的文件跟随界面语言

导出的文件此前只有中文：转化结果的工作表名、表头与取值，交付包、报价单与导出模板的预览都是写死的中文，界面换成别的语言也不变。

- 导出语言：转化结果的导出接口、导出模板预览、交付包与报价单的导出接口可以带 locale（六种语言之一），不带时取请求里的界面语言。Worker 按它写工作表名、列标题与取值（行状态、置信分级、未匹配原因、候选来源、人工确认结果、匹配依据摘要、时间与草稿说明）；位号、数量、物料名称这些数据不动。
- 导出对话框里多一个「导出语言」下拉，默认跟随界面语言；模板设计器的预览与导出用同一种语言。
- 导出模板：从预置模板新建出来的模板，工作表名、列标题与默认值跟随界面语言；存下来的模板只有文字，导出时认出内置的说法就换成导出语言，使用者自己写的表名与表头原样保留。
- 页面上显示的置信分级、未匹配原因与匹配依据摘要按界面语言取；交付包里人工结论一列写叫法，不再写内部代码。
- 记录：导出统计里记下 exportLocale；报价单的历次导出记下每一份的语言（quotations_export_history.export_locale，附一条迁移）。没有记的旧记录都是中文。
- 导入完成、重跑匹配之后的自动导出，以及重新解析、合并、拆分时带下去的导出语言，取发起那次操作的人当时的界面语言。

用例：导出模板引擎、交付包与报价单导出各有按语言的单元用例（中文的文本与改动之前逐字相同）；词典的守护多查「导出用到的键在六种语言里都有」与「用作工作表名的词条不超过 31 个字符」（Excel 工作表名的上限；查到过德文两条、法文一条是 32 个字符）；集成与端到端里补了导出语言的断言。

* 六种语言接全（三）——帮助中心、官网介绍页、验证码邮件与定时报表跟随语言

- 帮助中心：用户与工程师指南新增日、法、德、韩四份（章节 id 与英文版一一对应，块结构相同）。开发者指南仍只有中英，其余语言下显示英文版并说明一句；文档站的入口在非中文界面下指向英文站。
- 官网：首页、产品、解决方案、部署与支持、在线演示与能力详情页在六种语言下都有自己的文字。此前日、法、德、韩回退英文，所以语言切换器在官网上只列中英；现在官网上也列全部六种。页脚的「更新日志」指向 GitHub Releases。
- 邮箱验证码邮件按发码时界面的语言写（注册与发码接口把请求的语言带进去）；中文的文本与此前逐字相同。
- 定时报表配置上多一项「报表语言」：邮件与即时通讯摘要按它写。报表页新建时取当时界面的语言，在后台直接新建时取后台界面的语言，之后可以改；没有记的旧报表按中文。附一条迁移（scheduled_reports.locale）。
- 英文用户指南里引号点名的按钮与页面名，改成英文界面上真实的文字（此前有 12 处是照着中文直译的）。

用例：帮助中心（四种语言的章与节 id、块结构、译文里不出现汉字、点名权限点的句子与叫法表一致、英文版里引号的界面叫法真实存在）、后台叫法的四种语言、官网每种语言都有译文与文档站链接都有对应页面、验证码邮件与报表文本按语言；端到端新增 i18n-six（日、法、德、韩下的工作台总览、帮助中心、官网、后台角色列表与新建报表页，前后台联动，接口报错与新建报表的语言）。

* 六种语言接全（一）——词典、后台叫法与接口报错补齐四种语言，前后台语言联动

六种语言真正接全（验收清单第 131 节）的基础部分。此前语言切换器列着六种语言，但日、法、德、韩只把工作台的菜单翻了一遍：后台只有中英，接口报错和其余词典键回退英文。

- 界面词典：日、法、德、韩不再以英文为底表，每一个键都有自己的译文；新增 289 个键（导出语言、帮助中心、报表语言、官网介绍页等）。四句写着「后台、导出与帮助只有中英」的说明按现状改写。用作工作表名的三条译文（德文两条、法文一条）改短到 31 个字符以内，那是 Excel 工作表名的上限。
- 后台：Payload 的界面语言从中英两种开到六种。集合、字段、分组与权限点的叫法（L / N / entry 的英文）在 lib/payload/labelTranslations.ts 里按英文查出日、法、德、韩（816 条）；应用自己加的后台组件（总览、运维台、数据维护台、开放集成台、基准与规则质量、导入任务详情等）不再把语言折成中英，按后台的语言从词典取词。自定义角色的名称是数据，仍只有中英两份。
- 前后台联动：工作台页头的语言切换把 autobom-locale 与 payload-lng 写成同一个值；取词先看 payload-lng（在后台里切换语言时 Payload 只写这一个）。工作台切，后台跟着变；在后台里切，工作台也跟着变。
- 官网的语言切换器列出全部六种（介绍页的文字已在词典里），文档站的入口按界面语言选站：中文界面进中文站，其余语言进英文站（文档站只有中英）。
- 接口报错：路由与服务里写死的中文原因与带参数的句式在四种语言里各有译文（i18n/apiMessagesFour.ts）；另补 35 句此前没有英文的原因。点名权限点的拒绝原因按后台叫法表取词，与角色表单里显示的是同一个写法。
- 匹配依据摘要的句式表与按语言重拼的函数；界面显示与导出文件都用它。
- 登录页的单点登录按钮没有配置名称时，按界面语言显示通用的叫法，不再写死中文。

用例：词典完整性、接口报错两处守护——每个键在四种语言里都有自己的译文、占位符一致、全部写死的中文原因都有英文；官网的语言切换器列出的每种语言都有译文。

* 拿真值表核对匹配结果——报表多一个「真值表核对」页签，仿真逐行差异多一类对不上的行，BOM 详情能定位到某一行

真值表对得上某一行的位号时，拿这一行的首选候选与真值记录比（验收清单第 140 节，
路线图第一组）。只比类别与期望物料，真值记录里的期望参数不参与；核对的只是最近
一次已完成的匹配留下的候选。匹配的算法没有改。

- 三种对不上：真值记录给了类别而首选物料的类别与它冲突；真值记录给了类别而这一行
  没有候选；真值记录绑了期望物料而首选不是它（没有候选也算）。期望物料优先于类别。
  对得上的行不列出来；首选物料没有类别算「核对不了」，另计一个数。
- 报表：GET /api/reports/truth-check 与「报表」的第五个页签「真值表核对」，一次核对
  一个客户，可以按客户、一份 BOM、一种对不上的类型筛选并分页；每一行能点回
  BOM 详情并定位到那一行。没有开放 API 的版本。
- 发布前仿真：基线与草稿两边各核对一遍，对不上的行存进仿真逐行差异（第五种差异
  类型 truth_mismatch，另带 truth 一栏），仿真记录的 summary.truthCheck 只记计数。
- BOM 详情：地址带 ?row=<行 ID> 时翻到那一页并高亮，这一行必须属于这份 BOM。
- 词典守护多一条：英文、法文、德文、韩文的取值里不得夹汉字（点名客户工作表名
  「客户BOM」的那一条除外）。
- 事件外箱的一条既有集成用例改成只数本用例的记录：它原先在回滚前后数整张投递
  记录表的行数，在开发库的副本上并行跑时会与别的用例相撞。
- 第 46 条迁移（rule_simulation_rows 的差异类型枚举多一个值、多一列可空的 truth），
  没有新的权限点、队列与环境变量。

开发库的 569 条真值记录没有一条绑了期望物料（真值表的导入器不填这一项），路线图
原先的做完标准「真值表有期望物料、但首选候选不是它」照字面做不出来，核对改成以
类别为主。真值命中的 1,988 行里：对得上 1,201、类别冲突 89、没有候选 569。两处
事实没有改，写进路线图等维护人定。

文档：文档站中英各十五个页面、帮助中心六份用户指南与中英开发者指南同步；
发布说明、PRD v1.68、验收清单第 140 节。

验证（本机，最终代码）：全量本地 CI 模拟三阶段全绿——类型检查 0 错误，lint 0 错误 /
53 警告，verify:fixtures 119 个文件 1,010 条通过（4 条跳过），空库迁移之后单元与集成
190 个文件 1,442 条全过，生产模式端到端 203 通过、7 跳过、0 失败；整套集成另在
开发库的副本上跑了一遍（190 个文件 1,438 条通过、4 条跳过）；第 46 条迁移演练
up → down → up（36 项核对），结构基线 2,037 行、零漂移；反向验证 48 处全部抓到。

* 随仓库提供虚构示例数据包，演示、上传页示例与本地试用默认读它

仓库根目录新增 samples/：物料库（837 种物料）、真值表（40 条）、四份示例 BOM 与清单，
客户、制造商、物料编码与料号都是编的，全部由 apps/web/src/lib/samples/samplePack/
里的代码生成（pnpm --dir apps/web samples:build）。生成时自检两遍：写文件之前按定义查一遍，
写完之后用导入器读回来再查一遍；任何一遍不过就报错退出，samples/ 下的文件一个都不动。
同一台机器上重新生成逐字节相同（压缩包里条目的时间写固定值）。

- 默认位置：AUTOBOM_SAMPLE_BOM_DIR 改为 samples/bom，seed:demo 默认读 samples/ 下的
  物料库与真值表，并把示例真值记录关联到对应的演示客户；官网在线演示页与上传页开箱可用
- 删除 docker-compose.demo.yml：示例数据包在生产镜像里，不再需要覆盖文件；
  .dockerignore 补上 json/Client_Name_Lib.json
- 守护：新增单元用例 13 条（提交的文件必须与生成器此刻的输出一致、读回自检、
  两次生成逐字节相同、客户与制造商只有清单里那几个）
- 文档：文档站中英各 9 个页面、帮助中心的中英开发者指南、官网在线演示页的文字（六种语言）、
  README 中英、AGENTS.md、上线部署计划同步；路线图页写入顺带发现的五处产品缺口
  （并列候选的置信分级、类别推断的子串误伤、物料库封装不归一、料号占位符、结构化料号的模糊误命中）

验证（本机）：全量 CI 模拟三阶段全绿——类型检查与 lint 0 错误、verify:fixtures 108 个文件
881 条、文档站构建、生产构建；空库迁移之后单元与集成 175 个文件 1,282 条；生产模式端到端
191 通过 7 跳过。空库演练 26 秒（seed:demo 14 秒）。反向验证 3 处全部抓到。

* 追踪号可查——接口的意外错误落库，运维台凭追踪号查得到是哪个接口、什么时候、什么原因

接口回 500 时响应里带着的追踪号原先只进服务端日志，日志不在手里就对不上是哪个接口、什么原因。这一轮把意外错误落进库，运维台凭追踪号查得到。

- 统一错误出口 `handleRouteError` 多一个请求对象：159 处调用点（126 个路由处理文件）都把请求传进去，守护用例 `routeCalls.test.ts` 扫每一个路由处理文件，新写的路由漏了就红
- 落库器（`lib/errors/`，平台基础设施层直接写 SQL、不引业务模块）：只记方法、不带查询串的路径、状态码、脱敏后的错误名称 / 原因 / 代码 / 调用栈、登录会话的账号与应用版本，不取请求体、查询串与请求头；认账号 0.4 秒、取连接 0.6 秒、写入 0.8 秒，等不及先回响应、后台接着写；永不抛出；每个进程每天（UTC）至多 1,000 条
- 第 47 条迁移建表 `request_errors`；后台多一个只读集合 `request-errors`（「进入后台」权限点读得到，新建、修改、删除一律关闭）
- 查询接口 `GET /api/admin/request-errors?requestId=`；运维台新增「按追踪号查接口错误」与最近 20 条
- 保留期固定 90 天，由每日维护清理（审计动作 `prune_request_errors`）；数据维护页的保留期表多一行
- 词典 22 个键 × 六种语言，后台叫法 9 条；帮助中心六份用户指南与中英开发者指南、文档站中英各十五个页面、AGENTS.md 同步
- 用例：单元新增 32 条、集成新增 7 条、端到端新增 3 条（英文走查的工具多一个 `within` 选项：Payload 后台的页面没有 `main` 元素）；反向验证 41 处全部抓到（源码 34、迁移 7）
- 验证（本机，最终代码）：全量本地 CI 模拟三阶段全过——`verify:fixtures` 123 个文件 1,043 条，空库迁移之后单元与集成 195 个文件 1,482 条，生产模式端到端 213 条：206 通过、7 跳过、零重试；整套集成另在开发库副本上 195 个文件 1,478 条；lint 0 错误 / 53 警告；第 47 条迁移演练 `up → down → up` 53 项核对，结构基线 2,061 行，`schema-drift = 0`
- 文档：发布说明（并入 v2.9.0，新增第十二节）、PRD v1.69、验收清单第 141 节

实测（开发机，开发库的一次性副本）：统一出口连同落库一次中位 1.1 毫秒、P95 2.3 毫秒；认账号那一步中位 8.3 毫秒、P95 10.2 毫秒。

已知限制（发布说明第十三节、文档站「现状与路线图」的已知缺口）：不经统一错误出口的路由（单点登录的登录与状态、健康检查、OpenAPI 文档、Payload 自带的接口）出了意外错误不落库；超出额度、数据库取不到连接、脱敏出错时只进服务端日志；多实例部署时额度各算各的。升级之后先跑迁移再启动新版本。

# 2.0.0 (2026-12-08)


### 缺陷修复

* 「不用方案」的选项文字与过期注释改成与实际行为一致

上传页「不用方案」的选项文字原来说「三个环节各自按默认」，而修复之后单独选的导入配置是生效的：
六种语言的文案改成「各自按下面的选择，没选按默认」。
另外改正六处注释里的解析顺序（都漏了客户偏好这一级）：转化方案的集合配置与服务、匹配 Worker、
导出 Worker 与导入 Worker 里的自动导出，以及一条集成用例的注释。只改文字与注释，不改行为。

* 变更申请行显示账号名与拟变更的值，单元格可折行

端到端与截图复核在这一轮的功能上抓到六处问题，一并修掉：
- 「申请人」「审批人」显示成一串 ID：申请上的两个关系按当前账号的读取权限展开，
  物料工程师、普通用户都没有「查看用户」权限点，拿到的只有 ID。改成按记录 ID 另查叫法
- 已处理的申请「拟变更」显示成「0805 → 0805」：当前值取的是物料此刻的值，审批通过后
  已经是改动之后的样子。现在只有待审批的申请显示「当前 → 拟改为」，处理过的只显示拟改为
- 「拟变更」一栏的长内容被整个裁掉：换行规则的选择器认表格上的 cr-table 类名，
  表格元素上只加了 data-testid，规则没有生效（高亮的那一条也一样）；补上类名，超长的编码也折行
- 高亮行的每个格子左侧都画了品牌色竖条，格子之间出现竖线：改成只画在第一格
- 治理页与报表页的汇总卡片（kpi-grid 等四个类名）没有任何样式，四张卡片竖着排成文字块，补上
- 「疑似重复簇」显示的是列表的条数（最多 30），不是库里的簇数：新增 countDuplicateMaterialClusters，
  汇总卡片与页签显示总数，放不下时注明「按大小列出前 30 个」；检索词里的 % 不再当通配符用

新增端到端用例 11 条（新建四类、审批、三处入口、直接合并的确认框、自审拦截、筛选与翻页、
权限、英文界面、手机宽度、计算后的样式）；集成用例补上自审拦截、新建申请关联被删、
账号叫法、重复簇总数与检索的断言。词典 1 个键（六种语言）

* 不套用转化方案时保留用户明确选过的各项

导入 Worker 解析方案链时有三个缺陷。方案链接管单项之后就在，此前没有用例覆盖到 Worker 这一段；这次核对客户偏好「首选匹配方案」是否真的生效、用真实运行跑导入 Worker 那条链路时测到。下面的「修复前」都是把这一处修复撤掉、在同一个用例里跑出来的结果：

- 上传页的「不用方案」选项，表单带的是 conversionProfileId=none，上传接口原样存进任务。解析方案链把它当成方案 ID 去查，报「转化方案不存在」。修复前：带这个值的任务状态是 failed。
- 没有套任何方案时（客户没有默认转化方案，或选了「不用方案」），上传时显式给的单项被丢掉，落到各自的默认解析。修复前实测到两种——任务里显式选「系统默认」匹配策略，被客户的首选匹配方案盖掉；上传页单独选的导入配置不生效，本该按配置跳过的「合计」行照常入库。

做法只在 resolveConversionChain 一处。认下 none 这个值：不查方案，也不取客户的默认方案，队列里修复之前带这个值的任务不会再失败。没有方案时，显式给的单项照用。

顺带更正三处过时的注释（重跑匹配的接口、BOM 详情页的重跑下拉、导入 Worker），匹配方案的解析顺序里补上「客户的首选方案」。

验证：新增集成用例 tests/int/substitutePolicy.int.spec.ts，真实调用导入 Worker（真实对象存储）。四种任务——不选方案、显式选系统默认、选「不用方案」、「不用方案」加单独选一个匹配方案——都完成，各自用的匹配方案与候选数符合预期；另有一组对照——带「合计」行的文件不选导入配置时入库 2 行，选了之后入库 1 行、按配置跳过 1 行。转化方案与导入配置的两组已有集成用例照常通过。

* 导入失败后再传同一个文件不再永远排在队列里

上传接口（网页上的与开放接口的导入）给队列任务的编号写死成
「文件哈希 + 客户」。队列保留最近 500 个完成、1000 个失败的任务，
同一个编号只能有一个任务：上一次失败的任务还在，或者上一次完成的
任务还在而它导进来的 BOM 已经删除或回滚，再传时入队调用照样返回成功，
队列里却没有新任务，数据库里新的导入任务一直停在「排队中」，
没有报错，也没有失败的记录可查。

- 队列任务的编号改成跟着导入任务走（bom-import-<导入任务 ID>），
  每一次受理都是一个新的任务。
- Worker 在解析前再查一次「同一文件哈希、同一客户」的 BOM：已经有了就以
  可读的原因结束，不重复创建。检查放在清理上一次遗留之后，重试不受影响；
  重新解析本来就要在原 BOM 之外再生成一份，不在检查之内。
- 回归用例 2 条：真实的上传接口、事务外箱、BullMQ 与 Worker，队列换成
  带唯一前缀的一份；测试辅助函数按导入任务 ID 清掉它带出来的记录。

反向验证 2 处全部被用例报出来。升级前已经卡在「排队中」的任务不会
自己恢复，把文件重新上传一次即可。

* 登录时邮箱有没有注册，回应都一样

密码登录从状态码上看得出一个邮箱有没有注册：注册了的账号连续输错 5 次回 429，没注册的邮箱一直回 401；
从响应时间上也看得出：Payload 找不到账号时直接拒绝、不做口令哈希，比找到了快上上百毫秒。
这和登录页「不透露是账号不存在还是口令错误」的说法不一致，这一版把两种情况拉平。

- 没注册的邮箱在限流存储里按 Payload 的口径记失败与锁定（modules/identity/services/loginEnumerationGuard.ts）：
  连续输错 5 次的那一次失败起锁 10 分钟、锁定期间的尝试不计数也不延长、锁定过期之后计数重来；
  上限与时长取自用户集合的登录配置，不另写一份数字。与 Payload 的一处差别：失败次数保留 24 小时
  （Payload 的累计没有期限）——没有期限的话，任何人都能用不存在的邮箱把存储撑大。键里只放邮箱的摘要
- 限流存储加一种带到期时间的计数（incrementTimedCounter / peekTimedCounter / clearTimedCounter）：
  现有的计数按墙上时钟对齐分窗口，而 Payload 的锁定是从达到上限的那一次失败起算，对不上。
  Redis 上加一与设到期、读数与读剩余时间各在一条脚本里完成；Redis 不可用时退回进程内，表满了不再记（不锁）
- 没注册的邮箱也做一遍口令哈希（同样的 PBKDF2 迭代数），两种情况的耗时接近
- 登录接口对两种情况走同一个出口、回同一句文案与同样的 Retry-After；邮箱先转小写、去首尾空格再查
  （Payload 存的是小写后的邮箱，它自己的登录也先转小写；不转的话同一个账号会按两种写法各查各的）

验证：类型检查 0 错误；lint 53 警告 / 0 错误；单元用例新增 2 条（带到期时间的计数）；
集成用例 authPasswordHardening 8 条（一次性副本）；生产模式端到端 10 条全过（loginLockout 3、auth、
smsLogin2fa、goLiveReadiness，走真实的 Redis）。

* 读不出来的工作簿回 422，示例清单只列能导入的文件，推荐示例带归属客户

上线准备的收尾（验收清单第 128 节）。逐份试导 test_bom 下的示例文件时查到的两处。

- 上传前预览与导入任务读工作簿时，打不开的文件此前抛的是 ExcelJS 内部的错误，预览接口回 500；
  现在回 422 与读得懂的原因（不是有效的 Excel 工作簿，或者已经损坏）。带系统错误码的错误与
  文件不存在照旧处理。英文界面下是英文。
- test_bom/samples.json 的排除清单补三条：25 份在哪个客户下都读不出来的历史文件不再列出
  （其中两份会让预览接口回 500）。列出的 106 份逐份走真实的导入，全部完成。
- 清单里置顶的示例带着归属客户：上传页选用之后客户下拉自动换成它，页面写明换了客户。
  GET /api/bom/samples 多返回 customer（不是置顶示例时为 null）。
- 词典新增 import.samples.customerSwitched（六种语言）。

用例：工作簿的单元用例多 3 条；bomSamples 的单元用例多对归属客户与排除规则的断言；
端到端 samples 加一步（选了 Aurora 的示例之后客户下拉是 Aurora 的客户）。反向验证 6 处全部抓到
（单元 5 处、端到端 1 处）。

* 短信验证码登录补上两步验证，验证码相关接口限流

v1.0.0 的已知缺口之一：短信验证码登录根本不看两步验证，开了两步验证又登记了手机号的账号
等于留着一条不要动态码的登录路径。读代码时还发现验证码这条路上没有一处限流与次数限制：
发验证码、验证码登录、注册、找回密码、重置密码都能无限次调用，6 位数字的验证码可以被一个
手机号一个手机号地试出来；发验证码的入参只要求非空，任何字符串都能触发一次发送。

- 短信验证码登录分两步：验证码验对并消费之后，开了两步验证的账号回 401 与
  requires2FA、pendingToken（HMAC 自签名、不落库、5 分钟、登录成功一次即作废，
  lib/auth/pending2fa.ts）；第二步只带 pendingToken 与动态码或备用恢复码。第一步也可以直接
  带 totpCode 一次完成。动态码输错记审计 login_2fa_failed，同一个账号 5 分钟内最多试 10 次
- 验证码输错锁定（lib/auth/verificationCode.ts，所有核对验证码的接口共用）：同一个目标、
  同一个用途 10 分钟内输错 5 次，第 6 次起哪怕输对也不认，回 429；只数失败、不消费验证码
- 限流（lib/security/rateLimit.ts 的 AUTH_RATE_LIMITS 与 authRateLimitResponse）：发验证码按
  来源 IP 10 分钟 30 次、按目标 10 分钟 5 次（找回密码的短信分支共用）；注册 10 分钟 20 次；
  找回密码 10 分钟 10 次；验证码登录、重置密码、校验验证码每分钟 60 次。与密码登录同一套
  计数：Redis 优先、进程内兜底；新增 peekRateLimit 只读不加一
- 发验证码按渠道校验目标格式（短信渠道必须是手机号、邮件渠道必须是邮箱）
- 登录页按两步切换：验证码之后手机号变只读、验证码输入框收起、出现动态码输入框；
  两步验证输入框的标签与占位符进了六语词典（此前只有中文）；接口文案补英文

验证：单元用例新增 7 条全过（凭据的签发与校验、输错锁定、只读计数与限流闸）；
pnpm typecheck 0 错误；pnpm lint 53 警告 / 0 错误（基线不变）。

* 覆盖层词条改在源码上查，补上缺的状态叫法

拼出来的键的守护（enumKeys.test.ts）里「覆盖层缺键」那条检查原来写在运行时合并后的对象上：
日、法、德、韩的对象并入了英文的全部键，缺一条也查不出来（反向验证删掉一条拼键才用到的日文词条，
两条守护都没有报）。改成用语法树看每种语言在源码里自己写下的键，抽成 i18n/dictionaryBlocks.ts，
dictionaryKeys.test.ts 里同一段也换成它。

按改对的写法一查：16 类拼出来的键（139 个）在四种覆盖语言里都齐；行状态里的已解析、解析中、已匹配、
匹配中、待处理、已忽略、未知 7 个在日、法、德、韩里都没有自己写——这四种语言下这些状态一直悄悄显示英文。
补上 28 条译文。中、英的取值不变。

验证（本机）：i18n 的单元用例 9 个文件 96 条；类型检查 0 错误；lint 51 警告 0 错误。

* 更新 Odoo 插件的描述，版本升到 1.1.2

清单里的描述自加入后没改过，没提 1.1.0 起就有的大清单异步转化与写回。新描述里的每一句都对过代码：
按钮名取自视图，行数上限取自 SYNC_LINE_LIMIT，定时任务名与间隔取自数据文件，设置项取自设置视图。
代码没有变化，版本号升到 1.1.2。

验证：插件离线用例 43 条全过；本机从源码起的 Odoo 17 与 18 各「空库安装 1.1.2 → 同版本再升级 →
互操作端到端 4 条」全过（模块版本 17.0.1.1.2 / 18.0.1.1.2）；升级探针：17 上从 1.1.0 升到 1.1.2
（版本变新、许可证写回成功、定时任务仍是不限次数且启用）再同版本升级一次通过，18 上新建安装后
同版本再升级通过。

* 工作台的标记与按钮类名补上真正的样式

读物料治理页的样式时发现两组类名一直没有对应的规则：

- btn / btn-sm / btn-primary：账号安全、报表与交付台账、物料数据治理、物料检索四个页面在用，样式表里没有定义。
  后果是「返回物料检索」「数据治理与类目」这类本该是按钮的链接只是普通文字链接，
  「通过」「验证并启用」也没有主按钮的样子。换成工作台统一的 button / sm / primary
- badge / badge-success / badge-warning / badge-danger：14 个工作台文件在用，同样没有定义，
  「主物料 / 重复项」、完整度评分、「高频缺失字段」都是不带底色的普通文字。
  按状态指示（.status）的口径补上：胶囊形、小号字，色调按后缀取

顺带：物料检索页进治理页的那个按钮此前写死成中文（六种语言下都显示中文），接进词典；
这个页面与物料详情页加进「已接词典的文件」清单，清单里原来两个 any 一并去掉。
英文走查的采集范围从 .btn 改成 .button，跟着类名走

* 关掉绕过两步验证的 Payload 登录入口，临时锁定如实回报

v1.0.0 及之前（两步验证加入以来），开了两步验证的账号只凭邮箱 + 密码调 Payload 自带的
POST /api/users/login，就能拿到可用的令牌、cookie 与会话：应用自己的登录接口在签发会话之后
还要过动态码，那个入口完全不看（2026-12-06 生产模式实测：200、响应体带 token、/api/users/me 返回 200）。

- 用户集合只认带标记的登录调用（LOGIN_ROUTE_CONTEXT）：应用自己的登录接口调 payload.login 时带上，
  Payload 自带的 REST 登录入口拿不到标记，一律回 404，不落审计（未登录就能打的入口，落审计等于让任何人
  往审计表里写）。随之删掉只为那个入口服务的失败审计钩子（beforeOperation 记账号 + afterError 落审计）
- 密码登录如实回 Payload 自带的临时锁定（连续输错 5 次、锁 10 分钟，集合没有改它的默认值）：此前锁定期间
  哪怕密码对了也回「邮箱或密码不正确」；现在先看锁定状态，还锁着就回 429、带 Retry-After、说明账号临时锁定，
  审计记 login_blocked 并带上 locked；锁定期间再来多少次都不会延长锁定
- 动态码按账号、按登录路径限次：密码登录此前只有按来源 IP 的限制，现在同一个账号 5 分钟内最多试 10 次。
  计数、审计与上限抽成 verifyLoginSecondFactor，与短信登录的第二步共用一处定义；两条路径各记各的
  （密码那条被刷满时，拿着手机的本人还能走短信那条），文案与响应形状在 lib/auth/secondFactor.ts
- 密码对了、动态码没过，不算登录：登录接口告诉登录钩子 secondFactorPending，那一步没过就不记「登录」
  审计、不刷新最近登录时间，过完两步验证由接口补记（此前每一次都会记一条「登录」）
- 用例里直接调 payload.login 的地方改走带标记的 appLogin；端到端里原来验证 Payload 登录入口失败审计的
  那条，改成验证这个入口不可用

* 接口的意外失败不再回服务端原文，有意为之的 5xx 带 code 原样回

应用自己写的路由出错时统一从 handleRouteError 出去。此前没有状态码的错误一律 500 并把原文回给调用方
（数据库报错连 SQL 与约束名一起回，本地回退模式下文件读不到时回服务器上的完整路径）；有意为之的拒绝
又散成几样：复制 / 合并规则草稿的路由另有一层 catch 把一切改成 422 回原文；缺汇率、拿没发布的规则版本
去匹配、导入预览的两处输入错误都按 500 回；外部系统的网络错误回 500 加一句 fetch failed。

现在分三类。公开错误（对象上 expose === true 且带 code）原样回文案、状态码、code、明细与 Retry-After；
其余 4xx 按状态码回文案，消息含 not found 的一律 404；没有状态码、或 5xx 没带 code 的按意外错误处理：
不回原文，回 500、按请求语言取的通用文案与追踪号（正文 code: internal_error、requestId，响应头 x-request-id），
服务端按追踪号记一条日志。

有意为之的失败改用 PublicError（lib/utils/errors.ts，不引 Next 与词典）：4xx 只回文案；5xx 必须给 code。
- 规则草稿的三条原因：来源版本不存在 404、版本号用了保留前缀 422、版本号已存在 409；路由里那层 catch 去掉。
- 缺汇率 422（文档一直写的是 422）；没发布的规则版本拿来匹配 422；导入器包的输入错误带 status 422。
- 连接器：上游回错误、HTTP 失败、域名解析不了、连不上、超时都是 502 带 code: upstream_error，底层那一句留在文案里。
- 即时通讯测试推送：渠道拒绝或没有应答回 502 带 code: im_provider_error 与渠道名（lib/messaging 抛
  ProviderDeliveryError，由这个只有管理员能调的路由决定回显）。
- 报价单导出入队失败：503 带 code: queue_unavailable，底层错误记进服务端日志。
- 下载时对象已经不在了：404 与一句看得懂的说明（接口词典里给了六种语言），不再回 SDK 或文件系统的原文。

OpenAPI 规范里 ErrorResponse 的 code 说明补上新的三类，另加 requestId。

验证：单元用例覆盖统一出口的三类、PublicError 的状态码范围与各条有意为之的报错；改动之前的统一出口
（git 上的旧文件）直接调用实测过上面列的旧行为。

* 匹配运行早于替代料标记时如实说明

升级之前完成的匹配运行没有替代料行的统计。运行详情此前把行数显示成 0，容易被读成「这次运行没有替代料行」；
现在如实说明这次运行没有记录、重新匹配一次之后才有。逐行的首选候选标记按候选自己的来源判断，不受影响。
集成与端到端各补一条断言；词典加一个键（六种语言）。

* 替代料依据缺失的报错按语言返回，结论被拒后重新同步

核对交付自检时发现两处与代码不符，这一笔改掉其中一处、顺手补一个缺口：
- 「确认替代料要写依据」的 422 报错在接口报错的英文表里没有词条，英文界面下这条报错显示中文。
  复核台的对话框会在前端先拦住空白，所以只有接口调用方、以及页面打开之后客户才改成
  「替代料需重点复核」的情形才会看到它。补上英文词条与单元用例。
- 复核台单行确认失败之后刷新一次数据：行的状态与客户此刻的偏好按服务端最新的来。
  页面打开之后客户才要求重点复核时，确认先被接口拒绝（报错按请求的语言返回），
  再点一次就先弹写依据的对话框，不用手动刷新页面。
端到端的英文用例补上这一段：改偏好 → 确认被拒（422、英文报错）→ 再点确认弹出对话框。

* 同一个物料变更申请的并发审批排成队

两个审批几乎同时到达同一条申请时，事务开头那一次读两边都读到「待审批」（对方还没提交的写入
它看不到），后提交的一方把状态盖掉：另一个人先驳回并提交，后到的「通过」仍然生效，申请变成
「已通过」、物料被改。在加上排队之前的逻辑上用用例复现过。

做法：decideMaterialChangeRequest 把审批放进一把会话级咨询锁（类号 + 申请 ID，
lib/db/advisoryLock.ts）。连接取自 getDbPool 那个池、与 Payload 的连接池分开，连接断了
数据库自动放开；拿到锁之后再读状态，后到的读到的是先到的提交之后的结果，按「已处理」拒绝。

另外两种做法都实测过、都拦不住：
- 带条件的更新（status = 'pending'）去「认领」这一条：适配器是先按条件查出 ID、再按 ID
  更新，等到行锁之后条件不再判断，后到的照样更新成功。
- 按 ID 把申请原样写一遍来占行锁、再读一次状态：Payload 按 ID 更新会把读到的整行写回，
  等到锁之后把别人刚提交的 status 写回了「待审批」。

用例：集成用例多一条并发的（另一个连接锁住目标物料那一行、不提交，先到的审批是真的调用、
停在改物料那一步；后到的在咨询锁上等着，先到的提交之后按已处理拒绝，物料只改一次、只留一条
审批审计、只发一条通知）。「本该被拒绝」的断言改成先把结果接住再判断
（tests/helpers/settle.ts）：rejects 断言在结果正常返回时的失败信息里不带断言上的说明，
按判定串认失败时会认不出来；治理用例里「不能审批自己的申请」那一处也改成这个写法。

* 同一个账号的登录排成一队，并发登录不再冲掉会话

上线准备的收尾（验收清单第 128 节）。压测查到的：第一次正式压测有 446 次请求回了 401 / 403。

Payload 的登录在验完口令之后把整个用户文档写回去，会话列表是开始时读到的旧列表加这一次的会话。
同一个账号的两台设备几乎同时登录时，后写的会把先写的会话冲掉，那一台设备随即被判为未登录。
本机生产模式实测：同一个账号错开 100 毫秒登录 20 次，丢 3 个会话。公开的试用账号人人共用，
演示站上会经常出现。

- modules/identity 新增 withLoginTurn：进程内按账号排成一队，配了 Redis 时再加一把带过期
  时间的锁（多个实例之间）。等锁超过 30 秒、Redis 不可用或前一个登录迟迟不结束，都照常登录。
  密码登录接口包住 payload.login；issueSessionForUser（短信验证码登录与企业单点登录签发
  会话）包住那一条插入。
- 短信验证码登录改为只往会话表里插一行（与企业单点登录同一处），不再把会话列表整份写回；
  「登录」审计记录的形状不变。
- 公开的试用账号清锁时只改锁定相关的两列（原来走 payload.update，也是整份写回）。
- 修复之后同一个探针重跑：20 次错开 100 毫秒的登录一个也不丢；正式压测的非预期状态码 0 次。
  登出与续期走 Payload 自带的接口，不在这条队里（实测 600 轮没有丢），记为已知限制。

用例：loginTurn 的单元用例 10 条（其中 4 条要连得上 Redis 才跑）；集成 concurrentLogins 4 条
（8 次密码登录同时到达、密码登录与短信验证码登录同时到达、别的实例正拿着 Redis 上的锁、
试用账号清锁的那一次写入不冲掉同时登进来的会话）。反向验证 10 处全部抓到。



### 新功能

* 标记替代料行，「严格按原厂料号」名副其实

客户偏好里的「替代料策略」补齐到名副其实，并让匹配结果看得出哪些行的首选是替代料。

- 判定口径放进核心包（@autobom/core 的 substitutes.ts，纯函数）：参数匹配、档位回退、描述关键词找到的候选，以及料号模糊命中，算替代料；真值表历史确认、料号精确与料号别名精确命中不算（别名库记的是同一个物料的其它叫法：制造商 PN、供应商 PN、客户 PN、历史名称）。策略管线的结果带上这一行首选的替代来源；匹配运行写标记、复核结论的拦截与界面提示共用这一个口径。
- 匹配运行逐行把首选的替代来源写进 normalized_data.matchingDiagnostics.substituteSource，运行摘要记 substituteRows 与各来源的行数 substituteSourceCounts。没有数据库迁移（都是已有的 JSON 字段）。
- 「严格按原厂料号」此前只关了参数匹配这一路。实测（修复前）：只有描述的行仍然拿到 3 个描述关键词候选，料号模糊命中的行也有候选，与这个取值的名字、用户文档里「只按真值表与原厂料号匹配」的说法都不符。现在四条替代来源都关掉，只认真值表与料号精确、别名精确命中。
- 行为变化：选了「严格按原厂料号」的客户，重新匹配之后描述关键词与料号模糊的候选不再出现。

验证：核心包与匹配策略的单元用例；集成用例 tests/int/substitutePolicy.int.spec.ts 在真实数据库上用一份四行的 BOM（料号精确、参数匹配、描述关键词、料号模糊各一行）跑了允许替代料与严格料号两种偏好的对照——允许时四行都有候选、三行被标记为替代料并各记来源，严格时只剩料号精确那一行有候选、标记清空；matchingDiagnostics 的集成用例按新的行级字段更新。

* 对外的部署拒绝公开的默认口令，试用账号不因输错被锁，没配邮件或短信服务时验证码入口自动收起

上线前的账号防护（验收清单第 127 节）。

- 文档里公开的默认口令只在自己的电脑上用。生产环境（NODE_ENV=production）没有显式放行
  （AUTOBOM_ALLOW_DEFAULT_PASSWORD=true）时，登录接口对任何账号都拒绝它：不查账号、不验口令，
  记一条「登录被拦截」的审计且不记口令；用户集合的操作钩子拦下把它设成口令的新建与修改，
  找回密码接口在核销验证码之前拦下；pnpm seed:dev 没设 AUTOBOM_ADMIN_PASSWORD 时不用它建账号。
- pnpm seed:dev 不再把已有管理员的口令重置回默认值：环境变量里换了新的口令才换；被人停用的账号
  不会被重新启用；脚本的结果里不再带口令；管理员邮箱换过、用户名 admin 已被占用时改用邮箱 @ 前面的一段。
- 公开了试用账号的部署（AUTOBOM_DEMO_PUBLIC=true）里，试用账号不因输错密码而被锁；按来源地址的限流照旧。
- 验证码通道不能用时（没配邮件或短信服务，验证码也带不回来），注册入口、注册页与找回密码收起，
  登录页没有「短信验证码登录」页签；相关接口回 503 并带 code（email_unavailable / sms_unavailable）。
- 两份环境变量样例补上三个管理员变量；生产样例不再给管理员口令的占位值，没设就是没设。
- 词典新增 adm.users.reason.defaultPassword（中英），四条新提示补了英文。

用例：单元新增 9 条（默认口令的判定 3、试用账号的识别 1、通道能不能用 4、样例里的变量名 1）；
集成新增 launchAccountGuards 5 条；端到端新增 launchGuards（常规运行 1 条，关掉验证码通道的生产模式上 3 条）。
反向验证 17 处逐个改坏，集成用例全部报错。

* 工作台其余的界面文字接进词典

界面词典第三轮。工作台页面与公共组件里还写死的中文界面文字都接进了词典；由核心包给的叫法
（置信分级、未匹配原因、候选依据）有了六种语言；英文复核台的候选表收进面板；带数量的词条按数量取单复数。
没有数据库迁移，没有新的权限点、环境变量与审计动作。

接进词典（六种语言各 239 个键；英文、法文、德文另有单数词条 21 条）
- BOM 详情工作台（含「生成交付包」按钮与悬停说明）、上传表单
- 导出模板、导入配置、匹配方案、转化方案的列表、新建页与编辑器；从预设新建出来的名称与说明、
  空白模板的默认名称、工作表名与表头跟随界面语言（之前匹配方案不论界面语言一律写成中文）
- 复核台、匹配运行详情、报表页里的置信分级、未匹配原因与提示、候选依据 12 种；
  导出与匹配预设、导入目标字段、试跑表里的策略全称
- 换版对比、任务详情页、项目与客户偏好里最后几句写死的提示（对比失败、保存失败这类）；公共表格的空状态

取词的工具与守护
- translateOr（i18n/bilingual.ts）：词典里没有的键退回模块自带的中英叫法
- i18n/format.ts：随语言变化的并列、冒号、分号与括号
- matchingLabels.ts：候选依据按「类别 + 中文模板前缀」认出来再取词，认不出的原样返回；
  中文与核心包写下的原文逐字相同（单元用例逐条比）
- countText（i18n/dictionaries.ts）：数量为 1 时在英、法、德里取「键.one」，中、日、韩一律原词条；
  复核台、BOM 详情、翻页条与四类方案页面、换版对比的选项共 21 个词条给了单数；
  德语的试跑摘要里没翻的半句补上，法文、德文的试跑摘要按数量为 1 时也成立重写
- wiredText.test.ts 的清单扩到 43 个文件；dictionaryKeys.test.ts 多查六种语言占位符一致、
  countText 的词条都有 .one、.one 只放在有单复数的语言里且法文、德文各给了自己的；
  新增 enumKeys.test.ts（拼出来的键在六种语言里齐全）与 bilingual / format / countText / matchingLabels 的单元用例
- 端到端：tests/helpers/englishChrome.ts 采集可见文字、占位符、悬停说明、无障碍名称与可见下拉的选项，
  断言不含汉字；导出模板、导入配置、匹配方案、转化方案与复核台的替代料用例里各有一条英文用例，
  其中三处断言数量为 1 时的单数（1 sheet、1 record、First row），导入配置那一条断言改写后的统计一行

版式
- 英文复核台的候选表在 1280 宽下横向溢出 95 像素，收进面板（置信标记在空格处折成两行，中文的不折）

验证（本机）
- 类型检查 0 错误；lint 51 警告 0 错误（基线不变，改动的文件里没有警告）
- i18n 与架构守护的单元用例 11 个文件 150 条
- 端到端在重新构建之后、生产模式、一次性副本库上跑 14 个文件 58 条全过（含英文界面守卫、复核台、
  BOM 流程、换版对比、项目）；新加的单数断言第一次跑抓到翻页条丢了数字（显示成 record），已修

* 官网加「一起共建」入口、语言切换器只列中英，上传页的文件框换成按钮

发版前的门面收口，给第一次看到这个项目的人。

- 首页在「开源与部署」之后多一节「一起共建」：四张入口卡（提 Issue、贡献指南、开放 API、路线图），文字走词典、中英各一份，排成两行两列
- 官网页头的语言切换器只列有文字的中英（SITE_LOCALES）；工作台与登录页仍是六种
- 官网更正三处说法：候选来源是七个不是八个（流程说明里写明哪些是事后的加减分）、界面语言写明工作台六种而本站介绍页中英、本地试用的说明不再指向没有实测过的容器路径
- 上传页的原生文件框盖在一个走词典的按钮下面（选择文件 / 重新选择，旁边是文件名与大小），不足 1 MB 的按 KB 显示；点击、键盘焦点与必填校验仍落在原生文件框上
- 词典新增 17 个键（共建一节 15 个，文件按钮 2 个六种语言）
- 用例：单元 4 条（中英各一条词典完整性、四张卡的去向、官网的语言清单）；端到端 2 条（共建一节与切换器、真实点击文件按钮确认弹得出系统的文件选择框）；四处改动各改坏一次，新用例都报出来

* 开放集成台随后台语言显示

后台的开放集成台（/admin/integrations）是后台里唯一一处写死中文的自定义视图。整页改走词典、随后台语言（中英）切换：页头与三个配置入口、健康卡片、API 密钥表、API 用量面板（逐日、按接口、按密钥）、出站 Webhook 订阅、外部系统连接、双向追溯台账、投递日志，以及签发密钥、吊销、调整额度、测试推送、重放、测试连通这些操作按钮与它们的提示。

词典加 105 个键（六种语言）。英文叫法对照英文文档站已有的名字（Test connectivity、Test push、Alerted today、Export last 30 days (CSV)、Recent deliveries 等）；日期格式与「已提醒的额度档位」的分隔符按后台语言。

useAdminLocale 返回的取词函数支持第二个参数填 {name} 占位，与服务端的取词函数（i18n/language.ts）同一个签名；原来每次渲染都新建一个函数，现在按语言记住。

数据维护台与运维台没有动：它们的文字是组件里内联的中英两份、随后台语言切换，此前文档把它们写成只有中文是错的（上一笔文档提交里已经更正）。

没有新增集合、迁移、权限点与审计动作。

验证：类型检查（应用与文档站）0 错误；lint 53 警告 0 错误（没有新增）；verify:fixtures 87 个文件 601 条；生产模式端到端 i18n-rules、apiUsage、apiUsageOps、autoSync、goLiveReadiness 五个文件 27 条通过。

* 替代料需重点复核时，确认必须写依据

客户偏好「替代料需重点复核」此前只记录、不改变任何结果。现在它改变复核：
确认替代料（参数匹配、档位回退、描述关键词、料号模糊匹配找到的候选）之前必须写明核验依据，
依据记在这一行的确认记录上；批量确认与一键确认没写依据时，替代料行不动，并如实回报留给人工的行数。
原厂料号精确命中（含别名）与真值表的候选不受影响，驳回、待处理、忽略、手工绑定也不受影响。
拦截按客户此刻的偏好判断，不按运行当时的快照；批量接口的返回多一个 needsReason，一键确认接口多一个同名计数。

复核台：行列表给首选是替代料的行加标记，新增「替代料」视图与筛选入口；选中行说明是哪一种替代来源；
批量确认首选的确认框里可以写依据；确认全部首选候选之后提示留下几行。
复核队列在待处理行数下面标出替代料的行数；匹配运行详情新增「替代料行」一节（行数、来源分布、客户策略），
逐行的首选候选带标记。词典加 23 个键（六种语言）。后台客户表单里「替代料策略」的说明按实际行为改写。

版式：候选表的替代料标记另起一行、列间距收紧、过长的物料编码截断——1280 宽的中文界面里操作列仍放得下
（端到端加了断言）。英文界面的候选表在 1280 宽下要横向滚动，这一点改动前就存在，没有在这一轮处理。

用例：集成用例补上单行拦截（不写、只写空白）、批量如实回报与只写空白、复核台取数与「替代料」视图、队列计数；
关键断言带上短说明，给反向验证当判定串。端到端新增一份用例（六条）：队列与运行详情、复核台写依据、
批量与一键确认、客户允许替代料时的对照、英文界面、上传页选「不用方案」。

* 物料变更申请的页面入口、拟变更可见与审批通知

物料变更申请（清单第 121 节）：

- 治理页「变更申请」页签多一个「新建申请」入口：对话框里按四种类型（新建、修改、停用、合并）填，
  修改申请选了物料就按它当前的值预填、只提交改动的字段；物料详情页多「申请修改」「申请停用」，
  重复物料页签多「申请合并」，都是带着参数进这个对话框
- 列表每一行让审批人看得到改的是哪一条物料、要改成什么、谁什么时候提的。此前只有类型、原因、
  审批意见三栏，审批人看不到目标与拟变更内容。另加状态筛选与分页；通知里的链接定位到那一条申请
- 提交时核对拟变更内容（取值、挂的类目节点与制造商是否存在、物料编码是否被占用），修改申请只留下
  真正改动的字段；审批时再核对一遍，批不掉的如实拒绝，申请留在待审批、可以驳回。实测此前（旧代码）：
  审批「新建」申请时编码已被占用回 400「下面的字段是无效的： materialCode」，英文界面下也是这句中文；
  挂的类目节点被删掉之后回 500，把 SQL 语句回给了调用方
- 通知三类：待审批发给能审批的人，已通过 / 已驳回发给申请人（提交与驳回另发邮件），归在「审批」分类；
  这个分类的中文名从「四眼审批」改成「审批」
- 接口：GET /api/materials/change-requests 支持 page 与 limit；物料检索接口多带回主档上的几个字段；
  物料域的拒绝原因补上英文（此前一条都没有）；合并按钮补上确认框（文档一直写着有，代码里没有）
- 词典 78 个键（六种语言）；集成用例 4 条、单元用例 3 条。端到端、反向验证与文档在后面几笔提交

* 压测脚本、恢复时清理备份之外的对象、演示用的 Compose 覆盖文件

上线准备的收尾（验收清单第 128 节），上线部署计划第 6 节剩下的三行。

- pnpm loadtest：零依赖的压测脚本。若干虚拟用户登录后连续浏览，若干份示例 BOM 同时提交并
  等到全部到达终态，按口径给出通过与否（退出码 0 通过、1 未过、2 是准备阶段出错）。账号与
  口令从环境变量读（LOADTEST_EMAIL、LOADTEST_PASSWORD），默认只允许打本机地址。本机生产
  模式上 20 人浏览、20 份同时导入通过：页面 p95 189 毫秒，非预期状态码 0 次。
- pnpm restore -- --prune-objects：恢复并逐表核对通过之后，清掉对象存储里 raw/ 下不在这份
  备份包里的对象，用来把演示环境重置到备份那一刻。预演只列出不删；备份时跳过了对象、核对
  没有通过或对象超过 200,000 个一次列不完时不清，并在输出里说明。
- docker-compose.demo.yml：在生产部署之上把示例 BOM、物料库与真值表以只读方式挂进 web 容器。
- WEB_BIND：docker-compose.prod.yml 里应用端口绑定的地址，默认仍是全部网卡；前面有反向
  代理时设成 127.0.0.1。覆盖文件与这一项只核对过写法，没有在真实的 Docker 上跑过。

用例：backup 的单元用例多 4 条；备份恢复的集成演练多五步（本地目录），对象存储的集成用例
多一条对着真实 S3 的清理（配置了 S3_* 时才执行）。反向验证：清理 7 处、压测脚本的结论与
退出码 10 处（含 1 处对照），全部符合预期。

* 一条命令载入演示数据，上传页可以直接选示例文件，官网多一个在线演示页

- pnpm seed:demo：建试用账号（AUTOBOM_DEMO_EMAIL / AUTOBOM_DEMO_PASSWORD，
  只有普通用户权限、只看得到演示客户，建账号不发验证邮件）、演示客户与
  项目，导入三个规则文件并合并发布成一个版本，导入物料库与真值表，把
  示例清单里标了要预置的示例 BOM 走真实的导入与匹配导进来。幂等，
  只该在专门做演示的库里执行。
- 示例清单（test_bom/samples.json）：扫示例目录（AUTOBOM_SAMPLE_BOM_DIR），
  置顶的几份带行数与中英两条说明。两个接口 GET /api/bom/samples 与
  GET /api/bom/samples/{id}/file，要求登录且有「上传转化」权限点，
  地址里的 id 只认清单里有的文件。
- 上传页「用示例文件试一试」：选用、下载、换回自己的文件；界面文字
  六种语言；没有示例目录时不出现。
- 官网 /demo：只在 AUTOBOM_DEMO_PUBLIC=true 时存在，写出试用账号、五步
  引导与推荐的示例；「用试用账号进入」把账号带到登录页预填。
- 官网更正两处过时的说法（中英）：首页的流程说明与部署页的常见问题写着
  BOM 支持 .xlsx 与 .xls，导入器实际只认 .xlsx 与 .xlsm；首页的数字卡片
  写着 3 条异步任务队列，实际是 6 条。
- 环境变量示例与守护用例（变量名与 .env.example 一致、不带
  NEXT_PUBLIC_ 前缀）；单元 15 条、集成 11 条、端到端 2 条。

* 账号安全、我的 API 用量、报表与物料治理页面按界面语言显示

账号安全、我的 API 用量、报表与交付台账、物料数据治理四个页面，以及 BOM 详情页的外部系统同步条、任务详情页的
自动联动重试按钮，界面文字从写死中文改成走词典（六种语言各一份，共 243 个键）。没有数据库迁移。英文词条逐个对照
英文文档站已有的叫法（文档先于界面英文化），例如 Turn on two-factor authentication、Sign out everywhere、
Active sessions、Sync all。

顺带改掉的几处显示：交付状态、定时报表类型与启用状态、变更申请的类型与状态、制造商等级原先连中文界面里也直接
显示代码，现在显示叫法；报表里的未匹配原因从代码改成叫法；日期时间随界面语言（此前固定按中文格式）；并列项的
分隔符与物料合并的原因按操作人的界面语言。

核心包的完整度检查给「标准化参数」的两档缺项（少于 2 项 / 一项都没有）带上代码：两档共用一个字段，界面要靠代码
才能换成当前语言的叫法；物料治理服务的缺失字段汇总把代码带出来。

验证：类型检查 0 错误；verify:fixtures 86 文件 590 条；lint 53 警告 / 0 错误；生产模式端到端 32 条全过
（语言走查、上线就绪、用量两份、企业集成、自动联动）。

* 重复物料页签可以按制造商料号搜索

「重复物料」页签只列簇最大的 30 个，又没有检索：开发库里 73,890 条物料有 2,784 个重复簇，
前 30 个里基本找不到要处理的那一簇（新加的「申请合并」入口也就用不上）。
检测服务本来就支持按制造商 PN 的一部分过滤（参数一直没人用），页签补一个检索框：
表单 GET 到本页，tab=duplicates&q=…；没有匹配时说明一句，带「重置」。词典 3 个键（六种语言）



### 不兼容变更

* 对外的部署（NODE_ENV=production）拒绝文档里公开的默认口令。已经在生产环境里、
还在用默认口令的账号，升级后不能再用它登录，也不能再把它设成口令。先在环境变量里设
AUTOBOM_ADMIN_PASSWORD、执行一次 pnpm seed:dev 换掉口令；确实只在内部网络里试用的部署可以设
AUTOBOM_ALLOW_DEFAULT_PASSWORD=true 放行。
* Payload 自带的 POST /api/users/login 不再提供登录，一律回 404。
* 用它登录的脚本要改用 POST /api/auth/login（开了两步验证的账号带 totpCode）。

# 1.0.0 (2026-12-05)


### Bug Fixes

* honour the version label sent with Excel uploads to the open API

两套官方 SDK 的 Excel 导入（import_excel / importExcel）都提供 version_label，
但 POST /api/v1/boms/import 从来不读这个字段：调用方传了被悄悄丢掉，BOM 的
版本标识一律取文件名。补写开放 API 的使用规范、把 SDK 的参数与路由逐个对照
时发现。

- 受理时读 versionLabel（可选，不超过 200 个字符，超了回 422），记在任务的
  stagingStats 上并写进外箱的任务数据；Worker 建的 BOM 用它当版本标识，之后
  重试也从任务上取（重试路径本来就读 stagingStats.versionLabel）
- 不参与去重：Excel 仍按「文件内容 + 客户」查重，同一份文件换版本标识再传
  还是返回既有的 BOM
- 不带时行为不变，仍用原始文件名

验证（本地，开发库一次性副本）
- 集成用例 headlessAndIntegrations（任务接口返回受理时的版本标识；超长回
  422）与 apiUsageOps（Worker 跑完后 BOM 的版本标识就是上传时给的，同一个
  任务再跑一遍不变）共 15 条全过
- 反向验证 2 处都被抓到：受理时不记在任务上 → 任务接口那条断言挂；不写进
  任务数据 → BOM 版本标识那条断言挂；按 SHA-256 还原后全绿
- pnpm typecheck 0 错误；pnpm lint 53 警告 / 0 错误（零新增）

* make the Odoo addon install on 18 and become upgradeable

Odoo 插件 1.1.1 修两个问题（验收清单第 112 节），都是第一次在真实的 Odoo 上安装、升级时才发现的。

- 在 Odoo 18 上装不上：定时任务的数据文件里写着 numbercall 与 doall，这两个字段 18 已经删了
  （Invalid field 'numbercall' on model 'ir.cron'）。数据文件改为只写两版都有的字段，
  17 专有的「不限次数、不补跑」由安装钩子 hooks.post_init_hook 只在 17 上补。
- 从第一个版本起就升不了级：清单里的许可证写着 MIT。仓库用的是 Apache-2.0，MIT 也不是
  Odoo 认可的取值。Odoo 新建安装时不校验它（所以一直装得上），升级时清单的值经 write 写回
  模块记录才校验，报 Wrong value for ir.module.module.license 并回滚。改为
  Other OSI approved licence。

离线用例加到 43 条（安装钩子在 17 上写、18 上不动；定时任务数据文件里不再有两个专有字段；
清单里的许可证是 Odoo 认可的取值）。在本机从源码起的 Odoo 17.0 与 18.0 上：两版各从空库安装、
互操作端到端各 4 条全过；17 上 1.1.0 升级到 1.1.1、18 上同版本再升级都通过；把许可证改回
MIT 再跑同样的升级，两版都以同一个错误失败。插件 README 补上升级步骤与许可证说明。

* read the documented usage time zone variable in the startup check

v0.41.0 的发布说明与文档都写着「统计时区写错了回退 UTC，并在启动时告警」，
但启动校验（lib/env.ts）读的是 API_USAGE_TIME_ZONE（多一个下划线），服务
（apiUsage.ts）读的才是文档里的 API_USAGE_TIMEZONE，对应的单元用例又把
错误拼写钉死了，所以这条告警从 v0.41.0 起一次都没有触发过（服务照常回退
UTC，按哪个时区算日界没有受影响）。补写发版说明、逐项对照代码核实时发现。

- 变量名只在 lib/utils/datetime.ts 定义一次（USAGE_TIME_ZONE_ENV_KEY 与
  usageTimeZoneFromEnv），启动校验与服务都经它读
- 用例改钉文档里的名字，并加一条「与 .env.example 里写的同名」的结构守护
- Node SDK 注释里的拼写同步更正

验证（本地）
- vitest env.test.ts 6 条，加上用量相关的单元用例共 69 条全过
- 反向验证 2 处全部被抓到（把定义改回错误拼写；让启动校验去读错误拼写，
  即复现原缺陷），按 SHA-256 还原后全绿
- pnpm typecheck 0 错误；pnpm lint 53 警告 / 0 错误（零新增）

* reuse stored file records when an export repeats a storage key

对象存储的键由内容哈希、文件名和日期决定，而文件库的 storageKey 唯一。导出的工作簿里带着创建时间
（精确到秒，压缩包条目的时间是 2 秒精度）：同一秒内、内容相同的两次导出逐字节相同，第二次登记就撞上
唯一约束报错。导入任务在提交之后被队列重跑时正好落在这个窗口里（上一版记下的已知限制）。

- 文件库登记入口 ensureStoredFileRecord 移到平台层 lib/storage/storedFiles.ts（各业务模块都要用，
  它们之间不能互相引用）；两处同时登记同一个键时，后到的取回先到的那条
- BOM 转化导出与报价导出改为经登记入口复用记录（其余入口原本就在用）
- 回滚导入时，结果文件的记录还被别的任务或匹配运行引用就保留，只撤销这次导入自己的数据

验证：tsc 0 错误、lint 53 警告 / 0 错误、verify:fixtures 80 文件 / 542 用例全过；
集成 storedFilesReuse 4 条（新）、importRollback 16、quotations 14、apiUsageOps 12 全过，
相关的 12 份集成用例合跑通过；反向验证 4 处全部被抓到、还原后全绿。

* send the webhook test push only to the subscription being tested

补写接口文档时发现后台「测试推送」没有发给被点的那一个订阅。路由按「事件」选订阅
（复用了业务事件的那条查询），结果是测试负载发给了所有订阅了同一事件的全局订阅；
被测的订阅如果限定了客户，它自己反而一条都收不到。另外停用的订阅照常返回 200，
按钮上显示「已触发」，实际什么都没发。v0.27.0 引入这个接口时起就是这样。

- 投递服务加一个可选的定向参数，给了就只投递给这一个订阅（业务事件那条路径不变）
- 新增 sendWebhookTest，鉴权、订阅不存在 404、停用 422 都在服务里判断；信封带上订阅
  限定的客户，负载里带 test 标记、订阅 ID 与触发人
- 路由改成只做鉴权与转发
- 控制台的按钮按这一次的实际结果显示（已送达 / 未送达及原因 / 没有发出）

验证：集成用例 N8-03（两个全局订阅加一个限定客户的订阅：测 A 只有 A 收到、测 C 发到
它自己、停用回 422 且不发、404 / 401 / 403），反向验证 4 处改坏全部被抓到并还原，
typecheck 0 错误，lint 53 警告 0 错误（基线不变）。

* show the newest failed jobs first in the ops dashboard

运维台的「最近失败任务」取的是最早失败的 15 条（BullMQ getJobs 升序），失败任务积累超过
15 条之后新失败的永远看不到，与标题不符。自运维台上线（v0.26.0）起就是这样，这次是全量本地
模拟里一条集成用例翻车才暴露的：并行的用例文件在同一条队列里留下十几条失败任务之后，
「刚造的失败任务在最近失败里」这条断言不成立。

改为降序取最新的 15 条。集成用例 platformOps 改成对顺序有确定性的断言：连着造 16 条失败
任务，本用例的这些条必须倒序、最新的一条一定在窗口里，不受别的用例留下的失败任务影响。
把取数改回升序，恰好被这条断言抓到；还原后 9 条全过。

* verify the Odoo addon and live push against real Odoo 17 and 18 in CI

本机装不了 Odoo，此前插件只做过语法检查和对照官方源码的核对，服务端的 live 推送只对着替身验证。
新增 odoo 作业：用官方镜像在 Odoo 17.0 与 18.0 上各跑一遍真实互操作；暂不阻塞发版，稳定后再并入 release 的前置作业。
在试验分支上真跑之后修掉了三处只有真实 Odoo 才会暴露的问题。

- ci.yml 的 odoo 作业（needs quality，复用构建产物）：数据库用专用角色 odoo（Odoo 拒绝用超级用户 postgres 运行）、
  在步骤里用宿主机网络 docker run 官方镜像（Odoo 放进 services 时等不到角色建好就退出了）、把插件拷进容器并安装
  （odoo -d odoo -i autobom_plm_connector --stop-after-init，docker exec 不经过入口脚本，数据库参数自己带）、
  生产模式启动应用与 Worker、跑 odooInterop 端到端用例；失败时输出应用、Worker 与 Odoo 的日志（每条命令各自兜住）
- 插件在 Odoo 17 上装不上：manifest 的版本号写的是 18.0.1.0.0，而 17 只接受 x.y.z 或 17.0.x.y（adapt_version 直接报
  invalid manifest）→ 改为 1.0.0；离线用例加一条守住格式
- 落库模式下 Odoo 格式的返回丢了 external_line_id：结果是从 bom_rows 重建的，没有读 raw_data 里的行引用，
  插件一行都对不上、一行都不回写（只写了 BOM 级的匹配率）→ exportBomStructuredResult 读 raw_data 并带回 externalLineId；
  集成用例加断言守住；插件在「有结果却一行都对不上」时明确报错，不再悄悄成功，并记一条 INFO 日志（匹配 / 更新 / 替换 / 新建各多少）
- apps/web/tests/e2e/odooInterop.e2e.spec.ts：没有配 ODOO_INTEROP_URL 时整份跳过
  - 服务端 live 推送：首次 created、重推 updated；Odoo 里只有一条 mrp.bom，行被整批替换而不是累加，
    未匹配的行不写入，成品模板类型是 consu，台账记下 mrp.bom id（真实 Odoo 18 上已通过）
  - 插件回调：在 Odoo 里调 action_autobom_convert，行物料换成标准物料、来源物料被记下、解析出的料号在自己的列、
    Chatter 留痕；重复点击命中同一次转化，改了数量才触发新的转化
  - 清理：先按自建客户的 ID 把 BOM 查出来再按 ID 删，用例中途失败时插件那一路落库的 BOM 也不会留下
- 文档 contribute/ci（中英）：增加 odoo 作业与质量检查里的插件离线检查；协作清单第 101 节

验证：离线用例 6/6；集成用例 3/3（反向验证：去掉修复后 external_line_id 的断言失败）；推送那一条对着本机假 Odoo
在生产模式下跑通并清理干净；真实 Odoo：18 上服务端推送通过、插件可安装，17/18 的插件回写在修复后由本作业继续验证。



### Documentation

* prepare the v1.0.0 release notes

把 v0.32.0 之后累积的内容合成一个正式版本 v1.0.0。v0.33.0 到 v0.44.0 是十二个开发里程碑，
自 2026-12-03 起持续集成的作业无法启动，它们没有单独发布；这次连同之后的提交一起发版。

- 新增 v1.0.0 发布说明：相对 v0.32.0 的变化、升级步骤、两条不兼容的变化、提交与验证
- 十二份里程碑说明与总览改为「随 v1.0.0 发布」；总览补上漏登记的环境变量 ASYNC_CONVERT_MAX_ROWS
- 蓝图与 PRD 的状态同步（PRD v1.44 登记 v1.0.0）；文档站「提交规范与自动发布」改成 1.0 之后的口径
- README 指向 v1.0.0 发布说明；SDK README 里两套离线用例的条数改正（写的是 31 / 30，实测 33 / 33）
- 发版前在本机按持续集成同样的形状重跑了整套验证，结果写在发布说明里；单元测试里两条与时间有关的
  用例在机器负载高时被打断，已在单独的 test 提交里改成不依赖负载（断言不变）



### Features

* add api usage quota alerts, csv exports and retention

用量运营闭环：把开放 API 的用量与每日转化额度补成「看得到、会提醒、能留档」。

- 额度提醒。Worker 启动时跑一次、之后每 30 秒扫一遍今天有用量、启用的、设了额度的密钥，已受理的转化次数
  到了提醒阈值（API_USAGE_QUOTA_ALERT_THRESHOLDS，默认 80,100）就给密钥绑定的账号发站内通知与邮件，
  通知直达「我的 API 用量」。提醒过的阈值记在用量行的新列 quotaAlerts 上（第 38 条迁移），同一档在同一个
  额度下每天只提醒一次，额度调整之后按新额度再提醒，一次跨过几档只发最高的那一档。判断与认领在 platform
  模块（叶子模块，不引用通知模块），发通知在 Worker；认领是一条比较并设置的 UPDATE，多个 Worker 同时跑、
  同一轮重跑，同一条提醒只发一次；密钥已吊销或绑定的账号不存在、不是启用状态时不提醒、也不占掉这一档
- 「我的 API 用量」页（/account/api-usage），从账号安全页与提醒的通知进入；账号安全页加入口、侧栏标题走词典
- 用量导出 CSV。GET /api/v1/usage/export（任何作用域；密钥鉴权导出这把密钥逐日的用量，登录后导出自己名下
  全部密钥的）与 GET /api/admin/api-keys/usage/export（进入后台权限点，全体密钥含已删除的）；UTF-8 带 BOM、
  CRLF 换行，以等号、加号、减号、@ 或制表符、回车开头的文本前面补单引号
- 用量明细的保留期（API_USAGE_RETENTION_DAYS，默认 400 天，0 表示一直保留）：每轮维护的最后先查出 ID、
  再按 ID 分批清理，删掉了才留一条审计 prune_api_usage
- Excel 导入完成后把实际转化的行数回填到受理那一天（只加行数、不加转化次数）；任务上已有完成汇总时不再补
- 用量报表多 quotaAlerts（今天已提醒的阈值），名下报表另有 recordedDays；后台用量面板多「今日已提醒」一列
  与「导出近 30 天」；通知多两类（api_quota_warning、api_quota_exhausted）与「开放 API」分类，通知记录可带站内链接
- OpenAPI 加 /usage/export；两套 SDK 加 exportUsage / export_usage

* add async JSON BOM conversion and emit job event webhooks

同步的 Headless 转化接口单次最多 500 行、要在请求里等匹配跑完；文档里列出的 bom.import.completed / bom.import.failed
两个出站事件也从来没有真正发出过。这一轮补上这两块：新增异步 JSON 转化接口，并让后台任务在完成、失败、导出时发事件。

- POST /api/v1/convert/async（modules/integrations/services/asyncConvert.ts）：把行存成来源文件（application/json），
  建一条与 Excel 上传同一种 bom_import 任务，经事务外箱入队，返回 202 与轮询地址；单次最多 10,000 行
  （ASYNC_CONVERT_MAX_ROWS），要求 boms:write 作用域与 bom.import 权限。受理时给出可读校验：全部行缺少可匹配字段
  返回 422 并带 invalidRows 行号，方案 / 模板 / 项目不存在或不属于该客户 422，行号重复 422，超出条数或体积 413
- 去重：同一客户下带 Idempotency-Key 的请求（不论内容是否变化）只受理一次，没带键时按请求内容；重复请求返回 200
  与既有任务（任务已完成时带 bomFileId）。「查重 + 建任务」按去重哈希用会话级咨询锁串行化，同一个键并发到达只受理
  一次；等锁超时则退化为不加锁继续
- 导入 Worker 按来源文件的 MIME 分流：JSON 不解析表格，经 packages/importers 的 fromJsonRows 换成内置列头之后，
  与 Excel 走同一条 normalize → 暂存 → 正式行 → 匹配 → 自动导出 → 复核队列 → 通知流水线
- 出站 Webhook：任务完成发 bom.import.completed（任务、BOM、版本标识、来源格式、行数与匹配情况、结果文件）；
  失败发 bom.import.failed（只在队列重试用尽之后才发，中间几次不发，调用方不会先收到「失败」又收到「完成」）；
  导出 Worker 发 bom.export.completed（还有待处理行时 draft 为 true）
- 版本标识与来源：JSON 来源的 BOM 写入 versionLabel 与 source = api-json，重试与重新解析时沿用
- 导入任务完成时不再丢受理参数：Worker 完成时写入的汇总会整体覆盖 stagingStats，此前只逐项带回一部分，
  projectId、carryOverFromBomId 与「重新解析自哪份 BOM」（reparseOf）在任务完成后就从任务上消失了；
  现在先整体保留受理时写下的参数，再写本次的参数与汇总
- GET /api/v1/jobs/{id} 增加 inputFormat、versionLabel 与结果摘要 result（完成后的行数、匹配情况、结果文件）
- 接口收紧：同步与异步两条转化接口的 rowNo 在同一请求内必须唯一（没给的按顺序编号，重复返回 422）
- OpenAPI 规范与 Python / Node 两套官方 SDK（convert_async / convertAsync）同步更新
- 没有新增集合与迁移

验证：typecheck 0 错误、lint 53 警告 0 错误、verify:fixtures 396/396。用例与反向验证见下一笔提交。

* add auto-sync retry, stale webhook recovery and integration health metrics

补齐企业集成面向生产上线的故障自愈与可观测性能力。

- 在 modules/integrations/services/autoSync.ts 中新增 retryAutoSyncForJob 并开放 POST /api/v1/jobs/[id]/retry-auto-sync（要求 deliveries:write 作用域与 bom.export 权限），仅重跑上次失败的连接并保留已成功结果，同步更新 OpenAPI、Python / Node SDK 与任务详情页「重试失败连接」按钮
- 在 modules/platform/services/webhooks.ts 中新增 recoverStaleWebhookDeliveries（由 Worker 每分钟以 SKIP LOCKED 捞起超时 pending 投递）与 replayFailedWebhookDeliveries + POST /api/admin/webhook-deliveries/replay-failed（roles.manage 门禁与审计）
- 新增 modules/integrations/services/telemetry.ts 与 GET /api/admin/integrations/metrics，在后台 /admin/integrations 展示近 24 小时 BOM 转化、自动联动、Webhook 成功率与 API 密钥活跃度看板，补齐连接自动同步列、追溯触发方式列与一键批量重放失败投递按钮

* add open api usage accounting and daily conversion quota

开放 API 用量与每日转化额度（v0.41.0）：按天记每个 API 密钥的请求数、各接口请求数、被限流、
被拒绝、转化次数与转化行数；密钥可以设每日转化额度，超限回 429。此前接口调用方与运维都看不到
一把密钥用了多少，也没法给单个集成方设上限。

- 数据（第 37 条迁移）：新集合 api-usage-daily（每个密钥每天一行，(key, day) 唯一索引）；
  对密钥的关联可空并留 keyPrefix 快照——这一版 Payload 给关联字段的 onDelete 固定是
  set null，必填的关联会变成 NOT NULL + SET NULL，密钥有用量之后就删不掉。
  api-keys 加 dailyConversionQuota（留空表示不限）
- 网关计数（modules/platform/services/apiUsage.ts、apiKeys.ts）：鉴权通过记一次请求与接口名
  （接口名只认一张手写的路由表，认不出的记 other，密钥持有人没法往汇总里塞任意的键）；
  超过每分钟限流记「被限流」，缺作用域、已吊销、已过期、绑定账号停用等记「被拒绝」；
  用量写失败只告警、不影响请求本身
- 每日转化额度（withConversionQuota）：五个转化接口受理一次记一次。名额不在包装的入口占，
  而是转化逻辑确认「这次不是幂等重放」之后调用 reserve 才占（同步落库、异步 JSON 经
  beforeAccept 钩子，Excel 导入在路由里查重之后）——额度用完时重放照样拿得到既有结果。
  有限额的密钥在同一行上 INSERT … ON CONFLICT … RETURNING 原子累加，超限的那次回滚；
  受理成功补行数，占了名额之后失败归还；受理即计数，异步任务在后台后来失败不退
- 公开错误：额度超限的 429 在响应体顶层带 code = quota_exceeded，details 带 limit / used /
  day / timeZone / resetsAt / retryAfterSec，响应头带 Retry-After；每分钟限流的 429 同样带
  code = rate_limited 与 Retry-After。两套 SDK 按 code 分辨，不必解析文案
- 查询与后台：GET /api/v1/usage?days=7（1 到 90 天），密钥看自己的，登录的人看自己名下
  全部密钥的，互相看不到别人的；/admin/integrations 的密钥表加「每日额度」「今日用量」
  两列与就地调整额度，新增「API 用量」面板；签发表单可以填每日额度；新增
  PATCH /api/admin/api-keys/{id}（roles.manage，审计 update_api_key_quota 记从多少改到多少）
- 「一天」按 API_USAGE_TIMEZONE 的自然日（默认 Asia/Shanghai，写错回退 UTC 并在启动时
  告警），日界按时区的自然日求，夏令时那天 23 或 25 小时也算对；.env.example 加样例
- OpenAPI 加 /usage 与转化接口的 429；SDK 加 getUsage / get_usage 与
  AutoBOMQuotaExceededError，额度超限不自动重试（Retry-After 可能是几个小时）

* add price data import

价格数据批量导入（平台蓝图 4.11「成本与报价」第二轮的第一项，验收清单第 112 节）：
价格表、价格条目与汇率可以从一个 Excel 工作簿导进来，不必在后台逐条录。

- 导入器 packages/importers/src/excel/price-data：不碰数据库，认表、认列、格式校验与模板生成。
  工作簿最多三张表（价格表 / 价格条目 / 汇率），表名与表头认中文也认英文别名；
  同一个物料写几行就是阶梯价（后面的行可以只填最低数量与单价）。
- 写库 modules/quotation/services/priceImport.ts：只新增、不改动。编码已存在的价格表、
  同一张表里已有的条目、同一天已有的汇率都跳过并记下原因，所以同一个任务重跑、同一个文件
  再导一遍结果都一样，也不会悄悄改掉别人手工维护的价格。价格条目按条算，后面的行有校验
  错误时整条不写；写库期间握着一把咨询锁，两个导入任务不会同时写同一批价格表。
- 任务流程 modules/conversion/services/imports/prices.ts（队列任务 price-import）：每一行先落
  暂存 staging-price-records，通过校验的才写正式记录；任务结果按工作表分「新增 / 跳过 / 无效」
  并列出没有导入的行与原因；审计只记任务一条。一张表都认不出来的文件，任务直接失败。
- 入口：数据导入栏多一种类型「价格数据 Excel」与「下载模板」
  （GET /api/admin/imports/template?type=price_import）。上传、重试与导入栏的选项都是
  「数据导入」加「价格：维护」两个权限点（dataImportPermission 一处定义）；下载模板只要
  「数据导入」。
- 任务详情页：价格导入的结果画成表并逐行列出原因；「重试」对后台数据导入放开
  （服务层早已支持，页面上原先写死只给 BOM 转化）。
- 第 40 条迁移 20261206_070000_price_data_import：新表与枚举类型、文档锁关系表的一列、
  import-jobs.jobType 加 price_import、stored-files.sourceType 加 prices。
- 批量写入的上限 mapInChunks 从转化模块提到平台层 lib/db/boundedWrites.ts（原处改为转出）。
- 词典新增 20 个键（六种语言），另把重试提示改成现在的口径；应用内帮助中英各加一段。

验证：typecheck 0 错误、lint 53 警告 / 0 错误（零新增）、verify:fixtures 84 文件 580 条、
集成 priceImport 7 条、端到端 priceImport 3 条、迁移演练 94 项、反向验证 23 处全部被抓到。

* add the data maintenance desk with storage reconciliation and retention

数据维护台：平台蓝图 4.10 里一直待做的「数据维护」。此前对象存储只增不减，
文件库里登记着、对象却不在（或者反过来）的情况无从发现，任务外箱与投递日志也只增不减。

- 存储对账（lib/storage/reconciliation.ts）。当前存储位置上 raw/ 前缀下的对象与文件库的记录摆在一起比，
  分成对得上、孤儿对象、对象缺失、大小不一致四类，后两类只报告；登记不到 10 分钟的记录不判缺失；
  一轮最多核对 20 万个对象，超了写明没列完
- 孤儿对象回收（platform/services/storageMaintenance.ts），四道保险：只看 raw/ 前缀与当前存储位置
  （删除点再核一次）、先列对象后读记录、宽限期（系统设置，默认 7 天，只认 1 到 365 的整数）、
  删前按存储键复核。一轮最多删 1 万个，真的删掉了才写审计 sweep_storage_objects；
  每日维护是否回收跟着系统设置（默认关）
- 保留期清理（platform/services/dataRetention.ts）：已派发的任务外箱（默认 30 天）、已送达的
  Webhook 投递日志（默认 90 天）、90 天前已结束的维护记录；0 表示一直保留；
  先查 ID、放进事务、再按 ID 删，删掉了才写审计
- 维护记录（集合 maintenance-runs，第 39 条迁移；任务外箱的队列枚举加 maintenance-queue）：
  只追加、对接口只读，读取要 data.maintain 权限点；每轮一条，记类型、触发方式、状态、发起人、
  结果汇总、样例与错误
- 每日维护与人工发起（worker/maintenanceWorker.ts、platform/services/maintenance.ts）：
  第六条队列 maintenance-queue，每天 03:30 跑一轮（对账、按设置回收、按保留期清理，三步互不影响），
  启动 60 秒后发现最近 24 小时没跑过会补跑；人工发起经 POST /api/admin/maintenance/runs，
  记录与外箱同一事务，Worker 以比较并设置认领，一条记录只执行一次，发起回收必须带 confirm
- 后台 /admin/maintenance 与 GET /api/admin/maintenance（存储概况、对账结果与样例、保留期、
  最近 30 条记录，排队或执行中每 3 秒自动刷新）；入口在运维台与总览；任务监控多一条队列
- 系统设置加四项：孤儿对象宽限天数、每日维护时自动回收孤儿对象、任务外箱保留天数、
  Webhook 投递日志保留天数；取值只认范围内的整数
- 审计日志的叫法补齐 61 个动作、3 个模块（六种语言）；应用内帮助加「5.5 数据维护」

验证：tsc 0 错误、lint 53 警告 / 0 错误、verify:fixtures 83 文件 / 569 用例全过；
集成 dataMaintenance 10 条（本地回退与真实 RustFS 各一遍）；生产模式端到端 9 过 1 跳过（两种存储各一遍）；
反向验证 50/50；迁移演练 82 项，push-vs-migrate 与已知的 16 行逐行相同；
全量本地 CI 模拟第二轮 test:ci 138 文件 / 903 用例全过，端到端 生产模式端到端 143 过 4 跳过（零重试）。

* auto-sync converted BOMs to external systems and support async Odoo pushBack

给外部系统连接增加转化完成后的自动联动能力，并补齐 Odoo 异步接口的自动回写。

- 在 integration-connections 上新增「转化完成后自动同步」开关（默认关闭）、开启人与开启时间及迁移 20261204_130000_auto_sync_on_complete；钩子仅在开关由关变开时记录开启人，后续改其它设置不覆盖，关闭时清空
- 新增 modules/integrations/services/autoSync.ts，转化完成时在 importWorker 的同一个事务内更新任务状态并向事务外箱写入 export-queue/auto-sync-bom，由 exportWorker 按 BOM 加锁执行，运行时复核开启人状态、导出权限与客户范围，结果以单列 jsonb_set 回写任务、落审计与站内通知
- 三个连接器在追溯台账、审计与出站 Webhook 中写入 trigger（manual / auto）；Odoo 异步接口支持 pushBack 与 connectionId（要求 boms:write + deliveries:write），GET /api/v1/jobs/[id] 暴露 autoSync 摘要，同步更新 OpenAPI 与 Python / Node SDK
- 新增 external_sync_completed / external_sync_failed 站内通知类型与六语词典；BOM 详情同步条展示「自动」标，任务详情页展示自动联动面板

* convert large Odoo BOMs asynchronously and apply the result from the addon

Odoo 的同步转化接口要在请求里等匹配跑完、单次最多 500 行，整机 BOM 动辄上千行，
插件面对大清单转不了（同步链路实测 520 行约 21 秒）。

服务端新增 POST /api/v1/integrations/odoo/convert-bom/async。入参与同步接口共用
同一份载荷校验，行交给异步流水线，line_id 作为 externalLineId 随行保存；完成后取
odoo_json 导出，形状与同步接口返回的 odooBom 相同。单次最多 10000 行，不接受
pushBack，重复请求返回既有任务与导出地址。同步接口超过 500 行仍返回 413，提示改成
指向异步接口。两条异步接口共用读请求体与响应组装。

Odoo 插件升到 1.1.0，点 Convert with AutoBOM 时按行数自动选择接口。500 行以内当场
写回；超过时交给异步接口，请求里最多等 45 秒，等不到就把任务号记在清单上，由
Apply AutoBOM Result 按钮或每 2 分钟一次的定时任务写回。任务失败或在服务端被删掉时
清掉任务号并留痕，网络错误这类临时问题保留任务号。流程抽成注入传输层与时钟的
纯函数。写离线用例时抓到两个真实缺陷（待处理时读错返回值里的任务号、函数内给
下划线赋值让翻译函数变成未绑定的局部变量），一并修掉。

两套官方 SDK 增加 convertOdooBomAsync 与 convert_odoo_bom_async。插件的 API Key
另需 boms:read（查看任务、取结果）。

* expose prometheus metrics endpoint with scrape token and worker heartbeat

监控指标端点（v0.40.0）：给 Prometheus 这类监控系统一个标准的抓取端点 GET /api/metrics。
此前运维只有 /admin/ops 与 /api/health，看不到请求量、错误率、事件循环延迟、Worker 是否
活着与任务吞吐。

- 端点与鉴权（app/api/metrics/route.ts、lib/metrics/token.ts）：默认 Prometheus 文本格式，
  ?format=json 输出同样内容的 JSON，Cache-Control: no-store。鉴权二选一——抓取令牌（请求头
  `Authorization: Bearer <METRICS_TOKEN>`，至少 16 位，只放环境变量，先各自做 SHA-256 再
  timingSafeEqual）或登录且有「进入后台」权限点的会话；令牌不成立再查会话时先去掉
  authorization 头（这一版 Payload 会优先把 Bearer 头当成会话令牌去验）；没配或不足 16 位时
  令牌路径整个关闭，assertRequiredEnv 对过短的令牌告警
- HTTP 服务器层采集（lib/metrics/http.ts、src/instrumentation.ts）：订阅 Node 的
  diagnostics_channel，路径归一成最多 300 个路由模板，连接被掐断的请求靠 close 回落在途数
  并按 499 计。采集状态与注册表挂在 globalThis 上——Turbopack 把 instrumentation 入口与
  路由入口分别打包，同一个源文件在一个进程里有两份；register 里的运行时判断不能省，否则
  开发模式的 Edge 编译会去打包 node:diagnostics_channel
- 采集器（lib/metrics/collect.ts、registry.ts）：进程、HTTP、数据库、队列、Worker 五个平台
  采集器，外加集成与开放 API 的 24 小时聚合（由业务模块换算成样本经 extra 并入）；每个
  采集器带 3 秒超时并行跑，失败只把 autobom_metrics_collector_ok 置 0，端点照常返回 200
- Worker（lib/metrics/workerStats.ts、worker/index.ts）：createWorker 给每个任务包一层计时
  与统计写进 Redis；心跳键 90 秒过期、每 30 秒续期、退出时删除
- 运维台（components/admin/OpsView.tsx）：新增「监控指标端点」面板，配了令牌时给出一份
  Prometheus 抓取配置；.env.example 加 METRICS_TOKEN

无新增集合与迁移。

* record import failure and sync events in their business transactions

事件外箱收尾（v0.39.0）：把 v0.38.0 留下的三类尽力投递的出站事件接入事务外箱，
做到「业务状态落库 = 事件一定在外箱里」。

- 导入最终失败：markBomImportFailed 只有在队列重试用尽的最后一次才接收 failedEvent，
  任务置失败与登记 bom.import.failed 放进同一个事务，中间几次失败不登记（否则调用方会
  先收到失败再收到完成）；bom-files 与 matching-runs 的镜像状态保持独立、尽力而为
- 连接器同步成功：新增 commitSyncSuccess，追溯台账、审计与 integration.sync.completed
  放进同一个事务，Odoo / Jira / Confluence 三个连接器共用；upsertExternalLink 与
  findExternalLink 带上可选的 req 以便并入事务；一键同步的汇总审计与汇总事件同事务
- 自动联动：新增 commitAutoSyncOutcome，任务摘要回写与本次失败目标的
  integration.sync.failed 放进同一个原生事务，事务失败只告警；失败事件改在汇总落库时
  登记，失败连接重试只对本次仍然失败的目标发

后台「测试推送」仍是即时发送（测试工具）。无新增集合与迁移。

* record outbound webhook events in the business transaction

事务级出站事件外箱（v0.38.0）。此前出站 Webhook 在业务提交之后以 fire-and-forget
方式发送，进程在「业务已提交、事件还没发出」之间被杀就会丢事件。

- platform/services/webhooks.ts 新增两个登记入口 stageWebhookEventInTransaction
  （Payload 事务）与 stageWebhookEventInPgTransaction（原生 pg 事务），在调用方的事务里
  同时写入 webhook-deliveries（pending、attempts = 0）与 job-outbox
  （notification-queue / webhook-deliver，确定性任务号 webhook-deliver-<投递ID>），
  flushStagedWebhookEvents 在提交后刷出外箱
- deliverWebhookById 用 FOR UPDATE SKIP LOCKED 加 attempts = 0 原子认领，认领先提交再发
  HTTP；认领不到返回 skipped，重复派发只真正投递一次
- notificationWorker 新增 processWebhookDeliveryJob，notification-queue 分派 webhook-deliver
- 接入五个业务事件。bom.import.completed、delivery.created、bom.delivered、
  bom.review.approved 与 bom.review.rejected 和业务写入同事务；bom.export.completed 因
  导出文件写对象存储不在事务里，改为导出完成后的独立事务落库。审批事件顺带带上客户
- 补发路径与队列对齐。兜底任务认领时置 attempts = 1；批量重放对超时待发记录先认领、
  认领不到计为 skipped；单条重放对排队中或刚被认领的记录返回 409，后台按钮显示原因

bom.import.failed、integration.sync.* 与后台「测试推送」没有可同事务的业务写入，仍是尽力投递。
无新增集合与迁移。



### BREAKING CHANGES

* 后台「测试推送」（POST /api/admin/webhooks/[id]/test）只发给被测的那一个订阅，
停用的订阅回 422 且不发送；此前回 200，并且测试负载会发给所有订阅了同一事件的全局订阅（fa946b3）。
* 升级后 Worker 默认每天 03:30 跑一轮维护（启动 60 秒后会补跑一次），并按默认保留期删除
运行记录：已派发的任务外箱 30 天、已送达的 Webhook 投递日志 90 天、已结束的维护记录 90 天（固定）；
开放 API 用量明细默认 400 天后由用量扫描清理。要保留前两类，把系统设置里的保留天数改成 0。
v0.32.0 没有这些清理（v0.42.0、v0.43.0）。

# 0.32.0 (2026-12-03)


### Bug Fixes

* keep the Odoo addon idempotency key stable after conversion replaces the line product

推送前复核插件时发现 v0.32.0 里的幂等说明不成立：幂等键按行内容做哈希，而转化本身会把每一行的
product_id 换成标准物料——第二次点击时请求里的料号已经变了，哈希必然不同，每点一次都是一次新转化，
永远命中不了重放。

- 第一次把某一行的物料换成标准物料之前，先把原来选的物料记到 mrp.bom.line.x_autobom_source_product_id
  （只读、复制清单时不带过去）；组请求时按来源物料取料号与描述，工程师填的料号、数量、位号照旧
- AutoBOM 解析出的厂商料号写进新的只读列 x_autobom_resolved_pn，不再回写工程师填的 x_manufacturer_pn
  （它是转化输入，改了它就等于改了幂等键）
- 部件清单视图增加「AutoBOM Manufacturer PN」列，来源物料列默认收起
- 请求行与幂等键的计算抽成不依赖 Odoo 的纯函数，新增离线用例 integrations/odoo/tests/test_connector_payload.py
  （5 条，只用标准库）：回写前后请求内容与幂等键相同，改数量 / 位号 / 料号 / 清单 ID / 行数会得到新键
- 质量检查作业增加「Odoo 插件离线检查」：Python 编译、XML 良构与上面的用例

验证：离线用例 5/5；odoo-addon-check 对照 Odoo 17.0 / 18.0 官方视图源码 32 项 0 失败。
插件仍未在真实 Odoo 实例里安装运行过。

* make the Odoo addon installable on Odoo 17 and key its idempotency on line content

对照 Odoo 官方源码核对插件时发现：mrp.bom 表单里的部件清单在 17 是 <tree>、18 才改成 <list>，
视图继承的 xpath 写死了 /list//，在 Odoo 17 里定位不到节点，装模块时直接中止。

- xpath 改为 *[self::list or self::tree]，两版都能定位
- 幂等键纳入行内容哈希：同一份清单重复点击命中同一次转化；改了任何一行（料号、数量、位号）后再点才触发新的转化
- 厂商料号写到 product.product.x_manufacturer_pn（新字段，索引、不唯一），不占用有唯一约束的原生 barcode
- 自动创建的物料 type 取 consu（17 里旧的 'product' 取值已非法）
- README 补充「点击按钮后发生什么」「字段一览」「验证状态」

验证：用 lxml 对照 Odoo 17.0 与 18.0 官方 mrp 视图源码逐条核对视图继承（28 项，0 失败）；
反向验证换回旧 xpath 后 17.0 有 5 项失败、18.0 仍通过。插件仍未在真实 Odoo 实例里安装运行过。

* require deliveries:write for every API call that sends BOM content outside

Jira 建单与 Confluence 发布会把 BOM 内容写出 AutoBOM，却只要求 boms:read；
convert-bom 带 pushBack 时会往第三方 Odoo 写数据，却只要求 boms:write。统一收紧为与 odoo/push、
sync-all 相同的口径。

- POST /api/v1/integrations/jira/issues、POST /api/v1/integrations/confluence/publish 需要 deliveries:write
- POST /api/v1/integrations/odoo/convert-bom 带 pushBack 时同时需要 boms:write 与 deliveries:write
  （回写必然落库）
- authenticateV1Request 的 requiredScope 支持数组：逐个要求，报出缺的那一个作用域；账号权限同样逐个核对
- Jira 路由按结果返回 200（updated）或 201（created）

行为变化：只持 boms:read 的密钥调用 Jira / Confluence 两个接口，会由 200 / 201 变成 403。

验证
- 集成用例新增 5 条拒绝断言（直接调路由处理器，鉴权先于连接查找）：只持 boms:write 带 pushBack → 403
  且提示缺 deliveries:write；只持 boms:read 调 odoo/push、jira/issues、confluence/publish → 403 且提示缺
  deliveries:write；只持 deliveries:write 带 pushBack → 403 且提示缺 boms:write
- 反向验证 2 处：Jira 路由作用域改回 boms:read → 404 而不是 403；数组只检查第一项 → 200 而不是 403



### Features

* align Odoo push with real Odoo 17/18 models and make Jira issue sync idempotent

Odoo 的 live 推送此前按想象中的字段模型写数据，接到真实的 Odoo 17 / 18 会在建 mrp.bom 时失败；
Jira 每次调用都新建工单，重跑一键同步会堆出重复单。本轮对照两版官方源码逐项修正。

Odoo 推送（pushBomToOdoo）
- 成品按 default_code 查 product.template，没有就创建；mrp.bom.product_tmpl_id 在两版里都必填
- type 取 consu，17 里旧的 'product' 取值已非法
- 子件先在 product.product 里按 default_code 查、没有就建，再把 product_id / product_qty / sequence 写进 bom_line_ids；
  未匹配的行没有物料，不写入 Odoo
- execute_kw 的 {limit: 1} 必须放在第 7 个参数（kwargs），此前被放进了位置参数
- 追溯台账按连接限定：同一份 BOM 推到两个 Odoo 实例不再互相覆盖，也不会拿 A 实例记下的 mrp.bom id 去 write B 实例；
  台账里的 id 是纯数字才拿去 write
- 重推按台账里的 mrp.bom id write 并先清空原有行，远端已删除则重新 create；返回值、审计与出站 Webhook 都带 action
- sync-all 的逐连接结果同样带 action

Jira 建单（createJiraIssueForBom）
- 同一连接对同一份 BOM 已有未关闭工单时 PUT 原地更新标题、正文、优先级与标签（action=updated）；
  首次、或远端工单已关闭（入站 Webhook 回流到台账的状态）时才新建（action=created）

验证
- 集成用例里的假 Odoo 换成按 17 / 18 约束校验每次 RPC 的严格替身（type 取值、必填字段、write 目标存在、
  行命令形态、子件 product_id 已知），覆盖首次 create、重推 write、远端删除后重建三个场景；Jira 幂等三步
- 反向验证 3 处（type 改回 'product'、去掉 product_tmpl_id、重推改回 create）全部被抓出
- 端到端 enterpriseIntegrations 5/5（生产模式），补了重复调用返回 action=updated 的断言
- OpenAPI 规范的描述同步更新（其中 Jira / Confluence / convert-bom 的作用域说明对应下一条提交的收紧）

* gate external sync buttons on bom.export and report created or updated per sync

服务端对三个外部连接器都校验 bom.export，BOM 详情页的同步条却对任何能看到页面的人都给出按钮，
点了才得到 403。现在界面上这些按钮只对有 bom.export 的账号显示，没有该权限的账号只看得到追溯徽标
与 Odoo CSV 下载（读取接口，bom.read 即可）。

- BomExternalSyncBar 增加 canExport，连接同步按钮与「一键同步全部」按它显示；按钮文案「创建 Jira」改为「同步 Jira」
  （现在是建单或更新）
- 单个连接同步完成后的提示带上结果：已新建 / 已更新
- Confluence 发布与 Odoo / Jira 同一口径：返回 action（created / updated）并写进台账、审计与出站 Webhook，
  路由按结果返回 201 / 200；sync-all 不再用「版本号大于 1」推断 action
- OpenAPI 规范与中英文文档同步

验证
- 集成用例：Confluence 首次发布 action=created、再发 action=updated（3/3 通过）
- 端到端新增审计角色一条（有 bom.read、没有 bom.export）：同步条可见、追溯徽标可见、按钮数为 0、
  Odoo CSV 可下载；整份用例 6/6（生产模式）
- 反向验证：去掉同步条的 canExport 判断后，该条用例失败（按钮数 3 而不是 0），其余照常通过

# 0.31.0 (2026-12-03)


### Bug Fixes

* align headless SDKs with the v1 API contract and expose the imported BOM id

对照路由 schema 逐项核对、并用端到端用例对着真实应用逐方法调用后，修掉两套 SDK 的四处契约问题（离线单测用的是替身，这一类问题都测不出来）：

- convertOdooBom / convert_odoo_bom 把 BOM 放在了请求体的 odooPayload，而路由要求的是 bom（zod 直接拒绝）；改为 bom，并补上此前缺失的 ecoDiff / eco_diff。
- Python SDK 把没传的可选参数以 None 发出去（即 JSON null），而服务端的 optional 字段不接受 null，省略可选参数的 convert / match_materials / convert_odoo_bom 全部被 422 拒绝；请求层对顶层键过滤 None，与浏览器端 JSON.stringify 丢弃 undefined 的行为一致。
- exportBom 的 odoo_csv 响应是 CSV 文本，请求层解析 JSON 失败后返回空值；请求层增加文本响应支持并去掉开头的 BOM。

公共接口 GET /api/v1/jobs/{id} 增加稳定的顶级 bomFileId 与 bomStatus（按调用方客户范围读取）：此前异步导入的调用方轮询到完成后拿不到结果 BOM 的 id，文档与 SDK 写的上传、轮询、导出流程走不通。

SDK README 的作用域表按路由实际要求逐条修正。



### Features

* add one-call external sync, integration webhook events, and headless SDKs

新增一键全链路外部联动 POST /api/v1/integrations/sync-all：把一份 BOM 依次同步到该客户全部启用的 Odoo / Jira / Confluence 连接，逐项返回结果，单个连接失败不中断其余连接；BOM 详情页同步条在有两个及以上连接时显示「一键同步全部」，部分失败时逐条列出失败连接与原因。

出站 Webhook 新增 integration.sync.completed / integration.sync.failed 两个事件（第 35 条迁移给 enum_webhooks_events 加值；down 按 PostgreSQL 限制保留枚举值、只清理订阅了这两个事件的行），三个连接器成功后发 completed，sync-all 汇总时按是否有失败发 completed 或 failed。

新增零依赖官方客户端 SDK（integrations/sdk/）：Python 仅标准库、Node.js 仅内置 fetch，封装公共 API v1 全部接口，统一异常体系（认证 / 限流 / 重复上传 / 通用错误），各带 13 个离线冒烟用例。

# 0.30.0 (2026-12-03)


### Features

* add async Excel import API, Odoo PLM addon, and BOM external sync bar

新增 Headless 大文件 Excel 异步导入接口 POST /api/v1/boms/import（API Key 认证、SHA-256 幂等去重、PostgreSQL 事务外箱原子入队返回 202 Accepted），并同步 OpenAPI 3.1.0 规范。

同时新增可安装的标准 Odoo 17/18 PLM 模块（integrations/odoo/autobom_plm_connector/）、BOM 详情页外部系统一键同步与双向追溯条（Odoo / Jira / Confluence / Odoo CSV），以及事务外箱 Redis 瞬断有界超时降级防护，避免瞬断阻塞 HTTP 请求。

# 0.29.0 (2026-12-03)


### Features

* add headless BOM conversion API and Odoo PLM, Jira, Confluence connectors

新增 Headless API BOM 后台转化引擎与国际标准企业系统集成（Odoo PLM / Jira / Confluence）：
- packages/core 新增零依赖 Odoo mrp.bom/product.product/mrp.eco 与 Jira ADF / Confluence Storage XHTML 适配器
- 新增低耦合业务域 modules/integrations（integration-connections 与 external-links 集合及第 34 条迁移）
- 提供 /api/v1/convert（无状态实时转化与 Idempotency-Key 幂等落库）、/api/v1/materials/match、/api/v1/boms/[id]/export（json/odoo_json/odoo_csv）、/api/v1/jobs/[id] 及 Odoo/Jira/Confluence 全套集成端点，更新 OpenAPI 3.1.0 规范与 /admin/integrations 后台视图

# 0.28.0 (2026-12-03)


### Features

* complete go-live UX for 2FA, OIDC, integrations console, and cron reports

补齐 v0.28.0 生产上线全链路交互与后台自动化闭环：
- 登录页支持 2FA 动态码/备用码二次核验与 OIDC 单点登录入口，工作台新增 /account/security 账号安全中心（2FA 自助开关、一次性备用码与在线会话管理）
- Payload 后台新增 /admin/integrations 开放集成控制台（签发/吊销 API Key、OpenAPI 3.1 入口、测试与重放 Webhook）
- BOM 详情页新增「生成交付包」按钮；Worker 新增每分钟 Cron 自动调度定时报表（lib/utils/cronMatch.ts）与 ioredis 断链错误监听
- next.config.ts 增加生产安全响应头，官网 /deploy 路线图 12 项全部同步为已交付

# 0.27.0 (2026-12-03)


### Features

* add delivery packages, ledger, analytics reports, and scheduled reports

完成蓝图阶段 7 收官项 N7-03（交付包与台账）与 N7-04（三类报表与定时报表）：
- 新增只读交付台账 delivery-records 与定时报表配置 scheduled-reports 及第 31 条迁移
- 生成三页交付包 Excel（交付结果、匹配质量报告、未匹配与待补库清单），强制走四眼审批门禁与客户范围校验并写入台账和审计
- 实现运营、质量、人员三类统计指标聚合（含复核推翻率与补库建议）及定时报表邮件/IM 发送
- 上线 /reports 四页签工作台页面与侧栏六语导航入口

* add material categories, manufacturers, data quality governance, and change approvals

交付平台蓝图阶段 7 第一轮（N7-01 类目树/参数模板/制造商 + N7-02 数据质量/重复合并/变更审批）：

- `@autobom/core` 新增 `materials/governance.ts`：类目成环检测、参数模板继承合并、0–100 完整度评分与缺失/类型异常清单、重复 PN 归一化。
- 新增 `material-categories`、`manufacturers`、`material-change-requests` 三个集合（共 44 集合 + 1 全局），并在 `materials` 新增可选 `categoryNode` 与 `manufacturerRef`（附迁移 `20261203_180000_material_governance`，共 30 条迁移、基线 1599 行，`push-vs-migrate` 零意外差异）。
- 新增 `modules/materials/services/{governance,changeRequests}.ts` 与 6 组接口（`/api/materials/{categories,manufacturers,quality,merge,change-requests*}`），实现完整度评估、重复物料检测与事务内非破坏性合并（保留历史追溯）、主数据变更申请与防自审审批。
- 工作台新增 `/materials/governance` 物料数据治理页并在 `/materials` 顶栏提供入口。

* add public API v1, OpenAPI 3.1, API keys, and outbound webhooks

完成蓝图阶段 8 第一轮（N8-01 公共 API v1 与 N8-02 出站 Webhook）：
- 新增 api-keys、webhooks、webhook-deliveries 三个平台级集合与第 32 条迁移
- 提供 /api/v1/*（health、openapi.json、boms、boms/[id]、materials、deliveries、reports/analytics）统一鉴权（Bearer / X-API-Key / 会话）、客户范围交集收窄、作用域校验与滑动窗口限流
- 实现出站 Webhook HMAC-SHA256 签名（X-AutoBOM-Signature）、SSRF 防护、指数退避重试、投递日志与手动重放，并接入交付、审批与交付包事件

* add TOTP 2FA, OIDC SSO, session management, and auth rate limiting

完成蓝图阶段 8 收官项 N8-03（安全加固与企业集成）：
- 零外部依赖实现 RFC 6238 TOTP 双因素认证、AES-256-GCM 密钥加密落库与一次性备用恢复码，接入 /api/auth/login 二次核验且未通过即清除临时会话
- 实现在线会话查询、单条撤回、管理员强制全端下线（立即使既有 JWT 失效并审计）与并发安全原子会话签发
- 实现 OIDC/SSO 单点登录（仅环境变量配置、PKCE S256 + 签名 state Cookie + ID Token 声明校验 + 账号绑定/可选自动建号）
- 为登录与公共 API v1 接入滑动窗口限流并新增第 33 条迁移

* add transactional job outbox and close BOM job mutex across workers

交付平台蓝图阶段 6 第三轮（收官，N6-01 事务任务外箱与全链路 BOM 互斥锁）：

- 新增隐藏集合 `job-outbox`（共 41 个集合 + 1 全局配置）与迁移 `20261203_160000_job_outbox`（共 29 条迁移、结构基线 1512 行，`push-vs-migrate` 零意外差异）。
- 新增平台层 `apps/web/src/lib/queue/outbox.ts`（`enqueueInTransaction` / `enqueueInPgTransaction` / `flushOutboxById` / `flushPendingOutboxJobs` / `retryFailedOutboxJobs` / `loadOutboxStats`），将全部 8 处写库+入队入口（BOM 上传、重析、重跑匹配、合并与拆分、后台数据导入、重试、回滚受理、批量报价）纳入同一 PostgreSQL 事务；提交后立即 `FOR UPDATE SKIP LOCKED` 派发至 BullMQ，Worker 每秒定时中继兜底补发。
- `worker/importWorker.ts` 接入 `withBomJobLock`，与匹配、导出、回滚共同构成全链路数据库级 BOM 互斥锁。
- `loadQueueMonitor` 与 `/admin/ops` 展示外箱统计，`/api/admin/queues` 新增 `flush_outbox` 动作（需 `jobs.retry` 并记审计 `flush_job_outbox`）；6 语言词典补齐 2 键。

# 0.26.0 (2026-12-02)


### Features

* add admin ops console, system settings global, and BOM job mutex

交付平台蓝图阶段 6 第一轮（N6-02 任务监控与系统设置、N6-03 存储管理与系统诊断，以及 N6-01 数据库级 BOM 互斥锁）：

- 系统设置全局配置（`system-settings`）：新增集合配置与迁移 `20261203_140000_system_settings`（读取需 `admin.access`、修改需 `roles.manage`，保存自动失效 15 秒进程缓存并记审计 `update_system_settings`）；通过 `lib/settings.ts` 将站点名称、维护公告、自助注册开关、上传自动沿用开关、IM 推送总开关、默认复核时限、已读通知保留天数 7 项全部接线至页面、接口与 Worker。
- 后台运维台（`/admin/ops`）、队列监控与系统诊断：将监控与诊断服务沉淀至 `lib/queue/monitor.ts` 与 `lib/diagnostics.ts`，新增 `GET/POST /api/admin/queues` 与 `GET /api/admin/diagnostics`，覆盖 5 条 BullMQ 队列计数、按权限点（`jobs.read` / `jobs.retry` / `data.maintain`）重试与清理并记审计、存储按来源分布与 Top 20 最大文件对象浏览、以及应用/Node/PostgreSQL 版本、迁移状态、活跃 BOM 互斥锁与依赖健康诊断。
- 数据库级 BOM 互斥锁：新增 `lib/db/bomMutex.ts`（基于 PostgreSQL 事务级咨询锁 `pg_try_advisory_xact_lock`），防止同一份 BOM 被多个长任务并发处理（冲突返回 409）。
- 6 语言词典补齐 34 键，应用内帮助新增「系统设置与运维台」章节。

* add cross-platform backup and restore CLI with SHA-256 verification

交付平台蓝图阶段 6 第二轮（N6-04 备份恢复命令行工具，关闭 PRD §17.5 遗留项）：

- 新增平台层 `apps/web/src/lib/backup/`（`manifest.ts` / `pgTools.ts` / `objects.ts` / `service.ts` / `index.ts`），零业务模块依赖：
  - `createBackup`：流式 `pg_dump --format=plain --no-owner --no-privileges --clean --if-exists | gzip` 产出 `database.sql.gz` 并同步计算 SHA-256，全量导出对象存储（S3/RustFS 分页遍历或本地回退目录）至 `objects/` 并对照 `stored_files` 告警缺失，原子落盘带 16 张核心表行数快照与每对象校验和的 `manifest.json`（连接串脱敏，口令绝不落盘）。
  - `verifyBackup`：离线核对清单 Schema、gzip 魔数、SQL 与所有对象 SHA-256 并拦截路径穿越对象键。
  - `restoreBackup`：未传 `--yes`（且非 `--dry-run`）强制拒绝、恢复前必先全量校验、默认先重建 `public` schema 防止残留脏表，恢复后自动重新采集并比对迁移记录与 16 张核心表行数。
- 新增 `apps/web/scripts/backup.ts`、`apps/web/scripts/restore.ts` 并挂载至根与 `apps/web` 的 `pnpm backup` / `pnpm restore`；`.gitignore` 忽略 `/backups/`。

# 0.25.0 (2026-12-02)


### Features

* add BOM lifecycle state machine, freeze lock, and merge/split

交付平台蓝图阶段 5 第三轮（N5-03：BOM 状态机与合并拆分）：

1. 纯函数状态机核心（@autobom/core）
   - 新增 packages/core/src/bom/lifecycle.ts，提供 deriveBomStage（转化中 / 失败 / 待复核 / 复核中 / 待审批 / 待交付 / 已交付 / 已归档）、bomWriteLockReason（归档 > 已交付 > 冻结）、evaluateLifecycleTransition 与 availableLifecycleActions。
2. 集合、权限点与数据库迁移
   - 新增只追加集合 bom-status-transitions（共 40 个集合），扩展 bom-files 生命周期、冻结与来源派生字段（derivationKind、sourceBoms）并纳入变更钩子防绕过与删除守卫。
   - 新增权限点 bom.lifecycle（共 38 个权限点），预置给系统管理员与物料工程师。
   - 新增两条手写迁移（20261203_100000_bom_lifecycle_and_derivation 与 20261203_100100_bom_lifecycle_data，共 27 条迁移），通过 push-vs-migrate 比对与副本库 up/down/up 演练。
3. 生命周期服务与全链路只读写锁
   - 新增 modules/bom/services/lifecycle.ts，在 FOR UPDATE 事务内校验状态机、更新 BOM 并追加流转记录；交付前校验匹配完成、无待处理行与四眼审批通过，撤回交付必填原因。
   - 冻结 / 已交付 / 已归档写锁接入复核结论、跨版沿用、复核队列、四眼审批、行评论、重跑匹配、重新解析（另禁合并/拆分 BOM 重析）与导入回滚；归档 BOM 自动退出待复核与待审批队列。
4. 多文件合并、按行非破坏性拆分与工作台界面
   - 新增 modules/bom/services/mergeSplit.ts 及接口 GET/POST /api/bom/{id}/lifecycle、POST /api/bom/merge、POST /api/bom/{id}/split，支持同客户 2..20 份 BOM 合并与按行非破坏性拆分，保留行级 _origin 与 sourceBoms 追溯。
   - 新增 BomLifecycleBar 组件与 /bom/merge 页面，BOM 详情页接入生命周期栏、来源链接、合并入口、写锁禁用、原始行勾选拆分与时间线流转事件；同步 6 语言词典 48 键。

* add notification center categories and IM webhook channels

交付平台蓝图阶段 5 第四轮（收官，N5-04：通知中心与即时通讯渠道）：

1. 即时通讯 Webhook 渠道（lib/messaging）
   - 扩展 config/messaging.json 与 config.ts，新增 im 配置段（支持 none / mock / wecom / dingtalk / feishu，默认 mock 记入进程发件箱且不联网，Webhook URL 与加签密钥仅读环境变量）。
   - 新增 lib/messaging/imWebhook.ts，实现企业微信 Markdown、钉钉 HMAC-SHA256 加签与飞书 HMAC-SHA256 加签报文构造及发送（10 秒超时并校验各平台返回码），接入 pnpm messaging:check 核对。
2. 站内通知扩展与业务触发器（modules/notify + worker + review）
   - 通知类型扩至 13 类并归为四大分类（任务完成 / 复核协作 / 四眼审批 / 超期提醒），新增 bom_import_completed、bom_import_failed（链接直达任务详情）、bom_export_completed、bom_ready_for_review。
   - notifyRecipients 支持按业务事件单次推送 IM 且错误隔离；接入 importWorker、exportWorker、四眼审批与超期提醒。
3. 通知中心接口与页面
   - GET /api/notifications 支持 category / kind 筛选；新增 GET /api/notifications/channels 与 POST /api/notifications/test-im（需 admin.access 并写审计）。
   - /notifications 新增分类筛选、渠道状态栏与管理员一键 IM 连通性测试；同步 6 语言词典 20 键。

# 0.24.0 (2026-12-02)


### Features

* add BOM revision compare and cross-revision review carry-over

实现平台蓝图阶段 5 第二轮（N5-02 换版对比与结论沿用）：

- `@autobom/core` 新增纯函数换版对比引擎 `diffBomVersions`（`packages/core/src/bom/diff.ts`）：把同一客户新旧两版 BOM 的行逐级配对归为未变化 / 位号移动 / 变更 / 新增 / 删除；`parseRefdesTokens` 支持多种分隔符与 `R1-R4` 区间展开，比较忽略大小写与多余空白，结果确定性排序。
- `bom/services/versionDiff.ts`：对比查询 `compareBomVersions`（两份 BOM 都按当前账号访问控制读取，标出可沿用的行）与可对比列表 `listComparableBoms`。
- `review/services/carryOver.ts`：跨版结论沿用——在锁住目标 BOM 的事务里追加确认记录并同步候选标记、行状态、复核完成时间与四眼审批作废，审计 `review_carry_over`；已决行不覆盖、`reopen` 不沿用、旧版确认的物料在新版候选里缺失时降级为手工绑定、目标解析 / 匹配中拒绝。
- 新增 `GET /api/bom/compare`、`POST /api/bom/[id]/carry-over` 与工作台 `/bom/compare`；BOM 详情页「换版对比」、项目详情页「对比最新两版」、上传页「匹配完成后自动沿用」勾选（`importWorker` 在匹配完成后沿用）。
- 六语界面词典新增 36 个词条。

# 0.23.0 (2026-12-02)


### Features

* add customer projects, customer preferences and end-to-end linkage

实现平台蓝图阶段 5 第一轮（N5-01 项目与客户偏好）：

- 新增 `projects` 集合与迁移 `20261202_220000_projects_and_customer_prefs`（共 39 个集合、25 条迁移）：包含项目名称、编码（同客户下大小写不敏感唯一、留空自动派生）、所属客户、状态与备注；有下属 BOM 时拒绝删除或更换所属客户。
- `bom-files` 新增 `project` 关系字段（纳入 `guardReviewQueueFields`），保留 `projectName` 作为兼容冗余并在创建、复核分诊、项目改名时自动同步。
- `customers` 新增客户偏好字段（首选导出模板、首选匹配方案、替代料策略、优选品牌）及归属/状态校验；串联至 `resolveExportTemplateForBom`、`resolveMatchingProfileForBom` 与 `runMatchingForBomFile`（品牌偏好继承、`strict_pn` 自动禁用纯参数替代，运行快照留痕）。
- 新增 `/api/projects*` 与 `/api/customers/[id]/preferences` 接口，以及工作台 `/projects`、`/projects/[id]` 页面；BOM 上传页、重新解析、重试与复核队列全面接通项目归属与精确筛选。
- 六语界面词典同步补充 54 个词条。

# 0.22.0 (2026-12-02)


### Features

* add pre-publish simulation, golden benchmark gate and rule effectiveness

实现蓝图阶段 4 第二轮（收官：N4-03 / N4-04 / N4-05），无新增集合与迁移：
- packages/core/src/matching/benchmark.ts：compareRunOutputs（两份匹配输出逐行对比，归为丢失 / 首选变化 / 新增 / 分值变化 / 无变化，汇总匹配率与置信分布）与 evaluateBenchmarkGate（按匹配率下降阈值与最低基线判定并给出原因）；RowMatchSnapshot 可带首选候选的结构化依据。
- 发布前仿真：POST /api/rule-versions/{id}/simulate 在真实 BOM 上用线上版本与草稿各跑一遍匹配（只读），返回汇总、按严重度排序的逐行差异与草稿侧逐行快照（含依据）；后台规则版本编辑页生命周期条新增「发布前仿真」按钮与弹窗。权限 rules.read，指定的 BOM 按用户数据范围（范围外 404）。
- 黄金基准：12 条锁定样本走真实匹配管线、不依赖数据库，基线 10/12，锚点逐一核对；verify:fixtures 与 CI 每次运行守住匹配质量不回退。
- 后台「基准与规则质量」视图（/admin/benchmark）：黄金闸门、最近 15 次运行的置信与未匹配原因分布、规则有效性、按封装与按来源汇总；总览页头部加入口。
- 规则有效性：GET /api/rules/effectiveness 按运行所用规则版本归属，统计每条分类规则的命中 / 首选命中 / 人工确认 / 人工推翻与推翻率（按每行最新结论）；同一版本内同名规则合并成一行（×N），只凭规则名的历史命中归组不摊到每一条；simpleMatcher 在规则命中时把 ruleId 写进 scoreBreakdown.ruleHit。
- 真值记录按 inputSignature 前缀「客户名|」查询（真值表没有客户名字段），不会串到名字包含本客户名的另一个客户。

# 0.21.0 (2026-12-02)


### Features

* add pure matching core with confidence levels and unmatched reasons

实现蓝图阶段 4 第一轮（N4-01 与 N4-02）：
- 新建零运行时依赖的纯函数核心包 packages/core（@autobom/core），封装可插拔策略管线 runStrategyPipeline、相似度与确定性排序、高/中/低置信分级 classifyConfidence、10 类结构化依据 buildCandidateEvidence 与 7 类未匹配原因 classifyUnmatchedReason，并纳入 R2 架构守护与 Dockerfile 生产依赖裁剪。
- simpleMatcher 通过 findCandidatesWithDiagnostics 接入策略管线（原 findCandidatesForRow 签名与打分结果保持不变）；runMatching 将 confidenceCounts、unmatchedReasonCounts 与行级 normalized_data.matchingDiagnostics 落库（无需新增迁移）。
- 匹配运行详情、复核台（新增「低置信优先」一键排序开关与未匹配原因建议）、BOM 详情候选页签与导出模板数据源（resolved.confidence / row.unmatchedReason）全链路贯通；六语词典新增 8 项。

# 0.20.0 (2026-12-02)


### Features

* bundle import, matching and export profiles into conversion profiles

业务 BOM 转化高度自定义第四段（收官 · 全链路转化方案串联）：

- 数据与迁移：新增集合 conversion-profiles（共 38 个集合）与迁移 20261202_130000_conversion_profiles（按 Payload 外键规范通过 push-vs-migrate 零差异核对）；新增 modules/conversion/client.ts 供浏览器端使用。
- 领域服务与全链路透传：新增 conversionProfiles.ts（CRUD、写权限前置、同客户唯一默认、保存与执行两阶段三环节归属与启用校验、审计与 resolveConversionChain）；补齐 importWorker 对匹配方案与定制导出模板的透传并在 import-jobs.finalStats.conversionChain 记录实际方案链；上传、重新解析与重试全链路保留 conversionProfileId / matchingProfileId / exportTemplateId。
- 工作台界面与路由：新增 /conversion-profiles 列表与新建/编辑页、/api/conversion-profiles* 路由；/bom-import 上传页新增「转化方案」一键套用（选中自动填充三项且支持单项微调）；/import-jobs/[id] 展示实际方案链；补齐六语词典（33 键）与应用内中英帮助。

# 0.19.0 (2026-12-01)


### Features

* add customizable matching profiles with trial-run comparison

业务 BOM 转化高度自定义第三段（中间侧 · 匹配策略管线自定义，对接蓝图阶段 4 的策略管线部分）：

- 结构化策略 MatchingPolicy：新增 modules/matching/services/matchingPolicy.ts（Zod Schema、默认值 = 引入方案之前的实际取值、方案与环境变量合并、三套预设），把匹配器里散落在环境变量与写死常量里的候选数量、各项分值与阈值、策略开关与顺序收口成可保存、可按客户绑定、可试跑对比的方案；新建 modules/matching/client.ts 给浏览器端用。
- 匹配器注入：simpleMatcher.ts 的 31 处参数读取全部改为读策略（每处替换校验出现次数），findCandidatesForRow 入口解析一次策略、主候选按方案顺序产出并尊重开关、两个回退各看开关；新增 applyMaterialPolicy 做物料生命周期 / 有效物料过滤与优选制造商加分。
- 数据与运行时：新增集合 matching-profiles（对 REST 与后台只读）与迁移 20261202_120000_matching_profiles；新增 matchingProfiles.ts 服务（权限前置、客户范围、全局写限制、同范围唯一默认、方案解析优先级、审计）；runMatching 在运行开始前解析方案并把方案 ID / 名称 / 策略快照记进 matching-runs.stats；重跑路由与匹配 Worker 透传 matchingProfileId。
- 试跑对比：新增 matchingTrial.ts 与 POST /api/matching-profiles/trial，对一份匹配完成的 BOM 的前 50 行分别用基线策略与方案各跑一遍匹配器（只读），逐行对比候选并汇总变化 / 失去 / 新增行数。
- 工作台：新增 /matching-profiles 列表与 /new、/[id] 可视化设计器（预设、策略开关与顺序、按组排列的分值阈值、物料过滤与优选制造商、试跑对比面板）；BOM 详情页「重跑匹配」旁新增方案选择器；补齐六语词典（84 键）与应用内中英帮助。

# 0.18.0 (2026-12-01)


### Bug Fixes

* mark import-profiles list page as force-dynamic

补回 apps/web/src/app/(workbench)/import-profiles/page.tsx 的 export const dynamic = 'force-dynamic'：

- 此前整理该文件时误删该导出，导致无数据库环境（CI 质量检查与镜像构建）执行 next build 时尝试静态预渲染 /import-profiles 并连接 PostgreSQL 失败。
- 本地已通过指向关闭端口的 DATABASE_URL 模拟无库构建验证通过。



### Features

* add visual BOM import profiles designer and pre-upload parse preview

业务 BOM 转化高度自定义第二段（输入侧 · 导入解析可视化自定义）：

- 结构化导入规格引擎：新增 packages/importers/src/shared/importSpec.ts（并导出浏览器零依赖子路径 @autobom/importers/shared/import-spec），支持 Zod 校验、11 个标准字段的多列优先级/拼接映射与正则查找替换、5 种行过滤规则（含合计与中英文 DNP 不贴件标记）、按位号个数推导数量（支持 C1-C4 区间展开）、旧五列无损翻译与按表头自动推荐列映射。
- 同口径上传前预览：新增 packages/importers/src/excel/bom/preview.ts 与 POST /api/bom/import/preview，直接复用 bomImporter.parse / looksLikeBomHeader / applyImportSpec / normalize，保证预览与 Worker 正式导入零口径差；空规格自动套用建议列映射；文件只读解析并清理临时目录。
- 模型、迁移、服务与 Worker 接入：bom-import-profiles 新增 spec 与 description 列（迁移 20261202_110000_import_profile_spec），向下兼容旧五列；新增 importProfiles.ts 服务（权限前置、客户范围、同客户唯一默认、规范化空规格与审计）及 /api/import-profiles* 路由；importWorker 接入 applyProfileSpec 并记录 skippedByProfile。
- 工作台界面：新增 /import-profiles 列表与 /new、/[id] 可视化设计器（选真实文件即实时防抖预览、一键采纳建议、一键跳过合计与 DNP、一键位号推数量）；/bom-import 上传页新增「上传前预览解析」面板；补齐六语词典（57 键）与应用内中英帮助。

## 0.17.1 (2026-12-01)


### Bug Fixes

* pin websocket-driver and dompurify to patched versions

v0.17.0 发布当晚，main 上的「依赖漏洞审计」作业因一条当日新披露的严重漏洞转红：

- websocket-driver 0.7.5 → 0.8.3：新披露的严重（消息损坏与拒绝服务）与两条高危通告；经文档站的 webpack-dev-server > sockjs 引入，只用于 pnpm docs 开发服务器，不进生产运行时。
- dompurify 3.2.7 → 3.4.17：后台 Monaco 编辑器引入的十余条中危 XSS 绕过通告。
- 父依赖 sockjs（^0.7.4）与 @payloadcms/ui 的版本范围都不覆盖修复版，按既有做法钉在根 package.json 的 pnpm.overrides。
- 重新安装后 pnpm audit 回到 0 严重 / 0 高危（全量剩 2 低危 + 6 中危，--audit-level high 门槛通过）；typecheck、verify:fixtures、文档站构建与生产构建均通过；lockfile 只变动这两个包。
- 顺带登记 v0.17.0 已由流水线发布（发布提交 de78394）。

# 0.17.0 (2026-12-01)


### Features

* add customizable BOM export templates and visual designer

业务 BOM 转化高度自定义第一段（对接蓝图 N7-03 导出模板）：

- Schema、38 种数据源与 3 套预设：新增 modules/bom/services/exportTemplateSchema.ts（浏览器与服务端共用），支持 BOM 行字段、原始 BOM 列、标准化参数、智能交付物料（人工确认优先、回退第 1 候选）、指定名次候选、物料扩展参数、BOM 元数据、常量与模板拼接，内置 ERP 精简交付表、研发多候选核对表、标准 30 列 + 交付简表三套预设。
- 纯函数求值与 Excel 渲染引擎：新增 exportTemplateEngine.ts，导出 Worker 与工作台实时预览共用 evaluateExportTemplate；支持 4 种行模式（每行一条 / 展开候选 / 仅未匹配 / 统计汇总）、行状态过滤、5 种排序、列回退与默认值、文件名变量模板清洗、工作表名截断去重、冻结首行、自动筛选与斑马纹。
- 集合、迁移与导出链路：新增集合 bom-export-templates（对 REST 与后台只读）与迁移 20261202_100000_export_templates；新增 exportTemplates.ts 服务（权限与客户范围、全局写限制、同范围唯一默认、显式→客户默认→全局默认→传统 30 列回退、真实 BOM 预览与审计）；conversionExport.ts、exportWorker.ts 与 POST /api/bom/[id]/export 接入可选 templateId，未配置时 100% 沿用传统 30 列默认输出，四眼审批门禁不绕过。
- 工作台可视化设计器：新增 /export-templates 列表与 /new、/[id] 可视化模板设计器（零手写 JSON、多工作表、列顺序与数据绑定、内置示例/真实 BOM 实时预览）；复核台与 BOM 详情页新增按模板导出选择器；补齐六语词典、英文 API 报错与应用内中英帮助。

# 0.16.0 (2026-12-01)


### Features

* add four-eyes approval before delivery

平台蓝图阶段 3-5（N3-04），交付前由第二人审批确认：

- 权限与数据模型：新增权限点 review.approve（复核：四眼审批，共 37 个），预置给系统管理员与物料工程师；客户新增 reviewApprovalRequired（交付前需第二人审批，默认否）；BOM 新增六个受 REVIEW_QUEUE_FIELDS 变更钩子守卫的审批字段（reviewApprovalStatus、reviewApprovalRequestedBy/At、reviewApprovalDecidedBy/At、reviewApprovalNote），后台与 Payload REST 无法直接改写。附两条迁移（结构与枚举、内置角色授权），已演练 up → down → up 并完成结构比对。
- 审批服务与自动作废：在 modules/review/services/approval.ts 实现申请、通过、驳回与导出前核对，在 withLockedReview 行锁事务里写库并记审计；任何行结论变动（单行、批量、撤销、重新打开）或重新匹配经 syncProgressLocked 自动作废挂着或已通过的审批（无变化批量不作废）。
- 导出与下载拦截：新增 POST /api/bom/[id]/review-approval；POST /api/bom/[id]/export 与转化结果文件的 GET /api/stored-files/[id]/download 在审批未通过时一律返回 403（即使有 files.read 也不可绕过）。
- 通知、队列与工作台：新增三类通知（review_approval_requested / approved / rejected，申请与驳回另发邮件），直达复核台；复核队列与总览对审批人新增「等我审批」KPI 与 status=approval 筛选视图（排除申请人本人与参与过该 BOM 复核者），表格新增审批列；复核台与 BOM 详情页新增 ApprovalActions 审批条、原生模态驳回对话框与导出禁用说明；补齐六语词典、英文 API 报错与应用内中英帮助。

# 0.15.0 (2026-12-01)


### Features

* add row comments and questions to the review workbench

平台蓝图阶段 3-4（清单 N3-03）：复核时可以在某一行的下面留话，分两种——内部备注与对客户的提问。
只追加不改；提问可标已解决；可回复、可提及。

- 集合 bom-row-comments（review 模块）：bomRow、bomFile、customer、author、kind（internal / question）、
  body（最多 2000 字）、replyTo（限同一行）、mentions（被提及的账号）、resolvedBy / resolvedAt。对 Payload REST
  与后台表单只读；读取按客户范围，内部备注只有带权限点的人看得到。
- 权限点 review.note「复核：内部备注」（本版共 36 个）：内部备注要它，对客户的提问只要 bom.review。预置给
  系统管理员与物料工程师（迁移补的）；普通用户只看得到提问、也写得了提问。蓝图最初写的是 review.note.internal，
  按项目「域.动作」两段的约定改名。
- 服务 review/services/comments.ts：addRowComment（权限点 → 内容与类型 → 行存在 → 数据范围 → 回复的那一条
  → 被提及的人逐个核对 → 写入 → 通知）、listRowComments、resolveRowComment、listMentionCandidates。校验的提示
  都是可读的中文，接口层按请求语言取英文。审计记 review_comment / review_resolve_comment。
- 三条接口：POST /api/bom-rows/{rowId}/comments、GET /api/bom/{id}/comments、
  POST /api/bom-row-comments/{id}/resolve。
- 通知两类（notify 模块）：review_comment 给这份 BOM 的负责人（站内）；review_mention 给被提及的人（站内 +
  配置了 SMTP 时的邮件，正文带评论原文）。链接直达复核台里的那一行：notificationLink 认 rowId，复核台的页面认
  ?row=（没指定视图时按「全部」打开、直接选中那一行）。
- 复核台的评论区：处理记录下面是这一行的评论，行列表的状态下带着条数（有没解决的提问再加「待答 N」），
  快捷键 C 把焦点落到输入框、Ctrl + Enter 提交；类型用单选（没有权限点的人「内部备注」不可选），可以从名单里
  勾选提及。评论随页面一次取完（loadReviewWorkbench 多了 canNoteInternal、mentionCandidates、每行的 comments），
  添加与标已解决之后就地更新。词典键六种语言都给了；应用内帮助 2.6 节补上评论与提问（中英）。
- 连带：BOM 行与 BOM 的删除前守卫多了「行评论」；导入回滚多一种被拦的原因 hasComments；账号删除多一种被拦的
  原因「写过行评论」；权限矩阵加 review.note 的探针。
- 两条迁移：20261201_150000_row_comments（表、关系表、枚举、索引、文档锁表的一列、权限枚举加值）与
  20261201_150100_row_comments_data（把权限点补进系统管理员与物料工程师，只补给仍然有「复核：分派」的角色）。
  手写迁移先与「按配置推送出来的结构」比对，改正三处（关系表的列按目标集合命名、kind 的默认值、日期字段
  没有索引）之后新集合零差异。

验证（本机，最终代码上）：typecheck 0 错误；lint 0 错误；单元与夹具 49 个文件 304 条；单元 + 集成 74 个文件
484 条通过、3 条存储用例跳过；生产模式端到端 77 条通过；两条迁移在开发库副本上 up → down → up 演练通过，
开发库先备份再迁移（16 → 18），结构与全新迁移的库比对 0 差异；后台十一组走查（中文 257 条、英文 121 条）与
布局走查（28 页 × 4 宽度，溢出 0）通过；16 处反向验证全部抓到。

# 0.14.0 (2026-12-01)


### Bug Fixes

* explain the dashboard match-rate dash

工作台总览里「待确认工作清单」与「最近 BOM」的匹配率，在该 BOM 还没有已完成的匹配运行时显示为「—」，
此前没有任何说明。现在「—」带悬停提示（六种语言）：还没有已完成的匹配。

v0.12.0 起登记的遗留项「待确认清单客户列偶发显示成 —」至此查清：客户列不可能出现这个现象
（客户关系非空且有外键约束，库里没有孤儿行），当时看到的是匹配率列。

* give each migrate run its own migration batch

`payload migrate:down` 回退的是「最后一个批次」里的全部迁移，而这个版本的数据库适配器在执行迁移时按迁移名的字母序取「最新批次」：仓库里两个字母开头的迁移名（add-trgm-indexes、sanitize-audit-secrets）永远排在最后，它们在批次 2，于是此后每次新增的日期前缀迁移都落进批次 3。在开发库的一次性副本上演练复核队列的迁移时发现：down 一次退掉了四个迁移，把 2026-11-27 的「导入回滚」那对也退了（换到别的库只是批次号不同，性质一样）。

- `pnpm migrate`（scripts/migrate.ts）执行完之后把这次新增的迁移行归到「此前最大的批次 + 1」；`migrate:down` 按批次号倒序取最新批次，就只退最后一次执行的那一批。全新库上第一批本来就在批次 1，不需要调整。整理失败只在日志里告警、不改变退出码：迁移本身已经成功，批次号只影响 down 的回退范围。
- 整理规则放在 lib/db/migrationBatches.ts，单元用例五条（落进已有批次时改号、本来就对时不动、全新库、没有新增、开发模式那一行不计入）。
- 演练：开发库副本上 up → down → up，down 之后导入回滚那对迁移原样还在。

* judge regex backtracking by growth with length, not total time alone

回溯实原先只看总耗时：对抗性样本都很短，正常表达式瞬间跑完，整轮超过 150 毫秒判为严重回溯。
这在快的机器上会漏报——(a|aa)+$ 在 32 个字符以内只有三百多万步，快的运行器 150 毫秒内就跑完了。
本机（Windows、负载重）一直是「超时被拦」，持续集成修好之后第一次在 Linux 运行器上跑整套用例，
「灾难性回溯 (a|aa)+$ 被判为不可用」这一条就红了：同一个表达式在那边被判成了可用。

判定改成先看「随长度的增长」：样本按长度分短（≤12）/ 中（13–28）/ 长（>28）三组，取各组最大的单次耗时；
长的一组不少于 4 毫秒、且是中的一组的 6 倍以上，判为随长度急剧增长（这是更具体的原因，先于总耗时判断）；
机器快慢对两组是等比的，比值不受影响，下限排除微秒级的噪声。整轮超过 150 毫秒与超过 800 毫秒终止线程
两条不变。样本加了一档 40 次重复（最长 241 个字符），让指数级的写法在各档机器上都明显分开。

判定抽成纯函数 judgePerformance（不开线程），用例直接喂耗时时钟：平的不拦、急剧增长的拦、低于下限的
不拦、线性增长的也不拦、总耗时超了但比值不大也拦。线程实测的三条灾难性写法照常被拦、三条常见写法照常通过。
文档站「正则安全」一页同步说明了判定方式。

* keep admin styles out of cascade layers and return readable hook errors

后台定制的三处修复，都是把功能往 Payload 后台里搬的过程中暴露出来的。

样式：custom.scss 原先整体写在「payload」这个层叠层里，层的先后取决于样式表的加载顺序。
生产构建里自定义层排在 Payload 自己的层之前，同一条规则在开发模式与生产模式下表现不一致。
现在不再分层——未分层的规则优先于所有分层规则，不需要 !important，也不依赖加载顺序。

主按钮：Payload 3 的主按钮类名是 btn--style-primary，原先写的 btn--primary 并不存在，
「后台数据导入」与「重试」两个按钮因此没有样式。两个按钮改用 Payload 的类名；
品牌色改为在启用状态下覆盖 Payload 的按钮变量，禁用时仍是 Payload 的灰底。

钩子报错：删除守卫（记录仍被引用、用户有确认记录或导入任务时不可删除）与
「规则必须关联草稿版本」「已发布规则不可原地修改」原先抛的是普通 Error，
经 Payload 的接口返回 500 和一句笼统的提示。现在带 422 状态码，原因原样返回给操作的人。

* keep later sessions when the login stamp lands

登录成功后异步补记的「最近登录时间」原先用 payload.update：它把这个账号在操作开始时读到的
会话列表整表写回。补记是登录返回之后才执行的——密码登录之后约一百多毫秒内另一台设备刚好登进来
（例如紧接着的验证码登录）时，它刚写进去的会话就被旧快照冲掉，下一个请求即被判未登录。

怎么发现的：集成用例并行执行时，loginAudit 里「验证码登录」那条时过时不过。探针把顺序摆出来：
新会话写进去之后约 120 毫秒消失。线上受影响的只是多设备几乎同时登录的瞬间，没有数据需要修复。

改法：补记（stampLogin）只更新那一列，一条 UPDATE users SET last_login_at，不经过 payload.update。
钩子仍然不等待它——登录事务此时还开着，等它写完会互相等待。

回归用例 tests/int/loginSessions.int.spec.ts
- 用数据库行锁把这个交错摆成稳定的用例：先锁住账号的行，让补记读到最后登录时间的旧值之后卡在
  写入上，这时另一台设备的会话写进去，再放行。修复前这条失败在「卡在会话写入之间的补记」上，
  修复后通过（反向验证过）。第一版用例靠时序去撞，时过时不过，所以才换成这个写法。
- 另一条按真实入口走：密码登录后立刻验���码登录，等补记落定，新会话仍然有效。

* keep only the file name when a upload carries a Windows path

对象存储清洗文件名时只取最后一段，用的 path.basename：Windows 上它认反斜杠，Linux 上不认。
Windows 浏览器上传的文件名如果带着反斜杠路径（..\..\报告\导出结果.xlsx），在 Linux 上整串会被当成文件名、
反斜杠再换成下划线，存进去的成了 .._.._报告_导出结果.xlsx——集成用例「文件名里的路径被清掉」在流水线上
一直是这样失败的（本机是 Windows，同一条用例是绿的，所以一直没发现）。

改成先把反斜杠当成路径分隔符、再用 path.posix.basename 取最后一段，两个平台结果一致。没有越界风险
（反斜杠本来就会被换掉），只是文件名不对。

验证：本机起 rustfs.exe、按流水线的 S3_* 配置跑 objectStorage.int.spec.ts（六个用例全跑、不再跳过）与
importScale.int.spec.ts，全部通过。

* keep role lookups inside the caller's transaction and bound batch writes

修一处从权限点重构（213a9f9）起就存在的缺陷——有效行数二十行上下的 BOM 导入必败，任务报一串
「cannot begin transaction: timeout exceeded when trying to connect」，暂存一行都没写进去。
做阶段 9 的演示数据时撞出来（300 多行的 BOM），与报价无关，所以单独一笔。v0.13.1 不受影响。

原因（开发库的一次性副本上实测，单个写入 7～50 毫秒，17、18 个并发 160 毫秒完成，19 个并发卡满 5 秒）：
两件事叠在一起占满了连接池（20 个连接、取连接超时 5 秒）。
- 读用户文档时补查角色的 resolveRole 刻意不带 req（怕本地调用改写外层的 depth），另开一个连接；
  而导入的每一次写入都握着一个连接做事务，读回文档时按深度展开「暂存行 → 导入任务 → 触发人 → 角色」，
  正好走到这一次查询——每个写入都握着一个连接等第二个。
- mapInChunks 的写法是「每块 Promise.all」，块大小 200 / 100 并没有限制并发，一次放出去的写入比连接池还多。
握着连接的等第二个、排队的等第一个，5 秒后一起超时；刚好卡在边界时角色查询的超时被 catch 吞掉，
读出来的账号被当成没有任何权限。端到端用的样本只有 3 行，所以一直没有被发现。

改动
- resolveRole 查角色并入调用方的事务：传 req 的拷贝（query 也拷一份，createLocalReq 会改写 query.depth、
  换掉 context），事务标识照带，不再多占连接。角色不存在用 disableErrors 返回 null——findByID 的失败路径
  会把共用的事务回滚掉；其它故障照常抛出，不再吞成「没有角色」。改角色、删角色的守卫同样受益。
- mapInChunks 真正限流：同时在途的条数是 MAX_PARALLEL_WRITES（连接池 20 / 2 − 2 = 8，每条写入按两个连接
  留余量，再给同进程的其它任务留几个），块大小只是上限；结果与输入一一对应；一条失败就不再取新的条目，
  等在途的都结束再把第一个错误抛出，重试前的清理不会撞上迟到的写入。
- 连接池大小与超时抽成 lib/db/pool.ts 的两个常量，payload.config.ts 与批量写入共用。

验证
- 单元 7 条（限流与顺序、小块、失败后不再取；展开的角色不再查、带事务但不交出请求对象、角色不存在与
  出故障、读用户补出权限字段）；集成 2 个文件 4 条，其中 importScale.int.spec.ts 每次流水线导入 260 行
  （worker 的导入路径此前没有任何用例）。
- 开发库的一次性副本（先跑迁移）上全套集成 23 个文件 152 条，148 通过、3 跳过，唯一失败的是权限点矩阵
  （报价新增的 5 个权限点还没登记进那张表，属于阶段 9 的未完成项）。
- 反向验证 6 处（reverse-import-pool.sh）全部「改坏后失败在指定的断言上、还原后通过」。
- 修后探针 18 / 19 / 40 个并发写入 301 / 297 / 337 毫秒（修前 19 个 5041 毫秒）；typecheck 0 错误，
  改动文件 lint 0 错误，架构守护通过。

* keep tabular digits to workbench tables

工作台打磨里「表格数字等宽」原先是全局规则（table），官网也引入了这份样式：官网首屏的产品示意图窗口是定宽的，等宽数字比普通数字略宽，1024 宽时最后一列表头「状态」被挤出窗口（本机生产构建上的全站走查抓到，24 页 × 5 个宽度里唯一一处由打磨引起的裁切）。改成只对工作台的表格容器生效（卡片、面板、表格容器、信息条里的表格）。

* keep the home mock table inside its window on tablets

官网首屏的产品示意图窗口在 981–1180 宽时只有 440–535 像素宽，表格按原来的单元格内边距要 545 像素：最后一列的表头「状态」被窗口右沿裁掉。本机生产构建上的全站走查在 1024 宽抓到（改版时只量过 390 与 1440）。收小单元格内边距、截短编码与描述，981–1024 再收一档；用走查脚本在 981 / 1024 / 1100 / 1180 / 1280 五个宽度上量过，表格宽度与窗口一致。

* keep the rollback completion audit in the same transaction

导入回滚的完成审计原先在事务提交之后才写：任务先显示「已回滚」，审计随后补上。两步之间进程挂掉，这次回滚就没有完成审计；全新数据库上的端到端用例也在两步之间读到过「只有受理、没有完成」，重试才通过。

- 完成审计改进事务里，与状态更新同进同退：任务显示「已回滚」时审计里一定有这一条。recordAudit 新增可选的 req：传了就把审计写进调用方的事务，写入失败时不再吞掉错误（事务已经作废，让调用方的提交失败、整体回滚）。
- 写新用例时查出另一个问题：审计整体写不进去时，把任务记为失败的那次更新也会作废——它要经过集合的审计钩子，钩子在事务里写审计失败会让更新一起中止。任务于是永远停在「回滚中」，也不能重新发起。现在这次更新不经过审计钩子，失败的审计单独尽力写一条。
- 集成用例两条：只有完成审计写不进去时数据一条不删、任务记为失败，审计里是受理与失败、没有完成；审计整体写不进去时任务照样记为失败并写明原因。两处都做过反向验证（把完成审计挪出事务、让记失败的更新再经过钩子），对应用例失败，还原后 15 条全部通过。
- 文档：队列一页「导入回滚」的步骤同步（中英文）。

* let the rule version lifecycle bar follow the admin language

规则版本详情页的生命周期条自己读一次版本，用来显示处境说明与三类规则的条数，这次读取没有带上后台当前的语言。
处境说明是读取钩子按请求语言生成的，于是在英文界面下这一条说明是中文；发布按钮能不能点，
又是拿「说明是否等于当前语言下的『候选』」来判断的，结果完整的草稿在英文界面下发布按钮是灰的。
列表里的状态列走的是页面自己的请求，没有这个问题。

现在把插槽收到的后台语言传进这次读取，说明与按钮的判断回到同一种语言。
端到端补一条用例：英文界面下打开一份三类规则齐全的草稿，说明是英文、不含中文，发布按钮可点；
用例自己建草稿，跑完按 ID 清理。反向验证：去掉传进去的语言，用例失败（收到的是中文说明）。

这个问题是收尾时用英文界面重跑检查才发现的——此前规则版本那组检查只在中文界面下跑过。

* make rejection reasons follow the admin language

后台里的表单保存、行内编辑、删除确认走的是 Payload 自己的接口，不经过应用路由那一层「按语言查表」，
所以集合钩子抛出的拒绝原因一直是中文：英文后台里新建一条签名重复的真值，表单下面报的是中文；
经流转接口发布一份缺规则的版本，返回的原因也是中文。

现在钩子按请求里的后台语言从应用词典取词（i18n/language.ts 的 translatorOf，词典键在 adm.*.reason.* 下，
占位符写成 {name}），共十七条：真值表四条、算子与规则四条、规则版本六条、客户一条、用户页原有的三条。
默认语言仍是中文，中文原文不变；只有发布门槛的说明改用词典里已有的那一句（「缺分类规则，不能发布。」，
与列表状态列里的说明是同一句），原先接口里的「规则版本缺少分类规则，不能发布。」不再使用。

规则版本的复制合并与流转这两个应用路由同时服务后台：报错语言改为后台语言优先、工作台语言其次
（getAdminAwareLocale）。钩子在这两个路由的本地调用里抛出的是中文，路由这一层照旧查表，
查表里对应的英文直接取词典里的同一条，不再另抄一份。只为中文服务的 describePublicationProblem 因此没有调用方，删除；
它的单元用例改为断言结构化的原因码。

测试方面，单元新增取词函数与查表的用例，集成用例在三处各加一条「英文请求得到英文原因」，
端到端加一条「只切后台语言时，流转接口的拒绝原因是英文」。反向验证四处改坏全部被抓到。

* make truth-table hit selection independent of record order

真值表源文件里有 57 组输入签名相同的记录，它们只有「期望物料」不同。匹配时命中同一签名的多条记录，
此前取读到的第一条，取舍随记录的读取顺序变化。现在优先取绑定了期望物料的那条，都不绑定时才取第一条。

取舍逻辑拆成纯函数 pickTruthMatch，新增 3 条单元用例并做过反向验证（把判断代回旧逻辑，用例失败）。
源文件里的重复本身没有改动，是否去重由维护人决定。

发版基线见 docs/releases/2026-11-26-v0.13.1.md

* restore relationship dropdowns and unblock self-edit in the admin panel

两个问题都是把手写页面搬进 Payload 后台之后才暴露的，都与「业务路由接管了 Payload 的入口」有关。

一是后台的关系字段下拉加载失败。Payload 后台的关系下拉不用 GET 取数，而是 `POST /api/<集合>` 加方法改写头
（`X-Payload-HTTP-Method-Override` 取 `GET`），查询参数放在表单编码的请求体里（避开地址长度限制），
由 Payload 自己的 REST 层还原成 GET。客户、真值表、算子、规则版本、个人规则这五个集合的 POST 被业务接口接管后，
这类查询被当成创建请求：下拉一点开就报「发生了一个错误」，给用户选客户范围、给规则选版本时选不到任何记录。
五个路由的开头统一调用 relayRestQuery：识别出这类查询就还原成 GET 交给 Payload 的 REST 处理器，访问控制仍由集合把关。
端到端新增一条用例，按后台实际发出的请求形状断言能取到记录，并真的点开用户表单的客户范围下拉。

二是管理员在后台改自己的资料会挂死。审计写入原先不带 req，在另一个连接上写；而审计行的「操作人」外键要校验
用户行，这一行正被更新事务锁着，两个连接互相等待，请求永远不返回。审计写入改为带上 req、加入当前事务。
审计写失败时的处理相应分成两种。请求没有开事务时，审计只是一条独立的语句，失败只告警、不影响已完成的业务写入
（与原来一致）；请求在事务里时，这条失败的语句已经让事务无法提交，继续走下去只会得到一个更难懂的提交错误，
所以把真实原因抛出去，整次写入随之中止。原先两处「失败只告警」的钩子改由 writeAudit 统一处理。
新增集成用例，在显式事务里改自己的资料，用超时把「挂住」变成失败。

两处都做过反向验证——去掉转发后，端到端用例在状态码断言上失败；去掉审计写入的 req 后，集成用例按超时失败。

* retry the default rule version code when concurrent merges collide

复制或合并规则版本时，如果没有指定版本号，服务按「先查已有版本号、再取下一个空号」生成默认版本号。
查与插之间没有原子性：两个请求同时到达时会算出同一个号（例如都是当天的第 1 号），
后插入的那个直到写库撞上唯一约束才失败，报出来的是一句字段无效，看不出原因。

现在自动取号撞上唯一约束时重新取号再试，最多五次；试满仍不行，或者遇到的是别的错误，原样抛出。
调用方指定了版本号的情形不重试，仍按「版本号已存在」处理。

这个问题是在全新的数据库上跑完整测试时暴露的：两个集成用例并行执行、都不指定版本号，
同时算出同一个号。开发库里已有多个版本、时序也不同，一直没有碰到。
单元用例补了三条：撞车后取到下一个号、指定的版本号与别的错误不重试、一直撞车时试满五次为止。

* start the image with node directly instead of a corepack-managed pnpm

v0.13.0 的镜像用 corepack 提供 pnpm，而 corepack 把缓存放进调用者的家目录：构建时是 root，
运行时是非 root 用户，后者用不上缓存，pnpm start 这类启动命令会转而联网下载。现在 pnpm 是全局
安装的包，只供构建期与一次性运维命令使用；web、worker、migrate 三个服务直接用 node 启动，
与 package.json 的脚本等价并带上 NODE_OPTIONS=--no-deprecation，运行用户写成数字 1000:1000。

Dockerfile 通过 hadolint 零告警，两份 Compose 文件通过 compose-spec 规范校验。三条启动命令在本机
按 Compose 文件里的写法原样执行过：迁移在临时库上建出全部表，Web 健康检查通过，Worker 实际跑完了
导入、匹配与导出。镜像构建与 Compose 冒烟仍需在 GitHub Actions 上确认（本机没有 Docker）。

文档同步：镜像一节说明启动命令直接用 node；docker compose exec … pnpm … 不再带 --dir apps/web
（容器工作目录已经是 apps/web）。

* update frameworks and libraries to the patched releases

发版前审计生产依赖：已知漏洞 9 条严重、75 条高危，严重项就在两个框架上——Next.js 16.3.5
（图片优化接口与 use cache 的未授权远程代码执行）、Payload 3.84.1（认证集合的字段访问控制被绕过、
PostgreSQL 上的 SQL 注入、未授权更新文档、令牌字段处理、首次注册的远程代码执行）。

升到带修复的版本：
- Payload 全家 3.84.1 → 3.94.2；Next.js 16.3.5 → 16.4.6；React 与 React DOM 19.2.4 → 19.2.9
  （后两个是 Payload 3.94 的最低要求）
- nodemailer 7 → 10.6.2（自带类型，去掉 @types/nodemailer）；sharp 0.34.2 → 0.35.6；
  zod ≥ 4.6.7（应用与导入器包）；@aws-sdk/client-s3 ≥ 3.1182（不再带着有问题的 XML 解析器）
- eslint-config-next 16.4.6；vitest 与 @vitest/coverage-v8 4.1.12
- 父依赖没跟上的传递依赖钉在根 package.json 的 pnpm.overrides（共 18 条）：应用这一侧
  exceljs 带的 brace-expansion 与 tmp、Payload 带的 happy-dom 与 immutable；文档站构建链与
  测试工具链里的 tinypool、undici、ws、fast-uri、js-yaml、browserslist、cross-spawn、
  image-size、serialize-javascript、source-map-js、vite、postcss、nanoid、brace-expansion 5

结果：pnpm audit --prod 与 pnpm audit（含开发依赖）都是 0 严重、0 高危（生产依赖剩 18 条中危、8 条低危）。

行为与结构上的变化：
- 新迁移 20261201_090000_payload_security_upgrade：Payload 3.90 起用户表多一列
  reset_password_requested_at（找回密码限流；可空、没有默认值）。先在一次性空库上把「按配置推送」
  与「只用迁移」逐项比对，新版多出来的只有这一列；迁移在开发库的副本上演练 up → down → up。
  src/migrations/index.ts 顺带补登记漏掉的报价两条迁移（那份清单只给人看，执行不读它）。
- Payload 3.94 把 Node 的最低要求提到各版本的安全补丁版（^22.23.5 || ^24.22.3 || >=26.13.1）：
  根与应用的 engines 对齐；官网部署页的词典同步（README、文档站与 PRD 在随后的一笔 docs 里）。
- Payload 改密码后其它设备的会话作废、找回密码按账号限流；本项目没有 join 字段、API 密钥关着、
  业务文件不经 Payload 的上传通道，不受其余几处收紧的影响。
- 代码改动两处：lib/messaging/payloadAdapter.ts 里收件人的摊平（nodemailer 10 的地址类型允许多层数组
  与分组，补一条用例）；components/UserMenu.tsx 登出处的整页跳转加了带说明的豁免
  （eslint-config-next 16.4 新增的规则，这里整页跳转是有意为之）。payload generate:types 重新生成。

验证：typecheck（应用与文档站）0 错误；lint 0 错误（53 条存量 warning，与升级前持平）；单元与夹具
49 个文件 302 条通过；单元 + 集成整套在开发库的一次性副本上 73 个文件 469 条通过、3 条存储用例在
没配对象存储时跳过；文档站在加 overrides 前后各构建一次，388 个产物文件逐个比对哈希一致；生产构建
通过；生产模式整套端到端（连开发库的一次性副本）76 条通过；Payload 后台十一组浏览器走查中文 257 条、
英文 121 条通过；工作台布局走查 28 页 × 6 个宽度溢出为 0。开发库先整库备份并恢复演练，再迁移
（15 → 16，批次 8），各表条数不变，结构与只用迁移建出来的全新库逐项比对 0 差异。



### Features

* add cost and quotations (blueprint stage 9, first round)

平台蓝图阶段 9「成本与报价」第一轮（维护人 2026-11-30 批准：用贴近企业批量场景的 mock 数据）。从「BOM 转化」
延伸到「报价 BOM」：每一行都对上了物料之后，算出这份 BOM 的成本、卖价、毛利和可以换用的更便宜物料。

新的业务域 modules/quotation（第十一个模块，只引用 platform；架构守护的模块方向里它是一个新的非叶子节点）：
- 主数据四个集合：价格表（供应商价 / 客户协议价，一种币种、一段生效期，草稿 / 启用 / 归档——只有启用且在
  生效期内的参与计价）、价格条目（挂物料或只写制造商 PN；阶梯价数组、起订量、交期、自己的生效期）、汇率
  （人民币 / 1 外币，按日期）、报价条款（按客户唯一：币种、加价率、税率、有效期天数、贸易术语、付款条件、
  协议价格表；没录的客户用默认值）。后台「成本与报价」一组维护。
- 报价单 quotations 与批量任务 quotation-runs：新建、修改、删除一律关闭，只由模块的服务写入——生成、重新计价、
  发布、结论每一步先核对权限点与客户范围，再记一条带语义的审计。读按 quotes.read + 客户范围收窄。
- 计价是纯函数（pricing / build），读来源行单独一层（source）：每一行用已确认的物料，没有结论的行按当前
  第一候选先算、计在未处理里（发布时拦下），驳回与忽略的行不进报价；客户价优先、不加价，否则供应商价里
  按用量选档、按报价日汇率折成报价币种后取最低；卖价 = 成本 ×（1 + 加价率），合计算税。四种计价结果
  （已定价 / 客户价 / 缺价 / 未匹配）；按分类、供应商、币种的分布；降本建议。缺汇率在建单之前报出来
  （写明币种与日期），不会留下半份。
- 状态 draft → issued → accepted | rejected，草稿与已发布都可作废；只有草稿能重新计价；发布要求没有未处理的
  行、缺价的行显式确认（409），有效期在发布时按条款算；报价日与汇率快照留在报价单上。
- 批量报价（一次最多 200 份）与 Excel 导出（内部版带成本、毛利、降本建议；客户版只有卖价）走 quotation-queue，
  处理时逐份重新核对触发人的权限。exportFile 是最近的一份，exportHistory 留着历次导出——之前的文件不会被
  后一次导出顶掉，下载鉴权按两者查。
- 导入回滚多一条守门原因 hasQuotations（BOM 上有报价单之后不能回滚它来自的那次导入）；按集合名数，
  不让 conversion 反过来依赖 quotation。

页面与入口：/quotations（顶部四张卡片、批量报价面板、筛选、列表；地址带 run= 时刷新接着看同一个任务）、
/quotations/[id]（表头与合计、按权限点给的操作栏、历次导出、五个页签：明细 / 汇总 / 缺价与降本 / 汇率与来源 /
操作记录）、BOM 详情页的「生成报价单」。侧栏多一组「成本与报价」。词典加 140 多个键 × 6 种语言。

权限：五个新权限点（prices.read / prices.manage / quotes.read / quotes.create / quotes.issue，共 35 个）。
内置角色：系统管理员与物料工程师五个都有，只读审计员两个查看类的，普通用户一个都没有（报价单里有成本与毛利）。

两条迁移：20261130_090000_quotation（九张表、十一个枚举类型、报价单号用的序列、锁表六个新列、权限枚举
加五个值）与 20261130_090100_quotation_data（把五个权限点补给内置角色）。枚举值与数据修正按约定拆成两条；
在开发库副本上演练过 up → down → up；与「按配置推送出来的结构」逐项比对过，没有新的差异。

演示数据 pnpm seed:quotation（scripts/seed-quotation.ts，样本在 scripts/lib/quotationSample.ts）：六个客户、
九张价格表（含已归档、草稿与两张协议价）、一百多种物料、120 天 × 5 种币种的汇率、六块两百到四百行的板子
（走真实的导入、匹配与复核）、六份处于不同状态的报价单。全是编造的；幂等，重复执行不产生重复数据。
匹配按性能参数选中的多半是库里原有的物料，所以种子最后给选中的物料补价格（约 15% 故意不补，留一些缺价的行）。

两条实现上的约定，都写进了文档站的「编码约定」：
- 纯日期一律存成 UTC 零点（services/dates.ts，字段上挂 normalizeDay）。Payload 的日期字段收到 'YYYY-MM-DD'
  按服务器本地时间解析，东八区存成前一天 16:00，取前十位就差一天——集成用例抓到：报价日写 2020-01-01、
  读出来是 2019-12-31。
- 列表类服务遇到「授权客户范围、却一个客户都没授权」的账号直接给空结果（访问控制对整张集合是 403）。

验证：typecheck 0；lint 0 错误；单元 26 条；集成 13 条（权限点矩阵另加 5 个探针）；端到端 5 条；反向验证
15 处全部「改坏后失败在指定的断言上、还原后通过」；开发库已备份、迁移与种子。详见清单第 74 节。

* add in-app notifications and review reminders

阶段 3-2（平台蓝图 9.6）
- 新的叶子模块 notify 与 notifications 集合：每个接收人一条，只存类型、参数与链接，文案在读取时按界面语言渲染；
  读取只返回本人名下的记录，新建 / 修改 / 删除对 Payload REST 与后台关闭，标已读走应用接口
- 页头的铃铛（未读数每分钟轮询，点开是最近的十条，可逐条或全部标已读）与通知页（全部 / 未读）；
  窄屏下面板以页头为基准铺开、文字正常换行，不出屏幕
- 分派、替人释放时发站内通知；分派与超期另发邮件，没配 SMTP 时静默跳过，发失败不影响动作；
  通知一个接收人一次地写，某人写不进去（账号已被删）只记日志，不耽误其余的人
- Worker 在 notification-queue 上每小时检查一次：截止前 24 小时提醒一次，超期首次之后每天一次；
  提醒记录在 BOM 上，分诊改了截止时间就从头来；没有负责人时发给管队列的人；已读超过 90 天的通知自动清理
- 接口 GET /api/notifications、GET /api/notifications/unread-count、POST /api/notifications/read
- 架构守护加一条「叶子模块不引用业务模块」（platform 与 notify）
- 迁移 20261129_040000_notifications（通知表；BOM 表加两个提醒记录时间）

* add the review queue with claim, assign and triage

平台蓝图第 9 节、阶段 3-1（清单 N3-01，不含提醒）。匹配完成的 BOM 此前只能到 BOM 详情页一份份处理，没有人知道先做哪一份、归谁做、来不来得及。现在它们排成一队（一行是一份 BOM）：分诊定优先级与截止时间，领取或分派，最后一条待处理行有了结论自动算完成。

- 数据：`bom-files` 加项目、复核优先级（普通 / 高 / 紧急）、截止时间、负责人、分派人、分派时间、完成时间；`customers` 加复核时限（小时）。两条迁移：结构与数据修正分开（枚举新增值不能与使用它的数据修正在同一个事务里）。数据修正把三个权限点补给仍然有「人工确认」的内置角色，并给匹配已完成、没有待处理行的存量 BOM 补记完成时间——升级后它们不会堆在队列里。`migrations/index.ts` 补上此前漏登记的两条导入回滚迁移（`payload migrate` 按文件名发现迁移，这份清单只是给人看的）。
- 权限点（共 30 个）：`review.claim`（领取、释放自己领取的）、`review.assign`（分派、替人释放）、`review.triage`（分诊）。物料工程师三个都有；普通用户只有领取（限自己的客户范围）；只读审计员只看队列。
- 服务在 review 模块（`services/queue.ts`、`queueQuery.ts`）：权限点、数据范围、状态判断（已被别人领取 409、已完成 422）、负责人资格（启用、有人工确认权限、能访问这个客户）与审计集中在一处。每一次写入都在锁住这份 BOM 的事务里做：两个人同时领同一份、或几乎同时处理完最后两行时，后到的按先提交的结果判断，不会把刚记下的完成时间清掉。
- 口径：待处理行是已匹配或待确认的行；最后一条待处理行有了结论的那一刻记完成时间，之后重跑匹配又出现待处理行就回到待处理。匹配完成（导入与重跑两个 Worker）之后进入队列：没有截止时间的按客户复核时限算一个，没有待处理行的直接记完成；单行确认与批量确认之后同步进度。登记失败只记日志，不把已经成功的任务标成失败。
- 接口：`POST /api/bom/{id}/review-claim`（领取 / 释放 / 分派）、`PATCH /api/bom/{id}/review-triage`、`GET /api/review/queue`、`GET /api/review/assignees`。截止时间必须是带时区的 ISO 时间，不带时区的写法会按服务器时区解释。报错有英文。
- 守卫：`bom-files` 的变更钩子拦下绕过服务直接改队列字段（后台表单或 Payload REST），说明到队列里改；表单原样提交回来的值与空值直接丢掉，新建 BOM 时带上不受限。
- 页面：工作台 `/review`——六张数字卡、按负责人的工作量、八项筛选与四种排序（都在网址里）、进度条与超期标记、行内操作；分派与分诊用原生 `<dialog>`，不会被表格的滚动容器裁掉。总览加「待复核 BOM」卡片与清单上的负责人、截止时间两列；BOM 详情的信息条与工具栏接入同样的操作；上传表单可以带复核优先级、截止时间与项目（重试与重新解析沿用）；侧边栏加「复核队列」。没有「BOM：查看」权限点的账号看不到入口、卡片也不出。
- 词典六种语言各 72 个键；审计加「复核」模块与四个动作；Payload 生成的类型重新生成。

验证：typecheck 0、lint 0 错误、夹具回归 34 文件 206 条；全新库 Vitest 51 文件 329 条、端到端 57/57（生产模式）；迁移在副本上 up → down → up 并已应用到开发库；反向验证 7 处（另见后续的测试提交）。

* add the review workbench with batch decisions and undo

阶段 3-3（平台蓝图 9.4）
- 复核台 /review/[bomId]：左边行列表（待处理 / 全部、搜索、分页），右边选中行的候选、处理记录与折叠的字段；
  全键盘（上下选行、1–9 确认候选、B 手工绑定、R 驳回、P 待处理、I 忽略、O 重新打开、空格勾选、? 说明），成功后自动跳到下一行
- 勾选多行统一做一个结论，执行前弹确认框写明影响多少行，只动状态会变的行；执行后可以撤销——撤销是给同一批行追加「重新打开」
- 「重新打开」是第六种结论：行回到待处理，候选的确认标记清掉；重跑匹配时不沿用更早的结论
- 复核的逻辑从两个路由搬进 review 模块（decideRow / decideRows / undoBatch），一批行的写入在同一个事务里并锁住这份 BOM；
  正在重新匹配的 BOM 拒绝写结论；原有两个接口的路径、入参与返回不变，新增 POST /api/bom/[id]/review-batch
- 导出新增「人工确认结果」页；还有待处理行时提示并标为草稿
- 迁移 20261129_050000_review_reopen：action 加 reopen、加 batchId；顺带补上复核队列那次漏建的分派人索引

* configure email, sms and verification codes in one file

邮件、短信与验证码的提供方收口到 apps/web/config/messaging.json，仓库里的这一份固定是 mock：
不连任何外部服务，要发的邮件与短信只记进进程内的发件箱与日志，签发验证码的接口把验证码作为
devCode 带回。开发、演示、流水线不需要任何账号或密钥就能把注册、找回密码、验证码登录走通；
交付时把提供方切成真实的，再用 pnpm messaging:check 核对。

为什么改
- 维护人的要求：这一类设置全部用 mock，开发阶段不做真实的联网设置；设置放进 config 或 json 文件，
  交付时再逐项核对。
- 改之前靠十来个环境变量决定发不发，散落在三个文件里；Payload 的邮件适配器在启动时就建连接并验证，
  「不出网」其实靠的是一个开关；没有一处能看出「现在到底会不会发、还缺什么」。

配置
- 三层设置，后面的覆盖前面的：仓库里的 JSON → config/messaging.local.json（不入库；或者
  MESSAGING_CONFIG_FILE 指定的路径）→ 与旧版同名的环境变量（设了非空的值才覆盖）。
  口令与密钥只放环境变量，变量名可以在配置里改。
- 提供方：email.provider 是 mock 或 smtp，sms.provider 是 mock 或 aliyun；验证码的位数与可用时长、
  短信在服务侧的有效期也在配置里。配置写坏了（不是 JSON、值不合法）在启动时报告文件与原因。

统一出口（src/lib/messaging/）
- 应用自己的验证码邮件与复核提醒邮件、Payload 自己的找回密码 / 账号验证 / 解锁 / 后台邀请邮件，
  都从这里按提供方分发。smtp 与 aliyun 只在配置完整时才创建客户端；没配齐时消息被跳过、
  日志说明缺什么。
- devCode 只在「提供方是 mock、配置允许、不是生产环境」三件事同时成立时带回；选了真实提供方时
  永远不带回。生产模式下流水线要显式设 MESSAGING_EXPOSE_MOCK_CODE=true（ci.yml 与本机的
  生产模式跑法都已设）。
- Payload 的邮件适配器换成自己的，不再用 @payloadcms/email-nodemailer（它在初始化时立刻联网验证）。
- verify-code 路由里另写的一份核对逻辑删掉，改调 consumeVerificationCode。

交付前的核对
- pnpm messaging:check：列出当前生效的提供方、地址与缺项，标 ✘ 的让它以非零状态退出
  （可以放进部署脚本当门禁）；加 --send-email / --send-sms 才会真的发一条测试消息。
  逐项确认的清单在文档站「部署与运维 → 邮件与短信」。

顺带
- 表结构推送只对一次性库生效：PAYLOAD_DB_PUSH=true 只在连接串指向库名以 _push 结尾的库时才按
  集合配置推送，开发库、测试副本与生产库无论怎么设都不会被推送改坏。启动时对「生产环境还是 mock」
  给出警告。
- 清掉四个不再使用的依赖（@payloadcms/email-nodemailer、@alicloud/dysmsapi20170525、
  @alicloud/credentials、@alicloud/tea-typescript）；锁文件只删对应的几段，frozen 模式核对过。
- 注册页在 mock 下的提示文案改成「邮件提供方是 mock」（六种语言）；应用内帮助里关于表结构同步的
  两句同步更新。

* drive access control by permission points and roles as data

把按角色写死的权限判断换成「权限点 + 角色 + 数据范围」三层（平台蓝图 3.8，清单 N2-03）。角色变成数据之后，新增一个角色、调整权限点都在后台里完成，不需要改代码。

- 权限点：26 个 `<域>.<动作>` 定义在 `lib/access/permissions.ts`，类型即文档；判断权限只走 `can(user, 权限点)`，集合的访问控制用 `allow` / `scoped`，原先按角色判断的 66 处全部替换，`lib/access/roles.ts` 删除。
- 角色：`roles` 集合保存名称（中英）、编码、权限点、数据范围、是否内置与状态。四个内置角色由迁移写成预置数据（系统管理员 26 个权限点、物料工程师 22、只读审计员 9、普通用户 10）；系统管理员角色始终拥有全部权限，不能被削弱或停用。
- 账号改为关联到角色记录。读取时由读取钩子补出 `roleCode`、`permissions`、`dataScope`（不落库），所以改角色的权限点、改账号的角色、停用角色，都对下一次请求生效，不需要重启。
- 数据范围三种：全部数据、授权客户范围内的数据、本人创建或触发的记录。没有客户字段也没有归属字段的集合，受限的范围一律不给看。
- 后台：角色表单里的权限点是按域分组的勾选清单（每个权限点一行说明）；账号表单的角色下拉按后台语言显示角色名称；角色列表显示权限点条数、数据范围与内置标记。没有「进入后台」权限点的账号进不了 Payload 后台，页头与侧栏也不出入口；普通用户因此不再能进后台。
- 防护写在集合钩子里，后台表单、Payload REST 与应用接口共用，系统调用（导入、种子、迁移）不受限：
  - 角色的编码与「内置」标记创建后不能改；内置角色不能删除，还有账号在用的角色不能删除；
  - 非系统管理员调整角色时，不能给出比自己更多的权限点或更大的数据范围；
  - 只有系统管理员能分派系统管理员角色，也只有系统管理员能改动或删除系统管理员的账号；
  - 不能分派权限或数据范围超过自己的角色；
  - 任何账号不能改自己的角色、不能停用自己；
  - 没有「管理用户」权限点的账号改不了自己的角色、账号状态与客户范围，只能改用户名、手机号与密码；提交了这几项会以 403 拒绝并说明原因（Payload 对没有写权限的字段是悄悄换回原值、请求照样成功的）。
- 迁移 `20261127_040500_roles_as_data`：先在开发库的副本上演练 up / down / up，再整库备份后应用到开发库；迁移前后 7 个账号的角色逐一相同，各表条数不变。
- 顺带修掉自查时发现的一个提权漏洞：用户管理接口 `POST /api/admin/users` 原先只判调用方有没有「管理用户」权限点，建号却以系统身份执行、不经过用户集合的钩子，一个只有「管理用户」权限点的账号可以给自己造出一个系统管理员。现在两个用户管理接口都带操作人、不绕过访问控制；审计只由集合钩子记一条（原先一次操作记两条），管理员删别人的账号记 `admin_delete_user`，快照里的角色记编码而不是记录 ID。
- 路由因权限点不足而返回的 403 改为点名缺的权限点（`deniedMessage`），叫法与角色表单一致，中英各一份；规则版本流转与生命周期条里「仅系统管理员」的说法同样改成按权限点。
- 关掉 Payload 发现数据库不存在时自动建一个空库的行为（`disableCreateDatabase`）：连接串里库名写错时启动直接失败，而不是看起来像数据全没了；单元测试守护这一项。

* give every admin list a default sort, search fields and default columns

平台蓝图阶段 1 收尾。22 个业务集合在 Payload 后台的列表全部配置了按创建时间倒序、可搜索字段
（搜索框会提示搜索范围）与默认列；此前只有 9 个集合配置了默认列，都没有搜索字段与默认排序。
真实浏览器逐个核对：22 个列表都能打开，有搜索框、列设置与筛选，表头没有未翻译的文字。

阶段 1 的验收条目 N1-01 到 N1-07 全部完成，记录在验收清单第 60、61 节。

* give the Payload admin panel a branded, bilingual base

后台收敛到 Payload 的第一步（平台蓝图阶段 1-A）。27 个集合的标签全部换成中英双语，英文以界面词典
里已有的叫法为准；七个按技术名词命名的分组归并为转化 / 规则 / 主数据 / 组织 / 系统，验证令牌与
暂存记录从导航里隐藏。后台界面开启中英两种语言，判定顺序是 payload-lng Cookie、浏览器的
Accept-Language、中文；工作台的语言切换会同时写这个 Cookie。

首页换成自己的总览：待办、六项关键数量、系统健康、最近任务与最近活动，数字与工作台总览出自
同一份查询。八个主要的状态字段在列表里显示为带色调的徽标。设计令牌抽成独立的 tokens.css，
工作台、官网、认证页与后台共用；后台把 Payload 的中性色阶映射到应用的冷灰基调。

顺手修掉一个全站问题：浅色主题下状态徽标的文字对比度不达标（3.1 到 4.4），四个语义色各加深
一级后为 5.0 以上。工作台侧栏新增「管理后台」入口；开发者文档新增「后台定制」一页。

新增的端到端用例做过反向验证。验收清单第 60 节记录本轮的清单映射、验证结果与未完成项。

* make the Payload admin panel the only back office

后台页面只剩 Payload 后台这一处（平台蓝图阶段 2-6，清单 N2-02 的收尾）。手写的 7 个后台页面此前已经逐个迁入后台，这一笔把工作台里剩下的旧地址收掉，并给后台一个统一的入口。

- 旧地址永久重定向（308）到后台里的对应页面：/admin/users、/admin/roles、/admin/audit-logs、/admin/import-jobs、/truth-tables、/regex-patterns、/rule-versions，查询参数原样带过去。对应关系只有 lib/adminRoutes.ts 这一份：next.config.ts 从它生成重定向，工作台里跳进后台的链接（侧边栏、页头、工作台总览、我的规则、官网特色页、后台总览）也从它取。
- 删除 (admin) 路由组（七个页面、布局与加载骨架）与无权限面板组件。
- 任务详情页迁到 /import-jobs/{id}：它是工作台页面，普通用户也要能回来看自己任务的状态；/admin/ 下只剩 Payload 后台，旧地址同样永久重定向。能进后台的人从这一页可以直接打开后台里的同一条任务（那里还有回滚）。
- 后台统一入口 src/proxy.ts：没登录访问 /admin/… 转到工作台的登录页并带上原本要去的地址（next），登录后回到那里。全站只有工作台这一个登录入口，Payload 自带的登录页、退出页也转过去，只把它带的 redirect 当作要回去的地址。只看有没有会话 cookie，不校验令牌；创建第一个账号、找回密码、重置密码、邮箱验证这些页面不需要登录，不拦。
- next 只收站内路径（lib/auth/nextPath.ts）：//host、/\host 这类会被浏览器当成外部地址的写法一律不收，否则登录页就成了跳转到外站的入口；Payload 的登录、退出地址不是能回去的页面，取它带的 redirect，没有就回后台首页。
- 侧边栏：规则配置与后台管理两组的入口直接指向后台里的页面；任务详情页按能不能看到「导入任务」入口，高亮导入任务或 BOM 转化。
- 顺带删掉只被这些页面使用的东西：界面词典里 153 个键（六种语言共 738 行）、styles.css 里 7 处样式规则。架构守护的存量基线去掉已删除页面的两条，任务详情页的路径随之更名。

* move import jobs into the Payload admin panel

平台蓝图阶段 2 的第二步。导入任务在 Payload 后台里完成：列表沿用 Payload 的表格、筛选与分页，
任务类型显示成词典里的叫法并带进入详情的链接，新增错误摘要列；列表上方是「数据导入」条（规则、真值表、物料），
只对可写角色显示；详情页换成只读的一页——状态、类型、重试次数、触发人，失败原因（调用栈默认折叠），
来源文件、生成的 BOM 与转化结果下载，重试，以及暂存统计与正式写入统计。读取范围沿用任务集合的访问控制：
普通用户能打开自己触发的 BOM 转化任务、看不到重试，打不开范围外的任务。

任务只由上传与重试接口在系统层面创建，集合的 create 访问改为一律拒绝：后台不再出现「新建」入口，
也不能经 Payload REST 直接造出没有来源文件的任务（此前任何登录用户都可以）。

真实浏览器核对 22 项通过，并用「数据导入」条实际上传了一份规则文件：提示入队、Worker 处理完成、
生成的规则版本里有 2 条规则，测试数据按 ID 清理后零残留。端到端 36/36，集成 182 通过。
开发者文档「后台定制」补了四条约定（插槽要自己留边距、只由接口创建的集合、事件处理函数里的表单元素）。

* move the audit log into the Payload admin panel

平台蓝图阶段 2 的第一步。审计日志在 Payload 后台里完成查看：列表沿用 Payload 的表格、筛选与分页，
「模块」「动作」两列显示成界面词典里的叫法（而不是库里存的英文代码）；详情页换成专门做的一页——
操作人、时间、对象，变更前后的逐字段对比（新增、移除、修改分别标出，可切换只看有变化的字段），
上下文与原始记录。关系字段在快照里一边是 ID、另一边是展开后的对象时不算变化。

真实浏览器核对 15 项通过（中英文各自的列表叫法、行可点进详情、详情三块内容、没有页面报错）。
实现上的三条约定已写进开发者文档「后台定制」：只读对象的详情用编辑视图的 root 自定义组件；
服务端组件不能把函数作为属性传给客户端组件；自定义单元格要自己渲染标题列的链接。

* move the rule center into the Payload admin panel

真值表、算子库与规则版本三页在 Payload 后台里完成，功能不缺于原先手写的页面。
手写页面暂时保留并改用新的接口，下一轮做完永久重定向后删除。

真值表
- 输入签名改由集合钩子在保存前生成：客户与位号正则必填，签名相同的条目拒绝保存，并说明与哪一条重复。
  后台表单里直接编辑位号正则（它同时是标题列），分类、封装与备注在列表里就能改。
- 列表上方按客户切换，带各客户的条数；客户可以在页内新建，建完直接切到这个客户。

算子库
- 录入规则收进集合钩子，后台表单与接口共用：算子创建后不能改所属的规则版本，目标字段跟随名称，
  同一版本下同名同表达式的算子拒绝保存。
- 只有草稿版本下的算子可以修改和删除，已发布、已归档版本的算子整份只读。
- 表达式输入框下面是测试台，实时显示捕获到的分组；列表上方按版本筛选，默认停在草稿版本，
  启用状态在列表里直接切换；已锁定的版本提供「复制为新草稿」。

规则版本
- 不再允许手工新建，版本只由导入与复制、合并产生；只有草稿可以修改。
- 发布与归档走专门的流转接口，仅系统管理员可执行；集合钩子把关状态走向：
  草稿可以发布或归档，已发布的只能归档，已归档是终态。不满足发布门槛时返回 422，并说明缺哪一类规则。
- 读取时算出三类规则的条数、是否为运行采用的版本与一句状态说明。详情页顶部是生命周期条：
  状态说明、三类规则的条数（点进去就是该版本的规则列表）、发布、归档、复制与合并，操作都带确认。

其他
- 被 Payload 接管的旧路由删除（客户、真值表、算子、版本详情），统一走 Payload 的接口；
  保留下来的复制合并与个人规则两个路由，把 Payload 后台的关系下拉查询转发出去。
- 架构守护新增一条：客户端组件只能引用业务模块的 client.ts，否则 Payload 会被打进浏览器包。
  rules 模块补上这个入口，存量违规基线从 71 条减到 60 条。
- 客户保存前自动生成编码，名称重复（不区分大小写）时拒绝保存。
- 界面词典新增后台规则中心的中英文案；端到端新增规则中心页面一条，集成用例新增 7 + 3 条、扩到 6 条。

* move users and roles into the Payload admin panel

平台蓝图阶段 2 的第三步。用户与角色两个集合在 Payload 后台里完成查看与维护。

用户列表的角色列显示成界面词典里的叫法（而不是库里存的英文代码），状态列是徽标。表单分成「账号」与
「登录与验证」两页：用户名、手机号、角色、账号状态、客户范围在一页，邮箱验证时间、手机验证时间、最近登录时间
（只读）与认证方式在另一页。手机号与注册、验证码登录共用同一条大陆手机号规则。角色列表的编码列同样显示叫法，
权限矩阵一列只列出权限项的名称，完整内容在编辑页。

三条业务规则写在集合钩子里，后台表单与原管理接口共用。
其一，管理员建号时状态默认「启用」（自助注册才是「待验证」）。管理员保存为「启用」的账号，邮箱视为已验证，
新建与之后把待验证改成启用都算。不这样做的话，账号显示「启用」却登录不了——Payload 在登录时拦下未验证的邮箱，
后台里又改不了这个标记。管理员明确选了「待验证」「禁用」或「锁定」时不动验证标记。
其二，系统管理员不能把自己降级或停用，返回 422 与原因。只看本次请求是否真的改了「角色」或「账号状态」这两项，
改自己的用户名、手机号、密码照常放行。原先的写法连登录后更新最近登录时间都会拦下，登录因此失败。
其三，管理员创建、修改别人的账号，审计记 admin_create_user 或 admin_update_user（模块归「用户」），
带变更前后快照，与原管理接口写下的动作名一致；本人改自己的资料仍记普通的 update。

普通用户不能列出账号，也打不开新建表单（按角色用地址打开后台页面核对）。

集成用例三条（防自锁、启用即已验证、审计加入事务）。真实浏览器检查 17 项——用 Payload 的表单真的新建、编辑账号，
核对库里的值与审计记录，验证防自锁守卫，最后把测试账号按 ID 清掉。五处规则逐个改坏做过反向验证，
对应用例都会失败。

* polish workbench surfaces, tables, badges and focus states

工作台美化一轮（维护人 2026-11-30 的要求：功能够了、页面不够美观）。不动页面结构与叫法，只调共享元素的
质感——每一条都是全局规则，所有工作台页面一起受益，端到端用例依赖的类名、文本与层级都没有变。

- 焦点可见：键盘操作时链接、按钮、页签、复选框有一圈品牌色的焦点环（鼠标点击不显示）。此前只有侧栏入口有。
- 卡片：极淡的两层阴影（新令牌 --shadow-card，深色主题另有一份），在浅灰底上看得出层次；此前的单边框略显单薄。
- 指标卡：悬停轻抬一下，暗示可以点进去。
- 表格：表头吸顶（表格在自己的容器里滚动时表头不动）、隔行一层极淡的底色、数字等宽对齐、细滚动条。
  制造业办公风的「不换行 + 列宽拖拽」不变。
- 状态徽标改成胶囊形；主按钮带一层很轻的渐变与投影，按下时沉一下（页签不参与按下位移）。
- 下拉框自绘箭头，各种浏览器与深浅主题下一个样子。
- 页头：标题左侧一道品牌色的竖条，标题区与下面的卡片分开层次（加载骨架同一个结构）。
- 空状态自上而下极淡的渐变底。
- 报价单明细：描述列给足宽度（200–320px），一行描述不再折成三行；行高略收。
- 系统设置了「减少动态效果」时过渡与动画一律降到最短。

验证：typecheck 0、lint 0 错误；开发库副本上截了 33 张图目检——1440 宽浅色（十个页面 + 键盘焦点）、
深色（十个页面）、英文（六个页面）、390 宽（四个页面）。官网与认证页也引入了这份样式：它们自己的样式表
排在后面，同名规则以它们为准；整套验证里会再看一遍。

* rebuild the public site as a four-page website

官网从「首页 + 特色说明」重做成一个整体的站点：首页、产品、解决方案、部署与支持四个页面，
外加九个能力详情页。旧的 /features 地址永久重定向，书签与外链照旧能到。

为什么改
- 维护人的要求：官网不能是单一的 URL 页面，要有三四个子页面，能支撑后续再次重构、向下兼容；
  根页面的前端要更现代化、商务、偏简约细节。
- 改版前的样式是一份 1810 行的文件，首页、特色页、认证页的规则混在一起，响应式规则集中写在文件末尾，
  改一处要在两头找；首页只讲「上传 → 匹配 → 确认」，没有体现面向企业批量场景的定位。

站点结构
- 路由：/ 首页；/product 产品；/product/[slug] 能力详情（从 /features/[slug] 迁入）；
  /solutions 解决方案；/deploy 部署与支持。登录、注册、找回密码不动。
- 子页面登记在 src/lib/site.ts 一处（SITE_PAGES）：顶栏、页脚都从它取，当前页面的导航项带
  aria-current="page"。新增一个子页面只改这一处再建页面。
- 向后兼容：MOVED_SITE_PATHS 把 /features → /product、/features/:slug → /product/:slug 加进
  next.config.ts 的 redirects（308，与后台旧地址那张表并排）；锚点由浏览器保留，产品页沿用

* roll back import jobs and tidy the import lifecycle

导入任务有了回滚（PRD §6.2.12、§10.5.2，清单 N2-02 的最后一项功能）。原先只有 rollbackable 与 rolledBackAt 两个字段，没有任何实现，三个入口还一律把任务标成「可回滚」。

- 能回滚的任务：BOM 转化（含重新解析）删掉这次导入新建的 BOM 及其全部行、匹配运行、候选与转化结果文件，来源文件与暂存记录保留；规则导入只在这次导入新建了草稿版本、且版本仍是草稿时，删掉这个版本及其中的规则。真值表与物料库导入按业务键更新已有��录，没有改之前的快照，不可回滚。
- 守门条件：要有新权限点「导入任务：回滚」（预置角色里是系统管理员与物料工程师）；受限的角色只能回滚自己触达的客户名下的任务；任务已完成、没有在回滚中、没有回滚过；生成的 BOM 上没有人工确认记录（有人在结果上做过判断，不能连带删掉）；规则版本仍是草稿。受理时与执行时各核对一次，界面用同一个判断给出不能回滚的原因。
- 受理是一条「比较并设置」的 UPDATE，两个人同时点也只入队一次；执行在 Worker 里、放进一个数据库事务，任何一步失败就一条不动，原因记在任务上，处理之后可以重新发起；对象存储里的转化结果文件在提交之后才删。受理与完成各写一条 rollback_import 审计。
- 后台：任务详情的「任务操作」里多了一节回滚（先弹确认框，写明将删掉什么），显示回滚中 / 已回滚 / 失败与原因；列表与详情的状态后面带「已回滚」标记。
- 迁移两条：表结构（rollback_status、rollback_error、权限枚举值）与数据修正（把权限点补给两个内置角色，改正存量任务上的「可回滚」标记）。先在开发库的副本上演练 up / down / up，再做整库备份与恢复演练，最后应用到开发库。
- 导入任务记录不再能经后台或 Payload REST 修改：状态、统计、重试与回滚的字段只由上传、重试、回滚写入。

顺带收拢导入这条线的结构：

- 重试、后台数据导入、回滚的业务逻辑从路由搬进 conversion 模块的服务，三个路由只剩解析请求与返回结果；各模块提供自己的删除服务（匹配数据、BOM、草稿规则版本、确认记录计数），回滚只做编排。Worker 与路由改走模块的公开入口，架构守护的存量基线从 59 条减到 48 条。
- 重试前的清理改用各模块的删除服务：原先只清前 1000 行的候选，而且 BOM 会被「仍有匹配运行引用」的守卫拦下，半成品留在库里。
- 同一个文件在队列保留期内重复提交后台数据导入时，不再新建一条永远「排队中」的任务，返回上一次的那条（响应里带 duplicate）。
- 重试新增数据范围核对；重试、数据导入、回滚三个接口的报错语言改为后台语言优先。
- 删除前的依赖守卫：原因按后台语言取词，依赖项名称改成集中定义的中英双语（此前英文后台里会冒出中文），调用方在事务里时统计也落在同一个事务里；删草稿规则版本时分批删规则。
- 平台层新增 runInTransaction（在一个数据库事务里执行一组 Local API 写入）、deleteWhere / listDocumentIds（分批取 ID、分批删）、deleteObject。

* show day-only dates as plain dates in the admin lists

成本与报价里的纯日期字段（生效日期、失效日期、汇率日期、报价日、有效期至）在后台列表里只显示年月日：这些字段统一存成当天的 UTC 零点，Payload 自带的日期单元格按浏览器时区显示成「2026-04-01 08:00」，对一个只有日期的字段后面的时间只是噪音。新单元格 DayCell 直接取 ISO 串的日期部分，不经过时区；挂在 dayField 上，importMap 已重新生成。



### Performance Improvements

* write copied rule versions in bulk

复制 / 合并规则版本原先逐条经 Payload 新建规则：八百多条规则要三十秒上下，每条还要再写一行审计。现在规则在一个数据库事务里整批写入，实测复制一份完整的规则包（分类 83、封装 665、算子 64）从三十多秒降到 0.2 秒；中途任何一条出错整体回滚，不会再出现复制了一半的草稿。

- 规则的搬运放在 rules 模块（clone.ts）：读出来、按内容去重（与原来的签名规则一致），再按 Payload 的 postgres 适配器建出来的表结构整批写入（别名表一起写）。复制的是库里已有的规则，字段校验在入库时已经做过，这里原样搬运；每条规则不再各记一行审计，复制本身的追溯靠接口层那条「复制/合并草稿」审计（来源、条数、去重数）。
- 草稿的创建（来源核对、草稿身份、版本号取号与撞车重试）也从 matching 挪到 rules：规则版本是规则中心的实体。matching 不再提供这个服务，调用方（接口、集成用例）改从 rules 的入口取。
- 集成用例四条：三类规则原样搬运（含别名、启停、小数优先级、尺寸）；两个来源重叠时按内容去重；每张表一条插入语句；写到一半失败时整个事务回滚、目标版本里一条规则都没有。单元用例改用一个假的搬运函数测编排，去重规则另测。反向验证三处（去掉去重、调换两列、去掉事务），对应用例都失败，还原后通过。
- 文档：系统架构的模块表（中英文）。

# AutoBOM Release Changelog

## v0.13.0 - 2026-11-26（维护人：李桂奇）

面向公网与开源发布的平台版：官网与认证页改版、独立的文档站、全量 CI 与自动发布、可复现的生产部署编排；并修复在这一过程中查实的问题。发版基线见 [2026-11-26-v0.13.0.md](2026-11-26-v0.13.0.md)。

- **官网与认证页改版**：首页、特色说明页改为面向外部访客的商务风格展示（首屏、关键数字、处理流程、能力矩阵、追溯链路、角色分工、开源说明）；登录、注册、找回密码改为分栏布局；统一图标组件。手机宽度（390）下无横向溢出
- **侧栏层级区分**：一级分组与二级菜单在字号、字重、颜色上明确区分，菜单项带图标，当前项有竖条与底色；分组标题对深色底的对比度在浅色、深色主题下分别为 5.6:1 与 5.4:1
- **文档站（新）**：`apps/docs`（Docusaurus），中文与英文各 40 篇——快速开始、用户手册、API 参考、开发者文档、部署与运维、参与贡献。构建产物挂在应用的 `/docs` 下，也可发布到 GitHub Pages；链接或锚点失效会让构建失败
- **持续集成（重写）**：每次推送与 PR 执行质量检查、空库迁移后的单元与集成测试（含覆盖率，对着真实的对象存储）、生产模式端到端、生产镜像构建与 Compose 冒烟、依赖审计。另有 CodeQL、文档站发布两个工作流与 Dependabot
- **自动发布（新）**：合并到 `main` 且流水线全绿后，semantic-release 按提交信息（Conventional Commits）确定版本号、更新更新日志、打标签并发 GitHub Release；本地提交钩子与 CI 的 PR 标题检查保证提交信息合规
- **部署**：生产镜像以非 root 用户运行；`docker-compose.prod.yml` 编排迁移、建桶、应用与 Worker；开发用的 Compose 只负责基础设施。新增 `pnpm storage:ensure-bucket`
- **对象存储更换**：MinIO 官方镜像已从 Docker Hub 下架，自带的对象存储换成 RustFS；应用只依赖标准 S3 接口，不受影响
- **升级注意事项**：对外地址的变量名由 `NEXT_PUBLIC_SERVER_URL` 改为 `PAYLOAD_SERVER_URL`，仓库地址由 `NEXT_PUBLIC_REPO_URL` 改为 `REPO_URL`（带 `NEXT_PUBLIC_` 前缀的变量在构建期被内联，镜像运行时设置不生效）；已有的 `.env` 与部署配置请同步改名
- **修复**：详情页返回真实的 404；Payload 自带后台登录入口的失败审计；`pnpm migrate` 在非交互终端自动确认；三条导入命令补齐幂等策略——`pnpm import:truth` 不再每次多出 568 条重复的真值记录，`pnpm import:materials` 与 fast 版共用同一实现（按编码 upsert），`pnpm import:rules` 重复导入时复用已有版本，失败时任务都会置为失败；并发首次导入时规则版本的初始版本不再因版本号重复而失败；总览页、帮助页与 BOM 详情在手机宽度下的横向滚动
- **文档更正**：API 认证说明补充「带 Cookie 的请求必须来自可信来源」的规则与脚本调用的两种做法，全部 curl 示例已更正；快速开始的规则导入步骤、配置页的必需项按实际行为改写
- **社区文件（新）**：`CONTRIBUTING.md`、`SECURITY.md`、`CODE_OF_CONDUCT.md`、Issue 与 PR 模板、Codecov 与 SonarCloud 配置、GitLab CI
- **测试**：Vitest 175/175（v0.12.0 为 166），Playwright 35/35（v0.12.0 为 32）。全新数据库上按 CI 的流程完整执行一遍：迁移、建桶、测试、种子、生产模式启动、端到端，零跳过。全站走查 24 个页面 × 8 种宽度（390 到 1440）无溢出、无裁切。PRD 升至 v1.7

## v0.12.0 - 2026-11-25（维护人：李桂奇）

官网特色说明、正则实时预览、个人正则规则与普通用户的任务跟进；同时修复多账号转化矩阵和界面走查发现的问题，其中包含一处页面级越权。发版基线见 [2026-11-25-v0.12.0.md](2026-11-25-v0.12.0.md)，转化验收矩阵见 ACCEPTANCE-MATRIX-2026-11-25.md（维护者的内部文档，不随公开仓库提供）。

- **官网特色说明（新）**：首页新增特色区块；`/features` 按三类列出 9 项能力，每项有详情页。中英双语，其余语言回退英文
- **正则实时预览（新）**：共享算子库与个人规则的新建、编辑表单带测试文本框，实时显示匹配位置、分组与按导入逻辑提取的参数，提示类型推断与嵌套量词风险。预览在浏览器 Worker 里带超时执行；保存前服务端做编译与回溯实测，过慢或语法错误的表达式被拒绝
- **个人正则规则（新）**：`/my-rules`。每个用户可维护自己的参数算子并指定适用客户，上传时先于共享算子库参与参数提取，导入任务记录用到的规则。管理员与物料工程师可替他人维护；审计员只读
- **普通用户的任务跟进（新）**：任务详情页对触发人开放（状态、下载结果），「BOM 转化」页新增「最近任务」；普通用户只读自己触发的 BOM 转化任务，上传页只列出客户范围内的客户与导入配置
- **修复：页面级越权**：BOM 详情、导入任务详情、匹配详情与匹配记录列表的服务端查询没有显式关闭 `overrideAccess`（Local API 默认绕过访问控制），范围受限的普通用户凭 URL 能打开任何客户的数据。现在先按集合访问控制授权，范围外显示 404 页面且不返回数据。BOM 详情的「审计」页签改为仅对管理人员与只读审计员开放；侧边栏按角色显示入口
- **修复：重跑丢失人工结论**：没有候选的行上的手工绑定、忽略、驳回在重跑后会退回待确认。现在两轮候选一致即沿用（含两轮都为空）；沿用基准取最近一次成功完成的运行。重跑的确认提示此前仍写着「重置各行的人工确认状态」，已更正
- **修复：导入任务的上传参数被覆盖**：任务完成时暂存汇总整体覆盖了 `stagingStats`，冲掉客户、导入配置、排列与匹配模式，导致普通用户工作台「今日导入」恒为 0、同客户范围下载结果被拒、「重新解析」退回默认设置。现在保留参数，并新增数据迁移回填存量任务
- **修复：人工确认的审计动作**：由笼统的「创建」改为 `review_confirm_candidate` / `review_manual_bind` / `review_reject_all` / `review_mark_pending` / `review_ignore_row`，可按动作筛选；重跑沿用不再逐行记审计
- **其它**：恢复被同路径自定义路由遮住的 Payload REST 读取（此前 `GET` 返回 405）；修复导入器读取异常日期单元格崩溃；匹配记录列表的客户列开始显示客户名称；补应用自己的 404 说明页；帮助指南同步补充
- **测试**：Vitest 166/166，Playwright 32/32（v0.11.0 为 112 与 21）。多账号 × 多客户转化矩阵 96 项：通过 90、未通过 0、说明 6（7 个测试账号、22 份 BOM、13 个客户）。全站走查 24 个页面 × 6 种宽度无溢出、无裁切。PRD 升至 v1.6，新增实施约束：页面与 lib 里的 Local API 查询凡涉及按客户范围或按人限制的集合，必须显式 `overrideAccess: false` 并传入 `user`

## v0.11.0 - 2026-11-24（维护人：李桂奇）

登录链路修复版：新增登出，修复 v0.10.0 登录失败分支的缺陷与短信验证码登录。发版基线见 [2026-11-24-v0.11.0.md](2026-11-24-v0.11.0.md)。

- **登出（新增）**：页头显示当前登录人并提供「登出」。此前整个应用没有登出入口，共用电脑上无法切换账号或安全退出。登出在服务端删除会话记录，登出前的令牌随即作废，并落 `logout` 审计
- **修复 v0.10.0 的缺陷**：登录接口用 `instanceof` 判断 Payload 的错误类，但构建产物把 Payload 打包成了多份副本，跨副本判断不成立——「登录失败」审计和按语言返回的提示是否生效，取决于服务器启动后被哪个入口预热。v0.10.0 发版验证时恰好是会生效的顺序，所以没有发现；现改为按错误名与状态码判断
- **修复短信验证码登录**：验证码正确时接口返回成功，但下一个请求即被判未登录、弹回登录页且无提示。原因是令牌不带会话标识也未建会话（这一版 Payload 默认校验会话），且签发密钥与实例校验用的值不一致。此问题自 9 月升级 Payload 时就存在，既有测试只断言了令牌字段形状
- **用户管理**：管理员创建和编辑用户时可登记手机号（此前管理员建的账号用不了验证码登录）；编辑面板改为行下方通栏展开
- **布局**：匹配运行详情的 Top1 表在 1024 及以上整表可见；规则版本表 1366 宽度下不再横向滚动；审计日志目标列限宽；官网首页窄屏下品牌保持单行
- **测试**：Vitest 112/112，Playwright 21/21（新增应用登录表单与登出 2 例，走 `/login` 页面本身并先打开页面再提交）。全站走查 21 个页面 × 6 种宽度无溢出、无裁切

## v0.10.0 - 2026-11-24（维护人：李桂奇）

可用性与界面布局第二轮升级 + 登录拦截与登录审计。发版基线见 [2026-11-24-v0.10.0.md](2026-11-24-v0.10.0.md)。

- **BOM 详情**：候选料页签由卡片式列表改为按 BOM 行分组的紧凑表格（行头显示需求与候选数，每个候选一行，确认按钮吸右）；行表的「状态 + 操作」同列吸右，横向滚动时始终可见；手工绑定改为行内面板，带物料搜索建议；翻页/筛选切换不再闪成空白；参数工程记数格式化抽成公共方法
- **窄屏适配（1200 宽以下）**：侧边栏改为顶部横向导航条，内容区拿回整幅宽度（此前 1024 宽度下行表「状态」列被操作列盖住、候选料「依据」列只剩五个字）；筛选条字段均分、980 宽以下改自适应多列网格；修复网格用 `1fr` 导致的页面横向溢出（工作台在 760 宽、英文界面 900 宽）；BOM 行表与匹配记录在 1360 宽以下收起次要列，1280 宽度下整表可见；匹配记录时间按界面语言格式化；导入任务详情空统计不再显示 `{}`
- **登录拦截**：在用户集合的登录钩子中统一拦截禁用、锁定、待验证账号——此前密码登录接口不拦截禁用/锁定账号（禁用后仍能拿到会话令牌），Payload 自带的 `/admin` 登录入口完全不检查账号状态
- **登录审计**：登录成功/失败/被拦截分别记为 `login` / `login_failed` / `login_blocked`，成功记录操作人为本人，失败只记被尝试的账号、不记口令；此前每次登录都会落一条「系统任务 · 更新用户」的噪音；登录失败提示按语言返回
- **测试**：Vitest 109/109（新增登录审计集成 5 例、参数格式化 4 例），Playwright 19/19（全链路剧本新增手工绑定步骤）；测试进程不再做表结构同步（push），避免多个集成测试 worker 并发启动时与业务事务形成跨进程锁环
- **测试中抓到并修复的问题**：登录钩子里同步更新用户行或写入带该用户外键的审计行，会与登录事务互相等待导致登录挂起（Payload 登录事务提交前持有用户行排他锁）；现改为事务提交后异步补记

## v0.9.1 - 2026-11-24（维护人：李桂奇）

BOM 详情新增**批量确认首选候选**（`POST /api/bom/[id]/review-bulk`）：一键把「已匹配但未确认」的行确认为各自的第 1 候选，操作前有确认提示，追加式写入确认记录（备注标明批量来源，可事后逐行修改），并落审计。工具栏按钮显示待处理行数；审计员只读、普通用户限客户范围。端到端剧本覆盖「单行确认 → 批量确认 → 重跑后结论沿用」。发版记录见 [2026-11-24-v0.9.1.md](2026-11-24-v0.9.1.md)。

## v0.9.0 - 2026-11-24（维护人：李桂奇）

可用性与界面布局升级版（commit `512f29e`、`b3ce1f8`）。发版基线见 [2026-11-24-v0.9.0.md](2026-11-24-v0.9.0.md)。

- **BOM 详情**：行改为服务端分页（每页 100 行），状态与关键词筛选在服务端生效并可经链接直达——此前超过 200 行的 BOM（开发库 38 个中有 7 个）只能看到前 200 行；信息条统计覆盖整个文件；单行统计条（「待确认」可点开筛选视图）、表头吸顶、分页条常驻；页签显示候选/确认数量
- **工作台**：新增「待确认工作清单」（按待确认行数排序，直达筛选后的详情）；最近任务显示文件名；快捷入口按角色显示；**统计按客户范围过滤**（修复普通用户可见其它客户 BOM 名称与数字的问题）
- **重跑匹配**：候选结果未变化的行沿用此前的人工确认/驳回/忽略，仅候选变化的行需重新确认；行数据分页处理
- **导入任务详情**：显示失败/取消原因（此前错误详情读取方式有误，失败任务从不显示原因）
- **物料详情**：接入词典；生命周期显示与列表一致；时间本地化；参数按工程记数显示（`1000.000000R` → `1 kΩ`）
- **API 报错**：按请求语言返回英文（88 条静态 + 14 条带参数），其余语言暂回退英文
- **帮助中心**：新增英文用户指南（章节与中文版一一对应）；中文版补充待办清单、分页、重跑沿用与规则合并说明
- **布局**：规则版本页在 1280 宽度下操作列不再被挤出屏幕
- **测试**：Vitest 100/100，Playwright 19/19（新增「状态筛选链接直达」「重跑后确认结论仍在」断言，英文守卫覆盖帮助页）

## v0.8.0 - 2026-11-24（维护人：李桂奇）

合并 main 前的全系统排查与修复版（commit `24d991f`、`4a5b490`）。发版基线见 [2026-11-24-v0.8.0.md](2026-11-24-v0.8.0.md)。

- **规则生命周期闭环**：新增 `POST /api/rule-versions`，勾选一个或多个版本复制/合并为新草稿（`bundle-<日期>-<序号>`，按内容去重）；发布门槛统一为分类/封装/算子三类齐全，阻断原因按界面语言显示；规则版本页按状态提供发布/归档/复制入口，算子库对非草稿版本只读并提供「复制为新草稿并编辑」
- **审计**：人工确认、重试、重解析、重跑、上传、文件下载与匹配运行均可追溯操作人（P1-09 补齐）；发布/归档记为语义动作；审计页支持按操作人筛选、可读动作名与变更前后快照
- **安全**：审计快照不再保存密码哈希、盐、会话与令牌，并附数据迁移清理存量；`POST /api/bom/import` 补齐审计员只读与客户范围校验；未登录访问物料搜索改为 401；审计员在规则中心为只读视图
- **健壮性**：24 组「外键 SET NULL + 列非空」的父子关系增加可读的删除前守卫；带规则的草稿版本可删除，已发布/已归档版本不可删除
- **多语言**：后台管理、详情、认证、官网与规则中心的界面文案全部接入六语词典；E2E 守卫英文模式下界面文案不回退为中文
- **界面修复**：BOM 详情工具栏曾把模板字符串字面量渲染出来；下载按钮长文件名溢出；原始 ISO 时间戳；状态徽标被拉伸；重跑匹配/重新解析补确认提示
- **测试**：Vitest 97/97（原 83），Playwright 19/19（原 15 通过 + 1 条件跳过）；端到端剧本自行清理夹具数据

## v0.7.0 - 2026-09-18（维护人：李桂奇）

PRD v1.1 回补登记版：PRD 文档增补附录 A（实现状态回补登记，含新增能力登记、差距清单、安全加固记录、版本登记表）；路由结构补记规则中心三条路由。纯文档版本，代码无变化。

## v0.6.0 - 2026-09-18（维护人：李桂奇）

安全加固 + TDD 固化版（待审核合并 main，commit `9ebf99d`）：

- 安全：删除两个未鉴权死端点（`GET /api/bom/[id]`、`GET /api/import-jobs/[id]`，Payload 本地 API overrideAccess 默认导致数据暴露）；规则中心 API 输入上限（防 ReDoS）；31 路由权限矩阵复核
- TDD：+12 单测（真值签名契约 / 参数类型推断全表），fixtures 70/70；e2e 14/14
- 版本号统一 0.6.0

## v0.5.3 - 2026-09-18（维护人：李桂奇）

真值表内直建新客户（commit `4f9f727`）：`POST /api/customers` + 页内「＋ 新增客户」，创建即达该客户空真值表；中文客户名自动编码。

## v0.5.2 - 2026-09-18（维护人：李桂奇）

规则中心大版本（commit `dfa40fd`，前置 tag `v0.5.2-pre-rule-center`）：

- 客户真值表总表：`truth_records.customer` 结构化（migration + 回填 566/568）+ `/truth-tables` 管理
- 正则算子库：遗留 64 算子落库（11 参数类型）+ `/regex-patterns`（测试台）+ **运行期接线**（导入器内置提取未命中由算子补齐）
- 规则版本发布流转 `/rule-versions`；期望物料绑定；容值/电压工程记数（2N2/4U7/3V3/5V0）
- 安全：Next.js 16.2.3→16.3.5（修复 2 critical RCE）

## v0.5.1 - 2026-09-17（维护人：李桂奇）

导航反馈层（commit `11d8ceb`）：路由骨架屏 loading.tsx、顶部导航进度条、Dashboard 共享连接池、pg_trgm 检索索引（ILIKE 47.7ms→0.66ms）。

## v0.5.0 - 2026-09-16（维护人：李桂奇）

UI 升级 + 性能优化 + Timeline + CI（tag `v0.5.0`，commit `011f9c5`）：冷灰+钢青设计系统全站上线；BOM Timeline（第六 Tab）；Dashboard 直连 SQL；CI 三阶段（安全/质量/E2E）；prewarm 预热。

## v0.4.0 - 2026-07-07

当前版本以 Web-only AutoBOM 为基线，核心范围为登录注册、工作台、后台管理、BOM 转化、候选匹配和导出结果下载。

关键里程碑：

- `0604171` `feat: add web application (Next.js + Payload CMS) with BOM import/matching pipeline`
- `c488708` `chore: establish web-only autobom baseline`
- `7cb9645` `feat: upgrade bom detail and import job workflows`
- `7790ded` `chore: seed local dev data`
- `26a7685` `feat: add BOM conversion workflow`
- `8caa2b2` `feat: improve BOM conversion matching`

本轮发版重点：

- 固定 `pnpm@10.34.4`，消除 `corepack` 自动拉起 `pnpm 11` 带来的工具链漂移。
- 新增统一发版验证脚本：`pnpm verify:release`
- 工作台 `BOM 明细` 直接展示导入任务、BOM 排列、匹配策略、档位提示和转化结果下载入口。
- 建立首份实际验证基线记录，见 [2026-07-07-v0.4.0.md](/docs/releases/2026-07-07-v0.4.0.md)。
