---
title: Production environment
description: Deploying with the production image and docker-compose.prod.yml, covering environment variables, migrations, the reverse proxy, health checks and first-time setup
sidebar_position: 2
---

A production deployment consists of the following parts:

```mermaid
flowchart TB
  client["Browser"] --> proxy["Reverse proxy<br/>Nginx / Caddy · HTTPS"]
  proxy --> web["web container<br/>Next.js :3000"]
  web --> pg[(PostgreSQL)]
  web --> redis[(Redis)]
  web --> s3["Object storage (RustFS)"]
  worker["worker container<br/>queue consumer"] --> pg
  worker --> redis
  worker --> s3
  migrate["migrate one-off job<br/>runs the database migrations"] --> pg
  bucket["create-bucket one-off job<br/>creates the bucket"] --> s3
  migrate -.->|after success| web
  migrate -.->|after success| worker
  bucket -.->|after success| web
  bucket -.->|after success| worker
```

**The web and worker services must both be running**. They must use the same image and connect to the same database, Redis and object storage.

## Image {#image}

The `Dockerfile` at the repository root is a multi-stage build for a pnpm monorepo. It produces a single image, `autobom`, which is used by all three roles: web, worker and migrate.

```bash
# The build context must be the repository root
docker build -t autobom:latest .
```

The build proceeds in layers: the docs layer installs only the docs site's dependencies and builds the static files served at `/docs`; the app layer installs only the dependencies of the app (and of the workspace packages it depends on), including the dev dependencies the build needs, brings in the docs output, builds the app and then strips the dev dependencies in place with `pnpm prune --prod`; the runtime layer takes the pruned app layer as a whole. The configuration requires `DATABASE_URL` and `PAYLOAD_SECRET` as soon as it loads, so the build is given placeholder values. **The build process never connects to a database**. The real values are passed in at runtime through environment variables. CI builds the image on every run under the same empty-database assumption (see [Continuous integration](/contribute/ci)).

A few notes:

- The image is based on `node:24-bookworm-slim`, and the app runs as a **non-root user** (`node`). A process that serves the public network should not have root privileges.
- The deployment-related variables (`PAYLOAD_SERVER_URL`, `REPO_URL`) are all read at **runtime**, so changing the domain or the repository URL does not require rebuilding the image.
- Next.js standalone output is not enabled, so the runtime needs `node_modules`. In return, the worker can run the TypeScript source directly, and web and worker have exactly the same dependencies. The runtime layer carries only the **production dependencies** (from a dedicated layer): no test, lint or build tooling, and no docs site sources or dependencies (its output lives in `apps/web/public/docs`).
- The containers start with `node` directly, not through pnpm: the startup path involves only node and the files in the image, and needs no network access. The image still includes pnpm for one-off administrative commands (see below). The working directory for these commands is already `apps/web`, so there is no need to add `--dir apps/web`.
- The fonts used to generate quotation PDFs (Noto Sans CJK SC and Noto Sans, under the SIL Open Font License) live in `apps/web/assets/fonts` and are part of the image; nothing to mount or configure. If a deployment lacks that directory, exporting a PDF reports that the font files cannot be read.

## Starting up {#start}

```bash
cp .env.production.example .env.production
# Edit .env.production: change at least POSTGRES_PASSWORD, S3_ROOT_PASSWORD and PAYLOAD_SECRET,
# and set PAYLOAD_SERVER_URL to the public address
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

The startup order is guaranteed by the Compose dependency conditions. Two tracks run in parallel, and the app starts only after both succeed:

- Database healthy → **migrate runs all migrations and exits successfully**
- Object storage healthy → **create-bucket creates the bucket and exits successfully** (skipped if it already exists)

To follow the progress:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production ps
docker compose -f docker-compose.prod.yml --env-file .env.production logs -f migrate
```

## First-time setup {#first-run}

Once the services are up:

1. **Create an administrator**: first set `AUTOBOM_ADMIN_PASSWORD` in `.env.production` to a password of your own, run `up -d` once more so that the containers pick up the new environment variable, then create the account:
   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.production exec web pnpm seed:dev
   ```
   Or register an account on the login page (the email service has to be configured first) and then make it a System Administrator in the database (an account is linked to a role record):

   ```sql
   update users set role_id = (select id from roles where code = 'admin') where email = 'you@example.com';
   ```
2. **Import the base data**: rules, the material library and truth tables. Upload them on the "Import Jobs" page, or mount the files into a container and use the command line:
   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.production exec worker \
     pnpm import:materials:fast -- --file /data/materials.xlsx
   ```
3. **Publish rule versions**: imported rules are drafts. They take part in matching only after you publish them on the Rule Versions page.
4. **Create customers and grant users access to customer scopes**.

:::warning Production does not use the default password published in the documentation
The pair from the local quickstart, `admin@autobom.local` / `AutoBOM@123456`, is written in the documentation, so everyone knows it. In production (`NODE_ENV=production`) three restrictions apply to it:

- Without `AUTOBOM_ADMIN_PASSWORD`, `pnpm seed:dev` cannot create the administrator. It stops with an error (the script's messages are in Chinese) that says which variable to set.
- Signing in with the default password is refused (403). The page tells the administrator how to change the password, and a "Blocked sign-in" entry is written to the audit log.
- The default password cannot be set as any account's password: creating an account in the admin panel, editing a profile and resetting a password are all refused with a reason.

For a trial installation that really is confined to an internal network and does want to keep the default password, set `AUTOBOM_ALLOW_DEFAULT_PASSWORD=true` to allow it explicitly. `pnpm seed:dev` can be run again (to add roles, and customers when the legacy client list `json/Client_Name_Lib.json` is in the repository; that list is not part of the public repository): the password of an existing administrator stays unchanged unless `AUTOBOM_ADMIN_PASSWORD` holds a new value, and an account that someone disabled is not re-enabled.
:::

## Code entry points follow the services {#code-channels}

Registration (it sends a verification email), password recovery (it sends a reset email or an SMS code) and SMS code sign-in all depend on whether the deployment has an email or an SMS service that works. When the service cannot be used, these entry points hide themselves, so that visitors are not left waiting for an email that never arrives:

| Entry point | Without a working email service | Without a working SMS service |
| --- | --- | --- |
| "Register" on the website (header, home page, call to action) and on the sign-in page | Not shown | As usual |
| Registration page | Only a note and the link back to sign-in remain | As usual |
| "SMS code" tab on the sign-in page | As usual | Not shown; password sign-in only |
| `POST /api/auth/register` and `POST /api/auth/forgot-password` (with an email address) | 503 with `code: "email_unavailable"` and a reason in the body | As usual |
| `POST /api/auth/send-code` (SMS), `POST /api/auth/login-code` and `POST /api/auth/forgot-password` (with a phone number) | As usual | 503 with `code: "sms_unavailable"` and a reason in the body |

"Usable" means one of two things: a real provider is selected and configured completely; or the provider is mock and the verification code is returned (outside production it is returned by default; in production set `MESSAGING_EXPOSE_MOCK_CODE=true`, which is meant for internal trials and automated tests only). Once the service is configured the entry points come back by themselves; no code change is needed. To keep self-registration closed on a deployment that does have an email service, turn off "Allow self-registration" in the [system settings](/user-guide/admin#system-settings) in the admin panel.

These prerequisites can be checked at any time in the "Self-registration prerequisites" panel of the admin panel's [ops console](/user-guide/admin#ops): the system setting switch, the email channel, the SMS channel, whether an invite code is required and the current terms version. When the switch is on but no channel is usable, the registration page says the services are not configured (rather than that self-registration was turned off).

## Live demo {#demo}

The live demo is an environment that already has data, plus a trial account that anyone can sign in with, so that visitors can try the product themselves after reading the website. It is meant for a dedicated demo deployment only; do not turn it on for an internal deployment.

**Turning it on.** Set the following in `.env.production` (for a source-based deployment, in `apps/web/.env`):

```bash
AUTOBOM_DEMO_PUBLIC=true
AUTOBOM_DEMO_EMAIL=demo@example.com      # The trial account; demo@autobom.local when not set
AUTOBOM_DEMO_PASSWORD=pick-a-public-one  # Demo@123456 when not set
```

Once it is on, the website header gets a "Live demo" entry and the home page gets a "Try it online" link. The `/demo` page **prints the account and password as they are**, so treat the password as public information and set your own pair for a demo that faces the outside. When it is not set, or is anything other than `true`, `/demo` returns 404 and the header has no such entry. The password is read from the environment only: it is never stored in the database configuration or in the repository.

**The trial account is not locked out.** On a deployment that publishes the trial account, everyone knows its password, and someone is bound to try it carelessly. Other accounts are locked for 10 minutes after 5 wrong passwords in a row; the trial account is not. Signing in with the correct password works even while the account is locked, and the lock is cleared. Rate limiting by source address still applies.

**Creating the account and loading the demo data.** On a source-based deployment, run this after `pnpm migrate`:

```bash
pnpm seed:demo
```

It creates the trial account and loads rules, material libraries (the system library and two demo private libraries), truth tables and four sample BOMs. By default it reads the rule library and the fictional sample data pack that ship with the repository (`samples/` in the repository root; every customer, manufacturer and part number in it is made up), so no other files are needed. To use your own material library, truth tables and BOMs instead, point the environment variables `AUTOBOM_MATERIALS_FILE`, `AUTOBOM_TRUTH_FILE` and `AUTOBOM_SAMPLE_BOM_DIR` at them; a step whose file is missing is skipped, and the output says so. It can be run again safely. The first run took about 25 seconds on a Windows development machine; what it loads is described in the [quickstart](/quickstart#demo). Three things to know:

- **Run it only on a database dedicated to the demo.** It merges the three rule files into one version and publishes it, and that version becomes the one matching uses.
- **The trial account holds ordinary-user permissions only**, and its customer scope contains nothing but the demo customers it created: it can upload, review and export BOMs of those customers, sees no other customers, and cannot enter the admin panel.
- **Everyone sees the same data.** Anyone can sign in and anyone can change things, which is why the page says in plain words that demo data is not kept. Do not put anything in it that you need to keep, and do not upload real customer data.

**Resetting to the state right after loading.** When `seed:demo` is run again it only fills in what is missing: accounts, customers, projects, rule versions and sample BOMs that already exist are left alone, so changes made by visitors (newly uploaded BOMs, review decisions) are not cleared. After upgrading to a version that ships new samples, running `seed:demo` once more in the container only adds the samples that are missing (each filed under its own project); existing data is left alone. So take a backup of the database and the objects right after loading the demo data (`pnpm backup`, see [Upgrades and backups](/deploy/upgrade#backup-cli)). When a reset is needed, stop the application and the Worker, restore from that backup with `--prune-objects`, and start them again: the database goes back to the moment of the backup, and the raw files uploaded after it are deleted from object storage. Restoring without `--prune-objects` works too; the files visitors uploaded later then stay in object storage as orphans (the orphan sweep in the data maintenance console has a 7-day grace period and does not reclaim them right away). The whole procedure was rehearsed on a demo database on 2026-12-08; the numbers are in [Upgrades and backups](/deploy/upgrade#backup-cli).

**Everyone signs in with the same account.** The trial account is shared, and many people may sign in with it at the same moment. Sign-ins of the same account are put in a queue on the server (directly within one instance, through Redis when several instances are deployed), so the session of whoever signed in first is not wiped out by whoever signs in next; the ones further back wait a little longer. When the wait is too long (more than 30 seconds) or Redis is unavailable, the sign-in goes ahead without queueing. Signing out and token refresh are not in this queue: when one device signs in and another signs out of the same account at exactly the same moment, a session can in theory still be lost; in measurement (200 rounds of sign-out against sign-in, 400 rounds of refresh against sign-in) none was.

**Sample files.** "Try a sample file" on the upload page reads a directory on the server, by default the sample data pack `samples/bom` in the repository (the environment variable `AUTOBOM_SAMPLE_BOM_DIR` changes it; the manifest is `samples.json` in that directory). The sample data pack ships with the repository and with the production image and holds five fictional sample BOMs, so nothing needs to be mounted. To use your own files instead, put the workbooks and a `samples.json` into a directory, mount it into the web container and point the environment variable at it. When the directory holds no workbooks, the block does not appear on the upload page, and the `/demo` page says that there are no sample files.

**Loading the demo data in a container.** The production image includes the fictional sample data pack: the `Dockerfile` copies the whole repository, and `.dockerignore` keeps the private historical samples, the customer list and the two spreadsheets in the repository root out of it while keeping the workbooks and the manifest under `samples/`. So `seed:demo` run in a container reads the sample data pack from the image by default, and the sample list on the upload page works out of the box; no extra mount or overlay file is needed:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
docker compose -f docker-compose.prod.yml --env-file .env.production exec web pnpm seed:demo
```

To use your own data instead, mount the files into the web container and set `AUTOBOM_MATERIALS_FILE`, `AUTOBOM_TRUTH_FILE` and `AUTOBOM_SAMPLE_BOM_DIR` in `.env.production` (paths as seen inside the container; every variable in `.env.production` is passed into the container). Only the wording of this part has been checked (the `Dockerfile`, the `.dockerignore` and the default paths inside the container line up); it has not been run in a real Docker environment yet.

## Environment variables {#environment}

Inside the containers, Compose already pins these variables to the internal services. Do **not** set them again in `.env.production`:

`DATABASE_URL`, `REDIS_URL`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `PAYLOAD_DB_PUSH=false`.

These are the ones in `.env.production` that need your attention:

| Variable | Description |
| --- | --- |
| `POSTGRES_PASSWORD`, `S3_ROOT_PASSWORD` | Passwords for the database and object storage. Make sure you replace them with long random strings |
| `PAYLOAD_SECRET` | The signing key for sessions and tokens. **If it leaks, anyone can forge a login**. After it is changed, all users have to log in again |
| `PAYLOAD_SERVER_URL` | The public address (with the protocol, without a trailing slash). The allowlist of cross-site request origins for the Payload REST API (including `/admin`) is generated from it. When it is not set, the allowlist is empty |
| `REPO_URL` | The URL of the code repository, used by the links on the website and in the footer |
| `AUTOBOM_ADMIN_PASSWORD` | The password of the initial administrator. **Set your own.** Production refuses the default password published in the documentation: without this variable `pnpm seed:dev` cannot create the administrator. See [First-time setup](#first-run) |
| `AUTOBOM_ADMIN_EMAIL`, `AUTOBOM_ALLOW_DEFAULT_PASSWORD` | The email address of the initial administrator (`admin@autobom.local` when not set). Setting the second to `true` allows the default password; for trials confined to an internal network only |
| `WEB_PORT`, `WEB_BIND` | The port exposed on the host, and the address it is bound to (`0.0.0.0`, all interfaces, by default). When a reverse proxy such as Nginx stands in front and the application is only reached through it, set the latter to `127.0.0.1` and have the proxy forward to `127.0.0.1:WEB_PORT`. Only the wording of this option has been checked; it has not been run in a real Docker environment yet |
| `POSTGRES_MAX_CONNECTIONS` | PostgreSQL `max_connections`, passed by Compose to postgres as a startup parameter (200 by default). With multiple instances each web or worker process holds up to 25 connections; size it as 25 per process + 10 headroom + reserved connections |
| `PAYLOAD_DB_POOL_MAX`, `APP_DB_POOL_MAX` | Per-process database pool limits: Payload pool 20 by default and shared query pool 5 (integers from 2 to 100; a bad value falls back to the default with a warning). Usually left alone; tune them to shrink each process's connection count |
| `S3_CONSOLE_PORT` | The port of the object storage console on the host. It is bound to `127.0.0.1` only and is reached through an SSH tunnel (`ssh -L 9001:127.0.0.1:9001 server`). Log in with `S3_ROOT_USER` / `S3_ROOT_PASSWORD` |
| `MESSAGING_EMAIL_PROVIDER`, `EMAIL_*`, `MESSAGING_SMS_PROVIDER`, `ALIYUN_*` | Email and SMS. The provider is decided by `apps/web/config/messaging.json` (you can mount a `config/messaging.local.json` into the `config/` directory of the container); these variables override its entries. The repository default is mock. **Do not serve the outside with mock in production**: the template already selects `smtp` for email, and messages are only sent once the host, account and password are filled in. While no email service works, the sign-up entry points hide themselves, and while no SMS service works the sign-in page has no SMS sign-in; see [Code entry points follow the services](#code-channels). The item-by-item checklist for handover is in [Email and SMS](/deploy/messaging) |
| `ALIYUN_SMS_RETURN_VERIFY_CODE` | Must be `false` in production |
| `AUTOBOM_DEMO_PUBLIC`, `AUTOBOM_DEMO_EMAIL`, `AUTOBOM_DEMO_PASSWORD` | The switch and the trial account of the live demo. Set them only on a dedicated demo deployment; see [Live demo](#demo) |

See [Configuration](/dev/configuration) for the full list.

## Switching to your own object storage {#storage}

The bundled object storage is RustFS. To use object storage from a cloud provider or an S3 service you already have, edit `docker-compose.prod.yml`:

1. Remove the three services `rustfs`, `rustfs-volume-init` and `create-bucket`, and the dependency on `create-bucket` in `web` and `worker`.
2. Point `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` in `x-app-env` to your service, and create the bucket first.

The app uses only the standard S3 interface: writes, reads, and the "does the bucket exist" probe in the health check.

## Reverse proxy {#reverse-proxy}

Compose does not include a reverse proxy. To serve HTTPS to the outside, add one in front. Here is an example with Caddy (it requests certificates automatically):

```caddyfile
autobom.example.com {
    reverse_proxy 127.0.0.1:3000
    # The BOM upload limit must match BOM_UPLOAD_MAX_BYTES (default 50 MB)
    request_body {
        max_size 50MB
    }
}
```

The equivalent Nginx settings are `client_max_body_size 50m;` and `proxy_read_timeout 120s;`.

:::warning Do not expose the other ports directly
Only the port of web needs to be open to the public network. The database, Redis and object storage interfaces are used inside the Compose internal network and are not mapped to the host. The console is bound to the loopback address only. Keep it that way in your firewall and security groups.
:::

## Health check {#health}

- The web container has a built-in health check that probes `GET /api/health`. It returns 200 only when all three of the database, Redis and object storage are reachable, and 503 otherwise. You can use it directly as a load balancer probe. Each probe in the response only says whether it passed and gives a `reason` category; the driver's own message is not returned (it is on the admin overview).
- **Smoke test after deployment**: log in → upload a BOM → the job shows "Completed" → download the conversion result. The deployment counts as successful only when all four steps pass.
- **Day-to-day checks**: "Platform ops & diagnostics" on the admin panel home page (`/admin/ops`) shows queue backlogs and failed jobs, storage usage, migrations and dependency health; `GET /api/admin/diagnostics` returns the same data (signed in, with the "Open the admin panel" permission point). System settings (default review SLA, notification retention, feature toggles, maintenance notice) live under "System settings" in the admin panel; see [Administration](/user-guide/admin#system-settings).

## Metrics {#metrics}

`GET /api/metrics` exposes runtime metrics in the Prometheus text format; add `?format=json` for the same content as JSON. Responses are not cacheable. "Platform ops & diagnostics" in the admin panel (`/admin/ops`) shows the endpoint address and the authentication mode currently in effect, plus a ready-made Prometheus scrape config when a scrape token is configured.

**Authentication** accepts either of two methods:

- **Scrape token**: the request header `Authorization: Bearer <METRICS_TOKEN>`, for scrapers such as Prometheus that have no signed-in session. The token lives in the `METRICS_TOKEN` environment variable (at least 16 characters); when it is not set this path is switched off entirely. Keep the token in environment variables only — never in the repository or in screenshots.
- **Signed-in session**: an account that is signed in and holds the "Open the admin panel" permission point can simply open the URL in a browser.

Without a valid token and without a session the endpoint returns 401; signed in but without that permission point it returns 403.

**Metrics** all start with `autobom_`:

| Metric | Type | Content |
| --- | --- | --- |
| `autobom_http_requests_total` | counter | HTTP requests by method, route template and status code — pages, APIs and the admin panel alike |
| `autobom_http_request_duration_seconds` | histogram | HTTP request duration |
| `autobom_http_requests_in_flight` | gauge | Requests currently being processed |
| `autobom_process_*`, `autobom_event_loop_lag_*` | gauge | Memory, start time and uptime of the Node process, and event loop delay |
| `autobom_db_pool_connections` | gauge | Database pool connections (total, idle, waiting) |
| `autobom_queue_jobs` | gauge | Jobs per queue: waiting, active, delayed, completed, failed |
| `autobom_outbox_jobs` | gauge | Transactional job outbox: pending, failed to dispatch, dispatched in the last 24 hours |
| `autobom_bom_locks_active` | gauge | BOM job locks currently held |
| `autobom_workers_alive` | gauge | Worker processes with a live heartbeat. **0 means the worker is not running**: imports, matching and exports will not be processed |
| `autobom_jobs_processed_total`, `autobom_job_duration_seconds` | counter, histogram | Jobs the worker finished (completed, failed) and how long they took |
| `autobom_bom_conversions_24h`, `autobom_auto_sync_jobs_24h`, `autobom_external_links_24h`, `autobom_webhook_deliveries_24h`, `autobom_api_keys`, `autobom_integration_connections` | gauge | 24-hour aggregates of integrations and the open API: conversions, auto sync, external links, webhook deliveries, API keys, connections |
| `autobom_build_info` | gauge | App version (label `version`), always 1 |
| `autobom_metrics_collector_ok` | gauge | Whether each collector succeeded on the latest scrape; 0 means a service it depends on is unreachable |

Paths are first normalized into route templates (`/api/bom-files/:id`), and the number of templates is capped, so the number of labels does not grow with your data.

**A few things to keep in mind**:

- The HTTP and process metrics belong to **the web process itself**. Counters restart from 0 when the process restarts, and Prometheus's `rate()` handles that reset on its own. With several instances each instance is its own scrape target and metrics are kept apart per instance.
- The worker is a separate process: its heartbeat and job statistics reach the endpoint through Redis, so the web process and the worker must use the same Redis.
- A failing collector (Redis down, for example) does not break the scrape: the endpoint still returns 200, the matching `autobom_metrics_collector_ok` becomes 0 and every other metric is exposed as usual. Each collector waits for at most 3 seconds; set the scrape timeout to 10 seconds or more.

**Prometheus scrape config**:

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

**Suggested alerts**:

| Expression | For | Meaning |
| --- | --- | --- |
| `autobom_workers_alive == 0` | 2m | The worker is down and nothing processes jobs |
| `autobom_metrics_collector_ok == 0` | 5m | A dependency is unreachable (database or Redis) |
| `increase(autobom_http_requests_total{status=~"5.."}[5m]) > 0` | — | APIs are returning 5xx |
| `autobom_queue_jobs{state="failed"} > 0` | 15m | Failed jobs are sitting in a queue; check the reason in the ops console and retry |
| `autobom_outbox_jobs{state="failed"} > 0` | 5m | Some outbox rows could not be dispatched |
| `autobom_webhook_deliveries_stale > 0` | 10m | Webhook deliveries are stuck pending |

## Scaling and multiple instances {#scale}

The application is stateless: login sessions live in PostgreSQL, queues together with rate limiting, the login turn queue and scheduled jobs live in Redis, and files live in object storage, so you can run several web instances and several worker instances behind a reverse proxy without sticky sessions. First the numbers: in the 2026-12-22 load test on a development machine pinned to 4 cores (close to the production 4 cores and 7.8 GiB), one web plus one worker handled about 50 concurrently active users with headroom, 100 concurrent users were borderline (page p95 2.1–2.9 s) and 150 concurrent users went past the 3 s bar; the bottleneck is the event loop of a single Node process, not the database, Redis or the worker. To support more concurrency, add web instances first.

- **Web instances**: the same image and the same environment (`DATABASE_URL`, `REDIS_URL`, `PAYLOAD_SECRET` and `PAYLOAD_SERVER_URL` must match), added behind the reverse proxy. The repository ships a multi-instance override file `docker-compose.scale.yml` (since v2.40.0): on top of `docker-compose.prod.yml` it adds a second web instance (`web-2`, host port `SCALE_WEB_PORT_2`, 3001 by default) and a second worker (`worker-2`); add `--profile scale-3` for a third (`web-3` 3002, `worker-3`). Usage: `docker compose -f docker-compose.prod.yml -f docker-compose.scale.yml --env-file .env.production up -d --no-build`; the reverse proxy distributes traffic across the instance ports. `PAYLOAD_SERVER_URL` must be the public address (it builds the Payload REST CSRF allowlist); the reverse proxy must preserve the real `X-Forwarded-For` (login rate limits count by source address).
- **Worker instances**: start more containers with the same image and command (`src/worker/index.ts`); BullMQ hands each job to exactly one worker from the shared Redis. The outbox relay, stale webhook recovery, API usage maintenance, material usage sync, the daily capacity snapshot and the scheduled-reports scan are safe with multiple workers (the per-minute scheduled-reports scan and the capacity snapshot each take a PostgreSQL advisory lock so only one worker enters).
- **Database connections**: each process (web or worker) holds at most `PAYLOAD_DB_POOL_MAX` (20 by default) + `APP_DB_POOL_MAX` (5 by default) = 25 connections. Compose sets PostgreSQL's `max_connections` to `POSTGRES_MAX_CONNECTIONS` (200 by default, about 7 processes = 25 per process + 10 headroom + 3 reserved); raise it for more instances or shrink the pools. Changing `POSTGRES_MAX_CONNECTIONS` recreates the postgres container through Compose (the data volume is unaffected; the app disconnects briefly); changing pool environment variables only restarts the web app and workers.
- **Watching capacity**: the "Capacity and multi-instance" panel on the ops console (`/admin/ops`) shows the connection limit and reserve, current connections by state, the per-process pool, the estimated number of processes that fit, login sessions (active / expired / total) and the accounts with the most sessions, and multi-instance readiness items; the same data is in the `capacity` field of `GET /api/admin/diagnostics`. The "Capacity and session trend" panel below it (since v2.39.0) gives the daily capacity snapshots of the last 14 days (recorded once a day by the worker, read-only collection `system-metrics-daily`), peak connection usage, peak expired sessions and the alert level (80% warning, 95% critical by default, changed in System settings): the same `diagnostics.capacityTrend`, with a CSV export.
- **Expired sessions**: login sessions past their expiry (`expires_at`) are deleted by daily maintenance and the retention run (fixed policy, not a system setting), so the sessions table does not grow with every sign-in.
- **Multi-instance load test**: `pnpm loadtest -- --instances http://host:3001 ...` (since v2.40.0) round-robins the browse scenario and the health probe across several web instances: a small run on the development machine against two local instances (3000 / 3001) with 12 concurrent users for 20 seconds made 1,032 requests, page p95 135 ms, API p95 45 ms, 0 server errors,  On 2026-12-31 on the same machine two production-mode instances (3000 / 3001, the same build and environment) passed 50 concurrent users for 60 seconds with 4,968 requests (page p95 803 ms, API p95 374 ms, health p95 269 ms, 0 server errors) and 12 concurrent users for 20 seconds with 6 simultaneous BOM imports (6 / 6 completed, upload p95 127 ms, page p95 127 ms); the import scenario needs a worker running. Before production scaling, measure again on the target machine with more instances after adding them (the single-instance baseline on the 4-core production spec is in [Load test](#loadtest)).

## Resources and performance {#resources}

| Service | Notes |
| --- | --- |
| PostgreSQL | The main workload. It has a `pg_trgm` index for material library search. With large data volumes, handle tuning the way you would for any PostgreSQL instance |
| Redis | Used only as a queue, with a small memory footprint. AOF persistence is enabled in production |
| Object storage (RustFS) | Stores the original BOMs and the export results. Grow the data volume as needed |
| worker | Matching is CPU-intensive. When you need more throughput, add more worker instances (same image, same command), and the queue distributes the tasks automatically |

### Load test {#loadtest}

`pnpm loadtest` simulates visitors against a running application: some of them sign in and keep browsing pages and APIs, others upload sample BOMs at the same moment and wait until all of them have been converted, and in the end it reports numbers and a pass-or-fail verdict against the criteria. The script has no dependencies and lives in `apps/web/scripts/loadtest.mjs`; `pnpm loadtest -- --help` lists every option:

```bash
# The account and the password are read from environment variables; the account needs the "Upload and convert" permission
LOADTEST_EMAIL=demo@example.com LOADTEST_PASSWORD=… pnpm loadtest -- --browse 20 --import 20 --duration 120 --json report.json

# Multiple instances (since v2.40.0): browsing, imports and the health probe rotate across the web instances
LOADTEST_EMAIL=demo@example.com LOADTEST_PASSWORD=… pnpm loadtest -- --browse 50 --import 0 --duration 120 --instances http://localhost:3001 --json report.json
```

| Scenario | Criteria |
| --- | --- |
| Browsing | No 5xx; unexpected status codes at most 1%; page p95 at most 3 s; API p95 at most 2 s |
| Import | All accepted; all completed within the time limit (600 s by default) with no failed job; upload request p95 at most 10 s |
| Health | `GET /api/health` is probed every 2 s during both scenarios; every probe returns 200 and p95 is at most 1.5 s |

Exit codes: 0 passed, 1 not passed, 2 is a setup error (wrong password, unknown option and so on). The import scenario leaves N BOMs in the database, so run it only against a database without real data, and restore a demo database from its backup afterwards (see [Live demo](#demo)). By default only local addresses may be targeted; targeting another address needs `--i-mean-it`.

The import scenario takes the recommended samples from the sample list and uses them in rotation (three in the repository's sample data pack, 81 to 95 rows each). The baseline below was measured before the switch to the sample data pack, with a different set of larger samples; to load-test bigger BOMs, pass your own files with `--file` (repeatable).

**Baseline of 2026-12-08** (development machine: Windows, 16 cores, 21.8 GB of memory; production mode; one web and one Worker; objects in a local directory; a database loaded with the demo data):

| Scenario | Result |
| --- | --- |
| Browsing: 20 users, 120 s | 2,468 requests (1,851 pages and 617 API calls), 20.0 per second; page p95 189 ms, p99 349 ms; API p95 67 ms; no 5xx and 0 unexpected status codes |
| Import: 20 uploads at once | All 20 accepted and completed, none failed; upload request p95 488 ms; from upload to completed conversion p50 120 s, p95 273 s |
| Health | 208 probes, all 200, p95 70 ms |

The same parameters were run three times on this machine; page p95 was 73 ms, 134 ms and 189 ms, API p95 28 ms, 43 ms and 67 ms, so variation of this order happens on the same machine. A few things to know:

- A page is measured as one whole-document request, without static assets or the requests a browser makes during hydration, which makes it lighter than a person opening the page.
- The 20 BOMs of the import scenario are converted through the queue, so the completion time depends on how fast the Worker processes them; for more throughput, add worker instances.
- This baseline only shows that "20 people browsing and 20 uploads at once" pass the criteria on this machine. Measure again on different hardware or with different data.

## Running directly on a server without Docker {#without-docker}

You can also skip containers and run directly on a server: Node.js 24.22.3 or newer (on 22.x it needs 22.23.5 or newer) + pnpm 10 + PostgreSQL + Redis + S3-compatible storage, then:

```bash
pnpm install --frozen-lockfile
pnpm build:all                              # builds the docs site first, then the app
PAYLOAD_DB_PUSH=false pnpm migrate          # creates the tables and runs the migrations
pnpm --dir apps/web storage:ensure-bucket   # when object storage is used: creates the bucket if it does not exist
pnpm start                                  # the app; keep it running under a process manager
pnpm worker                                 # the worker; keep it running under a process manager
```

Both processes must be supervised and restarted automatically after a crash (systemd, PM2, and so on). Set the public address with `PAYLOAD_SERVER_URL`.

## Next steps {#next}

- Version upgrades, backup and restore: [Upgrade and backup](/deploy/upgrade)
- Something went wrong: [FAQ and troubleshooting](/user-guide/faq)
