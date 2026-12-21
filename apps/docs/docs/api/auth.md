---
title: 认证接口
description: 注册、验证码、密码与短信登录、两步验证、单点登录、在线会话、通知语言、找回与重置密码、登出的入参、返回与错误
sidebar_position: 2
---

除了标注「需登录」的以外，认证接口都是 `POST`、请求体为 JSON、无需登录。失败时返回 `422`（入参或业务校验）或 `401`、`404`；个别情形回 `403`、`429`、`503`，见各节。

## 注册 {#register}

`POST /api/auth/register`

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `email` | string | 是 | 邮箱，必须唯一 |
| `password` | string | 是 | 至少 8 位 |
| `confirmPassword` | string | 是 | 必须与 `password` 相同 |
| `agreeTerms` | boolean | 是 | 必须为 `true` |
| `username` | string | 否 | |
| `phone` | string | 否 | 中国大陆手机号 `1[3-9]\d{9}` |
| `inviteCode` | string | 否 | 预留 |

```json
{ "success": true, "userId": "…", "verificationRequired": true, "emailDelivered": true }
```

新账号的角色是普通用户，状态为「待验证」。邮件提供方是 mock（仓库默认，见[邮件与短信](/deploy/messaging)）时 `emailDelivered` 为 `false`，并且响应里带 `devCode`；选了真实提供方时验证码只出现在邮件里，`devCode` 不会出现。

系统设置里关闭了自助注册时回 `403`。邮件通道不能用时（没配邮件服务，验证码也带不回来，见[验证码入口跟着服务走](/deploy/production#code-channels)）回 `503`，正文带 `code: "email_unavailable"` 与原因，不建账号。

## 发送验证码 {#send-code}

`POST /api/auth/send-code`

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `channel` | `"email"` \| `"sms"` | 发送渠道 |
| `target` | string | 邮箱或手机号；按渠道校验格式（短信渠道必须是大陆手机号，邮件渠道必须是邮箱），不对回 `422` |
| `purpose` | `"register"` \| `"login"` \| `"reset-password"` \| `"verify"` | 用途，决定有效期与允许的频率 |

返回 `{ "channel": "email" }`。短信提供方是 mock 时附带 `devCode`（生产环境下不附带）。应用签发的验证码默认 10 分钟内可以使用（`code.ttlSeconds`），短信在服务侧的有效期另由 `sms.codeSeconds` 决定（默认 5 分钟）。

发送频率有两道限制，超限回 `429` 并带 `Retry-After`：按来源 IP 每 10 分钟 30 次；按目标（同一渠道、同一用途的同一个邮箱或手机号）每 10 分钟 5 次。找回密码接口的短信分支与这里的 `sms` + `reset-password` 共用后一份额度。

这条通道不能用时（没配相应的服务，验证码也带不回来）回 `503`，正文带 `code`（短信 `sms_unavailable`、邮件 `email_unavailable`）与原因，不占上面的发送额度。

## 校验验证码 {#verify-code}

`POST /api/auth/verify-code`：入参同 `send-code` 再加 6 位的 `code`。校验通过后这枚验证码被标记为已消费，**同一枚只能用一次**。返回 `422` 表示验证码无效或已过期；`429` 表示这个目标的验证码已经输错太多次（见下面的「输错锁定与限流」）。

## 邮箱验证 {#verify-email}

`POST /api/auth/verify-email`

| 字段 | 说明 |
| --- | --- |
| `email` | 邮箱 |
| `code` | 6 位验证码 |

账号已验证时返回 `{ "alreadyVerified": true }`，否则 `{ "verified": true }` 并把账号置为「启用」。

## 密码登录 {#login}

`POST /api/auth/login`

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `identifier` | string | 邮箱或手机号 |
| `password` | string | |
| `rememberMe` | boolean | 为 `true` 时会话保留 30 天，否则 8 小时 |
| `totpCode` | string | 账号开了两步验证时必填：6 位动态码或一个备用恢复码 |

```json
{ "success": true, "user": { "id": "…", "email": "…", "roleCode": "user", "permissions": ["bom.import", "…"] }, "redirectTo": "/dashboard" }
```

会话令牌在响应头 `Set-Cookie: payload-token=…` 里，之后的请求自动带上即可。

| 状态码 | 原因 |
| --- | --- |
| `401` | 邮箱或密码不正确（账号不存在也是这个响应，不区分） |
| `401` | 账号开了两步验证而没带 `totpCode`，或验证码不对：响应体带 `requires2FA: true`，用同一个密码请求再带 `totpCode` 重试 |
| `403` | 账号被禁用、锁定，或邮箱尚未验证 |
| `403` | 拿文档里公开的默认口令登录，而这个部署没有放行它（只有生产环境会这样）。不查账号、不验口令：没注册的邮箱也是同一个响应。原因与换口令的办法在 `message` 里 |
| `422` | 用手机号登录但该手机号没有绑定邮箱 |
| `429` | 账号因连续输错被临时锁定，或者两步验证的动态码试了太多次（见下面的[输错锁定与限流](#code-limits)）；响应头带 `Retry-After` |

登录成功、失败与被拦截都会写审计日志（只记账号，不记口令）。两步验证的失败另记一条 `login_2fa_failed`。

密码连续输错 5 次，账号被临时锁定 10 分钟。锁定期间哪怕密码对了也回 `429`，`Retry-After` 是还要等多少秒；锁定期间再来多少次都不会延长锁定。开了两步验证的账号，密码对了但没过动态码的那一次不算登录：不记「登录」审计，也不刷新最近登录时间。没注册的邮箱按同样的规则回：连续输错 5 次之后同样回 `429`、等同样的时间，文案、状态码与等待时间都和注册了的账号一样，响应时间也拉平了（没注册的邮箱同样做一遍口令哈希）——从登录接口上看不出一个邮箱有没有注册。

有一个例外：部署公开了试用账号（`AUTOBOM_DEMO_PUBLIC=true`，见[在线演示](/deploy/production#demo)）时，试用账号不因输错而被锁，拿正确的口令登录总能进。

:::note 登录只有一个入口
账号的密码登录只走 `POST /api/auth/login`。Payload 自带的 `POST /api/users/login` 不提供登录（回 `404`）：它在签发会话之后不过两步验证——v1.0.0 及之前，开了两步验证的账号只凭邮箱 + 密码调它就能登录。用脚本登录请用本接口，见[用脚本或其它系统调接口](#api-clients)。
:::

## 用脚本或其它系统调接口 {#api-clients}

登录态靠 cookie 传递，而**带 cookie 的请求只有来自可信来源才会被认作已登录**（跨站请求伪造的防护，配置了 `PAYLOAD_SERVER_URL` 之后生效）。浏览器发请求时自动带上来源信息，页面里的一切不需要额外处理：

| 请求 | 浏览器会带 | 结果 |
| --- | --- | --- |
| 页面里提交表单、`fetch` 写请求 | `Origin`（等于站点地址） | 已登录 |
| 页面里 `fetch` 读取、点链接、新标签页打开 | `Sec-Fetch-Site: same-origin` 或 `none` | 已登录 |
| 从别的网站发过来的请求 | `Origin` 是别人的地址 | 未登录 |

自己写脚本、用 curl / Postman 这类工具、或从别的系统调用时，请求里没有这些头，**会被当成未登录**：页面跳到登录页，接口返回 `401`。两种做法任选其一：

- **带上来源**：请求头加 `Origin: <应用的对外地址>`，例如 `Origin: https://autobom.example.com`。
- **改用令牌头**（推荐）：登录响应的 `Set-Cookie: payload-token=…` 里的值就是会话令牌，放进 `Authorization` 头。不依赖 cookie，也不受来源限制：

  ```bash
  TOKEN=…   # Set-Cookie 里 payload-token 的值
  curl -H "Authorization: JWT $TOKEN" https://autobom.example.com/api/users/me
  ```

令牌在登出后立即失效；会话默认 8 小时，登录时勾选「记住我」为 30 天。

## 短信验证码登录 {#login-code}

先调 `send-code`（`channel: "sms"`、`purpose: "login"`），再调：

`POST /api/auth/login-code`

没开两步验证的账号一步完成：

| 字段 | 说明 |
| --- | --- |
| `phone` | 手机号 |
| `code` | 6 位验证码 |
| `totpCode` | 可选。账号开了两步验证时可以直接带上 6 位动态码或备用恢复码，一次请求完成 |

账号开了两步验证而请求里没有 `totpCode` 时，接口回 `401` 与 `{ "requires2FA": true, "pendingToken": "…", "message": "…" }`：短信验证码已经验对并消费，第二步只需要带 `pendingToken` 与动态码：

| 字段 | 说明 |
| --- | --- |
| `pendingToken` | 第一步返回的值。5 分钟内有效，只能用在这一次登录的第二步，登录成功一次之后作废 |
| `totpCode` | 6 位动态码或备用恢复码 |

动态码输错回 `401`（仍带 `requires2FA: true`），`pendingToken` 继续有效，可以重试；同一个账号 5 分钟内动态码最多试 10 次，之后回 `429`。凭据过期、被改过，或者账号在两步之间关掉了两步验证，回 `401`，要从第一步重新开始。登录页会按这套流程自己切换：验证码之后出现动态码输入框，手机号变成只读、验证码输入框收起。

短信通道不能用时（没配短信服务），带 `phone` 的第一步回 `503`，正文带 `code: "sms_unavailable"` 与原因。

返回 `{ "success": true, "user": { "id": "…", "email": "…" } }` 与 `Set-Cookie`。登录不会影响该账号在其它设备上的会话。

:::note 两条登录路径都要过两步验证
账号开了两步验证时，密码登录与短信验证码登录都多一步动态码或备用恢复码（单点登录由身份提供商那一侧负责）。v1.0.0 及之前短信验证码登录不看两步验证，开了两步验证又登记了手机号的账号等于留着一条不要动态码的登录路径。
:::

## 输错锁定与限流 {#code-limits}

6 位数字的验证码与动态码都经不起无限次试，所以登录相关的接口都有计数，超限回 `429` 并带 `Retry-After`：

| 计什么 | 上限 | 作用范围 |
| --- | --- | --- |
| 验证码输错 | 同一个目标、同一个用途 10 分钟内 5 次 | 所有核对验证码的接口（登录、重置密码、校验验证码）。只数输错的次数；第 6 次起哪怕输对也不认，直到这个 10 分钟的窗口过去。输错的尝试不会消费验证码 |
| 动态码输错 | 同一个账号、同一条登录路径 5 分钟内 10 次 | 密码登录与短信验证码登录的第二步，两条路径各记各的 |
| 密码输错 | 同一个账号连续 5 次，锁定 10 分钟 | 密码登录。锁定期间哪怕密码对了也回 `429`，不再去验密码。没注册的邮箱按同样的规则回（连续输错 5 次之后也回 `429`），从状态码、文案、等待时间与响应时间上都看不出邮箱有没有注册。公开的试用账号例外：它不因输错而被锁 |
| 请求次数 | 按来源 IP：发送验证码每 10 分钟 30 次；注册每 10 分钟 20 次；找回密码每 10 分钟 10 次；验证码登录、重置密码、校验验证码每分钟 60 次；密码登录每分钟 60 次（一直有）；企业单点登录的发起与回调每分钟各 60 次 | 各个接口 |

来源 IP 取反向代理写进来的 `X-Forwarded-For` 或 `X-Real-Ip`；应用直接对外、前面没有代理时，所有请求落在同一个计数里。计数优先放在 Redis（多实例共用），Redis 不可用时退回进程内的计数。

## 两步验证 {#two-factor}

基于时间的一次性密码（TOTP，任何验证器应用都行）。三个接口都要已登录，只作用于当前账号（管理员替别人停用除外）。

| 接口 | 入参 | 返回 |
| --- | --- | --- |
| `POST /api/auth/2fa/setup` | 无 | `{ secret, otpauthUri, backupCodes }`：密钥、可做成二维码的 `otpauth://` 地址与 8 个备用恢复码 |
| `POST /api/auth/2fa/enable` | `code`（6 到 16 位） | `{ totpEnabled: true }` |
| `POST /api/auth/2fa/disable` | `code`（停用自己的时要带）；`userId`（管理员替别人停用时带） | `{ totpEnabled: false }` |

- `setup` 生成一组新密钥与备用码并把账号置为「未启用」：**每调一次，之前的密钥与备用码全部作废**。备用恢复码只在这一次响应里出现，每个只能用一次。
- `enable` 用验证器上当前的 6 位码确认密钥已录入；码不对回 `400`，没先 `setup` 回 `400`。
- `disable`：停用自己要带一个有效的动态码或备用码（`400` 表示不对）；有「用户：管理」权限点的账号可以带 `userId` 替别人停用，不需要验证码，审计里记为管理员强制停用（`forcedByAdmin`）。
- 启用与停用都写审计（`enable_2fa` / `disable_2fa`）。启用后登录多一步，见[密码登录](#login)。

## 单点登录（OIDC） {#oidc}

由环境变量打开（要配哪些见[配置项 · 单点登录](/dev/configuration#oidc)）。这是给浏览器用的跳转流程，不是给脚本调的：

| 接口 | 说明 |
| --- | --- |
| `GET /api/auth/oidc/status` | 不需要登录。返回 `{ enabled, ready, readyReason?, providerName, loginUrl }`：`enabled` 是三项凭据是否配齐，`ready` 是配置是否齐备（拿得到验签用的公钥表、要用的端点都合 https 策略、允许的签名算法清单非空）；不齐时带 `readyReason`（`not_configured` / `config_invalid` / `insecure_endpoint` / `keys_unavailable`）。不回任何地址与密钥。登录页按钮按 `ready` 显隐还没有接：目前按钮只看 `enabled` |
| `GET /api/auth/oidc/login` | 发起登录：先解析端点与验签用的公钥表（配置不齐在这里就拦下，不让使用者走完企业登录才被打回），再跳转到身份提供方的授权地址（Authorization Code + PKCE）。可带查询参数 `next` 指定登录后回到哪个页面。未配置时回 `404` |
| `GET /api/auth/oidc/callback` | 身份提供方跳回来的地址：核 state（签名与 `state` 参数都对了才记「已消费」，重放一律拒）→ 换令牌（超时 10 秒）→ 按 JWKS 验签并核对声明（`iss`、`aud`、`exp`、`nonce` 等）→ 需要时用访问令牌取 userinfo → 落到本地账号，签发会话并跳回 `next` 或 `/dashboard`。回调的每一条响应都清掉 state Cookie（用过即清） |

账号怎么对应：先按身份提供方那边的唯一标识（记在账号的 `oidc_subject` 上，存值格式没变）精确匹配，匹配不到再按邮箱找已有账号——这一步要求企业那边确认过邮箱（`email_verified` 为 true，或运维显式打开 `OIDC_TRUST_EMAIL=true`）；都没有时，只有 `OIDC_AUTO_PROVISION=true` 才自动建账号（角色取 `OIDC_DEFAULT_ROLE`，只能用单点登录），而且默认只肯用已验证的邮箱建（要放开见 `OIDC_ALLOW_UNVERIFIED_EMAIL_PROVISION`）。账号被停用时拒绝登录并记审计 `login_blocked`。

| 状态码 | 原因 |
| --- | --- |
| `400` | 回调缺少 `code` 或 `state` 参数；state 校验失败或已过期（含重复提交的重放）。收到这一句要重新发起登录 |
| `403` | 账号被禁用、锁定或未激活；邮箱没有通过验证；没有返回可用的邮箱地址；账号尚未注册。对「有账号但没关联」与「没有账号」回同一句，看不出这个邮箱在系统里有没有账号 |
| `404` | 没有配置（login）或没有启用（callback）单点登录 |
| `429` | 发起与回调各按来源 IP 每分钟 60 次，响应头带 `Retry-After` |
| `503` | 企业登录暂时不可用：拿不到验签用的公钥表、验签不过、令牌端点失败、userinfo 的主体与 ID Token 对不上等。正文带 `code: "oidc_unavailable"`、通用文案与追踪号（`requestId`）；具体原因只在服务端的日志里（原因类别 + 追踪号，不写令牌、断言与邮箱） |

失败时回 JSON、不跳转，拒绝原因跟着请求的语言走。三个接口与别的接口一样走统一的错误出口：出了意外错误回 `500`、带追踪号（见 [API 总览 › 状态码](/api/overview#status-codes)）。state 经 HMAC-SHA256 签名后放在 10 分钟有效的 Cookie 里，换令牌时核对。

## 企业登录（后台配置的提供方） {#sso}

除了环境变量配置的那一家（见上节），管理员还能在后台的「企业登录提供方」集合里配置多家（OIDC 发现文档、通用 OAuth 2、OAuth 1.0a）。下面这些接口给登录页与账号安全页用；限流与认证接口共用同一口径（按来源 IP）：

| 接口 | 需登录 | 说明 |
| --- | --- | --- |
| `GET /api/auth/sso/providers` | 否 | 登录页的公开清单：启用的提供方，只回 `slug`、`name`、`nameEn`、`kind`；内置那一家配置了排在最前。不回端点与密钥 |
| `GET /api/auth/sso/{slug}/login` | 否 | 发起登录（可带查询参数 `next`）：`slug=oidc` 转到环境变量配置的那一家；其余按提供方的类型跳到授权地址（OAuth 2 带 PKCE，OAuth 1.0a 先取临时令牌）。未启用或不存在的提供方回 `404` |
| `GET /api/auth/sso/{slug}/callback` | 否 | 回调：核 state（签名、与提供方一致、用过即拒；OAuth 1.0a 另核临时令牌）→ 换令牌 → 取用户信息 → 按外部身份精确命中、按配置关联或建号，成功后跳回 `next` 或 `/dashboard`。协议层失败回 `503`（`oidc_unavailable`） |
| `GET /api/auth/sso/{slug}/link` | 是 | 已登录的人发起「关联这家企业账号」，完成后回账号安全页；`slug=oidc` 不支持在这里发起（`400`） |
| `GET /api/auth/sso/identities` | 是 | 本人已关联的外部身份清单（提供方名称、关联时间、最近登录时间）；别人的看不到 |
| `DELETE /api/auth/sso/identities/{id}` | 是 | 解除关联；只剩这一种登录方式的账号拒（`400`）。别人的关联与不存在的 ID 回同一句 `404` |

账号怎么对应：先按「提供方 slug + 外部标识」精确命中 `sso_identities`；没有命中时，只有提供方打开了「按邮箱关联」（或显式信任邮箱）且外部信息里的邮箱已验证才按邮箱补绑；仍未命中时按提供方的「自动建号」开关建号（新账号的角色取提供方的默认角色，未验证的邮箱不标已验证）。拒绝原因跟着请求的语言走。

## 在线会话 {#sessions}

每个账号的会话记在服务端，「账号安全」页与后台的账号编辑页用这几个接口查看与撤销。撤销后对应的令牌立即失效。

| 接口 | 需登录 | 说明 |
| --- | --- | --- |
| `GET /api/auth/sessions` | 是 | 当前账号的在线会话：`{ sessions: [{ id, createdAt, expiresAt }] }`，新的在前，过期的不再列出 |
| `DELETE /api/auth/sessions/{sid}` | 是 | 撤销当前账号的一个会话。会话不存在或已失效回 `404`。审计 `revoke_session` |
| `DELETE /api/auth/sessions` | 是 | 撤销当前账号的全部会话（含当前这一个，之后要重新登录）。返回 `{ targetUserId, revokedCount }`，审计 `force_logout_user` |
| `GET /api/admin/users/{id}/sessions` | 是，且要「用户：管理」权限点 | 看指定账号的在线会话：`{ userId, sessions }` |
| `DELETE /api/admin/users/{id}/sessions` | 是，且要「用户：管理」权限点 | 强制指定账号的全部设备下线，返回 `{ targetUserId, revokedCount }` |

## 通知语言 {#notification-locale}

账号上可以记一份通知语言：发给这个账号的通知邮件按它写（标题、正文、日期与链接上的文字），没有设置时用系统默认语言（中文）。在「账号安全」页上改，也可以调这个接口。界面语言是另一个设置（页头的语言切换），铃铛与通知页跟着界面语言走。

| 接口 | 需登录 | 说明 |
| --- | --- | --- |
| `PATCH /api/auth/notification-locale` | 是 | 改当前账号的通知语言。入参 `{ "locale": "en" }`，取值是 `zh`、`en`、`ja`、`fr`、`de`、`ko` 之一；传空串或 `null` 表示跟随系统默认。返回 `{ notificationLocale }`，没有设置时是 `null` |

只能改自己的。`locale` 不在六种语言里回 `422`，没登录回 `401`。这个改动不写审计（它不影响权限与数据）。有「用户：管理」权限点的人可以在后台的账号编辑页替别人改，那里的每次保存照旧记审计。

## 个人资料、头像与收藏 {#account}

| 接口 | 需登录 | 说明 |
| --- | --- | --- |
| `PATCH /api/account/profile` | 是 | 改自己的显示名、职位与单位（白名单三字段，空串清掉这一项；上限 40 / 80 / 120 字，超长回 `422`）。只写这三列，不整行写回；返回这四个字段（含 `publicId`） |
| `POST /api/account/avatar` | 是 | 上传头像（multipart 的 `file` 字段）：PNG / JPEG / WebP，原始字节至多 512 KB（超过回 `413`）；按文件头认类型，居中裁成 384×384 的 WebP 正本存对象存储，换头像时清掉旧文件 |
| `DELETE /api/account/avatar` | 是 | 删除头像；没有头像时也回成功（幂等） |
| `GET /api/account/avatar/{userId}` | 是 | 读指定账号的头像图片（查询参数 `size` 只认 96 / 192 / 384，默认 96，由正本现裁）；地址带 `v` 版本号，没有头像回 `404` |
| `GET /api/account/favorites` | 是 | 我的收藏列表（查询参数 `page`、`limit`，默认 1 与 20，最多 100）：每条带物料快照（AB 编号、名称、制造商、料号）与收藏时间；只有本人的收藏 |

## 找回密码 {#forgot-password}

`POST /api/auth/forgot-password`，入参 `identifier`（邮箱或手机号）。

- 邮箱：发送重置链接，返回 `{ "channel": "email" }`。链接里的令牌默认 1 小时有效。
- 手机号：发送 6 位重置验证码，返回 `{ "channel": "sms" }`（短信提供方是 mock 时带 `devCode`）。同一个手机号的发送额度与 `send-code` 共用（10 分钟 5 次），超限回 `429`。

相应的通道不能用时（没配邮件或短信服务）回 `503`，正文带 `code`（`email_unavailable` 或 `sms_unavailable`）与原因。

## 重置密码 {#reset-password}

`POST /api/auth/reset-password`，二选一：

| 方式 | 字段 |
| --- | --- |
| 邮件链接 | `token`、`password` |
| 手机验证码 | `phone`、`code`、`password` |

`password` 至少 8 位。返回 `{ "reset": true, "channel": "email" | "sms" }`。验证码不对回 `422`；输错次数超限回 `429`（见[输错锁定与限流](#code-limits)）；把口令设成文档里公开的默认口令而这个部署没有放行它时回 `422` 与原因（只有生产环境会这样；这一步在核销验证码之前，被拒绝的那一次不占用验证码）。

## 登出 {#logout}

`POST /api/users/logout`（Payload 自带端点，需已登录）。服务端删除当前会话记录，之前使用的令牌立即失效，并写一条 `logout` 审计。
