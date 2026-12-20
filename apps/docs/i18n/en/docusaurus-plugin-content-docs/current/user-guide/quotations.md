---
title: Quotations (cost and quoting)
description: Turn a matched BOM into a quotation — how price lists, exchange rates and a customer's quotation terms decide the cost and selling price of every line, how the cost of a multi-level BOM is rolled up, how a draft is issued and accepted, and how batch quoting, Excel export and the customer PDF work
sidebar_position: 5.8
---

import { AppLink } from '@site/src/components/AppLink';

Once every line of a BOM maps to a standard material, the next question is usually "what does this BOM sell for, what does it cost, and where is there room to save". A quotation answers that: it prices every line from the price lists and exchange rates, adds the customer's markup and tax, and totals the material cost, the margin and the cheaper materials that could be swapped in. Because a quotation is what you send to the customer, only a draft can change; once issued, only its status moves.

## Prepare three kinds of data first {#prepare}

Before anything can be priced, the **Cost & quotations** group in the back office needs data (maintained by people with the **Prices: edit** permission):

- **Price lists** and **price items**. A price list is one source: supplier prices (purchase cost) or customer prices (agreed selling prices), in one currency, for one validity period. Items hang on a material, or carry only a manufacturer part number (every material with that part number finds the item by the number); they can have tiered prices (minimum quantity → unit price), a minimum order quantity and a lead time. Only **active** lists inside their validity period count — drafts (still being negotiated) and archived (superseded) lists do not; an item's own validity period overrides the list's.
- **Exchange rates**: how many yuan one unit of foreign currency is worth, recorded by date. A quotation uses the latest rate on or before the rate date.
- **Quotation terms** (per customer): quote currency, markup, tax rate, validity in days, incoterm, payment terms and the agreed price list. A customer without recorded terms gets the defaults: CNY, 15 % markup, 13 % tax, 30 days.

To see the whole picture once, run `pnpm seed:quotation` from the repository root: six customers, nine price lists (one archived, one draft, two agreed customer lists), about a hundred materials, 120 days of rates in five currencies, six board BOMs (through the real import, matching and review), and six quotations in different states. Everything is made up and must not be used as a real quotation; running it again does not duplicate anything.

## Importing price data in bulk {#import}

When there are too many price lists, price items or exchange rates to enter one by one, prepare an Excel workbook and bring it in through the **data import bar** above the **Import jobs** list in the back office. You need both the **Data import** and the **Prices: edit** permissions (among the preset roles, the System Administrator and the Material Engineer hold them).

1. In the bar, pick **Price data Excel** under "Type"; **Download template** appears next to it. The template has three sheets — **Price lists**, **Price items** and **Exchange rates** — plus a notes sheet. The example rows are made up; delete them before importing.
2. Fill it in following the template. You only need the sheets you want (to top up rates, keep the "Exchange rates" sheet alone); sheet names and headers may be Chinese or English (`价格表` / `Price List`, `价格条目` / `Price Item`, `汇率` / `Exchange Rate` — spaces and case do not matter). The rules:
   - **Price lists**: code and name are required. Type is `supplier` or `customer` (`供应商价` / `客户价` in Chinese); a customer price needs a **customer code** (one that already exists in customer management). Currency is a code such as `CNY` or `USD`; a blank status counts as `active`.
   - **Price items**: price list code, minimum quantity and unit price are required; at least one of material code and manufacturer PN must be filled. A **tiered price** is one material spread over several rows; the later rows carry only the minimum quantity and the unit price.
   - **Exchange rates**: how many yuan one unit of foreign currency is worth, by effective date. Yuan itself needs no rate.
3. Choose the file and click **Import**. The job runs in the background (the Worker must be running). When it finishes, open the job: a table with created / skipped / invalid counts per sheet, and below it the rows that were not imported with the reason.

**Create only, never change.** A price list whose code already exists, an item that the list already has, and a rate that the currency already has for that day are skipped and listed in the result. So importing the same file twice gives the same result, and nobody's hand-maintained price is silently changed. To change a price, edit it in the back office — or import a new list under a new code (while both are valid, the quotation takes the cheaper one). There is no "rollback" for an import: if the wrong file went in, delete or archive the records in the back office.

A material code that is not in the material library is not an error: the item is still created, priced by its manufacturer PN, and the result carries a note. A workbook where none of the sheets is recognised (sheet names or headers do not match) fails the job outright and says which sheets are expected.

## Create a quotation {#create}

On the <AppLink to="/bom">BOM detail page</AppLink> click **Create quotation** (matching must be completed; you need the **Quotations: create and price** permission). The page moves to the quotation. A BOM has **one draft at a time**: clicking again returns the same draft; once it is issued or accepted you can create a fresh draft.

Each line is priced like this:

- It uses the **confirmed material**. Lines without a decision yet (matched or awaiting review) are priced from their current top candidate and counted as open — issuing is blocked until the review is done and the quotation is repriced. Rejected and ignored lines are left out.
- **Customer price first**: if the customer's agreed price list has the material, it is sold at that price with no markup. Otherwise the **cheapest supplier price** wins: the tier is picked for the line's quantity and prices are compared in the quote currency at the rate-date exchange rate. The other sources stay on the **Rates and sources** tab for comparison.
- Selling price = cost × (1 + markup); tax is added on the totals.
- A line that references a **sub-BOM** (a sub-assembly) is not priced on its own: its cost is rolled up level by level from the lines of that sub-BOM, see [Quoting multi-level BOMs](#multi-level).

So every line ends in one of four pricing results:

| Result | Meaning | What to do |
| --- | --- | --- |
| Priced | A supplier price was found; sold with markup | — |
| Customer price | Sold at the agreed price, no markup | — |
| No price | No valid price for this material (or its manufacturer part number) on the rate date | Add a price item in the back office, then **Reprice** |
| Unmatched | The line has neither a confirmed material nor a candidate | Finish the review on the BOM detail page or in the review workbench, then **Reprice** |

If a foreign currency is needed and the rate date has no rate for it, the quotation is not created at all; the error names the currency and the date — you never get half a quotation.

## The quotation page {#page}

The <AppLink to="/quotations">quotation list</AppLink> has four cards on top: drafts, issued, this month's quotes (added up per currency — amounts in different currencies cannot be summed) and this month's savings potential. Below, filter by status, customer, quote number or project, and creation date.

Open one quotation:

- **Header**: customer, source BOM, markup, tax rate, rate date, valid until, incoterm and payment terms, who created it and when it was issued.
- **Totals**: material cost, pre-tax, tax, total including tax, margin, and the savings potential; with an active fee library also the "Processing fees" and "DFM adjustments" rows (see [Processing fees](/user-guide/processing-fees)).
- **Six tabs**:
  - Items: material, quantity, pricing result, price source, original unit price and tier, unit cost, unit price, line amount and flags (for example a quantity below the list's minimum order quantity) for every line. With an active fee library there is also a "Fee (unit)" column; lines that cannot be resolved show "No rule", and a "Design for manufacturability review" block follows the items. With a multi-level BOM the levels are listed parent first, with the extra columns "Total qty" and "Sub-BOM" and the "Top level only" switch, see [Quoting multi-level BOMs](#multi-level).
  - Summary: material cost and share by material category, by supplier (price list) and by original currency; with a multi-level BOM also the cost by level.
  - Gaps and savings: lines without a price, unmatched lines, and the **savings suggestions** — other candidates of the same line whose unit cost is lower (the total takes the best one per line).
  - Rates and sources: the exchange rate and its effective date for every currency used, and the other price sources of every line.
  - Pricing runs: every pricing run, and a line-by-line comparison of any two of them (see [Pricing records and comparing two pricing runs](#compare)).
  - History: creation, repricing, batch runs, issuing, accept / reject / cancel and exports, with who and when.

## From draft to a decision {#lifecycle}

| Status | What you can do |
| --- | --- |
| Draft | **Reprice** (recalculate the whole quotation from current prices and rates); **Cancel** |
| Issued | **Accept**, **Reject**, **Cancel** |
| Accepted, rejected, cancelled | Nothing changes any more |

Two conditions must hold before issuing:

- **No open lines**. While matched or unmatched lines remain, **Issue** is disabled and the button says how many lines are left.
- **Lines without a price need an explicit confirmation**. Clicking **Issue** with unpriced lines shows a confirmation that says how many lines have no price and that the quotation will be incomplete; only after confirming is it issued.

The validity is computed from the customer's terms at issue time: issue date plus validity days. After issuing the items never change — later price or rate changes do not touch an issued quotation; to quote at new prices, create a new draft.

**Reprice**, **Issue** and **Accept / Reject / Cancel** need the **Quotations: create and price** and **Quotations: issue** permissions respectively; someone with only **Quotations: view** sees every item and total but none of those buttons.

## Batch quoting {#batch}

The **Batch quoting** panel above the list shows the **quotable BOMs**: matching completed and no draft quotation yet, within the current account's data scope. Tick a few and click **Start**: the quotations are created one by one in the background, the panel shows progress, and when it finishes it lists the result of every BOM (newly created, already had a draft, or failed with the reason) with a link to open it. Up to 200 BOMs per run. The task id is kept in the address, so refreshing the page shows the same task again.

Batching relies on the Worker: with only the app running and no Worker, the task stays at "processing".

## Export to Excel, PDF and download {#export}

Three exports on the detail page:

- **Internal version**: the quotation (with cost, unit price, margin), rates, cost summary, savings suggestions and other sources. With an active fee library, the items gain four columns (fee and DFM adjustment, unit and extended), the totals gain two rows, and there is a "DFM review" sheet.
- **Customer version**: selling prices only — no cost, margin, markup or savings suggestions. With an active fee library, the items gain one "Fee (unit)" column (part of the price), and there is a "Manufacturability notes" sheet (check titles and hints only, no internal cost numbers); the customer PDF gains the same fee column.
- **Customer version PDF**: chosen with the **Export customer PDF** button. The same content as the Excel customer version — header information, items, totals, notes and exchange rates — on A4 landscape; this is the copy sent to the customer. The internal version carries cost and margin and has no PDF.

The file is produced by the Worker; **Download** appears once it is done. The filename, sheet names and headers follow the export language: the interface language by default, or another one chosen in the **Export language** select in the action bar. In the PDF the numbers and dates follow the export language too (`1,234.50` and `2026/12/30` in Chinese, `1.234,50` and `30.12.2026` in German). The glyphs of all six languages ship with the app (Noto Sans CJK SC and Noto Sans, under the SIL Open Font License), so the result does not depend on fonts installed on the server or on the computer, and only the glyphs actually used are embedded. Every export is kept: the **Export history** on the detail page lists which file is which version, Excel or PDF, in which language and when it was exported, and earlier files do not stop being downloadable because a later export happened.

Downloading follows the same rule as viewing: anyone with the **Quotations: view** permission whose customer scope covers the quotation can download (**Files: view** and the uploader work as usual).

## Pricing records and comparing two pricing runs {#compare}

Every time a quotation is calculated — creating it and every **Reprice** — keeps a **pricing record**: each line's material, quantity, pricing result, price source, unit price, cost and line amount at that time, together with the totals, rate date, currency, markup and tax rate. Records are only ever added, never changed or deleted; the quotation itself always shows the latest pricing run.

The **Pricing runs** tab of the detail page has two parts:

- **Compare**: pick two pricing runs (by default the latest one and the one before it) and see what changed line by line — unit price, cost, line amount, quantity, material, price source and pricing result, plus added and removed lines. Above the lines come the differences of the totals (material cost, pre-tax, tax, total including tax) with a check: the difference of the subtotal must equal the sum of the line differences, and the page says so when it does not. A line going from "no price" to priced (or the other way) only counts as a change of the pricing result: its price and amount appear from nothing, which does not count as "the price changed". Only changed lines are shown by default; switch to **Show unchanged lines** to see all of them.
- **Pricing runs**: one row per run — which run, where it came from (quotation created, repriced, backfilled), when, by whom, rate date and totals, and the difference from the run before.

The two ends of the comparison are kept in the address (`tab=compare` plus `from` and `to`, the run numbers), so a comparison can be sent to someone as a link; when a run that does not exist is given, the page falls back to the default comparison.

**Export differences** sits in the compare part. It produces the internal Excel workbook with two sheets: "Summary" (the differences of the totals, the check, the number of lines per kind of change, and how pricing results moved) and "Lines" (one column per run, the last column being the difference and what changed). The differences contain cost, so there is no customer version and no PDF; the language follows the **Export language** select in the action bar. The export history states which two runs were compared.

Two things to know:

- Quotations created before this feature existed have no pricing records. The next time they are repriced, their state at that moment is first backfilled as run 1 (shown as backfilled), and then the new run is recorded; earlier pricing runs were not kept and cannot be recovered. Old quotations that are already issued or decided can no longer be repriced, so they never get pricing records and the **Pricing runs** tab only shows a note.
- When two pricing runs use different currencies the amounts cannot be subtracted directly: the differences of the totals and of the lines are left empty, no check is made, and the page says so.

## Quoting multi-level BOMs {#multi-level}

When lines of the BOM reference [sub-BOMs](/user-guide/bom-detail#sub-bom), the quotation covers every level at once:

- **The items list every level, parent first.** Below a line that references a sub-BOM come the lines of that sub-BOM, numbered hierarchically: the two lines under line 4 are 4.1 and 4.2, while top-level lines keep their own numbers. Above the table the page says how many levels there are after expansion and how many sub-BOMs are in use; one column is added, **Total qty** (how many one top-level BOM uses in total: a machine with 2 power boards and 10 resistors on each board uses 20 of that resistor), and lines that reference a sub-BOM carry the "Sub-BOM" marker and a link to that BOM. **Top level only** folds the lines of the sub-BOMs away; all levels are shown by default.
- **Cost is rolled up level by level.** The cost of a sub-assembly line is the sum of the costs of the sub-BOM's lines, and a sub-BOM that references another sub-BOM is handled the same way further down; the lines inside a sub-BOM pick their price tier by the **total qty** (the resistor above is priced as 20, not as 10); the markup is applied once, on the sub-assembly line only. When one line of a sub-BOM has no price, the sub-assembly line is "No price" and its cost and amount stay empty.
- **Lines without a decision are left out** of the quotation and of the cost; they are counted as open on every level and have to be dealt with before issuing.
- **The totals are not counted twice.** The subtotal only adds the top-level lines (a sub-assembly line already is the sum of the lines it expands to); the material cost adds the leaf lines of every level; the counts of priced, customer price, no price and unmatched lines only count the top level, while the item count covers every level. Lines without a price and savings suggestions, and the flag for a quantity below the minimum order quantity, appear on every level.
- The **Summary** tab has one more table, **cost by level**: the number of lines and the material cost of each level (leaf lines only; a sub-assembly line is not counted again).
- The comparison on the **Pricing runs** tab lists the changes of every level: lines inside a sub-BOM use hierarchical numbers too; a line whose referenced sub-BOM changed is reported as "Sub-BOM changed", and the lines below it count as removed and added as a whole. The check "the difference of the subtotal equals the sum of the line differences" only covers the top level.

In two situations the whole quotation is not created, and the reason names the sub-BOM:

- the sub-BOM has **not finished matching**;
- the sub-BOM **does not belong to this customer**, the references **form a cycle**, or there are **more than 10 levels** (the last three are already refused when the reference is set; this is a second line of defence).

Exports follow the items tab: the customer versions (Excel and PDF) list the top level only; the internal Excel lists every level, lines inside a sub-BOM use hierarchical numbers, and the comment of a line that references a sub-BOM says `Sub-BOM: <version label>`. The exported differences have one more summary row, the number of lines whose sub-BOM changed.

Quotations created before this feature existed are single-level and open and export exactly as before.

## Permissions {#permissions}

| Permission | Controls | Built-in roles that have it |
| --- | --- | --- |
| Prices: view | View price lists, price items and exchange rates | System administrator, Materials engineer, Read-only auditor |
| Prices: edit | Create and edit price lists, price items and exchange rates | System administrator, Materials engineer |
| Quotations: view | View quotations, items, costs and margins; pricing records and the comparison of two pricing runs; export and download (including exported differences) | System administrator, Materials engineer, Read-only auditor |
| Quotations: create and price | Create quotations from BOMs, reprice, quote in batches | System administrator, Materials engineer |
| Quotations: issue | Issue quotations, and later accept, reject or cancel them | System administrator, Materials engineer |
| Processing fees: view | View the processing fee library versions, their base fees and checks, and the fee code mappings (the library page itself needs it; the fee inside a quotation follows "Quotations: view") | System administrator, Materials engineer, Read-only auditor |
| Processing fees: edit | Copy the active version into a draft, replace draft content, apply a uniform uplift, publish versions, register fee codes and set mappings | System administrator, Materials engineer |

A quotation carries cost and margin, so the plain user role has none of these by default. Quotations are only visible within the allowed customer scope; outside the scope they are 404, same as non-existent. Quotations cannot be created, edited or deleted through the back office or Payload REST — status and items change only through the actions above.

## Relation to imports and rollbacks {#rollback}

- Once a BOM has a quotation (in any state), **the import it came from can no longer be rolled back**: the quotation is what was sent to the customer and cannot be deleted together with its source.
- Once a line of another BOM references a BOM as a sub-BOM, the import that BOM came from cannot be rolled back either (a rollback would clear the references on those lines), and the BOM cannot be deleted.
- After new review decisions or a re-match, a draft must be **repriced** to reflect them; issued quotations are not affected.

## FAQ {#faq}

| Symptom | Cause and fix |
| --- | --- |
| **Issue** is disabled | Matched or unmatched lines remain; the button says how many. Finish the review and reprice |
| Many lines show "no price" | No valid price for the material on the rate date: the list is a draft or archived, outside its validity period, or the item was never entered. Add it in the back office and reprice |
| A list valid "today" still prices as missing | Its validity starts after the rate date, or it is archived; only **active** lists inside their period count |
| Creating fails with "missing exchange rate" | A foreign-currency list is needed and the rate date has no rate for that currency. Add a rate in the back office |
| Quotation dates are off by one day | They are not: every date-only value is stored as midnight UTC and read back as the calendar day |
| Batch quoting stays at "processing" | The Worker is not running, or Redis is unavailable |
| No download appears after **Export** | The Worker is not running; after about 90 seconds the page reports a timeout — click again once the Worker is back |
| The **Pricing runs** tab only shows a note | The quotation has no pricing records yet: it was created before this feature existed and has not been repriced since. Repricing a draft once creates them (the state at that moment is backfilled first, then the new run is recorded); issued or decided quotations can no longer be repriced, so create a new draft to quote at new prices |
| The comparison says the change in subtotal does not equal the sum of the line differences | This should not happen. Report the quote number to an administrator |
| Creating the quotation fails with "Sub-BOM … has not finished matching, so it cannot be quoted" | Matching of that sub-BOM is not finished. Open its BOM detail page (the **Sub-BOMs** bar of the line has the link) and come back once matching has finished |
| Creating the quotation fails with more than 10 levels, or with a cycle in the references | The references are not suitable. On the BOM detail page, remove the reference of that line in the **Sub-BOMs** bar and reference another BOM of the same customer |
| The **Sub-BOMs** bar says the BOM is frozen, delivered or archived | In these three states references can be neither set nor removed. Unfreeze, reopen the delivery or unarchive first |
| A quotation created before the upgrade has no "Total qty" column and no "Top level only" switch | That is normal: quotations back then were single-level. Only quotations whose items reference sub-BOMs have them |
| A few characters are blank in the PDF | Characters such as emoji are not in the two fonts shipped with the app. Use text in notes and descriptions |
| Exporting the PDF says the font files cannot be read | The deployment is missing the `apps/web/assets/fonts` directory (the official image includes it). Restore that directory from the repository and try again |
| Many rows are "invalid" after an import | Open "Rows not imported" on the job. Usual causes: a customer price without a customer code, a customer code that does not exist in customer management, neither material code nor manufacturer PN filled, a negative unit price |
| Only one tier of a tiered price was imported | A tiered price is one material spread over several rows; the later rows carry only the minimum quantity and the unit price. A repeated minimum quantity invalidates the whole item |
| The price was imported, but the quotation still says "no price" | Only **active** lists inside their validity period count. A blank status imports as active; but a validity start after the rate date, or an agreed price that is not attached to this customer (wrong customer code, so that row was not imported), prices as missing |
| The import job stays at "queued" | The Worker is not running, or Redis is unavailable |
| The list page says no permission | The account's role lacks **Quotations: view**. Ask an administrator to tick it on the role form |
| I cannot see another customer's quotations | A role scoped to allowed customers only sees quotations within those customers; switch the scope to "all data" to see everything |

See [Quotation API](/api/quotations) for the endpoints.
