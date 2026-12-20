---
title: Processing fees (cost and quoting)
description: How the versions of the processing fee library (draft / active / archived) are maintained and published, where the processing fee and the "Design for manufacturability review" of a quotation come from, how the manual mapping of processing fee codes works, and how the two permission points are granted to roles
sidebar_position: 5.85
---

import { AppLink } from '@site/src/components/AppLink';

The total cost is "purchase cost + processing fee": on top of the material cost, a [quotation](/user-guide/quotations) resolves a per-piece processing fee for every line against the active rule library and runs one design-for-manufacturability (DFM) review over the whole BOM, with the adjustments added per line. The <AppLink to="/processing-fees">Processing fees</AppLink> page maintains the versions of these rules: each version stores a base fee table (per-piece fees by process and package family), DFM checks (each with a risk level, a hint and a per-piece adjustment), public references and a uniform uplift. Like the price data, the rules are versioned inside the quotation domain (draft → active → archived) and do not go into `rule-versions`.

## Who can open this page {#access}

The sidebar entry in the "Cost and quotations" group follows the permission points: only accounts holding **Processing fees: view** see it (by default System Administrator, Materials engineer and Read-only auditor). The plain user role has none of these by default — processing fee amounts and checks are cost data; opening the address directly shows a card that names the missing permission. Drafts, publishing and mappings additionally need **Processing fees: edit** (see [Permissions](#permissions)).

## Versions: draft, active, archived {#versions}

The page has two tabs, "Versions" and "Code mappings". The version list is sorted newest first, and each row shows its status, note, source, uplift amount, the number of base rules and checks, and the publication time:

| Status | Meaning | What you can do |
| --- | --- | --- |
| Draft | A copy of some version, not published yet | Open with "View" and edit wholesale (base fees, checks, note, source), "Uniform uplift", "Publish" |
| Active | The version quotations and the DFM review currently use; only one at a time | Read-only. Copy it into a draft to change it |
| Archived | An older version replaced by a newer one | Read-only, kept for traceability; "Created from" records the chain between versions |

## Changing the rules: copy into a draft, edit, publish {#publish}

A published version cannot be modified in place. Changes follow "copy into a draft → edit → publish":

1. Click "New draft from active" above the list, or "Copy as draft" on any row. Base fees, checks, references, uplift and note are carried over, and "Created from" records the source; the version code defaults to "source version +draftN", or you can pick your own.
2. The draft opens for wholesale editing: add, remove or change base rules (process, package family, per-piece fee) and checks (risk, title, hint, per-piece adjustment — leave it empty for checks that adjust nothing), change the note and source, then "Save all". At least one base rule is required, amounts and processes must be valid, and the server validates them again.
3. To move the whole price level, use "Uniform uplift" to add a fixed per-piece amount on top of the base fees: a reason is required and is appended to the version note; the amount must be 0 or positive, and stacking again replaces the previous uplift.
4. "Publish" asks for confirmation — after publishing this version can no longer be changed, it becomes the active one, the publisher and time are recorded, and the previous active version is archived automatically. The gate: at least one base rule.

There is no separate "retire" action: the only way an active version steps down is publishing a new version, which archives the old one; to drop an item, remove it from a draft and publish. Only one version is active at a time — the service switches it at publish time, and the database has a partial unique index as a second guard. Duplicate version codes are rejected.

## Manual mapping of processing fee codes {#code-maps}

The "processing fee codes" from the second sheet of the material workbook are normalized into keys (trimmed, upper-cased, separators unified to `-`), and a person points each key at a base rule:

- **Register**: paste the codes you have seen into the register box (spaces, commas and semicolons all work as separators) and click the register button — idempotent, already registered keys are skipped, and the page reports how many were registered and skipped.
- **Map**: each row maps its key to a rule of the active version's base fees, or picks "confirmed unmatched". Rows where nothing has been changed have a disabled save button — a merely registered key is never marked as "confirmed unmatched" by accident. The mapper and time always record the latest decision, and changing a mapping is audited.
- Resolution order: **manual mapping first** — a mapped key uses its rule; an unmapped one is resolved automatically by process and package family (from specific to broad: process + package family → the process default); a confirmed-unmatched key is never resolved automatically. Mapping to a rule id that is not in the active version is rejected.
- The library stores whole versions, the mappings live in their own table: publishing a new version does not require re-drawing the mappings — the keys stay where they are; a mapping whose rule id does not exist in the new version resolves to "no rule".

Existing quotations do not change when mappings or versions change; reprice to apply the new basis.

## Processing fee and DFM review inside a quotation {#in-quotations}

Every pricing run (creation and every "Reprice") resolves and reviews against the **active version**, and the results are stored on the quotation and in its pricing records:

- The items table gains a **"Fee (unit)"** column (uplift included): resolved per line from the confirmed material, manual mapping first; lines that cannot be resolved show "No rule" (confirmed unmatched, or no automatic match), and a note below the table says how many there are — map them and reprice.
- The totals gain **"Processing fees"** and **"DFM adjustments"** rows; the selling price is built from "purchase cost + fee + adjustment per piece", so the margin already includes both. The review record stores which library version it used.
- Below the items a **"Design for manufacturability review"** block lists the hit checks grouped by risk from high to low: check, hint, lines, quantity, per-piece adjustment and subtotal, headed by the adjustments total. The review covers the leaf lines that go into the quotation (excluded lines and sub-BOM reference lines do not), so its input matches the way the quotation walks a multi-level BOM.
- Without an active library the quotation is priced as before, just without the processing fee and the DFM adjustment (fee cells show "—"). Quotations created before these existed look the same.

## Extra columns and sheets in the exports {#exports}

- **Internal Excel**: the items gain four columns ("Fee (unit)", "Fee (extended)", "DFM adj. (unit)", "DFM adj. (extended)"), the totals gain "Processing fees" and "DFM adjustments", and there is a **"DFM review"** sheet — the hit checks with id, risk, hint, per-piece adjustment, lines, quantity and subtotal, ending with the library version the review used.
- **Customer Excel**: the items gain one "Fee (unit)" column (it is part of the price, so the customer may see it), and there is a **"Manufacturability notes"** sheet — check titles and hints only, without adjustment amounts, totals or other internal cost numbers.
- **Customer PDF**: the items gain the "Fee (unit)" column.
- Quotations created before these columns existed export as before: fee cells show "—", and the review and hints sheets are absent.

## Permissions {#permissions}

| Permission | Controls | Built-in roles that have it |
| --- | --- | --- |
| Processing fees: view | View the library versions, their base fees and checks, and the fee code mappings (the fee and the "Design for manufacturability review" on a quotation follow the quotation's own permissions) | System administrator, Materials engineer, Read-only auditor |
| Processing fees: edit | Copy the active version into a draft, replace draft content, apply a uniform uplift, publish versions, register fee codes and set mappings | System administrator, Materials engineer |

The plain user role has none of these by default: processing fees are cost data and do not leak. The two collections (library versions and code mappings) are read-only in the back office and Payload REST; writes go only through the application's own services, each step checks the permission point and records one audit entry with a meaning. The demo library (`pnpm seed:demo`) ships an active "baseline + 0.30 CNY per piece" version; the amounts are developer-chosen magnitudes, not real quotes, and a library that already has an active version is left alone.

## FAQ {#faq}

| Symptom | Cause and what to do |
| --- | --- |
| Some lines show "No rule" | The active library has no matching base rule: map them manually under "Code mappings", or make sure the base fees cover that process and package family, then reprice |
| Publishing is rejected, mentioning the base fees | The draft has no base rule at all. Add at least one and publish again |
| Publishing is rejected, saying only drafts can be modified | The selected version is active or archived. Copy it into a draft first |
| The version code is rejected | Version codes are unique across the library. Pick another one, or leave it empty to derive one |
| No "Processing fees" entry in the sidebar | The account's role lacks **Processing fees: view**. Ask an administrator to tick it in the role form |
| A rule cannot be picked in the code mappings | Mappings only point at rule ids in the **active** version's base fees; publish the version containing that rule first |
