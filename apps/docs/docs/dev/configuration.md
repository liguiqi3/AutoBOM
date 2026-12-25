---
title: 配置项
description: 全部环境变量：必填项、各干什么、默认值，以及本地与生产环境的差异
sidebar_position: 9
---

应用运行时的配置几乎都通过环境变量提供，模板见 `apps/web/.env.example`（复制为 `.env` 后修改；生产部署见仓库根目录的 `.env.production.example`）。带「可选」的不配置时使用默认值。例外是邮件、短信与验证码的提供方：它们在 `apps/web/config/messaging.json` 里选，环境变量只做覆盖，见[邮件与短信](#notifications)。

应用运行时读取这些变量，所以改完 `.env` 重启即可，不需要重新构建；只有文档站那一节是构建时读取的。

## 必需 {#required}

| 变量 | 说明 |
| --- | --- |
| `DATABASE_URL` | PostgreSQL 连接串。缺失时启动即失败 |
| `PAYLOAD_SECRET` | 会话与各类令牌的签名密钥。换成足够长的随机串，如 `openssl rand -hex 32`（少于 16 位时启动告警） |

`REDIS_URL`（默认按本机 `6379` 连接）在技术上不是必填：缺失时启动告警，应用能打开，但导入、匹配、导出都依赖队列，上传后的任务会一直停在「排队中」。实际部署请把它当作必需项。

## 数据库结构同步 {#db-push}

表结构只经迁移创建与升级（`pnpm migrate`）。按集合配置把结构「推送」到数据库（push）只在两件事同时成立时才会发生：`PAYLOAD_DB_PUSH=true`，**并且**连接串指向库名以 `_push` 结尾的一次性库（本机核对手写迁移的工具就是这么用的）。开发库、生产库与测试副本无论这个变量怎么写都不会被推送改掉结构——以前 `.env` 里留着一个 `true`，开发模式一启动就把迁移建的索引删了。

| 变量 | 说明 |
| --- | --- |
| `PAYLOAD_DB_PUSH` | 只有库名以 `_push` 结尾时才生效。平时不用设；预发、生产一律走 `pnpm migrate` |

**数据库要事先建好。** Payload 默认发现库不存在就自己建一个空库（开发模式下接着把表结构推进去）：连接串里库名写错时不会有任何报错，看上去像数据全没了。本项目关掉了这个行为，`DATABASE_URL` 指向不存在的库时启动直接失败。`docker compose up -d` 已经建好了 `autobom`；用自备的数据库时先建库，再执行 `pnpm migrate`。

:::caution push 模式每次启动都会发几条空操作 ALTER
Payload 的 `number` 字段只要配了 `defaultValue`（共 7 列），drizzle 的 push 比对就永远认为默认值有差异，每次启动都会执行 `ALTER TABLE … SET DEFAULT`。这是上游的比对逻辑，应用侧改不了。它们是空操作，但会短暂拿表级排他锁：多个进程同时启动时可能互相等待。测试进程照旧设 `PAYLOAD_DB_PUSH=false`。
:::

## 数据库连接池 {#db-pool}

每个进程（Web 与每个 Worker 各自开一组）有两个连接池：Payload 的查询池与平台层的共享查询池。默认值 20 + 5 = 每进程最多 25 条连接；多实例部署时按数据库的 `max_connections` 调整（`docker-compose.prod.yml` 把它设为 `POSTGRES_MAX_CONNECTIONS`，默认 200，约合 7 个进程）。运维台的「容量与多实例」一屏按实际配置估算还能起几个进程，说明见[部署与运维 · 扩展与多实例](/deploy/production#scale)。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PAYLOAD_DB_POOL_MAX` | `20` | Payload 连接池上限（每个进程）；2 到 100 的整数，写错回退 20 并在启动时告警 |
| `APP_DB_POOL_MAX` | `5` | 共享查询池上限（每个进程）；2 到 100 的整数，写错回退 5 并在启动时告警 |

物料导入的并发写入数按 `PAYLOAD_DB_POOL_MAX` 算（最多一半再留余量），调小连接池时它会跟着变小。

## 对外地址 {#urls}

| 变量 | 说明 |
| --- | --- |
| `PAYLOAD_SERVER_URL` | 应用的对外访问地址（带协议、不带结尾斜杠）。Payload REST（含 `/admin`）的跨站请求来源白名单由它生成，通知邮件里的链接也指向它。本地开发可不配；**生产环境必须配置**，否则跨站请求只靠会话 Cookie 的 `SameSite` 挡着，启动日志里也会有警告 |
| `REPO_URL` | 代码仓库地址，用于官网与页脚的链接（迁移到组织账号或镜像时修改） |

:::caution 部署变量不要用 NEXT_PUBLIC_ 前缀
以 `NEXT_PUBLIC_` 开头的变量会在**构建时**被内联进产物。同一个镜像换一个地址部署时，运行时设置的值不会生效，而且没有任何报错。本项目的部署变量都只在服务端读取，一律用不带前缀的名字；仓库里有单元测试守着这一条（`src/lib/env.test.ts`）。
:::

## 对象存储 {#storage}

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `S3_ENDPOINT`、`S3_BUCKET`、`S3_REGION` | —、`autobom`、`us-east-1` | S3 兼容服务的地址、存储桶与区域。存储桶名须符合 S3 规则：3 到 63 个字符，只能用小写字母、数字、点与连字符 |
| `S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY` | — | 凭证 |
| `S3_FORCE_PATH_STYLE` | `true` | 路径风格寻址（`地址/桶名/键`）。RustFS、MinIO 等自建服务需要；只支持虚拟主机风格的云服务设为 `false` |
| `LOCAL_STORAGE_ROOT` | `storage/` | **完全不配置** S3 时退化为本地目录；也可单独指定本地根目录 |

三项 `S3_ENDPOINT`、`S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY` 齐全才启用对象存储。`docker compose` 启动的 RustFS 对应的默认值写在 `.env.example` 里（账号 `autobom-dev` / `autobom-dev-secret`）。存储桶不存在时执行 `pnpm storage:ensure-bucket`：已存在就什么都不做；桶名不合法、服务连不上、凭据不对时会直接给出原因。

## 邮件与短信 {#notifications}

设置在 `apps/web/config/messaging.json` 里，**仓库里的这一份固定是 mock**：不连任何外部服务，要发的邮件与短信只记进进程内的发件箱与日志（日志里以 `[messaging:mock]` 开头）。注册验证、找回密码、验证码登录这些流程照常走通——mock 下签发验证码的接口会把验证码作为 `devCode` 带回来，页面上直接显示。

三层设置，后面的覆盖前面的：

1. `config/messaging.json`——仓库里的默认值。
2. 覆盖文件——`config/messaging.local.json`（不入库；示例见同目录的 `messaging.local.example.json`），或环境变量 `MESSAGING_CONFIG_FILE` 指定的路径。只写要改的项。
3. 环境变量——与旧版的变量名一致，设了非空的值才覆盖。

口令与密钥**不写进 JSON**，只从环境变量读（变量名在配置的 `passwordEnv`、`accessKeyIdEnv`、`accessKeySecretEnv` 里）。

| 配置项 | 环境变量 | 说明 |
| --- | --- | --- |
| `email.provider` | `MESSAGING_EMAIL_PROVIDER` | `mock`（默认）或 `smtp` |
| `email.from`、`email.fromName` | `EMAIL_FROM`、`EMAIL_FROM_NAME` | 发件人地址与名称 |
| `email.smtp.host`、`port`、`secure`、`user` | `EMAIL_SMTP_HOST`、`EMAIL_SMTP_PORT`、`EMAIL_SMTP_SECURE`、`EMAIL_SMTP_USER` | SMTP 服务；口令在 `EMAIL_SMTP_PASSWORD` |
| `sms.provider` | `MESSAGING_SMS_PROVIDER` | `mock`（默认）或 `aliyun` |
| `sms.codeSeconds` | `ALIYUN_SMS_VALID_SECONDS` | 短信验证码在服务侧的有效秒数（`300`） |
| `sms.aliyun.signName`、`templateCode`、`templateParam` | `ALIYUN_DYPNS_SIGN_NAME`、`ALIYUN_DYPNS_TEMPLATE_CODE`、`ALIYUN_DYPNS_TEMPLATE_PARAM` | 短信签名、模板与模板参数的原文 |
| `sms.aliyun.endpoint`、`countryCode` | `ALIYUN_DYPNS_ENDPOINT`、`ALIYUN_DYPNS_COUNTRY_CODE` | 号码认证服务端点（`dypnsapi.aliyuncs.com`）与区号（`86`） |
| `sms.aliyun.schemeName` | — | 方案名（`AutoBOM`） |
| `sms.aliyun.accessKeyIdEnv`、`accessKeySecretEnv` | — | 密钥所在的环境变量名（默认 `ALIYUN_ACCESS_KEY_ID`、`ALIYUN_ACCESS_KEY_SECRET`） |
| `code.length`、`code.ttlSeconds`、`code.exposeInMock` | — | 验证码位数（`6`）、应用签发的验证码多少秒内可用（`600`）、mock 下接口要不要带回 |
| `im.provider` | `MESSAGING_IM_PROVIDER` | IM 渠道的提供方：`mock`（默认，不联网只记进发件箱）、`none`（关闭）、`wecom`、`dingtalk`、`feishu`。后台「测试 IM 渠道」只对真实提供方发出请求 |
| `im.wecom.webhookUrlEnv` | — | 企业微信群机器人地址所在的环境变量名（默认 `IM_WECOM_WEBHOOK_URL`）；地址本身放在那个环境变量里，不写进 JSON |
| `im.dingtalk.webhookUrlEnv`、`secretEnv` | — | 钉钉自定义机器人的地址与加签口令所在的环境变量名（默认 `IM_DINGTALK_WEBHOOK_URL`、`IM_DINGTALK_SECRET`） |
| `im.feishu.webhookUrlEnv`、`secretEnv` | — | 飞书自定义机器人的地址与签名口令所在的环境变量名（默认 `IM_FEISHU_WEBHOOK_URL`、`IM_FEISHU_SECRET`） |
| — | `ALIYUN_SMS_RETURN_VERIFY_CODE` | `true` 时阿里云的接口响应带回验证码（本机核对用）。**生产必须为 `false`** |

**选了真实提供方但没配置完整**（比如选了 `smtp` 却没有口令）：消息不会发出、也不进发件箱，日志里记一条错误说明缺什么，签发验证码的接口**不会**把验证码带回来。交付前用 `pnpm messaging:check` 核对一遍，逐项确认的清单见[邮件与短信](/deploy/messaging)。

**生产环境下提供方还是 mock**：启动日志里会有警告；mock 的验证码也不会带回，除非显式设置 `MESSAGING_EXPOSE_MOCK_CODE=true`（流水线里的端到端就是这么跑的）。

**验证码通道不能用时，靠它的入口自动收起。** 一条通道「能用」指：选了真实提供方并且配置完整，或者提供方是 mock 并且验证码带得回来（上一段）。邮件通道不能用时，官网与登录页没有注册入口、注册页只留说明，注册接口与填邮箱的找回密码回 `503`、正文带 `code: "email_unavailable"`；短信通道不能用时，登录页没有「短信验证码登录」的页签，发送验证码（短信）、验证码登录与填手机号的找回密码回 `503`、正文带 `code: "sms_unavailable"`。页面上看到的样子见[验证码入口跟着服务走](/deploy/production#code-channels)。

复核的站内通知里有两种同时发邮件——「有人把 BOM 分派给我」与「BOM 复核超期」（首次与之后每天一次）。收件人取账号上的邮箱；邮件提供方是 `smtp` 并且配置完整时才发，否则只留站内通知、邮件静默跳过。邮件里的链接指向 `PAYLOAD_SERVER_URL`，没配置时是 `http://localhost:3000`，所以**要对外发提醒邮件的部署必须把它配成实际地址**。通知类邮件按收件人账号上的「通知语言」写（账号安全页上自己选，或由管理员在后台的「用户」里选），没有设置时用系统默认语言（中文），不随界面的语言变化；邮箱验证码邮件按发码时的界面语言写，定时报表按配置的「报表语言」写；发送失败只记一条错误日志，站内通知不受影响。

## 上传与匹配 {#tuning}

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `BOM_UPLOAD_MAX_BYTES` | `52428800` | BOM 上传大小上限（50 MB）。开放 API 的异步转化接口的请求体上限也是它 |
| `ASYNC_CONVERT_MAX_ROWS` | `10000` | 开放 API 的异步转化（`POST /api/v1/convert/async` 与 Odoo 清单的异步接口）单次最多行数；同步转化固定 500 行，不随这个变量变 |
| `MATCHING_CANDIDATE_LIMIT` | `5` | 每行保留的候选数 |
| `PACKAGE_MATCH_BONUS` | `4` | 封装加分：行与物料的封装键一致时加（封装按键比，见[匹配引擎](/dev/matching-engine#package-key)） |
| `CLASSIFICATION_RULE_BONUS` | `4` | 分类规则命中加分 |
| `PN_FUZZY_THRESHOLD` | `0.9` | PN 模糊匹配的相似度门槛 |
| `PN_FUZZY_SCAN_LIMIT` | `120` | PN 模糊匹配的扫描条数上限 |
| `TRUTH_SCAN_LIMIT` | `200` | 真值表扫描条数上限 |
| `TRUTH_CATEGORY_BOOST` | `6` | 真值位号类别命中加分 |
| `TRUTH_CONFLICT_DEMOTION` | `8` | 真值类别冲突降分 |

这些参数的含义见 [匹配引擎](/dev/matching-engine#tuning)。

## 系统设置（在后台改，不是环境变量） {#system-settings}

有一批运行参数不在环境变量里，在后台的「系统设置」里改：读取要「进入后台」权限点，修改只有系统管理员可以，每次修改都写审计。与发布前仿真有关的是三项：

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| 发布规则版本前检查仿真门槛 | 关 | 打开之后，草稿要有一份「算数」的仿真、匹配率下降不超过上限才能发布；确有把握可以写明原因（5 到 500 个字）越过，原因进版本记录与审计日志。关着时仿真只是参考，不拦发布 |
| 允许的匹配率下降（百分点） | 0（0 到 100 的整数） | 门槛打开时，匹配率下降超过这么多百分点就拒绝发布；0 表示只要下降就拒绝 |
| 发布前仿真的固定样本清单 | 空（至多 20 份 BOM） | 每次仿真默认用这份清单里的 BOM，门槛也只认用这份清单做的仿真。清单里不可用的 BOM（已删、没解析完、没有行）跳过，全都不可用时发起仿真会被拒绝。留空时默认取最近 3 份 BOM，哪一次仿真都算数 |

「算数」指仿真之后草稿的规则没有改过、仿真比的基线就是此刻运行采用的版本、（设了清单时）用的是清单里的 BOM。整个流程见[用户指南 · 规则版本](/user-guide/rules#simulate)。保留期与每日维护的几项设置也在系统设置里，见[数据模型 · 数据保留](/dev/data-model#retention)。

## 监控指标 {#metrics}

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `METRICS_TOKEN` | 未配置 | 指标端点 `GET /api/metrics` 的抓取令牌。Prometheus 这类抓取方没有登录会话，用 `Authorization: Bearer <令牌>` 过门；至少 16 位，建议用 `openssl rand -hex 24` 生成。不配置时这条路径整个关闭，端点只接受登录且有「进入后台」权限点的会话；不足 16 位时启动会告警并按没配置处理 |

指标的内容、抓取配置与告警建议见 [生产部署 · 监控指标](/deploy/production#metrics)。

## 开放 API 用量 {#api-usage}

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `API_USAGE_TIMEZONE` | `Asia/Shanghai` | 开放 API 的用量按天统计、每日转化额度算「一天」所用的时区，填 IANA 时区名。写错了回退 `UTC`，启动时在日志里告警；只影响之后怎么算自然日，已记录的用量行不动。 |
| `API_USAGE_QUOTA_ALERT_THRESHOLDS` | `80,100` | 每日转化额度的提醒阈值：逗号分隔的 1 到 100 的整数（重复的去掉、从小到大排）。后台 Worker 每 30 秒看一遍今天有用量、启用的、设了额度的密钥，已受理的转化次数到了哪一档，就给密钥的主人发一条站内通知加一封邮件。同一档在同一天、同一个额度下只提醒一次，额度调整之后同一档会再提醒一次；一次跨过几档时只发最高的那一档。写错了回退默认值，并在日志里告警 |
| `API_USAGE_RETENTION_DAYS` | `400` | 用量明细保留多少天（查用量最多回看 90 天，默认值留出了对账的余量）。过了保留期的用量行由同一个后台任务分批清理，每次清理留一条审计（动作 `prune_api_usage`）。`0` 表示一直保留；写错了回退默认值，并在日志里告警 |

密钥持有人在 `GET /api/v1/usage` 与「我的 API 用量」页（`/account/api-usage`）看自己名下的用量，管理人员在 `/admin/integrations` 看全体的；每日转化额度怎么算、超限时怎么回、怎么导出，见 [公共 API · 用量统计与每日转化额度](/api/integrations#usage)。

## 集成、出站 Webhook 与后台任务 {#integrations}

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `JIRA_WEBHOOK_SECRET` | 未配置 | Jira 入站 Webhook（`POST /api/v1/integrations/jira/webhook`）的验签口令：Jira 在请求头 `X-Hub-Signature` 里带 `sha256=<HMAC>`，服务端用同一个口令对原始请求体算 HMAC-SHA256 后比对；也接受 `X-Hub-Signature` 为空、`X-Jira-Webhook-Token` 与口令相同的情形。不配置时不验签 |
| `WEBHOOK_ALLOW_HTTP` | 未配置 | 出站 Webhook 的目标地址默认必须是 `https://`（离线演练可以用 `mock://`）。设为 `true` 才允许 `http://`——只在内网调试时用 |
| `WEBHOOK_ALLOW_PRIVATE_URLS` | 未配置 | 出站 Webhook 默认拒绝推送到内网与本机地址（防 SSRF）。设为 `true` 才允许——只在订阅方确实在内网时用 |
| `OUTBOX_DISPATCH_TIMEOUT_MS` | `1500` | 事务提交后把外箱任务投递到 Redis 的最长等待（毫秒）。超时不丢任务：外箱行保留为「待派发」，由 Worker 每秒的中继补发 |
| `PG_BIN_DIR` | 未配置 | `pnpm backup` / `pnpm restore` 找 `pg_dump` 与 `psql` 的目录。不配置时先找仓库内的隔离开发目录，再找系统 `PATH` |

外部连接（Odoo、Jira、Confluence）的凭据不在这里：连接配置里只填**环境变量名**（`secretEnvKey`），口令本身放在运行应用与 Worker 的进程环境里，名字由建连接的人定，见[企业集成](/dev/integrations)。IM 渠道的提供方与机器人地址见上面的[邮件与短信](#notifications)；单点登录的参数见下一节；两步验证不需要配置任何变量。

## 单点登录（OIDC） {#oidc}

登录页上的「企业单点登录」由环境变量打开。这一家的凭据只从环境变量读，不入库、不进配置文件；登录走 Authorization Code + PKCE，ID Token 强制验签（验签公钥从签发方的发现文档或 `OIDC_JWKS_URI` 拿），state 用 HMAC-SHA256 签名后放在 Cookie 里、用过即清，防 CSRF 与重放。企业登录要用到的每一个地址（发现文档、授权、令牌、公钥表、userinfo）都只允许 https。内置这一家之外还能在后台配置更多提供方（含通用 OAuth 2 与 OAuth 1.0a），见下面的[后台配置的更多提供方](#sso-providers)。行为细节见[安全设计 › 企业登录](/dev/security#sso)。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `OIDC_ISSUER_URL` | 未配置 | 身份提供方的 Issuer 地址（不带结尾斜杠）。**三项 `OIDC_ISSUER_URL`、`OIDC_CLIENT_ID`、`OIDC_CLIENT_SECRET` 都配了才启用**，缺任何一项登录页都不显示单点登录入口。发现文档从 `<Issuer>/.well-known/openid-configuration` 取 |
| `OIDC_CLIENT_ID`、`OIDC_CLIENT_SECRET` | 未配置 | 在身份提供方那边登记的应用 ID 与口令（令牌端点的客户端认证用） |
| `OIDC_REDIRECT_URI` | `<PAYLOAD_SERVER_URL>/api/auth/oidc/callback` | 回调地址。身份提供方那边要把它登记为允许的跳转地址；`PAYLOAD_SERVER_URL` 没配置时按 `http://localhost:3000` 拼 |
| `OIDC_AUTHORIZATION_ENDPOINT`、`OIDC_TOKEN_ENDPOINT` | 从发现文档取 | 授权与令牌端点。环境变量显式配置的**优先于发现文档**；都没配时从发现文档取，发现文档也没有这两个字段再按 `<Issuer>/authorize`、`<Issuer>/oauth/token` 回退。每一个要用的地址都只允许 https |
| `OIDC_JWKS_URI` | 未配置 | 验签用的公钥表（JWKS）地址，默认从发现文档的 `jwks_uri` 取。两边都没有时登录整个被拦（企业登录不可用）。配了它、并且授权与令牌端点也都显式配置了时，发现文档取不到不再拦路 |
| `OIDC_USERINFO_ENDPOINT` | 未配置 | userinfo 地址：ID Token 里缺 `email` 或 `email_verified` 时，用访问令牌到这里取。默认从发现文档取；取不到只是拿不到邮箱，不拦登录 |
| `OIDC_TOKEN_AUTH_METHOD` | `basic` | 令牌端点的客户端认证方式：`basic` 是 `client_secret_basic`（凭据放 HTTP Basic 头），`post` 换成 `client_secret_post`（凭据放表单）；写了别的值按 `basic` 处理 |
| `OIDC_ID_TOKEN_ALGS` | `RS256,PS256,ES256` | ID Token 允许的签名算法（逗号分隔），与默认清单取交集，**只能缩小不能放开**；`none` 与 `HS*` 永远不行。缩成空清单按配置错误处理（登录显示不可用，原因类别 `config_invalid`） |
| `OIDC_TRUST_EMAIL` | 未配置 | 设为 `true` 时，这家提供方的邮箱一律当作已验证：有的提供方不带 `email_verified`，由运维确认这家可信之后打开。按邮箱关联已有账号永远要求邮箱已验证，这是唯一的例外通道 |
| `OIDC_ALLOW_UNVERIFIED_EMAIL_PROVISION` | 未配置 | 设为 `true` 时，未验证的邮箱也允许用来新建账号（要与 `OIDC_AUTO_PROVISION=true` 一起打开）：同邮箱已有账号的不建，建出来的账号不标成「邮箱已验证」。按邮箱关联已有账号不受它影响，那一步永远要求已验证 |
| `OIDC_PROVIDER_NAME` | 未配置 | 登录按钮上显示的名字。不配置时按当前界面语言显示通用叫法（中文界面是「企业单点登录 (OIDC)」） |
| `OIDC_SCOPES` | `openid email profile` | 申请的范围 |
| `OIDC_AUTO_PROVISION` | 未配置 | 设为 `true` 时，首次单点登录的人自动建账号（否则要事先由管理员建好、邮箱一致）。建号用的邮箱默认也要已验证，见 `OIDC_ALLOW_UNVERIFIED_EMAIL_PROVISION` |
| `OIDC_DEFAULT_ROLE` | `user` | 自动建账号时给的角色编码 |

升级之后可能登不上的几种情形与处理办法，见[升级 · 企业单点登录](/deploy/upgrade#oidc)。

### 后台配置的更多提供方 {#sso-providers}

环境变量配置的内置那一家之外，管理员还可以在后台的「企业登录提供方」集合里配置更多提供方，每家一个「使用 `{名称}` 登录」按钮出现在登录页上。进后台谁都可以（`admin.access`），但新建、修改、删除要有 `sso.manage` 权限点（内置角色里只有系统管理员有），每次保存都进审计日志。要点：

- **类型**：`oidc`（走发现文档与 ID Token 验签，slug `oidc` 保留给内置那一家，后台建不出同名提供方）、`oauth2`（通用 OAuth 2：授权码 + PKCE/S256，可不带 OIDC 的 ID Token）、`oauth1`（OAuth 1.0a：HMAC-SHA1 或 RSA-SHA1 签名，临时令牌 → 授权 → 换访问令牌）。
- **标识（slug）**：小写字母、数字与连字符，全局唯一，创建后不能改；它出现在登录发起与回调的地址里（`/api/auth/sso/<slug>/login`、`/callback`），`slug=oidc` 会原样转到内置那一路。
- **端点**：逐条校验必须 `https://`。OAuth 2 填授权、令牌、userinfo 三个地址；OAuth 1.0a 填临时令牌、访问令牌与 userinfo；OIDC 填签发方地址即可走发现文档，也可以逐条显式覆盖。OAuth 1.0a 的地址不要带查询串——签名基串只含路径，查询串不参与签名，严格的提供方会签名对不上。
- **密钥**：Client Secret（OAuth 2 / OAuth 1.0a HMAC）与 RSA 私钥（OAuth 1.0a RSA-SHA1）是**只写**输入：提交后用 AES-256-GCM 加密入库，后台表单与 REST 都读不回明文；留空表示沿用库里已存的密文，不提交密文就不会被改动。
- **账号关联**：`linkByEmail` 默认关——开了之后，外部身份映射出的邮箱**并且提供方确认已验证**（或运维显式开了 `trustEmail`）才允许认领同邮箱的本地账号；`trustEmail` 的风险（有人能在提供方那边填任意邮箱时冒用别人的账号）写在字段说明里。`autoProvision` 开着时，关联不上的外部身份自动新建账号，建出来的账号不标「邮箱已验证」，默认角色可选（不填用普通用户）。
- **回调地址的基准**：后台配置的每一家都以 `PAYLOAD_SERVER_URL` 为回调地址的基准（`<PAYLOAD_SERVER_URL>/api/auth/sso/<slug>/callback`），提供方那边要把它登记为允许的跳转地址；`PAYLOAD_SERVER_URL` 没配时用请求自己的 origin，反向代理后面的部署要显式配置。登录发起与回调两个接口各有限流（与内置那一家共用每分钟 60 次的桶）。
- 登录页按钮按提供方的「启用」开关显隐，名称按界面语言取（名称与英文名两个字段）。行为与安全的细节见[安全设计 › 企业登录](/dev/security#sso)。

## 本地脚本与演示 {#scripts}

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `AUTOBOM_ADMIN_EMAIL`、`AUTOBOM_ADMIN_PASSWORD` | `admin@autobom.local` / `AutoBOM@123456` | `pnpm seed:dev` 创建的初始管理员。默认口令写在文档里，生产环境（`NODE_ENV=production`）不用它：没设 `AUTOBOM_ADMIN_PASSWORD` 时建不出管理员，登录与设口令的入口也都拒绝它。已有的管理员不因重复执行而换口令，除非这里换了新的值 |
| `AUTOBOM_ALLOW_DEFAULT_PASSWORD` | 未设置 | 设为 `true` 时，生产环境也放行文档里公开的默认口令。只用于内部网络里试用，见[生产环境](/deploy/production#first-run) |
| `AUTOBOM_DEMO_EMAIL`、`AUTOBOM_DEMO_PASSWORD` | `demo@autobom.local` / `Demo@123456` | `pnpm seed:demo` 创建的试用账号；密码只从环境变量读 |
| `AUTOBOM_DEMO_PUBLIC` | 未设置 | 设为 `true` 时官网出现「在线演示」页并写出试用账号，见[在线演示](/deploy/production#demo)。公开之后，试用账号不因连续输错密码而被锁 |
| `AUTOBOM_SAMPLE_BOM_DIR` | 仓库里的 `samples/bom` | 上传页「用示例文件试一试」与 `pnpm seed:demo` 读取的示例 BOM 目录。应用在读它，不只是脚本。默认是随仓库提供的虚构示例数据包；想用自己的文件当示例，指到自己的目录 |
| `AUTOBOM_RULES_DIR`、`AUTOBOM_MATERIALS_FILE`、`AUTOBOM_TRUTH_FILE` | 仓库里的 `json/` 与 `samples/` 下的两个 xlsx | `pnpm seed:demo` 读取规则、物料库与真值表的位置。默认是规则库与虚构示例数据包；换成自己的文件时指过去，文件不在的步骤逐项跳过 |
| `PREWARM_URL` | `http://localhost:3000` | `pnpm prewarm` 预热的站点地址 |
| `LOADTEST_EMAIL`、`LOADTEST_PASSWORD`、`LOADTEST_BASE` | — / — / `http://localhost:3000` | `pnpm loadtest` 登录用的账号、口令与要打的应用地址；口令只从环境变量读，见[压测](/deploy/production#loadtest) |
| `CI` | — | 设置后命令行工具按非交互处理（例如 `pnpm migrate` 自动跳过确认） |

## 文档站 {#docs}

文档站（`apps/docs`）在构建时读取：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DOCS_BASE_URL` | `/docs/` | 站点基地址。挂在本应用下用默认；部署到 GitHub Pages 时设为 `/<仓库名>/` |
| `DOCS_URL` | `https://autobom.example.com` | 站点的完整地址（站点地图用） |
| `DOCS_ORG`、`DOCS_PROJECT` | `liguiqi3`、`AutoBOM` | 仓库归属，fork 后部署时改成自己的 |
| `DOCS_REPO_URL` | `https://github.com/<组织>/<仓库>` | 「编辑此页」与页脚链接指向的仓库 |
| `DOCS_APP_URL` | 空 | 文档独立部署时，应用页面的前缀；同源部署留空 |
