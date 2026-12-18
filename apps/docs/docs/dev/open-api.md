---
title: 开放 API 网关
description: /api/v1 的代码落点、鉴权与作用域、限流与用量计数、每日额度包装、公开错误，以及 OpenAPI 规范、SDK 的维护方式和新增一个接口的步骤
sidebar_position: 5.6
---

面向要改开放 API 或新增接口的开发者。调用方要遵守的规则在[开放 API 使用规范](/api/open-api)，这里讲的是这些规则在代码里是怎么实现的、改的时候要注意什么。

## 一次请求经过哪里 {#request-path}

```text
app/api/v1/<资源>/route.ts
  ① authenticateV1Request(payload, request, scopes)   modules/platform/services/apiKeys.ts
       取密钥 → 常数时间比对哈希 → 吊销 / 过期 → 限流 → 作用域 → 绑定账号 → 客户范围取交集
       没有密钥时回退到会话鉴权（按权限点判断）
       通过后记一次请求用量；被拒记一次「被拒绝」或「被限流」
  ② 转化接口再包一层 withConversionQuota                 modules/platform/services/apiUsage.ts
  ③ zod 校验入参 → 调业务模块的服务（经 index.ts）
  ④ jsonOk / NextResponse.json({ success: true, data })，带 rateLimitHeaders
     出错统一交给 handleRouteError                        lib/utils/http.ts
```

路由处理函数保持轻薄：校验、鉴权、拼响应。业务逻辑在 `modules/integrations/services/`（转化与外部系统）与各业务域的服务里。

## 鉴权 {#auth}

`authenticateV1Request`（`modules/platform/services/apiKeys.ts`）是所有 `/api/v1/*` 路由的唯一入口：

- **取密钥**：`X-API-Key`，或以 `abk_` 开头的 `Authorization: Bearer`。密钥形如 `abk_live_` 加 48 位十六进制，签发时只返回一次；`api_keys` 表里只有前 16 位前缀与 SHA-256 哈希。查找按前缀取最多 10 行，再对每一行做 `timingSafeEqual` 的哈希比对。
- **按顺序的出口**：哈希不匹配 401 → 已吊销 401 → 已过期 401 → 超过限流 429 → 缺作用域 403 → 绑定账号不存在或不是启用状态 401 → 账号缺权限点 403。
- **作用域到权限点的映射**是唯一来源 `SCOPE_TO_PERMISSION`（`boms:read` → `bom.read`、`boms:write` → `bom.import`、`materials:read` / `materials:write`、`deliveries:read` → `bom.read`、`deliveries:write` → `bom.export`、`reports:read` → `bom.read`、`webhooks:manage` → `roles.manage`、`reviews:write` → `bom.review`）。作用域全集定义在 `modules/platform/collections/ApiKeys.ts`。要的作用域可以传数组（每个都要有）。
- **客户范围只会收窄**：密钥上填了允许的客户时，与绑定账号的客户范围取交集（`apiKeys.ts` 里 `seesEverything` 与 `accessibleCustomers` 的那段）；账号本来就更窄时保持账号的。
- **会话回退**：没有密钥头时用 `payload.auth` 取登录用户，限流每个账号每分钟 240 次，按作用域对应的权限点判断，没有每日额度。
- 成功返回 `V1AuthContext`：`authType`（`api_key` / `session`）、`actor`、`apiKeyId`、`keyPrefix`、`rateLimit`、`dailyConversionQuota`。

签发、吊销、调整额度（`createApiKey`、`revokeApiKey`、`setApiKeyDailyQuota`）都要「角色：管理」权限点，并分别记审计 `create_api_key`、`revoke_api_key`、`update_api_key_quota`。

## 限流 {#rate-limit}

`lib/security/rateLimit.ts`：固定窗口计数。Redis 可用时用 `INCR` + `EXPIRE`（键 `autobom:rl:<主体>:<窗口序号>`），多实例共享；Redis 不可用（或测试环境）退回进程内的 `Map`（上限一万个键）。`rateLimitHeaders` 把 `limit` / `remaining` / `resetAt` 写进 `X-RateLimit-*` 三个响应头，被拦下时再加 `Retry-After`。

密钥的每分钟上限存在密钥上（签发时夹在 10 到 10,000，默认 120）。同一个限流器也给登录接口用（每个 IP 每分钟 60 次）。

## 用量计数 {#usage-accounting}

数据在 `api_usage_daily`（每个密钥每天一行，`(key, day)` 唯一），全部由 `modules/platform/services/apiUsage.ts` 用 SQL 原子累加：

| 计数 | 在哪里加 |
| --- | --- |
| 请求数、各接口请求数 | `authenticateV1Request` 的「鉴权通过」出口 |
| 被限流 | 同上，限流的出口 |
| 被拒绝 | 同上，401 / 403 的出口 |
| 转化次数、转化行数 | 五个转化接口经 `withConversionQuota` |

接口名只认一张手写的路由表 `V1_USAGE_ROUTES`（方法 + 路径，动态段写成 `:id`），认不出的路径一律记 `other`——这样密钥持有人乱拼路径也往汇总里塞不了任意的键。单元用例把这张表与磁盘上的路由文件逐个核对，新增路由忘了登记会失败。

几条要注意的：

- **不定参数的位置要写类型**：`jsonb_build_object($4, …)`、`ARRAY[$4]`、`-> $4` 这些 PostgreSQL 推不出类型（42P18），整条语句会失败。写成 `$4::text`。
- **吞掉写失败的地方必须告警**：用量写失败不能影响请求本身，但要留一行日志，否则会表现为「别的一切正常、请求数一直是 0」。
- 「一天」的日界按 `API_USAGE_TIMEZONE` 的自然日算（`lib/utils/datetime.ts`，二分求日界，夏令时那天 23 或 25 小时也算对）。变量名只定义一处（`USAGE_TIME_ZONE_ENV_KEY`），启动校验与服务共用。
- `numeric` 列经 `pg` 驱动回来是字符串，计数前要转成数字。

## 每日额度包装 `withConversionQuota` {#quota-wrapper}

```ts
await withConversionQuota({
  auth,
  now,
  isReplay: (outcome) => outcome.idempotentReplay,   // 重放不占名额
  rowsOf: (outcome) => outcome.rowCount,             // 受理成功后补记的行数
  run: async (reserve) => {
    const existing = await findReplay()
    if (existing) return existing
    await reserve()                                    // 确认「不是重放」之后才占名额
    return accept()
  },
})
```

- 只对密钥鉴权生效；会话鉴权直接执行、不计数。
- `reserve()` 可以重复调用、只占一次：名额用一条 `INSERT … ON CONFLICT (key_id, day) DO UPDATE … RETURNING` 原子地占，超了回滚并抛 `ApiQuotaExceededError`；占了之后失败的请求把名额还回去。
- **`reserve` 一定要在查重之后调用**。v0.41.0 的第一版在包装入口先占名额，结果额度用满之后幂等重放也被 429 拒掉——生产模式的端到端才抓到，三个受理点（同步落库、异步 JSON、Excel 导入）后来各写进了集成用例。
- 转化逻辑漏接 `reserve` 时，包装按不限额补记一次并留一行告警；单元用例逐个路由核对「套了包装的路由都带了 `reserve`」。

## 公开错误 {#public-errors}

`lib/utils/http.ts` 的 `handleRouteError` 是应用自己写的路由的统一出口（路由里不自己拼 5xx），分三类：

- **公开错误**（对象上 `expose === true`、`code` 是字符串，按鸭子类型认，不在路由里做 `instanceof`——服务端产物里同一个类可能有多份副本）：文案、状态码、`code`、明细与 `Retry-After` 原样回。
- **其余 4xx**（含 Payload 抛的错误）：按状态码回文案；消息含 not found 的一律 404「资源不存在」。
- **意外错误**（没有状态码，或 5xx 没标 expose）：原文不回（里面可能有 SQL、内部路径），回 500、通用文案与追踪号——正文 `code: "internal_error"`、`requestId`，响应头 `x-request-id` 是同一个值，服务端按追踪号记一条日志（`[api] internal error <追踪号>`）。路由把请求对象传进去时还会落库（方法、不带查询串的路径、状态码、脱敏后的原因与调用栈、登录会话的账号、应用版本），管理员在运维台凭追踪号查得到，见[可观测性 › 接口错误记录](/dev/observability#request-errors)。

响应体是 `{ success, message, details? }`；`ZodError` 回 422、明细是字段错误；带 `code` 的错误另有 `code`。

服务里写给调用方的原因用 `PublicError`（`lib/utils/errors.ts`，不引 Next 与词典，Worker 与脚本也可以引）：4xx 只回文案，给了 `code` 才带 `code` 与明细；5xx 必须给 `code` 才回文案（上游系统不可用这类，管理员靠原因判断该改什么）。导入器包不能引应用的 lib，输入本身有问题的错误按约定的形状带 `status: 422`（`packages/importers/src/shared/inputError.ts`）。

目前带 `code` 的有九类：`rate_limited`（`ApiRateLimitedError`，SDK 抛 `AutoBOMRateLimitError`）、`quota_exceeded`（`ApiQuotaExceededError`，SDK 抛 `AutoBOMQuotaExceededError` 且不重试）、`upstream_error`（连接器调 Odoo / Jira / Confluence 失败或没有应答，502）、`queue_unavailable`（报价单导出入队失败，503）、`im_provider_error`（即时通讯渠道拒绝测试消息，502）、`im_not_configured`（选了真实的即时通讯渠道却没有配齐，测试消息发不出去，503）、`internal_error`（意外的失败，500）、`email_unavailable` 与 `sms_unavailable`（验证码通道不能用时登录相关接口的说明，503，不在开放 API 里）。SDK 只按前两种 `code` 分辨，不解析文案。

## OpenAPI 规范 {#openapi}

`lib/openapi/spec.ts` 用代码拼出 OpenAPI 3.1.0 文档，`GET /api/v1/openapi.json` 返回（不需要认证，缓存 60 秒；`servers[0].url` 取 `PAYLOAD_SERVER_URL`，没配置时是相对地址 `/api/v1`）。

每个操作写全三样：请求体与参数、成功的状态码、会回的失败状态码。失败里 401 / 403 / 429 / 500 是要认证的接口都可能回的，404、409、413、422、502 是接口自己会回的，每个响应都说明它在什么情况下出现，正文一律是 `ErrorResponse`。三种认证方式都列在 `securitySchemes` 里（API 密钥的两种请求头写法，与会话 Cookie `payload-token`）。

守住它的有三道用例：

- `spec.test.ts`（规范、路由、文档三方）：磁盘上每条 `/api/v1` 路由的每个方法都写进了规范，规范里没有已经不存在的路径；每个操作声明的失败码正好是「按路由源码推出来的共通几种，加一张登记着接口自己失败码的表」——路由调了 `handleRouteError` 就有 500，调了 `authenticateV1Request` 就有 401 与 429（要求的 scope 不是空数组时还有 403），有 zod 的 `parse` 就有 422，经 `readJsonBody` 读请求体就有 400 与 413；`/boms` 的 `status` 枚举与集合配置一致；每个操作都在文档站 `api/open-api.md` 的中英两页里点名，接口一览表的「成功」「失败」两栏与规范声明的逐个操作一致。
- `app/api/routeDocs.test.ts`（路由与文档）：`src/app/api` 下自己写的每个路由都在文档站 `api/` 页面里以「方法 + 路径」点名，中英同一批。不计入的只有四类，各有理由：`/api/v1`（由上一条核对）、把读取交还 Payload 的三个转发（`restRead`）、只导出 `OPTIONS` 的跨域预检、`(payload)` 目录里 Payload 生成的转发。
- `tests/int/openApiContract.int.spec.ts`（规范与真实请求）：不带凭据的清单直接取自规范里要认证的操作，逐个回 401；每个操作的成功码、接口自己会回的失败码各核对一类。

行数、条数这类上限不要写进路由的 zod 校验（`max`）：校验里写了上限，超限的请求回的是 422，而约定与服务层的文案是 413。2026-12-11 逐条核对时发现同步转化与批量匹配两处，已改。

## SDK {#sdk}

`integrations/sdk/python/autobom/__init__.py` 与 `integrations/sdk/node/index.ts`，都是零依赖，方法一一对应。两边的约定保持一致：统一解包 `{ success, data }`、按 `code` 抛对应的异常类、只对限流的 429 按 `Retry-After` 重试、幂等键经 `Idempotency-Key` 头发送、可选参数为空时不发（服务端的可选字段不接受 `null`）。

SDK 的离线用例用的是替身服务器，**测不出契约问题**（请求体的键名、可选参数发成 `null`、文本响应的编码）。新增或改动接口时：先对照路由的 zod 校验，再在端到端里对着运行中的应用逐个方法真实调用一遍。曾经出过的问题：两套 SDK 的 Excel 导入都提供 `version_label`，而路由从来不读这个字段——补写 API 文档、把 SDK 的参数与路由逐个对照时才发现并修掉（v0.44.0 之后的提交 `dcef4e8`）。

## 新增一个 `/api/v1` 接口 {#adding-an-endpoint}

1. 路由文件 `app/api/v1/<资源>/route.ts`：`export const runtime = 'nodejs'` 与 `dynamic = 'force-dynamic'`；`authenticateV1Request(payload, request, scopes)`；zod 校验（行数、条数这类上限不写在里面，见上一节）；请求体用 `readJsonBody`（带体积上限）；出错交给 `handleRouteError`。
2. 会创建一次转化的接口套 `withConversionQuota`，并在查重之后调用 `reserve`。
3. 在 `V1_USAGE_ROUTES` 登记方法与路径（有单元用例核对磁盘上的路由）。
4. 在 `lib/openapi/spec.ts` 补路径与组件：请求体、成功码、接口自己会回的失败码；接口自己的失败码登记到 `spec.test.ts` 的表里；文档站 `api/open-api.md` 中英两页的接口一览表各加一行（有守护用例）。
5. 两套 SDK 各加方法与离线用例；键名、可选性、错误类型与路由一致。
6. 集成用例（`tests/int/`）与端到端（`tests/e2e/`，对着运行中的应用真实调用）；把不带凭据的那一条加进 `tests/int/openApiContract.int.spec.ts` 的清单（规范里要认证的操作没有在里面就过不了）；至少一条反向验证（把鉴权或额度改坏一处，确认有用例失败）。
7. 文档：`apps/docs/docs/api/open-api.md` 与英文版同步，涉及企业对接的再更新 `api/integrations.md` 与 SDK 的 README。

## 相关页面 {#next}

- [开放 API 使用规范](/api/open-api)
- [企业集成](/dev/integrations)
- [权限、访问控制与审计](/dev/access-control)
- [安全设计](/dev/security)
