# AutoBOM

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node.js-24.22.3%2B-339933?logo=node.js&logoColor=white)](package.json)
[![Release](https://img.shields.io/github/v/release/liguiqi3/AutoBOM?label=release)](https://github.com/liguiqi3/AutoBOM/releases)

[简体中文](README.md) ｜ **English**

**Turn batches of customer BOMs into traceable, standardised material lists.** An open-source (Apache-2.0) BOM conversion and candidate-matching platform that you can host yourself: upload a customer BOM (Excel), standardise each row (category, parameters, package), recall candidate parts from the material library and score them, have an engineer confirm them at the review workbench, and export a colour-marked result that carries the manual confirmations.

Built for enterprises with many customers and frequent batches: every import, match and review is recorded, rules are versioned, candidates and manual confirmations are appended and never overwritten, and the whole thing can run inside your intranet with the data never leaving it.

![Workbench overview: the review worklist, recent imports and recent BOMs](docs/images/readme/overview-en.webp)

## Screenshots

| BOM conversion (the upload page, with bundled samples to pick from) | Review workbench (keyboard-first, row by row) |
| --- | --- |
| ![Upload page: pick a sample file and preview the parsing before uploading](docs/images/readme/upload-en.webp) | ![Review workbench: pending rows on the left, candidates and match evidence on the right](docs/images/readme/review-en.webp) |
| **BOM detail** | **Web site home page** |
| ![BOM detail: candidates, status and decision history for every row](docs/images/readme/bom-detail-en.webp) | ![Web site home page](docs/images/readme/home-en.webp) |
| **BOM version compare (side-by-side view, like a Git diff)** | **Conversion diff (the original BOM next to the converted materials, with a candidate panel for the current row)** |
| ![Version compare: the old revision on the left and the new one on the right, changed cells highlighted with the changed words marked inside, added and removed rows appearing on one side only](docs/images/readme/compare-en.webp) | ![Conversion diff: the original rows from the customer file on the left, the converted materials on the right, with a substituted-or-original-kept decision per row and the candidate panel of the current row at the bottom of the window](docs/images/readme/conversion-diff-en.webp) |
| **Compare record (a version compare with decisions made: a status bar above the table, the decision log at the bottom of the page)** | **Compare records (the "Compare records" list in the sidebar, filtered by kind and status)** |
| ![Compare record: once decisions are made on the version compare, a status bar appears above the table (in progress, decided / to decide, "Finalize") and the bottom of the page lists every decision with "Undo"](docs/images/readme/compare-record-en.webp) | ![Compare records: one row per record with its kind, status and the two revisions; "Open" returns to the compare page](docs/images/readme/compare-records-en.webp) |
| **Overview on a phone (window 390 wide: the sidebar moves into the menu button of the top bar, metric cards sit two per row)** | **Version compare on a phone (result view: pick the revisions at the top, six numbers below)** |
| <img src="docs/images/readme/phone-overview-en.webp" width="250" alt="Overview on a phone: the top bar keeps only the menu button, the page name, language, notifications and the account; below are the two-column metric cards and the BOM compare panel"> | <img src="docs/images/readme/phone-compare-en.webp" width="250" alt="Version compare on a phone: one select each for the baseline and the target revision, then the six numbers (unchanged, refdes moved, changed, added, removed, carry-over eligible)"> |

The screenshots show the fictional sample data pack that ships with the repository (BOMs from the customers ExampleWorks, Fernwood Instruments and Lakeshore Controls), taken on the interface of v2.23.0. The material names come from the material library in the sample data pack, and the descriptions in the Chinese sample BOMs are Chinese as well, so some of the data in the screenshots is in Chinese. The new revision in the version-compare screenshot (revision 4 of the control board) is part of the sample data pack as well: the demo data ships with this pair of versions. The two compare-record screenshots show the whole page of a version compare with decisions made, and the "Compare records" list. The version compare and the compare-record page were captured in a wider window (1920 wide in Chinese, 2200 in English): five or six columns on each side plus a column of action buttons do not fit a 1440 wide window without scrolling sideways. The last two show the Overview and the version compare at phone width (a 390 wide window), with the same data.

## Try it now

- **Online trial**: <https://autobom.cn>, trial account `demo@autobom.cn` with password `Demo-5d57faeea265` (the same as on the site's "Live demo" page, <https://autobom.cn/demo>): ordinary-user permissions only, and it only sees the demo customers' data. Everyone shares the same data, so nothing is guaranteed to stay. Once signed in, start with the "BOM compare" panel on the dashboard: the demo data has a ready-made pair of versions, and one click shows them side by side.
- **On your own machine** (a few minutes): get the system running as described in the quick start below, run `pnpm seed:dev` to create the initial administrator, and sign in. To see it with data right away, also run `pnpm seed:demo` (about 25 seconds; it loads the fictional sample data pack that ships with the repository, plus a trial account, by default `demo@autobom.local` / `Demo@123456`, which can be replaced with your own through environment variables). For real use, import your own rules, material library and truth tables; the documentation site's [quick start](https://liguiqi3.github.io/AutoBOM/quickstart) shows how.
- **Sample BOMs**: the repository ships a fictional sample data pack (`samples/`; every customer, manufacturer and part number in it is made up), so five sample BOMs are available out of the box under "Try a sample file" on the BOM conversion page, going through exactly the same import flow as a manual upload. To use your own files as samples instead, put them in a directory and point `AUTOBOM_SAMPLE_BOM_DIR` at it.

## What it does

| Stage | Description |
| --- | --- |
| BOM import | Upload customer BOMs with row-level parsing and validation; the original file and the parsed result are kept throughout. Preview the parsing before uploading; non-standard headers are handled with a visual import profile, and an import profile, a matching profile and an export template can be bound into a conversion profile and applied in one go |
| Standardisation and matching | Candidates are recalled from seven sources (truth tables, exact / alias / fuzzy part numbers, parameter signatures, preferred value steps, description keywords), then scored by package, classification rules and preferred manufacturers. Every candidate comes with a readable reason; a matching profile can be tried out and compared before it becomes the customer's default |
| Manual review | Matched BOMs enter the review queue: triage sets priority and due dates, claim or assign them to colleagues, overdue items are obvious at a glance. Confirm row by row or in bulk; confirmations are appended and never overwritten; access is granted by permission points and customer scope |
| Notifications and reminders | Five kinds of notification (job finished, review collaboration, four-eyes approval, overdue reminders, open API) land in the bell in the page header and link straight to the record. Assignment, overdue, comment mentions, approvals and API quota reminders also go out by email, and can be pushed to WeCom / DingTalk / Feishu. A background job reminds 24 hours before the deadline and daily after it, so nobody has to watch the queue |
| Review workbench | Work through one BOM row by row, entirely from the keyboard: ↑↓ to pick a row, number keys to confirm a candidate, letter keys to reject / park / ignore / reopen; it moves on to the next row automatically. Tick several rows to decide in bulk, and undo afterwards; write internal notes or questions for the customer under a row; exports carry a "manual confirmations" sheet |
| BOM comparison and lifecycle | Compare two versions of a BOM side by side (a Git-diff-style left/right view with changed cells highlighted and the changed words marked inside the cell, with Previous/Next and keyboard operation), row by row, or by material, and carry manual decisions over for unchanged rows in one click (or automatically at upload time); the conversion diff puts the original BOM next to the converted materials so each row is decided as substituted or original kept (the current row gets a candidate panel where number keys confirm the nth candidate); two Excel files can also be uploaded, validated and then compared, with the merged result exported once every difference is decided; the decisions made on the three compare pages are stored as compare records (they can be undone and are read-only once finalized; the sidebar has a "Compare records" list); marking as delivered, frozen or archived leaves a read-only status trail; splitting by row and merging several files never touch the original BOMs |
| Projects, delivery and reports | Group a customer's BOMs by project (model) and maintain customer preferences (preferred export template, review time limit, preferred manufacturers, four-eyes approval). Generate delivery packages and record them in the delivery ledger; operations, quality and reviewer performance reports, sent on schedule |
| Cost and quotation | Bulk-import price lists, price entries and exchange rates; generate quotations from a BOM (cost, mark-up, tax, margin and savings potential); batch quotations, Excel export and a customer PDF, a line-by-line comparison of two pricing runs after repricing, and cost rolled up level by level for multi-level BOMs |
| Material data governance | Missing-field lists, duplicate merging, category templates and manufacturer master data, approval of material change requests |
| Export | Generate the colour-marked result, traceable to the exact rule version and matching run; custom export templates are maintained in a visual designer |
| External systems | Sync results to Odoo / Jira / Confluence, automatically once conversion finishes, with retries on failure; your own systems subscribe to outbound webhooks (HMAC signed). The repository ships an Odoo 17 / 18 add-on that starts a conversion from the Odoo form |
| Open API | Call with API keys (scopes, rate limits, daily conversion quota, idempotency), with OpenAPI documentation and Python / Node SDKs |
| Rule management | Classification and regex rules are released with versions, so historical runs always point at the version they used; release gates, pre-release simulation, benchmarks and rule quality |
| Security | Two-factor authentication, enterprise single sign-on (OIDC), server-side sessions that can be revoked at any time; roles are made of permission points and data scope, so new roles need no code change |
| Operations | Health checks, Prometheus metrics, queue console, integration health dashboard, data maintenance console (storage reconciliation and retention cleanup) |
| Audit | Sign-in, import, matching, review and export all go to the audit log, searchable by time, operator and object, with field-by-field before/after comparison |

## Tech stack

Next.js 16 App Router · React 19 · Payload CMS 3.94 · PostgreSQL 16 · Redis/BullMQ (six queues) · S3-compatible object storage (RustFS bundled) · pnpm monorepo (`apps/web` + `apps/docs` + `packages/core` + `packages/importers`, with the Odoo add-on and two SDKs under `integrations/`)

## Quick start

```bash
pnpm install
docker compose up -d                       # PostgreSQL, Redis and object storage (the bucket is created on first start)
cp apps/web/.env.example apps/web/.env     # The defaults match the services above; PAYLOAD_SECRET must be changed
pnpm migrate                               # Creates the tables
pnpm seed:dev                              # Administrator admin@autobom.local / AutoBOM@123456, plus roles and customers
pnpm dev                                   # Web on :3000 (the Payload admin panel lives at /admin on the same origin)
pnpm worker                                # Queue consumer (a separate process: import, matching, export, quotation, notification and maintenance queues; without it, uploaded jobs stay queued forever)
```

Open <http://localhost:3000> and sign in with the initial account above. For first use, import the base data (rules, material library, truth tables). The rule library is part of the repository; use your own files for the material library and the truth tables, imported as described in the documentation site's [quick start](https://liguiqi3.github.io/AutoBOM/quickstart), which walks through the first job in ten commands. The initial account's password is the default password published in this documentation and is meant for your own machine only: a production deployment refuses to sign in with it, so set your own before deploying to the public Internet (see "Production" below).

After `pnpm migrate`, `pnpm seed:demo` creates the trial account `demo@autobom.local` / `Demo@123456`, loads the fictional sample data pack that ships with the repository (rules, 837 parts, 40 truth rows, four sample BOMs; about 25 seconds), and merges the three rule files under `json/` into one published version. To use your own files instead, change the locations with environment variables (see "Deployment and operations → Live demo"). Only run it on a database of your own for trying things out, or on one dedicated to a demo.

You need Node.js 24.22.3 or newer (22.x needs 22.23.5 or newer, 26.x needs 26.13.1 or newer, matching `engines` in `package.json`) and pnpm 10 (installed automatically by corepack). For a Windows machine without Docker see [apps/web/README.local-dev.md](apps/web/README.local-dev.md) (an isolated portable PostgreSQL setup).

**Production** uses `docker-compose.prod.yml` in the repository root: the application runs as a non-root user inside the image, and migrations, object storage and health checks are all wired up. Before the first initialisation, set `AUTOBOM_ADMIN_PASSWORD` in `.env.production` to a password of your own: a production deployment refuses the default password published in the documentation — it cannot be used to sign in, and it cannot be set as any account's password. While no email service is configured the sign-up entry is hidden, and while no SMS service is configured the sign-in page offers password sign-in only; both come back once the service is configured.

```bash
cp .env.production.example .env.production       # Fill in the passwords, PAYLOAD_SECRET and the public address
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

Full configuration, the reverse proxy, upgrades and backups are in the documentation site's [deployment and operations](https://liguiqi3.github.io/AutoBOM/deploy/docker-compose) pages. Environment variable templates: `apps/web/.env.example` (`DATABASE_URL`/`PAYLOAD_SECRET` are required and the app refuses to start without them; object storage falls back to a local directory when not configured).

> The documentation site (`liguiqi3.github.io/AutoBOM`) is published to GitHub Pages by the pipeline; until then, read the source files under `apps/docs/docs/` directly.

## Calling it from a program

There are three layers of API: the public API used by the pages, Payload's built-in REST, and the open API for programs (`/api/v1`). The open API is called with API keys and comes with scopes, per-minute rate limits, a daily conversion quota and idempotency keys, plus OpenAPI documentation (`GET /api/v1/openapi.json`) and two dependency-free SDKs:

- Python (3.8+, standard library only): copy `integrations/sdk/python/autobom/` into your project or add it to `PYTHONPATH`; no `pip install` needed
- Node.js / TypeScript (built-in `fetch` only): copy `integrations/sdk/node/index.ts` into your project; Node 22.6+ runs `.ts` directly

The endpoint list is in the documentation site's [API reference](https://liguiqi3.github.io/AutoBOM/api/overview); the calling rules (authentication, rate limits, idempotency, webhook signature verification) are in the [open API usage guide](https://liguiqi3.github.io/AutoBOM/api/open-api).

## Open source, and co-creation

AutoBOM is open source under [Apache-2.0](LICENSE): commercial use, modification and redistribution are all allowed, and you can deploy the whole thing inside your own intranet. Beyond the code, the roadmap is open too: the documentation site's [status and roadmap](https://liguiqi3.github.io/AutoBOM/dev/status-roadmap) page lists what is done, what is in progress and the known gaps, and each round of work ships as a release.

| What you want to do | Where to start |
| --- | --- |
| Report a bug or suggest a feature | [Issues](https://github.com/liguiqi3/AutoBOM/issues/new/choose) (templates are provided; a BOM sample with the customer details removed gets to the cause fastest) |
| Contribute code, matching rules or documentation | [CONTRIBUTING.md](CONTRIBUTING.md): workflow, commit conventions and the checks to run |
| Bring the conversion into your own PLM / ERP / MES | The open API, outbound webhooks and the Odoo add-on in this repository; connectors for other systems are welcome here too |
| Care about what comes next | The documentation site's [status and roadmap](https://liguiqi3.github.io/AutoBOM/dev/status-roadmap) page lists what is done, what is in progress and the known gaps; if you need a capability sooner, say so in Issues |
| Stuck deploying your own copy | The documentation site's [deployment and operations](https://liguiqi3.github.io/AutoBOM/deploy/docker-compose) pages and [FAQ](https://liguiqi3.github.io/AutoBOM/user-guide/faq) |
| Found a security vulnerability | Report it privately following the [security policy](SECURITY.md) |

The project's documentation and commit messages are written in Chinese (type prefixes stay in English); the English documentation site and the English help centre are translations for users of the English interface.

## Continuous integration and releases

Pushes to `main` and pull requests run the complete check suite on GitHub Actions: types, lint, importer regression and architecture guards, documentation site and application builds, integration tests on a freshly migrated empty database, end-to-end tests in production mode against a real object store, add-on installation and interop on official Odoo images, and the production image build with a smoke test; pushes to feature branches only run quality and test, and pushes that only change docs do not trigger it. After a merge to `main`, [semantic-release](https://semantic-release.gitbook.io/) derives the version from the commit messages, updates the [changelog](docs/releases/CHANGELOG.md) and publishes a GitHub Release.

Commit messages follow Conventional Commits (`feat:`, `fix:`, `docs:`, with the type prefix in English and the subject and body in Chinese); see [commit conventions and automatic releases](https://liguiqi3.github.io/AutoBOM/contribute/commits-releases) and [continuous integration](https://liguiqi3.github.io/AutoBOM/contribute/ci).

## Common commands

```bash
pnpm typecheck && pnpm lint                    # Delivery baseline
pnpm --dir apps/web verify:fixtures            # Unit tests, importer regression and architecture guards that need no database
pnpm --dir apps/web test:int                   # Integration tests (unit tests included; needs database, Redis and object storage)
pnpm test:e2e                                  # End-to-end (starts the app in development mode by itself, and the Worker must be started separately; with PLAYWRIGHT_NO_WEBSERVER=1 it targets an app that is already running)
pnpm docs                                      # Documentation site preview on :3001
# Data import (CLI, equivalent to the data import panel above the Import Jobs list in the admin area: /admin/collections/import-jobs)
# The rule library is part of the repository; use your own files for the material library and the truth tables (formats: the documentation site's quick start)
pnpm import:rules -- --file ../../json/base_class.json
pnpm import:rules -- --file ../../json/Package_All_Lib.json
pnpm import:rules -- --file ../../json/base_patterns.json
pnpm import:materials:fast -- --file <materials.xlsx>
pnpm import:truth -- --file <truth.xlsx>
pnpm import:bom -- --file <bom.xlsx> --customer <customer ID>      # Import one BOM (through the queue; needs the Worker)
pnpm demo:bom -- --file <bom.xlsx> --customer <customer code>      # Run the whole chain directly (no Redis needed)
pnpm fixture:batch                                                 # Batch regression over the historical samples (the maintainer's private samples; list in test_bom/fixture-batch.json)
pnpm --dir apps/web samples:build                                  # Regenerate the fictional sample data pack (after changing the generator; see samples/README.md)
```

## Documentation

| Document | Contents |
| --- | --- |
| [Documentation site](https://liguiqi3.github.io/AutoBOM/) | User guide, API reference and open API usage guide, architecture and data model, deployment and operations, contributing (sources in `apps/docs/docs/`, English in `apps/docs/i18n/en/`) |
| [docs/文档规范.md](docs/文档规范.md) | Documentation standard: language, where each kind of document lives, how to write, terminology and the checks before hand-off |
| [docs/releases/](docs/releases) | Chinese release notes, one per version (the latest release is [v2.24.0](docs/releases/2026-12-19-v2.24.0.md) (published on 2026-12-19: the top-right corner of the header on the public site and the login page uses the same set of controls as the workbench, the header language switcher becomes a custom drop-down list, the theme becomes a three-way choice of light, auto (follow the system) or dark, and the radii and borders of the public site follow the workbench design tokens); the version before is [v2.23.1](docs/releases/2026-12-19-v2.23.1.md) (published on 2026-12-19, a patch: the lockfile now lists the importers package's dependency on the core package, without which a fresh clone could not install dependencies — v2.23.0 therefore never went live); the version before is [v2.23.0](docs/releases/2026-12-19-v2.23.0.md) (published on 2026-12-19: material codes become AB codes — converted on import by one rule, existing libraries are converted by one migration, and the original code stays in an internal field — the internal columns of exported Excel files are hidden by default, and the protocol layer of enterprise single sign-on is hardened; the same release fixes the native select's option list being hard to read in dark mode); the version before is [v2.22.1](docs/releases/2026-12-19-v2.22.1.md) (published the same day, a patch: the compare page no longer shows the "Placement layer" bar on BOMs whose rows carry no layer — found while re-shooting the screenshots after v2.22.0); the version before is [v2.22.0](docs/releases/2026-12-18-v2.22.0.md) (published on 2026-12-18, placement layers: the BOM detail page filters, groups and exports by PCB placement layer, the compare page filters by layer, export templates gain two data sources and the open API returns rows by layer — layer numbers are derived from the row's layer text when read and are not stored; the same release fixes the export job reading only the first 2000 rows and candidates, and multi-field sorts written as a string having no effect in the Local API); the version before is [v2.21.0](docs/releases/2026-12-18-v2.21.0.md) (published the same day, whose main update is the open API for the comparison together with sub-BOM references being carried over with the carried decisions (the version compare, carry-over, compare records and row-by-row decisions can be called through /api/v1, with both SDKs following; when automatic carry-over is ticked at upload, or decisions are carried over on the compare page, in a batch or row by row with "Keep original", a sub-BOM referenced by a carried baseline row is brought over to the same row of the target as well)); the version before it, [v2.20.1](docs/releases/2026-12-18-v2.20.1.md) (published on 2026-12-18, a fix for the action buttons of the compare tables, which were clipped by the cell width limit: after the version compare gained the "Keep original" and "Confirm change" buttons on every row, the "Review this row" button at the end was invisible in the English interface); the version before that, [v2.20.0](docs/releases/2026-12-18-v2.20.0.md), published on 2026-12-18, whose main update is saving comparison results with a decision on each difference (the decisions made on the three compare pages are stored as compare records that can be undone and finalized, with a "Compare records" list in the sidebar), a desensitisation review after the repository was made public (the public history was regenerated with strengthened rules, and a secrets check now runs before every commit and in continuous integration), and a fix for overly wide tables on the documentation site; the version before that, [v2.19.1](docs/releases/2026-12-17-v2.19.1.md) (published on 2026-12-17, whose main update is two fixes found at phone width (a page name too long for the top bar now ends with an ellipsis instead of being cut off; the two revision selects on the compare page get a short placeholder, with the full instruction in a line under the form)); the version before that, [v2.19.0](docs/releases/2026-12-17-v2.19.0.md) (published on 2026-12-17, whose main update is adaptation to phones (the sidebar collapses to a rail of icons on wide screens and becomes a drawer at 1200px and below; the top bar and the main pages at phone width), entry points for the BOM comparison (the sidebar, a panel on the Overview and the start panel of the compare page) with a demo case (revision 4 of the control board), and two new sections on the website (BOM compare and the open API)); before that, [v2.18.0](docs/releases/2026-12-16-v2.18.0.md) (published on 2026-12-16, which takes the Git-diff-style BOM comparison a step further (the words that changed are marked inside a changed cell; the three compare pages get a current row, Previous/Next and keyboard operation; the current row of the conversion diff gets a candidate panel where number keys confirm the nth candidate) and finishes sizing form controls to their content across the workbench); before that, [v2.17.0](docs/releases/2026-12-16-v2.17.0.md) (published on 2026-12-16, whose main update is a Git-diff-style BOM comparison (the original BOM and the converted materials side by side with changed cells highlighted, a keep-or-substitute decision per row; two uploaded Excel files are validated and then compared, and the merged result is exported once every difference is decided; the version compare gains a default side-by-side view), plus form controls sized to their content and a brand mark and browser tab icon redrawn as a single SVG); before that, [v2.16.0](docs/releases/2026-12-16-v2.16.0.md) (published on 2026-12-16, in which the BOM version compare gains a "By material" view (usage, refdes and swaps per material across the two revisions) and an Excel export of the comparison); before that, [v2.15.0](docs/releases/2026-12-15-v2.15.0.md) (published on 2026-12-15, which adds automated deployment after a release (triggered by a GitHub Release: the image is built, then a deploy key that can do nothing but deploy backs up, switches and health-checks the server, rolling back if anything fails)); before that, [v2.14.1](docs/releases/2026-12-15-v2.14.1.md) (published on 2026-12-15, in which backslashes in the sample manifest are read as slashes on Linux too (only a manifest written with backslashes on Windows is affected; the sample data pack shipped with the repository is not), and the backtracking check run before a regex rule is saved no longer misjudges on a busy machine (the threshold for rejecting a rule is unchanged)); before that, [v2.14.0](docs/releases/2026-12-15-v2.14.0.md) (published on 2026-12-15, in which the truth-table import reads an expected-material column (a row whose expected material cannot be resolved goes to staging with the reason) and expected materials are only used to check results by default (the truth expected material score in a matching profile now defaults to 0 instead of 96)); before that, [v2.13.0](docs/releases/2026-12-14-v2.13.0.md) (published on 2026-12-14, in which voltage ratings are compared by canonical form (`VDC` and `VRRM` are one parameter, AC is a separate quantity), capacitance and inductance units are read regardless of letter case, and the dielectric vocabulary in the rule library no longer has single letters); before that, [v2.12.0](docs/releases/2026-12-14-v2.12.0.md) (published on 2026-12-14, in which the tables on the custom admin pages get resizable columns too and the missing cell styles of 19 tables are added); earlier, [v2.11.0](docs/releases/2026-12-14-v2.11.0.md) (published on 2026-12-14, in which the detail pages and the rest of the workbench get resizable columns too (columns collapsed on a narrow screen no longer stop the whole table)); earlier still, [v2.10.0](docs/releases/2026-12-13-v2.10.0.md) (published on 2026-12-13, in which the two drop-downs of the sub-BOM section can search rows and sub-BOMs by keyword (rows outside the current page and sub-BOMs outside the 200 most recent can now be found)); before that, [v2.9.0](docs/releases/2026-12-13-v2.9.0.md) (published on 2026-12-13, in which re-parsing carries the sub-BOM references on the rows over to the new BOM (the new BOM created by re-parsing no longer loses the references on its rows)); earlier still, [v2.8.0](docs/releases/2026-12-13-v2.8.0.md) (published on 2026-12-13, in which checks on sub-BOM references also queue on the admin panel and Payload REST (a cycle of mutual references is stopped at the save), and the cost of deep references has been measured); earlier still, [v2.7.0](docs/releases/2026-12-13-v2.7.0.md) (published on 2026-12-13, with two small items of closing work before launch: the messages of BOM status transitions and freezing are available in six languages, and the fourth sample is registered with its customer); before that, [v2.6.0](docs/releases/2026-12-13-v2.6.0.md) (published on 2026-12-13, which completes group 3 of the features planned before launch, the extension of cost and quotation: the customer version of a quotation can be exported as PDF, every pricing run is recorded so that two runs can be compared row by row, and a BOM row can reference a sub-BOM whose costs roll up level by level); earlier still, [v2.5.0](docs/releases/2026-12-12-v2.5.0.md) (notifications are written in the language of each recipient: an account can choose a notification language, and email is written in the language of the person who receives it), and before that [v2.4.1](docs/releases/2026-12-12-v2.4.1.md) (the sample data pack records the dielectric of its capacitors, and the simulation built into the sample pack generator follows the current matching rules), [v2.4.0](docs/releases/2026-12-12-v2.4.0.md) (the four matching changes: the order of classification rules, tighter fuzzy part-number matching, the bar for parameter matching, and the package operators in the rules) and [v2.3.0](docs/releases/2026-12-12-v2.3.0.md) (which closes the loose ends of the first group of features) were all published on 2026-12-12, and [v2.2.0](docs/releases/2026-12-11-v2.2.0.md) (change requests recording the values from before the change) and [v2.1.0](docs/releases/2026-12-11-v2.1.0.md) (which merged the eleven rounds of work that followed v2.0.0) were both published on 2026-12-11; the one before those, [v2.0.0](docs/releases/2026-12-08-v2.0.0.md), merged the eleven milestones v1.0.1 – v2.8.0, whose [overview of what was new](docs/releases/OVERVIEW-v1.0.1-v2.8.0.md) is here; the one before it, [v1.0.0](docs/releases/2026-12-06-v1.0.0.md), merged v0.33.0 – v0.44.0) and the [changelog](docs/releases/CHANGELOG.md) |
| [docs/adr/](docs/adr) | Architecture decision records |

The acceptance checklist, the product requirements, the old-versus-new comparison figures, the legacy data migration runbook and the deployment plan are the maintainer's internal documents and are not included in the public repository; for product direction and architecture the documentation site is authoritative.

## Where the code lives

| Platform | Address | Notes |
| --- | --- | --- |
| GitHub | <https://github.com/liguiqi3/AutoBOM> | The main repository: issues, pull requests and releases happen here |
| Gitee / GitLab | Announced here once a mirror exists | For faster access or intranet mirroring only; nothing syncs back to the main branch |

Using and modifying a mirror is fine; to get a contribution merged, open a pull request on GitHub. See [working with GitLab and Gitee](https://liguiqi3.github.io/AutoBOM/contribute/gitlab-gitee).

## Working conventions

See [AGENTS.md](AGENTS.md): imports are idempotent, staging comes first, rules are versioned and the audit log cannot be tampered with. Comments, documentation and pull requests aimed at contributors are written in Chinese. By taking part you agree to follow the [code of conduct](CODE_OF_CONDUCT.md).

## Licence

This project is licensed under the [Apache License 2.0](LICENSE) (copyright 2026 Li Guiqi and the AutoBOM contributors).

- Commercial use, modification, distribution and the patent grant are all allowed; keep the copyright and attribution notices in LICENSE and NOTICE
- Modified files must be marked prominently; derivative distributions must include a copy of the licence
- Part of the early template code in this repository comes from Wanderson M. Pimenta's MIT-licensed project; attribution is in [NOTICE](NOTICE)
- Contributing means accepting the Apache-2.0 terms (licence §5)
