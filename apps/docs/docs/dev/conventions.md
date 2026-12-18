---
title: 开发约定与测试
description: 写代码时遵守的约定、分层原则、提交前的最小验证，以及三层测试怎么跑
sidebar_position: 10
---

## 编码约定 {#coding}

| 约定 | 说明 |
| --- | --- |
| 语言与风格 | TypeScript 严格模式；沿用周围代码的风格与命名 |
| 注释与文档 | 面向贡献者的注释、文档、评审意见用中文；命令、路径、包名、接口、代码标识符保持英文 |
| 文档规范 | 项目的文档一律用中文；语言、各类文档的分工、写法、术语与交付前的检查见仓库根目录的 `docs/文档规范.md` |
| 提交说明 | Conventional Commits：类型前缀与 `BREAKING CHANGE:` 标记用英文，标题与正文用中文 |
| 路由处理函数 | 保持轻薄，可复用的业务逻辑放进对应业务域的 `apps/web/src/modules/<域>/services/`；`src/lib/` 只放与业务无关的平台设施（数据库、队列、存储、环境、权限、国际化），不引用业务模块。跨模块只经对方的 `index.ts` 引用，缺什么导出就补在那里（架构守护测试 `src/lib/architecture.test.ts` 守着，没有例外） |
| 导入器逻辑 | 放在 `packages/importers/`，保持 `probe → parse → normalize → validate → summarize` 五个阶段的纯函数形态 |
| 数据范围查询 | Local API 必须显式 `overrideAccess: false` 并带 `user`——见 [权限、访问控制与审计](/dev/access-control#override-access) |
| 长耗时工作 | 进队列，由 Worker 执行；不放在页面、路由或 Payload 钩子里 |
| 版本化数据 | 旧版 JSON 规则成为带版本的数据；`matching-runs` 必须引用确切的 `rule-version`；已发布的版本不可原地修改，另起草稿 |
| 追加而非覆盖 | 不覆盖历史候选与人工确认；新增记录 |
| 幂等 | 所有导入可重复执行；同一文件哈希不产生重复的业务数据 |
| 暂存先行 | 不受信任的解析结果先进暂存表，校验后才形成正式记录；原始值与标准化值并存 |
| 中文列名 | 映射 Excel 与 JSON 时用到的旧版中文列名**原样保留**，它们是数据契约 |
| 生产环境 | 不使用 `PAYLOAD_DB_PUSH=true`；表结构变更必须走迁移 |
| Payload 错误类 | 路由里不要对 Payload 导出的类用 `instanceof`——构建产物把 Payload 打包成了多份副本，跨副本判断不成立。按 `error.name` 与 `status` 判断 |
| 接口失败 | 路由的失败统一交给 `handleRouteError`（`lib/utils/http.ts`），不在路由里自己拼 5xx，也不另写一层 catch 把服务抛出的错误改成别的回出去。调用时把请求对象传进去（`handleRouteError(error, locale, request)`）：意外错误落库时才知道是哪个接口，守护用例 `lib/errors/routeCalls.test.ts` 逐个路由处理文件查——自己写的每个路由都要调用它，调用时都带请求对象（例外只有 Payload 生成的转发）。路由里回给调用方看的拒绝原因用 `jsonError(…)`（按请求的语言取词）；要带响应头（限流头）或额外的顶层字段（两步验证那一步的 `requires2FA`）时用 `jsonError` 的第五个参数。不要自己拼 `NextResponse.json({ message })`：运行时取词的只有 `jsonError`，词典里收了译文也取不到，守护会把这种写法一律报出来（只有 `lib/utils/http.ts` 里统一出口的两个函数可以这样写）。不引 Next 与词典的小函数（认证限流、两步验证）把算好的失败交给路由（`lib/utils/errors.ts` 的 `FailurePlan`），由路由用 `jsonError(plan)` 渲染。服务里写给调用方的原因用 `PublicError`：4xx 只回文案，5xx 必须给 `code` 才回文案。没有状态码、或 5xx 没带 `code` 的，是意外错误——不回原文，回通用文案与追踪号。见[开放 API 网关 › 公开错误](/dev/open-api#public-errors) |
| 事务里的嵌套读取 | 新建、修改、删除在事务里执行，读回文档时钩子会跟着跑；钩子里再用 Local API 查别的记录要带上 `req`（事务标识），与外层共用连接。另开连接的写入在并发一多时会互相等：每个都握着一个连接等第二个，连接池满了就一起超时。要改 `depth` 的调用传一份 `req` 的拷贝；允许查不到时用 `disableErrors: true`，否则抛出的「找不到」会把共用的事务回滚掉。例子见 `identity/services/roleResolution.ts` |
| Local API 的多字段排序 | `sort` 写成数组（`['rowNo', 'id']`）。Local API 不拆逗号分隔的字符串——`'rowNo,id'` 会被当成一个字段名，排序悄悄失效、退回按创建时间倒序，同一个值有很多行时翻页会丢行或重复（v2.22.0 之前导出任务就这么丢过行：2,100 行里丢了第 501 行）；只有 REST 会拆。守护用例 `lib/localApiSort.test.ts` 扫源码里的字符串写法 |
| 批量写入的并发 | 同时在途的写入数要按连接池大小定（`conversion/services/imports/shared.ts` 的 `mapInChunks`），「分成几块、每块一起发」不等于限流 |

## 数据库迁移 {#migrations}

迁移在 `apps/web/src/migrations/`，按**文件名的字母序**执行（配置只传了 `migrationDir`，没有传 `migrations` 数组，所以 `index.ts` 只是一份给人看的清单）。

```bash
pnpm migrate            # 终端里会先确认；CI 与非交互终端自动带 --force
pnpm migrate:create     # 根据集合定义的变化生成迁移
```

四点经验：

- `migrate:create` 会重写 `index.ts`，带连字符的文件名会变成非法变量名，需要手工修正。
- 新增**数据**迁移（回填、清理）时写成幂等的：只处理满足条件的行，重复执行无副作用；先用事务预演 SQL。
- 枚举类型新增值与用到这个值的数据修正要拆成两个迁移：Payload 把每个迁移放在一个事务里执行，而 PostgreSQL 不允许在同一个事务里使用刚加进枚举的值。
- **一律用 `pnpm migrate`，不要直接调 `payload migrate`。** `migrate:down` 回退的是「最后一个批次」里的全部迁移，而这个版本的适配器在执行迁移时按迁移名的字母序取「最新批次」：仓库里两个字母开头的迁移名永远排在日期前缀的后面，此后每次新增的迁移都会被记进同一个批次，down 一执行就把它们一次全退掉（2026-11-29 演练复核队列的迁移时发现，连 11-27 的导入回滚那对也退了）。`scripts/migrate.ts` 在每次执行完之后把这次新增的迁移行归到「此前最大的批次 + 1」（`src/lib/db/migrationBatches.ts`），down 就只退最后一次执行的那一批。改动迁移之后先在开发库的一次性副本上演练 up → down → up。

## 三层测试 {#testing-layers}

| 层 | 工具 | 位置 | 依赖 |
| --- | --- | --- | --- |
| 单元 | Vitest | `src/**/*.test.ts`、`packages/core/src/**/*.test.ts`、`packages/importers/src/**/*.test.ts` | 无 |
| 集成 | Vitest | `tests/int/*.int.spec.ts` | 真实的 PostgreSQL；用到队列、限流与对象存储的用例还要 Redis 与 S3 兼容存储（CI 里是 RustFS） |
| 端到端 | Playwright | `tests/e2e/*.e2e.spec.ts` | 运行中的应用 + Worker |

集成测试文件顶部要有 `// @vitest-environment node`（jsdom 下登录令牌的签名校验会失败），并在 `beforeAll` 里自建数据、在 `afterAll` 里清理干净。端到端测试共用同一个种子账号，必须串行执行，并且要在队列为空时跑。

端到端里自己创建浏览器上下文或接口客户端时，请求头用 `tests/helpers/clientHeaders.ts` 的 `clientHeaders(serverURL)`（同站标记加上这个上下文自己的来源地址），不要写死 `Origin`：登录接口按来源地址限流（每个自然分钟 60 次），整套用例共用一个地址时，机器快的情况下某一分钟里的登录会超过上限，随机一条用例开头的登录被限流（在持续集成里表现为第一次失败、重试通过）。专门验证限流、锁定、「按来源地址」这些规则的用例自己控制来源地址，不用它。串行的用例文件里，会被单独挑出来跑的用例要自己造数据，不依赖前面用例留下的记录。

## 本地跑测试 {#running}

```bash
pnpm typecheck                      # 类型检查
pnpm lint                           # ESLint
pnpm secrets:check                  # 密钥与敏感信息（持续集成里的同一个检查，不依赖数据库）
pnpm --dir apps/web test:int        # 单元 + 集成（需要 .env 里的数据库、Redis 与对象存储可用）
pnpm --dir apps/web test:ci         # 同上，带覆盖率（CI 用的就是这一条）
pnpm --dir apps/web verify:fixtures # 导入器对历史样本的回归，不依赖数据库
pnpm --dir apps/web e2e:install     # 首次：安装浏览器
pnpm --dir apps/web test:e2e        # 端到端（需要 3000 端口上有服务，且 worker 在跑）
```

集成测试的进程已设 `PAYLOAD_DB_PUSH=false`（见 `vitest.setup.ts`）：push 比对在每次启动时发的 `ALTER TABLE` 会和别的进程里的业务事务互相等待，导致所有测试文件的 `beforeAll` 集体超时。如果新增了集合或字段后集成测试报表或列不存在，执行 `pnpm migrate`——应用与测试进程都不按配置推送结构（推送只对库名以 `_push` 结尾的一次性库生效），结构只能经迁移到位。

## 提交前的最小验证 {#before-commit}

1. 改了什么就跑最相关的那一层测试。
2. 导入器有改动：`pnpm --dir apps/web verify:fixtures`，并加针对性的 Vitest 用例。
3. 路由或页面有改动：补或更新 Playwright / Vitest 覆盖。
4. **总是跑** `pnpm typecheck`。
5. 改了权限相关的代码：按角色用 URL 逐个打开页面核对。

## 写回归测试的三条经验 {#regression-tips}

- **先确认测试会失败**。把修复临时改回旧逻辑跑一遍，用例确实红了再恢复——否则你不知道它是不是真的在守护这个行为。
- **覆盖到出问题的那一层**。接口层测过了不等于页面没问题；v0.12.0 的页面越权正是因为只在 REST 层验证过权限。
- **批量的路径要有一条超过连接池规模的用例**。v0.14.0 开发期间引入、发版前修掉的大批量导入缺陷（有效行数二十行上下的 BOM 导入必败）在端到端里一直没被发现，因为样本只有 3 行、连接池有 20 个连接。现在集成用例 `importScale.int.spec.ts` 每次流水线都导入 260 行。

## CI 里跑了什么 {#ci}

推送到 GitHub 后自动执行，详见 [持续集成](/contribute/ci)。

## 相关页面 {#next}

- [系统架构](/dev/architecture)
- [权限、访问控制与审计](/dev/access-control)
- [参与贡献](/contribute/github-flow)
