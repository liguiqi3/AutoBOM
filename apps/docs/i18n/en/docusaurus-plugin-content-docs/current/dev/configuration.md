---
title: Configuration
description: "Every environment variable: which ones are required, what each does, the defaults, and the differences between local and production environments"
sidebar_position: 9
---

Almost all runtime configuration is provided through environment variables. The template is `apps/web/.env.example` (copy it to `.env` and edit it; for production deployments see `.env.production.example` in the repository root). Entries marked "optional" use their default when not set. The exception is the email, SMS and verification-code providers: they are selected in `apps/web/config/messaging.json`, and environment variables only override that file. See [Email and SMS](#notifications).

The app reads these variables at runtime, so after editing `.env` a restart is enough and no rebuild is needed. Only the docs site section is read at build time.

## Required {#required}

| Variable | Description |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string. Startup fails immediately when it is missing |
| `PAYLOAD_SECRET` | The signing key for sessions and the various tokens. Replace it with a long random string, for example from `openssl rand -hex 32` (startup warns when it is shorter than 16 characters) |

`REDIS_URL` (defaults to a connection to `6379` on the local machine) is technically not required: startup warns when it is missing, and the app opens, but importing, matching and exporting all depend on the queue, so jobs stay in "queued" forever after upload. Treat it as required in any real deployment.

## Schema synchronization {#db-push}

The schema is created and upgraded only through migrations (`pnpm migrate`). Pushing the schema from the collection configuration to the database happens only when two things hold at the same time: `PAYLOAD_DB_PUSH=true` **and** the connection string points at a throwaway database whose name ends in `_push` (that is how the local tool for checking hand-written migrations works). The development database, the production database and test copies are never pushed to, whatever the variable says. Before this rule, a `true` left behind in `.env` made development mode drop the indexes created by migrations at every startup.

| Variable | Description |
| --- | --- |
| `PAYLOAD_DB_PUSH` | Only takes effect for a database whose name ends in `_push`. Normally leave it unset; staging and production always use `pnpm migrate` |

**The database has to exist beforehand.** By default Payload creates an empty database when it finds none (and in development mode pushes the schema into it right after): a misspelled database name in the connection string raises no error at all and looks as if all the data were gone. This project turns that behaviour off, so startup fails outright when `DATABASE_URL` points at a database that does not exist. `docker compose up -d` has already created `autobom`; with a database you host yourself, create it first and then run `pnpm migrate`.

:::caution Push mode issues a few no-op ALTERs at every startup
Whenever a `number` field of Payload has a `defaultValue` (7 columns in total), the push comparison of drizzle always sees a difference in the default value and executes `ALTER TABLE … SET DEFAULT` at every startup. This is upstream comparison logic and cannot be changed on the app side. The statements are no-ops, but they briefly take an exclusive table lock, and several processes starting at the same time may wait on each other. Test processes still set `PAYLOAD_DB_PUSH=false`.
:::

## Database pools {#db-pool}

Each process (every web instance and every worker opens its own pair) has two pools: Payload's query pool and the platform's shared query pool. The defaults are 20 + 5 = at most 25 connections per process; with multiple instances size them against the database's `max_connections` (`docker-compose.prod.yml` sets it from `POSTGRES_MAX_CONNECTIONS`, 200 by default, about 7 processes). The "Capacity and multi-instance" panel on the ops console estimates how many processes fit under the actual settings; see [Deployment and operations: scaling and multiple instances](/deploy/production#scale).

| Variable | Default | Description |
| --- | --- | --- |
| `PAYLOAD_DB_POOL_MAX` | `20` | Payload pool limit per process; an integer from 2 to 100, a bad value falls back to 20 and warns at startup |
| `APP_DB_POOL_MAX` | `5` | Shared query pool limit per process; an integer from 2 to 100, a bad value falls back to 5 and warns at startup |

The concurrency of material import writes is derived from `PAYLOAD_DB_POOL_MAX` (at most half with headroom), so it shrinks when the pool shrinks.

## Public addresses {#urls}

| Variable | Description |
| --- | --- |
| `PAYLOAD_SERVER_URL` | The public address of the app (with protocol, without a trailing slash). The allowlist of origins for cross-site requests to the Payload REST API (including `/admin`) is generated from it, and the links in notification emails point to it as well. Optional for local development. **Required in production**, otherwise cross-site requests are held back only by the `SameSite` attribute of the session cookie, and the startup log prints a warning |
| `REPO_URL` | The address of the code repository, used for links on the public site and in the footer (change it when moving to an organization account or a mirror) |

:::caution Do not use the NEXT_PUBLIC_ prefix for deployment variables
Variables that start with `NEXT_PUBLIC_` are inlined into the build output **at build time**. When the same image is deployed at a different address, the value set at runtime does not take effect, and nothing reports an error. The deployment variables of this project are only ever read on the server and all use names without the prefix. A unit test in the repository guards this (`src/lib/env.test.ts`).
:::

## Object storage {#storage}

| Variable | Default | Description |
| --- | --- | --- |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION` | —, `autobom`, `us-east-1` | The address of the S3-compatible service, the bucket and the region. The bucket name must follow the S3 rules: 3 to 63 characters, lowercase letters, digits, dots and hyphens only |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | — | Credentials |
| `S3_FORCE_PATH_STYLE` | `true` | Path-style addressing (`address/bucket/key`). Needed by self-hosted services such as RustFS and MinIO. Set it to `false` for cloud services that only support virtual-hosted style |
| `LOCAL_STORAGE_ROOT` | `storage/` | Falls back to this local directory when S3 is **not configured at all**. Can also set the local root directory on its own |

Object storage is enabled only when all three of `S3_ENDPOINT`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` are present. The defaults for the RustFS started by `docker compose` are in `.env.example` (account `autobom-dev` / `autobom-dev-secret`). When the bucket does not exist, run `pnpm storage:ensure-bucket`. It does nothing when the bucket exists, and it states the reason directly when the bucket name is invalid, the service is unreachable or the credentials are wrong.

## Email and SMS {#notifications}

The settings live in `apps/web/config/messaging.json`, and **the copy in the repository is always mock**: it connects to no external service, and the emails and text messages it would send are only recorded in the in-process outbox and in the log (lines starting with `[messaging:mock]`). Registration, password recovery and code sign-in still work end to end: with the mock provider, the API that issues a verification code returns it as `devCode`, and the page shows it.

Three layers, each overriding the previous one:

1. `config/messaging.json`: the defaults kept in the repository.
2. An override file: `config/messaging.local.json` (not committed; see `messaging.local.example.json` in the same directory) or the path given by the environment variable `MESSAGING_CONFIG_FILE`. Write only the entries you want to change.
3. Environment variables: the same names as before; a non-empty value overrides the file.

Passwords and keys are **never written to the JSON**. They are read from environment variables only (the variable names are in the configuration, under `passwordEnv`, `accessKeyIdEnv` and `accessKeySecretEnv`).

| Configuration | Environment variable | Description |
| --- | --- | --- |
| `email.provider` | `MESSAGING_EMAIL_PROVIDER` | `mock` (default) or `smtp` |
| `email.from`, `email.fromName` | `EMAIL_FROM`, `EMAIL_FROM_NAME` | Sender address and name |
| `email.smtp.host`, `port`, `secure`, `user` | `EMAIL_SMTP_HOST`, `EMAIL_SMTP_PORT`, `EMAIL_SMTP_SECURE`, `EMAIL_SMTP_USER` | The SMTP service; the password is `EMAIL_SMTP_PASSWORD` |
| `sms.provider` | `MESSAGING_SMS_PROVIDER` | `mock` (default) or `aliyun` |
| `sms.codeSeconds` | `ALIYUN_SMS_VALID_SECONDS` | How long an SMS code stays valid on the service side (`300`) |
| `sms.aliyun.signName`, `templateCode`, `templateParam` | `ALIYUN_DYPNS_SIGN_NAME`, `ALIYUN_DYPNS_TEMPLATE_CODE`, `ALIYUN_DYPNS_TEMPLATE_PARAM` | The SMS signature, the template and the raw template parameters |
| `sms.aliyun.endpoint`, `countryCode` | `ALIYUN_DYPNS_ENDPOINT`, `ALIYUN_DYPNS_COUNTRY_CODE` | Endpoint of the phone number authentication service (`dypnsapi.aliyuncs.com`) and the country code (`86`) |
| `sms.aliyun.schemeName` | — | The scheme name (`AutoBOM`) |
| `sms.aliyun.accessKeyIdEnv`, `accessKeySecretEnv` | — | Names of the environment variables holding the keys (by default `ALIYUN_ACCESS_KEY_ID`, `ALIYUN_ACCESS_KEY_SECRET`) |
| `code.length`, `code.ttlSeconds`, `code.exposeInMock` | — | Number of digits in a code (`6`), how many seconds an issued code can be used (`600`), and whether the mock provider returns the code in API responses |
| `im.provider` | `MESSAGING_IM_PROVIDER` | The provider of the IM channel: `mock` (default, no network, only recorded in the outbox), `none` (off), `wecom`, `dingtalk`, `feishu`. The "test IM channel" button in the admin panel only sends a real request for a real provider |
| `im.wecom.webhookUrlEnv` | — | Name of the environment variable that holds the WeCom group bot URL (default `IM_WECOM_WEBHOOK_URL`). The URL itself lives in that variable and never in the JSON |
| `im.dingtalk.webhookUrlEnv`, `secretEnv` | — | Names of the environment variables that hold the URL and the signing secret of a DingTalk custom bot (default `IM_DINGTALK_WEBHOOK_URL`, `IM_DINGTALK_SECRET`) |
| `im.feishu.webhookUrlEnv`, `secretEnv` | — | Names of the environment variables that hold the URL and the signing secret of a Feishu custom bot (default `IM_FEISHU_WEBHOOK_URL`, `IM_FEISHU_SECRET`) |
| — | `ALIYUN_SMS_RETURN_VERIFY_CODE` | When `true`, the Alibaba Cloud API response includes the code (for verifying locally). **Must be `false` in production** |

**A real provider that is selected but incomplete** (for example `smtp` without a password): the message is neither sent nor recorded in the outbox, one error line in the log names what is missing, and the API that issues a code does **not** return it. Run `pnpm messaging:check` before handing over; the item-by-item checklist is in [Email and SMS](/deploy/messaging).

**The provider is still mock in production**: the startup log carries a warning, and mock codes are not returned either, unless `MESSAGING_EXPOSE_MOCK_CODE=true` is set explicitly (that is how end-to-end tests run in the pipeline).

**When a code channel cannot be used, the entry points that depend on it hide themselves.** A channel is "usable" when a real provider is selected and configured completely, or when the provider is mock and codes are returned (previous paragraph). When the email channel is not usable, the website and the sign-in page have no sign-up entry points and the registration page only shows a note; the registration API and password recovery with an email address answer `503` with `code: "email_unavailable"`. When the SMS channel is not usable, the sign-in page has no "SMS code" tab; sending a code (SMS), SMS code login and password recovery with a phone number answer `503` with `code: "sms_unavailable"`. What this looks like on the pages is described in [Code entry points follow the services](/deploy/production#code-channels).

Two of the in-app notifications about review also send an email: "somebody assigned a BOM to me" and "the review of a BOM is overdue" (the first time, and then once a day). The recipient is the address on the account; the email is sent only when the email provider is `smtp` and fully configured, otherwise only the in-app notification is left and the email is skipped silently. The link in the email points at `PAYLOAD_SERVER_URL`, which is `http://localhost:3000` when it is not configured, so **a deployment that sends reminder emails to the outside must set it to the real address**. Notification emails are written in the recipient's "Notification language" (chosen on the account security page, or by an administrator under "Users" in the admin panel) and in the system default (Chinese) when none is set; they do not follow the interface language. Email verification codes follow the interface language when requested, and scheduled reports follow their configured "Report language"; a failed send only writes one error log entry and leaves the in-app notification untouched.

## Upload and matching {#tuning}

| Variable | Default | Description |
| --- | --- | --- |
| `BOM_UPLOAD_MAX_BYTES` | `52428800` | Maximum BOM upload size (50 MB). It is also the request body limit of the asynchronous conversion endpoints of the open API |
| `ASYNC_CONVERT_MAX_ROWS` | `10000` | Maximum number of rows per call for the asynchronous conversion of the open API (`POST /api/v1/convert/async` and the asynchronous Odoo endpoint). Synchronous conversion is fixed at 500 rows and does not follow this variable |
| `MATCHING_CANDIDATE_LIMIT` | `5` | How many candidates are kept per row |
| `PACKAGE_MATCH_BONUS` | `4` | Package bonus, added when the package key of the row and of the material agree (packages are compared by key, see [Matching engine](/dev/matching-engine#package-key)) |
| `CLASSIFICATION_RULE_BONUS` | `4` | Bonus for a matching classification rule |
| `PN_FUZZY_THRESHOLD` | `0.9` | Similarity threshold of the fuzzy PN match |
| `PN_FUZZY_SCAN_LIMIT` | `120` | Maximum number of records scanned by the fuzzy PN match |
| `TRUTH_SCAN_LIMIT` | `200` | Maximum number of truth table records scanned |
| `TRUTH_CATEGORY_BOOST` | `6` | Bonus when the truth-table category of the reference designator matches |
| `TRUTH_CONFLICT_DEMOTION` | `8` | Penalty for a conflicting truth-table category |

What these parameters mean is explained in [Matching engine](/dev/matching-engine#tuning).

## System settings (changed in the admin panel, not environment variables) {#system-settings}

A number of runtime parameters are not environment variables; they are changed under System settings in the admin panel: reading them needs the "Access admin panel" permission point, only system administrators can change them, and every change is audited. Three of them concern pre-publish simulations:

| Setting | Default | Meaning |
| --- | --- | --- |
| Check the simulation gate before publishing a rule version | off | When on, a draft can be published only with a simulation that still counts and a match rate that has not dropped more than the allowed amount; someone who is sure can override with a reason (5 to 500 characters), and the reason goes onto the version and into the audit log. While it is off, simulations are for reference only and never block publishing |
| Maximum allowed match rate drop (percentage points) | 0 (an integer from 0 to 100) | While the gate is on, a match rate drop larger than this many percentage points is refused; 0 means any drop is refused |
| Fixed sample BOMs for pre-publish simulations | empty (at most 20 BOMs) | Every simulation uses the BOMs on this list by default, and the gate accepts only simulations made with it. BOMs on the list that are not usable (deleted, not parsed yet, no rows) are skipped; when none of them is usable, starting a simulation is refused. When the list is empty, the latest 3 BOMs are used by default and any simulation counts |

"Still counts" means the draft's rules have not changed since the simulation, the baseline of the simulation is the version in use right now, and (when the list is set) the BOMs came from the list. The whole flow is in [User guide · Rule versions](/user-guide/rules#simulate). The retention and daily-maintenance settings also live in the system settings, see [Data model · Data retention](/dev/data-model#retention).
## Metrics {#metrics}

| Variable | Default | Description |
| --- | --- | --- |
| `METRICS_TOKEN` | not set | Scrape token for `GET /api/metrics`. Scrapers such as Prometheus have no signed-in session and authenticate with `Authorization: Bearer <token>`. At least 16 characters; generate one with `openssl rand -hex 24`. When it is not set this path is switched off entirely and the endpoint only accepts signed-in sessions that hold the "Open the admin panel" permission point. A token shorter than 16 characters triggers a warning at startup and is treated as not set |

See [Production deployment · Metrics](/deploy/production#metrics) for what the endpoint exposes, the scrape configuration and suggested alerts.

## Public API usage {#api-usage}

| Variable | Default | Description |
| --- | --- | --- |
| `API_USAGE_TIMEZONE` | `Asia/Shanghai` | Time zone (an IANA name) whose calendar days are used for the per-day usage statistics of the public API and for the daily conversion quota. An unrecognised value falls back to `UTC` with a warning in the log at startup; it only changes how calendar days are computed from then on, usage rows already recorded stay as they are |
| `API_USAGE_QUOTA_ALERT_THRESHOLDS` | `80,100` | Alert thresholds for the daily conversion quota: comma-separated integers from 1 to 100 (duplicates are dropped, the rest is sorted ascending). Every 30 seconds the background worker looks at the active keys with a quota that were used today and, whenever the number of accepted conversions reaches a threshold, sends the key's owner an in-app notification and an email. Each threshold is announced once per day for a given quota; after the quota is changed the same threshold is announced again; when several thresholds are crossed at once only the highest one is announced. An invalid value falls back to the default with a warning in the log |
| `API_USAGE_RETENTION_DAYS` | `400` | How many days the usage detail is kept (usage queries look back 90 days at most, so the default leaves room for reconciliation). Rows past the retention period are deleted in batches by the same background task, and every run that deletes something writes an audit entry (action `prune_api_usage`). `0` keeps them forever; an invalid value falls back to the default with a warning in the log |

Key holders read the usage of their own keys at `GET /api/v1/usage` and on the "My API usage" page (`/account/api-usage`), administrators read everybody's at `/admin/integrations`. How the daily conversion quota is counted, what an exhausted quota returns, and how to export the numbers is described in [Public API · Usage accounting & daily conversion quota](/api/integrations#usage).

## Integrations, outbound webhooks and background jobs {#integrations}

| Variable | Default | Description |
| --- | --- | --- |
| `JIRA_WEBHOOK_SECRET` | not set | The secret used to verify the inbound Jira webhook (`POST /api/v1/integrations/jira/webhook`). Jira sends `sha256=<HMAC>` in the `X-Hub-Signature` header; the server computes HMAC-SHA256 over the raw request body with the same secret and compares. A request without a signature is accepted as well when its `X-Jira-Webhook-Token` header equals the secret. When the variable is not set, the signature is not checked |
| `WEBHOOK_ALLOW_HTTP` | not set | The target of an outbound webhook must be `https://` by default (`mock://` is allowed for offline drills). Set to `true` to allow `http://` — for debugging inside a private network only |
| `WEBHOOK_ALLOW_PRIVATE_URLS` | not set | Outbound webhooks refuse private and loopback addresses by default (SSRF protection). Set to `true` to allow them — only when the subscriber really is inside your network |
| `OUTBOX_DISPATCH_TIMEOUT_MS` | `1500` | How long the app waits when it hands an outbox job to Redis after the transaction commits (milliseconds). A timeout loses nothing: the outbox row stays "pending dispatch" and the once-a-second relay of the worker sends it |
| `PG_BIN_DIR` | not set | Directory where `pnpm backup` / `pnpm restore` look for `pg_dump` and `psql`. When it is not set, the isolated development directory inside the repository is tried first, then the system `PATH` |

The credentials of external connections (Odoo, Jira, Confluence) are not here: a connection stores only the **name of an environment variable** (`secretEnvKey`), and the secret itself lives in the process environment of the app and the worker — the person who creates the connection picks the name. See [Integrations](/dev/integrations). The provider and the bot URLs of the IM channel are in [Email and SMS](#notifications) above; the parameters of single sign-on are in the next section; two-factor authentication needs no variable.

## Single sign-on (OIDC) {#oidc}

The "Enterprise single sign-on" entry on the sign-in page is switched on by environment variables. The credentials of this built-in provider are read from the environment only — never stored in the database or in a config file. The sign-in uses Authorization Code + PKCE, the ID token's signature is always verified (the signing keys come from the issuer's discovery document or from `OIDC_JWKS_URI`), and the state parameter is signed with HMAC-SHA256, kept in a cookie and cleared after use, which protects against CSRF and replay. Every URL that single sign-on touches (discovery, authorization, token, JWKS, userinfo) must use https. Besides this built-in provider, more providers can be configured in the admin panel (including generic OAuth 2 and OAuth 1.0a), see [Providers configured in the admin panel](#sso-providers) below. The behavior in detail is in [Security design › Enterprise sign-in](/dev/security#sso).

| Variable | Default | Description |
| --- | --- | --- |
| `OIDC_ISSUER_URL` | not set | The issuer URL of the identity provider (without a trailing slash). **Single sign-on is enabled only when `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` are all set**; when any one is missing, the sign-in page shows no single sign-on entry. The discovery document is fetched from `<issuer>/.well-known/openid-configuration` |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | not set | The application ID and secret registered at the identity provider (used for client authentication at the token endpoint) |
| `OIDC_REDIRECT_URI` | `<PAYLOAD_SERVER_URL>/api/auth/oidc/callback` | The callback URL. Register it as an allowed redirect URI at the identity provider. When `PAYLOAD_SERVER_URL` is not set, the URL is built from `http://localhost:3000` |
| `OIDC_AUTHORIZATION_ENDPOINT`, `OIDC_TOKEN_ENDPOINT` | taken from the discovery document | The authorization and token endpoints. A value set through the environment **takes precedence over the discovery document**; when neither is set, the discovery document is consulted, and if it lacks these fields the fallback is `<issuer>/authorize` and `<issuer>/oauth/token`. Every URL actually used must be https |
| `OIDC_JWKS_URI` | not set | The JWKS (public key set) used to verify the ID token's signature; by default taken from the `jwks_uri` of the discovery document. When neither is available, sign-in is blocked entirely (single sign-on unavailable). When this is set and the authorization and token endpoints are also set explicitly, an unreachable discovery document no longer blocks the flow |
| `OIDC_USERINFO_ENDPOINT` | not set | The userinfo URL: when the ID token lacks `email` or `email_verified`, the access token is used to fetch them here. By default taken from the discovery document; when it cannot be fetched, only the email address is missing and sign-in is not blocked |
| `OIDC_TOKEN_AUTH_METHOD` | `basic` | How the client authenticates at the token endpoint: `basic` means `client_secret_basic` (credentials in the HTTP Basic header), `post` switches to `client_secret_post` (credentials in the form body); any other value is treated as `basic` |
| `OIDC_ID_TOKEN_ALGS` | `RS256,PS256,ES256` | The signing algorithms accepted for the ID token (comma separated), intersected with the default list — **it can only narrow it, never widen it**; `none` and `HS*` are never accepted. An empty result is treated as a configuration error (sign-in shows as unavailable with the reason category `config_invalid`) |
| `OIDC_TRUST_EMAIL` | not set | With `true`, email addresses from this provider are always treated as verified: some providers do not send `email_verified`, and an operator who trusts this provider switches it on. Linking an existing account by email address always requires a verified address — this is the only exception channel |
| `OIDC_ALLOW_UNVERIFIED_EMAIL_PROVISION` | not set | With `true`, an unverified email address may also be used to create a new account (switch `OIDC_AUTO_PROVISION=true` on as well): when an account with the same address already exists none is created, and the created account is not marked as email-verified. Linking an existing account by email address is not affected — that step always requires a verified address |
| `OIDC_PROVIDER_NAME` | not set | The text shown on the single sign-on button. When not set, the generic label is shown in the current interface language ("Enterprise single sign-on (OIDC)" in a Chinese interface) |
| `OIDC_SCOPES` | `openid email profile` | The scopes requested |
| `OIDC_AUTO_PROVISION` | not set | When set to `true`, a person signing in for the first time gets an account created automatically (otherwise an administrator has to create the account first, with the same email address). By default the address used for provisioning must be verified too, see `OIDC_ALLOW_UNVERIFIED_EMAIL_PROVISION` |
| `OIDC_DEFAULT_ROLE` | `user` | The code of the role given to an automatically created account |

For the situations in which an upgrade may leave single sign-on unable to sign anybody in, and how to handle them, see [Upgrading · Single sign-on (OIDC)](/deploy/upgrade#oidc).

### More providers configured in the admin panel {#sso-providers}

Besides the built-in provider configured via environment variables, administrators can configure more providers in the "Enterprise SSO providers" collection of the admin panel. Each enabled provider adds one "Sign in with `{name}`" button to the sign-in page. Entering the admin panel only needs `admin.access`, but creating, changing or deleting a provider requires the `sso.manage` permission point (among the built-in roles only the system administrator has it), and every save is written to the audit log. The essentials:

- **Kind**: `oidc` (discovery document and ID token verification; the slug `oidc` is reserved for the built-in provider and cannot be created again in the panel), `oauth2` (generic OAuth 2: authorization code + PKCE/S256, without an OIDC ID token), `oauth1` (OAuth 1.0a: HMAC-SHA1 or RSA-SHA1 signatures, request token → authorize → access token).
- **Slug**: lowercase letters, digits and hyphens, globally unique, immutable after creation. It appears in the sign-in and callback addresses (`/api/auth/sso/<slug>/login`, `/callback`); `slug=oidc` is forwarded to the built-in flow unchanged.
- **Endpoints**: each one is checked to be `https://`. OAuth 2 needs the authorization, token and userinfo addresses; OAuth 1.0a needs the request-token and access-token addresses plus userinfo; OIDC needs the issuer address and can use the discovery document, with every endpoint also overridable explicitly. Do not put query strings into OAuth 1.0a addresses — the signature base string covers the path only, so a query string can break the signature with strict providers.
- **Secrets**: the client secret (OAuth 2 / OAuth 1.0a HMAC) and the RSA private key (OAuth 1.0a RSA-SHA1) are **write-only** inputs: after submission they are encrypted with AES-256-GCM and stored in the database; neither the admin form nor REST can read them back. Leaving them empty keeps the stored ciphertext — a submission without new secret text never changes it.
- **Account linking**: `linkByEmail` is off by default — when switched on, the email mapped from the external identity is only allowed to claim a local account with the same address if the provider confirms it as verified (or the operator explicitly enables `trustEmail` for this provider); the risk of `trustEmail` (some providers let their users type arbitrary addresses) is written in the field description. With `autoProvision` on, an external identity that matches nothing creates a new account automatically; the created account is not marked as email-verified, and the default role is configurable (regular user when left empty).
- **Callback base**: every provider configured in the panel builds its callback address from `PAYLOAD_SERVER_URL` (`<PAYLOAD_SERVER_URL>/api/auth/sso/<slug>/callback`), which the provider side must accept as a redirect URI. Without `PAYLOAD_SERVER_URL` the request's own origin is used — deployments behind a reverse proxy must set it explicitly. The login and callback endpoints are rate limited (shared with the built-in provider, 60 requests per minute each).
- The sign-in buttons follow each provider's "enabled" switch, and the button text follows the interface language (the name and English name fields). The behavior and security details are in [Security design › Enterprise sign-in](/dev/security#sso).

## Local scripts and the demo {#scripts}

| Variable | Default | Description |
| --- | --- | --- |
| `AUTOBOM_ADMIN_EMAIL`, `AUTOBOM_ADMIN_PASSWORD` | `admin@autobom.local` / `AutoBOM@123456` | The initial administrator created by `pnpm seed:dev`. The default password is published in the documentation, and production (`NODE_ENV=production`) does not use it: without `AUTOBOM_ADMIN_PASSWORD` the administrator cannot be created, and signing in with it and setting it as a password are both refused. Running the command again does not change the password of an existing administrator unless a new value is given here |
| `AUTOBOM_ALLOW_DEFAULT_PASSWORD` | not set | With `true`, production allows the default password published in the documentation as well. For trials confined to an internal network only; see [Production](/deploy/production#first-run) |
| `AUTOBOM_DEMO_EMAIL`, `AUTOBOM_DEMO_PASSWORD` | `demo@autobom.local` / `Demo@123456` | The trial account created by `pnpm seed:demo`; the password is read from the environment only |
| `AUTOBOM_DEMO_PUBLIC` | not set | With `true`, the website gets the "Live demo" page and prints the trial account; see [Live demo](/deploy/production#demo). Once the account is published, it is not locked out by wrong passwords |
| `AUTOBOM_SAMPLE_BOM_DIR` | `samples/bom` in the repository | The directory of sample BOMs read by "Try a sample file" on the upload page and by `pnpm seed:demo`. The application reads it, not only scripts. The default is the fictional sample data pack that ships with the repository; to use your own files as samples, point it at your own directory |
| `AUTOBOM_RULES_DIR`, `AUTOBOM_MATERIALS_FILE`, `AUTOBOM_TRUTH_FILE` | `json/` and the two xlsx files under `samples/` in the repository | Where `pnpm seed:demo` reads the rules, the material library and the truth tables. The defaults are the rule library and the fictional sample data pack; point them at your own files to use those instead. A step whose file is missing is skipped |
| `PREWARM_URL` | `http://localhost:3000` | The site that `pnpm prewarm` warms up |
| `LOADTEST_EMAIL`, `LOADTEST_PASSWORD`, `LOADTEST_BASE` | — / — / `http://localhost:3000` | The account, the password and the target address used by `pnpm loadtest`; the password is read from the environment only. See [Load test](/deploy/production#loadtest) |
| `CI` | — | When set, command-line tools behave non-interactively (for example `pnpm migrate` skips the confirmation) |

## Docs site {#docs}

The docs site (`apps/docs`) reads these at build time:

| Variable | Default | Description |
| --- | --- | --- |
| `DOCS_BASE_URL` | `/docs/` | The base path of the site. Keep the default when it is served under the app. Set it to `/<repository name>/` when deploying to GitHub Pages |
| `DOCS_URL` | `https://autobom.example.com` | The full address of the site (used for the sitemap) |
| `DOCS_ORG`, `DOCS_PROJECT` | `liguiqi3`, `AutoBOM` | Where the repository lives. Change them to your own when deploying a fork |
| `DOCS_REPO_URL` | `https://github.com/<organization>/<repository>` | The repository that "Edit this page" and the footer links point to |
| `DOCS_APP_URL` | empty | The prefix of the app pages when the docs are deployed on their own. Leave it empty when served from the same origin |
