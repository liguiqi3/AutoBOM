---
title: 邮件与短信
description: 提供方在 config/messaging.json 里选，仓库默认是 mock、不联网；交付前逐项确认 SMTP 与短信的设置，用 messaging:check 核对并发一条测试消息
sidebar_position: 2.5
---

AutoBOM 会发出几类消息：注册时验证邮箱的验证码邮件（按发码时的界面语言写）、找回密码的邮件（Payload 自己发的）、定时报表的邮件与即时通讯摘要（按报表配置的「报表语言」写）、验证码登录与手机号找回密码的短信；复核的分派与超期提醒另有两类邮件（固定用中文）。

设置在 `apps/web/config/messaging.json`。**仓库里的这一份固定是 mock**：不连任何外部服务，要发的邮件与短信只记进进程内的发件箱与日志（`[messaging:mock]` 开头的行），签发验证码的接口把验证码作为 `devCode` 带回来、页面上直接显示。开发、演示、自动化测试都用它，装好就能把注册、找回密码、验证码登录的流程走通，不需要任何账号或密钥。

## 设置从哪里来 {#sources}

后面的覆盖前面的，只写要改的项：

1. `apps/web/config/messaging.json`：仓库里的默认值。不要改它来放真实信息。
2. `apps/web/config/messaging.local.json`：部署时的覆盖文件，不入库（在 `.gitignore` 里），示例在同目录的 `messaging.local.example.json`；也可以用环境变量 `MESSAGING_CONFIG_FILE` 指定别的路径。
3. 环境变量：与旧版同名的那一组（`EMAIL_SMTP_HOST`、`ALIYUN_DYPNS_SIGN_NAME` 等），设了非空的值才覆盖。全部配置项与环境变量的对照见[配置项](/dev/configuration#notifications)。

口令与密钥**只放环境变量**：SMTP 口令 `EMAIL_SMTP_PASSWORD`，阿里云 `ALIYUN_ACCESS_KEY_ID` 与 `ALIYUN_ACCESS_KEY_SECRET`（配置里可以改这两个变量名，见 `passwordEnv`、`accessKeyIdEnv`、`accessKeySecretEnv`）。

用 Docker Compose 部署时，把 `messaging.local.json` 挂进容器的 `config/` 目录（镜像里应用的工作目录就是 `apps/web`），或者直接用环境变量。

## 交付前要确认的事 {#checklist}

逐项过一遍，全部打勾再交付：

- [ ] **切换提供方**：`email.provider` 从 `mock` 改成 `smtp`；要用短信登录时 `sms.provider` 改成 `aliyun`。改了提供方但缺项的，消息不会发出（见下面「常见情形」）。
- [ ] **SMTP**：主机、端口、是否 SSL/TLS（`secure`：465 端口通常是 `true`，587 是 `false`）、发信账号；口令在环境变量里。
- [ ] **发件人**：`email.from` 必须是 SMTP 服务允许的发信地址——不少服务商要求与账号一致，或者要先在后台加进发信地址的白名单；`fromName` 是收件人看到的名字。
- [ ] **对外地址**：`PAYLOAD_SERVER_URL` 设成实际地址。找回密码与提醒邮件里的链接指向它，没配时是 `http://localhost:3000`，收件人点不开。
- [ ] **短信**（用到才填）：号码认证的签名 `signName`、模板 `templateCode`、方案名 `schemeName`、区号 `countryCode`；模板里的验证码参数叫 `code`、分钟数叫 `min`，模板不是这么写的就在 `templateParam` 里写原文（JSON）。短信验证码在服务侧的有效期是 `sms.codeSeconds`。
- [ ] **验证码**：位数 `code.length`、可用时长 `code.ttlSeconds`（应用签发的验证码，邮件与短信都是）符合公司的要求。
- [ ] **关掉带回**：真实提供方下本来就不会把验证码带回；再确认 `ALIYUN_SMS_RETURN_VERIFY_CODE` 与 `MESSAGING_EXPOSE_MOCK_CODE` 都没有设成 `true`。
- [ ] **核对**：`pnpm messaging:check`——列出当前生效的提供方、地址与缺的项。标 `✘` 的必须处理，标 `!` 的逐条看清。
- [ ] **发一条测试消息**：`pnpm messaging:check --send-email you@your-company.example`（换成自己的地址）——收得到、发件人正确；短信用 `--send-sms <手机号>`。
- [ ] **走一遍流程**：注册一个账号，收到验证码邮件并激活；找回密码，收到重置邮件、链接能打开；短信验证码登录与手机号找回密码（用到才试）。
- [ ] **提醒**：到期与超期的提醒由 Worker 发出，只启动应用不启动 Worker 不会有；提醒邮件只发给「分派给我」与「超期」两类，收件人是账号上的邮箱。
- [ ] **即时通讯（IM 群机器人）**：需要把任务完成 / 失败、待复核、四眼审批与超期提醒推送到群里时，将 `im.provider` 改为 `wecom`（企业微信）、`dingtalk`（钉钉）或 `feishu`（飞书），并在环境变量里配置对应的 Webhook 地址（`IM_WECOM_WEBHOOK_URL` / `IM_DINGTALK_WEBHOOK_URL` / `IM_FEISHU_WEBHOOK_URL`）与可选加签密钥（`IM_DINGTALK_SECRET` / `IM_FEISHU_SECRET`）。不需要时设为 `none`。可在工作台 `/notifications` 顶部点「发送 IM 测试消息」一键核对连通性。

## `pnpm messaging:check` 的输出 {#check}

只读配置与环境变量，不联网。默认的 mock 下大致是这样：

```text
✔ 配置来源：config/messaging.json（没有覆盖文件 …/config/messaging.local.json；环境变量里设了的项会覆盖它）
✔ 邮件：提供方 mock，发件人「AutoBOM」<noreply@autobom.local>
✔ 要切到真实邮件：把 email.provider 改成 smtp，并补上 email.smtp.host、email.smtp.user、环境变量 EMAIL_SMTP_PASSWORD
✔ 短信：提供方 mock，验证码 5 分钟内有效
✔ 要切到真实短信：把 sms.provider 改成 aliyun，并补上 环境变量 ALIYUN_ACCESS_KEY_ID、…
✔ 验证码：6 位，10 分钟内可以使用
✔ 邮件、短信的提供方是 mock：签发验证码的接口会把验证码带回来（devCode），供开发、演示与端到端使用

交付前还要人工确认的事见文档「部署与运维 → 邮件与短信」。
```

标 `✘` 的行（选了真实提供方却缺项）会让命令以非零状态退出，可以放进部署脚本里当门禁。加 `--send-email` 或 `--send-sms` 才会真的发一条测试消息，提供方是 mock 时只进发件箱与日志。

## 常见情形 {#cases}

**选了 `smtp`，但消息没发出去。** 日志里有一行 `[messaging] 邮件提供方选的是 smtp，但没配置完整（缺 …）`。照着补齐；在补齐之前邮件被跳过、验证码也不带回，用户会收不到验证码。

**环境变量里配了 SMTP，但提供方还是 mock。** 核对命令会提醒「SMTP 的主机、账号、口令已经齐了，但 email.provider 还是 mock，所以不会发」。把 `email.provider` 改成 `smtp`。

**生产环境的启动日志里有「邮件提供方是 mock」。** 说明没有切换提供方。对外的部署不要用 mock：验证码发不出去，也不会带回，用户没法完成验证。

**邮件或短信服务不能用时，入口自己收起。** 没配好邮件服务时，官网与登录页没有注册入口、注册页只留一句说明，注册接口与填邮箱的找回密码回 `503` 并说明原因；没配短信服务时，登录页没有「短信验证码登录」的页签，相关接口同样回 `503`。配好之后入口自己回来，页面上看到的样子见[验证码入口跟着服务走](/deploy/production#code-channels)。

## 升级：从环境变量迁过来 {#upgrade}

v0.14.0 之前，邮件与短信靠环境变量（`EMAIL_SMTP_HOST`、`EMAIL_SMTP_USER`、`EMAIL_SMTP_PASSWORD` 齐全就发）。现在提供方由配置文件决定，**只设环境变量不会切换到真实发送**：升级后把 `email.provider` 改成 `smtp`（放进 `messaging.local.json`，或设 `MESSAGING_EMAIL_PROVIDER=smtp`）；短信同理，把 `sms.provider` 设成 `aliyun`（或 `MESSAGING_SMS_PROVIDER=aliyun`）。`EMAIL_SKIP_VERIFY` 不再使用：启动时不验证 SMTP 连接，连接问题在第一封邮件发不出去时才暴露——用 `--send-email` 先发一条就能提前发现。
