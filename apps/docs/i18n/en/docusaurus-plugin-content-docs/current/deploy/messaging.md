---
title: "Email and SMS"
description: "Providers are selected in config/messaging.json; the repository default is mock and never touches the network. Before handover, confirm the SMTP and SMS settings item by item, run messaging:check and send a test message"
sidebar_position: 2.5
---

AutoBOM sends several kinds of messages: the verification-code email for registering an account (written in the interface language at the time the code is sent), the password-reset email (sent by Payload itself), scheduled report emails and instant-message summaries (written in the report's configured "Report language"), and the SMS codes for code sign-in and for resetting a password by phone number. Two more emails come from the review reminders (assignment and overdue; fixed in Chinese).

The settings live in `apps/web/config/messaging.json`. **The copy in the repository is always mock**: it connects to no external service, and the emails and text messages it would send are only recorded in the in-process outbox and in the log (lines starting with `[messaging:mock]`). The API that issues a verification code returns it as `devCode`, and the page shows it. Development, demos and automated tests all use it: registration, password recovery and code sign-in work end to end as soon as the app is installed, without any account or key.

## Where the settings come from {#sources}

Each layer overrides the previous one. Write only the entries you want to change.

1. `apps/web/config/messaging.json`: the defaults kept in the repository. Do not put real values into it.
2. `apps/web/config/messaging.local.json`: the override file for a deployment, not committed (it is in `.gitignore`). `messaging.local.example.json` in the same directory is a template. The environment variable `MESSAGING_CONFIG_FILE` can point at another path.
3. Environment variables: the same names as before (`EMAIL_SMTP_HOST`, `ALIYUN_DYPNS_SIGN_NAME` and so on). A non-empty value overrides the file. The full table of configuration entries and their environment variables is in [Configuration](/dev/configuration#notifications).

Passwords and keys **only ever go into environment variables**: the SMTP password in `EMAIL_SMTP_PASSWORD`, the Alibaba Cloud credentials in `ALIYUN_ACCESS_KEY_ID` and `ALIYUN_ACCESS_KEY_SECRET`. The configuration can rename these variables (`passwordEnv`, `accessKeyIdEnv`, `accessKeySecretEnv`).

With Docker Compose, mount `messaging.local.json` into the `config/` directory of the container (the working directory of the app inside the image is `apps/web`), or use environment variables directly.

## What to confirm before handover {#checklist}

Go through every item and tick it before handing over:

- [ ] **Switch the providers**: `email.provider` from `mock` to `smtp`; when SMS sign-in is used, `sms.provider` to `aliyun`. A real provider that is selected but incomplete sends nothing (see "Common situations" below).
- [ ] **SMTP**: host, port, SSL/TLS or not (`secure`: usually `true` for port 465 and `false` for 587), the account that sends; the password goes into an environment variable.
- [ ] **Sender**: `email.from` has to be an address the SMTP service allows to send. Many providers require it to match the account, or require adding it to an allowlist of sender addresses first. `fromName` is what recipients see.
- [ ] **Public address**: set `PAYLOAD_SERVER_URL` to the real address. The links in password-reset and reminder emails point to it; when it is not set they point to `http://localhost:3000` and recipients cannot open them.
- [ ] **SMS** (only when used): the signature `signName`, the template `templateCode`, the scheme name `schemeName` and the country code `countryCode` of the phone number authentication service. In the template, the code parameter is called `code` and the minutes parameter `min`. If your template is written differently, put the raw template parameters (JSON) into `templateParam`. `sms.codeSeconds` is how long an SMS code stays valid on the service side.
- [ ] **Verification codes**: the number of digits `code.length` and the validity `code.ttlSeconds` (for codes issued by the app, by email and by SMS alike) match what your company requires.
- [ ] **No codes in responses**: with a real provider the code is never returned. Also confirm that neither `ALIYUN_SMS_RETURN_VERIFY_CODE` nor `MESSAGING_EXPOSE_MOCK_CODE` is set to `true`.
- [ ] **Run the check**: `pnpm messaging:check` lists the providers and addresses in effect and whatever is missing. Lines marked `✘` must be fixed; read every line marked `!`.
- [ ] **Send a test message**: `pnpm messaging:check --send-email you@your-company.example` (with your own address) and confirm it arrives with the right sender. For SMS, `--send-sms <phone number>`.
- [ ] **Walk through the flows**: register an account, receive the code email and activate it; recover a password, receive the reset email and open the link; SMS code sign-in and reset by phone number (only when used).
- [ ] **Reminders**: due-soon and overdue reminders are sent by the Worker, so they do not go out when only the app is running. Reminder emails exist for two cases only, "somebody assigned a BOM to me" and "overdue", and go to the address on the account.
- [ ] **Instant messaging (IM webhook bots)**: to push job completion/failure, pending review, four-eyes approval, and reminder alerts into a team chat, set `im.provider` to `wecom`, `dingtalk`, or `feishu` (or `none` to disable) and supply the webhook URL via environment variables (`IM_WECOM_WEBHOOK_URL`, `IM_DINGTALK_WEBHOOK_URL`, `IM_FEISHU_WEBHOOK_URL`) plus optional signing secrets (`IM_DINGTALK_SECRET`, `IM_FEISHU_SECRET`). Administrators can verify connectivity from `/notifications` with the "Send IM test" button.

## What `pnpm messaging:check` prints {#check}

It only reads the configuration and the environment; it never connects anywhere. With the default mock providers the output looks roughly like this:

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

The output of the command is written in Chinese. Lines marked `✘` (a real provider is selected but incomplete) make the command exit with a non-zero status, so it can be used as a gate in a deployment script. A test message is only sent when `--send-email` or `--send-sms` is given; with the mock providers it goes to the outbox and the log.

## Common situations {#cases}

**`smtp` is selected but nothing is sent.** The log carries a line like `[messaging] 邮件提供方选的是 smtp，但没配置完整（缺 …）`, naming what is missing. Fix those entries. Until then emails are skipped and codes are not returned, so users receive no code.

**SMTP is configured in the environment, but the provider is still mock.** The check warns that the host, account and password are complete but `email.provider` is still mock, so nothing is sent. Change `email.provider` to `smtp`.

**The production startup log says the email provider is mock.** The provider was not switched. Do not run an outward-facing deployment on mock: codes are neither sent nor returned, so users cannot complete verification.

**When the email or SMS service cannot be used, the entry points hide themselves.** Without a working email service, the website and the sign-in page have no sign-up entry points, the registration page only shows a note, and the registration API and password recovery with an email address return `503` with a reason. Without a working SMS service, the sign-in page has no "SMS code" tab, and the corresponding endpoints return `503` as well. The entry points come back once the service is configured; what this looks like on the pages is described in [Code entry points follow the services](/deploy/production#code-channels).

## Upgrading from environment variables {#upgrade}

Before v0.14.0, email and SMS were driven by environment variables (email was sent when `EMAIL_SMTP_HOST`, `EMAIL_SMTP_USER` and `EMAIL_SMTP_PASSWORD` were all set). The provider is now decided by the configuration file, so **setting the environment variables alone does not switch to real sending**. After the upgrade, change `email.provider` to `smtp` (in `messaging.local.json`, or set `MESSAGING_EMAIL_PROVIDER=smtp`); likewise set `sms.provider` to `aliyun` (or `MESSAGING_SMS_PROVIDER=aliyun`). `EMAIL_SKIP_VERIFY` is no longer used: the SMTP connection is not verified at startup, and a connection problem shows up when the first email fails to send. Send one with `--send-email` first to find out early.
