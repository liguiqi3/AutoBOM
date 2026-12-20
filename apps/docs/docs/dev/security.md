---
title: 安全设计
description: 登录与会话、跨站请求伪造的防护、两步验证、单点登录、开放 API 密钥、权限模型与后台门禁、对外请求的 SSRF 防护、凭据与审计快照的处理、安全响应头，以及每一项是怎么验证的
sidebar_position: 5.8
---

本页把散在各处的安全设计集中说明，并给出代码落点与验证方式，方便部署前评审与改动时自查。权限点、角色与数据范围的细节在[权限、访问控制与审计](/dev/access-control)，正则的防回溯在[正则安全](/dev/regex-safety)，漏洞报告流程在[安全策略](/contribute/security)。

## 登录与会话 {#sessions}

- 口令至少 8 位，存的是哈希。登录失败与账号不存在回同一个响应，不区分。
- **会话记在服务端**（`users_sessions`，每个会话一个 `sid`）；签发的令牌用 `payload.secret` 签名且必须带会话标识，服务端按 `sid` 核对会话是否存在——所以登出、撤销单个会话、强制下线都能立即生效。
- 会话 Cookie 是 `HttpOnly; SameSite=Lax`，生产环境加 `Secure`；默认 8 小时，「记住我」30 天。
- 登录接口按 IP 限流（每分钟 60 次）；密码连续输错 5 次再按账号临时锁定 10 分钟（Payload 自带，状态在 `users.lock_until`；锁定期间回 `429` 与 `Retry-After`）；账号被禁用、锁定或未验证时拒绝并记审计。
- **登录不透露邮箱有没有注册**：没注册的邮箱在限流存储里按 Payload 的口径记失败与锁定（`modules/identity/services/loginEnumerationGuard.ts`：连续输错 5 次起锁 10 分钟、锁定期间不延长、过期之后计数重来；失败次数保留 24 小时——Payload 的累计没有期限，隔开超过一天的前几次不计入），并做一遍同样的口令哈希（Payload 找不到账号时不做）；登录接口对两种情况走同一个出口，邮箱先转小写再查。计数用的是带到期时间的计数（`lib/security/rateLimit.ts` 的 `incrementTimedCounter`，到期时间从第一次加一起算，不对齐时钟）。
- **登录只有一个入口**：用户集合的登录钩子（`guardLoginEntry`）只认应用自己的登录接口带过去的内部标记（`LOGIN_ROUTE_CONTEXT`），Payload 自带的 `POST /api/users/login` 因此回 `404`。那个入口在签发会话之后不过两步验证——v1.0.0 及之前，开了两步验证的账号只凭邮箱 + 密码调它就能登录（2026-12-06 生产模式实测）。
- **文档里公开的默认口令只在自己的电脑上用**（`lib/auth/defaultAdmin.ts`）：生产环境（`NODE_ENV=production`）没有显式放行（`AUTOBOM_ALLOW_DEFAULT_PASSWORD=true`）时，登录接口对任何账号都拒绝这个口令——不查账号、不验口令，记一条「登录被拦截」的审计，不记口令。写口令的入口同样拒绝：用户集合的操作钩子拦新建与修改（原始口令只在操作开始时还看得到），找回密码的接口自己拦（Payload 的那一步不跑集合的变更钩子）。`pnpm seed:dev` 在生产环境没设 `AUTOBOM_ADMIN_PASSWORD` 时也不用它建账号，并且不再把已有管理员的口令重置回默认值。
- **公开的试用账号不因输错而被锁**（`isPublicDemoAccount`）：部署设了 `AUTOBOM_DEMO_PUBLIC=true` 时，登录接口在验口令之前清掉试用账号上的锁定（`clearLoginLock`，这一次写入不落审计）。按来源地址的限流照旧。
- **验证码通道不能用时入口收起**（`lib/messaging` 的 `codeChannelUsable`）：没配邮件服务时注册入口与找回密码关闭、没配短信服务时验证码登录关闭，相关接口回 `503` 并带 `code`（`email_unavailable` / `sms_unavailable`）。页面上看到的样子见[验证码入口跟着服务走](/deploy/production#code-channels)。

## 跨站请求伪造（CSRF） {#csrf}

登录态靠 Cookie 传递，所以**带 Cookie 的请求只有来自可信来源才会被认作已登录**：有 `Origin` 头时它必须等于配置的 `PAYLOAD_SERVER_URL`（跨站请求来源白名单由它生成）；没有 `Origin`（比如浏览器对同源的 GET 导航）时看 `Sec-Fetch-Site`，只有 `same-origin` / `none` 才算可信。浏览器会自动带上这些头，页面里不用处理；脚本与外部系统调用时要么补 `Origin` 与同站标记，要么改用 `Authorization` 头带会话令牌（见[认证接口](/api/auth#api-clients)）。

`PAYLOAD_SERVER_URL` 在生产环境必须配置：不配的话跨站请求只靠 Cookie 的 `SameSite` 挡着，启动日志里会有警告。

## 两步验证 {#two-factor}

基于时间的一次性密码（`lib/security/totp.ts`）：HMAC-SHA1、6 位、30 秒一步，允许前后各一步的时钟偏差。

- 密钥用应用的加密密钥（`PAYLOAD_SECRET`）加密后存在账号上；8 个备用恢复码只存哈希，每个只能用一次。
- 启用要走两步：先生成密钥（同时作废之前的密钥与备用码），再用验证器上的码确认。停用自己要带一个有效的码；有「用户：管理」权限点的账号可以替别人停用，审计里记为强制停用。
- 开了之后，密码登录多一步：没带 `totpCode` 回 `401` 与 `requires2FA: true`，并且把刚刚签发的会话清掉。动态码或备用码都行。
- **密码登录与短信验证码登录都作用**（`app/api/auth/login/route.ts`、`app/api/auth/login-code/route.ts`）：短信登录在验证码验对之后还要过动态码或备用恢复码，第二步用第一步签发的 5 分钟一次性凭据（`lib/auth/pending2fa.ts`）；单点登录把校验交给身份提供商。v1.0.0 及之前短信验证码登录不校验动态码。验证码相关的接口另有输错锁定与限流：同一个目标、同一个用途的验证码 10 分钟内输错 5 次即锁定；动态码每个账号、每条登录路径 5 分钟内最多试 10 次（`verifyLoginSecondFactor`，两条路径各记各的）；密码对了但没过动态码不算登录，不记登录审计、不刷新最近登录时间；发验证码、注册、找回密码、验证码登录按来源 IP 计数（`lib/security/rateLimit.ts` 的 `AUTH_RATE_LIMITS`，`lib/auth/verificationCode.ts`）。

## 单点登录（OIDC） {#oidc}

- 凭据只从环境变量读（`OIDC_*`，见[配置项](/dev/configuration#oidc)），不入库、不进配置文件。
- Authorization Code + PKCE（S256）；`state` 用 HMAC-SHA256 签名后放在 10 分钟有效的 Cookie（`autobom-oidc-state`）里，用过即清，进程内再记一层「已消费」，重放一律拒——回调先核 Cookie 的签名与 `state` 参数，都对了才记已消费。Cookie 的 Path 限定在 `/api/auth/oidc`，属性与会话 Cookie 同一套（HttpOnly、SameSite=Lax、生产加 Secure）。
- **ID Token 强制验签**（`lib/security/idToken.ts`、`oidcJwks.ts`、`oidcDiscovery.ts`）：端点从签发方的发现文档 `<Issuer>/.well-known/openid-configuration` 取（超时 5 秒，文档里的 `issuer` 必须与配置一致，进程内缓存 1 小时），环境变量显式配置的优先。JWKS 缓存 15 分钟（尊重 `Cache-Control: max-age`，下限 5 分钟、上限 1 小时），遇到不认识的 `kid` 强制重取一次；带私有成分的密钥不进候选。ID Token 只认三段的紧凑 JWS，`alg` 只认允许清单（默认 RS256 / PS256 / ES256，`OIDC_ID_TOKEN_ALGS` 只能缩小；`none` 与 `HS*` 永远不行），带 `crit` 头拒；声明核对 `iss`、`aud`（要含 `client_id`；多个受众必须带 `azp` 且等于它）、`exp`、`iat` / `nbf`（60 秒时钟偏差）、`nonce`、`sub`。
- **失败即拦（fail closed）**：拿不到 JWKS、验签不过、令牌端点失败、userinfo 返回的 `sub` 与 ID Token 对不上，一律不让登录。对外只回「企业登录暂时不可用，请联系管理员。」（HTTP 503、错误码 `oidc_unavailable`、带追踪号）；具体原因只进服务端日志（原因类别 + 追踪号，不写令牌、断言与邮箱）。登录发起前就解析端点与 JWKS：配置不齐在发起这一步就拦下，不让使用者走完企业登录才被打回。
- **只允许 https**：发现文档、授权、令牌、JWKS、userinfo 每一个地址都只允许 https；本机回环地址上的 http 只在非生产环境放行（用例里的假提供方监听 `127.0.0.1`）。
- **邮箱归属**：只有企业那边确认已验证的邮箱（`email_verified` 为 true，或运维显式打开 `OIDC_TRUST_EMAIL=true`）才能用来关联已有账号——没有例外开关。没验证的邮箱要新建账号，必须同时打开 `OIDC_AUTO_PROVISION` 与 `OIDC_ALLOW_UNVERIFIED_EMAIL_PROVISION`；这时同邮箱已经有账号的不建，建出来的账号不标成「邮箱已验证」。ID Token 里缺 `email` 或 `email_verified` 时用访问令牌去 userinfo 取（返回的 `sub` 必须与 ID Token 的一致）；取不到只是拿不到邮箱，不放过任何断言。拒绝的几句话（邮箱没有通过验证、没有返回可用的邮箱地址、尚未注册）对「有账号但没关联」与「没有账号」回得一样，不透露这个邮箱有没有注册。
- 就绪检查：`GET /api/auth/oidc/status` 回 `ready` 与原因类别 `readyReason`（`not_configured` / `config_invalid` / `insecure_endpoint` / `keys_unavailable`），不回任何地址与密钥；登录页按钮按 `ready` 显隐还没有接，目前按钮只看三项凭据是否配齐。登录与回调两个接口各有限流（每分钟 60 次，按来源 IP）。
- 身份对应本地账号：先按 `users.oidc_subject`（存值格式 `${iss}|${sub}`，`iss` 去尾斜杠——这次没改，已有的绑定照常可用）精确命中，其次只有已验证的邮箱才按邮箱关联并补绑（审计记「更新」）；自动建号由用户集合的钩子记「新建」。账号被停用时拒绝并记审计 `login_blocked`。

## 开放 API 密钥 {#api-keys}

- 密钥只显示一次；库里只有前缀与 SHA-256 哈希，比对用常数时间函数。
- 作用域决定能调哪些接口，同时还要绑定账号具备对应的权限点（取交集）；密钥的客户范围与账号的客户范围取交集，**只收窄、不放大**。
- 每把密钥独立的每分钟限流，可以设每日转化额度，用量与「被拒绝」「被限流」都按密钥记着——密钥泄露时能从用量里看出来，吊销立即生效。

实现细节见[开放 API 网关](/dev/open-api)。

## 权限与后台门禁 {#authorization}

- 权限点全集只有一处定义（`lib/access/permissions.ts`），访问策略 = 权限点判断 + 角色上的数据范围（全部 / 授权客户 / 本人）。
- **Local API 不显式 `overrideAccess: false` 就是不鉴权**——页面、路由、脚本里读数据必须带 `user` 并关掉 `overrideAccess`；架构守护与评审都盯着这一条。
- 写账号的路由必须带 `user`，否则有限的管理员能造出系统管理员。角色与账号另有一组防护（`modules/identity/services/roleGuards.ts`，后台表单与接口共用）：角色的编码与「内置」标记创建后不能改；系统管理员角色不能被削弱或停用；内置角色与还有账号在用的角色不能删除；非系统管理员调整角色或给账号分派角色时不能给出比自己更多的权限或更大的数据范围；只有系统管理员能分派系统管理员角色、改动或删除系统管理员的账号；任何人都不能改自己的角色与账号状态。
- 后台统一入口 `src/proxy.ts`：没有会话访问 `/admin/…` 转到工作台的登录页并带上原地址，登录后回到原页面；只有建第一个用户、找回口令这几条是公开的。
- 拒绝原因按权限点写（「当前账号没有『…』权限」），无权访问的资源回 404、不泄露是否存在。

## 对外请求的 SSRF 防护 {#ssrf}

- **出站 Webhook**（`validateWebhookUrl`）：地址必须是 `https://`（离线演练可以用 `mock://`），并且不能是内网或本机地址（`localhost`、回环、`10.*`、`172.16–31.*`、`192.168.*`、`169.254.*`、`*.local` 等）。确有需要时用环境变量 `WEBHOOK_ALLOW_HTTP`、`WEBHOOK_ALLOW_PRIVATE_URLS` 放开——只在内网调试时用。
- **外部连接的地址**（Odoo / Jira / Confluence 的 `baseUrl`）由管理员配置：建与改连接都要「角色：管理」权限点。
- **Jira 入站 Webhook**：设了 `JIRA_WEBHOOK_SECRET` 才验签（HMAC-SHA256 或令牌）；对公网开放时必须配置，否则不验签。没有时间戳或防重放，处理是幂等的。

## 凭据与敏感信息 {#secrets}

- 口令、令牌、API 密钥这类凭据**不进数据库、不进 JSON 配置**：外部连接只存环境变量名；邮件与短信的口令只从环境变量读；单点登录的凭据只从环境变量读。
- 例外是出站 Webhook 的签名口令：它是订阅的一部分，存在库里，但字段只写不读（接口与后台都读不回明文）。
- 审计快照写入前脱敏（`sanitizeAuditSnapshot`），口令类的字段不会进审计。
- 接口意外错误的记录（`request-errors` 集合，见[可观测性](/dev/observability#request-errors)）只收方法、路径（不带查询串）、状态码、错误的名称 / 原因 / 代码 / 调用栈、登录会话的账号与应用版本，不取请求体、查询串与请求头。原因与调用栈在落库之前经 `redactSecrets` 抹掉口令（连接串里的口令、`password=` 这类键值、`Authorization` 头与 Bearer 令牌）并截断；脱敏出错时这一条不落库，只进服务端日志。记录只有「进入后台」权限点读得到，保留 90 天。
- 备份包的清单里只有校验和与行数，数据库口令绝不写进文件。
- 仓库里也不进凭据：环境文件、私钥与证书、登录凭据文件、抓包与浏览器会话、数据库转储与备份包都列在 `.gitignore` 里；提交之前 `pre-commit` 钩子（`scripts/secrets-check.mjs`）查一遍暂存的改动，持续集成用同一份规则查全部跟踪文件（`pnpm secrets:check`）。这是绊线不是保证：写得不像密钥的密钥查不出来，真实的客户与人名也不在规则里——提交之前自己再看一眼。会进公开仓库的文件、提交说明与发布说明里不写密钥、真实的账号与服务器上的其它项目。
- 导出的 CSV（用量）对以 `=`、`+`、`-`、`@` 开头的文本补单引号，不被表格软件当成公式执行。
- 启动时校验：`PAYLOAD_SECRET` 少于 16 位告警；抓取令牌不足 16 位按没配置处理；生产环境的邮件 / 短信提供方还是 mock 时告警。

## 上传与解析 {#uploads}

- 文件类型按扩展名白名单（BOM 只认 `.xlsx`、`.xlsm`），大小上限 50 MB（`BOM_UPLOAD_MAX_BYTES`）；解析在导入器里按纯函数做，不执行工作簿里的宏。
- 开放 API 的 JSON 请求体有体积上限（`readJsonBody`），行数有上限（同步 500、异步 10,000）。
- 正则算子在保存前有基本约束与回溯实测，超时即终止（见[正则安全](/dev/regex-safety)）。

## 数据库 {#database}

- 表结构只经迁移创建与升级；按配置「推送」结构只在连接串指向名字以 `_push` 结尾的一次性库时才会发生，开发库与生产库不会被推送改掉。
- Payload 默认发现库不存在就自己建一个空库，本项目关掉了：连接串写错时启动直接失败，不会出现「数据全没了」的假象。
- 清理类操作一律「先查出 ID、放进事务、再按 ID 删」，删除语句的子查询里写错列名会变成全表。

## 安全响应头 {#headers}

应用对所有响应设置四个头（`next.config.ts`）：`X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN`、`Referrer-Policy: strict-origin-when-cross-origin`、`Permissions-Policy: camera=(), microphone=(), geolocation=()`。HSTS 与内容安全策略交给反向代理（见[生产部署 · 反向代理](/deploy/production#reverse-proxy)）。唯一的路径级例外是焊接的可嵌入查看器页 `/embed/solder/…`：它要被别的系统跨源 iframe，这一条路径上改设 `Referrer-Policy: no-referrer`、`X-Robots-Tag: noindex` 与 `Content-Security-Policy: frame-ancestors *`（支持 CSP 的浏览器按 frame-ancestors 判，压过 `X-Frame-Options`；`X-Frame-Options` 本身撤不掉）——路径级规则写在全站规则之后，同名的头以它为准。

## 怎么验证 {#verification}

| 项 | 验证 |
| --- | --- |
| 权限 | 集成用例按角色用 URL 打开页面、按权限点调接口，允许与拒绝各一条；自建角色的权限点与内置角色对齐。**权限验收必须按角色用 URL 打开页面，REST 通过不算数** |
| 防护类改动 | 反向验证：把防护有意改坏一处，确认有用例失败；改坏只能放在一次性副本上（曾经削弱过开发库的系统管理员角色） |
| 开放 API | 鉴权矩阵（401 / 403 / 200）、作用域、客户范围、额度与限流，端到端对着运行中的应用用两套 SDK 真实调用 |
| 两步验证与单点登录 | 集成与端到端各覆盖启用、登录的第二步、停用与回跳；单点登录的流程用替身身份提供方 |
| 默认口令、试用账号的锁定豁免与验证码入口 | 集成用例把环境变量换成生产环境逐项验证（`tests/int/launchAccountGuards.int.spec.ts`）；端到端在关掉验证码通道的生产模式上另跑一遍（`tests/e2e/launchGuards.e2e.spec.ts`，设 `E2E_CHANNELS_OFF=1`） |
| 出站 Webhook | 签名、私网与 http 地址被拒、超时与重试、重放时的认领 |
| 依赖 | `pnpm audit`；升级依赖按「读发布说明 → 升级与审计 → 重新生成类型 → 手写迁移并演练」的步骤走 |

## 相关页面 {#next}

- [权限、访问控制与审计](/dev/access-control)
- [正则安全](/dev/regex-safety)
- [开放 API 网关](/dev/open-api)
- [生产部署](/deploy/production)
- [安全策略](/contribute/security)
