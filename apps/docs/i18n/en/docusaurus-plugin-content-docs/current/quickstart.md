---
title: Quickstart
description: Get AutoBOM running with Docker Compose in ten minutes and complete your first BOM conversion
sidebar_position: 1
---

import { AppLink } from '@site/src/components/AppLink';

This page takes you from zero to a running system and through one complete "upload → match → confirm → export" cycle. For detailed production configuration, see [Deployment and operations](/deploy/docker-compose).

## Prerequisites {#prerequisites}

- Docker and Docker Compose: to run the database, the cache and object storage
- Node.js 24.22.3 or newer (on 22.x it needs 22.23.5 or newer, on 26.x 26.13.1 or newer), and pnpm 10: to run the application (`pnpm` is installed automatically by corepack)
- A customer BOM (`.xlsx` or `.xlsm`) and a material library spreadsheet, both of your own (the rule library and a fictional sample data pack for demos and trials are part of the repository). Without files of your own, you can get the system running and walk the flow with the sample pack first; see [the next section](#demo)

## Starting the system {#docker}

The infrastructure runs in containers and the application runs on the host. Code changes take effect immediately, which is the most convenient setup for both daily use and development.

```bash
git clone https://github.com/liguiqi3/AutoBOM.git
cd AutoBOM
pnpm install
docker compose up -d                      # PostgreSQL, Redis and object storage (the bucket is created on first start)
cp apps/web/.env.example apps/web/.env    # The defaults match the services started above; PAYLOAD_SECRET must be changed
pnpm migrate                              # Creates the tables
pnpm seed:dev                             # Creates the initial administrator admin@autobom.local / AutoBOM@123456
pnpm dev                                  # The application, http://localhost:3000
pnpm worker                               # In a second terminal: processes the import, matching and export queues
```

| Address | Description |
| --- | --- |
| `http://localhost:3000` | Application home page |
| `http://localhost:3000/admin` | Payload admin panel |
| `http://localhost:3000/docs` | Documentation site (the documentation you are reading now) |
| `http://localhost:9001` | Object storage console (RustFS, account `autobom-dev` / `autobom-dev-secret`) |

The schema is created and upgraded by `pnpm migrate`. Leave `PAYLOAD_DB_PUSH` at `false` in `.env`. Even when set to `true`, the schema is only pushed from the collection configuration when the connection string points at a throwaway database whose name ends in `_push`; the local development database is never pushed to. See [Configuration](/dev/configuration#db-push).

You must also run the **worker**. Parsing, matching and export after an upload all run asynchronously in the queue, and without a worker the job stays in "Queued".

For machines without Docker (for example Windows), see [`apps/web/README.local-dev.md`](https://github.com/liguiqi3/AutoBOM/blob/main/apps/web/README.local-dev.md) in the repository. That setup uses portable PostgreSQL and Redis to create an isolated environment, and files are stored in a local directory.

To put the application in a container as well and run it the production way, see [Starting with Docker Compose](/deploy/docker-compose).

## Initial account {#first-account}

The steps above have already used the seed script to create the administrator **`admin@autobom.local` / `AutoBOM@123456`**. The account and password can be overridden with the environment variables `AUTOBOM_ADMIN_EMAIL` / `AUTOBOM_ADMIN_PASSWORD`. `pnpm seed:dev` can be run again: it fills in the built-in roles (and the customers, when the legacy client list `json/Client_Name_Lib.json` is in the repository; that list is not part of the public repository either), and for an administrator that already exists it only aligns the role to System Administrator and turns an account that was never activated into active. The password stays as it is (it changes only when the environment variable holds a new one), and an account that someone disabled is not re-enabled.

:::warning This is a public default password
It is meant for your own machine only. A deployment that faces the outside (`NODE_ENV=production`) refuses it: signing in with it is rejected, and it cannot be set as any account's password. Set your own `AUTOBOM_ADMIN_PASSWORD` in the environment before deploying; see [Production](/deploy/production#first-run). To change it on your own machine: after signing in, open the account under Organization → <AppLink to="/admin/collections/users">Users</AppLink> in the admin panel and change its password.
:::

## Just want to see it work: load the demo data {#demo}

Run one command after `pnpm migrate` and you get an environment that already has data. It reads the rule library (`json/`) and the **fictional sample data pack** (`samples/` in the repository root: a material library, truth tables and five sample BOMs — every customer, manufacturer and part number in them is made up), both part of the repository, so a fresh clone needs no other files:

```bash
pnpm seed:demo
```

It does the following, and every step can be run again:

- Creates a trial account, **`demo@autobom.local` / `Demo@123456`**: ordinary-user permissions only, and it sees nothing but the demo customers created below. The account and password can be changed with the environment variables `AUTOBOM_DEMO_EMAIL` / `AUTOBOM_DEMO_PASSWORD`; the password is read from the environment only and is never written to a file or the database;
- Creates the demo customers (the three fictional customers of the sample data pack), and the demo projects — one per preloaded sample BOM. A sample with `revisionOf` in the manifest is a later revision of another one and is filed under that revision's project (revision 4 of the control board goes under revision 3's project: a "ready-to-compare pair" only exists within one project);
- Imports the three rule files under `json/` and merges them into **one published version** (it does the "merge, then publish" step described in the next section for you);
- Imports the material library (837 parts) and the truth tables (40 rows) from the sample data pack;
- Imports and matches, for real, the four sample BOMs flagged in `samples/bom/samples.json`. The one flagged `reviewed` (revision 3 of the control board) has its matched rows confirmed for you, except rows whose top candidate is tied (see the measured numbers below); the other three (revision 4 of the control board, the power board and the AVL) are left in the [review queue](/user-guide/review-queue). The fifth sample, the multi-MPN IO board from Lakeshore Controls, is not preloaded: it is listed under the recommended samples on the upload page, picking it switches the customer to Lakeshore Controls, and importing it is left to you.

To use your own material library, truth tables and BOMs instead, point the environment variables `AUTOBOM_MATERIALS_FILE`, `AUTOBOM_TRUTH_FILE` and `AUTOBOM_SAMPLE_BOM_DIR` at them (your own data is business data: do not put it into `samples/`). A step whose file is missing is skipped, and the output says so.

Measured on 2026-12-17 on an empty database on a Windows development machine: from creating the database to the demo data being loaded, the three commands `pnpm migrate`, `pnpm seed:dev` and `pnpm seed:demo` took 80 seconds in total (49 + 7 + 24), of which `pnpm seed:demo` took 24 seconds (rule library 5 seconds, material library and truth tables under a second each, import and matching of the four BOMs 2 to 3 seconds each). Afterwards there are 4 sample BOMs with 364 rows: 334 matched automatically, and 30 without a match, left for manual handling. Of the matched rows, 84 rows of revision 3 of the control board are already confirmed; 3 more rows of it have a tied top candidate (two resistors with the same score that differ only in tolerance — the system does not choose for you) and wait in the review queue together with the 247 rows of the other three BOMs — including the 87 rows of revision 4 of the control board; when revision 4 is compared with revision 3, the decisions on unchanged rows carry over in one click. 36 rows carry two candidates, and in 17 of them both candidates have the same score (14 of them count as ties). The AVL has another 2 rows found through the device keyword in the description, flagged as low confidence.

:::warning The merged rule version is published
`seed:demo` merges the three rule files into one version and publishes it. It becomes the newest published version, and matching switches to it from then on. So it is meant for a database dedicated to a demo or a local trial; do not run it on a production database that has rule versions of its own.
:::

:::info The sample data is made up
The customers, manufacturers, part codes and part numbers in `samples/` are fictional; they exist only for demos and trials. For real use, import your own rules, material library and truth tables (see [Preparing data](#prepare-data)). To make your own files appear as samples on the upload page, see the "Sample files" paragraph in [Live demo](/deploy/production#demo).
:::

"Try a sample file" on the <AppLink to="/bom-import">BOM Conversion</AppLink> page lists the five sample BOMs from the sample data pack, ready to import; see [Upload a BOM](/user-guide/bom-import#samples). After the demo data is loaded, the "BOM compare" panel on the Overview has a ready-made pair of versions (revision 3 and revision 4 of the control board); one click shows them side by side, see [Comparing revisions](/user-guide/bom-detail#version-compare). To offer a live demo that anyone can sign in to, see [Live demo](/deploy/production#demo).

## Preparing data {#prepare-data}

The system needs three kinds of base data to work fully. The rule library and the fictional sample data pack are part of the repository; for real use, replace the material library and the truth tables with your own files. Which column names each kind of file accepts, which are required and when a file is rejected is in [Import file formats](/dev/import-formats).

```bash
# The paths below are resolved relative to apps/web (the scripts run in that directory)
# 1. Material library (required: candidates come from here)
pnpm import:materials:fast -- --file ../../<materials.xlsx>

# 2. Rules: classification, package and regex operators are in three separate files, and each file becomes one draft version after import
pnpm import:rules -- --file ../../json/base_class.json
pnpm import:rules -- --file ../../json/Package_All_Lib.json
pnpm import:rules -- --file ../../json/base_patterns.json

# 3. Truth tables (optional: lets reference designators confirmed in the past match directly)
pnpm import:truth -- --file "../../<truth.xlsx>"
```

These commands are equivalent to the upload panel on the Import Jobs page in the administration area, and they can be run repeatedly. The same file is identified by its content hash, and importing it again reuses the existing version, so no duplicate data is created.

:::info Rule versions take effect only after publishing
The import gives you three drafts, and each contains only one kind of rule. Open one of the drafts under <AppLink to="/admin/collections/rule-versions">Rule Versions</AppLink>, click "Merge other versions…" in the lifecycle bar, tick the other two drafts and click "Merge into a new draft"; the merged draft opens next — publish it. Only then does matching use it. Publishing requires all three kinds to be present: classification, package and operators. A single-file version cannot be published on its own. When the system has no published version at all, it automatically creates an initial version that contains only the built-in rules. So you can try the workflow first without importing rules, but there will be far fewer candidates.
:::

## First conversion {#first-conversion}

1. **Create a customer**: an administrator can add a customer directly from the customer bar above the <AppLink to="/admin/collections/truth-records">Customer Truth Tables</AppLink> list, or create one through `POST /api/customers`.
2. **Upload**: open <AppLink to="/bom-import">BOM Conversion</AppLink>, choose the customer and the file, and click "Upload & convert". The job enters the queue and finishes within a few seconds to a minute or two (depending on the number of rows). You can also pick one of the sample pack's samples under ["Try a sample file"](/user-guide/bom-import#samples).
3. **Confirm**: in the "Review worklist" on <AppLink to="/dashboard">Workbench Overview</AppLink>, click "Review", then confirm a candidate, reject or manually bind row by row. You can also handle them all in one click with "Confirm all top candidates".
4. **Export**: on the BOM detail page, click "Generate export". When it finishes, click "Download result". To hand the result to a customer, click "Generate delivery package": a three-sheet workbook recorded in the [delivery ledger](/user-guide/deliveries-reports).

For the details of each step, see [Upload a BOM](/user-guide/bom-import) and [BOM Detail and Manual Review](/user-guide/bom-detail). When several BOMs are waiting for review at once, work through them by priority and due date in the [review queue](/user-guide/review-queue).

## Next steps {#next}

- To adapt to the spreadsheet formats of different customers: see "Customer import profiles" in the [Rule Center](/user-guide/rules) and [conversion profiles](/user-guide/bom-import#conversion-profiles) on the upload page.
- To learn how matching is calculated and how to tune it: see the [Matching engine](/dev/matching-engine) and [matching profiles](/user-guide/matching-runs#matching-profiles).
- To call it from a program: see the [Open API usage specification](/api/open-api) — API keys, scopes, rate limits and idempotency, with the Python / Node SDKs.
- To connect Odoo, Jira, Confluence or your own MES / ERP: see [External system sync](/user-guide/integrations).
- To compute cost and issue quotations: see [Quotations](/user-guide/quotations).
- The inputs and outputs of every endpoint: see the [API reference](/api/overview).
- To understand how the system is put together, how far it has got and what comes next: see the [System architecture](/dev/architecture) and [Status and roadmap](/dev/status-roadmap).
