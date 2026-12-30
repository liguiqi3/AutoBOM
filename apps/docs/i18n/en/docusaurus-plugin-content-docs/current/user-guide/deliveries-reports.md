---
title: Reports and the delivery ledger
description: How to read the five tabs of the reports page (operations, quality and suggestions, reviewer performance, delivery ledger and scheduled reports, truth-table check), how delivery packages are generated and downloaded, and how scheduled reports are configured and run by hand
sidebar_position: 5.9
---

import { AppLink } from '@site/src/components/AppLink';

The <AppLink to="/reports">Reports and delivery ledger</AppLink> page answers two questions: how the recent conversions went, and which BOMs were delivered and where their packages are. It needs the "BOM: view" permission point; the data only covers your own customer scope, and an account without any customer sees nothing but zeros.

The time window at the top of the page offers the last 7 / 30 / 90 / 365 days (30 by default) and applies to the first four tabs; the "Truth-table check" tab checks the latest match of each BOM by customer and ignores the time window. The four number cards summarise the window: BOMs converted and delivered, the overall match rate, the average review cycle with the on-time rate, and the number of delivery packages.

The reports page follows the interface language: its tabs, column heads and buttons switch with it, and the English names on this page are the ones shown in the English interface.

## Operations {#operations}

A day-by-day table of conversions and match rates (dates grouped by UTC, a BOM counted on the day it was created): BOMs, total rows, matched and confirmed rows, and the match rate for each day. The average review cycle is the average number of hours from upload to the completion of review. The SLA on-time rate is the share of BOMs with a due time that finished review in time (the due time comes from the customer's [review SLA](/user-guide/projects#preferences) or the system default); it is empty when no BOM in the window had a due time.

## Quality and suggestions {#quality}

- **Confidence breakdown and manual override rate**: how many rows are high, medium and low confidence; the manual override rate is manually overridden rows ÷ reviewed rows (an override is a manual bind to another material or a rejection of the whole row). A high rate points to a systematic bias in the rules or the material library.
- **Unmatched reasons** (since v2.36.0): counted from the current diagnostics of the BOM rows pending review in the window (rows without candidates), so re-running the same BOM does not count it twice; cumulative figures from historical matching runs are on the [matching run](/user-guide/matching-runs) detail. Rows are grouped by reason: no identifiable fields, part number not in the library, key parameters insufficient, filtered by lifecycle policy, below the minimum score, the corresponding strategy is off, and no match found.
- **Top unmatched items to add to the library (Top 15)**: the part numbers or characteristics that most often went unmatched inside the window, with a sample description, package, number of occurrences, number of BOMs involved and the main unmatched reason; "Search materials" takes you straight to material search for that part number or description prefix. Working down this table is the most effective way to improve matching: import the materials or extend the truth table, then "re-run matching" on the affected BOMs in the workbench.
- **Daily matching quality trend** (since v2.40.0): day by day (BOM creation day, UTC): BOMs, rows, matched / confirmed rows, needs review rows, manual overrides (manual bind + reject) and the match rate, to see whether matching quality is improving or degrading.
- **CSV export** (since v2.40.0): the trend and the restocking suggestions each have an export button ("Export quality trend CSV" / "Export restocking suggestions CSV") that downloads the same data as the page, with headers in the UI language; the API is `GET /api/reports/quality-export?kind=trend|replenishment&windowDays=…`.

## Reviewer performance {#reviewers}

For each reviewer: rows reviewed in total, how many were confirmed, manually bound and rejected, and how many of those decisions were later overturned, with the overturn rate. "Overturned later" only counts the **latest** decision of each row: when somebody (or the same person later) picked another candidate, bound another material or rejected the row, the earlier decision counts as overturned.

## Truth-table check {#truth-check}

This tab checks matching results against the [customer truth tables](/user-guide/rules#truth): when a truth record hits a row's refdes, does the row's top candidate agree with what the truth record says? One customer is checked at a time; each BOM (archived ones excluded) uses its latest completed match run, checked against the truth table as it is now. Agreeing rows are not listed; three kinds of mismatch are:

| Kind | When a row counts |
| --- | --- |
| Category conflict | The truth record gives a category and the top candidate's material category does not agree with it |
| No candidate | The truth record gives a category and the row has no candidate |
| Top pick is not the expected material | The truth record binds an expected material and the top candidate is not it |

The numbers above the table are: how many BOMs were checked, how many rows agree, how many rows of each mismatch kind, and how many rows cannot be checked (the top candidate's material has no category in the library, so there is nothing to compare; these do not count as agreeing). Rows whose truth record has neither a category nor an expected material take no part in the check and are reported separately in the note. Click any of the numbers to see that kind only; the filter form switches the customer, a single BOM or a kind.

Each row lists the BOM, row number, refdes, description, what the truth table says (category or expected material) and the top candidate (material code, category, source, score). "Open in BOM" opens the BOM detail page at that row and highlights it: rows with candidates open on the Candidates tab, rows without one stay on the Raw rows tab.

What is checked is the candidates left by the moment of matching: after the truth table or the material library changes, re-run matching on the BOM for the change to show here. At most the 100 most recently matched BOMs are checked at a time, and the page says so; for a customer with more than 1,000 truth records only the first 1,000 are checked (the same cap as in matching). Whether categories agree is decided by containment; the expected parameters stored in a truth record (resistance, capacitance and so on) take no part.

## Delivery ledger {#ledger}

Every delivery package that was generated is one row: delivery number, customer, status (generated / delivered), recipient, delivery time and the package file. "Download package" fetches the file itself (its "Match quality report" sheet carries the summary of the package: rule version, total rows, match rate, confidence grades).

Delivery records are visible to accounts with the "BOM: view" permission point whose scope covers the customer; the download checks the permission by file type.

## Generating a delivery package {#create}

Delivery packages are generated on the BOM detail page: click "Generate delivery package" in the toolbar (needs the "BOM: export" permission point). The result is one Excel workbook with three sheets:

| Sheet | Content |
| --- | --- |
| Delivery result | The delivered material, confidence grade, manual decision and review remarks of every row |
| Match quality report | Rule version, total rows, match rate, confidence grades, each unmatched reason |
| Unmatched items to add to the library | The rows without a standard material yet, for the other side to add to the library or handle by hand |

- Which export template: the one selected in the export template dropdown of the page; when none is selected it is resolved as "the customer's preferred template → the customer's default enabled template → the global default enabled template → the traditional 30 columns" (customer preferences are kept on the [Projects page](/user-guide/projects#preferences)). The filename, sheet names, headers and status labels of the package follow the interface language at generation time.
- **The four-eyes gate**: when the customer has "second-person approval required" on and this BOM has not passed the approval, generating a delivery package is refused — a delivery package cannot get around the approval.
- The delivery record is in status "generated" after creation. "Mark as delivered" in the lifecycle bar of the BOM detail page (needs the "BOM: lifecycle & freeze" permission point) marks the BOM as delivered, see [BOM detail · Lifecycle](/user-guide/bom-detail#lifecycle-merge-split). Through the API a record can be marked "delivered" in the same call, see [Delivery and report APIs](/api/deliveries-reports).
- The file is written to object storage and registered in the file library; generating writes an audit entry (`create_delivery_package`) and emits the outbound event `delivery.created` (systems subscribed through a webhook receive it).

## Scheduled reports {#scheduled}

Scheduled reports send the comprehensive report to the people who need it: email to the recipients, optionally pushed to the instant messaging channel too.

**Configuration** lives in the admin panel: "Configure scheduled reports in the admin panel" on the reports page, or the "Scheduled reports" collection under System in the admin panel (<AppLink to="/admin/collections/scheduled-reports">/admin/collections/scheduled-reports</AppLink>). It needs the "Open the admin panel" permission point. Each configuration has:

| Field | Meaning |
| --- | --- |
| Name | To tell configurations apart |
| Type | Operations / quality / reviewers / comprehensive. Today it is only a classification: **what is sent is always the complete comprehensive report**, not trimmed by type |
| Cron expression | Five fields, default `0 9 * * 1` (Mondays at 09:00, in the time zone of the server running the worker) |
| Statistics window | The last how many days, 30 by default |
| Customer | Count this customer only; empty means all |
| Recipients | The list of email addresses |
| Also push to instant messaging | When checked the report is pushed to IM as well (IM notifications also have to be on in the [system settings](/user-guide/admin#system-settings)) |
| Report language | The email and instant-message summary are written in this language. Taken from the interface language on creation and changeable later; older reports without a saved value use Chinese |
| Active | When off nothing is sent at the due time |

**Running** is the worker's job: every minute it checks the enabled configurations and evaluates the cron expression; it counts as the system itself and is not limited by the customer scope of any account. Start the app without the worker and scheduled reports are never sent.

**Running by hand**: "Run now" on a row of "Scheduled report tasks" (needs the "Open the admin panel" permission point) runs once and sends right away instead of waiting for the schedule — useful for checking that the recipients do receive mail after a configuration is first set up. While the email provider is still mock nothing really leaves (codes and mail are recorded in the outbox on the server), see [Email and SMS](/deploy/messaging).

## FAQ {#faq}

- **The report is all zeros?** The account has no customer at all, or there really is no data in the window; try a larger time window.
- **No customer to choose in the truth-table check?** Among the customers this account can reach, none has a truth record with a category or an expected material. Records that only carry a refdes take no part in the check; add the category on the [Customer truth tables](/user-guide/rules#truth) page, or import a truth table that has one.
- **Truth records were added but the truth-table check did not change?** What is checked is the candidates left by the latest match; newly added truth records only take effect after the BOM is matched again.
- **The trend table shows one day less than expected?** Dates are grouped by UTC; a converted BOM at 9 pm Beijing time counts toward the next UTC date.
- **"Run now" was clicked but nobody received mail?** Check that the worker is running first, then whether the email provider is mock; "Last run" on the row of the scheduled report updates with every run.
- **Can a delivery package be generated again?** Yes, every generation adds one delivery record. A delivered or frozen BOM can still be exported and packaged — what is locked are the writes that change the result, such as review and re-running; see [BOM detail · Lifecycle](/user-guide/bom-detail#lifecycle-merge-split).
