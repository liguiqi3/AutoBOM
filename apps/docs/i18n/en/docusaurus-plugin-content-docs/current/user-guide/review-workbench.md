---
title: Review workbench
description: The page for working through one BOM row by row - rows on the left, the candidates, fields and comments of the selected row on the right; fully keyboard driven, with batch actions and undo; internal notes and questions to the customer under each row; substitute rows are marked and need a written reason when the customer asks for review attention; rows whose top candidate ties with another candidate of a different spec get a lower confidence and are skipped by "Confirm all top candidates", leaving the choice to you; the export carries a "Manual review results" sheet
sidebar_position: 5.7
---

import { AppLink } from '@site/src/components/AppLink';

The [review queue](/user-guide/review-queue) lines up the BOMs waiting for review; the review workbench is where the decisions are actually made. Open one BOM and the rows sit on the left while the selected row's candidates, fields and history sit on the right, so a whole BOM can be worked through without taking your hands off the keyboard. It does not replace the [BOM detail page](/user-guide/bom-detail): that is still the place to see a BOM as a whole (raw data, matching runs, timeline, audit log).

## Where it opens from {#entries}

- "Open" on each row of the review queue.
- "Review workbench →" in the toolbar of the BOM detail page.
- Directly at `/review/<BOM ID>`.

Anyone who can see the BOM can open the workbench. The action buttons and the shortcuts need the "BOM: manual review" permission; a Read-only Auditor can follow along but cannot change anything.

## The page {#page}

- **Top**: back to the queue, the BOM name and customer, priority and due date, the assignee, progress (how many rows are decided), and the actions for the whole BOM - "Confirm all top candidates (N)", "Generate export", "Download conversion", "BOM details".
- **Left**: the row list. By default it lists only the **open** rows (Matched, Needs review) and can be switched to "All"; when there are open substitute rows it also offers "Substitutes", which lists only those rows; when there are open rows whose top candidate is tied it also offers "Tied", which lists only those rows (see "Tied candidates" below). It searches by refdes, customer PN, description and row number; 100 rows per page. The selected row is highlighted, and each row shows its status and its latest decision; rows whose top candidate is a substitute carry a "Substitute" mark as well, and rows whose top candidate is tied carry a "Tied" mark.
- **Right**: the action buttons for the selected row, the candidate table (material code, name, manufacturer, package, score, source), the history of the row, and the raw fields and normalized data folded away.
- **Bottom**: a permanent line with the shortcuts. Touch and mouse work as usual.

## Keyboard shortcuts {#keyboard}

| Key | What it does |
| --- | --- |
| `↑` `↓` | Select the previous or next row |
| `1` – `9` | Confirm the nth candidate as the decision for this row (when the customer requires review attention and the candidate is a substitute, a dialog asks for a written reason first) |
| `B` | Manual binding: the focus goes to the search box; type a material code, name or PN and press Enter (the first suggestion is used when there is one) |
| `R` | Reject all candidates of this row |
| `P` | Hold the row |
| `I` | Ignore the row |
| `O` | Reopen: a row that has a decision goes back to open |
| `C` | Write a comment: the focus goes to the comment box (`Ctrl` + `Enter` posts) |
| `Space` | Check or uncheck the current row |
| `?` | Shortcut help |
| `Esc` | Close the panel |

After a row is handled the selection moves to the next one; in the "Open" view a finished row leaves the list. Shortcuts do not fire while the focus is in the search box - that is where you type.

## Batch actions and undo {#batch}

Once several rows are checked, an action bar appears above the list: **Confirm top candidate / Reject / Hold / Ignore / Reopen**. A confirmation dialog first states how many rows are affected, and only rows whose status will actually change are processed; rows already in the target status are skipped.

After the run the bottom of the page shows `"Reject" was applied to N rows` and **Undo this batch**. Undo does not delete anything; it appends "Reopen" to the same rows - review records are append-only, so the undo itself leaves a trace. Two things to know:

- A row that somebody changed afterwards is not reverted (if you batch-confirmed and a colleague then rejected one of those rows, the undo skips that row).
- A "Reopen" batch cannot be undone; make the decision again instead.

At the top there is also **Confirm all top candidates (N)**: it confirms every row that is matched but has no decision yet as its first candidate, with nothing to type beyond the confirmation prompt. When the customer requires review attention, both bulk confirmations only confirm the rows whose top candidate is the material its manufacturer PN points to; the substitute rows are left for you to handle row by row, see the next section. Rows whose top candidate is tied are left as well, see "Tied candidates".

## Substitutes and review attention {#substitutes}

A **substitute** is the material matching falls back to with a similar specification when the library has no material for the part number - a candidate found by fuzzy PN match, parameter match, gear fallback or descriptor keywords. Historical confirmations in the truth table and exact PN hits (including aliases) do not count. The definition and the three policy values are described under [Projects and customer preferences · Substitute policy](/user-guide/projects#substitute-policy).

Three places in the workbench tell you about them:

- **Row list**: a row whose top candidate is a substitute carries a "Substitute" mark under its status. The filter bar offers "Substitutes", which lists only the open ones among them. The mark comes from the matching run; matching completed before the upgrade has none, match again and it appears.
- **Selected row**: above the candidate table a note says which route the substitute came from; in the candidate table every substitute candidate carries the mark under its source.
- **Confirming a substitute**: when the customer **allows substitutes**, confirming works as usual and the mark is only a reminder to check it yourself. When the customer **requires review attention**, confirming (button or shortcut) first opens a dialog that asks for what you checked - for example whether the parameters, package and brand meet the requirements, and whether it was agreed with hardware. An empty reason, or one with only blanks, is refused; the reason is kept in the review record of the row and shows in the "Manual review results" sheet of the export. Press `Ctrl` + `Enter` to submit, `Esc` to cancel.

Batch actions behave the same way. When you check rows and choose "Confirm top candidate" and some of them are substitutes, the confirmation dialog gets a field for the reason:

- **With a reason**: the checked substitute rows are confirmed together and the reason is written into their review records.
- **Without a reason**: the substitute rows are left untouched and a notice at the top of the page reports how many substitute rows were not confirmed, leaving them for you to handle row by row.

The one-click **Confirm all top candidates** has no field for a reason, so substitute rows are likewise left and reported. Reject, hold, ignore and manual binding are not affected: a substitute row can still be rejected, or bound to another material by hand.

The check follows the customer's current setting: when the customer is switched back from "Require review attention" to "Allow substitutes", the workbench stops asking for a reason without a new matching run. The other way round, when the customer is switched to review attention while the workbench page is already open, the next confirmation of a substitute is refused with a message and the page refreshes its data; confirm again and the reason dialog opens first.

## Tied candidates {#tied}

A row is **tied** when several of its candidates have the same score but different specs - for example a 1% and a 5% resistor, or an NPN and a PNP transistor. Which one leads is decided only by the order among same-score candidates, not on the strength of the score. Three cases are not ties: candidates with the same score and the same spec (the same spec from different manufacturers, or the same part number entered twice), because they can be swapped; a row whose first candidate is the material the truth table expects, because that is a decision the customer confirmed in the past; and a row that lists several part numbers, each of them found in the library (the customer listed interchangeable parts in the sheet), where the usual order still decides which one leads.

Matching does three things for a tied row:

- **It lowers the confidence by one level**: High becomes Medium and Medium becomes Low; every candidate in the tied group is lowered.
- **It says so in the evidence**: the candidate's evidence gets a "Tied with candidates of a different spec" item, with the material code of the other same-score candidate in brackets, and the score breakdown records the other candidates with the same score (`tiedWith`).
- **It marks the row**: in the row list a tied row carries a "Tied" mark, and the filter bar offers "Tied", which lists only the open ones among them. The mark comes from the matching run; matching completed before the upgrade has none, match again and it appears.

With a tied row selected, a note above the candidate table says that the top candidate is tied, followed by a small table: the parameters on which the tied candidates differ, one candidate per row, so you can pick one. Packages are compared by key: spellings that differ only in case or in hyphens and the like are the same package and do not appear in this table; when the packages really differ, the table shows them with those spelling differences removed (such as `SOT23` against `SOT235`). Candidates found by part number have no parameter records; then there is nothing to compare and the note asks you to check the part number, description and package instead. Confirm whichever you choose as usual: pressing a number key or clicking "Confirm" is your own choice and is never blocked.

**"Confirm top candidate" does not choose for you**. When you check rows for a batch, the confirmation dialog first states how many of them have a tied top candidate and will not be confirmed; the one-click **Confirm all top candidates** leaves them as well. Afterwards a notice at the top of the page reports how many tied rows were not confirmed automatically, and "Show tied rows" opens the "Tied" view. The one-click confirmation on the BOM detail page behaves the same way. The API reports these rows in `needsChoice` (see the [Manual review API](/api/review)). Reject, hold, ignore and manual binding are not affected.

:::note Matching completed before the upgrade
The tie is recorded on the candidates. Matching runs completed before the upgrade do not have that record, so for those rows "Confirm top candidate" still confirms the candidate that ranks first; match again to get the behaviour described here.
:::

## Reopen {#reopen}

"Reopen" is the sixth kind of decision. The row goes back to open: "Matched" when the latest matching run has candidates for it, "Needs review" when it has none; the confirmation marks on its candidates are cleared. The earlier review records remain in the history. When matching is re-run, a reopened row does not carry its earlier decision.

Rows that have a decision also get a "Reopen" button on the BOM detail page.

## Comments and questions {#comments}

With a row selected, the row's **comments** sit below its history on the right, and the row list shows a count under the status (plus "N open" when there are unresolved questions). There are two kinds:

- **Internal note**: a remark between reviewers. Only accounts with the "Review: internal notes" permission can see or write them (the System Administrator and Material Engineer roles by default).
- **Question to the customer**: something to confirm with the customer. Anyone within the customer's scope who has the "BOM: manual review" permission can see and write them - regular users can take part.

A comment can **reply** to an earlier one (use "Reply" next to it) and can **mention** people: tick them from the list. Mentioned accounts get an in-app notification and, when SMTP is configured, an email whose link opens the workbench on that very row. The list only contains active accounts that have the manual review permission and can reach this customer. Whether or not anyone is mentioned, the assignee of the BOM gets an in-app notification for every comment someone else writes (nobody is notified about their own comment).

A question can be **marked resolved**: by whoever asked it, or by anyone within the scope who has the manual review permission; the row then shows who resolved it and when. Internal notes have no "resolved" state.

:::note Comments are append-only
A comment cannot be edited or deleted once posted - for the customer, the trail of a question has to stay. If something is wrong, add another comment saying so. A row with comments cannot be deleted, and an import cannot be rolled back while the rows it created have comments.
:::

## Four-eyes approval {#approval}

When a customer has "Second-person approval before delivery" checked in the admin panel, an **approval bar** appears at the top of the review workbench showing the current status and history (who requested it, who approved or rejected it, and any rejection reason):

1. **Request approval**: once the last open row has a decision, anyone with the "BOM: manual review" permission clicks "Request approval". Every eligible approver receives an in-app notification and an email.
2. **Approve or reject**: another account holding the "Review: four-eyes approval" permission within the customer's scope - **neither the requester nor anyone who has written a review decision on any row of this BOM** - clicks "Approve" or "Reject" (rejecting requires a reason). The requester and the BOM's assignee are notified (rejections also send email with the reason).
3. **Invalidated automatically on change**: while pending or approved, any decision change on any row (single-row, batch, undo, reopen) or a re-match automatically invalidates the approval so it must be requested again. A no-op batch that changes zero rows leaves an existing approval intact.

Until approved, both **Generate export** and **downloading the conversion result** (including through the file library download endpoint) are blocked with a message explaining that second-person approval is required.

## Export {#export}

The generated conversion workbook has one more sheet, **Manual review results**: row number, refdes, description, row status, the confirmed material (code, name, manufacturer part number), source (candidate / manual binding), reviewer, review time and notes. Each row takes its latest decision from the matching run the export is based on. The original "BOM conversion result" sheet is unchanged.

When rows are still open, "Generate export" first warns that N rows are open. Confirm and the export still runs - it is a **draft**: the "Manual review results" sheet notes at the end how many rows were open, and the download button carries a "Draft" mark.

:::note No decisions while matching is running
While a BOM is being re-matched, the workbench and the API both refuse new decisions (the message asks you to wait). When matching finishes it rewrites the row statuses from the candidate results, which would wipe out anything written in the meantime.
:::

## FAQ {#faq}

| Symptom | Cause and fix |
| --- | --- |
| Shortcuts do nothing | The focus is in the search box; or the account lacks the "BOM: manual review" permission; or the BOM is being re-matched |
| The left side is empty after opening | Every row of this BOM already has a decision - switch to "All" |
| "N rows were left unchanged" after a batch | Those rows were already in the target status, or had no top candidate to confirm |
| No "Undo this batch" | Only a batch that actually changed rows can be undone, and only the latest one is offered; it is gone after a page reload |
| Some rows have no decision in the export | They were still open at export time (a draft); the sheet says so at the end |
| Confirming opens a dialog that asks for a reason first | The customer requires review attention and the candidate is a substitute: state what you checked before it can be confirmed (`Ctrl` + `Enter` submits). The dialog does not appear for the material the manufacturer PN points to |
| A notice says substitute rows were not confirmed after a batch | The batch had no reason and the customer requires review attention, so the substitute rows were left alone: switch to "Substitutes" and confirm them one by one with a reason, or run the batch again and fill in the reason in the dialog |
| There is no "Substitutes" filter | The BOM has no open substitute rows; or its matching ran before the upgrade - match again and the marks appear |
| A notice says tied rows were not confirmed automatically after a batch | The top candidate of these rows ties with another candidate of a different spec, and the system does not choose for you: click "Show tied rows" in the notice, or switch to the "Tied" view and pick one row by row |
| The top candidate of a row has a lower confidence than expected | It ties with another candidate of a different spec: use the small table above the candidate table to pick one. A same-score candidate with the same spec does not lower it |
| There is no "Tied" filter | The BOM has no open tied rows; or its matching ran before the upgrade - match again and the marks appear |

The endpoints are described under [Manual review API](/api/review).
