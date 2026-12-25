---
title: System architecture
description: What AutoBOM is, the overall layering and runtime topology, the repository layout, the 14 business modules and their dependency directions, the end-to-end flows, the principles that run through the whole system, and where to start reading
sidebar_position: 1
---

import { AppLink } from '@site/src/components/AppLink';

This page is the entry point of the developer documentation. It is written for someone reading the repository for the first time or building on top of it: what the system is, how it is layered, which processes make it run, how the code is divided, what happens to a BOM between upload and export, and which conventions run through everything. How pages and components are written is in [Frontend architecture](/dev/frontend); modules, APIs and runtime details are in [Backend architecture](/dev/backend); collections, fields and states are in [Data model](/dev/data-model); what is done, what is missing and what has to happen before launch is in [Status and roadmap](/dev/status-roadmap).

## The problem it solves {#what}

Companies in hardware development and electronics manufacturing receive BOM spreadsheets from customers or from their own R&D teams: each row is a reference designator, a description, a manufacturer part number and a quantity. What purchasing and production need is "which material in our own library this row is", and engineers used to look that up row by row. AutoBOM turns it into a traceable pipeline:

1. **Import**: upload the customer's BOM workbook (or let an external program submit structured JSON) and parse it into normalized rows according to an import profile.
2. **Match**: for each row, find candidate materials in the material library by part number, parameters and description; rank them, score them and state the reason. The rule library, the customer's truth table and the matching profile take part.
3. **Review**: engineers confirm, bind by hand, reject or ignore row by row in the review workbench; every decision is recorded and carried over automatically when a new version is re-run.
4. **Export and hand-over**: export the converted result (standard sheet, custom template, delivery package); downstream come cost and quotation and the integration with external systems (Odoo, Jira, Confluence, webhooks).

It is a **self-hosted web application**: the data lives in your own PostgreSQL and object storage; the interface, the admin panel, exported files and API errors come in six languages; external programs get an open API with keys, rate limiting and usage accounting; the rule library in the repository can be used as is, while the material library, truth table and sample BOMs are the deployer's own data.

Scale (2026-12-24 per repository count): 14 business modules, 73 business collections, 212 route handler files, 57 pages, 6 queues, 44 permission points, 76 migrations; on the test side 216 unit and regression spec files, 100 integration spec files and 70 end-to-end spec files.

## One diagram {#at-a-glance}

```mermaid
flowchart TB
  subgraph browser[Browser]
    WB[Workbench pages]
    AD[Payload admin]
    SITE[Website and docs]
  end
  subgraph ext[External programs]
    ERP[ERP / PLM / CI scripts]
    ODOO[Odoo / Jira / Confluence]
    MSG[Email and IM group bots]
  end
  subgraph app[Application process Next.js]
    PAGE[Pages and layouts]
    API[App routes 193 handler files]
    CMS[Payload admin and Local API]
    MOD[Business modules 14]
    LIB[Platform layer]
  end
  subgraph worker[Worker process]
    W[Consumers of six queues and timers]
  end
  PG[(PostgreSQL)]
  RD[(Redis / BullMQ)]
  S3[(Object storage)]

  WB --> PAGE
  WB --> API
  AD --> CMS
  ERP -->|Open API| API
  ODOO -->|Webhooks and callbacks| API
  PAGE --> MOD
  API --> MOD
  CMS --> MOD
  MOD --> LIB
  LIB --> PG
  LIB --> S3
  API -.->|enqueue| RD
  RD --> W
  W --> MOD
  W --> MSG
  MOD -->|automatic sync| ODOO
  SITE --- PAGE
```

Three sentences:

- **One web process plus one worker process**, sharing the same code, the same database and the same Redis. APIs only accept work; the time-consuming parsing, matching, exporting and delivery all run in the worker.
- **All business logic lives in modules.** Pages, routes, admin components and the worker are just four kinds of entry points; all of them call services through a module's public entry, and the collections (fields, access control, hooks) are defined in the modules too.
- **The platform layer knows no business.** Database, queues, storage, permissions and internationalization sit in `src/lib`; it imports no business module, enforced by the guard test.

## Technology stack {#stack}

| Layer | Technology |
| --- | --- |
| Frontend | Next.js 16 (App Router, React 19, strict TypeScript); no UI component framework, styling is one hand-written CSS file |
| Application and admin | Payload CMS 3: data modelling (73 business collections, 1 global config), Local API, the `/admin` panel; `@payloadcms/db-postgres` and `@payloadcms/richtext-lexical` at the same version |
| Database | PostgreSQL 16 (`pg_trgm` extension) through `pg`; the schema is created and upgraded only by migrations |
| Queues | Redis 7 with BullMQ, six queues: import, matching, export, notification, quotation, maintenance |
| Object storage | Standard S3 interface (the bundled Compose files provide RustFS; any S3-compatible service works); falls back to the local directory `storage/objects/` when not configured |
| Runtime | Node.js `^22.23.5`, `^24.22.3` or `>=26.13.1` (required by Payload 3.94), a pnpm 10 monorepo |
| Validation and spreadsheets | zod (route input), exceljs (reading and writing workbooks) |
| Observability | Health check `GET /api/health`, Prometheus metrics `GET /api/metrics`, the <AppLink to="/admin/ops">ops panel</AppLink>, the data maintenance panel |
| Testing | Vitest (unit, regression and integration), Playwright (end to end) |

## Runtime topology {#topology}

```mermaid
flowchart LR
  subgraph host[One server or a group of servers]
    N[Reverse proxy nginx]
    subgraph web[Web process]
      NEXT[next start]
    end
    subgraph wk[Worker process]
      TSX[tsx src/worker/index.ts]
    end
    MIG[One-off commands migrate / seed / backup]
  end
  PG[(PostgreSQL 16)]
  RD[(Redis 7)]
  S3[(S3-compatible object storage)]
  U[User browser] --> N
  N --> NEXT
  NEXT --> PG
  NEXT --> RD
  NEXT --> S3
  TSX --> PG
  TSX --> RD
  TSX --> S3
  MIG --> PG
  MIG --> S3
```

- **Web process**: `pnpm dev` (development) or `pnpm build` followed by `pnpm start` (production). It renders pages, handles all HTTP APIs and hosts the Payload admin panel.
- **Worker process**: `pnpm worker`. It consumes the six queues (concurrency 1 per queue by default) and runs a few in-process timers (outbox relay, review reminders, scheduled reports, the webhook timeout fallback, quota alerts, daily maintenance). **The worker is mandatory**: with only the web process running, uploaded jobs stay queued forever.
- **One-off commands**: `pnpm migrate` (schema), `pnpm seed:dev` (roles and the admin), the import commands, `pnpm backup` and `pnpm restore`, `pnpm loadtest` (load testing).
- **Infrastructure**: in development `docker compose up -d` starts PostgreSQL, Redis and RustFS while the application runs on the host; production uses `docker-compose.prod.yml`, where one image starts the three services `migrate`, `web` and `worker`. The application port binds to all interfaces by default; behind a reverse proxy set `WEB_BIND=127.0.0.1` to bind the loopback address only.
- **Multiple instances**: the web process can run in several instances; rate limiting, the login queue and the schedulers are coordinated in Redis. Without Redis the queues and schedulers stop and rate limiting falls back to per-process counting. The number of workers decides how many background jobs run in parallel.

Orchestration, reverse proxy, monitoring and backups in production are in [Production](/deploy/production).

## Repository layout {#repository}

```text
AutoBOM/
├─ apps/
│  ├─ web/                   # the application: pages, APIs, collections, worker
│  │  ├─ src/app/
│  │  │  ├─ (site)/          # website: home, product, solutions, deployment and support, online demo
│  │  │  ├─ (auth)/          # login, registration, password recovery
│  │  │  ├─ (workbench)/     # the 45 workbench pages (used after login)
│  │  │  ├─ (payload)/       # Payload admin (/admin) and the mount points of custom components
│  │  │  └─ api/             # the application's own APIs: public APIs for the pages and the /api/v1 open API
│  │  ├─ src/modules/<domain>/ # 14 business modules: collections/ configs, services/ domain logic, index.ts public entry
│  │  ├─ src/lib/            # platform layer: database, queues, storage, permissions, environment, i18n and more
│  │  ├─ src/i18n/           # dictionaries in six languages, translations of API errors
│  │  ├─ src/components/     # components shared across pages (admin/ holds the admin panel customizations)
│  │  ├─ src/worker/         # worker: import, matching, export, notifications and webhooks, quotas, maintenance
│  │  ├─ src/migrations/     # database migrations
│  │  ├─ scripts/            # command-line tools: import, seeding, migration, backup and restore, load test, regression
│  │  └─ tests/              # integration (Vitest) and end-to-end (Playwright); unit specs live next to the source
│  └─ docs/                  # this documentation site (Docusaurus); its build is served by the app at /docs
├─ packages/
│  ├─ core/                  # zero-dependency pure functions: matching strategy pipeline, confidence grading, substitute classification, benchmark comparison
│  └─ importers/             # framework-agnostic import pipeline (probe, parse, normalize, validate, summarize)
├─ integrations/
│  ├─ odoo/                  # Odoo plugin
│  └─ sdk/                   # official SDKs: Node and Python
├─ docs/releases/            # release notes and changelog of every version
├─ json/                     # rule library: classification, package, parameter operators, gear tables (no customer data)
├─ samples/                  # fictional sample data pack: material library, truth table, sample BOMs and manifest (generated from code, part of the repository)
├─ Dockerfile                # production image (shared by migrate, web and worker)
├─ docker-compose.yml        # infrastructure for development
├─ docker-compose.prod.yml   # production deployment
└─ .github/workflows/        # continuous integration, automated release, docs publishing, code scanning
```

The sample data pack (`samples/`) is fictional: every customer, manufacturer, part code and part number in it is made up. It is generated by the code in `apps/web/src/lib/samples/samplePack/` and ships with the repository and the production image; the live demo, the samples on the upload page and local trials all rely on it. The material library, truth table and customer list used for real business are not part of the repository: deployers import their own files with the import commands or the admin panel; the formats are in [Import file formats](/dev/import-formats).

## Layers and responsibilities {#layers}

| Layer | What goes here | What does not |
| --- | --- | --- |
| **Pages** (three route groups) and the admin panel's custom components | Fetching, display, entry-point control. When a page reads through the Local API it must pass `user` and turn `overrideAccess` off explicitly so that collection access control applies | Business rules, long computations |
| **API routes** `src/app/api` | Input validation, permission checks, shaping the response; kept thin | Business logic (call the matching module's service) |
| **Business modules** `src/modules/<domain>` | The domain's collection configs (fields, access control, hooks) and domain services; shared by pages, APIs, the admin panel and the worker | Anything tied to a request |
| **Platform layer** `src/lib` | Database, queues, object storage, environment variables, the permission catalog, internationalization, access policies | Business rules |
| **Worker** `src/worker` | Executing long-running jobs and writing their status back | HTTP request handling, business rules |
| **Shared packages** `packages` | Pure functions: the core matching algorithms and the import pipeline | Frameworks, the database, side effects |

Dependencies only point downwards: pages, routes, the worker and admin components depend on modules; modules depend on the platform layer and the shared packages; the platform layer depends on the shared packages; the shared packages depend on nothing in the app.

## The fourteen business modules {#modules}

The collections and the domain services of one business domain live in the same module directory, so changing one thing does not mean hunting across directories.

| Module | Responsibility in one sentence | Main pages |
| --- | --- | --- |
| `bom` | BOMs and rows, lifecycle (freeze, delivery, archive), version comparison and carry-over, conversion diff, comparing two uploaded files, compare records and decisions, merge and split, export templates and the export engine | BOM conversion, BOM detail, version comparison, conversion diff, compare records, merge BOMs, export templates |
| `solder` | Solder boards and soldering progress (Solder view): pick-and-place files, a BOM table, a board-outline DXF or an ibom export page are assembled into an interactive soldering aid, with progress kept per person | Solder view, board workbench |
| `conversion` | Import jobs and staging, the stored-file library, background data imports and rollback, import profiles, conversion profiles, delivery packages | Import job detail, import profiles, conversion profiles |
| `matching` | Matching runs and candidates, matching profiles, the row-by-row comparison of two rule versions (the computation behind pre-publish simulations), the golden benchmark | Matching runs |
| `rules` | Rule versions and their lifecycle, classification and package rules, regex operators, personal rules, customer truth tables, the records of pre-publish simulations and the simulation gate | Rules center, my regex rules, the rule groups in the admin panel (rule versions, simulation runs, simulation row diffs) |
| `review` | Review queue, row decisions, four-eyes approval, row comments, carry-over | Review queue, review workbench |
| `materials` | Material libraries (the system library and the accounts' private libraries), materials, parameters, aliases, the catalog scope used by matching, data governance, change requests | Material search, my material libraries, material detail, data governance |
| `customers` | Customers, customer codes and preferences, projects | Projects |
| `quotation` | Price lists, exchange rates, quotation terms, quotations, batch quoting and export; the processing fee and the DFM review ride along with pricing | Quotations |
| `processingFee` | Versions of the processing fee library (draft / active / archived), DFM checks, manual mapping of processing fee codes | Processing fees |
| `identity` | Accounts, roles, login hardening, two-factor authentication, single sign-on | Login, account security |
| `integrations` | Open API conversion, external connections, Odoo / Jira / Confluence connectors, automatic sync, telemetry | The integrations panel in the admin panel |
| `notify` | In-app notifications and the email exit (leaf module) | Notification center |
| `platform` | Audit, API keys and usage, job outbox, webhooks, data maintenance, scheduled reports, media, system settings (leaf module) | Ops panel, data maintenance panel and audit log in the admin panel |

Import directions between modules (always through the other module's public entry; the diagram leaves out the edges "every module except the two leaves imports `platform`"):

```mermaid
flowchart TB
  integrations --> conversion
  integrations --> bom
  integrations --> matching
  integrations --> notify
  conversion --> bom
  conversion --> identity
  conversion --> matching
  conversion --> quotation
  conversion --> review
  conversion --> rules
  rules --> matching
  bom --> matching
  review --> notify
  integrations --> materials
  conversion --> materials
  matching --> materials
  bom --> materials
  quotation --> materials
  materials --> notify
  customers
  solder
  notify
  platform
```

Three rules, enforced by the architecture guard test `src/lib/architecture.test.ts` (run by every `pnpm verify:fixtures` and by continuous integration, with no exemptions):

1. **The platform layer imports no business module**, and the shared packages import no framework or app code.
2. **Imports of another module go through its `index.ts` only** (client components in the browser go through `client.ts` only, and `client.ts` itself must not bring Node, the database or the importers package into the browser), never into its internals; if an export is missing, add it to the entry.
3. **Module entries form no cycle, and `payload.config` is loaded only when it is used**: the config imports the collections of every module, so importing the config at the top level of a module or a platform file creates an initialization cycle.

In terms of direction, `platform` and `notify` are the leaves; `conversion` sits in the middle and connects import, matching, rules, review and quotation; `integrations` sits on top and opens the conversion capability to external systems; `customers` and `solder` are used only by pages, routes and the worker (`solder` also by the demo board of seed:demo) and imported by no other business module; `materials` is close to a leaf — it imports only `notify` and `platform` — while offering two things to `matching`, `conversion`, `bom`, `quotation` and `integrations`: the query scope of the material catalog (one matching run searches exactly one library, see [Matching engine](/dev/matching-engine#flow)) and the library-scoped access control, so none of those modules assemble material queries on their own.

## End-to-end flows {#main-flow}

### The capability chain {#capability-chain}

```mermaid
flowchart LR
  F["Customer BOM workbook"] --> P["Parse and validate"]
  P --> M["Match"]
  R["Rule version and truth table"] -.-> P
  R -.-> M
  MAT["Material library"] -.-> M
  M --> RV["Manual review"]
  RV --> EX["Export and delivery"]
  EX --> QO["Cost and quotation"]
  RV --> INT["Sync with external systems"]
```

### The main BOM flow {#bom-flow}

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant A as API
  participant Q as Queue
  participant W as Worker
  participant D as Database

  U->>A: POST /api/bom/import (file and customer)
  A->>D: write stored-files, import-jobs (queued)
  A->>Q: bom-import (through the transactional outbox)
  A-->>U: importJobId, status: queued
  Q->>W: consume the job
  W->>D: clean up what the previous attempt left behind
  W->>W: parse, normalize, validate, summarize
  W->>D: write staging rows
  W->>D: write bom-files, bom-rows
  W->>D: create matching-runs, bound to a rule version
  loop every row
    W->>D: find candidates, write matching-candidates
  end
  W->>D: write row status back, carry over manual decisions
  W->>W: build the conversion result file
  W->>D: import-jobs (completed, finalStats)
  U->>A: GET /api/import-jobs/{id}
  A-->>U: completed
```

The upload API does three things: put the file into object storage, create an import job, enqueue it, and then return immediately. Parsing, matching and export all happen in the worker. Re-runs and re-parsing go through the same matching entry `runMatchingForBomFile`, so the two paths behave identically. The two conversion entries of the open API join the same pipeline: after the asynchronous API stores the JSON rows as a source file it creates the same kind of import job as a workbook upload, and everything after that (staging, matching, automatic export, review, notifications) is identical. Details are in [Import pipeline](/dev/import-pipeline), [Matching engine](/dev/matching-engine) and [Queues and workers](/dev/queues).

### How rules take part {#rules-flow}

Rules and truth tables are first imported as a draft version and published; versions then move through their lifecycle. Every matching run fixes the rule version before it starts, and the version a run references never changes once written, so a historical run can always be reproduced against the rules of its time. Before publishing, a draft can be simulated in the admin panel: the rows of the sample BOMs are matched once with the draft and once with the live version and compared row by row, and every simulation leaves a record (who, when, which BOMs, how many rows, how the match rate moved, which rows changed). The simulation only reads: it creates no matching run and writes no candidates. System settings can switch on a simulation gate: publishing is refused while there is no simulation that still counts, or when the match rate dropped more than allowed; someone who is sure can override with a reason, and the reason and the simulation it was based on are stored on the version and written to the audit log. The truth table is used per customer: when the reference designator matches a record, the record's expected material becomes a high-scoring candidate, and its category and package add or subtract points.

### Review and decisions {#review-flow}

After matching, the rows enter the review queue. The review workbench supports claiming, assignment, triage, row-by-row confirmation, manual binding, batch decisions, four-eyes approval and row comments; every decision carries who decided and when, and is audited. When matching is re-run, rows whose candidate sequence did not change carry over the previous round's manual decision. The customer preferences "strict manufacturer part number" and "substitutes need extra review" take effect here.

### Export, quotation and sync {#export-flow}

A reviewed BOM can be exported as the standard sheet, through a custom export template or as a delivery package; sheet names, column headers and values follow the export language (the interface language by default). Cost and quotation build on the back of this pipeline: price lists and exchange rates are imported in bulk, a quotation is generated from a BOM and can be repriced, and batch quoting and export are queue jobs. There are two kinds of entry points for external integration: external programs call the open API with an API key; or webhooks and connectors are configured so that events such as conversion completed, delivered and review approved are pushed to external systems, and after a conversion completes the result can be written back to Odoo automatically. Details are in [Open API gateway](/dev/open-api) and [Enterprise integrations](/dev/integrations).

## Principles that run through the whole system {#principles}

1. **A modular monolith whose boundaries are guarded by tests.** No microservices, but the dependency directions between modules are enforced by the guard test and the entries form no cycle.
2. **The traceability chain is never broken.** Original file, stored-file record, import job, staging records, formal records, rule version, matching run, candidates, manual decisions and audit log link up segment by segment; historical candidates and manual decisions are only ever appended to, never overwritten. See [Data model](/dev/data-model).
3. **Long work goes to a queue, and enqueuing shares the transaction with the business write.** "Business data written, job not enqueued" is solved by the transactional outbox; job IDs follow the particular piece of work; the worker cleans up the previous half-finished attempt before it executes.
4. **Rules are versioned and runs are bound to a version.** A published version is never modified in place; to change it, create a draft or a new version. Matching quality has a locked golden benchmark, and a regression fails immediately.
5. **Permissions are three layers (permission points, roles, data scope) defined in exactly one place.** The `admin` role always has every permission; the other roles are decided by their permission sets and customer scope; a Local API call that does not turn `overrideAccess` off explicitly is unauthenticated access. See [Permissions, access control and audit](/dev/access-control).
6. **Results are explainable.** Every candidate carries a one-sentence reason and a score breakdown; an unmatched row states why.
7. **API failures follow one contract.** Public errors return their message only; unexpected errors do not return the server-side original but a generic message and a tracking ID. See [Backend architecture](/dev/backend).
8. **Six languages, and new text is added in all of them.** The interface dictionary, admin labels, API errors and the help center all have guards that fail when something is missing. See [Internationalization](/dev/i18n).
9. **Tables the application ships travel with the code; business data is imported by the deployer.** Runtime code never reads the private data directories; the sample data used for demos and tests is a fictional sample data pack (`samples/`), and installing and testing work without the private data.
10. **Verification in layers.** Unit and regression (`pnpm verify:fixtures`, no database needed), then integration (real database and queues), then end to end (the app started in production mode); larger changes also get a reverse check: break one thing on purpose and confirm the matching guard reports it.

## Where to start reading {#where-to-start}

| If you want to | Read first | Then |
| --- | --- | --- |
| Run it | [Quick start](/quickstart) | [Configuration](/dev/configuration) |
| Follow one BOM through the system | The main BOM flow on this page | [Import pipeline](/dev/import-pipeline), [Matching engine](/dev/matching-engine) |
| Change a collection or add a field | [Data model](/dev/data-model) | The module's `collections/` and `src/migrations/` |
| Add an API | The error contract and API tiers in [Backend architecture](/dev/backend) | [API overview](/api/overview) |
| Add or change a page | [Frontend architecture](/dev/frontend) | The matching directory under `app/(workbench)/` |
| Add a background job | [Queues and workers](/dev/queues) | `src/worker/` and `lib/queue/` |
| Connect an external system | [Open API gateway](/dev/open-api), [Enterprise integrations](/dev/integrations) | `integrations/sdk` |
| Deploy and operate | [Production](/deploy/production), [Upgrade and backup](/deploy/upgrade) | [Observability](/dev/observability) |
| Contribute | [Development conventions and testing](/dev/conventions) | [Continuous integration](/contribute/ci) |

## Known boundaries {#limits}

The following is deliberately not done or not done yet; do not assume it exists when reading the code. The complete list of gaps and the plan are in [Status and roadmap](/dev/status-roadmap):

- Multi-level BOMs roll up cost only: the cost of a sub-assembly line is exactly the sum of the lines it expands to, with no assembly fee of its own; sub-BOM references are set row by row (the drop-downs on the detail page have a search: with nothing typed they list the rows on the current page and the customer's 200 most recent BOMs, with a keyword they search all rows of the BOM and all BOMs of the customer and list at most the first 50 matches); re-parsing creates a new BOM and carries the references on the rows over by worksheet and row number after checking them again, while carrying decisions over on a version upload does not carry the references.
- Claiming and assignment in review are started by people; there is no automatic assignment by load. Pages update by polling or by refreshing after submit; there is no live push.
- Permissions reach the collection level and a few individual fields; there is no general field-level permission.
- A material library belongs to a single account; there is no way for a team to share one private library, and the revision of a library is only a counter that keeps no per-revision materials (since v2.32.0, see [Status and roadmap › Known gaps](/dev/status-roadmap#gaps)).
- Notification emails and group-bot pushes are written in the account's "Notification language" and do not follow the interface language; an account without a notification language receives Chinese (see [Internationalization › Email](/dev/i18n#mail)).

## Related pages {#next}

- [Frontend architecture](/dev/frontend), [Backend architecture](/dev/backend), [Data model](/dev/data-model): the detailed pages of the three directions
- [Status and roadmap](/dev/status-roadmap): what is done, what is missing, what has to happen before launch
- [Import file formats](/dev/import-formats), [Import pipeline](/dev/import-pipeline)
- [Matching engine](/dev/matching-engine), [Queues and workers](/dev/queues)
- [Permissions, access control and audit](/dev/access-control), [Security](/dev/security)
- [Open API gateway](/dev/open-api), [Enterprise integrations](/dev/integrations)
- [Observability](/dev/observability), [Admin customization](/dev/admin)
