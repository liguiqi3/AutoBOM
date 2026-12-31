---
title: 生产环境
description: 用生产镜像与 docker-compose.prod.yml 部署：环境变量、迁移、反向代理、健康检查与首次初始化
sidebar_position: 2
---

生产部署的组成部分：

```mermaid
flowchart TB
  client[浏览器] --> proxy[反向代理<br/>Nginx / Caddy · HTTPS]
  proxy --> web[web 容器<br/>Next.js :3000]
  web --> pg[(PostgreSQL)]
  web --> redis[(Redis)]
  web --> s3[(对象存储 RustFS)]
  worker[worker 容器<br/>队列消费者] --> pg
  worker --> redis
  worker --> s3
  migrate[migrate 一次性任务<br/>执行数据库迁移] --> pg
  bucket[create-bucket 一次性任务<br/>建存储桶] --> s3
  migrate -.->|成功后| web
  migrate -.->|成功后| worker
  bucket -.->|成功后| web
  bucket -.->|成功后| worker
```

**web 与 worker 必须同时运行**，并且用同一个镜像、连同一套数据库、Redis 与对象存储。

## 镜像 {#image}

仓库根目录的 `Dockerfile` 是一个 pnpm monorepo 的多阶段构建，产出同一个镜像 `autobom`，web、worker、migrate 三个角色都用它：

```bash
# 构建上下文必须是仓库根目录
docker build -t autobom:latest .
```

构建分层进行：文档站层只装文档站的依赖，构建出 `/docs` 的静态文件；应用层只装应用（连同它依赖的工作区包）的依赖（含构建要用的开发依赖），带入文档站的产物构建应用，再用 `pnpm prune --prod` 原地裁掉开发依赖；运行层把裁剩下的应用层整份带走。配置在加载时就要求 `DATABASE_URL` 与 `PAYLOAD_SECRET`，所以构建期给了占位值；**构建过程不会连接数据库**，真正的值在运行时通过环境变量传入。CI 每次都会在空数据库的前提下构建一遍（见 [持续集成](/contribute/ci)）。

几点说明：

- 镜像基于 `node:24-bookworm-slim`，应用以**非 root 用户**（`node`）运行。对公网提供服务的进程不应该拥有 root 权限。
- 部署相关的变量（`PAYLOAD_SERVER_URL`、`REPO_URL`）都是**运行时**读取的，换域名、换仓库地址不需要重新构建镜像。
- 没有启用 Next.js 的 standalone 输出，运行时需要 `node_modules`——换来的是 Worker 可以直接跑 TypeScript 源码，web 与 worker 的依赖完全一致。运行层只带**生产依赖**（来自单独的一层），不带测试、lint、构建工具这些开发依赖，也不带文档站的源码与依赖（它的产物在 `apps/web/public/docs` 里）。
- 容器的启动命令直接用 `node`，不经过 pnpm：启动路径上只有 node 和镜像里的文件，不需要联网。镜像里仍然带有 pnpm，供一次性运维命令使用（见下文）；这类命令的工作目录已经是 `apps/web`，所以不用再加 `--dir apps/web`。
- 生成报价单 PDF 用的字体（Noto Sans CJK SC 与 Noto Sans，SIL Open Font License）在 `apps/web/assets/fonts` 里，随应用一起进镜像，不需要另外挂载或配置。部署里少了这个目录时，导出 PDF 会提示字体文件读不到。

## 启动 {#start}

```bash
cp .env.production.example .env.production
# 编辑 .env.production：至少改掉 POSTGRES_PASSWORD、S3_ROOT_PASSWORD、PAYLOAD_SECRET，
# 并把 PAYLOAD_SERVER_URL 设为对外的地址
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

启动顺序由 Compose 的依赖条件保证，两条线并行、都成功后应用才启动：

- 数据库健康 → **migrate 执行全部迁移并成功退出**
- 对象存储健康 → **create-bucket 建好存储桶并成功退出**（已存在则跳过）

看进度：

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production ps
docker compose -f docker-compose.prod.yml --env-file .env.production logs -f migrate
```

## 首次初始化 {#first-run}

服务起来之后：

1. **创建管理员**：先在 `.env.production` 里把 `AUTOBOM_ADMIN_PASSWORD` 设成自己的口令，再执行一次 `up -d` 让容器带上新的环境变量，然后建账号：
   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.production exec web pnpm seed:dev
   ```
   或者在登录页注册一个账号（要先配好邮件服务），再到数据库里把它改成系统管理员（账号关联的是角色记录）：

   ```sql
   update users set role_id = (select id from roles where code = 'admin') where email = 'you@example.com';
   ```
2. **导入基础数据**：规则、物料库、真值表。在「导入任务」页上传，或把文件挂进容器后用命令行：
   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.production exec worker \
     pnpm import:materials:fast -- --file /data/materials.xlsx
   ```
3. **发布规则版本**：导入的规则是草稿，到规则版本页发布后才参与匹配。
4. **建客户并给用户授权客户范围**。

:::warning 生产环境不用文档里公开的默认口令
本地快速开始里那组 `admin@autobom.local` / `AutoBOM@123456` 写在文档里，谁都知道。生产环境（`NODE_ENV=production`）对它有三道限制：

- 没设 `AUTOBOM_ADMIN_PASSWORD` 时，`pnpm seed:dev` 建不出管理员，直接报错并说明要设哪一项；
- 拿默认口令登录被拒绝（403），页面写明管理员该怎么换口令，并记一条「登录被拦截」的审计；
- 不能把默认口令设成任何账号的口令：后台建号、改资料、找回密码都会被拒绝并说明原因。

确实只在内部网络里试用、要沿用默认口令时，设 `AUTOBOM_ALLOW_DEFAULT_PASSWORD=true` 显式放行。`pnpm seed:dev` 可以重复执行（补角色；仓库里有旧客户端名单 `json/Client_Name_Lib.json` 时也补客户，这份名单不随公开仓库提供）：已有管理员的口令不变，除非 `AUTOBOM_ADMIN_PASSWORD` 换了新的值；被人停用的账号也不会被重新启用。
:::

## 验证码入口跟着服务走 {#code-channels}

注册（要发验证邮件）、找回密码（要发重置邮件或短信）、短信验证码登录，都靠部署里配没配邮件或短信服务。服务不能用时，这些入口自动收起，不让访客填完表单去等一封永远不来的邮件：

| 入口 | 没配邮件服务时 | 没配短信服务时 |
| --- | --- | --- |
| 官网（顶栏、首页、页尾行动号召）与登录页里的「注册」 | 不显示 | 照常 |
| 注册页 | 只留一句说明与登录入口 | 照常 |
| 登录页的「短信验证码登录」页签 | 照常 | 不显示，只留密码登录 |
| 接口 `POST /api/auth/register`、`/api/auth/forgot-password`（填的是邮箱） | 503，正文带 `code: "email_unavailable"` 与原因 | 照常 |
| 接口 `POST /api/auth/send-code`（短信）、`/api/auth/login-code`、`/api/auth/forgot-password`（填的是手机号） | 照常 | 503，正文带 `code: "sms_unavailable"` 与原因 |

「能用」的判断是：选了真实提供方并且配置齐了；或者提供方是 mock、并且验证码带得回来（非生产环境默认带回来；生产环境要设 `MESSAGING_EXPOSE_MOCK_CODE=true`，这只用于内网试用与自动化测试）。配好之后入口自己回来，不用改代码。想在自己有邮件服务的部署上一律不开自助注册，在后台[系统设置](/user-guide/admin#system-settings)里关掉「允许自助注册账号」。

这些前置条件随时可以在后台[运维台](/user-guide/admin#ops)的「自助注册的前置条件」一屏查看：系统设置开关、邮件通道、短信通道、是否要求注册邀请码与当前条款版本；开关打开但通道都不可用时注册页会说明是服务没有配置（而不是系统关闭了自助注册）。

## 在线演示 {#demo}

在线演示是一个「已经有数据」的环境，配上一个谁都能登录的试用账号，给访客在官网上看完介绍之后自己上手试。它只适合专门的演示部署；企业内部使用的部署不要打开。

**打开开关。** 在 `.env.production` 里设置（源码方式运行时是 `apps/web/.env`）：

```bash
AUTOBOM_DEMO_PUBLIC=true
AUTOBOM_DEMO_EMAIL=demo@example.com      # 试用账号，不设时是 demo@autobom.local
AUTOBOM_DEMO_PASSWORD=换一个公开的密码    # 不设时是 Demo@123456
```

打开之后，官网顶栏多一个「在线演示」，首页多一个「在线试用」的入口。`/demo` 页上**原样写出**这一对账号与密码，所以密码要当成公开信息：对外的演示请自己设一对。不设或者不是 `true` 时，`/demo` 返回 404，顶栏也没有这个入口。密码只从环境变量读，不进数据库配置，也不进仓库。

**试用账号不会被锁。** 公开了试用账号的部署里，谁都知道它的口令，也难免有人去乱试。别的账号连续输错 5 次密码会被锁 10 分钟，试用账号不会：拿正确的口令登录时，即使账号正处于锁定中也照常登录，锁定随之清掉。按来源地址的限流照旧。

**建账号、载入演示数据。** 源码方式运行的部署，在 `pnpm migrate` 之后执行：

```bash
pnpm seed:demo
```

它建好试用账号，并载入规则、物料库（系统物料库与两个演示用的自建物料库）、真值表与四份示例 BOM。默认读的是随仓库提供的规则库与虚构示例数据包（仓库根目录的 `samples/`，客户、制造商、料号都是编的），不用另外准备文件；要换成自己的物料库、真值表与 BOM，用环境变量 `AUTOBOM_MATERIALS_FILE`、`AUTOBOM_TRUTH_FILE`、`AUTOBOM_SAMPLE_BOM_DIR` 指过去，文件不在的步骤逐项跳过并写明原因。它可以重复执行，在一台 Windows 开发机上第一次用了 25 秒上下，载入了什么见[快速开始](/quickstart#demo)。有三点要知道：

- **只在专门的演示库上执行。** 它把三个规则文件合并成一个版本并发布，这个版本会成为匹配采用的版本。
- **试用账号只有普通用户权限**，客户范围只有它自己建的几个演示客户：能上传、复核、导出这些客户下的 BOM，看不到别的客户，也进不了后台。
- **大家看到的是同一份数据。** 谁都能登录，谁都能改，所以页面上写明「演示数据不保证保留」，不要往里放需要保留的东西，也不要上传真实客户的数据。

**重置到刚载入的样子。** `seed:demo` 重复执行时只补缺的：账号、客户、项目、规则版本与示例 BOM 查到了就不动，访客做的改动（新上传的 BOM、复核结论）它不会清。升级到带了新示例的版本之后在容器里再执行一次 `seed:demo`，就只多出缺的那几份示例（它们归到各自的项目下），已有的数据不动。所以载入演示数据之后先备一份数据库与对象（`pnpm backup`，见[升级与备份](/deploy/upgrade#backup-cli)）。需要重置时停掉应用与 Worker，用这份备份恢复并带上 `--prune-objects`，再启动：数据库回到备份那一刻，对象存储里备份之后新增的原始文件被清掉。只恢复、不带 `--prune-objects` 也可以，只是访客后来上传的文件会留在对象存储里成为孤儿文件（数据维护台的孤儿清理有 7 天宽限期，不会马上收走）。这一套 2026-12-08 在一份演示库上完整演练过，数字见[升级与备份](/deploy/upgrade#backup-cli)。

**大家共用一个账号登录。** 试用账号人人共用，同一时刻登录的人可能很多。同一个账号的登录在服务端排成一队（一个实例里直接排队，部署了多个实例时经 Redis 排队），先登录的人拿到的会话不会被后登录的冲掉，排在后面的人要多等一会儿。等不到（超过 30 秒）或者 Redis 不可用时照常登录。登出与续期不在这条队里：同一个账号一处登录、一处登出恰好同时发生时，理论上仍可能丢会话，实测（登出对登录 200 轮、续期对登录 400 轮）没有丢。

**示例文件。** 上传页的「用示例文件试一试」读的是服务端的一个目录，默认是仓库里的示例数据包 `samples/bom`（环境变量 `AUTOBOM_SAMPLE_BOM_DIR` 可改，清单是该目录下的 `samples.json`）。示例数据包随仓库与生产镜像提供，里面是五份虚构的示例 BOM，不用另外挂载。想换成自己的文件，把工作簿和一份 `samples.json` 放进一个目录挂进 web 容器，再用环境变量指过去；目录里没有工作簿时上传页不出这一块，`/demo` 页上会写明没有示例文件。

**容器里载入演示数据。** 生产镜像带着虚构示例数据包：`Dockerfile` 整体复制仓库，`.dockerignore` 排除了私有的历史样本、客户名单与根目录下的两个表格，保留 `samples/` 下的工作簿与清单。所以在容器里执行 `seed:demo` 默认就读镜像里的示例数据包，上传页的示例列表也开箱可用，不需要额外的挂载或覆盖文件：

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
docker compose -f docker-compose.prod.yml --env-file .env.production exec web pnpm seed:demo
```

要换成自己的数据，把文件挂进 web 容器，再在 `.env.production` 里设置 `AUTOBOM_MATERIALS_FILE`、`AUTOBOM_TRUTH_FILE`、`AUTOBOM_SAMPLE_BOM_DIR`（路径写容器里的路径；`.env.production` 里的变量都会传进容器）。这一段只核对了写法（`Dockerfile`、`.dockerignore` 与容器里的默认路径对得上），还没有在真实的 Docker 环境里跑过。

## 环境变量 {#environment}

容器里的这些变量已由 Compose 固定指向内部服务，**不要**在 `.env.production` 里再设：

`DATABASE_URL`、`REDIS_URL`、`S3_ENDPOINT`、`S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY`、`PAYLOAD_DB_PUSH=false`。

`.env.production` 里需要你关心的：

| 变量 | 说明 |
| --- | --- |
| `POSTGRES_PASSWORD`、`S3_ROOT_PASSWORD` | 数据库与对象存储的口令，务必换成长随机串 |
| `PAYLOAD_SECRET` | 会话与令牌的签名密钥。**泄露等于所有人可伪造登录**；更换后所有用户需要重新登录 |
| `PAYLOAD_SERVER_URL` | 对外访问地址（带协议、不带结尾斜杠）。Payload REST（含 `/admin`）的跨站请求来源白名单由它生成，不配时白名单为空 |
| `REPO_URL` | 代码仓库地址，官网与页脚的链接用 |
| `AUTOBOM_ADMIN_PASSWORD` | 初始管理员的口令，**必须自己设**。生产环境不肯用文档里公开的默认口令：没设这一项时 `pnpm seed:dev` 建不出管理员，见[首次初始化](#first-run) |
| `AUTOBOM_ADMIN_EMAIL`、`AUTOBOM_ALLOW_DEFAULT_PASSWORD` | 初始管理员的邮箱（不设时是 `admin@autobom.local`）；后者设为 `true` 时放行默认口令，只用于内部网络里试用 |
| `WEB_PORT`、`WEB_BIND` | 宿主机上暴露的端口；后者是端口绑定的地址，默认 `0.0.0.0`（全部网卡）。前面有 Nginx 这类反向代理、应用只经它对外时设成 `127.0.0.1`，代理转到 `127.0.0.1:WEB_PORT`。这一项只核对过写法，还没有在真实的 Docker 环境里跑过 |
| `POSTGRES_MAX_CONNECTIONS` | PostgreSQL 的 `max_connections`，Compose 把它传给 postgres 做启动参数（默认 200）。多实例时每个 Web / Worker 进程最多占 25 条连接，按「每进程 25 条 + 10 条余量 + 保留连接」调整 |
| `PAYLOAD_DB_POOL_MAX`、`APP_DB_POOL_MAX` | 每个进程的数据库连接池上限：Payload 连接池默认 20、共享查询池默认 5（2 到 100 的整数，写错回退默认并告警）。一般不用改；要缩每个进程的连接数时再调 |
| `S3_CONSOLE_PORT` | 对象存储控制台在宿主机上的端口，只绑定在 `127.0.0.1`，经 SSH 隧道访问（`ssh -L 9001:127.0.0.1:9001 服务器`），登录用 `S3_ROOT_USER` / `S3_ROOT_PASSWORD` |
| `MESSAGING_EMAIL_PROVIDER`、`EMAIL_*`、`MESSAGING_SMS_PROVIDER`、`ALIYUN_*` | 邮件与短信。提供方由 `apps/web/config/messaging.json` 决定（可以把 `config/messaging.local.json` 挂进容器的 `config/` 目录），这些变量覆盖其中的项。仓库默认是 mock——**对外的部署不要用 mock**：模板里已把邮件选成 `smtp`，填齐主机、账号与口令才会真的发。没配好邮件服务时注册入口自动收起，没配短信服务时登录页没有短信登录，见[验证码入口跟着服务走](#code-channels)。交付前逐项确认的事见[邮件与短信](/deploy/messaging) |
| `ALIYUN_SMS_RETURN_VERIFY_CODE` | 生产环境必须为 `false` |
| `AUTOBOM_DEMO_PUBLIC`、`AUTOBOM_DEMO_EMAIL`、`AUTOBOM_DEMO_PASSWORD` | 在线演示的开关与试用账号，只在专门的演示部署里设置，见[在线演示](#demo) |

完整清单见 [配置项](/dev/configuration)。

## 换成自己的对象存储 {#storage}

自带的对象存储是 RustFS。要用云厂商的对象存储或已有的 S3 服务时，改 `docker-compose.prod.yml`：

1. 删掉 `rustfs`、`rustfs-volume-init`、`create-bucket` 三个服务，以及 `web`、`worker` 里对 `create-bucket` 的依赖。
2. 把 `x-app-env` 里的 `S3_ENDPOINT`、`S3_BUCKET`、`S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY` 改成指向你的服务，存储桶先建好。

应用只用标准的 S3 接口：写入、读取、以及健康检查里的「桶是否存在」探测。

## 反向代理 {#reverse-proxy}

Compose 没有包含反向代理。对外提供 HTTPS 时在前面加一层，以下是一个 Caddy 的例子（自动申请证书）：

```caddyfile
autobom.example.com {
    reverse_proxy 127.0.0.1:3000
    # BOM 上传上限要与 BOM_UPLOAD_MAX_BYTES 一致（默认 50 MB）
    request_body {
        max_size 50MB
    }
}
```

Nginx 的对应设置是 `client_max_body_size 50m;` 与 `proxy_read_timeout 120s;`。

:::warning 不要直接暴露其它端口
只有 web 的端口需要对公网开放。数据库、Redis、对象存储的接口在 Compose 内部网络里使用，没有映射到宿主机；控制台只绑定在回环地址上。请在防火墙和安全组里保持这一点。
:::

## 健康检查 {#health}

- web 容器内置了健康检查，探测 `GET /api/health`：数据库、Redis、对象存储三项全部连通才返回 200，否则返回 503。可以直接作为负载均衡的探针。响应里每一项只有通没通与原因归类（`reason`），不带依赖驱动的原始报错；原文在后台总览里看。
- **部署后冒烟**：登录 → 上传一份 BOM → 任务变成「已完成」→ 下载转化结果。四步都通过才算部署成功。
- **日常巡检**：后台首页的「平台运维与诊断」（`/admin/ops`）看队列积压与失败任务、存储用量、迁移与依赖健康；`GET /api/admin/diagnostics` 是同一份数据（要登录且有「进入后台」权限点）。系统设置（默认复核时限、通知保留期、功能开关、维护公告）在后台的「系统设置」里，见[后台管理](/user-guide/admin#system-settings)。

## 监控指标 {#metrics}

`GET /api/metrics` 以 Prometheus 文本格式输出运行指标，加 `?format=json` 得到同样内容的 JSON 形式，响应不允许缓存。后台的「平台运维与诊断」（`/admin/ops`）上有这个端点的地址与当前的鉴权方式，配了抓取令牌时还给一份现成的 Prometheus 抓取配置。

**鉴权**有两种方式，满足其一即可：

- **抓取令牌**：请求头 `Authorization: Bearer <METRICS_TOKEN>`，给 Prometheus 这类没有登录会话的抓取方用。令牌放在环境变量 `METRICS_TOKEN` 里（至少 16 位），不配置时这条路径整个关闭。令牌只放环境变量，不要写进仓库或截图。
- **登录会话**：已登录且有「进入后台」权限点的账号，在浏览器里直接打开就能看。

没带有效令牌也没登录返回 401；登录了但没有这个权限点返回 403。

**指标**都以 `autobom_` 开头：

| 指标 | 类型 | 内容 |
| --- | --- | --- |
| `autobom_http_requests_total` | 计数 | 按方法、路由模板、状态码统计的 HTTP 请求数，页面、接口、后台都算在内 |
| `autobom_http_request_duration_seconds` | 直方图 | HTTP 请求耗时 |
| `autobom_http_requests_in_flight` | 仪表 | 正在处理的请求数 |
| `autobom_process_*`、`autobom_event_loop_lag_*` | 仪表 | Node 进程的内存、启动时间、运行时长与事件循环延迟 |
| `autobom_db_pool_connections` | 仪表 | 数据库连接池的连接数（总数、空闲、等待） |
| `autobom_queue_jobs` | 仪表 | 各队列的等待、运行、延迟、完成、失败任务数 |
| `autobom_outbox_jobs` | 仪表 | 事务任务外箱的待派发、派发失败与 24 小时内已派发数 |
| `autobom_bom_locks_active` | 仪表 | 正在占用的 BOM 任务锁 |
| `autobom_workers_alive` | 仪表 | 有心跳的 Worker 进程数。**是 0 就说明 Worker 没在跑**，导入、匹配、导出都不会被处理 |
| `autobom_jobs_processed_total`、`autobom_job_duration_seconds` | 计数、直方图 | Worker 处理完的任务数（完成、失败）与耗时 |
| `autobom_bom_conversions_24h`、`autobom_auto_sync_jobs_24h`、`autobom_external_links_24h`、`autobom_webhook_deliveries_24h`、`autobom_api_keys`、`autobom_integration_connections` | 仪表 | 集成与开放 API 的 24 小时聚合：转化任务、自动同步、外部关联、Webhook 投递、API 密钥、连接 |
| `autobom_build_info` | 仪表 | 应用版本（`version` 标签），恒为 1 |
| `autobom_metrics_collector_ok` | 仪表 | 每个采集器最近一次抓取是否成功，0 表示它依赖的服务不通 |

路径会先归一成路由模板（`/api/bom-files/:id`），模板总数有上限，所以标签数量不会随数据量增长。

**几个要点**：

- HTTP 与进程指标是**Web 进程自己**的数据，计数在进程重启后从 0 开始，Prometheus 的 `rate()` 会自己处理这种重置。多实例部署时每个实例是一个抓取目标，指标按实例区分。
- Worker 是另一个进程：它的心跳和任务统计经 Redis 汇总到指标端点，Web 与 Worker 要连同一个 Redis 才看得到。
- 某个采集器失败（比如 Redis 不通）不影响这次抓取：端点照常返回 200，对应的 `autobom_metrics_collector_ok` 变成 0，其余指标照常输出。每个采集器最多等 3 秒，抓取超时建议设 10 秒以上。

**Prometheus 抓取配置**：

```yaml
scrape_configs:
  - job_name: autobom
    metrics_path: /api/metrics
    scrape_interval: 30s
    scrape_timeout: 15s
    authorization:
      type: Bearer
      credentials: <METRICS_TOKEN>
```

**建议的告警**：

| 表达式 | 持续 | 含义 |
| --- | --- | --- |
| `autobom_workers_alive == 0` | 2 分钟 | Worker 掉了，任务没人处理 |
| `autobom_metrics_collector_ok == 0` | 5 分钟 | 某个依赖不通（数据库或 Redis） |
| `increase(autobom_http_requests_total{status=~"5.."}[5m]) > 0` | — | 接口在返回 5xx |
| `autobom_queue_jobs{state="failed"} > 0` | 15 分钟 | 队列里有失败任务，去运维台看原因并重试 |
| `autobom_outbox_jobs{state="failed"} > 0` | 5 分钟 | 事务任务外箱有派发失败的记录 |
| `autobom_webhook_deliveries_stale > 0` | 10 分钟 | 有 Webhook 投递卡在待发 |

## 扩展与多实例 {#scale}

应用本身是无状态的：登录会话在 PostgreSQL、队列与限流 / 登录排队 / 定时调度在 Redis、文件在对象存储，所以可以在反向代理后面起多个 Web 实例、多个 Worker 实例，不需要粘性会话。先看口径：按 2026-12-22 在开发机绑 4 核（近似线上 4 核、7.8 GiB）上的压测，单 Web + 单 Worker 时约 50 个并发活跃用户余量充足，100 个并发接近临界（页面 p95 2.1–2.9 秒），150 个并发超过 3 秒口径；瓶颈是单个 Node 进程的事件循环，不是数据库、Redis 或 Worker。要支撑更多并发，先横向扩 Web 实例。

- **Web 实例**：同一个镜像、同一组环境变量（`DATABASE_URL`、`REDIS_URL`、`PAYLOAD_SECRET`、`PAYLOAD_SERVER_URL` 必须一致），在反向代理后面加实例。本仓库带一份多实例覆盖文件 `docker-compose.scale.yml`（v2.40.0）：在 `docker-compose.prod.yml` 之上补第 2 个 Web（`web-2`，宿主机 `SCALE_WEB_PORT_2`，默认 3001）与第 2 个 Worker（`worker-2`），加 `--profile scale-3` 再补第 3 个（`web-3` 默认 3002、`worker-3`）。用法：`docker compose -f docker-compose.prod.yml -f docker-compose.scale.yml --env-file .env.production up -d --no-build`；反向代理把流量分到各个实例端口。`PAYLOAD_SERVER_URL` 必须是对外的访问地址（Payload REST 的 CSRF 来源白名单）；反向代理要保留真实的 `X-Forwarded-For`（登录限流按来源地址计数）。
- **Worker 实例**：同一镜像、同一命令（`src/worker/index.ts`）多起几个即可；BullMQ 从共享的 Redis 分配任务，同一个任务只会被一个 Worker 拿走。事务外箱中继、Webhook 超时恢复、用量维护、物料复用统计、每日容量快照与定时报表扫描都对多 Worker 安全（定时报表每分钟的扫描与容量快照各用一把数据库咨询锁，只有一个 Worker 进入）。
- **数据库连接**：每个进程（Web 或 Worker）最多占 `PAYLOAD_DB_POOL_MAX`（默认 20）+ `APP_DB_POOL_MAX`（默认 5）= 25 条连接。Compose 把 PostgreSQL 的 `max_connections` 设为 `POSTGRES_MAX_CONNECTIONS`（默认 200，约 7 个进程 = 每进程 25 条 + 10 条余量 + 3 条保留）；实例更多时调高它，或者把连接池调小。改 `POSTGRES_MAX_CONNECTIONS` 会让 Compose 重建 postgres 容器（数据卷不受影响，期间应用短暂断开）；改连接池环境变量只需重启应用与 Worker。
- **看容量**：运维台（`/admin/ops`）的「容量与多实例」一屏显示连接上限与保留、当前连接与各状态条数、每进程连接池、可容纳进程数估算、登录会话（活跃 / 已过期 / 全部）与会话最多的账号，以及多实例就绪项；同一份数据也在 `GET /api/admin/diagnostics` 的 `capacity` 字段里。下面的「容量与会话趋势」（v2.39.0）给出最近 14 天的每日容量快照（Worker 每天采一次，只读集合 `system-metrics-daily`）、峰值连接占用、峰值过期会话与告警级别（默认 80% 警告、95% 严重，在系统设置里改）：同一个 `diagnostics.capacityTrend`，可导出 CSV。
- **过期会话**：登录会话过了有效期（`expires_at`）之后由每日维护与「保留期清理」直接删除（保留期固定，不走系统设置），会话表不会随登录次数一直增长。
- **多实例压测**：`pnpm loadtest -- --instances http://host:3001 ...`（v2.40.0）可以把浏览与健康探针轮流分到多个 Web 实例上：开发机本机两个实例（3000 / 3001）小规模试跑 12 并发 20 秒、1,032 次请求，页面 p95 135 毫秒、接口 p95 45 毫秒、0 个 5xx，通过口径；正式上线前请在目标机器上加实例后用同样的命令重新量一遍（线上 4 核规格、单实例的基线见[压测](#loadtest)）。 2026-12-31 本机两个生产模式实例（3000 / 3001，同一份构建与同一组环境变量）的实测：50 并发浏览 60 秒、4,968 次请求通过口径（页面 p95 803 毫秒、接口 p95 374 毫秒、健康 p95 269 毫秒，0 个 5xx）；12 并发浏览 20 秒并同时导入 6 份 BOM 也全部通过（6 / 6 完成，上传 p95 127 毫秒，页面 p95 127 毫秒）。导入场景需要 Worker 在跑。

## 资源与性能 {#resources}

| 服务 | 说明 |
| --- | --- |
| PostgreSQL | 主要负载。给物料库的检索建了 `pg_trgm` 索引；数据量大时按常规的 PostgreSQL 调优处理 |
| Redis | 只做队列，内存占用小；生产环境已开启 AOF 持久化 |
| 对象存储（RustFS） | 存放原始 BOM 与导出结果，按需扩容数据卷 |
| worker | 匹配是 CPU 密集型。需要更高吞吐时增加 worker 实例（同一镜像、同一命令）即可，队列会自动分配任务 |

### 压测 {#loadtest}

`pnpm loadtest` 对着一个运行中的应用模拟访客：若干人登录后连续浏览页面与接口，若干人同时上传示例 BOM 并等到全部转化完成，最后按口径给出通过与否。脚本零依赖，在 `apps/web/scripts/loadtest.mjs`，全部选项见 `pnpm loadtest -- --help`：

```bash
# 账号与口令从环境变量读；账号要有「上传转化」权限点
LOADTEST_EMAIL=demo@example.com LOADTEST_PASSWORD=… pnpm loadtest -- --browse 20 --import 20 --duration 120 --json report.json

# 多实例（v2.40.0）：浏览、导入与健康探针轮流分到多个 Web 实例上
LOADTEST_EMAIL=demo@example.com LOADTEST_PASSWORD=… pnpm loadtest -- --browse 50 --import 0 --duration 120 --instances http://localhost:3001 --json report.json
```

| 场景 | 通过口径 |
| --- | --- |
| 浏览 | 没有 5xx；非预期状态码不超过 1%；页面 p95 不超过 3 秒；接口 p95 不超过 2 秒 |
| 导入 | 全部受理；全部在时限内（默认 600 秒）完成，没有失败的任务；上传请求 p95 不超过 10 秒 |
| 健康检查 | 两个场景期间每 2 秒探测一次 `GET /api/health`，全部返回 200，p95 不超过 1.5 秒 |

退出码：0 通过，1 未过，2 是准备阶段出错（口令不对、参数不认识等）。导入场景会在库里留下 N 份 BOM，只在没有真实数据的库上跑，演示库压测之后用备份恢复（见[在线演示](#demo)）。默认只允许打本机地址，打别的地址要加 `--i-mean-it`。

导入场景默认拿示例清单里置顶的几份循环使用（仓库的示例数据包里是三份，各 81 到 95 行）。下面的基线是换成示例数据包之前量的，那时用的是行数更多的另一批样本；要压更大的 BOM，用 `--file` 指定自己的文件（可重复）。

**2026-12-08 的基线**（开发机：Windows、16 核、21.8 GB 内存；生产模式；一个 web、一个 Worker；对象存本地目录；载入了演示数据的库）：

| 场景 | 结果 |
| --- | --- |
| 浏览：20 人、120 秒 | 2,468 次请求（页面 1,851 次、接口 617 次），每秒 20.0 次；页面 p95 189 毫秒、p99 349 毫秒；接口 p95 67 毫秒；没有 5xx，非预期状态码 0 次 |
| 导入：20 份同时上传 | 20 份全部受理、全部完成，没有失败；上传请求 p95 488 毫秒；从上传到转化完成 p50 120 秒、p95 273 秒 |
| 健康检查 | 208 次探测全部 200，p95 70 毫秒 |

同样的参数在这台机器上跑了三次，页面 p95 分别是 73、134、189 毫秒，接口 p95 是 28、43、67 毫秒：同一台机器上就有这个量级的波动。要知道的几点：

- 页面按整页请求算，不含静态资源与浏览器水合时的请求，比真人打开页面轻。
- 导入场景的 20 份 BOM 排队转化，完成时间取决于 Worker 的处理速度；要更高的吞吐就增加 Worker 实例。
- 这个基线只说明「20 人浏览、20 份同时导入」在这台机器上过得了口径，换机器、换数据要重新量。

## 不用 Docker，直接在服务器上跑 {#without-docker}

也可以不用容器、直接在服务器上跑：Node.js 24.22.3 或以上（22.x 要 22.23.5 以上）+ pnpm 10 + PostgreSQL + Redis + S3 兼容存储，然后：

```bash
pnpm install --frozen-lockfile
pnpm build:all                              # 先构建文档站，再构建应用
PAYLOAD_DB_PUSH=false pnpm migrate          # 建表与迁移
pnpm --dir apps/web storage:ensure-bucket   # 用了对象存储时：存储桶不存在就建一个
pnpm start                                  # 应用，用进程管理器守护
pnpm worker                                 # Worker，用进程管理器守护
```

两个进程都要守护并在崩溃后自动重启（systemd、PM2 等）。对外地址用 `PAYLOAD_SERVER_URL` 设置。

## 下一步 {#next}

- 版本升级、备份与恢复：[升级与备份](/deploy/upgrade)
- 出问题了：[常见问题与排错](/user-guide/faq)
