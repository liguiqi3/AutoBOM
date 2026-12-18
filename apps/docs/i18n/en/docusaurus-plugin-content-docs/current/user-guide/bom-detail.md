---
title: BOM Detail and Manual Review
description: The info bar, toolbar and six tabs of the BOM detail page, the five row-level review actions, bulk confirmation, re-running, re-parsing and export, placement layers (filter, group and export by layer), delivery packages, the external system sync bar, the lifecycle bar, and sub-BOMs (multi-level BOMs)
sidebar_position: 5
---

import { AppLink } from '@site/src/components/AppLink';

The BOM detail page is where engineers spend the most time. You see what each row was parsed into, which material the system recommended and why, and then you make the call.

## Info bar {#infobar}

One line at the top of the page gives an overview of the whole file: status, customer, number of rows, match rate, number of rows to review, rule version used and match mode. The statistics here **cover the entire file** and are not affected by the current page or filters. For a BOM whose matching has finished, three items of its review plan follow as well: **Assignee** ("Unclaimed" when nobody has it), **Due** (red when overdue, "No deadline" when there is none, the completion time once completed) and **Priority**; see the [review queue](/user-guide/review-queue) for what they mean.

## Toolbar {#toolbar}

| Button | What it does | Who can use it |
| --- | --- | --- |
| Re-run matching | Regenerates all candidates with the currently published rule version | All users who can access this BOM |
| Re-parse | Rebuilds the rows from the source file, reusing the previous arrangement, match mode and import profile, and carries the sub-BOM references on the rows over to the new BOM | Same as above |
| Confirm all top candidates | Confirms every matched row that has no decision yet with its first candidate in one click. The button shows the number of rows | Everyone except auditors |
| Generate export | Generates the conversion result file asynchronously. While rows are still open it first warns that N rows are open; the export you confirm is then a draft; with a layer picked in "Export scope", only that layer's rows are exported — see [Placement layers](#placement-layers) | Same as above |
| Download result | Downloads the most recently generated result; one exported while rows were open carries a "Draft" mark | Same as above |
| Job detail | Jumps to the import job that produced this BOM | Same as above |
| Claim / Release / Assign / Triage | The same as the buttons of the same name on the review queue page: take it for yourself, put it back, hand it to someone else, set the priority and due date | Claim and Release: "Review: claim"; Assign: "Review: assign"; Triage: "Review: triage" |
| Review workbench | Opens the [review workbench](/user-guide/review-workbench) to make the decisions for this BOM row by row | Anyone who can access the BOM |
| Review queue | Back to the queue for the next BOM | Anyone holding "BOM: view" |
| Generate delivery package | Generates the three-sheet delivery workbook and adds it to the delivery ledger | "BOM: export"; see [Reports and the delivery ledger](/user-guide/deliveries-reports) |
| Compare versions | Pick a baseline and a target version, compare them and carry decisions over | "BOM: view" (carrying over also needs "BOM: manual review", exporting needs "BOM: export"); see [Version compare](#version-compare) |
| Merge BOMs | Merges several BOMs of the same customer into one new BOM | "BOM: upload and convert"; see [Lifecycle states, freeze, merge and split](#lifecycle-merge-split) |

There is also an **external system integration bar** (shown when the customer has Odoo / Jira / Confluence connections): the sync buttons, "Sync all" and the traceability badges. The labels of the toolbar, "Generate delivery package" included, and of this bar follow the interface language. How connections are configured, and how the automatic sync and the retry of failures work, is in [External system sync](/user-guide/integrations).

## Tabs {#tabs}

When you arrive through a row link from the [truth-table check](/user-guide/deliveries-reports#truth-check) of the reports page or from a pre-publish simulation, the page turns to the page that holds the row and highlights it: rows with candidates open on the "Candidates" tab, rows without one stay on "Raw rows". The highlight goes away after you page or filter.

### Raw rows {#tab-raw}

One component per row: row number, reference designator, customer PN, manufacturer PN, description and quantity. The "Status / Actions" column on the right stays visible while the table scrolls horizontally. You can filter by status and search by keyword (reference designator, part number, description, row number), and filtered results can be reached directly through the URL.

### Normalized {#tab-normalized}

The structured data the system parsed from each row: the normalized part number, parameters such as resistance, capacitance and inductance, package, the recognized device type, and hints from the parsing process. When you troubleshoot "why did this not match", look here first.

### Candidates {#tab-candidates}

A compact table grouped by BOM row. The row header shows the requirement and the number of candidates, and below it each candidate has one line with the material code, name, manufacturer PN, score and **match basis** (an exact PN hit, parameters, package, a classification rule or the truth table). On each row you can "Confirm" a candidate directly.

### Reviews {#tab-reviews}

The review records of each row on the current page: action, selected material, reviewer and comment. Review records are **append-only**. Repeated reviews of the same row are all kept, and the latest decision determines the row status.

### Timeline {#tab-timeline}

Brings events such as upload, parsing, matching, export, manual review and re-runs together into one stream, newest first.

### Audit {#tab-audit}

The audit log related to this BOM. **It is shown only to administrators, Material Engineers and auditors**. Regular users cannot see this tab.

## Placement layers {#placement-layers}

When the customer file has a "layer" column and the import profile maps it to "PCB layer", a **Placement layer** bar appears under the tabs: how many rows are on all layers, on layer 1, layer 2, … and with no layer, plus a "Group by layer" switch. BOMs whose rows carry no layer text do not show this bar.

- **Layer numbers come from the text**: top-side wording (`Top`, `T`, `Front`, `顶层`, `顶面` …) is layer 1 and bottom-side wording (`Bottom`, `B`, `Back`, `底层`, `底面` …) is layer 2 — counted by placement side, not by copper layers; plain numbers are taken as written (`1`, `2`, `3`, `第 3 层`, `L4`, `Layer 5`), with layer numbers of up to four digits. Rows placed on both sides (`Both`, `Top/Bottom`, `双面`) count in both layer 1 and layer 2, so the per-layer counts can add up to more than the number of rows with a layer. Empty cells, explicit "not placed" (`None`, `不贴`, `N/A`), package-type wording rather than a layer (`SMD`, `插件`) and anything unrecognized fall under "No layer". The rule lives in one place; the page, the export and the open API share it.
- **Filter by layer**: click a layer to keep only its rows; the URL carries `layer` (a layer number, or `none` for rows without a layer) and combines with the status filter and keyword search. The per-layer counts cover the whole file and do not change with filters.
- **Group by layer**: rows are ordered by layer — lower layer numbers first, rows without a layer last, ties keep row order; a header row precedes each group ("Layer 1 · 120 rows"), and when the first row of a page continues the previous page's group the header says "(cont.)". A row on both sides belongs to the layer it sorts by first; the "Candidates" tab follows the same order.
- **The layer column**: on the "Normalized" tab the "Layer" column shows the derived name ("Layer 1") with the original text in the tooltip; text that yields no layer number is shown as written.
- **Export one layer**: pick a layer in "Export scope" and click "Generate export" to export only that layer's rows; the page downloads the file as soon as it is ready (it waits up to two minutes; if that times out, export again later). The file name carries the layer ("-Layer 1"); it uses the same export template and export language, and its draft note counts the open rows of that layer. It does not replace the BOM's conversion result: the "Download result" link, the completion notification and the outbound event still refer to the full export; the audit log records which layer was exported.
- **Export templates** gain two data sources: **Layer No.** (a number when the row is on one layer, joined with a separator when on several) and **Layer** ("Layer 1", in the export language). The "PCB layer" column of the legacy 30-column sheet still holds the original text.
- The version compare page can also be filtered by layer, see [Comparing revisions](#version-compare); the open API returns rows by layer, see [Open API](/api/open-api#bom-layer).

:::note Not there yet
Layer numbers are not stored: they are derived from the "layer" text when read. The database cannot filter by layer directly (for a large BOM the server first reads every row's layer text, then filters), and there are no per-layer reports. Export templates have no "one sheet per layer" option; "carry over" on the compare page still covers the whole BOM. The sample BOMs in the sample data pack have no "layer" column, so the bar does not appear in the demo.
:::

## Row-level review {#row-actions}

| Action | Result | When to use it |
| --- | --- | --- |
| Confirm | The row becomes "Confirmed", and the selected candidate is marked as selected | The candidates include the right material |
| Reject | The row becomes "Rejected", and all candidates for the row are marked as rejected | None of the candidates is right. Leave it unprocessed for now |
| Hold | The row goes back to "Needs review" | You are not sure yet and want to set it aside, then come back to it later under the "Needs review" filter |
| Ignore | The row becomes "Ignored" | This row does not need conversion (for example structural parts or test points) |
| Bind | The row becomes "Confirmed", and the material is the one you picked manually | There is no candidate, or none of the candidates is right but you know the correct material |

"Bind" opens an inline panel. Type the first few characters of a material code, name or manufacturer PN, and the system gives search suggestions. Click one to bind it.

:::tip The limits of bulk confirmation
"Confirm all top candidates" only handles rows that **have no manual decision yet**. Rows you have already put on hold, rejected or ignored are not changed by it. Two kinds of rows are left even without a decision, and the page reports how many of each remain: substitute rows when the customer requires review attention; and rows whose top candidate is tied (same score, different spec - the system does not choose for you). Click "Show tied rows" in the notice to open the ["Tied" view of the review workbench](/user-guide/review-workbench#tied) and pick one row by row.
:::

## Re-run matching {#rerun}

After rules are updated, you can re-run matching to make the new rules take effect. A re-run creates a new matching run, and all previous runs and candidates are kept. Previous manual decisions are reused as follows:

- **Rows whose candidates did not change** keep their previous decision (confirmed rows stay confirmed, and rejected and ignored rows are kept as well). Rows that had no candidates in either round are kept the same way, so manually bound materials are not lost.
- **Rows whose candidates changed** need to be reviewed again and go back to the "Matched" status.

While a re-run is in progress, the status on the page is "Matching", and you cannot start another re-run.

## Re-parse {#reparse}

Use this when the source file itself has a problem (for example the headers were configured wrongly). Re-parse **creates a new import job** and rebuilds the rows from the source file, reusing the arrangement, match mode and import profile from the previous upload, so you do not have to fill them in again. Rows that already have a manual decision need to be reviewed again after re-parsing.

The new BOM is a separate document and the original is left unchanged. The sub-BOM references on the rows of the original are carried over to the same row (same worksheet and row number) of the new BOM; the rows that were not carried over are listed with the reason on the detail page of this import job, see [Sub-BOMs (multi-level BOMs)](#sub-bom).

## Export {#export}

After you click "Generate export", the background queue generates the conversion result. When it is done, "Download result" appears. The result file can be downloaded repeatedly, and every run and every review has a record you can check. Sheet names, column headers and generated values (statuses, confidence grades, unmatched reasons, candidate sources, manual review outcomes and match reason summaries) follow the current interface language by default, or you can pick any of the six languages in the "Export language" dropdown; BOM data itself (designators, quantities, material names) stays unchanged.

When the customer has "Second-person approval before delivery" enabled, the **four-eyes approval bar** also appears at the top of this page (supporting request, approve, and reject; see [Review workbench - Four-eyes approval](/user-guide/review-workbench#approval)). Until approved, "Generate export" is disabled (the API returns 403) and downloading the conversion result is blocked; any later decision change automatically invalidates the approval.

The workbook has two sheets: **BOM conversion result** (the original layout) and **Manual review results** - for every row its status, the confirmed material, the source (candidate / manual binding), the reviewer, the review time and the notes. While rows are still open the export is a draft: the sheet says at the end how many rows were open, and the download button carries a "Draft" mark.

### Custom export templates {#export-templates}

When customers or target ERP / MES systems need custom headers and multiple worksheets, open "Rules → <AppLink to="/export-templates">Export templates</AppLink>" from the sidebar to use the visual designer (no hand-written JSON):

- **Ready-to-use presets**: start from three presets ("ERP Clean Delivery BOM", "Engineering Multi-Candidate Review", "Legacy 30-Column + Clean Sheet") and add, reorder, or remove columns freely.
- **Flexible field bindings**: 40 data sources covering BOM line fields (including the placement layer's number and name), any raw BOM column, normalized parameters, smart resolved materials (manual confirmation first, falling back to rank-1 candidate), ranked candidates, extra material parameters, BOM metadata, constants, and template expressions, with optional per-column fallback, default value, width, and alignment.
- **Multi-sheet and row filtering**: four row modes ("One row per BOM line", "Expand candidates per row", "Unmatched / open rows only", and "Summary statistics"), status exclusions (such as skipping ignored DNP lines), custom sorting, freeze header / auto-filter / zebra stripes, and toggles to include the legacy 30-column sheet or manual review sheet.
- **Live preview and per-export selection**: preview the rendered filename and first 25 rows on either built-in sample data or any real BOM in your scope; pick a template next to "Generate export" on both the BOM detail page and the review workbench (when omitted, resolution falls back through customer default → global default → legacy 30-column layout).

Once a row has a decision you can **reopen** it from the "Raw rows" tab: the row goes back to open ("Matched" when it has candidates, "Needs review" when it has none), the confirmation marks on its candidates are cleared, and the earlier review records remain. Decisions cannot be made while the BOM is being re-matched - wait for matching to finish.

## Conversion diff: the original BOM next to the converted one {#conversion-diff}

Open **"Conversion diff"** in the BOM detail toolbar to reach `/bom/{id}/diff`: the left side shows the original rows from the customer's file (refdes, manufacturer part number, description, package); the right side shows the materials matched from your material library (status, material code, material name, manufacturer part number, package). Cells where the part changed are highlighted, like a side-by-side Git diff.

- **State of each row**: "Pending" has candidates but no decision yet; "No match" went through matching without a single candidate; "Substituted" is a row where a part different from the original was confirmed; "Original kept" is a row whose candidates were all rejected, or whose confirmed material is the original part; "Ignored"; "Awaiting match" rows have not been matched yet. The tint on the right follows the state: amber is suggested with no decision; green is substituted; grey is original kept; red is no match. Rows whose candidates were all rejected no longer show the rejected candidate on the right.
- **Decide row by row**: on a pending row, "Accept" confirms the suggested candidate (when the top candidates are tied a dialog asks you to pick one; when the customer requires review attention for substitutes and the candidate is one, you first state what you checked); "Keep original" rejects every candidate, so the converted BOM keeps the customer's part number; "Ignore" leaves the row out of the conversion. Unmatched rows can be bound manually in the review workbench, or kept as the original, or ignored. Rows with a decision can be undone (a "Reopen" record is appended; nothing is deleted). The toolbar has a link to the review workbench. Deciding requires the "BOM: manual review" permission and stays within your customer scope; viewing requires the "BOM: view" permission.
- **Current row and the candidate panel**: "Previous" and "Next" sit above the table, and clicking a row or pressing the arrow keys selects one; once a row is selected, a panel follows at the bottom of the window with every candidate of that row (material code, name, manufacturer, part number, package, score). Click the numbered button in front of a candidate or press the number key `1`–`9` to confirm that candidate, not only the top one (the two gates still apply: a tie is picked first and a substitute needs a reason); `r` keeps the original part, `i` ignores and `o` undoes, the same keys as in the review workbench; Space ticks the current row; after a decision the selection moves on to the next undecided row. The text in the cells is marked word by word as well (left description against right material name, left against right part number).
- **Filters and bulk actions**: filter by state at the top (the counts cover the whole BOM) and search by refdes, part number, description or row number; "Only rows with a changed part" is ticked by default (the suggested or confirmed material is not the original part, or there is no material yet). Tick several open rows to "Accept top candidate" or "Keep original" in bulk; the batch can be undone from the bottom of the page. Filters and paging go through the address bar, so a shared link opens the same screen.
- When a BOM has no match result yet the page asks you to run matching first; while it is being parsed or matched it asks you to refresh afterwards. Decisions go into the review records (the same thing as deciding in the review workbench).
- **Compare record** (since 2026-12-17): the first decision you make on this page (accept or keep original) creates a compare record for the BOM. A status bar appears above the table (Open / Finalized, rows decided, rows still open right now, "Finalize") and the decision log sits at the bottom of the page; while a record is open, bulk actions and undoing such a batch are recorded too, and ignoring or reopening a row also undoes its recorded decision. The record can be finalized only when no row of the BOM is open; a finalized record no longer changes, and "Start a new record" lets you keep deciding. See [Compare records and decisions](#compare-records) below.

## Compare two uploaded files {#file-compare}

On the compare page (`/bom/compare`) switch to "Upload two files" at the top: pick two Excel files (left is old, right is new) and click "Validate and compare".

- **Validate first**: each file is checked to be a BOM (it needs a refdes column plus a description or manufacturer part number column) and then parsed into data rows; a file that is not a BOM, has no data rows or cannot be opened is reported together with the side it is on. Parsing uses the same code path as the upload preview, and the page lists the sheet, header row and parsed row count of each file.
- **Then the differences**: the same side-by-side view as the revision compare (changed cells tinted red on the left and green on the right; added rows on the right only, removed rows on the left only), counted as unchanged, refdes moved, changed, added and removed.
- **A choice per difference**: every difference (refdes moved, changed, added, removed) is decided by you, "Keep left" or "Take right"; "Keep left for all undecided" / "Take right for all undecided" handle the rest at once. Unchanged rows need no choice.
- **Stepping through**: "Previous" and "Next" sit above the table, and clicking a row selects it; on the keyboard, `↑` `↓` select a row, `1` keeps the left side and `2` takes the right side, and after each decision the selection moves on to the next undecided one. Changed words inside a cell are marked on their own (see "Changed words marked inside a cell" under the revision compare below).
- **Export the merged result**: available once every difference is decided (the button stays disabled while some are open). The export parses the two files saved with the record again, merges them by your choices and downloads an Excel file right away: the first sheet "Merged result" is the merged BOM with each row marked unchanged, take right or keep left, plus the row numbers of both files; the second sheet "Differences" lists each difference and its choice. Sheet names and labels follow the interface language; exporting requires the export permission and each export writes an audit entry.
- **Saved as a compare record** (since 2026-12-17): the first decision you make saves the comparison as a compare record (just looking creates nothing); the two files go to the object storage then and every decision is kept in the record. The address bar carries the record id, so a reload opens the same comparison again without uploading the files (someone else needs access to that record); before the first decision a reload means picking the files again. The status bar above the table (Open / Finalized, decided, left to decide, "Finalize") allows finalizing once everything is decided; a finalized record is read-only and can still be exported. Comparing requires the BOM import permission and exporting the export permission as well; no job is created. See [Compare records and decisions](#compare-records) below.

## Comparing revisions and carrying decisions over {#version-compare}

When a customer sends a new BOM revision, the whole file does not need to be reviewed again. `/bom/compare` has four entries: **"BOM compare"** in the Workbench group of the sidebar, the **"BOM compare (Git-style diff)"** panel on the Overview ("Compare two versions"), **"Compare revisions"** in the BOM detail toolbar, and **"Compare latest 2"** on a project detail page. When you first open the compare page with no versions picked, the start panel lays out the three kinds of compare, and at the top lists **ready-to-compare versions**: two adjacent versions of the same project (the pair imported most recently comes first). Click "Show side by side" to see the difference right away; for a conversion diff, pick a BOM below it. In the demo data, revision 3 and revision 4 of the control board are such a pair. You can also pick the **baseline revision (old)** and the **target revision (new)** of the same customer in the two selects at the top:

- **Side by side**: the default "Side by side" view lines the two revisions up like a Git diff: the old revision on the left, the new one on the right, each with its row number and five fields (refdes, manufacturer part number, description, package, quantity; tick "All fields" to add the customer part number and the layer); changed cells are tinted red on the left and green on the right, added rows appear on the right only (marked `+`) and removed rows on the left only (marked `−`). The "Diffs only" and "Carryable" filters, the one-click carry-over and the link to the target's review workbench are all there; each unchanged or refdes-moved row also has "Carry over this row".
- **Changed words marked inside a cell**: in a cell whose value changed, when the two values are close (the words in common are at least four tenths of the shorter value), the words that changed are marked on their own — struck through on the left, green on the right — so the exact change is visible at a glance; when they are far apart, differ only in case or whitespace, or one side is empty, only the tint is shown.
- **Stepping through**: "Previous" and "Next" sit above the table, and clicking a row selects it; on the keyboard, `↑` `↓` select a row, `c` carries over the current row, `y` accepts the change, `n` keeps the original (after a decision the selection moves to the next difference) and `Enter` opens its review page.
- **A choice per difference** (since 2026-12-17): every difference (refdes moved, changed, added, removed) gets "Keep original" or "Accept change" in the actions column; a decided difference can be undone, and "Only undecided" hides the decided ones.
  - **Accept change**: the new row stands as it is — its top candidate is confirmed. When the target row already has a decision only an entry is recorded; when the top candidates are tied or there is no candidate at all, the reason is shown and the row is left to the review workbench.
  - **Keep original**: the new row takes the decision the old version already has — on refdes-moved and changed rows the decision of the old row is carried over (that row only; when the old row has no decision yet, the reason is shown); an added row is ignored, which drops it from the new revision; removed rows and already-confirmed rows only get an entry.
  - Clicking the other way on the same row switches it (the last click wins; review records are append-only); clicking the same way again only records an entry.
- **Five diff kinds**: every line is classified as "Unchanged", "Refdes moved" (same specification and quantity, only the refdes set changed; added and removed refdes are listed), "Changed" (same refdes but a different part number / description / package / quantity / layer, listed field by field with before and after values), "Added" or "Removed". Refdes strings accept comma or space separators and ranges such as `R1-R4`; comparison ignores case and extra whitespace. Lines without refdes on both sides are aligned by customer or manufacturer part number; the same part number on two lines whose refdes do not overlap counts as "one removed, one added".
- **Usage by material across the two revisions**: the compare page has three views at the top left: "Side by side" (the default), "Row by row" and "By material". "By material" groups the rows of both revisions by material and answers "how much of each material does each revision use, on which refdes, and which parts were swapped": the top shows the number of materials (base → target) and the counts of "New material", "Removed material", "Usage up", "Usage down", "Refdes changed" and "Part swaps (pairs)"; below is one row per material (change type, material, manufacturer part number, description, base usage, target usage, change, refdes, part swap, target rows). The material of a row is the one chosen by its human decision (confirm candidate / manual bind), marked "Confirmed"; without a decision it is the auto-matched candidate, marked "Auto-matched"; when neither revision matched a material, rows are grouped by manufacturer part number (then customer part number, then description plus package) and the material column reads "Not matched". When a target row matched no material but its manufacturer part number was matched to a material on another row, it joins that material - a new revision is often still unconfirmed, and this step connects the same material across the two revisions. Rows whose candidates were all rejected use no material. When two paired rows in the row-by-row comparison (same refdes or same part number) resolve to different materials, a part swap is recorded: the new material's row says "Replaces …" and the old one "Replaced by …". Usage is the sum of row quantities; the refdes column shows the number of refdes with added and removed refdes marked separately (hover for the full list); the target row numbers are followed by a link to the target BOM detail. "Only changed materials" is ticked by default, and materials can be searched by code, part number or description.
- **Filter by layer** (since v2.22.0): when either revision has rows with a layer, a "Placement layer" bar appears under the six figures — all rows, each layer and "No layer" with their counts (a row counts in every layer that either revision places it on, so a refdes moved from the top to the bottom side appears under both). Click a layer and both the table and the six figures switch to that layer; the "Carry-over eligible" figure follows the layer, but the "Carry over unchanged decisions" button still covers the whole BOM. The "By material" view is not filtered by layer. How layer text is read is described under [Placement layers](#placement-layers).
- **Carry-over eligible rows**: a row is eligible when the baseline has a human decision, the target row is still open, and the line is completely unchanged. "Refdes moved" rows are excluded by default and only counted after ticking "Also include refdes-moved rows". Changed and added rows always need a fresh review.
- **One-click carry-over**: after confirming, the baseline decision (confirm candidate / manual bind / reject all / mark pending / ignore) is written onto the matching target row with the note `Carried over from <baseline file>`. Review records are append-only, so target rows that already have a decision are never overwritten; when the material confirmed on the baseline no longer appears among the target candidates, the decision degrades to a manual binding of that material so it is not lost. Carry-over is refused while the target is being parsed or matched. A sub-BOM referenced by the carried baseline row is brought over to the same row of the target as well (since 2026-12-18): every reference is checked again row by row first (the same rules as setting a reference on the BOM details page — the sub-BOM exists, same customer, no cycle, depth within the limit), and a reference already set on the target row is not overwritten; the rows whose reference could not be brought over are listed one by one with the reason in the notice after the carry-over, and the decisions are carried over all the same. "Keep the original" in the row-by-row decisions and the automatic carry-over on upload behave the same way.
- **Automatic carry-over on upload**: on the "Upload BOM" page, select a project and tick the carry-over option; after matching finishes, unchanged rows inherit the decisions of the most recent completed BOM of that project at upload time (completely unchanged rows only).
- **Export to Excel**: with the "BOM: export" permission, "Export Excel" sits at the top right of the compare page. The file is generated in the background (queued as an export job); the page polls every 1.5 seconds and the download starts automatically once the file is ready (it waits up to two minutes). The workbook has three sheets: "Summary" (customer, the names and times of both revisions, generation time, and the row and material counts), "By material" (one row per material, 19 columns including base and target usage, change, refdes and row numbers of both revisions, swaps) and "Row by row" (one row per difference with base and target fields side by side, 21 columns). Sheet names, headers and terms follow the interface language; the file is named `BOM-compare-<base label>-<target label>.xlsx` (a spreadsheet extension in a version label is dropped). Each export writes an audit entry (action "Export comparison"). Missing permission, a BOM outside your scope or a failed export is shown on the page with its reason.
- "Reopen" is not a decision and is never carried over. Carry-over requires the "Manual review" permission and is limited to your customer scope; viewing the comparison requires "BOM: view" and exporting requires "BOM: export". Choices made row by row and bulk carry-overs both go into the compare record of the pair of revisions (see below).

## Compare records and decisions {#compare-records}

Decisions made on the three compare pages are kept as **compare records** (since 2026-12-17): one kind each for comparing two revisions, for a BOM before and after conversion, and for two uploaded files. Looking at a comparison creates nothing — the record is created with the first decision (on the revision compare, a bulk carry-over counts as well), and a pair of revisions (or one BOM) has at most one open record at a time. A record keeps both inputs, the summary at the time and every decision; decisions are append-only, and changing your mind adds another entry.

- **On the page**: a status bar appears above the table — Open / Finalized, decided out of to decide, how many are left, and "Finalize"; the "Decision log" at the bottom of the page lists every decision (newest first: choice, diff kind, which row, which review decision it wrote, who and when), and the newest manual decision of a row has "Undo this decision". After a decision the selection moves on to the next difference.
- **Undo**: appends an "undo" entry; nothing is deleted. Only decisions made row by row can be undone; when nobody has touched the row since, the review decision they wrote is reopened together. Entries recorded for a carry-over or a bulk action have no undo (other rows are in that batch) — change those in the review workbench; "undo this batch" on the conversion diff page also undoes the recorded entries.
- **Finalize**: possible once everything is decided (for a conversion diff, once no row of the BOM is open). A finalized record is read-only — the choice buttons disappear and the API refuses further changes; to keep deciding, click "Start a new record" to open another record for the same inputs.
- **Reopen**: revision and conversion records are recomputed from the data as it is now and the saved decisions are applied on top; when the BOM rows or the matching run changed after the record was created, the status bar says the decisions follow the data as it is now and the number to decide changes with it. A record of two uploaded files uses the result saved with it. The address bar carries the record id, so a reload opens the same record (a finalized one too); without the id the page looks for the open one.
- **List**: <AppLink to="/bom/compare/sessions">Compare records</AppLink> in the Workbench group of the sidebar lists the records within your data scope (your customers' or your own), 20 per page, filterable by kind (version compare, conversion compare, two files) and status (open, finalized), with the compared inputs, kind, status, progress, who created it, when it was created and finalized; "Open" returns to the compare page, finalized records included.
- **Permissions**: viewing records requires "BOM: view"; decisions on revision and conversion compares require "BOM: manual review", decisions on two uploaded files require the BOM import permission. An account with view-only access sees the records and gets no choice buttons.
- **Traceability**: the two collections "Compare records" and "Compare decisions" are read-only in the admin panel; creating a record, deciding, undoing and finalizing each write an audit entry (a bulk record writes one entry per batch).

## Lifecycle states, freeze, merge and split {#lifecycle-merge-split}

A **lifecycle bar** at the top of the BOM detail page derives the current stage from parsing, review progress, four-eyes approval, and delivery/archive state: **Converting → Pending review → In review → Pending approval → Ready to deliver → Delivered → Archived** (or **Failed** when parsing/matching fails).

- **Transitions and freeze** (requires the "BOM: lifecycle & freeze" permission, granted to administrators and Material Engineers by default):
  - **Mark delivered**: available once all rows are reviewed and (if required by the customer) four-eyes approval is approved; puts the BOM under a read-only lock.
  - **Reopen delivery**: returns a delivered BOM to active status; requires a written reason.
  - **Freeze / Unfreeze**: pauses all mutating actions on a BOM (review decisions, carry-over, queue triage/claim/assign, approval, comments, re-run matching, and re-parse) while keeping viewing and exporting available.
  - **Archive / Unarchive**: removes the BOM from active review and approval queues in read-only mode; unarchiving restores the derived active stage.
  - Every transition is appended to the immutable `bom-status-transitions` log and appears in both the lifecycle bar's "Transition history" drawer and the "Timeline" tab.
- **Non-destructive row split** (requires "BOM: upload and convert"): select any rows in the "Raw rows" tab, provide a version label, and split them into a new BOM. The source BOM and all of its rows, candidates, decisions, and approvals remain untouched; the new BOM displays a "Split from" link and stores per-row origin metadata.
- **Merging multiple BOMs** (requires "BOM: upload and convert"): click **"Merge BOMs"** in the BOM detail toolbar or project detail page to open `/bom/merge`, select 2 to 20 ready BOMs of the same customer, and merge them into a new BOM with per-row provenance links and optional automatic matching. Merged and split BOMs cannot be re-parsed from an original file.

## Sub-BOMs (multi-level BOMs) {#sub-bom}

When one board uses another board (for example a line of the whole-machine BOM that says "power supply assembly"), that line can **reference** the BOM of the other board. When the quotation is built, the cost of the line is rolled up from the lines of the referenced BOM, so the parts of the sub-board need not be copied into the parent BOM by hand, and a price or part change on the sub-board does not have to be made twice.

Below the title of the BOM detail page there is a **Sub-BOMs** bar: the lines of this BOM that reference a sub-BOM (line number, customer part number, reference designator, quantity, which BOM they reference and that BOM's parse status), and the lines of other BOMs that reference this one (the link lands on that line). The bar is not shown when nothing is referenced and the account cannot set references.

**Setting a reference** (requires the "Data: maintain" permission, granted to System administrators and Material Engineers by default — the same permission as editing BOM rows in the admin panel):

1. Each of the two drop-downs in the bar has a **search box** in front of it. Pick **a row**, then **a sub-BOM**, and click **Reference**. With nothing typed, the drop-downs list the rows on the current page and the customer's 200 most recent BOMs other than this one. With a keyword, the first searches **all rows** of this BOM (line number, reference designator, part number, description; when the keyword is a pure number, the row with that line number comes first) and the second searches **all BOMs** of the same customer (version label, project). Each lists at most the first 50 matches; the line under the drop-down says so when nothing matches, and says how many were found in all when more than 50 match. Matching ignores case, and `%` and `_` are taken literally. A row that already references a sub-BOM is marked "Already references …" in the drop-down; picking it and clicking **Reference** replaces the existing reference.
2. To remove a reference, click **Remove** on that line.
3. Editing the **Sub-BOM** field on the BOM row form in the admin panel works the same way; the checks are the same.

**Checks** (the bar shows the reason when one fails):

- The sub-BOM must belong to **the same customer**, it cannot be this BOM itself, references must not form a cycle (A references B and B references A), and there are at most **10 levels**.
- A **frozen, delivered or archived** BOM cannot set or remove references; unfreeze, reopen the delivery or unarchive first.
- A BOM that is referenced as a sub-BOM by some line **cannot be deleted**, and **the import it came from cannot be rolled back** (the message says how many lines reference it).
- On merge and split, copied rows keep their reference; on a merge where the referenced BOM is itself one of the sources, the copied rows no longer reference it (its rows have been copied in as well).

**When quoting**: a sub-BOM must have **finished matching**, otherwise the whole quotation is not created and the reason names the sub-BOM (see [Quoting multi-level BOMs](/user-guide/quotations#multi-level)). Re-parsing creates a new BOM (the original is left unchanged); the references on the lines are carried over to the same line (same worksheet and row number) of the new BOM after being checked again by the same rules. A reference that is not carried over has to be set again on the new BOM; the reason is on the import job detail page: the new BOM has no such line (it was skipped by a row filter of the import profile, or it did not pass validation this time); the line cannot be matched to one line of the new BOM (the new BOM has more than one line with the same worksheet and row number); carrying it over would exceed the nesting limit (deeper references were added below the sub-BOM later on); or the sub-BOM does not belong to the same customer as the line (the customer of the sub-BOM was changed afterwards). "Sub-BOM references" on the import job detail page lists how many references were carried over and, for each one that was not, the line of the original BOM and the reason. When decisions are carried over on a version upload, the references are carried over as well (since v2.21.0; earlier versions carried over the review decisions only).

