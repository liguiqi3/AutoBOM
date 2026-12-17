---
title: Payload REST 与查询语法
description: Payload 自动生成的增删改查接口：where 查询、排序、关系展开、分页、鉴权与访问控制
sidebar_position: 9
---

AutoBOM 的数据模型建在 Payload CMS 上。每个集合（表）都自动拥有一套 REST 接口，不需要我们另写——这就是「Payload REST」。前面各页里凡是写着「由 Payload REST 提供」的读取接口，都按本页的语法调用。

## 基本用法 {#basics}

以物料集合 `materials` 为例：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/materials` | 列表（分页） |
| `GET` | `/api/materials/{id}` | 单条 |
| `POST` | `/api/materials` | 新建 |
| `PATCH` | `/api/materials/{id}` | 更新 |
| `DELETE` | `/api/materials/{id}` | 删除 |
| `GET` | `/api/materials/count` | 计数 |

所有集合的访问地址都是 `/api/<集合名>`。主要集合：

| 集合 | 说明 |
| --- | --- |
| `customers`、`bom-import-profiles` | 客户与导入配置 |
| `materials`、`material-parameters`、`material-aliases` | 物料库 |
| `bom-files`、`bom-rows` | BOM 文件与行 |
| `matching-runs`、`matching-candidates`、`bom-row-reviews` | 匹配运行、候选、人工确认 |
| `rule-versions`、`classification-rules`、`package-rules`、`regex-patterns` | 规则 |
| `truth-records` | 客户真值表 |
| `user-regex-rules` | 个人正则规则 |
| `import-jobs`、`stored-files` | 导入任务与存储文件 |
| `users`、`audit-logs` | 用户与审计 |

## 查询参数 {#query}

### 分页 {#pagination}

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `page` | `1` | 页码 |
| `limit` | `10` | 每页条数，最大 `100`；`limit=0` 表示只要总数 |
| `sort` | 创建时间 | 字段名，前缀 `-` 表示倒序，如 `-createdAt`、`priority` |

```json
{ "docs": [ … ], "totalDocs": 362, "limit": 20, "totalPages": 19, "page": 1, "hasNextPage": true, "hasPrevPage": false }
```

### 条件 `where` {#where}

条件写成嵌套的查询参数，操作符放在字段名之后：

```bash
# 等于
GET /api/bom-rows?where[bomFile][equals]=<bomFileId>

# 多个条件（默认 AND）
GET /api/bom-rows?where[bomFile][equals]=<id>&where[currentStatus][equals]=confirmed

# 显式 AND / OR
GET /api/matching-candidates?where[and][0][matchingRun][equals]=<runId>&where[and][1][rank][equals]=1
GET /api/user-regex-rules?where[or][0][applicableCustomers][contains]=<cid>&where[or][1][applicableCustomers][exists]=false

# 集合
GET /api/audit-logs?where[action][in]=login,login_failed,logout

# 模糊与范围
GET /api/materials?where[materialCode][like]=%RC0603%
GET /api/import-jobs?where[createdAt][greater_than]=2026-11-01T00:00:00.000Z
```

常用操作符：`equals`、`not_equals`、`in`、`not_in`、`like`、`contains`（数组包含）、`exists`、`greater_than`、`greater_than_equal`、`less_than`、`less_than_equal`、`near`。

JSON 字段可以按路径查询：

```bash
GET /api/import-jobs?where[finalStats][bomFile][equals]=<bomFileId>
```

### 关系展开 `depth` {#depth}

关系字段默认只展开两层。用 `depth` 控制展开的层数：

| `depth` | 效果 |
| --- | --- |
| `0` | 只返回 ID |
| `1` | 展开一层 |
| `2`（默认） | 默认值 |
| `2` 及以上 | 继续展开下层关系，最多 `10` |

展开受**访问控制**约束：没有权限读的集合不会展开，仍然返回 ID。例：普通用户读自己的确认记录时，`reviewedBy` 可能只是一个 ID。

### 字段裁剪 `select` {#select}

只返回需要的字段，减小响应体：

```bash
GET /api/bom-rows?where[bomFile][equals]=<id>&select[refdes]=true&select[currentStatus]=true
```

## 鉴权与访问控制 {#access}

浏览器里请求带上登录后的 `payload-token` Cookie，即以该用户身份访问。用脚本调用 REST 时同样受来源限制：带 Cookie 的请求要同时带 `Origin`，或者改用 `Authorization: JWT <令牌>` 头，见 [认证接口](/api/auth#api-clients)。每个集合在代码里定义了 **access**（访问控制函数），Payload REST 会自动执行；未登录、角色不够、超出客户范围时返回 `401`、`403` 或 `404`。

:::warning 页面与服务器代码里要显式关闭 overrideAccess
Payload 的 **Local API**（在服务器代码里直接调用 `payload.find` 等）默认 `overrideAccess: true`，**不执行**访问控制。REST 接口则默认执行。因此在页面和 `lib` 代码里做涉及数据范围的查询时，必须显式传 `overrideAccess: false` 并带上 `user`，否则任何用户都能读到全部数据。这是项目的一条硬性约定，详见 [权限与访问控制](/dev/access-control)。
:::

## 与业务接口共用路径的集合 {#shadowed}

`rule-versions`、`user-regex-rules` 这两个集合的 `POST` 被我们的业务路由接管（复制 / 合并出新草稿、个人规则有专门的流程），其余方法仍是 Payload 的原生实现。

客户、正则算子、真值表的增删改查已经全部回到 Payload REST：业务规则（客户名不可重复、编码自动生成、输入签名由服务端生成、同版本内算子去重、编译与回溯实测）写在各集合的钩子里，后台表单与接口走的是同一条路径，所以也不存在「绕过校验」的第二个入口。校验不通过时返回 `400` 或 `422`，原因在 `errors[].message` 里。

还有一个容易漏掉的细节：Payload 后台的关系字段下拉**不**用 `GET` 取数，而是发 `POST /api/<集合>`，带上方法改写头 `X-Payload-HTTP-Method-Override: GET`，查询参数放在表单编码的请求体里（为了绕开地址长度限制）。这类请求是查询、不是创建。接管了 `POST` 的路由必须在开头调用 `relayRestQuery(request, '<集合>')`（`app/api/_shared/payloadRest.ts`）：识别出这类查询就还原成 `GET` 交给 Payload 的 REST 处理器，否则后台里给用户选客户范围、给规则选版本时，下拉一点开就报错。

## 认证端点 {#auth-endpoints}

Payload 自带的认证端点（与 [认证接口](/api/auth) 并存）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/users/login` | **不提供登录**，回 `404`。登录只走应用自己的 `POST /api/auth/login`（见[认证接口](/api/auth#login)），它在签发会话之后还要过两步验证 |
| `POST` | `/api/users/logout` | 登出 |
| `GET` | `/api/users/me` | 当前登录人 |
| `POST` | `/api/users/forgot-password`、`/api/users/reset-password` | 邮件令牌流程 |

其余端点同样受用户集合钩子的约束。登录只认应用自己的登录接口：用户集合的登录钩子只接受它带过去的内部标记，别的方式调进来的登录一律回 `404`。v1.0.0 及之前 Payload 自带的登录入口可以用，而它在签发会话之后不过两步验证。
