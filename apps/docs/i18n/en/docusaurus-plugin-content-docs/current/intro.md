---
slug: /
title: AutoBOM Documentation
description: An auditable, collaborative system for BOM standardization and candidate-material matching — user manual, developer docs, API reference, deployment and collaboration guides
---

import Link from '@docusaurus/Link';

AutoBOM is a ready-to-run **BOM conversion platform**: you upload a customer's BOM spreadsheet, the system automatically recognizes the headers, parses the parameters and finds candidate materials in the material library, each with a score and the basis for it, and engineers confirm row by row before exporting a standardized bill of materials. Every step leaves a record, so the whole process can be traced and replayed.

It is open source under the [Apache-2.0](https://github.com/liguiqi3/AutoBOM/blob/main/LICENSE) license and can be self-hosted, so your data never leaves your company's boundary.

## What problem does it solve {#why}

When manufacturers standardize BOMs for different customers, they usually rely on people matching each part number in the customer's spreadsheet against their own material codes by hand. Customer formats differ from one another, parameters are written in countless different ways, and rules are scattered across personal experience. Once the work is done, it is hard to explain "why this material was chosen for this row".

AutoBOM splits this pipeline into four inspectable steps and leaves a record at each one:

| Step | What it does | What it leaves behind |
| --- | --- | --- |
| Upload | Accepts `.xlsx` / `.xlsm` and recognizes the headers by the customer import profile | The raw file and its content hash |
| Parse | Splits reference designators, normalizes customer part numbers and extracts parameters such as resistance, capacitance and inductance | Staging rows and the standardized formal records |
| Match | Recalls candidates through several routes: PN, alias, parameter, package, rule and truth table | The matching run, candidates, scores and their basis |
| Confirm | Engineers confirm, reject or manually bind row by row, and export the results | Append-only manual review records and the audit log |

## Key capabilities {#capabilities}

From upload to delivery, and on to the systems around it:

- **Smart parsing**: header and merged-cell recognition, reference designator splitting, and customer PN normalization. Parameters are extracted from the description and parameter text; the parse result can be previewed live before upload, and import profiles, matching profiles and export templates combine into a "conversion profile" applied in one click.
- **Multi-route candidate matching**: candidates are recalled through several routes and ranked by score, and each candidate comes with the reason why it was chosen; matching profiles can be tried out and compared.
- **Manual review workbench**: confirm, reject, hold or ignore row by row, with bulk confirmation of the top candidate and a search panel for manual binding; a review queue with claiming, assigning and triage; a keyboard-driven workbench with row comments and questions.
- **Version compare and carry-over**: two versions of a BOM are compared row by row, and the decisions of the unchanged rows are carried over to the new version in one click (or automatically at upload); the decisions made on a comparison are stored as a compare record that can be undone and finalized.
- **Rule Center**: classification rules, package rules and regex operators are managed by version. Drafts can be edited, published versions are locked, and a publication gate applies; a draft can be simulated on real BOMs before publishing, and the effectiveness of every rule is measured afterwards.
- **Customer truth tables**: store the confirmed "reference designator → category → package" results from the past, so the same kind of reference designator is matched directly next time.
- **Personal regex rules**: each user can maintain their own operators and specify which customers they apply to, with a live preview and backtracking protection.
- **Material data governance**: completeness scores and missing fields, duplicate detection and merging, category templates and manufacturer master data, change requests with an approval.
- **Projects, delivery and reports**: BOMs grouped by project (model), per-customer preferences (export template, review SLA, four-eyes approval); delivery packages recorded in a delivery ledger; operations, quality and reviewer reports that can be sent on a schedule.
- **Cost and quotations**: batch import of price lists and exchange rates, quotations generated from a BOM (cost, price and cost-down suggestions), with batch pricing and repricing; every pricing run is recorded, so after repricing two runs can be compared line by line, and the customer PDF or the differences can be exported; for multi-level BOMs (rows referencing a sub-BOM) the cost is rolled up level by level.
- **Open API and enterprise integrations**: API-key authenticated open API (with an OpenAPI document and Python / Node SDKs), outbound webhooks (HMAC signed), an Odoo addon and Jira / Confluence connectors, with an automatic sync once conversion finishes.
- **Roles, customer scope and audit**: permission points on roles and roles on accounts, data narrowed by customer; every key operation goes into the audit log; two-factor authentication, single sign-on and revocable sessions.
- **Operable**: health checks, Prometheus metrics, queue and job monitoring, an integration health dashboard and a data maintenance desk (storage reconciliation and retention cleanup).
- **Multiple languages and themes**: six languages across the workbench, admin panel (linked), public website, help center user guide, API errors and exported files; light and dark themes.

## Glossary {#glossary}

| Term | Meaning |
| --- | --- |
| **BOM** | Bill of Materials. Here it refers to the Excel spreadsheet provided by the customer |
| **Reference designator (RefDes)** | The number of a component on the circuit board, such as `R101` or `C204`. It may appear in groups, such as `C102,C105` |
| **Customer PN** | The part number column in the customer's spreadsheet. The way it is written varies by customer |
| **Manufacturer PN** | The official part number of the manufacturer, such as `RC0603FR-0710KL` |
| **Candidate** | A possible matching material that the system found for a row, ranked by score |
| **Matching run** | The record of one complete matching pass over a BOM. It references the exact rule version |
| **Rule version** | A snapshot of the classification rules, package rules and regex operators. It has three states: draft, published and archived |
| **Truth table** | The "reference designator → category / package" mapping that the customer has confirmed in the past |
| **Staging rows / formal records** | Parse results are first written to a staging table and validated. Only after they pass do they become formal BOM rows |
| **Import job** | The execution record of one upload or background data import, including its status, statistics and error details |

## Roles {#roles}

| Role | What they can do |
| --- | --- |
| **System Administrator** | Everything: publish rule versions, manage users and roles, and view the data of all customers |
| **Material Engineer** | Maintain the material library and rules, handle import jobs, and maintain regex rules on behalf of others |
| **User** | Upload BOMs, confirm candidates and export results within their authorized customer scope |
| **Read-only Auditor** | View jobs, matching runs and audit logs. They cannot change any data |

## Start here {#start}

<div className="home-cards">

<Link to="/quickstart"><b>Quickstart</b><p>Get AutoBOM running locally or on your intranet within a few minutes and complete your first BOM conversion.</p></Link>

<Link to="/user-guide/overview"><b>User manual</b><p>Page-by-page instructions on how to use it: uploading, review, the Rule Center, projects and delivery, quotations, external system sync and administration.</p></Link>

<Link to="/dev/architecture"><b>Developer docs</b><p>System architecture, frontend architecture, backend architecture, data model, import file formats, import pipeline, matching engine, queues, permissions and audit, the open API gateway, observability and security design.</p></Link>

<Link to="/api/overview"><b>API reference</b><p>API layers, authentication, the error format and a list of every endpoint; the usage specification of the open API (scopes, rate limits, idempotency, webhook signatures).</p></Link>

<Link to="/deploy/docker-compose"><b>Deployment and operations</b><p>Starting with Docker Compose, production configuration, upgrades and backups.</p></Link>

<Link to="/contribute/github-flow"><b>Contributing</b><p>The collaboration workflow based on GitHub / GitLab / Gitee, commit conventions and the release process.</p></Link>

</div>

To evaluate how far the project has got, what is still missing and what has to happen before launch: see [Status and roadmap](/dev/status-roadmap). For release cadence, released versions and future plans (including the Android app and Windows desktop client plans), see the "Release plan" page (`/devplan`) on the public site.
